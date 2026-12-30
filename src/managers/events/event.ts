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
  isKept = false;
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

  get canBeHandled() {
    return this.isUp || !this.isHandled;
  }

  get isSeen() {
    return this.standIn.acknowledged;
  }

  get persistent() {
    return this.attached.filter((notification) => notification.resident);
  }

  canJoin(hash: string, app: string) {
    return this.hash === hash && !this.apps.has(app);
  }

  attach(notification: Notification) {
    this.attached.push(notification);
    this.standIn.follow(this.attached);
  }

  detach(notification: Notification) {
    this.attached = this.attached.filter(
      (candidate) => candidate !== notification,
    );
    if (this.isUp && this.attached.length) this.standIn.follow(this.attached);
  }

  keep() {
    this.isKept = true;
    this.standIn.changeUrgency(Urgency.CRITICAL);
  }

  renew(notification: Notification, hash: string | null) {
    this.hash = hash;
    this.apps = new Set([appOf(notification)]);
    this.isHandled = false;
    this.staysCritical = false;
  }

  updateUrgency(urgency: Urgency) {
    if (this.isMerged) {
      if (urgency !== Urgency.CRITICAL) return;
      this.staysCritical = true;
    }
    this.standIn.changeUrgency(
      this.staysCritical || this.isKept ? Urgency.CRITICAL : urgency,
    );
  }
}
