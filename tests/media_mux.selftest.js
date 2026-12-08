// Self-test for scripts/media_mux.js (Media Source capture: rebuilding one file from what a player appended):
//   node tests/media_mux.selftest.js
// Uses the recorded clips in tools/shield-poc/fixtures/mse (make_mse_fixtures.mjs): av.mp4 (video + sound in one
// fragmented MP4), v.mp4 / a.mp4 (the same as separate streams), av.webm. Playback of the built files is checked in
// the browsers by tools/shield-poc/e2e_mse.mjs; this checks structure, order, repeats, gaps and refusals.
const fs = require('fs'), path = require('path');
const M = require('../scripts/media_mux.js');
const FX = path.join(__dirname, '..', 'tools', 'shield-poc', 'fixtures', 'mse');
const load = (f) => new Uint8Array(fs.readFileSync(path.join(FX, f)));
let failed = 0;
const check = (name, ok, got) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  got: ${JSON.stringify(got)}`}`); if (!ok) failed++; };

// Top-level boxes of a fragmented MP4: [init (ftyp+moov), fragment (moof+mdat), ...]
function pieces(b) {
    const out = [];
    let o = 0, cur = [];
    while (o < b.length) {
        const size = Buffer.from(b.buffer, b.byteOffset + o, 4).readUInt32BE(0), type = String.fromCharCode(...b.subarray(o + 4, o + 8));
        cur.push(b.subarray(o, o + size));
        if (type === 'moov' || type === 'mdat') { out.push(Buffer.concat(cur)); cur = []; }
        o += size;
    }
    return out.map(x => new Uint8Array(x));
}
const join = (list) => new Uint8Array(Buffer.concat(list));
const bytesOf = (r) => join(r.parts.map(p => (p instanceof Uint8Array ? p : p[0].subarray(p[1], p[2]))));
const feed = (type, list, opts = {}) => {
    const c = M.collector(type);
    for (const x of list) {
        if (opts.split) for (let i = 0; i < x.length; i += opts.split) c.push(x.subarray(i, Math.min(x.length, i + opts.split)), opts.tso || 0); // cut-off pieces
        else c.push(x, opts.tso || 0);
    }
    return c;
};

const av = pieces(load('av.mp4')), v = pieces(load('v.mp4')), a = pieces(load('a.mp4'));
check('fixtures: an init and fragments each', av.length > 4 && v.length > 4 && a.length > 4, [av.length, v.length, a.length]);

// 1. One SourceBuffer with picture and sound, appended whole
const c1 = feed('video/mp4; codecs="avc1.42E01E,mp4a.40.2"', av), tl = M.timeline([c1]);
const dur = Math.max(...tl.tracks.map(t => t.end)); // the player's duration: its longest track (the sound ends a little earlier here)
check('timeline: two tracks from 0 to about 6 s, nothing missing', tl.tracks.length === 2 && tl.start < 0.2 && dur > 5 && dur < 7 && tl.tracks.every(t => !t.missing.length), tl);
const r1 = M.build([c1], { duration: dur });
const f1 = r1.ok && bytesOf(r1), k1 = r1.ok && M.check(r1.head, r1.size);
check('muxed MP4: one plain MP4 with a video and a sound track', r1.ok && r1.kind === 'mp4' && f1.length === r1.size && k1.ok && k1.tracks.map(t => t.kind).sort().join() === 'audio,video', r1.ok ? k1 : r1);
check('muxed MP4: not fragmented any more (no moof), starts with ftyp then moov', r1.ok && String.fromCharCode(...f1.subarray(4, 8)) === 'ftyp' && !Buffer.from(f1).includes('moof') && Buffer.from(f1).includes('moov'));
const srcSamples = av.slice(1).reduce((s, x) => s + x.length, 0);
check('muxed MP4: every sample kept once (data size matches the fragments\' media data)', r1.ok && r1.tracks.reduce((s, t) => s + t.samples, 0) > 100 && r1.size < srcSamples + 20000 && r1.size > srcSamples * 0.9, r1.ok && { size: r1.size, srcSamples });
check('muxed MP4: duration about the timeline\'s', r1.ok && Math.abs(k1.duration - dur) < 0.2, r1.ok && k1.duration);

// 2. Appends cut at odd places, with a repeat after a "seek", in another order
const shuffled = [av[0], av[3], av[1], av[2], av[2], ...av.slice(3)];
const c2 = feed('video/mp4', shuffled, { split: 7001 });
const r2 = M.build([c2], { duration: dur });
check('cut-off appends, out of order, repeated: same file as the clean run', r2.ok && r1.ok && Buffer.compare(Buffer.from(bytesOf(r2)), Buffer.from(f1)) === 0, r2.ok ? r2.size : r2);

// 3. Separate picture and sound SourceBuffers (DASH-style players): joined into one MP4
const cv = feed('video/mp4; codecs="avc1.42E01E"', v), ca = feed('audio/mp4; codecs="mp4a.40.2"', a);
const d3 = M.timeline([cv, ca]).end, r3 = M.build([cv, ca], { duration: d3 }), k3 = r3.ok && M.check(r3.head, r3.size);
check('separate picture and sound: one MP4, two tracks, chunks inside the file', r3.ok && k3.ok && k3.tracks.length === 2 && bytesOf(r3).length === r3.size, r3.ok ? k3 : r3);
const lanes = r3.ok ? r3.parts.slice(1).map(p => (cv.frags.some(f => f.ref === p[0]) ? 'v' : 'a')).join('') : '';
check('separate picture and sound: chunks interleaved in time (not all video, then all sound)', (lanes.match(/va|av/g) || []).length > 3, lanes);

// 4. A missing fragment: refused with where the hole is
const r4 = M.build([feed('video/mp4', [av[0], av[1], av[2], ...av.slice(4)])], { duration: dur });
check('a missing piece: no file, the hole is named', !r4.ok && r4.code === 'incomplete' && r4.missing.length > 0 && /not collected/.test(r4.error), r4);
// 5. The end not collected yet (the player had not got there)
const r5 = M.build([feed('video/mp4', av.slice(0, 3))], { duration: dur });
check('the end not reached: no file, "play it to the end"', !r5.ok && r5.code === 'incomplete' && /start to the end/.test(r5.error), r5);
// 6. Nothing but an init
check('only the start: nothing to build', M.build([feed('video/mp4', av.slice(0, 1))], { duration: dur }).code === 'empty');

// 7. Encrypted (CENC): the sample entry renamed encv, as protected streams have it
const enc = av[0].slice();
enc.set([0x65, 0x6e, 0x63, 0x76], Buffer.from(enc).indexOf('avc1', Buffer.from(enc).indexOf('stsd'))); // the sample entry, not the ftyp brand
const r7 = M.build([feed('video/mp4', [enc, ...av.slice(1)])], { duration: dur });
check('encrypted stream: refused, nothing decrypted', !r7.ok && r7.code === 'protected', r7);

// 8. Garbage in the stream: refused, not joined
const r8 = M.build([feed('video/mp4', [av[0], Uint8Array.from([0, 0, 0, 2, 1, 2, 3, 4, 5, 6]), ...av.slice(1)])], { duration: dur });
check('unreadable bytes: refused', !r8.ok && r8.code === 'unreadable', r8);

// 9. Timestamp offset set by the player (pieces placed later on the time line): the file still starts at zero
const r9 = M.build([feed('video/mp4', av, { tso: 10 })], { duration: dur + 10, start: 10 }), k9 = r9.ok && M.check(r9.head, r9.size);
check('player time offset: file starts at zero with the same length', r9.ok && Math.abs(k9.duration - dur) < 0.2, r9.ok ? k9 : r9);

// 10. Quality change: two different inits; pieces are not mixed and the best-covered one is used
const other = av[0].slice();
other[Buffer.from(other).indexOf('avcC') + 8] ^= 0x01; // another decoder configuration = another quality
const r10 = M.build([feed('video/mp4', [other, av[1], av[2], av[0], ...av.slice(1)])], { duration: dur });
check('quality change: the complete quality is used, the note says the quality changed', r10.ok && r10.notes.includes('quality') && M.check(r10.head, r10.size).ok, r10);

// 11. WebM: one SourceBuffer with picture and sound
const webm = load('av.webm');
const cw = feed('video/webm; codecs="vp8,opus"', [webm], { split: 4096 }), tw = (cw.flush(), M.timeline([cw])), twEnd = Math.max(...tw.tracks.map(t => t.end));
const rw = M.build([cw], { duration: twEnd }), kw = rw.ok && M.check(rw.head, rw.size);
check('WebM: clusters in order, duration written, tracks named', rw.ok && rw.kind === 'webm' && kw.ok && kw.tracks.length === 2 && Math.abs(kw.duration - twEnd) < 0.3 && bytesOf(rw).length === rw.size, rw.ok ? kw : rw);
{ // the seek index (Cues): every point names the picture track and lands on a Cluster at a key frame cluster
    const out = Buffer.from(bytesOf(rw)), seg = out.indexOf(Buffer.from([0x18, 0x53, 0x80, 0x67])) + 12, at = out.indexOf(Buffer.from([0x1C, 0x53, 0xBB, 0x6B]));
    const n = at > 0 ? Number(out.readBigUInt64BE(at + 4) & 0xFFFFFFFFFFFFFFn) / 27 : 0, points = [];
    for (let i = 0; i < n; i++) { const p = at + 12 + 27 * i; points.push({ time: Number(out.readBigUInt64BE(p + 4)), track: out[p + 16], pos: Number(out.readBigUInt64BE(p + 19)) }); }
    check('WebM: a seek index points at the clusters that hold the picture\'s key frames', n >= 1 && points[0].time === 0 && points.every(p => p.track === 1 && out.readUInt32BE(seg + p.pos) === 0x1F43B675), points);
}
check('WebM: picture and sound as two WebM streams are refused (needs remuxing)', M.build([feed('video/webm', [webm]), feed('audio/webm', [webm])], { duration: tw.end }).code === 'separate-webm');
check('not a media type Marquis reads: nothing built', M.build([feed('video/mp2t', [av[1]])], {}).code === 'empty');

console.log(failed ? `${failed} failed` : 'all passed');
process.exitCode = failed ? 1 : 0;
