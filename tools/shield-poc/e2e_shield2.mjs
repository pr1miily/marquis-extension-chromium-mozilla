// Shield 2.0 in a real browser: settings precedence, toolbar count, Adblock-Only and regional lists, social exceptions,
// page JavaScript and cookie settings, fingerprinting, Forget me, video adapter, ad-SDK stand-ins, DNR ownership.
// node e2e_shield2.mjs chrome|brave|firefox   (after `node tools/build.js`)
// The optional permissions are installed as granted (harness grant): a test cannot click the browser's prompt.
// Fixture tests on local pages only; live-site checks are in docs/shield/SHIELD2-REPORT.md.
import { start, sleep } from './harness.mjs';

const which = process.argv[2] || 'chrome';
const ff = which === 'firefox';
const PAGES = {
    '/cosmetic.html': '<!doctype html><title>c</title><div class="mq-test-ad">ad</div><div id="ok">content</div>',
    '/js.html': '<!doctype html><title>start</title><script>document.title = "js-ran"</script>',
    '/cookie.html': '<!doctype html><title>cookie</title><script>document.cookie = "js=1; path=/"</script>',
    '/ads.html': '<!doctype html><title>ads</title><script src="https://securepubads.g.doubleclick.net:8766/tag/js/gpt.js"></script>'
        + '<script src="https://www.google-analytics.com:8766/analytics.js"></script><script src="https://ib.adnxs.com:8766/ttj"></script>',
    '/social.html': '<!doctype html><title>social</title><script>window.r = {}; const load = (k, u) => { const s = document.createElement("script"); s.src = u;'
        + ' s.onload = () => r[k] = "loaded"; s.onerror = () => r[k] = "blocked"; document.head.append(s); };'
        + ' load("x", "https://platform.twitter.com/js/button.abc.js"); load("fbsdk", "https://connect.facebook.net/en_US/sdk.js");'
        + ' load("pixel", "https://connect.facebook.net/signals/config/1");</script>',
    '/embed.html': '<!doctype html><title>embed</title><iframe src="https://platform.twitter.com/embed/Tweet.html?id=1"></iframe>',
    '/fb.html': '<!doctype html><title>fb</title><div role="article"><span>Sponsored</span><video id="v"></video></div>',
    '/stand-ins.html': '<!doctype html><title>s</title><script>window.googletag = { cmd: [] }; googletag.cmd.push(function () { window.__queued = true; });'
        + ' window.apstag = { _Q: [], init: function () { this._Q.push(["i", arguments]); }, fetchBids: function () { this._Q.push(["f", arguments]); } };'
        + ' apstag.fetchBids({ slots: [] }, function (b) { window.__bids = b; });</script>'
        + '<script src="https://securepubads.g.doubleclick.net/tag/js/gpt.js"></script><script src="https://c.amazon-adsystem.com/aax2/apstag.js"></script>'
        + '<div id="d1"></div><ins class="adsbygoogle"></ins><script src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js"></script>'
        + '<script>(adsbygoogle = window.adsbygoogle || []).push({}); googletag.cmd.push(function () { googletag.defineSlot("/1/x", [300, 250], "d1").addService(googletag.pubads());'
        + ' googletag.pubads().addEventListener("slotRenderEnded", function (e) { window.__empty = e.isEmpty; }); googletag.enableServices(); googletag.display("d1"); });</script>',
    '/plain-gpt.html': '<!doctype html><title>p</title><script src="https://securepubads.g.doubleclick.net/tag/js/gpt.js"></script><p>no ad code here</p>',
    '/forget.html': '<!doctype html><title>f</title><script>localStorage.k = "1"; document.cookie = "f=1; path=/; max-age=3600"</script>',
};
const t = await start(which, (u, req, res) => {
    const body = PAGES[u.pathname];
    if (!body) return false;
    res.setHeader('content-type', 'text/html');
    if (u.pathname === '/cookie.html') res.setHeader('set-cookie', 'srv=1; Path=/; Max-Age=3600');
    res.end(body);
}, { grant: ff ? ['privacy', 'browsingData'] : ['contentSettings', 'privacy', 'browsingData'] });
const { call, check } = t;
const errors = [];
const cfg = (patch) => call(async (p) => {
    const { shieldConfig: c = {} } = await chrome.storage.local.get('shieldConfig');
    await chrome.storage.local.set({ shieldConfig: { ...c, ...p } });
}, patch);
const config = () => call(async () => (await chrome.storage.local.get('shieldConfig')).shieldConfig || {});
const enabled = () => call(async () => chrome.declarativeNetRequest.getEnabledRulesets());
const open = async (url, wait = 1200) => {
    const p = await t.browser.newPage();
    // Firefox reports the CSP block on the JavaScript-blocked test site as a page error: that is the feature working.
    p.on('pageerror', e => { if (!(url.includes('nojs.test') && /Content-Security-Policy/.test(e.message || e))) errors.push(`${url}: ${e.message || e}`); });
    await p.goto(url, { waitUntil: 'load', timeout: 10000 }).catch(() => {});
    await sleep(wait);
    return p;
};
const look = async (url, fn, wait) => { const p = await open(url, wait); const r = await p.evaluate(fn).catch(e => ({ error: String(e) })); await p.close(); return r; };
const tabId = (part) => call(async (s) => ((await chrome.tabs.query({})).find(x => (x.url || '').includes(s)) || {}).id, part);

try {
    // Settings precedence in the page: parent off, child on, other sites default; exact-host scope.
    await call(() => chrome.storage.local.set({ shieldCustomRules: '##.mq-test-ad' }));
    await cfg({ sites: { 'parent.test': { cosmetic: false }, 'shop.parent.test': { cosmetic: true }, 'exact.test': { cosmetic: false, scope: 'host' } } });
    await sleep(2000);
    const hidden = (host) => look(`https://${host}:8766/cosmetic.html`, () => getComputedStyle(document.querySelector('.mq-test-ad')).display === 'none');
    const vis = { parent: await hidden('parent.test'), shop: await hidden('shop.parent.test'), other: await hidden('other.test'), exact: await hidden('exact.test'), subExact: await hidden('sub.exact.test') };
    check('Precedence: parent hiding off, child explicitly on, other sites use the default', vis.parent === false && vis.shop === true && vis.other === true, vis);
    check('Exact-host scope: off on that address only, its subdomains keep the default', vis.exact === false && vis.subExact === true, vis);
    const regs = await call(async () => (await chrome.scripting.getRegisteredContentScripts()).map(s => s.id).filter(id => id.startsWith('shield_cosmetics')));
    check('Child override has its own content-script registration', regs.includes('shield_cosmetics') && regs.some(id => /_site\d+$/.test(id)), regs);
    await cfg({ sites: {} });

    // Toolbar count and badge priority.
    await cfg({ badge: true });
    await sleep(800);
    const adPage = await open('https://news.test:8766/ads.html', 3000);
    const adTab = await tabId('news.test:8766/ads.html');
    const badge = () => call((id) => chrome.action.getBadgeText({ tabId: id }), adTab);
    const count = await badge();
    check('Toolbar count shows attributed blocks for the tab', /^\d+$/.test(count) && Number(count) > 0, count);
    await call(() => chrome.storage.local.set({ marquisNotifications: [{ id: 1, source: 'focus', title: 'x', isRead: false, time: Date.now() }] }));
    await sleep(800);
    const withNote = await badge();
    await call(() => chrome.storage.local.set({ marquisNotifications: [{ id: 1, source: 'focus', title: 'x', isRead: true, time: Date.now() }] }));
    await sleep(800);
    const restored = await badge();
    check('Notification count outranks the Shield count, and the count comes back after', withNote === '1' && restored === count, { count, withNote, restored });
    await cfg({ badge: false });
    await sleep(800);
    const cleared = await badge();
    check('Turning the count off clears it', cleared === '', cleared);
    await adPage.close();

    // Adblock-Only and back; regional list without Custom.
    await cfg({ mode: 'adblock', previousMode: 'standard' });
    await sleep(2500);
    const ab = await enabled();
    check('Adblock-Only: ad and malware lists on, privacy lists off', ab.includes('shield_easylist') && ab.includes('shield_ubo_badware')
        && !ab.includes('shield_easyprivacy') && !ab.includes('shield_ubo_privacy'), ab);
    await cfg({ mode: 'standard', regional: ['shield_easylist_germany'] });
    await sleep(2500);
    const st = await enabled();
    check('Return to Standard restores privacy lists; a regional list turns on without Custom mode',
        st.includes('shield_easyprivacy') && st.includes('shield_easylist_germany') && (await config()).mode === 'standard', st);
    await cfg({ regional: [] });

    // Social exceptions (path filters need port 443).
    if (t.has443) {
        await cfg({ mode: 'custom', custom: { rulesets: ['shield_fanboy_social', 'shield_easyprivacy'] } });
        await sleep(3000);
        const on = await look('https://news.test/social.html', () => window.r, 2500);
        check('Social on: X widget script loads, Facebook SDK loads, Facebook Pixel stays blocked', on.x === 'loaded' && on.fbsdk === 'loaded' && on.pixel === 'blocked', on);
        await cfg({ defaults: { socialX: false } });
        await sleep(1500);
        const off = await look('https://news.test/social.html', () => window.r, 2500);
        check('Social X off: the list blocks the X widget script again', off.x === 'blocked', off);
        await cfg({ defaults: {}, mode: 'standard', custom: { rulesets: [] } });
        await call(() => chrome.storage.local.set({ siteBlocklist: { version: 1, sites: { 'platform.twitter.com': { scope: 'subdomains', addedAt: Date.now() } } } }));
        await sleep(1500);
        const before = t.hits.filter(h => h.startsWith('platform.twitter.com/embed')).length;
        await look('https://news.test/embed.html', () => 1, 2000);
        check('Website Blocklist still wins over a social exception', t.hits.filter(h => h.startsWith('platform.twitter.com/embed')).length === before);
        await call(() => chrome.storage.local.set({ siteBlocklist: { version: 1, sites: {} } }));
        const rules = await call(async () => chrome.declarativeNetRequest.getDynamicRules());
        const social = rules.filter(r => r.id >= 15000 && r.id <= 15999);
        check('Social rules use their own DNR owner and band (above lists, below user filters)', social.length > 0
            && social.every(r => r.priority >= 2000000 && r.priority < 4000000 && r.action.type === 'allow'), social.slice(0, 2));
    } else check('Social exceptions (needs port 443)', false, 'port 443 not available');

    // Page JavaScript: a site blocked, another allowed, then the site recovered.
    await cfg({ sites: { 'nojs.test': { js: 'block' } } });
    await sleep(2000);
    const js = { blocked: await look('https://nojs.test:8766/js.html', () => document.title), other: await look('https://jsok.test:8766/js.html', () => document.title) };
    await cfg({ sites: {} });
    await sleep(2000);
    js.recovered = await look('https://nojs.test:8766/js.html', () => document.title);
    check(`Page JavaScript blocked on one site only (${ff ? 'CSP header' : 'content setting'}), back after the override is removed`,
        js.blocked === 'start' && js.other === 'js-ran' && js.recovered === 'js-ran', js);

    // Cookies: per-site content setting (Chromium) or the browser-wide policy (Firefox).
    if (!ff) {
        await cfg({ sites: { 'nocookie.test': { cookies: 'block' } } });
        await sleep(2000);
        const c1 = { blocked: await look('https://nocookie.test:8766/cookie.html', () => document.cookie), allowed: await look('https://cookie.test:8766/cookie.html', () => document.cookie) };
        check('Cookies blocked on one site by the content setting, other sites keep theirs', c1.blocked === '' && /js=1/.test(c1.allowed) && /srv=1/.test(c1.allowed), c1);
        await cfg({ sites: {}, privacy: { cookies: 'block-third-party', fingerprinting: 'off' } });
        await sleep(2000);
        const tp = await call(async () => chrome.privacy.websites.thirdPartyCookiesAllowed.get({}));
        check('Block third-party cookies sets the browser setting', tp.value === false && /controlled_by_this_extension/.test(tp.levelOfControl), tp);
        await cfg({ privacy: { cookies: 'allow', fingerprinting: 'off' } });
        await sleep(1500);
        const tp2 = await call(async () => chrome.privacy.websites.thirdPartyCookiesAllowed.get({}));
        check('Allow releases the browser setting', tp2.levelOfControl !== 'controlled_by_this_extension', tp2);
    } else {
        await cfg({ privacy: { cookies: 'block', fingerprinting: 'off' } });
        await sleep(2000);
        const blocked = await look('https://cookie2.test:8766/cookie.html', () => document.cookie);
        await cfg({ privacy: { cookies: 'allow', fingerprinting: 'off' } });
        await sleep(2000);
        const allowed = await look('https://cookie3.test:8766/cookie.html', () => document.cookie);
        check('Firefox cookie policy: reject all, then allow again', blocked === '' && /js=1/.test(allowed), { blocked, allowed });
        await cfg({ privacy: { cookies: 'allow', fingerprinting: 'on' } });
        await sleep(2000);
        const rfp = await call(async () => browser.privacy.websites.resistFingerprinting.get({}));
        await cfg({ privacy: { cookies: 'allow', fingerprinting: 'off' } });
        await sleep(1500);
        const rfp2 = await call(async () => browser.privacy.websites.resistFingerprinting.get({}));
        check('Firefox fingerprinting resistance on, then released', rfp.value === true && rfp2.levelOfControl !== 'controlled_by_this_extension', { rfp, rfp2 });
    }

    // Capability report and private-window access (from the Shield page itself).
    const page = ff ? await (async () => { const p = await t.open(`${t.base}/blocked.html`); await p.evaluate((u) => { location.href = u; }, `${t.base}/shield.html#advanced`); await sleep(2500); return p; })()
        : await open(`${t.base}/shield.html#advanced`, 2500);
    const caps = await page.evaluate(async () => ({ caps: ShieldPrivacy.caps(), text: document.getElementById('shieldMain').textContent,
        allowed: await chrome.extension.isAllowedIncognitoAccess() }));
    check('Capabilities reported honestly for this browser', ff
        ? caps.caps.fingerprinting.level === 'native' && caps.caps.siteCookies.level === 'unsupported' && caps.caps.js.level === 'partial'
        : caps.caps.fingerprinting.level === 'best-effort' && caps.caps.siteCookies.level === 'native' && caps.caps.js.level === 'native', caps.caps);
    check('Private-window access detected and explained, never switched on by Marquis', caps.allowed === false && /Not allowed\. To allow it/.test(caps.text), caps.allowed);
    for (const area of ['overview', 'privacy', 'sites', 'lists']) {
        await page.evaluate((a) => { location.hash = a; }, area);
        await sleep(1200);
    }
    const pageOk = await page.evaluate(() => !document.querySelector('#shieldMain .alert-danger') && document.querySelectorAll('#shieldMain .card').length > 0);
    check('New Privacy, Site Management and Filter Lists areas render', pageOk);
    await page.close();

    // Forget me: data stays while a tab still shows the site, and goes after the last one closes.
    if (t.has443) {
        await cfg({ sites: { 'forget.test': { forget: true } } });
        await sleep(1500);
        const a = await open('https://forget.test/forget.html', 1500);
        const b = await open('https://forget.test/forget.html', 1500);
        await a.close();
        await sleep(2000);
        const state = () => call(async () => ({ log: (await chrome.storage.session.get('shieldForgetLog')).shieldForgetLog || [], pending: (await chrome.storage.local.get('shieldForgetPending')).shieldForgetPending || {} }));
        const mid = await state();
        check('Forget me: nothing cleared while another tab shows the site', !mid.log.length && !!mid.pending['forget.test'], mid);
        await b.close();
        await sleep(3000);
        const end = await state();
        check('Forget me: the browser confirms clearing after the last tab closes', end.log[0] && end.log[0].ok === true && end.log[0].site === 'forget.test' && !end.pending['forget.test'], end.log[0]);
        await cfg({ sites: {} });
        await sleep(800);
        const after = await look('https://forget.test/', () => ({ ls: localStorage.k || null, cookie: document.cookie }), 800);
        check('Forget me: the site\'s storage and cookie are really gone', after.ls === null && !/f=1/.test(after.cookie), after);
    }

    // Video: Facebook adapter only observes (sponsored video reported as detected).
    // Give the report time to reach the worker before the page closes (closing at once can drop the message).
    const fb = await open('https://www.facebook.com:8766/fb.html', 1500);
    await fb.evaluate(() => document.getElementById('v').dispatchEvent(new Event('play')));
    await sleep(1000); await fb.close();
    const video = await call(async () => (await chrome.storage.session.get('shieldVideoActivity')).shieldVideoActivity || []);
    check('Facebook video adapter reports a sponsored video as detected, never skipped', video.some(v => v.player === 'facebook' && v.outcome === 'detected'), video.slice(0, 3));

    // Ad-SDK stand-ins through redirect filters (path filters need port 443).
    if (t.has443) {
        await call(() => chrome.storage.local.set({ shieldCustomRules: ['||securepubads.g.doubleclick.net/tag/js/gpt.js$script,redirect=googletagservices-gpt.js',
            '||c.amazon-adsystem.com/aax2/apstag.js$script,redirect=amazon-apstag.js', '||pagead2.googlesyndication.com/pagead/js/adsbygoogle.js$script,redirect=googlesyndication-adsbygoogle.js'].join('\n') }));
        await sleep(2500);
        const hitsBefore = t.hits.length;
        const r = await look('https://news.test/stand-ins.html', () => ({ queued: window.__queued, empty: window.__empty, bids: window.__bids, gpt: !!(window.googletag && googletag.__marquis),
            ads: document.querySelector('ins.adsbygoogle').getAttribute('data-ad-status') }), 2000);
        check('Stand-ins: GPT queue runs and slots report empty, apstag calls back with no bids, AdSense slot marked unfilled',
            r.gpt && r.queued === true && r.empty === true && Array.isArray(r.bids) && r.bids.length === 0 && r.ads === 'unfilled', r);
        check('Stand-ins: the real SDK files were never requested', !t.hits.slice(hitsBefore).some(h => /gpt\.js|apstag\.js|adsbygoogle\.js/.test(h)), t.hits.slice(hitsBefore));
        const errs = errors.length;
        await look('https://news.test/plain-gpt.html', () => 1, 1200);
        check('Stand-ins: a page that loads GPT but uses none of it has no errors', errors.length === errs, errors.slice(errs));
        await call(() => chrome.storage.local.set({ shieldCustomRules: '' }));
    }

    // Focus and Website Blocklist bands unchanged.
    const all = await call(async () => chrome.declarativeNetRequest.getDynamicRules());
    check('DNR owners stay in their ranges', all.every(r => (r.id >= 7000 && r.id <= 8999 && r.priority >= 14000000) || (r.id >= 10000 && r.id <= 15999) || (r.id >= 100000 && r.id <= 129999)),
        all.map(r => [r.id, r.priority]).slice(0, 10));
    check('No script errors on the test pages', errors.length === 0, errors);
} catch (e) {
    check('harness', false, String(e && e.stack || e));
}
await t.finish('shield2');
