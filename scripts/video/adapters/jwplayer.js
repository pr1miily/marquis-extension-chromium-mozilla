// JW Player (framework used by many publishers). Client-side ads through its VAST/IMA plugins.
MarquisVideo.register({
    name: 'jwplayer', label: 'JW Player', kind: 'framework', player: '.jwplayer', ad: '.jw-flag-ads', skip: '.jw-skip.jw-skippable', delivery: 'csai',
    capabilities: { detection: 'Player element', network: 'Filter lists (VAST)', overlay: 'None', adState: 'jw-flag-ads class',
        skip: 'The player\'s own Skip control', sdk: 'IMA stand-in where IMA is used', antiAdblock: 'None' },
    limits: 'Ads rendered inside an IMA frame are only reachable through the IMA stand-in.',
});
