// Stage 6 check on the real Marquis build: Shield Inspector log and local statistics.
// node e2e_stage6.mjs chrome|brave|firefox   (after `node tools/build.js`)
import { start, sleep } from './harness.mjs';

const which = process.argv[2] || 'chrome';
const S = (host, p = '/') => `https://${host}:8766${p}`;
const ADS = ['securepubads.g.doubleclick.net/tag/js/gpt.js', 'www.google-analytics.com/analytics.js', 'connect.facebook.net/en_US/fbevents.js'];
const CONTROLS = ['cdn.jsdelivr.net/npm/x.js'];
const PAGE = (frameHost) => `<!doctype html><html><head><meta charset="utf-8"><title>p</title></head><body>
${frameHost ? `<iframe src="${S(frameHost, '/f.html')}"></iframe>` : ''}
<script>for (const u of ${JSON.stringify([...ADS, ...CONTROLS, '/app.js'])}) { const s = document.createElement('script');
  s.src = u.startsWith('/') ? u : 'https://' + u.replace('/', ':8766/'); document.head.appendChild(s); }</script></body></html>`;
const PLAYER = `<!doctype html><html><head><meta charset="utf-8"></head><body><div id="player" class="jwplayer jw-flag-ads"><video id="video"></video></div><script>
const c = document.createElement('canvas'); const g = c.getContext('2d'); setInterval(() => { g.fillRect(0, 0, 4, 4); }, 100);
video.muted = true; video.srcObject = c.captureStream(10); video.play();
setTimeout(() => { const b = document.createElement('button'); b.className = 'jw-skip jw-skippable'; b.textContent = 'Skip';
  b.onclick = () => player.classList.remove('jw-flag-ads'); player.appendChild(b); }, 800);</script></body></html>`;

const t = await start(which, (u, req, res) => {
    const send = (type, body) => { res.setHeader('content-type', type); res.end(body); };
    if (u.pathname === '/page.html') return send('text/html', PAGE(u.searchParams.get('frame')));
    if (u.pathname === '/player.html') return send('text/html', PLAYER);
    return false;
});
const { call, check } = t;
const local = (key) => call(async (key) => (await chrome.storage.local.get(key))[key], key);
const setLocal = (obj) => call(async (obj) => chrome.storage.local.set(obj), obj);
const shield = async (patch) => {
    const cur = (await local('shieldConfig')) || {};
    await setLocal({ shieldConfig: { version: 2, enabled: true, mode: 'standard', custom: { rulesets: [] }, video: { enabled: true, autoSkip: true }, sites: {}, ...cur, ...patch } });
    await sleep(2000);
};
const today = async () => {
    await sleep(1500); // statistics are written once a second
    const s = await local('shieldStats');
    const d = new Date();
    const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    return { day: (s && s.days[k]) || { blocked: {}, basis: {}, sites: {}, domains: {}, lists: {}, video: {} }, raw: JSON.stringify(s || {}) };
};
async function openPage(url) {
    const p = await t.browser.newPage();
    await p.goto(url, { waitUntil: 'load' }).catch(() => {});
    await sleep(2500);
    const host = new URL(url).hostname;
    const tabId = await call(async (host) => (await chrome.tabs.query({})).find(x => x.url && new URL(x.url).hostname === host)?.id, host);
    return { p, tabId };
}
const inspect = (tabId) => call(async (tabId) => chrome.runtime.sendMessage({ action: 'shieldInspect', tabId }), tabId);

try {
    const { p, tabId } = await openPage(S('news.test', '/page.html'));
    const r = await inspect(tabId);
    const hosts = (r.events || []).map(e => e.host);
    const ev = (h) => r.events.find(e => e.host === h);
    // Firefox reports other aborts the same way as blocks, so there only attributed blocks are listed
    // (connect.facebook.net is blocked by a path rule, which the host index cannot name).
    const expected = which === 'firefox' ? ADS.slice(0, 2) : ADS;
    check('Inspector: blocked ad and tracker requests listed for the tab', expected.every(a => hosts.includes(a.split('/')[0])), hosts);
    check('Inspector: requests that loaded are not listed', !hosts.includes('cdn.jsdelivr.net') && !hosts.includes('news.test'), hosts);
    check('Inspector: each block names a likely list and category, third-party flagged', ev('securepubads.g.doubleclick.net')?.basis === 'likely'
        && ev('securepubads.g.doubleclick.net')?.category && ev('www.google-analytics.com')?.listId && ev('securepubads.g.doubleclick.net')?.thirdParty === true,
        r.events.map(e => [e.host, e.basis, e.listId, e.category, e.thirdParty]));
    check('Inspector: exact attribution off without the optional permission', r.exact === false);
    const doms = r.domains || [], dom = (h) => doms.find(x => x.host === h) || {};
    check('Inspector: requests and domains apart: the total is the Shield count, one row per host', r.total === doms.reduce((a, x) => a + x.n, 0)
        && new Set(doms.map(x => x.host)).size === doms.length && r.other === doms.reduce((a, x) => a + x.u, 0) && dom('securepubads.g.doubleclick.net').n >= 1, doms);
    check('Inspector: services and categories from the bundled data (parent domain for connect.facebook.net)', dom('securepubads.g.doubleclick.net').service?.name === 'Google Marketing'
        && dom('securepubads.g.doubleclick.net').kind === 'advertising' && dom('www.google-analytics.com').kind === 'analytics'
        && (which === 'firefox' || dom('connect.facebook.net').service?.name === 'Facebook'), doms);
    check(which === 'firefox' ? 'Inspector: Firefox aborts are labelled stopped, not blocked' : 'Inspector: Chrome blocks are labelled blocked',
        r.events.every(e => e.result === (which === 'firefox' ? 'stopped' : 'blocked')), r.events.map(e => [e.host, e.result]));
    {
        const url = `${t.base}/shield.html?tab=${tabId}&host=securepubads.g.doubleclick.net#inspector`;
        const page = which === 'firefox' ? await (async () => { const x = await t.open(`${t.base}/blocked.html`); await x.evaluate((u) => { location.href = u; }, url); await sleep(2500); return x; })()
            : await t.open(url);
        await sleep(1500);
        const view = await page.evaluate(() => ({ filter: document.querySelector('#shieldMain input[type=search]')?.value, text: document.getElementById('shieldMain').textContent,
            rows: [...document.querySelectorAll('#shieldMain .shd-table tbody tr')].map(tr => tr.textContent) }));
        check('Inspector page: opened on one host it lists only that host, with service, initiating site, list and result', view.filter === 'securepubads.g.doubleclick.net'
            && view.rows.length >= 1 && view.rows.every(x => x.includes('securepubads.g.doubleclick.net') && x.includes('Google Marketing · Google') && x.includes('from news.test')
            && /Blocked|Stopped/.test(x)) && /requests? blocked since the page loaded, to \d+ domains?/.test(view.text), view);
        await page.close();
    }
    let st = await today();
    check('Statistics: blocks counted by category, site and blocked host', Object.values(st.day.blocked).reduce((a, b) => a + b, 0) >= expected.length
        && st.day.sites['news.test'] >= expected.length && st.day.domains['securepubads.g.doubleclick.net'] >= 1, st.day);
    check('Statistics: hostnames only, no addresses stored', !st.raw.includes('://') && !st.raw.includes('gpt.js'));
    await p.goto(S('news.test', '/other.html')).catch(() => {});
    await sleep(1500);
    check('Inspector: a new page in the tab starts a new log', ((await inspect(tabId)).events || []).length === 0);
    await p.close();

    await shield({ sites: { 'allowed.test': { scope: 'subdomains', off: true } } });
    const a = await openPage(S('allowed.test', '/page.html'));
    st = await today();
    check('Allowlisted site: nothing blocked, nothing counted', !st.day.sites['allowed.test'] && ((await inspect(a.tabId)).events || []).length === 0, st.day.sites);
    await a.p.close();

    await setLocal({ siteBlocklist: { version: 1, sites: { 'frame.blocked.test': { scope: 'subdomains', addedAt: 1 } } } });
    await sleep(1500);
    const b = await openPage(S('news.test', '/page.html?frame=frame.blocked.test'));
    st = await today();
    check('Website Blocklist blocks are not counted as Shield blocks', !st.day.domains['frame.blocked.test'], st.day.domains);
    await b.p.close();

    const v = await openPage(S('news.test', '/player.html'));
    await sleep(2500);
    st = await today();
    check('Video guard outcomes reach the statistics (skipped kept apart from blocked)', st.day.video.skipped >= 1, st.day.video);
    await v.p.close();
} catch (e) {
    check('harness', false, String(e && e.stack || e));
}
await t.finish('stage6');
