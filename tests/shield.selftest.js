// Self-test for the DNR rule registry (scripts/dnr_registry.js), Shield settings (scripts/shield.js) and their
// use in background.js: Focus, Shield and the Simulator each change only their own rules, and Focus keeps
// priority over every Shield exception. Runs the real service worker against an in-memory chrome stub whose
// declarativeNetRequest enforces what the browsers enforce (unique ids, priority range, rule quotas, atomic updates).
//   node tests/shield.selftest.js
const fs = require('fs'), path = require('path'), vm = require('vm');
const root = path.resolve(__dirname, '..');

function makeChrome() {
    const store = { local: {}, session: {}, sync: {} };
    const listeners = { storage: [], message: [], removed: [], committed: [], before: [] };
    const rules = { dynamic: [], session: [] };
    const statics = { enabled: new Set(['other_ruleset']), cap: 30000, sizes: { other_ruleset: 100 } };
    let registered = [{ id: 'other_feature_script', js: ['x.js'], matches: ['<all_urls>'] }]; // not Shield's
    const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
    const area = (name) => ({
        async get(keys) {
            const all = store[name], out = {};
            [].concat(keys ?? Object.keys(all)).forEach(k => { if (k in all) out[k] = clone(all[k]); });
            return out;
        },
        async set(obj) {
            const changes = {};
            for (const [k, v] of Object.entries(obj)) { changes[k] = { oldValue: store[name][k], newValue: clone(v) }; store[name][k] = clone(v); }
            listeners.storage.forEach(l => l(changes, name));
        },
        async remove(keys) {
            const changes = {};
            [].concat(keys).forEach(k => { changes[k] = { oldValue: store[name][k] }; delete store[name][k]; });
            listeners.storage.forEach(l => l(changes, name));
        }
    });
    const dnrConst = { MAX_NUMBER_OF_DYNAMIC_RULES: 30000, MAX_NUMBER_OF_SESSION_RULES: 5000, MAX_NUMBER_OF_ENABLED_STATIC_RULESETS: 50,
        GUARANTEED_MINIMUM_STATIC_RULES: 30000, MAX_NUMBER_OF_REGEX_RULES: 1000 };
    // Same checks the browsers make, applied atomically: on any error nothing changes.
    const update = (kind) => async ({ removeRuleIds = [], addRules = [] }) => {
        const next = rules[kind].filter(r => !removeRuleIds.includes(r.id));
        for (const r of addRules) {
            if (next.some(x => x.id === r.id)) throw new Error(`Rule with id ${r.id} does not have a unique ID.`);
            if (!Number.isInteger(r.priority) || r.priority < 1 || r.priority > 2147483647) throw new Error(`bad priority ${r.priority}`);
            next.push(clone(r));
        }
        const max = kind === 'dynamic' ? dnrConst.MAX_NUMBER_OF_DYNAMIC_RULES : dnrConst.MAX_NUMBER_OF_SESSION_RULES;
        if (next.length > max) throw new Error(`${kind} rule count exceeded`);
        rules[kind] = next;
    };
    const declarativeNetRequest = {
        ...dnrConst,
        getDynamicRules: async () => clone(rules.dynamic),
        getSessionRules: async () => clone(rules.session),
        updateDynamicRules: update('dynamic'),
        updateSessionRules: update('session'),
        isRegexSupported: async () => ({ isSupported: true }),
        getEnabledRulesets: async () => [...statics.enabled],
        getAvailableStaticRuleCount: async () => statics.cap - [...statics.enabled].reduce((n, id) => n + (statics.sizes[id] || 0), 0),
        updateEnabledRulesets: async ({ disableRulesetIds = [], enableRulesetIds = [] }) => {
            const next = new Set(statics.enabled);
            disableRulesetIds.forEach(id => next.delete(id));
            enableRulesetIds.forEach(id => next.add(id));
            if ([...next].reduce((n, id) => n + (statics.sizes[id] || 0), 0) > statics.cap) throw new Error('exceeds GUARANTEED_MINIMUM_STATIC_RULES');
            statics.enabled = next;
        },
    };
    const evt = (bucket) => ({ addListener: (l) => bucket && listeners[bucket].push(l), removeListener() {} });
    const anything = () => new Proxy(function () {}, { get: (_, k) => (k === 'then' ? undefined : anything()), apply: () => Promise.resolve() });
    const chrome = new Proxy({
        storage: { local: area('local'), session: area('session'), sync: area('sync'), onChanged: evt('storage') },
        runtime: { getURL: (p) => `chrome-extension://lab/${p.replace(/^\//, '')}`, onMessage: evt('message'),
            getContexts: async () => [], onInstalled: evt(), onStartup: evt(), id: 'lab' },
        tabs: new Proxy({ onRemoved: evt('removed') }, { get: (t, k) => (k in t ? t[k] : anything()) }),
        webNavigation: { onCommitted: evt('committed'), onBeforeNavigate: evt('before') },
        declarativeNetRequest,
        scripting: {
            getRegisteredContentScripts: async () => clone(registered),
            unregisterContentScripts: async ({ ids }) => { registered = registered.filter(s => !ids.includes(s.id)); },
            registerContentScripts: async (list) => {
                for (const sc of list) if (registered.some(r => r.id === sc.id)) throw new Error(`Duplicate script ID '${sc.id}'`);
                registered.push(...clone(list));
            },
            updateContentScripts: async (list) => {
                for (const sc of list) {
                    const i = registered.findIndex(r => r.id === sc.id);
                    if (i < 0) throw new Error(`Script with ID '${sc.id}' does not exist.`);
                    registered[i] = { ...registered[i], ...clone(sc) };
                }
            },
            insertCSS: async () => {},
        },
    }, { get: (t, k) => (k in t ? t[k] : anything()) });
    return { chrome, store, listeners, rules, statics, dnrConst, catalog: [], scripts: () => registered };
}

function loadWorker() {
    const env = makeChrome();
    const context = vm.createContext({
        chrome: env.chrome, console: { log() {}, warn() {}, error() {} },
        setTimeout, clearTimeout, setInterval, clearInterval, URL, URLSearchParams, Blob, TextEncoder, TextDecoder,
        // shield/catalog.json comes from env.catalog; nothing else is fetched
        fetch: async (url) => { if (String(url).endsWith('shield/catalog.json')) return { json: async () => env.catalog }; throw new Error('no network in the self-test'); }
    });
    context.self = context;
    context.importScripts = (...files) => files.forEach(f => {
        if (/notify_sources|badge|focus_timer|url_list|dnr_registry|shield|site_blocklist/.test(f)) vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), context, { filename: f });
    });
    vm.runInContext(fs.readFileSync(path.join(root, 'background.js'), 'utf8'), context, { filename: 'background.js' });
    return { ...env, context };
}

const settle = () => new Promise(r => setTimeout(r, 40));
let failed = 0;
const check = (name, ok) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`); if (!ok) failed++; };
const rejects = async (p) => { try { await p; return false; } catch { return true; } };
const ids = (list, lo, hi) => list.filter(r => r.id >= lo && r.id <= hi);

(async () => {
    // ---- Registry ----
    {
        const { context, rules, dnrConst } = loadWorker();
        const D = context.MarquisDnr;
        const block = (host) => ({ action: { type: 'block' }, condition: { requestDomains: [host] } });
        await D.replace('focus', [block('a.test'), block('b.test')]);
        check('registry: ids from the owner range', rules.dynamic.map(r => r.id).join() === '7000,7001');
        check('registry: focus priority is the access band', rules.dynamic.every(r => r.priority === 14000000));
        await D.replace('shieldSites', [block('c.test')]);
        await D.replace('focus', [block('d.test')]);
        check('registry: replacing focus leaves shield rules', ids(rules.dynamic, 10000, 14999).length === 1 && ids(rules.dynamic, 7000, 7999).length === 1);
        await D.replace('shieldSites', []);
        check('registry: clearing shield leaves focus rules', rules.dynamic.length === 1 && rules.dynamic[0].condition.requestDomains[0] === 'd.test');
        const before = JSON.stringify(rules.dynamic);
        check('registry: more rules than the range throws', await rejects(D.replace('focus', Array.from({ length: 1001 }, () => block('x.test')))));
        check('registry: priority outside the band throws', await rejects(D.replace('shieldCustom', [{ ...block('x.test'), priority: D.BAND_WIDTH + 1 }])));
        check('registry: a refused replace changes nothing', JSON.stringify(rules.dynamic) === before);
        await D.replace('shieldCustom', [{ ...block('x.test'), priority: 5 }]);
        check('registry: rule priority is added to the band', ids(rules.dynamic, 100000, 129999)[0].priority === 4000004);
        await Promise.all([D.replace('focus', [block('e.test')]), D.replace('focus', [block('f.test'), block('g.test')])]);
        check('registry: overlapping replaces run one at a time', ids(rules.dynamic, 7000, 7999).map(r => r.condition.requestDomains[0]).join() === 'f.test,g.test');
        check('registry: unknown owner throws', await rejects(D.replace('nobody', [])));
        // Firefox: 5,000 dynamic rules in total, 2,000 kept for Focus and the Website Blocklist.
        dnrConst.MAX_NUMBER_OF_DYNAMIC_RULES = 5000;
        context.chrome.declarativeNetRequest.MAX_NUMBER_OF_DYNAMIC_RULES = 5000;
        check('registry: Firefox leaves Shield 3,000 dynamic rules', D.limits().shieldDynamic === 3000);
        await D.replace('shieldSites', Array.from({ length: 2000 }, () => block('s.test')));
        check('registry: Shield total over its share throws', await rejects(D.replace('shieldCustom', Array.from({ length: 1001 }, () => block('x.test')))));
        await D.replace('focus', Array.from({ length: 1000 }, () => block('f.test')));
        check('registry: Focus keeps its full range when Shield is at its share', ids(rules.dynamic, 7000, 7999).length === 1000);
    }

    // ---- Shield settings (pure) ----
    {
        const { context } = loadWorker();
        const S = context.ShieldCore;
        const d = S.normalize({ enabled: 'yes', mode: 'turbo', sites: { 'Bad Host': { enabled: false }, 'ok.test': { enabled: false }, 'on.test': { enabled: true } }, custom: { rulesets: ['shield_a', 3, 'shield_a'] } });
        check('settings: defaults for bad values', d.enabled === true && d.mode === 'standard' && d.version === 2);
        check('settings: only valid switched-off hosts kept', JSON.stringify(Object.keys(d.sites)) === '["ok.test"]');
        check('settings: custom list ids cleaned', JSON.stringify(d.custom.rulesets) === '["shield_a"]');
        // Shield 2.0 fields are additive: a missing or old config reads with defaults that keep the earlier behaviour.
        check('settings: missing config = Standard, on', JSON.stringify(S.normalize(undefined)) === JSON.stringify({ version: 2, enabled: true, mode: 'standard',
            previousMode: 'standard', custom: { rulesets: [] }, regional: [], video: { enabled: true, autoSkip: true }, badge: false, defaults: S.DEFAULTS,
            privacy: { fingerprinting: 'off', cookies: 'allow' }, sites: {} }), S.normalize(undefined));
        check('settings: hostOf', S.hostOf('https://www.Example.com/a?b') === 'www.example.com' && S.hostOf('chrome://settings') === null && S.hostOf('nope') === null);
        const catalog = [
            { id: 'shield_a', rules: 18000, modes: ['standard', 'aggressive'] },
            { id: 'shield_b', rules: 9000, modes: ['aggressive'] },
            { id: 'shield_c', rules: 5000, modes: ['aggressive'] },
        ];
        const ff = S.rulesetsFor(S.normalize({ mode: 'aggressive' }), catalog, { rules: 30000, rulesets: 20 });
        check('settings: Firefox room keeps lists in order, skips the rest', ff.enable.join() === 'shield_a,shield_b' && ff.skipped.join() === 'shield_c');
        const cr = S.rulesetsFor(S.normalize({ mode: 'aggressive' }), catalog, { rules: 300000, rulesets: 50 });
        check('settings: Chrome room enables all of Aggressive', cr.enable.length === 3 && !cr.skipped.length);
        check('settings: Standard enables only Standard lists', S.rulesetsFor(S.normalize({}), catalog, { rules: 300000, rulesets: 50 }).enable.join() === 'shield_a');
        check('settings: Custom enables the picked lists', S.rulesetsFor(S.normalize({ mode: 'custom', custom: { rulesets: ['shield_c'] } }), catalog, { rules: 300000, rulesets: 50 }).enable.join() === 'shield_c');
        check('settings: off enables nothing', S.rulesetsFor(S.normalize({ enabled: false }), catalog, { rules: 300000, rulesets: 50 }).enable.length === 0);
        check('settings: site rule is allowAllRequests for off hosts', JSON.stringify(S.siteRules(S.normalize({ sites: { 'a.test': { enabled: false } } })).map(r => [r.action.type, r.condition.requestDomains])) === '[["allowAllRequests",["a.test"]]]');
        check('settings: no site rules while Shield is off', S.siteRules(S.normalize({ enabled: false, sites: { 'a.test': { enabled: false } } })).length === 0);
    }

    // ---- Focus and Shield together in the worker ----
    {
        const env = loadWorker();
        const { context, store, rules, statics } = env;
        env.catalog.push({ id: 'shield_a', dnrRules: 18000, modes: ['standard', 'aggressive'], scriptlets: { file: 'shield/scriptlets/shield_a.js', hosts: ['ads.test', '1.2.3.4'] } },
            { id: 'shield_b', dnrRules: 15000, modes: ['aggressive'], scriptlets: { rules: 0 } });
        Object.assign(statics.sizes, { shield_a: 18000, shield_b: 15000 });
        await context.chrome.storage.local.set({ focusBlockedSites: ['example.com'],
            focusState: { isRunning: true, startTime: Date.now(), duration: 1500, mode: 'focus' } });
        await context.ShieldCore.setSite('example.com', false);
        await settle();
        const focus = ids(rules.dynamic, 7000, 7999), site = ids(rules.dynamic, 10000, 14999);
        check('worker: Focus rule installed in its band', focus.length === 1 && focus[0].action.type === 'redirect' && focus[0].priority === 14000000);
        check('worker: Shield site exception installed', site.length === 1 && site[0].action.type === 'allowAllRequests' && site[0].condition.requestDomains[0] === 'example.com');
        check('worker: Focus outranks the Shield exception', focus[0].priority > site[0].priority);
        check('worker: Standard ruleset enabled, other extension rulesets kept', statics.enabled.has('shield_a') && !statics.enabled.has('shield_b') && statics.enabled.has('other_ruleset'));
        const sc = env.scripts();
        const cos = sc.find(x => x.id === 'shield_cosmetics'), js = sc.find(x => x.id === 'shield_js_shield_a');
        check('worker: cosmetic script registered at document_start, all frames, off site excluded', cos && cos.runAt === 'document_start' && cos.allFrames && cos.excludeMatches.join() === '*://*.example.com/*');
        check('worker: scriptlets registered in the page world for their hosts (IP without subdomain)', js && js.world === 'MAIN' && js.matches.join() === '*://*.ads.test/*,*://1.2.3.4/*' && js.excludeMatches.length === 1);
        check('worker: other content scripts kept', sc.some(x => x.id === 'other_feature_script'));
        await context.ShieldCore.update({ mode: 'aggressive' });
        await settle();
        check('worker: Firefox-size room skips what does not fit', store.session.shieldStatus.skippedRulesets.join() === 'shield_b' && !statics.enabled.has('shield_b'));
        statics.cap = 330000;
        await context.ShieldCore.update({ mode: 'standard' });
        await context.ShieldCore.update({ mode: 'aggressive' });
        await settle();
        check('worker: Chrome-size room enables Aggressive', statics.enabled.has('shield_b') && store.session.shieldStatus.skippedRulesets.length === 0);
        await context.ShieldCore.update({ enabled: false });
        await settle();
        check('worker: Shield off lifts Shield rulesets and exceptions', ![...statics.enabled].some(id => id.startsWith('shield_')) && ids(rules.dynamic, 10000, 14999).length === 0);
        check('worker: Shield off keeps Focus rules and other rulesets', ids(rules.dynamic, 7000, 7999).length === 1 && statics.enabled.has('other_ruleset'));
        check('worker: Shield off unregisters only Shield scripts', env.scripts().map(x => x.id).join() === 'other_feature_script');
        check('worker: Shield off keeps the settings', store.local.shieldConfig.enabled === false && store.local.shieldConfig.sites['example.com'].off === true);
        await context.ShieldCore.update({ enabled: true });
        await context.chrome.storage.local.remove('focusState');
        await settle();
        check('worker: Focus end leaves Shield rules', ids(rules.dynamic, 7000, 7999).length === 0 && ids(rules.dynamic, 10000, 14999).length === 1 && statics.enabled.has('shield_a'));
        check('worker: setSite on again removes the exception', await (async () => {
            await context.ShieldCore.setSite('example.com', true); await settle();
            return ids(rules.dynamic, 10000, 14999).length === 0;
        })());
        check('worker: setSite rejects a non-host', await rejects(context.ShieldCore.setSite('not a host', false)));
    }

    // ---- Simulator framing ----
    {
        const { context, listeners, rules } = loadWorker();
        const send = (msg, sender) => new Promise(res => {
            let answered = false;
            for (const l of listeners.message) { const keep = l(msg, sender, (r) => { answered = true; res(r); }); if (keep === true || answered) return; }
            res(undefined);
        });
        const page = (tabId, frameId = 0) => ({ tab: { id: tabId }, frameId, url: context.chrome.runtime.getURL('simulator.html') + '?url=https%3A%2F%2Fa.test' });
        const r1 = await send({ action: 'simulatorFraming', on: true }, page(5));
        await send({ action: 'simulatorFraming', on: true }, page(2002980640));
        const sim = () => rules.session.filter(r => r.id >= 1000000 && r.id <= 1000009);
        check('simulator: one rule for all simulator tabs', r1 && r1.ok && sim().length === 1 && sim()[0].condition.tabIds.join() === '5,2002980640');
        check('simulator: rule in the simulator band', sim()[0].priority === 12000000 && sim()[0].action.type === 'modifyHeaders');
        const framed = await send({ action: 'simulatorFraming', on: true }, page(7, 3));
        const other = await send({ action: 'simulatorFraming', on: true }, { tab: { id: 8 }, frameId: 0, url: 'https://evil.test/' });
        check('simulator: framed copies and other pages are refused', framed.ok === false && other.ok === false && sim()[0].condition.tabIds.length === 2);
        listeners.removed.forEach(l => l(5));
        await settle();
        check('simulator: closed tab dropped', sim()[0].condition.tabIds.join() === '2002980640');
        listeners.committed.forEach(l => l({ tabId: 2002980640, frameId: 0, url: 'https://elsewhere.test/' }));
        await settle();
        check('simulator: tab that left the simulator dropped, rule gone', sim().length === 0);
        await context.MarquisDnr.replace('shieldTemp', [{ action: { type: 'allowAllRequests' }, condition: { requestDomains: ['a.test'], resourceTypes: ['main_frame'] } }]);
        await send({ action: 'simulatorFraming', on: true }, page(9));
        check('simulator: Shield session rules and the simulator rule coexist', sim().length === 1 && rules.session.some(r => r.id === 20000));
    }

    // ---- Stage 4: site entries (Allowlist scope, temporary, profiles) ----
    {
        const { context } = loadWorker();
        const S = context.ShieldCore;
        const p = (i) => { try { return JSON.stringify(S.parseSiteInput(i)); } catch (e) { return 'error'; } };
        check('sites: input parsing', p('https://Shop.Example.com/a?b') === '{"host":"shop.example.com"}' && p('example.com') === '{"host":"example.com"}'
            && p('*.example.com') === '{"host":"example.com","scope":"subdomains"}' && p('bücher.de') === '{"host":"xn--bcher-kva.de"}'
            && p('not a site') === 'error' && p('') === 'error', [p('https://Shop.Example.com/a?b'), p('bücher.de'), p('not a site')]);
        const v1 = S.normalize({ sites: { 'old.test': { enabled: false } } });
        check('sites: version 1 entries read as Allowlist with subdomains', v1.version === 2 && JSON.stringify(v1.sites['old.test']) === '{"scope":"subdomains","off":true}');
        const now = 1000000;
        const cfg = S.normalize({ sites: {
            'a.test': { off: true }, 'exact.test': { off: true, scope: 'host' }, 'gone.test': { off: true, until: now - 1 },
            'strict.test': { block3p: 'scripts' }, 'kid.strict.test': { cosmetic: false }, 'lax.strict.test': { block3p: 'lists' }, 'all.test': { block3p: 'all' },
            'deep.a.test': { block3p: 'all' } } });
        const rules = S.siteRules(cfg, now);
        const allow = rules.filter(r => r.action.type === 'allowAllRequests');
        check('sites: subdomain Allowlist uses requestDomains, exact uses an anchored regex, expired ignored',
            allow[0].condition.requestDomains.join() === 'a.test' && allow[1].condition.regexFilter === '^https?://(?:exact\\.test)(?::[0-9]+)?/'
            && !JSON.stringify(rules).includes('gone.test'), allow);
        const scripts3p = rules.find(r => r.condition.resourceTypes && r.condition.resourceTypes.join() === 'script');
        // Shield 2.0: a child that does not set block3p inherits it (kid.strict.test); one that sets another value is excluded.
        check('sites: block third-party scripts, a child setting another value excluded, others inherit', scripts3p && scripts3p.condition.domainType === 'thirdParty'
            && scripts3p.condition.initiatorDomains.join() === 'strict.test' && scripts3p.condition.excludedInitiatorDomains.join() === 'lax.strict.test', scripts3p);
        check('sites: Allowlist beats a profile underneath it', S.siteOff(cfg, 'deep.a.test', now) && S.siteOff(cfg, 'x.a.test', now)
            && !S.siteOff(cfg, 'sub.exact.test', now) && S.siteOff(cfg, 'exact.test', now) && !S.siteOff(cfg, 'gone.test', now));
        check('sites: most specific profile wins', S.siteProfile(cfg, 'x.kid.strict.test', now).host === 'kid.strict.test' && S.siteProfile(cfg, 'y.strict.test', now).block3p === 'scripts');
        const ex = S.excludePatterns(cfg, 'cosmetic', now);
        check('sites: script exclusions (Allowlist scope kept, profile off covers subdomains)', ex.includes('*://*.a.test/*') && ex.includes('*://exact.test/*')
            && ex.includes('*://*.kid.strict.test/*') && !ex.some(x => x.includes('gone')) && !ex.some(x => x.includes('*.strict.test/*')), ex);
    }
    {
        const env = loadWorker();
        const { context, store, rules, listeners } = env;
        const S = context.ShieldCore;
        await S.allowSite('https://temp.test/page', { minutes: 5 });
        await settle();
        check('worker: temporary Allowlist entry installed with an end time', store.local.shieldConfig.sites['temp.test'].until > Date.now() && ids(rules.dynamic, 10000, 14999).length === 1);
        await S.setProfile('temp.test', { block3p: 'all' });
        const cfg = store.local.shieldConfig;
        cfg.sites['temp.test'].until = Date.now() - 1000;
        await context.chrome.storage.local.set({ shieldConfig: cfg });
        await settle(); await settle();
        const after = store.local.shieldConfig.sites['temp.test'];
        const site = ids(rules.dynamic, 10000, 14999);
        check('worker: expired entry leaves the Allowlist, its profile stays', after && !after.off && !after.until && after.block3p === 'all'
            && site.length === 1 && site[0].action.type === 'block', { after, site });
        await S.unallowSite('nothing.test');
        await S.setProfile('temp.test', { block3p: null });
        await settle();
        check('worker: entry with nothing left is removed', !store.local.shieldConfig.sites['temp.test'] && ids(rules.dynamic, 10000, 14999).length === 0);

        // Website Blocklist
        await context.SiteBlocklist.add('*.blocked.test');
        await context.SiteBlocklist.add('https://only.test/x', 'host');
        await S.update({ enabled: false });
        await settle();
        const bl = ids(rules.dynamic, 8000, 8999);
        check('blocklist: rules in its own band, above Focus, with Shield off', bl.length === 4 && bl.every(r => r.priority === 14500000)
            && bl.some(r => r.action.type === 'redirect' && r.action.redirect.extensionPath === '/site_blocked.html' && r.condition.requestDomains.join() === 'blocked.test')
            && bl.some(r => r.action.type === 'block' && r.condition.regexFilter && r.condition.resourceTypes.join() === 'sub_frame'), bl);
        await S.allowSite('blocked.test');
        await S.update({ enabled: true });
        await settle();
        check('blocklist: a Shield Allowlist entry for the site leaves the block in place, below it', ids(rules.dynamic, 8000, 8999).length === 4
            && ids(rules.dynamic, 10000, 14999)[0].priority < 14500000);
        for (const l of listeners.before) await l({ tabId: 42, frameId: 0, url: 'https://www.blocked.test/path?q=1' });
        for (const l of listeners.before) await l({ tabId: 43, frameId: 0, url: 'https://open.test/' });
        const send = (msg, sender) => new Promise(res => { for (const l of listeners.message) { if (l(msg, sender, res) === true) return; } res(undefined); });
        const page = (tabId) => ({ tab: { id: tabId }, frameId: 0, url: context.chrome.runtime.getURL('site_blocked.html') });
        const info = await send({ action: 'siteBlockedInfo' }, page(42));
        check('blocklist: blocked page learns the site from the worker', info.host === 'blocked.test' && info.url === 'https://www.blocked.test/path?q=1' && info.scope === 'subdomains', info);
        check('blocklist: nothing recorded for sites that are not blocked', JSON.stringify(await send({ action: 'siteBlockedInfo' }, page(43))) === '{}');
        const forged = await send({ action: 'siteUnblock' }, { tab: { id: 42 }, frameId: 0, url: 'https://evil.test/' });
        const framed = await send({ action: 'siteUnblock' }, { ...page(42), frameId: 2 });
        check('blocklist: unblock refused from other pages and frames', forged.ok === false && framed.ok === false && ids(rules.dynamic, 8000, 8999).length === 4);
        const un = await send({ action: 'siteUnblock' }, page(42));
        check('blocklist: unblock removes only that entry, returns the address', un.ok && un.url === 'https://www.blocked.test/path?q=1'
            && !store.local.siteBlocklist.sites['blocked.test'] && store.local.siteBlocklist.sites['only.test'] && ids(rules.dynamic, 8000, 8999).length === 2, un);
    }

    // ---- Stage 6: statistics (aggregates only) ----
    {
        const { context } = loadWorker();
        const T = context.ShieldStats;
        const now = new Date(2026, 11, 2, 12).getTime();
        const s = T.normalize({ version: 99, days: { x: 1 } });
        check('stats: unknown format starts empty', JSON.stringify(s) === '{"version":1,"days":{}}');
        T.addBlock(s, { at: now, category: 'ads', basis: 'likely', listId: 'shield_easylist', site: 'news.test', domain: 'ads.example' });
        T.addBlock(s, { at: now, category: 'privacy', basis: 'exact', listId: 'shield_easyprivacy', site: 'news.test', domain: 't.example' });
        T.addBlock(s, { at: now, category: null, basis: 'unattributed', site: 'shop.test', domain: 'x.example' });
        T.addBlock(s, { at: now - 86400000, category: 'ads', basis: 'likely', site: 'old.test', domain: 'ads.example' });
        T.addVideo(s, now, 'skipped'); T.addVideo(s, now, 'not-removable'); T.addVideo(s, now, 'bogus');
        for (let i = 0; i < 150; i++) T.addBlock(s, { at: now, category: 'ads', basis: 'likely', site: `s${i}.test`, domain: 'ads.example' });
        s.days['2000-01-01'] = { blocked: { ads: 9 }, basis: {}, sites: {}, domains: {}, lists: {}, video: {} };
        T.trim(s, now);
        const today = s.days[T.dayKey(now)];
        check('stats: categories, attribution basis and unattributed kept apart', today.blocked.ads === 151 && today.blocked.privacy === 1
            && today.blocked.unattributed === 1 && today.basis.exact === 1 && today.basis.likely === 151 && today.basis.unattributed === 1, today.blocked);
        check('stats: video outcomes counted separately, unknown ignored', today.video.skipped === 1 && today.video.notRemovable === 1 && Object.keys(today.video).length === 2);
        check('stats: old days dropped, top 100 sites kept per day', !s.days['2000-01-01'] && Object.keys(today.sites).length === 100 && today.sites['news.test'] === 2);
        const week = T.summary(s, 7, now), day1 = T.summary(s, 1, now);
        check('stats: summary over a day vs a week, with a series', day1.blocked.ads === 151 && week.blocked.ads === 152 && week.series.length === 7
            && week.series[6].blocked === 153 && week.topDomains[0][0] === 'ads.example');
        check('stats: no URLs stored, only hostnames', !JSON.stringify(s).includes('://'));
    }

    // ---- Stage 7: Shield Repair ----
    {
        const { context, store, rules } = loadWorker();
        const S = context.ShieldCore;
        await S.setProfile('site.test', { block3p: 'scripts' });
        await S.repairSite('site.test', 'cosmetic', { minutes: 10 });
        await S.repairSite('site.test', 'allow', { hosts: ['cdn.site.test', 'Bad Host'], minutes: 10 });
        await settle();
        let e = store.local.shieldConfig.sites['site.test'];
        check('repair: temporary changes marked, permanent profile kept', e.cosmetic === false && e.tempAllow.join() === 'cdn.site.test'
            && e.temp.sort().join() === 'cosmetic,tempAllow' && e.until > Date.now() && e.block3p === 'scripts', e);
        const allow = ids(rules.dynamic, 10000, 14999).find(r => r.action.type === 'allow');
        check('repair: allowed host loads only on that site (allow rule, exception band)', allow && allow.condition.requestDomains.join() === 'cdn.site.test'
            && allow.condition.initiatorDomains.join() === 'site.test' && allow.priority === 8000000, allow);
        await S.undoRepair('site.test');
        e = store.local.shieldConfig.sites['site.test'];
        check('repair: undo removes only the temporary changes', e && e.cosmetic === undefined && !e.tempAllow && !e.temp && !e.until && e.block3p === 'scripts', e);
        await S.repairSite('site.test', 'allow', { hosts: ['cdn.site.test'], minutes: 10 });
        await S.keepRepair('site.test');
        e = store.local.shieldConfig.sites['site.test'];
        check('repair: keep turns the temporary allow into a saved narrow exception', e.allow.join() === 'cdn.site.test' && !e.tempAllow && !e.until && !e.temp, e);
        await S.repairSite('other.test', 'scriptlets', { minutes: 5 });
        const cfg = store.local.shieldConfig;
        cfg.sites['other.test'].until = Date.now() - 1;
        await context.chrome.storage.local.set({ shieldConfig: cfg });
        await settle(); await settle();
        check('repair: an expired repair ends on its own (entry with nothing left is removed)', !store.local.shieldConfig.sites['other.test']);
        await S.setProfile('perm.test', { cosmetic: false });
        await S.repairSite('perm.test', 'cosmetic', { minutes: 5 });
        check('repair: a setting already off for good is not made temporary', !store.local.shieldConfig.sites['perm.test'].temp);
        check('repair: unknown kind and empty host list refused', await rejects(S.repairSite('x.test', 'nuke')) && await rejects(S.repairSite('x.test', 'allow', { hosts: [] })));
    }
    // Shield 2.0: global defaults, site overrides and their precedence (pure functions).
    {
        const { context } = loadWorker();
        const S = context.ShieldCore;
        const now = 1000000;
        const old = S.normalize({ mode: 'aggressive', sites: { 'a.test': { block3p: 'scripts', cosmetic: false } } });
        check('2.0 migration: an old config keeps its mode and site settings, defaults keep the old behaviour',
            old.mode === 'aggressive' && old.sites['a.test'].block3p === 'scripts' && old.sites['a.test'].cosmetic === false
            && old.defaults.cosmetic === true && old.defaults.block3p === 'lists' && old.privacy.cookies === 'allow' && old.badge === false, old);
        const cfg = S.normalize({ sites: { 'example.test': { cosmetic: false }, 'shop.example.test': { cosmetic: true },
            'deep.shop.example.test': { cosmetic: false }, 'exact.test': { cosmetic: false, scope: 'host' }, 'off.test': { off: true, cosmetic: true } } });
        const v = (host) => S.effective(cfg, host, 'cosmetic', now);
        check('2.0 precedence: most specific setting wins (parent off, child on, grandchild off), others inherit',
            v('example.test').value === false && v('x.example.test').value === false && v('shop.example.test').value === true
            && v('a.shop.example.test').value === true && v('deep.shop.example.test').value === false && v('other.test').source === 'default',
            ['example.test', 'shop.example.test', 'a.shop.example.test', 'deep.shop.example.test'].map(v));
        check('2.0 exact-host scope: applies to that address only', v('exact.test').value === false && v('sub.exact.test').value === true);
        const scope = S.scriptScope(cfg, 'cosmetic', now);
        check('2.0 content scripts: parent exclusion does not block the child override (own registration, grandchild excluded)',
            scope.base.includes('*://*.example.test/*') && scope.base.includes('*://exact.test/*') && scope.base.includes('*://*.off.test/*')
            && scope.extra.length === 1 && scope.extra[0].matches.join() === '*://*.shop.example.test/*'
            && scope.extra[0].exclude.includes('*://*.deep.shop.example.test/*'), scope);
        const offDefault = S.normalize({ defaults: { cosmetic: false }, sites: { 'on.test': { cosmetic: true } } });
        const s2 = S.scriptScope(offDefault, 'cosmetic', now);
        check('2.0 content scripts: default off runs only where a site turns it on', s2.base === null && s2.extra.length === 1 && s2.extra[0].matches.join() === '*://*.on.test/*', s2);

        const catalog = [
            { id: 'shield_ads', category: 'ads', modes: ['standard', 'aggressive'], rules: 10 },
            { id: 'shield_priv', category: 'privacy', modes: ['standard', 'aggressive'], rules: 10 },
            { id: 'shield_mal', category: 'malware', modes: ['standard', 'aggressive'], rules: 10 },
            { id: 'shield_more', category: 'ads', modes: ['aggressive'], rules: 10 },
            { id: 'shield_de', category: 'regional', modes: [], rules: 10 }];
        const room = { rules: 1000, rulesets: 50 };
        const ab = S.rulesetsFor(S.normalize({ mode: 'adblock', regional: ['shield_de'] }), catalog, room).enable.join();
        check('2.0 Adblock-Only: ads and malware lists, no privacy lists, no Aggressive extras; regional lists added', ab === 'shield_ads,shield_mal,shield_de', ab);
        check('2.0 regional lists added to Standard without switching to Custom',
            S.rulesetsFor(S.normalize({ regional: ['shield_de'] }), catalog, room).enable.join() === 'shield_ads,shield_priv,shield_mal,shield_de');

        const soc = S.normalize({ sites: { 'nofb.test': { socialFacebook: false }, 'yes.nofb.test': { socialFacebook: true } } });
        const fb = S.socialRules(soc, now).filter(r => r.condition.urlFilter === '||connect.facebook.net^*/sdk.js');
        check('2.0 social: default on = narrow allow everywhere except sites that turn it off; a child turning it back on gets its own rule',
            fb.length === 2 && fb[0].action.type === 'allow' && !fb[0].condition.initiatorDomains && fb[0].condition.excludedInitiatorDomains.join() === 'nofb.test'
            && fb[1].condition.initiatorDomains.join() === 'yes.nofb.test', fb);
        const off = S.normalize({ defaults: { socialX: false }, sites: { 'embed.test': { socialX: true } } });
        const xr = S.socialRules(off, now).filter(r => r.condition.urlFilter === '||platform.twitter.com/widgets.js');
        check('2.0 social: default off = only the sites that turn it on', xr.length === 1 && xr[0].condition.initiatorDomains.join() === 'embed.test', xr);
        check('2.0 social: never a whole social network allowed', !S.socialRules(soc, now).some(r => r.condition.requestDomains || /^\|\|[a-z.]+\^?$/.test(r.condition.urlFilter)));

        const js = S.normalize({ sites: { 'nojs.test': { js: 'block' }, 'ok.nojs.test': { js: 'allow' } } });
        const csp = S.siteRules(js, now, { cspJs: true }).filter(r => r.action.type === 'modifyHeaders');
        check('2.0 Firefox JavaScript blocking: CSP header on that site, child allowing JavaScript excluded', csp.length === 1
            && csp[0].condition.requestDomains.join() === 'nojs.test' && csp[0].condition.excludedRequestDomains.join() === 'ok.nojs.test'
            && csp[0].action.responseHeaders[0].value === "script-src 'none'", csp);
        check('2.0 JavaScript blocking: no CSP rules where the browser has a content setting', !S.siteRules(js, now).some(r => r.action.type === 'modifyHeaders'));
    }
    {
        // Shield 2.0: the toolbar badge coordinator (scripts/badge.js).
        const writes = [];
        const ctx = vm.createContext({ console, chrome: { action: {
            setBadgeText: async (d) => writes.push(['text', d.tabId ?? 'global', d.text]), setBadgeBackgroundColor: async (d) => writes.push(['color', d.tabId ?? 'global', d.color]) } } });
        ctx.globalThis = ctx;
        vm.runInContext(fs.readFileSync(path.join(root, 'scripts/badge.js'), 'utf8'), ctx);
        const B = ctx.MarquisBadge;
        const text = (tab) => (writes.filter(w => w[0] === 'text' && w[1] === tab).at(-1) || [])[2];
        await B.set('shield', { text: '12', color: '#475569' }, 5); await B.flush();
        check('badge: Shield count shows on its tab', text(5) === '12');
        await B.set('notifications', { text: '3', color: '#ef4444' }); await B.flush();
        check('badge: a notification count outranks the Shield count', text('global') === '3' && text(5) === '3');
        await B.set('capture', { text: 'ERR', color: '#ef4444' }, 5); await B.flush();
        check('badge: a capture error outranks both', text(5) === 'ERR');
        await B.clear('capture', 5); await B.clear('notifications'); await B.flush();
        check('badge: clearing higher states restores the Shield count', text(5) === '12' && text('global') === '');
        await B.clear('shield', 5); await B.flush();
        check('badge: a tab with no states of its own inherits the global badge again', text(5) === null);
    }

    console.log(failed ? `${failed} FAILED` : 'ALL PASS');
    process.exitCode = failed ? 1 : 0;
})();
