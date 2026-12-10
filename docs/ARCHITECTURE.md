# Marquis of Meow'An: architecture notes

Short notes on the parts that several features share. Names and voice: [BRAND.md](BRAND.md). Shield:
[shield/](shield/). My Downloads: [downloads/](downloads/). Test results: [TEST-RESULTS-2026-12-10.md](TEST-RESULTS-2026-12-10.md).

## One tool registry

`scripts/tool_registry.js` defines `globalThis.MarquisTools`, the only list of Marquis tools. Each entry has an `id`,
a `name`, a `category`, an `icon`, a `color` and a `description`. Some entries also have `hidden`, `page`,
`permissions` or a `dock` widget (`{ id, title, enabled }`). Everything that lists or names a tool reads it:

| Consumer | What it takes |
| --- | --- |
| `Marquis.html` (popup) | `#menuSelector` ships empty; the registry fills it (`renderMenu`) before `script.js` and `favorites.js` read it. Home, search (name and description), favorites and the tools window all come from that picker. |
| `scripts/inject_dock.js` (Command Center) | `dockDefaults()`: the dock buttons, their order, titles, icons and default on/off state. The registry is injected with the dock (`DOCK_FILES` in `background.js`). |
| `background.js` | `byDock(widgetId)` maps a dock widget to the popup section it opens. |
| `scripts/notify_sources.js` | Notification labels, icons and colours. |

Ids are the keys already in storage (`toolHistory`, favorites, `dockToolsConfig`, `activeMarquisWidget`), so the
registry needed no migration. `dockToolsConfig` keeps its stored shape; only the order, id and on/off flag are read
from it, and titles and icons always come from the registry.

Adding a tool: add one entry to the registry and the tool's section or page. The picker, search, the dock (if it has
`dock`) and notifications pick it up. `tests/tool_registry.selftest.js` checks unique ids, names and dock ids, complete
entries, icons that exist, the picker built from the registry and the dock defaults, and `tools/shield-poc/e2e_command_center.mjs` checks that the popup picker and the dock
match the registry in a real browser.

Licensing is unchanged: the tools are free, and the Command Center dock as a whole needs a valid Pro license
(`scripts/command_center.js`, Gumroad check). The registry does not decide or bypass that check.

## Uninstall feedback page

`chrome.runtime.setUninstallURL` needs an https page, so the page cannot be part of the extension.

- Source: `uninstall-feedback/` (`index.html`, `thanks.html`, `style.css`, `feedback.js`). It reuses `img/` artwork
  and `scripts/collage_page.js`.
- Build: `node tools/build.js pages` copies the page, every file it links and the collage images to `dist/pages/`. It
  fails if a linked file is missing.
- Publish: `.github/workflows/uninstall-feedback-pages.yml` builds `dist/pages` and deploys it to GitHub Pages on a
  push to `main` that touches the page, or by hand (workflow_dispatch).
- URL: `https://pr1miily.github.io/marquis-extension-chromium-mozilla/uninstall-feedback/`, set in
  `config.js` (`CONFIG.UNINSTALL_URL`). The earlier page (`https://pr1miily.github.io/marquis-feedback/`), which 4.0.41927
  and older open, answers 404 since GitHub Pages was turned off for that repository (checked 2026-12-10); turning it
  back on there, or redirecting it, is a manual step outside this repository.
- Privacy: the page loads only its own files (its CSP allows only itself, plus form posts to Web3Forms). Nothing is
  sent unless the person types feedback and presses Send. Then Web3Forms receives what they typed and, if they gave
  one, their email. The extension adds no browser details, settings, history or uninstall reason.
- Check: `tools/shield-poc/e2e_uninstall.mjs` serves `dist/pages` at the real address, uninstalls the extension and
  checks that the browser opens `CONFIG.UNINSTALL_URL`, that the page and every asset load, and that the form posts
  only to Web3Forms (answered locally; no real submission).

## Downloads: who manages a file

Every download in My Downloads says who moves its bytes:

| Kind | Managed by | Notes |
| --- | --- | --- |
| Added in My Downloads | the browser, or the Marquis Download Engine when it is installed and chosen | segmented, resumable when the server allows it |
| Captured from the browser (a link, a site's own download) | the browser | listed with its site, category and progress; the transfer is not restarted |
| Captured with engine takeover on | the engine, after it has really started the same file | the browser's copy waits and continues if the engine cannot have it (it may need the browser's sign-in) |
| Made by the page in memory (`blob:`) | the browser, always | only that page can read it: no takeover, and Try again explains instead of fetching. Listed under the page's origin; the `blob:` address is never stored. |
| `data:` file | the browser | listed only when the browser reports the page it came from. Chrome, Brave and Firefox report none, so these are saved but not listed. Marquis does not guess a site. |
| Page video (MediaSource, Blob) | rebuilt by Marquis from what the page played | see [downloads/CAPTURE-STREAMING-REPORT.md](downloads/CAPTURE-STREAMING-REPORT.md) |

Not done, by design: DRM-protected media (Encrypted Media Extensions) is not captured or decrypted. Pages behind
paywalls or sign-ins are not fetched with borrowed credentials. No site gets its own download code.

## Checks and CI

| Layer | Where | Runs |
|-------|-------|------|
| Node self-tests (`tests/*.selftest.js`, `.mjs`) | `tools/ci/selftests.mjs` | every push and pull request (Linux) |
| Builds and package checks | `tools/build.js`, `tools/ci/validate.mjs` | every push and pull request (Linux) |
| Download engine and its tests | `native/engine`, `native/test/engine_test.mjs` | every push and pull request (Windows: the engine uses Windows APIs) |
| Required browser suites | `tools/ci/e2e.mjs --set required` | every push and pull request, Chrome and Firefox (Windows) |
| All deterministic browser suites | `tools/ci/e2e.mjs --set full` | weekly and on request, Chrome, Firefox and Edge, with the engine |
| Real websites | `tools/shield-poc/live_shield.mjs`, uninstall page check | weekly and on request (`compat.yml`), never blocking |

The browser suites serve every website from a local test server: the browser is told that all names resolve to
127.0.0.1, so a test never reaches the real site of the name it uses. Each run also collects exceptions and unhandled
rejections thrown by Marquis' own pages and worker (`result_<suite>_<browser>.errors.json`). Brave is not installed on
GitHub's runners: it is checked locally only. A failed suite is not retried; a skipped suite (no engine, no FFmpeg)
is reported as skipped.
