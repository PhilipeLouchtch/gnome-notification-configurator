import { InjectionManager } from "resource:///org/gnome/shell/extensions/extension.js";
import {
  Action,
  Notification,
  NotificationDestroyedReason,
  Source,
} from "resource:///org/gnome/shell/ui/messageTray.js";

export type NotificationReports = {
  opened: (notification: Notification) => void;
  dismissed: (notification: Notification) => void;
  withdrawn: (notification: Notification) => void;
  edited: (notification: Notification) => void;
  seen: (notification: Notification) => void;
  appChanged: (notification: Notification) => void;
};

const EDIT_SIGNALS = [
  "notify::title",
  "notify::body",
  "notify::use-body-markup",
  "notify::gicon",
  "notify::sound",
  "notify::urgency",
  "action-added",
  "action-removed",
];

export class NotificationWatcher {
  private injectionManager = new InjectionManager();
  private watched = new Map<
    Notification,
    Array<[Notification | Source, number]>
  >();
  private openedSource: Source | null = null;

  constructor(private reports: NotificationReports) {
    this.overrideOpening();
    this.overrideButtons();
    this.overrideAppOpening();
    this.overrideDestruction();
  }

  watch(notification: Notification) {
    const signals: Array<[Notification | Source, number]> = [];
    for (const signal of EDIT_SIGNALS) {
      signals.push([
        notification,
        notification.connect(signal, () => this.reports.edited(notification)),
      ]);
    }
    signals.push([
      notification,
      notification.connect("notify::acknowledged", () => {
        if (notification.acknowledged) this.reports.seen(notification);
      }),
    ]);
    const { source } = notification;
    if (source) {
      for (const property of ["title", "icon"]) {
        signals.push([
          source,
          source.connect(`notify::${property}`, () =>
            this.reports.appChanged(notification),
          ),
        ]);
      }
    }
    this.watched.set(notification, signals);
  }

  unwatch(notification: Notification) {
    for (const [emitter, signal] of this.watched.get(notification) ?? [])
      emitter.disconnect(signal);
    this.watched.delete(notification);
  }

  private overrideOpening() {
    const { reports } = this;
    this.injectionManager.overrideMethod(
      Notification.prototype,
      "activate",
      (original) =>
        function (this: Notification) {
          reports.opened(this);
          original.call(this);
        },
    );
  }

  private overrideButtons() {
    const { reports, watched } = this;
    this.injectionManager.overrideMethod(
      Action.prototype,
      "activate",
      (original) =>
        function (this: Action) {
          const pressed = [...watched.keys()].find((notification) =>
            notification.actions.includes(this),
          );
          if (pressed && !pressed.resident) reports.opened(pressed);
          original.call(this);
        },
    );
  }

  private overrideAppOpening() {
    const watcher = this;
    this.injectionManager.overrideMethod(
      Source.prototype,
      "destroyNonResidentNotifications",
      (original) =>
        function (this: Source) {
          watcher.openedSource = this;
          try {
            original.call(this);
          } finally {
            watcher.openedSource = null;
          }
        },
    );
  }

  private overrideDestruction() {
    const watcher = this;
    this.injectionManager.overrideMethod(
      Notification.prototype,
      "destroy",
      (original) =>
        function (
          this: Notification,
          reason = NotificationDestroyedReason.DISMISSED,
        ) {
          const source = this.source as
            | (Source & { _inDestruction?: boolean })
            | null;
          if (
            reason === NotificationDestroyedReason.DISMISSED &&
            !source?._inDestruction &&
            (!source || source !== watcher.openedSource)
          )
            watcher.reports.dismissed(this);
          else watcher.reports.withdrawn(this);
          original.call(this, reason);
        },
    );
  }

  dispose() {
    this.injectionManager.clear();
    for (const notification of this.watched.keys()) this.unwatch(notification);
  }
}
