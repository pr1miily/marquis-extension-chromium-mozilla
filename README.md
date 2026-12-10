# Marquis of Meow'An

A browser extension (Manifest V3) for Chromium browsers (Chrome, Edge, Brave, Opera) and Firefox that
gathers everyday productivity, web-development and media tools into one popup, plus an optional floating
dock that sits on any web page. Both browsers run the same code from this one repository.

![Marquis logo](img/46087a1c-4b4d-4a36-a268-1b57cb06908c.png)

## Features

**Home dashboard**: favorites, recently used and most-used tools, tool search, and two navigation
modes (inline picker or a tools window), chosen in Settings. Marquis Shield and My Downloads open from the header.

**Productivity**

- Kanban Board (also as a full-screen board), with due-date reminders
- Workspace Manager: save and restore sets of tabs as named tab groups
- Focus Mode & Site Blocker with a Pomodoro-style timer
- Notes & Tasks with a rich-text editor
- Diff Checker
- Weather Center with radar
- ISO Language Codes, World Time, Dictionary & Thesaurus
- Screen Capture (visible area, full page, region) with an editor, and a Screen Recorder

**Web & media tools**

- QA Testing Hub and a Device Simulator
- CSS Inspector, SEO Spider & Audit
- Bulk URL Opener
- My Downloads (`download_manager.html`): sortable list with chosen columns, category and queue tree, toolbar,
  row menu, Properties (safe edits, history), Progress (segment graph), file details before adding, ZIP contents
  preview, queues with dated or daily schedules and "then start" chaining, categories and folders, right-click,
  floating and key-chord capture, capture rules by extension, type, size, site and address, address list import and
  export, link picker, Videos & Audio (HLS/DASH quality and audio choice, player detection), SHA-256 checks, history
  and statistics; a small control on every video you point at (downloads direct files, inspects streams, recognises YouTube
  without downloading from it); Find Website Files, in the same page: one-field scan with advanced settings, page design files, offline copy as a
  ZIP, saved, duplicated, exported and scheduled projects. Optional desktop engine (`native/`) for segmented,
  resumable downloads with per-download, per-server and per-queue speed limits, quotas, proxy and Basic/Digest
  sign-in, stream downloads, an optional Defender scan and a scheduler that runs with the browser closed
- Developer Toolkit (converters, calculator)
- Text Extractor (OCR and PDF)
- Multi-Highlighter, Design & Color Picker, Web Paint
- Image Compressor, Internet Speed Test

**Look and feel**: nine themes (Default, Glass, Light, OLED, Neon, Dracula, Cyber, Aqua, Ghost)
shared by the popup, the full-screen pages and the dock.

**Floating dock (Command Center)**: quick widgets on any web page. It needs a Marquis license
(sold through Gumroad); everything else works without one.

## Browser support

| Browser | Minimum | Notes |
|---|---|---|
| Chrome, Edge, Brave, Opera (Chromium) | Chromium with Manifest V3 | Every feature (tested in Chrome, Edge and Brave; Opera is not tested) |
| Firefox (desktop) | 140 | Same tools; the differences below come from Firefox's APIs |

What works differently in Firefox:

- **Keep Awake**: Firefox gives extensions no way to keep the computer awake, so "Screen On" and
  "System Running" are unavailable (Settings > Preferences says so). The countdown timer works.
- **Color picker**: Firefox has no EyeDropper. Marquis picks the color from a snapshot of the current tab
  instead, so it cannot pick outside the browser window.
- **Screen Recorder**: WebM only (Firefox cannot record MP4). The camera pop-out needs Firefox 153 or newer.
- **Notifications**: reminders do not stay on screen until dismissed.
- **Feedback form**: browser and version details are sent only if you allow "technical data" for Marquis in
  `about:addons`.

## Install from source

### Chrome, Edge and other Chromium browsers

There is no build step: the repository is the extension.

1. Clone or download this repository.
2. Open `chrome://extensions` (or `edge://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and select the repository folder.
4. Pin Marquis from the extensions menu and click its icon to open the hub.

After changing `background.js` or `manifest.json`, click the reload button on the extension's card.

### Firefox

Firefox needs its own manifest, so load the Firefox build (Node 22 or newer):

1. Clone or download this repository and run `node tools/build.js firefox`.
2. Open `about:debugging#/runtime/this-firefox` and click **Load Temporary Add-on…**.
3. Select `dist/firefox/manifest.json`.
4. Pin Marquis from the Extensions (puzzle piece) menu and click its icon to open the hub.

A temporary add-on is removed when Firefox closes. After a code change, run the build again and click
**Reload** on the Marquis card in `about:debugging`. A permanent install needs a copy signed by Mozilla
(through addons.mozilla.org).

## Store packages

```
node tools/build.js            # both targets (Node 22+, no dependencies)
node tools/build.js firefox    # one target: chrome | firefox
npx --yes addons-linter@10.17.0 dist/marquis-firefox-<version>.zip   # Mozilla's linter, as CI runs it
```

Output goes to `dist/` (gitignored): `dist/chrome/` and `dist/firefox/` are loadable unpacked builds, and
`dist/marquis-<target>-<version>.zip` is the store upload (same input, byte-identical zip).

Both builds share every file. The Firefox build swaps in `platform/firefox/manifest.json` (event-page background,
gecko id, data-collection declaration) and takes its `version` from the root `manifest.json`. When you add a
permission, a web-accessible file or a content script to `manifest.json`, add it to the Firefox manifest as well;
the build stops if `background.js` imports a file that the Firefox manifest does not list.

## Project layout

| Path | What it is |
|---|---|
| `manifest.json` | Chromium manifest (permissions, popup, service worker, content script) |
| `Marquis.html`, `script.js` | The popup hub: Home, navigation, settings |
| `scripts/tool_registry.js` | The one list of tools (names, icons, colours, dock widgets) used by the popup, the Command Center dock, the background script and notifications |
| `background.js` | Background script (a service worker in Chromium, an event page in Firefox): captures, focus blocking, alarms, workspaces, dock injection |
| `scripts/` | One script per tool, shared modules (`mq_float.js` menus, `safe_html.js`, stores), the dock (`inject_dock.js`) and vendor libraries |
| `styles/main.css` | Design system and theme tokens (on top of Bootstrap) |
| `*_fullscreen.html`, `bulk_url_tools.html`, `diffWindow.html`, `preview.html`, `recorder.html`, `simulator.html` | Full-screen tool pages |
| `blocked.html` | Page shown for sites blocked during a focus session |
| `img/` | Logo and artwork |
| `tests/` | Self-test pages |
| `platform/firefox/` | Firefox-only manifest and event-page shim (used by the Firefox build) |
| `tools/build.js` | Builds `dist/chrome`, `dist/firefox` and the store zips |
| `native/` | Marquis Download Engine (C#, .NET 10): optional desktop companion of My Downloads; see `native/README.md` |
| `uninstall-feedback/` | The voluntary feedback page opened after uninstall, published to GitHub Pages (`node tools/build.js pages`, `.github/workflows/uninstall-feedback-pages.yml`) |
| `docs/ARCHITECTURE.md` | Tool registry, uninstall page hosting, who manages each kind of download |
| `docs/BRAND.md` | Names (Marquis of Meow'An, Marquis), page titles and voice |
| `docs/TEST-RESULTS-2026-12-10.md` | Latest results per browser (release 4.0.41928) |
| `docs/shield/` | Marquis Shield design record and reports; tracker identification and purpose rules in `TRACKER-IDENTIFICATION.md` |
| `docs/downloads/` | Download Manager design record, final reports (1.0 and 2.0) and the 2.0 parity audit |

## Tests

GitHub Actions runs the checks on every push and pull request to `main` (`.github/workflows/ci.yml`): the Node
self-tests, the Chrome and Firefox builds, the package checks, the download engine and its tests, and the required
browser suites in Chrome and Firefox. Every deterministic browser suite in Chrome, Firefox and Edge runs weekly or on
request (Actions > CI > Run workflow > "Also run every browser suite"). Checks on real websites are separate
(`.github/workflows/compat.yml`, weekly or on request) and never block a change: they depend on sites Marquis
does not control.

The same checks on your computer (Node 22+; Windows for the engine and the browser suites, which also need Chrome
and Firefox installed and permission to listen on port 443):

```
node tools/ci/selftests.mjs
node tools/build.js chrome firefox pages
node tools/ci/validate.mjs
npx --yes addons-linter@10.17.0 dist/marquis-firefox-<version>.zip
dotnet build native/engine -c Release -o dist/native/engine
node native/test/engine_test.mjs
cd tools/shield-poc && npm install && cd ../..
node tools/ci/e2e.mjs --set required chrome firefox
node tools/ci/e2e.mjs --set full chrome firefox brave edge
```

- `tools/ci/selftests.mjs` runs every `tests/*.selftest.js` and `.mjs` in Node. `tests/mq_float.selftest.html` and
  `tests/safe_html.selftest.html` run in a browser page (`tools/shield-poc/selftest_pages.mjs`, part of the browser suites;
  in Chromium each page runs with reduced motion off and on).
- `tools/ci/validate.mjs` checks the built packages: manifests, every referenced file, no development files, personal
  paths or keys, store zip = folder, a strict page CSP, every permission explained below, an https uninstall page.
- `tools/ci/e2e.mjs` runs the browser suites of `tools/shield-poc` one at a time (they share ports 8765, 8766 and 443).
  A failed suite is not retried. Browser programs are found in their usual place; `MARQUIS_CHROME_PATH` (and
  `_FIREFOX_`, `_BRAVE_`, `_EDGE_`) point elsewhere. Suites that need the engine or FFmpeg are reported as skipped
  when those are missing, never as passed. `--clean` removes the test profiles afterwards.
- Every suite lists exceptions and unhandled rejections from Marquis' own pages (`result_<suite>_<browser>.errors.json`).
  `MARQUIS_WATCH_WORKER=1` adds the worker (Chromium); DevTools then stays attached to it, so the three checks that stop
  the worker (in `e2e_downloads`, `e2e_players`, `e2e_hardening`) fail in that mode.
- Single suites: `node tools/shield-poc/e2e_downloads.mjs chrome` (or `firefox`, `brave`, `edge`).
- Real sites: `node tools/shield-poc/live_shield.mjs chrome`.

The latest recorded results are in [docs/TEST-RESULTS-2026-12-10.md](docs/TEST-RESULTS-2026-12-10.md).

## Permissions

| Permission | Used for |
|---|---|
| `<all_urls>`, `http://*/*`, `https://*/*`, `tabs`, `scripting`, `activeTab` | Page tools (SEO, QA, highlighter, CSS inspector, capture), the floating dock and Shield's page filters (the three host entries cover the same web pages; Firefox lists only `<all_urls>`) |
| `webRequest` | Marquis Shield: sees which requests the browser blocked or stopped (nothing is blocked through it), to count them per page and name the service |
| `declarativeNetRequestFeedback` (optional) | Marquis Shield: names the exact filter that blocked a request (Chrome `getMatchedRules`, Firefox `testMatchOutcome`) |
| `privacy` (optional) | Marquis Shield privacy settings: block third-party cookies; in Firefox also reject all cookies and "resist fingerprinting" |
| `contentSettings` (optional, Chromium only) | Marquis Shield per-site JavaScript and cookie settings |
| `browsingData` (optional) | Marquis Shield "forget this site": removes the site's cookies and stored data when you ask |
| `storage`, `unlimitedStorage` | Settings, boards, notes and workspaces; captures and recordings in IndexedDB |
| `tabGroups`, `windows` | Workspace Manager |
| `declarativeNetRequest` | Marquis Shield filtering and Website Blocklist, Focus Mode site blocking and the Device Simulator |
| `alarms`, `notifications` | Focus timer, Kanban reminders, Keep Awake timer |
| `power`, `offscreen` | Keep Awake (Chromium only) |
| `webNavigation` | Device Simulator (frame list) |
| `geolocation` | Weather "use my location" |
| `clipboardRead`, `clipboardWrite` | Paste into Bulk URL and the toolkit; copy results |
| `contextMenus` | My Downloads right-click entries |
| `downloads` (optional) | My Downloads: start, pause, resume and capture downloads; asked for on first use |
| `downloads.open` (optional) | Open a finished file from My Downloads; asked for on the first Open |
| `nativeMessaging` (optional) | Talk to the Marquis Download Engine on this computer; asked for on Connect |

The Firefox build asks for the same permissions except `power`, `offscreen`, `windows` and the optional
`contentSettings`, which Firefox does not have. It also declares the data Marquis sends outside the browser
(Firefox shows this when you install): the license key, feedback text and email, weather location, OCR images and
PDFs, dictionary words and weather place searches, the page address for PageSpeed, the domain for the SEO Audit
icon, and download addresses handed to the Download Engine on this computer. Browser and version details for
feedback are optional. [PRIVACY.md](PRIVACY.md) section 5 lists each category for Firefox and the Chrome Web Store.

## Privacy

Marquis has no server of its own and no analytics. Data stays in the browser (theme, weather unit and
license key also follow Chrome Sync or Firefox Sync), except where a tool needs an outside service (weather, OCR,
dictionary, PageSpeed, SEO Audit icons, license check, feedback). The full list, with what each service receives, is in [PRIVACY.md](PRIVACY.md) (also shown in
the popup footer → Privacy Policy).

## Third-party software

Bundled libraries and their licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

This repository does not include a license yet, so default copyright applies: all rights reserved by
the author.
