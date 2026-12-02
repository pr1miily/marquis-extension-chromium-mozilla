// Shaka Player UI (DASH/HLS). Ads through its IMA or server-side (DAI) integrations; the UI shows an ad counter and a
// Skip button of its own while an ad plays.
MarquisVideo.register({
    name: 'shaka', label: 'Shaka Player', kind: 'framework', player: '[data-shaka-player-container], .shaka-video-container',
    adInside: '.shaka-ad-counter, .shaka-ad-info', skip: '.shaka-skip-ad-button', delivery: 'hybrid',
    capabilities: { detection: 'Player element', network: 'Filter lists', overlay: 'None', adState: 'Ad counter shown by the UI',
        skip: 'The UI\'s own Skip button', sdk: 'IMA stand-in for client-side ads', antiAdblock: 'None' },
    limits: 'Server-side (DAI) ads are in the stream and are not removable.',
});
