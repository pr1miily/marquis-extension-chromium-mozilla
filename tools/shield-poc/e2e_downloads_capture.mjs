// Download Manager Stage 3: capture entry points on real pages (floating button, modifier clicks, interception,
// bypass, exclusions, right-click actions, page/selection links).  node e2e_downloads_capture.mjs chrome|brave|firefox
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { start, sleep } from './harness.mjs';
import { fileRoute } from './dl_fixtures.mjs';

const which = process.argv[2] || 'chrome';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(HERE, 'profiles', `downloads-capture-${which}`);
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });
const PAGE = `<!doctype html><meta charset="utf-8"><title>files</title><body style="font:16px sans-serif;margin:40px">
<p><a id="doc" href="/files/doc.pdf?size=2048">Annual report</a></p>
<p><a id="doc2" href="/files/doc2.pdf?size=2048">Second report</a></p>
<p><a id="plain" href="/other.html">An ordinary page</a> <a id="trap" href="/files/trap.pdf?size=100">Trap</a></p>
<p><a id="zip" href="/files/pack.zip?size=5000&disposition=attachment">Pack</a> <a id="zip2" href="/files/pack2.zip?size=5000&disposition=attachment">Pack 2</a></p>
<p><video id="v" src="/files/clip.mp4?size=3000&type=video/mp4" width="320" height="180" style="background:#000"></video></p>
<p><video id="blobv" width="320" height="180" style="background:#333"></video></p>
<p id="sel">Mirror: <a href="/files/sel.txt?size=100">sel.txt</a> and text https://files.test:8766/files/sel2.txt?size=100 here.</p>
<img id="img" src="/files/pic.png?size=500&type=image/png" width="40" height="40">
<script>document.getElementById('blobv').src = URL.createObjectURL(new Blob(['x'], { type: 'video/mp4' }));
setTimeout(() => { const a = document.createElement('a'); a.id = 'late'; a.href = '/files/late.mp3?size=1000'; a.textContent = 'Late track'; document.body.prepend(a); }, 500);</script>`;
const route = (u, req, res) => {
    if (u.pathname === '/page.html') { res.setHeader('content-type', 'text/html'); res.end(PAGE); return; }
    return fileRoute(u, req, res);
};
const t = await start(which, route, { grant: ['downloads'], downloadDir: DIR });
const { check } = t;
const dl = (msg) => t.call((m) => chrome.runtime.sendMessage({ action: 'dl', ...m }), msg);
const jobs = async () => (await dl({ op: 'snapshot' })).jobs;
const find = async (re, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { const j = (await jobs()).find(x => re.test(x.url)); if (j) return j; await sleep(250); } return null; };

try {
    check('Menus exist once downloads are allowed', await t.call(() => new Promise(r => chrome.contextMenus.update('mqdl-link', { title: 'Download link with Marquis' }, () => r(!chrome.runtime.lastError)))));
    await dl({ op: 'setSettings', patch: { floating: true, modifiers: true, floatingExclude: ['nofloat.test'], intercept: { enabled: true, exts: ['zip'] } } });
    await sleep(800);
    const page = await t.browser.newPage();
    await page.setViewport({ width: 1000, height: 900 });
    await page.goto('https://site.test:8766/page.html', { waitUntil: 'load' });
    await sleep(1200);
    const rect = (sel) => page.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, right: r.right }; }, sel);
    const buttonAt = async (sel) => { // where the button is drawn for this element, if it is there
        const r = await rect(sel);
        return page.evaluate((r) => {
            const pts = [[r.right + 30, r.y + r.h / 2], [r.right - 40, r.y + 20], [r.x + 20, r.y - 14]];
            const hit = pts.find(([x, y]) => document.elementFromPoint(x, y)?.tagName === 'MARQUIS-DL');
            return hit || null;
        }, r);
    };
    const hover = async (sel) => { const r = await rect(sel); await page.mouse.move(r.x + Math.min(10, r.w / 2), r.y + r.h / 2); await sleep(350); };

    await hover('#doc');
    let at = await buttonAt('#doc');
    check('Floating: button appears next to a link to a file', !!at, at);
    if (at) { await page.mouse.move(at[0], at[1]); await sleep(150); await page.mouse.click(at[0], at[1]); }
    let j = await find(/doc\.pdf/);
    check('Floating: click adds the file (source floating)', j && j.source === 'floating', j && { source: j.source, status: j.status });
    await hover('#plain'); await sleep(700);
    check('Floating: no button for an ordinary page link', !(await buttonAt('#plain')));
    await hover('#blobv');
    check('Floating: a blob:/stream video gets the control (it inspects, never downloads: e2e_players)', !!(await buttonAt('#blobv')));
    await hover('#v');
    at = await buttonAt('#v');
    check('Floating: button inside a direct video', !!at, at);
    if (at) { await page.mouse.move(at[0], at[1]); await sleep(150); await page.mouse.click(at[0], at[1]); }
    j = await find(/clip\.mp4/);
    check('Floating: direct video added and classified as Videos', j && j.category === 'videos', j && j.category);
    await hover('#late');
    check('Floating: works for links added after load (delegation, no scans)', !!(await buttonAt('#late')));

    await page.keyboard.down('Shift'); await page.keyboard.down('Alt');
    await page.click('#doc2');
    await page.keyboard.up('Alt'); await page.keyboard.up('Shift');
    await sleep(800);
    j = await find(/doc2\.pdf/);
    check('Shift+Alt+click downloads with Marquis and the page stays', j && j.source === 'modifier' && page.url().endsWith('/page.html'), j && { source: j.source, url: page.url() });

    await page.evaluate(() => document.getElementById('trap').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true, shiftKey: true })));
    await sleep(1200);
    check('A page\'s own synthetic Shift+Alt click starts no download', !(await find(/trap\.pdf/, 1000)));

    await page.click('#zip');
    j = await find(/pack\.zip/, 10000);
    check('Automatic capture: a .zip the browser downloads is adopted', j && j.source === 'intercept', j && { source: j.source, status: j.status });
    const done = j && await (async () => { const end = Date.now() + 10000; while (Date.now() < end) { const x = (await jobs()).find(y => y.id === j.id); if (x.status === 'completed') return x; await sleep(250); } })();
    check('Automatic capture: adopted download completes in the list', done && done.status === 'completed', done && done.status);

    await page.keyboard.down('Alt');
    await page.click('#zip2');
    await page.keyboard.up('Alt');
    await sleep(2500);
    check('Alt+click bypass: the next download is left to the browser', !(await find(/pack2\.zip/, 1000)));

    await page.click('#plain');
    await sleep(1200);
    check('Ordinary link clicks still navigate (nothing blocked)', page.url().endsWith('/other.html'), page.url());

    const other = await t.browser.newPage();
    await other.setViewport({ width: 1000, height: 900 });
    await other.goto('https://nofloat.test:8766/page.html', { waitUntil: 'load' });
    await sleep(1200);
    const r2 = await other.evaluate(() => { const r = document.querySelector('#doc').getBoundingClientRect(); return { x: r.left, y: r.top, h: r.height, right: r.right }; });
    await other.mouse.move(r2.x + 5, r2.y + r2.h / 2); await sleep(500);
    check('Per-site exclusion: no button on an excluded site', !(await other.evaluate((r) => document.elementFromPoint(r.right + 30, r.y + r.h / 2)?.tagName === 'MARQUIS-DL', r2)));

    // Right-click actions (the same handler the browser menu calls).
    const tabId = await t.call(async () => (await chrome.tabs.query({})).find(x => /site\.test/.test(x.url || '') || /other\.html/.test(x.url || ''))?.id);
    await page.evaluate(() => { location.href = 'https://site.test:8766/page.html'; }); await sleep(2000); // BiDi goto can stall in Firefox
    await dl({ op: 'menu', tabId, info: { menuItemId: 'mqdl-image', srcUrl: 'https://site.test:8766/files/pic.png?size=500&type=image/png', pageUrl: 'https://site.test:8766/page.html' } });
    j = await find(/pic\.png/);
    check('Right-click image: added with the page as referrer site', j && j.source === 'context' && j.category === 'images' && j.site === 'site.test', j && { source: j.source, category: j.category, site: j.site });
    await page.evaluate(() => { const r = document.createRange(); r.selectNodeContents(document.getElementById('sel')); getSelection().removeAllRanges(); getSelection().addRange(r); });
    await dl({ op: 'menu', tabId, info: { menuItemId: 'mqdl-selection', selectionText: 'Mirror: sel.txt and text https://files.test:8766/files/sel2.txt?size=100 here.', pageUrl: 'https://site.test:8766/page.html' } });
    // The links go to the Download Manager's picker (it takes them from session storage when it opens).
    const picker = async (re) => {
        const end = Date.now() + 10000;
        while (Date.now() < end) {
            for (const p of await t.browser.pages()) {
                const s = await p.evaluate(() => (/download_manager\.html/.test(location.href) ? document.body.innerText : '')).catch(() => '');
                const m = re.exec(s);
                if (m) return { count: Number(m[1]), text: s };
            }
            await sleep(400);
        }
        return null;
    };
    const sel = await picker(/(\d+) links? found in your selection/);
    check('Selection with two links: the picker opens in the manager with both (anchor + URL in text)', sel && sel.count === 2 && /sel\.txt/.test(sel.text) && /sel2\.txt/.test(sel.text), sel && sel.count);
    await dl({ op: 'menu', tabId, info: { menuItemId: 'mqdl-page', pageUrl: 'https://site.test:8766/page.html' } });
    const all = await picker(/(\d+) links? found on the page/);
    check('Page links: every http(s) link and media source listed once', all && all.count >= 9, all && all.count);

    await dl({ op: 'setSettings', patch: { videoControl: false, floating: false, modifiers: false, intercept: { enabled: false } } });
    const reg = await t.call(async () => (await chrome.scripting.getRegisteredContentScripts()).map(s => s.id));
    check('All capture off: the page script is unregistered', !reg.includes('marquis-download-capture'), reg);
} catch (e) {
    check('harness', false, String(e && e.stack || e));
}
await t.finish('downloads_capture');
