# My Downloads: automatic capture, engine takeover and stream capture (2026-12-08)

The report the spec "Marquis My Downloads — Automatic Download Capture, Download Management, and Streaming Support" asks
for. Committed in `e5497b8` (2026-12-09); first shipped in 4.0.41928. Names: "My Downloads" is the Download Manager, "Videos & Audio" is the media panel, "Download
engine" is the native engine (see CONTINUATION-STATE.md for the old names in the code).

## 1. Why downloads were not captured

The listener existed, but four things stopped almost every download from reaching the list:

1. **Capture was off by default** (`intercept.enabled: false`).
2. **A whitelist of 11 file endings** (`exe,msi,zip,rar,7z,iso,dmg,pdf,mp4,mkv,mp3`): everything else was ignored without a word.
3. **No listener without the Downloads permission.** `downloads` is an optional permission; before the user allowed it there
   was nothing to listen with, and nothing said so.
4. **Chrome often has no file name when the download is created.** A Content-Disposition download whose address has no
   ending (`/getfile?id=7`) failed the whitelist even when its real name was `invoice.docx`.

## 2. What changed

### Capture (Mode A: the browser downloads, Marquis follows it)

- Settings v2 (`DownloadCore.migrateSettings`): capture is **on** with **every file type** (empty type lists mean
  everything). An existing user's saved choice is kept: a user who had capture off keeps it off (an explicit "off" cannot be
  told apart from the old default, so off stays off and My Downloads offers it once); the old default whitelist becomes
  "every type"; a custom list is kept.
- The Downloads permission is still asked only from a click (Allow buttons in My Downloads, a download action). Once it is
  granted, capture works at once; no prompt appears by itself, and a declined permission is not asked again on its own.
- When a filter needs the name or size (type list, size limits), capture waits up to 3 s for the browser to settle them.
  The content type is the one the server sent: once Chrome settles the name it replaces an unfamiliar type with one guessed
  from the ending (`application/x-mq` became `application/octet-stream` for `m1.bin`), so the job keeps the first one.
- A captured job keeps: original and final address (Chrome; Firefox gives only the final one), file name, ending, type, size,
  bytes received, referrer, site, start and finish time, the browser's download id, category and source
  ("Captured from your browser"). A job whose name arrives late is filed again under the right category.
- One job per browser download: Marquis' own downloads (in flight or listed) and downloads a job already follows are skipped,
  so nothing is fetched twice and there is one progress row and one file.
- Private windows are never captured. YouTube is never captured. A file a page builds in its memory and saves through a
  `blob:` link is listed as "Made on page" with the page's address (the `blob:` address is never stored); the browser
  saves it and Marquis does not fetch it again. A `data:` file is listed only when the browser reports the page it came
  from, which Chrome, Brave and Firefox do not: such files are saved by the browser and not listed (see Limitations).
- Settings: "Automatically capture browser downloads" (on/off), "Let Marquis Download Engine take over" (shown when the
  engine is connected), file types, size limits, excluded sites and addresses. Turning capture on or off by hand records the
  decision (`asked`), so it is never overwritten.
- First use: a short note in My Downloads says downloads from websites now appear there, with "Turn this off" and "OK". It is
  a line in the page, not a pop-up, tour or wizard.

### Engine takeover (Mode B)

When "Let Marquis Download Engine take over" is on and the engine is connected: the browser's copy is **paused** (not
cancelled), the engine starts the same address, and only when the engine is receiving the same file (same size, not an HTML
page) is the browser's copy cancelled and erased (`handover(job, true)`). Otherwise the engine job is removed and the
browser's copy resumes (`handover(job, false)`). New: if the engine accepted the file but has received nothing after 20 s,
the browser's copy resumes. A file that finished before it could be paused stays with the browser. The job records
`takeover: 'done' | 'fallback'`.

Found and fixed on 2026-12-09: Firefox cannot pause a download that has received no bytes yet. It cancels it instead
(`USER_CANCELED`, `canResume: false`), and `downloads.resume` then fails with "cannot be resumed" (checked with a probe).
A takeover started at once could therefore end the browser's copy before the engine had the file. When the engine then
failed, the job ended "cancelled" and no file was saved. Now:
1. Marquis waits up to 3 s for the first bytes before pausing.
2. If the browser's copy still cannot be resumed on fallback, the dead copy is removed and the browser starts the file
   again from its address. The same path is used when the engine is refused for sign-in.
The result is one job and one file either way.

### Stream capture (Videos & Audio)

Type labels: Direct, HLS, DASH, MediaSource, Blob, Protected, Unsupported.

- **HLS/DASH** (Download engine): before a stream is offered, its playlist or manifest is read and the first part (and the
  init segment, and for DASH the audio's first part) must answer a 1-byte range request. A manifest alone is not enough.
- **MediaSource ("Capture stream…")**: the page's player feeds the video to the browser in pieces; there is no file to
  download. Marquis registers a page script (`scripts/mse_hook.js`, MAIN world, document_start) and reloads the chosen tab
  with a one-time token in that tab's `sessionStorage`. Without the token (other tabs, other sites) the script returns at once
  and changes nothing. With it, it keeps a copy of what the player appends to each SourceBuffer, and nothing else. My
  Downloads takes the pieces about every second. The user plays the video to its end in its tab; the dialog shows the steps
  (Detecting, Collecting segments, Combining audio and video, Validating output, Completed or Failed), a progress bar, and
  "X of Y collected".
  - `scripts/media_mux.js` reads fragmented MP4 (init + moof/mdat) and WebM. It drops repeated pieces (seeks), orders them
    by time, follows a quality change (uses the quality with the best coverage), and refuses a hole larger than 0.3 s or ends
    that differ from the player's length by more than 0.5 s. Separate picture and sound (two SourceBuffers) are joined into
    one MP4.
  - The output is a **standard MP4** (sample tables, `moov` first, length stated) or a WebM with its length written, its
    clusters retimed from zero and a **seek index (Cues)**. Nothing is concatenated blindly.
  - Before saving: a structure check (`MediaMux.check`), then the browser must open the file, report the expected length
    (within 1 s or 2 %), show a picture and seek to its end. The check waits while My Downloads is in a hidden tab (browsers
    hold back video there). Only then is the file saved (by the browser, to Downloads) and listed.
  - Refused with the reason: DRM (MediaKeys on the element), encrypted samples (`encv`/`enca`, `sinf`, `pssh`, `senc`),
    two WebM SourceBuffers (needs remuxing), over 768 MB, players that do not use Media Source. A live stream (no length)
    keeps collecting but cannot be saved; the dialog says so.
  - The capture ends and the page is put back (player methods restored, token removed, script unregistered) when the file is
    saved, when the dialog closes, when My Downloads closes (the background removes the script when the page's port
    disconnects), and in the page itself after 3 minutes without Marquis asking. The token expires after 10 minutes.
- **Blob**: a video whose whole file is in the page's memory is read from the page in 8 MB slices and checked the same way. A
  file made of fragments (it does not state its length, so each browser guesses a different one) is joined into a standard
  file first; any other file is saved byte for byte.
- Saved captures are listed as "MediaSource stream, joined by Marquis" or "Blob, saved from the page"; Retry is refused
  ("Capture this video again"), because the page address is not the file.

### Security and privacy

No DRM is bypassed, nothing is decrypted, no keys are read; protected and encrypted media are refused before anything is
saved. Nothing is sent anywhere: pieces go from the tab to My Downloads, and the file to the Downloads folder. No credentials,
cookies or signed addresses are stored or logged by the capture (the hook copies media bytes only). Private windows are
refused. Shield, Focus and the DNR rules were not touched.

## 3. Answers

| Question | Answer |
|---|---|
| Capture on by default after the grant? | Yes for new users and for users who never turned it off; a user's own "off" is kept. |
| File types captured | All (http and https downloads), unless the user sets a type list. |
| Downloads appear without adding them by hand? | Yes: every captured browser download gets a row with live progress. |
| Which stay browser-managed? | All captured downloads in Mode A: the browser downloads the file, Marquis records and follows it (pause, resume, cancel go to the browser). Marquis does **not** replace the browser's download system in this mode. Also: private windows, YouTube, `blob:`/`data:` downloads, excluded sites/addresses, and any download when capture is off. |
| Takeover works, fallback safe? | Yes, tested with the engine in all three browsers (`e2e_v2_native`, 25/25 each). The engine takes a file only once it receives the same file. If the engine is refused, fails or gets nothing in 20 s, the browser continues; in Firefox, if the browser's copy cannot continue, the browser starts it again. One job and one file either way (section 2). |
| Streaming methods supported | Direct files (browser or engine). HLS and DASH VOD through the Download engine. MediaSource (fragmented MP4, one or two SourceBuffers; single-SourceBuffer WebM) and Blob, rebuilt in the browser and checked before saving. Refused, with the reason: DRM, encrypted media, live streams, MPEG-TS through Media Source, two WebM SourceBuffers. |
| MSE / Blob rebuilt into a file? | Yes for fragmented MP4 (H.264/AAC tested; one or two SourceBuffers) and single-SourceBuffer WebM (VP8/Opus tested), validated by playback in Chrome, Firefox and Brave. |
| TikTok | See section 5. |

## 4. Test results

Final runs 2026-12-09 on this computer (Chrome 158, Firefox 161, Brave), each after `node tools/build.js`. Synthetic
fixtures prove the mechanism, not support for any particular website.

| Suite | Chrome | Firefox | Brave |
|---|---|---|---|
| Node self-tests: download_core, media_mux (20), mse_hook (8), background, shield, shield_custom, shield_content, seo_crawler, url_list | all pass | | |
| `e2e_capture_all` (capture 1–14, 17; first-use note; engine not connected) | 26/26 | 26/26 | 26/26 |
| `e2e_v2_native` (engine connected: takeover, fallback, small file, sign-in, refusing server) | 25/25 | 25/25 | 25/25 |
| `e2e_mse` (MSE muxed, separate A/V, WebM, hole, encrypted, Blob fragmented and plain, tab closed, My Downloads closed) | 40/40 | 40/40 | 40/40 |
| `e2e_downloads_ui` | 44/44 | 44/44 | 44/44 |
| `e2e_v2` | 44/44 | 44/44 | 44/44 |
| `e2e_downloads` | 22/22 | 21/21 | 22/22 |
| `e2e_downloads_capture` | 19/19 | 19/19 | 19/19 |
| `e2e_native` | 12/12 | 12/12 | 12/12 |
| `e2e_media` | 23/23 | 23/23 | 23/23 |
| `e2e_players` | 46/46 | 45/45 | 46/46 |
| `e2e_grabber` / `e2e_v2_grabber` | 27/27, 28/28 | 27/27, 28/28 | 27/27, 28/28 |
| `e2e_join` (the suite runs in Chrome only) | 6/6 | not run | not run |

`e2e_capture_all`, `e2e_downloads_ui`, `e2e_v2` and the Chrome run of `e2e_downloads` ran on the build before the last
two changes:
- the takeover's wait for the first bytes and the restart on fallback;
- the Shield popup.

Those changes do not run without the Download engine, which those suites do not connect, so they were not run again.
`tests/mq_float.selftest.js` and `tests/safe_html.selftest.js` run in a browser page, not in Node, and were not run.

Test changes in this round, each for a behaviour the spec asked for:
- **`e2e_downloads_ui`.** Capture is now on by default, and its bypass key needs the page script. So switching off only
  the video control no longer removes the script. The check now switches capture off too before expecting removal.
  Added checks: capture keeps the script, and capture switches back on.
- **`e2e_v2_native`, small file.** Firefox can pause a 2 KB file before it finishes. The check now accepts either "kept
  by the browser" or "taken over exactly". Both mean one job and one complete file, and no browser copy is left.
  With the wait for first bytes, all three browsers now keep it in the browser.
- **`e2e_v2_native`, unfinished downloads.** A download that does not finish now reports its jobs and the browser's
  copies, instead of `false`.

Failures found by these runs and fixed:
- **Chrome and Brave `e2e_v2`, content-type capture.** The capture lost the server's type; see section 2.
- **Firefox `e2e_v2_native`, fallback.** The fallback ended "cancelled" with no file; see Engine takeover in section 2.
- **Brave `e2e_v2_native`, "Quota lifted: it continues and completes".** It failed once and passed on the next two
  runs. Not investigated.

Spec test map: capture 15 (permission refused) is covered by e2e_players (capture waits for the permission and says
so); a revoked permission and capture 16 (private window) are tested only in `download_core.selftest.js`, not in a
browser. Engine 2 is in e2e_capture_all; engine 3 (engine fails to start) shares the fallback code path but has no
test of its own. Streaming 1–3, 12 and 13 are in e2e_media; 4–11 in e2e_mse and the selftests; 14 below.

Screenshots of the capture list and dialog (collecting, complete, failed) in all 9 themes: `tools/shield-poc/shots/mse/`.

## 5. TikTok

- `playback1.mp4` (197,971 bytes, `…ttwstatic.com/…/webapp-desktop/playback1.mp4`) is a static web-app asset; it loads on
  pages without any video. It is **not** the user's video, and Marquis does not offer it as one.
- The real video plays through Media Source with two SourceBuffers (AAC audio, HEVC or H.264 video, fragmented MP4
  fetched in ranges from `v16-webapp-prime.tiktok.com`). No TikTok-specific code is needed or used.
- Live test (`live_mse.mjs`, real network, one public video, the user's own browser session only):
  - **Chrome:** captured, joined, checked and saved: 720×1280 HEVC + AAC, 10.26 s, 790,542 bytes; the saved file plays to its end.
  - **Firefox:** captured, joined, checked and saved: 576×1024, 10.26 s, 839,697 bytes; plays to its end.
  - **Brave:** captured, joined, checked and saved: 720×1280, 10.26 s, 790,542 bytes; plays to its end.
- One public video was tested; other TikTok pages (sign-in walls, private or region-locked videos) were not.
- Vimeo (second site, one public video), **not supported**:
  - Chrome: the player set up DRM keys, so Marquis listed it as Protected and offered no capture (correct refusal).
  - Firefox: listed as MediaSource; the capture did not complete within 4 minutes (the reloaded player did not start).
  - Brave: listed as MediaSource; the capture ended "Failed". The test log kept only the dialog title, not the reason.
  - Neither Firefox nor Brave was investigated further. The Firefox and Brave scans did not show DRM, so the reason for the
    difference from Chrome is unknown.

## 6. Limitations

- Mode A downloads are the browser's: Marquis lists and controls them through the browser; it does not replace the
  browser's download system. Firefox gives extensions only the final address after a redirect.
- A file a page builds itself is listed for `blob:` links ("Made on page"; Try again cannot rebuild it and says so). A
  `data:` link is saved by the browser but not listed: no browser reports the page it came from, and Marquis does not
  guess it. This is different from a video whose whole file sits in the page's memory as a Blob: that one is read from
  the player and joined by Marquis (Section 2).
- A file the browser's own safety check holds (Safe Browsing in Chrome, SmartScreen in Edge, e.g. an installer from
  an unknown site) is shown as "Held by the browser's safety check" until the person keeps or deletes it in the
  browser's downloads list. Marquis cannot keep it for them.
- Stream capture needs the user to play the video to its end in its tab; parts skipped are missing and the file is not saved.
- Only fragmented MP4 (one or two SourceBuffers) and single-SourceBuffer WebM are joined; MPEG-TS through Media Source,
  two WebM SourceBuffers, live streams, DRM and encrypted media are refused with the reason. Capture holds at most 768 MB.
- An HEVC file plays only where the player can decode HEVC (Chrome did here). TikTok picks the codec per browser; the
  codec of the Firefox file was not checked.
- HLS/DASH downloads still need the Download engine.
