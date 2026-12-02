# Marquis Shield — universal video ad protection

## Status and labels

**History.** The engine was introduced in commit `65002c2`. The release-readiness pass, committed as `9663913`, fixed four things:

- the player lifecycle;
- the IMA signal;
- the generic wrapper search;
- scriptlet nesting.

It also improved the live checks. A later maintenance change fixes how players are released when their `<video>` moves into another player that stays on the page (section 3, "Reparenting").

Video protection is one engine for every site. Platform adapters exist only where a site needs one.

**Status labels**

| Label | Meaning |
|---|---|
| Fully verified | A real ad was handled and observed, with normal playback preserved |
| Partially supported | Some capabilities are validated, but live ad handling is not yet observed |
| Detection only | Ads can be identified or reported; no removal action exists |
| Not removable | The delivery technology prevents safe separation from the stream |
| Untested | No meaningful validation |

**No platform is "Fully verified":** no real ad appeared in any of the live visits (section 8).

## 1. Layers

| Layer | What it does | Where |
|---|---|---|
| 1. Network | The filter lists block video-ad servers, VAST/VMAP calls and ad SDKs. No Marquis rule targets media CDNs, manifests or segments (live: playback ran on YouTube, Dailymotion, Twitch, Vimeo, Video.js and Plyr with Shield on). A blocked video-ad request is recorded as **network-blocked** (a request, not an ad). | Lists (DNR), `background.js` `videoAdRequest` |
| 2. Detection | A media event starts the engine on a playing `<video>`. It finds the player through a platform adapter (by host), a framework adapter (by player element), or the nearest wrapper (generic). | `scripts/shield_video.js` |
| 3. Cosmetic | The lists' hiding rules remove ad slots and overlays. The engine never hides a player, a video or its content. | Ghostery engine (`shield_content.js`) |
| 4. Scriptlets and SDKs | The lists' scriptlets prune ad data and stop ad checks in the page world. The IMA stand-in answers the IMA SDK (**sdk-replaced**). GPT, AdSense and Amazon stand-ins cover display SDKs. | `shield/scriptlets/`, `shield/redirects/` |
| 5. Adapters | One module per platform or framework: identification, ad state, Skip control, overlay, anti-adblock, delivery type, declared capabilities and limits. | `scripts/video/adapters/*.js` |

## 2. Execution contexts and browsers

- **Isolated world.** The engine, the registry and the adapters run in the content script's isolated world, in every frame, at `document_start`. The page cannot see them or reach extension APIs through them.
- **Status message.** The engine answers `{ action: 'shieldVideoState' }` only to Marquis' own pages (checked by extension ID and extension URL). The tests and the live checks read the tracked players and counters this way.
- **Page world.** Only the lists' scriptlets run in the page's own world, where they must intercept `fetch`, `XMLHttpRequest` and `JSON.parse`.
- **Cross-origin player frames** (YouTube or Dailymotion embeds, IMA frames) run their own copy of the engine. Nothing reaches into a frame it does not run in, so the IMA Skip button inside Google's frame cannot be clicked.
- **Chrome, Brave and Firefox behave the same,** except that Firefox reports only network blocks it can attribute to a Shield list. A path-only rule blocks there but is not reported.

## 3. Player lifecycle

- **The defect (fixed in `9663913`).** Before, each player got a `MutationObserver` on its own `class` attribute, which also had to notice the player's removal. Removing a player does not change its class, so released players kept their observer, and the 20-observer cap could fill up for good.
- **Tracking.** Players are kept in a `Map`, one entry per `<video>`, and released explicitly. Their class observer is disconnected and their state dropped as soon as the player leaves the page or no longer holds its video.
- **Reparenting (fixed after `9663913`).** A `<video>` moved into another player that stays on the page left the old player tracked: it kept its class observer and a stale link to a video it no longer held, and the new player got a second entry for the same video. Moving one video through 25 players left 26 entries and filled the 20-observer cap, so a later player's ad, signalled only by a class change, was missed (reproduced in `e2e_video.mjs` before the fix). Now the removal observer also releases a player that no longer contains its video, and tracking a video releases any other entry for that same video (a video wrapped in place by a new player inside its old wrapper). Ad state does not carry over: the new player starts clean, and the old entry is dropped without a report.
- **Removal detection.** One document-level `childList` observer finds removals. It exists only while at least one player is tracked and stops when the last one is released. On a page without video there are no observers at all.
- **Replacement.** A player that starts showing another `<video>` is released and tracked again. A replaced player element is a new entry.
- **Navigation.** An adapter's navigation event (YouTube `yt-navigate-finish`) releases everything.
- **Observer cap.** The class-observer cap (20) only limits how quickly ad changes are noticed. Players beyond it are still checked on media events, and released players free their slots.
- **IMA ad videos.** The ad `<video>` inside an IMA container is mapped to the content video of its player, so the player's state does not flip between the two.
- **Proof** (`e2e_video.mjs`, counters read from the engine). These checks pass in Chrome, Brave and Firefox:
  - no observers on a page without video;
  - a removal without any class change is released;
  - a removed video is released;
  - a replaced player is tracked once;
  - several players removed at once are all released, and the document observer stops;
  - 30 insert / ad / remove cycles leave nothing tracked and produce exactly one report per ad;
  - a new player is still handled after the churn;
  - repeated YouTube navigations release everything;
  - a video moved between two connected players: the old entry is released at once, the new player is tracked once;
  - detection follows the moved video, and the old player is ignored;
  - moves between adapter types (generic, JW Player, Video.js) and into nested wrappers, including a video wrapped in place by Video.js, keep one entry under the right adapter;
  - removing the old players after a move leaves the new one tracked;
  - 25 moves through new players leave one entry, and a later player still gets a class observer;
  - three players rotating their videos at once: stale entries dropped, then one correct entry per player;
  - one report per ad across all moves, and nothing left tracked at the end.

## 4. Generic fallback (unknown players)

**An ad counts as confirmed only when one of these holds:**

- a known ad class on the player: `ad-showing`, `ad-playing`, `vjs-ad-playing`, `jw-flag-ads` and similar;
- **an IMA ad `<video>` actually playing** (not paused or ended, with data) over at least half of the content video;
- an ad label with its countdown inside the player ("Ad 0:15").

**Tightened in `9663913`:** an IMA container that is present and sized but plays nothing (SDK loaded, no ad served) is **not** an ad. Before, a visible container was enough. There is a fixture for both cases.

**Wrapper search fixed:** it measured the current element instead of its parent before climbing, so sibling players inside one container merged into one tracked player. It now climbs only while the parent is about the video's size and holds no other video.

**What it does:**

- Only during a confirmed ad, with auto-skip on, it clicks a visible "Skip" or "Skip ad" button inside that player. "Skip intro", "Next" and "Continue" are never clicked.
- Without a confirmed ad it does nothing. It never seeks, speeds up, mutes, pauses or hides anything.
- A loaded ad SDK on its own is never treated as an ad.

**No new selectors were added** to raise the support count. The live demo sites for Video.js and Plyr now use new "media-skin" markup that the adapters do not target; the generic engine handled them.

## 5. Ad delivery

| Delivery | Handling |
|---|---|
| Client-side (CSAI) | Network blocking, the SDK stand-in, scriptlets, then the player's own Skip control during a confirmed ad |
| Server-side (SSAI): Twitch, many live and TV streams, Shaka with DAI | Reported as **not removable**. The stream is never cut or edited. |
| Hybrid | Each part is handled as above |
| Sponsored posts (Facebook, Instagram) | **Detected** only |

## 6. Outcomes, kept apart

Each outcome is counted separately, never added to blocked requests, and never called "ads blocked".

| Outcome | Meaning |
|---|---|
| `network-blocked` | A video-ad request was blocked (a request, not an ad) |
| `sdk-replaced` | The IMA SDK was answered by the stand-in |
| `skipped` | The player's own Skip control moved past the ad |
| `overlay-removed` | An in-player ad overlay was closed |
| `detected` | Identified, not removed |
| `not-removable` | The ad is in the stream |
| `unsuccessful` | The ad played |
| `compat` | An anti-adblock wall or a player error |

"Ad data removed" is not reported: the `json-prune` scriptlets run in the page world and do not report back.

## 7. Scriptlets and network audit

- **`no-fetch-if` / `prevent-fetch` and `no-xhr-if` / `prevent-xhr`** (Marquis-written):
  - A request that does not match keeps its original behaviour: the same method and options, the real answer, and its promise or events. Only matching requests get an empty 200.
  - **Fixed in `9663913`:** several filters on one page now share one wrapper instead of nesting proxies. `no-xhr-if` answers each `responseType` with the right empty value (JSON and document `null`, `Blob`, `ArrayBuffer`). A malformed request falls through to the original.
  - Covered by `tests/scriptlets.selftest.mjs`: 16 checks, including unmatched pass-through, `Request` objects, the method filter, an invalid regex that matches nothing, and no nesting.
- **`json-prune` / `json-prune-fetch-response`:** unchanged, used by the lists for YouTube player-response pruning.
- **Not implemented:**
  - `adjust-setTimeout` / `nano-sib`: they speed up timers;
  - `trusted-*` response rewrites;
  - consent `set-cookie`;
  - `m3u-prune`: it edits stream manifests, and a wrong cut corrupts playback.
- **DNR.** Marquis' video rulesets redirect the IMA SDK only:
  - Standard: priority 50,000, below the lists' site exceptions;
  - Aggressive: 1,500,000;
  - user filters (4,000,000), Focus (14,000,000) and the Website Blocklist (14,500,000) stay above them.

## 8. Platform results

Live visits ran on 2026-12-02 with `tools/shield-poc/live_video.mjs`, Standard mode, video protection and auto-skip on. The test itself started playback, muted. "Adapter identified" means the engine running on that live page reported that adapter for the player.

| Platform / Player | Detection (live) | Actual ad blocking (live) | Normal playback (live) | Browser coverage | Fixture | Status |
|---|---|---|---|---|---|---|
| YouTube | Adapter identified | No ad served in 9 visits (3 videos × 3 browsers); not observed | 32–42 s | Chrome 158, Brave 158, Firefox 161 | Ad state, Skip, overlay, wall, SPA release | Partially supported |
| YouTube embed (nocookie) | Adapter identified in the embed frame | Not observed | Did not start (embedding restricted for that video) | All three | — | Partially supported |
| Twitch | Adapter identified | No stream ad appeared; SSAI would be reported | 40 s | All three | Not removable (fixture) | Not removable |
| Dailymotion | Adapter identified in its player frame | **IMA SDK replaced live** (Chrome, Firefox); no ad served | 31–41 s | All three | Generic | Partially supported |
| Vimeo | Adapter identified | No known ad mechanism | Chrome 18 s; Brave and Firefox: autoplay did not start | All three | Generic | Partially supported |
| Shaka Player (demo) | Adapter identified | **IMA SDK replaced and video-ad requests blocked live** (Chrome, Firefox) | Not started (the demo needs an asset chosen by hand) | All three | Ad counter, own Skip | Partially supported |
| Video.js (videojs.org) | Generic (site uses new markup) | No ads on the site | 20 s | All three | Classic `.video-js` ad state | Partially supported (adapter untested live) |
| Plyr (plyr.io) | Generic (site uses new markup) | No ads on the site | 20 s | All three | IMA ad video | Partially supported (adapter untested live) |
| JW Player | — | — | — | Demo host does not resolve from this machine | Own Skip | Untested (live) |
| Facebook | — | — | — | Login required; no signed-in session in the test browsers | Sponsored detected | Detection only (untested live) |
| Instagram | — | — | — | Login required | — | Detection only (untested live) |
| hls.js / dash.js | — | — | — | No dedicated live page tested | Generic only | Untested |
| Generic engine | Identified on videojs.org, plyr.io and a second Dailymotion video | — | — | All three | Full fixture set (section 9) | Partially supported |

**What "not observed" means:**

- No ad was encountered on any site, so skipping, overlay removal and anti-adblock handling are not shown working live.
- A site that loads and plays is not proof that its ads are blocked.
- Automated-traffic and consent screens are recorded, never bypassed. None appeared in the final runs; an earlier Chrome/Brave run got YouTube's `google.com/sorry` page.

## 9. Tests

**`e2e_video.mjs`** (fixtures): 36/36 in Chrome, Brave and Firefox. On top of the earlier 14 checks, it adds:

- an IMA container with no ad playing, left alone;
- an IMA ad video really playing (a canvas stream), skipped;
- the lifecycle and reparenting checks in section 3 (the status message names each tracked player and its video by element id, so the checks can compare the engine's links with the page).

**`live_video.mjs`** records, for each visit:

- browser and version, the final URL, and automated-traffic, consent and login screens;
- the video elements and the player and adapter per frame;
- playback progress (summed between samples, restarts counted separately);
- blocked requests, ad requests blocked and SDK replaced;
- ad state seen, detected, skipped, overlay removed and ad played;
- anti-adblock warnings, and "no ad encountered".

Results are saved in `tools/shield-poc/live_video_<browser>*.json` (not committed).

## 10. Manual validation (real ads)

Automated visits rarely get ads. Validate by hand with a normal signed-in browser profile and the built extension loaded (`dist/chrome` or `dist/firefox`).

**Settings:** Marquis Shield → Overview, Standard mode, Video ad protection on. Video Protection → "Skip ads with the player's Skip button" on.

| Website | Browser | Scenario | What to check | How to report |
|---|---|---|---|---|
| youtube.com: several monetised videos, watched past a mid-roll point | Chrome, then Firefox | Pre-roll, mid-roll, skippable, non-skippable | Skippable ads: the Skip button is pressed as soon as it appears. Non-skippable ads play (reported "Unsuccessful (played)"). The video then plays normally. | Shield page → Video Protection → Recent video activity: copy the rows (site, player, result) and note the browser version |
| youtube.com (same session) | Any | Overlay or banner, anti-adblock message | An overlay closes ("Overlay removed"); a wall shows as "Compatibility warning" | Same, plus a screenshot of a wall if one appears |
| dailymotion.com video | Chrome, Firefox | Pre-roll | "SDK replaced" or "Network blocked" rows, and whether an ad still played | Activity rows, plus whether an ad was visible |
| twitch.tv live channel, watched 10+ minutes | Any | Stream ad | "Not removable" row; the stream keeps playing | Activity row |
| facebook.com feed, signed in | Chrome | Sponsored video | "Detected" row; nothing is clicked or hidden | Activity row |
| instagram.com reels, signed in | Chrome | Sponsored reel | "Detected" row | Activity row |
| A news site with a JW Player or Video.js player (for example a publisher's video article) | Any | Pre-roll | Skip clicked, or ad played; video then plays | Activity rows and the site address |

If something breaks, use Shield → Repair on that tab and include what it lists.

## 11. Performance

- **Pages without video** do nothing: media listeners only, no observers (counter-checked).
- **No polling.** `timeupdate` is throttled to once per 400 ms per video.
- **Removal observer:** one document `childList` observer, only while players are tracked. Its callback ignores mutation batches without removed nodes; otherwise it checks each tracked player with `isConnected` and `contains()` (no layout).
- **Class observers:** one per player, at most 20, released with the player.
- **Generic label search:** no more than 300 elements per check, and only for players without adapter markup.
- **Storage:** the video activity log is capped at 200 entries per session.

## 12. Limitations

- **No real ad was observed live,** so ad skipping, overlay removal and anti-adblock handling on real sites are unverified.
- **Facebook and Instagram:** untested live (login).
- **JW Player:** untested live (demo host unreachable from this machine).
- **Adapters for current Video.js and Plyr markup:** untested live, because the official sites moved to new markup.
- **IMA in iframes and VPAID:** ads rendered in cross-origin iframes cannot be seen or skipped from the page.
- **SSAI** is reported, never removed.
- **Reparenting is proven on fixtures only.** How real players move their `<video>` (miniplayers, theatre mode, picture-in-picture wrappers) was not observed live.
- **Firefox** reports only network blocks it can attribute to a Shield list.
