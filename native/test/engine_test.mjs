// Marquis Download Engine tests against a controlled local server (tools/shield-poc/dl_fixtures.mjs).
//   dotnet build native/engine -c Release -o dist/native/engine   then   node native/test/engine_test.mjs
// Runs the engine's "get"/"resume" CLI (one download per process) and checks bytes by SHA-256, the requests the
// server saw, and timings. Writes native/test/results.json (including the throughput table).
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fileRoute, expected, stats, overrides, bytes } from '../../tools/shield-poc/dl_fixtures.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DLL = path.resolve(HERE, '../../dist/native/engine/MarquisDownloadEngine.dll');
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'marquis-engine-test-'));
const PORT = 8790, B = `http://127.0.0.1:${PORT}/files`;
// Site sign-in fixtures: /auth/basic/* and /auth/digest/* need user "ann", password "s3cret".
const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');
function authRoute(u, req, res) {
    const a = req.headers.authorization || '';
    if (u.pathname.startsWith('/auth/basic/')) {
        if (a !== 'Basic ' + Buffer.from('ann:s3cret').toString('base64')) { res.writeHead(401, { 'www-authenticate': 'Basic realm="files"' }); res.end(); return true; }
    } else if (u.pathname.startsWith('/auth/digest/')) {
        const p = Object.fromEntries([...a.matchAll(/(\w+)=(?:"([^"]*)"|([^,\s]*))/g)].map(m => [m[1], m[2] ?? m[3]]));
        const ok = a.startsWith('Digest ') && p.username === 'ann' && p.nonce === 'n0nce' &&
            p.response === md5(`${md5('ann:files:s3cret')}:${p.nonce}:${p.nc}:${p.cnonce}:${p.qop}:${md5(`${req.method}:${p.uri}`)}`);
        if (!ok) { res.writeHead(401, { 'www-authenticate': 'Digest realm="files", qop="auth", nonce="n0nce", algorithm=MD5' }); res.end(); return true; }
    } else return false;
    u.pathname = '/files/' + u.pathname.split('/').pop();
    return fileRoute(u, req, res) !== false;
}
const keys = []; // [host, path, X-Api-Key] of requests that carry the test header
const server = http.createServer((req, res) => { if (req.headers['x-api-key']) keys.push([req.headers.host, req.url.split('?')[0], req.headers['x-api-key']]); const u = new URL(req.url, `http://${req.headers.host}`); if (!authRoute(u, req, res) && fileRoute(u, req, res) === false) { res.statusCode = 404; res.end(); } }).listen(PORT);
// HTTP forward proxy (optional Basic proxy sign-in) and a minimal SOCKS5 proxy, both counting what goes through them.
const via = { http: 0, socks: 0 };
let proxyAuth = '';
const httpProxy = http.createServer((req, res) => {
    if (proxyAuth && req.headers['proxy-authorization'] !== 'Basic ' + Buffer.from(proxyAuth).toString('base64')) { res.writeHead(407, { 'proxy-authenticate': 'Basic realm="proxy"' }); return res.end(); }
    via.http++;
    const t = new URL(req.url);
    const up = http.request({ host: t.hostname, port: t.port, path: t.pathname + t.search, method: req.method, headers: { ...req.headers, host: t.host } }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    up.on('error', () => res.destroy()); req.pipe(up);
}).listen(8791);
const socks = net.createServer((c) => {
    c.once('data', () => {
        c.write(Buffer.from([5, 0]));
        c.once('data', (d) => {
            const port = d.readUInt16BE(d.length - 2);
            const host = d[3] === 1 ? [...d.subarray(4, 8)].join('.') : d.subarray(5, 5 + d[4]).toString();
            const up = net.connect(port, host, () => { via.socks++; c.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0])); up.pipe(c); c.pipe(up); });
            up.on('error', () => c.destroy()); c.on('error', () => up.destroy());
        });
    });
}).listen(8792);
const results = [];
let failed = 0;
const check = (name, ok, detail) => { results.push({ name, ok: !!ok, detail }); if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail !== undefined ? '  ' + JSON.stringify(detail) : ''}`); };
const MB = 1024 * 1024;
let n = 0;
function engine(args) {
    return new Promise((resolve) => execFile('dotnet', [DLL, ...args], { timeout: 180000, maxBuffer: 8 * MB }, (err, out, errOut) => {
        try { resolve(JSON.parse(out.trim().split('\n').pop())); } catch { resolve({ status: 'crash', error: { message: (errOut || out || String(err)).slice(0, 400) } }); }
    }));
}
const get = (url, opts = {}) => {
    const dir = path.join(WORK, `t${++n}`);
    const args = ['get', url, '--dir', dir, '--id', `job${n}`];
    for (const [k, v] of Object.entries(opts)) args.push(`--${k}`, String(v));
    return engine(args).then(r => ({ ...r, dir }));
};
const fileHash = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const reqsFor = (name) => stats.requests.filter(r => r.path.startsWith(`/files/${name}`));

try {
    // 1. Range support, per-connection throttle (a server that limits each connection): segmented and faster.
    let r = await get(`${B}/seg.bin?size=${8 * MB}&rate=${1 * MB}`, { profile: 'balanced' });
    check('Ranged file completes, SHA-256 matches the source', r.status === 'completed' && r.sha256 === expected(8 * MB) && fileHash(r.path) === r.sha256, { status: r.status, error: r.error });
    check('Ranged file was segmented (dynamic splits, several connections)', r.splits >= 1 && r.peakConnections > 1 && r.ranges && r.resumable, { splits: r.splits, peak: r.peakConnections, requests: r.requests, ms: r.ms });
    check('No part file left after assembly', r.path && fs.readdirSync(path.dirname(r.path)).every(f => !f.endsWith('.mqpart')));

    // 2. No Range support: one connection from the start, no splits.
    r = await get(`${B}/norange.bin?size=${3 * MB}&ranges=0&rate=${2 * MB}`);
    check('No Range support: single connection, complete and correct', r.status === 'completed' && !r.ranges && r.splits === 0 && r.peakConnections === 1 && r.sha256 === expected(3 * MB), { ranges: r.ranges, splits: r.splits, peak: r.peakConnections });

    // 3. Unknown size (no Content-Length): read to the end of the stream.
    r = await get(`${B}/chunked.bin?size=${MB}&ranges=0&chunked=1`);
    check('Unknown size: stream read to its end, size recorded', r.status === 'completed' && r.size === MB && r.sha256 === expected(MB), { size: r.size, status: r.status, error: r.error });

    // 4. A segment's connection drops twice: retried, file still correct.
    r = await get(`${B}/drop.bin?size=${4 * MB}&rate=${1 * MB}&drop=2&id=d1`);
    check('Dropped connections are retried; assembly still exact', r.status === 'completed' && r.sha256 === expected(4 * MB), { status: r.status, requests: r.requests, error: r.error });

    // 5. Interrupted (paused at 2 MB), process exits, resumed by a new process with If-Range.
    stats.requests.length = 0;
    r = await get(`${B}/resume.bin?size=${6 * MB}&rate=${1 * MB}`, { 'pause-after': 2 * MB });
    const id5 = `job${n}`;
    check('Pause keeps a resumable partial download (strong ETag)', r.status === 'paused' && r.resumable && r.received >= 2 * MB && r.received < 6 * MB, { status: r.status, received: r.received });
    const before5 = reqsFor('resume.bin').length;
    const r5 = await engine(['resume', '--state', r.state, '--id', id5, '--dir', r.dir]);
    const resumed = reqsFor('resume.bin').slice(before5);
    check('Resume continues from saved segments with If-Range (no byte 0 request)', r5.status === 'completed' && r5.sha256 === expected(6 * MB) && resumed.length > 0 && resumed.every(q => q.ifRange && !/^bytes=0-$/.test(q.range)), { status: r5.status, resumed: resumed.map(q => q.range).slice(0, 4), error: r5.error });

    // 6. The file changes on the server while paused: never spliced, restarted from zero.
    r = await get(`${B}/changed.bin?size=${4 * MB}&rate=${1 * MB}`, { 'pause-after': MB });
    const id6 = `job${n}`;
    overrides.set('/files/changed.bin', { etag: 'v2', seed: 99 });
    const r6 = await engine(['resume', '--state', r.state, '--id', id6, '--dir', r.dir]);
    check('Changed ETag/Last-Modified: old part discarded, new file downloaded whole', r6.status === 'completed' && r6.sha256 === expected(4 * MB, 99) && r6.restarts >= 1, { status: r6.status, restarts: r6.restarts, error: r6.error });
    overrides.delete('/files/changed.bin');

    // 7. No validators: pausing discards the part; resume starts at 0.
    stats.requests.length = 0;
    r = await get(`${B}/novalid.bin?size=${3 * MB}&rate=${1 * MB}&etag=none`, { 'pause-after': MB });
    const id7 = `job${n}`;
    check('No validators: not resumable, partial data not kept', r.status === 'paused' && !r.resumable && r.received === 0, { resumable: r.resumable, received: r.received });
    const before7 = reqsFor('novalid.bin').length;
    const r7 = await engine(['resume', '--state', r.state, '--id', id7, '--dir', r.dir]);
    const after = reqsFor('novalid.bin').slice(before7)[0]; // the first request of the resumed run
    check('No validators: resume restarts from byte 0 and completes', r7.status === 'completed' && r7.sha256 === expected(3 * MB) && after && /^bytes=0-/.test(after.range), { last: after && after.range, status: r7.status });

    // 8. Integrity: wrong expected SHA-256 fails and keeps the data.
    r = await get(`${B}/sum.bin?size=${MB}`, { sha256: '0'.repeat(64) });
    check('Checksum mismatch fails (code CHECKSUM) and keeps the data as .mqpart', r.status === 'failed' && r.error && r.error.code === 'CHECKSUM' && fs.readdirSync(r.dir).some(f => f.endsWith('.mqpart')), r.error);
    r = await get(`${B}/sum2.bin?size=${MB}`, { sha256: expected(MB) });
    check('Expected checksum matches: completed', r.status === 'completed');

    // 9. Refused (expired link / needs sign-in): AUTH, so the extension can fall back to the browser.
    r = await get(`${B}/auth.bin?status=403`);
    check('403: fails with code AUTH (browser fallback signal)', r.status === 'failed' && r.error && r.error.code === 'AUTH', r.error);

    // 10. Bandwidth limit enforced on bytes read.
    r = await get(`${B}/limit.bin?size=${2 * MB}`, { limit: 512 });
    check('Speed limit 512 KB/s: 2 MB takes about 4 s (3.4-6 s)', r.status === 'completed' && r.ms >= 3400 && r.ms <= 6000, { ms: r.ms });

    // 11. Connection limits: per download and per server.
    r = await get(`${B}/cap.bin?size=${8 * MB}&rate=${1 * MB}`, { profile: 'max', connections: 2 });
    check('Per-download limit 2: never more than 2 connections', r.status === 'completed' && r.peakConnections <= 2 && r.peakConnections >= 1, { peak: r.peakConnections });
    r = await get(`${B}/host.bin?size=${8 * MB}&rate=${1 * MB}`, { profile: 'max', 'per-server': 2 });
    check('Per-server limit 2: never more than 2 connections to the host', r.status === 'completed' && r.peakConnections <= 2, { peak: r.peakConnections });

    // 12. A server that answers 429 above 2 connections: cap lowered, download completes.
    r = await get(`${B}/busy.bin?size=${8 * MB}&rate=${1 * MB}&limitconn=2`, { profile: 'max' });
    check('429 above 2 connections: the engine backs off and completes', r.status === 'completed' && r.sha256 === expected(8 * MB), { status: r.status, peak: r.peakConnections, error: r.error });

    // 13. Memory stays bounded for a large file (64 KB buffers, no in-memory file).
    r = await get(`${B}/big.bin?size=${256 * MB}`, { profile: 'max' });
    check('256 MB file: correct, peak working set stays small (< 150 MB)', r.status === 'completed' && r.sha256 === expected(256 * MB) && r.peakWorkingSetMB < 150, { peakMB: r.peakWorkingSetMB, ms: r.ms });

    // 13b. Privacy: no signed address stays in the engine's state after the end, also for state from older versions.
    r = await get(`${B}/priv.bin?size=1000&token=abc123&X-Amz-Signature=zzz9&v=2`);
    const st = fs.readFileSync(r.state, 'utf8');
    check('Finished job: state file keeps no token or signature (other parameters stay)', r.status === 'completed' && !/abc123|zzz9/.test(st) && /v=2/.test(st), r.url);
    const legacy = path.join(WORK, 'legacy.json');
    fs.writeFileSync(legacy, JSON.stringify({ version: 1, jobs: [{ id: 'old', url: `${B}/x.bin?sig=OLDSIG`, finalUrl: `${B}/x.bin?sig=OLDSIG`, status: 'completed', referrer: 'https://site.test/?session=OLDSESSION' }] }));
    await engine(['get', `${B}/n.bin?size=100`, '--dir', path.join(WORK, 'legacy'), '--state', legacy, '--id', 'new1']);
    check('State from an older version: finished jobs are cleaned when loaded', !/OLDSIG|OLDSESSION/.test(fs.readFileSync(legacy, 'utf8')));

    // 2.0 engine features.
    const S = (o) => ({ settings: JSON.stringify(o) });
    r = await get(`${B}/busy503.bin?size=${MB}&errs=2&id=b1`);
    check('503 with Retry-After: retried, completes; retries and errors recorded', r.status === 'completed' && r.sha256 === expected(MB) && r.retries >= 2 && r.errors.length >= 2, { retries: r.retries, errors: r.errors });
    check('Server facts recorded for the progress view', /HTTP 206/.test(r.server) && /strong ETag/.test(r.server), r.server);
    r = await get(`${B}/jl.bin?size=${MB}`, { 'limit-job': 256 });
    check('Per-download limit 256 KB/s: 1 MB takes about 4 s', r.status === 'completed' && r.ms >= 3400 && r.ms <= 7000, { ms: r.ms });
    r = await get(`${B}/hl.bin?size=${2 * MB}&rate=${MB}`, { profile: 'max', ...S({ servers: { '127.0.0.1': { maxConnections: 2, limitKBps: 512 } } }) });
    check('Server override (2 connections, 512 KB/s): both enforced', r.status === 'completed' && r.peakConnections <= 2 && r.ms >= 3400, { peak: r.peakConnections, ms: r.ms });
    r = await get(`${B}/quota.bin?size=${3 * MB}&rate=${MB}`, { profile: 'low', ...S({ quotas: [{ mb: 1, seconds: 4 }] }) });
    check('Rolling quota 1 MB per 4 s: downloads are held and continue by themselves, file exact', r.status === 'completed' && r.sha256 === expected(3 * MB) && r.ms >= 6000, { ms: r.ms, requests: r.requests });

    via.http = 0;
    r = await get(`${B}/viaproxy.bin?size=${MB}`, S({ proxyMode: 'http', proxyHost: '127.0.0.1', proxyPort: 8791 }));
    check('HTTP proxy: the download goes through it', r.status === 'completed' && r.sha256 === expected(MB) && via.http > 0, { via: via.http, error: r.error });
    proxyAuth = 'pu:pp';
    r = await get(`${B}/viaproxy2.bin?size=1000`, S({ proxyMode: 'http', proxyHost: '127.0.0.1', proxyPort: 8791 }));
    check('Proxy that needs sign-in, none given: refused', r.status === 'failed', r.error);
    r = await get(`${B}/viaproxy3.bin?size=1000`, S({ proxyMode: 'http', proxyHost: '127.0.0.1', proxyPort: 8791, proxyUser: 'pu', proxyPassword: 'pp' }));
    check('Proxy sign-in (Basic): accepted, and not written to the state file', r.status === 'completed' && !/"pp"/.test(fs.readFileSync(r.state, 'utf8')), r.error);
    proxyAuth = '';
    r = await get(`${B}/viasocks.bin?size=${MB}`, S({ proxyMode: 'socks5', proxyHost: '127.0.0.1', proxyPort: 8792 }));
    check('SOCKS5 proxy: the download goes through it', r.status === 'completed' && r.sha256 === expected(MB) && via.socks > 0, { via: via.socks, error: r.error });

    r = await get(`http://127.0.0.1:${PORT}/auth/basic/b.bin?size=${MB}`);
    check('Basic sign-in needed, none given: AUTH', r.status === 'failed' && r.error.code === 'AUTH', r.error);
    r = await get(`http://127.0.0.1:${PORT}/auth/basic/b.bin?size=${MB}`, { user: 'ann', pass: 's3cret' });
    check('Basic sign-in: completes, password not in the state file', r.status === 'completed' && r.sha256 === expected(MB) && !/s3cret/.test(fs.readFileSync(r.state, 'utf8')), r.error);
    r = await get(`http://127.0.0.1:${PORT}/auth/digest/d.bin?size=${MB}`, { user: 'ann', pass: 's3cret' });
    check('Digest sign-in: completes', r.status === 'completed' && r.sha256 === expected(MB), r.error);

    // Extra request headers: they reach the site they were typed for, not the one it redirects to, and are never saved
    const other = encodeURIComponent(`http://localhost:${PORT}/files/away.bin?size=${MB}`);
    r = await get(`${B}/keyed.bin?redirect=${other}`, { headers: JSON.stringify({ 'X-Api-Key': 'k3y-value' }) });
    check('Request header: sent to the first site only, download follows the redirect, not in the state file', r.status === 'completed' && r.sha256 === expected(MB) && keys.some(k => k[1].endsWith('/keyed.bin')) && keys.every(k => k[0] === `127.0.0.1:${PORT}`)
        && stats.requests.some(x => /away\.bin/.test(x.path)) && !/k3y-value/.test(fs.readFileSync(r.state, 'utf8') + JSON.stringify(r)), { status: r.status, error: r.error, keys });

    // Segment lists (HLS/DASH as built by the extension): order, two tracks without FFmpeg, resume.
    const seg = (n, seed) => `${B}/s${seed}_${n}.ts?size=${200000 + n * 1000}&seed=${seed}`;
    const concat = (seed, count) => crypto.createHash('sha256').update(Buffer.concat(Array.from({ length: count }, (_, n) => bytes(200000 + n * 1000, seed)))).digest('hex');
    const tracks1 = path.join(WORK, 'tracks1.json'); fs.writeFileSync(tracks1, JSON.stringify([Array.from({ length: 20 }, (_, n) => seg(n, 11))]));
    r = await get(`${B}/show.m3u8`, { tracks: tracks1, container: 'ts', name: 'show.ts' });
    check('Segment list (20 items): one file, bytes exactly the items in order', r.status === 'completed' && r.sha256 === concat(11, 20) && r.itemsDone === 20, { status: r.status, items: r.itemsDone, error: r.error });
    const tracks2 = path.join(WORK, 'tracks2.json'); fs.writeFileSync(tracks2, JSON.stringify([Array.from({ length: 6 }, (_, n) => seg(n, 21)), Array.from({ length: 4 }, (_, n) => seg(n, 22))]));
    r = await get(`${B}/show.mpd`, { tracks: tracks2, container: 'mp4', name: 'show.mp4' });
    const vid = r.path, aud = r.path && path.join(path.dirname(r.path), 'show.audio.m4a');
    check('Two tracks without FFmpeg: separate video and audio files, each exact', r.status === 'completed' && /show\.video\.mp4$/.test(vid || '') && fs.existsSync(aud) &&
        crypto.createHash('sha256').update(fs.readFileSync(aud)).digest('hex') === concat(22, 4) && r.sha256 === concat(21, 6), { path: r.path, notes: r.notes });
    // Byte ranges of one file (HLS BYTERANGE, DASH mediaRange): parts in order make the exact file; a server that ignores Range is refused
    const ranged = (name, q) => Array.from({ length: 8 }, (_, k) => `${k * 100000}-${(k + 1) * 100000 - 1} ${B}/${name}?size=800000${q}`);
    const tracksR = path.join(WORK, 'tracksR.json'); fs.writeFileSync(tracksR, JSON.stringify([ranged('ranged.bin', '')]));
    r = await get(`${B}/ranged.m3u8`, { tracks: tracksR, container: 'mp4', name: 'ranged.mp4' });
    check('Segment list of byte ranges: joined into the exact file', r.status === 'completed' && r.sha256 === expected(800000) && reqsFor('ranged.bin').every(x => x.range), { status: r.status, error: r.error });
    const tracksN = path.join(WORK, 'tracksN.json'); fs.writeFileSync(tracksN, JSON.stringify([ranged('unranged.bin', '&ranges=0')]));
    r = await get(`${B}/unranged.m3u8`, { tracks: tracksN, container: 'mp4', name: 'unranged.mp4' });
    check('Byte ranges the server ignores: refused, never joined from whole files', r.status === 'failed' && r.error.code === 'RANGE', r.error);
    const tracks3 = path.join(WORK, 'tracks3.json'); fs.writeFileSync(tracks3, JSON.stringify([Array.from({ length: 12 }, (_, n) => `${seg(n, 31)}&rate=${MB}`)]));
    r = await get(`${B}/slow.m3u8`, { tracks: tracks3, container: 'ts', name: 'slow.ts', 'pause-after': 600000, profile: 'low' });
    const idL = `job${n}`;
    const rl = await engine(['resume', '--state', r.state, '--id', idL, '--dir', r.dir]);
    check('Segment list paused and resumed in a new process: continues after the last whole item, exact', r.status === 'paused' && r.itemsDone >= 1 && rl.status === 'completed' && rl.sha256 === concat(31, 12), { paused: r.itemsDone, status: rl.status, error: rl.error });

    r = await get(`${B}/scan.bin?size=4000`, S({ scan: 'defender' }));
    check('Optional Microsoft Defender scan reports the result (never runs the file)', r.status === 'completed' && /Clean|Threat|failed|not found/.test(r.scan), r.scan);

    // 14. Throughput per concurrency. Per-connection throttle 1 MB/s (servers that cap each connection) vs. no throttle.
    const table = [];
    for (const conns of [1, 2, 4, 8]) {
        const t1 = await get(`${B}/tp${conns}.bin?size=${12 * MB}&rate=${1 * MB}`, { profile: 'max', connections: conns });
        table.push({ server: 'throttled 1 MB/s per connection', connections: conns, peak: t1.peakConnections, seconds: +(t1.ms / 1000).toFixed(2), mbps: +((12 / (t1.ms / 1000))).toFixed(2) });
    }
    for (const conns of [1, 4]) { // one 2 MB/s link shared by every connection: extra connections cannot help
        const t2 = await get(`${B}/link${conns}.bin?size=${16 * MB}&total=${2 * MB}`, { profile: 'max', connections: conns });
        table.push({ server: 'link limited to 2 MB/s in total', connections: conns, peak: t2.peakConnections, seconds: +(t2.ms / 1000).toFixed(2), mbps: +((16 / (t2.ms / 1000))).toFixed(2) });
    }
    const t3 = await get(`${B}/fast.bin?size=${128 * MB}`, { profile: 'max' });
    table.push({ server: 'local, unthrottled (finishes before a 2nd connection would start)', connections: 'adaptive', peak: t3.peakConnections, seconds: +(t3.ms / 1000).toFixed(2), mbps: +((128 / (t3.ms / 1000))).toFixed(2) });
    console.table(table);
    const thr = table.filter(x => x.server.startsWith('throttled'));
    check('Throttled server: more connections were faster (4 vs 1)', thr[2].mbps > thr[0].mbps * 2, thr.map(x => x.mbps));
    const link = table.filter(x => x.server.startsWith('link'));
    check('Shared 2 MB/s link: 4 connections are not faster than 1 (no gain assumed)', link[1].mbps < link[0].mbps * 1.25, link.map(x => x.mbps));
    check('Shared link: the controller stopped adding connections that did not help (peak < 4)', link[1].peak < 4, link[1].peak);
    results.push({ throughput: table });
} catch (e) {
    check('test run', false, String(e && e.stack || e));
}
server.close(); httpProxy.close(); socks.close();
fs.writeFileSync(path.join(HERE, 'results.json'), JSON.stringify(results, null, 1));
fs.rmSync(WORK, { recursive: true, force: true });
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exitCode = failed ? 1 : 0;
