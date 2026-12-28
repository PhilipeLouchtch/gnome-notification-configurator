import Adw from "gi://Adw";
import Gio from "gi://Gio";
import Gtk from "gi://Gtk";
import { gettext as _ } from "resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js";
import { normalizeAppName } from "../utils/grouping.js";

export function installedApps() {
  const apps = new Map<string, Gio.AppInfo>();
  for (const app of Gio.AppInfo.get_all()) {
    const name = app.get_name();
    if (app.should_show() && name && !apps.has(name)) apps.set(name, app);
  }
  return [...apps.values()].sort((first, second) =>
    first.get_name().localeCompare(second.get_name()),
  );
}

export function appIcon(app: Gio.AppInfo | undefined) {
  const icon = app?.get_icon();
  const image = icon
    ? Gtk.Image.new_from_gicon(icon)
    : new Gtk.Image({ icon_name: "application-x-executable-symbolic" });
  image.set_icon_size(Gtk.IconSize.LARGE);
  return image;
}

export function findApp(apps: Gio.AppInfo[], name: string) {
  const app = normalizeAppName(name);
  return apps.find(
    (candidate) => normalizeAppName(candidate.get_name()) === app,
  );
}

export function openAppDialog(
  window: Adw.PreferencesWindow,
  installed: Gio.AppInfo[],
  onChosen: (app: string) => void,
) {
  const dialog = new Adw.AlertDialog({ heading: _("Add Application") });
  dialog.add_response("cancel", _("Cancel"));
  dialog.add_response("add", _("Add"));
  dialog.set_response_appearance("add", Adw.ResponseAppearance.SUGGESTED);
  dialog.set_response_enabled("add", false);
  dialog.set_default_response("add");
  dialog.set_close_response("cancel");

  const search = new Gtk.SearchEntry({
    placeholder_text: _("Search applications"),
  });
  const apps = new Gtk.ListBox({
    selection_mode: Gtk.SelectionMode.NONE,
    css_classes: ["boxed-list"],
  });
  const names = new Map<Gtk.ListBoxRow, string>();
  for (const app of installed) {
    const row = new Adw.ActionRow({
      title: app.get_name(),
      use_markup: false,
      activatable: true,
    });
    row.add_prefix(appIcon(app));
    row.connect("activated", () => {
      dialog.close();
      onChosen(app.get_name());
    });
    names.set(row, normalizeAppName(app.get_name()));
    apps.append(row);
  }
  apps.set_filter_func(
    (row) =>
      names.get(row)?.includes(normalizeAppName(search.get_text())) ?? false,
  );
  search.connect("search-changed", () => apps.invalidate_filter());

  const custom = new Adw.EntryRow({
    title: _("Name as shown on its notifications"),
    activates_default: true,
  });
  custom.connect("changed", () =>
    dialog.set_response_enabled("add", !!custom.get_text().trim()),
  );
  const customList = new Gtk.ListBox({
    selection_mode: Gtk.SelectionMode.NONE,
    css_classes: ["boxed-list"],
  });
  customList.append(custom);

  const content = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 12,
  });
  content.append(search);
  content.append(
    new Gtk.ScrolledWindow({
      child: apps,
      hscrollbar_policy: Gtk.PolicyType.NEVER,
      min_content_height: 240,
      max_content_height: 360,
      propagate_natural_height: true,
    }),
  );
  content.append(
    new Gtk.Label({
      label: _("Not listed?"),
      xalign: 0,
      css_classes: ["heading"],
    }),
  );
  content.append(customList);
  dialog.set_extra_child(content);

  dialog.connect("response", (_dialog, response) => {
    if (response === "add") onChosen(custom.get_text().trim());
  });
  dialog.present(window);
}
