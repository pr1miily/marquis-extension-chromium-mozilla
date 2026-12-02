// Shield 2.0 hardening in a real browser: Forget me deletion and cancellation (checked by reading the site's data
// back), the toolbar badge across a service-worker restart (Chromium: the worker is stopped through DevTools), and
// Adblock-Only pausing cookie settings without losing them. node e2e_hardening.mjs chrome|brave|firefox
// Fixture pages only. Browser restart and crash recovery are covered by tests/shield.selftest.js (simulated tabs).
import { start, sleep } from './harness.mjs';

const which = process.argv[2] || 'chrome';
const ff = which === 'firefox';
const PAGES = {
    '/set.html': '<!doctype html><title>set</title><script>localStorage.k = location.hostname; document.cookie = "f=1; path=/; max-age=3600"</script>',
    '/read.html': '<!doctype html><title>read</title>',
    '/cookie.html': '<!doctype html><title>cookie</title><script>document.cookie = "js=1; path=/"</script>',
    '/ads.html': '<!doctype html><title>ads</title><script src="https://securepubads.g.doubleclick.net:8766/tag/js/gpt.js"></script>'
        + '<script src="https://www.google-analytics.com:8766/analytics.js"></script><script src="https://ib.adnxs.com:8766/ttj"></script>',
};
const t = await start(which, (u, req, res) => {
    const body = PAGES[u.pathname];
    if (!body) return false;
    res.setHeader('content-type', 'text/html');
    res.end(body);
}, { grant: ff ? ['privacy', 'browsingData'] : ['contentSettings', 'privacy', 'browsingData'] });
const { call, check } = t;
const cfg = (patch) => call(async (p) => {
    const { shieldConfig: c = {} } = await chrome.storage.local.get('shieldConfig');
    await chrome.storage.local.set({ shieldConfig: { ...c, ...p } });
}, patch);
const sites = (s) => cfg({ sites: s });
const open = async (url, wait = 1200) => { const p = await t.browser.newPage(); await p.goto(url, { waitUntil: 'load', timeout: 10000 }).catch(() => {}); await sleep(wait); return p; };
const read = async (host) => { const p = await open(`https://${host}/read.html`, 600); const r = await p.evaluate(() => ({ ls: localStorage.k || null, cookie: /f=1/.test(document.cookie) })); await p.close(); return r; };
const log = () => call(async () => (await chrome.storage.session.get('shieldForgetLog')).shieldForgetLog || []);
const tabId = (part) => call(async (s) => ((await chrome.tabs.query({})).find(x => (x.url || '').includes(s)) || {}).id, part);

try {
    if (!t.has443) throw new Error('port 443 is needed for these origins');
    // ---- Forget me ----
    let a = await open('https://h1.test/set.html');
    await sites({ 'h1.test': { forget: true } });
    await sleep(1500);
    await a.close(); await sleep(2500);
    let r = await read('h1.test');
    check('Forget 1: turned on while the site was open -> cleared when its tab closed (storage and cookie gone)', r.ls === null && !r.cookie, r);

    a = await open('https://h2.test/set.html'); const b = await open('https://h2.test/read.html');
    await sites({ 'h2.test': { forget: true } });
    await sleep(1500);
    await a.close(); await sleep(2500);
    const still = await b.evaluate(() => localStorage.k || null);
    check('Forget 3: one tab closed while another shows the site -> data kept', still === 'h2.test' && !(await log()).some(e => e.site === 'h2.test'), still);
    await b.close(); await sleep(2500);
    r = await read('h2.test');
    check('Forget 4: last tab closed -> data gone, confirmed in the log', r.ls === null && (await log()).some(e => e.site === 'h2.test' && e.ok), r);

    a = await open('https://h3.test/set.html');
    await sites({ 'h3.test': { forget: true } }); await sleep(1500);
    await sites({}); await sleep(1500);
    await a.close(); await sleep(2500);
    r = await read('h3.test');
    check('Forget 5: turned off before the last tab closed -> nothing deleted', r.ls === 'h3.test' && r.cookie && !(await log()).some(e => e.site === 'h3.test'), r);
    a = await open('https://h3.test/read.html');
    await sites({ 'h3.test': { forget: true } }); await sleep(1500);
    await a.close(); await sleep(2500);
    r = await read('h3.test');
    check('Forget 6: turned on again -> cleared normally', r.ls === null, r);

    const p1 = await open('https://par.test/set.html'), p2 = await open('https://kid.par.test/set.html');
    await sites({ 'par.test': { forget: true }, 'kid.par.test': { forget: true } }); await sleep(1500);
    await sites({ 'kid.par.test': { forget: true } }); await sleep(1500);
    await p1.close(); await p2.close(); await sleep(3000);
    const parent = await read('par.test'), kid = await read('kid.par.test');
    check('Forget 7: parent turned off, child on -> only the child\'s storage removed', parent.ls === 'par.test' && kid.ls === null, { parent, kid });

    const s1 = await open('https://sim.test/set.html'), s2 = await open('https://sim.test/read.html');
    await sites({ 'sim.test': { forget: true } }); await sleep(1500);
    await Promise.all([s1.close(), s2.close()]); await sleep(3000);
    const simLog = (await log()).filter(e => e.site === 'sim.test');
    r = await read('sim.test');
    check('Forget 11: two tabs closed together -> one confirmed removal, data gone', simLog.length === 1 && simLog[0].ok && r.ls === null, { simLog, r });
    const last = (await log())[0];
    check('Forget: the log names only the types and hosts the browser was asked to remove', last && Array.isArray(last.types) && last.types.includes('cookies')
        && last.scope.every(x => /sim\.test$/.test(x.replace(/^https?:\/\//, ''))), last);
    await sites({});

    // ---- Toolbar badge across a worker restart (Chromium) ----
    if (!ff) {
        await cfg({ badge: true });
        await call(() => chrome.storage.local.set({ marquisNotifications: [{ id: 1, source: 'focus', title: 'x', isRead: false, time: Date.now() }] }));
        await sleep(800);
        const ad = await open('https://news.test:8766/ads.html', 2500);
        const id = await tabId('news.test:8766/ads.html');
        const badge = () => call((i) => chrome.action.getBadgeText({ tabId: i }), id);
        const before = await badge();
        const ext = await open(`${t.base}/blocked.html`, 500);
        const cdp = await ext.createCDPSession();
        await cdp.send('ServiceWorker.enable');
        await cdp.send('ServiceWorker.stopAllWorkers');
        await sleep(1500);
        const stopped = !t.browser.targets().some(x => x.type() === 'service_worker' && x.url().startsWith(t.base));
        await ext.close();
        await ad.reload({ waitUntil: 'load' }).catch(() => {}); // wakes the worker: new blocks on this tab
        await sleep(3000);
        const after = await badge();
        check('Badge restart: the worker was stopped, and after it woke the unread badge still beats the Shield count', stopped && before === '1' && after === '1', { stopped, before, after });
        await call(() => chrome.storage.local.set({ marquisNotifications: [{ id: 1, source: 'focus', title: 'x', isRead: true, time: Date.now() }] }));
        await sleep(1200);
        const count = await badge();
        check('Badge restart: marking it read shows the Shield count restored for the tab', /^\d+$/.test(count) && Number(count) > 0, count);
        await cfg({ badge: false });
        await ad.close();
    } else check('Badge restart (Firefox): not verified in a browser, the test driver cannot suspend the event page', true, 'unverified');

    // ---- Adblock-Only pauses cookie settings ----
    const cookie = async (host) => { const p = await open(`https://${host}:8766/cookie.html`, 700); const c = await p.evaluate(() => document.cookie); await p.close(); return /js=1/.test(c); };
    if (!ff) {
        await sites({ 'ck.test': { cookies: 'block' }, 'exact.ck2.test': { cookies: 'block', scope: 'host' }, 'sess.test': { cookies: 'session' } });
        await cfg({ privacy: { cookies: 'block-third-party', fingerprinting: 'off' } });
        await sleep(2500);
        const setting = (u) => call(async (x) => (await chrome.contentSettings.cookies.get({ primaryUrl: x })).setting, u);
        const tp = () => call(async () => chrome.privacy.websites.thirdPartyCookiesAllowed.get({}));
        const std = { ck: await cookie('ck.test'), sub: await cookie('www.ck.test'), exact: await cookie('exact.ck2.test'), exactSub: await cookie('sub.exact.ck2.test'),
            sess: await setting('https://sess.test/'), tp: (await tp()).value };
        check('Standard: subdomain block, exact-host block (its subdomains free), session-only and third-party policy all enforced',
            !std.ck && !std.sub && !std.exact && std.exactSub && std.sess === 'session_only' && std.tp === false, std);
        await cfg({ mode: 'adblock', previousMode: 'standard' });
        await sleep(2500);
        const ab = { ck: await cookie('ck.test'), exact: await cookie('exact.ck2.test'), sess: await setting('https://sess.test/'), tp: await tp() };
        const kept = await call(async () => { const c = (await chrome.storage.local.get('shieldConfig')).shieldConfig; return { ck: c.sites['ck.test'].cookies, sess: c.sites['sess.test'].cookies, policy: c.privacy.cookies }; });
        check('Adblock-Only: cookie restrictions released in the browser', ab.ck && ab.exact && ab.sess === 'allow' && ab.tp.levelOfControl !== 'controlled_by_this_extension', ab);
        check('Adblock-Only: saved cookie settings untouched', kept.ck === 'block' && kept.sess === 'session' && kept.policy === 'block-third-party', kept);
        const page = await open(`${t.base}/shield.html#sites`, 2500);
        await page.evaluate(() => document.querySelectorAll('#shieldMain details.shd-group').forEach(d => { d.open = true; }));
        const sitesText = await page.evaluate(() => document.getElementById('shieldMain').textContent);
        await page.evaluate(() => { location.hash = 'privacy'; }); await sleep(1500);
        const privText = await page.evaluate(() => document.getElementById('shieldMain').textContent);
        await page.close();
        check('Adblock-Only: Site Management and Privacy say the cookie settings are paused', /Paused in Adblock-Only/.test(sitesText) && /Paused in Adblock-Only: this cookie policy/.test(privText));
        await cfg({ mode: 'standard' });
        await sleep(2500);
        const back = { ck: await cookie('ck.test'), exact: await cookie('exact.ck2.test'), exactSub: await cookie('sub.exact.ck2.test'), sess: await setting('https://sess.test/'), tp: (await tp()).value };
        check('Back to Standard: every cookie setting enforced again', !back.ck && !back.exact && back.exactSub && back.sess === 'session_only' && back.tp === false, back);
        await sites({}); await cfg({ privacy: { cookies: 'allow', fingerprinting: 'off' } });
    } else {
        await cfg({ privacy: { cookies: 'block', fingerprinting: 'off' } });
        await sleep(2500);
        const std = await cookie('ffa.test');
        await cfg({ mode: 'adblock', previousMode: 'standard' });
        await sleep(2500);
        const ab = await cookie('ffb.test');
        const kept = await call(async () => (await chrome.storage.local.get('shieldConfig')).shieldConfig.privacy.cookies);
        const page = await t.open(`${t.base}/blocked.html`);
        await page.evaluate((u) => { location.href = u; }, `${t.base}/shield.html#privacy`); await sleep(2500);
        const privText = await page.evaluate(() => document.getElementById('shieldMain').textContent);
        await page.close();
        await cfg({ mode: 'standard' });
        await sleep(2500);
        const back = await cookie('ffc.test');
        check('Firefox: cookie policy blocks in Standard, is released in Adblock-Only (setting kept, UI says paused), and blocks again after',
            !std && ab && kept === 'block' && /Paused in Adblock-Only: this cookie policy/.test(privText) && !back, { std, ab, kept, back });
        await cfg({ privacy: { cookies: 'allow', fingerprinting: 'off' } });
    }
} catch (e) {
    check('harness', false, String(e && e.stack || e));
}
await t.finish('hardening');
