# Spec: merging duplicate notifications

Status: agreed design, not implemented. Browser names, notification text and the
cache module were checked against real packages; see
[Verified facts](#verified-facts).

## Goal

Several apps can report the same event with the same text. For example, two
browsers with the same page open both announce a merge request approval, or a
mail client and a web app both announce the same mail. Today each one gets its
own banner.

With merging on, the first notification opens a banner. Matching notifications
from **other apps** add their icon to that banner instead of opening another one.
Matches that arrive soon after the banner has left don't open a new one either.

The feature is generic: nothing in the code knows about browsers or any other
kind of app. Differences in how apps write the same message are handled by
settings.

## Domain language

The spec, the code and the settings window use these words with these meanings.

| Term | Meaning |
| --- | --- |
| **Notification** | One message from one app. |
| **App** | Identified by its displayed name only, ignoring case. Two profiles of one browser are therefore one app and don't merge. |
| **Prepared text** | The title and body after markup is converted to plain text, the app's ignored text is removed, and whitespace is trimmed. |
| **Hash** | Keyed hash of the prepared title and body together. Same prepared text, same hash. |
| **Banner** | The popup for a notification, on screen or waiting its turn. It has one hash and a list of the apps that reported it. In the existing code this is roughly a "card"; a pile can hold several. |
| **First app** | The app whose notification opened the banner. |
| **Joined copy** | A matching notification from another app, shown only as an icon on that banner. |
| **Memory** | Hashes of banners that have left, each with its app names and whether the banner was dismissed. |
| **Late copy** | A match that arrives after the banner has left, while its hash is in memory. |
| **Clear** | Dismiss a notification everywhere, including the notification center. |
| **Persistent notification** | A notification that its app marks to stay after it is opened. GNOME calls it "resident". |
| **Kept banner** | A merged banner that stays up after it was opened, because of a persistent notification on it. |
| **App tray** | The row of app icons in the banner header. |

"Source" is only used for GNOME's own object. A banner is **up** from the moment
it starts waiting until it leaves. In memory, "dismissed" covers opening a banner
as well: either way, you have dealt with it.

### Code follows the domain

Higher-level code expresses domain intent. Technical details stay in lower-level
modules: hashing, cache expiry, markup conversion, and GNOME's signals and destroy
reasons. As an illustration, not as required names:

```ts
if (!canMerge(notification)) return showBanner(notification);
const banner = findMatchingBanner(notification);
if (banner) return banner.join(notification);
if (isLateCopy(notification)) return settleLateCopy(notification);
showBanner(notification);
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
│ │ Seconds after a banner leaves in which late copies don't open a new one  │ │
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

With `0`, nothing is remembered and only banners that are up can be joined.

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
list. A file without it, such as an older export, leaves the current list alone.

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

## New notifications

### What can merge

A notification can merge only if it would get a banner. These are handled as today
and never remembered:

- notifications hidden or closed by filtering or rate limiting;
- notifications without a banner because of Do Not Disturb, the app's own settings
  or low urgency;
- notifications from an opted-out app;
- notifications for which the extension is switched off, globally or by a disabled
  pattern;
- transient notifications, which GNOME removes together with their banner;
- notifications whose prepared title and body are both empty.

This prevents a hidden notification from silencing a visible one.

### Matching

Two notifications match when they come from different apps and have the same hash:

```
hash = keyedHash([prepare(title, app.ignoreTitle), prepare(body, app.ignoreBody)])
```

Only a body that uses markup is converted to plain text; invalid markup is used as
it is. One app may send `A &amp; B` with markup and another `A & B` without it.
Without markup, `&amp;` is literal and must stay.

```mermaid
flowchart TD
    A[New notification] --> B{Can it merge?}
    B -- no --> N[Handle it as today]
    B -- yes --> C{Is a banner with this hash up<br/>that this app isn't on yet?}
    C -- yes --> J[Join the oldest one silently]
    C -- no --> D{Is the hash in memory<br/>without this app?}
    D -- no --> O[Open its own banner]
    D -- yes --> L[Late copy: add the app<br/>to the memory entry]
    L --> E{Was the banner<br/>dismissed?}
    E -- yes --> F[Clear the late copy]
    E -- no --> G[Keep it silently in<br/>the notification center]
```

The same app sending the same text twice means two events, so each app can be on a
banner only once:

| Arrival | Result |
| --- | --- |
| Firefox: "Pipeline failed" | Banner 1 |
| Firefox: "Pipeline failed" | Banner 2, a second event |
| Chrome: "Pipeline failed" | Joins banner 1 |
| Chrome: "Pipeline failed" | Joins banner 2 |

## The banner

### Look

![App tray with one, two and six apps, the pointer on an icon, a copy joining, and a banner in a pile](images/app-tray.png)

The banner stays the first app's banner: its icon, name, text, picture, colours,
position and action buttons. The apps of joined copies appear in the app tray, just
before the close button.

- **All icons are shown**, 16 px and in full colour, on click targets of at least
  24 px. GNOME's header icon is grey, which makes apps hard to tell apart without a
  name. An app without an icon gets GNOME's generic app icon.
- **The label** reads "also from". While the pointer is on an icon it reads "Open
  in …" with the app's name, which is also the icon's accessible name. It follows
  the custom colour for the time.
- **New icons fade in on the left**, so icons already there don't move under the
  pointer and the banner keeps its size.
- **With Hide App Title Row on**, the tray sits beside the text, has no label and
  includes the first app. Each icon then has a tooltip with the app's name.

A banner without joined copies looks exactly as it does today.

### When a copy joins

- **Sound:** none.
- **Timer:** unchanged. With Restart Timer on, it restarts if the banner is on
  screen and at the front of its pile.
- **Urgency:** a critical copy makes the banner critical, and it stays critical. A
  critical late copy stays silent.
- **Notification center:** the copy is kept in its own app's group, marked as seen.

## Edits

An app can replace the text of a notification it already sent. The title and body
change one after the other, so the extension compares only once the edit is
complete: when GNOME requests a banner for it again.

```mermaid
flowchart TD
    A[Edit is complete] --> B{Is the notification on<br/>a banner that is up?}
    B -- no --> N[Treat it as a<br/>new notification]
    B -- yes --> C{Is its hash the same<br/>as the banner's?}
    C -- yes --> D{First app or<br/>joined copy?}
    D -- first app --> E[Refresh the banner as today]
    D -- joined copy --> F[Stay silent]
    C -- no --> G{First app or<br/>joined copy?}
    G -- first app --> H[Show the new text and take the<br/>new hash; joined copies stay]
    G -- joined copy --> I[Leave the banner]
    I --> N
```

## How a banner ends

```mermaid
flowchart TD
    A{What happened?}
    A -- dismissed --> B[Clear all copies]
    A -- opened --> K{Is a persistent<br/>notification on it?}
    K -- no --> B
    K -- yes --> P[Clear the others; the banner is kept<br/>until you dismiss it]
    B --> C[Banner leaves;<br/>remember it as dismissed]
    K --> C
    A -- timed out or Escape --> D[Banner leaves; copies stay<br/>in the notification center]
    D --> E[Remember it as<br/>not dismissed]
    A -- notification withdrawn<br/>or app quit --> F{Which app?}
    F -- joined app --> G[Only its icon disappears]
    F -- first app --> H{Was the banner<br/>ever shown?}
    H -- yes --> D
    H -- no --> I[Banner leaves, nothing is remembered;<br/>the copies request a banner again]
```

- **Dismissing** is the close button, dismissing any of the banner's notifications
  in the notification center, or an action button after which GNOME closes the
  notification. An action button on a persistent notification leaves the banner as
  it is.
- **Opening** is a click on the banner, which opens the first app, or on an app
  icon, which opens that app. With a persistent notification on the banner, it
  becomes a [kept banner](#kept-banners).
- **Clearing** goes through GNOME, so every app is told that its notification was
  closed.
- **Opening the notification center** ends a waiting banner, as today, because you
  can see its notification there. This counts as timed out.
- **Once a banner has left**, its copies are independent. Dismissing one in the
  notification center does not clear the others.

### Kept banners

Opening a merged banner clears the ordinary notifications on it. If persistent ones
remain, the banner stays up with only those:

- **It has no time limit**, like a critical banner. It leaves when you dismiss it or
  press Escape, or when its first app withdraws the notification or quits. Escape
  leaves the persistent notifications in the notification center.
- **If the first app's notification was an ordinary one**, it is cleared too. The
  oldest persistent copy then opens a banner in its place, with the other persistent
  copies joined to it.
- **Cleared apps lose their icon but stay on the list of apps**, also on a banner that
  took the place of another. The same app sending the text again is still a new event.
- **A copy that joins later** is cleared if it is ordinary, because you have already
  dealt with the event. A persistent one joins as usual.
- **Clear Notifications on Focus doesn't dismiss it.** Opening an app usually moves
  the focus to it, which would otherwise dismiss the banner right away.
- **It is remembered as dismissed**, however it leaves.

A banner without joined copies is not kept: opening it makes it leave, as today.

### Recognising how it ended

GNOME uses the same steps for different endings, so each is recognised at the
earliest point:

- **Opened:** at the start of `Notification.activate`. GNOME doesn't destroy a
  persistent notification when it is opened, and may destroy any other before its
  "activated" signal reaches the extension.
- **Dismissed:** at the start of `Notification.destroy`, when the reason is
  `DISMISSED` **and** the source is not itself being destroyed. An app that quits
  gives the same reason, but its source is being destroyed.
- **Withdrawn:** any other destruction.

Opening a banner inside a pile currently releases its card before GNOME destroys the
notification. The copies must be cleared before the card is released, and the card of a kept
banner must not be released at all.

## Clear Notifications on Focus

**This is a separate first step with its own commit**, because it fixes a bug that
exists without merging. `FocusManager` deletes notifications of the app in focus,
and waits only while one is in GNOME's own banner or queue. Banners in
`NotificationStack` are in neither, so a notification from an app that is already in
focus can be deleted before it is seen. With merging, that would clear every copy.

- **An app that is already in focus** doesn't dismiss anything. Its notification is
  deleted only after the banner has left; the other copies stay.
- **Switching to an app** while a banner it is on is up dismisses that banner and
  clears all copies, unless it is a [kept banner](#kept-banners).

The first commit makes `FocusManager` wait for the extension's banners. Joined
copies count as part of their banner as soon as merging is added.

## Memory

- **The time counts from when the banner leaves.** Late copies don't extend it.
- **There is one entry per hash.** If a second banner with the same hash ends, its
  entry replaces the first.
- **A changed Remember For** applies to banners that leave from then on.
- **Turning merging off** empties the memory. Banners that are up keep their joined
  copies until they leave.

### Privacy

Memory must not keep readable text of notifications that are already gone.

- **Hashes are HMAC-SHA256**, from GLib. A plain hash would not do, because short
  texts such as login codes can be guessed.
- **The secret** is random, created when the extension is enabled, never saved, and
  dropped on disable.
- **An entry holds** the hash, the app names and whether the banner was dismissed.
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

## What changes in the code

| Place | Change |
| --- | --- |
| `FocusManager` | The first step above |
| `NotificationStack` | The decisions for new notifications, edits and banners that end, in domain terms |
| New: prepared text and hash | Markup, ignored text, trimming, keyed hash |
| New: memory | `quick-lru` behind "remember" and "find" |
| New: app tray widget | Icons, label and pointer states |
| `Notification.activate` and `destroy` overrides | Report "opened", "dismissed" or "withdrawn" |
| `SettingsManager`, settings window, import and export | The settings above |
| `scripts/cli` | Copies `quick-lru` |

- **List layout with one visible notification** uses GNOME's own banner today. While
  merging is on, it goes through `NotificationStack` too. GNOME's limit of three
  waiting banners and its shortcut for focusing the active notification then no
  longer apply, as already happens with several visible notifications.
- **Late copies are cleared only after GNOME has answered the app's request.**
  Otherwise the app would be told that a notification was closed before it knows its
  ID. The late copy is added silently and cleared in an idle callback, which is
  cancelled on disable.

## Edge cases

| Case | Behaviour |
| --- | --- |
| A joined copy has another position or monitor through a pattern | It joins the banner where it is |
| An app is opted out while its copy is on a banner | The banner stays as it is; its next notification uses the new setting |
| A late copy is persistent, and the banner was dismissed or opened | It is cleared like any other late copy |
| Unrelated notifications have the same generic text | They merge; opt one of the apps out |
| Rate limiting closes an app's second notification | It never reaches merging. This is the default in the List layout for 5 seconds |
| A joined app withdraws, then sends the same text again | A second event with its own banner |
| Two events, both banners gone, then two late copies from another app | The first stays silent; the second gets a banner, because memory has one entry per hash |
| The first app edits its text, then another app reports the old text for the first time | It gets its own banner |
| Two apps edit a merged notification to the same new text, the joined app first | Two banners |
| An app sends an edit after its banner has left, even with the same text | A second event with its own banner, as today |

## Out of scope

- Opt-out by title or body pattern (planned for later). App entries can gain
  matchers without changing the meaning of `merge`.
- Merging repeats from one app, which would also cover browser profiles.
- Approximate matching, such as ignoring numbers or case.
- Merging copies in the notification center or in top bar counts.
- A preview of prepared text in the settings window.

## Verified facts

Checked in December 2026 with a stand-in notification service that reports GNOME's
capabilities. Real Flatpak and Snap installs in a live GNOME session were not tested.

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
  urgency and Firefox sends none, so copies of one event can differ.
- **Destroy reasons:** the rule for telling a dismissal from quitting was right for
  closing, opening, an action button and quitting, when run with GNOME's own classes
  outside the Shell.
- **Shexli** reports nothing new with `quick-lru` 8.0.0 in `dist/vendor`.

## Decisions

1. **Scope:** generic; browser differences are handled only by prefilled settings.
2. **Activation:** off by default, with an opt-out per app.
3. **Look:** the app tray, with all icons in colour.
4. **Apps:** identified by name only.
5. **Dismissing or opening** clears every copy, including late ones. Opening keeps
   the banner up for persistent notifications on it.
6. **The first app decides** how long the banner lives: it is never passed on.
7. **Timer:** joining doesn't restart it unless Restart Timer is on.
8. **Memory:** 30 seconds from when the banner leaves, as keyed hashes.
