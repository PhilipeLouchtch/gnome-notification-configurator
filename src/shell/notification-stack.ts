import Clutter from "gi://Clutter";
import GLib from "gi://GLib";
import Shell from "gi://Shell";
import St from "gi://St";
import { InjectionManager } from "resource:///org/gnome/shell/extensions/extension.js";
import * as Layout from "resource:///org/gnome/shell/ui/layout.js";
import * as Main from "resource:///org/gnome/shell/ui/main.js";
import * as MessageList from "resource:///org/gnome/shell/ui/messageList.js";
import * as MessageTray from "resource:///org/gnome/shell/ui/messageTray.js";
import { type EventBanners, EventManager } from "../managers/events/manager.js";
import { TypedEventEmitter } from "../utils/event-emitter.js";
import { normalizeAppName } from "../utils/grouping.js";
import { MonitorManager } from "../utils/monitors.js";
import {
  type Configuration,
  SettingsManager,
  type StackLayout,
} from "../utils/settings.js";
import {
  applyNotificationTheme,
  makeColorStyle,
  shadeBackground,
} from "../utils/themes.js";
import { AlsoFrom } from "./also-from.js";
import { BannerLifecycle } from "./banner-lifecycle.js";
import { getPanelMonitor, resolveNotificationMonitor } from "./monitors.js";
import { createNotificationSlot } from "./notification-layout.js";
import {
  NotificationPile,
  type PileCard,
  type PileMessage,
  hideStackedContent,
} from "./notification-pile.js";
import {
  hideBannerAppTitleRow,
  resolveBannerWidgets,
  setNotificationBodyHidden,
} from "./notification-widgets.js";
import { StandIn, settingsApp } from "./stand-in.js";

type BannerMessage = PileMessage & {
  _header: St.BoxLayout & { expandButton: St.Button };
  connect_after: (signal: "close", callback: () => void) => number;
};

type PileActor = St.Bin & {
  ease: (parameters: {
    translation_x: number;
    translation_y: number;
    duration: number;
    mode: Clutter.AnimationMode;
  }) => void;
};

type MessageNamespace = {
  NotificationMessage: new (
    notification: MessageTray.Notification,
  ) => BannerMessage;
};

type Stack = {
  actor: St.Widget;
  container: St.BoxLayout;
  monitor: number;
  layout: StackLayout;
  origin: [number, number] | null;
  reflowUntil: number;
  signals: Array<[St.Widget, number]>;
};

type Card = {
  notification: MessageTray.Notification;
  pile: Pile;
  bin: PileCard | null;
  alsoFrom: AlsoFrom | null;
  signals: number[];
  appearance: string;
  headerHidden: boolean;
};

type Pile = {
  source: MessageTray.Source | null;
  app: string;
  layout: StackLayout;
  key: string;
  groupKey: string | null;
  cards: Card[];
  widget: NotificationPile | null;
  actor: PileActor | null;
  slot: St.Widget | null;
  stack: Stack | null;
  lifecycle: BannerLifecycle | null;
  entrance: number;
  removing: boolean;
  appearance: string;
  timeoutSettings: string;
  position: [number, number] | null;
  actorSignals: number[];
};

type TraySource = MessageTray.Source & {
  disconnectObject: (owner: MessageTray.MessageTray) => void;
  connectObject: (
    bannerSignal: "notification-request-banner",
    bannerHandler: (
      source: MessageTray.Source,
      notification: MessageTray.Notification,
    ) => void,
    removedSignal: "notification-removed",
    removedHandler: (
      source: MessageTray.Source,
      notification: MessageTray.Notification,
    ) => void,
    destroySignal: "destroy",
    destroyHandler: () => void,
    owner: MessageTray.MessageTray,
  ) => void;
};

const REFLOW_TIME = 200;
const STACK_SHADES: Record<string, number> = {
  "second-in-stack": -0.05,
  "lower-in-stack": -0.08,
};
const DEFAULT_CONFIGURATION = SettingsManager.defaultGlobalConfiguration();
const HORIZONTAL_ALIGNMENT: Record<
  Configuration["display"]["notificationPosition"],
  Clutter.ActorAlign
> = {
  fill: Clutter.ActorAlign.FILL,
  left: Clutter.ActorAlign.START,
  center: Clutter.ActorAlign.CENTER,
  right: Clutter.ActorAlign.END,
};
const VERTICAL_ALIGNMENT: Record<
  Configuration["display"]["verticalPosition"],
  Clutter.ActorAlign
> = {
  fill: Clutter.ActorAlign.START,
  top: Clutter.ActorAlign.START,
  center: Clutter.ActorAlign.CENTER,
  bottom: Clutter.ActorAlign.END,
};

export class NotificationStack implements EventBanners {
  readonly events = new TypedEventEmitter<{
    bannerLeft: [notification: MessageTray.Notification];
  }>();
  private injectionManager = new InjectionManager();
  private monitors = new MonitorManager();
  private eventManager: EventManager;
  private cards = new Map<MessageTray.Notification, Card>();
  private piles = new Set<Pile>();
  private originalStyles = new WeakMap<St.Widget, string | null>();
  private queue: Pile[] = [];
  private stacks = new Map<string, Stack>();
  private settingsListener: number;
  private monitorListener: number;
  private shellSignals: Array<{
    actor: { disconnect: (signal: number) => void };
    signal: number;
  }> = [];
  private processing = false;
  private unredirectDisabled = false;
  private panelMonitorIndex = getPanelMonitor()?.index;

  constructor(private settingsManager: SettingsManager) {
    this.eventManager = new EventManager(settingsManager, this);
    this.patchTray();
    this.reconnectSources();
    this.settingsListener = settingsManager.events.on("stackingChanged", () =>
      this.update(),
    );
    this.monitorListener = this.monitors.events.on("changed", () =>
      this.update(),
    );
    this.shellSignals.push(
      {
        actor: Main.sessionMode,
        signal: Main.sessionMode.connect("updated", () => this.update()),
      },
      {
        actor: Main.layoutManager,
        signal: Main.layoutManager.connect("monitors-changed", () =>
          this.update(),
        ),
      },
    );
    for (const actor of [Main.overview, Main.xdndHandler]) {
      const prefix = actor === Main.overview ? "window-" : "";
      for (const event of ["begin", "end", ...(prefix ? ["cancelled"] : [])]) {
        const signal = actor.connect(`${prefix}drag-${event}`, () =>
          this.setDragging(event === "begin"),
        );
        this.shellSignals.push({ actor, signal });
      }
      if (prefix) {
        for (const event of ["begin", "end", "cancelled"]) {
          const signal = actor.connect(`item-drag-${event}`, () =>
            this.setDragging(event === "begin"),
          );
          this.shellSignals.push({ actor, signal });
        }
      }
    }
    const panel = Main.layoutManager.panelBox;
    this.shellSignals.push({
      actor: panel,
      signal: panel.connect("notify::allocation", () => {
        const index = getPanelMonitor()?.index;
        if (index === this.panelMonitorIndex) return;
        this.panelMonitorIndex = index;
        this.update();
      }),
    });
    this.adoptQueue((notification) => this.receive(notification));
    this.update();
  }

  hasBanner(notification: MessageTray.Notification) {
    return (
      this.hasCard(notification) || this.eventManager.hasBanner(notification)
    );
  }

  hasCard(notification: MessageTray.Notification) {
    return this.cards.has(notification);
  }

  isKept(notification: MessageTray.Notification) {
    return this.eventManager.isKept(notification);
  }

  get isCenterOpen() {
    return this.tray._bannerBlocked;
  }

  bannerLeft(notification: MessageTray.Notification) {
    this.events.emit("bannerLeft", notification);
  }

  private get tray() {
    return Main.messageTray as unknown as MessageTray.MessageTrayProto;
  }

  private patchTray() {
    const prototype = MessageTray.MessageTray
      .prototype as unknown as MessageTray.MessageTrayProto;
    const manager = this;
    this.injectionManager.overrideMethod(
      prototype,
      "_onNotificationRequestBanner",
      (original) =>
        function (this: MessageTray.MessageTrayProto, source, notification) {
          if (
            manager.settingsManager.stackingEnabled ||
            manager.cards.size > 0
          ) {
            manager.receive(notification);
          } else {
            original.call(this, source, notification);
          }
        },
    );
    this.injectionManager.overrideMethod(
      prototype,
      "_onNotificationRemoved",
      (original) =>
        function (this: MessageTray.MessageTrayProto, source, notification) {
          const card = manager.cards.get(notification);
          if (card) manager.removeCard(card, false);
          original.call(this, source, notification);
        },
    );
    this.injectionManager.overrideMethod(
      prototype,
      "_updateState",
      (original) =>
        function (this: MessageTray.MessageTrayProto) {
          manager.adoptQueue();
          original.call(this);
          manager.update();
        },
    );
    this.injectionManager.overrideMethod(
      prototype,
      "_removeSource",
      (original) =>
        function (this: MessageTray.MessageTrayProto, source) {
          const processing = manager.processing;
          manager.processing = true;
          try {
            const leaving = (card: Card) => card.notification.source === source;
            for (const pile of [...manager.piles]) {
              if (pile.cards.every(leaving)) {
                manager.removePile(pile, false, true);
                continue;
              }
              for (const card of pile.cards.filter(leaving).reverse())
                manager.removeCard(card, false, true);
            }
            manager.eventManager.sourceLeft(source);
            original.call(this, source);
          } finally {
            manager.processing = processing;
          }
          manager.update();
        },
    );
  }

  private reconnectSources() {
    for (const source of Main.messageTray.getSources()) {
      const trackedSource = source as TraySource;
      trackedSource.disconnectObject(Main.messageTray);
      trackedSource.connectObject(
        "notification-request-banner",
        this.tray._onNotificationRequestBanner.bind(Main.messageTray),
        "notification-removed",
        this.tray._onNotificationRemoved.bind(Main.messageTray),
        "destroy",
        this.tray._removeSource.bind(Main.messageTray, source),
        Main.messageTray,
      );
    }
  }

  private configuration(notification: MessageTray.Notification) {
    const configuration = this.settingsManager.getConfigurationFor(
      settingsApp(notification),
      notification.title,
      notification.body,
    );
    return configuration.enabled
      ? configuration
      : {
          ...DEFAULT_CONFIGURATION,
          enabled: false,
          colors: { ...DEFAULT_CONFIGURATION.colors, enabled: false },
          timeout: {
            ...DEFAULT_CONFIGURATION.timeout,
            enabled: false,
            ignoreIdle: false,
          },
        };
  }

  private bannersAllowed(notification: MessageTray.Notification) {
    return (
      !!notification.source?.policy.enable &&
      (notification.source.policy.showBanners ||
        notification.urgency === MessageTray.Urgency.CRITICAL)
    );
  }

  mayInterrupt(notification: MessageTray.Notification) {
    return (
      !notification.acknowledged &&
      notification.urgency !== MessageTray.Urgency.LOW &&
      this.bannersAllowed(notification)
    );
  }

  private receive(notification: MessageTray.Notification) {
    if (
      this.settingsManager.mergingEnabled ||
      this.eventManager.isAttached(notification)
    )
      this.eventManager.receive(notification);
    else this.request(notification);
  }

  request(notification: MessageTray.Notification) {
    if (notification.acknowledged) return;
    const existing = this.cards.get(notification);
    if (existing) this.refreshCard(existing);
    else if (this.mayInterrupt(notification)) this.present(notification);
  }

  present(notification: MessageTray.Notification) {
    const configuration = this.configuration(notification);
    const layout = configuration.stacking.layout;
    const key = this.stackKey(configuration);
    const groupKey =
      layout === "grouped"
        ? this.settingsManager.getGroupKeyFor(
            settingsApp(notification),
            notification.title ?? "",
            notification.body ?? "",
          )
        : null;
    const source = notification instanceof StandIn ? null : notification.source;
    const app = normalizeAppName(settingsApp(notification));
    const pile =
      (layout === "grouped" &&
        [...this.piles].find(
          (candidate) =>
            candidate.layout === "grouped" &&
            !candidate.removing &&
            (source && candidate.source
              ? candidate.source === source
              : candidate.app === app) &&
            candidate.key === key &&
            candidate.groupKey === groupKey,
        )) ||
      this.createPile(source, app, layout, key, groupKey);
    const card: Card = {
      notification,
      pile,
      bin: null,
      alsoFrom: null,
      signals: [],
      appearance: "",
      headerHidden: false,
    };
    this.cards.set(notification, card);
    card.signals.push(
      notification.connect("destroy", () => this.removeCard(card, false)),
      notification.connect("activated", () => this.removeCard(card, true)),
      notification.connect("notify::acknowledged", () => {
        if (notification.acknowledged && !this.isFront(card))
          this.removeCard(card, false);
      }),
    );
    for (const property of ["title", "body"]) {
      card.signals.push(
        notification.connect_after(`notify::${property}`, () => this.update()),
      );
    }
    if (notification instanceof StandIn) {
      card.signals.push(
        notification.connect("notify::urgency", () => this.updateUrgency(card)),
      );
    }
    this.insertCard(card, configuration);
    if (pile.widget) notification.playSound();
    this.update();
  }

  private createPile(
    source: MessageTray.Source | null,
    app: string,
    layout: StackLayout,
    key: string,
    groupKey: string | null,
  ) {
    const pile: Pile = {
      source,
      app,
      layout,
      key,
      groupKey,
      cards: [],
      widget: null,
      actor: null,
      slot: null,
      stack: null,
      lifecycle: null,
      entrance: 0,
      removing: false,
      appearance: "",
      timeoutSettings: "",
      position: null,
      actorSignals: [],
    };
    this.piles.add(pile);
    this.queue.push(pile);
    return pile;
  }

  private insertionIndex(card: Card, configuration: Configuration) {
    const cards = card.pile.cards;
    const critical = cards.filter(
      ({ notification }) =>
        notification.urgency === MessageTray.Urgency.CRITICAL,
    ).length;
    const newest = configuration.stacking.order === "newest";
    if (card.notification.urgency === MessageTray.Urgency.CRITICAL)
      return newest ? 0 : critical;
    return newest ? critical : cards.length;
  }

  private insertCard(card: Card, configuration: Configuration) {
    const pile = card.pile;
    const index = this.insertionIndex(card, configuration);
    pile.cards.splice(index, 0, card);
    if (!pile.widget) return;
    pile.widget.addCard(this.createBin(card), index);
    if (index === 0) pile.lifecycle?.promote(card.notification);
  }

  private refreshCard(card: Card) {
    const pile = card.pile;
    if (!pile.widget || !pile.lifecycle) {
      card.notification.acknowledged = false;
      return;
    }
    if (this.isFront(card)) {
      card.notification.acknowledged = true;
      pile.removing = false;
      // The pending entrance shows the updated card once it runs.
      if (!pile.entrance) pile.lifecycle.show();
      return;
    }
    const configuration = this.configuration(card.notification);
    if (configuration.stacking.order !== "newest") return;
    this.moveCard(card, configuration);
    card.notification.playSound();
    this.update();
  }

  private moveCard(card: Card, configuration: Configuration) {
    const pile = card.pile;
    pile.cards = pile.cards.filter((candidate) => candidate !== card);
    if (card.bin) pile.widget?.removeCard(card.bin, false);
    card.bin = null;
    card.appearance = "";
    card.headerHidden = false;
    this.insertCard(card, configuration);
  }

  private updateUrgency(card: Card) {
    const { notification, pile } = card;
    if (
      notification.urgency === MessageTray.Urgency.CRITICAL &&
      this.front(pile) !== notification
    )
      this.moveCard(card, this.configuration(notification));
    else if (this.isFront(card)) pile.lifecycle?.promote(notification);
    this.update();
  }

  refresh(standIn: StandIn) {
    const card = this.cards.get(standIn);
    if (card) this.refreshCard(card);
  }

  restartTimer(standIn: StandIn) {
    const card = this.cards.get(standIn);
    if (card && this.isFront(card)) card.pile.lifecycle?.refreshTimeout();
  }

  leave(standIn: StandIn, animate: boolean) {
    const card = this.cards.get(standIn);
    if (card) this.removeCard(card, animate);
  }

  private isFront(card: Card) {
    return (
      !!card.pile.lifecycle &&
      card.pile.lifecycle.notification === card.notification
    );
  }

  private adoptQueue(
    adopt = (notification: MessageTray.Notification) => {
      this.eventManager.withdrawRequest(notification);
      this.request(notification);
    },
  ) {
    if (!this.settingsManager.stackingEnabled || this.processing) return;
    const notifications = this.tray._notificationQueue.splice(0);
    this.processing = true;
    try {
      const notification = this.tray._notification;
      if (
        notification &&
        !this.tray._notificationRemoved &&
        (this.tray._notificationState === MessageTray.State.SHOWN ||
          this.tray._notificationState === MessageTray.State.SHOWING)
      ) {
        this.tray._notificationRemoved = true;
        this.tray._hideNotification(false);
        notification.acknowledged = false;
        adopt(notification);
      }
      for (const notification of notifications) adopt(notification);
    } finally {
      this.processing = false;
    }
    if (notifications.length) Main.messageTray.emit("queue-changed");
  }

  private monitor(configuration: Configuration) {
    return resolveNotificationMonitor(
      this.monitors.monitors,
      configuration.display.monitor,
    );
  }

  private stackKey(configuration: Configuration) {
    const monitor = this.monitor(configuration);
    return `${monitor?.index}:${configuration.display.notificationPosition}:${configuration.display.verticalPosition}`;
  }

  private stackId(configuration: Configuration) {
    return `${this.stackKey(configuration)}:${configuration.stacking.layout}`;
  }

  private front(pile: Pile) {
    return pile.cards[0]?.notification ?? null;
  }

  private update() {
    if (this.processing) return;
    this.adoptQueue();
    this.processing = true;
    try {
      const allowed =
        Main.sessionMode.hasNotifications &&
        !this.tray._bannerBlocked &&
        !!Main.layoutManager.primaryMonitor;
      for (const stack of this.stacks.values()) stack.actor.visible = allowed;
      for (const pile of [...this.piles]) {
        const front = this.front(pile);
        if (!pile.actor || pile.removing || !front) continue;
        if (!allowed) {
          this.removePile(pile, false, true);
          continue;
        }
        const configuration = this.configuration(front);
        const stack = this.getStack(configuration);
        if (pile.stack !== stack) this.place(pile, stack, configuration);
        this.applyAppearance(pile, configuration);
        const timeoutSettings = this.timeoutSettings(front, configuration);
        if (pile.timeoutSettings !== timeoutSettings) {
          pile.timeoutSettings = timeoutSettings;
          pile.lifecycle?.refreshTimeout();
        }
        this.setPosition(pile, configuration);
        pile.lifecycle?.update();
      }
      if (!allowed || this.tray._notification) return;
      this.processQueue();
    } finally {
      this.processing = false;
    }
  }

  private urgency(pile: Pile) {
    return Math.max(
      ...pile.cards.map((card) => card.notification.urgency),
      MessageTray.Urgency.LOW,
    );
  }

  private processQueue() {
    this.queue.sort(
      (first, second) => this.urgency(second) - this.urgency(first),
    );
    const blocked = new Set<string>();
    for (const pile of [...this.queue]) {
      for (const card of [...pile.cards]) {
        if (!this.bannersAllowed(card.notification))
          this.removeCard(card, false, true);
      }
      const front = this.front(pile);
      if (!front) continue;
      const configuration = this.configuration(front);
      const key = this.stackKey(configuration);
      if (blocked.has(key)) continue;
      const monitor = this.monitor(configuration);
      if (
        !monitor ||
        (this.monitors.loading && configuration.display.monitor.connector)
      )
        continue;
      const exempt = pile.cards.some(
        ({ notification }) =>
          notification.urgency === MessageTray.Urgency.CRITICAL ||
          notification.forFeedback,
      );
      if (
        (this.tray._busy ||
          (!configuration.display.enableFullscreen && monitor.inFullscreen)) &&
        !exempt
      )
        continue;
      const stack = this.stacks.get(this.stackId(configuration));
      const occupied = [...this.stacks.entries()].some(
        ([id, candidate]) =>
          candidate !== stack &&
          id.startsWith(`${key}:`) &&
          candidate.container.get_n_children() > 0,
      );
      const visible = [...this.piles].filter(
        (candidate) => candidate.actor && candidate.stack === stack,
      );
      if (occupied || visible.some((candidate) => candidate.removing)) {
        blocked.add(key);
        continue;
      }
      const maximum = Math.min(
        configuration.stacking.maximumVisible,
        ...visible.map((candidate) => {
          const candidateFront = this.front(candidate);
          return candidateFront
            ? this.configuration(candidateFront).stacking.maximumVisible
            : Number.POSITIVE_INFINITY;
        }),
      );
      if (
        visible.length >= maximum ||
        (stack?.layout === "grouped" && !this.fits(visible, monitor.index))
      ) {
        blocked.add(key);
        continue;
      }
      this.show(pile, configuration);
    }
  }

  private fits(visible: Pile[], monitor: number) {
    const widths = visible.map(
      (pile) => pile.slot?.get_preferred_width(-1)[1] ?? 0,
    );
    const total = widths.reduce((sum, width) => sum + width, 0);
    return (
      total + Math.max(0, ...widths) <=
      Main.layoutManager.getWorkAreaForMonitor(monitor).width
    );
  }

  private getStack(configuration: Configuration): Stack {
    const id = this.stackId(configuration);
    const existing = this.stacks.get(id);
    if (existing) return existing;
    const layout = configuration.stacking.layout;
    const actor = new St.Widget({
      layout_manager: new Clutter.BinLayout(),
      reactive: false,
      clip_to_allocation: true,
    });
    const monitor = this.monitor(configuration)?.index ?? -1;
    actor.add_constraint(
      new Layout.MonitorConstraint({ index: monitor, workArea: true }),
    );
    const container = new St.BoxLayout({
      orientation:
        layout === "grouped"
          ? Clutter.Orientation.HORIZONTAL
          : Clutter.Orientation.VERTICAL,
      x_expand: true,
      y_expand: true,
      x_align: HORIZONTAL_ALIGNMENT[configuration.display.notificationPosition],
      y_align: VERTICAL_ALIGNMENT[configuration.display.verticalPosition],
      style: "spacing: 0;",
      reactive: false,
    });
    actor.add_child(container);
    Main.layoutManager.addChrome(actor);
    const stack: Stack = {
      actor,
      container,
      monitor: Math.max(0, monitor),
      layout,
      origin: null,
      reflowUntil: 0,
      signals: [],
    };
    this.stacks.set(id, stack);
    const allocated = actor.connect("notify::allocation", () => {
      const allocation = actor.get_allocation_box();
      if (
        stack.origin &&
        (stack.origin[0] !== allocation.x1 || stack.origin[1] !== allocation.y1)
      ) {
        for (const pile of this.piles) {
          if (pile.stack === stack) pile.slot?.queue_relayout();
        }
      }
      stack.origin = [allocation.x1, allocation.y1];
      this.animateReflow(stack);
    });
    const reflowed = container.connect("notify::allocation", () =>
      this.animateReflow(stack),
    );
    stack.signals = [
      [actor, allocated],
      [container, reflowed],
    ];
    return stack;
  }

  private animateReflow(stack: Stack) {
    for (const pile of this.piles) {
      const actor = pile.actor;
      if (!actor || pile.stack !== stack || !pile.slot?.get_parent()) continue;
      this.clipPile(pile);
      const node = actor.get_theme_node();
      const [slotHorizontal, slotVertical] =
        pile.slot.get_transformed_position();
      const position: [number, number] = [
        slotHorizontal + node.get_margin(St.Side.LEFT),
        slotVertical + node.get_margin(St.Side.TOP),
      ];
      if (!position.every(Number.isFinite)) continue;
      const previous = pile.position;
      pile.position = position;
      if (!previous) continue;
      const [horizontal, vertical] = [
        previous[0] - position[0],
        previous[1] - position[1],
      ];
      if (Math.abs(horizontal) < 1 && Math.abs(vertical) < 1) continue;
      actor.translation_x += horizontal;
      actor.translation_y += vertical;
      actor.ease({
        translation_x: 0,
        translation_y: 0,
        duration: REFLOW_TIME,
        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
      });
    }
  }

  private clipPile(pile: Pile) {
    const { actor, stack, slot } = pile;
    if (!actor?.get_parent() || !stack || !slot?.get_parent()) return;
    const area = Main.layoutManager.getWorkAreaForMonitor(stack.monitor);
    const [slotHorizontal, slotVertical] = slot.get_transformed_position();
    const node = actor.get_theme_node();
    const horizontal =
      slotHorizontal + node.get_margin(St.Side.LEFT) + actor.translation_x;
    const vertical =
      slotVertical + node.get_margin(St.Side.TOP) + actor.translation_y;
    const alignment = pile.lifecycle?.actor.y_align;
    const top = Math.max(
      area.y - vertical,
      alignment === Clutter.ActorAlign.START ||
        alignment === Clutter.ActorAlign.FILL
        ? 0
        : -area.height,
    );
    actor.set_clip(
      area.x - horizontal,
      top,
      area.width,
      Math.max(0, area.y + area.height - vertical - top),
    );
  }

  private slotAlignment(stack: Stack, configuration: Configuration) {
    return stack.layout === "grouped"
      ? {
          x_expand: configuration.display.notificationPosition === "fill",
          y_align: VERTICAL_ALIGNMENT[configuration.display.verticalPosition],
        }
      : { x_expand: true, y_align: Clutter.ActorAlign.FILL };
  }

  private place(pile: Pile, stack: Stack, configuration: Configuration) {
    if (!pile.slot) return;
    const previous = pile.stack;
    pile.position = null;
    pile.slot.get_parent()?.remove_child(pile.slot);
    const alignment = this.slotAlignment(stack, configuration);
    pile.slot.x_expand = alignment.x_expand;
    pile.slot.y_align = alignment.y_align;
    const first =
      stack.layout === "grouped"
        ? configuration.display.notificationPosition === "right"
        : configuration.stacking.direction === "up";
    if (
      stack.container.get_n_children() &&
      (first ||
        stack.layout === "grouped" ||
        configuration.display.verticalPosition === "bottom" ||
        configuration.display.verticalPosition === "center")
    ) {
      stack.reflowUntil = GLib.get_monotonic_time() + REFLOW_TIME * 1000;
    }
    stack.container.insert_child_at_index(pile.slot, first ? 0 : -1);
    pile.stack = stack;
    if (previous && previous !== stack) this.releaseStack(previous);
  }

  private show(pile: Pile, configuration: Configuration) {
    const front = this.front(pile);
    if (!front) return;
    const widget = new NotificationPile({ x_expand: true });
    pile.widget = widget;
    for (const [index, card] of pile.cards.entries())
      widget.addCard(this.createBin(card), index);
    widget.restacked = () => this.applyCardAppearances(pile);
    // The lifecycle sounds the front card; the others waited in the queue.
    for (const card of pile.cards) {
      if (card.notification !== front) card.notification.playSound();
    }
    const lifecycle = new BannerLifecycle(
      this.settingsManager,
      front,
      widget,
      () => this.removePile(pile, false),
      () => this.hiding(pile),
    );
    const actor = new St.Bin({
      child: lifecycle.actor,
      reactive: false,
    }) as PileActor;
    const stack = this.getStack(configuration);
    pile.actor = actor;
    pile.slot = createNotificationSlot(
      actor,
      this.slotAlignment(stack, configuration),
    );
    pile.lifecycle = lifecycle;
    this.setPosition(pile, configuration);
    pile.timeoutSettings = this.timeoutSettings(front, configuration);
    pile.actorSignals = [
      actor.connect("notify::allocation", () => {
        if (pile.stack) this.animateReflow(pile.stack);
      }),
      actor.connect("notify::translation-x", () => this.clipPile(pile)),
      actor.connect("notify::translation-y", () => this.clipPile(pile)),
    ];
    this.queue = this.queue.filter((queued) => queued !== pile);
    this.place(pile, stack, configuration);
    this.applyAppearance(pile, configuration);
    Main.layoutManager.addChrome(actor);
    this.setUnredirect(true);
    const delay = Math.max(
      0,
      ((pile.stack?.reflowUntil ?? 0) - GLib.get_monotonic_time()) / 1000,
    );
    if (delay > 0) {
      pile.entrance = GLib.timeout_add(
        GLib.PRIORITY_DEFAULT,
        Math.ceil(delay),
        () => {
          pile.entrance = 0;
          lifecycle.show();
          return GLib.SOURCE_REMOVE;
        },
      );
    } else lifecycle.show();
  }

  private setPosition(pile: Pile, configuration: Configuration) {
    const position = configuration.display.verticalPosition;
    pile.lifecycle?.setPosition(position);
    if (pile.widget) pile.widget.upward = position === "bottom";
  }

  private hiding(pile: Pile) {
    if (pile.removing) return true;
    const dismissed = pile.lifecycle?.consumeDismissal() ?? false;
    if (pile.layout === "grouped" && pile.widget) {
      if (pile.widget.expanded && !dismissed) {
        pile.widget.collapse();
        pile.lifecycle?.refreshTimeout();
        return false;
      }
      const front = pile.cards[0];
      if (front && pile.cards.length > 1) {
        this.removeCard(front, true);
        return false;
      }
    }
    this.startLeaving(pile);
    return true;
  }

  private startLeaving(pile: Pile) {
    pile.removing = true;
    for (const { notification } of pile.cards) {
      if (notification instanceof StandIn)
        this.eventManager.bannerLeaving(notification);
    }
  }

  private createMessage(card: Card) {
    const message = new (
      MessageList as unknown as MessageNamespace
    ).NotificationMessage(card.notification);
    message.can_focus = false;
    message.add_style_class_name("notification-banner");
    message._header.expandButton.hide();
    message.connect_after("close", () => this.removeCard(card, true));
    if (card.notification instanceof StandIn) {
      card.alsoFrom = new AlsoFrom(card.notification);
      message._header.insert_child_below(
        card.alsoFrom,
        message._header.expandButton,
      );
    }
    return message;
  }

  private createBin(card: Card) {
    const bin = new St.Bin({
      child: this.createMessage(card),
      x_expand: true,
    }) as PileCard;
    card.bin = bin;
    return bin;
  }

  private applyAppearance(pile: Pile, configuration: Configuration) {
    const actor = pile.actor;
    if (!actor) return;
    const margins = JSON.stringify([
      configuration.enabled,
      configuration.margins,
    ]);
    if (pile.appearance !== margins) {
      pile.appearance = margins;
      if (!this.originalStyles.has(actor))
        this.originalStyles.set(actor, actor.get_style());
      const original = this.originalStyles.get(actor) ?? null;
      const { enabled, top, bottom, left, right } = configuration.margins;
      const style = `margin-top: ${top}px; margin-bottom: ${bottom}px; margin-left: ${left}px; margin-right: ${right}px;`;
      actor.set_style(
        configuration.enabled && enabled
          ? original
            ? `${original.replace(/;\s*$/, "")}; ${style}`
            : style
          : original,
      );
    }
    this.applyCardAppearances(pile);
  }

  private applyCardAppearances(pile: Pile) {
    for (const card of pile.cards) this.applyCardAppearance(card);
    pile.slot?.queue_relayout();
  }

  private applyCardAppearance(card: Card) {
    const bin = card.bin;
    if (!bin) return;
    const { notification } = card;
    const configuration = this.configuration(notification);
    setNotificationBodyHidden(
      resolveBannerWidgets(bin.child),
      configuration.enabled && configuration.content.hideBody,
    );
    const hidden =
      configuration.enabled &&
      this.settingsManager.shouldHideAppTitleRowFor(
        settingsApp(notification),
        notification.title ?? "",
        notification.body ?? "",
      );
    const shade =
      Object.entries(STACK_SHADES).find(([state]) =>
        bin.child.has_style_pseudo_class(state),
      )?.[1] ?? 0;
    const appearance = JSON.stringify([
      configuration.enabled,
      configuration.colors,
      hidden,
      shade,
    ]);
    if (card.appearance === appearance) return;
    card.appearance = appearance;
    if (card.headerHidden && !hidden) {
      const previous = bin.child;
      const message = this.createMessage(card);
      for (const state of Object.keys(STACK_SHADES)) {
        if (previous.has_style_pseudo_class(state))
          message.add_style_pseudo_class(state);
      }
      if (previous.expanded) message.expand(false);
      if (
        Object.keys(STACK_SHADES).some((state) =>
          message.has_style_pseudo_class(state),
        )
      )
        hideStackedContent(message);
      bin.set_child(message);
      previous.destroy();
      card.headerHidden = false;
      setNotificationBodyHidden(
        resolveBannerWidgets(message),
        configuration.enabled && configuration.content.hideBody,
      );
    }
    const widgets = resolveBannerWidgets(bin.child);
    for (const widget of [
      widgets.container,
      widgets.source,
      widgets.time,
      widgets.title,
      widgets.body,
    ]) {
      if (!widget) continue;
      if (!this.originalStyles.has(widget)) {
        this.originalStyles.set(widget, widget.get_style());
      } else {
        const original = this.originalStyles.get(widget) ?? null;
        if (widget.get_style() !== original) widget.set_style(original);
      }
    }
    if (configuration.colors.enabled) {
      applyNotificationTheme(widgets, {
        ...configuration.colors.theme,
        backgroundColor: shadeBackground(
          configuration.colors.theme.backgroundColor,
          shade,
        ),
      });
    }
    if (hidden && !card.headerHidden)
      card.headerHidden = hideBannerAppTitleRow(bin);
    card.alsoFrom?.setAppearance(
      hidden,
      configuration.colors.enabled
        ? makeColorStyle(configuration.colors.theme.timeColor)
        : "",
    );
  }

  private timeoutSettings(
    notification: MessageTray.Notification,
    configuration: Configuration,
  ) {
    return JSON.stringify([configuration.timeout, notification.urgency]);
  }

  private removeCard(card: Card, animate: boolean, preserve = false) {
    if (!this.cards.has(card.notification)) return;
    const pile = card.pile;
    if (pile.cards.length === 1 && pile.cards[0] === card && pile.widget) {
      this.removePile(pile, animate, preserve);
      return;
    }
    const front = this.isFront(card);
    this.releaseCard(card, preserve);
    pile.cards = pile.cards.filter((candidate) => candidate !== card);
    if (card.bin) pile.widget?.removeCard(card.bin, animate);
    card.bin = null;
    const next = this.front(pile);
    if (front && next) pile.lifecycle?.promote(next);
    if (!pile.cards.length) this.removePile(pile, false, preserve);
    this.update();
  }

  private releaseCard(card: Card, preserve: boolean) {
    this.cards.delete(card.notification);
    for (const signal of card.signals) card.notification.disconnect(signal);
    card.signals = [];
    if (card.notification instanceof StandIn) {
      this.eventManager.bannerGone(card.notification, preserve);
      return;
    }
    if (
      !preserve &&
      card.bin &&
      card.notification.isTransient &&
      card.notification.source?.notifications.includes(card.notification)
    ) {
      card.notification.destroy(
        MessageTray.NotificationDestroyedReason.EXPIRED,
      );
    }
    this.bannerLeft(card.notification);
  }

  private removePile(pile: Pile, animate: boolean, preserve = false) {
    if (!this.piles.has(pile)) return;
    if (animate && pile.lifecycle && !pile.entrance) {
      if (pile.removing) return;
      this.startLeaving(pile);
      pile.lifecycle.hide(true);
      return;
    }
    this.piles.delete(pile);
    this.queue = this.queue.filter((queued) => queued !== pile);
    if (pile.stack && pile.stack.container.get_n_children() > 1) {
      pile.stack.reflowUntil = GLib.get_monotonic_time() + REFLOW_TIME * 1000;
    }
    const cards = pile.cards;
    pile.cards = [];
    for (const card of cards) {
      if (this.cards.get(card.notification) === card)
        this.releaseCard(card, preserve);
    }
    this.destroyPile(pile);
    if (pile.stack) this.releaseStack(pile.stack);
    this.update();
    if (![...this.piles].some((remaining) => remaining.actor))
      this.setUnredirect(false);
  }

  private destroyPile(pile: Pile) {
    if (pile.entrance) GLib.source_remove(pile.entrance);
    pile.entrance = 0;
    if (pile.widget) pile.widget.restacked = null;
    pile.lifecycle?.dispose();
    for (const signal of pile.actorSignals) pile.actor?.disconnect(signal);
    pile.actorSignals = [];
    pile.slot?.destroy();
    if (pile.actor) Main.layoutManager.removeChrome(pile.actor);
    pile.actor?.destroy();
    pile.widget = null;
    pile.lifecycle = null;
    pile.slot = null;
    pile.actor = null;
  }

  private destroyStack(stack: Stack) {
    for (const [actor, signal] of stack.signals) actor.disconnect(signal);
    stack.signals = [];
    Main.layoutManager.removeChrome(stack.actor);
    stack.actor.destroy();
  }

  private releaseStack(stack: Stack) {
    if (stack.container.get_n_children()) return;
    for (const [id, candidate] of this.stacks) {
      if (candidate !== stack) continue;
      this.stacks.delete(id);
      this.destroyStack(stack);
      break;
    }
  }

  private setDragging(dragging: boolean) {
    for (const pile of this.piles) {
      if (pile.actor) Shell.util_set_hidden_from_pick(pile.actor, dragging);
    }
  }

  private setUnredirect(disabled: boolean) {
    if (this.unredirectDisabled === disabled) return;
    this.unredirectDisabled = disabled;
    if (disabled) global.compositor.disable_unredirect();
    else global.compositor.enable_unredirect();
  }

  dispose() {
    this.settingsManager.events.off(this.settingsListener);
    this.monitors.events.off(this.monitorListener);
    this.monitors.dispose();
    for (const { actor, signal } of this.shellSignals) actor.disconnect(signal);
    this.shellSignals = [];
    this.injectionManager.clear();
    this.reconnectSources();
    // Cards that never got a banner go back to the tray; shown transient
    // ones expire as they would when the tray hides their banner.
    const pending = this.eventManager.unidentified.filter((notification) =>
      this.mayInterrupt(notification),
    );
    for (const card of [...this.cards.values()]) {
      const { notification } = card;
      const shown = notification.acknowledged;
      if (notification instanceof StandIn) {
        for (const signal of card.signals) notification.disconnect(signal);
        if (!shown) pending.push(notification.header);
        continue;
      }
      this.releaseCard(card, !shown);
      if (!shown && notification.source?.notifications.includes(notification))
        pending.push(notification);
    }
    const piles = [...this.piles];
    this.piles.clear();
    this.queue = [];
    for (const pile of piles) this.destroyPile(pile);
    this.cards.clear();
    this.eventManager.dispose();
    for (const stack of this.stacks.values()) this.destroyStack(stack);
    this.stacks.clear();
    this.setUnredirect(false);
    const queue = this.tray._notificationQueue;
    queue.push(
      ...pending.filter((notification) => !queue.includes(notification)),
    );
    queue.sort((first, second) => second.urgency - first.urgency);
    Main.messageTray.emit("queue-changed");
    this.tray._updateState();
  }
}
