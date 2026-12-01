// PoC static scriptlet (Marquis-authored): hostname -> args baked at build time, runs at document_start in MAIN.
(() => {
    const MAP = { 'news.test': [['canRunAdsStatic', true]] };
    for (const [prop, value] of MAP[location.hostname] || []) {
        try { Object.defineProperty(window, prop, { value, configurable: false }); } catch {}
    }
})();
