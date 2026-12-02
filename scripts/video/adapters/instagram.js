// Instagram: sponsored reels and feed videos. Observe only.
MarquisVideo.register({
    name: 'instagram', label: 'Instagram', kind: 'platform', hosts: /(^|\.)instagram\.com$/,
    player: 'article, [role="presentation"]', adText: /^Sponsored$/, detectOnly: true, delivery: 'in-feed',
    capabilities: { detection: 'Post around the video', network: 'Filter lists', overlay: 'None', adState: '"Sponsored" label',
        skip: 'None', sdk: 'None', antiAdblock: 'None' },
    limits: 'Detection only. Needs a signed-in session to test.',
});
