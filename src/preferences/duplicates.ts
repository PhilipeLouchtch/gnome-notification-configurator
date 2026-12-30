import Adw from "gi://Adw";
import type Gio from "gi://Gio";
import Gtk from "gi://Gtk";
import { gettext as _ } from "resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js";
import { type DuplicateApp, parseDuplicateApps } from "../utils/duplicates.js";
import { normalizeAppName } from "../utils/grouping.js";
import {
  type DuplicatesConfiguration,
  REMEMBER_SECONDS_MAXIMUM,
} from "../utils/settings.js";
import { appIcon, findApp, openAppDialog } from "./apps.js";
import { regexError, showRegexError } from "./regex.js";

function describe({ merge, ignoreTitle, ignoreBody }: DuplicateApp) {
  if (!merge) return _("Never merged");
  return [ignoreTitle, ignoreBody].some(
    (pattern) => pattern.trim() && !regexError(pattern),
  )
    ? _("Ignores some text")
    : _("Full text compared");
}

export class DuplicatesPage {
  readonly page = new Adw.PreferencesPage({
    title: _("Duplicates"),
    icon_name: "edit-copy-symbolic",
  });
  private readonly list = new Gtk.ListBox({
    selection_mode: Gtk.SelectionMode.NONE,
    css_classes: ["boxed-list"],
  });
  private readonly apps: DuplicateApp[];
  private readonly rows = new Map<DuplicateApp, Adw.ExpanderRow>();

  constructor(
    private readonly window: Adw.PreferencesWindow,
    private readonly settings: Gio.Settings,
    private readonly installed: Gio.AppInfo[],
    configuration: DuplicatesConfiguration,
    saveConfiguration: () => void,
  ) {
    this.apps = parseDuplicateApps(settings.get_string("duplicate-apps"));

    const group = new Adw.PreferencesGroup({
      title: _("Duplicate Notifications"),
    });
    const mergeRow = new Adw.SwitchRow({
      title: _("Merge Duplicates"),
      subtitle: _(
        "Show one banner when several apps send the same notification",
      ),
      active: configuration.enabled,
    });
    const rememberRow = new Adw.SpinRow({
      title: _("Remember For"),
      subtitle: _(
        "Seconds after a banner leaves in which duplicates don't open a new one",
      ),
      adjustment: new Gtk.Adjustment({
        lower: 0,
        upper: REMEMBER_SECONDS_MAXIMUM,
        step_increment: 5,
        page_increment: 30,
        value: configuration.rememberSeconds,
      }),
    });
    rememberRow.connect("notify::value", () => {
      configuration.rememberSeconds = rememberRow.get_value();
      saveConfiguration();
    });
    const timerRow = new Adw.SwitchRow({
      title: _("Restart Timer"),
      subtitle: _(
        "Give the banner its full display time again when another app joins it",
      ),
      active: configuration.restartTimer,
    });
    timerRow.connect("notify::active", () => {
      configuration.restartTimer = timerRow.get_active();
      saveConfiguration();
    });
    for (const row of [mergeRow, rememberRow, timerRow]) group.add(row);
    this.page.add(group);

    const appsGroup = new Adw.PreferencesGroup({
      title: _("Apps"),
      description: _(
        "All apps merge when their title and body are the same. Add an app to ignore part of its text, or to turn merging off for it.",
      ),
    });
    appsGroup.add(this.list);
    this.page.add(appsGroup);

    const addGroup = new Adw.PreferencesGroup();
    const addButton = new Gtk.Button({
      label: _("Add App"),
      css_classes: ["suggested-action"],
      margin_top: 6,
    });
    addButton.connect("clicked", () =>
      openAppDialog(this.window, this.installed, (app) => this.addApp(app)),
    );
    addGroup.add(addButton);
    this.page.add(addGroup);

    const refresh = () => {
      for (const widget of [rememberRow, timerRow, appsGroup, addGroup])
        widget.set_sensitive(configuration.enabled);
    };
    mergeRow.connect("notify::active", () => {
      configuration.enabled = mergeRow.get_active();
      saveConfiguration();
      refresh();
    });
    refresh();
    for (const app of this.apps) this.appendRow(app);
    this.refreshList();
  }

  private save() {
    this.settings.set_string("duplicate-apps", JSON.stringify(this.apps));
  }

  private refreshList() {
    this.list.set_visible(this.apps.length > 0);
  }

  private addApp(name: string) {
    const listed = this.apps.find(
      ({ app }) => normalizeAppName(app) === normalizeAppName(name),
    );
    if (listed) {
      this.rows.get(listed)?.set_expanded(true);
      return;
    }
    const app: DuplicateApp = {
      app: name,
      merge: true,
      ignoreTitle: "",
      ignoreBody: "",
    };
    this.apps.push(app);
    this.save();
    this.appendRow(app).set_expanded(true);
    this.refreshList();
  }

  private appendRow(app: DuplicateApp) {
    const row = new Adw.ExpanderRow({
      title: app.app || _("Unnamed Application"),
      use_markup: false,
    });
    row.add_prefix(appIcon(findApp(this.installed, app.app)));
    const toggle = new Gtk.Switch({
      active: app.merge,
      valign: Gtk.Align.CENTER,
    });
    const label = new Gtk.Label({
      label: _("Merge"),
      mnemonic_widget: toggle,
    });
    const merge = new Gtk.Box({ spacing: 6, valign: Gtk.Align.CENTER });
    merge.append(label);
    merge.append(toggle);
    row.add_suffix(merge);

    const fields = [
      { title: _("Ignore in Title"), key: "ignoreTitle" },
      { title: _("Ignore in Body"), key: "ignoreBody" },
    ] as const;
    const entries = fields.map(({ title, key }) => {
      const entry = new Adw.EntryRow({ title });
      entry.set_text(app[key]);
      showRegexError(entry, regexError(app[key]));
      entry.connect("changed", () => {
        app[key] = entry.get_text();
        showRegexError(entry, regexError(app[key]));
        this.save();
        refresh();
      });
      row.add_row(entry);
      return entry;
    });
    const refresh = () => {
      row.set_subtitle(describe(app));
      for (const entry of entries) entry.set_sensitive(app.merge);
    };
    toggle.connect("notify::active", () => {
      app.merge = toggle.get_active();
      this.save();
      refresh();
    });

    const remove = new Gtk.Button({
      label: _("Remove"),
      css_classes: ["destructive-action"],
      halign: Gtk.Align.END,
      margin_top: 6,
      margin_bottom: 6,
      margin_end: 6,
    });
    remove.connect("clicked", () => {
      this.apps.splice(this.apps.indexOf(app), 1);
      this.rows.delete(app);
      this.list.remove(row);
      this.save();
      this.refreshList();
    });
    row.add_row(
      new Gtk.ListBoxRow({
        child: remove,
        activatable: false,
        selectable: false,
      }),
    );

    refresh();
    this.rows.set(app, row);
    this.list.append(row);
    return row;
  }
}
