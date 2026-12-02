# Marquis Download Manager: Stage 1 (audit, reference study, architecture)

Baseline: `main` at `04474e1`, version 4.0.41927. Nothing in this stage changes code.

## 1. Repository audit (what the Download Manager builds on)

| Area | Existing piece | Use |
|---|---|---|
| Worker | `background.js` (classic SW, `importScripts`; Firefox event page lists every import in `platform/firefox/manifest.json`, enforced by `tools/build.js`) | New section "DOWNLOAD MANAGER" imports `download_core.js`, `download_store.js`, `download_service.js` |
| Notifications | `notify(event)` + `scripts/notify_sources.js` | New source `downloads` (completion, failure, queue done) |
| IndexedDB pattern | `scripts/capture_store.js` (`marquis-captures`, additive `onupgradeneeded`, `onversionchange` close) | Same pattern, own DB `marquis-downloads` (the Recorder DB is not touched) |
| URL parsing | `scripts/url_list.js` (`MarquisUrlList.normalize`) | Manual URL / pasted lists |
| Crawl helpers | `scripts/seo_crawler.js` (`normalizeUrl`, `parseRobots`, `robotsAllows`, credentials-free `fetch`) | Site Grabber reuses them (robots.txt honoured) |
| Page layout | `.shd-*` sidebar/panel/table/tile/rank/chart components (styles/main.css, shield.html) | Download Manager and Site Grabber pages use the same components (no new design system) |
| Popup registry | `#menuSelector` option (`data-icon`, `data-color`) + `tmpl_<id>` + `SECTION_SCRIPTS` | `downloadsSection` launcher |
| Dynamic content scripts | Shield registers scripts with `scripting.registerContentScripts` only when on | Floating button script registered only while enabled, per-site exclusions as `excludeMatches` |
| Tests | `tools/shield-poc/harness.mjs` (`start(which, route, {grant})`, local HTTPS, Chrome/Brave/Firefox) | `e2e_downloads.mjs` uses it; Node self-tests in `tests/` |

Permissions today: no `downloads`, no `contextMenus`, no `nativeMessaging` (the old unused `downloads` was removed
in the final audit of 2026-11-15).

## 2. IDM as a functional reference (not copied)

Pages read: internetdownloadmanager.com home, support/main.html, segmentation.html, customization.html,
starting_base.html, options.html, schedulerD.html, idm-grabber/index.html, starting.html.

| IDM capability | Marquis plan | Where |
|---|---|---|
| Dynamic segmentation: a free connection halves the largest remaining segment; connections reused | Same algorithm, but connection count is adaptive (grows only while throughput grows) | Native engine only |
| Resume after crash; restart from scratch when the file changed | Resume only with a strong ETag or Last-Modified sent as `If-Range`; a 200 answer to a range request = source changed = restart, never splice | Native engine; browser backend uses the browser's own resume (`canResume`) |
| Automatic takeover by file type, exclusions, Ctrl-click force / Alt-click bypass | Interception rules (extensions, min size, site/URL exclusions), modifier keys on links | Extension |
| Context menu "Download with ...", "Download all links" | Context-specific menus (link, image, audio, video, selection, page) | Extension |
| Video download panel | Floating button only for direct http(s) media/files; Media panel in the manager lists page media and labels streams/DRM as unsupported | Extension |
| Main / synchronization / custom queues, per-queue concurrency, start/stop times, completion actions | General, Priority, Scheduled + custom queues; global and per-queue concurrency; extension scheduler (browser open) vs native scheduler (browser closed) | Extension + engine |
| Categories with extension lists and folders | Programs, Archives, Documents, Images, Videos, Audio, Other + custom (ext, MIME, name pattern, site), per-category subfolder | Extension |
| Speed limiter, per-server connections, proxy, user agent | Real token-bucket limit and per-server caps in the engine only; the browser backend cannot limit speed, so no limit control is shown for it | Engine |
| Antivirus run after download | Not done: "no automatic execution of downloads" | - |
| Site Grabber (filters, depth, projects, mirror) | Resource explorer, filters, depth/page caps, robots.txt, saved projects, export | Extension page |
| Shutdown/hang-up after queue | Not done (destructive to unsaved work; would need an engine command that powers off the PC) | Future, opt-in only |

Marquis does not claim IDM-class performance. The browser backend is the browser's own single-connection download;
segmentation exists only when the native engine is installed and running.

## 3. Native engine language (measured on this machine)

| | Rust | Go | C#/.NET | C++ |
|---|---|---|---|---|
| Toolchain here | rustc 1.97 msvc, links OK | not installed | .NET SDK 10.0.404 | VS 18 VC, `cl` not on PATH |
| HTTP/TLS | needs crates (ureq/reqwest + rustls/ring) not in the local cache: new third-party supply chain | stdlib | `HttpClient`/`SocketsHttpHandler` in the box (TLS from the OS) | WinHTTP/libcurl, much more code |
| Pieces needed | pool, range, hashing, JSON, pipes all from crates | stdlib | `MaxConnectionsPerServer`, `ConnectTimeout`, `RandomAccess.Write`, `SHA256`, `System.Text.Json`, `NamedPipe*Stream(CurrentUserOnly)` all built in | manual |
| Memory safety | yes | yes | yes (managed) | no |
| Distribution | small exe | small exe | NativeAOT single exe (no runtime needed) or framework-dependent | small exe |

Choice: **C# on .NET 10**, zero third-party packages, published as one Windows x64 executable. Smallest amount of
new code and no new dependency tree; Rust stays a reasonable future port (same protocol). Linux/macOS: the code is
portable, but only Windows host registration ships now.

## 4. Permissions

| Permission | Why | How |
|---|---|---|
| `downloads` | Browser backend (`downloads.download/pause/resume/cancel/search/show`), interception (`onCreated`) | **Optional**, requested on the Download Manager page. Chrome shows "Manage your downloads"; a new required warning would disable the published extension on update until users re-accept, and users who never use downloads never grant it |
| `downloads.open` | "Open file" for a completed browser download | Optional, requested on first Open click (user gesture) |
| `nativeMessaging` | Talk to the local engine | Optional, requested from Settings > Native engine |
| `contextMenus` | Right-click entries | Required (no install warning in Chrome or Firefox); menus are created only after `downloads` is granted |

No new host permissions (`<all_urls>` already present for Shield/SEO). No `webRequestBlocking`, no
`clipboardRead` change (already present), no new data-collection category on Firefox (download metadata never
leaves the device).

## 5. Architecture

```
 entry points                                   one service (SW)                         backends
 context menu ─┐                                                                   ┌── BrowserDownloadBackend
 floating btn ─┤                                                                   │   chrome.downloads (one connection,
 interception ─┤  request {url, source, ...}  ──►  DownloadService.add()           │   browser resume, no speed limit)
 manual / clip ┼──────────────────────────────►  validate ► classify ► filename ──┤
 drag & drop  ─┤                                  ► duplicates ► backend ► queue   └── NativeDownloadBackend
 all links    ─┤                                  ► pump() ► progress ► finish         Native Messaging ► engine host
 site grabber ─┤                                  ► notify ► history/stats              ► engine daemon (segments,
 media panel  ─┘                                                                         resume, limits, scheduler)
                     IndexedDB marquis-downloads: jobs, queues, categories, kv (settings, scheduler), stats, projects
```

- `scripts/download_core.js`: pure, shared by SW, pages and Node tests: job schema v1 + migration, URL validation,
  classification, filename resolution, duplicate identity, URL redaction, streaming SHA-256.
- `scripts/download_store.js`: the IndexedDB layer (SW writes; pages read).
- `scripts/download_service.js`: the only place a download is started, paused, resumed, cancelled, retried or
  finished; queues, the extension scheduler (alarms), context menus, interception, native bridge.
- `scripts/download_capture.js`: content script for the floating button (registered only while enabled).
- `download_manager.html` + `scripts/download_manager.js`; `site_grabber.html` + `scripts/site_grabber.js`;
  popup launcher `scripts/downloads_popup.js`.
- Pages talk to the SW with `{ action: 'dl', op, ... }` messages and get live job updates over a
  `runtime.connect({ name: 'downloads' })` port (pushes throttled to 4 per second).

### Job object (schema v1)

`{ v, id, url, originalUrl, finalUrl, filename, ext, mime, size, site, referrer, category, queueId, priority, backend,
status, received, speed, eta, createdAt, startedAt, completedAt, error, resume, source, description, checksum,
dedupeKey, conflict, browserId, path }`. Status: `queued | scheduled | active | paused | completed | failed | canceled`.
Never stored: cookies, Authorization headers, URL user/password (rejected), request headers. Completed and cancelled
jobs keep a redacted URL (signature/token query parameters removed); failed jobs keep the full URL until retried
or removed, because a retry needs it.

## 6. Native engine contract (protocol 1)

Host name `com.marquis.download_engine`. One executable, two host manifests (Chromium family: `allowed_origins`;
Firefox: `allowed_extensions: ["@marquis-of-meowan"]`), registered under HKCU for Chrome, Edge, Brave, Opera
(Chrome key) and Firefox. The browser starts the executable as a thin relay; the relay starts (or reuses) the
engine daemon and pumps frames over a current-user-only named pipe. The daemon owns jobs and the native scheduler
and keeps running while it has work, with or without a browser.

Frames: 4-byte little-endian length + UTF-8 JSON (the Native Messaging format, also used on the pipe).

| Request `{ id, cmd, ... }` | Reply `{ id, ok, ... }` |
|---|---|
| `hello` | `{ version, protocol: 1, root, capabilities: { segmented, resume, bandwidth, scheduler, checksum } }` |
| `add { job: { id, url, filename, subdir, profile, maxConnections, startAt, sha256, referrer, conflict } }` | `{ ok }` |
| `pause / resume / cancel / remove { jobId }` | `{ ok }` |
| `list` | `{ jobs: [engine job] }` |
| `settings { limitKBps, maxActive, maxPerServer }` | `{ ok, settings }` |
| `reveal { jobId }` | `{ ok }` (Explorer, file selected; never runs the file) |

Events `{ event: 'job', job }` stream progress (at most 2 per second per job). Engine job:
`{ id, status, url, finalUrl, path, size, received, speed, connections, segments, resumable, validators, sha256, error, startAt }`.

Rules: writes only below the engine's download root (subdir validated, no rooted paths, no `..`); http(s) only;
no cookies or credentials; resume only with a strong validator; checksum mismatch fails the job and keeps the part file.

## 7. Plan

| Stage | Deliverable | Verified by |
|---|---|---|
| 2 | core + store + service + browser backend + messaging + history | Node self-test, e2e in Chrome/Brave/Firefox (real downloads from the local server) |
| 3 | context menus, floating button, interception, manual/clipboard/drop, selected/all links | e2e |
| 4 | Download Manager page + popup launcher | e2e + screenshots in all themes |
| 5 | Site Grabber | e2e against a local multi-page site |
| 6 | Native engine + host registration + bridge | engine tests against a controlled local server; NM e2e in Chrome and Firefox |
| 7 | scheduler, custom queues, media panel, integrity, duplicates, mirroring evaluation | e2e |
| 8 | cross-browser regression, packaging, audits, final report | all suites |
