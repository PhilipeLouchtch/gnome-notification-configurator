# Spec: merging duplicate notifications

Status: implemented. The banner design was tried in GNOME Shell 51 beforehand; see
[Verified facts](#verified-facts).

## Goal

Several apps can tell you about the same event with the same text. For example, two
browsers with the same page open both announce a merge request approval, or a mail
client and a web app both announce the same mail. Today each one gets its own banner.

With merging on, you get **one banner per event**. It shows every app that reported the
event, and dealing with it once deals with it for all of them.

The feature is generic: nothing in the code knows about browsers or any other kind of
app. Differences in how apps write the same message are handled by settings.

## The flow

```mermaid
flowchart TD
    N[Notification arrives] --> A{ADMIT<br/>May it interrupt you?}
    A -- no --> X[No banner]
    A -- yes --> I{IDENTIFY<br/>Which event is it about?}
    I -- a new event --> P[PRESENT<br/>Show a banner for the event]
    I -- an event you were<br/>already told about --> D{DEDUPLICATE<br/>Where does that event stand?}
    D -- banner still up --> J[Add the app's icon<br/>to that banner]
    D -- you handled it --> C[Clear the duplicate]
    D -- banner left,<br/>not handled --> K[Keep the duplicate silently<br/>in the notification center]
    P --> S[SETTLE<br/>The banner leaves:<br/>handled or not?]
    S --> M[(REMEMBER<br/>the event for 30 s)]
    M -.-> I
```

Each stage has its own section below.

## Domain language

The spec, the code and the settings window use these words with these meanings.

| Term | Meaning |
| --- | --- |
| **Event** | Something that happened, such as "Marta approved !482". Apps report it with notifications, and a banner shows it. |
| **Notification** | One message from one app about one event. |
| **App** | Identified by its displayed name only, ignoring case. Two profiles of one browser are therefore one app and don't merge. |
| **Prepared text** | The title and body after markup is converted to plain text, the app's ignored text is removed, and whitespace is trimmed. |
| **Hash** | Keyed hash of the prepared title and body together. Same prepared text, same hash. |
| **Banner** | The popup for an event. It belongs to the event, not to an app. |
| **Attached** | A notification is attached to its event while the banner is up, until its app withdraws it, quits, or edits it to a different text. |
| **Duplicate** | A notification about an event that another app already reported. |
| **Header app** | The app shown in the banner's header: the one that has been attached longest. It can change. |
| **Also from** | The icons of the other attached apps, in the banner's header. |
| **Merged banner** | A banner with notifications of several apps attached. |
| **Kept banner** | A merged banner that stays up after it was opened, because of a [persistent notification](#kept-banners). |
| **Handled** | You dismissed or opened the event. An event whose banner left in any other way is not handled. |
| **Clear** | Dismiss a notification everywhere, including the notification center. |
| **Persistent notification** | A notification that its app marks to stay after it is opened. GNOME calls it "resident". |
| **Memory** | The events whose banner has left, for a limited time. |

"Source" is only used for GNOME's own object. A banner is **up** from the moment it
starts waiting until it starts to leave.

### Code follows the domain

Higher-level code expresses domain intent. Technical details stay in lower-level
modules: hashing, cache expiry, markup conversion, the banner's
[stand-in](#the-stand-in), and GNOME's signals and destroy reasons. As an illustration,
not as required names:

```ts
if (!mayInterrupt(notification)) return;
if (!canMerge(notification)) return showAsToday(notification);
const event = findKnownEvent(notification);
if (!event) return present(newEvent(notification));
if (event.isUp && !event.isHandled) return event.attach(notification);
if (event.isHandled) return clear(notification);
keepSilently(notification);
```

## Settings

### Window

A new **Duplicates** tab, next to Grouping. It is separate because grouping rules
split one app's banners and only apply to the Grouped layout, while merging joins
notifications of different apps in both layouts.

```
┌──────────────────────────────────────────────────────────────────────────────┐
│  Global | Patterns | Grouping | Duplicates | Notification Center | Sync      │
├──────────────────────────────────────────────────────────────────────────────┤
│ Duplicate Notifications                                                      │
│ ┌──────────────────────────────────────────────────────────────────────────┐ │
│ │ Merge Duplicates                                                 [off]   │ │
│ │ Show one banner when several apps send the same notification             │ │
│ ├──────────────────────────────────────────────────────────────────────────┤ │
│ │ Remember For                                              [  30  - + ]   │ │
│ │ Seconds after a banner leaves in which duplicates don't open a new one   │ │
│ ├──────────────────────────────────────────────────────────────────────────┤ │
│ │ Restart Timer                                                    [off]   │ │
│ │ Give the banner its full display time again when another app joins it    │ │
│ └──────────────────────────────────────────────────────────────────────────┘ │
│                                                                              │
│ Apps                                                                         │
│ All apps merge when their title and body are the same. Add an app to ignore  │
│ part of its text, or to turn merging off for it.                             │
│ ┌──────────────────────────────────────────────────────────────────────────┐ │
│ │ [icon] Google Chrome          Ignores some text             Merge [on] ⌃ │ │
│ │ ├──────────────────────────────────────────────────────────────────────┤ │ │
│ │ │ Ignore in Title                                                      │ │ │
│ │ │ Ignore in Body      ^\S+(?:\n\n|$)                                   │ │ │
│ │ │                                                           [ Remove ] │ │ │
│ │ ├──────────────────────────────────────────────────────────────────────┤ │ │
│ │ [icon] Chromium               Ignores some text             Merge [on] ⌄ │ │
│ │ [icon] Chromium Web Browser   Ignores some text             Merge [on] ⌄ │ │
│ │ [icon] Downloads              Never merged                 Merge [off] ⌄ │ │
│ └──────────────────────────────────────────────────────────────────────────┘ │
│                               [ Add App ]                                    │
└──────────────────────────────────────────────────────────────────────────────┘
```

- **Merge Duplicates** is off by default. While it is off, everything below it is
  insensitive but visible, so it is clear what turning it on will do.
- **Merge** opts one app out. An app that is switched off always gets its own
  banners and is never remembered. Its fields are insensitive but kept.
- **Ignore in Title and Ignore in Body** each take one optional regular
  expression, ignoring case. The first match is removed before comparing; the
  banner always shows the original text. An invalid expression gets the error
  style and ignores nothing.
- **The subtitle** reads "Ignores some text", "Full text compared" or "Never
  merged".
- **Remove** returns the app to the default: merged, full text compared.
- **Add App** opens the dialog from the Grouping tab, extracted for reuse: pick an
  installed app or type the name shown on its notifications. Choosing an app that
  is already listed expands its row.

### Stored settings

In the global configuration:

```ts
duplicates: {
  enabled: boolean;        // default false
  rememberSeconds: number; // default 30, range 0 to 600
  restartTimer: boolean;   // default false
};
```

With `0`, nothing is remembered, and an event is known only while its banner is up.

The apps get their own key, `duplicate-apps`:

```ts
Array<{
  app: string;
  merge: boolean;      // false = opted out
  ignoreTitle: string; // regular expression, may be empty
  ignoreBody: string;
}>;
```

If an app is listed twice, the first entry counts. Import and export include the
list. An import adds or replaces single apps, like grouping rules, and never removes
others. A file without the list, such as an older export, leaves it alone.

### Prefilled apps

Chromium-based browsers put the site's address and a blank line before the
message, and send only the address when there is no message. The schema default for
`duplicate-apps` therefore ignores this in the body for `Google Chrome`,
`Chromium` and `Chromium Web Browser`:

```
^\S+(?:\n\n|$)
```

| Body from Chrome | Prepared body |
| --- | --- |
| `gitlab.example.com⏎⏎Fix pagination` | `Fix pagination` |
| `localhost:3000⏎⏎First⏎⏎Second` | `First⏎⏎Second` |
| `gitlab.example.com` | *(empty, as in Firefox)* |

The one cost: if such a browser sends a one-word body without an address, that word
is ignored too, and only the title is compared.

These are ordinary entries that can be edited or removed; removed ones don't come
back. The three names cover stable Chrome and Chromium as a regular package,
Flatpak or Snap. These need their own entry with the same expression:

- other channels, such as "Google Chrome (beta)";
- other browsers built on Chromium, such as Brave and Microsoft Edge;
- websites installed as apps, which from Chrome 161 on send notifications under
  their own name.

## Admit

This stage works as today. A notification may not interrupt you when it is hidden or
closed by filtering or rate limiting, or gets no banner because of Do Not Disturb, the
app's own settings or low urgency. It then takes no further part. This prevents a hidden
notification from silencing a visible one.

## Identify

A notification is about an event you already know when all of these are true:

1. **The text matches:** it has the same hash.
2. **This app hasn't reported the event yet.** The same app sending the same text twice
   means two events.
3. **The event is still known:** its banner is up, or the event is in memory.

A banner that is up goes before memory, and the oldest banner goes first. In all other
cases the notification is about a new event.

```
hash = keyedHash([prepare(title, app.ignoreTitle), prepare(body, app.ignoreBody)])
```

Only a body that uses markup is converted to plain text; invalid markup is used as it
is. One app may send `A &amp; B` with markup and another `A & B` without it. Without
markup, `&amp;` is literal and must stay.

| Arrival | Result |
| --- | --- |
| Firefox: "Pipeline failed" | Banner 1 |
| Firefox: "Pipeline failed" | Banner 2, a second event |
| Chrome: "Pipeline failed" | Joins banner 1 |
| Chrome: "Pipeline failed" | Joins banner 2 |

### What never merges

These are never compared or remembered, and get their banner exactly as today:

- notifications from an opted-out app;
- notifications for which the extension is switched off. A disabled pattern doesn't
  switch it off: the pattern is skipped, as today;
- transient notifications, which GNOME removes together with their banner;
- notifications whose prepared title and body are both empty.

### Edits

An app can replace the text of a notification it already sent. The new text is compared
once the edit is complete, because GNOME changes the title, body and other properties one
after the other.

```mermaid
flowchart TD
    A[Edit is complete] --> B{Is the notification<br/>attached to an event?}
    B -- no --> I[Identify it like<br/>a new notification]
    B -- yes --> C{Same hash<br/>as the event?}
    C -- yes --> D{Is it the only one<br/>attached?}
    D -- yes --> R[Refresh the banner as today]
    D -- no --> S[The text shown<br/>stays as it is]
    C -- no --> E{Is it the only one attached,<br/>and is the new text a new event?}
    E -- yes --> F[Show the new text in the<br/>same banner; take the new hash]
    E -- no --> G[Detach it from the event]
    G --> I
```

Progress updates from one app therefore keep updating one banner. When two apps both
edit to the same new text, they end up together on one new banner.

- **An event that takes a new hash** starts a new list of apps, with only the attached one.
- **Buttons** follow every edit by the header app, also when the text stays as it is.
- **Settings that depend on the text**, such as patterns, follow the new text, as today.

## Deduplicate

| The event is… | The duplicate… |
| --- | --- |
| Up and not handled | Is attached: its icon joins the banner |
| Handled | Is cleared. While a [kept banner](#kept-banners) is up, a persistent duplicate is attached instead |
| Not handled, and its banner has left | Stays silently in the notification center, marked as seen |

In all cases the app is added to the event's list of apps, and stays on it when its
notification is detached. The same app sending the text again is therefore a new event.

When a duplicate joins a banner:

- **Sound:** none.
- **Timer:** unchanged. With Restart Timer on, it restarts if the banner is on screen
  and at the front of its pile.
- **Urgency:** a critical duplicate makes the banner critical, and it stays critical.
  A critical duplicate of an event whose banner has left stays silent.

## Present

The banner shows the event. The apps' own notifications stay in the notification center,
each in its own app's group.

### Look

![Also from with one, two and six apps, the pointer on an icon, a duplicate joining, and a banner in a pile](images/also-from.png)

- **The header** shows the icon and name of the header app, as in GNOME. On the right,
  before the close button, it reads "also from" with the icons of the other apps.
- **All icons are shown**, 16 px and in full colour, on click targets of at least 24 px.
  GNOME's header icon is grey, which makes apps hard to tell apart without a name. An app
  without an icon gets GNOME's generic app icon.
- **While the pointer is on an icon**, the label reads "Open in …" with the app's name,
  which is also the icon's accessible name. The label follows the custom colour for the
  time.
- **New icons fade in on the left**, so icons already there don't move under the pointer
  and the banner keeps its size.
- **The picture** beside the text is the one the notification supplied, such as a
  website's icon.
- **With Hide App Title Row on**, the icons sit beside the text without a label and
  include the header app. Each icon then has a tooltip with the app's name.

With one app, the banner looks exactly as it does today.

### What stays and what changes

| When the header app changes | |
| --- | --- |
| Icon and name in the header, action buttons, what a click opens | Follow the new header app |
| Title, body, picture and time | Stay as they are |
| Position, monitor, colours, timeout and pile | Stay as they are |

The app that first reported the event decides the second and third row once. The banner
therefore never moves, changes colour or restarts its timer because an app left. Its
settings keep counting after an edit, even if that app has left, and a duplicate from an
app that is set to never time out doesn't make the banner permanent.

**Do Not Disturb and GNOME's settings per app** follow the header app.

### Seen

A notification counts as seen from the moment its banner is shown, not while the banner
waits. Opening the notification center ends waiting banners, as today, because you can see
the notifications there.

## Settle

```mermaid
flowchart TD
    A{What happened?}
    A -- dismissed --> B[Clear all attached<br/>notifications]
    A -- opened --> K{Merged or already kept, with<br/>a persistent notification?}
    K -- no --> B
    K -- yes --> P[Clear the ordinary ones;<br/>the banner is kept up]
    B --> C[Banner leaves;<br/>remember as handled]
    A -- timed out, Escape, or<br/>notification center opened<br/>while waiting --> D[Banner leaves; notifications stay<br/>in the notification center]
    D --> E[Remember as not handled]
    A -- an app withdraws<br/>or quits --> F{Are other<br/>apps attached?}
    F -- yes --> G[Only that app goes<br/>from the header]
    F -- no --> H[Banner leaves; remember as<br/>not handled if it was shown]
```

- **Dismissing** is the close button, dismissing any attached notification in the
  notification center, or switching to an attached app with
  [Clear Notifications on Focus](#clear-notifications-on-focus).
- **Opening** always opens one app: the header app for a click on the banner, or the app
  whose icon or notification in the notification center you click. The other apps'
  notifications are cleared, not opened.
- **An action button** belongs to the header app, runs once, and counts as opening. The
  exception is a button of a persistent notification, such as "Next track", which leaves
  the banner as it is.
- **Clearing** goes through GNOME, so every app is told that its notification was closed.
- **A banner that is fading out** can still be opened or dismissed.
- **A banner that was never shown** is not remembered when its app withdraws it, or when
  Do Not Disturb drops it while it waits.
- **Opening an app without a click action** makes GNOME remove all ordinary
  notifications of that app. For its other events, this counts as the app withdrawing
  them, because you only dealt with the one you opened.
- **Turning an app's notifications off** in GNOME's settings counts as that app quitting.
- **Once a banner has left**, its notifications are independent. Dismissing one in the
  notification center does not clear the others.

### Kept banners

Opening a merged banner clears the ordinary notifications attached to it. If persistent
ones remain, the banner stays up with only those, and the event counts as handled.

- **It has no time limit**, like a critical banner. It leaves when you dismiss it, press
  Escape, or when no app is attached any more. Escape leaves the persistent notifications
  in the notification center.
- **Clear Notifications on Focus doesn't dismiss it.** Opening an app usually moves the
  focus to it, which would otherwise dismiss the banner right away.
- **It is remembered as handled**, however it leaves. If its only attached app edits its
  text to a new event, the banner stays without a time limit, but the new event is not
  handled yet.

- **Opening it again** opens an app as usual, and the banner stays.

A banner that isn't merged when you open it is not kept: it leaves, as today.

### Clear Notifications on Focus

- **An app that is already in focus** doesn't dismiss anything. Its notification is
  deleted only after the banner has left; the others stay.
- **Switching to an attached app** dismisses the event, unless its banner is kept.

The separate first step is done: `FocusManager` waits for the extension's banners. With
merging, an attached notification must count as having a banner until the event's banner
has left, and `FocusManager` must then be told about each of them.

## Remember

- **The time counts from when the banner leaves.** Duplicates don't extend it.
- **There is one entry per hash.** If a second event with the same hash ends, its entry
  replaces the first.
- **A changed Remember For** applies to banners that leave from then on.
- **Turning merging off** empties the memory. Banners that are up stay as they are until
  they leave. Turning it on applies to notifications that arrive from then on.

### Privacy

Memory must not keep readable text of notifications that are already gone.

- **Hashes are HMAC-SHA256**, from GLib. A plain hash would not do, because short
  texts such as login codes can be guessed.
- **The secret** is random, created when the extension is enabled, never saved, and
  dropped on disable.
- **An entry holds** the hash, the app names and whether the event was handled.
  It never holds text or a reference to a notification.
- **Expired entries** are removed at the next lookup. Memory is emptied on disable,
  which includes locking the screen.
- **Text and hashes are never logged.**

This keeps the feature from creating a second store of messages. It does not protect
against something that can already read GNOME Shell's memory or run code in it, since
that can also read the notification center.

### Cache

Use [`quick-lru`](https://github.com/sindresorhus/quick-lru) (MIT, no dependencies)
with Remember For as `maxAge` and a maximum of 500 entries. It has no timers.

The build is plain `tsc` and GJS can't resolve npm package names. `scripts/cli
build` therefore copies the module, unmodified, and its licence from `node_modules`
to `dist/vendor`. The source code imports it by relative path with a type
declaration beside it.

## How it is built

### The stand-in

GNOME's banner content is tied to one notification: it follows its text and closes with
it. For every notification that can merge, the extension therefore creates a **stand-in**:
its own notification object for the event, with its own source, never added to GNOME's
message tray. The banner is built from the stand-in, so apps can come and go without
rebuilding it. This happens from the first notification on, so nothing has to be swapped
when a duplicate arrives. While merging is off, no stand-ins are used.

- **Only the event destroys its stand-in.** The stand-in is always marked resident;
  otherwise GNOME destroys it a second time after a button press.
- **Changes are mirrored as they happen.** GNOME requests a banner for an edit before it
  updates the buttons, urgency and persistence.
- **Sound** must be copied to the stand-in, or an app's own sound is lost.
- **One source per event.** A shared one would rename every banner in a pile when one of
  them changes its header app.
- **Policy is read from the header app's source** through a getter. A shared policy object
  would break the app when the stand-in goes away.
- **Kept is a state of the event**, not derived from the urgency of what is attached.

### Changes to existing code

| Place | Change |
| --- | --- |
| New: event | The decisions of Identify, Deduplicate and Settle, in domain terms |
| New: stand-in | Mirrors the event into GNOME's banner and reports clicks, buttons and closing |
| New: prepared text and hash | Markup, ignored text, trimming, keyed hash |
| New: memory | `quick-lru` behind "remember" and "find" |
| New: also from widget | Icons, label and pointer states, added wherever the banner's content is created |
| `NotificationStack` | See below |
| `FocusManager` | See [Clear Notifications on Focus](#clear-notifications-on-focus) |
| `Notification.activate` and `destroy` overrides | Report "opened", "dismissed" or "withdrawn" |
| `SettingsManager`, settings window, import and export | The settings above |
| `scripts/cli` | Copies `quick-lru` |

`NotificationStack` needs these changes:

- **Settings** of a banner are looked up by the app that first reported the event and the
  text shown. This includes the sound.
- **Piles** are matched by that app's name for events, not by GNOME's source.
- **When a source disappears**, only its own banners are removed, not a whole pile that
  also holds other events.
- **A kept banner** is not removed when it is opened, and its timer stops.
- **Raising or lowering urgency** must update the state of the banner. Otherwise a banner
  that is no longer critical closes too early.
- **List layout with one visible notification** uses GNOME's own banner today. While
  merging is on, it goes through `NotificationStack` too. GNOME's limit of three waiting
  banners and its shortcut for focusing the active notification then no longer apply, as
  already happens with several visible notifications.
- **On disable**, which includes locking the screen, one notification of every waiting
  event goes back to GNOME's queue. Stand-ins never do.

### Telling the endings apart

GNOME uses the same steps for different endings, so each is recognised at the earliest
point:

- **Opened:** at the start of `Notification.activate`. GNOME doesn't destroy a persistent
  notification when it is opened, and may destroy any other before its "activated" signal
  reaches the extension.
- **Dismissed:** at the start of `Notification.destroy`, when the reason is `DISMISSED`
  **and** the source is not itself being destroyed or clearing its notifications because
  the app was opened. An app that quits gives the same reason, but its source is being
  destroyed.
- **Withdrawn:** any other destruction, or the source leaving the message tray.

### Clearing a duplicate that just arrived

A duplicate of a handled event is cleared only after GNOME has answered the app's request.
Otherwise the app would be told that a notification was closed before it knows its ID. It
is added silently and cleared in an idle callback, which is cancelled on disable.

## Edge cases

| Case | Behaviour |
| --- | --- |
| The apps have different positions, colours or timeouts | Those of the app that first reported the event count |
| An app is opted out while it is attached | The banner stays as it is; its next notification uses the new setting |
| Unrelated notifications have the same generic text | They merge; opt one of the apps out |
| Rate limiting closes an app's second notification | It never reaches Identify. This is the default in the List layout for 5 seconds |
| An app withdraws, then sends the same text again while the event is known | A new event with its own banner |
| An app replaces its notification by withdrawing it and sending a new one, as some GTK apps do | The same as the row above |
| An app edits a notification after its banner has left, even with the same text | A new event with its own banner, as today |
| Two events with the same text, both banners gone, then two duplicates from another app | The first follows the event in memory; the second gets a banner, because memory has one entry per hash |
| The only app attached edits its text, then another app reports the old text | A new event with its own banner |
| The screen locks while a merged banner is waiting | Afterwards one of its notifications gets a banner. The others stay unread in the notification center and are no longer attached |
| An app without a desktop file quits | GNOME keeps its notification, so it stays attached |
| A persistent duplicate of a handled event arrives after the banner has left | It is cleared like any other duplicate |

## Out of scope

- Opt-out by title or body pattern (planned for later). App entries can gain
  matchers without changing the meaning of `merge`.
- Merging repeats from one app, which would also cover browser profiles.
- Approximate matching, such as ignoring numbers or case.
- Merging in the notification center or in top bar counts.
- A preview of prepared text in the settings window.

## Verified facts

Checked in December 2026.

### In GNOME Shell 51

Tried with throwaway code in a headless session, with test apps on D-Bus.

- **The stand-in** shows a normal banner and adds nothing to the notification center. It
  survives the first app leaving, updates in place, and keeps its timer.
- **Forwarding:** opening reached exactly one app, once, and gave it the focus like a
  direct click. The other apps were only told that their notification was closed. A
  timeout told no app anything.
- **Also tried:** one sound per event, urgency raised while waiting and while showing, Do
  Not Disturb, piles, kept banners, seen status, Clear Notifications on Focus, disabling
  the extension and a simulated screen lock.
- **Clear Notifications on Focus:** the fix was compared with the old build. Notifications
  of the focused app now stay until their banner has left.

### Apps and packages

Apps were checked with a test notification service that reports GNOME's capabilities.

- **Text:** Chrome 159 sent `localhost:8124⏎⏎Fix A &amp; B &lt;pagination&gt;`, and
  Firefox 162 sent `Fix A &amp; B &lt;pagination&gt;`. Without a message, Chrome sent
  only the address and Firefox an empty body. Brave and Edge use Chrome's format.
- **Names**, from the packages or their sources: Chrome is "Google Chrome"
  everywhere. Chromium is "Chromium Web Browser" on Debian, Fedora and Snap, and
  "Chromium" on Flathub.
- **Portal:** Chromium-based browsers use the normal service on GNOME, also as a
  Flatpak. Firefox uses the portal in Flatpak and Snap and then sends plain text
  without markup. Line breaks survive in both.
- **Urgency:** for notifications that ask to stay on screen, Chrome sends critical
  urgency and Firefox sends none, so notifications about one event can differ.
- **Shexli**, run on a build of the extension, reports nothing new with `quick-lru` 8.0.0 in `dist/vendor`.

### Not tested

Real browsers, Flatpak, Snap and portals in a live GNOME session, a real lock screen,
several monitors, fullscreen apps, screen readers, and the final "also from" icons.

## Decisions

1. **Scope:** generic; browser differences are handled only by prefilled settings.
2. **Activation:** off by default, with an opt-out per app.
3. **An event has one banner, and no app owns it.** Apps can come and go; it leaves when
   none are attached.
4. **Look:** the header app in GNOME's place, the others as colour icons
   under "also from".
5. **Handling an event once** handles it for every app, also for duplicates that arrive
   later. Only one app is ever opened. A merged banner stays up for persistent
   notifications.
6. **Apps** are identified by name only.
7. **Timer:** a duplicate doesn't restart it unless Restart Timer is on.
8. **Memory:** 30 seconds from when the banner leaves, as keyed hashes.
