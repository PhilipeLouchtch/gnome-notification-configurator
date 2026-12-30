import GObject from "gi://GObject";
import {
  type Action,
  Notification,
  NotificationDestroyedReason,
  Source,
  type Urgency,
} from "resource:///org/gnome/shell/ui/messageTray.js";
import { TypedEventEmitter } from "../utils/event-emitter.js";

export type BannerReports = {
  opened: (notification: Notification) => void;
  buttonPressed: (button: Action) => void;
  dismissed: () => void;
  seen: () => void;
};

const StandInSource = GObject.registerClass(
  class StandInSource extends Source {
    private header: Source | null = null;

    constructor() {
      super();
      const { policy } = this;
      Object.defineProperty(this, "policy", {
        get: () => this.header?.policy ?? policy,
      });
    }

    follow(header: Source) {
      this.header = header;
      this.title = header.title;
      this.icon = header.icon;
    }

    release() {
      this.header = null;
      this.destroy(NotificationDestroyedReason.EXPIRED);
    }
  },
);

function presentation(notification: Notification) {
  return {
    title: notification.title,
    body: notification.body,
    useBodyMarkup: notification.useBodyMarkup,
    gicon: notification.gicon,
    sound: notification.sound,
    forFeedback: notification.forFeedback,
  };
}

export const StandIn = GObject.registerClass(
  class StandIn extends Notification {
    readonly events = new TypedEventEmitter<{ appsChanged: [] }>();
    firstApp: string;
    attached: Notification[];
    private buttons: Action[] = [];
    private bannerSource: InstanceType<typeof StandInSource>;
    private reports: BannerReports;
    private seenSignal: number;

    constructor(notification: Notification, reports: BannerReports) {
      const source = new StandInSource();
      super({
        source,
        ...presentation(notification),
        datetime: notification.datetime,
        urgency: notification.urgency,
        resident: true,
      });
      this.firstApp = notification.source?.title ?? "";
      this.attached = [notification];
      this.bannerSource = source;
      this.reports = reports;
      this.seenSignal = this.connect("notify::acknowledged", () => {
        if (this.acknowledged) reports.seen();
      });
      this.follow([notification]);
    }

    get header() {
      return this.attached[0];
    }

    follow(attached: Notification[]) {
      this.attached = [...attached];
      const source = this.header.source;
      if (source) this.bannerSource.follow(source);
      this.followButtons();
      this.events.emit("appsChanged");
    }

    followButtons() {
      const { actions } = this.header;
      if (
        actions.length === this.buttons.length &&
        actions.every((button, index) => button === this.buttons[index])
      )
        return;
      this.buttons = [...actions];
      this.clearActions();
      for (const button of actions)
        this.addAction(button.label, () => this.reports.buttonPressed(button));
    }

    show(notification: Notification) {
      this.set(presentation(notification));
    }

    changeUrgency(urgency: Urgency) {
      if (this.urgency === urgency) return;
      const datetime = this.datetime.add_seconds(0);
      this.urgency = urgency;
      if (datetime) this.datetime = datetime;
    }

    open(notification: Notification) {
      this.reports.opened(notification);
    }

    activate() {
      this.open(this.header);
    }

    destroy() {
      this.reports.dismissed();
    }

    release() {
      this.disconnect(this.seenSignal);
      super.destroy(NotificationDestroyedReason.EXPIRED);
      this.bannerSource.release();
    }
  },
);

export type StandIn = InstanceType<typeof StandIn>;

export function settingsApp(notification: Notification) {
  return notification instanceof StandIn
    ? notification.firstApp
    : (notification.source?.title ?? "");
}
