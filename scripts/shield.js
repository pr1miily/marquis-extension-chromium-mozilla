// Marquis Shield settings and the pure logic that turns them into DNR state. Loaded by background.js
// (importScripts) and by Shield's pages; assigned to globalThis like FocusTimer.
//
// chrome.storage.local `shieldConfig` (version 2):
//   { version: 2, enabled: true, mode: 'standard' | 'aggressive' | 'custom',
//     custom: { rulesets: [ruleset id] },             lists picked in Custom mode
//     video:  { enabled: true, autoSkip: true },      video ad protection: Marquis video rulesets + video guard
//     sites:  { [hostname]: site entry } }
// Site entry, one per host the user configured:
//   scope   'subdomains' (default: the host and every subdomain) | 'host' (that host only)
//   off     true = on the Allowlist: no Shield protection there at all (requests, hiding, scriptlets). The
//           Allowlist always wins over profiles, and never reopens a site Focus or the Website Blocklist blocks.
//   until   ms timestamp: a temporary entry ends then (the worker removes it)
//   profile, used where the site is not on the Allowlist; covers the host and its subdomains, most specific wins:
//     cosmetic: false   no element hiding            scriptlets: false   no scriptlets
//     video: false      no video guard on that site
//     level: 'aggressive'   also the hiding rules of the Aggressive lists
//     block3p: 'scripts' | 'all'   block third-party scripts / every third-party request on that site
// Version 1 entries ({ enabled: false }) read as { scope: 'subdomains', off: true }.
// Pages change settings only through the functions below (they write storage). background.js applies every
// change (section "MARQUIS SHIELD"). Switching Shield off keeps all settings; it only lifts Shield's rules.
globalThis.ShieldCore = globalThis.ShieldCore || (() => {
    const MODES = ['standard', 'aggressive', 'custom'];
    // Filter lists shipped in shield/catalog.json (built by tools/shield), in the order they are kept when room
    // runs out. Each entry is the catalog entry plus rules = its DNR rule count.
    const RULESETS = [];
    let catalogLoad = null;
    function catalog() {
        catalogLoad ||= fetch(chrome.runtime.getURL('shield/catalog.json')).then(r => r.json()).then(list => {
            RULESETS.splice(0, RULESETS.length, ...list.map(c => ({ ...c, rules: c.dnrRules })));
            return RULESETS;
        }).catch(err => { catalogLoad = null; throw err; });
        return catalogLoad;
    }

    const isHost = (h) => typeof h === 'string' && h.length <= 253 && /^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(h);
    // Settings Shield Repair can set for a while; `temp` lists which ones end with `until` (default: ['off']).
    const TEMP_KEYS = ['off', 'cosmetic', 'scriptlets', 'tempAllow'];

    function normalizeSite(v) {
        if (!v || typeof v !== 'object') return null;
        const s = { scope: v.scope === 'host' ? 'host' : 'subdomains' };
        if (v.off === true || v.enabled === false) s.off = true;
        if (Number.isFinite(v.until) && v.until > 0) s.until = v.until;
        if (v.cosmetic === false) s.cosmetic = false;
        if (v.scriptlets === false) s.scriptlets = false;
        if (v.video === false) s.video = false;
        if (v.level === 'aggressive') s.level = 'aggressive';
        if (v.block3p === 'scripts' || v.block3p === 'all') s.block3p = v.block3p;
        for (const k of ['allow', 'tempAllow']) {
            const hosts = Array.isArray(v[k]) ? [...new Set(v[k].filter(isHost))] : [];
            if (hosts.length) s[k] = hosts;
        }
        if (Array.isArray(v.temp)) {
            const temp = v.temp.filter(k => TEMP_KEYS.includes(k) && k in s);
            if (temp.length) s.temp = temp;
        }
        if (s.tempAllow && !(s.temp || []).includes('tempAllow')) s.temp = [...(s.temp || []), 'tempAllow'];
        return Object.keys(s).some(k => !['scope', 'until', 'temp'].includes(k)) ? s : null;
    }

    function normalize(raw) {
        const c = raw && typeof raw === 'object' ? raw : {};
        const sites = {};
        for (const [host, v] of Object.entries(c.sites && typeof c.sites === 'object' ? c.sites : {})) {
            const s = isHost(host) && normalizeSite(v);
            if (s) sites[host] = s;
        }
        const picked = c.custom && Array.isArray(c.custom.rulesets) ? c.custom.rulesets : [];
        return {
            version: 2,
            enabled: c.enabled !== false,
            mode: MODES.includes(c.mode) ? c.mode : 'standard',
            custom: { rulesets: [...new Set(picked.filter(id => typeof id === 'string'))] },
            video: { enabled: !(c.video && c.video.enabled === false), autoSkip: !(c.video && c.video.autoSkip === false) },
            sites,
        };
    }

    // "https://Shop.Example.com/a", "example.com", "*.example.com" -> { host, scope? } (scope only for "*.").
    // International names come back in their ASCII (punycode) form, as browsers match them.
    function parseSiteInput(input) {
        let text = String(input || '').trim().toLowerCase();
        let scope;
        if (text.startsWith('*.')) { scope = 'subdomains'; text = text.slice(2); }
        let host;
        try { host = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(text) ? text : 'http://' + text).hostname; } catch { host = ''; }
        host = host.replace(/\.$/, '');
        if (!isHost(host)) throw new Error(`Not a website address: ${input}`);
        return scope ? { host, scope } : { host };
    }

    // Active entries that apply to host, most specific first.
    function siteMatches(config, host, now = Date.now()) {
        const labels = String(host || '').split('.');
        const out = [];
        for (let i = 0; i < labels.length; i++) {
            const h = labels.slice(i).join('.');
            const s = Object.prototype.hasOwnProperty.call(config.sites, h) && config.sites[h];
            if (!s || (s.until && s.until <= now)) continue;
            if (i === 0 || s.scope === 'subdomains') out.push({ host: h, ...s });
        }
        return out;
    }
    const siteOff = (config, host, now) => siteMatches(config, host, now).some(s => s.off);
    // The profile that applies (most specific entry that is not on the Allowlist), or null.
    const siteProfile = (config, host, now) => siteMatches(config, host, now).find(s => !s.off) || null;
    const nextExpiry = (config, now = Date.now()) =>
        Math.min(Infinity, ...Object.values(config.sites).map(s => s.until).filter(t => t && t > now));

    // Host a per-site switch applies to, or null for pages Shield does not filter.
    function hostOf(url) {
        try {
            const u = new URL(url);
            return /^https?:$/.test(u.protocol) && isHost(u.hostname) ? u.hostname : null;
        } catch { return null; }
    }

    // Rulesets to enable, in catalog order, while they fit the browser's room
    // ({ rules: static rules available to Shield, rulesets: how many may be enabled }).
    // What does not fit is returned as skipped, so the UI can say so (Firefox caps static rules at 30,000).
    function rulesetsFor(config, catalog, room) {
        const enable = [], skipped = [];
        if (!config.enabled) return { enable, skipped };
        let used = 0;
        for (const r of catalog) {
            const wanted = config.mode === 'custom' ? config.custom.rulesets.includes(r.id) : r.modes.includes(config.mode);
            if (!wanted || (r.category === 'video' && !config.video.enabled)) continue;
            if (used + r.rules <= room.rules && enable.length < room.rulesets) { used += r.rules; enable.push(r.id); }
            else skipped.push(r.id);
        }
        return { enable, skipped };
    }

    const FRAMES = ['main_frame', 'sub_frame'];
    const SUBRESOURCES = ['sub_frame', 'stylesheet', 'script', 'image', 'font', 'object', 'xmlhttprequest', 'ping', 'media', 'websocket', 'other'];
    const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // RE2 regex for "exactly these hosts" (any port, any path); 50 hosts per rule keeps it small.
    const exactHostRegexes = (hosts) => Array.from({ length: Math.ceil(hosts.length / 50) },
        (_, i) => `^https?://(?:${hosts.slice(i * 50, i * 50 + 50).map(escapeRe).join('|')})(?::[0-9]+)?/`);

    // DNR rules for the site entries (MarquisDnr owner "shieldSites", exception band: above every list rule,
    // below Focus and the Website Blocklist).
    //   Allowlist: allowAllRequests for the whole frame tree (requestDomains for subdomain scope, an exact-host
    //   regex for host scope). Profiles: third-party blocking per site; a more specific entry is excluded from a
    //   parent's rule, and an allowAllRequests wins over it at equal priority.
    function siteRules(config, now = Date.now()) {
        if (!config.enabled) return [];
        const active = Object.entries(config.sites).filter(([, s]) => !s.until || s.until > now);
        const rules = [];
        const offSub = active.filter(([, s]) => s.off && s.scope === 'subdomains').map(([h]) => h);
        const offHost = active.filter(([, s]) => s.off && s.scope === 'host').map(([h]) => h);
        if (offSub.length) rules.push({ action: { type: 'allowAllRequests' }, condition: { requestDomains: offSub, resourceTypes: FRAMES } });
        for (const regexFilter of exactHostRegexes(offHost)) rules.push({ action: { type: 'allowAllRequests' }, condition: { regexFilter, resourceTypes: FRAMES } });
        // Narrow exceptions (Shield Repair): these hosts load on this site even if a list blocks them.
        for (const [h, s] of active) {
            const hosts = [...(s.allow || []), ...(s.tempAllow || [])];
            if (!s.off && hosts.length) rules.push({ action: { type: 'allow' }, condition: { requestDomains: hosts, initiatorDomains: [h] } });
        }
        for (const level of ['scripts', 'all']) {
            const hosts = active.filter(([, s]) => !s.off && s.block3p === level).map(([h]) => h);
            if (!hosts.length) continue;
            const except = active.filter(([h, s]) => !s.off && s.block3p !== level && hosts.some(p => h.endsWith('.' + p))).map(([h]) => h);
            rules.push({ action: { type: 'block' }, condition: { initiatorDomains: hosts, domainType: 'thirdParty',
                resourceTypes: level === 'scripts' ? ['script'] : SUBRESOURCES, ...(except.length ? { excludedInitiatorDomains: except } : {}) } });
        }
        return rules;
    }

    // Match pattern for a site entry: that host only, or the host and its subdomains (IP addresses have none).
    const hostPattern = (host, scope = 'subdomains') => scope === 'host' || /^[\d.]+$/.test(host) ? `*://${host}/*` : `*://*.${host}/*`;
    // Patterns where a content script must not run: Allowlist entries, plus entries whose profile turns `key` off.
    const excludePatterns = (config, key, now = Date.now()) => Object.entries(config.sites)
        .filter(([, s]) => (!s.until || s.until > now) && (s.off || s[key] === false))
        .map(([h, s]) => hostPattern(h, s.off ? s.scope : 'subdomains'));

    async function load() {
        const { shieldConfig } = await chrome.storage.local.get('shieldConfig');
        return normalize(shieldConfig);
    }

    async function update(patch) {
        const next = normalize({ ...(await load()), ...patch });
        await chrome.storage.local.set({ shieldConfig: next });
        return next;
    }

    // Allowlist: allowSite(input, { scope, minutes }) adds or updates an entry (minutes = temporary);
    // unallowSite(host) restores protection at once (a profile on that host is kept).
    async function allowSite(input, { scope, minutes } = {}) {
        const parsed = parseSiteInput(input);
        const config = await load();
        const entry = { ...(config.sites[parsed.host] || {}), off: true, scope: scope || parsed.scope || 'subdomains' };
        const temp = (entry.temp || []).filter(k => k !== 'off');
        if (minutes) {
            entry.until = Math.max(entry.until || 0, Date.now() + Math.max(1, Number(minutes)) * 60000);
            temp.push('off');
        } else if (!temp.length) delete entry.until;
        entry.temp = temp;
        config.sites[parsed.host] = entry;
        return update({ sites: config.sites });
    }

    // An entry whose time ran out (or that Repair undoes): the temporary settings go, permanent ones stay.
    function endTemporary(entry) {
        for (const k of entry.temp || ['off']) delete entry[k];
        delete entry.until;
        delete entry.temp;
        return entry;
    }

    // Shield Repair on one site. kind: 'pause' (Shield off), 'cosmetic' (no hiding), 'scriptlets' (no scriptlets),
    // 'allow' (these blocked hosts load on this site). With minutes the change ends on its own; keepRepair makes the
    // temporary changes permanent (allowed hosts become a saved narrow exception); undoRepair removes them now.
    async function repairSite(host, kind, { minutes, hosts = [] } = {}) {
        if (!isHost(host)) throw new Error(`Not a host name: ${host}`);
        if (kind === 'pause') return allowSite(host, { minutes });
        const config = await load();
        const entry = { scope: 'subdomains', ...(config.sites[host] || {}) };
        const temp = new Set(entry.temp || (entry.until ? ['off'] : []));
        if (kind === 'cosmetic' || kind === 'scriptlets') {
            if (entry[kind] === false && !temp.has(kind)) return config; // already off for good
            entry[kind] = false;
            if (minutes) temp.add(kind);
        } else if (kind === 'allow') {
            const list = hosts.filter(isHost);
            if (!list.length) throw new Error('No host to allow');
            const key = minutes ? 'tempAllow' : 'allow';
            entry[key] = [...new Set([...(entry[key] || []), ...list])];
            if (minutes) temp.add('tempAllow');
        } else throw new Error(`Unknown repair: ${kind}`);
        if (minutes) entry.until = Math.max(entry.until || 0, Date.now() + Math.max(1, Number(minutes)) * 60000);
        entry.temp = [...temp];
        config.sites[host] = entry;
        return update({ sites: config.sites });
    }

    async function keepRepair(host) {
        const config = await load();
        const entry = config.sites[host];
        if (!entry || !entry.temp) return config;
        if (entry.tempAllow) entry.allow = [...new Set([...(entry.allow || []), ...entry.tempAllow])];
        delete entry.tempAllow;
        delete entry.temp;
        delete entry.until;
        return update({ sites: config.sites });
    }

    async function undoRepair(host) {
        const config = await load();
        if (config.sites[host]) endTemporary(config.sites[host]);
        return update({ sites: config.sites });
    }

    async function unallowSite(host) {
        const config = await load();
        const entry = config.sites[host];
        if (entry) { delete entry.off; delete entry.until; }
        return update({ sites: config.sites }); // normalize drops an entry with nothing left
    }

    // Profile: setProfile(host, { cosmetic, scriptlets, level, block3p }); null or undefined removes a setting.
    async function setProfile(host, patch) {
        if (!isHost(host)) throw new Error(`Not a host name: ${host}`);
        const config = await load();
        const entry = { scope: 'subdomains', ...(config.sites[host] || {}) };
        for (const k of ['cosmetic', 'scriptlets', 'video', 'level', 'block3p']) {
            if (!(k in patch)) continue;
            if (patch[k] == null) delete entry[k];
            else entry[k] = patch[k];
        }
        config.sites[host] = entry;
        return update({ sites: config.sites });
    }

    // Per-site switch (Stage 2 API): off = Allowlist entry for the host and its subdomains.
    const setSite = (host, enabled) => {
        if (!isHost(host)) return Promise.reject(new Error(`Not a host name: ${host}`));
        return enabled ? unallowSite(host) : allowSite(host);
    };

    // Custom filters (local shieldCustomRules, text) and subscriptions (local shieldSubscriptions:
    // [{ url, enabled, title?, fetchedAt?, text?, error? }]). The worker compiles them (scripts/shield_custom.js),
    // downloads subscriptions (https only, on add and daily) and reports every line in session shieldCustomReport.
    const setCustomRules = (text) => chrome.storage.local.set({ shieldCustomRules: String(text || '').slice(0, 1000000) });

    async function addSubscription(url) {
        const u = new URL(url);
        if (u.protocol !== 'https:') throw new Error('Subscriptions must use https://');
        const { shieldSubscriptions: subs = [] } = await chrome.storage.local.get('shieldSubscriptions');
        if (subs.some(s => s.url === u.href)) return subs;
        const next = [...subs, { url: u.href, enabled: true }];
        await chrome.storage.local.set({ shieldSubscriptions: next });
        return next;
    }

    async function removeSubscription(url) {
        const { shieldSubscriptions: subs = [] } = await chrome.storage.local.get('shieldSubscriptions');
        await chrome.storage.local.set({ shieldSubscriptions: subs.filter(s => s.url !== url) });
    }

    return { MODES, RULESETS, catalog, isHost, normalize, parseSiteInput, hostOf, rulesetsFor, siteRules, siteMatches, siteOff,
        siteProfile, nextExpiry, hostPattern, excludePatterns, exactHostRegexes, load, update, setSite, allowSite, unallowSite,
        setProfile, endTemporary, repairSite, keepRepair, undoRepair, setCustomRules, addSubscription, removeSubscription };
})();
