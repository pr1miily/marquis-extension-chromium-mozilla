# Marquis Shield — Stage 3: core filtering

Status: done 2026-12-01; committed in 4a3eb2e (2026-12-02). No Shield UI yet (Stage 8); everything below is driven by storage and verified by tests.

## What it does now

- **Network blocking:** Shield's filter lists are DNR static rulesets, enabled by mode. The browser blocks or redirects requests itself; no JavaScript sees each request.
- **Cosmetic filtering:** a content script at `document_start` in every frame reports the page's classes, ids and links. The worker answers with hiding CSS (inserted with user origin, so pages cannot override it) and with procedural rules such as `:has-text()`.
- **Scriptlets:** Marquis-authored (decision D1). Each list's scriptlet filters become one page-world content script, registered for exactly the sites the list names.
- **Modes:** Standard (default), Aggressive, Custom. What a browser cannot fit is reported in `shieldStatus.skippedRulesets`; on Firefox, Aggressive is capped (decision D4).
- **Switches:**
  - Per site: no DNR blocking, no hiding, no scriptlets on that site and its subdomains.
  - Global off: all Shield rulesets, rules and scripts are lifted; settings are kept.
  - Focus Mode and the Simulator are untouched by both (Stage 2 test 18/18 rerun).
- **Custom filters and subscriptions:** the user's rules (`local.shieldCustomRules`) and lists from addresses the user adds (`local.shieldSubscriptions`, https only, 5 MB cap, refreshed daily). They become DNR rules in the custom band plus cosmetic rules. Every line gets a status and reason in `session.shieldCustomReport`.

## Files

| File | Role |
|---|---|
| `tools/shield/` (`build_lists.mjs`, `lists.mjs`, `scriptlets.js`, `content.js`) | Build-time tool, never shipped. Downloads and validates the lists, expands `!#include`, resolves `!#if`, converts, and writes everything under `shield/` plus the two bundles. |
| `shield/rulesets/`, `shield/cosmetic/`, `shield/scriptlets/`, `shield/redirects/`, `shield/sources/`, `shield/licenses/`, `shield/catalog.json` | Generated data shipped with the extension. |
| `scripts/shield_engine.js`, `scripts/shield_content.js` | Generated bundles (Ghostery MPL-2.0 + Marquis code). |
| `scripts/shield_custom.js` | Custom filter compiler and per-line report. |
| `scripts/shield.js` | Catalog loading, `siteOff`, host match patterns, custom rule and subscription helpers. |
| `background.js` (section MARQUIS SHIELD) | Rulesets by mode, site rules, custom rules, content-script registration, cosmetic answers, subscription downloads. |
| `manifest.json`, `platform/firefox/manifest.json` | 19 `rule_resources` (all disabled; the worker enables them), `shield/redirects/*` web-accessible (`use_dynamic_url` in Chrome), new background files. |
| `tools/build.js` | Ships `shield/`; fails if a declared ruleset file is missing. |
| `THIRD_PARTY_NOTICES.md`, `PRIVACY.md`, `Marquis.html #privacyModal` | Licenses and attribution per list; Shield storage and subscription downloads disclosed. |
| `tests/shield.selftest.js`, `tests/shield_custom.selftest.js`, `tools/shield-poc/harness.mjs`, `tools/shield-poc/e2e_stage3.mjs` | Tests. |

Refresh the lists before a release with `cd tools/shield && npm install && npm run lists`, then `node tools/build.js`.

## Lists (built 2026-12-01)

| List | Mode | Category | Filters | DNR rules | Not convertible to DNR | Redirects dropped | Cosmetic filters | Scriptlet filters (sites) | Scriptlet filters unsupported |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|
| EasyList | Standard | ads | 79,311 | 3,791 | 2,785 | 0 | 25,061 | 0 (0) | 0 |
| EasyPrivacy | Standard | privacy | 56,913 | 9,343 | 8 | 4 | 45 | 21 (298) | 20 |
| uBlock filters | Standard | ads | 23,524 | 3,900 | 859 | 161 | 17,976 | 6145 (8657) | 6,036 |
| uBlock filters - Privacy | Standard | privacy | 1,843 | 1,058 | 305 | 22 | 373 | 38 (36) | 304 |
| uBlock filters - Badware risks | Standard | malware | 4,874 | 1,212 | 212 | 0 | 144 | 11 (29) | 12 |
| uBlock filters - Unbreak | Standard | compatibility | 2,553 | 1,379 | 167 | 101 | 632 | 228 (178) | 80 |
| uBlock filters - Quick fixes | Standard | ads | 325 | 37 | 23 | 2 | 286 | 39 (51) | 149 |
| uBlock filters - Resource abuse | Standard | malware | 78 | 41 | 0 | 0 | 44 | 6 (5) | 35 |
| AdGuard Base | Aggressive | ads | 57,198 | 9,096 | 349 | 261 | 32,712 | 3008 (9472) | 2,504 |
| EasyList Cookie | Aggressive | cookies | 28,249 | 1,797 | 1 | 0 | 26,137 | 43 (599) | 2,427 |
| Fanboy's Annoyance | Aggressive | annoyances | 57,947 | 3,221 | 2 | 0 | 53,819 | 133 (700) | 5,373 |
| Fanboy's Social | Custom | annoyances | 13,940 | 597 | 0 | 0 | 13,283 | 0 (0) | 0 |
| AdGuard Annoyances | Custom | annoyances | 60,631 | 5,750 | 17 | 29 | 54,130 | 840 (1708) | 2,772 |
| AdGuard Cookie Notices | Custom | cookies | 20,917 | 2,699 | 4 | 11 | 18,075 | 90 (149) | 1,220 |
| EasyList Germany | Custom | regional (de) | 6,051 | 1,843 | 83 | 0 | 3,785 | 0 (0) | 0 |
| EasyList Italy | Custom | regional (it) | 4,212 | 1,055 | 25 | 0 | 3,055 | 0 (0) | 0 |
| EasyList Spanish | Custom | regional (es) | 2,657 | 582 | 78 | 0 | 1,960 | 0 (0) | 0 |
| EasyList Dutch | Custom | regional (nl) | 1,533 | 415 | 4 | 0 | 1,060 | 0 (0) | 0 |
| EasyList China | Custom | regional (zh) | 17,709 | 5,291 | 78 | 0 | 6,474 | 0 (0) | 0 |

- **Totals:** Standard is 20,761 DNR rules (fits every browser's 30,000). Aggressive is 34,875: all of it on Chrome and Brave; on Firefox, AdGuard Base fits and EasyList Cookie and Fanboy's Annoyance are skipped (measured).
- Per-list reasons are in `shield/catalog.json` (`unsupported.conversion`, `unsupported.redirects`, `scriptlets.unsupported`).

### Fixed in this stage (found while building)

- **uBlock filters had been missing most of their content.** The main file pulls in ten sub-files with `!#include`; the build now expands includes (same directory, at most two levels). uBO went from 1,018 to 3,900 DNR rules.
- **`!#if` blocks were converted unconditionally** (mobile-only, Safari-only, HTML-filtering-only rules). They are now resolved for an MV3 Chromium-style blocker: `env_chromium`, `env_mv3`, `ext_ubol`, `cap_user_stylesheet` true; everything else false. As a result Firefox gets about 21 Chromium-only lines and misses about 20 Firefox-only lines.
- **Firefox rejected 263 Standard rules** whose resource types included the Chrome-only `webtransport`/`webbundle`. The build now drops just those two types, and Firefox accepts all 20,761 rules (measured).

## Supported and unsupported syntax

| Kind | Supported | Not supported (reported, never half-applied) |
|---|---|---|
| Network, built-in lists (AdGuard DNR converter) | anchors `\|\|` `\|` `^` `*`, regex (RE2), `$third-party`/`$1p`, `$domain`, resource types, `$important`, `$match-case`, `$method`, `$to`, `$denyallow`, `$header`, `$all`, `$csp`, `$removeparam`, `$removeheader`, `$permissions`, `$redirect` to Marquis' neutral files | `$popup` (2,909 Standard filters), `$redirect-rule` (411), regex not in RE2 (383), redirects to API surrogates such as `google-ima3` (290 Standard rules dropped), `$replace`, HTML filtering |
| Network, custom filters and subscriptions (Ghostery parse, Marquis mapping) | pattern as written, `/regex/` (checked with `isRegexSupported`), party, exact-host `$domain` with `~`, resource types, `$important`, `$match-case`, `@@`, `@@…$document`, `$redirect` to neutral files | `$popup`, `$csp`, `$removeparam`, `$replace`, `$redirect-rule`, `$header`, `$permissions`, `$denyallow`, `$to`, `$method`, `$badfilter`, wildcard-TLD domains (`example.*`), non-ASCII patterns, other surrogate redirects |
| Cosmetic (Ghostery) | `##`, `#@#`, generic and site rules, `:has()`, Ghostery's procedural pseudo-classes (e.g. `:has-text()`), `$generichide` / `$elemhide` / `$specifichide` / `$document` exceptions | filters Ghostery rejects (e.g. 293 `#?#` lines in EasyList) |
| Scriptlets (Marquis) | `set-constant`, `abort-on-property-read`, `abort-on-property-write`, `abort-current-script` (also `acis`), `addEventListener-defuser`, `no-setTimeout-if`, `no-window-open-if`, with their short names | Every other scriptlet; filters without a site; `example.*` sites (2,526 uBO filters, because match patterns cannot express them); custom/subscription scriptlets. Consent-setting scriptlets (`set-cookie`, `set-local-storage-item`, …) are left out on purpose: Shield hides notices and never records consent for you. |

## Performance (measured)

- **DNR:** enabling the Standard rulesets is a browser-native operation (Stage 1: about 35 ms in Chrome, about 450 ms in Firefox).
- **Cosmetic engine at worker start:**
  - The Standard and Aggressive presets deserialize in 6-10 ms.
  - Merging lists at runtime would take 233 ms (Standard) or 458 ms (Aggressive). Only Custom mode, Firefox Aggressive and users with custom cosmetic rules take that path.
  - Measured in Node 24 on this machine with the same code.
- **Lookup per page:** hostname and base rules take about 3 ms; each batch of new classes and ids about 0.2 ms.
- **Package:** Shield adds 17.4 MB zipped (53.8 MB installed): cosmetic engines 11.0, GPL list sources 3.5, rulesets 2.4. The zip is now 56.9 MB. Ghostery's `enableCompression` would save only 3% zipped, so it is not used.

## Store policies (checked 2026-12-01)

- **Chrome Web Store:** remote code is anything "executed by the browser that is loaded from someplace other than the extension's own files", and it "does not include data or things like JSON or CSS". External resources "must not contain any logic".
  - Shield ships its lists in the package.
  - User subscriptions are downloaded as text, parsed into DNR/CSS by packaged code, and never run. Scriptlet filters from subscriptions are refused.
  - The open risk is the policy's "interpreter … commands fetched as data" clause. It does not mention filter lists; reviewers decide.
- **Firefox Add-ons:** no remote code, and data transmission must be disclosed. Subscription downloads are now in `PRIVACY.md` and the in-app policy. `data_collection_permissions` is unchanged: no user data is sent. The verbatim wording on the AMO page was only partly confirmed by the fetch.

## Tests (2026-12-01)

| Suite | Chrome 158 | Brave | Firefox 161 |
|---|---|---|---|
| `tests/*.selftest.js` (background, shield 47 checks, shield_custom 19, url_list, seo_crawler) | all pass (Node) | | |
| `e2e_stage3.mjs`: blocking, neutral redirect, CDN controls, scriptlet library (7), list scriptlets, generic/site/procedural hiding, modes, per-site and global off, custom rules, subscriptions | 25/25 | 25/25 | 26/26 |
| `e2e_stage2.mjs` regression: Focus, Simulator, priority probe | 18/18 | 18/18 | 18/18 |

All test traffic is served locally over HTTPS with a throwaway certificate, so real ad, tracker and CDN hostnames are exercised without the network.

## Limits and open points

- Edge is untested (admin policy here blocks unpacked extensions); Opera is not installed.
- **YouTube and other video ads:** not addressed beyond what the lists do (Stage 5). In particular the `google-ima3` surrogate redirect is not available (it would have to be written for Marquis).
- **`$popup` rules:** not applied. A Stage 5/24 item: host-level pop-up closing from `webNavigation`.
- **Custom cosmetic rules cost extra:** they force a runtime merge (about 0.2 s per worker start) because their exceptions must act on list rules. Caching the merged engine is the upgrade if that shows.
- **Per-site switch scope:** host plus subdomains only; exact-host choice comes in Stage 4.
- **Built-in list updates:** they arrive only with extension releases, because static DNR rulesets cannot change at runtime. Subscriptions update daily.
- **Licensing note:** for GPL lists, the generated `shield/scriptlets/<list>.js` (Marquis scriptlet code plus list data in one file) is marked GPL-3.0 as a whole in `THIRD_PARTY_NOTICES.md`. That covers the seven Marquis scriptlet functions inside those files, not the rest of Marquis.
