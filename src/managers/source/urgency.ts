import * as MessageTray from "resource:///org/gnome/shell/ui/messageTray.js";
import type { Configuration, SettingsManager } from "../../utils/settings.js";
import type { AddNotificationHook, SourceManager } from "./manager.js";

const ownUrgencies = new WeakMap<
  MessageTray.Notification,
  MessageTray.Urgency
>();

export function ownUrgency(notification: MessageTray.Notification) {
  return ownUrgencies.get(notification) ?? notification.urgency;
}

export function neverTimesOut({ enabled, timeout }: Configuration) {
  return enabled && timeout.enabled && timeout.notificationTimeout === 0;
}

export class UrgencyAdapter {
  constructor(private settingsManager: SettingsManager) {}

  createHook(): AddNotificationHook {
    const settingsManager = this.settingsManager;

    return (_addNotification, notification, _context) => {
      const sourceTitle = notification.source?.title ?? "UNK_SRC";
      const configuration = settingsManager.getConfigurationFor(
        sourceTitle,
        notification.title ?? "",
        notification.body ?? "",
      );

      ownUrgencies.delete(notification);

      if (!configuration.enabled) {
        return;
      }

      if (neverTimesOut(configuration)) {
        ownUrgencies.set(
          notification,
          configuration.urgency.alwaysNormalUrgency
            ? MessageTray.Urgency.NORMAL
            : notification.urgency,
        );
        notification.urgency = MessageTray.Urgency.CRITICAL;
      } else if (configuration.urgency.alwaysNormalUrgency) {
        notification.urgency = MessageTray.Urgency.NORMAL;
      }
    };
  }

  register(manager: SourceManager): void {
    manager.registerAddNotificationHook(this.createHook());
  }
}
