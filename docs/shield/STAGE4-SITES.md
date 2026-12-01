# Marquis Shield — Stage 4: website management

Status: done 2026-12-01; committed in 4a3eb2e (2026-12-02). No UI yet (the Site Management page is Stage 8). Everything below works through storage and is verified by tests.

## Two separate things

| | Shield Allowlist | Website Blocklist |
|---|---|---|
| Purpose | Turn Shield's protection **off** for a site (protection exception) | Stop the site from **opening at all** (access restriction) |
| Storage | `local.shieldConfig.sites[host]` with `off: true` | `local.siteBlocklist` (own key) |
| DNR owner / priority | `shieldSites`, 8,000,000 | `blocklist`, 14,500,000 (above Focus at 14,000,000) |
| With Shield off | No effect (Shield is off anyway) | Still blocks |
| Against each other | Never reopens a blocked site | Wins over any Allowlist entry |

A site that is both on the Blocklist and in a running Focus session shows the Blocklist page (higher band).

## Shield site entries (`shieldConfig` version 2)

`sites[host]` holds the following fields:

- `scope`: `'subdomains'` (default) or `'host'`.
- `off: true`: on the Allowlist.
- `until`: makes the entry temporary (ms timestamp).
- Profile settings:
  - `cosmetic: false`: no element hiding.
  - `scriptlets: false`: no scriptlets.
  - `level: 'aggressive'`: also the hiding rules of the Aggressive lists on that site.
  - `block3p: 'scripts' | 'all'`: block third-party scripts, or every third-party request, on that site.

Rules:

- **Allowlist scope:**
  - Subdomain scope: one `allowAllRequests` rule using `requestDomains`.
  - Exact host: an anchored RE2 regex (50 hosts per rule).
  - Content scripts use matching `excludeMatches` (`*://*.host/*` or `*://host/*`).
- **Allowlist beats profiles.** A site under an allowlisted entry is unprotected even if it has its own profile.
- **Profiles cover the host and its subdomains; the most specific entry wins.** A child entry is excluded from a parent's third-party rule, and the worker picks the most specific profile for hiding.
  - Not handled: a parent's `scriptlets: false` / `cosmetic: false` cannot be turned back on for one subdomain, because content-script exclusions cannot re-include. Documented limit.
- **Temporary entries:** a `shieldSiteExpiry` alarm at the next end time removes `off`/`until`. The entry's profile stays, and an entry with nothing left is deleted.
- **Version 1 entries** (`{ enabled: false }`) read as `{ scope: 'subdomains', off: true }`. The Stage 2 `setSite(host, enabled)` API still works.
- **API for the Stage 8 UI:**
  - `ShieldCore`: `parseSiteInput` (URL, `example.com` or `*.example.com`; international names in punycode), `allowSite(input, { scope, minutes })`, `unallowSite`, `setProfile`.
  - `SiteBlocklist`: `add(input, scope)`, `remove`, `match`.

## Website Blocklist

- **Rules:** page loads redirect to `site_blocked.html`, and frames from a blocked site are blocked. Subdomain scope uses `requestDomains`; exact host uses an anchored regex.
- **Blocked page** (`site_blocked.html`, themed with the Marquis design system): shows the blocked site and its scope, with **Go back** (or **Close tab** when there is no history) and **Unblock and open**.
  - The page never names a site itself. The worker records the address a tab tried to open (`webNavigation.onBeforeNavigate`, only for blocked sites) and answers only `site_blocked.html` running as the top frame of a tab.
  - Unblocking removes the entry, waits for the rule to be gone, then opens the original address.
  - The page does nothing inside a frame, because it is web-accessible.
- Focus Mode's own `blocked.html` is unchanged.

## Files

`scripts/shield.js` (site model), `scripts/site_blocklist.js` (new), `site_blocked.html` + `scripts/site_blocked.js` (new), `background.js` (sections MARQUIS SHIELD and WEBSITE BLOCKLIST), `scripts/dnr_registry.js` (Blocklist band 14,500,000), both manifests (blocked page web-accessible; Firefox background list), `tests/shield.selftest.js`, `tools/shield-poc/e2e_stage4.mjs`.

Also fixed here: content-script registration now updates scripts in place instead of unregistering and re-registering them. Before, a page that started loading during a settings change could miss hiding; the Stage 4 test caught it.

## Tests (2026-12-01)

| Suite | Chrome 158 | Brave | Firefox 161 |
|---|---|---|---|
| `tests/shield.selftest.js` (63 checks, incl. 17 for Stage 4: parsing, v1 entries, rule shapes, Allowlist vs profile, expiry, Blocklist bands, blocked-page message guards) | pass (Node) | | |
| `e2e_stage4.mjs`: Blocklist subdomain/exact/frames, with Shield off, over Allowlist and Focus, Unblock and open; Allowlist exact vs subdomains; temporary entry ending on a real alarm; third-party-scripts profile; most specific profile; Aggressive hiding per site | 17/17 | 17/17 | 17/17 |
| Regression `e2e_stage3.mjs` / `e2e_stage2.mjs` | 25/25, 18/18 | 25/25, 18/18 | 26/26, 18/18 |

## Limits

- No UI yet; search and management screens are Stage 8.
- Profiles cannot be limited to the exact host (they always include subdomains), and a parent's "no hiding" / "no scriptlets" cannot be undone for one subdomain.
- "Aggressive hiding" per site adds hiding rules only. Network rules of the Aggressive lists are global (static DNR rulesets cannot be scoped to one site).
- Edge untested (admin policy); Opera not installed.
