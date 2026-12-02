// Video.js with its ads plugins (videojs-contrib-ads, videojs-ima).
MarquisVideo.register({
    name: 'videojs', label: 'Video.js', kind: 'framework', player: '.video-js', ad: '.vjs-ad-playing, .vjs-ad-loading', delivery: 'csai',
    capabilities: { detection: 'Player element', network: 'Filter lists (VAST)', overlay: 'None', adState: 'vjs-ad-playing class',
        skip: 'Generic (confirmed ad only)', sdk: 'IMA stand-in for videojs-ima', antiAdblock: 'None' },
    limits: 'The IMA Skip button lives in a cross-origin frame and cannot be clicked from here.',
});
