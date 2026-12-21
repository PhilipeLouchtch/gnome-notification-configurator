# Spec: pile grouping rules

Status: draft for review. Nothing is implemented yet.

## Goal

In the Grouped layout, every app gets one pile. When an app sends notifications
about several separate things, one pile hides all but one of them behind the top
card. This feature lets you list applications whose notifications should be split
into **one pile per group key** instead: a short piece of text taken from each
notification, such as a chat name, a mail account, a repository or a calendar.
Each pile then has its own timer and its own stack.

Examples:

- **Chat app:** one pile per chat, so several conversations can be followed at
  the same time.
- **Mail client:** one pile per account or folder.
- **Build or monitoring script:** one pile per project or host, so a failing
  project doesn't bury the others.

Every app that isn't listed keeps one pile, as today.

## What a group key can come from

GNOME 51 keeps very little of what an app sends. The shell keeps the title
(the "summary"), the body, the icon, the urgency and the source (the app).
Freedesktop hints such as `category` are read and then discarded. GTK and
portal notifications keep an app-chosen `id`, but apps use it for replacement
(one notification per subject that is updated in place), so it doesn't help
piling several notifications.

So the group key is taken from the title or the body, narrowed with a regular
expression. What apps put there differs per app; some common shapes:

| Kind of app | Title | Body | Group key is in |
| --- | --- | --- | --- |
| Chat, name in the title | `Family` | `Alex: are you coming?` | title |
| Chat, sender plus channel | `Alex (#general, Work)` | `are you coming?` | part of the title |
| Mail | `New mail` | `Work · Invoice #1042` | part of the body |
| Build script | `Build failed: web-app #142` | `3 tests failed` | part of the title |

The table shows the shapes, not verified output of specific apps. Before
building I want to check them against the apps you actually use (see open
questions).

## Settings

Grouping rules live on their own tab, **Grouping**, next to Global and Patterns.
They are separate from pattern overrides on purpose: patterns also match on title
and body, so a grouping override there could apply to some of an app's
notifications and not to others.

### Rules

- **The list holds applications.** Each entry names one app, has an on/off
  switch, and holds one or more grouping patterns.
- **Apps are matched by exact name**, ignoring case, against the app name shown on
  its notifications (the source title). They are picked from the installed apps,
  or typed in for things like `notify-send` scripts.
- **Patterns are tried top to bottom; the first match wins.** Each pattern has:
  - **Match In:** Title or Body.
  - **Pattern:** a regular expression. The group key is the text captured by the
    group named `group_key`, written `(?<group_key>…)`. Without that group, the
    whole match is the key. An empty pattern takes the whole title or body.
- **Only the named group counts.** Other groups, named or not, are ignored, so
  a pattern can use groups for optional parts (such as an unread count) without
  changing which text becomes the key. Adding, removing or reordering those
  groups never breaks a rule, which an index-based "first group" would.
- **No match means the app's normal pile.** A notification that doesn't fit the
  patterns (for example "Telegram is updating") joins the app's ordinary pile
  instead of creating a pile of its own.
- **Rules only apply while the layout is Grouped.** List layout has no piles, so
  the tab says so and offers to switch the layout.

### Stored settings

A new key, next to the global configuration and the patterns:

```ts
grouping: Array<{
  app: string;            // matched case-insensitively against the app name
  enabled: boolean;
  patterns: Array<{
    field: "title" | "body";
    pattern: string;      // regular expression, may be empty
  }>;
}>;
```

It defaults to an empty list, so nothing changes until you add an app.

### Pattern examples

| Notification | Match In | Pattern | Key |
| --- | --- | --- | --- |
| title `Family` | Title | *(empty)* | `Family` |
| title `Alex (3 messages)` | Title | `^(?<group_key>.+?)( \(\d+ messages?\))?$` | `Alex` |
| title `Alex (#general, Work)` | Title | `\((?<group_key>.+)\)$` | `#general, Work` |
| body `Work · Invoice #1042` | Body | `^(?<group_key>[^·]+?) ·` | `Work` |
| title `Build failed: web-app #142` | Title | `: (?<group_key>\S+) #\d+$` | `web-app` |
| title `Build failed: web-app #142` | Title | `web-\w+` | `web-app` (no named group: whole match) |

### Window sketch

A third tab next to Global and Patterns:

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ Notification Configurator              [ Global | Patterns | Grouping ]      │
├──────────────────────────────────────────────────────────────────────────────┤
│ ┌──────────────────────────────────────────────────────────────────────────┐ │
│ │ ⓘ Grouping rules only apply to the Grouped layout.        [Use Grouped]  │ │  ← only when
│ └──────────────────────────────────────────────────────────────────────────┘ │    Layout ≠ Grouped
│                                                                              │
│ Applications                                                                 │
│ These apps get one pile per group key. Other apps keep one pile each.        │
│ ┌──────────────────────────────────────────────────────────────────────────┐ │
│ │ [icon] Telegram           2 patterns                          [on]    ›  │ │
│ │ [icon] Thunderbird        1 pattern                           [on]    ›  │ │
│ │ [icon] build-watcher      1 pattern                           [off]   ›  │ │
│ └──────────────────────────────────────────────────────────────────────────┘ │
│                                                     [ + Add Application ]    │
└──────────────────────────────────────────────────────────────────────────────┘
```

**Add Application** dialog:

```
┌──────────────────── Add Application ─────────────────────┐
│ 🔍 tele                                                   │
│ ┌──────────────────────────────────────────────────────┐ │
│ │ [icon] Telegram                                      │ │
│ │ [icon] Telegram Desktop (Flatpak)                    │ │
│ └──────────────────────────────────────────────────────┘ │
│ Not listed?                                              │
│ Name as shown on its notifications  [______________]     │
│                                     [ Cancel ]   [ Add ] │
└──────────────────────────────────────────────────────────┘
```

**App detail**, opened like a pattern:

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ ‹ Back                          Telegram                           [Delete]  │
├──────────────────────────────────────────────────────────────────────────────┤
│ Application                                                                  │
│ ┌──────────────────────────────────────────────────────────────────────────┐ │
│ │ Name                                       Telegram                      │ │
│ │ Enabled                                                        [on]      │ │
│ └──────────────────────────────────────────────────────────────────────────┘ │
│                                                                              │
│ Grouping Patterns                                                            │
│ Tried top to bottom. The group named "group_key" gives the group key;        │
│ without it, the whole match does. If none match, the notification joins      │
│ Telegram's normal pile.                                                      │
│ ┌──────────────────────────────────────────────────────────────────────────┐ │
│ │ ▾ 1. Title · ^(?<group_key>.+?)( \(\d+ mess…               [↑] [↓] [🗑]   │ │
│ │      Match In        [ Title ▾ ]                                         │ │
│ │      Pattern         ^(?<group_key>.+?)( \(\d+ messages?\))?$            │ │
│ │ ▸ 2. Body · ^(?<group_key>[^:]+):                          [↑] [↓] [🗑]   │ │
│ └──────────────────────────────────────────────────────────────────────────┘ │
│                                                         [ + Add Pattern ]    │
└──────────────────────────────────────────────────────────────────────────────┘
```

- **An invalid pattern** gets GNOME's error style on its row, with the reason as a
  tooltip. At runtime it counts as no match.
- **A pattern with groups but none named `group_key`** gets a warning hint on
  its row ("No group named group_key; the whole match is used"), since that is
  most likely a mistake.
- **The row summary** ("1. Title · …") shows the field and pattern, so a
  collapsed list stays readable.

## Resolving the group key

```mermaid
flowchart TD
    A[Notification arrives] --> B{Layout for this<br/>notification is Grouped?}
    B -- no --> L[List layout:<br/>one card per pile, as today]
    B -- yes --> C{App is in the Grouping<br/>list and switched on?}
    C -- no --> K1[key = app]
    C -- yes --> D[Take the app's next pattern]
    D --> E[text = title or body,<br/>per Match In]
    E --> F{Pattern valid<br/>and matches text?}
    F -- no --> G{More patterns?}
    G -- yes --> D
    G -- no --> K1
    F -- yes --> H[candidate = group named group_key,<br/>or the whole match if the<br/>pattern has no such group]
    H --> J{candidate empty<br/>after trimming?}
    J -- yes --> G
    J -- no --> K2[key = app + candidate]
    K1 --> P[Find or create pile]
    K2 --> P
```

Rules:

- **Keys are case-sensitive and trimmed.** "Alex" and "alex" can be different
  subjects.
- **An empty capture counts as no match**, so the next pattern gets a chance. That
  includes a `group_key` group that didn't take part in the match, for example
  inside an optional part.
- **The key is fixed when a card is created.** If an app later updates the
  notification's title, the card stays in its pile. Moving cards between piles
  mid-display would be jarring and could make piles appear and vanish.
- **The app is always part of the key.** Two apps that produce the same key
  never share a pile.

## Finding the pile

Today a pile is found by *same source* + *same position settings*. This adds
*same group key*:

```mermaid
flowchart TD
    P[Card with source, position<br/>and group key] --> Q{A pile with the same<br/>source, position and key<br/>that isn't leaving?}
    Q -- yes --> R[Insert the card per Pile Order;<br/>if it becomes the top card,<br/>restart that pile's timer]
    Q -- no --> S[Create a pile and queue it]
    S --> T{Row has room<br/>and is under Maximum<br/>Visible Piles?}
    T -- yes --> U[Place the pile:<br/>next to the app's other piles<br/>if there are any, otherwise<br/>at the row's inner end]
    T -- no --> V[Wait in the queue;<br/>its cards collect there]
    V -->|a pile leaves| T
```

Everything else about a pile stays as it is: hover fans it out, the top card
expires and the next one moves up, and the pile leaves after its last card. For
listed apps that all happens **per group key**, which is the point: a busy
subject doesn't push a quiet one off the screen.

## Placing piles of the same app

With several piles per app, the row fills up faster, and piles of the same app
could end up scattered between other apps. Proposal: **a new pile is placed right
next to the existing piles of its app**, on the inner side, so an app's piles stay
together. A pile for a new app goes where new piles go today.

```mermaid
flowchart LR
    subgraph before[Row before]
        M1[Calendar] --- T1[Telegram: Family]
        T1 --- C1[Thunderbird: Work]
    end
    subgraph after[A message from Alex arrives]
        M2[Calendar] --- T2[Telegram: Family]
        T2 --- T3[Telegram: Alex]
        T3 --- C2[Thunderbird: Work]
    end
    before --> after
```

## What changes elsewhere

- **"Maximum Visible Apps" becomes "Maximum Visible Piles".** The setting keeps
  its stored name and value; only the label changes, since a pile is no longer
  always an app.
- **The pile header stays as GNOME draws it** (app icon and name). The subject is
  usually visible in the card itself. See the open questions.
- **The notification center is unchanged.** It keeps GNOME's per-app groups.
  Splitting it by group key would mean replacing GNOME's own message list, which
  is a much bigger change.
- **Apps that replace their notification per subject** (one notification per
  subject, updated in place) end up with one card per pile that updates each
  time. That is still useful: one visible pile per subject.
- **Import and export** include the Grouping list.

## Edge cases

| Case | Behaviour |
| --- | --- |
| The same app is listed twice | The first enabled entry wins; the tab marks the duplicate |
| A pattern matches an empty string | Treated as no match; the next pattern is tried |
| A listed app has no patterns | Behaves as not listed |
| A pile waits in the queue and more notifications arrive for it | They join the queued pile and play their sounds when it appears |
| The row is full of one app's piles | Later piles wait in the queue, whatever app they're from, as today |
| A notification is critical | It goes on top inside its pile; the row order doesn't change |
| Grouping rules change while piles are showing | Existing piles keep their cards; new notifications use the new rules |
| A pattern override changes the position for some of an app's notifications | Those notifications go to a different row, so they get their own piles there, as today |

## Out of scope

- A preview in the settings window that shows which pile a sample title and body
  would go to.
- Grouping the notification center by group key.
- Ready-made rules for specific apps (possible later, once real notification
  formats are checked).

## Open questions

1. **Which apps do you want to split first?** I'd like to check what their
   notifications look like on GNOME 51 before building, to make sure title and
   body patterns cover them.
2. **Pile header.** Keep GNOME's app header (recommended), or show
   "App › group key" so piles are easier to tell apart at a glance.
3. **Keeping an app's piles together.** Recommended as described. The alternative
   is placing every new pile at the inner end, regardless of app.
4. **Per-app limits.** Should there be a cap on how many piles one app can show at
   once, so a single app can't take over the row? Recommended: not for now;
   Maximum Visible Piles already limits the row.
