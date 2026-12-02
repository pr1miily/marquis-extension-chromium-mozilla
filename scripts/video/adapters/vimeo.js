// Vimeo: no known ad mechanism in its own player (creator videos carry no ads); embeds on other sites may wrap it in
// an ad-enabled player, which the generic engine handles. Identification only.
MarquisVideo.register({
    name: 'vimeo', label: 'Vimeo', kind: 'platform', hosts: /(^|\.)vimeo\.com$/,
    player: '.vp-player-layout, .vp-video-wrapper, .player', delivery: 'unknown',
    capabilities: { detection: 'Player element', network: 'Filter lists', overlay: 'Generic', adState: 'Generic signals only',
        skip: 'Generic (confirmed ad only)', sdk: 'IMA stand-in if used', antiAdblock: 'None' },
    limits: 'No Vimeo-specific ad handling: none is known to be needed.',
});
