// Website Blocklist: sites the user blocks outright. Separate from Marquis Shield (it keeps working with Shield
// off, and no Shield Allowlist entry can reopen a blocked site) and from Focus Mode (its own rules and page).
// Loaded by background.js after scripts/shield.js (uses ShieldCore.parseSiteInput / isHost / exactHostRegexes).
//
// chrome.storage.local `siteBlocklist`: { version: 1, sites: { [host]: { scope: 'subdomains' | 'host', addedAt } } }
// The worker turns it into MarquisDnr owner "blocklist" rules (top priority band): page loads go to
// site_blocked.html, frames are blocked.
globalThis.SiteBlocklist = globalThis.SiteBlocklist || (() => {
    function normalize(raw) {
        const sites = {};
        const src = raw && typeof raw === 'object' && raw.sites && typeof raw.sites === 'object' ? raw.sites : {};
        for (const [host, v] of Object.entries(src)) {
            if (!ShieldCore.isHost(host) || !v || typeof v !== 'object') continue;
            sites[host] = { scope: v.scope === 'host' ? 'host' : 'subdomains', addedAt: Number(v.addedAt) || 0 };
        }
        return { version: 1, sites };
    }

    async function load() {
        const { siteBlocklist } = await chrome.storage.local.get('siteBlocklist');
        return normalize(siteBlocklist);
    }

    async function save(list) {
        await chrome.storage.local.set({ siteBlocklist: normalize(list) });
        return list;
    }

    // add("https://www.example.com/x" | "example.com" | "*.example.com", scope?) -> the saved list.
    async function add(input, scope) {
        const parsed = ShieldCore.parseSiteInput(input);
        const list = await load();
        list.sites[parsed.host] = { scope: scope || parsed.scope || 'subdomains', addedAt: Date.now() };
        return save(list);
    }

    async function remove(host) {
        const list = await load();
        delete list.sites[host];
        return save(list);
    }

    // The entry that blocks host (most specific first), or null.
    function match(list, host) {
        const labels = String(host || '').split('.');
        for (let i = 0; i < labels.length; i++) {
            const h = labels.slice(i).join('.');
            const s = Object.prototype.hasOwnProperty.call(list.sites, h) && list.sites[h];
            if (s && (i === 0 || s.scope === 'subdomains')) return { host: h, ...s };
        }
        return null;
    }

    function rules(list) {
        const sub = Object.keys(list.sites).filter(h => list.sites[h].scope === 'subdomains');
        const exact = Object.keys(list.sites).filter(h => list.sites[h].scope === 'host');
        const page = { type: 'redirect', redirect: { extensionPath: '/site_blocked.html' } };
        const out = [];
        if (sub.length) {
            out.push({ action: page, condition: { requestDomains: sub, resourceTypes: ['main_frame'] } });
            out.push({ action: { type: 'block' }, condition: { requestDomains: sub, resourceTypes: ['sub_frame'] } });
        }
        for (const regexFilter of ShieldCore.exactHostRegexes(exact)) {
            out.push({ action: page, condition: { regexFilter, resourceTypes: ['main_frame'] } });
            out.push({ action: { type: 'block' }, condition: { regexFilter, resourceTypes: ['sub_frame'] } });
        }
        return out;
    }

    return { normalize, load, add, remove, match, rules };
})();
