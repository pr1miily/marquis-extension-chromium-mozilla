# Marquis Shield — final report (Stage 9)

Release status (2026-12-10): first shipped in version 4.0.41928, the release candidate recorded in
[docs/TEST-RESULTS-2026-12-10.md](../TEST-RESULTS-2026-12-10.md); store submission is a manual step. The Firefox submission needs the
source of the generated files (`scripts/shield_engine.js`, `scripts/shield_content.js`, `shield/`), built by `tools/shield`.

2026-12-02. Committed and pushed in 4a3eb2e (not published to any store). Details for each point are in `docs/shield/STAGE1`…`STAGE8`; Shield 2.0 (Brave-style controls) is reported in `docs/shield/SHIELD2-REPORT.md`.
Legend: **Done** (built and tested in real browsers), **Partial**, **Unsupported** (by design or browser limits), **Untested**.

1. **Engine.** Done.
   - Network: browser-native DNR static rulesets, built from the lists by `@adguard/dnr-converter`. It is a GPL build tool that never ships.
   - Cosmetics: Ghostery `@ghostery/adblocker` 2.20.3 (MPL-2.0).
   - Why: a mature, maintained engine; MPL is file-level (no project-wide copyleft); and native DNR blocking means no per-request JavaScript. AdGuard, uBO and eyeo runtimes are GPL-3.0 and were rejected for shipping. (Stage 1)
2. **Dependencies and licenses.**
   - Shipped: Ghostery packages (MPL-2.0) and tldts plus `@remusao` helpers (MIT), bundled into `scripts/shield_engine.js` and `shield_content.js`.
   - Build-only, never shipped: dnr-converter (GPL-3.0), agtree (MIT), esbuild (MIT).
   - Written for Marquis: scriptlets, redirect files, the IMA stand-in, the GPT, AdSense, Amazon apstag and prebid-ads.js stand-ins (Shield 2.0), the video guard and the picker.
   - Everything is listed in `THIRD_PARTY_NOTICES.md`.
3. **Filter lists:** 19 lists plus 2 Marquis video rulesets.
   - EasyList family: CC BY-SA, or CC BY for the Fanboy lists.
   - uBlock Origin and AdGuard lists: GPL-3.0; their converted source ships in `shield/sources/` and the GPL text in `shield/licenses/`.
   - Peter Lowe's list is excluded (no license stated).
   - Standard is 20,976 rules; Aggressive is 35,207. (Stage 3)
4. **Filter syntax.** Done, documented in Stage 3.
   - Unsupported: `$popup`, `$redirect-rule`, `$replace`, regex outside RE2, ad-SDK stand-ins other than IMA, and trusted or response-rewriting scriptlets.
   - Not convertible: wildcard-TLD sites (`example.*`) for scriptlets.
   - Firefox: `!#if` blocks are resolved for a Chromium build, so Firefox misses about 20 Firefox-only lines.
5. **Network filtering.** Done.
   - Ads, trackers, malware and miners are blocked; neutral redirects work; CDN and first-party controls load.
   - Rules are budgeted per browser. Firefox has a hard 30,000-rule cap, so Aggressive is cut down there and the lists left out are reported.
6. **Cosmetic filtering.** Done: generic, site-specific and procedural hiding (`:has-text`), with the lists' exceptions applied.
   - It is not counted as blocking.
7. **Scriptlets / anti-adblock.** Partial.
   - 9 Marquis scriptlets: set-constant, aopr, aopw, acs, aeld, nostif, nowoif, json-prune, json-prune-fetch-response. 6,311 uBO scriptlet filters are active.
   - Consent-setting scriptlets are left out on purpose.
   - Unsupported: the other scriptlets, including YouTube's trusted response rewrites.
8. **Video ads.** Partial: works on every site, YouTube is one target.
   - IMA SDK stand-in, plus 10 of 10 tested video-ad endpoints blocked.
   - Player guard with the player's own Skip button (YouTube, JW Player, video.js, generic); outcomes are skipped, unsuccessful, hidden, not removable or detected.
   - Unsupported: server-side inserted ads (Twitch, many live and TV streams) are reported, not removed. There is no seeking or speeding up of video, by design.
   - Untested: live sites.
9. **Global and per-site controls.** Done: on/off, three modes, a per-site switch and per-site profiles. Turning Shield off keeps every setting and leaves Focus and the Blocklist working.
10. **Allowlist and Website Blocklist.** Done. They are separate stores and separate rule owners.
    - The Blocklist sits above Focus; the Allowlist cannot reopen a blocked site.
    - Both support exact-host or subdomain scope; Allowlist entries can be temporary.
    - The blocked page decides on unblocking in the worker, never from page input.
11. **Statistics.** Done: local only, 90 days, hostnames only, three attribution levels.
    - A blocked request is not counted as an ad; Firefox counts only blocks it can attribute.
    - Partial: no "elements hidden" counter.
12. **Inspector.** Done for likely attribution: a per-tab log in session storage.
    - Untested: exact attribution needs an optional permission that the test browsers cannot grant.
13. **Shield Repair.** Done: evidence plus suggestions, narrowest first; temporary, keep and undo; never automatic.
14. **Element Picker.** Done: on demand, stable selectors, saved as a checked custom filter, removable.
    - Partial: top frame only.
15. **Browsers.**
    - Chrome 158 and Brave (Chromium 158): all suites pass.
    - Firefox 161: all suites pass.
    - Edge: untested, because unpacked extensions are blocked by this machine's admin policy.
    - Opera: untested, not installed.
    - Measured differences: the Chromium priority ceiling (16,777,215), Firefox's static and dynamic caps, and the feedback APIs.
16. **Performance and quotas.**
    - Enabling the Standard lists: about 35 ms in Chrome, about 450 ms in Firefox.
    - Cosmetic engine load: 6-10 ms with presets.
    - Cosmetic lookup: about 3 ms per page, about 0.2 ms per DOM batch.
    - Quotas: 20,976 static rules; Shield's share of dynamic rules is 28,000 (Chrome) or 3,000 (Firefox).
    - Package: 57.9 MB zipped, of which Shield is about 17.4 MB.
17. **False positives and site compatibility.**
    - Partial: CDN, first-party and video-content controls load in tests, and the uBO Unbreak list is on.
    - No broad live-site breakage study was done.
18. **Files.**
    - New code: `scripts/` (dnr_registry, shield, shield_custom, shield_stats, shield_video, shield_picker, shield_page, shield_popup, site_blocklist, site_blocked) and the generated `shield_engine.js` / `shield_content.js`.
    - New pages and data: `shield.html`, `site_blocked.html`, `shield/`.
    - Tools and docs: `tools/shield/`, `tools/shield-poc/` (proof of concept and tests), `docs/shield/`, `tests/shield*.selftest.js`.
    - Changed: `background.js`, `manifest.json`, `platform/firefox/manifest.json`, `scripts/simulator.js`, `script.js`, `Marquis.html`, `tools/build.js`, `PRIVACY.md`, `THIRD_PARTY_NOTICES.md`, `tests/background.selftest.js`.
19. **Privacy and permissions.**
    - Added `webRequest` (observation only) and optional `declarativeNetRequestFeedback`.
    - Built-in lists are never downloaded at runtime; only user subscriptions are fetched (https, no cookies).
    - No telemetry. `PRIVACY.md` and the in-app policy are updated.
    - Untested: whether Chrome shows a new warning for `webRequest` on a store update.
20. **Tests:** all pass on 2026-12-02. Node self-tests (Shield 75+ checks, custom-rule compiler 19, background, url_list, seo_crawler), plus:

    | Suite | Chrome 158 | Brave | Firefox 161 |
    |---|---|---|---|
    | e2e Stage 2 | 18/18 | 18/18 | 18/18 |
    | e2e Stage 3 | 25/25 | 25/25 | 26/26 |
    | e2e Stage 4 | 17/17 | 17/17 | 17/17 |
    | e2e Stage 5 | 16/16 | 16/16 | 16/16 |
    | e2e Stage 6 | 10/10 | 10/10 | 10/10 |
    | e2e Stage 7 | 15/15 | 15/15 | 15/15 |
    | e2e Stage 8 | 7/7 | 7/7 | 7/7 |
    | Real toolbar popup (`popup_real.mjs`) | 8/8 | 8/8 | 8/8 |

21. **Remaining limitations.** In addition to the untested items above:
    - The UI was redesigned after review (see `STAGE8-UI.md`). It was checked by eye in all 9 themes (Chrome screenshots only; no contrast measurement). The real toolbar popup passes `popup_real.mjs` 8/8 in Chrome, Brave and Firefox.
    - No live-site testing.
    - Built-in lists update only with releases.
    - AMO requires source and build instructions for the bundled and minified files (`tools/shield`).
    - Some shipped files are large: `hostindex.json` 3.2 MB, Aggressive preset 7.8 MB.
    - The version number has not been raised for a release.
22. **Build commands.**

    ```
    cd tools/shield && npm install && npm run lists   (refresh lists; offline rebuild: npm run lists:offline)
    node tools/build.js                               (repo root)
    ```

    Outputs: `dist/chrome/`, `dist/firefox/`, `dist/marquis-chrome-4.0.41927.zip`, `dist/marquis-firefox-4.0.41927.zip`.
    Tests: `node tests/shield.selftest.js` etc.; from `tools/shield-poc` (after `npm install`), `node e2e_stage<N>.mjs chrome|brave|firefox`.
