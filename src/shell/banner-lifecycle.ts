import Clutter from "gi://Clutter";
import St from "gi://St";
import * as Main from "resource:///org/gnome/shell/ui/main.js";
import * as MessageTray from "resource:///org/gnome/shell/ui/messageTray.js";
import type { SettingsManager, VerticalPosition } from "../utils/settings.js";
import { settingsApp } from "./stand-in.js";

export type BannerContent = St.Widget & {
  expanded: boolean;
  expand: (animate: boolean) => void;
};

type FocusGrabber = {
  grabFocus: () => void;
  ungrabFocus: () => void;
};

type Lifecycle = St.Widget &
  MessageTray.MessageTrayProto & {
    ease: (parameters: Record<string, unknown>) => void;
    idleMonitor: typeof Main.messageTray.idleMonitor;
    _notificationTimeoutId: number;
    _notificationLeftTimeoutId: number;
    _notificationExpired: boolean;
    _pointerInNotification: boolean;
    _notificationHovered: boolean;
    _useLongerNotificationLeftTimeout: boolean;
    _showNotificationMouseX: number;
    _showNotificationMouseY: number;
    _lastSeenMouseX: number;
    _lastSeenMouseY: number;
    _notificationLeftMouseX: number;
    _notificationLeftMouseY: number;
    _notificationFocusGrabber: FocusGrabber;
    _notificationTimeout: () => void;
    _onNotificationHoverChanged: () => void;
    _onNotificationLeftTimeout: () => void;
    _onIdleMonitorBecameActive: () => void;
    _expireNotification: () => void;
    _expandBanner: (automatic: boolean) => void;
    _ensureBannerFocused: () => void;
  };

const NATIVE_LIFECYCLE = MessageTray.MessageTray
  .prototype as unknown as Lifecycle;
const UPDATE_STATE = NATIVE_LIFECYCLE._updateState;
const ALIGNMENT: Record<VerticalPosition, Clutter.ActorAlign> = {
  fill: Clutter.ActorAlign.FILL,
  top: Clutter.ActorAlign.START,
  center: Clutter.ActorAlign.CENTER,
  bottom: Clutter.ActorAlign.END,
};

export class BannerLifecycle {
  readonly actor: Lifecycle;
  private idleWatch = 0;
  private signals: number[];
  private started = false;

  constructor(
    private settingsManager: SettingsManager,
    notification: MessageTray.Notification,
    content: BannerContent,
    private hidden: () => void,
    private hiding: () => boolean,
  ) {
    const actor = new St.Widget({
      layout_manager: new Clutter.BinLayout(),
      reactive: true,
      track_hover: true,
      x_expand: true,
      opacity: 0,
    }) as Lifecycle;
    this.actor = actor;
    actor.add_child(content);
    actor._bannerBin = actor;
    actor._banner = content as unknown as NonNullable<Lifecycle["_banner"]>;
    actor._notification = notification;
    actor._notificationQueue = [];
    actor._notificationState = MessageTray.State.HIDDEN;
    actor._notificationTimeoutId = 0;
    actor._notificationLeftTimeoutId = 0;
    actor._notificationRemoved = false;
    actor._notificationExpired = false;
    actor._pointerInNotification = false;
    actor._notificationHovered = false;
    actor._useLongerNotificationLeftTimeout = false;
    actor._updatingState = false;
    actor.idleMonitor = Main.messageTray.idleMonitor;
    const focusGrabber = Object.getPrototypeOf(
      (Main.messageTray as unknown as Lifecycle)._notificationFocusGrabber,
    ).constructor as new (
      actor: St.Widget,
    ) => FocusGrabber;
    actor._notificationFocusGrabber = new focusGrabber(actor);

    actor._updateState = () => this.update();
    actor._showNotification = () => {};
    actor._hideNotificationCompleted = () => {
      actor._notificationState = MessageTray.State.HIDDEN;
      this.hidden();
    };
    actor._hideNotification = (animate) => {
      if (this.hiding()) this.conceal(animate);
    };
    actor._updateShowingNotification = () =>
      NATIVE_LIFECYCLE._updateShowingNotification.call(actor);
    actor._showNotificationCompleted = () =>
      NATIVE_LIFECYCLE._showNotificationCompleted.call(actor);
    actor._updateNotificationTimeout = (timeout) =>
      NATIVE_LIFECYCLE._updateNotificationTimeout.call(actor, timeout);
    actor._resetNotificationLeftTimeout = () =>
      NATIVE_LIFECYCLE._resetNotificationLeftTimeout.call(actor);
    actor._notificationTimeout = () =>
      NATIVE_LIFECYCLE._notificationTimeout.call(actor);
    actor._onNotificationHoverChanged = () =>
      NATIVE_LIFECYCLE._onNotificationHoverChanged.call(actor);
    actor._onNotificationLeftTimeout = () =>
      NATIVE_LIFECYCLE._onNotificationLeftTimeout.call(actor);
    actor._onIdleMonitorBecameActive = () => {
      this.idleWatch = 0;
      NATIVE_LIFECYCLE._onIdleMonitorBecameActive.call(actor);
    };
    actor._expireNotification = () =>
      NATIVE_LIFECYCLE._expireNotification.call(actor);
    actor._expandBanner = (automatic) =>
      NATIVE_LIFECYCLE._expandBanner.call(actor, automatic);
    actor._ensureBannerFocused = () =>
      NATIVE_LIFECYCLE._ensureBannerFocused.call(actor);
    this.signals = [
      actor.connect("notify::hover", () => actor._onNotificationHoverChanged()),
      // The tray binds Escape on its class; this actor is a plain widget.
      actor.connect(
        "key-release-event",
        (_actor: St.Widget, event: Clutter.Event) => {
          if (event.get_key_symbol() !== Clutter.KEY_Escape)
            return Clutter.EVENT_PROPAGATE;
          actor._expireNotification();
          return Clutter.EVENT_STOP;
        },
      ),
    ];
  }

  show() {
    const actor = this.actor;
    const notification = actor._notification;
    if (!notification) return;
    if (!this.started) {
      this.started = true;
      actor._userActiveWhileNotificationShown =
        actor.idleMonitor.get_idletime() <= 1000;
      if (!actor._userActiveWhileNotificationShown) {
        this.idleWatch = actor.idleMonitor.add_user_active_watch(
          actor._onIdleMonitorBecameActive,
        );
      }
      const [pointerX, pointerY] = global.get_pointer();
      actor._showNotificationMouseX = pointerX;
      actor._showNotificationMouseY = pointerY;
      actor._lastSeenMouseX = pointerX;
      actor._lastSeenMouseY = pointerY;
      actor._resetNotificationLeftTimeout();
      actor.y =
        actor.y_align === Clutter.ActorAlign.START ||
        actor.y_align === Clutter.ActorAlign.FILL
          ? -actor.get_preferred_height(-1)[1]
          : 0;
    }
    actor.show();
    actor._updateShowingNotification();
  }

  setPosition(position: VerticalPosition) {
    this.actor.y_align = ALIGNMENT[position];
  }

  update() {
    const actor = this.actor;
    const notification = actor._notification;
    if (!this.started || !notification) return;
    const tray = Main.messageTray as unknown as Lifecycle;
    if (tray._busy && !actor._busy) actor._updateNotificationTimeout(0);
    actor._busy = tray._busy;
    actor._bannerBlocked = tray._bannerBlocked;
    const configuration = this.settingsManager.getConfigurationFor(
      settingsApp(notification),
      notification.title,
      notification.body,
    );
    if (
      configuration.enabled &&
      configuration.timeout.enabled &&
      configuration.timeout.ignoreIdle
    ) {
      actor._userActiveWhileNotificationShown = true;
    }
    UPDATE_STATE.call(actor);
  }

  hide(animate: boolean) {
    this.conceal(animate);
  }

  private conceal(animate: boolean) {
    this.actor._updateNotificationTimeout(0);
    NATIVE_LIFECYCLE._hideNotification.call(this.actor, animate);
  }

  refreshTimeout() {
    if (this.actor._notificationState !== MessageTray.State.SHOWN) return;
    this.actor._updateNotificationTimeout(0);
    this.actor._showNotificationCompleted();
    this.update();
  }

  /** Whether the user dismissed the front card (Escape); clears the request. */
  consumeDismissal() {
    const dismissed = this.actor._notificationExpired;
    this.actor._notificationExpired = false;
    return dismissed;
  }

  get notification() {
    return this.actor._notification;
  }

  promote(notification: MessageTray.Notification) {
    const actor = this.actor;
    actor._notification = notification;
    if (!this.started) return;
    notification.acknowledged = true;
    if (
      notification.urgency === MessageTray.Urgency.CRITICAL ||
      notification.source?.policy.forceExpanded
    )
      actor._expandBanner(true);
    this.refreshTimeout();
  }

  dispose() {
    this.actor._updateNotificationTimeout(0);
    this.actor._resetNotificationLeftTimeout();
    if (this.idleWatch) this.actor.idleMonitor.remove_watch(this.idleWatch);
    this.idleWatch = 0;
    for (const signal of this.signals) this.actor.disconnect(signal);
    this.signals = [];
    this.actor._notificationFocusGrabber.ungrabFocus();
    this.actor._notification = null;
    this.actor._notificationState = MessageTray.State.HIDDEN;
    this.actor.remove_all_transitions();
  }
}
