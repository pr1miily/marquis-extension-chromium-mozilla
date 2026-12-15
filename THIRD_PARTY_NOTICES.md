# Third-party notices

Marquis bundles the following open-source components. Each remains under its own license; the full
license texts are at the linked sources. Some minified copies in this repository had their license
header stripped, so this file carries the attribution for them.

| Component | Files | Version | License | Copyright / source |
|---|---|---|---|---|
| Bootstrap | `scripts/bootstrap.bundle.min.js`, `styles/bootstrap.min.css` | 5.3.2 | MIT | The Bootstrap Authors — https://github.com/twbs/bootstrap |
| Bootstrap Icons | `styles/bootstrap-icons.css`, `styles/bootstrap-icons.woff`, `styles/bootstrap-icons.woff2` | not recorded in the files | MIT | The Bootstrap Authors — https://github.com/twbs/icons |
| SortableJS | `scripts/sortable.min.js` | 1.15.0 | MIT | All contributors to SortableJS — https://github.com/SortableJS/Sortable |
| math.js | `scripts/math.js` (built by `tools/vendor/build_vendor.mjs`) | 14.2.1 | Apache-2.0 | Jos de Jong and contributors — https://github.com/josdejong/mathjs |
| math.js dependencies: decimal.js, complex.js, fraction.js, typed-function, seedrandom, tiny-emitter, escape-latex, javascript-natural-sort, @babel/runtime helpers | `scripts/math.js` | 10.6.0, 2.4.3, 5.3.4, 4.2.2, 3.0.5, 2.1.0, 1.2.0, 0.7.1, 7.29.19 (pinned in `tools/vendor/package-lock.json`) | MIT | Their authors — license headers kept at the end of the file |
| diff-match-patch | `scripts/diffchecker.min.js` | not recorded in the file | Apache-2.0 | Google Inc. — https://github.com/google/diff-match-patch |
| jsPDF | `scripts/jspdf.umd.js` (built by `tools/vendor/build_vendor.mjs`) | 2.5.1 | MIT (and the licenses of its bundled modules, listed in the file header) | James Hall, yWorks GmbH and contributors — https://github.com/parallax/jsPDF (comments removed and the remote PDFObject default of `output('pdfobjectnewwindow')` taken out; otherwise unmodified) |
| Ghostery adblocker (`@ghostery/adblocker`, `-content`, `-extended-selectors`, `@ghostery/url-parser`) | `scripts/shield_engine.js`, `scripts/shield_content.js` | 2.20.3 (url-parser 1.3.1) | MPL-2.0 | Ghostery GmbH — https://github.com/ghostery/adblocker (the source files are available there at that version; one change: `fetch.js`, which downloads lists, is replaced by stubs at build time, see `tools/shield/build_lists.mjs`) |
| tldts-experimental | `scripts/shield_engine.js`, `scripts/shield_content.js` | 7.6.4 | MIT | Rémi Berson — https://github.com/remusao/tldts |
| parsel (extended by Ghostery inside `@ghostery/adblocker-extended-selectors`) | `scripts/shield_content.js` | as resolved by Ghostery 2.20.3 | MIT | Lea Verou — https://github.com/LeaVerou/parsel (license header kept in the file) |
| @remusao/smaz, small, guess-url-type (Ghostery dependencies) | `scripts/shield_engine.js` | as resolved by Ghostery 2.20.3 | MIT | Rémi Berson — https://github.com/remusao |

Apache-2.0 components require that a copy of the Apache License 2.0 accompanies redistributed copies:
https://www.apache.org/licenses/LICENSE-2.0
The MPL-2.0 text: https://www.mozilla.org/MPL/2.0/

## Marquis Shield filter lists

Shield ships these community filter lists, converted at build time (`tools/shield`) into browser rules: DNR
rulesets (`shield/rulesets/`), cosmetic engines (`shield/cosmetic/`) and scriptlet data (`shield/scriptlets/`).
Each converted file is an adaptation of its list and is distributed under that list's license. Version, download
date and checksum of every list are in `shield/catalog.json`.

- CC BY-SA lists: the adaptations are licensed CC BY-SA 3.0 (https://creativecommons.org/licenses/by-sa/3.0/).
- GPL-3.0 lists: the source text that was converted ships next to the result in `shield/sources/`, and the
  license text in `shield/licenses/GPL-3.0.txt`. For those lists, the generated `shield/scriptlets/<list>.js`
  file (Marquis scriptlet code plus the list's data) is distributed under GPL-3.0 as a whole. The pre-merged
  engines `shield/cosmetic/preset_*.bin` combine the lists of a mode and carry the licenses of all of them.

| List | Shipped as | License | Attribution — source |
|---|---|---|---|
| EasyList | `shield/rulesets/shield_easylist.json` and the matching `shield/cosmetic`/`shield/scriptlets` files | CC BY-SA 3.0 (dual-licensed GPL-3.0+ / CC BY-SA 3.0+; used under CC BY-SA) | The EasyList authors (https://easylist.to/) — https://easylist.to/easylist/easylist.txt |
| EasyPrivacy | `shield/rulesets/shield_easyprivacy.json` and the matching `shield/cosmetic`/`shield/scriptlets` files | CC BY-SA 3.0 (dual-licensed GPL-3.0+ / CC BY-SA 3.0+; used under CC BY-SA) | The EasyList authors (https://easylist.to/) — https://easylist.to/easylist/easyprivacy.txt |
| uBlock filters | `shield/rulesets/shield_ubo_filters.json` and the matching `shield/cosmetic`/`shield/scriptlets` files | GPL-3.0 (source: `shield/sources/shield_ubo_filters.txt`) | uBlock Origin filter authors (https://github.com/uBlockOrigin/uAssets) — https://ublockorigin.github.io/uAssets/filters/filters.txt |
| uBlock filters - Privacy | `shield/rulesets/shield_ubo_privacy.json` and the matching `shield/cosmetic`/`shield/scriptlets` files | GPL-3.0 (source: `shield/sources/shield_ubo_privacy.txt`) | uBlock Origin filter authors (https://github.com/uBlockOrigin/uAssets) — https://ublockorigin.github.io/uAssets/filters/privacy.txt |
| uBlock filters - Badware risks | `shield/rulesets/shield_ubo_badware.json` and the matching `shield/cosmetic`/`shield/scriptlets` files | GPL-3.0 (source: `shield/sources/shield_ubo_badware.txt`) | uBlock Origin filter authors (https://github.com/uBlockOrigin/uAssets) — https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/badware.txt |
| uBlock filters - Unbreak | `shield/rulesets/shield_ubo_unbreak.json` and the matching `shield/cosmetic`/`shield/scriptlets` files | GPL-3.0 (source: `shield/sources/shield_ubo_unbreak.txt`) | uBlock Origin filter authors (https://github.com/uBlockOrigin/uAssets) — https://ublockorigin.github.io/uAssets/filters/unbreak.txt |
| uBlock filters - Quick fixes | `shield/rulesets/shield_ubo_quick_fixes.json` and the matching `shield/cosmetic`/`shield/scriptlets` files | GPL-3.0 (source: `shield/sources/shield_ubo_quick_fixes.txt`) | uBlock Origin filter authors (https://github.com/uBlockOrigin/uAssets) — https://ublockorigin.github.io/uAssets/filters/quick-fixes.txt |
| uBlock filters - Resource abuse | `shield/rulesets/shield_ubo_resource_abuse.json` and the matching `shield/cosmetic`/`shield/scriptlets` files | GPL-3.0 (source: `shield/sources/shield_ubo_resource_abuse.txt`) | uBlock Origin filter authors (https://github.com/uBlockOrigin/uAssets) — https://ublockorigin.github.io/uAssets/filters/resource-abuse.txt |
| AdGuard Base | `shield/rulesets/shield_adguard_base.json` and the matching `shield/cosmetic`/`shield/scriptlets` files | GPL-3.0 (source: `shield/sources/shield_adguard_base.txt`) | AdGuard filter authors (https://github.com/AdguardTeam/AdguardFilters) — https://filters.adtidy.org/extension/ublock/filters/2_without_easylist.txt |
| EasyList Cookie | `shield/rulesets/shield_easylist_cookie.json` and the matching `shield/cosmetic`/`shield/scriptlets` files | CC BY 3.0 | Fanboy and the EasyList authors (https://easylist.to/) — https://secure.fanboy.co.nz/fanboy-cookiemonster.txt |
| Fanboy's Annoyance | `shield/rulesets/shield_fanboy_annoyance.json` and the matching `shield/cosmetic`/`shield/scriptlets` files | CC BY 3.0 | Fanboy and the EasyList authors (https://easylist.to/) — https://secure.fanboy.co.nz/fanboy-annoyance.txt |
| Fanboy's Social | `shield/rulesets/shield_fanboy_social.json` and the matching `shield/cosmetic`/`shield/scriptlets` files | CC BY-SA 3.0 (dual-licensed GPL-3.0+ / CC BY-SA 3.0+; used under CC BY-SA) | The EasyList authors (https://easylist.to/) — https://easylist.to/easylist/fanboy-social.txt |
| AdGuard Annoyances | `shield/rulesets/shield_adguard_annoyances.json` and the matching `shield/cosmetic`/`shield/scriptlets` files | GPL-3.0 (source: `shield/sources/shield_adguard_annoyances.txt`) | AdGuard filter authors (https://github.com/AdguardTeam/AdguardFilters) — https://filters.adtidy.org/extension/ublock/filters/14.txt |
| AdGuard Cookie Notices | `shield/rulesets/shield_adguard_cookies.json` and the matching `shield/cosmetic`/`shield/scriptlets` files | GPL-3.0 (source: `shield/sources/shield_adguard_cookies.txt`) | AdGuard filter authors (https://github.com/AdguardTeam/AdguardFilters) — https://filters.adtidy.org/extension/ublock/filters/18.txt |
| EasyList Germany | `shield/rulesets/shield_easylist_germany.json` and the matching `shield/cosmetic`/`shield/scriptlets` files | CC BY-SA 3.0 (dual-licensed GPL-3.0+ / CC BY-SA 3.0+; used under CC BY-SA) | The EasyList authors (https://easylist.to/) — https://easylist.to/easylistgermany/easylistgermany.txt |
| EasyList Italy | `shield/rulesets/shield_easylist_italy.json` and the matching `shield/cosmetic`/`shield/scriptlets` files | CC BY-SA 3.0 (dual-licensed GPL-3.0+ / CC BY-SA 3.0+; used under CC BY-SA) | The EasyList authors (https://easylist.to/) — https://easylist-downloads.adblockplus.org/easylistitaly.txt |
| EasyList Spanish | `shield/rulesets/shield_easylist_spanish.json` and the matching `shield/cosmetic`/`shield/scriptlets` files | CC BY-SA 3.0 (dual-licensed GPL-3.0+ / CC BY-SA 3.0+; used under CC BY-SA) | The EasyList authors (https://easylist.to/) — https://easylist-downloads.adblockplus.org/easylistspanish.txt |
| EasyList Dutch | `shield/rulesets/shield_easylist_dutch.json` and the matching `shield/cosmetic`/`shield/scriptlets` files | CC BY-SA 3.0 (dual-licensed GPL-3.0+ / CC BY-SA 3.0+; used under CC BY-SA) | The EasyList authors (https://easylist.to/) — https://easylist-downloads.adblockplus.org/easylistdutch.txt |
| EasyList China | `shield/rulesets/shield_easylist_china.json` and the matching `shield/cosmetic`/`shield/scriptlets` files | CC BY-SA 3.0 (dual-licensed GPL-3.0+ / CC BY-SA 3.0+; used under CC BY-SA) | The EasyList authors (https://easylist.to/) — https://easylist-downloads.adblockplus.org/easylistchina.txt |

## Marquis Shield tracker data

`shield/trackers.json` names the company or service behind a blocked domain and its category (advertising, site
analytics, social media, CDN, ...). It is an adaptation of AdGuard companiesdb (`dist/trackers.json` and
`dist/companies.json`) by AdGuard Software Ltd and contributors — https://github.com/AdguardTeam/companiesdb —
licensed CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/). AdGuard notes that this data was
originally derived from the WhoTracks.me database by Ghostery. Changes: only the service name, category and company
name are kept, keyed by domain; the categories of some domains are corrected by Marquis
(`tools/shield/tracker_overrides.json`: error monitoring as diagnostics, bot checks as security, consent tools as
consent, identity graphs as cross-site tracking, fingerprinting services as fingerprinting). The adaptation, those
corrections included, is distributed under CC BY-SA 4.0. The data date is the file's `updated` field.

The file ships with the extension; Shield looks domains up locally and never sends them anywhere. To update it, run
`npm run trackers` in `tools/shield` (it downloads the two companiesdb files and rewrites `shield/trackers.json`;
`npm run trackers:offline` reuses the last download), then rebuild the extension.

Written for Marquis (not third-party): the scriptlets (`tools/shield/scriptlets.js`), the neutral redirect files
(`shield/redirects/`), the IMA SDK stand-in (`tools/shield/surrogates/google-ima3.js`, shipped as
`shield/redirects/google-ima3.js`, written from Google's public IMA API reference), the Marquis video rulesets
(`shield/rulesets/shield_marquis_video*.json`), the cosmetic content script source (`tools/shield/content.js`)
and the video guard (`scripts/shield_video.js`).

Build-time tools, used to produce the files above and **not** shipped in the extension: `@adguard/dnr-converter`
(GPL-3.0), `@adguard/agtree` (MIT), esbuild (MIT).

Image assets in `img/` (the GIF collage and `neoncat.gif`) are not covered here; their source and license
must be confirmed by the project owner before public distribution.
