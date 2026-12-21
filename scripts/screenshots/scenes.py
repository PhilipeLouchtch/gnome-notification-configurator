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
results = []


def check(name, passed, detail=""):
    results.append((name, passed, detail))
    print(f"{'PASS' if passed else 'FAIL'} {name} {detail}".rstrip(), flush=True)


def javascript_errors():
    with open(os.path.join(OUTPUT, "gnome-shell.log")) as log:
        return log.read().count("JS ERROR")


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
globalThis.__screenshots = {
  sources: new Map(),
  notifications: new Map(),
  sounds: [],
  destroyed: [],
};
import('resource:///org/gnome/shell/ui/messageTray.js').then(tray => {
  globalThis.__screenshots.tray = tray;
});
const extension = Main.extensionManager.lookup('%s');
extension ? extension.state : null;
""" % UUID


def notify(app, title, body, critical=False, transient=False):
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
const notification = new Notification({
  source,
  title: %(title)s,
  body: %(body)s,
  urgency: %(critical)s ? Urgency.CRITICAL : Urgency.NORMAL,
  isTransient: %(transient)s,
});
notification.playSound = () => state.sounds.push(%(title)s);
notification.connect('destroy', () => state.destroyed.push(%(title)s));
state.notifications.set(%(title)s, notification);
source.addNotification(notification);
"""
        % {
            "app": json.dumps(app),
            "icon": json.dumps(APPS[app]),
            "title": json.dumps(title),
            "body": json.dumps(body),
            "critical": json.dumps(critical),
            "transient": json.dumps(transient),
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
        """
for (const source of Main.messageTray.getSources()) source.destroy();
const state = globalThis.__screenshots;
state.notifications.clear();
state.sounds.length = 0;
state.destroyed.length = 0;
"""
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


def sounds():
    return evaluate("globalThis.__screenshots.sounds;")


def destroyed():
    return evaluate("globalThis.__screenshots.destroyed;")


def press(keyval):
    evaluate(
        """
const Clutter = imports.gi.Clutter;
const state = globalThis.__screenshots;
state.keyboard ??= global.stage.context.get_backend().get_default_seat()
  .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
const time = global.get_current_time() * 1000;
state.keyboard.notify_keyval(time, Clutter.%s, Clutter.KeyState.PRESSED);
state.keyboard.notify_keyval(time + 1000, Clutter.%s, Clutter.KeyState.RELEASED);
"""
        % (keyval, keyval)
    )


def pile_of(title):
    return next((box for box in banners() if box["front"] == title), None)


def fronts():
    return sorted(box["front"] for box in banners())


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
    check(
        "grouped: one pile per app with all cards",
        sorted((box["front"], box["cards"]) for box in banners())
        == [("Invoice #1042", 2), ("Robin", 3), ("Stand-up in 5 minutes", 1)],
        json.dumps(banners()),
    )
    clear()


def scene_hover():
    configure()
    populate()
    chat = next(box for box in banners() if box["cards"] >= 3)
    point(int(chat["x"] + chat["width"] / 2), int(chat["y"] + 40))
    time.sleep(1.2)
    screenshot("grouped-hover", "banners")
    check("hover: pile fans out", pile_of("Robin")["expanded"] is True)
    point(WIDTH - 5, HEIGHT - 5)
    time.sleep(1.5)
    screenshot("grouped-hover-left", "banners")
    pile = pile_of("Robin")
    check(
        "hover: pile collapses and keeps its top card when the pointer leaves",
        pile is not None and pile["expanded"] is False and pile["cards"] == 3,
    )
    clear()


def scene_expiry():
    configure(timeout={"notificationTimeout": 3000})
    notify("Chat", "First", "Oldest message")
    notify("Chat", "Second", "Middle message")
    notify("Chat", "Third", "Newest message")
    time.sleep(1)
    screenshot("expiry-1", "banners")
    observed = [fronts()]
    time.sleep(3.2)
    screenshot("expiry-2", "banners")
    observed.append(fronts())
    time.sleep(3.2)
    screenshot("expiry-3", "banners")
    observed.append(fronts())
    time.sleep(3.5)
    observed.append(fronts())
    check(
        "expiry: next card moves up when the top card expires",
        observed == [["Third"], ["Second"], ["First"], []],
        json.dumps(observed),
    )
    clear()


def scene_oldest():
    configure(stacking={"order": "oldest"})
    notify("Chat", "First", "Oldest message")
    notify("Chat", "Second", "Middle message")
    notify("Chat", "Third", "Newest message")
    time.sleep(1)
    screenshot("oldest", "banners")
    check("oldest: oldest notification on top", fronts() == ["First"], json.dumps(fronts()))
    clear()


def scene_right_bottom():
    configure(display={"notificationPosition": "right", "verticalPosition": "bottom"})
    populate()
    notify("Downloads", "photos.zip", "Download complete")
    time.sleep(1)
    screenshot("right-bottom-full")
    boxes = sorted(banners(), key=lambda box: box["x"])
    check(
        "right-bottom: piles fit on screen and the extra app waits",
        len(boxes) == 3 and boxes[-1]["x"] + boxes[-1]["width"] <= WIDTH,
        json.dumps(boxes),
    )
    clear()


def scene_overflow():
    configure(stacking={"maximumVisible": 2})
    populate()
    screenshot("overflow-1", "banners")
    check("overflow: maximum visible apps is respected", len(banners()) == 2)
    clear()


def scene_list():
    configure(stacking={"layout": "list", "maximumVisible": 3})
    notify("Chat", "Alex", "Lunch at noon?")
    notify("Mail", "Quarterly report", "The draft is ready for review")
    notify("Calendar", "Stand-up in 5 minutes", "Room 2 · Video call")
    time.sleep(1)
    screenshot("list", "banners")
    boxes = banners()
    check(
        "list: three separate banners stacked vertically",
        len(boxes) == 3 and len({box["y"] for box in boxes}) == 3,
        json.dumps(boxes),
    )
    clear()


def scene_escape():
    configure()
    populate()
    chat = pile_of("Robin")
    point(int(chat["x"] + chat["width"] / 2), int(chat["y"] + 40))
    time.sleep(1.2)
    errors = javascript_errors()
    press("KEY_Escape")
    time.sleep(1)
    pile = next((box for box in banners() if box["front"] in ("Robin", "Sam")), None)
    check(
        "escape: dismisses the top card of a focused pile",
        pile is not None and pile["front"] == "Sam" and pile["cards"] == 2,
        json.dumps(pile),
    )
    check(
        "escape: key release raises no JS error",
        javascript_errors() == errors,
        f"{javascript_errors() - errors} new errors",
    )
    clear()


def scene_fill():
    configure(display={"notificationPosition": "fill"})
    notify("Chat", "Alex", "Lunch at noon?")
    time.sleep(2)
    notify("Mail", "Quarterly report", "The draft is ready for review")
    time.sleep(1)
    screenshot("fill-full")
    check(
        "fill: a second app joins a pile that already fills the row",
        fronts() == ["Alex", "Quarterly report"],
        json.dumps(fronts()),
    )
    clear()


def scene_update_during_entrance():
    configure()
    notify("Mail", "Quarterly report", "The draft is ready for review")
    time.sleep(1)
    evaluate(
        """
const state = globalThis.__screenshots;
const { Source, Notification } = state.tray;
const source = new Source({ title: 'Chat', iconName: 'user-available-symbolic' });
source.connect('destroy', () => state.sources.delete('Chat'));
Main.messageTray.add(source);
state.sources.set('Chat', source);
const notification = new Notification({ source, title: 'Alex', body: 'Lunch at noon?' });
notification.playSound = () => state.sounds.push('Alex');
source.addNotification(notification);
notification.acknowledged = true;
notification.acknowledged = false;
"""
    )
    time.sleep(1.5)
    played = [title for title in sounds() if title == "Alex"]
    check(
        "update during entrance: banner shown once",
        len(played) == 1,
        f"sound played {len(played)} times",
    )
    clear()


def scene_rebuilt_card():
    configure(display={"hideAppTitleRow": True})
    populate()
    configure(display={"hideAppTitleRow": False})
    time.sleep(1)
    visible = evaluate(
        """
Main.layoutManager.uiGroup.get_children()
  .map(actor => actor.get_first_child())
  .filter(actor => actor && actor._bannerBin === actor)
  .flatMap(actor => actor.get_first_child().get_children())
  .map(card => card.child)
  .filter(message => message.has_style_pseudo_class('second-in-stack') ||
    message.has_style_pseudo_class('lower-in-stack'))
  .filter(message => message.get_children().some(child => child.opacity > 0))
  .length;
"""
    )
    check(
        "rebuilt card: stacked cards keep their content hidden",
        visible == 0,
        f"{visible} stacked cards show content",
    )
    clear()


def scene_queued_sounds():
    configure(stacking={"maximumVisible": 1})
    notify("Chat", "Alex", "Lunch at noon?")
    time.sleep(1.5)
    check("queued sounds: first pile is shown alone", fronts() == ["Alex"], json.dumps(fronts()))
    notify("Mail", "Quarterly report", "The draft is ready for review")
    notify("Mail", "Invoice #1042", "Payment received, thank you")
    evaluate("globalThis.__screenshots.notifications.get('Alex').destroy();")
    time.sleep(1.5)
    played = sounds()
    check(
        "queued sounds: every card that waited plays its sound once",
        played.count("Quarterly report") == 1 and played.count("Invoice #1042") == 1,
        json.dumps(played),
    )
    clear()


def scene_disable():
    # Oldest on top keeps Sam and Robin behind Alex without ever showing them.
    configure(stacking={"order": "oldest"})
    notify("Chat", "Alex", "Lunch at noon?")
    notify("Chat", "Sam", "Pushed the fix, can you take a look?")
    notify("Chat", "Robin", "Build is green again")
    notify("Mail", "Sign-in code", "123456", transient=True)
    time.sleep(1)
    # The extension manager disables on the settings change, not in this call.
    evaluate("Main.extensionManager.disableExtension('%s');" % UUID)
    time.sleep(1)
    handed = evaluate(
        """
const tray = Main.messageTray;
[tray._notification, ...tray._notificationQueue]
  .filter(notification => notification)
  .map(notification => notification.title);
"""
    )
    check(
        "disable: cards behind the top card get their banner back",
        "Sam" in handed and "Robin" in handed and "Alex" not in handed,
        json.dumps(handed),
    )
    check(
        "disable: shown transient notifications expire",
        "Sign-in code" in destroyed(),
        json.dumps(destroyed()),
    )
    evaluate("Main.extensionManager.enableExtension('%s');" % UUID)
    time.sleep(1)
    clear()


def scene_rate_limiting():
    limits = {"enabled": True, "notificationThreshold": 5000, "action": "close"}
    configure(rateLimiting=limits)
    notify("Chat", "Alex", "Lunch at noon?")
    notify("Chat", "Sam", "Pushed the fix, can you take a look?")
    notify("Chat", "Robin", "Build is green again")
    time.sleep(1)
    pile = pile_of("Robin")
    check(
        "rate limiting: grouped piles keep repeated notifications",
        pile is not None and pile["cards"] == 3,
        json.dumps(pile),
    )
    clear()
    configure(stacking={"layout": "list"}, rateLimiting=limits)
    notify("Chat", "Alex", "Lunch at noon?")
    notify("Chat", "Sam", "Pushed the fix, can you take a look?")
    time.sleep(1)
    check(
        "rate limiting: still closes repeats in the list layout",
        fronts() == ["Alex"],
        json.dumps(fronts()),
    )
    clear()


SCENES = {
    "grouped": scene_grouped,
    "hover": scene_hover,
    "expiry": scene_expiry,
    "oldest": scene_oldest,
    "right-bottom": scene_right_bottom,
    "overflow": scene_overflow,
    "list": scene_list,
    "escape": scene_escape,
    "fill": scene_fill,
    "update-during-entrance": scene_update_during_entrance,
    "rebuilt-card": scene_rebuilt_card,
    "queued-sounds": scene_queued_sounds,
    "disable": scene_disable,
    "rate-limiting": scene_rate_limiting,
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
        check("no JS errors in the shell log", javascript_errors() == 0)
    finally:
        process.terminate()
        process.wait(10)
    failed = [name for name, passed, _ in results if not passed]
    print(f"{len(results) - len(failed)}/{len(results)} checks passed", flush=True)
    if failed:
        sys.exit(1)


main()
