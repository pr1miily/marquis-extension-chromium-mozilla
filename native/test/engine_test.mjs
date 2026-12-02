// Marquis Download Engine tests against a controlled local server (tools/shield-poc/dl_fixtures.mjs).
//   dotnet build native/engine -c Release -o dist/native/engine   then   node native/test/engine_test.mjs
// Runs the engine's "get"/"resume" CLI (one download per process) and checks bytes by SHA-256, the requests the
// server saw, and timings. Writes native/test/results.json (including the throughput table).
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fileRoute, expected, stats, overrides } from '../../tools/shield-poc/dl_fixtures.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DLL = path.resolve(HERE, '../../dist/native/engine/MarquisDownloadEngine.dll');
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'marquis-engine-test-'));
const PORT = 8790, B = `http://127.0.0.1:${PORT}/files`;
const server = http.createServer((req, res) => { const u = new URL(req.url, `http://${req.headers.host}`); if (fileRoute(u, req, res) === false) { res.statusCode = 404; res.end(); } }).listen(PORT);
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
    const r7 = await engine(['resume', '--state', r.state, '--id', id7, '--dir', r.dir]);
    const after = reqsFor('novalid.bin').slice(-1)[0];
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
server.close();
fs.writeFileSync(path.join(HERE, 'results.json'), JSON.stringify(results, null, 1));
fs.rmSync(WORK, { recursive: true, force: true });
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exitCode = failed ? 1 : 0;
