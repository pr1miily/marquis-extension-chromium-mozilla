# Download Manager: continuation state (2026-12-03, version 2.1)

For the next session: read this file. What exists and how it was tested is in [FINAL-REPORT.md](FINAL-REPORT.md) (section 2
is the comparison with IDM). No new audit is needed.

**2026-12-10 (release 4.0.41928):** Firefox refused the permission prompts for "Open" (`downloads.open`) and the engine's
Connect (`nativeMessaging`), which asked only after an `await` (Firefox accepts `permissions.request` only before the
click handler's first `await`). Both now ask first. The engine's project version is 1.1.0, the version it reports.

**2026-12-08 (committed in `e5497b8`):** automatic capture of every browser download, engine takeover checks, and stream capture
(MediaSource and Blob videos rebuilt into a checked file) are in [CAPTURE-STREAMING-REPORT.md](CAPTURE-STREAMING-REPORT.md):
what changed, test results, the TikTok result and the limits. New files: `scripts/media_mux.js`, `scripts/media_capture.js`,
`scripts/mse_hook.js`, `tests/media_mux.selftest.js`, `tests/mse_hook.selftest.js`, and in `tools/shield-poc/`:
`e2e_capture_all.mjs`, `e2e_mse.mjs`, `mse_player.mjs`, `mse_shots.mjs`, `live_mse.mjs`, `make_mse_fixtures.mjs`,
`fixtures/mse/`.

**2026-12-09:** files a page makes in memory (`blob:`) are captured too: listed under the page's origin, always kept by the
browser (no engine takeover), and Try again explains instead of fetching; the `blob:` address is never stored. `data:` files
are listed only when the browser reports their page, which Chrome, Brave and Firefox do not. Who manages each kind of download:
[../ARCHITECTURE.md](../ARCHITECTURE.md). Tested by step 15 of `e2e_capture_all.mjs` and `tests/download_core.selftest.js`.

**2026-12-09, reliability pass:** schedules survive a failed run: a daily Site Grabber schedule sets its next run before
the run opens its page, and a queue's start or stop time is set again even when that run failed (`download_service.js`,
`onGrabberAlarm`, `onAlarm`). CI (`.github/workflows/ci.yml`) runs the self-tests, package checks, the engine and the
required browser suites; see "Tests" in the README.

## Repository

- On `main`: 1.0 is `ac96f09`, 2.0 is `2971133`, 2.1 is `aeb2eba` (player recognition, video control, right-click
  menus without the Downloads permission, Site Grabber inside the Download Manager). The commit after it is the interface
  refinement: layered light theme, plain wording, Advanced settings groups. It changed no download behaviour.
- After that: My Downloads opens from the popup header, and the popup section links only to My Downloads. The list has an X on
  every finished, failed and cancelled row and one **Clear list** (asks first). Both remove records only; the service refuses
  to remove a download that still runs, waits, is paused or is scheduled. "Choose links from a page…" is in Add a download.
- 2026-12-10: the popup's My Downloads section has them too. Each finished, failed or cancelled row has an X, and the
  footer has **Clear list** (shown only when there is something to clear; no question, as only list records go and it says
  the files stay). Both use the same service calls as the page (`control` `remove`, `clearHistory`). e2e_downloads_ui checks
  that the X and Clear list leave the files on disk and running, waiting and paused downloads in the list.
- `Marquis Store Images/` stays untracked.
- New files: `native/engine/EngineMore.cs`, `scripts/timer_worker.js`, `docs/downloads/V2-PARITY-AUDIT.md`, this file, and
  in `tools/shield-poc/`: `e2e_v2.mjs`, `e2e_v2_native.mjs`, `e2e_v2_grabber.mjs`, `e2e_join.mjs` (2.0); `e2e_players.mjs`, `live_players.mjs` and `scripts/site_grabber_redirect.js` (2.1);
  `ui_shots.mjs` (screenshots of every page and popup tool in each theme).

## Names in the interface

Labels are written for people who are not technical; file names, message names, storage keys and ids in the code kept their
old names. Old name in the code and in these documents → name people see:

| Code and documents | Interface |
|---|---|
| Download Manager, downloads | My Downloads |
| Media Grabber, media panel | Videos & Audio |
| Site Grabber (Crawl, Files, Projects) | Find Website Files (Scan Website, Found Files, Saved Projects) |
| Queues, queued | Download Queues, Waiting |
| Insights | Statistics |
| File Information | Download this file |
| Quota | Download limit |
| Native engine | Download engine |

Light theme layers are the tokens `--mq-canvas` (page), `--mq-card` (cards) and `--mq-card-head` (card headers) in
`styles/main.css`; in every other theme they equal the older colours.

Specialist options sit in closed "Advanced settings" groups (`MarquisUI.advanced`): in Settings, in a new scan, in Found Files,
in Properties and in "Download this file". Nothing was removed.

## Done and tested

| Area | Where |
|---|---|
| List, toolbar, tree, columns, menus, Properties, Progress, File information, ZIP preview, options, queues | `scripts/download_manager.js`, `.mdl-*` in `styles/main.css` |
| Job model, capture rules, HLS/DASH/ZIP readers, quotas, redaction, ZIP writer | `scripts/download_core.js` |
| Service: quotas for browser downloads, takeover of captured downloads by the engine (`handover`), streams, schedules | `scripts/download_service.js`, `download_engine_bridge.js` |
| Engine: limits, quotas, proxy, sign-in, stream parts, byte ranges, FFmpeg joining, Defender | `native/engine/` |
| Site Grabber (Crawl, Files, Projects in the same page; `site_grabber.html` only redirects) | `scripts/site_grabber.js`, mounted by `download_manager.js` |
| Page script: video control, file link button, modifier clicks | `scripts/download_capture.js`; settings reach it through `storage.local` `marquisCapture` |
| Media scan (`readPlayers`, `readPageState`, `mediaScan`), menus, page script registration | `scripts/download_service.js` |

The two critical issues are fixed and have tests: signed addresses are removed from finished records (extension and engine,
including stream addresses and tokens in paths), and robots.txt errors follow RFC 9309.

## Why the 2.0 behaviour was wrong (fixed in 2.1)

1. **YouTube not detected:** the page script ran only with the optional Downloads permission and an off-by-default switch, and it
   ignored every `blob:` player; a manual scan called the player just "Stream".
2. **No right-click entries:** they too waited for the Downloads permission, and the media entry accepted only http(s) sources.
3. **No floating control:** the same switch and the same `blob:` rule.
4. **Two applications:** `site_grabber.html` had its own shell, sidebar and routing.

## Test results

All suites pass: the table is in FINAL-REPORT.md section 17. Commands, from `tools/shield-poc`, after
`node tools/build.js` and `dotnet build native/engine -c Release -o dist/native/engine`:
`node e2e_v2.mjs chrome` (or `firefox`, `brave`), same for the other `e2e_*.mjs`; `node e2e_join.mjs`;
`node native/test/engine_test.mjs`; `node tests/download_core.selftest.js`. One run at a time: they share ports 8765 and 8766.

## Partly done

- **Joining video and audio** is tested with WebM only. MP4 and MPEG-TS take the same path; no FFmpeg that reads them is on
  this computer.
- **Player sources:** JW Player and Video.js were tested with stand-ins that have their interface; Plyr and Shaka are written but
  not tested. YouTube was tested for real in Chrome, Firefox and Brave (`live_players.mjs`).
- **Right-click menus** are tested by their entries and their actions; automated browsers cannot open the menu itself.
- **"Show the last file" when a queue is empty** is written but not tested (it opens a folder window).
- **Site Grabber in a background tab** uses worker timers so the browser does not slow it down; the tests cannot show that,
  because automated browsers switch the slowing off.
- **Stale quota note:** `CheckQuotas` in `native/engine/EngineMore.cs` can hold a download that has just finished, so a complete
  file keeps the note "download limit reached" (rare; seen once in a test run).

## Limits that stay

No DRM, encrypted or live streams, no YouTube downloads (its player is recognised), no FTP, no downloads of other desktop programs, no shutdown action. Streams in
several periods are refused. Edge (policy) and Opera (not installed) are untested.

## Requirements

Node, .NET 10 SDK, Chrome, Firefox and Brave. The device policy blocks new unsigned programs, so the engine runs as
`dotnet MarquisDownloadEngine.dll`. Stop test engines by program name (`dotnet.exe`), not by command line alone.

## Next task

Nothing in the 2.0 specification is left half-built except what "Partly done" lists. In order of value:

1. **Test joining MP4 and MPEG-TS** once an FFmpeg that reads them is installed: `FFMPEG=<path> node e2e_join.mjs` covers WebM;
   add an H.264/AAC pair (`Extension` and `Join` in `native/engine/EngineMore.cs` choose the format and the file name).
2. **Large single-file DASH qualities:** `FetchItem` holds one part (at most 512 MB) in memory. Give a track of one address to
   the normal segmented download (`DownloadOnce`) and join afterwards.
3. **DASH in several periods:** refused today (`periods` in `parseMpd`). Joining them needs FFmpeg's concat, one output per period.
4. Before a store release: permission justifications and a signed engine installer.
