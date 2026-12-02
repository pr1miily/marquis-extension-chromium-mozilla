// Marquis Shield browser adapters for settings that only the browser itself can enforce: page JavaScript and
// cookie content settings, the privacy API (third-party cookies, Firefox fingerprinting resistance) and site-data
// cleanup ("Forget me"). Loaded by background.js and Shield's pages. Every permission here is optional and asked for
// by the page when the user turns the feature on; without it the feature reports what is missing and does nothing.
//   caps()            what this browser can do, per feature: level 'native' | 'partial' | 'best-effort' | 'unsupported'
//   apply(config)     brings the browser settings to the effective Shield settings (worker); returns a status
//   forget(site)      clears one site's data; resolves { ok, types, scope } only when the browser confirms it
// Precedence of what is applied: Shield off -> release everything; Adblock-Only -> cookie and fingerprinting
// settings released (decision A2); Allowlisted site -> its JavaScript and cookies allowed while a default restricts.
globalThis.ShieldPrivacy = globalThis.ShieldPrivacy || (() => {
    const firefox = typeof browser !== 'undefined' && typeof browser.runtime?.getBrowserInfo === 'function';
    const ua = (globalThis.navigator && navigator.userAgent) || '';
    const browserName = firefox ? 'Firefox' : /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : globalThis.navigator?.brave ? 'Brave' : 'Chrome';
    // Permissions this build can have (required or optional).
    const listed = () => { try { const m = chrome.runtime.getManifest(); return [...(m.permissions || []), ...(m.optional_permissions || [])]; } catch { return []; } };
    const has = async (permission) => { try { return await chrome.permissions.contains({ permissions: [permission] }); } catch { return false; } };
    const pick = (level, how, permission, note) => ({ level, how, permission: permission || null, note: note || '' });

    function caps() {
        const cs = !firefox && listed().includes('contentSettings');
        return {
            firefox, browser: browserName,
            js: firefox
                ? pick('partial', 'A Content-Security-Policy header blocks the page\'s scripts.', null, 'Pages still see JavaScript as on, so <noscript> content does not appear.')
                : cs ? pick('native', 'The browser\'s JavaScript content setting.', 'contentSettings') : pick('unsupported', 'No JavaScript setting in this build.'),
            siteCookies: cs ? pick('native', 'The browser\'s cookie content setting, per site.', 'contentSettings')
                : pick('unsupported', firefox ? 'Firefox gives extensions no per-site cookie setting.' : 'This build has no cookie content setting.'),
            thirdPartyCookies: firefox ? pick('native', 'Firefox cookie behaviour: reject third-party cookies.', 'privacy')
                : pick('native', 'The browser\'s "block third-party cookies" setting.', 'privacy'),
            allCookies: firefox ? pick('native', 'Firefox cookie behaviour: reject all cookies.', 'privacy')
                : cs ? pick('native', 'Cookie content setting for every site.', 'contentSettings') : pick('unsupported', ''),
            sessionCookies: firefox ? pick('unsupported', 'Firefox no longer lets extensions keep cookies for the session only.')
                : cs ? pick('native', 'Cookie content setting "clear on exit".', 'contentSettings') : pick('unsupported', ''),
            fingerprinting: firefox ? pick('native', 'Firefox "resist fingerprinting" for the whole browser.', 'privacy',
                'It also changes the time zone to UTC, rounds window sizes and may affect some sites. Browser-wide, not per site.')
                : pick('best-effort', 'Filter lists (EasyPrivacy, uBlock filters – Privacy) block known fingerprinting scripts.', null,
                    'This browser has no fingerprinting setting for extensions; Shield does not change browser properties.'),
            forget: pick('native', firefox ? 'Firefox site-data removal by host name.' : 'Browser site-data removal by origin.', 'browsingData',
                firefox ? 'Cookies, local storage and IndexedDB of the host names visited (default container only, never private windows), and their service workers.'
                    : 'Cookies are removed for the whole registrable domain (example.com and its subdomains); other data for each origin visited.'),
            privateWindows: pick('native', 'The picker runs in private windows when the browser allows Marquis there.', null),
            badge: pick('native', 'Toolbar badge per tab.', null),
            attribution: pick('native', firefox ? 'testMatchOutcome' : 'getMatchedRules', 'declarativeNetRequestFeedback'),
        };
    }

    // Content setting (Chromium) for every site entry that sets `key`, plus a pattern for all sites when the default
    // restricts. Allowlisted sites are allowed again only while something restricts (never forced otherwise).
    async function applyContent(type, config, key, map, active, def) {
        const cs = chrome.contentSettings && chrome.contentSettings[type];
        if (!cs) return { level: 'unsupported' };
        await cs.clear({});
        if (!active) return { applied: 0 };
        const entries = Object.entries(config.sites).filter(([, s]) => !s.until || s.until > Date.now());
        const restricts = (def && def !== 'allow') || entries.some(([, s]) => s[key] && s[key] !== 'allow');
        if (!restricts) return { applied: 0 };
        const sets = [];
        if (def && def !== 'allow') sets.push({ primaryPattern: '<all_urls>', setting: map[def] });
        for (const [h, s] of entries) {
            const v = s.off ? 'allow' : s[key];
            if (v) sets.push({ primaryPattern: ShieldCore.hostPattern(h, s.scope), setting: map[v] });
        }
        for (const d of sets) await cs.set(d);
        return { applied: sets.length };
    }

    async function setting(api, value) {
        const { levelOfControl } = await api.get({});
        if (!/controllable_by_this_extension|controlled_by_this_extension/.test(levelOfControl)) return { error: `not controllable (${levelOfControl})` };
        if (value === undefined) await api.clear({}); else await api.set({ value });
        return { applied: value === undefined ? 0 : 1 };
    }

    async function apply(config) {
        const out = {};
        const privacyMode = config.enabled && config.mode !== 'adblock';
        const sites = Object.values(config.sites);
        // What the settings ask for, so a missing permission shows as "not active" instead of looking enforced.
        const wantsJs = config.enabled && (config.defaults.js === 'block' || sites.some(s => s.js === 'block'));
        const wantsSiteCookies = privacyMode && (['session', 'block'].includes(config.privacy.cookies) || sites.some(s => s.cookies && s.cookies !== 'allow'));
        const wantsBrowserCookies = privacyMode && config.privacy.cookies !== 'allow';
        const wantsFingerprinting = privacyMode && firefox && config.privacy.fingerprinting === 'on';
        if (config.enabled && config.mode === 'adblock') out.paused = 'adblock'; // cookie and fingerprinting settings kept, not applied
        if (!firefox && await has('contentSettings')) {
            out.js = await applyContent('javascript', config, 'js', { allow: 'allow', block: 'block' }, config.enabled, config.defaults.js);
            out.cookies = await applyContent('cookies', config, 'cookies', { allow: 'allow', session: 'session_only', block: 'block' }, privacyMode,
                { block: 'block', session: 'session' }[config.privacy.cookies]);
        } else if (!firefox) {
            if (wantsJs) out.js = { inactive: 'permission' };
            if (wantsSiteCookies) out.cookies = { inactive: 'permission' };
        }
        if (!(await has('privacy'))) {
            if (wantsBrowserCookies && (firefox || config.privacy.cookies === 'block-third-party')) out.cookieBrowser = { inactive: 'permission' };
            if (wantsFingerprinting) out.fingerprinting = { inactive: 'permission' };
        } else {
            const want = privacyMode ? config.privacy.cookies : 'allow';
            const w = chrome.privacy.websites;
            if (firefox) {
                const behavior = { 'block-third-party': 'reject_third_party', block: 'reject_all' }[want];
                out.cookieBrowser = await setting(w.cookieConfig, behavior ? { behavior } : undefined);
                if (w.resistFingerprinting) out.fingerprinting = await setting(w.resistFingerprinting, privacyMode && config.privacy.fingerprinting === 'on' ? true : undefined);
            } else if (w.thirdPartyCookiesAllowed) {
                out.cookieBrowser = await setting(w.thirdPartyCookiesAllowed, want === 'block-third-party' ? false : undefined);
            }
        }
        return out;
    }

    // Clears the data of one "Forget me" site: the origins or host names Shield saw open (never wider than that,
    // except Chromium cookies, which the browser removes per registrable domain).
    async function forget(hosts) {
        if (!(await has('browsingData'))) return { ok: false, error: 'Permission to clear site data was not given.' };
        const bd = chrome.browsingData;
        try {
            if (firefox) {
                // Default cookie store only: never private-window data (container tabs are not cleared either).
                // If the broader set is refused, the narrower one is reported as exactly that.
                const opts = { hostnames: hosts, cookieStoreId: 'firefox-default' };
                const removed = [], notes = [];
                try { await bd.remove(opts, { cookies: true, localStorage: true, indexedDB: true }); removed.push('cookies', 'localStorage', 'indexedDB'); }
                catch (broad) {
                    await bd.remove(opts, { cookies: true, localStorage: true });
                    removed.push('cookies', 'localStorage');
                    notes.push(`IndexedDB was not removed (${broad.message})`);
                }
                // Firefox refuses service workers together with a cookie store; private windows run none, so the host
                // names alone cannot reach private data here.
                try { await bd.remove({ hostnames: hosts }, { serviceWorkers: true }); removed.push('serviceWorkers'); }
                catch (sw) { notes.push(`Service workers were not removed (${sw.message})`); }
                return { ok: true, types: removed, scope: hosts, ...(notes.length ? { note: notes.join('; ') } : {}) };
            }
            const origins = hosts.flatMap(h => [`https://${h}`, `http://${h}`]);
            const types = { cookies: true, localStorage: true, indexedDB: true, cacheStorage: true, serviceWorkers: true, fileSystems: true, cache: true };
            await bd.remove({ origins }, types);
            return { ok: true, types: Object.keys(types), scope: origins };
        } catch (err) {
            return { ok: false, error: err.message };
        }
    }

    return { caps, apply, forget, has };
})();
