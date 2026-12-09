// Download Manager Stage 2: the service and the browser backend with real downloads from a local server.
// node e2e_downloads.mjs chrome|brave|firefox   (after `node tools/build.js`)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { start, sleep } from './harness.mjs';
import { fileRoute, expected, sha256, stats } from './dl_fixtures.mjs';

const which = process.argv[2] || 'chrome';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(HERE, 'profiles', `downloads-${which}`);
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });
const t = await start(which, fileRoute, { grant: ['downloads'], downloadDir: DIR });
const { check } = t;
const F = 'https://files.test:8766/files';
// A message sent just as the test stops the worker (the restart check) can stay unanswered: Chrome drops it with the
// worker. Give up on it after 10 s, so the wait below asks again instead of hanging until the protocol timeout.
const dl = (msg) => t.call((m) => Promise.race([chrome.runtime.sendMessage({ action: 'dl', ...m }),
    new Promise((_, no) => setTimeout(() => no(new Error('no answer from the worker in 10 s')), 10000))]), msg);
const jobs = async () => (await dl({ op: 'snapshot' })).jobs;
const job = async (id) => (await jobs()).find(j => j.id === id);
async function until(id, pred, ms = 20000) {
    const end = Date.now() + ms;
    let j;
    while (Date.now() < end) { j = await job(id).catch(() => null); if (j && pred(j)) return j; await sleep(250); }
    return j;
}
const onDisk = (name) => { const p = path.join(DIR, name); return fs.existsSync(p) ? sha256(fs.readFileSync(p)) : null; };
const settle = async (name, hash, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (onDisk(name) === hash) return true; await sleep(200); } return false; };

try {
    check('Permission granted: downloads API present in the worker', (await dl({ op: 'snapshot' })).permissions.downloads === true);

    let r = await dl({ op: 'add', req: { url: `${F}/small.bin`, source: 'manual' } });
    check('Add: accepted', r.ok, r);
    let j = await until(r.job.id, x => x.status === 'completed');
    check('Small file completes', j && j.status === 'completed', j && { status: j.status, error: j.error });
    check('Small file: size from the server (HEAD probe), saved bytes match SHA-256', j && j.size === 65536 && await settle('small.bin', expected()), j && j.size);
    check('History: path recorded, received = size', j && /small\.bin$/.test(j.path) && j.received === 65536, j && { path: j.path, received: j.received });

    r = await dl({ op: 'add', req: { url: `${F}/get?id=1&disposition=${encodeURIComponent('attachment; filename="report 2026.pdf"')}`, source: 'manual' } });
    j = await until(r.job.id, x => x.status === 'completed');
    check('Content-Disposition name used and classified as Documents', j && j.filename === 'report 2026.pdf' && j.category === 'documents' && await settle('report 2026.pdf', expected()), j && { filename: j.filename, category: j.category });

    r = await dl({ op: 'add', req: { url: `${F}/r.bin?redirect=${encodeURIComponent('/files/target.bin?size=4096')}`, source: 'manual' } });
    j = await until(r.job.id, x => x.status === 'completed' || x.status === 'failed');
    check('Redirect followed, file complete', j && j.status === 'completed' && j.size === 4096, j && { status: j.status, size: j.size, finalUrl: j.finalUrl });

    r = await dl({ op: 'add', req: { url: `${F}/expired.zip?status=403`, source: 'manual' } });
    j = await until(r.job.id, x => x.status === 'failed' || x.status === 'completed');
    check('Expired link (403) fails with a reason', j && j.status === 'failed' && j.error && j.error.message, j && { status: j.status, error: j.error });

    r = await dl({ op: 'add', req: { url: `${F}/flaky.bin?size=1048576&rate=400000&drop=8&id=a&ranges=0`, source: 'manual' } });
    j = await until(r.job.id, x => x.status === 'failed' || x.status === 'completed', 15000);
    // Chromium retries a dropped transfer by itself a few times; drop=8 outlasts that.
    check('Network failure mid-transfer (server without Range, retries exhausted) is reported as failed', j && j.status === 'failed', j && { status: j.status, error: j.error, canResume: j.resume && j.resume.canResume });
    let rr;
    for (let k = 0; k < 10; k++) { rr = await dl({ op: 'control', id: r.job.id, cmd: 'retry' }); j = await until(r.job.id, x => x.status === 'completed' || (x.status === 'failed' && x.startedAt), 20000); if (j && j.status === 'completed') break; await sleep(300); }
    const leftovers = fs.readdirSync(DIR).filter(f => /^flaky/.test(f));
    check('Retry after the failure completes the file under its own name, no partial leftovers', j && j.status === 'completed' && await settle('flaky.bin', expected(1048576), 8000) && leftovers.length === 1, { retry: rr, status: j && j.status, leftovers });

    r = await dl({ op: 'add', req: { url: `${F}/big.bin?size=6291456&rate=1500000`, source: 'manual' } });
    await until(r.job.id, x => x.status === 'active' && x.received > 200000);
    let p = await dl({ op: 'control', id: r.job.id, cmd: 'pause' });
    j = await until(r.job.id, x => x.status === 'paused');
    const at = j && j.received;
    await sleep(1500);
    const still = await job(r.job.id);
    check('Pause: status paused, no progress while paused', p.ok && j.status === 'paused' && Math.abs((still.received || 0) - at) < 65536, { p, at, later: still && still.received });
    p = await dl({ op: 'control', id: r.job.id, cmd: 'resume' });
    j = await until(r.job.id, x => x.status === 'completed', 30000);
    check('Resume continues and the file is intact', p.ok && j && j.status === 'completed' && await settle('big.bin', expected(6291456), 8000), { p, status: j && j.status });

    r = await dl({ op: 'add', req: { url: `${F}/cancel.bin?size=6291456&rate=800000`, source: 'manual' } });
    await until(r.job.id, x => x.status === 'active' && x.received > 0);
    await dl({ op: 'control', id: r.job.id, cmd: 'cancel' });
    j = await until(r.job.id, x => x.status === 'canceled');
    await sleep(800);
    check('Cancel: status canceled, no finished file', j && j.status === 'canceled' && onDisk('cancel.bin') === null, j && j.status);

    await dl({ op: 'setSettings', patch: { maxActive: 2 } });
    stats.maxActive = 0;
    const ids = [];
    for (let i = 0; i < 5; i++) ids.push((await dl({ op: 'add', req: { url: `${F}/c${i}.bin?size=400000&rate=300000`, source: 'manual' } })).job.id);
    let maxSeen = 0;
    const end = Date.now() + 30000;
    while (Date.now() < end) {
        const list = (await jobs()).filter(x => ids.includes(x.id));
        maxSeen = Math.max(maxSeen, list.filter(x => x.status === 'active').length);
        if (list.every(x => x.status === 'completed')) break;
        await sleep(150);
    }
    const all = (await jobs()).filter(x => ids.includes(x.id));
    check('Concurrency: never more than 2 active, all 5 complete', maxSeen <= 2 && maxSeen >= 1 && all.every(x => x.status === 'completed'), { maxSeen, statuses: all.map(x => x.status) });
    await dl({ op: 'setSettings', patch: { maxActive: 3 } });

    r = await dl({ op: 'add', req: { url: `${F}/small.bin#again`, source: 'manual' } });
    check('Duplicate by address: asks (same URL, fragment ignored)', !r.ok && r.ask && r.duplicate, r);
    r = await dl({ op: 'add', req: { url: `${F}/small.bin`, source: 'manual', duplicate: 'allow' } });
    j = r.ok && await until(r.job.id, x => x.status === 'completed');
    check('Duplicate allowed: kept both (browser numbered the new file)', j && j.status === 'completed' && j.filename !== 'small.bin' && /small/.test(j.filename), j && j.filename);

    r = await dl({ op: 'add', req: { url: `${F}/secret.bin?size=1024&token=abc123&v=2`, source: 'manual' } });
    j = await until(r.job.id, x => x.status === 'completed');
    check('Finished record has no token in its address', j && !/abc123/.test(JSON.stringify(j)) && /v=2/.test(j.url), j && j.url);

    for (const bad of ['javascript:alert(1)', 'file:///C:/Windows/win.ini', 'https://u:p@files.test/x'])
        check(`Refused: ${bad}`, (await dl({ op: 'add', req: { url: bad } })).ok === false);

    const idb = await t.call(() => new Promise((res) => { const q = indexedDB.open('marquis-downloads'); q.onsuccess = () => { const g = q.result.transaction('jobs').objectStore('jobs').getAll(); g.onsuccess = () => res(g.result.map(x => ({ status: x.status, hasCookie: /cookie/i.test(JSON.stringify(x)) }))); }; q.onerror = () => res(null); }));
    check('IndexedDB marquis-downloads holds the history (metadata only)', idb && idb.length >= 14 && idb.every(x => !x.hasCookie), idb && idb.length);

    // Worker/extension restart in the middle of a download: the record is matched to the browser's download again.
    if (which !== 'firefox') {
        r = await dl({ op: 'add', req: { url: `${F}/restart.bin?size=4194304&rate=700000`, source: 'manual' } });
        await until(r.job.id, x => x.status === 'active' && x.received > 0);
        const cdp = await t.browser.target().createCDPSession();
        const { targetInfos } = await cdp.send('Target.getTargets');
        const swInfo = targetInfos.find(x => x.type === 'service_worker' && x.url.startsWith(t.base));
        if (swInfo) await cdp.send('Target.closeTarget', { targetId: swInfo.targetId }).catch(() => {});
        await sleep(1500);
        j = await until(r.job.id, x => x.status === 'completed', 25000);
        check('Worker stopped mid-download: job reconciled and completed', j && j.status === 'completed' && await settle('restart.bin', expected(4194304), 8000), j && { status: j.status, error: j.error });
    }
} catch (e) {
    check('harness', false, String(e && e.stack || e));
}
await t.finish('downloads');
