// Screenshots of every popup tool and every full page, for comparing themes before and after a change.
// One contact sheet per theme and kind (popup, pages), plus a file per view.
// Themes: default, light, oled, cyber, dracula, neon, aqua, glass, custom-alpha (Ghost).
// node ui_shots.mjs <outName> [theme,theme,...] [popup|pages]     (after `node tools/build.js`; Chrome; into shots/<outName>)
// The download list, Shield's charts and the media view have their own scripts with real data: dl_shots.mjs, shots.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { start, sleep } from './harness.mjs';
import { fileRoute } from './dl_fixtures.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(HERE, 'shots', process.argv[2] || 'ui'), themes = (process.argv[3] || 'light,default').split(','), only = process.argv[4];
fs.mkdirSync(out, { recursive: true });
const MEDIA = '<!doctype html><title>Clips</title><body><video src="/files/holiday.mp4?size=900000&type=video/mp4" width="400" height="225"></video><audio src="/files/song.mp3?size=80000&type=audio/mpeg"></audio>';
const t = await start('chrome', (u, req, res) => {
    if (u.pathname === '/clips.html') { res.setHeader('content-type', 'text/html'); res.end(MEDIA); return; }
    return fileRoute(u, req, res);
}, { grant: ['downloads'] });
const PAGES = [['download_manager.html#downloads', 'dm_downloads'], ['download_manager.html#media', 'dm_media'], ['download_manager.html#site-crawl', 'dm_site'], ['download_manager.html#queues', 'dm_queues'], ['download_manager.html#categories', 'dm_categories'],
    ['download_manager.html#settings', 'dm_settings'], ['shield.html', 'shield'], ['workspace_fullscreen.html', 'workspace'], ['kanban_fullscreen.html', 'kanban'], ['bulk_url_tools.html', 'bulk'], ['seo_spider.html', 'seo'], ['recorder.html', 'recorder'],
    ['preview.html', 'preview'], ['simulator.html', 'simulator'], ['diffWindow.html', 'diff'], ['uninstall.html', 'uninstall'], ['site_blocked.html', 'site_blocked']];
async function sheet(name, list, w, cols) {
    const p = await t.browser.newPage();
    await p.setViewport({ width: w * cols + 16 * (cols + 1), height: 400 });
    await p.setContent(`<body style="margin:16px;background:#555;display:grid;grid-template-columns:repeat(${cols},${w}px);gap:16px">${list.map(([n, f]) => `<figure style="margin:0"><figcaption style="font:600 13px sans-serif;color:#fff">${n}</figcaption><img style="width:${w}px;display:block" src="data:image/png;base64,${fs.readFileSync(f).toString('base64')}"></figure>`).join('')}</body>`);
    await sleep(600);
    await p.screenshot({ path: path.join(out, `sheet_${name}.png`), fullPage: true });
    await p.close();
}
try {
    const clips = await t.browser.newPage();
    await clips.goto('https://site.test:8766/clips.html').catch(() => {});
    const clipTab = await t.call(async () => ((await chrome.tabs.query({})).find(x => /clips/.test(x.url || '')) || {}).id);
    for (const theme of themes) {
        await t.call((th) => chrome.storage.sync.set({ marquis_theme: th }), theme);
        if (only !== 'pages') {
            const p = await t.browser.newPage(), list = [];
            await p.setViewport({ width: 600, height: 600 });
            await p.goto(`${t.base}/Marquis.html`, { waitUntil: 'load' }); await sleep(1500);
            const tools = await p.evaluate(() => [...document.querySelectorAll('#menuSelector option')].map(o => o.value).filter(Boolean));
            for (const tool of tools) {
                await p.evaluate((v) => { const s = document.getElementById('menuSelector'); s.value = v; s.dispatchEvent(new Event('change', { bubbles: true })); }, tool);
                await sleep(900);
                const f = path.join(out, `popup_${tool}_${theme}.png`);
                await p.screenshot({ path: f }); list.push([tool, f]);
            }
            await p.evaluate(() => { bootstrap.Tab.getOrCreateInstance(document.querySelector('[data-bs-target="#setGeneralTab"]')).show(); document.getElementById('settingsToggleBtn').click(); });
            await sleep(900);
            const settings = path.join(out, `popup_settings_${theme}.png`);
            await p.screenshot({ path: settings }); list.push(['settings', settings]);
            await p.close();
            await sheet(`popup_${theme}`, list, 420, 5);
        }
        if (only !== 'popup') {
            const list = [];
            for (const [url, name] of PAGES) {
                const p = await t.browser.newPage();
                await p.setViewport({ width: 1280, height: 860 });
                const view = name === 'dm_media' && clipTab ? `${url}=${clipTab}` : url;
                await p.goto(`${t.base}/${view}`, { waitUntil: 'load', timeout: 8000 }).catch(() => {});
                await sleep(name === 'dm_media' ? 3000 : 1500);
                const f = path.join(out, `page_${name}_${theme}.png`);
                await p.screenshot({ path: f }).then(() => list.push([name, f]), () => {});
                await p.close();
            }
            await sheet(`pages_${theme}`, list, 620, 3);
        }
    }
    console.log('shots in', out);
} catch (e) { console.error(e); }
await t.finish('ui_shots');
process.exit();
