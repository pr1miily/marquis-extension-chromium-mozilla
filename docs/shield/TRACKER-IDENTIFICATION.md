# Marquis Shield — blocked tracker identification and activity

Status: done 2026-12-08, not committed. Builds on the Stage 6 Inspector (`STAGE6-INSPECTOR.md`); no second request
monitor was added.

## What changed

| Area | Change |
|---|---|
| `shield/trackers.json` (new, 241 KB, shipped) | Service name, AdGuard category and company per domain: 3,261 services, 5,126 domains. Built by `tools/shield/build_trackers.mjs` from AdGuard companiesdb (CC BY-SA 4.0). |
| `scripts/shield.js` | `ShieldCore.serviceOf(db, host)`, `ShieldCore.purposeOf(service)`, `ShieldCore.PURPOSES` and `ShieldCore.listLabel(category)` (labels). Pure functions. (`kindOf`/`KINDS` until 2026-12-09, see below.) |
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
2. `purposeOf` (since 2026-12-09) gives the purpose from the service's category only. The list that blocked the host
   is a separate fact, shown as the list (Ad filters, Privacy filters, ...), never turned into a purpose. See
   "Purpose and list are separate" below.
3. Hosts the data does not know show the hostname as the name and "Unknown service", whatever list blocked them. No
   identity or purpose is guessed, and an unknown host is not called a tracker.

## What cannot be identified reliably

- Hosts missing from the AdGuard data, including first-party subdomains used for tracking (CNAME cloaking) and
  random subdomains on shared CDNs or cloud hosting.
- First-party tracking: a blocked host on the page's own site (same registrable domain) is marked "part of this site"
  in the popup, the Inspector and the site report. That is a confirmed fact about the address, not a finding that it
  tracks. Such a host can be an alias (CNAME) for a tracker's servers; Marquis does not resolve names, so it cannot
  confirm or name the service behind it and leaves it "Unknown service". Resolving it would need the Firefox-only
  `dns` permission (Chrome has no such API); it is not requested.
- Fingerprinting: AdGuard records almost none; Marquis adds only documented fingerprinting services (Fingerprint) in
  `tools/shield/tracker_overrides.json`. Fingerprinting done by a site's own scripts is not visible as a host.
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

## Purpose and list are separate (2026-12-09)

What a blocked host is for and why it was blocked are two different facts. They used to be mixed: `kindOf` fell back
to the list (an ad list made "Advertising", a privacy list made "Tracking"), so an error monitor on a privacy list
read as tracking and an unknown host on an ad list read as advertising. Now:

| Field | Comes from | Shown as |
| --- | --- | --- |
| Service, company | `shield/trackers.json` (`serviceOf`) | name and company, or the hostname with "Unknown service" |
| Purpose | the service's category only (`purposeOf`) | Advertising, Analytics, Diagnostics, Customer interaction, Social media, Fingerprinting, Cross-site tracking, Security, Consent, Media delivery, Infrastructure, Site function, Comments, Email, Other, Unknown service |
| List | the Shield list that matched (`listLabel`) | Ad filters, Privacy filters, Malware filters, Cookie notice filters, Annoyance filters, Regional ad filters, Video ad filters, Compatibility filters, Your filters |
| Result | the browser | Blocked (Chrome), Stopped (Firefox) |
| Confidence | the attribution | exact (`getMatchedRules`) or likely |

Rules:

- Category to purpose (`SERVICE_PURPOSES` in `scripts/shield.js`): advertising and pornvertising are Advertising;
  site_analytics and mobile_analytics are Analytics; telemetry and diagnostics are Diagnostics; cdn and hosting are
  Infrastructure; audio_video_player is Media delivery; essential is Site function. AdGuard's `misc`, `extensions`
  and `unknown` become Other: the service is known, its purpose is not.
- Analytics, diagnostics, security, infrastructure and consent are never shown as advertising, even when an ad list
  blocks them. `tests/shield.selftest.js` checks this against the shipped data.
- A host with no service is "Unknown service" in every view (popup row, Inspector, grouping), with the list next to
  it ("Unknown service · Privacy filters"), and "part of this site" when the host is on the page's own site.
- The popup groups domains by purpose. Row tooltips add "Blocked by: <list>". The Inspector has a Purpose column
  and names the list in its hints.

### Corrections on top of AdGuard

`tools/shield/tracker_overrides.json` holds Marquis' purpose corrections. `build_trackers.mjs` merges them by longest
domain suffix, validates each category and domain, removes services left unused and renumbers. The first rebuild
corrected 47 domains (3,279 services, 5,147 domains). Only well-documented services belong there:

- diagnostics: Sentry, New Relic, Bugsnag, Datadog RUM, Raygun, Rollbar, TrackJS, SpeedCurve;
- security: reCAPTCHA, hCaptcha, Cloudflare Turnstile, Arkose Labs, DataDome, HUMAN Security, ThreatMetrix, iovation;
- fingerprinting: Fingerprint;
- cross_site: LiveRamp, ID5, Unified ID 2.0, Lotame, Oracle BlueKai, Adobe Audience Manager, Tapad, Neustar
  AdAdvisor, Zeotap;
- consent: OneTrust, Cookiebot, TrustArc, Usercentrics, Didomi, Sourcepoint, the IAB consent framework.

To change the data, edit the overrides file and run `npm run trackers:offline` in `tools/shield`, then
`node tools/build.js`. The engine needs no change: a new category needs only an entry in `SERVICE_PURPOSES`.

### Live check on real sites

`tools/shield-poc/live_shield.mjs <browser>` opens 20 public sites (search, social, shopping, news, video, SaaS,
developer, education, government, banking and independent sites) with the real network and records, per site: page
usable, robot check, blocked requests against the toolbar badge, domains, identified, unknown (all must read
"Unknown service") and hosts whose service is analytics, diagnostics, security or infrastructure but read as
advertising. Results go to `live_shield_<browser>.json` (not committed: they name the hosts of live pages). The
results of the 2026-12-09 run were in `docs/TEST-RESULTS-2026-12-09.md` (replaced by `docs/TEST-RESULTS-2026-12-10.md` for release 4.0.41928).
