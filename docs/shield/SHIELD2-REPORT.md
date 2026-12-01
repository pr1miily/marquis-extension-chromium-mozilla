# Marquis Shield 2.0 — Brave-style controls: audit and implementation report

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
- **Release work:** version bump, AMO source submission for `tools/shield`, and Edge and Opera validation.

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
```
