// Download Manager Stage 6: the extension and the native engine over Native Messaging, in a real browser.
// node e2e_native.mjs chrome|brave|firefox
// Needs the engine built:  dotnet build native/engine -c Release -o dist/native/engine
// Registers the host for the test extension under HKCU (Chrome/Edge/Brave/Chromium/Vivaldi keys, or Mozilla) and removes
// every registration at the end (engine "uninstall"). Downloads land in profiles/native-root-<browser>.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { start, sleep } from './harness.mjs';
import { fileRoute, expected } from './dl_fixtures.mjs';

const which = process.argv[2] || 'chrome';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DLL = path.resolve(HERE, '../../dist/native/engine/MarquisDownloadEngine.dll');
const ROOT = path.join(HERE, 'profiles', `native-root-${which}`);
const DIR = path.join(HERE, 'profiles', `native-browser-${which}`);
for (const d of [ROOT, DIR]) { fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true }); }
const MB = 1024 * 1024;
const engineCli = (...args) => execFileSync('dotnet', [DLL, ...args], { encoding: 'utf8' });
const t = await start(which, (u, req, res) => {
    if (u.pathname === '/set-cookie') { res.setHeader('set-cookie', 'sid=1; Path=/; SameSite=Lax'); res.end('ok'); return; }
    if (u.pathname.startsWith('/files/members') && !/sid=1/.test(req.headers.cookie || '')) { res.statusCode = 403; res.end('sign in'); return; }
    return fileRoute(u, req, res);
}, { grant: ['downloads', 'nativeMessaging'], downloadDir: DIR });
const { check } = t;
// The engine resolves names itself (the browser's test host mapping and throwaway certificate do not apply to it).
const F = 'http://127.0.0.1:8765/files';
const dl = (msg) => t.call((m) => chrome.runtime.sendMessage({ action: 'dl', ...m }), msg);
const job = async (id) => (await dl({ op: 'snapshot' })).jobs.find(j => j.id === id);
const until = async (fn, ms = 30000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(300); } return v; };

try {
    const id = t.base.split('//')[1];
    const out = engineCli('install', ...(which === 'firefox' ? ['--firefox'] : ['--chrome-id', id]), '--root', ROOT);
    check('Engine install registers the host for this browser', /"ok":true/.test(out), out.trim());

    let r = await dl({ op: 'native', cmd: 'connect' });
    check('Extension connects to the engine (hello, protocol 1)', r.ok && r.native.status === 'connected' && r.native.capabilities.segmented, r.native);
    check('Snapshot reports the engine connected', (await dl({ op: 'snapshot' })).native.status === 'connected');
    await dl({ op: 'setSettings', patch: { backend: 'native', native: { profile: 'balanced', maxPerServer: 8 } } });

    // A ranged file from a server that limits each connection: the engine segments it.
    r = await dl({ op: 'add', req: { url: `${F}/engine.bin?size=${8 * MB}&rate=${MB}`, source: 'manual' } });
    check('New downloads go to the native engine', r.ok && r.job.backend === 'native', r.ok ? r.job.backend : r);
    let seenConns = 0;
    const done = await until(async () => { const j = await job(r.job.id); seenConns = Math.max(seenConns, j.connections || 0); return j.status === 'completed' && j; }, 60000);
    check('Engine download completes, SHA-256 from the engine matches the source', done && done.checksum && done.checksum.actual === expected(8 * MB) && fs.existsSync(path.join(ROOT, 'engine.bin')), done && { status: done.status, error: done.error });
    check('Progress reported several connections for one file', seenConns > 1, seenConns);

    // Pause and resume through the engine.
    r = await dl({ op: 'add', req: { url: `${F}/pausable.bin?size=${6 * MB}&rate=${MB}`, source: 'manual' } });
    await until(async () => (await job(r.job.id)).received > MB);
    await dl({ op: 'control', id: r.job.id, cmd: 'pause' });
    const paused = await until(async () => { const j = await job(r.job.id); return j.status === 'paused' && j; });
    check('Pause through the engine keeps a resumable part', paused && paused.resume.canResume, paused && paused.status);
    await dl({ op: 'control', id: r.job.id, cmd: 'resume' });
    const resumed = await until(async () => { const j = await job(r.job.id); return j.status === 'completed' && j; }, 60000);
    check('Resume through the engine completes the exact file', resumed && resumed.checksum.actual === expected(6 * MB));

    // A file that needs the site's cookie: the engine is refused, the browser downloads it.
    const c = await t.browser.newPage(); await c.goto('http://127.0.0.1:8765/set-cookie').catch(() => {}); await c.close();
    r = await dl({ op: 'add', req: { url: `${F}/members.bin?size=4000`, source: 'manual' } });
    const fb = await until(async () => { const j = await job(r.job.id); return j.status === 'completed' && j; }, 30000);
    check('Refused to the engine (needs sign-in): falls back to the browser and completes', fb && fb.backend === 'browser' && /refused the download engine/.test(fb.warning || '') && fs.existsSync(path.join(DIR, 'members.bin')), fb && { backend: fb.backend, warning: fb.warning });

    // Engine speed limit from Settings.
    await dl({ op: 'setSettings', patch: { native: { limitKBps: 512 } } });
    const t0 = Date.now();
    r = await dl({ op: 'add', req: { url: `${F}/limited.bin?size=${2 * MB}`, source: 'manual' } });
    await until(async () => (await job(r.job.id)).status === 'completed', 30000);
    const secs = (Date.now() - t0) / 1000;
    check('Speed limit set in the extension is enforced by the engine (2 MB at 512 KB/s ~ 4 s)', secs >= 3.2 && secs < 9, secs);
    await dl({ op: 'setSettings', patch: { native: { limitKBps: 0 } } });

    // Native scheduler: a job set to start in 10 s runs after the browser is gone.
    r = await dl({ op: 'add', req: { url: `${F}/night.bin?size=${MB}`, source: 'manual', startAt: Date.now() + 10000 } });
    check('Scheduled native job is waiting in the engine', r.ok && (await until(async () => (await job(r.job.id)).status === 'scheduled', 5000)));
    await t.browser.close();
    t.browser.close = async () => {};
    const ran = await until(async () => fs.existsSync(path.join(ROOT, 'night.bin')), 40000);
    check('Native scheduler started it with the browser closed', ran && (await import('node:crypto')).createHash('sha256').update(fs.readFileSync(path.join(ROOT, 'night.bin'))).digest('hex') === expected(MB));
} catch (e) {
    check('harness', false, String(e && e.stack || e));
}
try { engineCli('uninstall'); } catch (e) { console.warn('uninstall failed', e.message); }
await t.finish('native');
