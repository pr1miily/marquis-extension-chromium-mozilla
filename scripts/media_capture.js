// Marquis stream capture, My Downloads side (download_manager.html, Videos & Audio). For video a page plays through
// Media Source, or from a Blob it holds in memory, there is no address to download: Marquis takes the media from the
// page's own player instead, only in the tab you chose and only while this runs.
//   start(tabId, onChange)  registers scripts/mse_hook.js (MAIN world, document_start), gives that tab a one-time token,
//                           reloads it, then takes what the player loads about every second (pieces kept as Blobs)
//   status()                { stage, error, duration, covered, complete, tracks, kind, media }
//   save(name)              builds one file (media_mux.js), checks its structure and that the browser plays it to the end,
//                           then saves it with the browser's download -> { ok, browserId, filename, size, kind }
//   saveBlob(tabId, frameId, src, name, expected)   the same for a page's in-memory (Blob) video, read in slices
//   stop()                  puts the page back: player methods restored, token and collected pieces dropped
// Nothing is sent anywhere: the pieces go from the tab to this page, and the file to your Downloads folder.
const MediaCapture = (() => {
    const KEY = 'marquis-mse-capture', SCRIPT = 'marquis-mse-capture', SLICE = 8 * 1024 * 1024;
    let cur = null;
    const b64 = (s) => (Uint8Array.fromBase64 ? Uint8Array.fromBase64(s) : Uint8Array.from(atob(s), c => c.charCodeAt(0)));
    const emit = () => { if (cur && cur.onChange) cur.onChange(status()); };
    let port = null;
    const unregister = () => chrome.scripting.unregisterContentScripts({ ids: [SCRIPT] }).catch(() => {});
    function fail(e) {
        if (!cur) return;
        cur.stage = 'failed'; cur.error = (e && e.message) || String(e);
        clearInterval(cur.timer);
        emit();
    }

    async function start(tabId, onChange) {
        await stop();
        const tab = await chrome.tabs.get(tabId);
        if (tab.incognito) throw new Error('Marquis does not collect anything from private windows.');
        cur = { tabId, token: `${crypto.randomUUID()}.${Date.now() + 10 * 60000}`, stage: 'detecting', error: '', collectors: new Map(), states: new Map(), onChange, page: tab.url, title: tab.title, timer: 0, quiet: 0 };
        emit();
        await unregister();
        port = port || chrome.runtime.connect({ name: 'mse-capture' }); // when this page goes away, the background removes the script
        await chrome.scripting.registerContentScripts([{ id: SCRIPT, matches: ['http://*/*', 'https://*/*'], js: ['scripts/mse_hook.js'], runAt: 'document_start', allFrames: true, world: 'MAIN', persistAcrossSessions: false }]);
        await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, args: [KEY, cur.token], func: (k, t) => { try { sessionStorage.setItem(k, t); } catch { /* opaque frame */ } } });
        await new Promise((resolve) => {
            let loading = false;
            const on = (id, info) => {
                if (id !== tabId) return;
                if (info.status === 'loading') loading = true;
                if (info.status === 'complete' && loading) { chrome.tabs.onUpdated.removeListener(on); resolve(); }
            };
            chrome.tabs.onUpdated.addListener(on);
            chrome.tabs.reload(tabId);
            setTimeout(() => { chrome.tabs.onUpdated.removeListener(on); resolve(); }, 30000);
        });
        if (!cur || cur.tabId !== tabId) return;
        cur.timer = setInterval(() => poll().catch(fail), 1000);
        poll().catch(fail);
    }

    async function poll() {
        if (!cur || cur.busy || !['detecting', 'collecting'].includes(cur.stage)) return;
        cur.busy = true;
        try {
            for (let round = 0; round < 32; round++) {
                const frames = await chrome.scripting.executeScript({ target: { tabId: cur.tabId, allFrames: true }, world: 'MAIN', args: [KEY, cur.token, SLICE],
                    func: (k, t, max) => { const api = window[Symbol.for(k)]; return api && api.token === t ? { state: api.state(), ...api.take(max) } : null; } });
                let more = false;
                for (const fr of frames) {
                    const r = fr.result;
                    if (!r) continue;
                    cur.states.set(fr.frameId, r.state);
                    for (const p of r.parts) {
                        const key = `${fr.frameId}:${p.id}`;
                        let c = cur.collectors.get(key);
                        if (!c) {
                            const b = r.state.buffers.find(x => x.id === p.id) || {};
                            c = Object.assign(MediaMux.collector(b.type, (bytes) => new Blob([bytes])), { frameId: fr.frameId, source: b.source, bufferId: p.id });
                            cur.collectors.set(key, c);
                        }
                        if (p.reset) c.reset();
                        else if (p.data) c.push(b64(p.data), p.t);
                    }
                    more = more || r.more;
                }
                if (!more) break;
            }
            // a WebM player's last cluster has no end mark: once its Media Source has ended and every piece is in, close it
            for (const c of cur.collectors.values()) if ((cur.states.get(c.frameId)?.buffers || []).some(b => b.id === c.bufferId && b.ended)) c.flush();
        } catch (e) {
            throw new Error(/No tab|Invalid tab|closed|Cannot access|cannot be scripted|Frame/i.test(e.message) ? 'The tab was closed or went to another page, so the capture stopped.' : e.message);
        } finally { if (cur) cur.busy = false; }
        if (!cur) return;
        const st = status();
        if (st.media && st.media.drm) return fail(new Error('This video is protected against copying (DRM). Marquis does not capture it.'));
        // An unknown length (live, or a player that sets it only at the end) is not a failure: Save waits until it is known
        if ([...cur.collectors.values()].some(c => c.encrypted)) return fail(new Error('This video is encrypted. Marquis does not decrypt it.'));
        if ([...cur.states.values()].some(s => s.overflow)) return fail(new Error('This video is too large to capture in one go.'));
        if (cur.stage === 'detecting' && cur.collectors.size) cur.stage = 'collecting';
        if (cur.stage === 'detecting' && st.media && st.media.time > 8 && ++cur.quiet > 3) return fail(new Error('This player does not feed its video through Media Source, so there is nothing Marquis can collect from it.'));
        emit();
    }

    // The player (MediaSource) with the most data: one page can have several (a preview and the main video).
    function group() {
        if (!cur) return null;
        const groups = new Map();
        for (const c of cur.collectors.values()) {
            const k = `${c.frameId}:${c.source}`;
            if (!groups.has(k)) groups.set(k, { frameId: c.frameId, source: c.source, list: [] });
            groups.get(k).list.push(c);
        }
        let best = null, most = -1;
        for (const g of groups.values()) { const n = g.list.reduce((s, c) => s + c.info().bytes, 0); if (n > most) { most = n; best = g; } }
        return best;
    }
    function status() {
        if (!cur) return null;
        const g = group(), st = g && cur.states.get(g.frameId), anyState = [...cur.states.values()][0];
        const buf = st && st.buffers.find(b => b.source === g.source);
        const duration = (buf && buf.duration) || (st && st.media && st.media.duration) || null;
        const tl = g ? MediaMux.timeline(g.list) : { tracks: [] };
        const covered = tl.tracks.length ? Math.max(0, Math.min(...tl.tracks.map(t => (t.end - t.start) - t.missing.reduce((s, m) => s + m[1] - m[0], 0)))) : 0;
        // what is still missing, in seconds: holes between pieces, and the start or end not played yet
        const gaps = tl.tracks.flatMap(t => t.missing.map(m => [m[0], m[1]]));
        if (tl.tracks.length && tl.start > 0.5) gaps.push([0, tl.start]);
        if (tl.tracks.length && duration && tl.end < duration - 0.5) gaps.push([tl.end, duration]);
        gaps.sort((a, b) => a[0] - b[0]);
        for (let i = gaps.length - 1; i > 0; i--) if (gaps[i][0] <= gaps[i - 1][1] + 0.3) { gaps[i - 1][1] = Math.max(gaps[i - 1][1], gaps[i][1]); gaps.splice(i, 1); } // one hole in picture and sound is one hole
        return { stage: cur.stage, error: cur.error, duration, covered, complete: !!(duration && covered >= duration - 0.5), missing: gaps,
            tracks: tl.tracks.map(t => t.kind), kind: g ? g.list[0].kind : '', media: (st || anyState || {}).media || null, saved: cur.saved || null };
    }

    // Browsers hold back video loading in a hidden tab, so the check runs (and its time counts) only while this page shows.
    const visible = () => new Promise((ok) => { if (!document.hidden) return ok(); const f = () => { if (!document.hidden) { document.removeEventListener('visibilitychange', f); ok(); } }; document.addEventListener('visibilitychange', f); });
    // The browser itself must open the file, show its picture and reach its end, or it is not saved.
    async function playable(blob, expect) {
        await visible();
        return new Promise((resolve) => {
            const video = expect.video, el = document.createElement(video ? 'video' : 'audio'), url = URL.createObjectURL(blob);
            el.muted = true; el.preload = 'auto';
            let timer = 0;
            const done = (ok, error) => { clearTimeout(timer); el.onerror = el.onloadedmetadata = el.onseeked = null; el.removeAttribute('src'); el.load(); URL.revokeObjectURL(url); resolve({ ok, error }); };
            const arm = () => { timer = setTimeout(() => (document.hidden ? visible().then(arm) : done(false, 'Your browser did not open the file in time.')), 20000); };
            arm();
            el.onerror = () => done(false, `Your browser could not play the file (${(el.error && el.error.message) || 'unknown error'}).`);
            el.onloadedmetadata = () => {
                if (video && !el.videoWidth) return done(false, 'The file has no picture your browser can show.');
                const d = el.duration;
                if (!(d > 0)) return done(false, 'The file has no length.');
                if (expect.duration && Number.isFinite(d) && Math.abs(d - expect.duration) > Math.max(1, expect.duration * 0.02)) return done(false, `The file plays for ${Math.round(d)} s instead of ${Math.round(expect.duration)} s.`);
                el.onseeked = () => done(true);
                el.currentTime = Math.max(0, (Number.isFinite(d) ? d : expect.duration || 0) - 0.5); // its end must be readable too
            };
            el.src = url;
        });
    }
    async function download(blob, filename) {
        const url = URL.createObjectURL(blob);
        const browserId = await chrome.downloads.download({ url, filename, saveAs: false, conflictAction: 'uniquify' });
        const off = (d) => { if (d.id === browserId && d.state && d.state.current !== 'in_progress') { chrome.downloads.onChanged.removeListener(off); URL.revokeObjectURL(url); } };
        chrome.downloads.onChanged.addListener(off);
        return browserId;
    }
    const nameFor = (name, ext) => `${DownloadCore.sanitizeName(String(name || '').replace(/\.(mp4|m4v|m4a|webm|weba)$/i, '')) || 'video'}.${ext}`;

    async function save(name) {
        if (!cur) throw new Error('No capture is running.');
        await poll().catch(() => {});
        const g = group(), st = status();
        if (!g) throw new Error('Nothing was collected yet. Play the video, then try again.');
        clearInterval(cur.timer);
        cur.stage = 'combining'; emit();
        const r = MediaMux.build(g.list, { duration: st.duration });
        if (!r.ok) {
            if (r.code === 'incomplete' || r.code === 'empty') { cur.stage = 'collecting'; cur.timer = setInterval(() => poll().catch(fail), 1000); emit(); throw new Error(r.error); } // keep collecting
            fail(new Error(r.error)); throw new Error(r.error);
        }
        cur.stage = 'validating'; emit();
        const k = MediaMux.check(r.head, r.size);
        if (!k.ok) { fail(new Error(`The file did not pass its check (${k.error}).`)); throw new Error(cur.error); }
        const video = r.tracks.some(t => t.kind === 'video'), type = r.kind === 'webm' ? (video ? 'video/webm' : 'audio/webm') : (video ? 'video/mp4' : 'audio/mp4');
        const blob = new Blob(r.parts.map(p => (p instanceof Uint8Array ? p : p[0].slice(p[1], p[2]))), { type });
        if (blob.size !== r.size) { fail(new Error('The file came out with the wrong size.')); throw new Error(cur.error); }
        const play = await playable(blob, { video, duration: r.duration });
        if (!play.ok) { fail(new Error(play.error)); throw new Error(cur.error); }
        const filename = nameFor(name || cur.title, r.kind === 'webm' ? (video ? 'webm' : 'weba') : (video ? 'mp4' : 'm4a'));
        const browserId = await download(blob, filename);
        cur.saved = { browserId, filename, size: r.size, kind: 'mse', container: r.kind, tracks: r.tracks.map(t => t.kind), page: cur.page };
        cur.stage = 'done'; emit();
        await release();
        return { ok: true, ...cur.saved };
    }

    async function saveBlob(tabId, frameId, src, name, expect = {}) {
        const tab = await chrome.tabs.get(tabId);
        if (tab.incognito) throw new Error('Marquis does not collect anything from private windows.');
        const parts = [];
        let size = null, type = '';
        for (let off = 0; size == null || off < size; off += SLICE) {
            const [res] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId || 0] }, world: 'MAIN', args: [src, off, SLICE],
                func: async (u, o, n) => {
                    try {
                        const b = await (await fetch(u)).blob(), bytes = new Uint8Array(await b.slice(o, o + n).arrayBuffer());
                        let s = ''; if (bytes.toBase64) s = bytes.toBase64(); else { for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); s = btoa(s); }
                        return { size: b.size, type: b.type, data: s };
                    } catch (e) { return { error: String(e && e.message || e) }; }
                } });
            const r = res && res.result;
            if (!r || r.error) throw new Error('The page no longer holds this video (it was released after loading). Reload the page, then try again.');
            size = r.size; type = r.type;
            parts.push(new Blob([b64(r.data)]));
            if (!size) break;
        }
        let blob = new Blob(parts, { type });
        if (!size || blob.size !== size) throw new Error('The video could not be read completely.');
        let audio = /^audio\//.test(type), duration = expect.duration, rebuilt = false;
        // A file made of fragments (as players and recorders write it) does not state its length, so browsers guess it;
        // it is joined again into a standard file, as for a captured stream. Any other file is saved as it is.
        const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer()), sniff = String.fromCharCode(...head.subarray(4, 8)) === 'ftyp' ? 'video/mp4' : head[0] === 0x1A && head[1] === 0x45 ? 'video/webm' : '';
        if (sniff && size <= 768 * 1024 * 1024) {
            const c = MediaMux.collector(sniff, (bytes) => new Blob([bytes]));
            c.push(new Uint8Array(await blob.arrayBuffer())); c.flush();
            const r = c.frags.length ? MediaMux.build([c], {}) : null;
            if (r && r.ok && MediaMux.check(r.head, r.size).ok) {
                audio = !r.tracks.some(t => t.kind === 'video');
                blob = new Blob(r.parts.map(p => (p instanceof Uint8Array ? p : p[0].slice(p[1], p[2]))), { type: `${audio ? 'audio' : 'video'}/${r.kind}` });
                duration = r.duration; rebuilt = true; type = blob.type;
            }
        }
        const play = await playable(blob, { video: !audio, duration });
        if (!play.ok) throw new Error(play.error);
        const ext = /webm/.test(type) ? (audio ? 'weba' : 'webm') : /mpeg/.test(type) && audio ? 'mp3' : audio ? 'm4a' : 'mp4';
        const filename = nameFor(name, ext);
        return { ok: true, browserId: await download(blob, filename), filename, size: blob.size, kind: 'blob', rebuilt };
    }

    // Takes the hook out of the page (player methods restored, token removed) and drops what was collected.
    async function release() {
        if (!cur) return;
        clearInterval(cur.timer);
        await unregister();
        await chrome.scripting.executeScript({ target: { tabId: cur.tabId, allFrames: true }, world: 'MAIN', args: [KEY],
            func: (k) => { const api = window[Symbol.for(k)]; if (api) api.stop(); else try { sessionStorage.removeItem(k); } catch { /* opaque */ } } }).catch(() => {});
        cur.collectors.clear();
    }
    async function stop() { if (!cur) return; await release(); cur = null; }
    addEventListener('pagehide', () => { stop(); });

    return { start, status, save, saveBlob, stop, active: () => !!cur && cur.stage !== 'done' && cur.stage !== 'failed', tabId: () => (cur ? cur.tabId : null) };
})();
