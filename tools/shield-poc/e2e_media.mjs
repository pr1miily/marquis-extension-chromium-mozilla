// Download Manager Stage 7: media on a page (scan on request, contextual Media area, labels for what cannot be
// downloaded).  node e2e_media.mjs chrome|brave|firefox   (after `node tools/build.js`)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { start, sleep } from './harness.mjs';
import { fileRoute } from './dl_fixtures.mjs';

const which = process.argv[2] || 'chrome';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(HERE, 'profiles', `media-${which}`);
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });
const PAGE = `<!doctype html><meta charset="utf-8"><title>Show night</title><body>
<video id="v" src="/files/movie.mp4?size=5000&type=video/mp4" width="320" height="180"><track src="/files/subs.vtt?size=50&type=text/vtt" kind="subtitles" label="English"></video>
<audio src="/files/song.mp3?size=3000&type=audio/mpeg"></audio>
<video id="mse" width="160" height="90"></video>
<video id="drm" width="160" height="90"></video>
<iframe src="/frame.html" width="200" height="120"></iframe>
<script>
document.getElementById('mse').src = URL.createObjectURL(new MediaSource());
navigator.requestMediaKeySystemAccess('org.w3.clearkey', [{ initDataTypes: ['cenc'], videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.42E01E"' }] }])
  .then(a => a.createMediaKeys()).then(k => { const d = document.getElementById('drm'); d.setMediaKeys(k); d.src = URL.createObjectURL(new MediaSource()); window.drmReady = true; })
  .catch(e => { window.drmReady = 'unsupported: ' + e.message; });
for (const u of ['/media/master.m3u8', '/media/enc.m3u8', '/media/show.mpd', '/files/loaded.m4a?size=100&type=audio/mp4']) fetch(u).then(r => r.text());
</script>`;
const M3U = {
    '/media/master.m3u8': '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720\nhigh.m3u8\n',
    '/media/enc.m3u8': '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXTINF:6,\nseg0.ts\n#EXT-X-ENDLIST\n',
    '/media/show.mpd': '<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011"></MPD>',
};
const t = await start(which, (u, req, res) => {
    if (u.pathname === '/media.html') { res.setHeader('content-type', 'text/html'); res.end(PAGE); return; }
    if (u.pathname === '/frame.html') { res.setHeader('content-type', 'text/html'); res.end('<video src="/files/inframe.webm?size=700&type=video/webm"></video>'); return; }
    if (M3U[u.pathname]) { res.setHeader('content-type', u.pathname.endsWith('mpd') ? 'application/dash+xml' : 'application/vnd.apple.mpegurl'); res.end(M3U[u.pathname]); return; }
    return fileRoute(u, req, res);
}, { grant: ['downloads'], downloadDir: DIR });
const { check } = t;
const dl = (msg) => t.call((m) => chrome.runtime.sendMessage({ action: 'dl', ...m }), msg);
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(300); } return v; };

try {
    const page = await t.browser.newPage();
    await page.goto('https://show.test:8766/media.html').catch(() => {});
    await sleep(2500);
    const drm = await page.evaluate(() => window.drmReady);
    const tabId = await t.call(async () => (await chrome.tabs.query({})).find(x => /media\.html/.test(x.url || '')).id);
    const r = await dl({ op: 'mediaScan', tabId });
    check('Scan answers with the page title and site', r.ok && r.page.site === 'show.test' && r.page.title === 'Show night', r.ok ? r.page : r);
    const by = (re) => r.items.find(i => re.test(i.url || '') || re.test(i.label || ''));
    const movie = by(/movie\.mp4/);
    check('Direct video: downloadable, with name, size and subtitle track', movie && movie.type === 'file' && movie.filename === 'movie.mp4' && movie.size === 5000 && movie.tracks.length === 1 && movie.tracks[0].label === 'English', movie);
    check('Direct audio: downloadable', by(/song\.mp3/)?.type === 'file');
    check('Video in an iframe found', by(/inframe\.webm/)?.type === 'file');
    check('Media loaded by script (resource timing) found', by(/loaded\.m4a/)?.type === 'file');
    check('Media Source stream labelled, not offered as a file', r.items.some(i => i.type === 'stream' && /Media Source/.test(i.label)));
    if (drm === true) check('DRM-protected video (EME) labelled Protected', r.items.some(i => i.type === 'protected' && /DRM/.test(i.label)));
    else check('DRM case skipped: ClearKey not available in this browser build', true, drm);
    const hls = by(/master\.m3u8/);
    check('HLS stream: qualities read, labelled not downloadable', hls && hls.type === 'hls' && hls.variants.join() === '640x360,1280x720', hls);
    check('Encrypted HLS labelled Protected (keys never fetched)', by(/enc\.m3u8/)?.type === 'protected' && !t.hits.some(h => h.endsWith('/media/key.bin')));
    check('DASH labelled as a stream', by(/show\.mpd/)?.type === 'dash');

    // Media area in the manager, opened the way the popup opens it.
    const p = await t.browser.newPage();
    await p.setViewport({ width: 1280, height: 900 });
    await p.goto('http://hop.test:8765/').catch(() => {});
    await p.evaluate((u) => { location.href = u; }, `${t.base}/blocked.html`); await sleep(1200);
    await p.evaluate((u) => { location.href = u; }, `${t.base}/download_manager.html#media=${tabId}`); await sleep(3500);
    const rows = await p.evaluate(() => [...document.querySelectorAll('#dmMain .shd-table tbody tr')].map(r => r.innerText.replace(/\s+/g, ' ')));
    check('Media area lists every item with its status', rows.length === r.items.length && rows.some(x => /Downloadable/.test(x)) && rows.some(x => /Protected/.test(x)) && rows.some(x => /Stream/.test(x)), rows);
    await p.evaluate(() => { const tr = [...document.querySelectorAll('#dmMain .shd-table tbody tr')].find(r => r.innerText.includes('movie.mp4')); [...tr.querySelectorAll('button')].find(b => b.textContent.trim() === 'Download').click(); });
    await p.evaluate(() => { const tr = [...document.querySelectorAll('#dmMain .shd-table tbody tr')].find(r => r.innerText.includes('movie.mp4')); [...tr.querySelectorAll('button')].find(b => /Subtitles/.test(b.textContent)).click(); });
    const got = await until(async () => { const js = (await dl({ op: 'snapshot' })).jobs.filter(j => j.source === 'media'); return js.length === 2 && js.every(j => j.status === 'completed') && js; });
    check('Download and Subtitles buttons add both files (source: media panel)', got && fs.existsSync(path.join(DIR, 'movie.mp4')) && fs.existsSync(path.join(DIR, 'subs.vtt')), got && got.map(j => j.filename));
    check('Media downloads keep the page as referrer site', got && got.every(j => j.site === 'show.test'));

    await dl({ op: 'setSettings', patch: { floatingExclude: ['show.test'] } });
    const off = await dl({ op: 'mediaScan', tabId });
    check('Per-site setting: excluded site is not scanned', !off.ok && /off for this site/.test(off.error), off);
} catch (e) {
    check('harness', false, String(e && e.stack || e));
}
await t.finish('media');
