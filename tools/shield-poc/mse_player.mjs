// The small Media Source test player used by e2e_mse.mjs and mse_shots.mjs: it plays the recorded clips in
// fixtures/mse (make_mse_fixtures.mjs) the way a DASH player would.
// mode: muxed (one SourceBuffer, with a seek-like abort and repeated pieces), separate (picture and sound apart),
// webm, holey (one fragment never loaded), enc (a protected sample entry), blob (the whole fragmented file as a Blob),
// blobplain (a standard MP4 with its length stated, as a Blob).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'mse');
export const FIXTURES = FX;
const PLAYER = `<!doctype html><meta charset="utf-8"><title>Clip MODE</title><body style="margin:0;background:#111">
<video id="v" title="Clip MODE" muted autoplay playsinline width="320" height="180"></video>
<script>
const mode = new URLSearchParams(location.search).get('mode');
const v = document.getElementById('v');
const get = (f) => fetch('/mse/' + f).then(r => r.arrayBuffer()).then(b => new Uint8Array(b));
const boxes = (b) => { const out = []; let o = 0, cur = []; while (o < b.length) { const s = new DataView(b.buffer, b.byteOffset + o).getUint32(0), t = String.fromCharCode(...b.subarray(o + 4, o + 8));
  cur.push(b.subarray(o, o + s)); if (t === 'moov' || t === 'mdat') { const n = cur.reduce((a, x) => a + x.length, 0), j = new Uint8Array(n); let p = 0; for (const x of cur) { j.set(x, p); p += x.length; } out.push(j); cur = []; } o += s; } return out; };
const append = (sb, data) => new Promise((ok, bad) => { sb.addEventListener('updateend', ok, { once: true }); sb.addEventListener('error', bad, { once: true }); sb.appendBuffer(data); });
(async () => {
  if (mode.startsWith('blob')) { v.src = URL.createObjectURL(new Blob([await get(mode === 'blob' ? 'av.mp4' : 'plain.mp4')], { type: 'video/mp4' })); window.ready = true; return; }
  const ms = new MediaSource();
  v.src = URL.createObjectURL(ms);
  await new Promise(r => ms.addEventListener('sourceopen', r, { once: true }));
  if (mode === 'separate') {
    const sv = ms.addSourceBuffer('video/mp4; codecs="avc1.42E01E"'), sa = ms.addSourceBuffer('audio/mp4; codecs="mp4a.40.2"');
    const pv = boxes(await get('v.mp4')), pa = boxes(await get('a.mp4'));
    for (let i = 0; i < Math.max(pv.length, pa.length); i++) { if (pv[i]) await append(sv, pv[i]); if (pa[i]) await append(sa, pa[i]); }
  } else if (mode === 'webm') {
    const sb = ms.addSourceBuffer('video/webm; codecs="vp8,opus"'), b = await get('av.webm');
    for (let o = 0; o < b.length; o += 65536) await append(sb, b.subarray(o, o + 65536));
  } else {
    const sb = ms.addSourceBuffer('video/mp4; codecs="avc1.42E01E,mp4a.40.2"');
    const p = boxes(await get('av.mp4'));
    if (mode === 'enc') { const at = (() => { const s = String.fromCharCode(...p[0]); return s.indexOf('avc1', s.indexOf('stsd')); })(); p[0].set([101, 110, 99, 118], at); }
    for (let i = 0; i < p.length; i++) {
      if (mode === 'holey' && i === 3) continue;
      await append(sb, p[i]).catch(() => {});
      if (mode === 'muxed' && i === 4) { sb.abort(); await append(sb, p[2]); await append(sb, p[3]); } // a seek back: pieces loaded again
    }
  }
  if (mode !== 'holey') ms.endOfStream();
  else ms.duration = 5.995; // a real player takes the length from its manifest; without it the length is unknown (live)
  window.ready = true;
})().catch(e => { window.ready = 'error: ' + e.message; });
</script>`;
// Serves /player.html?mode=… and /mse/<clip>; returns false for any other address.
export function playerRoute(u, req, res) {
    if (u.pathname === '/player.html') { res.setHeader('content-type', 'text/html'); res.end(PLAYER.replace(/MODE/g, u.searchParams.get('mode'))); return; }
    if (u.pathname.startsWith('/mse/')) { const f = path.join(FX, path.basename(u.pathname)); res.setHeader('content-type', f.endsWith('.webm') ? 'video/webm' : 'video/mp4'); res.end(fs.readFileSync(f)); return; }
    return false;
}
