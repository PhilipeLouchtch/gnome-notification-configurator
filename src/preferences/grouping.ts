import Adw from "gi://Adw";
import Gio from "gi://Gio";
import Gtk from "gi://Gtk";
import {
  gettext as _,
  ngettext,
} from "resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js";
import {
  GROUPING_FIELDS,
  GROUP_KEY,
  type GroupingField,
  type GroupingPattern,
  type GroupingRule,
  activeGroupingRules,
  compileGroupingExpression,
  normalizeAppName,
  parseGroupingRules,
} from "../utils/grouping.js";
import { regexError, showRegexError } from "./regex.js";

type PatternRow = {
  pattern: GroupingPattern;
  row: Adw.ExpanderRow;
  refresh: () => void;
};

function inspectPattern(pattern: string) {
  const error = regexError(pattern);
  if (error) return { error, missingGroupKey: false };
  const { captures, keyed } = compileGroupingExpression(pattern);
  return { error: null, missingGroupKey: captures > 0 && !keyed };
}

function fieldLabel(field: GroupingField) {
  return field === "body" ? _("Body") : _("Title");
}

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

function appIcon(app: Gio.AppInfo | undefined) {
  const icon = app?.get_icon();
  const image = icon
    ? Gtk.Image.new_from_gicon(icon)
    : new Gtk.Image({ icon_name: "application-x-executable-symbolic" });
  image.set_icon_size(Gtk.IconSize.LARGE);
  return image;
}

class GroupingPatternList {
  readonly list = new Gtk.ListBox({
    selection_mode: Gtk.SelectionMode.NONE,
    css_classes: ["boxed-list"],
  });
  private readonly rows: PatternRow[] = [];

  constructor(
    private readonly rule: GroupingRule,
    private readonly save: () => void,
  ) {
    for (const [index, pattern] of rule.patterns.entries())
      this.append(pattern, index === 0);
    this.refresh();
  }

  add() {
    const pattern: GroupingPattern = { field: "title", pattern: "" };
    this.rule.patterns.push(pattern);
    this.save();
    this.append(pattern, true);
    this.refresh();
  }

  private refresh() {
    for (const entry of this.rows) entry.refresh();
  }

  private move(entry: PatternRow, offset: number, button: Gtk.Button) {
    const index = this.rows.indexOf(entry);
    const target = index + offset;
    if (index < 0 || !this.rows[target]) return;
    this.rule.patterns.splice(index, 1);
    this.rule.patterns.splice(target, 0, entry.pattern);
    this.rows.splice(index, 1);
    this.rows.splice(target, 0, entry);
    this.list.remove(entry.row);
    this.list.insert(entry.row, target);
    this.save();
    this.refresh();
    button.grab_focus();
  }

  private remove(entry: PatternRow) {
    const index = this.rows.indexOf(entry);
    if (index < 0) return;
    this.rule.patterns.splice(index, 1);
    this.rows.splice(index, 1);
    this.list.remove(entry.row);
    this.save();
    this.refresh();
  }

  private append(pattern: GroupingPattern, expanded: boolean) {
    const row = new Adw.ExpanderRow({ use_markup: false, expanded });
    const status = new Gtk.Image();
    const up = new Gtk.Button({
      icon_name: "go-up-symbolic",
      tooltip_text: _("Move Up"),
      css_classes: ["flat"],
    });
    const down = new Gtk.Button({
      icon_name: "go-down-symbolic",
      tooltip_text: _("Move Down"),
      css_classes: ["flat"],
    });
    const remove = new Gtk.Button({
      icon_name: "user-trash-symbolic",
      tooltip_text: _("Remove Pattern"),
      css_classes: ["flat"],
    });
    const actions = new Gtk.Box({ spacing: 6, valign: Gtk.Align.CENTER });
    for (const widget of [status, up, down, remove]) actions.append(widget);
    row.add_suffix(actions);

    const fieldRow = new Adw.ComboRow({
      title: _("Match In"),
      model: Gtk.StringList.new(GROUPING_FIELDS.map(fieldLabel)),
      selected: GROUPING_FIELDS.indexOf(pattern.field),
    });
    const patternRow = new Adw.EntryRow({ title: _("Pattern") });
    patternRow.set_text(pattern.pattern);
    row.add_row(fieldRow);
    row.add_row(patternRow);

    const entry: PatternRow = {
      pattern,
      row,
      refresh: () => {
        const index = this.rows.indexOf(entry);
        row.set_title(
          `${index + 1}. ${fieldLabel(pattern.field)} · ${
            pattern.pattern.trim() ? pattern.pattern : _("whole text")
          }`,
        );
        up.set_sensitive(index > 0);
        down.set_sensitive(index < this.rows.length - 1);
        const { error, missingGroupKey } = inspectPattern(pattern.pattern);
        showRegexError(patternRow, error);
        status.set_visible(!!error || missingGroupKey);
        status.set_from_icon_name(
          error ? "dialog-error-symbolic" : "dialog-warning-symbolic",
        );
        status.set_css_classes([error ? "error" : "warning"]);
        status.set_tooltip_text(
          error ??
            _("No group named {key}; the whole match is used").replace(
              "{key}",
              GROUP_KEY,
            ),
        );
      },
    };
    up.connect("clicked", () => this.move(entry, -1, up));
    down.connect("clicked", () => this.move(entry, 1, down));
    remove.connect("clicked", () => this.remove(entry));
    fieldRow.connect("notify::selected", () => {
      pattern.field = GROUPING_FIELDS[fieldRow.get_selected()] ?? "title";
      this.save();
      entry.refresh();
    });
    patternRow.connect("changed", () => {
      pattern.pattern = patternRow.get_text();
      this.save();
      entry.refresh();
    });

    this.rows.push(entry);
    this.list.append(row);
  }
}

export class GroupingPage {
  readonly page = new Adw.PreferencesPage({
    title: _("Grouping"),
    icon_name: "view-grid-symbolic",
  });
  private readonly banner = new Adw.Banner({
    title: _("Grouping rules only apply to the Grouped layout."),
    button_label: _("Use Grouped"),
  });
  private readonly list = new Gtk.ListBox({
    selection_mode: Gtk.SelectionMode.NONE,
    css_classes: ["boxed-list"],
  });
  private readonly rules: GroupingRule[];
  private rows: Array<[GroupingRule, Adw.ActionRow]> = [];

  constructor(
    private readonly window: Adw.PreferencesWindow,
    private readonly settings: Gio.Settings,
    private readonly apps: Gio.AppInfo[],
    grouped: boolean,
    onUseGrouped: () => void,
  ) {
    this.rules = parseGroupingRules(settings.get_string("grouping"));
    this.banner.connect("button-clicked", onUseGrouped);
    this.page.set_banner(this.banner);
    this.setGrouped(grouped);

    const group = new Adw.PreferencesGroup({
      title: _("Applications"),
      description: _(
        "These apps get one pile per group key. Other apps keep one pile each.",
      ),
    });
    group.add(this.list);
    this.page.add(group);

    const addGroup = new Adw.PreferencesGroup();
    const addButton = new Gtk.Button({
      label: _("Add Application"),
      css_classes: ["suggested-action"],
      margin_top: 6,
    });
    addButton.connect("clicked", () => this.openAddDialog());
    addGroup.add(addButton);
    this.page.add(addGroup);

    this.rebuildList();
  }

  setGrouped(grouped: boolean) {
    this.banner.set_revealed(!grouped);
  }

  private save() {
    this.settings.set_string("grouping", JSON.stringify(this.rules));
  }

  private findApp(name: string) {
    const app = normalizeAppName(name);
    return this.apps.find(
      (candidate) => normalizeAppName(candidate.get_name()) === app,
    );
  }

  private duplicates() {
    const active = activeGroupingRules(this.rules);
    const first = new Map<string, GroupingRule>();
    const duplicates = new Set<GroupingRule>();
    for (const rule of this.rules) {
      const app = normalizeAppName(rule.app);
      if (!app) continue;
      if (!first.has(app)) first.set(app, rule);
      if ((active.get(app) ?? first.get(app)) !== rule) duplicates.add(rule);
    }
    return duplicates;
  }

  private refreshRows() {
    const duplicates = this.duplicates();
    for (const [rule, row] of this.rows) {
      const count = ngettext(
        "%d pattern",
        "%d patterns",
        rule.patterns.length,
      ).replace("%d", String(rule.patterns.length));
      const duplicate = duplicates.has(rule);
      row.set_subtitle(
        duplicate
          ? `${count} · ${_("Listed more than once; the first enabled entry is used")}`
          : count,
      );
      if (duplicate) row.add_css_class("warning");
      else row.remove_css_class("warning");
    }
  }

  private rebuildList() {
    this.list.remove_all();
    this.rows = this.rules.map((rule) => {
      const row = new Adw.ActionRow({
        title: rule.app || _("Unnamed Application"),
        use_markup: false,
        activatable: true,
      });
      row.add_prefix(appIcon(this.findApp(rule.app)));
      const toggle = new Gtk.Switch({
        active: rule.enabled,
        valign: Gtk.Align.CENTER,
      });
      toggle.connect("notify::active", () => {
        rule.enabled = toggle.get_active();
        this.save();
        this.refreshRows();
      });
      row.add_suffix(toggle);
      row.add_suffix(new Gtk.Image({ icon_name: "go-next-symbolic" }));
      row.connect("activated", () => this.openDetail(rule));
      this.list.append(row);
      return [rule, row];
    });
    this.refreshRows();
  }

  private addRule(app: string) {
    const rule: GroupingRule = {
      app: app.trim(),
      enabled: true,
      patterns: [{ field: "title", pattern: "" }],
    };
    this.rules.push(rule);
    this.save();
    this.rebuildList();
    this.openDetail(rule);
  }

  private openAddDialog() {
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
    for (const app of this.apps) {
      const row = new Adw.ActionRow({
        title: app.get_name(),
        use_markup: false,
        activatable: true,
      });
      row.add_prefix(appIcon(app));
      row.connect("activated", () => {
        dialog.close();
        this.addRule(app.get_name());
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
      if (response === "add") this.addRule(custom.get_text());
    });
    dialog.present(this.window);
  }

  private openDetail(rule: GroupingRule) {
    const page = new Adw.PreferencesPage();
    const navigationPage = new Adw.NavigationPage({
      title: rule.app || _("Application"),
    });

    const applicationGroup = new Adw.PreferencesGroup({
      title: _("Application"),
    });
    page.add(applicationGroup);

    const patternsGroup = new Adw.PreferencesGroup({
      title: _("Grouping Patterns"),
    });
    const describe = () => {
      const app = rule.app || _("this application");
      patternsGroup.set_description(
        _(
          'Tried top to bottom. The group named "{key}" gives the group key; without it, the whole match does. If none match, the notification joins the normal pile of {app}.',
        )
          .replace("{key}", GROUP_KEY)
          .replace("{app}", () => app),
      );
    };

    const nameRow = new Adw.EntryRow({ title: _("Name") });
    nameRow.set_text(rule.app);
    nameRow.connect("changed", () => {
      rule.app = nameRow.get_text().trim();
      navigationPage.set_title(rule.app || _("Application"));
      describe();
      this.save();
    });
    applicationGroup.add(nameRow);

    const enabledRow = new Adw.SwitchRow({
      title: _("Enabled"),
      active: rule.enabled,
    });
    enabledRow.connect("notify::active", () => {
      rule.enabled = enabledRow.get_active();
      this.save();
    });
    applicationGroup.add(enabledRow);

    describe();
    const patterns = new GroupingPatternList(rule, () => this.save());
    patternsGroup.add(patterns.list);
    page.add(patternsGroup);

    const addGroup = new Adw.PreferencesGroup();
    const addButton = new Gtk.Button({
      label: _("Add Pattern"),
      css_classes: ["suggested-action"],
      margin_top: 6,
    });
    addButton.connect("clicked", () => patterns.add());
    addGroup.add(addButton);
    page.add(addGroup);

    const header = new Adw.HeaderBar();
    const deleteButton = new Gtk.Button({
      label: _("Delete"),
      css_classes: ["destructive-action"],
    });
    deleteButton.connect("clicked", () => {
      const index = this.rules.indexOf(rule);
      if (index >= 0) this.rules.splice(index, 1);
      this.save();
      this.window.pop_subpage();
    });
    header.pack_end(deleteButton);

    const toolbarView = new Adw.ToolbarView({ content: page });
    toolbarView.add_top_bar(header);
    navigationPage.set_child(toolbarView);
    navigationPage.connect("hidden", () => this.rebuildList());
    this.window.push_subpage(navigationPage);
  }
}
