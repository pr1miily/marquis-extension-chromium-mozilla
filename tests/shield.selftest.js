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
            getContexts: async () => [], onInstalled: evt(), onStartup: evt(), onConnect: evt(), id: 'lab' },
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

// setup(env) runs before background.js, to add stubs a test needs (tabs, browsingData, events it fires).
function loadWorker(setup) {
    const env = makeChrome();
    if (setup) setup(env);
    const context = vm.createContext({
        chrome: env.chrome, console: { log() {}, warn() {}, error() {} },
        setTimeout, clearTimeout, setInterval, clearInterval, URL, URLSearchParams, Blob, TextEncoder, TextDecoder,
        // shield/catalog.json comes from env.catalog, other extension files from env.files; nothing else is fetched
        fetch: async (url) => {
            if (String(url).endsWith('shield/catalog.json')) return { json: async () => env.catalog };
            const file = Object.keys(env.files || {}).find(f => String(url).endsWith(f));
            if (file) return { json: async () => env.files[file] };
            throw new Error('no network in the self-test');
        }
    });
    context.self = context;
    context.importScripts = (...files) => files.forEach(f => {
        if (/tool_registry|notify_sources|badge|focus_timer|url_list|dnr_registry|shield|site_blocklist|download_/.test(f)) vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), context, { filename: f });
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

    // Hardening: Forget me lifecycle (background.js) with the browser's tabs and site-data API simulated.
    {
        const world = { tabs: [], removed: [], fail: 0, startup: [], updated: [], closed: [] };
        const env = loadWorker((e) => {
            e.chrome.tabs.query = async () => JSON.parse(JSON.stringify(world.tabs));
            e.chrome.tabs.onUpdated = { addListener: (l) => world.updated.push(l) };
            e.chrome.tabs.onRemoved = { addListener: (l) => world.closed.push(l) };
            e.chrome.runtime.onStartup = { addListener: (l) => world.startup.push(l) };
            e.chrome.permissions = { contains: async () => true, onAdded: { addListener() {} }, onRemoved: { addListener() {} } };
            e.chrome.browsingData = { remove: async (opts) => {
                if (world.fail > 0) { world.fail--; throw new Error('simulated failure'); }
                world.removed.push(opts.origins.filter(o => o.startsWith('https://')).map(o => o.slice(8)).join());
            } };
        });
        const { context, store, listeners } = env;
        const S = context.ShieldCore;
        const wait = async (n = 3) => { for (let i = 0; i < n; i++) await settle(); };
        const open = async (id, url) => { world.tabs.push({ id, url }); world.updated.forEach(l => l(id, { url }, { id, url })); await wait(); };
        const close = async (...ids) => { world.tabs = world.tabs.filter(t => !ids.includes(t.id)); for (const id of ids) world.closed.forEach(l => l(id, {})); await wait(4); };
        const pending = () => store.local.shieldForgetPending || {};
        const log = () => store.session.shieldForgetLog || [];

        await open(1, 'https://one.test/a');
        await S.setProfile('one.test', { forget: true }); await wait();
        check('forget 1: turning it on records a tab that is already open', (pending()['one.test'] || {}).hosts?.join() === 'one.test');
        await close(1);
        check('forget 4: last tab closed -> the browser removes that site only, confirmed in the log', world.removed.join('|') === 'one.test'
            && log()[0].ok && log()[0].site === 'one.test' && !pending()['one.test']);

        world.removed = [];
        await open(2, 'https://two.test/'); await open(3, 'https://www.two.test/');
        await S.setProfile('two.test', { forget: true }); await wait();
        check('forget 2: several open tabs of the site recorded', (pending()['two.test'] || {}).hosts?.sort().join() === 'two.test,www.two.test');
        await close(2);
        check('forget 3: one tab closed while another stays open -> nothing deleted', world.removed.length === 0);
        await close(3);
        check('forget 4: the last one closed -> every host seen is removed', world.removed.join('|') === 'two.test,www.two.test');

        world.removed = [];
        await open(4, 'https://three.test/'); await S.setProfile('three.test', { forget: true }); await wait();
        await S.setProfile('three.test', { forget: null }); await wait();
        check('forget 5: turning it off cancels the waiting cleanup at once', !pending()['three.test']);
        await close(4);
        check('forget 5: closing the last tab afterwards deletes nothing', world.removed.length === 0 && !log().some(e => e.site === 'three.test'));
        await open(5, 'https://three.test/'); await S.setProfile('three.test', { forget: true }); await wait();
        await close(5);
        check('forget 6: turned on again -> cleared normally', world.removed.join('|') === 'three.test');

        world.removed = [];
        await S.setProfile('par.test', { forget: true }); await S.setProfile('kid.par.test', { forget: true }); await wait();
        await open(6, 'https://par.test/'); await open(7, 'https://kid.par.test/');
        check('forget 12: overlapping entries keep their own hosts', pending()['par.test']?.hosts.join() === 'par.test' && pending()['kid.par.test']?.hosts.join() === 'kid.par.test');
        await S.setProfile('par.test', { forget: null }); await wait();
        await close(6, 7);
        check('forget 7: parent turned off, child still on -> only the child is removed', world.removed.join('|') === 'kid.par.test');

        world.removed = [];
        await S.setProfile('par2.test', { forget: true }); await S.setProfile('kid.par2.test', { forget: true }); await wait();
        await open(8, 'https://kid.par2.test/');
        await S.setProfile('kid.par2.test', { forget: null }); await wait();
        check('forget: child turned off, parent on -> its host moves to the parent entry', pending()['par2.test']?.hosts.join() === 'kid.par2.test' && !pending()['kid.par2.test']);
        await close(8);
        check('forget: ... and is removed under the parent', world.removed.join('|') === 'kid.par2.test' && log()[0].site === 'par2.test');

        world.removed = [];
        await S.setProfile('shop.dom.test', { forget: true, scope: 'host' }); await wait();
        await open(9, 'https://shop.dom.test/'); await open(10, 'https://www.dom.test/');
        await close(9);
        check('forget: a tab on the same registrable domain (cookie scope) postpones the cleanup', world.removed.length === 0);
        await close(10);
        check('forget: ... and it runs once that tab closes', world.removed.join('|') === 'shop.dom.test');

        world.removed = []; world.fail = 1;
        await S.setProfile('fail.test', { forget: true }); await wait();
        await open(11, 'https://fail.test/'); await close(11);
        check('forget 10: a failed removal is logged as not cleared and stays pending', !log()[0].ok && pending()['fail.test']?.attempts === 1 && /simulated/.test(pending()['fail.test'].error));
        await open(12, 'https://unrelated.test/'); await close(12);
        check('forget 10: retried on the next tab close and then confirmed', world.removed.join('|') === 'fail.test' && !pending()['fail.test']);

        world.removed = []; world.fail = 99;
        await S.setProfile('cap.test', { forget: true }); await wait();
        await open(13, 'https://cap.test/'); await close(13);
        for (let i = 0; i < 7; i++) { await open(30 + i, 'https://unrelated.test/'); await close(30 + i); }
        check('forget: automatic retries stop after 5 failures', pending()['cap.test']?.attempts === 5 && world.fail === 94);
        world.fail = 0;
        await new Promise(r => listeners.message.forEach(l => l({ action: 'shieldForgetRetry' }, { url: 'chrome-extension://lab/shield.html' }, r)));
        await wait();
        check('forget: "Retry now" from the Shield page tries again', world.removed.join('|') === 'cap.test' && !pending()['cap.test']);

        world.removed = [];
        await S.setProfile('sim.test', { forget: true }); await wait();
        await open(14, 'https://sim.test/'); await open(15, 'https://sim.test/b');
        await close(14, 15);
        check('forget 11: two tabs closing together -> one removal', world.removed.join('|') === 'sim.test');

        world.removed = [];
        await S.setProfile('off.test', { forget: true }); await wait();
        await open(16, 'https://off.test/');
        await S.update({ enabled: false }); await wait();
        await close(16);
        check('forget: paused while Shield is off (kept, nothing deleted)', world.removed.length === 0 && !!pending()['off.test']);
        await S.update({ enabled: true }); await wait();
        await open(17, 'https://unrelated.test/'); await close(17);
        check('forget: cleared once Shield is on again and the site is closed', world.removed.join('|') === 'off.test');

        world.removed = [];
        await S.setProfile('boot.test', { forget: true }); await wait();
        await context.chrome.storage.local.set({ shieldForgetPending: { 'boot.test': ['boot.test'] } }); // 2.0 record format
        world.tabs = [];
        world.startup.forEach(l => l());
        setTimeout(() => world.tabs.push({ id: 20, url: 'https://boot.test/' }), 1500); // the session restores it a moment later
        await new Promise(r => setTimeout(r, 6500));
        check('forget 8: browser start waits for restored tabs; the restored site is not cleared', world.removed.length === 0 && pending()['boot.test']?.hosts.join() === 'boot.test');
        world.tabs = [{ id: 21, url: 'chrome://newtab/' }];
        world.startup.forEach(l => l());
        await new Promise(r => setTimeout(r, 5000));
        check('forget 9: start after a crash without the site restored -> cleared (old record format read)', world.removed.join('|') === 'boot.test' && !pending()['boot.test']);
        check('forget: private-window tabs are never recorded', (() => { const before = JSON.stringify(pending()); world.updated.forEach(l => l(40, { url: 'https://cap.test/' }, { id: 40, url: 'https://cap.test/', incognito: true })); return true; })()
            && (await wait(), !pending()['cap.test']));
    }
    // Hardening: browser settings with a missing permission are reported as not active, never as applied.
    {
        const env = loadWorker((e) => { e.chrome.permissions = { contains: async () => false, onAdded: { addListener() {} }, onRemoved: { addListener() {} } }; });
        const S = env.context.ShieldCore;
        await S.update({ defaults: { ...S.DEFAULTS, js: 'block' }, privacy: { fingerprinting: 'off', cookies: 'block-third-party' } });
        await settle(); await settle(); await settle();
        const st = (env.store.session.shieldStatus || {}).privacy || {};
        check('permissions: JavaScript and cookie policy without permission show as not active', st.js?.inactive === 'permission' && st.cookieBrowser?.inactive === 'permission', st);
        await S.update({ mode: 'adblock' }); await settle(); await settle(); await settle();
        const ab = (env.store.session.shieldStatus || {}).privacy || {};
        check('Adblock-Only: cookie settings reported as paused, saved values untouched', ab.paused === 'adblock' && !ab.cookieBrowser
            && env.store.local.shieldConfig.privacy.cookies === 'block-third-party', ab);
    }
    // Hardening: badge coordinator across a worker restart (same storage.session, fresh worker).
    {
        const store = {};
        const src = fs.readFileSync(path.join(root, 'scripts/badge.js'), 'utf8');
        const worker = () => {
            const writes = [];
            const ctx = vm.createContext({ console: { warn() {} }, chrome: {
                action: { setBadgeText: async (d) => writes.push([d.tabId ?? 'global', d.text]), setBadgeBackgroundColor: async () => {} },
                storage: { session: { get: async (k) => ({ [k]: store[k] && JSON.parse(JSON.stringify(store[k])) }), set: async (o) => Object.assign(store, JSON.parse(JSON.stringify(o))) } } } });
            ctx.globalThis = ctx;
            vm.runInContext(src, ctx);
            return { B: ctx.MarquisBadge, text: (tab) => (writes.filter(w => w[0] === tab).at(-1) || [])[1] };
        };
        const w1 = worker();
        await w1.B.set('notifications', { text: '2', color: '#ef4444' }); await w1.B.set('shield', { text: '9' }, 5);
        await w1.B.set('scan', { text: 'SCAN' }, 6); await w1.B.set('capture', { text: 'ERR' }, 7); await w1.B.flush();
        const w2 = worker(); // the first worker stopped; its Maps are gone
        await w2.B.set('shield', { text: '10' }, 5); await w2.B.flush();
        check('badge restart: saved states come back before the first write (the unread count still beats the Shield count)', w2.text(5) === '2');
        await w2.B.reconcile({ tabs: [5, 6], drop: ['scan'] }); await w2.B.flush();
        check('badge restart: SCAN of a capture that ran in the stopped worker is cleared from the tab; a closed tab is forgotten',
            w2.text(6) === null && !w2.B.state().tabs[6] && !w2.B.state().tabs[7]);
        await w2.B.clear('notifications'); await w2.B.flush();
        check('badge restart: clearing the unread count shows the restored Shield count again', w2.text(5) === '10' && w2.text('global') === '');
        await Promise.all([w2.B.set('shield', { text: '11' }, 5), w2.B.set('capture', { text: 'ERR' }, 5), w2.B.clear('shield', 5)]); await w2.B.flush();
        check('badge: concurrent updates are applied in order', w2.text(5) === 'ERR' && !w2.B.state().tabs[5].shield);
    }
    // Hardening: background.js rebuilds badge owners from their sources after a worker start.
    for (const recorderAlive of [true, false]) {
        const writes = [];
        const any = () => new Proxy(function () {}, { get: (_, k) => (k === 'then' ? undefined : any()), apply: () => Promise.resolve() });
        const env = loadWorker((e) => {
            e.store.session.marquisBadgeState = { global: { notifications: { text: '1', color: '#ef4444' }, recorder: { text: 'REC', color: '#ef4444' } },
                tabs: { 31: { scan: { text: 'SCAN', color: '#6366f1' } }, 32: { shield: { text: '4', color: '#475569' } } } };
            e.store.session.recorderWindowId = 99;
            e.store.session.shieldCount_32 = 4;
            e.store.local.marquisNotifications = [{ id: 1, isRead: false }, { id: 2, isRead: false }];
            e.store.local.shieldConfig = { badge: true };
            e.chrome.tabs.query = async () => [{ id: 31 }, { id: 32 }];
            e.chrome.windows = new Proxy({ get: async (id) => { if (!recorderAlive) throw new Error('No window'); return { id }; } }, { get: (t, k) => (k in t ? t[k] : any()) });
            e.chrome.runtime.sendMessage = async (m) => (m.action === 'marquisRecorderState' ? { text: 'II', color: '#f59e0b' } : undefined);
            e.chrome.action = { setBadgeText: async (d) => writes.push([d.tabId ?? 'global', d.text]), setBadgeBackgroundColor: async () => {} };
        });
        await new Promise(r => setTimeout(r, 400));
        const st = env.context.MarquisBadge.state();
        if (recorderAlive) check('worker start: the recorder window is asked for its real state (paused), stale SCAN dropped, Shield count restored',
            st.global.recorder?.text === 'II' && !st.tabs[31] && st.tabs[32]?.shield?.text === '4' && (writes.filter(w => w[0] === 'global').at(-1) || [])[1] === 'II', { st, writes });
        else check('worker start: recorder window gone -> its badge cleared, unread count recomputed from storage (2)',
            !st.global.recorder && st.global.notifications?.text === '2' && !env.store.session.recorderWindowId, { st });
    }

    // ---- Inspector: requests vs domains, who is behind them, what is confirmed ----
    {
        const env = loadWorker((e) => {
            e.listeners.error = [];
            e.chrome.webRequest = new Proxy({ onErrorOccurred: { addListener: (l) => e.listeners.error.push(l) } }, { get: (t, k) => t[k] || { addListener() {} } });
            e.catalog.push({ id: 'shield_ads', name: 'Ads list', category: 'ads', dnrRules: 10, modes: ['standard'] },
                { id: 'shield_priv', name: 'Privacy list', category: 'privacy', dnrRules: 10, modes: ['standard'] });
            Object.assign(e.statics.sizes, { shield_ads: 10, shield_priv: 10 });
            e.store.session.shieldStatus = { enabledRulesets: ['shield_ads', 'shield_priv'] };
            e.files = {
                // doubleclick.net on the privacy list on purpose: a known ad service stays Advertising
                'shield/hostindex.json': { lists: ['shield_ads', 'shield_priv'], hosts: { 'doubleclick.net': [1], 'google-analytics.com': [1],
                    'ads.unknown.test': [0], 'pixel.unknown.test': [1], 'd1.cloudfront.net': [0] } },
                'shield/trackers.json': JSON.parse(fs.readFileSync(path.join(root, 'shield/trackers.json'), 'utf8')),
            };
        });
        const { context, listeners, store } = env;
        const send = (msg) => new Promise(res => {
            let answered = false;
            const sender = { url: context.chrome.runtime.getURL('shield.html') };
            for (const l of listeners.message) { const keep = l(msg, sender, (r) => { answered = true; res(r); }); if (keep === true || answered) return; }
            res(undefined);
        });
        const wait = (ms) => new Promise(r => setTimeout(r, ms));
        const fire = (tabId, url, error = 'net::ERR_BLOCKED_BY_CLIENT') => listeners.error.forEach(l => l({ tabId, type: 'script', url, error,
            initiator: 'https://news.test', timeStamp: Date.now(), incognito: false }));
        await wait(200);
        for (let i = 0; i < 3; i++) fire(7, `https://securepubads.g.doubleclick.net/tag${i}.js`);
        for (let i = 0; i < 2; i++) fire(7, `https://www.google-analytics.com/a${i}.js`);
        fire(7, 'https://ads.unknown.test/b.js');
        fire(7, 'https://pixel.unknown.test/p.gif');
        fire(7, 'https://pixel.unknown.test/q.gif', 'NS_ERROR_ABORT'); // Firefox reports aborts, not blocks
        fire(7, 'https://d1.cloudfront.net/t.js');
        fire(7, 'https://other.test/x.js'); // blocked by an extension, no Shield list names the host
        await wait(300);
        let r = await send({ action: 'shieldInspect', tabId: 7 });
        const dom = (res, host) => res.domains.find(d => d.host === host) || {};
        const hosts = r.domains.map(d => d.host);
        check('inspector: one host, three requests -> three requests, one domain', dom(r, 'securepubads.g.doubleclick.net').n === 3 && hosts.filter(h => h.includes('doubleclick')).length === 1);
        check('inspector: different hosts raise the domain count (5 Shield domains, 9 requests)', r.domains.filter(d => d.n > 0).length === 5 && r.total === 9);
        check('inspector: domains grouped, no duplicates, most requests first', new Set(hosts).size === hosts.length && r.domains.every((d, i, a) => !i || a[i - 1].n >= d.n) && hosts.at(-1) === 'other.test');
        check('inspector: known services named with company and category', dom(r, 'securepubads.g.doubleclick.net').service?.name === 'Google Marketing'
            && dom(r, 'securepubads.g.doubleclick.net').service?.company === 'Google' && dom(r, 'www.google-analytics.com').service?.name === 'Google Analytics'
            && dom(r, 'www.google-analytics.com').kind === 'analytics');
        check('inspector: unknown hosts stay listed with no invented service (CDN parent not used)', hosts.includes('ads.unknown.test') && dom(r, 'ads.unknown.test').service === null
            && dom(r, 'd1.cloudfront.net').service === null && dom(r, 'd1.cloudfront.net').n === 1);
        check('inspector: purpose comes from the tracker data only; an unknown host is "unknown" whatever list blocked it',
            dom(r, 'ads.unknown.test').kind === 'unknown' && dom(r, 'pixel.unknown.test').kind === 'unknown' && dom(r, 'd1.cloudfront.net').kind === 'unknown'
            && dom(r, 'securepubads.g.doubleclick.net').kind === 'advertising', ['ads.unknown.test', 'pixel.unknown.test', 'd1.cloudfront.net'].map(x => dom(r, x).kind));
        check('inspector: the blocking list category is kept apart from the purpose', dom(r, 'ads.unknown.test').category === 'ads'
            && dom(r, 'pixel.unknown.test').category === 'privacy'
            // doubleclick.net sits on the privacy list in this fixture: its purpose stays Advertising, its list says privacy
            && dom(r, 'securepubads.g.doubleclick.net').category === 'privacy' && dom(r, 'securepubads.g.doubleclick.net').kind === 'advertising');
        const ev = (host) => r.events.filter(e => e.host === host);
        check('inspector: blocks Shield cannot account for are kept apart (not in the total)', dom(r, 'other.test').n === 0 && dom(r, 'other.test').u === 1
            && r.other === 1 && ev('other.test')[0]?.basis === 'unattributed');
        check('inspector: Chrome blocks say blocked, Firefox aborts say stopped', ev('securepubads.g.doubleclick.net').every(e => e.result === 'blocked')
            && ev('pixel.unknown.test').map(e => e.result).sort().join() === 'blocked,stopped');
        check('inspector: total matches the badge count', store.session.shieldCount_7 === r.total);
        fire(7, 'https://www.google-analytics.com/late.js');
        await wait(1300); // flushed by the timer: the popup refreshes from this storage change
        check('inspector: a new request updates the stored request and domain counts', store.session.shieldCount_7 === 10
            && store.session.shieldHosts_7.hosts['www.google-analytics.com'].n === 3);
        for (let i = 0; i < 250; i++) fire(7, `https://securepubads.g.doubleclick.net/more${i}.js`);
        await wait(600);
        r = await send({ action: 'shieldInspect', tabId: 7 });
        check('inspector: the log keeps the newest 200, the totals keep counting', r.events.length === 200 && r.cap === 200 && r.total === 260
            && dom(r, 'securepubads.g.doubleclick.net').n === 253);
        fire(9, 'https://metrics.news.test/m.js'); // the page's own site (news.test): first party, still not named
        fire(9, 'https://ads.unknown.test/c.js');
        await wait(1300);
        r = await send({ action: 'shieldInspect', tabId: 9 });
        check('inspector: a host of the page\'s own site is marked as part of it; a third party is not', dom(r, 'metrics.news.test').firstParty === true
            && dom(r, 'metrics.news.test').service === null && !dom(r, 'ads.unknown.test').firstParty, r.domains);
        for (let i = 0; i < 1005; i++) fire(8, `https://x${i}.doubleclick.net/a.js`);
        await wait(1500);
        r = await send({ action: 'shieldInspect', tabId: 8 });
        check('inspector: at most 1,000 hosts kept, requests from more are counted apart', r.domains.length === 1000 && r.more === 5 && r.total === 1005);
        listeners.committed.forEach(l => l({ tabId: 7, frameId: 0, url: 'https://news.test/next' }));
        await settle();
        check('inspector: a new page clears the log, count and domains', !('shieldHosts_7' in store.session) && !('shieldCount_7' in store.session) && !('shieldInspect_7' in store.session));
        const S = context.ShieldCore;
        check('inspector: lookups need the data, a bare TLD never matches', S.serviceOf(null, 'doubleclick.net') === null && S.serviceOf({ domains: { net: 0 }, services: [['X', 'advertising', null]] }, 'a.net') === null);
        // Purpose corrections (tools/shield/tracker_overrides.json), checked against the shipped data.
        const db = JSON.parse(fs.readFileSync(path.join(root, 'shield/trackers.json'), 'utf8'));
        const purpose = (host) => S.purposeOf(S.serviceOf(db, host));
        check('purpose: monitoring is Diagnostics, never Advertising (Raygun, Sentry, New Relic)', ['api.raygun.io', 'o1.ingest.sentry.io', 'bam.nr-data.net'].every(x => purpose(x) === 'diagnostics'),
            ['api.raygun.io', 'o1.ingest.sentry.io', 'bam.nr-data.net'].map(purpose));
        check('purpose: CAPTCHA and bot checks are Security', ['www.recaptcha.net', 'js.hcaptcha.com', 'challenges.cloudflare.com', 'client.px-cloud.net'].every(x => purpose(x) === 'security'));
        check('purpose: CDNs and hosting are Infrastructure, not Advertising', ['jsdelivr.net', 'unpkg.com', 'fonts.googleapis.com', 'akamaihd.net'].every(x => purpose(x) === 'infrastructure'));
        check('purpose: a subdomain of shared hosting is not credited to the host company (could be anyone)', purpose('d1abc.cloudfront.net') === 'unknown');
        check('purpose: identity graphs are Cross-site tracking; fingerprinting services are Fingerprinting', purpose('idsync.rlcdn.com') === 'cross_site'
            && purpose('dpm.demdex.net') === 'cross_site' && purpose('fpnpmcdn.net') === 'fingerprinting');
        check('purpose: consent platforms are Consent', ['cdn.cookielaw.org', 'consent.cookiebot.com', 'sdk.privacy-mgmt.com'].every(x => purpose(x) === 'consent'));
        check('purpose: ads and analytics keep their purpose', purpose('securepubads.g.doubleclick.net') === 'advertising' && purpose('www.google-analytics.com') === 'analytics');
        check('purpose: a host the data does not know is Unknown service, not a tracker', purpose('cdn.some-unknown-site.example') === 'unknown'
            && S.PURPOSES.unknown === 'Unknown service');
        check('purpose: every data category maps to a purpose label', [...new Set(db.services.map(x => x[1]))].every(c => S.PURPOSES[S.purposeOf({ category: c })]));
        check('list labels: every catalog category and custom filters have a label', [...new Set(JSON.parse(fs.readFileSync(path.join(root, 'shield/catalog.json'), 'utf8')).map(l => l.category)), 'custom']
            .every(c => S.listLabel(c)));
    }

    console.log(failed ? `${failed} FAILED` : 'ALL PASS');
    process.exitCode = failed ? 1 : 0;
})();
