# Marquis Shield — blocked tracker identification and activity

Status: done 2026-12-08, not committed. Builds on the Stage 6 Inspector (`STAGE6-INSPECTOR.md`); no second request
monitor was added.

## What changed

| Area | Change |
|---|---|
| `shield/trackers.json` (new, 241 KB, shipped) | Service name, AdGuard category and company per domain: 3,261 services, 5,126 domains. Built by `tools/shield/build_trackers.mjs` from AdGuard companiesdb (CC BY-SA 4.0). |
| `scripts/shield.js` | `ShieldCore.serviceOf(db, host)`, `ShieldCore.kindOf(service, listCategory)`, `ShieldCore.KINDS` (labels). Pure functions. |
| `background.js` | Events get `result` (`blocked` on Chrome, `stopped` on Firefox). New per-host tally `storage.session shieldHosts_<tabId>`, written with the log and cleared with it. `shieldInspect` also returns `total`, `other`, `cap`, `more` and `domains`. The flush timer now also runs for private-window tabs, so their counts update live (they still get no statistics). |
| `scripts/shield_popup.js`, `styles/main.css` | Counter = Shield-attributed requests (same as the badge, never capped). Tiles: domains, identified. Domains grouped into one closed section per category (header: category, domains, requests; most requests first; unknown categories under Other); inside, every domain with name or host, host or "Unknown service" and count. Each row opens the Inspector on that host. No separate Inspector link since 2026-12-09 (the Inspector is reached from a row or from Open Marquis Shield). |
| `scripts/shield_page.js` | Inspector accepts `?host=`. Summary gives requests, domains and identified, plus requests not traced to Shield, and says when the 200-entry address log is full. Rows show the service and company, the page that made the request, the list, and the result with the attribution. "Group by domain" uses the uncapped tally. |
| `THIRD_PARTY_NOTICES.md`, `PRIVACY.md`, `Marquis.html` privacy text | Attribution and how to update the data. Disclosure that the per-host count lives in session storage and the lookup is local. |

## Requests, domains, identified

- **Requests blocked**: every blocked request that a Shield list or rule accounts for (`basis` exact or likely). This is the
  toolbar badge count, kept in `shieldCount_<tabId>` with no limit.
- **Domains**: distinct hostnames among those requests (`shieldHosts_<tabId>`). Twenty requests to three hosts are 20
  requests and 3 domains. The tally keeps at most 1,000 hosts per page; requests from further hosts count in `more`,
  and the UI then shows "1,000+".
- **Identified**: domains that `serviceOf` matched to a service in the bundled data.
- **Not traced to Shield** (`other`): Chrome reported "blocked by an extension" but no Shield list names the host
  (another extension, or a Shield rule that matches a path). Shown separately and never added to the total.
- The 200-entry limit applies only to the per-request log (addresses and details). The Inspector says so when it is full.

## How identity and category are decided

1. `serviceOf` looks up the host, then each parent domain, in `shield/trackers.json`. The first match wins.
   A parent match whose AdGuard category is `cdn` or `hosting` is ignored, because it names the infrastructure
   (`cloudfront.net`, `amazonaws.com`), not whoever runs the subdomain. Exact host matches are kept.
2. `kindOf`: the service's category wins when it is meaningful (advertising, site_analytics, social_media, cdn, ...).
   Otherwise the category comes from the purpose of the list that blocked the host: an ad list gives Advertising, a
   privacy list gives Tracking, a malware list gives Malware. Annoyance and cookie lists get their own labels;
   everything else is Other.
3. A host on an ad list is never called a tracker: only privacy lists produce "Tracking".
4. Hosts the data does not know show the hostname as the name and "Unknown service". No identity is guessed.

## What cannot be identified reliably

- Hosts missing from the AdGuard data, including first-party subdomains used for tracking (CNAME cloaking) and
  random subdomains on shared CDNs or cloud hosting.
- Fingerprinting: none of the bundled sources records it, so Shield shows no "Fingerprinting" category.
- On Firefox a likely block is an aborted request (`NS_ERROR_ABORT`) on a host that an enabled Shield list blocks;
  Firefox does not say who stopped it. It is labelled "Stopped", not "Blocked".
- Exact attribution upgrades from `getMatchedRules` (optional permission, Chrome) change the event rows only; the
  per-host tally keeps the attribution it was recorded with.
- Elements hidden on the page are not requests and are not counted.

## Data and privacy

- Source: AdGuard companiesdb (`dist/trackers.json`, `dist/companies.json`), CC BY-SA 4.0. AdGuard notes that the
  data was originally derived from WhoTracks.me. Ghostery TrackerDB, DuckDuckGo Tracker Radar and Disconnect were
  ruled out: their licenses do not allow commercial use.
- Update: `cd tools/shield && npm run trackers` (or `trackers:offline`), then `node tools/build.js`.
- Lookups run in the worker against the shipped file. No network request is made to identify a domain, and nothing is
  sent anywhere. No new permission.

## Tests

- `tests/shield.selftest.js` (Node, real worker): 14 new checks. They cover:
  - same host = several requests, one domain;
  - different hosts raise the domain count;
  - grouping and sort order;
  - known services and categories;
  - unknown hosts kept, with no invented service (CDN parent not used);
  - ad lists give Advertising, not Tracking;
  - unattributed requests kept apart;
  - Chrome "blocked" and Firefox "stopped";
  - total = badge;
  - live update through the flush timer;
  - the 200 log limit versus the uncapped totals;
  - the 1,000-host limit;
  - a new page clears everything.
- `tools/shield-poc/e2e_stage6.mjs`: totals and rows, services from the real data, result labels, and the Inspector
  page opened on one host.
- `tools/shield-poc/popup_real.mjs`: two requests to one host shown as two requests and one domain, names and
  categories, live update while the popup is open, and a row opening the filtered Inspector.

### Results (run 2026-12-08, after `node tools/build.js`)

| Suite | Chrome | Firefox | Brave |
| --- | --- | --- | --- |
| `tests/shield.selftest.js` (Node) | 139/139 | | |
| `e2e_stage6` (Inspector, totals, domain rows) | 14/14 | 14/14 | 14/14 |
| `popup_real` (popup counts, domain list, live update) | 23/23 | 23/23 | 23/23 |
| `e2e_stage3` / `e2e_stage4` / `e2e_stage5` | 25 / 18 / 16 | 26 / 18 / 16 | 25 / 18 / 16 (all passed) |
| `e2e_stage7` / `e2e_stage8` | 15 / 7 | 15 / 7 | 15 / 7 (all passed) |
| `e2e_shield2` / `e2e_hardening` / `e2e_video` | 28 / 15 / 36 | 27 / 10 / 36 | 28 / 15 / 36 (all passed) |
| `e2e_stage2` (Focus Mode alongside Shield) | 18/18 | 18/18 (17/18 on the first run, see below) | 18/18 |

The Node self-tests for background, shield_custom, shield_content, url_list, download_core and scriptlets also pass.
Firefox `e2e_stage2` failed one check on its first run and passed all 18 when run again; the name of the failed
check was not kept, so that one flaky check is not identified. Screenshots of the popup, the filtered Inspector and
the grouped Inspector in all nine themes are in `tools/shield-poc/shots/trackers/` (git-ignored; made with
`node profiles/trackers_shots.mjs`).

## Popup refinements (2026-12-09)

Changes to the popup's layout only. The worker, DNR rules, counting, identification and categories were not changed.

- **"Open the Inspector" removed** from the blocked-on-this-page section. The Inspector page is unchanged. It opens
  from any domain row (filtered to that host) and from Advanced Options > Open Marquis Shield.
- **The count** is as wide as the state tile above it, with the number centred and tabular digits. It needs no
  per-digit rules:
  - 1 or 2 digits sit exactly under the tile.
  - Longer counts widen the box, and the number stays centred in it.
- **Pills** (`.shd-tag`, used in the popup and on the Shield page) are flex boxes with line-height 1 and equal padding,
  so labels of any length sit in the middle of their shape. The category pill on each domain row is gone: the section
  header names the category.
- **Domains by category.** Each category is a closed section (`<details class="shd-cat">`). The header shows the
  category, its domains and its requests ("Tracking · 4 domains · 27 requests"), followed by a chevron.
  - Sections are ordered by requests. Inside a section, domains keep the worker's order, most requests first.
  - A domain with no known category goes under Other. Empty categories are not shown.
  - All sections start closed. A section the user opens stays open while new blocks refresh the list.
  - A long section scrolls inside itself, up to 15rem.
  - Rows show the name (or host), the host (or "Unknown service") and the count. Row counts line up with the
    header's count.
  - The chevron turns without animation. Hover changes only the background.

### Checks

| Check | Chrome | Firefox | Brave |
| --- | --- | --- | --- |
| `popup_real` (now 25 checks) | 25/25 | 25/25 | 25/25 |
| `e2e_stage6` (Inspector page) / `e2e_stage8` | 14/14, 7/7 | 14/14, 7/7 | 14/14, 7/7 |
| `tests/shield.selftest.js`, `shield_content`, `shield_custom` (Node) | all pass | | |

`popup_real` changes:
- It reads each domain's category from its section.
- It checks that the Inspector link is gone.
- New checks: one closed section per category; header counts that match the rows; sections in request order; an opened
  section that stays open, with its count updated, while new blocks arrive.
- It clicks a domain after opening its section; the domain still opens the filtered Inspector.

`tools/shield-poc/shield_popup_shots.mjs` shoots and measures the popup in all nine themes. Its cases:
- counts of 7, 69, 473 and 17,501;
- sections closed and open;
- one category with 24 domains;
- nothing blocked;
- real blocks from a test page.

Every case except the real one answers the popup's `shieldInspect` question with set numbers in that test page only.
In all 81 shots:
- the number is centred in its box, and 1–2 digits are centred under the tile;
- pill text is centred to 0.1 px;
- nothing is clipped, there is no horizontal overflow, no Inspector link and no stray text.

Shots are in `tools/shield-poc/shots/shield_popup/` (git-ignored). The other Shield suites (`e2e_stage2`–`5`, `7`,
`e2e_shield2`, `e2e_hardening`, `e2e_video`) were not re-run: they do not open the popup, and no code they use changed.
