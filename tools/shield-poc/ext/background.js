// Shield PoC background: measures what each browser really offers. Reports to the harness server.
if (typeof ShieldEngine === 'undefined') importScripts('engine.js'); // Chrome SW; Firefox lists it in background.scripts
const dnr = chrome.declarativeNetRequest;
const REPORT = 'http://127.0.0.1:8765/report';
const R = { ua: navigator.userAgent, errors: [] };
const report = (kind, data) => fetch(REPORT + '?kind=' + kind, { method: 'POST', body: JSON.stringify(data) });

// Observation only (no blocking): what the Inspector could see without onRuleMatchedDebug.
const webErrors = [];
chrome.webRequest.onErrorOccurred.addListener(d => webErrors.push({ url: d.url, type: d.type, tabId: d.tabId, error: d.error }),
    { urls: ['<all_urls>'] });
let debugMatches = 0;
const hasDebug = !!(dnr.onRuleMatchedDebug && dnr.onRuleMatchedDebug.addListener);
if (hasDebug) try { dnr.onRuleMatchedDebug.addListener(() => debugMatches++); } catch (e) { R.debugListenerError = String(e); }

// Cosmetics + own scriptlet on commit (dynamic path: works with runtime-updated data).
let engine, engineMs;
const engineReady = (async () => {
    const t0 = performance.now();
    const buf = new Uint8Array(await (await fetch(chrome.runtime.getURL('engine.bin'))).arrayBuffer());
    engine = ShieldEngine.FiltersEngine.deserialize(buf);
    engineMs = Math.round(performance.now() - t0);
})();
const cosmeticLog = [];
chrome.webNavigation.onCommitted.addListener(async ({ tabId, frameId, url }) => {
    if (!/^https?:/.test(url)) return;
    const host = new URL(url).hostname;
    if (host === 'news.test') {
        // Marquis-authored set-constant (PoC): does an onCommitted MAIN-world injection beat inline scripts?
        chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, world: 'MAIN', injectImmediately: true,
            func: (prop, value) => { try { Object.defineProperty(window, prop, { value, configurable: false }); } catch {} },
            args: ['canRunAds', true] }).catch(e => R.errors.push('executeScript: ' + e.message));
    }
    await engineReady;
    const t0 = performance.now();
    const { styles } = engine.getCosmeticsFilters({ url, hostname: host, domain: host.split('.').slice(-2).join('.'),
        getBaseRules: true, getInjectionRules: false, getExtendedRules: false, getRulesFromHostname: true, getRulesFromDOM: false });
    const t1 = performance.now();
    if (styles) await chrome.scripting.insertCSS({ target: { tabId, frameIds: [frameId] }, css: styles, origin: 'USER' })
        .catch(e => R.errors.push('insertCSS: ' + e.message));
    cosmeticLog.push({ host, cssChars: styles.length, lookupMs: +(t1 - t0).toFixed(1), insertMs: +(performance.now() - t1).toFixed(1) });
});

chrome.runtime.onMessage.addListener(async (msg, sender) => {
    if (!msg.shieldDom || !sender.tab) return;
    await engineReady;
    const t0 = performance.now();
    const { styles } = engine.getCosmeticsFilters({ url: sender.url, hostname: new URL(sender.url).hostname,
        domain: new URL(sender.url).hostname.split('.').slice(-2).join('.'), ...msg.shieldDom,
        getBaseRules: false, getInjectionRules: false, getExtendedRules: false, getRulesFromHostname: false, getRulesFromDOM: true });
    if (styles) await chrome.scripting.insertCSS({ target: { tabId: sender.tab.id, frameIds: [sender.frameId] }, css: styles, origin: 'USER' });
    cosmeticLog.push({ host: new URL(sender.url).hostname, domGenericChars: styles.length, ms: +(performance.now() - t0).toFixed(1),
        classes: msg.shieldDom.classes.length });
});

function visit(url, settleMs = 1500) {
    return new Promise(async (resolve) => {
        const tab = await chrome.tabs.create({ url });
        const done = (id, info) => {
            if (id !== tab.id || info.status !== 'complete') return;
            chrome.tabs.onUpdated.removeListener(done);
            setTimeout(async () => resolve({ tabId: tab.id, url: (await chrome.tabs.get(tab.id)).url }), settleMs);
        };
        chrome.tabs.onUpdated.addListener(done);
    });
}

async function main() {
    const K = ['GUARANTEED_MINIMUM_STATIC_RULES', 'MAX_NUMBER_OF_STATIC_RULESETS', 'MAX_NUMBER_OF_ENABLED_STATIC_RULESETS',
        'MAX_NUMBER_OF_DYNAMIC_RULES', 'MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES', 'MAX_NUMBER_OF_SESSION_RULES',
        'MAX_NUMBER_OF_UNSAFE_SESSION_RULES', 'MAX_NUMBER_OF_REGEX_RULES', 'MAX_GETMATCHEDRULES_CALLS_PER_INTERVAL',
        'MAX_NUMBER_OF_DYNAMIC_AND_SESSION_RULES'];
    R.constants = Object.fromEntries(K.map(k => [k, dnr[k] ?? null]));
    R.api = { getAvailableStaticRuleCount: !!dnr.getAvailableStaticRuleCount, getMatchedRules: !!dnr.getMatchedRules,
        onRuleMatchedDebug: hasDebug, setExtensionActionOptions: !!dnr.setExtensionActionOptions,
        updateStaticRules: !!dnr.updateStaticRules, getDisabledRuleIds: !!dnr.getDisabledRuleIds,
        testMatchOutcome: !!dnr.testMatchOutcome, userScripts: !!chrome.userScripts,
        registerContentScripts: !!chrome.scripting.registerContentScripts };
    if (dnr.getAvailableStaticRuleCount) R.availableBefore = await dnr.getAvailableStaticRuleCount();
    let t0 = performance.now();
    try { await dnr.updateEnabledRulesets({ enableRulesetIds: ['easylist', 'easyprivacy', 'ubo_core'] }); }
    catch (e) { R.errors.push('enable: ' + e.message); }
    R.enableRulesetsMs = Math.round(performance.now() - t0);
    R.enabled = await dnr.getEnabledRulesets();
    if (dnr.getAvailableStaticRuleCount) R.availableAfter = await dnr.getAvailableStaticRuleCount();

    // Highest priority each browser accepts (Shield needs bands above and below other features).
    R.priorityAccepted = {};
    for (const p of [1, 2000000000, 2147483647, 2147483648]) {
        try {
            await dnr.updateDynamicRules({ addRules: [{ id: 99, priority: p, action: { type: 'block' }, condition: { requestDomains: ['prio.test'] } }] });
            await dnr.updateDynamicRules({ removeRuleIds: [99] });
            R.priorityAccepted[p] = true;
        } catch (e) { R.priorityAccepted[p] = e.message; }
    }

    // Focus Mode coexistence: Focus redirect (as today, priority 1) vs a Shield allow rule (priority 2).
    const focusRule = (priority) => ({ id: 7000, priority, action: { type: 'redirect', redirect: { extensionPath: '/blocked.html' } },
        condition: { regexFilter: '^https?://([^/]*\\.)?focus\\.test(:\\d+)?/', resourceTypes: ['main_frame'] } });
    const shieldAllow = { id: 20001, priority: 2, action: { type: 'allowAllRequests' }, condition: { requestDomains: ['focus.test'], resourceTypes: ['main_frame'] } };
    await dnr.updateDynamicRules({ removeRuleIds: [7000, 20001], addRules: [focusRule(1)] });
    R.focusAlone = (await visit('http://focus.test:8765/page.html', 300)).url;
    await dnr.updateDynamicRules({ removeRuleIds: [7000, 20001], addRules: [focusRule(1), shieldAllow] });
    R.focusP1_vs_shieldAllowP2 = (await visit('http://focus.test:8765/page.html', 300)).url;
    await dnr.updateDynamicRules({ removeRuleIds: [7000, 20001], addRules: [focusRule(2000000000), { ...shieldAllow, priority: 1001302 }] });
    R.focusHighBand_vs_shieldAllowMax = (await visit('http://focus.test:8765/page.html', 300)).url;
    await dnr.updateDynamicRules({ removeRuleIds: [7000, 20001] });

    try {
        await chrome.scripting.registerContentScripts([{ id: 'sc-set-constant', js: ['scriptlets/set-constant.js'],
            matches: ['*://news.test/*'], runAt: 'document_start', world: 'MAIN', allFrames: true }]);
        R.registeredMainWorld = true;
    } catch (e) { R.registeredMainWorld = e.message; }
    // Ad test page.
    const { tabId } = await visit('http://news.test:8765/ads.html', 2500);
    if (dnr.getMatchedRules) {
        try {
            const m = await dnr.getMatchedRules({ tabId });
            R.matchedRules = { count: m.rulesMatchedInfo.length, sample: m.rulesMatchedInfo.slice(0, 3) };
        } catch (e) { R.matchedRules = 'error: ' + e.message; }
    }
    R.debugMatches = debugMatches;
    // Aggressive-size check: Standard (~18k) + three more lists (~14k) = over 30k.
    try {
        await dnr.updateEnabledRulesets({ enableRulesetIds: ['adguard_base', 'fanboy_annoyance', 'easylist_cookie'] });
        R.over30k = { ok: true, enabled: await dnr.getEnabledRulesets(), available: dnr.getAvailableStaticRuleCount && await dnr.getAvailableStaticRuleCount() };
    } catch (e) { R.over30k = { ok: false, error: e.message, enabled: await dnr.getEnabledRulesets() }; }
    R.webRequestErrors = webErrors.filter(e => e.tabId === tabId);
    R.engineDeserializeMs = engineMs;
    R.cosmetics = cosmeticLog;
    await report('bg', R);
}
chrome.runtime.onInstalled.addListener(() => main().catch(e => report('bg', { fatal: String(e && e.stack || e), ...R })));
