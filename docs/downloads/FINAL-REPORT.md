# Marquis Download Manager: final report

Release status (2026-12-10): first shipped in version 4.0.41928, the release candidate recorded in
[docs/TEST-RESULTS-2026-12-10.md](../TEST-RESULTS-2026-12-10.md); store submission is a manual step. Since then, "Open" and the engine's Connect ask for
their permission first in the click, as Firefox requires.

Version 1.0 is commit `ac96f09`, 2.0 is `2971133`; 2.1, `aeb2eba`, brought player recognition, the video control
and the Site Grabber into one application. The commit after it renamed what people see (Site Grabber is "Find Website Files",
and so on: see the table in the continuation state); this report keeps the names used in the code. What is left to do:
[CONTINUATION-STATE.md](CONTINUATION-STATE.md). Baseline comparison: [V2-PARITY-AUDIT.md](V2-PARITY-AUDIT.md). First
design: [STAGE1-AUDIT-ARCHITECTURE.md](STAGE1-AUDIT-ARCHITECTURE.md). Engine: [native/README.md](../../native/README.md).

Status words: **Tested** (built, and checked by the test named), **Partial** (works with the limit stated), **Engine** (only
with the optional native engine), **Not done** (with the reason).

## 1. Initial audit

The worker (`background.js`) is a classic service worker with `importScripts`; Firefox runs it as an event page whose
`background.scripts` must list every import (enforced by `tools/build.js`). The popup loads tools lazily from
`<template>` + `SECTION_SCRIPTS`. `capture_store.js` showed the IndexedDB pattern (additive upgrades,
`onversionchange`); `url_list.js` and `seo_crawler.js` already had URL parsing, robots.txt parsing and credential-free
crawling; Shield's `.shd-*` components are the current page design. No `downloads`, `contextMenus` or
`nativeMessaging` permission existed. Details in the Stage 1 record.

## 2. Comparison with Internet Download Manager

IDM was used only as a functional reference. No IDM code, name, wording, icons or layout are used, and no code from GPL
projects. Test names: `v2` = `e2e_v2`, `native` = `e2e_v2_native` and `e2e_native`, `grab` = `e2e_v2_grabber` and
`e2e_grabber`, `engine` = `native/test/engine_test.mjs`, `core` = `tests/download_core.selftest.js`.

| Function | Marquis 2.0 | Status |
|---|---|---|
| List with many columns, sorting, own column choice and order | 20 columns, saved | Tested (v2) |
| Category and queue tree, search, filters, multi-select, right-click menu | Yes | Tested (v2, `e2e_downloads_ui`) |
| Toolbar: add, resume, stop, stop all, delete, delete completed, queue, scheduler, options, grabbers | Yes, following the selection | Tested (v2) |
| Properties: address, name, folder, queue, priority, limits, history | Yes; a download with data asks before it starts over | Tested (v2, native) |
| File information before the download starts | Yes: size, type, resume support, new category or queue, later or now; for typed and (setting) captured links | Tested (v2) |
| Progress window with the parts of the file | Real parts from the engine; browser downloads have one connection | Tested (v2, native) |
| Dynamic segmentation, connection reuse | A connection is added only while it makes the file at least 10 % faster | Tested, Engine |
| Resume | Only when the server proves the file is unchanged (strong ETag or Last-Modified) | Tested (engine) |
| Takeover of browser downloads | Rules by extension, content type, size, site, address; own keys. Optional takeover by the engine: the browser's copy waits and continues if the engine cannot have the file | Tested (v2, native) |
| Speed limits | All, per server, per queue, per download | Tested, Engine |
| Download quotas | Rolling, pausing and continuing by themselves; browser and engine counted separately | Tested (v2, engine, native) |
| Proxy (HTTP, SOCKS5, sign-in), site sign-in (Basic, Digest) | Passwords only in the engine's memory | Tested (engine, native), Engine |
| Other request headers | Typed per download, sent only to that site, memory only; sign-in headers refused | Tested (engine, native), Engine |
| Queues, scheduler | Daily or once on a date, start and stop all, next queue, show the last file | Tested (v2), showing the file: not tested |
| Shut down or sleep the computer when done | | Not done: never unexpected, not needed for the rest |
| Video grabber | Direct files, HLS and DASH with a choice of quality and audio, read from JW Player, Video.js, Plyr, Shaka and any other player that loads its media openly | Tested (`e2e_media`, native), streams: Engine; Plyr and Shaka not tested with a real player |
| Joining separate video and audio | With an FFmpeg the user installed; two files without it | Tested for WebM (`e2e_join`); MP4 and MPEG-TS use the same call but were not tested (no such FFmpeg here) |
| YouTube: recognising the player | Player, title, playing or paused, size and length, also after moving to the next video and when embedded elsewhere | Tested (`e2e_players`, and real YouTube: `live_players`) |
| YouTube: downloading | | Not done: store policy and YouTube's terms. Addresses of YouTube videos are refused wherever they come from |
| Floating control on videos | On every recognised player, on by default | Tested (`e2e_players`) |
| DRM, encrypted or live streams | Recognised and refused with the reason | Tested (`e2e_media`) |
| Site Grabber | Five-step wizard, templates, styles, scripts and fonts, offline copy as a ZIP, saved, duplicated, exported, imported and scheduled projects | Tested (grab) |
| ZIP preview before downloading | Reads only the end of the file | Tested (v2) |
| Virus check | Microsoft Defender, optional, report only | Tested (engine), Engine |
| FTP | | Not done: removed from browsers, obsolete in .NET |
| Downloads of other desktop programs | | Not done: an extension cannot see them |

Marquis does not claim IDM's speed: section 15 shows when several connections help and when they do not.

## 3. Final architecture

```
entry points ──► DownloadService (worker, scripts/download_service.js) ──► BrowserDownloadBackend (chrome.downloads)
 right-click, floating button, Shift+Alt+click,   validate ► classify ► name ► duplicates     └► NativeDownloadBackend
 capture of browser downloads, Add form, clipboard,  ► backend ► queue ► progress ► finish        (download_engine_bridge.js)
 drag and drop, link picker, Site Grabber, Media     ► notify ► history/stats                        Native Messaging ► relay ►
 panel, popup                                       IndexedDB marquis-downloads (download_store.js)    named pipe ► engine daemon
```

| File | Role |
|---|---|
| `scripts/download_core.js` | Pure rules: job schema v1 + migration, URL checks, names, categories, duplicate identity, URL redaction, capture rules, schedule times, streaming SHA-256 |
| `scripts/download_store.js` | IndexedDB `marquis-downloads` |
| `scripts/download_service.js` | The service: add, queue pump, browser backend, controls, settings, queues, categories, extension scheduler, menus, link picker, media scan, capture script registration, messaging |
| `scripts/download_engine_bridge.js` | Native backend (Native Messaging) |
| `scripts/download_capture.js` | Page script: video control, file link button, modifier clicks |
| `download_manager.html`, `scripts/download_manager.js` | Download Manager page |
| `scripts/site_grabber.js` | Site Grabber: the Crawl, Files and Projects views of the same page |
| `site_grabber.html` | Redirect for old links and bookmarks |
| `scripts/downloads_popup.js` | Popup section |
| `scripts/page_ui.js` | DOM builders for the two pages (`.shd-*` components) |
| `native/engine/` | Marquis Download Engine (C#, .NET 10) |

## 4. Service design

One entry: `add(request)`. It validates the address (http/https only, no user:password, 8 KB cap), builds a job,
classifies it, resolves the name (user name > Content-Disposition from a HEAD probe > URL > host; Windows-safe,
length-capped, extension kept), checks duplicates by address identity (tracking and signature parameters ignored),
picks the backend (engine only once it answered), places it in a queue and lets the pump start it. Every other
operation (`control`: pause, resume, retry, cancel, remove, delete file, show; `move`, `edit`, settings, queues,
categories, history) goes through the same module. Pages use `{ action: 'dl', op }` messages and the `downloads` port
(changed jobs only, at most 4 pushes a second). Content scripts may only ask for `config`, `capture` and `bypass`.

Job object (schema 1): `id, url, originalUrl, finalUrl, filename, ext, mime, size, site, referrer, category, queueId,
priority, backend, status (queued, scheduled, active, paused, completed, failed, canceled), received, speed, eta,
createdAt, startedAt, completedAt, error {code, message}, resume {canResume, etag, lastModified}, source, description,
subdir, checksum {expected, actual, verified}, dedupeKey, browserId, path, warning, connections, scheduledAt, position,
target, conflict, pausedBy, profile`. `migrate()` fills new fields, turns unknown states into `failed` and drops
records without an id or a valid address (counted, never fatal). Never stored: cookies, Authorization or other
request headers, passwords. Referrers are stored without secret parameters; finished and cancelled records keep the
address without tokens/signatures; failed ones keep the full address only while a retry may need it.

## 5. Browser download capabilities

| Capability | Status |
|---|---|
| Start, progress (1 s poll only while browser downloads run), pause, resume, cancel, retry, remove, delete file (two-step), show in folder, open (needs `downloads.open`, never for programs) | Implemented |
| Resume | The browser's own; offered only when the browser reports `canResume`. Retry always restarts (Chrome can report `canResume` for servers without Range and then fail) |
| Recovery after worker or extension restart | Implemented: active records are matched to the browser's list again (tested in Chromium) |
| Size validation | Server-announced size vs saved size, shown as a warning |
| SHA-256 | Implemented in the page: the user picks the saved file (the extension cannot read the download folder); subtle.digest up to 256 MB, streaming SHA-256 above |
| Name collisions | Keep both (numbered) or Replace (confirmed); Skip and Rename in the duplicate prompt |
| Segmentation, speed limit, per-server limits | Unsupported by the browser API; Needs the engine |
| Firefox specifics handled | Paused shows as `interrupted` + `paused`; Content-Disposition used only when a name is passed; failed attempts cleaned with cancel + erase |

## 6. Right-click

Link, image, media file, links in the selection, **Inspect media on this page**, choose links on the page, and grab files from
the site. They need only the `contextMenus` permission. "Inspect media" is there on pages, frames, video and audio of any kind
(YouTube's `blob:` player included) and on the toolbar button; it opens the Media Grabber for that tab with the player that was
clicked chosen. YouTube shows its own menu first: right-click a second time, or use the toolbar button. A download that still
needs the optional `downloads` permission opens the manager, which says why and asks; nothing fails silently.

## 7. Floating video control

On by default, needs no optional permission. Pointing at a player shows one small Marquis button inside its upper right corner:
**Download** for a direct file, **Inspect video** for a stream (opens the Media Grabber with that player chosen), and
**YouTube video** or **Protected video**, with an information mark instead of an arrow, for players that are only recognised.

The page script (every frame) has one delegated `pointerover` listener and no polling or page-wide observers. Players draw
their own layers over the video, so it looks for the video under the pointer, through open shadow roots, and accepts it only
when the layer belongs to the same player (a dialog over a video does not count). Replaced players and single-page navigation
need nothing extra. Only the player showing the button is observed (moved, resized, removed); it hides in fullscreen. The
button is in a closed shadow root, never moves on hover, acts only on real clicks, and leaves the player's own clicks alone.

Settings: the control, the same button beside links to files (off by default, as before), and websites without either. They
reach open pages at once through `storage.local`. `videoControl` is a new setting: what users saved for the older button
(`floating`) is unchanged.

## 8. Automatic capture

`downloads.onCreated` with rules: extensions or content types, smallest and largest size (Firefox learns the size a moment
later, so the rule waits for it), excluded sites and address patterns; never private windows, blob/data downloads or
Marquis' own. Held keys (default Alt, own choice) leave one download to the browser. A captured download joins the list
while the browser keeps doing the transfer, so POST bodies and sign-ins are never lost. With the engine connected, "Let the
engine take captured downloads over" pauses the browser's copy, drops it only when the engine is receiving the same file
(size and type agree), and continues it when the engine cannot have the file.

## 9. Download Manager page

One application, `download_manager.html`: Downloads, Media Grabber, Site Grabber (Crawl, Files, Projects), Queues, Categories,
Insights, Settings, in one sidebar. Every entry point (popup, right-click, video control, scheduled runs) uses the tab that is
already open. The list has a toolbar, a category and queue tree, columns the user chooses, and details; windows: Properties,
Progress, File information, stream quality. Settings start with a table of what works right now; a feature whose permission is
missing shows what it needs instead of a switch. Addresses can be typed, pasted, dropped, imported and exported. Keyboard:
menus open with focus on the first entry, arrow keys move, Escape closes. Hover changes colours only. Screenshots:
`tools/shield-poc/shots/downloads/` (`dl_shots.mjs`).

## 10. Queues and scheduler

General, Priority, Scheduled and own queues: downloads at once, start and stop (one or all), reorder, retry failed, a speed
limit (engine), and what happens when the queue is empty (start another queue, show the last file). Schedules: every week on
chosen days, or once on a date, with an optional stop time.

| Scheduler | Runs when |
|---|---|
| Extension (queues, Site Grabber projects) | Only while the browser runs; a start missed while it was closed happens when it opens |
| Engine (start time of one download) | With the browser closed; after a restart of the computer only with `install --autostart` |

## 11. Categories

Programs, Archives, Documents, Images, Videos, Audio, Other, plus custom categories matched (first) by site,
filename pattern, extension or MIME prefix; built-in extension lists and folders are editable. Optional per-category
folders inside the browser's download folder (browsers allow nothing else; the engine uses its own folder).
Implemented.

## 12. Site Grabber

Wizard: start address and template, pages, files, limits, review; crawling can start from any step. Depth 0–5, up to 2000
pages and 20 000 files, one to four requests at a time, at least 250 ms apart (more if robots.txt asks). robots.txt follows
RFC 9309: a readable file is obeyed, a 4xx answer means no rules, a 5xx answer or no answer closes the site. No cookies; pages
that need a sign-in are listed and never retried; scripts are not run, so pages built by scripts stay empty.

Files come from links, media elements, and (with page assets on) stylesheets, scripts, icons, fonts and what the stylesheets
use. **Offline copy:** a ZIP of the pages read, with links, `srcset`, inline styles and stylesheets pointing at the copies;
links to anything not copied stay online; up to 500 MB and 5000 files; what could not be saved is listed in it.
**Projects** continue, duplicate, export and import (imported files are checked field by field), and can run daily or once: an
alarm opens the Download Manager (or uses the open one) at the Site Grabber and runs the project; a run whose time comes during
another crawl waits for it. New files can go straight to the download list.

## 13. Media

Read only when asked: players in every frame and open shadow root (direct, MediaSource, HLS, DASH, protected), with their state,
size and length, media addresses the page loaded, and the sources kept by JW Player, Video.js, Plyr and Shaka Player. On YouTube
the player and its title are recognised and no playback address is read. Direct files the server confirmed are marked Downloadable. A stream is offered only after its manifest was read
and found unencrypted, finished and complete: byte ranges, open-ended timelines and nested base addresses are handled; live,
encrypted or DRM streams, streams in several periods and streams that change format are refused with the reason. The engine
fetches the parts in order and continues an interrupted stream at the next part.

## 14. Native engine status

Implemented and verified on Windows: C# .NET 10, no third-party packages (`native/engine/Engine.cs`, `EngineMore.cs`,
`Program.cs`). Added in 2.0: limits per download, server and queue, quotas, proxy and site sign-in, stream part lists,
FFmpeg joining, Defender scan, `Retry-After`; see native/README.md.
Dynamic segmentation with adaptive connection count, connection reuse, If-Range resume with strong validators,
restart on a changed file, no resume without validators, positional writes into one preallocated part file, size
check, SHA-256 (and expected-hash check), atomic rename with Keep both/Replace, per-download and per-host limits,
token-bucket speed limit, retry with jittered exponential back-off, 30 s read timeout, 429/503 back-off, scheduler,
persistence (`jobs.json`, atomic), reveal in Explorer (never opens files). Host: browser-started relay checks the
caller, starts or reuses the daemon (`CREATE_BREAKAWAY_FROM_JOB` when allowed) and relays frames over a
current-user-only named pipe; registrations for Chrome, Edge, Brave, Chromium, Vivaldi (Opera reads Chrome's) and
Firefox from one install command. Built framework-dependent (`dotnet MarquisDownloadEngine.dll`, `.cmd` launcher):
this machine's device policy blocks new unsigned executables (the NativeAOT build and a Rust test binary were both
denied), while the signed `dotnet.exe` runs the engine. Linux/macOS registration: documented, not automated (Future).

## 15. Segmented test results

`node native/test/engine_test.mjs`: 43 checks, all pass (results in `native/test/results.json`). The 1.0 checks:

| Check | Result |
|---|---|
| Ranged 8 MB, 1 MB/s per connection | complete, SHA-256 exact, 2 splits, 3 connections |
| Server without Range | single connection, no splits, exact |
| Unknown size (no Content-Length) | read to end, size recorded, exact |
| Two dropped connections | retried, exact |
| Paused at 2 MB, new process resumes | If-Range on every resumed range, no byte-0 request, exact |
| File changed while paused | part discarded, restarted, new content exact |
| No validators | part not kept, resume starts at byte 0, exact |
| Wrong expected SHA-256 | fails `CHECKSUM`, data kept as `.mqpart`; right hash completes |
| 403 | `AUTH` (the extension falls back to the browser) |
| 512 KB/s limit, 2 MB | 3.9 s |
| Per-download limit 2 / per-host limit 2 | peak 2 / 2 |
| Server answering 429 above 2 connections | backs off, completes exact |
| 256 MB file | exact, peak working set 43 MB |

Throughput (12 MB unless noted; includes process start):

| Server | Connections asked | Peak | Seconds | MB/s |
|---|---|---|---|---|
| 1 MB/s per connection | 1 | 1 | 17.29 | 0.69 |
| 1 MB/s per connection | 2 | 2 | 9.36 | 1.28 |
| 1 MB/s per connection | 4 | 4 | 6.97 | 1.72 |
| 1 MB/s per connection | 8 | 4 | 6.90 | 1.74 |
| 2 MB/s link shared by all connections (16 MB) | 1 | 1 | 9.13 | 1.75 |
| 2 MB/s link shared by all connections (16 MB) | 4 | 3 | 8.42 | 1.90 |
| Local, unthrottled (128 MB) | adaptive | 1 | 1.08 | 118 |

Reading: segmentation helps only when the server limits each connection; on a link that is already full it adds
nothing (the controller stopped at 3 of 4 connections), and on a fast local server the file finished before a second
connection was worth adding. The ramp (one connection per 1.5 s) costs time on short transfers.

Extension + engine (`tools/shield-poc/e2e_native.mjs`): 12/12 in Chrome, Brave and Firefox: install registers the
host, connect/hello, downloads go to the engine, several connections seen in progress, engine SHA-256 exact, pause and
resume through the engine, sign-in-only file falls back to the browser, speed limit from Settings enforced (~4 s for
2 MB at 512 KB/s), a scheduled job ran after the browser closed; uninstall removes every registration.

## 16. Storage design

IndexedDB `marquis-downloads` v1 (separate from the Recorder's `marquis-captures`): `jobs` (indexes status,
dedupeKey), `queues`, `categories`, `kv` (settings), `stats` (per day: completed, failed, bytes, time, by category,
by site; 90 days), `projects` (Site Grabber). Metadata only: no file bytes, no Base64. Upgrades only create stores;
records are migrated on read and bad records skipped. Progress is written at most every 2 s, state changes at once.
History is capped at 5 000 finished records. The engine keeps its own `jobs.json` (atomic replace) and its part
files beside the target.

## 17. Browser compatibility

2026-12-03, after the interface refinement (puppeteer-core; Chrome, Firefox and Brave as installed), passed/total:

| Suite | Chrome | Firefox | Brave |
|---|---|---|---|
| Players, video control, right-click, one application (`e2e_players`) | 46/46 | 45/45 | 46/46 |
| Real YouTube (`live_players`) | 3/3 | 3/3 | 3/3 |
| Page (`e2e_v2`, `e2e_downloads_ui`, without permission) | 43, 34, 5 | 43, 34, 5 | 43, 34, 5 |
| Engine (`e2e_v2_native`, `e2e_native`) | 22, 12 | 22, 12 | 22, 12 |
| Site Grabber (`e2e_v2_grabber`, `e2e_grabber`) | 28, 27 | 28, 27 | 28, 27 |
| Media (`e2e_media`) | 23/23 | 23/23 | 23/23 |
| Browser downloads (`e2e_downloads`) | 22/22 | 21/21 | 22/22 |
| Capture (`e2e_downloads_capture`) | 19/19 | 19/19 | 19/19 |
| Toolbar popup (`popup_real`) | 8/8 | 8/8 | 8/8 |
| Shield (`e2e_shield2`, `e2e_hardening`, `e2e_video`) | 28, 15, 36 | 27, 10, 36 | 28, 15, 36 |

All complete. Also: Shield stages 2 to 8 in Chrome (18, 25, 18, 16, 10, 15, 7), the engine alone 43/43, joining real video and
audio 6/6, and the Node self-tests, all on the final build. One engine check ("Quota lifted: it continues and completes") failed
in the first Chrome run and passed when the suite ran again: the engine can mark a download as held by a quota just after its last
byte arrives, so a complete file keeps the note "download limit reached". In 2.1, three older checks were changed because the behaviour they asserted was
the defect: no control on `blob:` players, no menus without the Downloads permission, and no page script by default.

Automated browsers cannot open the right-click menu or answer permission prompts: the entries, their actions and the page that
asks are tested, the prompt itself is not. Edge cannot be tested here (this computer's policy blocks unpacked extensions) and
Opera is not installed.

## 18. Permissions and privacy changes

| Permission | Chrome | Firefox | Why |
|---|---|---|---|
| `contextMenus` | required | required | right-click entries; no install warning |
| `downloads` | optional | optional | browser backend and capture; asked on the Download Manager page (a new required warning would disable the published extension on update) |
| `downloads.open` | optional | optional | "Open file", asked on the first click |
| `nativeMessaging` | optional | optional | engine, asked on Connect |

No new host permission, no new Firefox data-collection category (records stay on the device). Privacy policy updated
in both `PRIVACY.md` and the in-app policy (what is stored, what is never stored, which sites are contacted).
Security: http/https only, credentials in addresses refused, URLs validated before every use, names and folders
sanitized, content scripts limited to three message types, no remote code, no eval, engine accepts only allow-listed
extension ids, writes only below its folder, never runs downloaded files. Chrome Web Store: the dashboard's permission
justifications need entries for `contextMenus`, `downloads`, `downloads.open` and `nativeMessaging` (the owner must
add them).

## 19. Performance

The page script adds one passive listener per frame; it does not wake the worker, and is not registered when the video control,
the file link button, modifier clicks and capture are all off. Media and links are read only on request. Browser downloads are
polled once a second only while some run; UI pushes at most 4 per second; rows update in place; lists draw 200 (manager)
or 300 (grabber) rows at a time. The worker parses about 97 KB more JavaScript at start (core, store, service,
bridge); the popup loads the section's scripts only when the section opens. The native port is closed 30 s after the
last native download so the worker can sleep. Engine: 64 KB buffers, 43 MB peak on a 256 MB file.

## 20. Files created and modified

Created: `download_manager.html`, `site_grabber.html`, `scripts/download_core.js`, `download_store.js`,
`download_service.js`, `download_engine_bridge.js`, `download_capture.js`, `download_manager.js`, `downloads_popup.js`,
`page_ui.js`, `site_grabber.js`, `tests/download_core.selftest.js`, `native/` (engine, README, test),
`docs/downloads/` (this report, Stage 1 record), `tools/shield-poc/dl_fixtures.mjs`, `dl_shots.mjs`,
`e2e_downloads.mjs`, `e2e_downloads_capture.mjs`, `e2e_downloads_ui.mjs`, `e2e_grabber.mjs`, `e2e_media.mjs`,
`e2e_native.mjs`.

Added in 2.0: `native/engine/EngineMore.cs`, `scripts/timer_worker.js`, `tools/shield-poc/e2e_v2.mjs`, `e2e_v2_native.mjs`,
`e2e_v2_grabber.mjs`, `e2e_join.mjs`, and in `docs/downloads/` the parity audit and the continuation state.

Modified: `manifest.json`, `platform/firefox/manifest.json` (permissions, background scripts), `background.js`
(Download Manager section), `Marquis.html` (tool option, popup template, privacy policy), `script.js`
(`SECTION_SCRIPTS`), `scripts/notify_sources.js` (`downloads` source), `styles/main.css` (`.mdl-*`, `.sg-*` block),
`PRIVACY.md`, `README.md`, `.gitignore`, `tools/shield-poc/harness.mjs` (`downloadDir` option),
`tests/background.selftest.js` and `tests/shield.selftest.js` (load the new worker scripts).

## 21. Remaining limitations

- Browser downloads: one connection, the browser's own resume, no speed limit. Quotas count them by the minute.
- Engine: Windows registration only; needs the .NET 10 runtime; files that need the browser's cookies stay with the browser;
  passwords and request headers must be typed again after the engine or, for a download added paused, the browser restarts.
- Streams: one part of at most 512 MB in memory (a DASH quality that is one large file above that is refused); several
  periods are not joined.
- FFmpeg joining is tested with WebM only (section 2).
- Video control: players in closed shadow roots and in frames the browser keeps extensions out of are not seen.
- Site Grabber: pages built by scripts are not seen; a scheduled run needs the browser to be running.
- The sound on completion plays only while the Download Manager page is open.
- Permission prompts cannot be clicked by the tests: the permissions were granted through the test copy of the manifest.
- Edge is not tested (this computer's policy blocks unpacked extensions) and Opera is not installed. Both run the Chromium
  code tested in Chrome and Brave.

## 22. Next steps

See "Next task" in [CONTINUATION-STATE.md](CONTINUATION-STATE.md). Before a store release: permission justifications for
`contextMenus`, `downloads`, `downloads.open` and `nativeMessaging`, and a signed engine installer.
