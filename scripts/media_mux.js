// Marquis media assembly (My Downloads > Videos & Audio > Capture stream). A player that uses Media Source gives its
// SourceBuffers the video in pieces: a fragmented-MP4 (or WebM) start, then fragments, in the order it chose, with
// repeats after a seek and new starts when the quality changes. This turns what was collected into one ordinary file:
// an MP4 with its sample tables rebuilt (video and sound tracks together, in time order) or a WebM with its clusters
// in order. Pieces it cannot read are never joined; gaps are reported instead of writing a file that stops early.
// Used by download_manager.html (media_capture.js) and tests/media_mux.selftest.js (Node). Pure: no browser APIs.
//   collector(type, store)  -> { push(bytes, timestampOffset), reset(), flush(), info() }   one per SourceBuffer
//       store(bytes) keeps one fragment's bytes and returns a reference (a Blob in the page, the bytes in Node)
//   timeline(collectors)    -> { start, end, tracks: [{ kind, start, end, missing }] }       what has been collected
//   build(collectors, { duration, start }) -> { ok, kind, parts, head, size, duration, tracks, notes }
//                            | { ok: false, code, error, missing? }
//       parts, in file order: Uint8Array | [ref, start, end] (a slice of a stored fragment)
//   check(head, size)       -> { ok, kind, tracks, duration } | { ok: false, error }   reads back the start of a built file
const MediaMux = (() => {
    const GAP = 0.3, EDGE = 0.5; // seconds: a jump larger than GAP is a hole; the ends may differ from the player's by EDGE
    const MAX_SAMPLES = 2e6;

    // ---------- bytes ----------
    const u16 = (b, o) => (b[o] << 8) | b[o + 1];
    const u32 = (b, o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
    const i32 = (b, o) => (b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3];
    const u64 = (b, o) => u32(b, o) * 2 ** 32 + u32(b, o + 4);
    const fourcc = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
    const concat = (list) => { let n = 0; for (const x of list) n += x.length; const out = new Uint8Array(n); let o = 0; for (const x of list) { out.set(x, o); o += x.length; } return out; };
    const sig = (b) => { let h = 2166136261; for (let i = 0; i < b.length; i++) h = Math.imul(h ^ b[i], 16777619); return `${b.length}:${h >>> 0}`; };
    const fail = (code, error, extra) => ({ ok: false, code, error, ...extra });
    const has = (b, cc) => { for (let i = 0; i + 4 <= b.length; i++) if (fourcc(b, i) === cc) return true; return false; }; // e.g. 'sinf' (protection info) in a sample entry

    // ---------- ISO BMFF reading ----------
    // Complete boxes between start and end; stops at the first one that is cut off (more bytes may still come).
    function* boxes(b, start = 0, end = b.length) {
        let o = start;
        while (o + 8 <= end) {
            let size = u32(b, o), hdr = 8;
            if (size === 1) { if (o + 16 > end) return; size = u64(b, o + 8); hdr = 16; }
            if (size < hdr) { yield { type: '!bad', start: o, end: o }; return; }
            if (o + size > end) return;
            yield { type: fourcc(b, o + 4), start: o, hdr, body: o + hdr, end: o + size };
            o += size;
        }
    }
    const kids = (b, box, type) => { const out = []; if (box) for (const c of boxes(b, box.body, box.end)) if (c.type === type) out.push(c); return out; };
    const kid = (b, box, type) => kids(b, box, type)[0] || null;
    const rootOf = (b) => ({ body: u32(b, 0) === 1 ? 16 : 8, end: b.length });

    // An MP4 start (moov): its tracks and what the fragments need from it.
    function readMoov(b) {
        const root = rootOf(b), trex = new Map(), mvex = kid(b, root, 'mvex');
        for (const t of kids(b, mvex, 'trex')) trex.set(u32(b, t.body + 4), { sdi: u32(b, t.body + 8), dur: u32(b, t.body + 12), size: u32(b, t.body + 16), flags: u32(b, t.body + 20) });
        const pssh = !!kid(b, root, 'pssh'), tracks = [];
        for (const tr of kids(b, root, 'trak')) {
            const tkhd = kid(b, tr, 'tkhd'), mdia = kid(b, tr, 'mdia'), mdhd = kid(b, mdia, 'mdhd'), hdlr = kid(b, mdia, 'hdlr');
            const minf = kid(b, mdia, 'minf'), stbl = kid(b, minf, 'stbl'), stsd = kid(b, stbl, 'stsd');
            if (!tkhd || !mdhd || !hdlr || !stsd) return null;
            const id = u32(b, tkhd.body + (b[tkhd.body] === 1 ? 20 : 12)), v = b[mdhd.body];
            const entry = fourcc(b, stsd.body + 12), handler = fourcc(b, hdlr.body + 8);
            const elst = kid(b, kid(b, tr, 'edts'), 'elst');
            let mediaTime = 0; // where the original edit list starts showing the track (B-frame delay), in its own units
            if (elst) {
                const ev = b[elst.body], n = u32(b, elst.body + 4), w = ev === 1 ? 8 : 4;
                for (let i = 0, o = elst.body + 8; i < n && o + 2 * w + 4 <= elst.end; i++, o += 2 * w + 4) {
                    const mt = ev === 1 ? (b[o + 8] & 0x80 ? -1 : u64(b, o + 8)) : i32(b, o + 4);
                    if (mt >= 0) { mediaTime = mt; break; }
                }
            }
            tracks.push({
                id, handler, codec: entry, timescale: u32(b, mdhd.body + (v === 1 ? 20 : 12)), language: u16(b, mdhd.body + (v === 1 ? 32 : 20)),
                width: u32(b, tkhd.end - 8), height: u32(b, tkhd.end - 4), mediaTime,
                encrypted: pssh || /^enc[vats]$/.test(entry) || has(b.subarray(stsd.start, stsd.end), 'sinf'),
                trex: trex.get(id) || { sdi: 1, dur: 0, size: 0, flags: 0 },
                hdlr: b.slice(hdlr.start, hdlr.end), stsd: b.slice(stsd.start, stsd.end),
                media: [...boxes(b, minf.body, minf.end)].filter(c => c.type !== 'stbl' && c.type !== '!bad').map(c => b.slice(c.start, c.end)),
            });
        }
        return tracks.length ? tracks : null;
    }

    // One fragment (moof followed by its mdat, as one byte array): per track, its decode time and samples, with each
    // sample's place in that array.
    function readMoof(b, init) {
        const root = rootOf(b), out = [];
        let prevEnd = 0;
        for (const traf of kids(b, root, 'traf')) {
            const tfhd = kid(b, traf, 'tfhd');
            if (!tfhd) return { error: 'unreadable' };
            const fl = u32(b, tfhd.body) & 0xffffff, id = u32(b, tfhd.body + 4);
            let p = tfhd.body + 8;
            if (fl & 1) return { error: 'layout' }; // absolute data offsets: only meaningful inside the original file
            const sdi = fl & 2 ? u32(b, p) : null; if (fl & 2) p += 4;
            const dDur = fl & 8 ? u32(b, p) : null; if (fl & 8) p += 4;
            const dSize = fl & 0x10 ? u32(b, p) : null; if (fl & 0x10) p += 4;
            const dFlags = fl & 0x20 ? u32(b, p) : null;
            const track = init.find(t => t.id === id);
            if (!track) continue;
            const tfdt = kid(b, traf, 'tfdt');
            if (!tfdt) return { error: 'untimed' };
            if (kid(b, traf, 'senc') || kid(b, traf, 'saiz')) return { error: 'protected' };
            const base = b[tfdt.body] === 1 ? u64(b, tfdt.body + 4) : u32(b, tfdt.body + 4);
            const baseOff = fl & 0x20000 ? 0 : prevEnd, samples = [];
            let pos = baseOff;
            for (const trun of kids(b, traf, 'trun')) {
                const v = b[trun.body], tf = u32(b, trun.body) & 0xffffff, count = u32(b, trun.body + 4);
                let q = trun.body + 8;
                if (tf & 1) { pos = baseOff + i32(b, q); q += 4; }
                const firstFlags = tf & 4 ? u32(b, q) : null; if (tf & 4) q += 4;
                if (samples.length + count > MAX_SAMPLES) return { error: 'unreadable' };
                for (let i = 0; i < count; i++) {
                    const dur = tf & 0x100 ? u32(b, q) : (dDur ?? track.trex.dur); if (tf & 0x100) q += 4;
                    const size = tf & 0x200 ? u32(b, q) : (dSize ?? track.trex.size); if (tf & 0x200) q += 4;
                    let flags = tf & 0x400 ? u32(b, q) : (dFlags ?? track.trex.flags); if (tf & 0x400) q += 4;
                    if (i === 0 && firstFlags != null) flags = firstFlags;
                    const cto = tf & 0x800 ? (v === 1 ? i32(b, q) : u32(b, q)) : 0; if (tf & 0x800) q += 4;
                    if (q > trun.end || pos < 0 || pos + size > b.length) return { error: 'unreadable' };
                    samples.push({ dur, size, sync: !(flags & 0x10000), cto, off: pos });
                    pos += size;
                }
            }
            prevEnd = pos;
            if (samples.length) out.push({ id, base, sdi: sdi ?? (track.trex.sdi || 1), samples });
        }
        return { trafs: out };
    }

    // ---------- WebM (EBML) reading ----------
    const ID = { EBML: 0x1A45DFA3, SEGMENT: 0x18538067, INFO: 0x1549A966, TRACKS: 0x1654AE6B, CLUSTER: 0x1F43B675, TIMECODE: 0xE7,
        SIMPLEBLOCK: 0xA3, BLOCKGROUP: 0xA0, BLOCK: 0xA1, SCALE: 0x2AD7B1, DURATION: 0x4489, TRACKENTRY: 0xAE, TRACKTYPE: 0x83, ENCODINGS: 0x6D80, CODEC: 0x86 };
    const LEVEL1 = new Set([0x114D9B74, ID.INFO, ID.TRACKS, ID.CLUSTER, 0x1C53BB6B, 0x1254C367, 0x1043A770, 0x1941A469, ID.EBML, ID.SEGMENT]);
    function vint(b, o, keepMarker) {
        if (o >= b.length) return null;
        let len = 1, mask = 0x80;
        while (len <= 8 && !(b[o] & mask)) { len++; mask >>= 1; }
        if (len > 8) return { bad: true };
        if (o + len > b.length) return null;
        let v = keepMarker ? b[o] : b[o] & (mask - 1), ones = (b[o] & (mask - 1)) === mask - 1;
        for (let i = 1; i < len; i++) { v = v * 256 + b[o + i]; if (b[o + i] !== 0xff) ones = false; }
        return { len, v, unknown: ones };
    }
    // One element's header at o: { id, size (null = unknown), body, end (null when unknown) } | null (cut off) | { bad }
    function el(b, o) {
        const id = vint(b, o, true);
        if (!id) return null;
        if (id.bad || id.len > 4) return { bad: true };
        const sz = vint(b, o + id.len);
        if (!sz) return null;
        if (sz.bad) return { bad: true };
        const body = o + id.len + sz.len;
        return { id: id.v, size: sz.unknown ? null : sz.v, body, end: sz.unknown ? null : body + sz.v, start: o };
    }
    const uintOf = (b, o, n) => { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + b[o + i]; return v; };
    function children(b, start, end, fn) {
        for (let o = start; o < end;) { const e = el(b, o); if (!e || e.bad || e.end == null || e.end > end) return false; fn(e); o = e.end; }
        return true;
    }
    function readWebmInit(header, info, tracks) {
        let scale = 1e6, encrypted = false;
        const ie = el(info, 0);
        children(info, ie.body, ie.end, (e) => { if (e.id === ID.SCALE) scale = uintOf(info, e.body, e.size); });
        const list = [], te = el(tracks, 0);
        children(tracks, te.body, te.end, (t) => {
            if (t.id !== ID.TRACKENTRY) return;
            const tr = { kind: 'other', codec: '' };
            children(tracks, t.body, t.end, (c) => {
                if (c.id === ID.TRACKTYPE) tr.kind = { 1: 'video', 2: 'audio' }[uintOf(tracks, c.body, c.size)] || 'other';
                if (c.id === ID.CODEC) tr.codec = String.fromCharCode(...tracks.subarray(c.body, c.end));
                if (c.id === 0xD7) tr.number = uintOf(tracks, c.body, c.size); // TrackNumber
                if (c.id === ID.ENCODINGS) encrypted = true;
            });
            list.push(tr);
        });
        return { scale, encrypted, tracks: list, header, info, trackBytes: tracks, sig: `${sig(info)}|${sig(tracks)}` };
    }
    // A cluster: its time, where its Timecode value sits (so the file can start at zero), its last block's time, and per
    // track the time of its first key frame (for the seek index).
    function readCluster(b, scale) {
        const ce = el(b, 0), end = ce.end ?? b.length, prev = new Map(), keys = {};
        let tc = null, tcAt = 0, tcLen = 0, last = 0, step = 0;
        const block = (o, n, key) => { // key: a BlockGroup's answer (no ReferenceBlock); null reads a SimpleBlock's flag
            const tn = vint(b, o);
            if (!tn || tn.bad || o + tn.len + 2 > n) return;
            const rel = (b[o + tn.len] << 24 >> 16) | b[o + tn.len + 1], p = prev.get(tn.v);
            if ((key ?? (o + tn.len + 2 < n && (b[o + tn.len + 2] & 0x80) !== 0)) && keys[tn.v] == null) keys[tn.v] = rel;
            if (p != null && rel > p && (!step || rel - p < step)) step = rel - p;
            prev.set(tn.v, rel);
            if (rel > last) last = rel;
        };
        for (let o = ce.body; o < end;) {
            const e = el(b, o);
            if (!e || e.bad || e.end == null || e.end > end) break;
            if (e.id === ID.TIMECODE) { tc = uintOf(b, e.body, e.size); tcAt = e.body; tcLen = e.size; }
            else if (e.id === ID.SIMPLEBLOCK) block(e.body, e.end, null);
            else if (e.id === ID.BLOCKGROUP) {
                let blk = null, ref = false;
                children(b, e.body, e.end, (g) => { if (g.id === ID.BLOCK) blk = g; else if (g.id === 0xFB) ref = true; }); // 0xFB ReferenceBlock
                if (blk) block(blk.body, blk.end, !ref);
            }
            o = e.end;
        }
        if (tc == null || !tcLen) return null;
        const unit = scale / 1e9;
        return { time: tc * unit, end: (tc + last + (step || Math.round(0.02 / unit))) * unit, tcAt, tcLen, keys };
    }

    // ---------- collecting ----------
    function collector(type, store = (x) => x) {
        const mime = String(type || '').toLowerCase(), webm = /webm/.test(mime), mp4 = /mp4/.test(mime);
        const inits = [], frags = [];
        let pend = new Uint8Array(0), cur = -1, tso = 0, ftyp = null, moof = null, broken = '', encrypted = false, bytes = 0;
        let wHeader = null, wInfo = null, inSegment = false; // WebM: EBML header, then the Segment's children
        const addInit = (init) => { const i = inits.findIndex(x => x.sig === init.sig); cur = i >= 0 ? i : inits.push(init) - 1; if (init.encrypted) encrypted = true; };
        function parseMp4() {
            let used = 0;
            for (const bx of boxes(pend)) {
                if (bx.type === '!bad') { broken = 'unreadable'; used = pend.length; break; }
                used = bx.end;
                if (bx.type === 'ftyp') ftyp = pend.slice(bx.start, bx.end);
                else if (bx.type === 'moov') {
                    const tracks = readMoov(pend.slice(bx.start, bx.end));
                    if (!tracks) { broken = 'unreadable'; continue; }
                    addInit({ tracks, ftyp, sig: tracks.map(t => `${t.handler}/${t.timescale}/${sig(t.stsd)}`).join('|'), encrypted: tracks.some(t => t.encrypted) });
                } else if (bx.type === 'moof') moof = pend.slice(bx.start, bx.end);
                else if (bx.type === 'mdat' && moof && cur >= 0) {
                    const pair = concat([moof, pend.subarray(bx.start, bx.end)]), r = readMoof(pair, inits[cur].tracks);
                    moof = null;
                    if (r.error === 'protected') { encrypted = true; continue; }
                    if (r.error) { broken = r.error; continue; }
                    if (!r.trafs.length) continue;
                    frags.push({ init: cur, tso, trafs: r.trafs, ref: store(pair), size: pair.length });
                    bytes += pair.length;
                }
            }
            pend = pend.slice(used);
        }
        function parseWebm(final) {
            let o = 0;
            for (;;) {
                const e = el(pend, o);
                if (!e) break;
                if (e.bad) { broken = 'unreadable'; o = pend.length; break; }
                if (e.id === ID.EBML) { if (e.end == null || e.end > pend.length) break; wHeader = pend.slice(o, e.end); inSegment = false; o = e.end; continue; }
                if (e.id === ID.SEGMENT) { inSegment = true; o = e.body; continue; } // its children follow
                if (!inSegment) { broken = 'unreadable'; o = pend.length; break; }
                let end = e.end;
                if (end == null) { // unknown size (a live cluster): it ends where the next top-level element starts
                    for (let p = e.body; p < pend.length;) {
                        const c = el(pend, p);
                        if (!c || c.bad) break;
                        if (LEVEL1.has(c.id)) { end = p; break; }
                        if (c.end == null || c.end > pend.length) break;
                        p = c.end;
                        if (p === pend.length && final) end = p;
                    }
                    if (end == null) break;
                } else if (end > pend.length) break;
                if (e.id === ID.INFO) wInfo = pend.slice(o, end);
                else if (e.id === ID.TRACKS && wHeader && wInfo) addInit(readWebmInit(wHeader, wInfo, pend.slice(o, end)));
                else if (e.id === ID.CLUSTER && cur >= 0) {
                    const cl = pend.slice(o, end), c = readCluster(cl, inits[cur].scale);
                    if (c) { frags.push({ init: cur, tso, ...c, ref: store(cl), size: cl.length }); bytes += cl.length; }
                }
                o = end;
            }
            pend = pend.slice(o);
        }
        const parse = (final) => { if (broken) return; if (webm) parseWebm(final); else if (mp4) parseMp4(); };
        return {
            type: mime, kind: webm ? 'webm' : mp4 ? 'mp4' : 'other', inits, frags,
            push(chunk, offset = 0) { if (!webm && !mp4) return; tso = Number(offset) || 0; pend = pend.length ? concat([pend, chunk]) : chunk.slice(); parse(false); },
            reset() { pend = new Uint8Array(0); moof = null; }, // the player's abort(): a cut-off piece never joins the next one
            flush() { parse(true); },
            info: () => ({ kind: webm ? 'webm' : mp4 ? 'mp4' : 'other', type: mime, inits: inits.length, fragments: frags.length, bytes, encrypted, broken }),
            get encrypted() { return encrypted; }, get broken() { return broken; },
        };
    }

    // ---------- time line ----------
    // Per track: the pieces to use, in time order, repeats left out, and where pieces are missing. A source whose quality
    // changed uses the start (init) with the most coverage; pieces of other qualities are not mixed in.
    function lane(pieces, meta) {
        pieces.sort((a, b) => a.start - b.start || b.end - a.end);
        const use = [], missing = [];
        let end = null, covered = 0;
        for (const p of pieces) {
            if (!(p.end - p.start > 0)) continue;
            if (end != null && p.end <= end + 0.02) continue; // a repeat (seeking back loads pieces again)
            if (end != null && p.start < end - GAP) continue; // overlaps a piece already used by more than a gap: not joined
            if (end != null && p.start > end + GAP) missing.push([end, p.start]);
            use.push(p);
            covered += p.end - Math.max(p.start, end ?? p.start);
            end = p.end;
        }
        return { ...meta, use, missing, covered, start: use.length ? use[0].start : null, end };
    }
    function trackPlan(c) {
        const plans = [];
        for (let i = 0; i < c.inits.length; i++) {
            const init = c.inits[i], fr = c.frags.filter(f => f.init === i), tracks = [];
            if (c.kind === 'webm') {
                const has = (k) => init.tracks.some(t => t.kind === k), kind = has('video') && has('audio') ? 'video and audio' : has('video') ? 'video' : 'audio';
                tracks.push(lane(fr.map(f => ({ start: f.time + f.tso, end: f.end + f.tso, f })), { kind, init }));
            } else for (const t of init.tracks) {
                const pieces = [];
                for (const f of fr) for (const tf of f.trafs) if (tf.id === t.id) {
                    const ticks = tf.samples.reduce((s, x) => s + x.dur, 0), start = tf.base / t.timescale + f.tso;
                    pieces.push({ start, end: start + ticks / t.timescale, f, tf });
                }
                tracks.push(lane(pieces, { kind: t.handler === 'vide' ? 'video' : t.handler === 'soun' ? 'audio' : 'other', init, track: t }));
            }
            plans.push({ tracks, covered: tracks.length ? Math.min(...tracks.map(t => t.covered)) : 0 });
        }
        plans.sort((a, b) => b.covered - a.covered);
        return { best: plans[0] || null, qualities: plans.filter(p => p.covered > 0).length };
    }
    function timeline(collectors) {
        const tracks = [];
        for (const c of collectors) { const plan = trackPlan(c); if (plan.best) tracks.push(...plan.best.tracks.filter(t => t.use.length)); }
        return { start: tracks.length ? Math.min(...tracks.map(t => t.start)) : null, end: tracks.length ? Math.min(...tracks.map(t => t.end)) : null,
            tracks: tracks.map(t => ({ kind: t.kind, start: t.start, end: t.end, missing: t.missing })) };
    }

    // ---------- MP4 writing ----------
    const be = (n, v) => { const a = new Uint8Array(n); let x = v; for (let i = n - 1; i >= 0; i--) { a[i] = x % 256; x = Math.floor(x / 256); } return a; };
    const str = (s) => Uint8Array.from(s, ch => ch.charCodeAt(0));
    const box = (type, ...parts) => { const body = concat(parts.flat(Infinity)); return concat([be(4, body.length + 8), str(type), body]); };
    const full = (type, version, flags, ...parts) => box(type, Uint8Array.of(version), be(3, flags), ...parts);
    const MATRIX = concat([0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000].map(v => be(4, v)));
    const signed32 = (v) => be(4, v < 0 ? v + 2 ** 32 : v);
    const runs = (values) => { const out = []; for (const v of values) { const l = out[out.length - 1]; if (l && l[1] === v) l[0]++; else out.push([1, v]); } return out; };

    function buildMp4(lanes) {
        const globalStart = Math.min(...lanes.map(l => l.start));
        const out = lanes.map((l, i) => {
            const t = l.track, ts = t.timescale, samples = [], chunks = [];
            let ticks = 0;
            for (const p of l.use) {
                const want = Math.round((p.start - l.start) * ts), last = samples[samples.length - 1];
                if (last && want !== ticks && last.dur + want - ticks >= 1) { last.dur += want - ticks; ticks = want; } // keeps the tracks in step
                let chunk = null;
                for (const s of p.tf.samples) {
                    samples.push({ dur: s.dur, size: s.size, sync: s.sync, cto: s.cto });
                    ticks += s.dur;
                    if (chunk && chunk.end === s.off) { chunk.end += s.size; chunk.count++; }
                    else { chunk = { lane: i, ref: p.f.ref, start: s.off, end: s.off + s.size, count: 1, sdi: p.tf.sdi, time: p.start }; chunks.push(chunk); }
                }
            }
            return { l, t, samples, chunks, ticks, offset: l.start - globalStart };
        });
        const chunks = out.flatMap(o => o.chunks).sort((a, b) => a.time - b.time || a.lane - b.lane);
        const data = chunks.reduce((s, c) => s + c.end - c.start, 0);
        const ftyp = box('ftyp', str('isom'), be(4, 0x200), str('isomiso2avc1mp41'));
        const big = data > 2 ** 32 - 2 ** 24, mdatHead = big ? concat([be(4, 1), str('mdat'), be(8, data + 16)]) : concat([be(4, data + 8), str('mdat')]);
        const movieMs = Math.round(Math.max(...out.map(o => (o.offset + o.ticks / o.t.timescale) * 1000)));
        const moov = (placed) => {
            const traks = out.map((o, i) => {
                const t = o.t, s = o.samples, ms = Math.round((o.ticks / t.timescale) * 1000), audio = t.handler === 'soun';
                const tkhd = full('tkhd', 0, 3, be(4, 0), be(4, 0), be(4, i + 1), be(4, 0), be(4, ms), be(8, 0), be(2, 0), be(2, 0), be(2, audio ? 0x100 : 0), be(2, 0), MATRIX, be(4, t.width), be(4, t.height));
                const edits = [];
                if (o.offset > 0.001) edits.push([Math.round(o.offset * 1000), -1]);
                edits.push([ms, t.mediaTime]);
                const elst = full('elst', 0, 0, be(4, edits.length), edits.map(([d, m]) => [be(4, d), signed32(m), be(4, 0x10000)]));
                const mdhd = full('mdhd', 0, 0, be(4, 0), be(4, 0), be(4, t.timescale), be(4, o.ticks), be(2, t.language), be(2, 0));
                const stts = runs(s.map(x => x.dur)), neg = s.some(x => x.cto < 0);
                const stbl = [t.stsd, full('stts', 0, 0, be(4, stts.length), stts.map(([n, d]) => [be(4, n), be(4, d)]))];
                if (s.some(x => x.cto)) { const c = runs(s.map(x => x.cto)); stbl.push(full('ctts', neg ? 1 : 0, 0, be(4, c.length), c.map(([n, v]) => [be(4, n), signed32(v)]))); }
                if (!audio && s.some(x => !x.sync)) { const sync = []; s.forEach((x, k) => { if (x.sync) sync.push(k + 1); }); stbl.push(full('stss', 0, 0, be(4, sync.length), sync.map(n => be(4, n)))); }
                const own = placed.filter(c => c.lane === i), stsc = [];
                own.forEach((c, k) => { const l = stsc[stsc.length - 1]; if (!l || l[1] !== c.count || l[2] !== c.sdi) stsc.push([k + 1, c.count, c.sdi]); });
                stbl.push(full('stsc', 0, 0, be(4, stsc.length), stsc.map(e => e.map(v => be(4, v)))));
                stbl.push(full('stsz', 0, 0, be(4, 0), be(4, s.length), s.map(x => be(4, x.size))));
                stbl.push(big ? full('co64', 0, 0, be(4, own.length), own.map(c => be(8, c.at))) : full('stco', 0, 0, be(4, own.length), own.map(c => be(4, c.at))));
                return box('trak', tkhd, box('edts', elst), box('mdia', mdhd, t.hdlr, box('minf', ...t.media, box('stbl', ...stbl))));
            });
            const mvhd = full('mvhd', 0, 0, be(4, 0), be(4, 0), be(4, 1000), be(4, movieMs), be(4, 0x10000), be(2, 0x100), be(10, 0), MATRIX, be(24, 0), be(4, out.length + 1));
            return box('moov', mvhd, ...traks);
        };
        let at = ftyp.length + moov(chunks.map(c => ({ ...c, at: 0 }))).length + mdatHead.length; // the header's size does not depend on the offsets
        const placed = chunks.map(c => { const x = { ...c, at }; at += c.end - c.start; return x; });
        const head = concat([ftyp, moov(placed), mdatHead]);
        return { ok: true, kind: 'mp4', parts: [head, ...chunks.map(c => [c.ref, c.start, c.end])], head, size: head.length + data, duration: movieMs / 1000,
            tracks: out.map(o => ({ kind: o.l.kind, codec: o.t.codec, samples: o.samples.length, duration: o.ticks / o.t.timescale, width: o.t.width / 65536, height: o.t.height / 65536 })) };
    }

    // ---------- WebM writing ----------
    function buildWebm(l) {
        const init = l.init, unit = init.scale / 1e9, start = l.start, keep = [];
        const ie = el(init.info, 0);
        children(init.info, ie.body, ie.end, (e) => { if (e.id !== ID.DURATION) keep.push(init.info.subarray(e.start, e.end)); });
        const dur = new Uint8Array(8);
        new DataView(dur.buffer).setFloat64(0, (l.end - start) / unit);
        keep.push(concat([Uint8Array.of(0x44, 0x89, 0x88), dur]));
        const body = concat(keep), info = concat([Uint8Array.of(0x15, 0x49, 0xA9, 0x66, 0x01), be(7, body.length), body]);
        // A seek index (Cues) before the clusters: without it some browsers (Firefox) cannot seek in the file.
        // Each point is 27 bytes (fixed-width numbers), so the clusters' positions are known before it is written.
        const track = (init.tracks.find(t => t.kind === 'video') || init.tracks[0] || {}).number;
        const times = l.use.map(p => Math.round((p.start - start) / unit)); // each cluster's time from the file's start
        const keyed = track > 0 && track < 256 ? l.use.map((p, i) => (p.f.keys && p.f.keys[track] != null ? i : -1)).filter(i => i >= 0) : [];
        let at = info.length + init.trackBytes.length + (keyed.length ? 12 + 27 * keyed.length : 0); // a cluster's position in the Segment
        const points = [];
        for (let i = 0, k = 0; i < l.use.length; i++) {
            if (keyed[k] === i) { points.push(Uint8Array.of(0xBB, 0x99, 0xB3, 0x88), be(8, Math.max(0, times[i] + l.use[i].f.keys[track])), Uint8Array.of(0xB7, 0x8D, 0xF7, 0x81, track, 0xF1, 0x88), be(8, at)); k++; }
            at += l.use[i].f.size;
        }
        const cues = keyed.length ? concat([Uint8Array.of(0x1C, 0x53, 0xBB, 0x6B, 0x01), be(7, 27 * keyed.length), ...points]) : new Uint8Array(0);
        const head = concat([init.header, Uint8Array.of(0x18, 0x53, 0x80, 0x67, 0x01, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF), info, init.trackBytes, cues]);
        const parts = [head];
        let size = head.length;
        for (let i = 0; i < l.use.length; i++) {
            const f = l.use[i].f, v = times[i];
            if (v < 0 || v >= 2 ** (8 * f.tcLen)) return fail('unreadable', 'The video\'s time stamps could not be read.');
            parts.push([f.ref, 0, f.tcAt], be(f.tcLen, v), [f.ref, f.tcAt + f.tcLen, f.size]);
            size += f.size;
        }
        return { ok: true, kind: 'webm', parts, head, size, duration: l.end - start, tracks: init.tracks.map(t => ({ kind: t.kind, codec: t.codec })) };
    }

    // ---------- build ----------
    const clock = (s) => { const t = Math.max(0, Math.round(s)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
    function build(collectors, opts = {}) {
        collectors.forEach(c => c.flush());
        const list = collectors.filter(c => c.kind !== 'other' && c.frags.length);
        if (collectors.some(c => c.encrypted)) return fail('protected', 'This video is protected against copying (encrypted). Marquis does not decrypt it.');
        if (collectors.some(c => c.broken)) return fail('unreadable', 'Some pieces of this video could not be read, so it cannot be put together safely.');
        if (list.some(c => c.kind === 'webm') && list.length > 1) return fail('separate-webm', 'The picture and the sound of this video arrive separately as WebM. Marquis can join separate picture and sound only for MP4 videos.');
        const lanes = [], notes = [];
        for (const c of list) {
            const plan = trackPlan(c);
            if (plan.qualities > 1) notes.push('quality');
            if (plan.best) lanes.push(...plan.best.tracks.filter(t => t.use.length));
        }
        if (!lanes.length) return fail('empty', 'Nothing was collected yet. Play the video, then try again.');
        const from = Number(opts.start) || 0, to = Number(opts.duration);
        const missing = lanes.flatMap(l => l.missing.map(m => ({ kind: l.kind, from: m[0], to: m[1] })));
        for (const l of lanes) {
            if (l.start > from + EDGE) missing.push({ kind: l.kind, from, to: l.start });
            if (Number.isFinite(to) && to > 0 && l.end < to - EDGE) missing.push({ kind: l.kind, from: l.end, to });
        }
        if (missing.length) {
            const q = notes.includes('quality') ? ' The player also changed quality while it played: choose one quality in the player before you play it again.' : '';
            return fail('incomplete', `Parts of the video were not collected (${missing.slice(0, 3).map(m => `${clock(m.from)} to ${clock(m.to)}`).join(', ')}). Play it from the start to the end without skipping, then save it.${q}`, { missing });
        }
        const r = list[0].kind === 'webm' ? buildWebm(lanes[0]) : buildMp4(lanes);
        if (r.ok) r.notes = notes;
        return r;
    }

    // ---------- checking a built file ----------
    function findMdat(head) {
        for (let o = 0; o + 8 <= head.length;) {
            let size = u32(head, o), hdr = 8;
            const t = fourcc(head, o + 4);
            if (size === 1) { size = u64(head, o + 8); hdr = 16; }
            if (t === 'mdat') return { body: o + hdr, end: o + size };
            if (size < 8) return null;
            o += size;
        }
        return null;
    }
    // Reads back the header that build wrote: every track's tables agree, and every chunk lies inside the file.
    function check(head, size) {
        try {
            if (head[0] === 0x1A && head[1] === 0x45) {
                const h = el(head, 0), s = h && !h.bad && el(head, h.end);
                if (!s || s.id !== ID.SEGMENT) return { ok: false, error: 'No WebM segment' };
                let info = null, tracks = null;
                for (let o = s.body; o < head.length;) { const e = el(head, o); if (!e || e.bad || e.end == null || e.end > head.length) break; if (e.id === ID.INFO) info = head.subarray(o, e.end); if (e.id === ID.TRACKS) tracks = head.subarray(o, e.end); o = e.end; }
                if (!info || !tracks) return { ok: false, error: 'WebM without its track list' };
                const w = readWebmInit(head.subarray(0, h.end), info, tracks), ie = el(info, 0);
                let duration = null;
                children(info, ie.body, ie.end, (e) => { if (e.id === ID.DURATION && e.size === 8) duration = new DataView(info.buffer, info.byteOffset + e.body, 8).getFloat64(0) * w.scale / 1e9; });
                return { ok: w.tracks.length > 0, kind: 'webm', tracks: w.tracks, duration };
            }
            let moov = null;
            for (const bx of boxes(head)) if (bx.type === 'moov') moov = head.subarray(bx.start, bx.end);
            const mdat = findMdat(head);
            if (!moov || !mdat) return { ok: false, error: 'No movie header or data box' };
            if (mdat.end !== size) return { ok: false, error: 'The data box does not end where the file ends' };
            const root = rootOf(moov), mvhd = kid(moov, root, 'mvhd'), tracks = [];
            for (const tr of kids(moov, root, 'trak')) {
                const mdia = kid(moov, tr, 'mdia'), stbl = kid(moov, kid(moov, mdia, 'minf'), 'stbl'), hdlr = kid(moov, mdia, 'hdlr'), mdhd = kid(moov, mdia, 'mdhd');
                const stts = kid(moov, stbl, 'stts'), stsz = kid(moov, stbl, 'stsz'), stsc = kid(moov, stbl, 'stsc'), stco = kid(moov, stbl, 'stco') || kid(moov, stbl, 'co64');
                const wide = fourcc(moov, stco.start + 4) === 'co64', n = u32(moov, stsz.body + 8);
                let total = 0;
                for (let i = 0, k = u32(moov, stts.body + 4); i < k; i++) total += u32(moov, stts.body + 8 + i * 8);
                if (total !== n || !n) return { ok: false, error: 'Sample tables disagree' };
                const chunkCount = u32(moov, stco.body + 4), entries = u32(moov, stsc.body + 4);
                let sample = 0;
                for (let c = 0, e = 0; c < chunkCount; c++) {
                    while (e + 1 < entries && u32(moov, stsc.body + 8 + (e + 1) * 12) <= c + 1) e++;
                    const per = u32(moov, stsc.body + 8 + e * 12 + 4), at = wide ? u64(moov, stco.body + 8 + c * 8) : u32(moov, stco.body + 8 + c * 4);
                    if (sample + per > n) return { ok: false, error: 'Chunks and samples disagree' };
                    let len = 0;
                    for (let k = 0; k < per; k++) len += u32(moov, stsz.body + 12 + (sample + k) * 4);
                    if (at < mdat.body || at + len > mdat.end) return { ok: false, error: 'A chunk lies outside the data' };
                    sample += per;
                }
                if (sample !== n) return { ok: false, error: 'Chunks and samples disagree' };
                tracks.push({ kind: { vide: 'video', soun: 'audio' }[fourcc(moov, hdlr.body + 8)] || 'other', samples: n, duration: u32(moov, mdhd.body + 16) / u32(moov, mdhd.body + 12) });
            }
            return { ok: tracks.length > 0, kind: 'mp4', tracks, duration: u32(moov, mvhd.body + 16) / u32(moov, mvhd.body + 12) };
        } catch (e) { return { ok: false, error: `Unreadable: ${e.message}` }; }
    }

    return { collector, timeline, build, check };
})();
if (typeof module !== 'undefined') module.exports = MediaMux;
