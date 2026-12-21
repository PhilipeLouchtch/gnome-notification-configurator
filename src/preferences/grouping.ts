import Adw from "gi://Adw";
import Gio from "gi://Gio";
import Gtk from "gi://Gtk";
import {
  gettext as _,
  ngettext,
} from "resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js";
import type {
  GroupingField,
  GroupingPattern,
  GroupingRule,
} from "../utils/settings.js";
import { GROUP_KEY, SettingsManager } from "../utils/settings.js";

const FIELDS: GroupingField[] = ["title", "body"];

type PatternState = {
  error: string | null;
  unnamed: boolean;
};

function inspectPattern(pattern: string): PatternState {
  if (!pattern) return { error: null, unnamed: false };
  try {
    const expression = new RegExp(pattern, "i");
    const match = new RegExp(`(?:${expression.source})|`).exec("");
    const groups: Record<string, string | undefined> | undefined =
      match?.groups;
    return {
      error: null,
      unnamed:
        !!match &&
        match.length > 1 &&
        !(groups && Object.hasOwn(groups, GROUP_KEY)),
    };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
      unnamed: false,
    };
  }
}

function fieldLabel(field: GroupingField) {
  return field === "body" ? _("Body") : _("Title");
}

function installedApps() {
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
  private readonly apps = installedApps();
  private readonly rules: GroupingRule[];

  constructor(
    private readonly window: Adw.PreferencesWindow,
    private readonly settings: Gio.Settings,
    grouped: boolean,
    onUseGrouped: () => void,
  ) {
    this.rules = SettingsManager.parseGroupingRules(
      settings.get_string("grouping"),
    );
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
    const normalized = name.trim().toLowerCase();
    return this.apps.find((app) => app.get_name().toLowerCase() === normalized);
  }

  private isDuplicate(rule: GroupingRule) {
    const name = rule.app.trim().toLowerCase();
    const namesakes = this.rules.filter(
      (candidate) => candidate.app.trim().toLowerCase() === name,
    );
    const used =
      namesakes.find((candidate) => candidate.enabled) ?? namesakes[0];
    return used !== rule;
  }

  private rebuildList() {
    this.list.remove_all();
    for (const rule of this.rules) {
      const count = ngettext(
        "%d pattern",
        "%d patterns",
        rule.patterns.length,
      ).replace("%d", String(rule.patterns.length));
      const duplicate = this.isDuplicate(rule);
      const row = new Adw.ActionRow({
        title: rule.app || _("Unnamed Application"),
        subtitle: duplicate
          ? `${count} · ${_("Listed more than once; the first enabled entry is used")}`
          : count,
        use_markup: false,
        activatable: true,
      });
      if (duplicate) row.add_css_class("warning");
      row.add_prefix(appIcon(this.findApp(rule.app)));
      const toggle = new Gtk.Switch({
        active: rule.enabled,
        valign: Gtk.Align.CENTER,
      });
      toggle.connect("notify::active", () => {
        rule.enabled = toggle.get_active();
        this.save();
        this.rebuildList();
      });
      row.add_suffix(toggle);
      row.add_suffix(new Gtk.Image({ icon_name: "go-next-symbolic" }));
      row.connect("activated", () => this.openDetail(rule));
      this.list.append(row);
    }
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
      names.set(row, app.get_name().toLowerCase());
      apps.append(row);
    }
    apps.set_filter_func(
      (row) =>
        names.get(row)?.includes(search.get_text().trim().toLowerCase()) ??
        false,
    );
    search.connect("search-changed", () => apps.invalidate_filter());

    const custom = new Adw.EntryRow({
      title: _("Name as shown on its notifications"),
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
    const expanded = new Set<GroupingPattern>(rule.patterns.slice(0, 1));

    const applicationGroup = new Adw.PreferencesGroup({
      title: _("Application"),
    });
    page.add(applicationGroup);

    const patternsGroup = new Adw.PreferencesGroup({
      title: _("Grouping Patterns"),
    });
    const describe = () =>
      patternsGroup.set_description(
        _(
          'Tried top to bottom. The group named "{key}" gives the group key; without it, the whole match does. If none match, the notification joins the normal pile of {app}.',
        )
          .replace("{key}", GROUP_KEY)
          .replace("{app}", rule.app || _("this application")),
      );

    const navigationPage = new Adw.NavigationPage({
      title: rule.app || _("Application"),
    });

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
    page.add(patternsGroup);
    const patternsList = new Gtk.ListBox({
      selection_mode: Gtk.SelectionMode.NONE,
      css_classes: ["boxed-list"],
    });
    patternsGroup.add(patternsList);

    const move = (index: number, offset: number) => {
      const [pattern] = rule.patterns.splice(index, 1);
      rule.patterns.splice(index + offset, 0, pattern);
      this.save();
      rebuildPatterns();
    };

    const rebuildPatterns = () => {
      patternsList.remove_all();
      for (const [index, pattern] of rule.patterns.entries()) {
        const row = new Adw.ExpanderRow({
          use_markup: false,
          expanded: expanded.has(pattern),
        });
        row.connect("notify::expanded", () => {
          if (row.get_expanded()) expanded.add(pattern);
          else expanded.delete(pattern);
        });

        const warning = new Gtk.Image({
          icon_name: "dialog-warning-symbolic",
          tooltip_text: _(
            "No group named {key}; the whole match is used",
          ).replace("{key}", GROUP_KEY),
          css_classes: ["warning"],
        });
        const actions = new Gtk.Box({ spacing: 6, valign: Gtk.Align.CENTER });
        actions.append(warning);
        for (const [icon, label, offset] of [
          ["go-up-symbolic", _("Move Up"), -1],
          ["go-down-symbolic", _("Move Down"), 1],
        ] as const) {
          const button = new Gtk.Button({
            icon_name: icon,
            tooltip_text: label,
            css_classes: ["flat"],
            valign: Gtk.Align.CENTER,
            sensitive: rule.patterns[index + offset] !== undefined,
          });
          button.connect("clicked", () => move(index, offset));
          actions.append(button);
        }
        const remove = new Gtk.Button({
          icon_name: "user-trash-symbolic",
          tooltip_text: _("Remove Pattern"),
          css_classes: ["flat"],
          valign: Gtk.Align.CENTER,
        });
        remove.connect("clicked", () => {
          rule.patterns.splice(index, 1);
          expanded.delete(pattern);
          this.save();
          rebuildPatterns();
        });
        actions.append(remove);
        row.add_suffix(actions);

        const fieldRow = new Adw.ComboRow({
          title: _("Match In"),
          model: Gtk.StringList.new(FIELDS.map(fieldLabel)),
          selected: FIELDS.indexOf(pattern.field),
        });
        const patternRow = new Adw.EntryRow({ title: _("Pattern") });
        patternRow.set_text(pattern.pattern);

        const refresh = () => {
          row.set_title(
            `${index + 1}. ${fieldLabel(pattern.field)} · ${
              pattern.pattern || _("whole text")
            }`,
          );
          const state = inspectPattern(pattern.pattern);
          for (const widget of [row, patternRow]) {
            if (state.error) widget.add_css_class("error");
            else widget.remove_css_class("error");
            widget.set_tooltip_text(state.error);
          }
          warning.set_visible(state.unnamed);
        };
        fieldRow.connect("notify::selected", () => {
          pattern.field = FIELDS[fieldRow.get_selected()] ?? "title";
          this.save();
          refresh();
        });
        patternRow.connect("changed", () => {
          pattern.pattern = patternRow.get_text();
          this.save();
          refresh();
        });
        refresh();
        row.add_row(fieldRow);
        row.add_row(patternRow);
        patternsList.append(row);
      }
    };
    rebuildPatterns();

    const addGroup = new Adw.PreferencesGroup();
    const addButton = new Gtk.Button({
      label: _("Add Pattern"),
      css_classes: ["suggested-action"],
      margin_top: 6,
    });
    addButton.connect("clicked", () => {
      const pattern: GroupingPattern = { field: "title", pattern: "" };
      rule.patterns.push(pattern);
      expanded.add(pattern);
      this.save();
      rebuildPatterns();
    });
    addGroup.add(addButton);
    page.add(addGroup);

    const header = new Adw.HeaderBar();
    const deleteButton = new Gtk.Button({
      label: _("Delete"),
      css_classes: ["destructive-action"],
    });
    deleteButton.connect("clicked", () => {
      this.rules.splice(this.rules.indexOf(rule), 1);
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
