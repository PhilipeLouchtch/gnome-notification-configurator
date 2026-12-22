import type Gtk from "gi://Gtk";

export function regexError(pattern: string): string | null {
  if (!pattern.trim()) return null;
  try {
    new RegExp(pattern, "i");
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export function showRegexError(widget: Gtk.Widget, error: string | null) {
  if (error) widget.add_css_class("error");
  else widget.remove_css_class("error");
  widget.set_tooltip_text(error);
}
