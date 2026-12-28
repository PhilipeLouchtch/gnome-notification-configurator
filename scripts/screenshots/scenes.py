import json
import os
import subprocess
import sys
import time

from gi.repository import Gio, GLib

UUID = "notification-configurator@exposedcat"
HELPER = "unsafe-mode@screenshots"
SCHEMA = "org.gnome.shell.extensions.notification-configurator"
OUTPUT = "/out"
WIDTH, HEIGHT = 1920, 1080
APPS = {
    "Chat": "user-available-symbolic",
    "Mail": "mail-unread-symbolic",
    "Calendar": "x-office-calendar-symbolic",
    "Downloads": "folder-download-symbolic",
}

bus = Gio.bus_get_sync(Gio.BusType.SESSION)


def gsettings(schema, key, value, schemadir=None):
    command = ["gsettings"]
    if schemadir:
        command += ["--schemadir", schemadir]
    subprocess.run(command + ["set", schema, key, value], check=True)


def configure(**stacking):
    configuration = {
        "stacking": {
            "maximumVisible": 4,
            "direction": "down",
            "layout": "grouped",
            "order": "newest",
            **stacking.pop("stacking", {}),
        },
        "rateLimiting": {"enabled": False},
        "timeout": {"enabled": True, "notificationTimeout": 30000},
        "display": {"notificationPosition": "center", "verticalPosition": "top"},
    }
    for key, value in stacking.items():
        configuration[key] = {**configuration.get(key, {}), **value}
    gsettings(SCHEMA, "global", json.dumps(configuration), os.environ["SCHEMA_DIR"])
    time.sleep(0.5)


def call(path, interface, method, parameters, reply):
    return bus.call_sync(
        "org.gnome.Shell",
        path,
        interface,
        method,
        parameters,
        GLib.VariantType(reply),
        Gio.DBusCallFlags.NONE,
        20000,
        None,
    ).unpack()


def evaluate(code):
    success, result = call(
        "/org/gnome/Shell", "org.gnome.Shell", "Eval", GLib.Variant("(s)", (code,)), "(bs)"
    )
    if not success:
        raise RuntimeError(f"Eval failed: {result}\n{code}")
    return json.loads(result) if result else None


def wait_for_shell(process):
    deadline = time.time() + 60
    while time.time() < deadline:
        if process.poll() is not None:
            sys.exit(f"gnome-shell exited with {process.returncode}")
        try:
            if evaluate("Main.layoutManager._startingUp") is False:
                return
        except (GLib.Error, RuntimeError):
            pass
        time.sleep(0.5)
    sys.exit("gnome-shell did not start")


SETUP = """
globalThis.__screenshots = { sources: new Map() };
import('resource:///org/gnome/shell/ui/messageTray.js').then(tray => {
  globalThis.__screenshots.tray = tray;
});
const extension = Main.extensionManager.lookup('%s');
extension ? extension.state : null;
""" % UUID


def notify(app, title, body, critical=False):
    evaluate(
        """
const state = globalThis.__screenshots;
const { Source, Notification, Urgency } = state.tray;
let source = state.sources.get(%(app)s);
if (!source) {
  source = new Source({ title: %(app)s, iconName: %(icon)s });
  source.connect('destroy', () => state.sources.delete(%(app)s));
  Main.messageTray.add(source);
  state.sources.set(%(app)s, source);
}
source.addNotification(new Notification({
  source,
  title: %(title)s,
  body: %(body)s,
  urgency: %(critical)s ? Urgency.CRITICAL : Urgency.NORMAL,
}));
"""
        % {
            "app": json.dumps(app),
            "icon": json.dumps(APPS[app]),
            "title": json.dumps(title),
            "body": json.dumps(body),
            "critical": json.dumps(critical),
        }
    )
    time.sleep(0.35)


def hide_overview():
    deadline = time.time() + 20
    stable = 0
    while time.time() < deadline and stable < 4:
        visible = evaluate("Main.overview.hide(); Main.overview.visible;")
        stable = 0 if visible else stable + 1
        time.sleep(0.5)


def clear():
    evaluate(
        "for (const source of Main.messageTray.getSources()) source.destroy();"
    )
    point(WIDTH - 5, HEIGHT - 5)
    time.sleep(1.5)


def banners():
    return evaluate(
        """
const boxes = Main.layoutManager.uiGroup.get_children()
  .map(actor => actor.get_first_child())
  .filter(actor => actor && actor._bannerBin === actor && actor.opacity > 0)
  .map(actor => {
    const [x, y] = actor.get_transformed_position();
    const [width, height] = actor.get_transformed_size();
    const pile = actor.get_first_child();
    return {
      x, y, width, height,
      front: actor._notification?.title ?? null,
      cards: pile.get_children().length,
      expanded: pile.expanded ?? null,
    };
  });
boxes;
"""
    )


def point(x, y):
    evaluate(
        """
const Clutter = imports.gi.Clutter;
const state = globalThis.__screenshots;
state.pointer ??= global.stage.context.get_backend().get_default_seat()
  .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
state.pointer.notify_absolute_motion(global.get_current_time() * 1000, %d, %d);
"""
        % (x, y)
    )


def screenshot(name, area=None, padding=48):
    path = os.path.join(OUTPUT, f"{name}.png")
    if area == "banners":
        boxes = banners()
        if not boxes:
            raise RuntimeError(f"{name}: no banners visible")
        left = max(0, int(min(box["x"] for box in boxes)) - padding)
        top = max(0, int(min(box["y"] for box in boxes)) - padding)
        right = min(WIDTH, int(max(box["x"] + box["width"] for box in boxes)) + padding)
        bottom = min(HEIGHT, int(max(box["y"] + box["height"] for box in boxes)) + padding)
        area = (left, top, right - left, bottom - top)
    if area:
        success, _ = call(
            "/org/gnome/Shell/Screenshot",
            "org.gnome.Shell.Screenshot",
            "ScreenshotArea",
            GLib.Variant("(iiiibs)", (*area, False, path)),
            "(bs)",
        )
    else:
        success, _ = call(
            "/org/gnome/Shell/Screenshot",
            "org.gnome.Shell.Screenshot",
            "Screenshot",
            GLib.Variant("(bbs)", (False, False, path)),
            "(bs)",
        )
    if not success:
        raise RuntimeError(f"screenshot {name} failed")
    print(f"{name}: {json.dumps(banners())}", flush=True)


def populate():
    notify("Chat", "Alex", "Lunch at noon?")
    notify("Mail", "Quarterly report", "The draft is ready for review")
    notify("Chat", "Sam", "Pushed the fix, can you take a look?")
    notify("Calendar", "Stand-up in 5 minutes", "Room 2 · Video call")
    notify("Mail", "Invoice #1042", "Payment received, thank you")
    notify("Chat", "Robin", "Build is green again")
    time.sleep(1)


def scene_grouped():
    configure()
    populate()
    screenshot("grouped", "banners")
    screenshot("grouped-full")
    clear()


def scene_hover():
    configure()
    populate()
    chat = next(box for box in banners() if box["cards"] >= 3)
    point(int(chat["x"] + chat["width"] / 2), int(chat["y"] + 40))
    time.sleep(1.2)
    screenshot("grouped-hover", "banners")
    point(WIDTH - 5, HEIGHT - 5)
    time.sleep(1.5)
    screenshot("grouped-hover-left", "banners")
    clear()


def scene_expiry():
    configure(timeout={"notificationTimeout": 3000})
    notify("Chat", "First", "Oldest message")
    notify("Chat", "Second", "Middle message")
    notify("Chat", "Third", "Newest message")
    time.sleep(1)
    screenshot("expiry-1", "banners")
    time.sleep(3.2)
    screenshot("expiry-2", "banners")
    time.sleep(3.2)
    screenshot("expiry-3", "banners")
    time.sleep(3.5)
    print(f"expiry-end: {json.dumps(banners())}", flush=True)
    clear()


def scene_oldest():
    configure(stacking={"order": "oldest"})
    notify("Chat", "First", "Oldest message")
    notify("Chat", "Second", "Middle message")
    notify("Chat", "Third", "Newest message")
    time.sleep(1)
    screenshot("oldest", "banners")
    clear()


def scene_right_bottom():
    configure(display={"notificationPosition": "right", "verticalPosition": "bottom"})
    populate()
    notify("Downloads", "photos.zip", "Download complete")
    time.sleep(1)
    screenshot("right-bottom-full")
    clear()


def scene_overflow():
    configure(stacking={"maximumVisible": 2})
    populate()
    screenshot("overflow-1", "banners")
    clear()


def scene_split():
    configure()
    gsettings(
        SCHEMA,
        "grouping",
        json.dumps(
            [
                {
                    "app": "chat",
                    "enabled": True,
                    "patterns": [
                        {
                            "field": "title",
                            "pattern": r"^(?<group_key>.+?)( \(\d+ messages?\))?$",
                        }
                    ],
                }
            ]
        ),
        os.environ["SCHEMA_DIR"],
    )
    time.sleep(0.5)
    notify("Chat", "Family", "Alex: are you coming?")
    notify("Mail", "Quarterly report", "The draft is ready for review")
    notify("Chat", "Robin (2 messages)", "Build is green again")
    notify("Chat", "Family", "Sam: on my way")
    notify("Chat", "Robin", "Can you take a look?")
    time.sleep(1)
    screenshot("split", "banners")
    gsettings(SCHEMA, "grouping", "[]", os.environ["SCHEMA_DIR"])
    clear()


def scene_merged():
    configure(duplicates={"enabled": True})
    for app in ("Chat", "Mail", "Calendar"):
        notify(app, "Marta approved !482", "Fix pagination on the merge request list")
    time.sleep(1)
    screenshot("merged", "banners")
    clear()


def scene_list():
    configure(stacking={"layout": "list", "maximumVisible": 3})
    notify("Chat", "Alex", "Lunch at noon?")
    notify("Mail", "Quarterly report", "The draft is ready for review")
    notify("Calendar", "Stand-up in 5 minutes", "Room 2 · Video call")
    time.sleep(1)
    screenshot("list", "banners")
    clear()


SCENES = {
    "grouped": scene_grouped,
    "hover": scene_hover,
    "expiry": scene_expiry,
    "oldest": scene_oldest,
    "right-bottom": scene_right_bottom,
    "overflow": scene_overflow,
    "list": scene_list,
    "split": scene_split,
    "merged": scene_merged,
}


def main():
    gsettings("org.gnome.shell", "disable-user-extensions", "false")
    gsettings("org.gnome.shell", "enabled-extensions", json.dumps([HELPER, UUID]))
    gsettings("org.gnome.shell", "welcome-dialog-last-shown-version", "'99'")
    gsettings("org.gnome.desktop.interface", "color-scheme", "'prefer-dark'")
    gsettings("org.gnome.desktop.interface", "enable-hot-corners", "false")
    configure()
    log = open(os.path.join(OUTPUT, "gnome-shell.log"), "w")
    process = subprocess.Popen(
        [
            "gnome-shell",
            "--headless",
            "--no-x11",
            "--virtual-monitor",
            f"{WIDTH}x{HEIGHT}",
        ],
        stdout=log,
        stderr=subprocess.STDOUT,
    )
    try:
        wait_for_shell(process)
        state = evaluate(SETUP)
        print(f"extension state: {state}", flush=True)
        hide_overview()
        clear()
        selected = os.environ.get("SCENES", "all")
        for name, scene in SCENES.items():
            if selected == "all" or name in selected.split(","):
                scene()
    finally:
        process.terminate()
        process.wait(10)


main()
