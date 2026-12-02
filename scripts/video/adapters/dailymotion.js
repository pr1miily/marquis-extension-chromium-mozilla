// Dailymotion: client-side ads in its own player (the player itself often runs in a geo.dailymotion.com frame, where
// this content script also runs). Ad requests are blocked by the lists; ad state uses the generic signals.
MarquisVideo.register({
    name: 'dailymotion', label: 'Dailymotion', kind: 'platform', hosts: /(^|\.)dailymotion\.com$/,
    player: '[class*="dmp_Player"], #player, .player', delivery: 'csai',
    capabilities: { detection: 'Player element (also inside its player frame)', network: 'Filter lists', overlay: 'Generic', adState: 'Generic signals only',
        skip: 'Generic (confirmed ad only)', sdk: 'IMA stand-in where the player uses IMA', antiAdblock: 'None' },
    limits: 'No Dailymotion-specific ad markup is relied on (it changes); ads the lists miss are left alone unless confirmed.',
});
