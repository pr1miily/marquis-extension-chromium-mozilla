// Marquis Shield video adapter registry. Each file in scripts/video/adapters/ registers one platform or player
// framework; the universal engine (scripts/shield_video.js) uses a matching adapter and falls back to its own
// conservative generic detection for everything else. Loaded in the content script's isolated world (the page never
// sees it) and by shield.html, which shows the adapters' declared capabilities.
// Adapter fields (all optional except name and kind):
//   name, kind: 'platform' | 'framework', label
//   hosts       RegExp of host names (platforms)
//   player      selector of the player element around the <video>
//   ad          the player element matches this while an ad plays; adInside: an element inside it exists then
//   skip        the player's own Skip control (used only while an ad is confirmed)
//   overlayClose  close button of an in-player ad overlay
//   wall        anti-adblock message element
//   navigation  event name dispatched on window after an in-page (SPA) navigation
//   serverSide  ads are stitched into the stream (report "not removable", never act)
//   detectOnly  sponsored posts / ads without a Skip control: report "detected" once, never act
//   adText      RegExp of an exact label ("Sponsored") that marks an ad post (with detectOnly)
//   delivery    'csai' | 'ssai' | 'hybrid' | 'in-feed' | 'unknown'
//   capabilities { detection, network, overlay, adState, skip, sdk, antiAdblock }   short text for the matrix
//   limits      known limitations, shown on the Shield page
globalThis.MarquisVideo = globalThis.MarquisVideo || (() => {
    const adapters = [];
    function register(a) {
        if (!a || !a.name || !['platform', 'framework'].includes(a.kind) || adapters.some(x => x.name === a.name)) return;
        adapters.push(Object.freeze(a));
    }
    return { adapters, register };
})();
