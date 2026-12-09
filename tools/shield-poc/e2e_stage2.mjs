// Stage 2 check on the real Marquis build: Focus, Shield and the Simulator share DNR without breaking each other.
// node e2e_stage2.mjs chrome|brave|firefox   (run `node tools/build.js` in the repo root first)
import { start, sleep } from './harness.mjs';

let framedLoads = 0;
const t = await start(process.argv[2] || 'chrome', (u, req, res) => {
    if (u.pathname === '/framed') { framedLoads++; res.end('ok'); return; }
    if (u.pathname !== '/xfo.html') return false;
    // Refuses framing; only the Simulator's header rule lets it render (and report) inside the simulator.
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('content-type', 'text/html');
    res.end('<!doctype html><title>xfo</title><script>fetch("/framed")</script>framed page');
});
const { call, visit, check, open, base, hits } = t;
const dynamic = () => call(async () => (await chrome.declarativeNetRequest.getDynamicRules()).map(r => ({ id: r.id, p: r.priority, t: r.action.type })));
const session = () => call(async () => (await chrome.declarativeNetRequest.getSessionRules()).map(r => ({ id: r.id, p: r.priority, tabs: r.condition.tabIds })));
// Focus and Shield apply rule changes from storage listeners in the worker: wait until the expected rules show (at
// most 10 s) rather than for a fixed second, which a slow machine (a CI runner's Firefox) can overrun.
const FOCUS = (r) => r.id >= 7000 && r.id <= 7999, SHIELD = (r) => r.id >= 10000 && r.id <= 14999;
const settled = async (ready) => { const end = Date.now() + 10000; let r = await dynamic(); while (!ready(r) && Date.now() < end) { await sleep(250); r = await dynamic(); } return r; };
const setShield = (patch) => call(async (patch) => {
    const { shieldConfig } = await chrome.storage.local.get('shieldConfig');
    await chrome.storage.local.set({ shieldConfig: { version: 1, enabled: true, mode: 'standard', custom: { rulesets: [] }, sites: {}, ...shieldConfig, ...patch } });
}, patch);

try {
    // Probe: does a redirect at priority P beat an allowAllRequests at P - 1? (ids outside every Marquis owner range)
    for (const P of [16777215, 16777216, 2000000000]) {
        await call(async (P) => chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: [900001, 900002], addRules: [
            { id: 900001, priority: P, action: { type: 'redirect', redirect: { extensionPath: '/blocked.html' } }, condition: { requestDomains: ['probe.test'], resourceTypes: ['main_frame'] } },
            { id: 900002, priority: P - 1, action: { type: 'allowAllRequests' }, condition: { requestDomains: ['probe.test'], resourceTypes: ['main_frame'] } }] }), P);
        const won = /blocked\.html/.test(await visit('http://probe.test:8765/'));
        check(`probe: priority ${P} beats ${P - 1}`, P > 16777215 || won, { higherWins: won });
    }
    await call(async () => chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: [900001, 900002] }));

    const status = await call(async () => (await chrome.storage.session.get('shieldStatus')).shieldStatus);
    check('Shield applied its defaults after install', status && !status.error, status);

    // Focus running on focus.test, and Shield switched off for the same site.
    await call(async () => chrome.storage.local.set({ focusBlockedSites: ['focus.test'],
        focusState: { isRunning: true, startTime: Date.now(), duration: 1500, mode: 'focus' } }));
    await setShield({ sites: { 'focus.test': { enabled: false } } });
    let rules = await settled(r => r.some(FOCUS) && r.some(SHIELD));
    const focusRule = rules.find(r => r.id >= 7000 && r.id <= 7999), siteRule = rules.find(r => r.id >= 10000 && r.id <= 14999);
    check('Focus rule in its band', focusRule && focusRule.p === 14000000 && focusRule.t === 'redirect', focusRule);
    check('Shield site exception in its band', siteRule && siteRule.p === 8000000 && siteRule.t === 'allowAllRequests', siteRule);
    const v1 = await visit('http://focus.test:8765/page.html');
    check('Focus blocks the site despite the Shield exception', /blocked\.html/.test(v1), v1);

    await setShield({ enabled: false });
    rules = await settled(r => r.some(FOCUS) && !r.some(SHIELD));
    check('Shield off removes only Shield rules', rules.some(r => r.id >= 7000 && r.id <= 7999) && !rules.some(r => r.id >= 10000 && r.id <= 14999), rules);
    check('Focus still blocks with Shield off', /blocked\.html/.test(await visit('http://focus.test:8765/page.html')));
    const kept = await call(async () => (await chrome.storage.local.get('shieldConfig')).shieldConfig);
    check('Shield off keeps per-site settings', kept.sites['focus.test'] && kept.sites['focus.test'].enabled === false);

    await setShield({ enabled: true });
    await call(async () => chrome.storage.local.remove('focusState'));
    rules = await settled(r => !r.some(FOCUS) && r.some(SHIELD));
    check('Focus end removes only Focus rules', !rules.some(r => r.id >= 7000 && r.id <= 7999) && rules.some(r => r.id >= 10000 && r.id <= 14999), rules);
    check('Site opens after Focus ends', /focus\.test:8765\/page\.html/.test(await visit('http://focus.test:8765/page.html')));

    // Simulator: framing a page that sends X-Frame-Options: DENY, first alone, then with a Shield exception on that site.
    const simulate = async (label) => {
        framedLoads = 0;
        const sim = await open(`${base}/simulator.html?url=${encodeURIComponent('http://frame.test:8765/xfo.html')}`);
        for (let i = 0; i < 20 && !framedLoads; i++) await sleep(250);
        const simRules = await session();
        check(`Simulator rule in its band (${label})`, simRules.length === 1 && simRules[0].id === 1000000 && simRules[0].p === 12000000, simRules);
        check(`Simulator frames an X-Frame-Options page (${label})`, framedLoads > 0, { framedLoads, hits: hits.filter(h => /frame/.test(h)) });
        await sim.close();
        await sleep(800);
        check(`Closing the simulator removes its rule (${label})`, (await session()).length === 0);
    };
    await simulate('no Shield exception');
    const { sites } = await call(async () => (await chrome.storage.local.get('shieldConfig')).shieldConfig);
    await setShield({ sites: { ...sites, 'frame.test': { enabled: false } } });
    await sleep(500);
    await simulate('Shield exception on that site');
} catch (e) {
    check('harness', false, String(e && e.stack || e));
}
await t.finish('stage2');
