# Marquis Shield — Stage 1: audit, engine selection, proof of concept

Status: Stage 1 complete, 2026-12-01. No extension code changed. Decisions in section 7 were accepted as recommended on 2026-12-01: D1 Marquis-authored scriptlets, D2 ship GPL-only lists as separate data files with their licenses, D3 exclude Peter Lowe, D4 cap Aggressive on Firefox; npm build tools and the vendored engine approved.
All numbers below were measured by `tools/shield-poc` (see "Reproduce" at the end) unless marked "from docs".

## 1. Existing architecture that Shield must not disturb

| Area | Where | What matters for Shield |
|---|---|---|
| Chromium manifest | `manifest.json` | MV3, classic service worker `background.js` (importScripts), `declarativeNetRequest` already granted, `<all_urls>` host access, no static rulesets yet, one content script (`scripts/dock_loader.js`). |
| Firefox manifest | `platform/firefox/manifest.json` | Event page; `background.scripts` must list every file `background.js` imports (`tools/build.js` enforces it). gecko id `@marquis-of-meowan`, min 140. |
| Build | `tools/build.js` | Zero-dependency packager. Ships root `*.html/*.js` + `scripts/ styles/ img/`. `tools/` and `docs/` are never shipped. |
| Focus Mode DNR | `background.js:616-660` | Dynamic rules 7000-7999, **priority 1**, `redirect` main_frame to `/blocked.html`. `syncFocusNow` removes only its own id range (ownership already correct). This is the only "Site Blocker" today (`focusBlockedSites`). |
| Simulator DNR | `scripts/simulator.js:738-756` | **Session** rule whose id is the tab id, priority 1, `modifyHeaders` removing X-Frame-Options/CSP for sub_frames of that tab. |
| Notifications | `background.js` `notify()` + `scripts/notify_sources.js` | Shield events can use a new source key. |
| Privacy | `PRIVACY.md` + `Marquis.html #privacyModal` | Must be updated together when filter-list downloads are added. |

### Conflicts found (measured in Chrome 158, Brave on Chromium 158, Firefox 161)

1. **Focus can be silently disabled by any Shield allow rule.** DNR compares priority across all of an extension's rules; at equal or higher priority, `allow` beats `redirect`. With Focus's redirect at priority 1 and a Shield `allowAllRequests` at priority 2, the Focus-blocked site loaded in all three browsers. The list converter emits priorities from 1 to 1,001,302, and uBO "unbreak" alone has 1,163 allow rules. (Correction from Stage 2: the 2,000,000,000 Focus priority tried here only won by accident. Chromium compares priorities correctly only up to 16,777,215; see [STAGE2-RULE-REGISTRY.md](STAGE2-RULE-REGISTRY.md).)
2. **Simulator header removal can be cancelled by list allow rules** (from DNR docs, not tested): `modifyHeaders` applies only when no higher-priority allow rule matches.
3. **Session rule ids collide.** The Simulator uses the tab id as its rule id, and Chrome tab ids are large (2,002,980,640 seen in the test). Any Shield session-rule id range can collide with it.

### Fix: one rule registry, priority bands, id ranges

Implemented in Stage 2. The final bands are in [STAGE2-RULE-REGISTRY.md](STAGE2-RULE-REGISTRY.md): the first proposal (bands near 2,000,000,000) failed in Chrome and Brave.

## 2. Engines compared

| | Ghostery adblocker 2.20.3 | AdGuard tsurlfilter 6.1.0 / tswebextension 7.0.1 / dnr-converter 2.1.1 | uBlock Origin / uBO Lite | eyeo webext-ad-filtering-solution 5.0.0 | Brave adblock-rs 0.13.6 |
|---|---|---|---|---|---|
| License | **MPL-2.0** (file-level copyleft) | **GPL-3.0-only** | GPL-3.0 | GPL-3.0 | MPL-2.0 |
| Last npm release | 2026-10-28 | 2026-11-13 / 11-17 | n/a (extension, not a library) | 2026-11-13 | 2026-11-17 |
| What it is | JS engine: network matching, cosmetic filtering (generic, specific, extended selectors), scriptlet injection, serialization | Complete MV3 stack: DNR converter, cosmetics, ExtendedCss, scriptlets | Complete extensions; uBOL's DNR rulesets come from GPL build tools | Complete MV3 stack | Native Rust (Node addon); no WebExtension build |
| DNR conversion | None | Yes (best measured: see section 3) | Build tools only | Yes (`abp2dnr`, GPL) | No |
| Scriptlets | Needs a `resources.json`; the maintained one is uBO's (GPL-3.0) | `@adguard/scriptlets` (GPL-3.0) | GPL-3.0 | GPL-3.0 | n/a |
| Bundle (measured) | 269 KB minified IIFE (esbuild, includes tldts) | not measured (rejected on license for runtime) | n/a | n/a | n/a |
| Fit for Marquis (no license today, paid) | **Runtime engine** | **Build-time converter only** (never shipped) | Reference only | Rejected (GPL, telemetry deps such as @sentry/browser) | Rejected (no browser build) |

`@ghostery/urlfilter2dnr` (Ghostery's own converter) is GPL-3.0 and wraps the AdGuard and eyeo converters, so it adds nothing over using the AdGuard converter directly.

### Selected architecture

- **Network blocking: native DNR static rulesets in every browser.** Built at build time from the lists by `@adguard/dnr-converter` (a GPL build tool, devDependency only, never shipped), then a Marquis fold step merges plain `||host^` rules into `requestDomains` rules. The shipped output is converted list data under each list's own license. No per-request JavaScript.
- **Cosmetics and "explain this block": Ghostery engine (MPL-2.0)** bundled as one file in the background (269 KB). A cosmetic-only engine (1.38 MB serialized) is enough, because DNR does the network matching. The engine works as a view over its buffer, so memory is roughly the serialized size.
- **Custom rules at runtime:** Ghostery parses the filter, and a small Marquis mapping turns the parsed network filter into a DNR dynamic rule. This is mapping, not a new parser. Filters it cannot express are reported as unsupported, never silently dropped.
- **Scriptlets:** see decision D1. Timing was proven (section 4).
- **Firefox:** same DNR path. Its 30,000-rule hard cap needs decision D4.

## 3. Lists: size, fit, license

Conversion results (DNR rules after folding; "errors" are filters the converter cannot express):

| List | Filters | DNR rules | Errors | License |
|---|---:|---:|---:|---|
| EasyList | 79,301 | 3,791 | 2,785 (2,765 are `$popup`) | GPL-3.0+ **or** CC BY-SA 3.0+ (dual) |
| EasyPrivacy | 56,913 | 9,347 | 8 | dual, as above |
| uBO filters | 5,994 | 1,050 | 160 | GPL-3.0 |
| uBO privacy | 1,802 | 1,046 | 321 | GPL-3.0 |
| uBO badware | 4,889 | 1,213 | 225 | GPL-3.0 |
| uBO unbreak | 2,573 | 1,489 | 168 | GPL-3.0 |
| uBO quick fixes + resource abuse | 450 | 90 | 45 | GPL-3.0 |
| AdGuard Base (without EasyList) | 57,197 | 9,357 | 349 | GPL-3.0 |
| AdGuard Tracking Protection | 502,372 | 374,974 | 43 | GPL-3.0 (too large for any budget) |
| AdGuard Annoyances | 60,631 | 5,779 | 17 | GPL-3.0 |
| AdGuard Cookie Notices | 20,917 | 2,710 | 4 | GPL-3.0 |
| EasyList Cookie | 25,433 | 1,796 | 1 | CC BY 3.0 (header) |
| Fanboy Annoyance | 54,319 | 3,218 | 2 | CC BY 3.0 (header) |
| Fanboy Social | 13,940 | 597 | 0 | dual (EasyList) |
| EasyList Germany (regional sample) | 6,051 | 1,843 | 83 | dual (EasyList) |
| URLhaus (malware-filter) | 116,144 | 114,235 | 0 | CC0 + MIT (too large: full URLs do not fold) |
| Peter Lowe | 3,570 | 1 | 0 | **No license stated.** The site says "feel free to combine this list with yours". |

- Peter Lowe adds 2,445 hosts (68%) that EasyList and EasyPrivacy do not already cover with a `||host^` rule.
- **Standard** (EasyList + EasyPrivacy + uBO filters/privacy/badware/unbreak/quick-fixes/resource-abuse) is about **18,000 DNR rules**. That fits the 30,000-rule guarantee in every browser.
- **Aggressive** adds AdGuard Base, Fanboy Annoyance and EasyList Cookie. That is about 32,400 rules, so the add-ons must be budgeted per browser (decision D4).
- `$popup` (2,765 EasyList filters) is not expressible in DNR, and Ghostery does not parse it. Stage 3 plan: extract `||host^$popup` hosts at build time and close matching pop-ups on `webNavigation.onCreatedNavigationTarget`. Only that subset will be supported, and it will be documented.

### Scriptlet usage (Standard lists, 3,330 uses)

`aopr` 638, `set` 568, `acs` 358, `aeld` 209, `nostif` 205, `aopw` 185, `nowoif` 181, `href-sanitizer` 71, `no-xhr-if` 69, `no-fetch-if` 67. The top 7 cover 70% of uses.

## 4. Proof of concept: real browsers

The test extension loads the converted Standard rulesets, the Ghostery cosmetic engine, Focus-style rules and two scriptlet paths. The harness serves every hostname from one local server (browser DNS forced to 127.0.0.1).

| Measured | Chrome 158 | Brave (Chromium 158) | Firefox 161 |
|---|---|---|---|
| 8 ad, tracker, video-ad SDK (IMA) and miner requests | 8/8 blocked | 8/8 blocked | 8/8 blocked |
| First-party control | allowed | allowed | allowed |
| CDN controls (jsDelivr, cdnjs, unpkg) | inconclusive: the browser upgraded to HTTPS (HSTS), which the harness cannot serve | same | same |
| Same 10 URLs through the engine in Node (CDN controls included) | 10/10 as expected | | |
| Site-specific cosmetic (`news.test##…`) | hidden | hidden | hidden |
| Generic cosmetic (`##.ad-banner-300x250`, found from the DOM class list) | hidden | hidden | hidden |
| False-positive control (`.advantage-card`) | visible | visible | visible |
| Scriptlet as a MAIN-world content script registered at `document_start` | ran **before** the inline page script | before | before |
| Scriptlet injected from `webNavigation.onCommitted` (`executeScript`, MAIN) | ran **after** the inline script | after | after |
| Focus p1 vs Shield allow p2 | **Focus bypassed** | bypassed | bypassed |
| Focus at 2,000,000,000 vs list maximum 1,001,302 | Focus wins (by accident, see Stage 2) | wins (same) | wins |
| Enable 3 rulesets (about 18k rules) | 31-35 ms | 39 ms | 423-460 ms |
| Engine deserialize in the worker | 40-49 ms | | 33 ms |
| Cosmetic lookup / insertCSS per frame | 0.4-4.6 / 2.6-23 ms | 0.4 / 23 ms | 0-10 / 16-112 ms |
| Enable more than 30k static rules | OK (shared pool) | OK | **fails**: "exceeds GUARANTEED_MINIMUM_STATIC_RULES" |

### DNR limits and feedback APIs (read from the browsers)

| | Chrome 158 / Brave | Firefox 161 |
|---|---|---|
| Static rules | 30,000 guaranteed + shared pool (330,000 available on a clean profile) | **30,000 hard cap** |
| Enabled / total static rulesets | 50 / 100 | **20** / 100 |
| Dynamic rules | 30,000 (5,000 unsafe) | **5,000** |
| Session rules | 5,000 | 5,000 |
| Regex rules | 1,000 | 1,000 |
| `getMatchedRules` | yes, 20 calls per 10 min; returns rule id, ruleset and time, **no URL** | **absent** |
| `onRuleMatchedDebug` | works in unpacked builds (docs: unpacked only) | absent |
| `testMatchOutcome` | present in the unpacked test (docs: unpacked only) | present |
| `webRequest.onErrorOccurred` for a blocked request | `net::ERR_BLOCKED_BY_CLIENT` (any extension) | `NS_ERROR_ABORT` (also used for other aborts) |
| Badge count via `setExtensionActionOptions` | yes | no |

**Inspector and Statistics design that follows from this:**
- Every browser: blocked URLs come from `webRequest.onErrorOccurred` (observation only, no blocking).
- Chrome and Brave: `getMatchedRules` attributes each block to the exact Shield rule.
- Firefox: `testMatchOutcome` confirms each `NS_ERROR_ABORT` was a Shield rule before it is counted.
- A build-time source map turns a rule id back into its list and filter text.
- When attribution is missing, the UI says "blocked by an extension" and does not claim Shield did it.

**Not tested:** Edge, because this machine's administrator policy blocks unpacked extensions ("Loading of unpacked extensions is disabled by the administrator"). Opera is not installed. `chrome.userScripts` was not tested.

## 5. Permissions (proposed)

- `webRequest` (observation only): needed for the Inspector and Statistics. Marquis already holds `<all_urls>`.
- `declarativeNetRequestFeedback` as an **optional** permission (Chrome, Brave, Edge, Opera), requested when the user opens the Inspector. As a required permission, it adds a "Read your browsing history" warning that would disable Marquis for every existing user until they re-approve.
- Firefox: `webRequestBlocking` only if D4 picks the overflow adapter.
- No change to `data_collection_permissions`: nothing leaves the browser except optional list downloads from the list hosts.

## 6. Store policies

Not yet verified against current policy text. This is the entry check for Stage 3 (filter updates). The working assumption is that list text and DNR JSON are data, not remotely hosted code. Static rulesets change only with an extension release, and runtime updates are limited to cosmetic data and dynamic rules.

## 7. Decisions needed before Stage 2

- **D1 Scriptlets (code license).**
  - (a) Marquis-authored scriptlets under Marquis' own terms. Start with the top 10 by use (about 80% of uses), and report list rules that need any other scriptlet as unsupported.
  - (b) Bundle uBO or AdGuard scriptlets (GPL-3.0). Shipping GPL code inside Marquis makes the combined extension subject to GPL-3.0: full source must be offered to every user under GPL, and anyone may redistribute it or remove the license check.
  - **Recommended: (a).**
- **D2 GPL-only lists as bundled data** (uBO, AdGuard).
  - (a) Ship them as separate ruleset files with their license and source references. This is common practice and is generally treated as aggregation of data, not linking.
  - (b) Bundle only EasyList-family (CC BY-SA / CC BY) and CC0 lists, and offer uBO/AdGuard lists as user-added subscriptions.
  - uBO unbreak (1,163 allow rules) and badware are the main quality loss under (b).
  - Not legal advice: if revenue depends on Marquis, have counsel confirm.
- **D3 Peter Lowe's list.** It has no explicit license. Exclude it, or ask the author for permission (2,445 unique hosts).
- **D4 Firefox above 30,000 rules.**
  - (a) Cap Aggressive on Firefox and say so in the UI.
  - (b) A Firefox-only adapter that runs the Ghostery engine through `webRequestBlocking` for the lists that do not fit (still allowed in Firefox MV3; new permission).
- **Also needs approval:** adding npm devDependencies under `tools/` (build time only) and one vendored runtime file, `scripts/shield/engine.js` (Ghostery, MPL-2.0, notice in `THIRD_PARTY_NOTICES.md`).

## Reproduce (tools/shield-poc)

Node 22+, run from `tools/shield-poc`:

```
npm install
npm run lists        # download the lists (data only)
npm run bench        # Ghostery parse/support per list
npm run convert      # DNR conversion + host folding
npm run ext          # build the test extension in ./ext
node run.mjs chrome  # also: firefox, brave, edge
npm run mem          # engine size with and without network filters
```

`run.mjs` launches the installed browser headless with a throwaway profile under `./profiles`, installs `./ext`, and writes `result_<browser>.json`.
