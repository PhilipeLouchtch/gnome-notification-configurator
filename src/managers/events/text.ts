import GLib from "gi://GLib";
import Gio from "gi://Gio";
import Pango from "gi://Pango";
import { fixMarkup } from "resource:///org/gnome/shell/misc/util.js";
import type { Notification } from "resource:///org/gnome/shell/ui/messageTray.js";
import type { SettingsManager } from "../../utils/settings.js";

const SECRET_BYTES = 32;

function createSecret() {
  const stream = Gio.File.new_for_path("/dev/urandom").read(null);
  try {
    return stream.read_bytes(SECRET_BYTES, null);
  } finally {
    stream.close(null);
  }
}

function plainText(notification: Notification) {
  const body = notification.body ?? "";
  if (!notification.useBodyMarkup) return body;
  const [, , text] = Pango.parse_markup(fixMarkup(body, true), -1, "");
  return text;
}

export class TextHasher {
  private secret = createSecret();

  constructor(private settingsManager: SettingsManager) {}

  hash(app: string, notification: Notification): string | null {
    const { ignoreTitle, ignoreBody } =
      this.settingsManager.getDuplicateAppFor(app);
    const prepare = (text: string, ignored: RegExp | null) =>
      (ignored ? text.replace(ignored, "") : text).trim();
    const title = prepare(notification.title ?? "", ignoreTitle);
    const body = prepare(plainText(notification), ignoreBody);
    if (!title && !body) return null;
    return GLib.compute_hmac_for_bytes(
      GLib.ChecksumType.SHA256,
      this.secret,
      new GLib.Bytes(new TextEncoder().encode(JSON.stringify([title, body]))),
    );
  }
}
