// Plyr: ads only through its IMA-based ads option (a .plyr__ads layer holding the IMA container).
MarquisVideo.register({
    name: 'plyr', label: 'Plyr', kind: 'framework', player: '.plyr', delivery: 'csai',
    capabilities: { detection: 'Player element', network: 'Filter lists', overlay: 'None', adState: 'Visible IMA layer (generic signal)',
        skip: 'Generic (confirmed ad only)', sdk: 'IMA stand-in', antiAdblock: 'None' },
    limits: 'Ad state comes from the generic IMA signal only.',
});
