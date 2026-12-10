# Marquis Shield 2.0 — Brave-style controls: audit and implementation report

Release status (2026-12-10): first shipped in version 4.0.41928, the release candidate recorded in
[docs/TEST-RESULTS-2026-12-10.md](../TEST-RESULTS-2026-12-10.md); store submission is a manual step.

2026-12-02. Baseline `4a3eb2e`. An enhancement of the existing Shield, not a rewrite: the Ghostery cosmetic engine, the
DNR list pipeline, the DNR owner registry, Repair, Inspector, statistics and the `.shd-*` UI are reused.
Legend: **Done** (built, and tested in real browsers on local fixture pages), **Partial**, **Unsupported** (the browser
gives extensions no way to do it), **Untested**. Live-site checks are listed separately (section 11) and were not run.

## 0. Architecture audit (Phase 0)

| Question | Finding |
|---|---|
| Working already | DNR static lists (Standard / Aggressive / Custom), per-site Allowlist and profiles, Website Blocklist, custom filters and subscriptions, Ghostery cosmetics, Marquis scriptlets, IMA stand-in and video guard, Inspector, local statistics, Repair, picker, popup and `shield.html`. |
| Extendable without new architecture | Settings model (`shieldConfig` gained additive fields), new DNR owner for social exceptions, regional lists (`listWanted`), Adblock-Only (a list filter), new stand-ins (build-time redirect resources), video adapters (adapter table), UI areas. |
| Needs browser-specific adapters | Page JavaScript (Chromium content setting / Firefox CSP header), cookies (Chromium content settings + `privacy.websites.thirdPartyCookiesAllowed` / Firefox `cookieConfig`), fingerprinting (Firefox `resistFingerprinting` only), site-data cleanup (`browsingData` origins / host names). All in `scripts/shield_privacy.js`. |
| Needs permissions | `contentSettings` (Chromium only), `privacy`, `browsingData`. All optional, asked when the user turns the feature on. |
| Not consistent across browsers | Per-site cookies and session-only cookies (no Firefox API); fingerprinting (no Chromium API); exact-host scope for DNR-based controls (DNR domain conditions always include subdomains); JavaScript blocking on Firefox is a CSP header, not a browser switch. |
| Conflicts found | The action badge had five writers (notifications, capture ERR, full-page SCAN, recorder REC/II/countdown, now Shield): a per-tab Shield count would have hidden the global REC and unread badges. Content-script `excludeMatches` of a parent profile blocked any child override. `siteProfile()` returned the nearest entry even when it did not set the key, so a child with any setting lost its parent's other settings. |

## 1. What was built

| # | Feature | Status | Where |
|---|---|---|---|
| 1 | Settings model: global `defaults`, site overrides, `effective()` (most specific entry that sets the key, else the default), explicit inherit (`null`), exact-host scope where enforceable, capability info, safe migration (additive fields; old configs read with the old behaviour) | Done | `scripts/shield.js` |
| 2 | Toolbar badge coordinator: owners, priorities (capture 90 > recorder 80 > scan 70 > notifications 50 > Shield 10), per-tab and global state, restore on clear, tab cleanup; Shield count setting (off by default) | Done | `scripts/badge.js`, `background.js`, `scripts/recorder.js` |
| 3 | Script blocking: "Third-party requests" (lists / block third-party scripts / block all third-party) separate from "Page JavaScript" (allow / block), global default and per-site | Done (Chromium native); Partial (Firefox: CSP header) | `shield.js` siteRules, `shield_privacy.js` |
| 4 | Fingerprinting: Firefox `resistFingerprinting` (browser-wide); Chromium best effort through the privacy filter lists; nothing in pages is patched or randomised | Done / best effort | `shield_privacy.js` |
| 5 | Cookies: browser-wide policy (allow / block third-party / session only / block all) and per-site allow / session / block | Done (Chromium); Firefox: browser-wide allow / block third-party / block all only | `shield_privacy.js` |
| 6 | Forget me when I close this site: per site, off by default, cleared only after the last tab showing the site closes (or at the next start), result logged only when the browser confirms | Done | `background.js` section "FORGET ME", `shield_privacy.js` |
| 7 | Contact for reports: local only, editable, deletable; broken-site report written for the user to copy and send (Shield sends nothing) | Done | `shield_page.js` Advanced |
| 8 | Private windows: access detected, instructions shown, never switched on; private-window blocks and video outcomes kept out of statistics; picker note that saved filters apply everywhere | Partial: detection tested; picker inside a private window untested (test browsers cannot allow private access) | `background.js`, popup, page |
| 9 | Regional and language filters: own panel, on/off per list in any mode, region, language, source, licence, version, update date, rule count, room warning, browser-language hint (never auto-enabled) | Done | `shield.js` `setRegional`, `shield_page.js` |
| 10 | Adblock-Only mode: Standard's ad, malware, site-fix and video lists; tracker lists, cookie policy and fingerprinting off; previous mode remembered with "Return to …" | Done | `shield.js`, Overview |
| 11 | Social media: Facebook login + embeds, X embeds, LinkedIn embeds as narrow allow rules (DNR owner `shieldSocial`, band 2,000,000: above lists, below user filters, far below Focus and the Blocklist); global default on, per-site overrides | Done | `shield.js` `socialRules`, Privacy area |
| 12 | Profile fixes: exact-host scope (content scripts, JavaScript and cookie content settings), parent/child precedence (child override gets its own content-script registration), Aggressive per site labelled "element hiding only" | Done | `shield.js` `scriptScope`, `background.js` |
| 13 | Video: AdSense, GPT, Amazon apstag and the `prebid-ads.js` bait stand-ins (Marquis-written); Facebook and Instagram observe-only adapters | Done on fixtures; live sites untested | `tools/shield/surrogates/`, `scripts/shield_video.js` |
| 14 | Capability report per browser in the page | Done | Advanced: "What this browser supports" |

### Decisions

- **A1 — Malware lists stay on in Adblock-Only.** They block scam and malware hosts: a security protection, not tracking protection.
- **A2 — Adblock-Only releases the cookie policy and fingerprinting resistance** (`ShieldPrivacy.apply`), and keeps page JavaScript, Forget me and third-party blocking, which the user sets per site on purpose.
- **A3 — Aggressive per site stays hiding-only.** Compiling a site-scoped subset of Aggressive network rules does not fit: Aggressive adds about 14,000 rules, while Firefox gives all of Marquis 5,000 dynamic rules (Shield's share 3,000). The UI now says "Element hiding only".
- **A4 — Prebid.** Lists only redirect to `prebid-ads.js`, an ad-blocker bait file, not to Prebid.js. That bait stand-in was added. A `pbjs` API stand-in would have nothing in the lists to use it, so it was not written.
- **A5 — Toolbar count counts attributed blocks only** (exact or likely). Chrome's "unattributed" blocks can come from another extension, so the popup's larger figure (which lists them as "Unidentified") can differ from the badge.
- **A6 — Forget me does not clear on navigation**, only when the last tab closes or at the next start. Sign-in redirects leave a site and come back.

## 2. Partially supported

- **Firefox page JavaScript:** a `Content-Security-Policy: script-src 'none'` header blocks scripts, but the page still sees JavaScript as on, so `<noscript>` content does not appear.
- **Firefox cookies:** no per-site setting and no session-only cookies for extensions. Only the browser-wide policy is offered.
- **Exact-host scope:** for third-party blocking, Firefox JavaScript blocking and social exceptions, DNR domain conditions always cover subdomains. The site panel says so.
- **Chromium fingerprinting:** best effort only. EasyPrivacy and uBlock filters – Privacy block known fingerprinting scripts. The browser's properties are not changed.
- **Facebook and Instagram adapters:** report sponsored videos (outcome "detected"). They never click, skip or hide anything.
- **Private-window picker:** works when the browser allows Marquis in private windows (the browser's own setting, which Marquis cannot change). Frames: still top frame only.

## 3. Unsupported (browser limits)

- Brave-style fingerprint randomisation in Chromium. No API exists, and page patching was ruled out.
- Per-site cookie rules and session-only cookies in Firefox.
- A JavaScript content setting in Firefox.
- Removing server-side inserted video ads (Twitch and many live or TV streams).

## 4. Permissions

| Permission | Browsers | Required? | Asked when | Purpose |
|---|---|---|---|---|
| `contentSettings` | Chromium | Optional | Blocking page JavaScript, or setting session-only or blocked cookies | Browser JavaScript and cookie settings per site |
| `privacy` | Chromium, Firefox | Optional | Third-party or all-cookie policy; Firefox fingerprinting | Browser-wide cookie policy and fingerprinting resistance |
| `browsingData` | Chromium, Firefox | Optional | Turning Forget me on for a site | Delete that site's cookies and storage |
| Private-window access | both | User's choice in the browser | Never requested | Popup and picker in private windows |

No permission became required. `PRIVACY.md` and the in-app Privacy Policy describe each one.

## 5. Browser compatibility

| Capability | Chrome 158 | Brave (Chromium 158) | Firefox 161 | Edge | Opera |
|---|---|---|---|---|---|
| DNR static and dynamic rules | Tested | Tested | Tested (30k static, 5k dynamic) | Untested | Untested |
| JavaScript setting | Native, tested | Native, tested | CSP header (partial), tested | Untested | Untested |
| Cookie settings | Per-site and third-party policy, tested | Same, tested | Browser-wide policy, tested | Untested | Untested |
| Fingerprinting | Best effort (lists) | Best effort (Brave's own Shields are separate) | Native `resistFingerprinting`, tested | Untested | Untested |
| Site-data cleanup | `browsingData` origins, tested | Tested | `browsingData` host names, tested | Untested | Untested |
| Private-window access | Detection tested | Detection tested | Detection tested | Untested | Untested |
| Toolbar badge | Tested | Tested | Tested | Untested | Untested |
| Inspector attribution | `getMatchedRules` (optional permission) | Same | `testMatchOutcome` | Untested | Untested |
| Video scriptlet injection | Tested (fixtures) | Tested (fixtures) | Tested (fixtures) | Untested | Untested |

Edge is still untested, because this machine's admin policy blocks unpacked extensions. Opera is not installed.

## 6. DNR rule usage

- **Static rules.** Standard is 20,997 (was 20,976) and Aggressive 35,363 (was 35,207). The extra rules are list redirects to the new stand-ins, 173 of them, which were dropped before.
- **Social exceptions.** 15 dynamic rules with the default settings (Facebook 8, X 6, LinkedIn 1), plus one set per site that overrides a default. Owner `shieldSocial`, ids 15,000–15,999.
- **Firefox JavaScript blocking.** One rule per site entry that blocks JavaScript, plus one for a "block everywhere" default.
- **No change to the registry rules.** Focus (14,000,000) and the Website Blocklist (14,500,000) remain the highest bands, and Shield's dynamic share is unchanged.

## 7. Performance

- **Unchanged paths.** The list pipeline and cosmetic engine did not change.
- **Content scripts.** A child override that re-enables a feature adds one registration for that site.
- **Settings sync.** It also clears and rewrites the browser content settings, and only when their permission is granted.
- **Badge updates.** At most one write per Inspector flush (once a second).

## 8. Privacy impact

- **What is stored locally:**
  - host names of Forget-me sites, until they are cleared;
  - an optional contact string;
  - the badge count, in session storage.
- **What is never stored:** statistics from private-window tabs.
- **What is never sent:** no telemetry, no reports and no contact details. Reports are text the user copies.
- **Downloads:** subscriptions remain text filter data, and nothing downloaded is run.

## 9. Tests (2026-12-02)

| Suite | Chrome 158 | Brave | Firefox 161 |
|---|---|---|---|
| `e2e_shield2.mjs` (fixture pages) | 28/28 | 28/28 | 27/27 |
| `e2e_stage2` / `3` / `4` / `5` / `6` / `7` / `8` | 18 / 25 / 18 / 16 / 10 / 15 / 7, all pass | same, all pass | 18 / 26 / 18 / 16 / 10 / 15 / 7, all pass |
| `popup_real.mjs` (real toolbar popup) | 8/8 | 8/8 | 8/8 |

Node self-tests: all pass. They cover `background`, `url_list` and `seo_crawler`, plus:

- `shield` adds checks for migration, precedence, exact scope, content-script scope, Adblock-Only, regional lists, social rules, the Firefox CSP rule and the badge coordinator.
- `shield_custom` adds the mapping of the new stand-ins.

Three earlier expectations changed because the spec changed the behaviour. Each keeps its intent and gained a check for the new rule:

- A child site that sets only hiding now inherits its parent's third-party block (Stage 4, `shield.selftest`).
- The GPT redirect is now supported; the unsupported-stand-in check uses `fingerprintjs2`.
- The normalized config gained the new default fields.

The first regression run on this branch caught one real bug: `updateContentScripts` kept a stale `excludeMatches` when the key was omitted. It is fixed (the key is always given), and Stages 4 and 7 pass again.

What `e2e_shield2.mjs` checks, in the browser:

- **Settings precedence.** A parent turns hiding off, its child turns it back on, and other sites keep the default. Exact-host scope is enforced in the page.
- **Toolbar badge.** The count appears; a notification badge outranks it and the count comes back afterwards; turning the setting off clears it.
- **Modes and lists.** Adblock-Only changes the lists, Return restores them, and a regional list turns on without Custom.
- **Social exceptions.** The X widget and Facebook SDK load while the Facebook Pixel stays blocked. Turning X off lets the list block it again, and the Website Blocklist still wins.
- **JavaScript.** It is blocked on one site only, and comes back when the setting is removed.
- **Cookies.** Chrome blocks cookies on one site and sets, then releases, the third-party cookie setting. Firefox rejects all cookies and allows them again.
- **Fingerprinting.** Firefox turns resistance on and releases it again.
- **Capabilities and private windows.** The capability report and the private-window instructions are checked.
- **Forget me.** Data is not cleared while another tab is open, is cleared after the last tab closes, and the storage and cookie are really gone.
- **Video.** The Facebook adapter reports a sponsored video as detected.
- **Stand-ins.** GPT, apstag and AdSense behave as expected, the real files are never requested, and a plain page that loads GPT has no errors.
- **Ownership.** Each DNR owner stays in its own range.

## 10. Known limitations and follow-up

- **No live-site validation** (section 11), so the YouTube Skip behaviour and the Facebook and Instagram markup are unverified.
- **Private-window picker untested,** because the test browsers cannot allow private access.
- **Firefox `!#if` lines.** They are still resolved for Chromium.
- **Remaining unsupported redirects:** `didomi-loader.js` (consent, which is excluded on purpose), `fingerprintjs2/3.js`, `google-analytics.js`, `gemius.js`, `prevent-*`, `noopvmap01.xml` and `3x2-transparent.png`.
- **Release work:** version bump, AMO source submission for `tools/shield`, and Edge and Opera validation. Done for 4.0.41928:
  the version bump and Edge (GitHub runners). Still open: the AMO source submission (manual) and Opera.

## 11. Live-site manual checklist (not run)

- **YouTube:** pre-roll and mid-roll ads, and whether the Skip button is clicked only while `.ad-showing` is on. Look for anti-adblock walls.
- **Facebook:** sign in with Facebook on a third-party site (social on and off), an embedded post, and a sponsored feed video ("detected" in Video Protection).
- **Instagram:** a sponsored reel is reported as detected, and nothing is clicked.
- **Twitch:** a stream ad is reported as "In the stream, cannot be removed".
- **Publishers** (a news site with GPT, Amazon and Prebid; an AdSense blog):
  - layout intact;
  - empty slots collapse;
  - no console errors from the stand-ins;
  - Repair suggestions make sense.

## 12. Build commands

```
cd tools/shield && npm install && npm run lists        (offline rebuild: npm run lists:offline)
node tools/build.js                                    (repo root: dist/chrome, dist/firefox, zips)
node tests/shield.selftest.js                          (and the other tests/*.selftest.js)
cd tools/shield-poc && npm install && node e2e_shield2.mjs chrome|brave|firefox
node e2e_hardening.mjs chrome|brave|firefox            (Forget me, badge restart, Adblock-Only cookies)
```

## 13. Hardening pass (reliability, state recovery, data safety)

Baseline `e42bcbc` (no commits after it when this pass started). The pass was committed as `65002c2`. Every item below was checked against the source before it was changed.

### Confirmed defects and fixes

| # | Defect | Fix |
|---|---|---|
| F1 | **Critical.** Cleanup never re-read the settings, so a site's data was still deleted after Forget me was turned off. | Every cleanup run first regroups the pending hosts under the entry that owns them now, and reads the settings again right before each deletion. Hosts whose site no longer has Forget me on are dropped without deleting anything. Turning it off cancels at once (settings-change listener). |
| F2 | Tabs already open when Forget me was turned on were never recorded, because only `tabs.onUpdated` was watched. | Every settings change reconciles with every open tab, in all windows. Private-window tabs are skipped and hosts are deduplicated. It is safe to run repeatedly. |
| F3 | Cleanup on browser start ran before session restore, so a site being restored could be cleared. | Cleanup waits until the tab list stops changing (three equal counts one second apart, 60 s at most), then reconciles with the restored tabs. |
| F4 | The "still open" check used the entry's scope, but Chromium removes cookies for the whole registrable domain, so an open sibling site could lose its cookies. | "Open" now means any tab on the same registrable domain. That postpones the cleanup; it does not delete. |
| F5 | A failed cleanup was retried on every tab close without limit, and its error was not shown. | Pending records hold `{ hosts, attempts, error }` (the 2.0 array format is still read). Retries stop after 5 failures; the Shield page shows the error and a "Retry now" button. |
| F6 | Firefox removal had no cookie store, so private-window data was not excluded explicitly. Firefox also refuses service workers together with a cookie store. | Cookies, localStorage and IndexedDB are removed in `firefox-default` only. Service workers get a separate host-only call (private windows run none). The result lists only the types that succeeded, with a note for any that did not. |
| F7 | Forget me kept recording and clearing while Shield was off. | It is paused while Shield is off: nothing is recorded, dropped or cleared, and it resumes when Shield is turned on. |
| B1 | Badge states lived in in-memory Maps. After a worker restart the next Shield write ignored the unread or recorder badge the browser still showed, and covered it. | States are saved to `storage.session` (`marquisBadgeState`) after every change, and nothing is written before they are read back. |
| B2 | A full-page capture's SCAN badge could stay forever if the worker stopped during the capture. | At worker start, `reconcile` drops SCAN (that operation cannot outlive the worker) and states of closed tabs, then rewrites every affected tab. |
| B3 | The recorder state was never recovered after a worker restart. | At worker start the recorder window is asked for the badge it shows (`marquisRecorderState`). If the window is gone, the badge and `recorderWindowId` are cleared. |
| B4 | The browser may reset a tab's badge when the tab navigates. | The badge is rewritten on each main-frame commit. |
| A1 | Adblock-Only released the cookie settings, but the UI still showed them as active. | Site Management and Privacy say "Paused in Adblock-Only: kept, applied again when you return to …". The worker status reports `paused: 'adblock'`. |
| S1 | A permission granted or revoked later was not re-applied. | `permissions.onAdded` and `onRemoved` re-sync Shield. |
| S2 | A setting whose permission was missing looked enforced. | The status reports `inactive: 'permission'`, and the UI says "Not active: the browser permission was not given or was removed". |

Already correct: `scripts/badge.js` is the only badge writer in the repository (the recorder goes through it by message). Chromium's `browsingData` reports exactly the types it was asked to remove.

### Forget me lifecycle and deletion scope

1. **Recording.** A tab shows a host whose most specific setting is an explicit site entry with Forget me on, and Shield is on. The host is recorded under that entry, from `tabs.onUpdated` and from reconciliation when settings change or the browser starts. Private windows are never recorded.
2. **Cleanup triggers.** Cleanup runs when any tab closes, at browser start (after restore settles), or from Retry.
3. **Re-check before deleting.** Hosts are regrouped under their current owner, and hosts without one are dropped. An entry is cleared only when no tab, in any window, shows its registrable domain. The settings are read once more just before the deletion.
4. **Chromium.** `browsingData.remove({ origins })` removes cookies, localStorage, IndexedDB, Cache Storage, service workers, file systems and the HTTP cache. Cookies go for the whole registrable domain. Data of the incognito profile cannot be reached from the extension's regular context.
5. **Firefox.** Cookies, localStorage and IndexedDB are removed for the host names in the default container. Service workers are removed by host name. Container tabs are not cleared.
6. **Log.** Session storage keeps time, site, the types and hosts the browser confirmed, or the error. No URLs or page content are stored.

### Badge recovery strategy

- **Saved state.** `marquisBadgeState` in `storage.session` holds `{ global, tabs, colored }` and is written after each change. It is session-only, like the badge itself.
- **At worker start:**
  1. Restore the saved states. Every write waits for this.
  2. Reconcile: keep live tabs only, drop SCAN, and rewrite the affected tabs.
  3. Ask the recorder window for its real state.
  4. Recompute the unread count from `marquisNotifications`. This is skipped while the recorder window is open, where REC outranks it anyway; it runs when the window closes.
  5. Recompute the Shield counts from `shieldCount_<tab>`.
- **Priorities unchanged:** capture 90 > recorder 80 > scan 70 > notifications 50 > Shield 10.

### Adblock-Only cookie behaviour

| | Standard (or Aggressive / Custom) | Adblock-Only |
|---|---|---|
| Browser-wide policy (third-party, session, block all) | Applied | Released; the saved value is kept |
| Per-site cookie settings (Chromium) | Applied | Released; every entry is kept |
| Fingerprinting resistance (Firefox) | Applied when on | Released; the saved value is kept |
| UI | Normal | "Paused in Adblock-Only" next to each of these controls |
| Returning to the previous mode | | Everything is applied again, including exact-host and subdomain entries (tested) |

### Hardening tests

| Suite | Chrome 158 | Brave | Firefox 161 |
|---|---|---|---|
| `tests/shield.selftest.js` hardening block (38 checks: Forget me scenarios 1–12, attempt cap and Retry, Shield-off pause, private tabs, start with restored or missing tabs, the old record format, permission "not active", Adblock-Only paused status, badge restart and concurrent updates, worker-start recovery with the recorder open or gone) | all pass (Node) | | |
| `e2e_hardening.mjs`: real deletion, read back from the site | 15/15 | 15/15 | 10/10 |

What `e2e_hardening.mjs` checks:

- **Forget me:** scenarios 1, 3, 4, 5, 6, 7 and 11, plus what the log reports.
- **Badge (Chrome and Brave):** the worker is really stopped through DevTools `ServiceWorker.stopAllWorkers`, and the unread badge still beats the Shield count after it wakes.
- **Cookies:** Standard enforces each setting (subdomain block, exact-host block, session-only, third-party). Adblock-Only releases all of them, keeps the saved settings and shows "Paused". Standard enforces them again afterwards. Firefox runs the same transition with the browser-wide policy.

Not verified in a real browser:

- browser restart and crash recovery (simulated in the self-test);
- a worker restart in Firefox (the test driver cannot suspend the event page);
- recorder recovery with a real recording (self-test only);
- a cleanup failure in a real browser (simulated).

### Regression on the final build (hardening plus Phase 8)

| Suite | Chrome 158 | Brave | Firefox 161 |
|---|---|---|---|
| `e2e_stage2` … `e2e_stage8` | 18 / 25 / 18 / 16 / 10 / 15 / 7 | same | 18 / 26 / 18 / 16 / 10 / 15 / 7 |
| `e2e_shield2` | 28/28 | 28/28 | 27/27 |
| `e2e_hardening` | 15/15 | 15/15 | 10/10 |
| `e2e_video` | 14/14 | 14/14 | 14/14 |
| `popup_real` | 8/8 | 8/8 | 8/8 |

**Node self-tests:** `background`, `shield`, `shield_custom`, `url_list` and `seo_crawler` all pass.

**Page self-tests** (in headless Chrome): `meet_attendance` 4, `mq_float` 29 and `safe_html` 12, all pass. (`meet_attendance` was later removed with its tool, section 16.)

**One test race fixed:** `e2e_shield2` closed the Facebook fixture page right after dispatching `play`, which could drop the report message. It now waits one second; Chrome passed 28/28 twice afterwards.

### Remaining limitations

- **Chromium cookie scope.** Clearing a Forget me site removes cookies for its whole registrable domain. The cleanup therefore waits for every tab of that domain to close, but a sibling site that is closed at that moment loses its cookies too (seen in the tests: `par.test`'s cookie, not its storage).
- **Firefox containers.** Container tabs are not cleared.
- **After a crash,** data is cleared at the next start unless the browser restores the site's tabs within the settle window (up to 60 s). If you restore a crashed session by hand later, the data is already gone.
- **No version bump** yet. The pending-record format changed (`{ hosts, attempts, error }`), and 2.0 arrays are still read. `marquisBadgeState` is new in session storage. No new permissions.

## 14. Universal video ad protection (Phase 8)

Architecture, the generic fallback, ad-delivery handling, outcome reporting, the scriptlet audit, the per-platform capability matrix with fixture and live evidence, and the limitations are in [VIDEO-ENGINE.md](VIDEO-ENGINE.md).

## 15. Release-readiness pass (2026-12-02, on `65002c2`)

The starting point was `main` at `65002c2`, equal to `origin/main`, with no later commits. The only untracked item is the user's `Marquis Store Images/`, which was left alone.

### Defects found and fixed

| # | Defect | Fix |
|---|---|---|
| V1 | Removing a player did not change its class, so released players kept their observer and the 20-observer cap could fill up for good. | Explicit tracking plus one bounded document observer for removals (VIDEO-ENGINE section 3). |
| V2 | A visible IMA container counted as an ad even with nothing playing. | An IMA ad `<video>` must really be playing. |
| V3 | A replaced video kept the old state, and an IMA ad video's events could flip the player's state. | Re-track on a new video; map ad-video events to the content video. |
| V4 | The generic wrapper search measured the wrong element, so sibling players in one container merged into one. | Measure the parent before climbing, and stop at an element holding another video (found by the new lifecycle tests). |
| S1 | Repeated `no-fetch-if` / `no-xhr-if` filters nested wrappers, and `no-xhr-if` gave `blob` responses a string. | One shared wrapper; correct empty values per `responseType`. |
| W1 | Forget me reconciliation and badge persistence wrote storage even when nothing changed. | Write only on change. |
| T1 | The Firefox live run lacked `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS`, so no Shield data was collected. | Fixed in `live_video.mjs`, together with the playback metric (summed progress, restarts counted) and the new result fields. |
| D1 | Stale lines in the docs ("Not committed", "no later commits"). | Corrected. |

**Re-audited unchanged:** Forget me, badge recovery and Adblock-Only from `65002c2`. Their suites still pass, and no other component writes to the badge API.

### Tests on the final build

| Suite | Chrome 158 | Brave (158) | Firefox 161 |
|---|---|---|---|
| `e2e_stage2` … `e2e_stage8` | 18 / 25 / 18 / 16 / 10 / 15 / 7 | 18 / 25 / 18 / 16 / 10 / 15 / 7 | 18 / 26 / 18 / 16 / 10 / 15 / 7 |
| `e2e_shield2` | 28/28 | 28/28 | 27/27 |
| `e2e_hardening` | 15/15 | 15/15 | 10/10 |
| `e2e_video` (25 checks: generic, frameworks, SSAI, network side, lifecycle) | 25/25 | 25/25 | 25/25 |
| `popup_real` | 8/8 | 8/8 | 8/8 |
| `live_video` (real sites) | 13 sites, plus YouTube and Dailymotion re-run | same | same |

Every suite above ran on the final build. `e2e_stage8` was re-run after a last text change on the Video Protection page (7/7 in all three browsers).

**Node self-tests:** `background`, `shield`, `shield_custom`, `url_list` and `seo_crawler` pass, and the new `scriptlets` test passes 16/16.

**Page self-tests** (headless Chrome): `meet_attendance` 4, `mq_float` 29 and `safe_html` 12, all pass. (`meet_attendance` was later removed with its tool, section 16.)

**Not run:**

- Edge (admin policy) and Opera (not installed);
- a real browser restart or crash (simulated in the self-test);
- a worker restart in Firefox;
- Facebook and Instagram live (no signed-in session in the test browsers);
- JW Player live (demo host unreachable).

### Build and version

- **Packages:** `dist/marquis-chrome-4.0.41927.zip` (57.98 MB) and `dist/marquis-firefox-4.0.41927.zip` (57.98 MB).
- **Contents verified:** 10 adapter modules, the new engine, the regenerated scriptlet files (8 contain the shared `no-fetch-if` wrapper), 18 redirect stand-ins, the same optional permissions, and the unchanged Firefox add-on ID.
- **Version not raised.** The repository raises the version in a dedicated release commit ("Marquis 4.0.41926" → "Marquis 4.0.41927"). Nothing is being released now. The next release should be 4.0.41928 in both manifests.

## 16. Maintenance: two tools removed, video reparenting fixed (2026-12-02, on `9663913`)

The starting point was `main` at `9663913`, equal to `origin/main`, with no later commits. The only untracked item is the user's `Marquis Store Images/`, which was left alone.

### Network Monitor removed

- **What it was:** the toolbar button `networkMonitorContainer`. While the popup was open, `script.js` fetched `https://1.1.1.1/cdn-cgi/trace` at once and every 5 seconds and showed the round-trip time. A click opened Speed Test.
- **Removed:** the button (`Marquis.html`), the monitor code in `script.js` (`pingInterval`, `checkNetworkHealth`, `updateNetworkUI`, the click handler), and the "network indicator" entry in the privacy policy (in-app and `PRIVACY.md`).
- **Nothing else belonged to it:** no worker code, no storage key, no permission. Speed Test is a separate tool and stays.

### Google Meet Auto-Attendance removed

- **What it was:** the tool section `meetAttendanceSection`. On a click, it ran `scrapeGoogleMeetParticipants` in the active Meet tab (`scripting.executeScript`) and offered a CSV.
- **Removed:** the menu option, the template, the `SECTION_SCRIPTS` entry, `scripts/meet_attendance.js`, its page self-test (`tests/meet_attendance.selftest.html` and `.js`), its README lines and its mention in the privacy policy.
- **Host permission:** `https://meet.google.com/*` is removed from the Chrome manifest. Only this tool used it, and `<all_urls>` already covers that host, so the effective permissions do not change. The Firefox manifest never had it.
- **Kept:** `scripting`, `tabs` and `activeTab`, which other tools use. No storage key belonged to the tool. A favorite or usage-history entry saved for it stays in storage (no storage cleanup), and Home ignores it because it shows only tools that exist.

### Video reparenting

A `<video>` moved into another player that stays on the page left the old player tracked, and the new player got a second entry for the same video. Moving one video through 25 players filled the 20-observer cap, so a later player's ad, signalled only by a class change, was missed. The new `e2e_video` checks reproduced this before the fix (8 of the 11 new checks failed in Chrome). The defect, the fix and the checks are in [VIDEO-ENGINE.md](VIDEO-ENGINE.md), section 3. The engine's status message now also names each tracked player and its video by element id. Only Marquis' own pages can request it.

### Tests on the final build

| Suite | Chrome 158 | Brave (158) | Firefox 161 |
|---|---|---|---|
| `e2e_stage2` … `e2e_stage8` | 18 / 25 / 18 / 16 / 10 / 15 / 7 | 18 / 25 / 18 / 16 / 10 / 15 / 7 | 18 / 26 / 18 / 16 / 10 / 15 / 7 |
| `e2e_shield2` | 28/28 | 28/28 | 27/27 |
| `e2e_hardening` | 15/15 | 15/15 | 10/10 |
| `e2e_video` (the 25 earlier checks plus 11 reparenting checks) | 36/36 | 36/36 | 36/36 |
| `popup_real` | 8/8 | 8/8 | 8/8 |
| Removal check (one-off script, not committed) | 8/8 | 8/8 | 8/8 |

The removal check opens the built `Marquis.html` with a favorite and a usage-history entry saved for the removed tool. It confirms that:

- no Network Monitor element is shown;
- no request goes to `1.1.1.1` within 8 seconds;
- no Meet Attendance option, template or text remains;
- the privacy text no longer mentions either tool;
- the other toolbar buttons are present;
- Speed Test still opens;
- `scripts/meet_attendance.js` and the Meet host permission are not in the build;
- no page errors occur.

**Node self-tests:** `background`, `shield`, `shield_custom`, `url_list`, `seo_crawler` and `scriptlets` pass. **Page self-tests** (headless Chrome): `mq_float` 29 and `safe_html` 12 pass.

**Not run:** the live video checks (`live_video.mjs`), which this change does not affect. Reparenting on real sites (miniplayers, theatre mode) is unverified.

### Build

- **Packages:** `dist/marquis-chrome-4.0.41927.zip` and `dist/marquis-firefox-4.0.41927.zip` (57.97 MB each).
- **Not in either build:** `scripts/meet_attendance.js` and any Network Monitor or Meet Attendance markup.
- **Unchanged:** the name, the version (4.0.41927), the Firefox add-on ID and every other permission.
