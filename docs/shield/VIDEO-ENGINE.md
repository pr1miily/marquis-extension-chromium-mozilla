# Marquis Shield — universal video ad protection (Phase 8)

2026-12-02, after the reliability hardening on top of `e42bcbc`. Not committed.

Video protection is one engine for every site. Platform adapters (YouTube, Twitch, Dailymotion and others) are added
only where a site needs them.

**Status labels**

| Label | Meaning |
|---|---|
| Fully verified | Fixture and live tests show the ad handling working |
| Partially supported | Fixture-verified; live, only the player and normal playback were confirmed (no ad appeared) |
| Detection only | Reports, never acts |
| Not removable | The ads are part of the stream |
| Untested | Not checked on the live site |

Nothing is marked **Fully verified**: no ad appeared during the live checks.

## 1. Layers

| Layer | What it does | Where |
|---|---|---|
| 1. Network | The filter lists block video-ad servers, VAST/VMAP calls and ad SDKs. Media CDNs, manifests and segments are never targeted by Marquis rules. A blocked video-ad request is recorded as **network-blocked** (a request, not an ad). | Lists (DNR), `background.js` `videoAdRequest` |
| 2. Detection | A media event starts the engine on a playing `<video>`. It finds the player through a platform adapter (by host), a framework adapter (by player element), or the nearest wrapper (generic). | `scripts/shield_video.js` |
| 3. Cosmetic | The lists' hiding rules remove ad slots and overlays. The engine never hides a player, a video or its content. | Ghostery engine (`shield_content.js`) |
| 4. Scriptlets and SDKs | The lists' scriptlets prune ad data and stop ad checks in the page world. The IMA stand-in answers the IMA SDK (**sdk-replaced**). GPT, AdSense and Amazon stand-ins cover display SDKs. | `shield/scriptlets/`, `shield/redirects/` |
| 5. Adapters | One module per platform or framework, each with: identification, ad state, Skip control, overlay, anti-adblock, delivery type, declared capabilities and limits. | `scripts/video/adapters/*.js` |

## 2. Execution contexts and browsers

- **Isolated world.** The engine, the registry and the adapters run in the content script's isolated world, in every frame, at `document_start`. The page cannot see them or reach extension APIs through them.
- **Page world.** Only the filter lists' scriptlets run in the page's own world, where they must intercept `fetch`, `XMLHttpRequest` and `JSON.parse`. They receive no extension data.
- **Cross-origin player frames** (YouTube or Dailymotion embeds, IMA frames) run their own copy of the engine. Nothing reaches into a frame it does not run in. The IMA Skip button lives in Google's frame and is not clicked from the page (Video.js and IMA limitation).
- **Dynamic and lazy players** are found when they first play (media events are caught at the document).
- **Several players** on one page each keep their own state.
- **In-page navigation:** an adapter's navigation event (YouTube `yt-navigate-finish`) or a new source (`loadstart`) starts the player's state over.
- **Same behaviour in Chrome, Brave and Firefox.** The only difference is network-side reporting: Firefox reports only blocks it can attribute to a Shield list (host-level rules, or exact attribution with the optional feedback permission). A video-ad request blocked by a path-only rule is therefore not reported in Firefox (it is still blocked).

## 3. Generic fallback (unknown players)

**An ad counts as confirmed only when one of these holds:**

- a known ad class on the player: `ad-showing`, `ad-playing`, `vjs-ad-playing`, `jw-flag-ads` and similar;
- a visible IMA layer covering at least half of the video;
- an ad label with its countdown inside the player (for example "Ad 0:15").

**Only while an ad is confirmed** (and auto-skip is on), the engine clicks a visible "Skip" or "Skip ad" button inside that player. It never clicks "Skip intro", "Next" or "Continue".

**When no ad is confirmed, it does nothing.** It never seeks, speeds up, mutes, pauses or hides anything.

**What it reports:**

- skipped, or unsuccessful (the ad played), when the ad state ends;
- player errors, as **compat**.

## 4. Ad delivery

| Delivery | Handling |
|---|---|
| Client-side (CSAI): YouTube, Dailymotion, JW Player, Video.js, Plyr, Shaka with IMA | Network blocking, the SDK stand-in, scriptlets, then the player's own Skip control during a confirmed ad |
| Server-side (SSAI): Twitch, many live and TV streams, Shaka with DAI | Reported as **not removable**. The stream is never cut or edited: nothing separates the ad segment from the content safely. |
| Hybrid | Each part is handled as above. No stream manipulation. |
| Sponsored posts (Facebook, Instagram) | **Detected** only |

## 5. Outcomes, kept apart

Each outcome is counted separately in Statistics and in the Video Protection activity. None is added to blocked requests or counted as "ads blocked".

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

"Ad data removed" is not reported: the lists' `json-prune` scriptlets run in the page world and do not report back.

## 6. Scriptlet audit

- **Added** (Marquis-written from the documented filter syntax):
  - `no-fetch-if` / `prevent-fetch`: a matching `fetch` gets an empty successful answer;
  - `no-xhr-if` / `prevent-xhr`: a matching XHR completes empty without being sent.
  - 1,213 list filters that were unsupported now apply.
- **Still not implemented** (reasons):
  - `adjust-setTimeout` / `adjust-setInterval` / `nano-sib`: they speed up timers, which can fast-forward ad countdowns, and playback must never be accelerated;
  - `trusted-*` response rewrites: trusted-only upstream, rewriting arbitrary page data;
  - `set-cookie` / `set-local-storage-item` (mostly consent): consent is excluded on purpose;
  - `m3u-prune` (SSAI manifest editing): not implemented, because a wrong cut corrupts playback;
  - `rmnt`, `remove-class`, `remove-attr`, `aost` and others: not video-specific, left for later.

## 7. Capability matrix

The Shield page (Video Protection) shows the same matrix from the adapters' own declarations.

**What each player gets:**

| Site or player | Detection | Network | Overlay | Ad state | Skip | SDK | Anti-adblock |
|---|---|---|---|---|---|---|---|
| YouTube | Player element | Lists | Close button | `ad-showing` | Own Skip | Lists prune player data | Wall detected |
| Twitch | Player element | Lists | — | Ad label | — (SSAI) | — | — |
| Dailymotion | Player element, inside its frame | Lists | Generic | Generic | Generic (confirmed only) | IMA stand-in | — |
| Vimeo | Player element | Lists | Generic | Generic | Generic | IMA stand-in if used | — |
| Facebook | Post around the video | Lists | — | "Sponsored" | — | — | — |
| Instagram | Post around the video | Lists | — | "Sponsored" | — | — | — |
| JW Player | Player element | Lists (VAST) | — | `jw-flag-ads` | Own Skip | IMA stand-in | — |
| Video.js | Player element | Lists (VAST) | — | `vjs-ad-playing` | Generic | IMA stand-in | — |
| Plyr | Player element | Lists | — | IMA layer | Generic | IMA stand-in | — |
| Shaka Player | Player element | Lists | — | Ad counter | Own Skip | IMA stand-in (CSAI) | — |
| hls.js / dash.js (no UI) | Generic (the `<video>`) | Lists | — | Generic | Generic | — | — |
| Any other player | Generic | Lists | — | Generic | Generic (confirmed only) | IMA stand-in | — |

**Status and evidence:**

| Site or player | Status | Fixture evidence | Live evidence |
|---|---|---|---|
| YouTube | Partially supported | Ad state, Skip, overlay close, wall (Stage 5) | Firefox: plays. Chrome and Brave: blocked by Google's automated-traffic check (`google.com/sorry`). Embed: player found, playback did not start. |
| Twitch | Not removable | Ads reported as not removable | Plays in all three browsers; no stream ad appeared |
| Dailymotion | Partially supported | Generic | Plays in all three browsers. Chrome: IMA SDK answered by the stand-in on the live site. |
| Vimeo | Partially supported (generic) | Generic | Chrome (visible browser): plays. Brave and Firefox: player found, autoplay did not start. |
| Facebook | Detection only | Sponsored video detected | Untested (needs a signed-in session) |
| Instagram | Detection only | Untested | Untested (needs a signed-in session) |
| JW Player | Partially supported | Own Skip clicked | Untested (demo host does not resolve from this machine) |
| Video.js | Partially supported | Ad state, played to the end | videojs.org plays in all three browsers (no ads there) |
| Plyr | Partially supported | IMA-layer ad state | plyr.io plays in all three browsers; no ad appeared |
| Shaka Player | Partially supported | Ad counter, own Skip | Chrome: IMA SDK replaced and a video-ad request blocked on the demo page. Playback needs an asset chosen by hand. |
| hls.js / dash.js | Untested | — | Untested |
| Generic engine | Partially supported | All fixture checks below | — |

## 8. Tests

**`e2e_video.mjs`** (fixtures): 14/14 in Chrome, Brave and Firefox (2026-12-02). Checks:

- a custom wrapper, an IMA layer and a dynamically inserted player;
- several players on one page;
- "Skip intro" and a plain "Skip" left alone when no ad is confirmed;
- a non-skippable ad reported as played;
- auto-skip off: the ad is reported and nothing is clicked;
- per-site video off: nothing is done or reported;
- JW Player, Video.js, Shaka and Plyr adapters;
- a cross-origin player frame;
- Twitch SSAI;
- a blocked VAST request (`network-blocked`), the IMA stand-in (`sdk-replaced`), and statistics keys kept apart.

**`live_video.mjs`** visited the real sites in Chrome, Brave and Firefox:

- it starts playback muted, as an autoplay would;
- it records whether a video was found, how far playback moved, any ad state seen, and Shield's video activity;
- results are in `tools/shield-poc/live_video_<browser>.json` (not committed) and summarised in section 7.

In the Firefox live run, the script's extension-page messages returned nothing, so Firefox's per-tab blocked counts were not collected. Playback results are complete.

**Earlier suites still pass:** Stage 5 (video guard, IMA stand-in) and `e2e_shield2` (Facebook adapter, stand-ins). See SHIELD2-REPORT section 13 for the regression table.

## 9. Performance

- **Nothing runs until a `<video>` plays.** The engine only listens for media events at the document, so pages without video do no work.
- **No polling.** `timeupdate` is throttled to once per 400 ms per video. Each player gets one `MutationObserver`, watching only its own `class` attribute (at most 20 per page). It is disconnected when the player leaves the page.
- **Generic label search** looks at no more than 300 elements per check, and only for players no adapter knows.
- **State per player** is kept in a `WeakMap` and reset on a new source or in-page navigation, so old players leave nothing behind.

## 10. Limitations

- **No live ad seen.** Live skipping and overlay closing are unverified on every site.
- **YouTube** could not be checked live in Chrome or Brave: Google blocks automated browsers from this connection.
- **Facebook and Instagram** need a signed-in session; they are untested live.
- **SSAI** is never removed. Twitch and other in-stream ads are only reported.
- **IMA's own UI is cross-origin.** Its Skip button cannot be clicked, so IMA ads the stand-in does not prevent play to the end.
- **Ad data removal is not reported** (see section 5).
- **Firefox** does not report path-only network blocks (see section 2).
