# Marquis Shield — Stage 6: Inspector and local statistics

Status: done 2026-12-02; committed in 4a3eb2e (2026-12-02). No UI yet (Stage 8 shows these); everything below is tested through storage and messages.

## What the browser lets an extension see (measured in Stage 1)

| | Chrome / Brave / Edge / Opera | Firefox |
|---|---|---|
| A request was blocked | `webRequest.onErrorOccurred` with `net::ERR_BLOCKED_BY_CLIENT` (any extension's block) | `NS_ERROR_ABORT`, which also covers other cancelled requests |
| Which rule blocked it | `getMatchedRules` (rule id + time, no URL), only with `declarativeNetRequestFeedback`, 20 calls per 10 min | `testMatchOutcome` per request, only with `declarativeNetRequestFeedback` |

## Design

- **Observation only.** `webRequest.onErrorOccurred` is used only to observe; Marquis never blocks through `webRequest`. Main-frame loads are not counted (Website Blocklist and Focus redirects are not Shield).
- **Attribution, three levels, always stored with the event (`basis`):**
  - `exact`: the browser named the rule. This needs the optional `declarativeNetRequestFeedback` permission, which Marquis asks for only when the user opens a detailed Inspector view (Stage 8). On Chrome, it is applied when the Inspector asks: `getMatchedRules` rule times are matched to the logged requests within 1 second. On Firefox, `testMatchOutcome` runs for each blocked request.
  - `likely`: a Shield list that is on blocks that host outright (`shield/hostindex.json`, built with the lists: 120,470 hosts).
  - `unattributed` (Chrome only): an extension blocked it, but no Shield list names the host. Either another extension did it, or a Shield rule matched the path rather than the host. These are counted as their own category.
  - Firefox: aborts that no Shield rule accounts for are not counted at all, because they may not be blocks.
- **Not counted:** Shield off, Allowlisted sites, and Website Blocklist frame blocks.
- **Inspector log:** per tab, in `storage.session.shieldInspect_<tabId>`, newest first, at most 200.
  - Fields: time, address, host, type, site, third-party flag, list, category, basis.
  - Cleared when the tab loads a new page or closes, and gone when the browser closes.
  - API: `{ action: 'shieldInspect', tabId }` (extension pages only) returns `{ events, exact }`.
- **Statistics** (`scripts/shield_stats.js`, `local.shieldStats`): daily counts for 90 days. Each day holds:
  - blocks by category (`unattributed` kept separate) and by attribution basis;
  - top 100 sites and blocked hosts;
  - per-list counts;
  - video guard outcomes (skipped, unsuccessful, hidden, not removable, detected), kept apart from blocks and never summed with them.

  Hostnames only, never addresses. `summary(days)` gives day / week / month totals and a per-day series; `reset()` clears everything. Writes are batched once a second.
- **Honesty:** one blocked request is not one advertisement (an ad can make several requests, or none). Totals are labelled as requests. "Video ads blocked" is not a separate number: video ad servers fall under their list's category (ads); the video guard's own outcomes are listed separately.

## Permissions

- Added `webRequest` (both browsers). It gives observation of request outcomes. Marquis already holds `<all_urls>`, so Chrome shows no new install warning for it (from docs; not checked on a store update).
- Added `optional_permissions: ["declarativeNetRequestFeedback"]` (both browsers). It is not granted at install, so there is no "Read your browsing history" warning, and existing users are not disabled on update.

## Tests (2026-12-02)

| Suite | Chrome 158 | Brave | Firefox 161 |
|---|---|---|---|
| `e2e_stage6.mjs`: blocked requests listed per tab with list, category, third-party flag; loaded requests not listed; exact off without permission; stats by category/site/host; no addresses stored; log reset on new page; Allowlisted site not counted; Blocklist frames not counted; video skipped reaches stats | 10/10 | 10/10 | 10/10 |
| `tests/shield.selftest.js` (+6 stats checks: format, categories vs unattributed, video outcomes, 90-day and top-100 trimming, day vs week summary, no URLs) | pass (Node) | | |
| Regression `e2e_stage2-5` | see report | | |

## Limits

- **Exact attribution is untested in a browser:** the test browsers cannot grant an optional permission without a click. The code paths are in place, but the matching by time on Chrome is an approximation within 1 second.
- **Likely attribution sees host-only rules.** Path rules (e.g. `||connect.facebook.net^*/fbevents.js`) show as `unattributed` on Chrome and are not counted on Firefox.
- **`unattributed` on Chrome** may include blocks by other installed extensions.
- **Cosmetic hiding is not counted as blocking.** Hidden elements are not observable as requests; there is no "elements hidden" counter yet.
- Edge untested (admin policy); Opera not installed.
