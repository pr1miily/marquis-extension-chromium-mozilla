// Download Manager 2.0 page, driven like a user: toolbar, sortable and configurable columns (saved), category/queue
// tree, row menu, Properties with safe edits, Progress, File Information (typed and captured), ZIP preview by range
// requests, Options (keys, content types, sizes, File Information), queues (start/stop all, once on a date, then).
// node e2e_v2.mjs chrome|brave|firefox   (after `node tools/build.js`)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { start, sleep } from './harness.mjs';
import { fileRoute } from './dl_fixtures.mjs';

const which = process.argv[2] || 'chrome';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(HERE, 'profiles', `downloads-v2-${which}`);
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });

// A stored (uncompressed) ZIP: the preview reads only its central directory, by Range requests.
function zipOf(files) {
    const local = [], central = []; let off = 0;
    for (const [name, data] of files) {
        const n = Buffer.from(name), h = Buffer.alloc(30), c = Buffer.alloc(46);
        h.writeUInt32LE(0x04034b50, 0); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(n.length, 26);
        c.writeUInt32LE(0x02014b50, 0); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42);
        local.push(h, n, data); central.push(c, n); off += 30 + n.length + data.length;
    }
    const cd = Buffer.concat(central), e = Buffer.alloc(22);
    e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
    return Buffer.concat([...local, cd, e]);
}
const ZIP = zipOf([['docs/', Buffer.alloc(0)], ['docs/readme.txt', Buffer.from('hello')], ['data/big.bin', crypto.randomBytes(300000)]]);
const zipRanges = [];
const t = await start(which, (u, req, res) => {
    if (u.pathname === '/pack/archive.zip') {
        const head = { 'content-type': 'application/zip', 'accept-ranges': 'bytes', etag: '"z1"' };
        const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
        if (req.method === 'HEAD') { res.writeHead(200, { ...head, 'content-length': ZIP.length }); return void res.end(); }
        if (!m) { res.writeHead(200, { ...head, 'content-length': ZIP.length }); return void res.end(ZIP); }
        const s = Number(m[1]), e = m[2] ? Number(m[2]) : ZIP.length - 1;
        zipRanges.push([s, e]);
        res.writeHead(206, { ...head, 'content-range': `bytes ${s}-${e}/${ZIP.length}`, 'content-length': e - s + 1 });
        return void res.end(ZIP.subarray(s, e + 1));
    }
    if (u.pathname === '/page.html') { res.setHeader('content-type', 'text/html'); res.end('<!doctype html><title>p</title><a href="/files/cap.bin?size=900">file</a>'); return; }
    if (u.pathname === '/capture.html') {
        res.setHeader('content-type', 'text/html');
        res.end(['<!doctype html><title>c</title>', ...[['m1', 2000, 'application/x-mq'], ['m2', 9000, 'application/x-mq'], ['m3', 2000, 'application/octet-stream'], ['m4', 2000, 'application/x-mq'], ['k1', 2000, 'text/plain'], ['k2', 2000, 'text/plain']]
            .map(([id, size, type]) => `<p><a id="${id}" href="/files/${id}.bin?size=${size}&type=${type}" download>${id}</a></p>`)].join(''));
        return;
    }
    return fileRoute(u, req, res);
}, { grant: ['downloads'], downloadDir: DIR });
const { check } = t;
const F = 'https://files.test:8766/files';
const dl = (msg) => t.call((m) => chrome.runtime.sendMessage({ action: 'dl', ...m }), msg);
const snap = () => dl({ op: 'snapshot' });
const jobs = async () => (await snap()).jobs;
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(250); } return v; };
const errors = [];
async function openManager(hash = '#downloads') {
    const page = await t.browser.newPage();
    await page.setViewport({ width: 1400, height: 950 });
    await page.goto('http://hop.test:8765/').catch(() => {});
    await page.evaluate((u) => { location.href = u; }, `${t.base}/blocked.html`);
    await sleep(1500);
    page.on('pageerror', e => errors.push(String(e.message || e)));
    page.on('console', m => { if (m.type() === 'error' && !/favicon/.test(m.text())) errors.push(m.text()); });
    await page.evaluate((u) => { location.href = u; }, `${t.base}/download_manager.html${hash}`);
    await sleep(2000);
    return page;
}
const click = (page, label, scope = 'body') => page.evaluate((label, scope) => {
    const b = [...document.querySelector(scope).querySelectorAll('button, a, [role="menuitem"]')].find(x => x.textContent.trim() === label || x.getAttribute('aria-label') === label);
    if (b && !b.disabled) b.click();
    return !!b && !b.disabled;
}, label, scope);
const rowNames = (page) => page.evaluate(() => [...document.querySelectorAll('.mdl-table tbody tr:not(.mdl-detail-row) .mdl-file')].map(x => x.textContent));
const headers = (page) => page.evaluate(() => [...document.querySelectorAll('.mdl-table thead th')].map(x => x.textContent.trim()).filter(Boolean));
const openMenu = (page, name) => page.evaluate((name) => {
    const tr = [...document.querySelectorAll('.mdl-table tbody tr')].find(r => r.innerText.includes(name));
    const r = tr.getBoundingClientRect();
    tr.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 40, clientY: r.top + 10 }));
}, name);

try {
    for (const [name, size] of [['bravo.bin', 3000], ['alpha.pdf', 2000], ['charlie.zip', 1000]]) await dl({ op: 'add', req: { url: `${F}/${name}?size=${size}` } });
    await until(async () => (await jobs()).filter(j => j.status === 'completed').length === 3);
    const page = await openManager();

    // Toolbar
    const tb = await page.evaluate(() => [...document.querySelectorAll('.mdl-toolbar button, .mdl-toolbar a')].map(b => b.getAttribute('aria-label') || b.textContent.trim()));
    check('Toolbar: Add download, Resume, Pause, Pause all, Remove, Clear list, queue, Download Queues, Settings, Videos & Audio, Find Website Files',
        ['Add download', 'Resume', 'Pause', 'Pause all', 'Remove', 'Clear list', 'Download Queues', 'Settings', 'Videos & Audio', 'Find Website Files'].every(x => tb.includes(x)) && tb.some(x => /queue/.test(x)), tb);
    check('Toolbar: Resume and Pause are disabled with nothing selected', await page.evaluate(() => ['Resume', 'Pause'].every(l => [...document.querySelectorAll('.mdl-toolbar button')].find(b => b.textContent.trim() === l).disabled)));

    // Sorting by a column header (saved in settings), both directions
    await page.evaluate(() => [...document.querySelectorAll('.mdl-sort')].find(b => b.textContent.trim().startsWith('Name')).click());
    await until(async () => (await snap()).settings.ui.sort.key === 'name');
    await sleep(800);
    const desc = await rowNames(page);
    check('Sort by Name (descending first)', desc.join() === 'charlie.zip,bravo.bin,alpha.pdf', desc);
    check('Sorted header has aria-sort', await page.evaluate(() => [...document.querySelectorAll('.mdl-table thead th')].find(x => x.textContent.trim().startsWith('Name')).getAttribute('aria-sort') === 'descending'));
    await page.evaluate(() => [...document.querySelectorAll('.mdl-sort')].find(b => b.textContent.trim().startsWith('Name')).click());
    await sleep(900);
    check('Sort by Name again: ascending', (await rowNames(page)).join() === 'alpha.pdf,bravo.bin,charlie.zip', await rowNames(page));

    // Column chooser: add Site and SHA-256, move Site left; saved across reloads
    await click(page, 'Choose columns');
    await sleep(300);
    check('Column chooser opens with every column', await page.evaluate(() => document.querySelectorAll('.mdl-columns .mdl-col-row').length) >= 20);
    await page.evaluate(() => [...document.querySelectorAll('.mdl-columns label')].find(x => x.textContent.trim() === 'Site').querySelector('input').click());
    await until(async () => (await snap()).settings.ui.columns.includes('site'));
    await page.evaluate(() => [...document.querySelectorAll('.mdl-columns label')].find(x => x.textContent.trim() === 'File check').querySelector('input').click());
    await until(async () => (await snap()).settings.ui.columns.includes('checksum'));
    await sleep(400);
    await click(page, 'Move Site left');
    await sleep(800);
    const cols = (await snap()).settings.ui.columns;
    check('Columns saved: Site moved one place left, SHA-256 added', cols.indexOf('site') === cols.length - 3 && cols[cols.length - 1] === 'checksum', cols);
    await page.keyboard.press('Escape');
    await page.evaluate(() => location.reload()).catch(() => {}); await sleep(2500); // (Firefox automation cannot reload extension pages itself)
    const hs = await headers(page);
    check('Columns kept after reload (table header)', hs.includes('Site') && hs.includes('File check') && hs.indexOf('Site') < hs.indexOf('Status'), hs);

    // Category tree
    await page.evaluate(() => [...document.querySelectorAll('.mdl-tree-item')].find(b => b.textContent.startsWith('Documents')).click());
    await sleep(600);
    check('Tree: a category shows only its files', (await rowNames(page)).join() === 'alpha.pdf', await rowNames(page));
    await page.evaluate(() => [...document.querySelectorAll('.mdl-tree-item')].find(b => b.textContent.startsWith('All downloads')).click());
    await sleep(600);
    await click(page, 'Hide categories and queues');
    await until(async () => (await snap()).settings.ui.tree === false);
    await sleep(600);
    check('Tree: collapses, and the choice is saved', await page.evaluate(() => !!document.querySelector('.mdl-tree-closed')));
    await click(page, 'Show categories and queues');
    await sleep(600);

    // Row menu and Properties of a finished file
    await openMenu(page, 'bravo.bin');
    await sleep(300);
    const menu = await page.evaluate(() => [...document.querySelectorAll('.mdl-menu [role="menuitem"]')].map(b => b.textContent.trim()));
    check('Row menu: Show in folder, Progress, Properties, Copy link, Remove', ['Show in folder', 'Progress…', 'Properties…', 'Copy link', 'Remove from list'].every(x => menu.includes(x)), menu);
    check('Row menu: keyboard focus starts on the first item', await page.evaluate(() => document.activeElement && document.activeElement.getAttribute('role') === 'menuitem'));
    await page.keyboard.press('Escape');
    check('Row menu: Escape closes it', await page.evaluate(() => !document.querySelector('.mdl-menu')));
    await openMenu(page, 'bravo.bin'); await sleep(200);
    await click(page, 'Properties…', '.mdl-menu');
    await sleep(500);
    const props = await page.evaluate(() => { const d = document.querySelector('dialog.mdl-dialog'); return d && { text: d.innerText, addrDisabled: d.querySelector('input[aria-label="Link"]').disabled, nameDisabled: d.querySelector('input[aria-label="File name"]').disabled }; });
    check('Properties: finished download keeps address and name (read-only), shows history', props && props.addrDisabled && props.nameDisabled && /History/.test(props.text) && /Completed/.test(props.text), props && props.text.slice(0, 300));
    await page.evaluate(() => { const i = document.querySelector('dialog input[aria-label="Note"]'); i.value = 'kept note'; });
    await click(page, 'Save', 'dialog');
    check('Properties: description saved', await until(async () => (await jobs()).find(j => j.filename === 'bravo.bin').description === 'kept note'));

    // Properties of a paused download with data: changing the address asks first, then starts over
    const slow = await dl({ op: 'add', req: { url: `${F}/slowv2.bin?size=3000000&rate=300000` } });
    await until(async () => (await jobs()).find(j => j.id === slow.job.id).received > 0);
    await dl({ op: 'control', id: slow.job.id, cmd: 'pause' });
    await until(async () => (await jobs()).find(j => j.id === slow.job.id).status === 'paused');
    await sleep(800);
    await openMenu(page, 'slowv2.bin'); await sleep(200);
    await click(page, 'Properties…', '.mdl-menu'); await sleep(500);
    await page.evaluate((u) => { const i = document.querySelector('dialog input[aria-label="Link"]'); i.value = u; }, `${F}/slowv2b.bin?size=4000`);
    await click(page, 'Save', 'dialog'); await sleep(600);
    check('Properties: address change on a download with data asks to start over', await page.evaluate(() => /has data already/.test(document.querySelector('dialog').innerText) && [...document.querySelectorAll('dialog button')].some(b => b.textContent.trim() === 'Start over with these changes')));
    await click(page, 'Start over with these changes', 'dialog'); await sleep(200);
    await click(page, 'Click again: Start over with these changes', 'dialog');
    const redone = await until(async () => { const j = (await jobs()).find(x => x.id === slow.job.id); return j.status === 'completed' && j; }, 20000);
    check('Properties: new address used from the start, history records it', redone && /slowv2b\.bin/.test(redone.url) && redone.size === 4000 && (redone.history || []).some(x => /Changed url/.test(x.what)), redone && { url: redone.url, size: redone.size, history: redone.history });

    // Progress dialog (browser backend: one connection, no parts)
    const slow2 = await dl({ op: 'add', req: { url: `${F}/slowv3.bin?size=2000000&rate=250000` } });
    await until(async () => (await jobs()).find(j => j.id === slow2.job.id).received > 0);
    await sleep(800);
    await openMenu(page, 'slowv3.bin'); await sleep(200);
    await click(page, 'Progress…', '.mdl-menu'); await sleep(1500);
    const pr1 = await page.evaluate(() => document.querySelector('dialog').innerText);
    await sleep(1500);
    const pr2 = await page.evaluate(() => document.querySelector('dialog').innerText);
    check('Progress: live numbers update while open (downloaded, speed); no engine details for a browser download', /Downloaded/.test(pr1) && /Speed/.test(pr1) && !/Connections|Parts/.test(pr1) && pr1 !== pr2, [pr1.slice(0, 160), pr2.slice(0, 160)]);
    await click(page, 'Close', 'dialog .mdl-dialog-foot');
    await until(async () => (await jobs()).find(j => j.id === slow2.job.id).status === 'completed', 20000);
    await sleep(600);

    // Toolbar bulk: select two finished rows, Remove (two-step) takes them from the list
    await page.evaluate(() => { for (const n of ['alpha.pdf', 'charlie.zip']) [...document.querySelectorAll('.mdl-table tbody tr')].find(r => r.innerText.includes(n)).querySelector('input[type=checkbox]').click(); });
    await sleep(300);
    await click(page, 'Remove', '.mdl-toolbar'); await sleep(200);
    await click(page, 'Click again: Remove', '.mdl-toolbar');
    check('Toolbar Remove removes the selected records', await until(async () => { const js = await jobs(); return !js.some(j => /alpha\.pdf|charlie\.zip/.test(j.filename)); }));

    // File Information for a typed address: real size and resume facts, ZIP preview, new category, Download later
    await click(page, 'Add download', '.mdl-toolbar'); await sleep(500);
    await page.type('#dmAddText', 'https://files.test:8766/pack/archive.zip');
    await sleep(200);
    await click(page, 'More options…'); await sleep(1500);
    const info = await page.evaluate(() => document.querySelector('dialog') && document.querySelector('dialog').innerText);
    check('File Information: size, type and resume support from the server', info && /29\d(\.\d)? KB/.test(info) && /application\/zip/.test(info) && /Can continue where it stopped/.test(info), info && info.slice(0, 300));
    await click(page, 'See what is inside', 'dialog');
    await until(() => page.evaluate(() => document.querySelectorAll('dialog .mdl-zip li').length === 3), 8000);
    const zipList = await page.evaluate(() => [...document.querySelectorAll('dialog .mdl-zip li')].map(l => l.textContent));
    const read = zipRanges.reduce((a, [s, e]) => a + e - s + 1, 0);
    check('ZIP preview: entries listed from the directory only (range requests, far less than the file)', zipList.some(x => /docs\/readme\.txt/.test(x)) && zipList.some(x => /data\/big\.bin/.test(x)) && read > 0 && read < ZIP.length / 2, { zipList, read, size: ZIP.length });
    await page.evaluate(() => { const s = document.querySelector('dialog select[aria-label="Category"]'); s.value = '__new'; s.dispatchEvent(new Event('change')); document.querySelector('dialog input[aria-label="New category name"]').value = 'Packs'; });
    await click(page, 'Download later', 'dialog');
    const later = await until(async () => (await jobs()).find(j => j.filename === 'archive.zip'));
    const cats = (await snap()).categories;
    check('File Information: Download later adds it paused in the new category', later && later.status === 'paused' && cats.find(c => c.id === later.category)?.name === 'Packs', later && { status: later.status, category: later.category });

    // Options: section navigation; keys, content types, largest size and File Information switches are saved and validated
    await page.evaluate(() => { location.hash = 'settings'; }); await sleep(1200);
    const nav = await page.evaluate(() => [...document.querySelectorAll('.mdl-optnav button')].map(b => b.textContent));
    check('Options: section navigation', ['Downloading', 'On web pages', 'Notifications', 'Permissions', 'Your list', 'Advanced settings', 'What works now', 'Limits', 'Download engine'].every(s => nav.includes(s)), nav);
    await click(page, 'Automatic and shortcuts'); await sleep(300);
    check('Options: a section button opens Advanced settings', await page.evaluate(() => document.getElementById('opt-advanced').open));
    await page.evaluate(() => [...document.querySelectorAll('.shd-row')].find(r => r.innerText.startsWith('Show details for downloads from web pages')).querySelector('input').click());
    // Capture is on by default and sits under "On web pages": switch it off and on again from the page.
    const capture = () => page.evaluate(() => { const i = [...document.querySelectorAll('#opt-capture .shd-row')].find(r => r.innerText.startsWith('Automatically capture browser downloads'))?.querySelector('input'); if (!i) return null; const was = i.checked; i.click(); return was; });
    const wasOn = await capture();
    const off = await until(async () => (await snap()).settings.intercept.enabled === false);
    await sleep(500);
    await capture();
    const on = await until(async () => (await snap()).settings.intercept.enabled === true);
    check('Options: "Automatically capture browser downloads" is on by default under On web pages, and switches off and on', wasOn === true && !!off && !!on, { wasOn, off, on });
    await sleep(1000);
    await page.evaluate(() => { const ta = document.querySelector('textarea[aria-label="Captured content types"]'); ta.value = 'application/zip\nnot a type\nvideo/'; ta.nextElementSibling.click(); });
    await sleep(500);
    await page.evaluate(() => { const i = document.querySelector('input[aria-label="Largest file in KB"]'); i.value = '2048'; i.dispatchEvent(new Event('change')); });
    await sleep(500);
    await page.evaluate(() => { const s = document.querySelector('select[aria-label="Bypass keys"]'); s.value = 'ctrl+alt'; s.dispatchEvent(new Event('change')); });
    const st = await until(async () => { const s = (await snap()).settings; return s.intercept.maxSizeKB === 2048 && s.keys.bypass === 'ctrl+alt' && s.intercept.mimes.length && s; });
    check('Options: content types validated, size and bypass keys saved', st && st.intercept.mimes.join() === 'application/zip,video/' && st.askInfo.capture === true, st && { mimes: st.intercept.mimes, keys: st.keys, ask: st.askInfo });
    const same = await dl({ op: 'setSettings', patch: { keys: { force: 'ctrl+alt', bypass: 'ctrl+alt' } } });
    check('Options: the same keys cannot do both (bypass cleared)', same.settings.keys.force === 'ctrl+alt' && same.settings.keys.bypass === '', same.settings.keys);
    await dl({ op: 'setSettings', patch: { keys: { force: 'shift+alt', bypass: 'alt' }, intercept: { enabled: false } } });
    await sleep(800);
    check('Options: engine sections hidden while the engine is not connected (no dead controls)', !/\bProxy\b|Smallest part|Microsoft Defender/.test(await page.evaluate(() => document.getElementById('dmMain').innerText)));

    // Capture rules at work: by content type (no extension list), largest size, custom bypass and force keys
    await dl({ op: 'setSettings', patch: { askInfo: { capture: false }, modifiers: true, keys: { force: 'ctrl+shift', bypass: 'ctrl+alt' }, intercept: { enabled: true, exts: [], mimes: ['application/x-mq'], maxSizeKB: 4, minSizeKB: 0 } } });
    await sleep(800);
    const cp = await t.browser.newPage();
    await cp.goto('https://site.test:8766/capture.html').catch(() => {});
    await sleep(1500);
    const capturedAs = async (name, ms = 6000) => until(async () => (await jobs()).find(j => j.filename === name), ms);
    await cp.click('#m1');
    const m1 = await capturedAs('m1.bin');
    check('Capture by content type: application/x-mq download adopted (no extension rule)', m1 && m1.source === 'intercept', m1 && m1.source);
    await cp.click('#m2'); await cp.click('#m3');
    await sleep(3000);
    const js2 = await jobs();
    check('Capture rules: larger than the largest size, and other content types, are left to the browser', !js2.some(j => /^m[23]\.bin$/.test(j.filename)), js2.map(j => j.filename));
    await cp.keyboard.down('Control'); await cp.keyboard.down('Alt'); await cp.click('#m4'); await cp.keyboard.up('Alt'); await cp.keyboard.up('Control');
    await sleep(3000);
    check('Custom bypass keys (Ctrl+Alt): that download is left to the browser', !(await jobs()).some(j => j.filename === 'm4.bin'));
    await cp.keyboard.down('Control'); await cp.keyboard.down('Shift'); await cp.click('#k1'); await cp.keyboard.up('Shift'); await cp.keyboard.up('Control');
    const k1 = await capturedAs('k1.bin');
    check('Custom force keys (Ctrl+Shift): the link is downloaded with Marquis', k1 && k1.source === 'modifier', k1 && k1.source);
    await cp.keyboard.down('Shift'); await cp.keyboard.down('Alt'); await cp.click('#k2'); await cp.keyboard.up('Alt'); await cp.keyboard.up('Shift');
    await sleep(2500);
    check('Old keys (Shift+Alt) no longer force it once changed', !(await jobs()).some(j => j.filename === 'k2.bin' && j.source === 'modifier'));
    await cp.close();
    await dl({ op: 'setSettings', patch: { askInfo: { capture: true }, modifiers: false, keys: { force: 'shift+alt', bypass: 'alt' }, intercept: { enabled: false, mimes: [], maxSizeKB: 0 } } });

    // Captured link with "File Information for links" on: the manager opens the dialog, nothing starts
    const site = await t.browser.newPage();
    await site.goto('https://site.test:8766/page.html').catch(() => {});
    await sleep(800);
    const tabId = await t.call(async () => (await chrome.tabs.query({})).find(x => /page\.html/.test(x.url || '')).id);
    const before = (await jobs()).length;
    await dl({ op: 'menu', tabId, info: { menuItemId: 'mqdl-link', linkUrl: `${F}/cap.bin?size=900`, pageUrl: 'https://site.test:8766/page.html' } });
    let asked = null;
    await until(async () => { for (const p of await t.browser.pages()) if (await p.evaluate(() => /download_manager/.test(location.href) && !!document.querySelector('dialog[open]') && /cap\.bin/.test(document.querySelector('dialog').innerText)).catch(() => false)) asked = p; return asked; }, 10000);
    check('Captured link opens File Information first, nothing added yet', !!asked && (await jobs()).length === before);
    if (asked) {
        await click(asked, 'Start download', 'dialog');
        check('Start download from File Information adds it (source: context menu)', await until(async () => (await jobs()).some(j => j.filename === 'cap.bin' && j.source === 'context' && j.status === 'completed')));
    }
    await dl({ op: 'setSettings', patch: { askInfo: { capture: false } } });

    // Queues: Start all / Stop all, a one-time dated schedule, then-start-next
    await page.evaluate(() => { location.hash = 'queues'; }); await sleep(1200);
    await click(page, 'Stop all');
    check('Queues: Stop all stops every queue', await until(async () => (await snap()).queues.every(q => !q.running)));
    await click(page, 'Start all');
    check('Queues: Start all starts every queue', await until(async () => (await snap()).queues.every(q => q.running)));
    const tomorrow = new Date(Date.now() + 864e5); const ymd = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`;
    await dl({ op: 'saveQueue', queue: { id: 'scheduled', schedule: { enabled: true, mode: 'once', date: ymd, start: '03:30', stop: '' } } });
    await sleep(900);
    const qtext = await page.evaluate(() => document.getElementById('dmMain').innerText);
    const qs = (await snap()).queues.find(q => q.id === 'scheduled');
    const alarms = await t.call(async () => (await chrome.alarms.getAll()).map(a => ({ name: a.name, at: a.scheduledTime })));
    const want = new Date(`${ymd}T03:30:00`).getTime();
    check('Queues: once on a date is saved and an alarm is set for that moment', qs.schedule.mode === 'once' && qs.schedule.date === ymd && alarms.some(x => Math.abs(x.at - want) < 60000) && /Once, on a date/.test(qtext), { schedule: qs.schedule, alarms, want });
    await page.evaluate(() => { const s = document.querySelector('select[aria-label="Then"]'); s.value = [...s.options].find(o => /Start Scheduled/.test(o.text)).value; s.dispatchEvent(new Event('change')); });
    check('Queues: "then start another queue" is saved', await until(async () => (await snap()).queues.some(q => q.onDone && q.onDone.next === 'scheduled')));
    await dl({ op: 'saveQueue', queue: { id: 'scheduled', running: false } });
    const owner = (await snap()).queues.find(q => q.onDone && q.onDone.next === 'scheduled');
    await dl({ op: 'add', req: { url: `${F}/chain.bin?size=1500`, queueId: owner.id } });
    check('Queues: when it empties, the next queue starts', await until(async () => (await snap()).queues.find(q => q.id === 'scheduled').running === true, 15000));

    // Download quota for browser downloads: pauses, starts nothing new, refuses Resume with the reason, continues when lifted
    await dl({ op: 'setSettings', patch: { quotas: [{ mb: 1, seconds: 3600 }] } });
    const qa = await dl({ op: 'add', req: { url: `${F}/quota1.bin?size=3000000&rate=700000` } });
    const heldJob = await until(async () => { const j = (await jobs()).find(x => x.id === qa.job.id); return j.status === 'paused' && j.pausedBy === 'quota' && j; }, 15000);
    const qb = await dl({ op: 'add', req: { url: `${F}/quota2.bin?size=1000` } });
    await sleep(1500);
    const waits = (await jobs()).find(x => x.id === qb.job.id).status;
    const no = await dl({ op: 'control', id: qa.job.id, cmd: 'resume' });
    check('Quota (browser downloads): running one pauses, a new one waits, Resume explains why', heldJob && heldJob.received < 3000000 && waits === 'queued' && !no.ok && /download limit/.test(no.error), { held: heldJob && heldJob.received, waits, no });
    await dl({ op: 'setSettings', patch: { quotas: [] } });
    check('Quota lifted: both continue and complete', await until(async () => (await jobs()).filter(j => [qa.job.id, qb.job.id].includes(j.id) && j.status === 'completed').length === 2, 20000), (await jobs()).filter(j => /quota\d/.test(j.filename)).map(j => [j.filename, j.status, j.pausedBy]));

    // Import a list of addresses (goes to the Add form; nothing starts by itself)
    await page.evaluate(() => { location.hash = 'settings'; }); await sleep(1000);
    // The file dialog is answered in the page: Firefox automation cannot pick files for extension pages.
    await page.evaluate((text) => {
        const real = HTMLInputElement.prototype.click;
        HTMLInputElement.prototype.click = function () {
            if (this.type !== 'file') return real.call(this);
            const d = new DataTransfer(); d.items.add(new File([text], 'list.txt', { type: 'text/plain' }));
            this.files = d.files; this.dispatchEvent(new Event('change'));
        };
    }, `# my list\n${F}/i1.bin?size=10\nnot a url\n${F}/i2.bin?size=10\n`);
    await click(page, 'Add links from a file…');
    await sleep(1500);
    const added = await page.evaluate(() => document.getElementById('dmAddText')?.value || '');
    check('Import: addresses from a text file land in the Add form', /i1\.bin/.test(added) && /i2\.bin/.test(added) && !/not a url/.test(added), added);

    check('No script errors on the pages', errors.length === 0, errors);
} catch (e) {
    check('harness', false, String(e && e.stack || e));
}
await t.finish('downloads_v2');
process.exit();
