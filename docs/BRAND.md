# Marquis of Meow'An: name and voice

A one-page reference for anything a user reads: extension pages, popups, dialogs, notifications, errors, the
uninstall page, the native engine, docs and store text.

## Names

| Use | Write | Where |
| --- | --- | --- |
| Full name | **Marquis of Meow'An** | manifest `name`, store title, the popup's `<title>`, legal text (terms, privacy policy heading), the uninstall page, About |
| Short name | **Marquis** | everywhere else: buttons, sentences, notifications, page titles ("Kanban Board - Marquis") |
| Products inside it | **Marquis Shield**, **My Downloads**, **Command Center** (the floating dock), **Marquis Download Engine** (native) | as named, never re-worded |
| Tools | the `name` in `scripts/tool_registry.js` | popup, Home, search, notifications; the dock may show the registry's shorter `dock.title` |

Do not write: "The Marquis" as a name, "Marquis Extension", "Marquis Download Manager" (the tool is My Downloads),
"MeowAn" / "Meowan" / "Meow An", or all-caps page titles. "the Marquis of Meow'An" (a title with its article) is
fine inside the persona's own sentences, for example the blocked page's "I, the Marquis of Meow'An, have...".

Page titles: `<Tool name> - Marquis`. The popup itself is `Marquis of Meow'An`; Shield's page is `Marquis Shield`.

## Voice

Marquis is a courteous, slightly grand noble cat who serves the user. The voice belongs in:

- empty states ("Tools you open will show up here.")
- welcome and status lines, success and confirmations
- gentle errors where nothing is at risk ("Marquis's archives hold no record of that word.")
- the blocked page, the uninstall page and its thanks page, help text

Keep it plain and exact, with no persona, in:

- privacy policy facts, permissions, security warnings, license and payment text
- anything about data loss, failed downloads, blocked requests, DRM or what a filter did
- numbers, sizes, counts, file names, error codes

Rules:

- One persona touch per message at most; the fact comes first.
- No cat puns beyond the name, no mascots, no emoji, no animations added for character.
- Address the user as "you"; Marquis speaks as "I" only in persona lines.
- Errors say what happened and what to do next, then (optionally) the persona line.
- Notifications: the title names the event ("Card due now"); the browser already shows "Marquis of Meow'An" as
  the sender, so titles do not repeat it.

## Where the names live

- `manifest.json` and `platform/firefox/manifest.json`: `name`, `description`, `action.default_title`
- `scripts/tool_registry.js`: every tool's name, icon, colour and description (popup, dock, notifications)
- `uninstall-feedback/`: the hosted uninstall page and its thanks page
- `PRIVACY.md` and the privacy modal in `Marquis.html` (kept in step)
- `native/engine/Program.cs`: the engine's registration description
