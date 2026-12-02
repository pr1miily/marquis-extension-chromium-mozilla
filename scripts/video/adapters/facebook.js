// Facebook: sponsored videos are posts of their own, and in-stream ads have no Skip control. Observe only.
MarquisVideo.register({
    name: 'facebook', label: 'Facebook', kind: 'platform', hosts: /(^|\.)facebook\.com$/,
    player: '[role="article"], [data-pagelet^="FeedUnit"], [data-video-id]', adText: /^(Sponsored|Ad)$/, detectOnly: true, delivery: 'in-feed',
    capabilities: { detection: 'Post around the video', network: 'Filter lists', overlay: 'None', adState: '"Sponsored" label',
        skip: 'None', sdk: 'None', antiAdblock: 'None' },
    limits: 'Detection only. Markup changes often and needs a signed-in session to test.',
});
