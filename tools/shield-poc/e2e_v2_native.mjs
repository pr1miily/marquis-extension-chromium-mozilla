// Download Manager 2.0 with the native engine, in a real browser: engine Options shown only when connected, per-server
// connection cap, segment graph in Progress, an HLS stream (quality + separate audio) through the extension, rolling
// quota hold and release, queue speed limit, and editing a paused engine download (starts over, not "cancelled").
// node e2e_v2_native.mjs chrome|brave|firefox
// Needs the engine built:  dotnet build native/engine -c Release -o dist/native/engine
// Registers the host for the test extension under HKCU and removes every registration at the end (engine "uninstall").
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { start, sleep } from './harness.mjs';
import { fileRoute, expected, stats } from './dl_fixtures.mjs';

const which = process.argv[2] || 'chrome';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DLL = path.resolve(HERE, '../../dist/native/engine/MarquisDownloadEngine.dll');
const ROOT = path.join(HERE, 'profiles', `native2-root-${which}`);
const DIR = path.join(HERE, 'profiles', `native2-browser-${which}`);
for (const d of [ROOT, DIR]) { fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true }); }
const MB = 1024 * 1024;
const engineCli = (...args) => execFileSync('dotnet', [DLL, ...args], { encoding: 'utf8' });
// The engine resolves names itself: everything it fetches is on 127.0.0.1.
const H = 'http://127.0.0.1:8765';
const M3U = {
    '/media/vod.m3u8': ['#EXTM3U', '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="en",DEFAULT=YES,URI="a_en.m3u8"',
        '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,AUDIO="aud"', 'v_low.m3u8', '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720,AUDIO="aud"', 'v_high.m3u8', ''].join('\n'),
    ...Object.fromEntries(['v_low', 'v_high', 'a_en'].map(n => [`/media/${n}.m3u8`,
        ['#EXTM3U', '#EXT-X-TARGETDURATION:4', ...[0, 1, 2, 3].flatMap(i => ['#EXTINF:4,', `/files/${n}${i}.ts?size=${n === 'a_en' ? 3000 : 20000}&etag=s`]), '#EXT-X-ENDLIST', ''].join('\n')])),
};
const PAGE = '<!doctype html><title>Stream page</title><video></video><script>fetch("/media/vod.m3u8")</script>';
// DASH (static, SegmentTemplate $Number$): init + 2 parts per representation.
const MPD = '<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT8S"><Period>'
    + '<AdaptationSet mimeType="video/mp4"><SegmentTemplate initialization="/files/$RepresentationID$-init.mp4?size=500&amp;etag=d" media="/files/$RepresentationID$-$Number$.m4s?size=4000&amp;etag=d" startNumber="1" duration="4" timescale="1"/>'
    + '<Representation id="v360" bandwidth="700000" width="640" height="360"/><Representation id="v720" bandwidth="2400000" width="1280" height="720"/></AdaptationSet>'
    + '<AdaptationSet mimeType="audio/mp4" lang="en"><SegmentTemplate initialization="/files/$RepresentationID$-init.mp4?size=300&amp;etag=d" media="/files/$RepresentationID$-$Number$.m4s?size=900&amp;etag=d" startNumber="1" duration="4" timescale="1"/>'
    + '<Representation id="aen" bandwidth="128000"/></AdaptationSet></Period></MPD>';
const BASIC = `Basic ${Buffer.from('ann:s3cret').toString('base64')}`;
const t = await start(which, (u, req, res) => {
    if (M3U[u.pathname]) { res.setHeader('content-type', 'application/vnd.apple.mpegurl'); res.end(M3U[u.pathname]); return; }
    if (u.pathname === '/media/vod.mpd') { res.setHeader('content-type', 'application/dash+xml'); res.end(MPD); return; }
    if (u.pathname === '/files/keyed.bin' && req.headers['x-api-key'] !== 'k3y-value') { res.statusCode = 403; res.end('no key'); return; }
    if (u.pathname.startsWith('/files/members-basic') && req.headers.authorization !== BASIC) { res.writeHead(401, { 'www-authenticate': 'Basic realm="files"' }); res.end('sign in'); return; }
    if (u.pathname === '/take.html') { res.setHeader('content-type', 'text/html'); res.setHeader('set-cookie', 'sid=1; Path=/'); res.end(`<a id="a" download href="/files/take.bin?size=${8 * MB}&rate=${MB}">a</a> <a id="b" download href="/files/signed.bin?size=${3 * MB}&rate=${MB}">b</a> <a id="c" download href="/files/small.bin?size=2000">c</a> <a id="d" download href="/files/busy.bin?size=${2 * MB}&rate=${MB}">d</a>`); return; }
    if (u.pathname === '/files/signed.bin' && !/sid=1/.test(req.headers.cookie || '')) { res.statusCode = 403; res.end('sign in'); return; }
    if (u.pathname === '/files/busy.bin' && !/sid=1/.test(req.headers.cookie || '')) { res.statusCode = 503; res.end('busy'); return; } // refuses the engine only
    if (u.pathname === '/smedia.html') { res.setHeader('content-type', 'text/html'); res.end(PAGE); return; }
    return fileRoute(u, req, res);
}, { grant: ['downloads', 'nativeMessaging'], downloadDir: DIR });
const { check } = t;
const F = `${H}/files`;
const dl = (msg) => t.call((m) => chrome.runtime.sendMessage({ action: 'dl', ...m }), msg);
const snap = () => dl({ op: 'snapshot' });
const job = async (id) => (await snap()).jobs.find(j => j.id === id);
const until = async (fn, ms = 30000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(300); } return v; };
const errors = [];
async function openManager(hash) {
    const page = await t.browser.newPage();
    await page.setViewport({ width: 1400, height: 950 });
    await page.goto('http://hop.test:8765/').catch(() => {});
    await page.evaluate((u) => { location.href = u; }, `${t.base}/blocked.html`);
    await sleep(1500);
    page.on('pageerror', e => errors.push(String(e.message || e)));
    await page.evaluate((u) => { location.href = u; }, `${t.base}/download_manager.html${hash}`);
    await sleep(2000);
    return page;
}

try {
    const id = t.base.split('//')[1];
    check('Engine install registers the host', /"ok":true/.test(engineCli('install', ...(which === 'firefox' ? ['--firefox'] : ['--chrome-id', id]), '--root', ROOT)));
    let r = await dl({ op: 'native', cmd: 'connect' });
    const caps = r.native && r.native.capabilities || {};
    check('Engine reports what it supports (proxy, Basic/Digest, quotas, segment lists, Defender, FFmpeg)', r.ok && caps.proxy && caps.auth === 'basic,digest' && caps.quotas && caps.segmentLists && 'defender' in caps && 'ffmpeg' in caps, caps);
    await dl({ op: 'setSettings', patch: { backend: 'native', native: { profile: 'max', maxPerServer: 16 } } });

    // Options: engine sections appear only now, and a per-server cap set there reaches the engine
    const page = await openManager('#settings');
    const nav = await page.evaluate(() => [...document.querySelectorAll('.mdl-optnav button')].map(b => b.textContent));
    check('Options: engine sections shown while connected', ['Connections', 'Servers', 'Proxy', 'Limits', 'Safety and media'].every(s => nav.includes(s)), nav);
    await page.evaluate(() => {
        const set = (sel, v) => { const i = document.querySelector(sel); i.value = v; };
        set('input[aria-label="Server host name"]', '127.0.0.1'); set('input[aria-label="Connections for this server"]', '2');
        [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Add server').click();
    });
    const eng = await until(async () => { const s = await snap(); return s.settings.native.servers['127.0.0.1'] && s.native.settings && s.native.settings.servers && s.native.settings.servers['127.0.0.1'] && s; }, 8000);
    check('Server limit saved and accepted by the engine', eng && eng.settings.native.servers['127.0.0.1'].maxConnections === 2, eng && eng.native.settings.servers);
    r = await dl({ op: 'add', req: { url: `${F}/capped.bin?size=${6 * MB}&rate=${MB}`, source: 'manual' } });
    let peak = 0;
    const capped = await until(async () => { const j = await job(r.job.id); peak = Math.max(peak, j.connections || 0); return j.status === 'completed' && j; }, 40000);
    check('Per-server cap: never more than 2 connections to that server', capped && peak > 0 && peak <= 2 && capped.checksum.actual === expected(6 * MB), { peak });
    await dl({ op: 'setSettings', patch: { native: { servers: {} } } });

    // Progress dialog: the engine's real parts
    r = await dl({ op: 'add', req: { url: `${F}/parts.bin?size=${12 * MB}&rate=${MB}`, source: 'manual' } });
    await until(async () => ((await job(r.job.id)).segments || []).length > 1, 15000);
    await page.evaluate(() => { location.hash = 'downloads'; }); await sleep(1200);
    await page.evaluate(() => { const tr = [...document.querySelectorAll('.mdl-table tbody tr')].find(x => x.innerText.includes('parts.bin')); const b = tr.getBoundingClientRect(); tr.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 30, clientY: b.top + 8 })); });
    await sleep(300);
    await page.evaluate(() => [...document.querySelectorAll('.mdl-menu [role="menuitem"]')].find(b => b.textContent.trim() === 'Progress…').click());
    await sleep(1500);
    const graph = await page.evaluate(() => { const d = document.querySelector('dialog'); return { parts: d.querySelectorAll('.mdl-seg-done').length, edges: d.querySelectorAll('.mdl-seg-edge').length, text: d.innerText }; });
    check('Progress: segment graph shows the engine\'s parts and where each connection reads', graph.parts > 1 && graph.edges >= 1 && /Parts\s+\d+/.test(graph.text) && /Tried again/.test(graph.text), graph);
    await page.keyboard.press('Escape');
    await until(async () => (await job(r.job.id)).status === 'completed', 40000);

    // HLS through the extension: quality dialog has a Download button now; video + separate audio saved (no FFmpeg)
    const sp = await t.browser.newPage();
    await sp.goto(`${H}/smedia.html`).catch(() => {});
    await sleep(1500);
    const tabId = await t.call(async () => (await chrome.tabs.query({})).find(x => /smedia\.html/.test(x.url || '')).id);
    await page.evaluate((u) => { location.hash = u; }, `media=${tabId}`); await sleep(3000);
    await page.evaluate(() => { const tr = [...document.querySelectorAll('#dmMain .shd-table tbody tr')].find(x => x.innerText.includes('vod.m3u8')); [...tr.querySelectorAll('button')].find(b => b.textContent.trim() === 'Choose quality…').click(); });
    await until(() => page.evaluate(() => [...document.querySelectorAll('dialog button')].some(b => b.textContent.trim() === 'Download')), 8000);
    await page.evaluate(() => { const n = document.querySelector('dialog input[aria-label="File name"]'); n.value = 'Show night'; [...document.querySelectorAll('dialog button')].find(b => b.textContent.trim() === 'Download').click(); });
    const sj = await until(async () => { const j = (await snap()).jobs.find(x => x.stream); return j && (j.status === 'completed' || j.status === 'failed') && j; }, 40000);
    const files = fs.readdirSync(ROOT);
    // MPEG-TS parts without FFmpeg: two .ts files (never mislabelled as .mp4)
    check('HLS: downloaded by the engine as ordered parts (1280x720 + English audio), two .ts files without FFmpeg', sj && sj.status === 'completed' && sj.items && sj.items.done === sj.items.total && sj.items.total === 8
        && files.includes('Show night.video.ts') && files.includes('Show night.audio.ts'), sj && { status: sj.status, items: sj.items, error: sj.error, files });
    check('HLS: the best quality and the default audio were the ones fetched', stats.requests.some(x => /v_high0\.ts/.test(x.path)) && !stats.requests.some(x => /v_low0\.ts/.test(x.path)) && stats.requests.some(x => /a_en0\.ts/.test(x.path)));

    // DASH through the engine: chosen representation + audio, in order, two files without FFmpeg (fragmented MP4)
    const mpd = await dl({ op: 'streamInfo', url: `${H}/media/vod.mpd`, kind: 'dash' });
    const dj = await dl({ op: 'addStream', kind: 'dash', manifest: `${H}/media/vod.mpd`, video: mpd.video[0].value, audio: mpd.audio[0].value, title: 'Dash show' });
    const dd = dj.ok && await until(async () => { const j = await job(dj.job.id); return (j.status === 'completed' || j.status === 'failed') && j; }, 40000);
    const files2 = fs.readdirSync(ROOT);
    check('DASH: best representation + audio downloaded by the engine (init + parts), saved as .mp4 and .m4a', dd && dd.status === 'completed' && dd.items.total === 6
        && files2.includes('Dash show.video.mp4') && files2.includes('Dash show.audio.m4a') && fs.statSync(path.join(ROOT, 'Dash show.video.mp4')).size === 500 + 2 * 4000
        && stats.requests.some(x => /v720-1\.m4s/.test(x.path)) && !stats.requests.some(x => /v360-1\.m4s/.test(x.path)), dd ? { status: dd.status, items: dd.items, error: dd.error, files2 } : dj);

    // Extra request headers typed for one engine download
    r = await dl({ op: 'add', req: { url: `${F}/keyed.bin?size=${MB}`, source: 'manual', headers: 'X-Api-Key: k3y-value' } });
    const keyed = await until(async () => { const j = await job(r.job.id); return (j.status === 'completed' || j.status === 'failed') && j; }, 20000);
    const refused = await dl({ op: 'add', req: { url: `${F}/keyed2.bin`, source: 'manual', headers: 'Cookie: a=1' } });
    check('Request header: the engine sends it, it is in no record; a Cookie header is refused', keyed && keyed.status === 'completed' && keyed.backend === 'native' && !JSON.stringify(await snap()).includes('k3y-value') && !refused.ok && /cannot be set/.test(refused.error), keyed && { status: keyed.status, backend: keyed.backend, error: keyed.error, refused });

    // Site sign-in (Basic) typed for one engine download: used for the request, never stored
    r = await dl({ op: 'add', req: { url: `${F}/members-basic.bin?size=${MB}`, source: 'manual', auth: { user: 'ann', password: 's3cret' } } });
    const signed = await until(async () => { const j = await job(r.job.id); return (j.status === 'completed' || j.status === 'failed') && j; }, 20000);
    const jobsFile = path.join(process.env.LOCALAPPDATA || '', 'Marquis', 'DownloadEngine', 'jobs.json');
    await sleep(2500); // the engine writes its list every 2 s
    const leaks = [JSON.stringify(await snap()), fs.existsSync(jobsFile) ? fs.readFileSync(jobsFile, 'utf8') : ''].filter(x => x.includes('s3cret')).length;
    check('Site sign-in: the engine downloads with Basic credentials; the password is in no record (extension or engine list)', signed && signed.status === 'completed' && signed.checksum.actual === expected(MB) && leaks === 0 && fs.existsSync(jobsFile), signed && { status: signed.status, error: signed.error, leaks });

    // Rolling quota: engine downloads pause when it is reached and continue when it is lifted
    await dl({ op: 'setSettings', patch: { quotas: [{ mb: 1, seconds: 3600 }] } });
    r = await dl({ op: 'add', req: { url: `${F}/quota.bin?size=${3 * MB}`, source: 'manual' } });
    const held = await until(async () => { const j = await job(r.job.id); return j.pausedBy === 'quota' && j; }, 15000);
    check('Quota reached: the engine holds the download (shown as quota, not a user pause)', !!held, held && { status: held.status, pausedBy: held.pausedBy });
    await dl({ op: 'setSettings', patch: { quotas: [] } });
    const freed = await until(async () => { const j = await job(r.job.id); return j.status === 'completed' && j; }, 20000);
    check('Quota lifted: it continues and completes', freed && freed.checksum.actual === expected(3 * MB) && !freed.pausedBy);

    // The user's pause wins over the quota's: it stays paused when the quota is lifted
    await dl({ op: 'setSettings', patch: { quotas: [{ mb: 1, seconds: 3600 }] } });
    r = await dl({ op: 'add', req: { url: `${F}/mine.bin?size=${2 * MB}&rate=${MB}`, source: 'manual' } });
    await until(async () => (await snap()).native.settings.quotas.length === 1, 5000);
    await dl({ op: 'control', id: r.job.id, cmd: 'pause' });
    await dl({ op: 'setSettings', patch: { quotas: [] } });
    await sleep(3500);
    const mine = await job(r.job.id);
    check('Quota lifted: a download the user paused stays paused', mine.status === 'paused' && mine.pausedBy !== 'quota', { status: mine.status, pausedBy: mine.pausedBy });

    // Added paused ("Download later"): the engine first hears of it on Resume. A cancelled one starts again on Retry.
    r = await dl({ op: 'add', req: { url: `${F}/later.bin?size=${MB}`, source: 'manual', paused: true } });
    const idle = (await job(r.job.id)).status;
    const go = await dl({ op: 'control', id: r.job.id, cmd: 'resume' });
    const went = await until(async () => { const j = await job(r.job.id); return j.status === 'completed' && j; }, 15000);
    check('Download later with the engine: waits, then starts on Resume', idle === 'paused' && go.ok && went && went.backend === 'native' && went.checksum.actual === expected(MB), { idle, go, status: (await job(r.job.id)).status });
    r = await dl({ op: 'add', req: { url: `${F}/again.bin?size=${4 * MB}&rate=${MB}`, source: 'manual' } });
    await until(async () => (await job(r.job.id)).received > 0, 10000);
    await dl({ op: 'control', id: r.job.id, cmd: 'cancel' });
    await until(async () => (await job(r.job.id)).status === 'canceled', 10000);
    const retry = await dl({ op: 'control', id: r.job.id, cmd: 'retry' });
    const anew = await until(async () => { const j = await job(r.job.id); return j.status === 'completed' && j; }, 30000);
    check('Cancelled engine download: Retry starts it again and it completes', retry.ok && anew && anew.checksum.actual === expected(4 * MB), retry);

    // Queue speed limit (engine group)
    await dl({ op: 'saveQueue', queue: { id: 'main', limitKBps: 256 } });
    const t0 = Date.now();
    r = await dl({ op: 'add', req: { url: `${F}/qlimit.bin?size=${MB}`, source: 'manual' } });
    await until(async () => (await job(r.job.id)).status === 'completed', 30000);
    const secs = (Date.now() - t0) / 1000;
    check('Queue speed limit is enforced by the engine (1 MB at 256 KB/s ~ 4 s)', secs >= 3 && secs < 10, secs);
    await dl({ op: 'saveQueue', queue: { id: 'main', limitKBps: 0 } });

    // Edit a paused engine download with data: it starts over from the new address (not marked cancelled)
    r = await dl({ op: 'add', req: { url: `${F}/edit1.bin?size=${8 * MB}&rate=${MB}`, source: 'manual' } });
    await until(async () => (await job(r.job.id)).received > MB, 15000);
    await dl({ op: 'control', id: r.job.id, cmd: 'pause' });
    await until(async () => (await job(r.job.id)).status === 'paused', 10000);
    const ask = await dl({ op: 'edit', id: r.job.id, patch: { url: `${F}/edit2.bin?size=${MB}` } });
    const redo = await dl({ op: 'edit', id: r.job.id, patch: { url: `${F}/edit2.bin?size=${MB}`, reset: true } });
    const after = await until(async () => { const j = await job(r.job.id); return (j.status === 'completed' || j.status === 'canceled' || j.status === 'failed') && j; }, 30000);
    check('Engine edit: asks first, then starts over from the new address and completes', ask.confirm && redo.ok && after && after.status === 'completed' && after.backend === 'native' && after.checksum.actual === expected(MB), after && { status: after.status, error: after.error });

    // Captured downloads taken over by the engine, and given back when it cannot have them
    await dl({ op: 'setSettings', patch: { intercept: { enabled: true, engine: true, exts: ['bin'], mimes: [], minSizeKB: 0, maxSizeKB: 0 } } });
    const tp = await t.browser.newPage();
    await tp.goto(`${H}/take.html`).catch(() => {});
    await sleep(800);
    await tp.click('#a');
    const took = await until(async () => { const j = (await snap()).jobs.find(x => /take\.bin/.test(x.url)); return j && (j.status === 'completed' || j.status === 'failed') && j; }, 30000);
    const left = await t.call(async () => (await chrome.downloads.search({})).filter(i => /take\.bin/.test(i.url) && i.state !== 'complete').length);
    check('Captured download taken over by the engine: several connections, exact file, nothing left in the browser', took && took.status === 'completed' && took.backend === 'native' && took.source === 'intercept' && took.checksum.actual === expected(8 * MB) && took.history.some(x => /Taken over/.test(x.what)) && left === 0,
        took && { status: took.status, backend: took.backend, error: took.error, left });
    // Where a captured download is when it has not finished: its jobs and the browser's copies.
    const stuck = async (re) => ({ jobs: (await snap()).jobs.filter(x => re.test(x.url)).map(x => [x.status, x.backend, x.takeover, x.handover, x.browserId, x.received, x.size, x.error, x.warning]),
        items: await t.call(async (src) => (await chrome.downloads.search({})).filter(i => new RegExp(src).test(i.url)).map(i => [i.id, i.state, i.paused, i.bytesReceived, i.error]), re.source) });
    await tp.click('#b');
    const back = await until(async () => { const j = (await snap()).jobs.find(x => /signed\.bin/.test(x.url)); return j && (j.status === 'completed' || j.status === 'failed') && j; }, 30000);
    check('A captured file the site gives only to the signed-in browser: the browser continues and completes it', back && back.status === 'completed' && back.backend === 'browser' && /browser continued/.test(back.warning) && back.size === 3 * MB, back ? { status: back.status, backend: back.backend, warning: back.warning, error: back.error, size: back.size } : await stuck(/signed.bin/));
    await tp.click('#c');
    const small = await until(async () => { const j = (await snap()).jobs.filter(x => /small\.bin/.test(x.url)); return j.length && j.every(x => x.status === 'completed' || x.status === 'failed') && j; }, 20000);
    const smallItems = await t.call(async () => (await chrome.downloads.search({})).filter(i => /small\.bin/.test(i.url)).map(i => i.state));
    // Firefox can pause a 2 KB file before it finishes: then the engine takes it, which must still leave one job and one file.
    const keptByBrowser = small && small[0].backend === 'browser' && small[0].takeover == null && smallItems.join() === 'complete';
    const takenExact = small && small[0].backend === 'native' && small[0].takeover === 'done' && small[0].checksum?.actual === expected(2000) && smallItems.length === 0;
    check('A small captured file: one job and one complete file, kept by the browser when it finished first, otherwise taken over exactly',
        small && small.length === 1 && small[0].status === 'completed' && (keptByBrowser || takenExact),
        small && { jobs: small.map(x => [x.status, x.backend, x.takeover]), smallItems });
    await tp.click('#d');
    const busy = await until(async () => { const j = (await snap()).jobs.find(x => /busy\.bin/.test(x.url)); return j && (j.status === 'completed' || j.status === 'failed') && j; }, 45000);
    const busyItems = await t.call(async () => (await chrome.downloads.search({})).filter(i => /busy\.bin/.test(i.url)).map(i => i.state));
    check('A server that refuses the engine: the engine job is removed, the browser copy continues and completes, one file',
        busy && busy.status === 'completed' && busy.backend === 'browser' && busy.takeover === 'fallback' && busy.size === 2 * MB && busyItems.join() === 'complete'
        && (await snap()).jobs.filter(x => /busy\.bin/.test(x.url)).length === 1, busy ? { status: busy.status, backend: busy.backend, takeover: busy.takeover, warning: busy.warning, busyItems } : await stuck(/busy.bin/));
    check('Takeover recorded on the job: "done" when the engine has it, "fallback" when the browser kept it', took && took.takeover === 'done' && back && back.takeover === 'fallback', [took && took.takeover, back && back.takeover]);
    await dl({ op: 'setSettings', patch: { intercept: { enabled: false, engine: false } } });

    check('No script errors on the manager page', errors.length === 0, errors);
} catch (e) {
    check('harness', false, String(e && e.stack || e));
}
try { engineCli('uninstall'); } catch (e) { console.warn('uninstall failed', e.message); }
await sleep(4000); // a running engine saves its list every 2 s
check('Uninstall leaves no list of downloads behind, even while the engine still runs', !fs.existsSync(path.join(process.env.LOCALAPPDATA || '', 'Marquis', 'DownloadEngine', 'jobs.json')));
await t.finish('native_v2');
process.exit();
