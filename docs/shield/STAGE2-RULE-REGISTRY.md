# Marquis Shield — Stage 2: shared protection architecture

Status: done 2026-12-01; committed in 4a3eb2e (2026-12-02). No user-visible UI yet (that is Stage 8). No filter lists yet (Stage 3).

## What changed

| File | Change |
|---|---|
| `scripts/dnr_registry.js` (new) | `MarquisDnr`: the only writer of dynamic and session DNR rules. Owners, id ranges, priority bands, per-browser limits, one update queue. |
| `scripts/shield.js` (new) | `ShieldCore`: `shieldConfig` schema, `normalize`, `hostOf`, `rulesetsFor` (fits rulesets into the browser's room), `siteRules`, `load` / `update` / `setSite`. |
| `background.js` | Focus writes through `MarquisDnr.replace('focus', …)`. New sections "DEVICE SIMULATOR FRAMING" and "MARQUIS SHIELD". |
| `scripts/simulator.js` | Asks the worker for the framing rule (`simulatorFraming` message) instead of writing a session rule itself. |
| `platform/firefox/manifest.json` | `background.scripts` gains `scripts/dnr_registry.js` and `scripts/shield.js`. |
| `tests/shield.selftest.js` (new) | 43 checks: registry, settings, Focus + Shield in the worker, Simulator. |
| `tests/background.selftest.js` | Its `importScripts` stub also loads the two new files. |
| `tools/shield-poc/e2e_stage2.mjs` (new) | Real-browser check of the built extension (18 checks). |

## Owners, id ranges, priority bands

**Chromium limit (measured):** Chrome 158 and Brave compare priorities correctly only up to **16,777,215 (2^24 − 1)**. A redirect at 16,777,216 lost to an allow at 16,777,215, while 16,777,215 beat 16,777,214. The first proposal (bands near 2,000,000,000) failed in Chrome for this reason: Focus at 2,000,000,000 lost to a Shield exception at 1,500,000,000, and the Simulator's header rule lost too. Firefox 161 compares large priorities correctly. All bands now end below 16,000,000.

| Owner | Store | Ids | Priority band | Notes |
|---|---|---|---|---|
| `focus` | dynamic | 7,000-7,999 | 14,000,000 | Same id range as before. |
| `blocklist` | dynamic | 8,000-8,999 | 14,500,000 | Website Blocklist (Stage 4 raised it above Focus, so a site in both shows the Blocklist page). |
| `simulator` | session | 1,000,000-1,000,009 | 12,000,000 | One rule covering all simulator tabs (`tabIds`). |
| `shieldSites` | dynamic | 10,000-14,999 | 8,000,000 | Per-site off now; allowlist later. |
| `shieldTemp` | session | 20,000-24,999 | 8,000,000 | Repair / temporary exceptions (Stage 7). |
| `shieldCustom` | dynamic | 100,000-129,999 | 4,000,000 | User filters (Stage 3). |
| Shield static rulesets | static | ids `shield_*` | 1-1,999,999 | Filter lists; the Stage 3 build must reject anything higher. |

- A rule's own priority (1-2,000,000) is added to its band, so `$important` and exception order inside an owner survive.
- `replace(owner, rules)` removes that owner's ids and adds the new rules in one `updateDynamicRules` / `updateSessionRules` call. The browser applies that call atomically.
- Shield's dynamic owners share `MAX_NUMBER_OF_DYNAMIC_RULES − 2,000`. The 2,000 are the Focus and Blocklist ranges, so Shield can never take the room Focus needs. That is 28,000 rules in Chrome and Brave, and 3,000 in Firefox.

## Shield settings and controls

`chrome.storage.local.shieldConfig`:

```
{ version: 1, enabled: true, mode: 'standard' | 'aggressive' | 'custom',
  custom: { rulesets: ['shield_…'] }, sites: { 'host.example': { enabled: false } } }
```

- **Global off:** Shield's rulesets and exception rules are lifted. Settings are kept. Focus and the Simulator are untouched.
- **Per-site off:** one `allowAllRequests` rule (whole frame tree) for every switched-off host. It covers that host and its subdomains (`requestDomains` semantics); choosing exact-host scope comes with the Allowlist in Stage 4. It sits below Focus and the Blocklist, so it never reopens a blocked site.
- **Modes:** `rulesetsFor` picks the rulesets for the mode in catalog order, as long as they fit `getAvailableStaticRuleCount()` and the enabled-ruleset limit. What does not fit is reported in `storage.session.shieldStatus.skippedRulesets`: Aggressive is capped on Firefox (decision D4). The catalog (`ShieldCore.RULESETS`) is empty until Stage 3.
- **Apply path:** pages write settings with `ShieldCore.update` / `ShieldCore.setSite`. The worker re-applies on every `shieldConfig` change, at startup and on install/update, and writes `shieldStatus` = `{ appliedAt, enabledRulesets, skippedRulesets, siteRules, error? }`.
- **Simulator:** the message is `{ action: 'simulatorFraming', on }` → `{ ok }`. The worker accepts it only from `simulator.html`, top frame, in a tab. It drops a tab on close, on navigating away, and on `pagehide`.

## Test results (2026-12-01)

| Check | Chrome 158 | Brave (Chromium 158) | Firefox 161 |
|---|---|---|---|
| Node self-tests (`tests/*.selftest.js`, background + shield + url_list + seo_crawler) | all pass | | |
| e2e: Focus blocks a site that also has a Shield exception | pass | pass | pass |
| e2e: Shield off removes only Shield rules, Focus still blocks, settings kept | pass | pass | pass |
| e2e: Focus end removes only Focus rules, site opens | pass | pass | pass |
| e2e: Simulator frames an `X-Frame-Options: DENY` page, with and without a Shield exception on it | pass | pass | pass |
| e2e: closing the simulator removes its rule | pass | pass | pass |
| Priority probe: 16,777,216 beats 16,777,215 | **no** | **no** | yes |
| Total | 18/18 | 18/18 | 18/18 |

Reproduce: `node tools/build.js`, then from `tools/shield-poc`: `node e2e_stage2.mjs chrome` (also `brave`, `firefox`). `node tests/shield.selftest.js` from the repo root.

## Not covered / limits

- Edge: not tested (unpacked extensions blocked by this machine's admin policy). Opera: not installed.
- Users upgrading with Focus running get the new priority on the `onInstalled` re-sync. The registry removes the whole 7000-7999 range whatever the old priority was. This is covered by the self-test, not by a real upgrade.
- No UI and no filtering yet: Shield has no rulesets to enable until Stage 3.
- Per-site scope is host plus subdomains only.
