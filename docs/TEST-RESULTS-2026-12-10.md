# Test results, 2026-12-10: release candidate 4.0.41928

Version 4.0.41928 in both builds (`manifest.json`; `tools/build.js` copies it into the Firefox build, and
`platform/firefox/manifest.json` says 4.0.41928 too). The stores published 4.0.41927 (Chrome Web Store 2026-11-25,
Firefox Add-ons 2026-11-29). Windows 11 Pro, Node 24.15.0, .NET SDK 10.0.405, puppeteer-core 25.19.0, headless
unless a suite says otherwise. Browsers installed on this computer: Chrome 158.0.8127.108, Firefox 162.0, Brave
159.1.101.63 (Chromium), Edge 158.0.4370.61. No suite was retried in the recorded run. This report replaces
`TEST-RESULTS-2026-12-09.md` (still in git history).

Changes in this candidate since 287c60e:

- My Downloads, Firefox: "Open" (`downloads.open`) and the engine's Connect (`nativeMessaging`) checked
  `permissions.contains` before `permissions.request`. Firefox accepts `permissions.request` only before the click
  handler's first `await`, so both failed with "permissions.request may only be called from a user input handler"
  for anyone who had not granted the permission yet; the suites never saw it because they grant permissions at
  install. Both now ask directly (an already granted permission answers true without a prompt). `e2e_downloads_ui`
  now clicks Open in Firefox without the permission: it fails on 287c60e with that message and passes now.
- Calculator: the `Function(...)` fallback is gone (the pages' CSP blocks it, so it could never run; it was the only
  `DANGEROUS_EVAL` warning in Marquis' own code).
- Download engine project version 1.1.0, the version the engine already reported (`Engine.Version`).
- Privacy policy (PRIVACY.md and the popup's copy): Firefox's opt-in for browser details in feedback, the SEO Spider
  crawl, and a new section 5 listing what the stores are told. README, THIRD_PARTY_NOTICES (parsel and tldts in
  `scripts/shield_content.js`), ARCHITECTURE and the Shield and My Downloads reports brought in line.
- CI: Mozilla's add-on linter (`addons-linter` 10.17.0) on the Firefox package.

## Commands

```
node tools/ci/selftests.mjs
node tools/build.js chrome firefox pages
node tools/ci/validate.mjs
npx --yes addons-linter@10.17.0 dist/marquis-firefox-4.0.41928.zip
dotnet build native/engine -c Release -o dist/native/engine
node native/test/engine_test.mjs
node tools/ci/e2e.mjs --set full chrome firefox brave
```

## Node self-tests, packages, linter, engine

- `node tools/ci/selftests.mjs`: 11 passed, 0 failed (`background`, `download_core`, `media_mux`, `mse_hook`,
  `scriptlets`, `seo_crawler`, `shield`, `shield_content`, `shield_custom`, `tool_registry`, `url_list`); 2 run in a
  browser page instead (`selftest_pages` below).
- `node tools/ci/validate.mjs`: all passed for `dist/chrome` (233 files), `dist/firefox` (234 files) and `dist/pages`.
- Packages: `dist/marquis-chrome-4.0.41928.zip` (58,191,406 bytes, SHA-256 `3a0a9b699be9fe31…`) and
  `dist/marquis-firefox-4.0.41928.zip` (58,192,007 bytes, SHA-256 `19f9523527138950…`). Both zips were also opened
  and checked by hand: version 4.0.41928; Chrome has `background.service_worker` and no `browser_specific_settings`;
  Firefox has `background.scripts`, gecko id `@marquis-of-meowan`, `strict_min_version` 140.0 and the data-collection
  declaration; the file lists are identical except Firefox's `platform/firefox/event_page.js`; no tools, tests, docs,
  native code, keys, logs or source maps. Rebuilding gives byte-identical zips.
- `addons-linter` 10.17.0 on the Firefox zip: 0 errors, 0 notices, 166 warnings. The warnings: `innerHTML`
  assignments (the pages build markup with `MarquisHtml.esc`; none new in this release), `Function` inside the
  vendored `math.min.js`, `power` and `offscreen` (used only when the browser has them), the icon declared at 16, 48
  and 128 px from one 128 px file, two filter lists that name coin-miner hosts (they block them), and
  `data_collection_permissions` needing Firefox for Android 142 (Marquis is not offered for Android).
- Download engine: `dotnet build` 0 errors; `node native/test/engine_test.mjs` 43 passed, 0 failed. The built DLL's
  file version is 1.1.0.0.

## Browser suites (`node tools/ci/e2e.mjs --set full chrome firefox brave`)

79 passed, 0 failed, 0 skipped. The numbers are each suite's checks, all passed.

| Suite | Chrome 158 | Firefox 162 | Brave 159 |
| --- | --- | --- | --- |
| `selftest_pages` (theme panel, safe HTML; Chromium with reduced motion off and on) | 4/4 | 2/2 | 4/4 |
| `e2e_command_center` (popup, Home, tool picker, header, license gate, dock) | 16/16 | 13/13 (1) | 16/16 |
| `e2e_uninstall` (uninstall opens the feedback page; its form) | 24/24 | 24/24 | 24/24 |
| `e2e_capture_all` (every kind of download captured once) | 29/29 | 29/29 | 29/29 |
| `e2e_downloads` (My Downloads core, worker stopped mid-download) | 22/22 | 21/21 | 22/22 |
| `e2e_downloads_capture` (capture rules) | 19/19 | 19/19 | 19/19 |
| `e2e_stage2` (Focus Mode next to Shield: rule ownership) | 18/18 | 18/18 | 18/18 |
| `e2e_stage3` (filtering) | 25/25 | 26/26 | 25/25 |
| `e2e_stage6` (Inspector, statistics) | 14/14 | 14/14 | 14/14 |
| `popup_real` (the real toolbar popup) | 26/26 | 25/25 | 25/25 |
| `e2e_shield2` (site defaults, toolbar count, privacy controls and their permissions) | 28/28 | 27/27 | 28/28 |
| `e2e_downloads_ui` (list, menus, dialogs, row X, Clear list) | 47/47 | 47/47 (2) | 47/47 |
| `e2e_grabber`, `e2e_v2_grabber` (Find Website Files, scheduled scans) | 27/27, 28/28 | 27/27, 28/28 | 27/27, 28/28 |
| `e2e_v2` (queues, schedules) | 44/44 | 44/44 | 44/44 |
| `e2e_media`, `e2e_mse`, `e2e_players`, `e2e_video` (page media, stream capture, players, video ads) | 23, 40, 46, 36 | 23, 40, 45, 36 | 23, 40, 46, 36 |
| `e2e_stage4`, `e2e_stage5`, `e2e_stage7`, `e2e_stage8` (sites, video, repair and picker, Shield page) | 18, 16, 15, 7 | 18, 16, 15, 7 | 18, 16, 15, 7 |
| `e2e_hardening` (Forget me, badge after a worker restart) | 15/15 | 10/10 | 15/15 |
| `e2e_native`, `e2e_v2_native` (the engine through native messaging) | 12/12, 25/25 | 12/12, 25/25 | 12/12, 25/25 |
| `e2e_join` (the engine joins video and audio with Playwright's FFmpeg; Chrome plays it) | 6/6 | Chrome only | Chrome only |

Counts differ where a suite skips what a browser does not have (for example Firefox has no CDP to reach the dock's
closed shadow root, and fewer worker-restart checks).

1. Firefox: the three dock button checks are skipped (closed shadow root, no CDP); the dock itself, its launcher and
   on/off are checked.
2. After the recorded run, `e2e_downloads_ui` gained the Firefox "Open" check: Firefox 48/48 with this candidate,
   47/48 with 287c60e's `download_manager.js` (the new check fails with the Firefox error above).

Errors collected by the harness from Marquis' own pages: none, in all 75 error files of the run.

Edge on this computer: not tested. Edge refuses unpacked extensions here (administrator policy), and a test Edge
for the self-test pages exited at launch (code 0) while the computer's own Edge was running; it was left alone. Edge
also has the policy `NativeMessagingUserLevelHosts = 0` here, which blocks the engine's per-user registration in Edge
on this computer. Edge is tested on GitHub's runners (below).

## GitHub Actions (`.github/workflows/ci.yml`, commit d72e914)

GitHub-hosted runners: `ubuntu-latest` for the checks, `windows-latest` (image windows-2025-vs2026 20261129.326.1)
for the engine and the browsers, with the browsers that image installs.

- Push run 48536433767: success. Self-tests and package checks (including the new `addons-linter` step), the download
  engine and its tests, and the 11 required browser suites in Chrome and in Firefox.
- Full run 48536453012 (`workflow_dispatch`, full=true): success.
  - Edge: 26 passed, 0 failed, 0 skipped (the same counts as Brave above; `e2e_downloads_ui` 47/47).
  - Chrome: 26 passed, 0 failed, 1 skipped (`e2e_join`: no FFmpeg on the runner).
  - Firefox: 26 passed, 0 failed, 0 skipped (`e2e_downloads_ui` 48/48 with the new "Open" check).
- The commit that adds this section changes only this file; its own push run is listed in the release report.

## Not covered by this run

- Real websites (`live_shield.mjs`, `compat.yml`): not run for this candidate; the last run is in the 2026-12-09
  record (git history of this file). They depend on sites Marquis does not control.
- Themes: no theme or layout changed in this candidate (the only page text change is the privacy policy). The
  self-test pages check the theme panel in Chromium (reduced motion off and on) and Firefox; the nine-theme screenshot
  audit was last done on 2026-12-09 (`ui_shots.mjs`), not repeated.
- Opera: not installed, not tested.
- Permission prompts are never answered by the suites: optional permissions are granted at install, apart from the
  checks of the not-yet-allowed states and the Firefox "Open" check above, which sees the prompt start.
