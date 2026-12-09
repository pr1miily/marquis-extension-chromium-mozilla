// Marquis Download Manager service (background.js, importScripts after download_core.js and download_store.js).
// The one place downloads are created, started, paused, resumed, cancelled, retried, finished and recorded. Every
// entry point (popup, manager page, right-click, floating button, interception, Site Grabber, media panel) sends a
// request here; nothing else calls chrome.downloads.download for Marquis.
//
// Messages (extension pages)  { action: 'dl', op, ... } -> { ok, ... } | { ok: false, error }
//   snapshot | add { req } | addMany { reqs, common } | control { id, cmd: pause|resume|cancel|retry|remove|removeFile|show }
//   move { id, queueId?, priority?, before? } | setSettings { patch } | saveQueue { queue } | deleteQueue { id }
//   queueRun { id, running } | saveCategory { category } | deleteCategory { id } | clearHistory | permissionsChanged
//   pendingLinks { key } | native { cmd } | adoptSaved { browserId, filename, page, kind, size } (a file Videos & Audio made)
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
    const secrets = new Map();     // job id -> { auth: { user, password }, headers } for the engine; memory only, never stored or sent to pages
    const HISTORY_MAX = 5000;

    const dl = () => globalThis.chrome && chrome.downloads;
    const HTTP = ['http://*/*', 'https://*/*'], CAPTURE_ID = 'marquis-download-capture';
    const NO_YOUTUBE = 'Marquis does not download from YouTube: the browser stores and YouTube\'s terms do not allow it.';
    const clone = (o) => JSON.parse(JSON.stringify(o));
    const isPage = (sender) => !!sender && String(sender.url || '').startsWith(chrome.runtime.getURL(''));

    function mergeSettings(saved) {
        const d = C.DEFAULT_SETTINGS, s = C.migrateSettings(saved); // v1 -> v2: see migrateSettings
        return { ...clone(d), ...s, intercept: { ...clone(d.intercept), ...(s.intercept || {}) }, native: { ...clone(d.native), ...(s.native || {}) },
            keys: { ...clone(d.keys), ...(s.keys || {}) }, askInfo: { ...clone(d.askInfo), ...(s.askInfo || {}) }, ui: { ...clone(d.ui), ...(s.ui || {}) } };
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
            jobs.forEach(j => { if (!qids.has(j.queueId)) j.queueId = 'main'; S.jobs.set(j.id, j); lastStatus.set(j.id, j.status); });
            usage = (await DownloadStore.kvGet('usage')) || {};
            await reconcile();
            setTimeout(() => checkQuota().catch(e => console.warn('Download quota:', e)), 0); // after loading: it uses the controls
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
    // Every change of state is written to the job's own history (shown in its properties), at most 30 entries.
    const lastStatus = new Map();
    const STATE_WORDS = { queued: 'Waiting', scheduled: 'Scheduled', active: 'Started', paused: 'Paused', completed: 'Completed', failed: 'Failed', canceled: 'Cancelled' };
    function log(job, what) { job.history = [...(job.history || []), { t: Date.now(), what: String(what).slice(0, 200) }].slice(-30); }
    async function commit(job) {
        if (lastStatus.get(job.id) !== job.status) {
            log(job, `${STATE_WORDS[job.status] || job.status}${job.status === 'failed' && job.error ? `: ${job.error.message}` : ''}${job.status === 'active' ? ` (${job.backend === 'native' ? 'download engine' : 'browser'})` : ''}${job.pausedBy === 'quota' && job.status === 'paused' ? ' by your download limit' : ''}`);
            lastStatus.set(job.id, job.status);
        }
        S.jobs.set(job.id, job); dirty.add(job.id); schedulePush(); await DownloadStore.put('jobs', job);
    }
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
        const [downloads, open, native, sites, scripts] = await Promise.all([has('downloads'), has('downloads.open'), has('nativeMessaging'),
            chrome.permissions.contains({ origins: HTTP }).catch(() => false), chrome.scripting?.getRegisteredContentScripts ? chrome.scripting.getRegisteredContentScripts({ ids: [CAPTURE_ID] }).catch(() => []) : []]);
        return { downloads, open, native, sites, pageScript: scripts.length > 0, pageScriptError: captureError };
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
        if (C.youtubeVideo(job.url)) return { ok: false, error: NO_YOUTUBE };
        if (job.backend === 'native' && typeof NativeBridge !== 'undefined' && S.settings.native.enabled && !NativeBridge.ready()) await NativeBridge.connect();
        if (job.backend === 'native' && !(typeof NativeBridge !== 'undefined' && NativeBridge.ready())) job.backend = 'browser';
        if (job.backend === 'native' && Number(req.startAt) > Date.now()) job.scheduledAt = Number(req.startAt); // native scheduler: runs with the browser closed
        if (job.backend === 'browser' && !dl()) return { ok: false, needsPermission: true, error: 'Marquis needs permission to manage downloads. Open My Downloads and choose Allow downloads.' };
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
        const extra = C.parseHeaders(req.headers);
        if (extra.error) return { ok: false, error: extra.error };
        const auth = req.auth && req.auth.user ? { user: String(req.auth.user).slice(0, 255), password: String(req.auth.password || '').slice(0, 1024) } : undefined;
        if (auth || Object.keys(extra.headers).length) secrets.set(job.id, { auth, headers: extra.headers });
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
                        if (j.backend !== 'native' && quotaNow()) continue; // waits until the download quota allows more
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

    // ---------- browser backend: download quotas ----------
    // Bytes the browser downloaded for Marquis, per minute, kept for a day. A quota that is used up pauses these downloads
    // and starts no new ones; an alarm looks every minute until they may continue. The engine counts its own, exactly.
    let usage = {}, usageSaved = 0;
    const quotaNow = () => C.quotaHit(usage, S.settings.quotas);
    function countBytes(bytes) {
        if (!(bytes > 0) || !S.settings.quotas.length) return;
        const minute = Math.floor(Date.now() / 60000);
        usage[minute] = (usage[minute] || 0) + bytes;
        if (Date.now() - usageSaved < 5000) return;
        usageSaved = Date.now();
        Object.keys(usage).forEach(m => { if (Number(m) < minute - 1441) delete usage[m]; });
        DownloadStore.kvSet('usage', usage).catch(() => {});
    }
    async function checkQuota() {
        const hit = !!quotaNow(), mine = [...S.jobs.values()].filter(j => j.backend === 'browser' && j.browserId != null);
        if (hit) {
            chrome.alarms.create('dlquota', { periodInMinutes: 1 });
            for (const j of mine.filter(j => j.status === 'active')) {
                try { await dl().pause(j.browserId); } catch { continue; } // it just ended
                Object.assign(j, { status: 'paused', pausedBy: 'quota', speed: 0, eta: null });
                await commit(j);
            }
            await DownloadStore.kvSet('usage', usage);
            return pump(); // engine downloads follow the engine's own count
        }
        await chrome.alarms.clear('dlquota');
        for (const j of mine.filter(j => j.status === 'paused' && j.pausedBy === 'quota')) { j.pausedBy = ''; await control(j.id, 'resume'); }
        pump();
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
        if (quotaNow()) await checkQuota();
    }

    const REASONS = {
        NETWORK_FAILED: 'Network failure', NETWORK_TIMEOUT: 'The server stopped answering', NETWORK_DISCONNECTED: 'The connection dropped',
        NETWORK_SERVER_DOWN: 'The server is unreachable', SERVER_FAILED: 'The server failed', SERVER_BAD_CONTENT: 'The server refused the file (the link may have expired)',
        SERVER_UNAUTHORIZED: 'The server needs you to sign in', SERVER_FORBIDDEN: 'The server refused access (the link may have expired)', SERVER_UNREACHABLE: 'The server is unreachable',
        SERVER_CONTENT_LENGTH_MISMATCH: 'The file arrived incomplete', SERVER_NO_RANGE: 'The server cannot continue a partial download', SERVER_CROSS_ORIGIN_REDIRECT: 'The server redirected to another site',
        FILE_ACCESS_DENIED: 'The download folder is not writable', FILE_NO_SPACE: 'The disk is full', FILE_NAME_TOO_LONG: 'The file name is too long', FILE_TOO_LARGE: 'The file is too large for the disk',
        FILE_VIRUS_INFECTED: 'Blocked by the antivirus', FILE_BLOCKED: 'Blocked by the browser', FILE_SECURITY_CHECK_FAILED: 'The security check failed', FILE_TRANSIENT_ERROR: 'A temporary disk error',
        FILE_HASH_MISMATCH: 'The file is not the one that was expected (its check code differs)', FILE_SAME_AS_SOURCE: 'The file would overwrite its source', FILE_FAILED: 'Saving the file failed',
        CRASH: 'The browser closed during the download', USER_SHUTDOWN: 'The browser closed during the download', USER_CANCELED: 'Cancelled'
    };
    // DownloadItem.danger values that do not hold a file back (Chrome, Edge and Firefox name the rest)
    const SAFE_DANGER = new Set(['safe', 'accepted', 'allowlistedByPolicy', 'deepScannedSafe', 'deepScannedOpenedDangerous']);

    async function applyItem(job, item) {
        const now = Date.now();
        const total = item.totalBytes > 0 ? item.totalBytes : (item.fileSize > 0 ? item.fileSize : null);
        const s = samples.get(job.id);
        if (s && now - s.t >= 500) {
            const inst = Math.max(0, (item.bytesReceived - s.bytes) * 1000 / (now - s.t));
            job.speed = job.speed ? job.speed * 0.6 + inst * 0.4 : inst;
        }
        if (!s || now - s.t >= 500) samples.set(job.id, { t: now, bytes: item.bytesReceived });
        countBytes(item.bytesReceived - job.received);
        Object.assign(job, { received: item.bytesReceived, finalUrl: (!C.pageMade(item) && item.finalUrl) || job.finalUrl, path: item.filename || job.path, mime: job.mime || item.mime }); // the server's type, not Chrome's guess from the name
        if (total) {
            if (job.size && job.size !== total && item.state !== 'complete') job.warning = `The server first announced ${C.fmtBytes(job.size)}, the download reports ${C.fmtBytes(total)}.`;
            job.size = total;
        }
        // The browser's final name (numbered, or from the server) once it has a file; a failed start keeps ours.
        if (item.filename && (item.state === 'complete' || item.bytesReceived > 0)) {
            const base = item.filename.split(/[\\/]/).pop(), ext = C.extOf(base);
            // A captured download was sorted before the browser knew the server's name (Content-Disposition): sort it again.
            if (base && job.source === 'intercept' && ext !== job.ext) job.category = C.classify({ ...job, filename: base }, S.categories);
            if (base) { job.filename = base; job.ext = ext; }
        }
        job.eta = job.speed > 0 && job.size ? (job.size - job.received) / job.speed : null;
        job.resume = { ...job.resume, canResume: !!item.canResume };
        // The browser holds a file its safety check flags (Safe Browsing, SmartScreen) until the person keeps or deletes
        // it in the browser's own downloads; Marquis cannot decide that and says so instead of showing it as downloading.
        job.safetyHold = item.state === 'in_progress' && item.danger && !SAFE_DANGER.has(item.danger) ? item.danger : null;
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
        if (!q || rest.some(j => j.status === 'active' || j.status === 'queued')) return;
        const last = rest.filter(j => j.status === 'completed').sort((a, b) => b.completedAt - a.completedAt)[0];
        if (q.onDone && q.onDone.next) queueRun(q.onDone.next, true).catch(() => {});
        if (q.onDone && q.onDone.reveal && last) control(last.id, 'show').catch(() => {});
        if (S.settings.silent) return;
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
    function redact(job) {
        const clean = (v) => (v ? C.redactUrl(v) || v : v);
        Object.assign(job, { url: clean(job.url), originalUrl: clean(job.originalUrl), finalUrl: job.finalUrl ? C.redactUrl(job.finalUrl) : '', referrer: clean(job.referrer) });
        if (job.stream) job.stream = { ...job.stream, manifest: clean(job.stream.manifest), video: clean(job.stream.video), audio: clean(job.stream.audio) };
    }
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
    const capturing = new Set(); // browser download ids being looked at (an event delivered twice must not add two jobs)
    const TAKEOVER_WAIT_MS = 20000; // engine takeover: no bytes by then, the browser continues
    async function onBrowserDownload(item) {
        if (capturing.has(item.id)) return;
        capturing.add(item.id);
        try { await captureBrowserDownload(item); } finally { capturing.delete(item.id); }
    }
    async function captureBrowserDownload(item) {
        await load();
        // Marquis' own downloads (in flight or already recorded) and downloads a job is already following or taking over.
        if (starting.has(item.url) || starting.has(item.finalUrl) || [...S.jobs.values()].some(j => live(j) && (j.browserId === item.id || j.handover === item.id))) return; // live only: Firefox numbers downloads anew after a restart
        if (Date.now() < bypassUntil) { bypassUntil = 0; return; }
        // When the download is created the browser may not know the size (Firefox) or the file name (Chrome, until the
        // server's name is settled) yet: rules that need them wait for them, up to 3 s.
        const rules = S.settings.intercept;
        const needSize = () => (rules.minSizeKB > 0 || rules.maxSizeKB > 0) && !(item.totalBytes > 0);
        const needName = () => ((rules.exts || []).length > 0 || (rules.mimes || []).length > 0) && !item.filename;
        for (let i = 0; i < 10 && rules.enabled && (needSize() || needName()); i++) {
            await new Promise(r => setTimeout(r, 300));
            const [now] = await dl().search({ id: item.id }).catch(() => []);
            if (!now) return;
            // Chrome swaps the server's content type for one guessed from the name once the name is settled: keep the server's.
            item = { ...now, mime: item.mime || now.mime, totalBytes: now.totalBytes > 0 ? now.totalBytes : now.fileSize };
        }
        if (!C.intercepts(item, S.settings)) return;
        // A file the page made in memory (blob:/data:) is listed and followed, but stays the browser's: only that page
        // can read it, so the engine cannot take it over and Try again cannot fetch it. Its address is its page.
        const made = C.pageMade(item);
        const original = made ? C.pageOf(item) : /^https?:/i.test(item.url || '') ? item.url : item.finalUrl;
        const { job, error } = C.createJob({ url: original, mime: item.mime, size: item.totalBytes > 0 ? item.totalBytes : null, referrer: item.referrer || (made ? original : ''), source: 'intercept',
            stream: made ? { kind: 'page', manifest: '', video: '', audio: '', container: '' } : null }, { categories: S.categories, settings: S.settings });
        if (error) return;
        const name = String(item.filename || '').split(/[\\/]/).pop();
        Object.assign(job, { backend: 'browser', browserId: item.id, status: 'active', startedAt: Date.parse(item.startTime) || Date.now(), position: Date.now(),
            finalUrl: !made && item.finalUrl && item.finalUrl !== original ? item.finalUrl : '', filename: name || job.filename });
        if (made) Object.assign(job, { dedupeKey: `page:${job.id}`, notes: 'Made by the page in memory and saved by your browser' }); // two exports from one page are two files
        job.ext = C.extOf(job.filename);
        job.category = C.classify(job, S.categories);
        if (!made && S.settings.intercept.engine && typeof NativeBridge !== 'undefined' && NativeBridge.ready()) {
            // Firefox cancels, rather than pauses, a download that has no bytes yet: let the first bytes arrive (up to 3 s).
            for (let i = 0; i < 10 && !(item.bytesReceived > 0) && item.state === 'in_progress'; i++) {
                await new Promise(r => setTimeout(r, 300));
                const [now] = await dl().search({ id: item.id }).catch(() => []);
                if (!now) break;
                item = now;
            }
            const waiting = item.state === 'in_progress' && await dl().pause(item.id).then(() => true, () => false); // a small file may be finished already
            if (waiting) {
                // stays "active": the queue must not start it a second time
                Object.assign(job, { backend: 'native', browserId: null, handover: item.id, takeover: 'pending', startedAt: null });
                await commit(job);
                if (!(await NativeBridge.start(job))) await handover(job, false);
                // An engine that accepted the file but gets no bytes must not leave the browser's copy paused for good.
                else setTimeout(() => { const j = S.jobs.get(job.id); if (j && j.handover === item.id) handover(j, false).catch(() => {}); }, TAKEOVER_WAIT_MS);
                return;
            }
        }
        await commit(job);
        // The browser may be done already (a small file) or have failed: show where it really is now.
        const [now] = await dl().search({ id: item.id }).catch(() => []);
        if (now) await applyItem(job, now);
        ensurePoll();
    }
    // The engine takes a captured download over only when it has really started the same file: until then the browser's
    // copy waits, and it continues when the engine cannot have the file (it may need the browser's sign-in).
    async function handover(job, taken) {
        const id = job.handover;
        if (id == null) return;
        job.handover = null;
        if (taken) {
            await dl()?.cancel(id).catch(() => {});
            await dl()?.erase({ id }).catch(() => {});
            job.takeover = 'done';
            log(job, 'Taken over by the download engine');
            return commit(job);
        }
        await NativeBridge.control(job, 'remove');
        Object.assign(job, { backend: 'browser', browserId: id, status: 'active', received: 0, segments: [], error: null, checksum: null, takeover: 'fallback',
            warning: 'The engine could not have this file (it may need your sign-in), so the browser continued.' });
        if (!(await dl()?.resume(id).then(() => true, () => false))) {
            // The browser's copy cannot continue (Firefox cancels a download paused before its first bytes): the browser
            // starts it again. browserId is cleared first, so erasing the dead copy does not cancel this job.
            Object.assign(job, { browserId: null, status: 'queued' });
            await dl()?.erase({ id }).catch(() => {});
        }
        await commit(job);
        if (job.status === 'queued') pump(); else ensurePoll();
    }

    // ---------- controls ----------
    // Engine downloads. One the engine does not have (added paused, cancelled before, or its list was cleared) starts
    // again from this record; everything else is the engine's to do.
    async function nativeControl(job, cmd) {
        const start = cmd === 'resume' || cmd === 'retry';
        const again = async () => {
            if (NativeBridge.ready()) await NativeBridge.control(job, 'remove');
            Object.assign(job, { status: 'queued', startedAt: null, completedAt: null, received: 0, segments: [], items: null, error: null, pausedBy: '' });
            await commit(job); pump();
            return { ok: true, restarted: true };
        };
        if (start && (job.startedAt == null || job.status === 'canceled')) return again();
        if (cmd === 'cancel' && job.startedAt == null) { if (live(job)) await finishCanceled(job); return { ok: true }; }
        const r = await NativeBridge.control(job, cmd);
        // The engine is gone or forgot this download: only the record is left to cancel.
        if (cmd === 'cancel' && !r.ok && live(job) && (r.code === 'NO_JOB' || !NativeBridge.ready())) { await finishCanceled(job); return { ok: true }; }
        return !r.ok && start && r.code === 'NO_JOB' ? again() : r;
    }
    async function control(id, cmd) {
        await load();
        const job = S.jobs.get(id);
        if (!job) return { ok: false, error: 'No such download' };
        if (job.backend === 'native' && typeof NativeBridge !== 'undefined' && ['pause', 'resume', 'cancel', 'retry', 'show'].includes(cmd) && job.status !== 'queued') return nativeControl(job, cmd);
        const d = dl();
        try {
            if (cmd === 'pause') {
                if (job.status === 'queued') { job.status = 'paused'; await commit(job); return { ok: true }; }
                if (job.status === 'paused' && job.pausedBy === 'quota') { job.pausedBy = 'user'; await commit(job); return { ok: true }; }
                if (job.status !== 'active') return { ok: false, error: 'Only a running download can be paused' };
                await d.pause(job.browserId);
                Object.assign(job, { status: 'paused', speed: 0, eta: null, pausedBy: 'user' });
                await commit(job); pump();
                return { ok: true };
            }
            if (cmd === 'resume' || cmd === 'retry') {
                // A file made in My Downloads from a page's player has no address to fetch again.
                if (job.stream && (job.stream.kind === 'mse' || job.stream.kind === 'blob') && (cmd === 'retry' || job.browserId == null)) return { ok: false, error: 'Capture this video again in Videos & Audio.' };
                if (job.stream && job.stream.kind === 'page' && (cmd === 'retry' || job.browserId == null)) return { ok: false, error: 'The page made this file itself: save it again from that page.' };
                if (quotaNow() && job.pausedBy === 'quota') return { ok: false, error: 'You reached your download limit. This download continues by itself when the limit allows it.' };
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
                if (cmd === 'resume' && job.status === 'paused' && item && item.state === 'in_progress') return { ok: false, error: 'The browser cannot continue this download. Use Try again to start over.' };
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
                if (live(job)) return { ok: false, error: 'Cancel this download first, then remove it from the list.' };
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
        if (patch.limitKBps !== undefined) job.limitKBps = Math.max(0, Math.min(10485760, Math.round(Number(patch.limitKBps) || 0)));
        if (typeof patch.userAgent === 'string') job.userAgent = patch.userAgent.replace(/[\r\n]/g, '').slice(0, 400);
        if (['balanced', 'max', 'low', ''].includes(patch.profile)) job.profile = patch.profile;
        // Address, name and folder change what is downloaded and where: never while the transfer runs, and a download that
        // already has data starts over (the page asks first and sends reset: true).
        const transfer = ['url', 'filename', 'subdir', 'referrer'].filter(k => patch[k] !== undefined);
        if (transfer.length) {
            if (job.status === 'active') return { ok: false, error: 'Pause or stop the download before changing its link, name or folder' };
            if (job.status === 'completed') return { ok: false, error: 'A finished download keeps its link, name and folder' };
            if ((job.received > 0 || job.browserId != null) && !patch.reset) return { ok: false, confirm: true, error: 'This download has data already: changing it starts it over.' };
            if (patch.url !== undefined) {
                const u = C.checkUrl(patch.url);
                if (u.error) return { ok: false, error: u.error };
                Object.assign(job, { url: u.url, originalUrl: u.url, finalUrl: '', dedupeKey: C.dedupeKey(u.url) });
            }
            if (patch.filename !== undefined) { const n = C.sanitizeName(patch.filename); if (!n) return { ok: false, error: 'Give the file a name' }; job.filename = n; job.ext = C.extOf(n); }
            if (patch.subdir !== undefined) job.subdir = C.safeSubdir(patch.subdir);
            if (patch.referrer !== undefined) job.referrer = patch.referrer ? C.redactUrl(patch.referrer) : '';
            const hadData = job.received > 0 || job.browserId != null;
            if (job.browserId != null && dl()) { await dl().cancel(job.browserId).catch(() => {}); await dl().erase({ id: job.browserId }).catch(() => {}); }
            // The engine forgets its copy without a "canceled" event (that would mark this record cancelled).
            if (job.backend === 'native' && typeof NativeBridge !== 'undefined' && NativeBridge.ready()) await NativeBridge.control(job, 'remove').catch(() => {});
            job.target = targetPath(job, true);
            // Starting over is what the user confirmed: it queues again (a download without data keeps its state).
            Object.assign(job, { browserId: null, startedAt: null, received: 0, segments: [], items: null, error: null, status: hadData || job.status === 'failed' || job.status === 'canceled' ? 'queued' : job.status });
            log(job, `Changed ${transfer.join(', ')}${job.received ? '' : ''}: starts over`);
        }
        await commit(job);
        pump();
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
        const s = mergeSettings({ ...S.settings, ...patch, intercept: { ...S.settings.intercept, ...(patch.intercept || {}) }, native: { ...S.settings.native, ...(patch.native || {}) },
            keys: { ...S.settings.keys, ...(patch.keys || {}) }, askInfo: { ...S.settings.askInfo, ...(patch.askInfo || {}) }, ui: { ...S.settings.ui, ...(patch.ui || {}) } });
        s.maxActive = clampInt(s.maxActive, 1, 10, 3);
        s.conflict = ['uniquify', 'overwrite'].includes(s.conflict) ? s.conflict : 'uniquify';
        s.duplicate = ['ask', 'skip', 'allow'].includes(s.duplicate) ? s.duplicate : 'ask';
        s.backend = s.backend === 'native' && typeof NativeBridge !== 'undefined' && NativeBridge.ready() ? 'native' : 'browser';
        s.videoControl = !!s.videoControl;
        s.floatingExclude = hosts(s.floatingExclude);
        s.intercept.exts = [...new Set((Array.isArray(s.intercept.exts) ? s.intercept.exts : String(s.intercept.exts).split(/[\s,]+/)).map(e => String(e).toLowerCase().replace(/^\./, '')).filter(e => /^[a-z0-9]{1,10}$/.test(e)))].slice(0, 200);
        s.intercept.engine = !!s.intercept.engine;
        s.intercept.enabled = !!s.intercept.enabled; s.intercept.asked = !!s.intercept.asked;
        s.intercept.minSizeKB = clampInt(s.intercept.minSizeKB, 0, 10485760, 0);
        s.intercept.excludeSites = hosts(s.intercept.excludeSites);
        s.intercept.excludeUrls = (Array.isArray(s.intercept.excludeUrls) ? s.intercept.excludeUrls : String(s.intercept.excludeUrls || '').split(/\n/)).map(x => String(x).trim()).filter(Boolean).slice(0, 200);
        s.native.limitKBps = clampInt(s.native.limitKBps, 0, 10485760, 0);
        s.native.maxPerServer = clampInt(s.native.maxPerServer, 1, 16, 8);
        s.native.profile = ['balanced', 'max', 'low'].includes(s.native.profile) ? s.native.profile : 'balanced';
        const chord = (v) => [...new Set(String(v || '').toLowerCase().split('+').map(x => x.trim()).filter(x => ['ctrl', 'shift', 'alt', 'meta'].includes(x)))].join('+');
        s.keys = { force: chord(s.keys.force), bypass: chord(s.keys.bypass) };
        if (s.keys.force && s.keys.force === s.keys.bypass) s.keys.bypass = '';
        s.askInfo = { manual: !!s.askInfo.manual, capture: !!s.askInfo.capture };
        s.quotas = (Array.isArray(s.quotas) ? s.quotas : []).map(q => ({ mb: clampInt(q && q.mb, 0, 10000000, 0), seconds: clampInt(q && q.seconds, 60, 86400, 3600) })).filter(q => q.mb > 0).slice(0, 4);
        s.intercept.mimes = (Array.isArray(s.intercept.mimes) ? s.intercept.mimes : String(s.intercept.mimes || '').split(/[\s,]+/)).map(x => String(x).trim().toLowerCase()).filter(x => /^[a-z]+\/[a-z0-9.+-]*$/.test(x)).slice(0, 100);
        s.intercept.maxSizeKB = clampInt(s.intercept.maxSizeKB, 0, 1073741824, 0);
        const COLS = ['name', 'type', 'category', 'status', 'progress', 'percent', 'bytes', 'size', 'speed', 'avgSpeed', 'eta', 'connections', 'site', 'queue', 'added', 'completed', 'location', 'resume', 'checksum', 'backend'];
        s.ui = { columns: (Array.isArray(s.ui.columns) ? s.ui.columns : []).filter(c => COLS.includes(c)).filter((c, i, a) => a.indexOf(c) === i), sort: { key: COLS.includes(s.ui.sort && s.ui.sort.key) ? s.ui.sort.key : 'added', dir: s.ui.sort && s.ui.sort.dir === 'asc' ? 'asc' : 'desc' }, tree: s.ui.tree !== false };
        if (!s.ui.columns.includes('name')) s.ui.columns.unshift('name');
        const n = s.native;
        Object.assign(n, { maxConnections: clampInt(n.maxConnections, 1, 128, 32), retries: clampInt(n.retries, 0, 20, 5), retryDelayMs: clampInt(n.retryDelayMs, 100, 60000, 500),
            connectTimeoutS: clampInt(n.connectTimeoutS, 3, 120, 15), readTimeoutS: clampInt(n.readTimeoutS, 5, 600, 30), segmentKB: clampInt(n.segmentKB, 256, 65536, 1024),
            proxyMode: ['system', 'none', 'http', 'socks5'].includes(n.proxyMode) ? n.proxyMode : 'system', proxyHost: String(n.proxyHost || '').trim().replace(/[^a-z0-9.:\-[\]]/gi, '').slice(0, 255),
            proxyPort: clampInt(n.proxyPort, 0, 65535, 0), proxyUser: String(n.proxyUser || '').slice(0, 255), scan: n.scan === 'defender' ? 'defender' : 'none', ffmpegPath: String(n.ffmpegPath || '').trim().slice(0, 500) });
        const servers = {};
        for (const [h, v] of Object.entries(n.servers && typeof n.servers === 'object' ? n.servers : {}).slice(0, 100)) {
            const host = C.hostOf(/^https?:/.test(h) ? h : `https://${h}`);
            if (host) servers[host] = { maxConnections: clampInt(v && v.maxConnections, 0, 32, 0), limitKBps: clampInt(v && v.limitKBps, 0, 10485760, 0) };
        }
        n.servers = servers;
        const outside = () => JSON.stringify([S.settings.contextMenu, captureConfig()]), before = outside();
        S.settings = s;
        await DownloadStore.kvSet('settings', s);
        post(stateMsg()); // the open page first: menus and the page script take longer
        if (outside() !== before) await applySideEffects();
        if (typeof NativeBridge !== 'undefined' && NativeBridge.ready()) NativeBridge.pushSettings(s).catch(() => {});
        await checkQuota();
        return { ok: true, settings: s };
    }

    async function saveQueue(q = {}) {
        await load();
        const existing = S.queues.find(x => x.id === q.id);
        const name = String(q.name || existing?.name || '').trim().slice(0, 40);
        if (!name) return { ok: false, error: 'Give the download queue a name' };
        const next = { ...(existing || { id: `q_${Date.now().toString(36)}`, kind: 'custom', running: true, order: 5 + S.queues.length }), name, concurrency: clampInt(q.concurrency ?? existing?.concurrency, 1, 10, 2) };
        if (q.schedule || next.kind === 'scheduled' || existing?.schedule) {
            const sc = { ...(existing?.schedule || {}), ...(q.schedule || {}) };
            const hm = (v, d) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v)) ? String(v) : d);
            next.schedule = { enabled: !!sc.enabled, start: hm(sc.start, '02:00'), stop: sc.stop ? hm(sc.stop, '') : '', days: (Array.isArray(sc.days) ? sc.days : [0, 1, 2, 3, 4, 5, 6]).map(Number).filter(d => d >= 0 && d <= 6),
                mode: sc.mode === 'once' ? 'once' : 'daily', date: /^\d{4}-\d{2}-\d{2}$/.test(String(sc.date || '')) ? sc.date : '' };
        }
        if (typeof q.running === 'boolean') next.running = q.running;
        // When the queue runs out of work: start another queue, and/or show the last finished file.
        if (q.onDone) next.onDone = { next: S.queues.some(x => x.id === q.onDone.next && x.id !== next.id) ? q.onDone.next : '', reveal: !!q.onDone.reveal };
        if (q.limitKBps !== undefined) next.limitKBps = clampInt(q.limitKBps, 0, 10485760, 0); // enforced by the engine for its downloads
        S.queues = existing ? S.queues.map(x => (x.id === next.id ? next : x)) : [...S.queues, next];
        await DownloadStore.put('queues', next);
        await syncSchedule();
        if (q.limitKBps !== undefined && typeof NativeBridge !== 'undefined' && NativeBridge.ready()) NativeBridge.pushSettings(S.settings).catch(() => {}); // queue limits are engine "groups"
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

    // Records only: no file is deleted, and a download that runs, waits, is paused or is scheduled stays.
    async function clearHistory() {
        await load();
        const ids = [...S.jobs.values()].filter(j => !live(j)).map(j => j.id);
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
            const start = C.nextStart(sc), stop = sc.stop ? C.nextAt(sc.stop, [0, 1, 2, 3, 4, 5, 6], sc.mode === 'once' && start ? start : Date.now()) : null;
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
    // Site Grabber projects that run again on a schedule: the alarm opens the Download Manager, which crawls (the crawl
    // needs a page: it parses HTML with DOMParser), in the manager that is open or in a background tab. Daily schedules are set again; a one-time schedule then ends.
    function grabberNext(sc, from = Date.now()) {
        if (!sc || !/^([01]\d|2[0-3]):[0-5]\d$/.test(sc.time || '')) return null;
        if (sc.mode === 'daily') return C.nextAt(sc.time, [0, 1, 2, 3, 4, 5, 6], from);
        if (sc.mode === 'once' && /^\d{4}-\d{2}-\d{2}$/.test(sc.date || '')) { const t = new Date(`${sc.date}T${sc.time}:00`).getTime(); return t > from ? t : null; }
        return null;
    }
    async function grabberSchedule(id) {
        const pid = String(id || '').replace(/[^a-z0-9_]/gi, '');
        const rec = await DownloadStore.get('projects', pid).catch(() => null);
        const when = rec && grabberNext(rec.schedule);
        if (when) await chrome.alarms.create(`sg_${pid}`, { when }); else await chrome.alarms.clear(`sg_${pid}`);
        return { ok: true, next: when || null };
    }
    async function onGrabberAlarm(alarm) {
        const id = alarm.name.slice(3);
        const rec = await DownloadStore.get('projects', id).catch(() => null);
        if (!rec || !rec.schedule) return;
        const once = rec.schedule.mode === 'once';
        // A daily run sets the next one before it starts: a run that cannot open its page must not end the schedule.
        if (!once) await grabberSchedule(id);
        const url = chrome.runtime.getURL(`download_manager.html#site-run=${id}`);
        const [open] = await chrome.tabs.query({ url: `${chrome.runtime.getURL('download_manager.html')}*` }).catch(() => []);
        if (open) await chrome.tabs.update(open.id, { url }); else await chrome.tabs.create({ url, active: false });
        if (once) { rec.schedule = null; await DownloadStore.put('projects', rec); await grabberSchedule(id); }
    }
    async function onAlarm(alarm) {
        const m = /^dlq_(start|stop)_(.+)$/.exec(alarm.name);
        if (!m) return;
        try {
            await load();
            if (S.queues.some(q => q.id === m[2] && q.schedule && q.schedule.enabled)) await queueRun(m[2], m[1] === 'start');
        } finally { // the next start or stop is set even when this one failed
            await chrome.alarms.clear(alarm.name);
            await syncSchedule();
        }
    }

    // Context menus and the floating-button script follow the settings and the downloads permission (see capture
    // section below); defined later in this file.
    async function applySideEffects() { await syncMenus(); await syncCaptureScript(); }

    // ---------- capture: right-click menus ----------
    // They need only the "contextMenus" permission. A download that still needs "downloads" opens the manager, which asks for it.
    const MENUS = [
        { id: 'mqdl-link', title: 'Download link with Marquis', contexts: ['link'], targetUrlPatterns: HTTP },
        { id: 'mqdl-image', title: 'Download image with Marquis', contexts: ['image'], targetUrlPatterns: HTTP },
        { id: 'mqdl-media', title: 'Download this video or audio with Marquis', contexts: ['video', 'audio'], targetUrlPatterns: HTTP },
        { id: 'mqdl-selection', title: 'Download selected links with Marquis', contexts: ['selection'] },
        { id: 'mqdl-inspect', title: 'Find videos and audio on this page with Marquis', contexts: ['page', 'frame', 'video', 'audio', 'action'] }, // any player, whatever its source
        { id: 'mqdl-page', title: 'Choose links on this page to download…', contexts: ['page'] },
        { id: 'mqdl-grab', title: 'Find files on this website with Marquis…', contexts: ['page'] }
    ];
    let menuChain = Promise.resolve();
    function syncMenus() {
        menuChain = menuChain.then(async () => {
            if (!chrome.contextMenus) return;
            await chrome.contextMenus.removeAll();
            if (!S.settings.contextMenu) return;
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
        if (info.menuItemId === 'mqdl-inspect') {
            if (!tab || tab.id == null) return { ok: false, error: 'Open a web page first.' };
            // Remember the player that was clicked, in the extension's own context on that page (see readPlayers).
            if (info.srcUrl) await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [info.frameId || 0] }, args: [info.srcUrl], func: (src) => {
                const roots = [document];
                for (let i = 0; i < roots.length && i < 300; i++) for (const el of roots[i].querySelectorAll('*')) {
                    if (el.shadowRoot) roots.push(el.shadowRoot);
                    if ((el.localName === 'video' || el.localName === 'audio') && (el.currentSrc || el.src) === src) { window.__marquisPicked = new WeakRef(el); return; }
                }
            } }).catch(() => {});
            return openPage(`download_manager.html#media=${tab.id}`);
        }
        if (info.menuItemId === 'mqdl-image' || info.menuItemId === 'mqdl-media') return captureOne({ url: info.srcUrl, referrer, source: 'context' });
        if (info.menuItemId === 'mqdl-grab') return openPage(`download_manager.html#site-crawl=${encodeURIComponent(info.pageUrl || '')}`);
        if (info.menuItemId === 'mqdl-selection' || info.menuItemId === 'mqdl-page') {
            const selection = info.menuItemId === 'mqdl-selection';
            const links = await pageLinks(tab, info.frameId, selection).catch(() => null);
            const found = links && links.length ? links : (selection ? (typeof MarquisUrlList !== 'undefined' ? MarquisUrlList.extract(info.selectionText || '') : []).map(url => ({ url, text: '' })) : []);
            if (!found.length) {
                const error = selection ? 'The selection has no web links.' : 'This page has no web links.';
                notifyFn({ id: 'dl_nolinks', source: 'downloads', level: 'info', title: 'No downloadable links', message: error });
                return { ok: false, error };
            }
            if (selection && found.length === 1) return captureOne({ url: found[0].url, referrer, source: 'selection' });
            return openPicker(found, referrer, selection ? 'selection' : 'links', info.pageUrl || '');
        }
    }

    async function captureOne(req) {
        if (C.youtubeVideo(req.url || '')) { notifyFn({ id: 'dl_capture', source: 'downloads', level: 'info', title: 'Not downloaded', message: NO_YOUTUBE }); return { ok: false, error: NO_YOUTUBE }; }
        // The manager opens with File Information filled in, and nothing starts yet, when the setting asks for it or when the
        // browser has not allowed downloads yet (the window explains why and asks; only a click there may).
        const engine = S.settings.backend === 'native' && typeof NativeBridge !== 'undefined' && NativeBridge.ready();
        if ((S.settings.askInfo && S.settings.askInfo.capture) || (!dl() && !engine)) {
            const u = C.checkUrl(req.url);
            if (u.error) return { ok: false, error: u.error };
            const key = `i${Date.now().toString(36)}`;
            await chrome.storage.session.set({ [`dlInfo_${key}`]: { ...req, url: u.url, at: Date.now() } });
            await openPage(`download_manager.html#info=${key}`);
            return { ok: true, asked: true };
        }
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
    // A stream (HLS or DASH) chosen in the Media panel: the manifest is read again here and turned into ordered segment
    // lists for the engine (unencrypted, finished presentations only). The record keeps only the manifest address and the
    // choice; the segment list is rebuilt when the engine takes it (it may be signed or expire).
    async function streamTracks(stream) {
        const get = async (url) => { const r = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(15000) }); if (!r.ok) throw new Error(`The manifest answered ${r.status}`); return r.text(); };
        if (stream.kind === 'hls') {
            const media = async (url) => {
                const p = C.parseHls(await get(url), url);
                if (p.error || p.type !== 'media') throw new Error('Not a media playlist');
                if (p.encrypted) throw new Error('This stream is encrypted: Marquis does not download it');
                if (!p.endlist) throw new Error('This is a live stream: only finished recordings can be downloaded');
                if (p.maps > 1) throw new Error('This stream changes its format on the way: its parts do not join into one file');
                return p;
            };
            const list = (p) => [...(p.map ? [p.map] : []), ...p.segments];
            const video = await media(stream.video), tracks = [list(video)];
            tracks.fmp4 = !!video.map; // #EXT-X-MAP = fragmented MP4, else MPEG-TS
            if (stream.audio) tracks.push(list(await media(stream.audio)));
            return tracks;
        }
        const d = C.parseMpd(await get(stream.manifest), stream.manifest);
        if (d.error) throw new Error(d.error);
        if (d.protected) throw new Error('This stream is protected (DRM): Marquis does not download it');
        if (d.live) throw new Error('This is a live stream: only finished recordings can be downloaded');
        if (d.periods > 1) throw new Error('This stream is made of several parts that do not join into one file');
        const v = d.video.find(r => r.id === stream.video), a = d.audio.find(r => r.id === stream.audio);
        if (!v || (stream.audio && !a)) throw new Error('The chosen quality is not offered any more: choose it again on its page');
        return a ? [v.urls, a.urls] : [v.urls];
    }
    // What a stream offers, read from its manifest (no cookies): qualities and audio to choose from, or why it cannot
    // be downloaded (encrypted, DRM, live). Nothing is labelled downloadable before this check.
    // A stream is offered for download only when its first part can really be fetched, without cookies (as the engine
    // fetches it): a manifest alone does not prove the video can be downloaded. item: an address or "from-to address".
    async function reachable(item) {
        const m = /^(\d+)-(\d+) (.+)$/.exec(item || ''), url = m ? m[3] : item, from = m ? Number(m[1]) : 0;
        try {
            const r = await fetch(url, { credentials: 'omit', headers: { range: `bytes=${from}-${from}` }, signal: AbortSignal.timeout(10000) });
            if (r.body) r.body.cancel().catch(() => {});
            return r.ok ? '' : `The parts of this video could not be fetched (the website answered ${r.status}). It may only play while you are signed in there.`;
        } catch { return 'The parts of this video could not be reached.'; }
    }
    async function streamInfo(url, kind) {
        const u = C.checkUrl(url);
        if (u.error) return { ok: false, error: u.error };
        if (C.isYouTube(u.url)) return { ok: true, blocked: NO_YOUTUBE };
        const get = async (x) => { const r = await fetch(x, { credentials: 'omit', signal: AbortSignal.timeout(15000) }); if (!r.ok) throw new Error(`The manifest answered ${r.status}`); return (await r.text()).slice(0, 4000000); };
        const kb = (b) => (b ? `${Math.round(b / 1000)} kbit/s` : '');
        try {
            if (kind === 'dash') {
                const d = C.parseMpd(await get(u.url), u.url);
                if (d.error) return { ok: false, error: d.error };
                if (d.protected) return { ok: true, blocked: 'This stream is protected (DRM). Marquis does not download protected media.' };
                if (d.live) return { ok: true, blocked: 'This is a live stream. Only finished recordings can be downloaded.' };
                if (d.periods > 1) return { ok: true, blocked: 'This stream is made of several parts (often with advertisements between them) that do not join into one file.' };
                if (!d.video.length) return { ok: true, blocked: 'No video in this stream could be read in full.' };
                d.video.sort((a, b) => b.bandwidth - a.bandwidth);
                const cannot = await reachable(d.video[0].urls[0]) || (d.audio.length && await reachable(d.audio[0].urls[0]));
                if (cannot) return { ok: true, blocked: cannot };
                return { ok: true, kind: 'dash', manifest: u.url, duration: d.duration, containers: ['mp4'],
                    video: d.video.sort((a, b) => b.bandwidth - a.bandwidth).map(r => ({ value: r.id, label: [r.height ? `${r.width}x${r.height}` : '', kb(r.bandwidth), r.codecs].filter(Boolean).join(' · '), parts: r.urls.length })),
                    audio: d.audio.sort((a, b) => b.bandwidth - a.bandwidth).map(r => ({ value: r.id, label: [r.lang, kb(r.bandwidth), r.codecs].filter(Boolean).join(' · ') || r.id })) };
            }
            const p = C.parseHls(await get(u.url), u.url);
            if (p.error) return { ok: false, error: p.error };
            let fmp4 = false;
            const check = async (x) => { const m = x === u.url ? p : C.parseHls(await get(x), x); fmp4 = !!m.map; return m.error ? `The stream could not be read (${m.error}).` : m.encrypted ? 'This stream is encrypted. Marquis does not download it.' : !m.endlist ? 'This is a live stream. Only finished recordings can be downloaded.' : m.type !== 'media' ? 'This is not a video stream.' : m.maps > 1 ? 'This stream changes its format on the way: its parts do not join into one file.'
                : !m.segments.length ? 'This stream has no parts to download.' : reachable(m.map || m.segments[0]); };
            // fMP4 parts join into an MP4; MPEG-TS parts stay .ts unless FFmpeg copies them into an MP4.
            const containers = () => (fmp4 ? ['mp4'] : (typeof NativeBridge !== 'undefined' && (NativeBridge.state().capabilities || {}).ffmpeg) ? ['mp4', 'ts'] : ['ts']);
            if (p.type === 'media') {
                const why = await check(u.url);
                return why ? { ok: true, blocked: why } : { ok: true, kind: 'hls', manifest: u.url, duration: p.duration, containers: containers(), video: [{ value: u.url, label: `One quality · ${p.segments.length} parts` }], audio: [] };
            }
            const why = await check(p.variants[0].url); // the best quality stands for the others (same packaging)
            if (why) return { ok: true, blocked: why };
            return { ok: true, kind: 'hls', manifest: u.url, containers: containers(),
                video: p.variants.map(v => ({ value: v.url, label: [v.resolution, kb(v.bandwidth), v.codecs].filter(Boolean).join(' · '), group: v.audio })),
                audio: p.audios.filter(a => a.url).map(a => ({ value: a.url, label: [a.name, a.lang].filter(Boolean).join(' · ') || 'Audio', group: a.group, default: a.default })) };
        } catch (e) { return { ok: false, error: e.message }; }
    }
    // A file My Downloads made from a page's player (Media Source capture or an in-memory Blob) and saved with the
    // browser's download: listed and followed like any browser download. Its address is the page it came from.
    async function adoptSaved(req) {
        await load();
        const page = C.checkUrl(req.page), id = Number(req.browserId);
        if (page.error || !Number.isInteger(id) || !dl()) return { ok: false, error: 'This file cannot be listed.' };
        const kind = req.kind === 'blob' ? 'blob' : 'mse';
        const { job, error } = C.createJob({ url: page.url, filename: C.sanitizeName(String(req.filename || 'video')), referrer: page.url, source: 'media', size: Number(req.size) || null,
            stream: { kind, manifest: '', video: '', audio: '', container: String(req.container || '') } }, { categories: S.categories, settings: S.settings });
        if (error) return { ok: false, error };
        Object.assign(job, { backend: 'browser', browserId: id, status: 'active', startedAt: Date.now(), position: Date.now(),
            notes: kind === 'mse' ? `Captured from the page's player (${(req.tracks || []).join(' and ') || 'media'}) and checked before saving` : req.rebuilt ? 'Saved from the page\'s memory, joined into a standard file (its pieces did not state the length) and checked before saving' : 'Saved from the page\'s memory and checked before saving' });
        await commit(job);
        const [now] = await dl().search({ id }).catch(() => []);
        if (now) await applyItem(job, now);
        ensurePoll();
        return { ok: true, job };
    }
    async function addStream(req) {
        await load();
        if (!(typeof NativeBridge !== 'undefined' && (NativeBridge.ready() || (S.settings.native.enabled && (await NativeBridge.connect()).status === 'connected')))) return { ok: false, error: 'Streaming videos need the Marquis Download Engine (Settings > Advanced settings).' };
        const stream = { kind: req.kind === 'dash' ? 'dash' : 'hls', manifest: String(req.manifest || ''), video: String(req.video || ''), audio: String(req.audio || ''), container: req.container === 'ts' ? 'ts' : 'mp4' };
        // HLS names playlists by address; DASH names representations by id inside the manifest.
        for (const u of (stream.kind === 'hls' ? [stream.manifest, stream.video, stream.audio].filter(Boolean) : [stream.manifest])) if (C.checkUrl(u).error) return { ok: false, error: 'The link to this stream cannot be used' };
        let tracks;
        try { tracks = await streamTracks(stream); } catch (e) { return { ok: false, error: e.message }; } // checked now, rebuilt when it starts
        // MPEG-TS parts joined without FFmpeg are a .ts file: never name them .mp4.
        if (stream.kind === 'hls' && !tracks.fmp4 && !(NativeBridge.state().capabilities || {}).ffmpeg) stream.container = 'ts';
        const name = C.sanitizeName(`${C.sanitizeName(String(req.title || '').replace(/\.(mp4|m4v|ts|mkv)$/i, '')) || 'video'}.${stream.container}`);
        return add({ url: stream.manifest || stream.video, filename: name, referrer: req.referrer, source: 'media', backend: 'native', noProbe: true, interactive: true, stream, duplicate: req.duplicate });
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
    const playlistKind = (url) => { try { const u = new URL(url), m = /[.=](m3u8|mpd)\b/i.exec(u.pathname) || /[.=](m3u8|mpd)\b/i.exec(u.search); return m ? m[1].toLowerCase() : ''; } catch { return ''; } };
    // Runs in every frame, in the extension's own context there: the players (open shadow roots included), what they are
    // doing, and what the frame loaded. For video that arrives in pieces only the name of the host that serves it comes back.
    const readPlayers = (ext) => {
        const rx = new RegExp(ext, 'i'), roots = [document], media = [], hosts = new Set(), loaded = new Set();
        const abs = (u) => { try { return new URL(u, location.href).href; } catch { return ''; } };
        for (let i = 0; i < roots.length && i < 300; i++) for (const el of roots[i].querySelectorAll('*')) {
            if (el.shadowRoot) roots.push(el.shadowRoot);
            if (el.localName === 'video' || el.localName === 'audio') media.push(el);
        }
        for (const e of performance.getEntriesByType('resource')) {
            try {
                const u = new URL(e.name);
                if (/\/videoplayback$|\.(ts|m4s|m4f|cmfv|cmfa)$/i.test(u.pathname)) hosts.add(u.hostname);
                else if (rx.test(u.pathname) || /[.=](m3u8|mpd)\b/i.test(u.search)) loaded.add(e.name);
            } catch { /* not an address */ }
        }
        const picked = window.__marquisPicked && window.__marquisPicked.deref(); // chosen with the video control or the right-click menu
        window.__marquisPicked = null;
        const state = (el) => (el.error || (el.networkState === 3 && !el.srcObject) ? 'error' : el.ended ? 'ended' : el.paused ? (el.readyState === 0 && el.networkState === 2 ? 'loading' : 'paused') : el.readyState < 3 ? 'loading' : 'playing');
        return { url: location.href, title: document.title, loaded: [...loaded].slice(0, 200), hosts: [...hosts].slice(0, 3), media: media.slice(0, 100).map(el => ({
            kind: el.localName, src: el.currentSrc || el.src || '', state: state(el), picked: el === picked, drm: !!el.mediaKeys, live: el.duration === Infinity, camera: !!el.srcObject && 'getTracks' in el.srcObject, object: !!el.srcObject,
            width: el.videoWidth || 0, height: el.videoHeight || 0, duration: Number.isFinite(el.duration) ? el.duration : null, title: el.title || el.getAttribute('aria-label') || '',
            sources: [...el.querySelectorAll('source')].map(s => abs(s.getAttribute('src'))).filter(Boolean),
            tracks: [...el.querySelectorAll('track')].map(t => ({ url: abs(t.getAttribute('src')), kind: t.kind, label: t.label || t.srclang || '' })).filter(t => t.url) })) };
    };
    // Runs in the page's own context: players that keep their source address in their own state (JW Player, Video.js, Plyr,
    // Shaka Player), and the title and live state of YouTube's player. Values a page sets are treated like any other address.
    // Also tells a player's blob: address apart: a Blob (the whole file in the page's memory) can be read back; a Media
    // Source address cannot.
    const readPageState = async () => {
        const blobs = {};
        for (const v of [...document.querySelectorAll('video, audio')].slice(0, 20)) {
            const src = v.currentSrc || v.src || '';
            if (!/^blob:/i.test(src) || src in blobs) continue;
            try { const b = await (await fetch(src)).blob(); blobs[src] = { size: b.size, type: b.type }; } catch { blobs[src] = null; }
        }
        const out = [], add =(u, via) => { try { const x = new URL(String(u), location.href); if (/^https?:$/.test(x.protocol)) out.push({ url: x.href, via }); } catch { /* not an address */ } };
        let youtube = null;
        try { if (typeof window.jwplayer === 'function') { const p = window.jwplayer(); for (const it of (p && p.getPlaylist && p.getPlaylist()) || []) for (const s of it.sources || [{ file: it.file }]) add(s.file, 'JW Player'); } } catch { /* player API changed */ }
        try { if (window.videojs && window.videojs.getPlayers) for (const p of Object.values(window.videojs.getPlayers())) for (const s of (p && p.currentSources && p.currentSources()) || []) add(s.src, 'Video.js'); } catch { /* player API changed */ }
        try { for (const v of document.querySelectorAll('video, audio')) if (v.plyr && v.plyr.source) add(v.plyr.source, 'Plyr'); } catch { /* player API changed */ }
        try { if (window.shaka) for (const k of Object.keys(window).slice(0, 3000)) { const v = window[k]; if (v && typeof v.getAssetUri === 'function') add(v.getAssetUri(), 'Shaka Player'); } } catch { /* player API changed */ }
        try { const p = document.getElementById('movie_player'), d = p && p.getVideoData && p.getVideoData(); if (d) youtube = { title: String(d.title || '').slice(0, 200), live: !!d.isLive }; } catch { /* player API changed */ }
        return { sources: out.slice(0, 50), youtube, blobs };
    };
    async function mediaScan(tabId) {
        await load();
        const tab = await chrome.tabs.get(tabId).catch(() => null);
        if (!tab || !/^https?:/i.test(tab.url || '')) return { ok: false, error: 'Choose a tab that shows a web page.' };
        if (C.hostMatches(C.hostOf(tab.url), S.settings.floatingExclude)) return { ok: false, error: 'You turned Marquis off for this website (Settings > On web pages).' };
        const frames = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: readPlayers, args: [MEDIA_EXT.source] }).catch(e => ({ error: e.message }));
        if (frames.error) return { ok: false, error: `This page cannot be read (${frames.error}).` };
        const states = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, world: 'MAIN', func: readPageState }).catch(() => []);
        const items = [], seen = new Set(), viaPlayer = new Map();
        const push = (item) => { if (!item) return; const key = item.url || `${item.type}:${items.length}`; if (seen.has(key)) return; seen.add(key); items.push(item); };
        const page = (frames.find(x => !x.frameId) || frames[0] || {}).result || { url: tab.url, title: tab.title };
        for (const fr of frames.filter(x => x.result)) {
            const f = fr.result, own = (states.find(x => x.frameId === fr.frameId) || {}).result || { sources: [] };
            const base = (m) => ({ kind: m.kind, title: m.title || f.title, state: m.state, live: m.live, picked: m.picked, width: m.width, height: m.height, duration: m.duration, tracks: m.tracks, hosts: f.hosts, frame: C.redactUrl(f.url), frameId: fr.frameId });
            const blob = (m) => /^blob:/i.test(m.src) && own.blobs && own.blobs[m.src];
            if (C.isYouTube(f.url)) { // recognised, never offered: no address of its player is read or kept
                const label = (state) => `YouTube player detected${state === 'playing' ? ', playback active' : ''}. Download unavailable: ${NO_YOUTUBE}`;
                const title = (own.youtube && own.youtube.title) || f.title, live = !!(own.youtube && own.youtube.live);
                const players = f.media.filter(m => m.src || m.object);
                players.forEach(m => push({ ...base(m), title, live: live || m.live, tracks: [], hosts: [], type: 'youtube', label: label(m.state) }));
                if (!players.length && C.youtubeVideo(f.url)) push({ type: 'youtube', kind: 'video', title, live, state: 'loading', label: label('loading') });
                continue;
            }
            own.sources.forEach(({ url, via }) => { if ((MEDIA_EXT.test(new URL(url).pathname) || playlistKind(url)) && !viaPlayer.has(url)) { viaPlayer.set(url, via); if (!f.loaded.includes(url)) f.loaded.push(url); } });
            for (const m of f.media) {
                const direct = [m.src, ...m.sources].find(u => /^https?:/i.test(u));
                if (m.drm) push({ ...base(m), type: 'protected', label: 'Protected against copying (DRM): cannot be downloaded' });
                else if (m.camera) push({ ...base(m), type: 'unsupported', label: 'A camera, call or screen share, not a file' });
                else if (direct && C.isYouTube(direct)) push({ ...base(m), type: 'youtube', label: `YouTube video. Download unavailable: ${NO_YOUTUBE}` });
                else if (direct && playlistKind(direct)) push({ ...base(m), ...((await playlist(direct, f.title)) || { type: 'file', url: direct, label: 'This file can be downloaded' }) });
                else if (direct) push({ ...base(m), type: 'file', url: direct, label: 'This file can be downloaded' });
                else if (blob(m)) push({ ...base(m), type: 'blob', src: m.src, size: blob(m).size, mime: blob(m).type, label: 'The whole file is in the page\'s memory (Blob): it can be saved' });
                else if (/^blob:/i.test(m.src)) push({ ...base(m), type: 'stream', via: 'mse', label: m.live ? 'A live stream played through Media Source: only finished videos can be captured'
                    : `Streamed in pieces through Media Source: there is no single file, but Marquis can collect the pieces while it plays${f.loaded.some(playlistKind) ? '. The stream is also in this list: choose a quality there' : ''}` });
                else if (m.object) push({ ...base(m), type: 'stream', via: 'worker', label: 'Streamed in pieces from a part of the page Marquis cannot read, so there is no single file to download' });
                else if (m.state === 'error') push({ ...base(m), type: 'unsupported', label: 'Your browser cannot play this one' });
            }
            for (const url of f.loaded.filter(u => !C.isYouTube(u))) {
                const ext = C.extOf(new URL(url).pathname);
                push(playlistKind(url) ? await playlist(url, f.title) : { type: 'file', kind: /^(mp3|m4a|aac|ogg|oga|opus|flac|wav)$/.test(ext) ? 'audio' : 'video', url, title: f.title, label: 'This file can be downloaded (the page loaded it)' });
            }
        }
        items.sort((a, b) => Number(!!b.picked) - Number(!!a.picked)); // the chosen player first
        for (const it of items.filter(i => i.type === 'file').slice(0, 10)) { // size and type, once, without cookies
            const p = await probe(it.url);
            if (p) Object.assign(it, { size: p.size, mime: p.mime, confirmed: true });
            it.filename = C.filenameFrom({ url: it.url, mime: it.mime, disposition: p && p.disposition });
        }
        items.forEach(it => {
            if (it.url && viaPlayer.has(it.url)) it.player = viaPlayer.get(it.url);
            if (it.type === 'file' && !it.confirmed) it.label = 'The website did not confirm this file. You may need to sign in there first';
        });
        return { ok: true, page: { url: page.url, title: page.title, site: C.hostOf(page.url) }, items };
    }
    const playlist = (url, title) => (playlistKind(url) === 'mpd' ? { type: 'dash', kind: 'video', url, title, label: 'Streaming video: choose a quality to see if it can be downloaded' } : hlsInfo(url, title));
    async function hlsInfo(url, title) {
        const base = { type: 'hls', kind: 'video', url, title };
        try {
            const res = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(6000) });
            const text = (await res.text()).slice(0, 200000);
            if (!res.ok || !text.startsWith('#EXTM3U')) return C.extOf(new URL(url).pathname) === 'm3u8' ? { ...base, label: 'Streaming video that could not be read' } : null; // only its query looked like a playlist
            if (/#EXT-X-(SESSION-)?KEY:[^\n]*METHOD=(?!NONE)/i.test(text)) return { ...base, type: 'protected', label: 'Protected stream (encrypted): cannot be downloaded' };
            const variants = [...text.matchAll(/#EXT-X-STREAM-INF:([^\n]*)/g)].map(m => (/RESOLUTION=(\d+x\d+)/i.exec(m[1]) || [])[1]).filter(Boolean);
            return { ...base, variants, label: `Streaming video${variants.length ? ` in ${variants.length} qualities` : ''}: choose a quality to see if it can be downloaded` };
        } catch { return { ...base, label: 'Streaming video that could not be read' }; }
    }

    // ---------- capture: the page script (video control, file links, modifier clicks) ----------
    let captureChain = Promise.resolve(), captureError = '';
    // What the page script needs. It reads this from storage.local, so a page never has to wake the worker, and open pages
    // follow a changed setting at once.
    const captureConfig = () => ({ video: !!S.settings.videoControl, links: !!S.settings.floating, modifiers: !!S.settings.modifiers, intercept: !!(S.settings.intercept.enabled && dl()), keys: S.settings.keys, exclude: S.settings.floatingExclude });
    function syncCaptureScript() {
        captureChain = captureChain.then(async () => {
            if (!chrome.scripting || !chrome.scripting.registerContentScripts) return;
            captureError = '';
            const cfg = captureConfig();
            await chrome.storage.local.set({ marquisCapture: cfg });
            const exclude = cfg.exclude.flatMap(h => [`*://${h}/*`, `*://*.${h}/*`]);
            const [current] = await chrome.scripting.getRegisteredContentScripts({ ids: [CAPTURE_ID] }).catch(() => []);
            if (!(cfg.video || cfg.links || cfg.modifiers || cfg.intercept)) { if (current) await chrome.scripting.unregisterContentScripts({ ids: [CAPTURE_ID] }); return; }
            const def = { id: CAPTURE_ID, matches: HTTP, excludeMatches: exclude, js: ['scripts/download_capture.js'], runAt: 'document_idle', allFrames: true, persistAcrossSessions: true };
            if (!exclude.length) delete def.excludeMatches;
            if (current && current.allFrames) return void await chrome.scripting.updateContentScripts([def]);
            if (current) await chrome.scripting.unregisterContentScripts({ ids: [CAPTURE_ID] });
            await chrome.scripting.registerContentScripts([def]);
            // Pages that are open already get it too (after an install or update they would not until they are loaded again).
            for (const tab of await chrome.tabs.query({ url: HTTP, discarded: false })) chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: def.js }).catch(() => {});
        }).catch(e => { captureError = (e && e.message) || String(e); console.warn('Download capture script:', e); });
        return captureChain;
    }

    // ---------- messages ----------
    async function handle(req, sender) {
        await load();
        if (!isPage(sender)) { // content scripts: capture requests only, addresses checked like any other request
            if (req.op === 'config') return { ok: true, ...captureConfig() };
            if (req.op === 'bypass') { bypassUntil = Date.now() + 5000; return { ok: true }; }
            if (req.op === 'inspect' && S.settings.videoControl && sender.tab) { await openPage(`download_manager.html#media=${sender.tab.id}`); return { ok: true }; }
            if (req.op === 'capture' && (S.settings.videoControl || S.settings.floating || S.settings.modifiers)) {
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
            case 'probe': { const u = C.checkUrl(req.url); if (u.error) return { ok: false, error: u.error }; const p = await probe(u.url); return { ok: true, url: u.url, info: p,
                filename: C.filenameFrom({ url: u.url, disposition: p && p.disposition, mime: p && p.mime }), category: C.classify({ filename: C.filenameFrom({ url: u.url, disposition: p && p.disposition, mime: p && p.mime }), url: u.url, mime: p && p.mime }, S.categories) }; }
            case 'pendingInfo': { const k = `dlInfo_${String(req.key).replace(/[^a-z0-9]/gi, '')}`; const v = (await chrome.storage.session.get(k))[k] || null; await chrome.storage.session.remove(k); return { ok: !!v, req: v }; }
            case 'bulk': { const out = []; for (const id of (req.ids || []).slice(0, 5000)) out.push(req.cmd === 'move' ? await move({ id, queueId: req.queueId }) : await control(id, req.cmd)); return { ok: true, failed: out.filter(r => !r.ok).length }; }
            case 'queueAll': { for (const q of S.queues) await queueRun(q.id, !!req.running); return { ok: true }; }
            case 'addStream': return addStream(req);
            case 'adoptSaved': return adoptSaved(req);
            case 'streamInfo': return streamInfo(req.url, req.kind);
            case 'open': await openPage(`download_manager.html#${String(req.hash || 'downloads').replace(/[^\w%.~=!'()*-]/g, '')}`); return { ok: true };
            case 'grabberSchedule': return grabberSchedule(req.id);
            case 'engineSettings': return typeof NativeBridge !== 'undefined' && NativeBridge.ready() ? NativeBridge.pushSettings(S.settings, req.secret || {}).then(() => ({ ok: true }), e => ({ ok: false, error: e.message })) : { ok: false, error: 'The download engine is not connected' };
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
            case 'native': return typeof NativeBridge !== 'undefined' ? NativeBridge.command(req) : { ok: false, error: 'The download engine is not available in this browser' };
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
            // Videos & Audio capture: the page that registered the capture script closed, so remove it (media_capture.js)
            if (port.name === 'mse-capture' && isPage(port.sender)) return port.onDisconnect.addListener(() => chrome.scripting.unregisterContentScripts({ ids: ['marquis-mse-capture'] }).catch(() => {}));
            if (port.name !== 'downloads' || !isPage(port.sender)) return;
            ports.add(port);
            port.onDisconnect.addListener(() => ports.delete(port));
            snapshot().then(s => { try { port.postMessage({ type: 'snapshot', ...s }); } catch { /* closed */ } }).catch(() => {});
        });
        chrome.alarms.onAlarm.addListener((a) => {
            if (a.name.startsWith('dlq_')) onAlarm(a).catch(e => console.warn('Download schedule:', e));
            else if (a.name === 'dlquota') load().then(checkQuota).catch(e => console.warn('Download quota:', e));
            else if (a.name.startsWith('sg_')) onGrabberAlarm(a).catch(e => console.warn('Site Grabber schedule:', e));
        });
        if (chrome.contextMenus) chrome.contextMenus.onClicked.addListener((info, tab) => { if (String(info.menuItemId).startsWith('mqdl-')) onMenu(info, tab).catch(e => console.warn('Download menu:', e)); });
        chrome.permissions.onAdded.addListener(() => { attachBrowserListeners(); load().then(applySideEffects).then(() => post({ type: 'permissions' })).catch(() => {}); });
        chrome.permissions.onRemoved.addListener(() => { load().then(applySideEffects).then(() => post({ type: 'permissions' })).catch(() => {}); });
        chrome.runtime.onInstalled.addListener(() => { load().then(applySideEffects).catch(() => {}); });
        chrome.runtime.onStartup.addListener(() => { load().then(() => { pump(); return applySideEffects(); }).catch(() => {}); });
        attachBrowserListeners(); // top level, so download events wake the worker
        // Menus and the page script are set up once per browser session too: an extension that was switched off and on again
        // gets neither an install nor a startup event.
        load().then(async () => {
            pump();
            if (!chrome.storage.session || (await chrome.storage.session.get('dlSetup')).dlSetup) return;
            await chrome.storage.session.set({ dlSetup: 1 });
            await applySideEffects();
        }).catch(e => console.warn('Download Manager load failed:', e));
    }

    const takeSecret = (id) => { const s = secrets.get(id); secrets.delete(id); return s; };
    return { init, load, add, addMany, control, pump, commit, touchJob: touch, fail, complete, finishCanceled, setSettings, queueRun, menuClick: onMenu, state: () => S, post, stateMsg, live, log, streamTracks, takeSecret, handover };
})();
