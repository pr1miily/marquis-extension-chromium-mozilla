# Test results, 2026-12-09

Version 4.0.41927, after `node tools/build.js chrome firefox` and
`dotnet build native/engine -c Release -o dist/native/engine`. Windows 11, Chrome, Brave and Firefox (release
channels installed on this computer), headless, driven by puppeteer-core. Each browser suite ran on its own: they
share the harness ports.

Changes covered by this run: one tool registry for the popup and the Command Center, the uninstall feedback page
hosted on GitHub Pages, brand wording, Shield purpose and list kept apart (with Marquis purpose corrections), and files
a page makes in memory (`blob:`) captured into My Downloads.

## Node self-tests

All pass: `background`, `download_core`, `media_mux`, `mse_hook`, `seo_crawler`, `shield`, `shield_content`,
`shield_custom`, `tool_registry`, `url_list` (`tests/*.selftest.js`) and `scriptlets` (`tests/scriptlets.selftest.mjs`).

Download engine: `node native/test/engine_test.mjs` all passed. `node tools/shield-poc/e2e_join.mjs` (engine joins
WebM video and audio with Playwright's FFmpeg) 6/6.

## Self-test pages

| Page | Chrome | Brave | Firefox |
| --- | --- | --- | --- |
| `tests/mq_float.selftest.html` | 29/29 | 29/29 | 29/29 |
| `tests/safe_html.selftest.html` | 12/12 | 12/12 | 12/12 |

## Browser suites (`tools/shield-poc`)

| Suite | What it covers | Chrome | Brave | Firefox |
| --- | --- | --- | --- | --- |
| `e2e_command_center` | popup picker = registry, every tool opens, search, header buttons, license gate, dock buttons, dock on/off | 16/16 | 16/16 | 13/13 (1) |
| `e2e_uninstall` | uninstall opens `CONFIG.UNINSTALL_URL`; the hosted page, its assets, CSP, form fields, small screens, one post on Send | 24/24 | 24/24 | 24/24 |
| `e2e_capture_all` | every kind of browser download captured once; `blob:` files listed and browser-managed; `data:` files left to the browser; filters; engine takeover fallback | 29/29 | 29/29 | 29/29 |
| `e2e_downloads` | My Downloads core | 22/22 | 22/22 | 21/21 |
| `e2e_downloads_capture` | capture rules | 19/19 | 19/19 | 19/19 |
| `e2e_downloads_ui` | list, menus, Properties, dialogs | 44/44 (2) | 44/44 | 44/44 |
| `e2e_grabber`, `e2e_v2_grabber` | Find Website Files | 27/27, 28/28 | 27/27, 28/28 | 27/27, 28/28 (3) |
| `e2e_v2`, `e2e_v2_native`, `e2e_native` | queues, schedules, the engine | 44/44, 25/25, 12/12 | 44/44, 25/25, 12/12 | 44/44, 25/25, 12/12 |
| `e2e_media`, `e2e_mse`, `e2e_players`, `e2e_video` | page videos, MediaSource and Blob capture, players, video filters | 23, 40, 46, 36 (all) | 23, 40, 46, 36 (all) | 23, 40, 45, 36 (all) |
| `e2e_stage2` to `e2e_stage8` | Shield: Focus Mode, filtering, sites, video, Inspector, repair/picker, UI | 18, 25, 18, 16, 14, 15, 7 (all) | 18, 25, 18, 16, 14, 15, 7 (all) | 18, 26, 18, 16, 14, 15, 7 (all) |
| `e2e_shield2`, `e2e_hardening` | Shield 2.0, hardening | 28/28, 15/15 | 28/28, 15/15 | 27/27, 10/10 |
| `popup_real` | Shield popup counts, purpose sections, live update | 25/25 | 25/25 | 25/25 |

Check counts differ between browsers where a suite skips what a browser does not have (the numbers are each
suite's own totals, all passed).

1. Firefox: the dock's buttons sit in a closed shadow root and Firefox has no CDP to reach them, so the three dock
   button checks are skipped there. The dock itself, its launcher and on/off are checked.
2. Chrome `e2e_downloads_ui` was run again after the "Copy page address" label change: 44/44.
3. Firefox `e2e_v2_grabber` failed "Scheduled run: the daily alarm is set again" once in the full run and passed 28/28
   in two runs right after. No code it uses changed (only the `site_grabber.html` title), so this is timing; the
   flaky check is named here.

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
