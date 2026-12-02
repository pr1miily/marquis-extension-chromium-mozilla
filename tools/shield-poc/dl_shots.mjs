// Screenshots of the Download Manager, Site Grabber and popup section in every theme, plus one contact sheet per
// view (all themes side by side) for review. Real downloads from the local test server fill the lists.
// node dl_shots.mjs [chrome|brave] [theme,theme,...]     (after `node tools/build.js`)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { start, sleep } from './harness.mjs';
import { fileRoute } from './dl_fixtures.mjs';

const which = process.argv[2] || 'chrome';
const themes = (process.argv[3] || 'default,light,oled,cyber,dracula,neon,aqua,glass,ghost').split(',');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(HERE, 'shots', 'downloads');
const DIR = path.join(HERE, 'profiles', `downloads-shots-${which}`);
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const SITE = `<!doctype html><title>Files</title><body style="font:16px sans-serif;margin:40px"><h1>Downloads</h1>
<p><a href="/files/manual.pdf?size=20000">User manual (PDF)</a></p><p><a href="/files/setup.zip?size=40000">Installer (ZIP)</a></p><p><a href="/docs.html">Docs</a></p>`;
const t = await start(which, (u, req, res) => {
    if (u.pathname === '/site.html' || u.pathname === '/docs.html') { res.setHeader('content-type', 'text/html'); res.end(SITE); return; }
    return fileRoute(u, req, res);
}, { grant: ['downloads'], downloadDir: DIR });
const F = 'https://files.test:8766/files';
const dl = (msg) => t.call((m) => chrome.runtime.sendMessage({ action: 'dl', ...m }), msg);
try {
    for (const [name, size] of [['Quarterly report 2026.pdf', 180000], ['holiday-photos.zip', 900000], ['podcast-episode-42.mp3', 300000], ['setup-tool.msi', 120000], ['cover.png', 40000]])
        await dl({ op: 'add', req: { url: `${F}/${encodeURIComponent(name)}?size=${size}` } });
    await dl({ op: 'add', req: { url: `${F}/expired-link.zip?status=403` } });
    const slow = await dl({ op: 'add', req: { url: `${F}/big-video.mp4?size=400000000&rate=900000` } });
    const pausedJob = await dl({ op: 'add', req: { url: `${F}/dataset.csv?size=200000000&rate=500000` } });
    await sleep(4000);
    await dl({ op: 'control', id: pausedJob.job.id, cmd: 'pause' });
    await dl({ op: 'queueRun', id: 'priority', running: false });
    await dl({ op: 'add', req: { url: `${F}/later-${'archive'}.7z?size=5000`, queueId: 'priority' } });
    await dl({ op: 'saveQueue', queue: { name: 'Night', concurrency: 1, schedule: { enabled: true, start: '01:00', stop: '06:00', days: [1, 2, 3, 4, 5] } } });
    await sleep(2000);
    const shots = {};
    for (const theme of themes) {
        await t.call((th) => chrome.storage.sync.set({ marquis_theme: th }), theme);
        const p = await t.browser.newPage();
        await p.setViewport({ width: 1280, height: 860 });
        for (const area of ['downloads', 'queues', 'categories', 'insights', 'settings']) {
            await p.goto(`${t.base}/download_manager.html#${area}`, { waitUntil: 'load' });
            await sleep(1300);
            if (area === 'downloads') await p.evaluate(() => { const b = [...document.querySelectorAll('.mdl-name')].find(x => x.innerText.includes('Quarterly')); b && b.click(); });
            await sleep(400);
            const f = path.join(out, `dm_${area}_${theme}.png`);
            await p.screenshot({ path: f });
            (shots[area] ||= []).push([theme, f]);
        }
        await p.goto(`${t.base}/site_grabber.html`, { waitUntil: 'load' }).catch(() => {});
        await sleep(1200);
        if (await p.evaluate(() => !!document.getElementById('sgMain')).catch(() => false)) {
            const f = path.join(out, `sg_${theme}.png`);
            await p.screenshot({ path: f });
            (shots.grabber ||= []).push([theme, f]);
        }
        const pop = await t.browser.newPage();
        await pop.setViewport({ width: 600, height: 600 });
        await pop.goto(`${t.base}/Marquis.html`, { waitUntil: 'load' });
        await pop.evaluate(() => { const s = document.getElementById('menuSelector'); s.value = 'downloadsSection'; s.dispatchEvent(new Event('change', { bubbles: true })); });
        await sleep(1500);
        const f = path.join(out, `popup_${theme}.png`);
        await pop.screenshot({ path: f });
        (shots.popup ||= []).push([theme, f]);
        await pop.close();
        await p.close();
    }
    // Contact sheets: every theme of one view on one image.
    for (const [view, list] of Object.entries(shots)) {
        const sheet = await t.browser.newPage();
        const w = view === 'popup' ? 300 : 640;
        await sheet.setViewport({ width: w * 3 + 40, height: 400 });
        const imgs = list.map(([th, f]) => `<figure style="margin:0"><figcaption style="font:600 14px sans-serif;color:#fff">${th}</figcaption><img style="width:${w}px;display:block" src="data:image/png;base64,${fs.readFileSync(f).toString('base64')}"></figure>`).join('');
        await sheet.setContent(`<body style="margin:8px;background:#222;display:grid;grid-template-columns:repeat(3,${w}px);gap:12px">${imgs}</body>`);
        await sleep(500);
        await sheet.screenshot({ path: path.join(out, `sheet_${view}.png`), fullPage: true });
        await sheet.close();
    }
    console.log('shots in', out);
} catch (e) { console.error(e); }
await t.finish('dl_shots');
