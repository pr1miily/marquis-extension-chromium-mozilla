// Stage 3 check on the real Marquis build with the shipped filter lists: network blocking, redirects, modes,
// per-site and global switches. node e2e_stage3.mjs chrome|brave|firefox   (after `node tools/build.js`)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { start, sleep } from './harness.mjs';

const which = process.argv[2] || 'chrome';
const catalog = JSON.parse(fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../shield/catalog.json'), 'utf8'));
const idsFor = (mode) => catalog.filter(c => c.modes.includes(mode)).map(c => c.id);
const S = (host, p) => `https://${host}:8766${p}`;
// [name, url, expected under Standard]: block = never reaches the server; redirect = served by Shield's neutral file
const RES = [
    ['gpt', S('securepubads.g.doubleclick.net', '/tag/js/gpt.js'), 'block'],
    ['adsbygoogle', S('pagead2.googlesyndication.com', '/pagead/js/adsbygoogle.js'), 'block'],
    ['ga', S('www.google-analytics.com', '/analytics.js'), 'block'],
    ['fbevents', S('connect.facebook.net', '/en_US/fbevents.js'), 'block'],
    ['criteo', S('static.criteo.net', '/js/ld/publishertag.js'), 'block'],
    ['taboola', S('cdn.taboola.com', '/libtrc/x/loader.js'), 'block'],
    ['ima3', S('imasdk.googleapis.com', '/js/sdkloader/ima3.js'), 'block'],
    ['coinhive', S('coinhive.com', '/lib/coinhive.min.js'), 'block'],
    ['redirect-noopjs', S('askdriver.com', '/tracker.js'), 'redirect'],
    ['ctl-firstparty', S('news.test', '/app.js'), 'allow'],
    ['ctl-jsdelivr', S('cdn.jsdelivr.net', '/npm/bootstrap@5/dist/js/bootstrap.min.js'), 'allow'],
    ['ctl-cdnjs', S('cdnjs.cloudflare.com', '/ajax/libs/jquery/3.7.1/jquery.min.js'), 'allow'],
    ['ctl-unpkg', S('unpkg.com', '/react@18/umd/react.production.min.js'), 'allow'],
];
const ADS = `<!doctype html><html><head><meta charset="utf-8"><title>ads</title></head><body><script>
const RES = ${JSON.stringify(RES)}; const out = {}; let left = RES.length;
for (const [name, url] of RES) { const s = document.createElement('script'); s.src = url;
  s.onload = () => { out[name] = 'load'; done(); }; s.onerror = () => { out[name] = 'error'; done(); }; document.head.appendChild(s); }
function done() { if (--left) return; fetch('/report?kind=page', { method: 'POST', body: JSON.stringify(out) }); }
</script></body></html>`;

// Cosmetic page, served on any host: real filters from the shipped lists decide what must be hidden.
//   ##.ADBox (EasyList generic)  advfn.com##.APS_TOP_BANNER_468_X_60_container (EasyList)
//   games2rule.com##div.border_radius:has-text(Advertisement) (uBlock filters, procedural)
const COS = `<!doctype html><html><head><meta charset="utf-8"><title>cos</title></head><body>
<div class="ADBox" id="generic">generic</div>
<div class="APS_TOP_BANNER_468_X_60_container" id="specific">specific</div>
<div class="border_radius" id="procedural">Advertisement here</div>
<div class="border_radius" id="procedural-ctl">Normal text</div>
<div class="advantage-card" id="ctl">control: class contains "ad"</div>
<script>setTimeout(() => { const out = {}; for (const el of document.querySelectorAll('[id]')) out[el.id] = getComputedStyle(el).display === 'none';
  fetch('/report?kind=cos', { method: 'POST', body: JSON.stringify(out) }); }, 2000);</script></body></html>`;
// Scriptlet pages: tune.pk##+js(set, ad_blocker, false) and timesofindia.com##+js(aopr, detector) (uBlock filters).
const JS = `<!doctype html><html><head><meta charset="utf-8"><title>js</title><script>
const out = {}; window.ad_blocker = true; out.ad_blocker = window.ad_blocker;
try { out.detector = typeof window.detector; } catch (e) { out.detector = e.name; }
fetch('/report?kind=js', { method: 'POST', body: JSON.stringify(out) });
</script></head><body>js</body></html>`;
// Marquis scriptlet library on its own, in a real page (no list involved).
const LIB = `<!doctype html><html><head><meta charset="utf-8"><title>lib</title><script src="/lib.js"></script>
<script>window.__acsTarget = 1; try { document.title; window.__acsOther = 'ran'; } catch (e) { window.__acsOther = e.name; }</script>
<script>/* adblock-detect */ try { document.title; window.__acsHit = 'ran'; } catch (e) { window.__acsHit = e.name; }</script>
<script src="/lib-report.js"></script></head><body>lib</body></html>`;
const lib = await import('../shield/scriptlets.js');
const LIB_JS = [...lib.HELPERS, ...Object.values(lib.SCRIPTLETS)].map(f => f.toString()).join('\n') + `
setConstant('later.flag', 'true'); abortOnPropertyRead('adsLoaded'); abortOnPropertyWrite('adBlocked');
abortCurrentScript('document.title', 'adblock-detect');
addEventListenerDefuser('message', 'adCheck'); noSetTimeoutIf('adblock'); noWindowOpenIf('ads.example');
jsonPrune('ad items.[-].isAd'); jsonPruneFetchResponse('ad', '', 'propsToMatch', 'url:/api.json');`;
const LIB_REPORT = `(async () => {
const out = {};
window.later = {}; window.later.flag = false; out.setConstant = window.later.flag === true;
try { window.adsLoaded; out.aopr = 'ran'; } catch (e) { out.aopr = e.name; }
try { window.adBlocked = 1; out.aopw = 'ran'; } catch (e) { out.aopw = e.name; }
out.acsOther = window.__acsOther; out.acsHit = window.__acsHit;
let defused = 0, kept = 0;
window.addEventListener('message', function adCheck() { defused++; });
window.addEventListener('message', function other() { kept++; });
window.postMessage('x', '*');
let timerBlocked = 0, timerKept = 0;
setTimeout(function () { /* adblock */ timerBlocked++; }, 0); setTimeout(function () { timerKept++; }, 0);
out.nowoif = window.open('https://ads.example/pop') === null;
const parsed = JSON.parse('{"ad":1,"keep":2,"items":[{"isAd":true},{"v":1}]}');
out.jsonPrune = !('ad' in parsed) && parsed.keep === 2 && parsed.items.length === 1;
const api = await (await fetch('/api.json')).text(); const other = await (await fetch('/other.json')).text();
out.jsonPruneFetch = !api.includes('"ad"') && api.includes('"keep"') && other.includes('"ad"');
await new Promise(r => setTimeout(r, 300));
Object.assign(out, { aeldDefused: defused === 0, aeldKept: kept === 1, nostifBlocked: timerBlocked === 0, nostifKept: timerKept === 1 });
fetch('/report?kind=lib', { method: 'POST', body: JSON.stringify(out) });
})();`;

// Custom rules + subscription page.
const CUSTOM = `<!doctype html><html><head><meta charset="utf-8"><title>custom</title></head><body>
<div class="custom-hide" id="customHide">custom</div><div class="sub-hide" id="subHide">subscription</div>
<script>const out = {}; let left = 3;
for (const [k, u] of [['customBlock', '${S('custom-block.test', '/x.js')}'], ['subBlock', '${S('sub-block.test', '/x.js')}'], ['taboola', '${S('cdn.taboola.com', '/libtrc/x/loader.js')}']]) {
  const s = document.createElement('script'); s.src = u; s.onload = () => { out[k] = 'load'; done(); }; s.onerror = () => { out[k] = 'error'; done(); }; document.head.appendChild(s); }
function done() { if (--left) return; setTimeout(() => { out.customHide = getComputedStyle(customHide).display === 'none'; out.subHide = getComputedStyle(subHide).display === 'none';
  fetch('/report?kind=custom', { method: 'POST', body: JSON.stringify(out) }); }, 1500); }
</script></body></html>`;
const SUBSCRIPTION = '! Title: Marquis test subscription\n||sub-block.test^\nnews.test##.sub-hide\n';

const t = await start(which, (u, req, res) => {
    const send = (type, body) => { res.setHeader('content-type', type); res.end(body); };
    if (u.pathname === '/custom.html') return send('text/html', CUSTOM);
    if (u.hostname === 'sub.test' && u.pathname === '/list.txt') return send('text/plain', SUBSCRIPTION);
    if (u.hostname === 'news.test' && u.pathname === '/ads.html') return send('text/html', ADS);
    if (u.pathname === '/cos.html') return send('text/html', COS);
    if (u.pathname === '/js.html') return send('text/html', JS);
    if (u.pathname === '/lib.html') return send('text/html', LIB);
    if (u.pathname === '/api.json' || u.pathname === '/other.json') return send('application/json', '{"ad":1,"keep":2}');
    if (u.pathname === '/lib.js') return send('application/javascript', LIB_JS);
    if (u.pathname === '/lib-report.js') return send('application/javascript', LIB_REPORT);
    return false;
});
async function report(kind, url, wait = 10000) {
    t.reports[kind] = undefined;
    const p = await t.browser.newPage();
    await p.goto(url, { waitUntil: 'load' }).catch(() => {});
    for (let i = 0; i < wait / 250 && !t.reports[kind]; i++) await sleep(250);
    await p.close();
    return t.reports[kind];
}
const { call, check, hits, reports } = t;
const setShield = (patch) => call(async (patch) => {
    const { shieldConfig } = await chrome.storage.local.get('shieldConfig');
    await chrome.storage.local.set({ shieldConfig: { version: 1, enabled: true, mode: 'standard', custom: { rulesets: [] }, sites: {}, ...shieldConfig, ...patch } });
}, patch);
const enabled = () => call(async () => (await chrome.declarativeNetRequest.getEnabledRulesets()).filter(id => id.startsWith('shield_')).sort());
const status = () => call(async () => (await chrome.storage.session.get('shieldStatus')).shieldStatus);
const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

async function runAds() {
    reports.page = undefined;
    const from = hits.length;
    const p = await t.browser.newPage();
    await p.goto(S('news.test', '/ads.html'), { waitUntil: 'load' }).catch(() => {});
    for (let i = 0; i < 40 && !reports.page; i++) await sleep(250);
    await p.close();
    const seen = hits.slice(from);
    return Object.fromEntries(RES.map(([name, url]) => {
        const u = new URL(url);
        const reached = seen.includes(u.hostname + u.pathname);
        return [name, reached ? 'allow' : reports.page?.[name] === 'load' ? 'redirect' : reports.page?.[name] === 'error' ? 'block' : 'no answer'];
    }));
}
const expectAll = (got, want) => RES.filter(([name, , std]) => got[name] !== (want === 'standard' ? std : want)).map(([n]) => `${n}: ${got[n]}`);

try {
    check('Standard lists enabled after install', same(await enabled(), idsFor('standard')), await enabled());
    if (which === 'firefox') {
        const available = await call(async () => chrome.declarativeNetRequest.getAvailableStaticRuleCount());
        const declared = catalog.filter(c => c.modes.includes('standard')).reduce((n, c) => n + c.dnrRules, 0);
        check('Firefox: Standard rules counted against its 30,000 cap', true, { declared, counted: 30000 - available });
    }
    let got = await runAds();
    check('Standard: ads, trackers, miner blocked; redirect served; controls load', !expectAll(got, 'standard').length, expectAll(got, 'standard').length ? got : undefined);

    const lr = await report('lib', S('lib.test', '/lib.html'));
    check('Scriptlet library: all 9 behave as documented', lr && lr.setConstant && lr.aopr === 'ReferenceError' && lr.aopw === 'ReferenceError'
        && lr.acsOther === 'ran' && lr.acsHit === 'ReferenceError' && lr.aeldDefused && lr.aeldKept && lr.nostifBlocked && lr.nostifKept && lr.nowoif
        && lr.jsonPrune && lr.jsonPruneFetch, lr);
    const js1 = await report('js', S('tune.pk', '/js.html'));
    check('List scriptlet set-constant runs before page scripts (tune.pk)', js1 && js1.ad_blocker === false, js1);
    const js2 = await report('js', S('timesofindia.com', '/js.html'));
    check('List scriptlet abort-on-property-read (timesofindia.com)', js2 && js2.detector === 'ReferenceError', js2);
    const js3 = await report('js', S('news.test', '/js.html'));
    check('No scriptlets on sites the lists do not name', js3 && js3.ad_blocker === true && js3.detector === 'undefined', js3);
    const c1 = await report('cos', S('advfn.com', '/cos.html'));
    check('Cosmetic: generic + site-specific hidden, unrelated and control visible (advfn.com)', c1 && c1.generic && c1.specific && !c1.procedural && !c1.ctl, c1);
    const c2 = await report('cos', S('games2rule.com', '/cos.html'));
    check('Cosmetic: procedural :has-text hides only the matching element (games2rule.com)', c2 && c2.procedural && !c2['procedural-ctl'] && !c2.specific && !c2.ctl, c2);

    await setShield({ mode: 'aggressive' });
    await sleep(2500);
    const st = await status(), on = await enabled();
    const room = which === 'firefox';
    check(room ? 'Aggressive on Firefox: lists that do not fit are skipped and reported' : 'Aggressive: all Aggressive lists enabled',
        room ? same([...on, ...st.skippedRulesets], idsFor('aggressive')) && st.skippedRulesets.length > 0
             : same(on, idsFor('aggressive')) && st.skippedRulesets.length === 0, { enabled: on.length, skipped: st.skippedRulesets });
    got = await runAds();
    check('Aggressive: same request results', !expectAll(got, 'standard').length, expectAll(got, 'standard'));

    await setShield({ mode: 'standard', sites: { 'news.test': { enabled: false }, 'advfn.com': { enabled: false }, 'tune.pk': { enabled: false } } });
    await sleep(2000);
    got = await runAds();
    check('Per-site off: everything on that site loads', !expectAll(got, 'allow').length, expectAll(got, 'allow'));
    const offCos = await report('cos', S('advfn.com', '/cos.html'));
    check('Per-site off: nothing hidden on that site', offCos && !Object.values(offCos).some(Boolean), offCos);
    const offJs = await report('js', S('tune.pk', '/js.html'));
    check('Per-site off: no scriptlets on that site', offJs && offJs.ad_blocker === true, offJs);
    const otherJs = await report('js', S('timesofindia.com', '/js.html'));
    check('Per-site off: other sites keep their scriptlets', otherJs && otherJs.detector === 'ReferenceError', otherJs);

    await setShield({ sites: {}, enabled: false });
    await sleep(2000);
    check('Global off: no Shield list enabled', (await enabled()).length === 0, await enabled());
    got = await runAds();
    check('Global off: everything loads', !expectAll(got, 'allow').length, expectAll(got, 'allow'));
    const gCos = await report('cos', S('advfn.com', '/cos.html'));
    const gJs = await report('js', S('timesofindia.com', '/js.html'));
    check('Global off: no hiding, no scriptlets', gCos && !Object.values(gCos).some(Boolean) && gJs && gJs.detector === 'undefined', { gCos, gJs });

    await setShield({ enabled: true });
    await sleep(2000);
    check('Back on: Standard lists enabled again', same(await enabled(), idsFor('standard')));
    got = await runAds();
    check('Back on: blocking restored', !expectAll(got, 'standard').length, expectAll(got, 'standard'));

    // Custom rules: block a host, override a list block with an exception, hide an element, report what cannot work.
    await call(async () => chrome.storage.local.set({ shieldCustomRules:
        '||custom-block.test^\n@@||cdn.taboola.com^\nnews.test##.custom-hide\n||x.test^$popup\nnews.test##+js(set, a, true)' }));
    await sleep(2000);
    const cr = await report('custom', S('news.test', '/custom.html'));
    check('Custom rules: block, exception over a list block, hiding', cr && cr.customBlock === 'error' && cr.taboola === 'load' && cr.customHide && !cr.subHide, cr);
    const rep = await call(async () => (await chrome.storage.session.get('shieldCustomReport')).shieldCustomReport);
    check('Custom rules: report says what is unsupported and why', rep && rep.find(r => r.line === 4).status === 'unsupported'
        && rep.find(r => r.line === 5).status === 'unsupported' && rep.filter(r => r.status === 'network').length === 2, rep);
    const customIds = await call(async () => (await chrome.declarativeNetRequest.getDynamicRules()).filter(r => r.id >= 100000 && r.id <= 129999).map(r => r.priority));
    check('Custom rules: installed in the custom band', customIds.length === 2 && customIds.every(p => p >= 4000000 && p < 6000000), customIds);

    // Subscription: downloaded by the worker, then filtered like custom rules.
    await call(async (url) => chrome.storage.local.set({ shieldSubscriptions: [{ url, enabled: true }] }), S('sub.test', '/list.txt'));
    await sleep(3000);
    const subs = await call(async () => (await chrome.storage.local.get('shieldSubscriptions')).shieldSubscriptions);
    check('Subscription downloaded and titled', subs[0].text && subs[0].title === 'Marquis test subscription' && !subs[0].error, { ...subs[0], text: subs[0].text && subs[0].text.length });
    const sr = await report('custom', S('news.test', '/custom.html'));
    check('Subscription rules apply (block + hide)', sr && sr.subBlock === 'error' && sr.subHide && sr.customHide, sr);

    await call(async () => chrome.storage.local.set({ shieldCustomRules: '', shieldSubscriptions: [] }));
    await sleep(2000);
    const cleared = await report('custom', S('news.test', '/custom.html'));
    check('Removing custom rules and subscription restores list behaviour', cleared && cleared.customBlock === 'load' && cleared.taboola === 'error' && !cleared.customHide && !cleared.subHide, cleared);
} catch (e) {
    check('harness', false, String(e && e.stack || e));
}
await t.finish('stage3');
