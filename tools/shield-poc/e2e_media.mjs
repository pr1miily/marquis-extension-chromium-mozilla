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
for (const u of ['/media/master.m3u8', '/media/enc.m3u8', '/media/show.mpd', '/files/loaded.m4a?size=100&type=audio/mp4', '/media/vod.m3u8', '/media/vod.mpd']) fetch(u).then(r => r.text());
// Stand-ins for web players that keep their source in their own state (read by the Media scan in the page's world).
window.videojs = { getPlayers: () => ({ one: { currentSources: () => [{ src: '/files/vjs.mp4?size=100&type=video/mp4' }] } }) };
window.jwplayer = () => ({ getPlaylist: () => [{ sources: [{ file: '/files/jw.mp4?size=100&type=video/mp4' }] }] });
</script>`;
const M3U = {
    '/media/master.m3u8': '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720\nhigh.m3u8\n',
    '/media/enc.m3u8': '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXTINF:6,\nseg0.ts\n#EXT-X-ENDLIST\n',
    '/media/show.mpd': '<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011"></MPD>',
    // A finished (VOD) HLS stream: two qualities, two audio languages in separate playlists.
    '/media/vod.m3u8': ['#EXTM3U', '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="en",DEFAULT=YES,URI="a_en.m3u8"',
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="French",LANGUAGE="fr",URI="a_fr.m3u8"', '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,AUDIO="aud"', 'v_low.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720,CODECS="avc1.64001f",AUDIO="aud"', 'v_high.m3u8', ''].join('\n'),
    ...Object.fromEntries(['v_low', 'v_high', 'a_en', 'a_fr'].map(n => [`/media/${n}.m3u8`,
        ['#EXTM3U', '#EXT-X-TARGETDURATION:4', '#EXTINF:4,', `/files/${n}0.ts?size=2000`, '#EXTINF:4,', `/files/${n}1.ts?size=2000`, '#EXT-X-ENDLIST', ''].join('\n')])),
    '/media/live.m3u8': ['#EXTM3U', '#EXT-X-TARGETDURATION:4', '#EXTINF:4,', '/files/l0.ts?size=100', ''].join('\n'),
    '/media/vod.mpd': '<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT8S"><Period><AdaptationSet mimeType="video/mp4"><SegmentTemplate initialization="/files/$RepresentationID$-init.mp4?size=500" media="/files/$RepresentationID$-$Number$.m4s?size=1000" startNumber="1" duration="4" timescale="1"/><Representation id="v360" bandwidth="700000" width="640" height="360" codecs="avc1.4d401e"/><Representation id="v720" bandwidth="2400000" width="1280" height="720" codecs="avc1.64001f"/></AdaptationSet><AdaptationSet mimeType="audio/mp4" lang="en"><SegmentTemplate initialization="/files/$RepresentationID$-init.mp4?size=300" media="/files/$RepresentationID$-$Number$.m4s?size=400" startNumber="1" duration="4" timescale="1"/><Representation id="aen" bandwidth="128000" codecs="mp4a.40.2"/></AdaptationSet></Period></MPD>',
    '/media/drm.mpd': '<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT8S"><Period><AdaptationSet mimeType="video/mp4"><ContentProtection schemeIdUri="urn:mpeg:dash:mp4protection:2011" value="cenc"/><Representation id="v1" bandwidth="1000"><BaseURL>/files/x.mp4</BaseURL></Representation></AdaptationSet></Period></MPD>',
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
    check('Media Source stream labelled, not offered as a file (offered for capture)', r.items.some(i => i.type === 'stream' && i.via === 'mse' && /no single file/.test(i.label) && !i.url));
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
    check('Media area lists every item with its status', rows.length === r.items.length && rows.some(x => /Can be downloaded/.test(x)) && rows.some(x => /Protected/.test(x)) && rows.some(x => /Stream/.test(x)), rows);
    await p.evaluate(() => { const tr = [...document.querySelectorAll('#dmMain .shd-table tbody tr')].find(r => r.innerText.includes('movie.mp4')); [...tr.querySelectorAll('button')].find(b => b.textContent.trim() === 'Download').click(); });
    await p.evaluate(() => { const tr = [...document.querySelectorAll('#dmMain .shd-table tbody tr')].find(r => r.innerText.includes('movie.mp4')); [...tr.querySelectorAll('button')].find(b => /Subtitles/.test(b.textContent)).click(); });
    const got = await until(async () => { const js = (await dl({ op: 'snapshot' })).jobs.filter(j => j.source === 'media'); return js.length === 2 && js.every(j => j.status === 'completed') && js; });
    check('Download and Subtitles buttons add both files (source: media panel)', got && fs.existsSync(path.join(DIR, 'movie.mp4')) && fs.existsSync(path.join(DIR, 'subs.vtt')), got && got.map(j => j.filename));
    check('Media downloads keep the page as referrer site', got && got.every(j => j.site === 'show.test'));

    // Streams: read the manifest first; only an unencrypted, finished stream is offered, and only through the engine.
    const S = 'https://show.test:8766/media';
    const vod = await dl({ op: 'streamInfo', url: `${S}/vod.m3u8`, kind: 'hls' });
    check('HLS VOD: qualities best first, audio languages with their group', vod.ok && !vod.blocked && vod.video.length === 2 && /1280x720/.test(vod.video[0].label) && vod.audio.map(a => a.label).join() === 'English · en,French · fr' && vod.audio[0].default, vod);
    check('HLS live: refused with the reason', /live stream/.test((await dl({ op: 'streamInfo', url: `${S}/live.m3u8`, kind: 'hls' })).blocked || ''));
    check('HLS encrypted: refused, key never fetched', /encrypted/.test((await dl({ op: 'streamInfo', url: `${S}/enc.m3u8`, kind: 'hls' })).blocked || '') && !t.hits.some(h => h.endsWith('/media/key.bin')));
    check('HLS whose quality playlist cannot be read: not offered', /could not be read/.test((await dl({ op: 'streamInfo', url: `${S}/master.m3u8`, kind: 'hls' })).blocked || ''));
    const mpd = await dl({ op: 'streamInfo', url: `${S}/vod.mpd`, kind: 'dash' });
    check('DASH VOD: representations best first, with parts counted from the template', mpd.ok && mpd.video.map(v => v.value).join() === 'v720,v360' && mpd.video[0].parts === 3 && mpd.audio[0].value === 'aen', mpd);
    check('DASH with DRM (ContentProtection): refused', /DRM/.test((await dl({ op: 'streamInfo', url: `${S}/drm.mpd`, kind: 'dash' })).blocked || ''));
    const noEngine = await dl({ op: 'addStream', kind: 'hls', manifest: `${S}/vod.m3u8`, video: vod.video[0].value, audio: vod.audio[0].value, title: 'Show' });
    check('Stream download without the engine: refused with the reason', !noEngine.ok && /Download Engine/.test(noEngine.error), noEngine);
    check('Player adapters: Video.js and JW Player sources found and named', ['Video.js', 'JW Player'].every(v => r.items.some(i => i.player === v)), r.items.filter(i => i.player).map(i => [i.url, i.player]));
    await p.evaluate(() => { const tr = [...document.querySelectorAll('#dmMain .shd-table tbody tr')].find(r => r.innerText.includes('vod.m3u8')); [...tr.querySelectorAll('button')].find(b => b.textContent.trim() === 'Choose quality…').click(); });
    await until(() => p.evaluate(() => /can be downloaded/.test(document.querySelector('dialog')?.innerText || '')), 8000);
    const dlg = await p.evaluate(() => { const d = document.querySelector('dialog'); return { text: d.innerText, q: d.querySelector('select[aria-label="Quality"]').options.length, a: d.querySelector('select[aria-label="Audio"]').selectedOptions[0].text, download: [...d.querySelectorAll('button')].some(b => b.textContent.trim() === 'Download') }; });
    check('Quality dialog: verified first, qualities and default audio chosen; no Download button without the engine', dlg.q === 2 && dlg.a === 'English · en' && !dlg.download && /needs the Marquis Download Engine/.test(dlg.text), dlg);
    await p.keyboard.press('Escape');

    await dl({ op: 'setSettings', patch: { floatingExclude: ['show.test'] } });
    const off = await dl({ op: 'mediaScan', tabId });
    check('Per-site setting: excluded site is not scanned', !off.ok && /off for this website/.test(off.error), off);
} catch (e) {
    check('harness', false, String(e && e.stack || e));
}
await t.finish('media');
