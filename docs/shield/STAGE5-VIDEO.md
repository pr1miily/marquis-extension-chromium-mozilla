# Marquis Shield — Stage 5: video ad protection

Status: done 2026-12-01; committed in 4a3eb2e (2026-12-02). No UI yet (Stage 8). The activity log feeds the Stage 6 statistics.

> Superseded in part by the universal video engine (Phase 8): adapters, generic fallback, outcomes and the capability matrix are in [VIDEO-ENGINE.md](VIDEO-ENGINE.md).

## Layers (none of them YouTube-only)

1. **Network (every site):**
   - The filter lists block video-ad servers and ad SDKs. Measured in Chrome, Brave and Firefox: 10 of 10 known video-ad endpoints were blocked, and all 5 content controls loaded.
     - Ad endpoints: Google Ad Manager VAST, IMA SDK, DoubleClick in-stream, FreeWheel, SpotX, SpringServe, Teads, Aniview, Connatix, Primis.
     - Content controls: YouTube player, googlevideo stream, video.js, JW Player library, Vimeo player.
2. **IMA SDK stand-in (every site).**
   - **The problem:** blocking Google's IMA ad SDK makes many players stall, because they wait for it before playing. That is why the lists keep the real SDK on about 90 sites.
   - **The stand-in:** Marquis now ships its own (`shield/redirects/google-ima3.js`, written from Google's public API reference). It answers every ad request with "no ad" (AdError 1009), so the player starts the video.
   - **Two Marquis rulesets:**
     - `shield_marquis_video` (Standard, priority 50,000) replaces the lists' blocks and empty-script redirects with the stand-in. It stays below their site exceptions (100,001+) and `$important` blocks, so where list authors keep the real SDK, that still holds.
     - `shield_marquis_video_strict` (Aggressive, 1,500,000) uses the stand-in everywhere and may break some players.
   - 213 list rules that redirect to `google-ima.js` now work too; they were dropped before.
3. **json-prune scriptlets.** `json-prune` and `json-prune-fetch-response` (Marquis-written) bring 166 more list scriptlet filters into use, including the YouTube player-response filters that remove ad placements before the player sees them.
4. **Video guard** (`scripts/shield_video.js`, every frame):
   - **Cost:** nothing until a video plays. It listens for media events at the document and throttles `timeupdate` to one check per 400 ms.
   - **Player adapters:**
     - YouTube (`.ad-showing`, own Skip buttons, overlay close, anti-adblock wall).
     - Twitch (ad label; stream ads are stitched in, so they are reported, not handled).
     - JW Player (`.jw-flag-ads`, `.jw-skip.jw-skippable`).
     - video.js (`.vjs-ad-playing`).
     - Generic: a plain "Skip" / "Skip ad" button inside a player that is in an ad state.
   - **Actions:** it clicks only the player's own Skip control, only while that player reports an ad, once per ad, and closes in-player ad overlays. It never seeks, speeds up, mutes or hides a video.
   - **Log:** every outcome goes to `session.shieldVideoActivity` (newest first, at most 200, host taken from the sender).

## Outcomes (kept separate, never summed)

| Outcome | Meaning |
|---|---|
| `skipped` | The player moved past the ad through its own Skip control |
| `unsuccessful` | The ad played to its end; Marquis did not prevent it |
| `hidden` | An in-player ad overlay was closed |
| `not-removable` | The ad is part of the video stream (server-side insertion) |
| `detected` | An anti-adblock wall or a playback error was seen |

"Blocked" (the ad request never loaded) comes from network observation, which is Stage 6 (Inspector and statistics).

## Settings

- `shieldConfig.video = { enabled, autoSkip }`. Off removes the Marquis video rulesets and the guard; the general lists still block ad servers, because those rules cannot be separated from them.
- Auto-skip off: the guard still logs but never clicks.
- Per-site profile `video: false`: no guard on that site.

## Tests (2026-12-01)

| Suite | Chrome 158 | Brave | Firefox 161 |
|---|---|---|---|
| `e2e_stage5.mjs`: IMA stand-in (Standard plays content, list exception keeps real SDK, Aggressive overrides, video off stalls), skippable ad clicked + logged, unskippable logged as unsuccessful with no seek/speed/mute, normal video untouched, anti-adblock wall, JW Player, Twitch not-removable, per-site off, auto-skip off, endpoint coverage | 16/16 | 16/16 | 16/16 |
| Scriptlet library in `e2e_stage3.mjs` (now 9, incl. json-prune and json-prune-fetch-response) | pass | pass | pass |
| Regression `e2e_stage4/3/2.mjs` | 17/17, 25/25, 18/18 | 17/17, 25/25, 18/18 | 17/17, 26/26, 18/18 |
| `tests/shield.selftest.js`, `tests/shield_custom.selftest.js`, `tests/background.selftest.js` | pass (Node) | | |

- The player tests use pages built to match each player's documented markup, played from a canvas stream; they are not the live sites.
- The test server also listens on port 443, because filters written `||host/path` do not match a URL with a port.

## What this cannot do (honest limits)

- **Server-side ad insertion** (Twitch, many live and TV streams): the ad is part of the same video stream. A browser extension cannot tell it apart reliably, so Marquis reports it (`not-removable`) and does nothing to it.
- **Unskippable ads** that get past the lists and the IMA stand-in play to the end and are logged as `unsuccessful`. There is no seeking or speeding up of video, by design.
- **YouTube** changes its ad delivery often. List filters that use `trusted-replace-xhr-response`, `trusted-rpfr` and similar are still unsupported, so YouTube coverage depends on the subset Marquis implements (`set-constant`, `json-prune`, `json-prune-fetch-response`).
- **Live sites not tested:** YouTube's handling of programmatic clicks on its Skip button is untested here, because tests run on local pages.
- **IMA DAI** (`ima3_dai.js`, used for server-stitched streams) is not replaced, because doing so would break the stream itself.
- **Facebook, Instagram and other feed video ads** are handled only by the lists' hiding and blocking rules; there is no player adapter for them yet.
- **Other SDK stand-ins** are still unavailable: `googlesyndication-adsbygoogle`, `googletagservices-gpt`, `amazon-apstag`, `prebid-ads`. Rules needing them stay dropped (counts in `shield/catalog.json`).
- Edge untested (admin policy); Opera not installed.
