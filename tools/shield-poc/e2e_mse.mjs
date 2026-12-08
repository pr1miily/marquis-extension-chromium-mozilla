// Stream capture from a page's player (Videos & Audio > Capture stream, and Blob videos), through the real UI:
// a small Media Source player plays the recorded clips in fixtures/mse (make_mse_fixtures.mjs) in several ways, and
// the saved file must be one ordinary file that the browser opens, shows and plays to its end.
//   node e2e_mse.mjs chrome|brave|firefox   (after `node tools/build.js`)
// Synthetic clips prove the mechanism, not support for any particular website.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { start, sleep } from './harness.mjs';
import { playerRoute, FIXTURES as FX } from './mse_player.mjs';

const which = process.argv[2] || 'chrome';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(HERE, 'profiles', `mse-${which}`);
const MediaMux = createRequire(import.meta.url)('../../scripts/media_mux.js');
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });

const route = (u, req, res) => {
    if (playerRoute(u, req, res) !== false) return;
    if (u.pathname === '/saved') { const f = path.join(DIR, path.basename(u.searchParams.get('f'))); res.setHeader('content-type', f.endsWith('.webm') ? 'video/webm' : 'video/mp4'); res.end(fs.readFileSync(f)); return; }
    if (u.pathname === '/view.html') { res.setHeader('content-type', 'text/html'); res.end('<!doctype html><video id="v" muted></video>'); return; }
    return false;
};
const t = await start(which, route, { grant: ['downloads'], downloadDir: DIR });
const { check } = t;
const dl = (msg) => t.call((m) => chrome.runtime.sendMessage({ action: 'dl', ...m }), msg);
const until = async (fn, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(300); } return null; };
const tabOf = (mode) => t.call(async (m) => (await chrome.tabs.query({})).find(x => (x.url || '').includes(`player.html?mode=${m}`))?.id, mode);
// Puts a tab in front. Firefox (BiDi) cannot activate an extension page from outside, so the page does it itself.
const front = (p) => (which === 'firefox' ? p.evaluate(async () => chrome.tabs.update((await chrome.tabs.getCurrent()).id, { active: true })) : p.bringToFront());
const dialogText = (m) => m.evaluate(() => document.querySelector('dialog')?.innerText || '').catch(() => '');
const clickText = (m, sel, text) => m.evaluate(([s, x]) => { const b = [...document.querySelectorAll(s)].find(e => e.textContent.trim().startsWith(x)); if (!b || b.disabled) return false; b.click(); return true; }, [sel, text]);
// Opens the saved file in an ordinary page: it must report its length and picture, decode a frame and reach its end.
// The file is read into a Blob first so the page can seek in it (the test server does not answer Range requests).
// want: [min, max] length in seconds.
async function plays(file, expectVideo, want = [5, 7]) {
    const p = await t.browser.newPage();
    await p.goto('https://site.test:8766/view.html').catch(() => {});
    const r = await p.evaluate(async (f) => {
        const v = document.getElementById('v');
        v.src = URL.createObjectURL(await (await fetch(`/saved?f=${encodeURIComponent(f)}`)).blob());
        await new Promise((ok, bad) => { v.onloadedmetadata = ok; v.onerror = () => bad(new Error(v.error && v.error.message)); setTimeout(() => bad(new Error('timeout')), 10000); });
        const out = { duration: v.duration, width: v.videoWidth, height: v.videoHeight };
        await new Promise((ok) => { v.onseeked = ok; v.currentTime = 2; setTimeout(ok, 5000); });
        const c = Object.assign(document.createElement('canvas'), { width: 32, height: 18 }), g = c.getContext('2d');
        g.drawImage(v, 0, 0, 32, 18);
        const px = g.getImageData(0, 0, 32, 18).data;
        out.lit = px.some((x, i) => i % 4 !== 3 && x > 40); // a decoded picture, not a black or empty frame
        await new Promise((ok) => { v.onseeked = ok; v.currentTime = Math.max(0, v.duration - 0.3); setTimeout(ok, 5000); });
        out.end = v.currentTime;
        out.error = v.error ? v.error.message : null;
        return out;
    }, file).catch(e => ({ error: String(e.message || e) }));
    await p.close();
    r.ok = !r.error && r.duration > want[0] && r.duration < want[1] && r.end > r.duration - 1 && (!expectVideo || (r.width === 320 && r.lit));
    return r;
}
const restored = async (page) => page.evaluate(() => !window[Symbol.for('marquis-mse-capture')] && /native code/.test(MediaSource.prototype.addSourceBuffer.toString()) && /native code/.test(SourceBuffer.prototype.appendBuffer.toString())).catch(() => null);

async function capture(mode, { expectSave = true, expectFail = null } = {}) {
    const page = await t.browser.newPage();
    await page.goto(`https://site.test:8766/player.html?mode=${mode}`).catch(() => {});
    await until(() => page.evaluate(() => window.ready));
    const tabId = await tabOf(mode);
    const mgr = await t.open(`${t.base}/blocked.html`); // web-accessible: Firefox enters extension pages only from here
    await mgr.evaluate((u) => { location.href = u; }, `${t.base}/download_manager.html#media=${tabId}`);
    const row = await until(async () => { const s = await mgr.evaluate(() => document.getElementById('dmMain').innerText); return /Capture stream|Can be saved/.test(s) && s; }, 15000);
    if (mode.startsWith('blob')) return { page, mgr, row };
    check(`${mode}: listed as MediaSource, can be captured`, row && /MediaSource/.test(row) && /Stream, can be captured/.test(row), row && row.slice(0, 400));
    await clickText(mgr, '#dmMain button', 'Capture stream');
    await sleep(1500);
    await clickText(mgr, 'dialog button', 'Show the tab'); // as the dialog asks: Chrome holds back video loading in a hidden tab
    const ready = await until(async () => { const s = await dialogText(mgr); return (/Everything is here|Failed/.test(s)) && s; }, expectFail ? 30000 : 25000);
    if (expectFail) { check(`${mode}: capture stops with the reason`, ready && expectFail.test(ready), ready || await dialogText(mgr)); await front(mgr); await clickText(mgr, 'dialog button', 'Stop and close'); await sleep(800); check(`${mode}: page put back after the capture ends`, await until(() => restored(page), 6000), null); return { page, mgr }; }
    if (!expectSave) {
        const s = await until(async () => { const x = await dialogText(mgr); return /collected/.test(x) && x; }, 15000);
        const disabled = await mgr.evaluate(() => [...document.querySelectorAll('dialog button')].find(b => b.textContent.trim() === 'Save video')?.disabled);
        check(`${mode}: incomplete capture: Save video stays off, the page says what is missing`, s && !/Everything is here/.test(s) && /Missing 0:0\d to 0:0\d\. Let it play to the end without skipping/.test(s) && disabled === true, s);
        await front(mgr); await clickText(mgr, 'dialog button', 'Stop and close');
        await sleep(800);
        check(`${mode}: closing the capture puts the page back (player methods restored, hook gone)`, await until(() => restored(page), 6000));
        return { page, mgr };
    }
    check(`${mode}: everything collected, steps shown`, ready && /Collecting segments/.test(ready) && /Combining audio and video/.test(ready) && /Validating output/.test(ready), ready || await dialogText(mgr));
    await front(mgr); // back to My Downloads to save, as a user would
    await clickText(mgr, 'dialog button', 'Save video');
    const done = await until(async () => { const s = await dialogText(mgr); return /Saved .* It opened and played to its end|Failed/.test(s) && s; }, 30000);
    check(`${mode}: saved only after the browser played the built file to its end`, done && /It opened and played to its end/.test(done), done);
    const job = await until(async () => (await dl({ op: 'snapshot' })).jobs.find(j => j.stream && j.stream.kind === 'mse' && j.status === 'completed' && j.filename.startsWith(`Clip ${mode}`)), 15000);
    const file = job && path.join(DIR, job.filename);
    const bytes = file && fs.existsSync(file) ? new Uint8Array(fs.readFileSync(file)) : null;
    const head = bytes && MediaMux.check(bytes.subarray(0, Math.min(bytes.length, 4 << 20)), bytes.length);
    check(`${mode}: one job in My Downloads, method shown, the file is on disk at the listed size`, job && bytes && bytes.length === job.size && job.source === 'media'
        && (await dl({ op: 'snapshot' })).jobs.filter(j => j.filename === job.filename).length === 1, job && { filename: job.filename, size: job.size, onDisk: bytes && bytes.length });
    check(`${mode}: the saved file reads back as one ${mode === 'webm' ? 'WebM' : 'plain MP4'} with picture and sound`, head && head.ok && head.tracks.length === 2 && (mode === 'webm' ? head.kind === 'webm' : head.kind === 'mp4'), head);
    const pl = bytes && await plays(job.filename, true);
    check(`${mode}: the saved file plays in a normal page: about 6 s, 320x180, a decoded frame, reaches its end`, pl && pl.ok, pl);
    check(`${mode}: page put back after saving (player methods restored, hook gone)`, await until(() => restored(page), 6000));
    check(`${mode}: the capture script is not left registered`, !(await t.call(async () => (await chrome.scripting.getRegisteredContentScripts()).some(s => s.id === 'marquis-mse-capture'))));
    await page.close(); await mgr.close();
    return { job };
}

const only = process.env.ONLY ? process.env.ONLY.split(',') : null, want = (m) => !only || only.includes(m);
try {
    if (want('muxed')) await capture('muxed');
    if (want('separate')) await capture('separate');
    if (want('webm')) await capture('webm');
    if (want('holey')) await capture('holey', { expectSave: false });
    if (want('enc')) await capture('enc', { expectFail: /encrypted|protected/i });
    // Blob videos: saved from the page's memory, checked, listed. A file made of fragments (it does not state its length,
    // so browsers guess it) is joined into a standard file; a standard file is saved byte for byte.
    for (const mode of ['blob', 'blobplain'].filter(want)) {
        const { page: bpage, mgr: bm, row } = await capture(mode);
        check(`${mode}: listed as Blob, can be saved`, row && /Blob/.test(row) && /Can be saved/.test(row), row && row.slice(0, 300));
        await clickText(bm, '#dmMain button', 'Download');
        const bj = await until(async () => (await dl({ op: 'snapshot' })).jobs.find(j => j.stream && j.stream.kind === 'blob' && j.status === 'completed' && j.filename.startsWith(`Clip ${mode}.`)), 20000);
        const bf = bj && path.join(DIR, bj.filename), bb = bf && fs.existsSync(bf) ? fs.readFileSync(bf) : null;
        const once = bj && (await dl({ op: 'snapshot' })).jobs.filter(j => j.filename === bj.filename).length === 1;
        const detail = bj ? { filename: bj.filename, size: bj.size, notes: bj.notes } : await bm.evaluate(() => document.getElementById('dmMain').innerText.slice(-400)).catch(e => String(e));
        if (mode === 'blob') {
            const k = bb && MediaMux.check(new Uint8Array(bb), bb.length);
            check('blob: a fragmented file is joined into one standard MP4 that states its length, listed once', once && k && k.ok && k.kind === 'mp4' && k.tracks.length === 2
                && Math.abs(k.duration - 5.995) < 0.1 && /joined into a standard file/.test(bj.notes), { ...detail, check: k });
        } else check('blobplain: a standard file is saved byte for byte, listed once', once && bb && Buffer.compare(bb, fs.readFileSync(path.join(FX, 'plain.mp4'))) === 0, detail);
        const bp = bb && await plays(bj.filename, true);
        check(`${mode}: the saved file plays in a normal page: about 6 s, 320x180, a decoded frame, reaches its end`, bp && bp.ok, bp);
        if (mode === 'blob') {
            const r = await dl({ op: 'control', id: bj && bj.id, cmd: 'retry' });
            check('A file made from a page\'s player is not "retried" from the page address', r && r.ok === false && /Capture this video again/.test(r.error), r);
        }
        await bpage.close(); await bm.close();
    }
    // The video's tab closed in the middle of a capture: it stops with the reason; closing the dialog removes the script
    if (want('interrupt')) {
        const p3 = await t.browser.newPage();
        await p3.goto('https://site.test:8766/player.html?mode=separate').catch(() => {});
        await until(() => p3.evaluate(() => window.ready));
        const m3 = await t.open(`${t.base}/blocked.html`);
        await m3.evaluate((u) => { location.href = u; }, `${t.base}/download_manager.html#media=${await tabOf('separate')}`);
        await until(async () => /Capture stream/.test(await m3.evaluate(() => document.getElementById('dmMain').innerText)), 15000);
        await clickText(m3, '#dmMain button', 'Capture stream');
        await sleep(1500);
        await clickText(m3, 'dialog button', 'Show the tab');
        await until(async () => /collected/.test(await dialogText(m3)), 20000);
        await p3.close();
        const why = await until(async () => { const x = await dialogText(m3); return /Failed/.test(x) && x; }, 15000);
        check('Video tab closed during a capture: it stops and says why', why && /tab was closed/.test(why), why || await dialogText(m3));
        await front(m3); await clickText(m3, 'dialog button', 'Stop and close');
        check('... and closing the dialog removes the capture script', await until(async () => !(await t.call(async () => (await chrome.scripting.getRegisteredContentScripts()).some(x => x.id === 'marquis-mse-capture'))), 6000));
        await m3.close();
    }
    if (want('close')) { // My Downloads closed in the middle of a capture: the background removes the capture script
        const p2 = await t.browser.newPage();
        await p2.goto('https://site.test:8766/player.html?mode=muxed').catch(() => {});
        await until(() => p2.evaluate(() => window.ready));
        const m2 = await t.open(`${t.base}/blocked.html`);
        await m2.evaluate((u) => { location.href = u; }, `${t.base}/download_manager.html#media=${await tabOf('muxed')}`);
        await until(async () => /Capture stream/.test(await m2.evaluate(() => document.getElementById('dmMain').innerText)), 15000);
        await clickText(m2, '#dmMain button', 'Capture stream');
        const registered = () => t.call(async () => (await chrome.scripting.getRegisteredContentScripts()).some(s => s.id === 'marquis-mse-capture'));
        const was = await until(registered, 8000);
        await m2.close();
        check('My Downloads closed during a capture: the capture script is removed', was && await until(async () => !(await registered()), 8000));
    }
} catch (e) {
    if (e) check('harness', false, String(e && e.stack || e));
}
await t.finish('mse');
process.exit();
