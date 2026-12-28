import GLib from "gi://GLib";
import {
  type Notification,
  NotificationDestroyedReason,
  type Source,
  Urgency,
} from "resource:///org/gnome/shell/ui/messageTray.js";
import type { StandIn } from "../../shell/stand-in.js";
import type { SettingsManager } from "../../utils/settings.js";
import { neverTimesOut, ownUrgency } from "../source/urgency.js";
import { NotificationEvent, appOf } from "./event.js";
import { EventMemory } from "./memory.js";
import { TextHasher } from "./text.js";
import { NotificationWatcher } from "./watcher.js";

export type EventBanners = {
  readonly isCenterOpen: boolean;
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
};

function rawText({ title, body, useBodyMarkup }: Notification) {
  return JSON.stringify([title, body, useBodyMarkup]);
}

export class EventManager {
  private watcher: NotificationWatcher;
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
    this.watcher = new NotificationWatcher({
      opened: (notification) => {
        const event = this.attachments.get(notification)?.event;
        if (event?.canBeHandled) this.opened(event, notification);
      },
      dismissed: (notification) => {
        const event = this.eventUpFor(notification);
        if (event) this.dismissed(event, notification);
        this.forget(notification);
      },
      withdrawn: (notification) => {
        const event = this.eventUpFor(notification);
        if (event) this.withdrawn(event, notification);
        this.forget(notification);
      },
      edited: (notification) => {
        if (this.pending.has(notification)) return;
        this.pending.set(notification, { requested: false });
        this.schedule();
      },
      seen: (notification) => {
        const event = this.eventUpFor(notification);
        if (event && !this.pending.has(notification))
          event.standIn.acknowledged = true;
      },
      appChanged: (notification) => {
        const event = this.eventUpFor(notification);
        event?.standIn.follow(event.attached);
      },
    });
  }

  receive(notification: Notification) {
    this.pending.set(notification, { requested: true });
    this.schedule();
  }

  withdrawRequest(notification: Notification) {
    this.pending.delete(notification);
  }

  private eventUpFor(notification: Notification) {
    const event = this.attachments.get(notification)?.event;
    return event?.isUp ? event : undefined;
  }

  isAttached(notification: Notification) {
    return !!this.eventUpFor(notification);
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
    return !!this.eventUpFor(notification)?.isKept;
  }

  private schedule() {
    if (this.pendingIdle) return;
    this.pendingIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
      this.pendingIdle = 0;
      for (const [notification, { requested }] of this.pending) {
        this.pending.delete(notification);
        const event = this.eventUpFor(notification);
        if (event) this.edited(event, notification, requested);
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
    const hash =
      !this.banners.hasCard(notification) &&
      this.banners.mayInterrupt(notification)
        ? this.hash(notification)
        : null;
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
    return this.events.find((event) => event.isUp && event.canJoin(hash, app));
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
        if (event.canBeHandled) opened.activate();
      },
      buttonPressed: (button) => {
        if (!event.canBeHandled) return;
        const { header } = event.standIn;
        if (!header.resident) this.opened(event, header);
        button.activate();
      },
      dismissed: () => {
        if (event.canBeHandled) this.dismissed(event);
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
    event.updateUrgency(ownUrgency(notification));
    if (this.settingsManager.duplicates.restartTimer)
      this.banners.restartTimer(event.standIn);
  }

  private edited(
    event: NotificationEvent,
    notification: Notification,
    requested: boolean,
  ) {
    const { standIn } = event;
    const isHidden = notification.acknowledged && !event.isSeen;
    if (isHidden) {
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
    event.updateUrgency(this.urgencyFor(event, notification));
    if (!event.isMerged) {
      standIn.show(notification);
      if (requested) {
        standIn.acknowledged = false;
        this.banners.refresh(standIn);
      }
    }
    if (event.isSeen) notification.acknowledged = true;
  }

  private urgencyFor(event: NotificationEvent, notification: Notification) {
    const configuration = this.settingsManager.getConfigurationFor(
      event.standIn.firstApp,
      notification.title,
      notification.body,
    );
    return !event.isMerged && neverTimesOut(configuration)
      ? Urgency.CRITICAL
      : ownUrgency(notification);
  }

  private track(event: NotificationEvent, notification: Notification) {
    this.attachments.set(notification, {
      event,
      text: rawText(notification),
    });
    this.watcher.watch(notification);
  }

  private detach(event: NotificationEvent, notification: Notification) {
    this.watcher.unwatch(notification);
    this.attachments.delete(notification);
    event.detach(notification);
  }

  private detachAll(event: NotificationEvent, notifications: Notification[]) {
    for (const notification of notifications) this.detach(event, notification);
  }

  private forget(notification: Notification) {
    this.pending.delete(notification);
    const event = this.attachments.get(notification)?.event;
    if (event) this.detach(event, notification);
  }

  private opened(event: NotificationEvent, notification: Notification) {
    const { isUp } = event;
    const kept =
      isUp && (event.isMerged || event.isKept) && event.persistent.length > 0;
    const ordinary = event.attached.filter(({ resident }) => !resident);
    event.isHandled = true;
    if (!kept) this.settle(event);
    this.detachAll(event, ordinary);
    if (kept) event.keep();
    else if (isUp) this.banners.leave(event.standIn, true);
    this.clear(ordinary.filter((attached) => attached !== notification));
  }

  private dismissed(event: NotificationEvent, notification?: Notification) {
    const others = event.attached.filter(
      (attached) => attached !== notification,
    );
    const { isUp } = event;
    event.isHandled = true;
    this.settle(event);
    this.detachAll(event, event.attached);
    if (isUp) this.banners.leave(event.standIn, true);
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
    for (const notification of event.attached)
      this.watcher.unwatch(notification);
    const seen = event.isSeen || this.banners.isCenterOpen;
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
    this.watcher.dispose();
    this.settingsManager.events.off(this.settingsListener);
    if (this.pendingIdle) GLib.source_remove(this.pendingIdle);
    this.pendingIdle = 0;
    this.pending.clear();
    this.attachments.clear();
    for (const { standIn } of this.events) standIn.release();
    this.events = [];
    this.memory.clear();
  }
}
