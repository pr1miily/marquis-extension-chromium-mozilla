// Screenshots of Videos & Audio stream capture in every theme: the list with its type labels, the capture dialog while
// pieces are missing, when everything is here, and when it stops (a protected video). Into shots/<outName>, one
// contact sheet per state.   node mse_shots.mjs [outName] [theme,theme,...]   (after `node tools/build.js`; Chrome)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { start, sleep } from './harness.mjs';
import { playerRoute } from './mse_player.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(HERE, 'shots', process.argv[2] || 'mse');
const themes = (process.argv[3] || 'default,light,oled,cyber,dracula,neon,aqua,glass,custom-alpha').split(',');
fs.mkdirSync(out, { recursive: true });
const t = await start('chrome', playerRoute, { grant: ['downloads'] });
const until = async (fn, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(300); } return null; };
const clickText = (m, sel, text) => m.evaluate(([s, x]) => { const b = [...document.querySelectorAll(s)].find(e => e.textContent.trim().startsWith(x)); if (!b || b.disabled) return false; b.click(); return true; }, [sel, text]);
const shots = { list: [], collecting: [], ready: [], failed: [] };

async function dialogShot(m, file) {
    const box = await m.evaluate(() => { const r = document.querySelector('dialog').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; });
    const pad = 12;
    await m.screenshot({ path: file, clip: { x: Math.max(0, box.x - pad), y: Math.max(0, box.y - pad), width: box.width + 2 * pad, height: box.height + 2 * pad } });
}
async function run(theme, mode) {
    const page = await t.browser.newPage();
    await page.goto(`https://site.test:8766/player.html?mode=${mode}`).catch(() => {});
    await until(() => page.evaluate(() => window.ready));
    const tabId = await t.call(async (m) => (await chrome.tabs.query({})).find(x => (x.url || '').includes(`player.html?mode=${m}`))?.id, mode);
    const mgr = await t.browser.newPage();
    await mgr.setViewport({ width: 1280, height: 860 });
    await mgr.goto(`${t.base}/download_manager.html#media=${tabId}`, { waitUntil: 'load' }).catch(() => {});
    await until(async () => /Capture stream/.test(await mgr.evaluate(() => document.getElementById('dmMain').innerText)), 15000);
    await sleep(400);
    if (mode === 'muxed') { const f = path.join(out, `list_${theme}.png`); await mgr.screenshot({ path: f }); shots.list.push([theme, f]); }
    await clickText(mgr, '#dmMain button', 'Capture stream');
    await sleep(1500);
    await clickText(mgr, 'dialog button', 'Show the tab');
    const want = mode === 'enc' ? /Failed/ : mode === 'holey' ? /without skipping/ : /Everything is here/;
    await until(async () => want.test(await mgr.evaluate(() => document.querySelector('dialog')?.innerText || '')), 30000);
    await mgr.bringToFront();
    await sleep(600);
    const state = mode === 'enc' ? 'failed' : mode === 'holey' ? 'collecting' : 'ready';
    const f = path.join(out, `${state}_${theme}.png`);
    await dialogShot(mgr, f);
    shots[state].push([theme, f]);
    await clickText(mgr, 'dialog button', 'Stop and close');
    await sleep(500);
    await mgr.close(); await page.close();
}
async function sheet(name, list, w, cols) {
    const p = await t.browser.newPage();
    await p.setViewport({ width: w * cols + 16 * (cols + 1), height: 400 });
    await p.setContent(`<body style="margin:16px;background:#555;display:grid;grid-template-columns:repeat(${cols},${w}px);gap:16px">${list.map(([n, f]) => `<figure style="margin:0"><figcaption style="color:#fff;font:13px sans-serif;margin-bottom:4px">${n}</figcaption><img style="width:${w}px" src="data:image/png;base64,${fs.readFileSync(f).toString('base64')}"></figure>`).join('')}</body>`);
    await sleep(600);
    await p.screenshot({ path: path.join(out, `sheet_${name}.png`), fullPage: true });
    await p.close();
}
try {
    for (const theme of themes) {
        await t.call((th) => chrome.storage.sync.set({ marquis_theme: th }), theme);
        for (const mode of ['muxed', 'holey', 'enc']) await run(theme, mode);
    }
    for (const [name, list] of Object.entries(shots)) if (list.length) await sheet(name, list, name === 'list' ? 620 : 480, 3);
    console.log('shots in', out);
} catch (e) { console.error(e); }
await t.finish('mse_shots');
process.exit();
