import GLib from "gi://GLib";
import { InjectionManager } from "resource:///org/gnome/shell/extensions/extension.js";
import * as Main from "resource:///org/gnome/shell/ui/main.js";
import {
  Action,
  type MessageTrayProto,
  Notification,
  NotificationDestroyedReason,
  type Source,
} from "resource:///org/gnome/shell/ui/messageTray.js";
import type { StandIn } from "../../shell/stand-in.js";
import type { SettingsManager } from "../../utils/settings.js";
import { NotificationEvent, appOf } from "./event.js";
import { EventMemory } from "./memory.js";
import { TextHasher } from "./text.js";

export type EventBanners = {
  mayInterrupt: (notification: Notification) => boolean;
  hasCard: (notification: Notification) => boolean;
  request: (notification: Notification) => void;
  present: (standIn: StandIn) => void;
  refresh: (standIn: StandIn) => void;
  restartTimer: (standIn: StandIn) => void;
  leave: (standIn: StandIn, animate: boolean) => void;
  bannerLeft: (notification: Notification) => void;
};

type Attachment = {
  event: NotificationEvent;
  text: string;
  signals: Array<[Notification | Source, number]>;
};

function rawText({ title, body, useBodyMarkup }: Notification) {
  return JSON.stringify([title, body, useBodyMarkup]);
}

export class EventManager {
  private injectionManager = new InjectionManager();
  private hasher: TextHasher;
  private memory = new EventMemory();
  private events: NotificationEvent[] = [];
  private attachments = new Map<Notification, Attachment>();
  private pending = new Map<Notification, { requested: boolean }>();
  private pendingIdle = 0;
  private settingsListener: number;

  constructor(
    private settingsManager: SettingsManager,
    private banners: EventBanners,
  ) {
    this.hasher = new TextHasher(settingsManager);
    this.settingsListener = settingsManager.events.on("stackingChanged", () => {
      if (!settingsManager.mergingEnabled) this.memory.clear();
    });
    this.watchEndings();
  }

  receive(notification: Notification) {
    this.pending.set(notification, { requested: true });
    this.schedule();
  }

  withdrawRequest(notification: Notification) {
    this.pending.delete(notification);
  }

  isAttached(notification: Notification) {
    return !!this.attachments.get(notification)?.event.isUp;
  }

  get unidentified() {
    return [...this.pending.keys()].filter(
      (notification) => !this.isAttached(notification),
    );
  }

  hasBanner(notification: Notification) {
    return this.pending.has(notification) || this.attachments.has(notification);
  }

  isKept(notification: Notification) {
    return !!this.attachments.get(notification)?.event.isKept;
  }

  private watchEndings() {
    const manager = this;
    this.injectionManager.overrideMethod(
      Notification.prototype,
      "activate",
      (original) =>
        function (this: Notification) {
          manager.opened(this);
          original.call(this);
        },
    );
    this.injectionManager.overrideMethod(
      Notification.prototype,
      "destroy",
      (original) =>
        function (this: Notification, reason) {
          manager.destroying(
            this,
            reason ?? NotificationDestroyedReason.DISMISSED,
          );
          original.call(this, reason);
        },
    );
    this.injectionManager.overrideMethod(
      Action.prototype,
      "activate",
      (original) =>
        function (this: Action) {
          for (const notification of manager.attachments.keys()) {
            if (!notification.resident && notification.actions.includes(this)) {
              manager.opened(notification);
              break;
            }
          }
          original.call(this);
        },
    );
  }

  private schedule() {
    if (this.pendingIdle) return;
    this.pendingIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
      this.pendingIdle = 0;
      for (const [notification, { requested }] of this.pending) {
        this.pending.delete(notification);
        const event = this.attachments.get(notification)?.event;
        if (event?.isUp) this.edited(event, notification, requested);
        else this.arrived(notification);
      }
      return GLib.SOURCE_REMOVE;
    });
    GLib.Source.set_name_by_id(
      this.pendingIdle,
      "[notification-configurator] identify notifications",
    );
  }

  private arrived(notification: Notification) {
    if (
      this.banners.hasCard(notification) ||
      !this.banners.mayInterrupt(notification) ||
      !this.canMerge(notification)
    ) {
      this.banners.request(notification);
      return;
    }
    const hash = this.hash(notification);
    if (hash) this.identify(notification, hash);
    else this.banners.request(notification);
  }

  private canMerge(notification: Notification) {
    const { source, title, body, isTransient } = notification;
    return (
      this.settingsManager.mergingEnabled &&
      !isTransient &&
      this.settingsManager.getConfigurationFor(source?.title ?? "", title, body)
        .enabled &&
      this.settingsManager.getDuplicateAppFor(appOf(notification)).merge
    );
  }

  private hash(notification: Notification) {
    return this.canMerge(notification)
      ? this.hasher.hash(appOf(notification), notification)
      : null;
  }

  private findUp(hash: string, app: string) {
    return this.events.find((event) => event.isUp && event.isAbout(hash, app));
  }

  private findRemembered(hash: string, app: string) {
    const remembered = this.memory.find(hash);
    return remembered?.apps.has(app) ? undefined : remembered;
  }

  private findKnown(hash: string, app: string) {
    return this.findUp(hash, app) ?? this.findRemembered(hash, app);
  }

  private identify(notification: Notification, hash: string) {
    const app = appOf(notification);
    const event = this.findKnown(hash, app);
    if (!event) {
      this.present(notification, hash);
      return;
    }
    event.apps.add(app);
    if (
      event instanceof NotificationEvent &&
      (!event.isHandled || notification.resident)
    )
      this.join(event, notification);
    else if (event.isHandled) this.clear([notification]);
    else notification.acknowledged = true;
  }

  private present(notification: Notification, hash: string) {
    const event: NotificationEvent = new NotificationEvent(notification, hash, {
      opened: (opened) => {
        if (event.isUp) opened.activate();
      },
      buttonPressed: (button) => {
        if (event.isUp) button.activate();
      },
      dismissed: () => {
        if (event.isUp) this.dismissed(event);
      },
      seen: () => {
        for (const attached of event.attached) attached.acknowledged = true;
      },
    });
    this.events.push(event);
    this.track(event, notification);
    this.banners.present(event.standIn);
  }

  private join(event: NotificationEvent, notification: Notification) {
    if (event.isSeen) notification.acknowledged = true;
    this.track(event, notification);
    event.attach(notification);
    if (this.settingsManager.duplicates.restartTimer)
      this.banners.restartTimer(event.standIn);
  }

  private edited(
    event: NotificationEvent,
    notification: Notification,
    requested: boolean,
  ) {
    const { standIn } = event;
    if (notification.acknowledged && !event.isSeen) {
      this.withdrawn(event, notification);
      return;
    }
    const attachment = this.attachments.get(notification);
    const text = rawText(notification);
    const hash =
      attachment?.text === text ? event.hash : this.hash(notification);
    const known = !!hash && !!this.findKnown(hash, appOf(notification));
    if (hash !== event.hash && (event.isMerged || known)) {
      this.withdrawn(event, notification);
      if (!requested && notification.acknowledged)
        notification.acknowledged = false;
      else this.arrived(notification);
      return;
    }
    if (attachment) attachment.text = text;
    if (hash !== event.hash) event.renew(notification, hash);
    if (notification === standIn.header) standIn.followButtons();
    event.updateUrgency(notification);
    if (!event.isMerged) {
      standIn.show(notification);
      if (requested) {
        standIn.acknowledged = false;
        this.banners.refresh(standIn);
      }
    }
    if (event.isSeen) notification.acknowledged = true;
  }

  private track(event: NotificationEvent, notification: Notification) {
    const changed = () => {
      if (this.pending.has(notification)) return;
      this.pending.set(notification, { requested: false });
      this.schedule();
    };
    const signals: Attachment["signals"] = [
      "notify::title",
      "notify::body",
      "notify::use-body-markup",
      "notify::gicon",
      "notify::sound",
      "notify::urgency",
      "action-added",
      "action-removed",
    ].map((signal) => [notification, notification.connect(signal, changed)]);
    signals.push([
      notification,
      notification.connect("notify::acknowledged", () => {
        if (
          notification.acknowledged &&
          !event.isSeen &&
          !this.pending.has(notification)
        )
          event.standIn.acknowledged = true;
      }),
    ]);
    const { source } = notification;
    if (source) {
      for (const property of ["title", "icon"]) {
        signals.push([
          source,
          source.connect(`notify::${property}`, () =>
            event.standIn.follow(event.attached),
          ),
        ]);
      }
    }
    this.attachments.set(notification, {
      event,
      text: rawText(notification),
      signals,
    });
  }

  private untrack(notification: Notification) {
    const attachment = this.attachments.get(notification);
    if (!attachment) return;
    for (const [emitter, signal] of attachment.signals)
      emitter.disconnect(signal);
    attachment.signals = [];
  }

  private detach(event: NotificationEvent, notification: Notification) {
    if (this.attachments.get(notification)?.event === event) {
      this.untrack(notification);
      this.attachments.delete(notification);
    }
    event.detach(notification);
  }

  private opened(opened: Notification) {
    const event = this.attachments.get(opened)?.event;
    if (!event?.isUp) return;
    const kept =
      (event.isMerged || event.isKept) && event.persistent.length > 0;
    const ordinary = event.attached.filter(({ resident }) => !resident);
    event.isHandled = true;
    if (kept) {
      for (const notification of ordinary) this.detach(event, notification);
      event.keep();
    } else {
      this.settle(event);
      this.banners.leave(event.standIn, true);
    }
    this.clear(ordinary.filter((notification) => notification !== opened));
  }

  private destroying(
    notification: Notification,
    reason: NotificationDestroyedReason,
  ) {
    this.pending.delete(notification);
    const event = this.attachments.get(notification)?.event;
    if (!event) return;
    const source = notification.source as
      | (Source & { _inDestruction?: boolean })
      | null;
    if (!event.isUp) this.detach(event, notification);
    else if (
      reason === NotificationDestroyedReason.DISMISSED &&
      !source?._inDestruction
    )
      this.dismissed(event, notification);
    else this.withdrawn(event, notification);
  }

  private dismissed(event: NotificationEvent, dismissed?: Notification) {
    const others = event.attached.filter(
      (notification) => notification !== dismissed,
    );
    event.isHandled = true;
    this.settle(event);
    if (dismissed) this.detach(event, dismissed);
    this.banners.leave(event.standIn, true);
    this.clear(others);
  }

  private withdrawn(event: NotificationEvent, notification: Notification) {
    if (event.isMerged) {
      this.detach(event, notification);
      return;
    }
    this.settle(event);
    this.detach(event, notification);
    this.banners.leave(event.standIn, false);
  }

  private clear(notifications: Notification[]) {
    for (const notification of notifications)
      notification.destroy(NotificationDestroyedReason.DISMISSED);
  }

  sourceLeft(source: Source) {
    for (const [notification, { event }] of [...this.attachments]) {
      if (event.isUp && notification.source === source)
        this.withdrawn(event, notification);
    }
  }

  private eventOf(standIn: StandIn) {
    return this.events.find((event) => event.standIn === standIn);
  }

  bannerLeaving(standIn: StandIn) {
    const event = this.eventOf(standIn);
    if (event?.isUp) this.settle(event);
  }

  bannerGone(standIn: StandIn, preserve: boolean) {
    const event = this.eventOf(standIn);
    if (!event) return;
    this.bannerLeaving(standIn);
    this.events = this.events.filter((candidate) => candidate !== event);
    for (const notification of event.attached) {
      if (this.attachments.get(notification)?.event !== event) continue;
      this.attachments.delete(notification);
      if (notification.isTransient && !preserve)
        notification.destroy(NotificationDestroyedReason.EXPIRED);
      else this.banners.bannerLeft(notification);
    }
    standIn.release();
  }

  private settle(event: NotificationEvent) {
    event.isUp = false;
    for (const notification of event.attached) this.untrack(notification);
    const seen =
      event.isSeen ||
      (Main.messageTray as unknown as MessageTrayProto)._bannerBlocked;
    if (
      event.hash &&
      (event.isHandled || seen) &&
      this.settingsManager.mergingEnabled
    )
      this.memory.remember(
        event.hash,
        { apps: event.apps, isHandled: event.isHandled },
        this.settingsManager.duplicates.rememberSeconds,
      );
  }

  dispose() {
    this.injectionManager.clear();
    this.settingsManager.events.off(this.settingsListener);
    if (this.pendingIdle) GLib.source_remove(this.pendingIdle);
    this.pendingIdle = 0;
    this.pending.clear();
    for (const notification of this.attachments.keys())
      this.untrack(notification);
    this.attachments.clear();
    for (const { standIn } of this.events) standIn.release();
    this.events = [];
    this.memory.clear();
  }
}
