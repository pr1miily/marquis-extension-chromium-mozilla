# Download Manager 2.0: IDM feature-parity audit (Stage 1) and plan

Baseline: `ac96f09`. IDM pages studied: home, features2, support main, using_idm/starting, using_idm/options,
idm_queues, schedulerD, idm_grabber. Ghost Downloader 3 (GPL-3.0) was read only as a list of ideas; no code is used.
Status at baseline: **V** implemented and verified by a test, **P** partial (what is missing is named), **M** missing,
**U** unsupported for a real platform reason. The state after 2.0 is in FINAL-REPORT.md.

| Area | IDM capability | Baseline | Missing at baseline |
|---|---|---|---|
| List | Columns: name, type, category, status, progress, %, bytes, speed, avg speed, ETA, connections, site, queue, added, completed, location, resume, checksum | P | Fixed 5 columns; no avg speed, connections, dates, location, resume, checksum columns; no sorting, column choice/order, persistent layout, context menu |
| List | Category and queue tree | P | Only filters; no tree |
| Controls | Add URL, Resume, Stop, Stop all, Pause, Delete, Delete completed, Add to queue, Start/Stop queue, Scheduler, Options, Grabbers | P | Row actions only; no toolbar, no Stop all, no Delete completed button |
| Properties | Edit URL, name, folder, description, category, queue, priority, referrer, UA, profile, checksum; history; validators; errors | P | Read-only details; no URL/name/folder edit, no history log, validators not shown |
| Start workflow | Download File Info dialog (name, size, type, folder, category, queue, later/now, new category/queue) | M | |
| Progress | Progress window with speed, average, connections, segment graph, retries, server info | M | Engine sends segments, nothing shows them |
| Engine | Dynamic segmentation, reuse, adaptive count, per-file/per-host limits | V | Server-specific overrides, global connection cap, configurable thresholds, retry/timeouts settings |
| Engine | 200/206/416, redirects, unknown size, chunked, ETag/Last-Modified/If-Range, weak validators, 429/503, inconsistent Content-Range, expired links | V/P | 503 tested only through the 429 path |
| Limits | Global speed limit | V | Per-download, per-host, per-queue limits |
| Limits | Download quotas (per hour/day, auto pause/resume) | M | |
| Network | Proxy (HTTP, SOCKS), proxy auth, Basic/Digest auth, custom UA/Referer/headers | M | Engine uses the system proxy only; no credentials |
| Network | FTP | U | Browsers removed FTP; .NET's FtpWebRequest is obsolete: not added |
| Capture | Rules by extension, size, site, URL; global switch; bypass and force keys | P | No MIME rule, no maximum size, keys hard-coded (Shift+Alt, Alt) |
| Capture | Right-click link/image/media/selection/all links, floating button, drag and drop, paste, batch | V | Import/export of address lists |
| Media | Direct files, HTML5, resource timing | V | |
| Media | HLS download with quality and audio selection | M | Detected and labelled only |
| Media | DASH download | M | Detected only |
| Media | Player adapters (JW Player, Video.js, Plyr, Shaka, generic) | M | |
| Media | YouTube | U | Chrome Web Store policy forbids extensions that download YouTube videos; detection label only |
| Grabber | Wizard, templates, folder/section projects, offline copy | P | Crawl form only; no templates, no CSS/JS/font discovery, no mirror |
| Grabber | robots.txt | P | 5xx/network failure treated as allow (fixed first in 2.0) |
| Grabber | Projects: save, reopen, resume, export | V | Duplicate, schedule |
| Queues | General/Priority/Scheduled/custom, concurrency, start/stop, reorder | V | Pause/resume queue, start/stop all, queue speed limit, completion actions beyond notice, next-queue chaining |
| Scheduler | Daily start/stop with days (extension) and one-time native start | P | One-time dated queue schedules, quotas |
| Categories | Built-in + custom (ext, MIME, site, name), folders | V | Move completed downloads between categories (record only) |
| Verification | SHA-256 browser (file pick) and engine | V | ZIP preview before download, antivirus scan |
| Privacy | Signed URLs not kept after the end | P | Engine `jobs.json` kept them (fixed first in 2.0) |
| OS integration | Capture of downloads from other desktop programs | U | Needs an OS-level hook; a browser extension cannot do it |

## Plan (stages run in order, each tested)

1. Critical fixes: engine URL redaction on end + migration; robots.txt RFC 9309 (2xx rules, 4xx allow, 5xx/failure deny).
2. Engine: settings for connections/thresholds/retries/timeouts, server overrides, per-download/per-host/per-queue
   limits, quotas with automatic pause/resume, HTTP/SOCKS proxy, Basic/Digest credentials held in memory only, richer
   per-job diagnostics (retries, server facts, errors), HLS (unencrypted) and DASH (unprotected) downloads with
   optional FFmpeg muxing, optional Microsoft Defender scan.
3. Manager: column table (sort, choose, reorder, persisted), category/queue tree, toolbar, row context menu,
   properties dialog with safe edits and history, File Information dialog, progress window with the real segment graph,
   tabbed Options.
4. Capture: configurable keys, MIME and maximum-size rules, import/export of address lists, File Information dialog
   for right-click and floating captures (setting).
5. Media Grabber: quality and audio selection for HLS/DASH through the engine, player adapters, honest labels.
6. Site Grabber: wizard, templates, CSS/JS/font discovery, offline copy as a ZIP with rewritten links, project duplicate
   and schedule.
7. Queues: pause/resume, start/stop all, dated schedules, quotas, completion actions (reveal, next queue). ZIP preview.
8. Tests in Chrome, Brave, Firefox; regression; documentation and final parity report.
