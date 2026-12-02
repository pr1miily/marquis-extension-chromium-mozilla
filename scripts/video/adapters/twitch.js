// Twitch: ads are inserted into the live stream on the server (SSAI). They cannot be told apart from the stream
// safely, so they are reported and left alone.
MarquisVideo.register({
    name: 'twitch', label: 'Twitch', kind: 'platform', hosts: /(^|\.)twitch\.tv$/,
    player: '.video-player, [data-a-target="video-player"]',
    adInside: '[data-a-target="video-ad-label"], [data-a-target="video-ad-countdown"]', serverSide: true, delivery: 'ssai',
    capabilities: { detection: 'Player element', network: 'Filter lists', overlay: 'None', adState: 'Ad label in the player',
        skip: 'None (no Skip in stream ads)', sdk: 'None', antiAdblock: 'None' },
    limits: 'Stream ads are part of the video stream: reported as not removable.',
});
