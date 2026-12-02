// YouTube (and youtube-nocookie embeds, YouTube Kids). Client-side ads: the player element carries ad-showing while an
// ad plays. The filter lists also prune ad data from the player response (json-prune scriptlets in the page world).
MarquisVideo.register({
    name: 'youtube', label: 'YouTube', kind: 'platform', hosts: /(^|\.)(youtube|youtube-nocookie|youtubekids)\.com$/,
    player: '.html5-video-player', ad: '.ad-showing, .ad-interrupting',
    skip: '.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern',
    overlayClose: '.ytp-ad-overlay-close-button', wall: 'ytd-enforcement-message-view-model', navigation: 'yt-navigate-finish',
    delivery: 'csai',
    capabilities: { detection: 'Player element', network: 'Filter lists', overlay: 'Clicks the overlay\'s close button', adState: 'ad-showing class',
        skip: 'The player\'s own Skip button', sdk: 'List scriptlets prune ad data from the player response', antiAdblock: 'Enforcement message detected' },
    limits: 'YouTube changes its player often; unskippable ads play to the end (reported as unsuccessful).',
});
