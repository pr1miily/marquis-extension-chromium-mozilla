// Screenshots and layout measurements of the Shield popup's blocked-on-this-page section in every theme: counts of 1,
// 2, 3 and 5 digits, categories closed and open, a category with many domains, nothing blocked, and real blocks from a
// test page. Into shots/<outName>: one PNG per case and theme, a contact sheet per case, measure.json.
// node shield_popup_shots.mjs [outName] [theme,theme,...]   (after `node tools/build.js`; Chrome)
// Every case except "real" answers the popup's shieldInspect question with set numbers in this test page only (the
// worker and its counters are not touched), so each count length can be shown on demand.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { start, sleep } from './harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(HERE, 'shots', process.argv[2] || 'shield_popup');
const themes = (process.argv[3] || 'default,light,oled,cyber,dracula,neon,aqua,glass,custom-alpha').split(',');
fs.mkdirSync(out, { recursive: true });
const ADS = ['securepubads.g.doubleclick.net/tag/js/gpt.js', 'pagead2.googlesyndication.com/pagead/js/adsbygoogle.js', 'www.google-analytics.com/analytics.js',
    'sb.scorecardresearch.com/beacon.js', 'ib.adnxs.com/ttj', 'static.criteo.net/js/ld/publishertag.js', 'connect.facebook.net/en_US/fbevents.js'];
const t = await start('chrome', (u, req, res) => {
    if (u.pathname !== '/news.html') return false;
    res.setHeader('content-type', 'text/html');
    res.end(`<!doctype html><title>Daily News</title><h1>Daily News</h1>${ADS.map(a => `<script src="https://${a.replace('/', ':8766/')}"></script>`).join('')}`);
});

const D = (host, n, kind, name, company) => ({ host, n, u: 0, kind, service: name ? { name, company } : null });
const reply = (domains, extra = {}) => ({ events: [], exact: true, total: domains.reduce((s, d) => s + d.n, 0), other: 0, cap: 200, more: 0, domains, ...extra });
const MANY = Array.from({ length: 24 }, (_, i) => D(`ads${i + 1}.adnetwork-example.com`, 30 - i, 'advertising', i % 3 ? `Ad Network ${i + 1}` : null, 'Example Ads'));
const MIXED = [...MANY, D('connect.facebook.net', 12, 'social', 'Facebook', 'Meta'), D('xp.atlassian.com', 9, 'customer', 'Atlassian', 'Atlassian'),
    D('cdn.unlisted-thing.example', 4, 'other'), D('openfpcdn.io', 3, 'tracking'), D('bad.malware-example.net', 1, 'malware')];
const TWO = reply([D('xp.atlassian.com', 64, 'customer', 'Atlassian', 'Atlassian'), D('o55978.ingest.sentry.io', 3, 'analytics', 'Sentry', 'Functional Software'), D('openfpcdn.io', 2, 'tracking')]);
const CASES = {
    one: { data: reply([D('www.google-analytics.com', 5, 'analytics', 'Google Analytics', 'Google'), D('openfpcdn.io', 2, 'tracking')]) },
    two: { data: TWO },
    two_open: { data: TWO, open: 'all' },
    three: { data: reply(MIXED) },
    three_open: { data: reply(MIXED), open: 'all' },
    big: { data: reply(MIXED.map(d => ({ ...d, n: d.n * 37 }))) },
    empty: { data: reply([]) },
    real: { data: null },
    real_open: { data: null, open: 'first' },
};

const shots = Object.fromEntries(Object.keys(CASES).map(k => [k, []]));
const measure = [];
try {
    const site = await t.browser.newPage();
    await site.goto('https://news.test:8766/news.html').catch(() => {});
    await sleep(3000);
    const siteTab = await t.call(async () => (await chrome.tabs.query({})).find(x => (x.url || '').includes('news.test')).id);
    for (const theme of themes) {
        await t.call((th) => chrome.storage.sync.set({ marquis_theme: th }), theme);
        for (const [name, c] of Object.entries(CASES)) {
            const p = await t.browser.newPage();
            await p.setViewport({ width: 600, height: 600 });
            // The popup asks for the active tab of its window; a page in a tab would get itself, so answer with the news tab.
            await p.evaluateOnNewDocument((id, data) => {
                localStorage.removeItem('shieldPopupOptions');
                const q = chrome.tabs.query.bind(chrome.tabs), send = chrome.runtime.sendMessage.bind(chrome.runtime);
                chrome.tabs.query = async (o) => (o && o.active) ? [await chrome.tabs.get(id)] : q(o);
                if (data) chrome.runtime.sendMessage = async (m, ...rest) => (m && m.action === 'shieldInspect') ? JSON.parse(JSON.stringify(data)) : send(m, ...rest);
            }, siteTab, c.data);
            await p.goto(`${t.base}/Marquis.html`, { waitUntil: 'load' });
            await p.evaluate(() => { const s = document.getElementById('menuSelector'); s.value = 'shieldSection'; s.dispatchEvent(new Event('change', { bubbles: true })); });
            await sleep(1500);
            if (c.open) await p.evaluate((all) => { for (const s of [...document.querySelectorAll('#shieldPopup .shd-cat > summary')].slice(0, all ? 99 : 1)) s.click(); }, c.open === 'all');
            await sleep(400);
            const m = await p.evaluate(() => {
                const r = document.getElementById('shieldPopup'), box = (el) => el && el.getBoundingClientRect();
                const rangeBox = (node) => { const g = document.createRange(); g.selectNodeContents(node); return g.getBoundingClientRect(); };
                const card = box(r), badge = box(r.querySelector('.shd-badge')), value = r.querySelector('.shd-count-value');
                const centre = (b) => b && b.left + b.width / 2;
                const clipped = [...r.querySelectorAll('*')].filter(el => { const b = el.getBoundingClientRect(); return b.width && (b.right > card.right + 0.5 || b.left < card.left - 0.5 || (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible')); })
                    .map(el => String(el.className || el.tagName));
                // Pills and tiles: text horizontally centred in its box (left gap minus right gap, px).
                const pills = [...r.querySelectorAll('.shd-tag, .shd-split li')].map(el => { const b = el.getBoundingClientRect(), k = [...el.childNodes].map(rangeBox);
                    const l = Math.min(...k.map(x => x.left)), rr = Math.max(...k.map(x => x.right)); return Math.round(((l - b.left) - (b.right - rr)) * 10) / 10; });
                return { count: value && value.textContent, valueW: value && Math.round(box(value).width), textCentreOff: value && Math.round((centre(rangeBox(value)) - centre(box(value))) * 10) / 10,
                    underBadgeOff: value && badge && Math.round((centre(box(value)) - centre(badge)) * 10) / 10,
                    labelLeft: r.querySelector('.shd-count-text') && Math.round(box(r.querySelector('.shd-count-text')).left), pillOff: pills,
                    cats: [...r.querySelectorAll('.shd-cat')].map(x => `${x.open ? '[open] ' : ''}${x.querySelector('.shd-cat-name').textContent} | ${x.querySelector('.shd-cat-meta').textContent}`),
                    inspectorLink: [...r.querySelectorAll('.shd-link')].some(b => /Inspector/.test(b.textContent)), clipped: [...new Set(clipped)], docOverflowX: document.documentElement.scrollWidth > innerWidth,
                    stray: /undefined|null|NaN/.test(r.textContent) };
            });
            measure.push({ theme, case: name, ...m });
            const f = path.join(out, `${name}_${theme}.png`);
            await p.screenshot({ path: f });
            shots[name].push([theme, f]);
            await p.close();
        }
    }
    for (const [name, list] of Object.entries(shots)) {
        const p = await t.browser.newPage();
        await p.setViewport({ width: 600 * 3 + 16 * 4, height: 400 });
        await p.setContent(`<body style="margin:16px;background:#555;display:grid;grid-template-columns:repeat(3,600px);gap:16px">${list.map(([n, f]) => `<figure style="margin:0"><figcaption style="color:#fff;font:13px sans-serif;margin-bottom:4px">${n}</figcaption><img src="data:image/png;base64,${fs.readFileSync(f).toString('base64')}" width="600"></figure>`).join('')}</body>`);
        await sleep(600);
        await p.screenshot({ path: path.join(out, `sheet_${name}.png`), fullPage: true });
        await p.close();
    }
    fs.writeFileSync(path.join(out, 'measure.json'), JSON.stringify(measure, null, 1));
    console.log('shots in', out);
} catch (e) { console.error(e); }
await t.finish('shield_popup_shots');
process.exit();
