<h1 align="center">
	<img style="width:64px" src="./assets/logo.png" alt="Logo"><br>
  GNOME Notification Configurator<br>
  <sub>personal fork</sub>
</h1>

> [!IMPORTANT]
> This is a personal fork of
> [ExposedCat/gnome-notification-configurator](https://github.com/ExposedCat/gnome-notification-configurator).
> It is **not intended to be merged back** upstream and is not published on
> extensions.gnome.org. All credit for the original extension goes to its
> author; please support the [upstream project](https://github.com/ExposedCat/gnome-notification-configurator)
> if you find it useful.

## Why this fork

The fork tracks a single target: the GNOME release shipped by the latest Ubuntu
release. That allows it to drop compatibility code for older GNOME versions and
to build directly on current GNOME Shell features, and to experiment with
notification behavior that would not fit the upstream project.

### Differences from upstream

- **Grouped banners** - a new layout that piles banners per app and places the
  piles horizontally. See [Grouped banners](#grouped-banners)
- **Pile grouping rules** - split an app's piles by a group key taken from the
  notification title or body. See [Pile grouping rules](#pile-grouping-rules)
- **Duplicate merging** - show one banner when several apps send the same
  notification. See [Duplicate merging](#duplicate-merging)
- **GNOME 51 and newer only** - code paths for GNOME 46-50 have been removed:
  - banners always use `MessageList.NotificationMessage`
  - unredirect is handled by `global.compositor`
  - media-player covers are clipped with `Clutter.ShaderEffect` only
  - the GNOME 46/47 media section hooks are gone
  - TypeScript typings target `@girs/gnome-shell` 51
- **Same UUID as upstream** (`notification-configurator@exposedcat`) - existing
  settings carry over, but the fork replaces an upstream installation. Do not
  install both

### Grouped banners

Select **Visible Notifications → Layout → Grouped by App** in the preferences,
globally or in a pattern override.

<p align="center">
  <img src="./assets/grouped-banners.png" alt="Grouped banners: a Chat pile with three cards, a Mail pile with two and a single Calendar banner side by side">
</p>

- All banners from one app that have not expired yet form a single pile. The
  top card is fully visible and up to two cards peek out underneath, styled
  with the same `second-in-stack` / `lower-in-stack` theme states GNOME uses in
  the notification center
- Piles from different apps are laid out side by side. The row is anchored to
  the configured horizontal position (left, center, right or fill) and grows
  inward from that edge. **Maximum Visible Piles** limits how many piles are
  shown at once; further piles wait until a pile leaves, and also wait while
  another pile would not fit on the screen
- With the bottom vertical position, piles grow upward so the lower cards stay
  on screen
- **Pile Order** decides which card is on top:
  - **Newest on Top** - a new notification goes on top of its pile and gets a
    full timeout
  - **Oldest on Top** - a new notification goes to the bottom of its pile and
    the current top card keeps its timer, so notifications are read in the
    order they arrived

  Critical notifications, including those forced to critical by a timeout of
  `0`, always stay above normal ones
- Only the top card's timer runs. When it expires, the next card moves up with
  a fresh timeout; the pile leaves when its last card expires or is dismissed
- Hovering a pile fans its cards out and pauses the timer. Each card can then be
  clicked or closed on its own. When the pointer leaves, the pile collapses and
  the top card's timer restarts
- Clicking or closing the top card removes only that card; the next one moves up
- Monitor, vertical position, margins, colors, hidden bodies and title rows,
  fullscreen, Do Not Disturb and urgency settings all apply as before. Custom
  background colors are shaded on lower cards so the pile stays readable
- **Rate limiting** does not apply while the grouped layout is in effect, for
  the global settings and for patterns alike: piles exist to collect repeated
  notifications from an app, which rate limiting would close. It still applies
  to the list layout

### Pile grouping rules

The **Grouping** tab lists apps whose banners get one pile per *group key*
instead of one pile per app, such as one pile per chat or per mail account.
Rules only apply to notifications whose layout is Grouped. When neither the
global settings nor an enabled pattern override use it, the tab offers to
switch the global layout.

- Apps are matched by the name shown on their notifications, ignoring case.
  Pick one from the installed apps or type the name, for example for
  `notify-send` scripts. If an app is listed more than once, the first enabled
  entry is used
- Each app has patterns that are tried top to bottom. A pattern reads the title
  or the body with a case-insensitive regular expression. The text captured by
  the group named `group_key` becomes the key, for example
  `^(?<group_key>.+?)( \(\d+ messages?\))?$` turns `Alex (3 messages)` into
  `Alex`. Without that group, the whole match is the key, and an empty or blank
  pattern takes the whole title or body
- Keys are trimmed and case-sensitive. A notification whose patterns all fail
  or capture nothing joins the app's normal pile
- A card keeps its pile when the app later updates its title or body, and rule
  changes only affect new notifications
- Each pile has its own timer and is placed like any other pile. The pile
  header and the notification center stay as GNOME draws them

### Duplicate merging

Turn on **Duplicates → Merge Duplicates** to get one banner when several apps
report the same event with the same title and body. The banner shows the icons of
the other apps under "also from"; click one to open the notification in that app.
Opening or dismissing the banner deals with the notification for every app.

- **Remember For** keeps a duplicate that arrives after the banner has left from
  opening a new one. Only a keyed hash of the text is remembered, and only until
  the extension is disabled or the screen is locked
- **Restart Timer** gives the banner its full display time again when another app
  joins it
- **Apps** lists apps that never merge, or whose title or body contains text to
  ignore. Chrome and Chromium are listed from the start, because they put the
  site's address before the message. Other browsers built on Chromium, such as
  Brave and Edge, need their own entry with the same expression
- In the List layout, **Rate Limiting** closes repeated notifications of one app
  before they are compared

The full behaviour is described in
[docs/specs/duplicate-merging.md](docs/specs/duplicate-merging.md).

## Features

- **Global and Pattern-Based Rules** - Configure default behavior globally or
  create enabled/disabled per-pattern overrides matched by case-insensitive
  regular expressions for app name, title, and body text
- **Notification Filtering** - Hide or close matching notifications before they
  appear
- **Notification Rate Limiting** - Hide or close frequent notifications from the
  same application within a configurable time threshold (list layout only)
- **Notification Center Controls** - Disable stacking for matching
  notifications and set how many notifications are kept per source
- **Visible Notifications** - Choose a layout, globally or for matching
  patterns:
  - **List** - set the maximum visible notifications to `1` for standard
    single-notification behavior or `2` or more to show multiple banners with
    upward or downward stacking. Each monitor and position has its own stack;
    additional banners wait for a free space. Rules sharing a stack use the
    smallest visible-notification limit
  - **Grouped by App** *(fork)* - banners from the same app collapse into one
    pile that looks like a notification-center group, and the piles of
    different apps sit side by side. See [Grouped banners](#grouped-banners)
- **Notification Timeout** - Configure auto-dismiss timing, keep notifications
  visible while idle, or set timeout to `0` to keep notifications until dismissed
- **Urgency Control** - Force notifications to normal urgency when needed
- **Notification Sound** - Choose an Ogg or WAV audio file, or use the sound
  theme's notification sound when an application supplies none, globally or for
  matching patterns, while respecting application sound preferences and Do Not
  Disturb. Missing or unreadable custom files fall back to the theme sound
- **Window Attention Handling** - Activate attention-requesting windows instead
  of showing a notification
- **Fullscreen Notifications** - Enable or disable notifications while
  applications are running in fullscreen mode
- **Notification Positioning** - Set horizontal alignment (fill, left, center,
  right) and vertical alignment (fill, top, center, bottom)
- **Notification Monitor** - Follow the top bar or choose a display, with automatic
  fallback to the main monitor while the chosen display is unavailable and
  restoration when it returns
- **Custom Appearance** - Hide the app title/time row, customize background,
  title, body, app name, and time colors, and adjust text sizes
- **Media Player Appearance** - Configure notification-center media cards with
  enlarged text, dimmed or blurred artwork backgrounds, rounded small or
  full-height covers, and source-title visibility with optional regex matching
- **Custom Margins** - Add top, bottom, left, and right notification margins
- **Configuration Sync** - Export globals, patterns, grouping rules and duplicate
  apps to a JSON file, or import
  selected entries. Expand conflicts to preserve individual non-default settings;
  patterns with identical app name, title, and body matchers are merged in place
- **Test Notifications** - Send sample notifications from the preferences window
  to preview matching and styling changes

## Installation

The fork is installed from source.

1. Clone this repository:
   ```bash
   git clone https://github.com/PhilipeLouchtch/gnome-notification-configurator.git
   cd gnome-notification-configurator
   ```

2. Build and install the extension:
   ```bash
   npm run install:local
   ```

   This builds the extension and installs it to your local GNOME Shell
   extensions directory (`~/.local/share/gnome-shell/extensions/`).

3. Log out and log back in.

4. Enable the extension:
   ```bash
   gnome-extensions enable notification-configurator@exposedcat
   ```

When upgrading to a newer GNOME release, add its version to `shell-version` in
`metadata.json` after checking the extension still works.

## Development

### Development Workflow

1. **Setup development environment:**
   ```bash
   npm install
   ```

2. **Start development session:**
   ```bash
   npm start
   # Or in a container
   npm run start:container
   ```
   This will:
   - Compile TypeScript sources
   - Install to extensions directory
   - Launch nested GNOME Shell session for testing

3. **Debug the extension:**
   - Check terminal output for logs in the nested shell session
   - Access Looking Glass debugger with `Alt+F2` → `lg` for interactive
     debugging

### Screenshot tests

`npm run screenshots` builds the extension in an Ubuntu 26.10 Docker container,
starts a headless GNOME Shell with a virtual monitor, sends notifications and
saves screenshots of each scenario to `screenshots/` (grouped piles, hover
fan-out, expiry, pile order, bottom-right placement, the visible pile limit,
the list layout, piles split by grouping rules and merged duplicates). A small helper extension in `scripts/screenshots` enables
GNOME Shell's unsafe mode inside the container so the script can drive the
shell over D-Bus. Pass `SCENES=grouped,expiry` to run a subset.

`npm run screenshots:readme` regenerates `assets/grouped-banners.png`.

## Translations

To add translations for the extension:

1. **Create a new translation file:**
   ```bash
   cp po/main.pot po/langcode.po
   ```
   Replace `langcode` with your language code (e.g., `po/uk.po` for Ukrainian).

2. **Edit the translation file:** Use
   [Gtranslator](https://flathub.org/apps/details/org.gnome.Gtranslator) or
   [POEdit](https://flathub.org/apps/details/net.poedit.Poedit) to edit the
   created file and make translations.

3. **Update translations when needed:** In case new labels were added or
   original labels changed, run:
   ```bash
   npm run translate
   ```
   Then update your translations if needed.

## License

This project is licensed under the GNU General Public License v3.0 or later
(GPL-3.0-or-later).

## Contributing

This fork is maintained for personal use. Issues and pull requests for the
original extension belong in the
[upstream repository](https://github.com/ExposedCat/gnome-notification-configurator).
