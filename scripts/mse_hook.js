// Marquis Media Source capture, page side (MAIN world, document_start). Registered by My Downloads (media_capture.js)
// only while you capture a stream, and active only in the tab you chose: before reloading that tab Marquis puts a
// one-time token in the tab's sessionStorage, and without it this script returns at once and changes nothing.
// When active it keeps a copy of the media data the page's player gives its SourceBuffers (no addresses, cookies,
// other requests or page content), until Marquis takes it; stop() puts the player's methods back.
(() => {
    const KEY = 'marquis-mse-capture';
    let token = null;
    try { token = sessionStorage.getItem(KEY); } catch { return; } // opaque or sandboxed frames: nothing to do
    if (!token || !window.MediaSource || window[Symbol.for(KEY)]) return;
    if (!(Number(token.split('.')[1]) > Date.now())) { try { sessionStorage.removeItem(KEY); } catch { /* gone */ } return; } // the token lasts 10 minutes
    const CAP = 768 * 1024 * 1024; // held here only until Marquis takes it (about every second)
    const MS = MediaSource.prototype, SB = SourceBuffer.prototype;
    const orig = { add: MS.addSourceBuffer, append: SB.appendBuffer, abort: SB.abort, change: SB.changeType };
    const buffers = [], byBuffer = new WeakMap(), sources = new WeakMap();
    let held = 0, overflow = false, nextSource = 1, asked = Date.now();
    // Marquis asks about every second; if it stops asking (My Downloads was closed), stop collecting and put the page back
    const idle = setInterval(() => { if (Date.now() - asked > 180000) api.stop(); }, 15000);
    const view = (d) => (d instanceof ArrayBuffer ? new Uint8Array(d.slice(0)) : ArrayBuffer.isView(d) ? new Uint8Array(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength)) : null);
    MS.addSourceBuffer = function (type) {
        const sb = orig.add.call(this, type);
        if (!sources.has(this)) sources.set(this, nextSource++);
        const b = { id: buffers.length + 1, source: sources.get(this), ms: this, type: String(type), parts: [], appended: 0 };
        buffers.push(b);
        byBuffer.set(sb, b);
        return sb;
    };
    SB.appendBuffer = function (data) {
        const b = byBuffer.get(this);
        if (b) {
            const bytes = view(data);
            if (bytes && held + bytes.length <= CAP) { b.parts.push({ t: this.timestampOffset || 0, bytes }); held += bytes.length; b.appended += bytes.length; }
            else if (bytes) overflow = true;
        }
        return orig.append.call(this, data);
    };
    SB.abort = function () { const b = byBuffer.get(this); if (b) b.parts.push({ reset: true }); return orig.abort.call(this); };
    if (orig.change) SB.changeType = function (type) { const b = byBuffer.get(this); if (b) b.parts.push({ type: String(type) }); return orig.change.call(this, type); };
    const media = () => [...document.querySelectorAll('video, audio')].find(m => !m.paused || m.currentTime > 0) || document.querySelector('video, audio');
    const b64 = (u8) => { if (u8.toBase64) return u8.toBase64(); let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
    const api = {
        token,
        // What has been collected so far, and the player's position and length.
        state() {
            asked = Date.now();
            const m = media();
            return { overflow, held, buffers: buffers.map(b => ({ id: b.id, source: b.source, type: b.type, appended: b.appended, duration: Number.isFinite(b.ms.duration) ? b.ms.duration : null, ended: b.ms.readyState === 'ended' })),
                media: m ? { duration: Number.isFinite(m.duration) ? m.duration : null, live: m.duration === Infinity, time: m.currentTime, paused: m.paused, ended: m.ended, drm: !!m.mediaKeys } : null };
        },
        // Hands over (and forgets) up to max bytes of collected pieces, in the order they were appended.
        take(max = 8 * 1024 * 1024) {
            asked = Date.now();
            const out = [];
            let n = 0;
            for (const b of buffers) {
                while (b.parts.length && n < max) {
                    const p = b.parts.shift();
                    if (p.bytes) { held -= p.bytes.length; n += p.bytes.length; out.push({ id: b.id, t: p.t, data: b64(p.bytes) }); }
                    else out.push({ id: b.id, reset: !!p.reset, type: p.type || null });
                }
            }
            return { parts: out, more: buffers.some(b => b.parts.length) };
        },
        stop() {
            clearInterval(idle);
            MS.addSourceBuffer = orig.add; SB.appendBuffer = orig.append; SB.abort = orig.abort;
            if (orig.change) SB.changeType = orig.change;
            buffers.length = 0; held = 0;
            try { sessionStorage.removeItem(KEY); } catch { /* gone */ }
            delete window[Symbol.for(KEY)];
        },
    };
    Object.defineProperty(window, Symbol.for(KEY), { value: api, configurable: true });
})();
