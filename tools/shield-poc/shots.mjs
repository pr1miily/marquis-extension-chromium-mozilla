// Screenshots of Shield's UI for visual review (throwaway test profile; never shipped).
// node shots.mjs [chrome|brave] [theme,theme,...] [outDir]     (after `node tools/build.js`)
// The popup section is shot at the real popup size (600 x 600) with a test news page as the active tab; the Shield page
// at 1280 wide. Earlier days of statistics are seeded with made-up numbers so the charts have something to draw;
// today's numbers come from real blocks on the test page.
import fs from 'node:fs';
import path from 'node:path';
import { start, sleep } from './harness.mjs';

const which = process.argv[2] || 'chrome';
const themes = (process.argv[3] || 'default,light').split(',');
const out = path.resolve(process.argv[4] || 'shots');
fs.mkdirSync(out, { recursive: true });
const ADS = ['securepubads.g.doubleclick.net/tag/js/gpt.js', 'pagead2.googlesyndication.com/pagead/js/adsbygoogle.js', 'www.google-analytics.com/analytics.js',
    'sb.scorecardresearch.com/beacon.js', 'ib.adnxs.com/ttj', 'static.criteo.net/js/ld/publishertag.js', 'cdn.taboola.com/libtrc/loader.js',
    'widgets.outbrain.com/outbrain.js', 'connect.facebook.net/en_US/fbevents.js', 'www.googletagmanager.com/gtm.js'];
const t = await start(which, (u, req, res) => {
    if (u.pathname !== '/news.html') return false;
    res.setHeader('content-type', 'text/html');
    res.end(`<!doctype html><title>Daily News</title><h1>Daily News</h1>${ADS.map(a => `<script src="https://${a.replace('/', ':8766/')}"></script>`).join('')}`);
});
try {
    await t.call(async () => {
        const { shieldStats = { version: 1, days: {} } } = await chrome.storage.local.get('shieldStats');
        const key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        [212, 480, 333, 615, 128, 402].forEach((v, i) => {
            const d = new Date(Date.now() - (6 - i) * 86400000);
            shieldStats.days[key(d)] = { blocked: { ads: Math.round(v * 0.55), privacy: Math.round(v * 0.4), malware: Math.round(v * 0.05) }, basis: { likely: v },
                sites: { 'news.example': Math.round(v * 0.6), 'video.example': Math.round(v * 0.4) }, domains: { 'doubleclick.net': Math.round(v * 0.3), 'google-analytics.com': Math.round(v * 0.2) },
                lists: { shield_easylist: Math.round(v * 0.55), shield_easyprivacy: Math.round(v * 0.45) }, video: { skipped: i, hidden: 1 } };
        });
        await chrome.storage.local.set({ shieldStats });
        // A site with its own settings, so Site Management shows the three-way controls.
        const { shieldConfig: c = {} } = await chrome.storage.local.get('shieldConfig');
        await chrome.storage.local.set({ shieldConfig: { ...c, sites: { 'news.example': { scope: 'subdomains', cosmetic: false, js: 'block' }, 'shop.news.example': { scope: 'host', cosmetic: true } } } });
    });
    const site = await t.browser.newPage();
    await site.goto('https://news.test:8766/news.html').catch(() => {});
    await sleep(3000);
    const siteTab = await t.call(async () => (await chrome.tabs.query({})).find(x => (x.url || '').includes('news.test')).id);
    for (const theme of themes) {
        await t.call((th) => chrome.storage.sync.set({ marquis_theme: th }), theme);
        for (const open of [false, true]) {
            const p = await t.browser.newPage();
            await p.setViewport({ width: 600, height: 600 });
            // The popup asks for the active tab of its window; a page in a tab would get itself, so answer with the news tab.
            await p.evaluateOnNewDocument((id, open) => {
                if (open) localStorage.setItem('shieldPopupOptions', '1'); else localStorage.removeItem('shieldPopupOptions');
                const q = chrome.tabs.query.bind(chrome.tabs);
                chrome.tabs.query = async (o) => (o && o.active) ? [await chrome.tabs.get(id)] : q(o);
            }, siteTab, open);
            await p.goto(`${t.base}/Marquis.html`, { waitUntil: 'load' });
            await p.evaluate(() => { const s = document.getElementById('menuSelector'); s.value = 'shieldSection'; s.dispatchEvent(new Event('change', { bubbles: true })); });
            await sleep(2000);
            await p.screenshot({ path: path.join(out, `popup_${theme}${open ? '_options' : ''}.png`) });
            await p.close();
        }
        const pg = await t.browser.newPage();
        await pg.setViewport({ width: 1280, height: 900 });
        for (const area of ['overview', 'statistics', 'sites', 'privacy', 'inspector', 'repair', 'lists', 'video', 'advanced']) {
            await pg.goto(`${t.base}/shield.html?tab=${siteTab}#${area}`, { waitUntil: 'load' });
            await sleep(1500);
            await pg.screenshot({ path: path.join(out, `page_${theme}_${area}.png`), fullPage: true });
        }
        await pg.close();
    }
    console.log('shots in', out);
} catch (e) {
    console.error(e);
}
await t.finish('shots');
