# Marquis Shield — Stage 7: Shield Repair and Element Picker

Status: done 2026-12-02; committed in 4a3eb2e (2026-12-02). No UI yet: the Repair panel, the picker button and the saved-rules list are Stage 8. The worker API and storage below are what that UI uses.

## Shield Repair

**Evidence, not diagnosis.** `{ action: 'shieldRepairInfo', tabId }` (extension pages only) returns:

- `site` and `state`: Shield on, Allowlisted, the profile that applies, and whether the Website Blocklist blocks it.
- `evidence`:
  - Hosts that did not load on this page, with counts and lists; the site's own hosts come first (from the Stage 6 Inspector).
  - Which lists run scriptlets on this site.
  - This site's video guard events.
- `suggestions`, narrowest first:
  1. Allow a blocked host (up to 5, each with what was blocked and by which list).
  2. Turn off hiding.
  3. Turn off scriptlets (only when a list runs any here).
  4. Pause Shield on this site (last).
- Each suggestion explains what it would change. Nothing claims to know what broke the page.

**Actions** (`ShieldCore`, used by Shield's pages; the sync applies them):

| Action | Effect | Scope |
|---|---|---|
| `repairSite(site, 'allow', { hosts, minutes? })` | Those hosts load on this site even if a list blocks them (DNR `allow`, initiator = the site, exception band) | That site only; other sites still block them |
| `repairSite(site, 'cosmetic', { minutes? })` | No element hiding on the site | Site + subdomains |
| `repairSite(site, 'scriptlets', { minutes? })` | No scriptlets on the site | Site + subdomains |
| `repairSite(site, 'pause', { minutes? })` | Shield off for the site (Allowlist entry) | Site + subdomains |
| `keepRepair(site)` | Temporary changes become permanent; allowed hosts become a saved narrow exception (`allow`) | |
| `undoRepair(site)` | Removes the temporary changes now; permanent settings stay | |

- **Temporary by default in the UI:** with `minutes`, the entry gets `until`, and `temp` lists the settings that end then. The expiry alarm removes exactly those (the Stage 4 expiry generalised).
- A setting that was already off for good is not made temporary, so undo never turns on something the user had turned off.
- **Never automatic.** Nothing is applied without a call from the user's page, and the whole site is never allowlisted when one host is the issue.
- **Website Blocklist and Focus are untouched.** Repair works only on Shield's own rules (exception band 8,000,000, below both).

## Element picker

- **Lifecycle:** `{ action: 'shieldPickerStart', tabId }` injects `scripts/shield_picker.js` into the tab's top frame. It is absent otherwise, so it cannot interfere when inactive.
  - Its UI is in a closed shadow root.
  - After Save or Cancel it removes its listeners, preview style and element; page clicks work again (tested).
- **Use:** hover highlights, click picks (the click does not reach the page). Wider / Narrower move to the parent or back, Preview hides the matches now, Save keeps it, Cancel or Esc leaves. Keyboard: Up, Down, P, Enter, Esc.
- **Selectors:**
  - The element's stable id, otherwise its tag with up to three stable classes, otherwise a stable attribute (`data-ad`, `data-testid`, `aria-label`, `role`, `name`).
  - Up to three parents are added for context while the selector still matches more than one element. No `:nth-child`. The match count is shown so the user decides.
  - Treated as generated and never used: digit runs, three or more digits anywhere, hex runs, and `css-`/`sc-`/`jsx-`/`emotion-`/`styled-`/`svelte-`/`chakra-` prefixes. For example, `div#x8f3k2l9q.promo-box.css-1x9fh3a` gave `div.promo-box` (tested).
- **Saving:** `{ action: 'shieldPickerSave', selector }` is accepted only from a website tab's top frame.
  - The worker builds `<site>##<selector>` from the sender's own address, never from page input.
  - It rejects line breaks and filter syntax, checks the rule with the filter engine, and appends it to `shieldCustomRules`.
  - The saved rule is therefore reported, removable and exportable like any custom rule (Stage 3 pipeline).

## Tests (2026-12-02)

| Suite | Chrome 158 | Brave | Firefox 161 |
|---|---|---|---|
| `e2e_stage7.mjs`: evidence + list names, suggestion order, allow one host (loads here, blocked elsewhere), keep, temporary hiding-off + undo, picker injected on request, click captured, stable selector saved, picker removed, page clickable, rule hides on reload, save refused for non-websites | 15/15 | 15/15 | 15/15 |
| `tests/shield.selftest.js` (+7 repair checks: temporary marks, allow rule shape and band, undo keeps permanent, keep converts, expiry, no temp over permanent, bad input refused) | pass (Node) | | |
| Regression `e2e_stage2-6` | see report | | |

## Limits

- **Suggestions come from what the browser exposes:** blocked requests and which lists target the site. Hiding and scriptlet effects are not observable per element, so those two suggestions are general.
- **The picker works in the top frame only:** elements inside cross-origin frames cannot be picked.
- **The selector heuristic is conservative.** It may skip real names that contain digits, giving a wider selector (the match count shows this).
- No UI yet (Stage 8). Edge untested (admin policy); Opera not installed.
