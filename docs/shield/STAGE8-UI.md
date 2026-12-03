# Marquis Shield — Stage 8: UI

Status: done 2026-12-02; committed in 4a3eb2e (2026-12-02).

## Where Shield lives

- **Popup header:** a **Marquis Shield** button beside Notifications opens `shieldSection` (until 2026-12-03 it was in the tool list, in a "Protection" group). It is not inside Settings and not combined with Focus. The popup section (`tmpl_shieldSection` + `scripts/shield_popup.js`, loaded on first open through `SECTION_SCRIPTS`) is laid out as a shield panel, top to bottom:
  - **This site:** a state tile, the host, the state ("up for this site", "down", "off on every site", "on your Website Blocklist") and a large switch (the Allowlist). A temporary Allowlist entry shows its end time.
  - **Blocked on this page:** a large count from the tab's Inspector log (shown as "200+" once the log is full), the number of hosts, and the top three categories. It refreshes while the popup is open.
  - **Repair changes pending** (when there are any), with Keep and Undo.
  - **Manage blocked sites**, only for a site on the Website Blocklist.
  - **Advanced Options** (collapsible, closed by default): **Shield on all sites** with the mode and the global switch; links to Statistics, Sites, Filter lists and Open Marquis Shield; then the options for this site only: hide ad spaces, anti-adblock fixes, video ad protection, JavaScript, forget on close, hiding strength, third-party requests. Each setting is a name and its control; the explanations are on the full page.
  - Repair, the element picker and the Website Blocklist are on the full page (Repair, Site Management), no longer in the popup.
- **Full page** `shield.html` + `scripts/shield_page.js`, with the eight areas from the spec. A sidebar holds the state, the global switch and the navigation (a top bar on narrow windows); each area has a title, a one-line purpose, and panels with setting rows, stat tiles, a daily column chart, ranked bars and tables. Hash navigation (`#overview` … `#advanced`).
- **Styles:** the `.shd-*` block at the end of `styles/main.css`, built only from the `--mq-*` tokens. The state colour (`--shd-tone`) colours the state tile, the state text and a light tint of the hero; borders stay neutral.
- **Redesign (2026-12-02):** the first version stacked plain controls in cards; the user found it unusable next to Brave Shields. The popup and page were rebuilt as above. `tools/shield-poc/shots.mjs` takes screenshots (popup at 600 × 600 with a test page as the active tab, page at 1280 wide) per theme; earlier days of statistics are seeded with made-up numbers in its throwaway profile so the charts have data.

| Area | Contents |
|---|---|
| Overview | Lists on and rules, lists skipped for lack of room, last error, Standard / Aggressive (risk explained) / Custom, today's numbers, video switch |
| Statistics | Day / 7 / 30 / 90 days: blocked requests by category, daily bars, attribution basis (expandable), top sites, top blocked hosts, per list, video outcomes kept separate, two-step reset |
| Site Management | Search; Allowlist (add by address or `*.host`, scope, permanent / 30 min / 1 h / 1 day, remove); Website Blocklist (add, scope, unblock); site settings (hiding, scriptlets, video guard, Aggressive hiding, third-party blocking, saved narrow exceptions, pending Repair changes with Keep / Undo) |
| Inspector | Tab picker, filter, group by host; time, address, type, list, category, party, attribution; what attribution means (expandable); button to grant exact attribution, with what the browser will say about it |
| Repair | Tab picker, what Shield blocked here, scriptlet lists, suggestions as "for 30 minutes" buttons, Keep / Undo, Pick an element |
| Filter Lists | Lists grouped by category with switches (switching moves to Custom from the current set), rules, version, license, "not on in this browser", filters the browser cannot apply (expandable); subscriptions add / status / remove |
| Video Protection | Video switch, auto-skip switch (what it never does), stream-ad limits, recent activity |
| Advanced | Your filters (save, import .txt, export), check results (problems or all lines), elements hidden with the picker (delete), browser limits, reset mode and lists |

## Design rules followed

- **Shared styling:** `main.css` tokens and Bootstrap components (cards with `mq-section-header`, form switches, small buttons, tables), `theme_sync.js` for all themes, and `mq_float` for selects.
- **No emoji, no coloured card borders.** Bootstrap icons only.
- **Hover:** no hover lift or transforms are added; hover feedback is the existing colour and background changes.
- **Destructive actions ask once more in place** (3 s), like the rest of Marquis.
- **Safe text only.** Everything from storage, lists or pages is set as text (`h()` never parses HTML).
- **Accessibility:** labelled controls, `role="alert"` errors, `aria-current` on the navigation, visible focus (main.css focus ring).
- **No interruptions while typing:** the page re-renders on storage changes, but not while the user is typing in a field.

## Tests (2026-12-02)

| Suite | Chrome 158 | Brave | Firefox 161 |
|---|---|---|---|
| `e2e_stage8.mjs`: 8 areas render, mode radio, Allowlist form with URL parsing, entry listed, header switch, no script errors, popup section from the menu | 7/7 | 7/7 | 7/7 |
| `e2e_stage2.mjs` (Focus, Simulator) after the menu change | 18/18 | | 18/18 |
| `popup_real.mjs`: the real toolbar popup opened with `action.openPopup()` on a test page: 600 px body, shows the active site, its state and blocked count, no overflow or stray text, site switch on/off writes the Allowlist and updates at once, opening straight on the Shield section, an options row writes the site setting | 8/8 (visible browser) | 8/8 (visible browser) | 8/8 |

The real popup in a visible Chrome or Brave window is 600 × 600. Headless Chromium leaves a popup at the size of the first section shown and adds a 20 px strip, so its screenshots are not representative. Firefox needs the test-only pref `extensions.openPopupWithoutUserGesture.enabled`; the driver cannot attach to the popup, so its checks run on the popup window through `extension.getViews` and there are no Firefox popup screenshots.

## Not done in this stage

- **Visual review:** after the redesign, popup and page were checked by eye in all 9 themes (Chrome screenshots from `shots.mjs`). No contrast measurement was run.
- **Statistics charts are simple bars;** there is no weekly or monthly trend chart beyond the per-day list.
- Edge untested (admin policy); Opera not installed.
