// Marquis Download Manager service (background.js, importScripts after download_core.js and download_store.js).
// The one place downloads are created, started, paused, resumed, cancelled, retried, finished and recorded. Every
// entry point (popup, manager page, right-click, floating button, interception, Site Grabber, media panel) sends a
// request here; nothing else calls chrome.downloads.download for Marquis.
//
// Messages (extension pages)  { action: 'dl', op, ... } -> { ok, ... } | { ok: false, error }
//   snapshot | add { req } | addMany { reqs, common } | control { id, cmd: pause|resume|cancel|retry|remove|removeFile|show }
//   move { id, queueId?, priority?, before? } | setSettings { patch } | saveQueue { queue } | deleteQueue { id }
//   queueRun { id, running } | saveCategory { category } | deleteCategory { id } | clearHistory | permissionsChanged
//   pendingLinks { key } | native { cmd }
// Messages (content scripts, see download_capture.js)  { action: 'dl', op: 'capture', url, ... } | { op: 'bypass' }
// Live updates: runtime.connect({ name: 'downloads' }) gets { type: 'snapshot', ... } then { type: 'jobs', jobs }
// (changed jobs, at most 4 pushes a second), { type: 'removed', ids }, { type: 'state', queues, categories, settings }.
const DownloadService = (() => {
    const C = DownloadCore;
    const S = { ready: null, jobs: new Map(), queues: [], categories: [], settings: null };
    const ports = new Set();
    const samples = new Map();     // job id -> { t, bytes } for speed (memory only)
    const starting = new Map();    // url -> job id while chrome.downloads.download is in flight (tells our downloads from captured ones)
    let bypassUntil = 0;           // a modifier click asked the next browser download to be left alone
    const HISTORY_MAX = 5000;

    const dl = () => globalThis.chrome && chrome.downloads;
    const clone = (o) => JSON.parse(JSON.stringify(o));
    const isPage = (sender) => !!sender && String(sender.url || '').startsWith(chrome.runtime.getURL(''));

    function mergeSettings(saved) {
        const d = C.DEFAULT_SETTINGS, s = saved && typeof saved === 'object' ? saved : {};
        return { ...clone(d), ...s, intercept: { ...clone(d.intercept), ...(s.intercept || {}) }, native: { ...clone(d.native), ...(s.native || {}) } };
    }

    function load() {
        S.ready ||= (async () => {
            const [{ jobs, bad }, queues, cats, settings] = await Promise.all([DownloadStore.jobs(), DownloadStore.all('queues'), DownloadStore.all('categories'), DownloadStore.kvGet('settings')]);
            if (bad.length) console.warn(`Download Manager: ${bad.length} unreadable record(s) skipped`);
            S.settings = mergeSettings(settings);
            S.queues = queues.length ? queues : clone(C.DEFAULT_QUEUES);
            // Built-in categories always exist; stored copies keep the user's folder and extension edits.
            S.categories = [...C.DEFAULT_CATEGORIES.map(d => ({ ...clone(d), ...(cats.find(c => c.id === d.id) || {}), builtin: true })), ...cats.filter(c => !c.builtin && !C.DEFAULT_CATEGORIES.some(d => d.id === c.id))];
            if (!queues.length) await DownloadStore.put('queues', S.queues);
            const qids = new Set(S.queues.map(q => q.id));
            jobs.forEach(j => { if (!qids.has(j.queueId)) j.queueId = 'main'; S.jobs.set(j.id, j); });
            await reconcile();
            await syncSchedule().catch(() => {});
            // Native downloads keep running in the engine while the worker sleeps: catch up with them.
            if (typeof NativeBridge !== 'undefined' && S.settings.native.enabled && jobs.some(j => j.backend === 'native' && live(j))) NativeBridge.connect().catch(() => {});
        })().catch((e) => { S.ready = null; throw e; });
        return S.ready;
    }

    // ---------- persistence and live updates ----------
    const dirty = new Set();
    let pushTimer = null, writeTimer = null;
    // commit: state changes go to IndexedDB at once; progress (touch) at most every 2 s.
    async function commit(job) { S.jobs.set(job.id, job); dirty.add(job.id); schedulePush(); await DownloadStore.put('jobs', job); }
    function touch(job) {
        dirty.add(job.id); schedulePush();
        writeTimer ||= setTimeout(() => { writeTimer = null; DownloadStore.put('jobs', [...S.jobs.values()].filter(j => j.status === 'active')).catch(() => {}); }, 2000);
    }
    function schedulePush() {
        pushTimer ||= setTimeout(() => {
            pushTimer = null;
            const jobs = [...dirty].map(id => S.jobs.get(id)).filter(Boolean);
            dirty.clear();
            if (jobs.length) post({ type: 'jobs', jobs });
        }, 250);
    }
    const post = (msg) => ports.forEach(p => { try { p.postMessage(msg); } catch { ports.delete(p); } });
    const stateMsg = () => ({ type: 'state', queues: S.queues, categories: S.categories, settings: S.settings });

    async function permissions() {
        const has = (p) => chrome.permissions.contains({ permissions: [p] }).catch(() => false);
        const [downloads, open, native] = await Promise.all([has('downloads'), has('downloads.open'), has('nativeMessaging')]);
        return { downloads, open, native };
    }
    async function snapshot() {
        await load();
        return { ok: true, jobs: [...S.jobs.values()], queues: S.queues, categories: S.categories, settings: S.settings,
            permissions: await permissions(), native: typeof NativeBridge !== 'undefined' ? NativeBridge.state() : { status: 'absent' } };
    }

    // ---------- add ----------
    // Asks the server about the file once (HEAD, no cookies, 6 s): size, type, name and final address. Optional:
    // many servers refuse HEAD or need the page's cookies, and the browser's own download still works then.
    async function probe(url) {
        try {
            const res = await fetch(url, { method: 'HEAD', credentials: 'omit', redirect: 'follow', cache: 'no-store', signal: AbortSignal.timeout(6000) });
            if (!res.ok) return null;
            const len = Number(res.headers.get('content-length'));
            return { size: len > 0 ? len : null, mime: (res.headers.get('content-type') || '').split(';')[0].trim(), disposition: res.headers.get('content-disposition') || '',
                finalUrl: res.url && res.url !== url ? res.url : '', ranges: /bytes/i.test(res.headers.get('accept-ranges') || ''),
                etag: res.headers.get('etag') || '', lastModified: res.headers.get('last-modified') || '' };
        } catch { return null; }
    }

    const live = (j) => ['queued', 'scheduled', 'active', 'paused'].includes(j.status);

    // req: DownloadCore.createJob request + { duplicate?: 'ask'|'skip'|'allow', noProbe?, interactive? }
    async function add(req = {}) {
        await load();
        const { job, error } = C.createJob(req, { categories: S.categories, settings: S.settings });
        if (error) return { ok: false, error };
        if (job.backend === 'native' && typeof NativeBridge !== 'undefined' && S.settings.native.enabled && !NativeBridge.ready()) await NativeBridge.connect();
        if (job.backend === 'native' && !(typeof NativeBridge !== 'undefined' && NativeBridge.ready())) job.backend = 'browser';
        if (job.backend === 'native' && Number(req.startAt) > Date.now()) job.scheduledAt = Number(req.startAt); // native scheduler: runs with the browser closed
        if (job.backend === 'browser' && !dl()) return { ok: false, needsPermission: true, error: 'Marquis needs permission to manage downloads. Open the Download Manager and choose Allow.' };
        if (!S.queues.some(q => q.id === job.queueId)) job.queueId = 'main';
        const dup = [...S.jobs.values()].find(j => j.dedupeKey === job.dedupeKey && (live(j) || j.status === 'completed'));
        const policy = req.duplicate || S.settings.duplicate;
        if (dup && (live(dup) || policy !== 'allow')) {
            const what = live(dup) ? 'is already in the download list' : 'was already downloaded';
            if (live(dup) || policy === 'skip' || !req.interactive) return { ok: false, duplicate: dup.id, error: `${dup.filename} ${what}.` };
            return { ok: false, ask: true, duplicate: dup.id, existing: dup, error: `${dup.filename} ${what}.` };
        }
        let named = !!req.filename;
        if (!req.noProbe && job.size == null) {
            const p = await probe(job.url);
            named ||= !!(p && p.disposition); // Firefox names by the URL unless told: pass the server's name on
            if (p) {
                if (!req.filename && p.disposition) job.filename = C.filenameFrom({ url: job.url, disposition: p.disposition, mime: p.mime });
                else if (!C.extOf(job.filename) && p.mime) job.filename = C.filenameFrom({ url: job.url, name: job.filename, mime: p.mime });
                Object.assign(job, { size: p.size, mime: job.mime || p.mime, finalUrl: p.finalUrl, ext: C.extOf(job.filename) });
                job.resume = { canResume: p.ranges && !!(p.etag || p.lastModified), etag: p.etag, lastModified: p.lastModified };
                job.category = C.classify(job, S.categories);
            }
        }
        job.conflict = ['uniquify', 'overwrite'].includes(req.conflict) ? req.conflict : S.settings.conflict;
        job.target = targetPath(job, named);
        job.position = Date.now() + Math.random();
        if (req.paused) { job.status = 'paused'; job.pausedBy = 'user'; } // "Add paused": waits until the user resumes it
        await commit(job);
        pump();
        return { ok: true, job };
    }

    async function addMany(reqs = [], common = {}) {
        const added = [], skipped = [];
        const few = reqs.length <= 5;
        for (const r of reqs.slice(0, 2000)) {
            const res = await add({ ...common, ...r, noProbe: common.noProbe ?? !few, duplicate: common.duplicate || (r.duplicate) || 'skip' });
            if (res.ok) added.push(res.job.id); else skipped.push({ url: r.url, error: res.error });
            if (res.needsPermission) return { ok: false, needsPermission: true, error: res.error, added, skipped };
        }
        return { ok: true, added: added.length, skipped };
    }

    // Relative path under the browser's download folder, or '' to let the browser name the file (it reads
    // Content-Disposition and the MIME type itself). The downloads API cannot write outside that folder.
    function targetPath(job, named) {
        const cat = S.categories.find(c => c.id === job.category);
        const dir = [S.settings.categoryFolders && cat ? C.safeSubdir(cat.folder || cat.name) : '', job.subdir].filter(Boolean).join('/');
        return dir || named ? [dir, job.filename].filter(Boolean).join('/') : '';
    }

    // ---------- queue pump ----------
    let pumping = false, pumpAgain = false;
    async function pump() {
        if (pumping) { pumpAgain = true; return; }
        pumping = true;
        try {
            do {
                pumpAgain = false;
                const jobs = [...S.jobs.values()];
                let active = jobs.filter(j => j.status === 'active').length;
                const order = [...S.queues].sort((a, b) => (a.kind === 'priority' ? -1 : 0) - (b.kind === 'priority' ? -1 : 0) || (a.order ?? 9) - (b.order ?? 9));
                for (const q of order) {
                    if (!q.running) continue;
                    let inQueue = jobs.filter(j => j.queueId === q.id && j.status === 'active').length;
                    const waiting = jobs.filter(j => j.queueId === q.id && j.status === 'queued').sort((a, b) => b.priority - a.priority || (a.position ?? a.createdAt) - (b.position ?? b.createdAt));
                    for (const j of waiting) {
                        if (active >= S.settings.maxActive || inQueue >= Math.max(1, q.concurrency || 1)) break;
                        if (await start(j)) { active++; inQueue++; }
                    }
                }
            } while (pumpAgain);
        } finally { pumping = false; }
    }

    async function start(job) {
        if (job.backend === 'native' && typeof NativeBridge !== 'undefined' && NativeBridge.ready()) return NativeBridge.start(job);
        if (job.backend === 'native') job.backend = 'browser';
        if (!dl()) { await fail(job, 'PERMISSION', 'Marquis no longer has permission to manage downloads.'); return false; }
        starting.set(job.url, job.id);
        try {
            const opts = { url: job.url, conflictAction: job.conflict === 'overwrite' ? 'overwrite' : 'uniquify', saveAs: false };
            if (job.target) opts.filename = job.target;
            let id;
            try { id = await dl().download(opts); }
            catch (e) {
                if (!opts.filename || !/filename/i.test(String(e && e.message))) throw e;
                delete opts.filename; // the browser refused the name (reserved extension, length): let it choose
                id = await dl().download(opts);
            }
            Object.assign(job, { browserId: id, status: 'active', startedAt: Date.now(), completedAt: null, error: null, received: 0, speed: 0, eta: null });
            samples.delete(job.id);
            await commit(job);
            ensurePoll();
            return true;
        } catch (e) {
            await fail(job, 'START', (e && e.message) || String(e));
            return false;
        } finally { starting.delete(job.url); }
    }

    // ---------- browser backend: progress ----------
    let pollTimer = null;
    function ensurePoll() { pollTimer ||= setInterval(poll, 1000); }
    async function poll() {
        const act = [...S.jobs.values()].filter(j => j.backend === 'browser' && j.status === 'active' && j.browserId != null);
        if (!act.length || !dl()) { clearInterval(pollTimer); pollTimer = null; return; }
        const items = await dl().search({ state: 'in_progress' }).catch(() => []);
        const byId = new Map(items.map(i => [i.id, i]));
        for (const j of act) {
            const item = byId.get(j.browserId) || (await dl().search({ id: j.browserId }).catch(() => []))[0];
            if (item) await applyItem(j, item); else await fail(j, 'LOST', 'The browser no longer lists this download.');
        }
    }

    const REASONS = {
        NETWORK_FAILED: 'Network failure', NETWORK_TIMEOUT: 'The server stopped answering', NETWORK_DISCONNECTED: 'The connection dropped',
        NETWORK_SERVER_DOWN: 'The server is unreachable', SERVER_FAILED: 'The server failed', SERVER_BAD_CONTENT: 'The server refused the file (the link may have expired)',
        SERVER_UNAUTHORIZED: 'The server needs you to sign in', SERVER_FORBIDDEN: 'The server refused access (the link may have expired)', SERVER_UNREACHABLE: 'The server is unreachable',
        SERVER_CONTENT_LENGTH_MISMATCH: 'The file arrived incomplete', SERVER_NO_RANGE: 'The server cannot continue a partial download', SERVER_CROSS_ORIGIN_REDIRECT: 'The server redirected to another site',
        FILE_ACCESS_DENIED: 'The download folder is not writable', FILE_NO_SPACE: 'The disk is full', FILE_NAME_TOO_LONG: 'The file name is too long', FILE_TOO_LARGE: 'The file is too large for the disk',
        FILE_VIRUS_INFECTED: 'Blocked by the antivirus', FILE_BLOCKED: 'Blocked by the browser', FILE_SECURITY_CHECK_FAILED: 'The security check failed', FILE_TRANSIENT_ERROR: 'A temporary disk error',
        FILE_HASH_MISMATCH: 'The file did not match its expected hash', FILE_SAME_AS_SOURCE: 'The file would overwrite its source', FILE_FAILED: 'Saving the file failed',
        CRASH: 'The browser closed during the download', USER_SHUTDOWN: 'The browser closed during the download', USER_CANCELED: 'Cancelled'
    };

    async function applyItem(job, item) {
        const now = Date.now();
        const total = item.totalBytes > 0 ? item.totalBytes : (item.fileSize > 0 ? item.fileSize : null);
        const s = samples.get(job.id);
        if (s && now - s.t >= 500) {
            const inst = Math.max(0, (item.bytesReceived - s.bytes) * 1000 / (now - s.t));
            job.speed = job.speed ? job.speed * 0.6 + inst * 0.4 : inst;
        }
        if (!s || now - s.t >= 500) samples.set(job.id, { t: now, bytes: item.bytesReceived });
        Object.assign(job, { received: item.bytesReceived, finalUrl: item.finalUrl || job.finalUrl, path: item.filename || job.path, mime: item.mime || job.mime });
        if (total) {
            if (job.size && job.size !== total && item.state !== 'complete') job.warning = `The server first announced ${C.fmtBytes(job.size)}, the download reports ${C.fmtBytes(total)}.`;
            job.size = total;
        }
        // The browser's final name (numbered, or from the server) once it has a file; a failed start keeps ours.
        if (item.filename && (item.state === 'complete' || item.bytesReceived > 0)) { const base = item.filename.split(/[\\/]/).pop(); if (base) { job.filename = base; job.ext = C.extOf(base); } }
        job.eta = job.speed > 0 && job.size ? (job.size - job.received) / job.speed : null;
        job.resume = { ...job.resume, canResume: !!item.canResume };
        if (item.state === 'complete') return complete(job, item);
        // Firefox reports a paused download as state "interrupted" with paused: true.
        if (item.paused && job.status !== 'paused') { job.status = 'paused'; job.speed = 0; job.eta = null; await commit(job); return pump(); }
        if (item.paused) return touch(job);
        if (item.state === 'interrupted') {
            if (item.error === 'USER_CANCELED') return finishCanceled(job);
            return fail(job, item.error || 'FAILED', REASONS[item.error] || `Failed (${item.error || 'unknown'})`, !!item.canResume);
        }
        if (job.status === 'paused') { job.status = 'active'; await commit(job); return ensurePoll(); }
        touch(job);
    }

    async function complete(job, item) {
        const saved = item && item.fileSize > 0 ? item.fileSize : job.received;
        if (job.size && saved && saved !== job.size) job.warning = `Saved ${C.fmtBytes(saved)}, the server announced ${C.fmtBytes(job.size)}.`;
        Object.assign(job, { status: 'completed', completedAt: Date.now(), received: saved || job.received, size: saved || job.size, speed: 0, eta: null, error: null });
        redact(job);
        await commit(job);
        await DownloadStore.addStat(job).catch(() => {});
        const s = S.settings;
        if (s.notifyComplete && !s.silent && !(job.source === 'grabber' && queueBusy(job.queueId))) {
            notifyFn({ id: `dl_${job.id}`, source: 'downloads', level: 'success', title: 'Download complete', message: job.filename, silent: ports.size > 0 });
        }
        await trimHistory();
        queueDone(job.queueId);
        pump();
    }

    // One notice when a queue that had work runs out of it (IDM-style "queue finished"), unless silent.
    function queueDone(qid) {
        const q = S.queues.find(x => x.id === qid);
        const rest = [...S.jobs.values()].filter(j => j.queueId === qid);
        if (!q || rest.some(j => j.status === 'active' || j.status === 'queued') || S.settings.silent) return;
        const done = rest.filter(j => j.status === 'completed' && j.completedAt > Date.now() - 6 * 3600e3).length;
        const failed = rest.filter(j => j.status === 'failed').length;
        if (done + failed > 1) notifyFn({ id: `dlq_${qid}`, source: 'downloads', level: failed ? 'error' : 'success', title: `Queue ${q.name} finished`,
            message: `${done} completed${failed ? `, ${failed} failed` : ''}.`, silent: ports.size > 0 });
    }

    async function finishCanceled(job) {
        Object.assign(job, { status: 'canceled', speed: 0, eta: null, completedAt: Date.now() });
        redact(job);
        await commit(job);
        pump();
    }

    async function fail(job, code, message, canResume = false) {
        Object.assign(job, { status: 'failed', error: { code: String(code), message: String(message) }, speed: 0, eta: null });
        job.resume = { ...job.resume, canResume: !!canResume && (job.backend === 'native' || job.browserId != null) };
        await commit(job);
        await DownloadStore.addStat(job).catch(() => {});
        if (S.settings.notifyFail && !S.settings.silent) notifyFn({ id: `dl_${job.id}`, source: 'downloads', level: 'error', title: 'Download failed', message: `${job.filename}: ${message}`, silent: ports.size > 0 });
        pump();
    }

    const queueBusy = (qid) => [...S.jobs.values()].some(j => j.queueId === qid && (j.status === 'active' || j.status === 'queued'));
    // Finished records keep no signed or token parameters (the address has done its job).
    function redact(job) { job.url = C.redactUrl(job.url) || job.url; job.originalUrl = C.redactUrl(job.originalUrl) || job.originalUrl; job.finalUrl = job.finalUrl ? C.redactUrl(job.finalUrl) : ''; }
    const notifyFn = (e) => { if (typeof notify === 'function') notify(e); };

    async function trimHistory() {
        const done = [...S.jobs.values()].filter(j => !live(j)).sort((a, b) => (a.completedAt || a.createdAt) - (b.completedAt || b.createdAt));
        const extra = done.slice(0, Math.max(0, done.length - HISTORY_MAX)).map(j => j.id);
        if (!extra.length) return;
        extra.forEach(id => S.jobs.delete(id));
        await DownloadStore.del('jobs', extra);
        post({ type: 'removed', ids: extra });
    }

    // After a worker or browser restart: jobs that were active are matched to the browser's list again.
    async function reconcile() {
        const act = [...S.jobs.values()].filter(j => j.backend === 'browser' && (j.status === 'active' || j.status === 'paused') && j.browserId != null);
        if (!act.length) return;
        if (!dl()) { for (const j of act) await fail(j, 'PERMISSION', 'Permission to manage downloads was removed.'); return; }
        for (const j of act) {
            const [item] = await dl().search({ id: j.browserId }).catch(() => []);
            if (!item) await fail(j, 'LOST', 'The browser no longer lists this download (its list was cleared).');
            else await applyItem(j, item);
        }
        if ([...S.jobs.values()].some(j => j.status === 'active' && j.backend === 'browser')) ensurePoll();
    }

    // ---------- browser events ----------
    function attachBrowserListeners() {
        if (!dl() || attachBrowserListeners.done) return;
        attachBrowserListeners.done = true;
        dl().onChanged.addListener(async (delta) => {
            await load();
            const job = [...S.jobs.values()].find(j => j.backend === 'browser' && j.browserId === delta.id);
            if (!job || !live(job)) return;
            const [item] = await dl().search({ id: delta.id }).catch(() => []);
            if (item) await applyItem(job, item);
        });
        dl().onErased.addListener(async (id) => {
            await load();
            const job = [...S.jobs.values()].find(j => j.backend === 'browser' && j.browserId === id);
            if (!job) return;
            if (live(job)) await finishCanceled(job); else { job.browserId = null; await commit(job); }
        });
        dl().onCreated.addListener((item) => { onBrowserDownload(item).catch(e => console.warn('Download capture failed:', e)); });
    }

    // A download the browser started on its own (a link the user clicked, a page's script). Marquis adopts it into
    // its list (queue, category, history, notifications) when the capture rules match; the transfer stays the
    // browser's, so nothing about it is restarted or redirected.
    async function onBrowserDownload(item) {
        await load();
        if (starting.has(item.url) || starting.has(item.finalUrl) || [...S.jobs.values()].some(j => j.browserId === item.id && j.backend === 'browser')) return;
        if (Date.now() < bypassUntil) { bypassUntil = 0; return; }
        if (!C.intercepts(item, S.settings)) return;
        const { job, error } = C.createJob({ url: item.finalUrl || item.url, mime: item.mime, size: item.totalBytes > 0 ? item.totalBytes : null, referrer: item.referrer, source: 'intercept' },
            { categories: S.categories, settings: S.settings });
        if (error) return;
        const name = String(item.filename || '').split(/[\\/]/).pop();
        Object.assign(job, { backend: 'browser', browserId: item.id, status: 'active', startedAt: Date.now(), position: Date.now(), filename: name || job.filename });
        job.category = C.classify(job, S.categories);
        await commit(job);
        ensurePoll();
    }

    // ---------- controls ----------
    async function control(id, cmd) {
        await load();
        const job = S.jobs.get(id);
        if (!job) return { ok: false, error: 'No such download' };
        if (job.backend === 'native' && typeof NativeBridge !== 'undefined' && ['pause', 'resume', 'cancel', 'retry', 'show'].includes(cmd) && job.status !== 'queued') return NativeBridge.control(job, cmd);
        const d = dl();
        try {
            if (cmd === 'pause') {
                if (job.status === 'queued') { job.status = 'paused'; await commit(job); return { ok: true }; }
                if (job.status !== 'active') return { ok: false, error: 'Only a running download can be paused' };
                await d.pause(job.browserId);
                Object.assign(job, { status: 'paused', speed: 0, eta: null, pausedBy: 'user' });
                await commit(job); pump();
                return { ok: true };
            }
            if (cmd === 'resume' || cmd === 'retry') {
                if (job.status === 'paused' && job.browserId == null) { job.status = 'queued'; await commit(job); pump(); return { ok: true }; }
                const [item] = job.browserId != null && d ? await d.search({ id: job.browserId }) : [];
                // Resume continues the partial file; Retry always starts over (a server without Range support
                // can make the browser's own resume fail again, while a fresh start works).
                if (cmd === 'resume' && item && item.canResume && (job.status === 'paused' || job.status === 'failed')) {
                    await d.resume(job.browserId);
                    Object.assign(job, { status: 'active', error: null });
                    await commit(job); ensurePoll();
                    return { ok: true, resumed: true };
                }
                if (cmd === 'resume' && job.status === 'paused' && item && item.state === 'in_progress') return { ok: false, error: 'The browser cannot continue this download. Use Retry to start it again.' };
                if (!live(job) || job.status === 'paused' || job.status === 'failed') {
                    // Drop the old attempt first: Firefox keeps a placeholder and a .part file for a failed download
                    // until it is cancelled, and the new attempt would otherwise be saved as "name(1).ext".
                    if (item && job.status !== 'completed') { await d.cancel(job.browserId).catch(() => {}); await d.erase({ id: job.browserId }).catch(() => {}); }
                    if (job.url !== job.originalUrl && job.originalUrl) job.url = job.originalUrl;
                    Object.assign(job, { status: 'queued', browserId: null, received: 0, error: null, warning: '', completedAt: null });
                    await commit(job); pump();
                    return { ok: true, restarted: true };
                }
                return { ok: false, error: 'Nothing to resume' };
            }
            if (cmd === 'cancel') {
                if (job.browserId != null && (job.status === 'active' || job.status === 'paused')) await d.cancel(job.browserId).catch(() => {});
                if (live(job)) await finishCanceled(job);
                return { ok: true };
            }
            if (cmd === 'remove') {
                if (live(job) && job.backend === 'native' && typeof NativeBridge !== 'undefined') await NativeBridge.control(job, 'cancel');
                if (live(job) && job.browserId != null) await d.cancel(job.browserId).catch(() => {});
                S.jobs.delete(id);
                await DownloadStore.del('jobs', id);
                post({ type: 'removed', ids: [id] });
                pump();
                return { ok: true };
            }
            if (cmd === 'removeFile') { // the page asked twice; deletes the saved file, keeps the record
                if (job.status !== 'completed' || job.browserId == null) return { ok: false, error: 'Only a finished download still in the browser list can be deleted from disk' };
                await d.removeFile(job.browserId);
                job.warning = 'File deleted from disk.';
                await commit(job);
                return { ok: true };
            }
            if (cmd === 'show') {
                if (job.browserId == null) return { ok: false, error: 'The browser no longer lists this file' };
                d.show(job.browserId);
                return { ok: true };
            }
        } catch (e) { return { ok: false, error: (e && e.message) || String(e) }; }
        return { ok: false, error: `Unknown command ${cmd}` };
    }

    // Fields the user may change on a record: description, category, expected SHA-256, and the result of a check
    // the page ran on a file the user picked (the page hashes it; nothing is read from disk by the extension).
    async function edit(id, patch = {}) {
        await load();
        const job = S.jobs.get(id);
        if (!job) return { ok: false, error: 'No such download' };
        if (typeof patch.description === 'string') job.description = patch.description.slice(0, 500);
        if (patch.category && S.categories.some(c => c.id === patch.category)) job.category = patch.category;
        if (patch.expected !== undefined) {
            const e = String(patch.expected || '').trim().toLowerCase();
            if (e && !/^[a-f0-9]{64}$/.test(e)) return { ok: false, error: 'A SHA-256 checksum is 64 hexadecimal characters' };
            job.checksum = e ? { algo: 'sha256', expected: e, actual: job.checksum?.actual || '', verified: job.checksum?.actual ? job.checksum.actual === e : null } : (job.checksum?.actual ? { ...job.checksum, expected: '', verified: null } : null);
        }
        if (patch.actual !== undefined && /^[a-f0-9]{64}$/.test(String(patch.actual))) {
            const expected = job.checksum?.expected || '';
            job.checksum = { algo: 'sha256', expected, actual: String(patch.actual), verified: expected ? expected === patch.actual : null, file: String(patch.file || '').slice(0, 200), size: Number(patch.size) || null };
        }
        await commit(job);
        return { ok: true, job };
    }

    async function move({ id, queueId, priority, before }) {
        await load();
        const job = S.jobs.get(id);
        if (!job) return { ok: false, error: 'No such download' };
        if (queueId && S.queues.some(q => q.id === queueId)) job.queueId = queueId;
        if ([0, 1, 2].includes(priority)) job.priority = priority;
        if (before !== undefined) { // place before another job in the same queue (null = last)
            const list = [...S.jobs.values()].filter(j => j.queueId === job.queueId && j.id !== id && j.status === 'queued').sort((a, b) => (a.position ?? a.createdAt) - (b.position ?? b.createdAt));
            const i = before ? list.findIndex(j => j.id === before) : -1;
            const prev = i > 0 ? list[i - 1].position ?? list[i - 1].createdAt : (i === 0 ? (list[0].position ?? list[0].createdAt) - 1000 : null);
            const next = i >= 0 ? list[i].position ?? list[i].createdAt : null;
            job.position = i < 0 ? (list.length ? (list[list.length - 1].position ?? 0) + 1000 : Date.now()) : (prev + next) / 2;
        }
        await commit(job);
        pump();
        return { ok: true };
    }

    // ---------- settings, queues, categories ----------
    const clampInt = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
    const hosts = (list) => [...new Set((Array.isArray(list) ? list : String(list || '').split(/[\s,]+/)).map(h => C.hostOf(/^https?:/i.test(h) ? h : `https://${String(h).trim().replace(/^\*\./, '')}`)).filter(Boolean))].slice(0, 500);

    async function setSettings(patch = {}) {
        await load();
        const s = mergeSettings({ ...S.settings, ...patch, intercept: { ...S.settings.intercept, ...(patch.intercept || {}) }, native: { ...S.settings.native, ...(patch.native || {}) } });
        s.maxActive = clampInt(s.maxActive, 1, 10, 3);
        s.conflict = ['uniquify', 'overwrite'].includes(s.conflict) ? s.conflict : 'uniquify';
        s.duplicate = ['ask', 'skip', 'allow'].includes(s.duplicate) ? s.duplicate : 'ask';
        s.backend = s.backend === 'native' && typeof NativeBridge !== 'undefined' && NativeBridge.ready() ? 'native' : 'browser';
        s.floatingExclude = hosts(s.floatingExclude);
        s.intercept.exts = [...new Set((Array.isArray(s.intercept.exts) ? s.intercept.exts : String(s.intercept.exts).split(/[\s,]+/)).map(e => String(e).toLowerCase().replace(/^\./, '')).filter(e => /^[a-z0-9]{1,10}$/.test(e)))].slice(0, 200);
        s.intercept.minSizeKB = clampInt(s.intercept.minSizeKB, 0, 10485760, 0);
        s.intercept.excludeSites = hosts(s.intercept.excludeSites);
        s.intercept.excludeUrls = (Array.isArray(s.intercept.excludeUrls) ? s.intercept.excludeUrls : String(s.intercept.excludeUrls || '').split(/\n/)).map(x => String(x).trim()).filter(Boolean).slice(0, 200);
        s.native.limitKBps = clampInt(s.native.limitKBps, 0, 10485760, 0);
        s.native.maxPerServer = clampInt(s.native.maxPerServer, 1, 16, 8);
        s.native.profile = ['balanced', 'max', 'low'].includes(s.native.profile) ? s.native.profile : 'balanced';
        S.settings = s;
        await DownloadStore.kvSet('settings', s);
        await applySideEffects();
        if (typeof NativeBridge !== 'undefined' && NativeBridge.ready()) NativeBridge.pushSettings(s).catch(() => {});
        post(stateMsg());
        pump();
        return { ok: true, settings: s };
    }

    async function saveQueue(q = {}) {
        await load();
        const existing = S.queues.find(x => x.id === q.id);
        const name = String(q.name || existing?.name || '').trim().slice(0, 40);
        if (!name) return { ok: false, error: 'Give the queue a name' };
        const next = { ...(existing || { id: `q_${Date.now().toString(36)}`, kind: 'custom', running: true, order: 5 + S.queues.length }), name, concurrency: clampInt(q.concurrency ?? existing?.concurrency, 1, 10, 2) };
        if (q.schedule || next.kind === 'scheduled' || existing?.schedule) {
            const sc = { ...(existing?.schedule || {}), ...(q.schedule || {}) };
            const hm = (v, d) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v)) ? String(v) : d);
            next.schedule = { enabled: !!sc.enabled, start: hm(sc.start, '02:00'), stop: sc.stop ? hm(sc.stop, '') : '', days: (Array.isArray(sc.days) ? sc.days : [0, 1, 2, 3, 4, 5, 6]).map(Number).filter(d => d >= 0 && d <= 6) };
        }
        if (typeof q.running === 'boolean') next.running = q.running;
        S.queues = existing ? S.queues.map(x => (x.id === next.id ? next : x)) : [...S.queues, next];
        await DownloadStore.put('queues', next);
        await syncSchedule();
        post(stateMsg());
        pump();
        return { ok: true, queue: next };
    }

    async function deleteQueue(id) {
        await load();
        const q = S.queues.find(x => x.id === id);
        if (!q || q.kind !== 'custom') return { ok: false, error: 'Built-in queues cannot be deleted' };
        for (const j of S.jobs.values()) if (j.queueId === id) { j.queueId = 'main'; await commit(j); }
        S.queues = S.queues.filter(x => x.id !== id);
        await DownloadStore.del('queues', id);
        await syncSchedule();
        post(stateMsg());
        pump();
        return { ok: true };
    }

    // Stopping a queue pauses its running downloads (only those the browser can continue; the others finish) and
    // starts nothing new; starting it again resumes what it paused.
    async function queueRun(id, running) {
        await load();
        const q = S.queues.find(x => x.id === id);
        if (!q) return { ok: false, error: 'No such queue' };
        q.running = !!running;
        await DownloadStore.put('queues', q);
        let kept = 0;
        for (const j of [...S.jobs.values()].filter(j => j.queueId === id)) {
            if (!running && j.status === 'active') {
                const res = await control(j.id, 'pause').catch(() => ({ ok: false }));
                if (res.ok) { j.pausedBy = 'queue'; await commit(j); } else kept++;
            }
            if (running && j.status === 'paused' && j.pausedBy === 'queue') { j.pausedBy = ''; await control(j.id, 'resume'); }
        }
        post(stateMsg());
        pump();
        return { ok: true, kept };
    }

    async function saveCategory(c = {}) {
        await load();
        const existing = S.categories.find(x => x.id === c.id);
        const list = (v) => (Array.isArray(v) ? v : String(v || '').split(/[\s,]+/)).map(x => String(x).trim().toLowerCase().replace(/^\./, '')).filter(Boolean).slice(0, 200);
        const name = String(c.name || existing?.name || '').trim().slice(0, 40);
        if (!name) return { ok: false, error: 'Give the category a name' };
        const next = { ...(existing || { id: `c_${Date.now().toString(36)}`, icon: 'bi-folder', builtin: false }), name: existing?.builtin ? existing.name : name,
            folder: C.safeSubdir(c.folder ?? existing?.folder ?? name) || C.safeSubdir(name), exts: list(c.exts ?? existing?.exts).filter(e => /^[a-z0-9]{1,10}$/.test(e)),
            mimes: list(c.mimes ?? existing?.mimes), sites: existing?.builtin ? [] : hosts(c.sites ?? existing?.sites), pattern: existing?.builtin ? '' : String(c.pattern ?? existing?.pattern ?? '').trim().slice(0, 100) };
        S.categories = existing ? S.categories.map(x => (x.id === next.id ? next : x)) : [...S.categories, next];
        await DownloadStore.put('categories', next);
        post(stateMsg());
        return { ok: true, category: next };
    }

    async function deleteCategory(id) {
        await load();
        const c = S.categories.find(x => x.id === id);
        if (!c || c.builtin) return { ok: false, error: 'Built-in categories cannot be deleted' };
        S.categories = S.categories.filter(x => x.id !== id);
        await DownloadStore.del('categories', id);
        for (const j of S.jobs.values()) if (j.category === id) { j.category = C.classify(j, S.categories); await commit(j); }
        post(stateMsg());
        return { ok: true };
    }

    async function clearHistory() {
        await load();
        const ids = [...S.jobs.values()].filter(j => j.status === 'completed' || j.status === 'canceled').map(j => j.id);
        ids.forEach(id => S.jobs.delete(id));
        await DownloadStore.del('jobs', ids);
        post({ type: 'removed', ids });
        return { ok: true, removed: ids.length };
    }

    // ---------- extension scheduler ----------
    // A queue with an enabled schedule starts at its start time on the chosen days and stops at its stop time
    // (local time), through chrome.alarms. This scheduler runs only while the browser runs; an alarm that came due
    // while it was closed fires once when it opens again. (The native engine has its own scheduler.)
    async function syncSchedule() {
        if (!chrome.alarms) return;
        const have = (await chrome.alarms.getAll()).filter(a => a.name.startsWith('dlq_'));
        const want = new Map();
        for (const q of S.queues) {
            const sc = q.schedule;
            if (!sc || !sc.enabled) continue;
            const start = C.nextAt(sc.start, sc.days), stop = sc.stop ? C.nextAt(sc.stop, [0, 1, 2, 3, 4, 5, 6]) : null;
            if (start) want.set(`dlq_start_${q.id}`, start);
            if (stop) want.set(`dlq_stop_${q.id}`, stop);
        }
        for (const a of have) if (!want.has(a.name)) await chrome.alarms.clear(a.name);
        for (const [name, when] of want) {
            const a = have.find(x => x.name === name);
            if (a && (a.scheduledTime <= Date.now() + 1000 || Math.abs(a.scheduledTime - when) < 1000)) continue; // due now, or unchanged
            chrome.alarms.create(name, { when });
        }
    }
    async function onAlarm(alarm) {
        const m = /^dlq_(start|stop)_(.+)$/.exec(alarm.name);
        if (!m) return;
        await load();
        if (S.queues.some(q => q.id === m[2] && q.schedule && q.schedule.enabled)) await queueRun(m[2], m[1] === 'start');
        await chrome.alarms.clear(alarm.name);
        await syncSchedule();
    }

    // Context menus and the floating-button script follow the settings and the downloads permission (see capture
    // section below); defined later in this file.
    async function applySideEffects() { await syncMenus(); await syncCaptureScript(); }

    // ---------- capture: right-click menus ----------
    const HTTP = ['http://*/*', 'https://*/*'];
    const MENUS = [
        { id: 'mqdl-link', title: 'Download link with Marquis', contexts: ['link'], targetUrlPatterns: HTTP },
        { id: 'mqdl-image', title: 'Download image with Marquis', contexts: ['image'], targetUrlPatterns: HTTP },
        { id: 'mqdl-media', title: 'Download media file with Marquis', contexts: ['video', 'audio'], targetUrlPatterns: HTTP },
        { id: 'mqdl-selection', title: 'Download links in the selection with Marquis', contexts: ['selection'] },
        { id: 'mqdl-page', title: 'Choose links on this page to download…', contexts: ['page'] },
        { id: 'mqdl-grab', title: 'Grab files from this site with Marquis…', contexts: ['page'] }
    ];
    let menuChain = Promise.resolve();
    function syncMenus() {
        menuChain = menuChain.then(async () => {
            if (!chrome.contextMenus) return;
            await chrome.contextMenus.removeAll();
            if (!S.settings.contextMenu || !dl()) return;
            for (const m of MENUS) {
                await new Promise((resolve) => chrome.contextMenus.create({ ...m, documentUrlPatterns: HTTP }, () => { void chrome.runtime.lastError; resolve(); }));
            }
        }).catch(e => console.warn('Download menus:', e));
        return menuChain;
    }

    async function onMenu(info, tab) {
        await load();
        const referrer = info.frameUrl || info.pageUrl || (tab && tab.url) || '';
        if (info.menuItemId === 'mqdl-link') return captureOne({ url: info.linkUrl, referrer, source: 'context', description: info.selectionText || '' });
        if (info.menuItemId === 'mqdl-image' || info.menuItemId === 'mqdl-media') return captureOne({ url: info.srcUrl, referrer, source: 'context' });
        if (info.menuItemId === 'mqdl-grab') return openPage(`site_grabber.html?url=${encodeURIComponent(info.pageUrl || '')}`);
        if (info.menuItemId === 'mqdl-selection' || info.menuItemId === 'mqdl-page') {
            const selection = info.menuItemId === 'mqdl-selection';
            const links = await pageLinks(tab, info.frameId, selection).catch(() => null);
            const found = links && links.length ? links : (selection ? (typeof MarquisUrlList !== 'undefined' ? MarquisUrlList.extract(info.selectionText || '') : []).map(url => ({ url, text: '' })) : []);
            if (!found.length) return notifyFn({ id: 'dl_nolinks', source: 'downloads', level: 'info', title: 'No downloadable links', message: selection ? 'The selection has no web links.' : 'This page has no web links.' });
            if (selection && found.length === 1) return captureOne({ url: found[0].url, referrer, source: 'selection' });
            return openPicker(found, referrer, selection ? 'selection' : 'links', info.pageUrl || '');
        }
    }

    async function captureOne(req) {
        const res = await add({ ...req, interactive: false });
        if (!res.ok) notifyFn({ id: 'dl_capture', source: 'downloads', level: res.needsPermission ? 'error' : 'info', title: res.needsPermission ? 'Downloads not allowed yet' : 'Not downloaded', message: res.error });
        return res;
    }

    // Links (and URLs written as text) in the page or in the selection, read once when the user asks.
    async function pageLinks(tab, frameId, selectionOnly) {
        if (!tab || tab.id == null) return [];
        const [r] = await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [frameId || 0] }, args: [selectionOnly], func: (sel) => {
            const out = [], seen = new Set();
            const push = (url, text) => { try { const u = new URL(url, location.href); if (/^https?:$/.test(u.protocol) && !seen.has(u.href)) { seen.add(u.href); out.push({ url: u.href, text: String(text || '').trim().slice(0, 120) }); } } catch { /* not a URL */ } };
            const s = getSelection();
            const inScope = (el) => !sel || (s && s.rangeCount && [...Array(s.rangeCount).keys()].some(i => s.getRangeAt(i).intersectsNode(el)));
            document.querySelectorAll('a[href]').forEach(a => { if (inScope(a)) push(a.href, a.textContent || a.title); });
            if (!sel) document.querySelectorAll('img[src], video[src], audio[src], source[src]').forEach(m => push(m.currentSrc || m.src, m.alt || m.title || ''));
            if (sel && s) (String(s).match(/https?:\/\/[^\s<>"']+/g) || []).forEach(u => push(u.replace(/[),.;]+$/, ''), ''));
            return out.slice(0, 5000);
        } });
        return (r && r.result) || [];
    }

    async function openPicker(links, referrer, source, pageUrl) {
        const key = `p${Date.now().toString(36)}`;
        await chrome.storage.session.set({ [`dlPick_${key}`]: { links, referrer, source, pageUrl, at: Date.now() } });
        return openPage(`download_manager.html#pick=${key}`);
    }
    async function pendingLinks(key) {
        const k = `dlPick_${String(key).replace(/[^a-z0-9]/gi, '')}`;
        const v = (await chrome.storage.session.get(k))[k] || null;
        await chrome.storage.session.remove(k);
        return { ok: !!v, ...(v || {}) };
    }
    async function openPage(path) {
        const url = chrome.runtime.getURL(path);
        const [existing] = await chrome.tabs.query({ url: chrome.runtime.getURL(path.split(/[?#]/)[0]) + '*' }).catch(() => []);
        if (existing && path.startsWith('download_manager.html')) { await chrome.tabs.update(existing.id, { url, active: true }); return chrome.windows.update(existing.windowId, { focused: true }).catch(() => {}); }
        return chrome.tabs.create({ url });
    }

    // ---------- media on a page (on demand only: nothing watches pages in the background) ----------
    // Reads the page's <video>/<audio> elements and the media addresses it has loaded (resource timing), in every frame.
    // Direct files can be downloaded. Media Source streams, HLS/DASH manifests and protected (EME/DRM) media are
    // labelled and never fetched as media: Marquis does not assemble streams and never touches DRM or keys.
    const MEDIA_EXT = /\.(m3u8|mpd|mp4|m4v|webm|mov|mkv|mp3|m4a|aac|ogg|oga|opus|flac|wav)$/i;
    async function mediaScan(tabId) {
        await load();
        const tab = await chrome.tabs.get(tabId).catch(() => null);
        if (!tab || !/^https?:/i.test(tab.url || '')) return { ok: false, error: 'Choose a tab that shows a web page.' };
        if (C.hostMatches(C.hostOf(tab.url), S.settings.floatingExclude)) return { ok: false, error: 'Media and file offers are off for this site (Settings > Capture from web pages).' };
        const frames = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: (re) => {
            const rx = new RegExp(re, 'i');
            const abs = (u) => { try { return new URL(u, location.href).href; } catch { return ''; } };
            const media = [...document.querySelectorAll('video, audio')].map(el => {
                const src = el.currentSrc || el.src || '';
                return { kind: el.tagName.toLowerCase(), src, drm: !!el.mediaKeys, width: el.videoWidth || 0, height: el.videoHeight || 0,
                    duration: Number.isFinite(el.duration) ? el.duration : null, title: el.title || el.getAttribute('aria-label') || '',
                    sources: [...el.querySelectorAll('source')].map(s => abs(s.getAttribute('src'))).filter(Boolean),
                    tracks: [...el.querySelectorAll('track')].map(t => ({ url: abs(t.getAttribute('src')), kind: t.kind, label: t.label || t.srclang || '' })).filter(t => t.url) };
            });
            const loaded = performance.getEntriesByType('resource').map(e => e.name).filter(n => { try { return rx.test(new URL(n).pathname); } catch { return false; } });
            return { url: location.href, title: document.title, media, loaded: [...new Set(loaded)].slice(0, 200) };
        }, args: [MEDIA_EXT.source] }).catch(e => ({ error: e.message }));
        if (frames.error) return { ok: false, error: `This page cannot be read (${frames.error}).` };
        const items = [], seen = new Set();
        const push = (item) => { const key = item.url || `${item.type}:${items.length}`; if (seen.has(key)) return; seen.add(key); items.push(item); };
        const page = frames[0]?.result || { url: tab.url, title: tab.title };
        for (const f of frames.map(x => x.result).filter(Boolean)) {
            for (const m of f.media) {
                const direct = [m.src, ...m.sources].find(u => /^https?:/i.test(u));
                const base = { kind: m.kind, title: m.title || f.title, width: m.width, height: m.height, duration: m.duration, tracks: m.tracks, frame: f.url };
                if (m.drm) push({ ...base, type: 'protected', label: 'Protected by DRM: cannot be downloaded' });
                else if (direct) push({ ...base, type: 'file', url: direct, label: 'Downloadable file' });
                else if (/^blob:/i.test(m.src)) push({ ...base, type: 'stream', label: 'Streamed in pieces (Media Source): not a single file' });
            }
            for (const url of f.loaded) {
                const ext = C.extOf(new URL(url).pathname);
                if (ext === 'm3u8') push(await hlsInfo(url, f.title));
                else if (ext === 'mpd') push({ type: 'dash', kind: 'video', url, title: f.title, label: 'DASH stream: Marquis does not download streams' });
                else push({ type: 'file', kind: /^(mp3|m4a|aac|ogg|oga|opus|flac|wav)$/.test(ext) ? 'audio' : 'video', url, title: f.title, label: 'Downloadable file (loaded by the page)' });
            }
        }
        for (const it of items.filter(i => i.type === 'file').slice(0, 10)) { // size and type, once, without cookies
            const p = await probe(it.url);
            if (p) Object.assign(it, { size: p.size, mime: p.mime });
            it.filename = C.filenameFrom({ url: it.url, mime: it.mime, disposition: p && p.disposition });
        }
        return { ok: true, page: { url: page.url, title: page.title, site: C.hostOf(page.url) }, items };
    }
    async function hlsInfo(url, title) {
        const base = { type: 'hls', kind: 'video', url, title };
        try {
            const res = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(6000) });
            const text = (await res.text()).slice(0, 200000);
            if (!res.ok || !text.startsWith('#EXTM3U')) return { ...base, label: 'Stream (HLS) that could not be read' };
            if (/#EXT-X-(SESSION-)?KEY:[^\n]*METHOD=(?!NONE)/i.test(text)) return { ...base, type: 'protected', label: 'Encrypted stream: cannot be downloaded' };
            const variants = [...text.matchAll(/#EXT-X-STREAM-INF:([^\n]*)/g)].map(m => (/RESOLUTION=(\d+x\d+)/i.exec(m[1]) || [])[1]).filter(Boolean);
            return { ...base, variants, label: `Stream (HLS${variants.length ? `, ${variants.length} qualities` : ''}): Marquis does not download streams yet` };
        } catch { return { ...base, label: 'Stream (HLS) that could not be read' }; }
    }

    // ---------- capture: floating button / modifier click content script ----------
    async function syncCaptureScript() {
        if (!chrome.scripting || !chrome.scripting.registerContentScripts) return;
        const ID = 'marquis-download-capture';
        const want = !!dl() && (S.settings.floating || S.settings.modifiers || S.settings.intercept.enabled);
        const exclude = S.settings.floatingExclude.flatMap(h => [`*://${h}/*`, `*://*.${h}/*`]);
        const [current] = await chrome.scripting.getRegisteredContentScripts({ ids: [ID] }).catch(() => []);
        if (!want) { if (current) await chrome.scripting.unregisterContentScripts({ ids: [ID] }).catch(() => {}); return; }
        const def = { id: ID, matches: HTTP, excludeMatches: exclude, js: ['scripts/download_capture.js'], runAt: 'document_idle', allFrames: false, persistAcrossSessions: true };
        if (!exclude.length) delete def.excludeMatches;
        try { current ? await chrome.scripting.updateContentScripts([def]) : await chrome.scripting.registerContentScripts([def]); }
        catch (e) { console.warn('Download capture script:', e); }
    }
    // What the content script needs: which features are on (it is registered only on sites not excluded).
    const captureConfig = () => ({ floating: !!S.settings.floating, modifiers: !!S.settings.modifiers, intercept: !!S.settings.intercept.enabled });

    // ---------- messages ----------
    async function handle(req, sender) {
        await load();
        if (!isPage(sender)) { // content scripts: capture requests only, addresses checked like any other request
            if (req.op === 'config') return { ok: true, ...captureConfig() };
            if (req.op === 'bypass') { bypassUntil = Date.now() + 5000; return { ok: true }; }
            if (req.op === 'capture' && (S.settings.floating || S.settings.modifiers)) {
                return captureOne({ url: req.url, referrer: sender.url || '', source: req.source === 'modifier' ? 'modifier' : 'floating', description: String(req.text || '').slice(0, 200), mime: req.mime || '' });
            }
            return { ok: false, error: 'Not allowed' };
        }
        switch (req.op) {
            case 'snapshot': return snapshot();
            case 'add': return add({ ...req.req, interactive: true });
            case 'addMany': return addMany(req.reqs, req.common);
            case 'control': return control(req.id, req.cmd);
            case 'move': return move(req);
            case 'edit': return edit(req.id, req.patch);
            case 'stats': return { ok: true, days: await DownloadStore.all('stats') };
            case 'setSettings': return setSettings(req.patch);
            case 'saveQueue': return saveQueue(req.queue);
            case 'deleteQueue': return deleteQueue(req.id);
            case 'queueRun': return queueRun(req.id, req.running);
            case 'saveCategory': return saveCategory(req.category);
            case 'deleteCategory': return deleteCategory(req.id);
            case 'clearHistory': return clearHistory();
            case 'pendingLinks': return pendingLinks(req.key);
            case 'permissionsChanged': attachBrowserListeners(); await applySideEffects(); return snapshot();
            case 'menu': return (await onMenu({ ...req.info, menuItemId: String(req.info && req.info.menuItemId || '') }, await chrome.tabs.get(Number(req.tabId)))) || { ok: true };
            case 'mediaScan': return mediaScan(Number(req.tabId));
            case 'pageLinks': { const tab = await chrome.tabs.get(Number(req.tabId)); return { ok: true, links: await pageLinks(tab, 0, false), pageUrl: tab.url }; }
            case 'native': return typeof NativeBridge !== 'undefined' ? NativeBridge.command(req) : { ok: false, error: 'The native engine bridge is not available' };
        }
        return { ok: false, error: `Unknown operation ${req.op}` };
    }

    function init() {
        chrome.runtime.onMessage.addListener((req, sender, sendResponse) => {
            if (!req || req.action !== 'dl') return false;
            handle(req, sender).then(sendResponse, (e) => sendResponse({ ok: false, error: (e && e.message) || String(e) }));
            return true;
        });
        chrome.runtime.onConnect.addListener((port) => {
            if (port.name !== 'downloads' || !isPage(port.sender)) return;
            ports.add(port);
            port.onDisconnect.addListener(() => ports.delete(port));
            snapshot().then(s => { try { port.postMessage({ type: 'snapshot', ...s }); } catch { /* closed */ } }).catch(() => {});
        });
        chrome.alarms.onAlarm.addListener((a) => { if (a.name.startsWith('dlq_')) onAlarm(a).catch(e => console.warn('Download schedule:', e)); });
        if (chrome.contextMenus) chrome.contextMenus.onClicked.addListener((info, tab) => { if (String(info.menuItemId).startsWith('mqdl-')) onMenu(info, tab).catch(e => console.warn('Download menu:', e)); });
        chrome.permissions.onAdded.addListener(() => { attachBrowserListeners(); load().then(applySideEffects).catch(() => {}); });
        chrome.permissions.onRemoved.addListener(() => { load().then(applySideEffects).then(() => post({ type: 'permissions' })).catch(() => {}); });
        chrome.runtime.onInstalled.addListener(() => { load().then(applySideEffects).catch(() => {}); });
        chrome.runtime.onStartup.addListener(() => { load().then(() => { pump(); return applySideEffects(); }).catch(() => {}); });
        attachBrowserListeners(); // top level, so download events wake the worker
        load().then(pump).catch(e => console.warn('Download Manager load failed:', e));
    }

    return { init, load, add, addMany, control, pump, commit, touchJob: touch, fail, complete, finishCanceled, setSettings, queueRun, menuClick: onMenu, state: () => S, post, stateMsg, live };
})();
