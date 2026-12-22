# Spec: merging duplicate notifications

Status: agreed design, not implemented. Points marked **Check** must be
confirmed in GNOME Shell during implementation.

## Goal

Several applications can report the same event with the same text. For example,
two browsers with the same page open both announce a merge request approval, or a
mail client and a web app both announce the same mail. Today each one gets its
own banner.

With merging on, the first notification gets a banner. Matching notifications
from **other applications** add their icon to that banner instead of opening
another one. Copies that arrive after the banner has gone stay silent.

The feature is generic: nothing in the code knows about browsers or any other
kind of application. Differences in how applications write the same message are
handled by extraction patterns, which are settings.

## Terms

- **Copy:** one application's notification.
- **Merged banner:** a banner that represents copies from two or more
  applications.
- **Occurrence:** one event as the extension remembers it: which applications
  have reported it, and what became of its banner.

## Settings

### Rules

- **Merging is off by default.** Once it is on, it covers every application.
- **Applications opt out individually.** An application whose Merge switch is off
  always gets its own banners, and its notifications are never remembered.
- **Extraction patterns are set per application.** They select the part of the
  title or body to compare. The banner always shows the original text.
- **Applications are matched by exact name**, ignoring case, against the name
  shown on their notifications, as in the Grouping tab.
- **Merging works in both layouts**, List and Grouped.

### Window

A new **Duplicates** tab, next to Grouping. It is separate from Grouping because
grouping rules split one application's banners and only apply to the Grouped
layout, while merging joins banners of different applications in any layout.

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
│ │ Seconds after the first copy arrives in which later copies stay silent   │ │
│ ├──────────────────────────────────────────────────────────────────────────┤ │
│ │ Restart Timer                                                    [off]   │ │
│ │ Give the banner its full display time again when another app joins it    │ │
│ └──────────────────────────────────────────────────────────────────────────┘ │
│                                                                              │
│ Applications                                                                 │
│ All apps are merged by comparing their full title and body. Add an app to    │
│ compare only part of its text, or to turn merging off for it.                │
│ ┌──────────────────────────────────────────────────────────────────────────┐ │
│ │ [icon] Google Chrome          1 pattern                     Merge [on] › │ │
│ │ [icon] Chromium               1 pattern                     Merge [on] › │ │
│ │ [icon] Chromium Web Browser   1 pattern                     Merge [on] › │ │
│ │ [icon] Downloads              Never merged                 Merge [off] › │ │
│ └──────────────────────────────────────────────────────────────────────────┘ │
│                          [ Add Application ]                                 │
└──────────────────────────────────────────────────────────────────────────────┘
```

- While Merge Duplicates is off, everything below it is insensitive but stays
  visible, so it is clear what turning it on will do.
- The row subtitle is the pattern count, "Full text compared" when there are no
  patterns, or "Never merged" when the switch is off.
- In the Grouping tab, a switched-off row means "ignore this rule". Here it means
  "never merge this app". The visible "Merge" label and the subtitle make that
  difference clear.
- **Add Application** uses the same dialog as Grouping: pick an installed app or
  type the name. The new entry opens with Merge on and no patterns.

**Application detail**, opened by clicking a row:

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ ‹ Back                       Google Chrome                         [Delete]  │
├──────────────────────────────────────────────────────────────────────────────┤
│ Application                                                                  │
│ ┌──────────────────────────────────────────────────────────────────────────┐ │
│ │ Name                                   Google Chrome                     │ │
│ │ Merge Duplicates                                                  [on]   │ │
│ │ When off, this app always gets its own banners                           │ │
│ └──────────────────────────────────────────────────────────────────────────┘ │
│                                                                              │
│ Extraction Patterns                                                          │
│ Select the part of the text to compare. For the title and the body, the      │
│ first matching pattern is used. The group named "content" gives the text;    │
│ without it, the whole match does. If none match, the full text is compared.  │
│ ┌──────────────────────────────────────────────────────────────────────────┐ │
│ │ ▾ 1. Body · ^\S+\n\n(?<content>[\s\S]+)$                   [↑] [↓] [🗑]   │ │
│ │      Match In        [ Body ▾ ]                                          │ │
│ │      Pattern         ^\S+\n\n(?<content>[\s\S]+)$                        │ │
│ └──────────────────────────────────────────────────────────────────────────┘ │
│                              [ Add Pattern ]                                 │
└──────────────────────────────────────────────────────────────────────────────┘
```

- When the app's Merge switch is off, the patterns are insensitive but kept.
- An invalid pattern gets the error style and counts as no match. A pattern with
  groups but none named `content` gets a warning, as in Grouping.
- **Deleting an entry returns the app to the default**: merged, full text
  compared.
- The list, dialog and pattern editor already exist in `GroupingPage`. The shared
  parts should be extracted and reused, not copied.

### Stored settings

The switches belong to the global configuration:

```ts
duplicates: {
  enabled: boolean;        // default false
  rememberSeconds: number; // default 30, range 0 to 600
  restartTimer: boolean;   // default false
};
```

`0` means copies only merge while the banner is waiting or on screen.

The applications get their own key, `duplicate-applications`:

```ts
Array<{
  app: string;            // matched case-insensitively against the app name
  merge: boolean;         // false = opted out
  patterns: Array<{
    field: "title" | "body";
    pattern: string;      // regular expression
  }>;
}>;
```

If an app is listed twice, the first entry is used and the tab marks the other,
whatever their Merge switches say. Import and export include the list. A file
without it, such as an older export, leaves the current list alone.

### Prefilled entries

Chromium-based browsers put the site's address and a blank line before the
message. Other applications don't, so their copies would never match. The
schema default for `duplicate-applications` therefore contains one pattern for
`Google Chrome`, `Chromium` and `Chromium Web Browser`:

| Match In | Pattern |
| --- | --- |
| Body | `^\S+\n\n(?<content>[\s\S]+)$` |

| Body | Compared text |
| --- | --- |
| `gitlab.example.com⏎⏎Fix pagination` | `Fix pagination` |
| `localhost:3000⏎⏎First⏎⏎Second` | `First⏎⏎Second` |
| `Fix pagination` | `Fix pagination` (no match, full text) |

These are ordinary entries: they can be edited or deleted, and deleted ones do
not come back. Other browsers built on Chromium can be added with the same
pattern.

**Check:** the names these browsers show on their notifications, and their raw
text, both as a regular package and as a Flatpak or Snap. Sandboxed browsers may
send notifications through the portal, which can format the body differently.

## Deciding what is a duplicate

### Text to compare

For the title and for the body:

1. If the notification uses body markup, convert the body to plain text. The same
   message can arrive as `A &amp; B` from one app and `A & B` from another. Text
   that isn't valid markup is used as it is.
2. Apply the application's first pattern for that field that matches and captures
   something. Otherwise use the full text.
3. Trim surrounding whitespace.

Two copies match when both results are the same, including upper and lower case.
A notification whose title and body are both empty is never merged.

### Which notifications take part

A notification takes part only if it would get a banner. These are left out and
never remembered:

- notifications hidden or closed by filtering or rate limiting;
- notifications without a banner because of Do Not Disturb, the app's own
  settings or low urgency;
- notifications from an opted-out app;
- notifications for which the extension is switched off, globally or by a
  disabled pattern.

This prevents a hidden copy from silencing a visible one.

### Different applications only

The same app sending the same text twice means two events, so an app can be part
of an occurrence only once. A copy joins the **oldest occurrence that its app is
not part of yet**. If there is none, it starts a new occurrence and gets its own
banner.

| Arrival | Result |
| --- | --- |
| Firefox: "Pipeline failed" | Banner 1 |
| Firefox: "Pipeline failed" | Banner 2, a second event |
| Chrome: "Pipeline failed" | Joins banner 1 |
| Chrome: "Pipeline failed" | Joins banner 2 |

Applications are identified by name, not by GNOME's source object. Sources are
recreated when an app restarts, and Disable Stacking creates one for every
notification. Two profiles of one browser that share a name are therefore one
application and are not merged.

### Flow

```mermaid
flowchart TD
    A[Notification requests a banner] --> B{Takes part?}
    B -- no --> N[Handled as today]
    B -- yes --> C[Extract text and compute key]
    C --> D{Oldest occurrence with this key<br/>that this app isn't part of?}
    D -- none --> E[Show or queue a banner,<br/>remember the occurrence]
    D -- found --> F{What became of<br/>its banner?}
    F -- waiting or on screen --> G[Add the app's icon,<br/>no sound]
    F -- timed out --> H[Keep the copy silently in<br/>the notification center]
    F -- dismissed or opened --> I[Dismiss the copy silently]
```

## Merged banner

### Look

![Source tray states: one to six sources, hover, a late source and a pile](images/source-tray.png)

The banner stays the first app's banner: its icon, name, text, picture, colours,
position and action buttons. The other apps appear in a **source tray** in the
header, just before the close button.

- **Icons** are 16 px, in full colour, on click targets of at least 24 px.
  GNOME's header icon is grey, which makes apps hard to tell apart without a name.
  An app without an icon gets GNOME's generic application icon.
- **The label** reads "also from". While the pointer is on an icon it reads
  "Open in …" with the app's name.
- **New icons fade in on the left**, so icons already there don't move under the
  pointer and the banner keeps its size.
- **At most three icons** are shown, followed by a count such as "+2". Pointing at
  the count shows all icons.
- **With Hide App Title Row on**, the tray sits beside the text, has no label and
  includes the first app. Each icon then has a tooltip with the app's name.
- **Every icon has an accessible name**, "Open in …".
- **In a pile**, the tray belongs to its card. Icons mean more sources; card edges
  mean more notifications.

A notification with one source looks exactly as it does today.

### Timer, sound and urgency

- **Timer:** a joining copy doesn't change it. With Restart Timer on, it restarts
  the timer if the merged card is the front card. Hovering pauses it as today.
- **Sound:** joining copies are silent.
- **Urgency:** a critical copy makes the merged card critical, so it is placed and
  timed like any critical notification. Urgency never goes down again.

### Opening and dismissing

| Action | Result |
| --- | --- |
| Click the banner | Opens the first app and clears all copies |
| Click an icon | Opens that app and clears all copies |
| Use an action button | Runs the first app's action; if GNOME then closes the notification, all copies are cleared |
| Click the close button | Clears all copies |
| Press Escape, or the timer runs out | The banner leaves; all copies stay in the notification center |

- **Clearing** dismisses each copy through GNOME, so every app is told that its
  notification was closed. Copies arriving later, while the occurrence is
  remembered, are cleared too.
- **Clear Notifications on Focus** dismisses the focused app's copy. While the
  merged banner is on screen, that counts as dismissing the banner.
- **Resident notifications** stay when opened, as in GNOME. The other copies are
  cleared.
- **Transient notifications** are removed when the banner leaves, as today,
  including joined copies.

### When a copy goes away or changes

- **An app withdraws its copy or quits:** its icon disappears. If it was the first
  app, the longest-waiting remaining copy takes over the banner without a sound
  and with the time that was left. If the card shares a pile with other cards of
  the first app, it moves to the new app's pile.
- **The last copy goes away:** the banner leaves.
- **An app changes the text of its copy:** if the compared text is unchanged,
  nothing happens. Otherwise that copy leaves the merged banner and is treated as
  a new notification. A banner with only one source just updates, as today.

### Notification center

Each app keeps its own copy in its own group, and top bar counts include every
copy. Once the banner has left, copies are independent: dismissing one in the
notification center does not clear the others.

## Remembering occurrences

- **The time counts from the first copy**, not the latest. Otherwise an app that
  repeats itself could keep an occurrence alive indefinitely.
- **An occurrence always lasts as long as its banner**, including time spent in
  the queue.
- **A new setting applies to new occurrences.** Turning merging off forgets
  everything at once; merged banners already on screen stay until they leave.

### Privacy

Remembering must not keep readable text of notifications that are already gone.

- **Keys are keyed hashes:** HMAC-SHA256 over the JSON array of title and body
  text, from GLib. A plain hash would not do, because short texts such as login
  codes can be guessed.
- **The hash secret** is random, created when the extension is enabled, never
  saved, and dropped on disable.
- **An entry holds** the hash, the names of the apps, and what became of the
  banner. It never holds text or a reference to a notification.
- **Expired entries are removed by a timer**, not only on the next lookup.
- **Everything is cleared on disable**, which includes locking the screen.
- **Text and hashes are never logged.**

This keeps the feature from creating a second store of messages. It does not
protect against something that can already read GNOME Shell's memory or run code
in it, since that can also read the notification center.

### Cache

Use [`quick-lru`](https://github.com/sindresorhus/quick-lru) (MIT, no
dependencies), with one entry per occurrence and its own `maxAge`. Iteration
gives the oldest entry first, which is the order the joining rule needs. Set a
maximum of 500 entries.

`quick-lru` only drops expired entries when they are accessed, so one GLib
timeout is set for the next expiry. It iterates over the cache to clear it and is
removed on disable.

The build is plain `tsc` and GJS can't resolve npm package names. `scripts/cli
build` therefore copies the module and its licence from `node_modules` to
`dist/vendor`, and the source imports it by relative path with a type declaration
beside it. It stays readable, unminified code. **Check:** Shexli accepts the
vendored file.

## What changes elsewhere

| Place | Change |
| --- | --- |
| `NotificationStack` | Joins copies when a banner is requested, owns the merged card and its copies, passes a banner on, clears copies |
| New occurrence store | Hashing, cache, expiry timer |
| New source tray widget | Icons, label, count and hover |
| `SettingsManager` | New settings, extraction, opt-out lookup |
| Settings window | Duplicates tab, with parts shared with Grouping |
| Import and export | The new application list |
| `scripts/cli` | Vendoring `quick-lru` |

- **List layout with one visible notification** uses GNOME's own banner today.
  While merging is on, it has to go through `NotificationStack` as well.
- **Late copies are cleared after their request has been answered.** Destroying a
  copy while the app is still waiting for its notification ID would send
  "closed" for an ID the app doesn't know yet. The copy is therefore added
  silently and destroyed in an idle callback, which is cancelled on disable.

## Edge cases

| Case | Behaviour |
| --- | --- |
| Copies have different positions or monitors through patterns | They join the first app's banner where it is |
| The banner is still waiting in the queue | Copies join it; its sound plays once, when it appears |
| Only one copy is critical and it arrives after the banner timed out | It stays silent, like any late copy |
| An app is opted out while its copy is in a merged banner | The banner stays as it is; the next notification uses the new setting |
| A prefilled app sends only the site's address, with no message | The address is compared, so it doesn't match other apps' copies |
| Two apps send unrelated notifications with the same generic text | They merge; opt one of them out |
| Rate limiting hides a copy | It adds no icon and isn't remembered |

## Out of scope

- Opt-out by title or body pattern (planned for later). Application entries can
  gain a list of matchers without changing the meaning of `merge`.
- Approximate matching, such as ignoring numbers or case.
- Merging copies in the notification center or in top bar counts.
- A preview in the settings window that shows the text a pattern extracts.

## Decisions

1. **Scope:** generic, with browser differences handled only by prefilled
   patterns.
2. **Activation:** opt-in globally, opt-out per application.
3. **Look:** the source tray, with colour icons.
4. **Clearing:** dismissing or opening a merged banner clears every copy.
5. **Timer:** joining copies don't restart it unless Restart Timer is on.
6. **Memory:** 30 seconds from the first copy, stored as keyed hashes.
