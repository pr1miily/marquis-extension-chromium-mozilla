// Stage 4 check on the real Marquis build: Website Blocklist, Allowlist scope and expiry, site profiles.
// node e2e_stage4.mjs chrome|brave|firefox   (after `node tools/build.js`)
import { start, sleep } from './harness.mjs';

const which = process.argv[2] || 'chrome';
const S = (host, p = '/') => `https://${host}:8766${p}`;
// Probe page: one first-party script, one third-party script (a CDN no list blocks), one ad script, and
// elements for generic hiding (EasyList ##.ADBox) and Aggressive-only hiding (Fanboy imcdb.org##.JustWatch).
const PROBE = `<!doctype html><html><head><meta charset="utf-8"><title>probe</title></head><body>
<div class="ADBox" id="generic">generic</div><div class="JustWatch" id="aggressive">aggressive</div>
<iframe id="frame" src="${S('frame.blocked.test', '/framed.html')}"></iframe>
<script>const out = {}; let left = 3;
for (const [k, u] of [['first', '/app.js'], ['third', '${S('cdn.jsdelivr.net', '/npm/x.js')}'], ['ad', '${S('securepubads.g.doubleclick.net', '/tag/js/gpt.js')}']]) {
  const s = document.createElement('script'); s.src = u; s.onload = () => { out[k] = 'load'; done(); }; s.onerror = () => { out[k] = 'error'; done(); }; document.head.appendChild(s); }
function done() { if (--left) return; setTimeout(() => { out.generic = getComputedStyle(generic).display === 'none'; out.aggressive = getComputedStyle(aggressive).display === 'none';
  fetch('/report?kind=probe', { method: 'POST', body: JSON.stringify(out) }); }, 1500); }
</script></body></html>`;

const t = await start(which, (u, req, res) => {
    if (u.pathname !== '/probe.html') return false;
    res.setHeader('content-type', 'text/html');
    res.end(PROBE);
});
const { call, check, hits } = t;
const write = (obj) => call(async (obj) => chrome.storage.local.set(obj), obj);
const readLocal = (key) => call(async (key) => (await chrome.storage.local.get(key))[key], key);
const shield = async (patch) => {
    const cur = (await readLocal('shieldConfig')) || {};
    await write({ shieldConfig: { version: 2, enabled: true, mode: 'standard', custom: { rulesets: [] }, sites: {}, ...cur, ...patch } });
};
async function probe(host) {
    t.reports.probe = undefined;
    const p = await t.browser.newPage();
    await p.goto(S(host, '/probe.html'), { waitUntil: 'load' }).catch(() => {});
    for (let i = 0; i < 40 && !t.reports.probe; i++) await sleep(250);
    await p.close();
    return t.reports.probe;
}

try {
    // ---- Website Blocklist ----
    await write({ siteBlocklist: { version: 1, sites: { 'blocked.test': { scope: 'subdomains', addedAt: 1 }, 'only.test': { scope: 'host', addedAt: 1 } } } });
    await sleep(1200);
    const page = await t.browser.newPage();
    try { await page.goto(S('www.blocked.test', '/deep/page?x=1'), { waitUntil: 'load', timeout: 8000 }); } catch { /* redirect to an extension page */ }
    await sleep(1500);
    const shown = await page.evaluate(() => ({ url: location.href, host: document.getElementById('blockedHost')?.textContent,
        scope: document.getElementById('blockedScope')?.textContent, unblock: !document.getElementById('blockedUnblock')?.hidden })).catch(e => ({ error: e.message }));
    check('Blocklist: subdomain of a blocked site shows the blocked page with the site name', /site_blocked\.html/.test(shown.url || '') && shown.host === 'blocked.test' && shown.unblock, shown);
    check('Blocklist: exact-host entry blocks that host', /site_blocked\.html/.test(await t.visit(S('only.test'))));
    check('Blocklist: exact-host entry leaves its subdomains open', /sub\.only\.test/.test(await t.visit(S('sub.only.test'))));
    const framedBefore = hits.filter(h => h === 'frame.blocked.test/framed.html').length;
    await probe('news.test');
    check('Blocklist: blocked site cannot load in a frame of another site', hits.filter(h => h === 'frame.blocked.test/framed.html').length === framedBefore);

    await shield({ enabled: false });
    await sleep(1200);
    check('Blocklist: still blocks with Shield off', /site_blocked\.html/.test(await t.visit(S('blocked.test'))));
    await shield({ enabled: true, sites: { 'blocked.test': { scope: 'subdomains', off: true } } });
    await write({ focusBlockedSites: ['blocked.test'], focusState: { isRunning: true, startTime: Date.now(), duration: 1500, mode: 'focus' } });
    await sleep(1500);
    const both = await t.visit(S('blocked.test'));
    check('Blocklist: wins over a Shield Allowlist entry and shows its own page over Focus', /site_blocked\.html/.test(both), both);
    await call(async () => chrome.storage.local.remove('focusState'));

    await page.evaluate(() => document.getElementById('blockedUnblock').click()).catch(() => {});
    await sleep(2500);
    const after = await page.evaluate(() => location.href).catch(() => page.url());
    const list = await readLocal('siteBlocklist');
    check('Blocklist: "Unblock and open" removes the entry and opens the original address', /www\.blocked\.test:8766\/deep\/page\?x=1/.test(after)
        && !list.sites['blocked.test'] && list.sites['only.test'], { after, list });
    await page.close();
    await shield({ sites: {} });
    await sleep(1500);

    // ---- Allowlist: exact-host scope, temporary entry ----
    let r = await probe('news.test');
    check('Standard on news.test: ad blocked, generic hidden, third-party CDN loads', r && r.ad === 'error' && r.generic && r.third === 'load' && r.first === 'load', r);
    await shield({ sites: { 'news.test': { scope: 'host', off: true } } });
    await sleep(1500);
    r = await probe('news.test');
    check('Allowlist (exact host): no blocking, no hiding on news.test', r && r.ad === 'load' && !r.generic, r);
    r = await probe('www.news.test');
    check('Allowlist (exact host): its subdomain stays protected', r && r.ad === 'error' && r.generic, r);
    await shield({ sites: { 'news.test': { scope: 'subdomains', off: true, until: Date.now() + 20000 } } });
    await sleep(1500);
    r = await probe('www.news.test');
    check('Temporary Allowlist (subdomains): protection off while it lasts', r && r.ad === 'load' && !r.generic, r);
    let ended = false;
    for (let i = 0; i < 40 && !ended; i++) { await sleep(2500); ended = !(await readLocal('shieldConfig')).sites['news.test']; }
    r = await probe('www.news.test');
    check('Temporary Allowlist: ends on its own and protection comes back', ended && r && r.ad === 'error' && r.generic, { ended, r });

    // ---- Profiles ----
    await shield({ sites: { 'news.test': { scope: 'subdomains', block3p: 'scripts' } } });
    await sleep(1500);
    r = await probe('news.test');
    check('Profile "block third-party scripts": CDN script blocked, first-party loads', r && r.third === 'error' && r.first === 'load' && r.ad === 'error', r);
    await shield({ sites: { 'news.test': { scope: 'subdomains', block3p: 'scripts' }, 'www.news.test': { scope: 'subdomains', cosmetic: false } } });
    await sleep(1500);
    r = await probe('www.news.test');
    // Shield 2.0 (Phase 12B): each setting comes from the most specific entry that sets it, so a child that only turns
    // hiding off keeps its parent's third-party block; a child that sets third-party blocking itself overrides it.
    check('Profiles: a child setting only hiding off inherits the parent\'s third-party block, lists still block ads', r && r.third === 'error' && !r.generic && r.ad === 'error', r);
    await shield({ sites: { 'news.test': { scope: 'subdomains', block3p: 'scripts' }, 'www.news.test': { scope: 'subdomains', cosmetic: false, block3p: 'lists' } } });
    await sleep(1500);
    r = await probe('www.news.test');
    check('Profiles: more specific entry wins for what it sets (no third-party block, no hiding), lists still block ads', r && r.third === 'load' && !r.generic && r.ad === 'error', r);
    r = await probe('imcdb.org');
    check('Standard: Aggressive-only hiding rule not applied', r && !r.aggressive, r);
    await shield({ sites: { 'imcdb.org': { scope: 'subdomains', level: 'aggressive' } } });
    await sleep(1500);
    r = await probe('imcdb.org');
    check('Profile "Aggressive hiding": Aggressive-only rule applied on that site only', r && r.aggressive && r.generic, r);
    r = await probe('news.test');
    check('Profile "Aggressive hiding": other sites unchanged', r && !r.aggressive && r.generic, r);
} catch (e) {
    check('harness', false, String(e && e.stack || e));
}
await t.finish('stage4');
