// Marquis Shield settings and the pure logic that turns them into DNR state. Loaded by background.js
// (importScripts) and by Shield's pages; assigned to globalThis like FocusTimer.
//
// chrome.storage.local `shieldConfig` (version 2; Shield 2.0 fields are additive, missing ones read as the old
// behaviour, so upgrading never changes what a user had):
//   { version: 2, enabled: true, mode: 'standard' | 'aggressive' | 'adblock' | 'custom',
//     previousMode,                                   mode to return to when leaving Adblock-Only
//     custom: { rulesets: [ruleset id] },             lists picked in Custom mode
//     regional: [ruleset id],                         regional lists added to Standard / Aggressive / Adblock-Only
//     video:  { enabled: true, autoSkip: true },      video ad protection: Marquis video rulesets + video guard
//     badge:  false,                                  blocked-request count on the toolbar icon
//     defaults: { PROFILE_KEYS },                     global defaults a site entry can override (see DEFAULTS)
//     privacy: { fingerprinting: 'off' | 'on',        browser-wide settings (privacy API, scripts/shield_privacy.js)
//                cookies: 'allow' | 'block-third-party' | 'session' | 'block' },
//     sites:  { [hostname]: site entry } }
// Effective setting for a page = the most specific site entry that sets it, else the global default
// (effective()); a site setting never changes the default for other sites.
// Site entry, one per host the user configured:
//   scope   'subdomains' (default: the host and every subdomain) | 'host' (that host only)
//   off     true = on the Allowlist: no Shield protection there at all (requests, hiding, scriptlets). The
//           Allowlist always wins over profiles, and never reopens a site Focus or the Website Blocklist blocks.
//   until   ms timestamp: a temporary entry ends then (the worker removes it)
//   overrides (absent = inherit from a parent entry or the default):
//     cosmetic, scriptlets, video, forget: true | false
//     level: 'standard' | 'aggressive'   hiding strength (element hiding only; network rules follow the mode)
//     block3p: 'lists' | 'scripts' | 'all'   third-party scripts / every third-party request blocked on that site
//     js: 'allow' | 'block'              page JavaScript (native content settings; Firefox: CSP header)
//     cookies: 'allow' | 'session' | 'block'   per-site cookie content setting (Chromium only)
//     socialFacebook, socialX, socialLinkedin: true | false   narrow login / embed exceptions
// Version 1 entries ({ enabled: false }) read as { scope: 'subdomains', off: true }.
// Pages change settings only through the functions below (they write storage). background.js applies every
// change (section "MARQUIS SHIELD"). Switching Shield off keeps all settings; it only lifts Shield's rules.
globalThis.ShieldCore = globalThis.ShieldCore || (() => {
    const MODES = ['standard', 'aggressive', 'adblock', 'custom'];
    // Adblock-Only: the Standard lists minus privacy (tracker) lists. Malware lists stay on: they block scam and
    // malware hosts, a security protection rather than a privacy one (docs/shield/SHIELD2-REPORT.md, decision A1).
    const ADBLOCK_CATEGORIES = ['ads', 'malware', 'compatibility', 'video'];
    // Site-overridable settings and their global defaults (the behaviour before Shield 2.0).
    const DEFAULTS = { cosmetic: true, scriptlets: true, video: true, forget: false, level: 'standard', block3p: 'lists', js: 'allow',
        cookies: 'allow', socialFacebook: true, socialX: true, socialLinkedin: true };
    const PROFILE_KEYS = Object.keys(DEFAULTS);
    const CHOICES = { level: ['standard', 'aggressive'], block3p: ['lists', 'scripts', 'all'], js: ['allow', 'block'], cookies: ['allow', 'session', 'block'] };
    const valid = (k, v) => CHOICES[k] ? CHOICES[k].includes(v) : typeof v === 'boolean';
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
        for (const k of PROFILE_KEYS) if (valid(k, v[k])) s[k] = v[k];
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
        const ids = (a) => [...new Set((Array.isArray(a) ? a : []).filter(id => typeof id === 'string'))];
        const d = c.defaults && typeof c.defaults === 'object' ? c.defaults : {};
        const p = c.privacy && typeof c.privacy === 'object' ? c.privacy : {};
        return {
            version: 2,
            enabled: c.enabled !== false,
            mode: MODES.includes(c.mode) ? c.mode : 'standard',
            previousMode: MODES.includes(c.previousMode) && c.previousMode !== 'adblock' ? c.previousMode : 'standard',
            custom: { rulesets: ids(picked) },
            regional: ids(c.regional),
            video: { enabled: !(c.video && c.video.enabled === false), autoSkip: !(c.video && c.video.autoSkip === false) },
            badge: c.badge === true,
            defaults: Object.fromEntries(PROFILE_KEYS.map(k => [k, valid(k, d[k]) ? d[k] : DEFAULTS[k]])),
            privacy: { fingerprinting: p.fingerprinting === 'on' ? 'on' : 'off',
                cookies: ['block-third-party', 'session', 'block'].includes(p.cookies) ? p.cookies : 'allow' },
            sites,
        };
    }

    // The setting that applies on host: { value, source: 'site' | 'default', host? (the entry that sets it), scope? }.
    // The most specific active entry that sets `key` wins, so a child site can turn back on what its parent turned off.
    function effective(config, host, key, now = Date.now()) {
        const s = siteMatches(config, host, now).find(e => e[key] !== undefined);
        if (key === 'video' && !config.video.enabled) return { value: false, source: 'global' };
        return s ? { value: s[key], source: 'site', host: s.host, scope: s.scope } : { value: config.defaults[key], source: 'default' };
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

    // Does the current mode ask for this list? Custom: the user's picks. Otherwise the mode's lists plus regional ones.
    function listWanted(config, list) {
        if (config.mode === 'custom') return config.custom.rulesets.includes(list.id);
        if (config.regional.includes(list.id)) return true;
        if (config.mode === 'adblock') return list.modes.includes('standard') && ADBLOCK_CATEGORIES.includes(list.category);
        return list.modes.includes(config.mode);
    }

    // Rulesets to enable, in catalog order, while they fit the browser's room
    // ({ rules: static rules available to Shield, rulesets: how many may be enabled }).
    // What does not fit is returned as skipped, so the UI can say so (Firefox caps static rules at 30,000).
    function rulesetsFor(config, catalog, room) {
        const enable = [], skipped = [];
        if (!config.enabled) return { enable, skipped };
        let used = 0;
        for (const r of catalog) {
            if (!listWanted(config, r) || (r.category === 'video' && !config.video.enabled)) continue;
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
    function siteRules(config, now = Date.now(), { cspJs = false } = {}) {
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
        // Third-party blocking and (Firefox) page JavaScript: one rule per entry that sets a value, minus its
        // descendants that set another value, plus one rule for a non-default global default. DNR domain conditions
        // always include subdomains, so a 'host'-scope entry acts on its subdomains here too (the UI says so).
        const levels = { scripts: ['script'], all: SUBRESOURCES };
        for (const [value, types] of Object.entries(levels)) {
            for (const r of overrideRules(config, active, 'block3p', value)) rules.push({ action: { type: 'block' },
                condition: { domainType: 'thirdParty', resourceTypes: types, ...domainCondition(r, 'initiator') } });
        }
        if (cspJs) for (const r of overrideRules(config, active, 'js', 'block')) rules.push({ action: { type: 'modifyHeaders',
            responseHeaders: [{ header: 'content-security-policy', operation: 'append', value: "script-src 'none'" }] },
            condition: { resourceTypes: FRAMES, ...domainCondition(r, 'request') } });
        return rules;
    }

    // Where `key` resolves to `value`: [{ include: [host] | null (every site), exclude: [host] }], one per entry that
    // sets it (and one for the default), so a nested entry that sets it again gets its own rule.
    function overrideRules(config, active, key, value) {
        const set = active.filter(([, s]) => s[key] !== undefined);
        const under = (h, p) => h.endsWith('.' + p);
        const out = [];
        if (config.defaults[key] === value) out.push({ include: null, exclude: set.filter(([, s]) => s[key] !== value).map(([h]) => h) });
        for (const [h, s] of set) {
            if (s[key] !== value || s.off) continue;
            out.push({ include: [h], exclude: set.filter(([c, x]) => under(c, h) && x[key] !== value).map(([c]) => c) });
        }
        return out;
    }
    const domainCondition = (r, kind) => ({ ...(r.include ? { [`${kind}Domains`]: r.include } : {}),
        ...(r.exclude.length ? { [`excluded${kind[0].toUpperCase()}${kind.slice(1)}Domains`]: r.exclude } : {}) });

    // Narrow exceptions that keep social logins and embedded posts working (owner "shieldSocial", band above the
    // lists, below the user's own filters). Only these resources, never the whole social network.
    const SOCIAL = {
        socialFacebook: [
            { urlFilter: '||connect.facebook.net^*/sdk.js', resourceTypes: ['script'] },
            { urlFilter: '||connect.facebook.net^*/sdk/xfbml', resourceTypes: ['script'] },
            { urlFilter: '||connect.facebook.net^*/all.js', resourceTypes: ['script'] },
            { urlFilter: '||www.facebook.com/plugins/', resourceTypes: ['sub_frame'] },
            { urlFilter: '||www.facebook.com/v*/plugins/', resourceTypes: ['sub_frame'] },
            { urlFilter: '||www.facebook.com/dialog/oauth', resourceTypes: FRAMES },
            { urlFilter: '||www.facebook.com/v*/dialog/oauth', resourceTypes: FRAMES },
            { urlFilter: '||staticxx.facebook.com/x/connect/xd_arbiter', resourceTypes: ['sub_frame'] },
        ],
        socialX: [
            { urlFilter: '||platform.twitter.com/widgets.js', resourceTypes: ['script'] },
            { urlFilter: '||platform.twitter.com/js/', resourceTypes: ['script'] },
            { urlFilter: '||platform.twitter.com/embed/', resourceTypes: ['sub_frame'] },
            { urlFilter: '||platform.twitter.com/widgets/', resourceTypes: ['sub_frame'] },
            { urlFilter: '||syndication.twitter.com/', resourceTypes: ['script', 'xmlhttprequest', 'sub_frame'] },
            { urlFilter: '||cdn.syndication.twimg.com/', resourceTypes: ['script', 'xmlhttprequest'] },
        ],
        socialLinkedin: [
            { urlFilter: '||www.linkedin.com/embed/', resourceTypes: ['sub_frame'] },
        ],
    };
    function socialRules(config, now = Date.now()) {
        if (!config.enabled) return [];
        const active = Object.entries(config.sites).filter(([, s]) => !s.until || s.until > now);
        const rules = [];
        for (const [key, filters] of Object.entries(SOCIAL)) {
            for (const r of overrideRules(config, active, key, true)) {
                for (const f of filters) rules.push({ action: { type: 'allow' }, condition: { ...f, ...domainCondition(r, 'initiator') } });
            }
        }
        return rules;
    }

    // Content-script scope for `key` ('cosmetic' | 'scriptlets' | 'video'):
    //   base: exclude patterns for the registration that runs everywhere (null when the default is off);
    //   extra: [{ matches, exclude }], one per entry that turns it back on below an "off" (or under an off default),
    //   so a parent's exclusion never blocks a child's explicit "on". Allowlisted sites are always excluded.
    function scriptScope(config, key, now = Date.now()) {
        const active = Object.entries(config.sites).filter(([, s]) => !s.until || s.until > now);
        const off = active.filter(([, s]) => s.off);
        const offPatterns = off.map(([h, s]) => hostPattern(h, s.scope));
        const allowlisted = (h) => off.some(([o, s]) => o === h || (s.scope === 'subdomains' && h.endsWith('.' + o)));
        const on = effectiveDefault(config, key);
        const base = on ? [...offPatterns, ...active.filter(([, s]) => !s.off && s[key] === false).map(([h, s]) => hostPattern(h, s.scope))] : null;
        // Value on h from its ancestors only (its own entry left out).
        const inherited = (h) => { const e = siteMatches(config, h, now).find(x => x.host !== h && x[key] !== undefined); return e ? e[key] : on; };
        const extra = [];
        for (const [h, s] of active) {
            if (s.off || s[key] !== true || allowlisted(h) || inherited(h) !== false) continue;
            extra.push({ matches: [hostPattern(h, s.scope)], exclude: [...offPatterns,
                ...active.filter(([c, x]) => c.endsWith('.' + h) && x[key] === false).map(([c, x]) => hostPattern(c, x.scope))] });
        }
        return { base, extra };
    }
    const effectiveDefault = (config, key) => key === 'video' ? config.video.enabled : config.defaults[key] !== false;

    // Match pattern for a site entry: that host only, or the host and its subdomains (IP addresses have none).
    const hostPattern = (host, scope = 'subdomains') => scope === 'host' || /^[\d.]+$/.test(host) ? `*://${host}/*` : `*://*.${host}/*`;
    // Patterns where a content script must not run: Allowlist entries, plus entries whose profile turns `key` off.
    // Exclusions of the everywhere registration (scriptScope().base), [] when the default is off.
    const excludePatterns = (config, key, now = Date.now()) => scriptScope(config, key, now).base || [];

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

    // Profile: setProfile(host, { PROFILE_KEYS..., scope? }); null or undefined removes a setting (inherit again).
    async function setProfile(host, patch) {
        if (!isHost(host)) throw new Error(`Not a host name: ${host}`);
        const config = await load();
        const entry = { scope: 'subdomains', ...(config.sites[host] || {}) };
        if (patch.scope === 'host' || patch.scope === 'subdomains') entry.scope = patch.scope;
        for (const k of PROFILE_KEYS) {
            if (!(k in patch)) continue;
            if (patch[k] == null) delete entry[k];
            else if (valid(k, patch[k])) entry[k] = patch[k];
            else throw new Error(`Not a value for ${k}: ${patch[k]}`);
        }
        config.sites[host] = entry;
        return update({ sites: config.sites });
    }

    // Global defaults (inherited by every site without its own setting).
    async function setDefaults(patch) {
        const config = await load();
        for (const [k, v] of Object.entries(patch)) if (PROFILE_KEYS.includes(k) && valid(k, v)) config.defaults[k] = v;
        return update({ defaults: config.defaults });
    }

    // Mode change that remembers where Adblock-Only was entered from, so "Return" restores it.
    async function setMode(mode) {
        const config = await load();
        if (!MODES.includes(mode)) throw new Error(`Unknown mode: ${mode}`);
        const patch = { mode };
        if (mode === 'adblock' && config.mode !== 'adblock') patch.previousMode = config.mode;
        return update(patch);
    }

    // Regional list on or off without leaving the current mode (Custom keeps its own picks).
    async function setRegional(id, on) {
        const config = await load();
        const key = config.mode === 'custom' ? 'custom' : 'regional';
        const set = new Set(key === 'custom' ? config.custom.rulesets : config.regional);
        if (on) set.add(id); else set.delete(id);
        return update(key === 'custom' ? { custom: { rulesets: [...set] } } : { regional: [...set] });
    }

    // Per-site switch (Stage 2 API): off = Allowlist entry for the host and its subdomains.
    const setSite = (host, enabled) => {
        if (!isHost(host)) return Promise.reject(new Error(`Not a host name: ${host}`));
        return enabled ? unallowSite(host) : allowSite(host);
    };

    // Who is behind a blocked host, from shield/trackers.json (AdGuard companiesdb, shipped; see THIRD_PARTY_NOTICES.md):
    // the host, else its closest parent domain in the data. { name, category, company } | null. A parent match on
    // shared infrastructure (cloudfront.net, amazonaws.com) names the hosting provider, not who runs the subdomain,
    // so it does not count. Lookups are local; nothing is sent anywhere.
    function serviceOf(db, host) {
        const labels = String(host || '').toLowerCase().replace(/\.$/, '').split('.');
        for (let i = 0; db && i < labels.length - 1; i++) {
            const n = db.domains[labels.slice(i).join('.')];
            if (n == null) continue;
            const [name, category, company] = db.services[n];
            if (i > 0 && (category === 'cdn' || category === 'hosting')) return null;
            return { name, category, company: company && company !== name ? company : null };
        }
        return null;
    }

    // Two separate answers for a blocked host, never mixed:
    //   purpose   what the service is for, only from the tracker data (serviceOf). A host the data does not know is
    //             'unknown' ("Unknown service"), whatever list blocked it: Shield does not guess a purpose from a list.
    //   list      which kind of filter list blocked it (LIST_LABELS by catalog category; 'custom' = your filters).
    // The data's categories are AdGuard's plus Marquis corrections (tools/shield/tracker_overrides.json); a category
    // with no purpose here (misc, extensions, unknown) reads 'other': a known service whose purpose is not recorded.
    const PURPOSES = { advertising: 'Advertising', analytics: 'Analytics', diagnostics: 'Diagnostics', customer: 'Customer interaction',
        social: 'Social media', fingerprinting: 'Fingerprinting', cross_site: 'Cross-site tracking', security: 'Security', consent: 'Consent',
        media: 'Media delivery', infrastructure: 'Infrastructure', essential: 'Site function', comments: 'Comments', email: 'Email',
        other: 'Other', unknown: 'Unknown service' };
    const SERVICE_PURPOSES = { advertising: 'advertising', pornvertising: 'advertising', site_analytics: 'analytics', mobile_analytics: 'analytics',
        telemetry: 'diagnostics', diagnostics: 'diagnostics', customer_interaction: 'customer', social_media: 'social', fingerprinting: 'fingerprinting',
        cross_site: 'cross_site', security: 'security', consent: 'consent', audio_video_player: 'media', cdn: 'infrastructure', hosting: 'infrastructure',
        essential: 'essential', comments: 'comments', email: 'email' };
    const purposeOf = (service) => (service ? SERVICE_PURPOSES[service.category] || 'other' : 'unknown');
    const LIST_LABELS = { ads: 'Ad filters', regional: 'Regional ad filters', video: 'Video ad filters', privacy: 'Privacy filters',
        malware: 'Malware filters', cookies: 'Cookie notice filters', annoyances: 'Annoyance filters', compatibility: 'Compatibility filters',
        custom: 'Your filters' };
    const listLabel = (category) => LIST_LABELS[category] || '';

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

    return { MODES, RULESETS, DEFAULTS, PROFILE_KEYS, CHOICES, ADBLOCK_CATEGORIES, SOCIAL, PURPOSES, LIST_LABELS, catalog, isHost, normalize, parseSiteInput, hostOf,
        serviceOf, purposeOf, listLabel,
        listWanted, rulesetsFor, siteRules, socialRules, scriptScope, effective, siteMatches, siteOff, siteProfile, nextExpiry, hostPattern,
        excludePatterns, exactHostRegexes, load, update, setSite, allowSite, unallowSite, setProfile, setDefaults, setMode, setRegional,
        endTemporary, repairSite, keepRepair, undoRepair, setCustomRules, addSubscription, removeSubscription };
})();
