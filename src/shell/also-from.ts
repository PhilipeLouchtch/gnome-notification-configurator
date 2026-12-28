import Clutter from "gi://Clutter";
import GObject from "gi://GObject";
import Gio from "gi://Gio";
import St from "gi://St";
import { gettext as _ } from "resource:///org/gnome/shell/extensions/extension.js";
import * as Main from "resource:///org/gnome/shell/ui/main.js";
import type { Notification } from "resource:///org/gnome/shell/ui/messageTray.js";
import type { StandIn } from "./stand-in.js";

const ICON_SIZE = 16;
const FADE_TIME = 200;
const TOOLTIP_OFFSET = 4;
const BUTTON_STYLE = "padding: 4px; border-radius: 99px;";
const HOVER_STYLE = `${BUTTON_STYLE} background-color: rgba(255, 255, 255, 0.3);`;

type AppIcon = {
  button: St.Button;
  icon: St.Icon;
  hoverSignal: number;
};

export const AlsoFrom = GObject.registerClass(
  class AlsoFrom extends St.BoxLayout {
    private icons = new Map<Notification, AppIcon>();
    private label = new St.Label({
      style_class: "event-time",
      y_align: Clutter.ActorAlign.CENTER,
    });
    private pointed: Notification | null = null;
    private tooltip: St.Label | null = null;
    private labelStyle = "";
    private titleRowHidden = false;
    private standIn: StandIn;

    constructor(standIn: StandIn) {
      super({ y_align: Clutter.ActorAlign.CENTER, style: "spacing: 2px;" });
      this.standIn = standIn;
      this.add_child(this.label);
      const listener = standIn.events.on("appsChanged", () =>
        this.refresh(true),
      );
      this.connect("destroy", () => {
        standIn.events.off(listener);
        for (const { button, hoverSignal } of this.icons.values())
          button.disconnect(hoverSignal);
        this.hideTooltip();
      });
      this.refresh(false);
    }

    setAppearance(titleRowHidden: boolean, labelStyle: string) {
      this.titleRowHidden = titleRowHidden;
      this.labelStyle = labelStyle;
      this.refresh(false);
    }

    private refresh(animate: boolean) {
      const { attached, header } = this.standIn;
      const shown = attached.filter(
        (notification) =>
          attached.length > 1 &&
          (this.titleRowHidden || notification !== header),
      );
      for (const [notification, { button }] of this.icons) {
        if (shown.includes(notification)) continue;
        this.icons.delete(notification);
        if (this.pointed === notification) this.pointAt(null);
        button.destroy();
      }
      for (const notification of shown) {
        const known = this.icons.get(notification);
        const { button, icon } = known ?? this.addIcon(notification, animate);
        icon.gicon = notification.source?.icon ?? null;
        button.accessible_name = this.describe(notification);
        this.set_child_at_index(button, 1);
      }
      this.visible = shown.length > 0;
      this.refreshLabel();
    }

    private addIcon(notification: Notification, animate: boolean): AppIcon {
      const icon = new St.Icon({
        icon_size: ICON_SIZE,
        fallback_gicon: new Gio.ThemedIcon({
          name: "application-x-executable",
        }),
        style: "-st-icon-style: regular;",
      });
      const button = new St.Button({
        child: icon,
        style: BUTTON_STYLE,
        y_align: Clutter.ActorAlign.CENTER,
      });
      button.connect("clicked", () => this.standIn.open(notification));
      const hoverSignal = button.connect("notify::hover", () => {
        button.style = button.hover ? HOVER_STYLE : BUTTON_STYLE;
        if (button.hover) this.pointAt(notification);
        else if (this.pointed === notification) this.pointAt(null);
      });
      this.add_child(button);
      if (animate) {
        button.opacity = 0;
        button.ease({
          opacity: 255,
          duration: FADE_TIME,
          mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
      }
      const added = { button, icon, hoverSignal };
      this.icons.set(notification, added);
      return added;
    }

    private nameOf(notification: Notification) {
      return notification.source?.title || _("Unknown App");
    }

    private describe(notification: Notification) {
      return _("Open in %s").replace("%s", () => this.nameOf(notification));
    }

    private pointAt(notification: Notification | null) {
      this.pointed = notification;
      this.hideTooltip();
      this.refreshLabel();
      if (notification && this.titleRowHidden) this.showTooltip(notification);
    }

    private refreshLabel() {
      this.label.visible = !this.titleRowHidden;
      this.label.text = this.pointed
        ? this.describe(this.pointed)
        : _("also from");
      this.label.style = this.pointed
        ? `${this.labelStyle} font-weight: bold;`
        : this.labelStyle;
    }

    private showTooltip(notification: Notification) {
      const button = this.icons.get(notification)?.button;
      if (!button) return;
      const tooltip = new St.Label({
        style_class: "dash-label",
        text: this.nameOf(notification),
      });
      this.tooltip = tooltip;
      Main.layoutManager.addTopChrome(tooltip);
      const [horizontal, vertical] = button.get_transformed_position();
      const [width, height] = button.get_transformed_size();
      const below = vertical + height + TOOLTIP_OFFSET;
      const area = Main.layoutManager.findMonitorForActor(button);
      const fits = !area || below + tooltip.height <= area.y + area.height;
      const left = horizontal + (width - tooltip.width) / 2;
      tooltip.set_position(
        Math.round(
          area
            ? Math.max(
                area.x,
                Math.min(left, area.x + area.width - tooltip.width),
              )
            : left,
        ),
        Math.round(fits ? below : vertical - tooltip.height - TOOLTIP_OFFSET),
      );
    }

    private hideTooltip() {
      if (!this.tooltip) return;
      Main.layoutManager.removeChrome(this.tooltip);
      this.tooltip.destroy();
      this.tooltip = null;
    }
  },
);

export type AlsoFrom = InstanceType<typeof AlsoFrom>;
