// Marquis Shield local statistics. Aggregates only, on this device, never sent anywhere. Loaded by background.js
// (which records) and by Shield's pages (which read and reset).
//
// chrome.storage.local `shieldStats`: { version: 1, days: { 'YYYY-MM-DD': day } }, the last 90 days (local dates).
// day: {
//   blocked: { [category]: n }    requests that did not load because a Shield rule matched; category of that list
//                                 (ads, privacy, malware, annoyances, cookies, compatibility, regional, video, custom)
//                                 or 'unattributed' (blocked by an extension, no Shield rule identified)
//   basis:   { exact, likely, unattributed }  how each block was attributed: exact = the browser named the rule
//                                 (feedback permission), likely = a Shield list blocks that host outright
//   sites:   { [host]: n }        the site (tab) the blocks happened on; top 100 kept per day
//   domains: { [host]: n }        the host that was blocked; top 100 kept per day
//   lists:   { [list id]: n }
//   video:   { skipped, unsuccessful, hidden (overlay removed), notRemovable, detected, compat, networkBlocked, sdkReplaced }
//            video protection outcomes (never summed, never added to blocked)
// One blocked request is not one ad: a page can make several requests for a single ad, or none.
globalThis.ShieldStats = globalThis.ShieldStats || (() => {
    const KEEP_DAYS = 90, TOP = 100;
    const VIDEO = { skipped: 'skipped', unsuccessful: 'unsuccessful', hidden: 'hidden', 'overlay-removed': 'hidden', 'not-removable': 'notRemovable', detected: 'detected',
        compat: 'compat', 'network-blocked': 'networkBlocked', 'sdk-replaced': 'sdkReplaced' };
    const dayKey = (t = Date.now()) => {
        const d = new Date(t);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };
    const emptyDay = () => ({ blocked: {}, basis: {}, sites: {}, domains: {}, lists: {}, video: {} });
    const bump = (o, k, n = 1) => { if (k) o[k] = (o[k] || 0) + n; };

    function normalize(raw) {
        const days = raw && raw.version === 1 && raw.days && typeof raw.days === 'object' ? raw.days : {};
        return { version: 1, days };
    }

    function day(stats, at) {
        const k = dayKey(at);
        return (stats.days[k] ||= emptyDay());
    }

    // event: { at, category, basis: 'exact' | 'likely' | 'unattributed', listId?, site?, domain? }
    function addBlock(stats, e) {
        const d = day(stats, e.at);
        bump(d.blocked, e.basis === 'unattributed' ? 'unattributed' : (e.category || 'other'));
        bump(d.basis, e.basis);
        bump(d.lists, e.listId);
        bump(d.sites, e.site);
        bump(d.domains, e.domain);
    }

    function addVideo(stats, at, outcome) {
        if (VIDEO[outcome]) bump(day(stats, at).video, VIDEO[outcome]);
    }

    // Keeps the last KEEP_DAYS days and the TOP hosts per day (smaller counts are dropped, not merged).
    function trim(stats, now = Date.now()) {
        const oldest = dayKey(now - (KEEP_DAYS - 1) * 86400000);
        for (const k of Object.keys(stats.days)) {
            if (k < oldest) { delete stats.days[k]; continue; }
            for (const f of ['sites', 'domains']) {
                const entries = Object.entries(stats.days[k][f]);
                if (entries.length > TOP) stats.days[k][f] = Object.fromEntries(entries.sort((a, b) => b[1] - a[1]).slice(0, TOP));
            }
        }
        return stats;
    }

    // Totals over the last `days` days (1 = today, 7 = week, 30 = month), plus a per-day series for trends.
    function summary(stats, days = 7, now = Date.now()) {
        const out = { blocked: {}, basis: {}, sites: {}, domains: {}, lists: {}, video: {}, series: [] };
        for (let i = days - 1; i >= 0; i--) {
            const k = dayKey(now - i * 86400000);
            const d = stats.days[k] || emptyDay();
            let total = 0;
            for (const f of ['blocked', 'basis', 'sites', 'domains', 'lists', 'video']) {
                for (const [key, n] of Object.entries(d[f])) bump(out[f], key, n);
            }
            for (const n of Object.values(d.blocked)) total += n;
            out.series.push({ day: k, blocked: total });
        }
        const top = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 20);
        out.topSites = top(out.sites);
        out.topDomains = top(out.domains);
        delete out.sites; delete out.domains;
        return out;
    }

    async function load() { return normalize((await chrome.storage.local.get('shieldStats')).shieldStats); }
    const reset = () => chrome.storage.local.remove('shieldStats');

    return { KEEP_DAYS, dayKey, normalize, addBlock, addVideo, trim, summary, load, reset };
})();
