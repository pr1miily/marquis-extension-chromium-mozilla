// Download Manager Stage 4: the manager page and the popup section, driven like a user.
// node e2e_downloads_ui.mjs chrome|brave|firefox [nogrant]   (after `node tools/build.js`)
//   nogrant: only the "not allowed yet" states (the downloads permission is optional and not granted)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { start, sleep } from './harness.mjs';
import { fileRoute, bytes } from './dl_fixtures.mjs';

const which = process.argv[2] || 'chrome';
const nogrant = process.argv[3] === 'nogrant';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(HERE, 'profiles', `downloads-ui-${which}`);
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });
const LINKS = `<!doctype html><meta charset="utf-8"><title>links</title><body>
<a href="/files/l1.pdf?size=1000">One</a> <a href="/files/l2.zip?size=1000">Two</a> <a href="/about.html">About</a> <img src="/files/l3.png?size=300&type=image/png">`;
const t = await start(which, (u, req, res) => {
    if (u.pathname === '/links.html') { res.setHeader('content-type', 'text/html'); res.end(LINKS); return; }
    return fileRoute(u, req, res);
}, nogrant ? { downloadDir: DIR } : { grant: ['downloads'], downloadDir: DIR });
const { check } = t;
const F = 'https://files.test:8766/files';
const dl = (msg) => t.call((m) => chrome.runtime.sendMessage({ action: 'dl', ...m }), msg);
const jobs = async () => (await dl({ op: 'snapshot' })).jobs;
const openExt = async (p, errors) => {
    // Firefox (BiDi) cannot resize extension pages: size the tab while it still shows a web page.
    const page = await t.browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    await page.goto('http://hop.test:8765/').catch(() => {});
    await page.evaluate((u) => { location.href = u; }, `${t.base}/blocked.html`); // web-accessible: the way in from a web page
    await sleep(1500);
    if (errors) { page.on('pageerror', e => errors.push(String(e.message || e))); page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); }); }
    await page.evaluate((u) => { location.href = u; }, p);
    await sleep(2000);
    return page;
};
const text = (page) => page.evaluate(() => document.getElementById('dmMain').innerText);
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(250); } return v; };
const clickText = (page, label, scope = '#dmMain') => page.evaluate((label, scope) => {
    const b = [...document.querySelector(scope).querySelectorAll('button, a')].find(x => x.textContent.trim() === label || x.getAttribute('aria-label') === label);
    if (b) b.click();
    return !!b;
}, label, scope);
const errors = [];

try {
    if (nogrant) {
        const page = await openExt('/download_manager.html#downloads', errors);
        const shown = await text(page);
        check('Without permission: the page explains and offers Allow', /Allow Marquis to manage downloads/.test(shown) && /Allow downloads/.test(shown), shown.slice(0, 200));
        check('Without permission: state says not allowed', /Not allowed yet/.test(await page.evaluate(() => document.getElementById('dmState').textContent)));
        const r = await dl({ op: 'add', req: { url: `${F}/x.bin` } });
        check('Without permission: adding is refused with a reason', !r.ok && r.needsPermission, r);
        check('Without permission: right-click entries exist (a download then asks in the manager: e2e_players)', (await t.call(() => new Promise(res => chrome.contextMenus.update('mqdl-link', { title: 'x' }, () => res(!chrome.runtime.lastError))))));
        check('No script errors', errors.length === 0, errors);
        await t.finish('downloads_ui_nogrant');
        process.exit();
    }
    const page = await openExt('/download_manager.html#downloads', errors);
    // Add form (shown when the list is empty): two addresses, one invalid line.
    await page.type('#dmAddText', `${F}/a1.bin?size=3000\nnot a link\n${F}/a2.pdf?size=4000`);
    await sleep(200);
    const info = await page.evaluate(() => document.querySelector('#dmAddText').nextElementSibling.textContent);
    check('Add form counts valid addresses and skipped lines', /2 links ready, 1 line skipped/.test(info), info);
    await clickText(page, 'Download');
    const two = await until(async () => { const js = await jobs(); return js.length === 2 && js.every(j => j.status === 'completed') && js; });
    check('Add: both downloads complete', two && two.length === 2, (await jobs()).map(j => j.status));
    await sleep(800);
    check('No stray text under the list', await page.evaluate(() => !/(false|null|undefined)s*$/.test(document.getElementById('dmMain').innerText)));
    check('List shows the files as Completed', await until(async () => { const s = await text(page); return /a1\.bin/.test(s) && /a2\.pdf/.test(s) && /Completed/.test(s); }));

    // Single address with a name, then the same address again -> duplicate choice -> Keep both.
    await page.evaluate(() => document.getElementById('dmAddBtn').click());
    await sleep(400);
    await page.type('#dmAddText', `${F}/named.bin?size=2000`);
    await page.evaluate(() => { const i = document.querySelector('input[aria-label="File name"]'); i.value = 'My file.bin'; });
    await clickText(page, 'Download');
    check('Single address: saved under the chosen name', await until(() => fs.existsSync(path.join(DIR, 'My file.bin'))));
    await page.type('#dmAddText', `${F}/named.bin?size=2000`);
    await clickText(page, 'Download');
    await sleep(800);
    check('Same address again: Skip / Keep both / Rename / Replace offered', /already downloaded/.test(await text(page)) && await page.evaluate(() => ['Skip', 'Keep both', 'Rename…', 'Replace the existing file'].every(l => [...document.querySelectorAll('#dmAddResult button')].some(b => b.textContent.trim() === l))));
    await clickText(page, 'Keep both', '#dmAddResult');
    check('Keep both: a second copy is downloaded', await until(async () => (await jobs()).filter(j => /named\.bin/.test(j.url)).length === 2));

    // Filters.
    await page.evaluate(() => [...document.querySelectorAll('.mdl-filters button')].find(b => b.textContent.startsWith('Completed')).click());
    await sleep(500);
    const rowsDone = await page.evaluate(() => [...document.querySelectorAll('.mdl-table tbody tr')].map(r => r.innerText));
    check('Filter Completed: only completed rows', rowsDone.length >= 3 && rowsDone.every(r => /Completed/.test(r)), rowsDone.length);
    await page.evaluate(() => [...document.querySelectorAll('.mdl-filters button')].find(b => b.textContent.startsWith('All')).click());
    await sleep(300);
    await page.type('.mdl-search', 'a2.pdf');
    await sleep(600);
    check('Search narrows the list', (await page.evaluate(() => document.querySelectorAll('.mdl-table tbody tr').length)) === 1);
    await page.evaluate(() => { const s = document.querySelector('.mdl-search'); s.value = ''; s.dispatchEvent(new Event('input')); });
    await sleep(500);

    // Row actions on a slow file: Pause then Resume.
    const slow = await dl({ op: 'add', req: { url: `${F}/slow.bin?size=5000000&rate=600000` } });
    await until(async () => (await jobs()).find(j => j.id === slow.job.id && j.received > 0));
    await sleep(700);
    const rowBtn = (label) => page.evaluate((label) => { const tr = [...document.querySelectorAll('.mdl-table tbody tr')].find(r => r.innerText.includes('slow.bin')); const b = tr && tr.querySelector(`button[aria-label="${label}"]`); if (b) b.click(); return !!b; }, label);
    check('Running row has Pause', await until(() => rowBtn('Pause'), 5000));
    check('Pause from the row', await until(async () => (await jobs()).find(j => j.id === slow.job.id).status === 'paused'));
    await sleep(800);
    check('Paused row offers Resume', await until(() => rowBtn('Resume'), 5000));
    check('Resume from the row finishes the file', await until(async () => (await jobs()).find(j => j.id === slow.job.id).status === 'completed', 25000));

    // Details + SHA-256 check of a file the user picks.
    await sleep(500);
    await page.evaluate(() => { const b = [...document.querySelectorAll('.mdl-name')].find(x => x.innerText.includes('a1.bin')); b.click(); });
    await sleep(600);
    const det = await page.evaluate(() => document.querySelector('.mdl-details')?.innerText || '');
    check('Details: address, saved path, source, backend shown', /Link/.test(det) && /Saved as/.test(det) && /Added by you/.test(det) && /Your browser/.test(det), det.slice(0, 300));
    const want = crypto.createHash('sha256').update(bytes(3000)).digest('hex');
    await page.evaluate((w) => { const i = document.querySelector('.mdl-details input[aria-label="Expected SHA-256"]'); i.value = w; i.dispatchEvent(new Event('change')); }, want);
    await sleep(800);
    if (which === 'firefox') { // BiDi cannot set files on extension pages: hand the same bytes to the input
        await page.evaluate((b64) => {
            const i = document.querySelector('.mdl-details input[type=file]'), dt = new DataTransfer();
            dt.items.add(new File([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], 'a1.bin'));
            i.files = dt.files; i.dispatchEvent(new Event('change'));
        }, fs.readFileSync(path.join(DIR, 'a1.bin')).toString('base64'));
    } else await (await page.$('.mdl-details input[type=file]')).uploadFile(path.join(DIR, 'a1.bin'));
    check('Checksum: the picked file matches the expected SHA-256', await until(async () => { const j = (await jobs()).find(x => /a1\.bin/.test(x.url)); return j.checksum && j.checksum.verified === true; }));
    check('Checksum: result shown', await until(async () => /Matches/.test(await page.evaluate(() => document.querySelector('.mdl-details')?.innerText || '')), 5000));

    // Queues: stop General, add -> waits; reorder; start -> runs.
    await page.evaluate(() => { location.hash = 'queues'; });
    await sleep(900);
    const qt = await text(page);
    check('Queues area lists General, Priority and Scheduled', /General/.test(qt) && /Priority/.test(qt) && /Scheduled/.test(qt));
    await dl({ op: 'queueRun', id: 'main', running: false });
    const q = [];
    for (const k of [1, 2, 3]) q.push((await dl({ op: 'add', req: { url: `${F}/q${k}.bin?size=1000` } })).job.id);
    await sleep(800);
    check('Stopped queue: new downloads wait', (await jobs()).filter(j => q.includes(j.id)).every(j => j.status === 'queued'));
    await page.evaluate(() => { location.hash = 'downloads'; }); await sleep(300); await page.evaluate(() => { location.hash = 'queues'; }); await sleep(900);
    await page.evaluate(() => { const tr = [...document.querySelectorAll('.shd-table tbody tr')].find(r => r.innerText.includes('q3.bin')); tr.querySelector('button[aria-label="Move up"]').click(); });
    await sleep(800);
    const order = (await jobs()).filter(j => q.includes(j.id)).sort((a, b) => a.position - b.position).map(j => j.url.match(/q\d/)[0]);
    check('Move up reorders the waiting downloads', order.join() === 'q1,q3,q2', order);
    await clickText(page, 'Start');
    check('Start the queue: waiting downloads run', await until(async () => (await jobs()).filter(j => q.includes(j.id)).every(j => j.status === 'completed')));

    // Scheduled queue: schedule creates its alarm; the alarm starts the queue.
    await dl({ op: 'saveQueue', queue: { id: 'scheduled', schedule: { enabled: true, start: '03:30', stop: '05:00', days: [0, 1, 2, 3, 4, 5, 6] } } });
    const alarm = await t.call(() => new Promise(r => chrome.alarms.get('dlq_start_scheduled', r)));
    check('Schedule: start alarm set for the next 03:30', alarm && new Date(alarm.scheduledTime).getHours() === 3 && new Date(alarm.scheduledTime).getMinutes() === 30, alarm);
    await t.call(() => chrome.alarms.create('dlq_start_scheduled', { when: Date.now() + 1500 }));
    check('Schedule: the alarm starts the queue', await until(async () => (await dl({ op: 'snapshot' })).queues.find(x => x.id === 'scheduled').running === true, 70000));

    // Categories: a custom category by site, and category folders.
    await dl({ op: 'saveCategory', category: { name: 'Test files', sites: 'files.test', folder: 'Test files' } });
    await dl({ op: 'setSettings', patch: { categoryFolders: true } });
    const c = await dl({ op: 'add', req: { url: `${F}/sorted.bin?size=1000` } });
    const cj = await until(async () => { const j = (await jobs()).find(x => x.id === c.job.id); return j.status === 'completed' && j; });
    check('Custom category by site and its folder are used', cj && cj.category.startsWith('c_') && fs.existsSync(path.join(DIR, 'Test files', 'sorted.bin')), cj && { category: cj.category, path: cj.path });
    await dl({ op: 'setSettings', patch: { categoryFolders: false } });

    // Link picker from a page.
    const site = await t.browser.newPage();
    await site.goto('https://site.test:8766/links.html').catch(() => {});
    await sleep(800);
    const tabId = await t.call(async () => (await chrome.tabs.query({})).find(x => /links\.html/.test(x.url || '')).id);
    await dl({ op: 'menu', tabId, info: { menuItemId: 'mqdl-page', pageUrl: 'https://site.test:8766/links.html' } });
    await sleep(2500);
    let picker = null;
    for (const p of await t.browser.pages()) { if (await p.evaluate(() => /download_manager\.html/.test(location.href) && /Choose links from/.test(document.body.innerText)).catch(() => false)) picker = p; }
    check('Picker opens in the manager with the page\'s links', !!picker);
    if (picker) {
        const items = await picker.evaluate(() => [...document.querySelectorAll('.mdl-pick-item')].map(x => x.innerText));
        check('Picker shows files only by default (no About page)', items.length === 3 && !items.some(x => /about\.html/.test(x)), items);
        await picker.evaluate(() => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Choose all shown').click());
        await sleep(300);
        await picker.evaluate(() => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Download chosen').click());
        check('Picker adds the chosen links (source: page links)', await until(async () => (await jobs()).filter(j => j.source === 'links').length === 3));
    }

    // The same picker from inside My Downloads: pick an open page first.
    await page.evaluate(() => { location.hash = 'downloads'; });
    await sleep(600);
    await page.evaluate(() => document.getElementById('dmAddBtn').click());
    await sleep(400);
    await clickText(page, 'Choose links from a page…');
    await sleep(500);
    const offered = await page.evaluate((id) => { const s = document.querySelector('dialog select'); s.value = String(id); s.dispatchEvent(new Event('change')); return s.value === String(id); }, tabId);
    await clickText(page, 'Show links', 'dialog');
    const inside = await until(async () => {
        for (const p of await t.browser.pages()) if (await p.evaluate(() => /download_manager\.html/.test(location.href) && /Choose links from site\.test/.test(document.body.innerText) && document.querySelectorAll('.mdl-pick-item').length === 3).catch(() => false)) return p;
    });
    check('My Downloads: "Choose links from a page" opens the picker for an open page', offered && !!inside);
    if (inside) await inside.evaluate(() => [...document.querySelectorAll('.shd-panel')].find(x => /Choose links from site/.test(x.innerText)).querySelector('button[aria-label="Close"]').click());

    // Drag and drop of a link onto the page.
    await page.evaluate(() => { location.hash = 'downloads'; });
    await sleep(600);
    await page.evaluate((u) => { const dt = new DataTransfer(); dt.setData('text/uri-list', u); window.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt })); window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, cancelable: true })); }, `${F}/dropped.bin?size=500`);
    await sleep(800);
    check('Drop: the link lands in the Add form', /dropped\.bin/.test(await page.evaluate(() => document.getElementById('dmAddText')?.value || '')));

    // Insights and Settings render real data.
    await page.evaluate(() => { location.hash = 'insights'; });
    await sleep(1200);
    const ins = await text(page);
    check('Insights: completed count and chart from real downloads', /Completed/.test(ins) && /per day/.test(ins) && /By category/.test(ins), ins.slice(0, 200));
    await page.evaluate(() => { location.hash = 'settings'; });
    await sleep(900);
    const st = await text(page);
    check('Settings: common settings first, the rest closed under Advanced settings', ['Downloading', 'On web pages', 'Notifications', 'Permissions', 'Your list', 'Advanced settings'].every(s => st.includes(s)) && await page.evaluate(() => !document.getElementById('opt-advanced').open));
    await page.evaluate(() => { const l = [...document.querySelectorAll('.shd-row')].find(r => r.innerText.startsWith('Button on videos')); l.querySelector('input').click(); });
    const pageScript = () => t.call(async () => (await chrome.scripting.getRegisteredContentScripts()).map(s => s.id).includes('marquis-download-capture'));
    // Automatic capture is on from the start once downloads are allowed, and it keeps the page script for its bypass key.
    const flip = (label) => page.evaluate((label) => [...document.querySelectorAll('.shd-row')].find(r => r.innerText.startsWith(label) && r.querySelector('input'))?.querySelector('input').click(), label);
    const capturing = async () => (await dl({ op: 'snapshot' })).settings?.intercept?.enabled;
    await sleep(800);
    check('Settings: with the video control off, automatic capture keeps the page script for its bypass key', await capturing() && await pageScript());
    await flip('Automatically capture browser downloads');
    check('Settings: the video control is on from the start; switching it and automatic capture off removes the page script', await until(async () => !(await capturing()) && !(await pageScript())));
    await sleep(800);
    await page.evaluate(() => { const l = [...document.querySelectorAll('.shd-row')].find(r => r.innerText.startsWith('Button on videos')); l.querySelector('input').click(); });
    check('Settings: switching it on registers the page script again', await until(pageScript));
    await sleep(800);
    await flip('Automatically capture browser downloads');
    check('Settings: automatic capture switches back on', await until(capturing));

    // The X on a row and Clear list take records off the list only: no file, no running download and no statistic changes.
    await dl({ op: 'queueRun', id: 'priority', running: false });
    const add = async (file, more = {}) => (await dl({ op: 'add', req: { url: `${F}/${file}`, ...more } })).job.id;
    const status = async (id) => ((await jobs()).find(j => j.id === id) || {}).status;
    const stay = { active: await add('runs.bin?size=9000000&rate=90000'), queued: await add('waits.bin?size=900', { queueId: 'priority' }), paused: await add('later.bin?size=900', { paused: true }) };
    const failed = await add('bad.bin?status=404'), failed2 = await add('bad2.bin?status=404'), canceled = await add('stopped.bin?size=9000000&rate=90000');
    await until(async () => (await status(canceled)) === 'active');
    await dl({ op: 'control', id: canceled, cmd: 'cancel' });
    await until(async () => (await status(failed)) === 'failed' && (await status(failed2)) === 'failed' && (await status(canceled)) === 'canceled' && (await status(stay.active)) === 'active');
    await page.evaluate(() => { location.hash = 'downloads'; });
    await sleep(1200);
    const rowX = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.mdl-table tr[data-id]')].map(r => [r.dataset.id, /^Remove from list/.test(r.querySelector('.mdl-actions').lastChild.title)])));
    const all = await jobs(), x = await rowX();
    check('Row X: last on every finished, failed and cancelled row, on no other', all.every(j => x[j.id] === ['completed', 'failed', 'canceled'].includes(j.status)), all.map(j => [j.filename, j.status, x[j.id]]));
    const named = all.find(j => j.filename === 'My file.bin' && j.status === 'completed').id;
    const pressed = [];
    for (const id of [named, failed, canceled]) {
        await page.evaluate((id) => document.querySelector(`.mdl-table tr[data-id="${id}"] .mdl-actions`).lastChild.click(), id);
        pressed.push(!!(await until(async () => !(await status(id)) && !(await page.evaluate((id) => !!document.querySelector(`.mdl-table tr[data-id="${id}"]`), id)), 5000)));
    }
    check('Row X: one click removes a finished, a failed and a cancelled record; the file stays', pressed.every(Boolean) && fs.existsSync(path.join(DIR, 'My file.bin')), pressed);
    const refused = await dl({ op: 'control', id: stay.active, cmd: 'remove' });
    check('Removing never cancels a running download', refused.ok === false && (await status(stay.active)) === 'active', refused);
    const saved = async () => { const s = await dl({ op: 'snapshot' }); return JSON.stringify([(await dl({ op: 'stats' })).days, s.settings, s.queues]); };
    const before = (await jobs()).length, kept = await saved(), files = fs.readdirSync(DIR).length;
    await clickText(page, 'Clear list');
    await sleep(400);
    const ask = await page.evaluate(() => document.querySelector('dialog')?.innerText || '');
    await clickText(page, 'Keep the list', 'dialog');
    await sleep(400);
    check('Clear list asks first and says the files stay', /files stay on your device/.test(ask) && (await jobs()).length === before, ask);
    await clickText(page, 'Clear list');
    await sleep(400);
    await clickText(page, 'Clear list', 'dialog');
    const left = await until(async () => { const js = await jobs(); return js.length === 3 && js; });
    check('Clear list: finished, failed and cancelled records go; running, waiting and paused downloads stay as they are',
        left && Object.entries(stay).every(([s, id]) => left.find(j => j.id === id)?.status === s), (await jobs()).map(j => [j.filename, j.status]));
    check('Clear list: the page follows at once; files, statistics, settings and queues stay', await until(async () => Object.keys(await rowX()).length === 3, 5000) && (await saved()) === kept && fs.readdirSync(DIR).length === files);

    // Popup section.
    const popup = await openExt('/Marquis.html', errors);
    await popup.evaluate(() => { const s = document.getElementById('menuSelector'); s.value = 'downloadsSection'; s.dispatchEvent(new Event('change', { bubbles: true })); });
    await sleep(1500);
    const pop = await popup.evaluate(() => { const r = document.getElementById('downloadsPopup'); return { text: r?.innerText || '', input: !!r?.querySelector('input'), links: [...(r?.querySelectorAll('.shd-link') || [])].map(b => b.textContent.trim()), today: Number(r?.querySelector('.shd-split li:last-child b')?.textContent) }; });
    check('Popup: the count, the add field and one link, Open My Downloads', /downloads? running/.test(pop.text) && pop.input && pop.links.join() === 'Open My Downloads', pop);
    check('Popup: "done today" still counts what was cleared from the list', pop.today >= 5, pop.today);
    // Popup: an X on each finished row and Clear list, both taking records off the list only
    const p1 = await add('pop1.bin?size=900'), p2 = await add('pop2.bin?size=900');
    await until(async () => (await jobs()).filter(j => [p1, p2].includes(j.id) && j.status === 'completed').length === 2);
    const onDisk = () => fs.readdirSync(DIR).length, disk = onDisk();
    const popRows = () => popup.evaluate(() => [...document.querySelectorAll('#downloadsPopup .mdl-pop-list > li')].map(li => ({ name: li.querySelector('.mdl-file').textContent, x: li.querySelector('.mq-icon-btn')?.getAttribute('aria-label') || null })));
    const rows1 = await until(async () => { const r = await popRows(); return r.filter(x => x.x).length === 2 && r; }, 5000);
    check('Popup: finished downloads have an X; running, waiting and paused ones do not', rows1 && rows1.every(r => !!r.x === /^pop[12].bin$/.test(r.name)) && rows1.every(r => !r.x || /the file stays/.test(r.x)), rows1 || await popRows());
    await popup.evaluate(() => [...document.querySelectorAll('#downloadsPopup .mq-icon-btn')].find(b => /pop1.bin/.test(b.getAttribute('aria-label')))?.click());
    const afterX = await until(async () => { const js = await jobs(); return !js.some(j => j.id === p1) && js; });
    check('Popup X: removes that download from the list only; the others and the file stay', afterX && afterX.some(j => j.id === p2) && afterX.length === 4 && onDisk() === disk
        && !(await popRows()).some(r => r.name === 'pop1.bin'), { jobs: (await jobs()).map(j => [j.filename, j.status]), disk: [disk, onDisk()] });
    await popup.evaluate(() => [...document.querySelectorAll('#downloadsPopup .shd-link')].find(b => b.textContent.trim() === 'Clear list')?.click());
    const afterClear = await until(async () => { const js = await jobs(); return js.length === 3 && js; });
    const popAfter = await until(async () => { const v = await popup.evaluate(() => { const r = document.getElementById('downloadsPopup'); return { note: r.querySelector('.shd-hint')?.textContent || '', links: [...r.querySelectorAll('.shd-link')].map(b => b.textContent.trim()) }; }); return /files stay/.test(v.note) && v; }, 5000);
    check('Popup Clear list: finished downloads leave the list; running, waiting and paused ones and the files stay; it says so',
        afterClear && Object.entries(stay).every(([st, id]) => afterClear.find(j => j.id === id)?.status === st) && onDisk() === disk && popAfter && popAfter.links.join() === 'Open My Downloads',
        { jobs: (await jobs()).map(j => [j.filename, j.status]), disk: [disk, onDisk()], popAfter });
    const nav = await page.evaluate(() => document.body.innerText);
    check('My Downloads still leads to Videos & Audio and Find Website Files', /Videos & Audio/.test(nav) && /Scan Website/.test(nav) && /Found Files/.test(nav));
    if (which === 'firefox') { // Firefox accepts permissions.request only before the click handler's first await
        const o = await add('open-me.pdf?size=900');
        await until(async () => (await jobs()).find(j => j.id === o)?.status === 'completed');
        const mgr = await openExt('/download_manager.html', errors);
        await mgr.click('button[aria-label="Open file"]');
        await sleep(2000);
        const note = await mgr.evaluate(() => { const n = document.getElementById('dmNotice'); return n && !n.hidden ? n.innerText : ''; });
        check('Open file asks for "downloads.open" from the click (no "user input handler" refusal)', !/user input handler|not allowed/i.test(note), note);
    }
    check('No script errors on the pages', errors.length === 0, errors);
} catch (e) {
    check('harness', false, String(e && e.stack || e));
}
await t.finish('downloads_ui');
