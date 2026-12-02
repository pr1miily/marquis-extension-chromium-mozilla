# Marquis Download Manager: final report

Baseline `main` at `04474e1` (version 4.0.41927). Nothing is committed, pushed or published. Stage 1 record:
[STAGE1-AUDIT-ARCHITECTURE.md](STAGE1-AUDIT-ARCHITECTURE.md). Engine: [native/README.md](../../native/README.md).

Status words used below: **Implemented** (built and verified by tests), **Partial** (works with a stated limit),
**Needs the engine** (only with the optional native companion), **Unsupported** (deliberately not done), **Future**.

## 1. Initial audit

The worker (`background.js`) is a classic service worker with `importScripts`; Firefox runs it as an event page whose
`background.scripts` must list every import (enforced by `tools/build.js`). The popup loads tools lazily from
`<template>` + `SECTION_SCRIPTS`. `capture_store.js` showed the IndexedDB pattern (additive upgrades,
`onversionchange`); `url_list.js` and `seo_crawler.js` already had URL parsing, robots.txt parsing and credential-free
crawling; Shield's `.shd-*` components are the current page design. No `downloads`, `contextMenus` or
`nativeMessaging` permission existed. Details in the Stage 1 record.

## 2. IDM comparison

IDM was used only as a functional reference (pages read: home, support main, segmentation, customization,
starting_base, options, scheduler, grabber, starting). No IDM name, wording, icons or layout are used.

| IDM function | Marquis | Status |
|---|---|---|
| Dynamic segmentation, connection reuse | Same idea, but connections are added only while each raises throughput by 10 % or more | Implemented, needs the engine |
| Resume after interruption | Browser backend: the browser's own resume. Engine: If-Range with a strong ETag or Last-Modified only; a changed file restarts | Implemented |
| Takeover of browser downloads | Rules by extension, size, site and address; Alt+click bypass | Implemented (adoption, see 8) |
| Context menu, download all links | Link, image, audio/video, selection and page entries; link picker | Implemented |
| Video panel | Floating button on direct files + on-demand Media panel | Implemented; streams/DRM labelled, not downloaded |
| Queues, scheduler, completion actions | General/Priority/Scheduled/custom queues, per-queue and global concurrency, start/stop schedules, "queue finished" notice | Implemented; no shutdown action (Unsupported) |
| Categories with folders | 7 built-in + custom (site, name pattern, extension, MIME) and per-category folders | Implemented |
| Speed limiter, per-server connections | Engine token bucket and per-host cap; none for the browser backend (it cannot be enforced there) | Needs the engine |
| Site Grabber | Crawl with depth/page cap/scope/patterns, robots.txt, filters, sizes, projects, export | Implemented; offline mirror: Future (see 12) |
| Antivirus run after download | Not done: no automatic execution of downloads | Unsupported by design |

Marquis does not claim IDM-class speed. Segmentation exists only in the engine and the measured gain depends on the
server (section 15).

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
| `scripts/download_capture.js` | Page script: floating button, Shift+Alt+click, Alt bypass (registered only while needed) |
| `download_manager.html`, `scripts/download_manager.js` | Download Manager page |
| `site_grabber.html`, `scripts/site_grabber.js` | Site Grabber page |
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

Entries appear only in their context and only after `downloads` is allowed: link (http/https links), image, audio
and video (direct http/https sources only, so blob streams get no entry), selection (links and addresses written as
text; one link downloads, several open the picker), page ("Choose links on this page…") and "Grab files from this
site…". Implemented; tested in Chrome, Brave, Firefox.

## 7. Floating button

Closed shadow root, one delegated `pointerover` listener, no DOM scans or observers; shown only for links to known
file types or with a `download` attribute, and inside `<video>`/`<audio>` with a direct http(s) source (never for
blob/Media Source or protected media). Placed next to the link or in the media's top-right corner, clamped to the
viewport, hidden in fullscreen, light/dark from the Marquis theme, colour-only hover, focus ring. Only the button takes
clicks; other clicks are untouched. The button and Shift+Alt+click act only on real user input (`isTrusted`), so a
page cannot fire synthetic clicks to make Marquis download something (found in the security review, tested). Global switch and per-site exclusions (applied as `excludeMatches`, so excluded
sites never load the script). Implemented.

## 8. Automatic capture

`downloads.onCreated` with rules: extensions, minimum size, excluded sites (subdomains too) and address patterns;
never private windows, never blob/data downloads, never Marquis' own downloads. Alt+click on a link bypasses the next
download. It does not touch navigation. A captured download joins the Marquis list (queue, category, history,
notifications) while the browser keeps doing the transfer: nothing is cancelled and restarted, because a restart
would lose POST bodies and sign-ins. Implemented as adoption; moving captured downloads to the engine is Future.

## 9. Download Manager UI

Standalone page with the Shield-style sidebar: Downloads (All/Active/Queued/Paused/Completed/Failed with counts,
search, category and queue filters, multi-select actions, per-row actions, expandable details with address, saved
path, source, backend, resume ability, errors, queue/priority/category/note, SHA-256 check, delete file), Media,
Queues, Categories, Insights, Settings, plus the link picker and the Add form (addresses, clipboard, drag and drop,
name, note, expected SHA-256, priority, paused, engine and start time when the engine is connected). Empty, loading,
error and success states; rows update in place without stealing focus. Registered in the tool registry (popup
section "Download Manager" with live count, quick add, and links to the manager, the link picker, the Site Grabber and
the Media panel) and in notifications (source `downloads`, click opens the manager). Screenshots of all nine themes:
`tools/shield-poc/shots/downloads/sheet_*.png`.

## 10. Queues and scheduler

Queues: General, Priority (starts first), Scheduled, and custom ones; per-queue and global concurrency, start/stop
(stopping pauses what the browser can resume), reorder (move up/down), retry failed, delete custom queue (jobs move to
General), "queue finished" notification.

| Scheduler | Runs when | Status |
|---|---|---|
| Extension scheduler (queue start/stop times, days of week, `chrome.alarms`) | Only while the browser runs; an alarm missed while it was closed fires at the next start | Implemented |
| Native scheduler (per-download start time) | In the engine daemon, with the browser closed; after a reboot only with `install --autostart` | Implemented, needs the engine (tested: job ran after the browser closed) |

The two are labelled separately in the UI. Completion actions such as shutting the computer down: Unsupported.

## 11. Categories

Programs, Archives, Documents, Images, Videos, Audio, Other, plus custom categories matched (first) by site,
filename pattern, extension or MIME prefix; built-in extension lists and folders are editable. Optional per-category
folders inside the browser's download folder (browsers allow nothing else; the engine uses its own folder).
Implemented.

## 12. Site Grabber

Crawl from a start address with depth 0-5, a page cap (≤ 2000), host-only or subdomains, include/exclude patterns,
a pause between requests (≥ 250 ms, raised to robots.txt Crawl-delay up to 10 s), two requests at a time, 429/503
back-off. robots.txt is always followed; requests carry no cookies; 401/403 and sign-in redirects are listed as
restricted and never retried; JavaScript is not run. Discovery: links to files, `img` (src, data-src, largest
srcset), `source`, `video` (src, poster), `audio`, `track`, `embed`, `object`, including files on other hosts the pages
use. Explorer: groups by type, filters by extension, host, address pattern and size (after "Check sizes", HEAD, no
cookies), choose and download through the Download Manager into `Site Grabber/<host>/<site folders>` (or by type, or
flat), export CSV/JSON, save/open/delete projects (resumable crawl state). Limits: 20 000 files, 300 rows drawn at a
time. Implemented; tested on a local multi-page site.

Offline mirroring, evaluated: a faithful mirror needs every HTML page saved with its links, `srcset`, inline styles
and CSS `url()` references rewritten to local paths, query-string pages mapped to unique files, and scripts that
build pages at run time would still break. The extension can only save inside the browser's download folder, one
download entry per file, so a site of a few hundred pages floods the browser's download list. Result: not shipped;
the Grabber saves the files a site offers with the site's folder structure. A static-site mirror is Future (best done
in the engine, which can write a folder tree directly).

## 13. Media detection

On request only (Media panel, popup "Media on this page"); every frame is read: `<video>`/`<audio>` (resolution,
duration, sources, subtitle tracks) and media addresses the page loaded (resource timing). Results: direct files
(downloadable, with size and type from one HEAD), Media Source streams ("streamed in pieces, not a single file"), HLS
(qualities listed, "not downloaded yet"), encrypted HLS and EME/DRM media ("Protected", keys never requested), DASH
("stream"). Subtitle tracks download separately. Per-site: the floating-button exclusion list also turns off media
scanning for that site. Implemented; tested with ClearKey EME in all three browsers. HLS/DASH download: Future
(engine, unencrypted only).

## 14. Native engine status

Implemented and verified on Windows: C# .NET 10, no third-party packages (`native/engine/Engine.cs`, `Program.cs`).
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

`node native/test/engine_test.mjs`: 22 checks, all pass (results in `native/test/results.json`).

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

Full regression on the final build (puppeteer-core; Chrome 158, Brave 158, Firefox 161), passed/total:

| Suite | Chrome | Brave | Firefox |
|---|---|---|---|
| Shield stages 2-8 (`e2e_stage2`..`8`) | 18, 25, 18, 16, 10, 15, 7 | 18, 25, 18, 16, 10, 15, 7 | 18, 26, 18, 16, 10, 15, 7 |
| Shield 2.0, hardening, video (`e2e_shield2`, `e2e_hardening`, `e2e_video`) | 28, 15, 36 | 28, 15, 36 | 27, 10, 36 |
| Real toolbar popup (`popup_real`) | 8/8 | 8/8 | 8/8 |
| Downloads: service and browser backend (`e2e_downloads`) | 22/22 | 22/22 | 21/21 |
| Capture (`e2e_downloads_capture`) | 19/19 | 19/19 | 19/19 |
| Manager UI (`e2e_downloads_ui`) / without permission | 32/32, 5/5 | 32/32, 5/5 | 32/32, 5/5 |
| Site Grabber (`e2e_grabber`) | 24/24 | 24/24 | 24/24 |
| Media (`e2e_media`) | 14/14 | 14/14 | 14/14 |
| Engine over Native Messaging (`e2e_native`) | 12/12 | 12/12 | 12/12 |

All existing suites pass unchanged (no regression in Shield, video, popup or the Bulk/SEO/Focus/Blocker paths they
cover). Node self-tests: `download_core` 49, `background`, `shield`, `shield_custom`, `url_list`, `seo_crawler`,
`scriptlets` all pass; the engine's own suite 22/22. Two test-side fixes during this run, no product change: the
capture suite now reads the link picker from the opened manager (the manager consumes the hand-off when it opens),
and the grabber's no-cookie check ignores Firefox's own `/favicon.ico` request. One Firefox launch failed with a
browser start race and passed on retry.

Edge could not be tested (unpacked extensions blocked by admin policy here) and Opera is not installed; both use the
Chromium code paths verified in Chrome and Brave, and the engine registration writes Edge's key (Opera reads
Chrome's). Firefox: every Download Manager suite passes; the worker-restart recovery check is Chromium-only (no
service worker to stop).

## 18. Permissions and privacy changes

| Permission | Chrome | Firefox | Why |
|---|---|---|---|
| `contextMenus` | required | required | right-click entries; no install warning; menus exist only after `downloads` is allowed |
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

No idle cost on pages unless the floating button, Shift+Alt+click or capture is on (the page script is registered
only then; one passive delegated listener; no scans). Media and links are read only on request. Browser downloads are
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

Modified: `manifest.json`, `platform/firefox/manifest.json` (permissions, background scripts), `background.js`
(Download Manager section), `Marquis.html` (tool option, popup template, privacy policy), `script.js`
(`SECTION_SCRIPTS`), `scripts/notify_sources.js` (`downloads` source), `styles/main.css` (`.mdl-*`, `.sg-*` block),
`PRIVACY.md`, `README.md`, `.gitignore`, `tools/shield-poc/harness.mjs` (`downloadDir` option),
`tests/background.selftest.js` and `tests/shield.selftest.js` (load the new worker scripts).

## 21. Remaining limitations

- Browser backend: one connection, the browser's own resume, no speed limit; Chrome does not send a Referer for
  extension downloads, so some hotlink-protected files fail there (the engine sends one).
- Captured browser downloads are adopted, not moved to the engine.
- Engine: Windows registration only; framework-dependent build needs the .NET 10 runtime; downloads that need the
  browser's cookies are refused to the engine and go back to the browser; no proxy setting (it uses the system
  proxy); `--autostart` uses Task Scheduler and is optional.
- Media: HLS/DASH are detected, never downloaded; DRM is never touched.
- Site Grabber: static HTML only (no JavaScript), no offline mirror.
- The extension scheduler only runs while the browser runs.
- Sound on completion plays only while the Download Manager page is open.
- Optional-permission prompts are not clickable in automated tests: they were granted through the test manifest;
  the prompts themselves were not exercised.
- Edge and Opera not tested on this machine.

## 22. Next steps

1. Owner review; then commit (no Claude co-author), Chrome Web Store permission justifications, AMO submission.
2. Signed engine installer (MSIX or signed NativeAOT exe), Linux/macOS registration.
3. HLS (unencrypted) and static-site mirroring in the engine.
4. Optional "send captured downloads to the engine" rule with automatic browser fallback.
5. Proxy and per-site user-agent settings in the engine, if requested.
