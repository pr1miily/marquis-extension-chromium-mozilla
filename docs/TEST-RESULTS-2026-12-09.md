# Test results, 2026-12-09

Version 4.0.41927, after `node tools/build.js chrome firefox pages` and
`dotnet build native/engine -c Release -o dist/native/engine`. Windows 11, Chrome, Brave and Firefox (release
channels installed on this computer), headless, driven by puppeteer-core. The browser suites ran one at a time through
`node tools/ci/e2e.mjs --set full chrome firefox brave edge` (they share the harness ports); no suite was retried.

Second run of the day, after the reliability pass: schedules that survive a failed run, "part of this site" for
blocked hosts on the page's own site, CI workflows, package checks, and the harness's error collection. The first
run's notes are kept below where they still apply.

Changes covered by this run: one tool registry for the popup and the Command Center, the uninstall feedback page
hosted on GitHub Pages, brand wording, Shield purpose and list kept apart (with Marquis purpose corrections), and files
a page makes in memory (`blob:`) captured into My Downloads.

## Node self-tests

`node tools/ci/selftests.mjs`: 11 passed, 0 failed: `background`, `download_core`, `media_mux`, `mse_hook`,
`seo_crawler`, `shield`, `shield_content`, `shield_custom`, `tool_registry`, `url_list` (`tests/*.selftest.js`) and
`scriptlets` (`tests/scriptlets.selftest.mjs`).

Package checks: `node tools/ci/validate.mjs` on `dist/chrome`, `dist/firefox` and `dist/pages`: all passed. The
uninstall page (`CONFIG.UNINSTALL_URL`) answered 200.

Download engine: `node native/test/engine_test.mjs` all passed. `node tools/shield-poc/e2e_join.mjs` (engine joins
WebM video and audio with Playwright's FFmpeg) 6/6.

## Self-test pages

`tools/shield-poc/selftest_pages.mjs` opens both pages; each must show "all N passed".

| Page | Chrome | Brave | Firefox | Edge |
| --- | --- | --- | --- | --- |
| `tests/mq_float.selftest.html` | 29/29 | 29/29 | 29/29 | 29/29 |
| `tests/safe_html.selftest.html` | 12/12 | 12/12 | 12/12 | 12/12 |

## Browser suites (`tools/shield-poc`)

| Suite | What it covers | Chrome | Brave | Firefox |
| --- | --- | --- | --- | --- |
| `e2e_command_center` | popup picker = registry, every tool opens, search, header buttons, license gate, dock buttons, dock on/off | 16/16 | 16/16 | 13/13 (1) |
| `e2e_uninstall` | uninstall opens `CONFIG.UNINSTALL_URL`; the hosted page, its assets, CSP, form fields, small screens, one post on Send | 24/24 | 24/24 | 24/24 |
| `e2e_capture_all` | every kind of browser download captured once; `blob:` files listed and browser-managed; `data:` files left to the browser; filters; engine takeover fallback | 29/29 | 29/29 | 29/29 |
| `e2e_downloads` | My Downloads core | 22/22 | 22/22 | 21/21 |
| `e2e_downloads_capture` | capture rules | 19/19 | 19/19 | 19/19 |
| `e2e_downloads_ui` | list, menus, Properties, dialogs | 44/44 | 44/44 | 44/44 |
| `e2e_grabber`, `e2e_v2_grabber` | Find Website Files | 27/27, 28/28 | 27/27, 28/28 | 27/27, 28/28 (2) |
| `e2e_v2`, `e2e_v2_native`, `e2e_native` | queues, schedules, the engine | 44/44, 25/25, 12/12 | 44/44, 25/25, 12/12 | 44/44, 25/25, 12/12 |
| `e2e_media`, `e2e_mse`, `e2e_players`, `e2e_video` | page videos, MediaSource and Blob capture, players, video filters | 23, 40, 46, 36 (all) | 23, 40, 46, 36 (all) | 23, 40, 45, 36 (all) |
| `e2e_stage2` to `e2e_stage8` | Shield: Focus Mode, filtering, sites, video, Inspector, repair/picker, UI | 18, 25, 18, 16, 14, 15, 7 (all) | 18, 25, 18, 16, 14, 15, 7 (all) | 18, 26, 18, 16, 14, 15 (3), 7 (all) |
| `e2e_shield2`, `e2e_hardening` | Shield 2.0, hardening | 28/28, 15/15 | 28/28, 15/15 | 27/27, 10/10 |
| `popup_real` | Shield popup counts, purpose sections, live update | 25/25 | 25/25 | 25/25 |
| `e2e_join` | the engine joins WebM video and audio (Playwright's FFmpeg), Chrome plays the result | 6/6 | not run | not run |

Check counts differ between browsers where a suite skips what a browser does not have (the numbers are each
suite's own totals, all passed).

1. Firefox: the dock's buttons sit in a closed shadow root and Firefox has no CDP to reach them, so the three dock
   button checks are skipped there. The dock itself, its launcher and on/off are checked.
2. Firefox `e2e_v2_grabber`, "Scheduled run: the daily alarm is set again", failed once in the first run. The
   worker set the next daily alarm only after the scheduled run's page had opened (`tabs.update` of an open My
   Downloads tab to a new `#site-run` address); when that call is slow or fails, the run still happens through the
   page and the schedule ends. This is the likely cause; it was not reproduced. The next alarm is now set before the
   page opens (a one-time schedule is still cleared after), and the check prints the alarms it found when it fails.
   28/28 in this run.
3. Firefox `e2e_stage7` did not start in the full run: Firefox did not answer the driver's `session.new` within the
   protocol timeout (the browser was launched but never connected; the user's own Firefox was open at the time).
   Run again on its own right after: 15/15. Counted as an environment failure, not a Marquis defect.

Edge, on this computer: not tested. Every Edge suite stopped at installing the extension: "Loading of unpacked
extensions is disabled by the administrator" (a policy on this computer). Only the two self-test pages, which need no
extension, ran in Edge here. Edge was tested on GitHub's runners instead (see GitHub Actions below): all 26 suites
passed in full run 48355341961.

Errors collected by the harness: Marquis' own pages, every suite, every browser: none. Marquis' worker (Chrome, a full
run of all 25 suites with `MARQUIS_WATCH_WORKER=1`): no exception and no unhandled rejection. In that mode DevTools
stays attached to the worker and Chrome will not stop it, so the three checks that stop the worker failed
(`e2e_downloads` "Worker stopped mid-download", `e2e_players` "After the extension was stopped", `e2e_hardening`
"Badge restart"); the steps after them then failed or did not run. They pass with the mode off (this run). A probe confirmed the collection
works: a thrown error and a rejected promise planted in the worker, and an error planted in an extension page, were
all reported.

## GitHub Actions (`.github/workflows/ci.yml`)

The first runs on GitHub's runners found three problems that this computer did not show:

1. `tests/media_mux.selftest.js` could not read `tools/shield-poc/fixtures/mse/av.webm`: the root `.gitignore`
   ignores `*.webm` (local captures), so the fixture had never been committed. It is now (`!tools/shield-poc/fixtures/**/*.webm`).
2. `tests/mq_float.selftest.html`, "an open panel follows a theme change immediately", failed in Chrome and Firefox.
   The runners report `prefers-reduced-motion: reduce` (Windows animations off). For that setting `styles/main.css` set
   `transition-duration: 1ms !important` on every element; the default `transition-property` is `all`, so every
   change of every property became a transition, and the panel's colour read right after the switch was still the old
   one (the theme's variable had already changed). A user with reduced motion got the same: transitions on every
   colour and size change, including a panel's `max-height` set just before it is measured. Reduced motion now means
   `transition: none`; animations keep their 1 ms. Reproduced here by emulating reduced motion; the self-test pages
   now run in Chromium with reduced motion both off and on.
3. Firefox `e2e_stage2`, "Focus end removes only Focus rules", once found the Focus rule still there and Shield's
   rules not yet back, one second after the change (the suite waited a fixed second). The three rule checks now wait
   until the rules settle, at most 10 s; the expected rules are the same.

The full manual run (`workflow_dispatch`, `full=true`, run 48259837996): Chrome 26 passed (`e2e_join` skipped: no
FFmpeg on the runner), Firefox 26 passed, Edge 24 of 26:

- Edge `e2e_capture_all`: the `.exe` and `.msi` were captured (one job each, category Programs) but stayed "active":
  Edge's SmartScreen holds installers from an unknown site until the person keeps them. My Downloads showed them as
  downloading, which was wrong. The browser's `danger` state is now kept on the job and shown as "Held by the
  browser's safety check"; the check accepts completed or held-and-reported.
- Edge `popup_real`: "No horizontal overflow" failed. The second full run (48265843634) named the cause: the popup
  body is 600px wide, Edge fits a popup inside the browser window and gave it 530px, so the right of the header was
  cut off (a half-screen Edge window on a laptop would do the same). The popup now takes the width it is given when
  that is under 600px; Chrome and Firefox still give it 600px, which a Chrome check now guards.
- Edge `e2e_grabber` (second full run): "No cookies sent with any crawl request" listed
  `/bloomfilterfiles/ExpandedDomainsFilterGlobal.json`, Edge's own tracking-prevention download, which the test
  server answers because every host points at it. The check now counts only requests to the test sites (`*.test`),
  the only hosts the crawl visits. The same run: Edge `e2e_capture_all` passed with the safety-hold change; Chrome 26
  passed (1 skipped, no FFmpeg), Firefox 26 passed.
- Third full run (48347748026): Chrome 26 passed (1 skipped), Firefox 26 passed, Edge 25 of 26. The one Edge failure
  was the check that the popup body is exactly 600px; with the narrow-window change it is 530px there by design. The
  check now expects 600px, or all the width the browser gives when that is less.
- The push run of the same commit (48347746779) failed Chrome `e2e_command_center` (empty picker, no Home tiles)
  while the full run passed it twice: the suite paused a fixed 1.5 s after loading the popup page and the busy runner
  had not filled it yet. It now waits for the picker and the Home tiles (up to 15 s).
- Fourth full run (48355341961, commit af893ac): Chrome 26 passed (1 skipped: `e2e_join`, no FFmpeg on the runner),
  Firefox 26 passed, Edge 26 passed. The push run of that commit (48355340720): checks, engine, Chrome 11 and
  Firefox 11 required suites passed.
- Locally, Firefox `popup_real` failed twice in one run: `ib.adnxs.com` received as many requests as doubleclick and
  was listed first. Both orders satisfy "most requests first"; the checks now test that rule and open the Inspector
  for the row actually clicked.

## Shield on real sites (`live_shield.mjs`, real network)

20 sites: DuckDuckGo, Bing, Pinterest, Reddit, eBay, Walmart, The Guardian, CNN, Dailymotion, Vimeo, Notion, Slack,
MDN, Stack Overflow, Khan Academy, Wikipedia, GOV.UK, Bank of America, Allrecipes, weather.com.

| | Chrome | Firefox |
| --- | --- | --- |
| Pages usable | 19/20 | 20/20 |
| Robot checks | 0 | 0 |
| Blocked domains (identified) | 77 (53) | 79 (55) |
| Toolbar count = blocked requests | 20/20 sites | 20/20 sites |
| Unknown hosts shown as "Unknown service" | all | all |
| Analytics, diagnostics, security or infrastructure shown as advertising | 0 | 0 |

- eBay in headless Chrome showed "Error Page | eBay" with nothing blocked. Firefox loaded eBay with Shield on. The
  cause was not confirmed (a second check without the extension was not run).
- Dailymotion's `dm-event.net` reads "Other": AdGuard files it under `misc`, and Marquis does not guess a purpose.
- The first run compared the badge with Shield's count while the badge was off (its default), and Firefox stopped on a
  lost tab. Both were test faults: the test now turns the badge on and counts a lost tab as an error for that site.

## Themes

`node tools/shield-poc/ui_shots.mjs audit-1209 <9 themes>` (Chrome): every popup tool and full page in default, glass,
light, oled, neon, dracula, cyber, aqua and custom-alpha. Shots in `tools/shield-poc/shots/audit-1209/` (git-ignored).
All 405 shots were taken without errors. The contact sheets for the light and dracula popups and the neon pages were
looked at: the tool picker is filled from the registry with each tool's icon and colour, the renamed texts fit, and
no view is broken or clipped. The other sheets were not looked at one by one.
