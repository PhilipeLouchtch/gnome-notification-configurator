import {
  type Notification,
  Urgency,
} from "resource:///org/gnome/shell/ui/messageTray.js";
import { type BannerReports, StandIn } from "../../shell/stand-in.js";
import { normalizeAppName } from "../../utils/grouping.js";

export function appOf(notification: Notification) {
  return normalizeAppName(notification.source?.title ?? "");
}

export class NotificationEvent {
  readonly standIn: StandIn;
  apps: Set<string>;
  attached: Notification[];
  isUp = true;
  isHandled = false;
  private staysCritical = false;

  constructor(
    notification: Notification,
    public hash: string | null,
    reports: BannerReports,
  ) {
    this.apps = new Set([appOf(notification)]);
    this.attached = [notification];
    this.standIn = new StandIn(notification, reports);
  }

  get isMerged() {
    return this.attached.length > 1;
  }

  get isKept() {
    return this.isUp && this.isHandled;
  }

  get isSeen() {
    return this.standIn.acknowledged;
  }

  get persistent() {
    return this.attached.filter((notification) => notification.resident);
  }

  isAbout(hash: string, app: string) {
    return this.hash === hash && !this.apps.has(app);
  }

  attach(notification: Notification) {
    this.attached.push(notification);
    this.standIn.follow(this.attached);
    this.updateUrgency(notification);
  }

  detach(notification: Notification) {
    this.attached = this.attached.filter(
      (candidate) => candidate !== notification,
    );
    if (this.isUp && this.attached.length) this.standIn.follow(this.attached);
  }

  keep() {
    this.isHandled = true;
    this.standIn.changeUrgency(Urgency.CRITICAL);
  }

  renew(notification: Notification, hash: string | null) {
    this.hash = hash;
    this.apps = new Set([appOf(notification)]);
    this.staysCritical = false;
    this.standIn.firstApp = notification.source?.title ?? "";
  }

  updateUrgency(notification: Notification) {
    if (this.isMerged) {
      if (notification.urgency !== Urgency.CRITICAL) return;
      this.staysCritical = true;
    }
    this.standIn.changeUrgency(
      this.staysCritical || this.isHandled
        ? Urgency.CRITICAL
        : notification.urgency,
    );
  }
}
