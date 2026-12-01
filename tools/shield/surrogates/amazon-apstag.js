// Marquis Shield stand-in for Amazon Publisher Services (c.amazon-adsystem.com/aax2/apstag.js), written for Marquis
// from the public apstag API. Used where a filter list redirects apstag.js: init and fetchBids keep working, and
// fetchBids calls back with no bids, as apstag does when no bidder answers, so the page's ad-server call goes on.
(function () {
    'use strict';
    const w = window;
    if (w.apstag && w.apstag.__marquis) return;
    const queued = w.apstag && Array.isArray(w.apstag._Q) ? w.apstag._Q.slice() : [];
    const noop = function () {};
    const apstag = {
        __marquis: true, _Q: [],
        init: noop, setDisplayBids: noop, deleteId: noop, rpa: noop, upa: noop, dpa: noop,
        targetingKeys: () => [],
        fetchBids(config, callback) { if (typeof callback === 'function') setTimeout(() => { try { callback([]); } catch (e) { /* page callback */ } }, 0); },
    };
    w.apstag = apstag;
    // The page's queue stub records [method code, arguments]: 'i' = init, 'f' = fetchBids.
    for (const entry of queued) {
        const fn = Array.isArray(entry) && apstag[{ i: 'init', f: 'fetchBids' }[entry[0]] || entry[0]];
        if (typeof fn === 'function') { try { fn.apply(apstag, entry[1] || []); } catch (e) { /* ignore */ } }
    }
})();
