// Native backend of the Download Manager (background.js, importScripts after download_service.js): Native Messaging
// to the Marquis Download Engine (native/). Optional "nativeMessaging" permission; nothing here runs until the user
// connects the engine in the Download Manager's Settings, and no engine control is shown before the engine answered.
//   NativeBridge.state()      { status: 'absent'|'unavailable'|'connecting'|'connected'|'not-installed'|'error'|'disconnected', version?, root?, error? }
//   NativeBridge.ready()      connected and answering
//   NativeBridge.start(job)   hand a queued job to the engine -> true when accepted
//   NativeBridge.control(job, cmd)  pause | resume | cancel | retry | show
//   NativeBridge.command(req) page requests { cmd: 'connect' | 'disconnect' | 'status' }
// Engine jobs use the Marquis job id. Engine events update the Marquis record through DownloadService; a download the
// server refuses to the engine (401/403: it needs the browser's cookies) goes back to the browser backend.
const NativeBridge = (() => {
    const HOST = 'com.marquis.download_engine';
    let port = null, seq = 0, idleTimer = 0, connecting = null;
    let st = { status: 'absent' };
    const waiting = new Map();
    const svc = () => DownloadService;
    const live = (j) => ['queued', 'scheduled', 'active', 'paused'].includes(j.status);
    const publish = () => { try { svc().post({ type: 'native', native: st }); } catch { /* service not loaded yet */ } };

    const allowed = () => chrome.permissions.contains({ permissions: ['nativeMessaging'] }).catch(() => false);
    function state() { return { ...st }; }
    function ready() { return st.status === 'connected' && !!port; }

    function request(msg, ms = 10000) {
        if (!port) return Promise.reject(new Error('The engine is not connected'));
        const id = ++seq;
        return new Promise((resolve, reject) => {
            const t = setTimeout(() => { waiting.delete(id); reject(new Error('The engine did not answer')); }, ms);
            waiting.set(id, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
            port.postMessage({ ...msg, id });
        });
    }

    function connect() {
        if (port && st.status === 'connected') return Promise.resolve(state());
        connecting ||= (async () => {
            if (!chrome.runtime.connectNative || !(await allowed())) { st = { status: 'unavailable' }; return state(); }
            st = { status: 'connecting' };
            const p = chrome.runtime.connectNative(HOST);
            port = p;
            p.onMessage.addListener(onMessage);
            p.onDisconnect.addListener(() => {
                // Chromium reports why in runtime.lastError, Firefox in port.error.
                const err = (p.error && p.error.message) || (chrome.runtime.lastError && chrome.runtime.lastError.message) || '';
                if (port === p) port = null;
                waiting.forEach(w => w.reject(new Error(err || 'The engine closed the connection')));
                waiting.clear();
                st = { status: /not found|not registered|no such native application|cannot find/i.test(err) ? 'not-installed' : err ? 'error' : 'disconnected', error: err };
                publish();
            });
            try {
                const h = await request({ cmd: 'hello' }, 8000);
                if (h.protocol !== 1) throw new Error(`Unsupported engine protocol ${h.protocol}`);
                st = { status: 'connected', version: h.version, root: h.root, capabilities: h.capabilities || {}, settings: h.settings || {} };
                await pushSettings(svc().state().settings).catch(() => {});
                await sync();
            } catch (e) {
                if (st.status === 'connecting') st = { status: port ? 'error' : st.status, error: e.message };
                if (st.status !== 'connected' && port) { try { port.disconnect(); } catch { /* gone */ } port = null; }
            }
            publish();
            scheduleIdle();
            return state();
        })().finally(() => { connecting = null; });
        return connecting;
    }
    function disconnect() {
        if (port) { try { port.disconnect(); } catch { /* gone */ } port = null; }
        st = { status: 'disconnected' };
        publish();
    }
    // An open native port keeps the worker alive: close it when no native download is live and no page watches.
    function scheduleIdle() {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
            const busy = [...svc().state().jobs.values()].some(j => j.backend === 'native' && live(j));
            if (busy) return scheduleIdle();
            if (port) { try { port.disconnect(); } catch { /* gone */ } port = null; st = { ...st, status: 'disconnected' }; }
        }, 30000);
    }

    function onMessage(m) {
        if (m && m.id != null && waiting.has(m.id)) {
            const w = waiting.get(m.id); waiting.delete(m.id);
            if (m.ok) w.resolve(m); else { const e = new Error(m.error || 'Engine error'); e.code = m.code; w.reject(e); }
            return;
        }
        if (m && m.event === 'job' && m.job) applyEngineJob(m.job).catch(e => console.warn('Engine update:', e));
        else if (m && m.event === 'error') { st = { status: 'error', error: String(m.error || '') }; publish(); }
    }

    // Engine job -> Marquis job.
    async function applyEngineJob(ej) {
        const S = svc().state();
        const job = S.jobs.get(ej.id);
        if (!job || job.backend !== 'native') return;
        if (job.handover != null) { // a captured download: is the engine getting the same file the browser was?
            const html = /html/i.test(ej.mime || '') && !/html/i.test(job.mime || ''), same = !html && (!job.size || !ej.size || ej.size === job.size);
            if (ej.status === 'failed' || (ej.received > 0 && !same)) return svc().handover(job, false);
            if (ej.received > 0 || ej.status === 'canceled') await svc().handover(job, true);
        }
        Object.assign(job, { received: ej.received || 0, speed: ej.speed || 0, connections: ej.connections || 0, finalUrl: ej.finalUrl || job.finalUrl,
            path: ej.path || job.path, mime: ej.mime || job.mime, segments: (ej.segments || []).slice(0, 64), server: ej.server || job.server || '',
            retries: ej.retries || 0, errors: (ej.errors || []).slice(-8), notes: ej.notes || '', scan: ej.scan || '', maxConnections: ej.maxConnections || 0,
            items: ej.kind === 'list' ? { done: ej.itemsDone || 0, total: ej.itemsTotal || 0 } : null,
            pausedBy: ej.held === 'quota' ? 'quota' : job.pausedBy === 'quota' ? '' : job.pausedBy });
        if (ej.validators) job.resume = { ...job.resume, etag: ej.validators.etag ? 'strong' : '', lastModified: ej.validators.lastModified ? 'yes' : '' };
        if (ej.size) job.size = ej.size;
        if (ej.fileName) { job.filename = ej.fileName; job.ext = DownloadCore.extOf(ej.fileName); }
        job.eta = job.speed > 0 && job.size ? (job.size - job.received) / job.speed : null;
        job.resume = { ...job.resume, canResume: !!ej.resumable };
        if (ej.sha256) job.checksum = { algo: 'sha256', expected: job.checksum?.expected || ej.sha256Expected || '', actual: ej.sha256,
            verified: (job.checksum?.expected || ej.sha256Expected) ? (job.checksum?.expected || ej.sha256Expected) === ej.sha256 : null, file: 'engine' };
        const was = job.status;
        if (ej.status === 'completed') { if (was !== 'completed') return svc().complete(job, { fileSize: ej.size }); return; }
        if (ej.status === 'failed') {
            if (ej.error && ej.error.code === 'AUTH' && was !== 'failed') { // the server wants the browser's cookies: let the browser do it
                await request({ cmd: 'remove', jobId: job.id }).catch(() => {});
                Object.assign(job, { backend: 'browser', status: 'queued', received: 0, warning: 'The website refused the download engine (you may need to sign in), so your browser downloads it instead.' });
                await svc().commit(job);
                return svc().pump();
            }
            if (was !== 'failed') return svc().fail(job, ej.error?.code || 'FAILED', ej.error?.message || 'The engine could not download it', !!ej.resumable);
            return;
        }
        if (ej.status === 'canceled') { if (was !== 'canceled') return svc().finishCanceled(job); return; }
        job.status = ej.status === 'queued' ? 'active' : ej.status; // queued inside the engine still counts as handed over
        if (job.status !== was) await svc().commit(job); else svc().touchJob(job);
    }

    async function sync() {
        const r = await request({ cmd: 'list' });
        const seen = new Set();
        for (const ej of r.jobs || []) { seen.add(ej.id); await applyEngineJob(ej); }
        for (const j of svc().state().jobs.values()) {
            if (j.backend === 'native' && live(j) && j.status !== 'queued' && !seen.has(j.id)) await svc().fail(j, 'LOST', 'The engine no longer has this download (its list was cleared).');
        }
    }

    async function start(job) {
        if (!ready()) await connect();
        if (!ready()) { job.backend = 'browser'; job.warning = 'The download engine was not available, so your browser downloads it.'; await svc().commit(job); setTimeout(() => svc().pump(), 0); return false; }
        const S = svc().state();
        const cat = S.categories.find(c => c.id === job.category);
        const subdir = [S.settings.categoryFolders && cat ? DownloadCore.safeSubdir(cat.folder || cat.name) : '', job.subdir].filter(Boolean).join('/');
        try {
            const tracks = job.stream ? await svc().streamTracks(job.stream) : undefined; // rebuilt now: segment addresses may be signed or expire
            const { auth, headers } = svc().takeSecret(job.id) || {};
            await request({ cmd: 'add', job: { id: job.id, url: job.url, fileName: job.target || job.stream ? job.filename : '', subdir, profile: job.profile || S.settings.native.profile,
                startAt: job.scheduledAt || undefined, sha256: job.checksum?.expected || undefined, referrer: job.referrer || undefined, conflict: job.conflict,
                userAgent: job.userAgent || navigator.userAgent, limitKBps: job.limitKBps || 0, group: job.queueId, maxConnections: job.maxConnections || undefined,
                tracks, container: job.stream ? job.stream.container : undefined, auth, headers } }, 30000);
        } catch (e) {
            await svc().fail(job, e.code || 'ENGINE', e.message);
            return false;
        }
        Object.assign(job, { status: job.scheduledAt > Date.now() ? 'scheduled' : 'active', startedAt: Date.now(), error: null });
        await svc().commit(job);
        scheduleIdle();
        return true;
    }

    async function control(job, cmd) {
        if (!ready()) await connect();
        if (!ready()) return { ok: false, error: 'The download engine is not connected' };
        const map = { pause: 'pause', resume: 'resume', retry: 'resume', cancel: 'cancel', show: 'reveal', remove: 'remove' };
        try { await request({ cmd: map[cmd], jobId: job.id }); scheduleIdle(); return { ok: true }; }
        catch (e) { return { ok: false, error: e.message, code: e.code }; }
    }

    // Every engine option from Settings, plus queue speed limits ("groups") and quotas. A proxy password is passed only
    // when the user types it (secret); it lives in the engine's memory and is never stored by the extension.
    function pushSettings(s, secret = {}) {
        if (!port) return Promise.resolve();
        const n = s.native, groups = {};
        svc().state().queues.forEach(q => { if (q.limitKBps > 0) groups[q.id] = q.limitKBps; });
        const settings = { limitKBps: n.limitKBps, maxPerServer: n.maxPerServer, maxActive: s.maxActive, maxConnections: n.maxConnections, retries: n.retries,
            retryDelayMs: n.retryDelayMs, connectTimeoutS: n.connectTimeoutS, readTimeoutS: n.readTimeoutS, segmentKB: n.segmentKB, servers: n.servers || {},
            proxyMode: n.proxyMode, proxyHost: n.proxyHost, proxyPort: n.proxyPort, scan: n.scan, ffmpegPath: n.ffmpegPath, groups, quotas: s.quotas || [] };
        if (secret.proxyPassword !== undefined) Object.assign(settings, { proxyUser: n.proxyUser || '', proxyPassword: String(secret.proxyPassword) });
        return request({ cmd: 'settings', settings }).then((r) => {
            // The engine keeps an FFmpeg path only if the file exists: report what it accepted.
            const ffmpeg = !!(r && r.settings && r.settings.ffmpegPath);
            if (r && r.settings) { const changed = ffmpeg !== !!(st.capabilities && st.capabilities.ffmpeg); st = { ...st, settings: r.settings, capabilities: { ...st.capabilities, ffmpeg } }; if (changed) publish(); }
            return r;
        });
    }

    async function command(req) {
        if (req.cmd === 'connect') { const r = await connect(); if (r.status === 'connected') { await svc().setSettings({ native: { enabled: true } }); } return { ok: r.status === 'connected', native: state() }; }
        if (req.cmd === 'disconnect') { disconnect(); await svc().setSettings({ native: { enabled: false }, backend: 'browser' }); return { ok: true, native: state() }; }
        return { ok: true, native: state() };
    }

    return { state, ready, connect, start, control, pushSettings, command, scheduleIdle };
})();
