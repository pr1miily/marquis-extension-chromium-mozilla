// Stage 5 check on the real Marquis build: video ad protection.
// node e2e_stage5.mjs chrome|brave|firefox   (after `node tools/build.js`)
import { start, sleep } from './harness.mjs';

const which = process.argv[2] || 'chrome';
const S = (host, p = '/') => `https://${host}:8766${p}`;

// A stand-in for the real IMA SDK served by this test server: if it loads, the player gets an ad.
const REAL_IMA = `window.google = window.google || {}; google.ima = { __real: true,
  AdDisplayContainer: class { initialize() {} }, AdsRequest: class {},
  AdErrorEvent: { Type: { AD_ERROR: 'adError' } }, AdsManagerLoadedEvent: { Type: { ADS_MANAGER_LOADED: 'adsManagerLoaded' } },
  AdsLoader: class { constructor() { this.l = {}; } addEventListener(t, f) { this.l[t] = f; }
    requestAds() { setTimeout(() => this.l.adsManagerLoaded && this.l.adsManagerLoaded({}), 0); } } };`;
// An IMA player the way sites integrate it: request ads; on "no ad" play the video, on ads play them first.
const IMA_PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>ima</title></head><body><video id="content"></video><script>
const done = (o) => fetch('/report?kind=ima', { method: 'POST', body: JSON.stringify(o) });
const s = document.createElement('script'); s.src = 'https://imasdk.googleapis.com/js/sdkloader/ima3.js';
s.onerror = () => done({ sdk: 'none', result: 'stuck' });
s.onload = () => {
  const ima = window.google && google.ima; if (!ima) return done({ sdk: 'none', result: 'stuck' });
  const sdk = ima.__marquis ? 'marquis' : ima.__real ? 'real' : 'other';
  const loader = new ima.AdsLoader(new ima.AdDisplayContainer(document.body, content));
  loader.addEventListener(ima.AdErrorEvent.Type.AD_ERROR, () => done({ sdk, result: 'content' }));
  loader.addEventListener(ima.AdsManagerLoadedEvent.Type.ADS_MANAGER_LOADED, () => done({ sdk, result: 'ads' }));
  const req = new ima.AdsRequest(); req.adTagUrl = 'https://pubads.g.doubleclick.net/gampad/ads?iu=/1/video&output=vast';
  loader.requestAds(req);
};
document.head.appendChild(s);
</script></body></html>`;

// Player pages. The video is a canvas stream, so it plays without a media file.
const PLAYER_SETUP = `const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 36;
const g = canvas.getContext('2d'); setInterval(() => { g.fillStyle = '#' + Math.floor(Math.random() * 4095).toString(16).padStart(3, '0'); g.fillRect(0, 0, 64, 36); }, 100);
video.muted = true; video.srcObject = canvas.captureStream(10); video.play();
const times = []; setInterval(() => times.push(video.currentTime), 200);
window.__clicked = 0;
const button = (cls, onClick) => { const b = document.createElement('button'); b.className = cls; b.textContent = 'Skip'; b.onclick = () => { window.__clicked++; onClick && onClick(); }; player.appendChild(b); return b; };
const finish = () => setTimeout(() => { let jumps = 0; for (let i = 1; i < times.length; i++) if (times[i] - times[i - 1] > 1 || times[i] < times[i - 1]) jumps++;
  fetch('/report?kind=player', { method: 'POST', body: JSON.stringify({ clicked: window.__clicked, rate: video.playbackRate, muted: video.muted, jumps, ad: player.className }) }); }, 3500);`;
const PLAYERS = {
    yt: { cls: 'html5-video-player ad-showing', js: `setTimeout(() => button('ytp-skip-ad-button', () => player.classList.remove('ad-showing')), 800);` },
    'yt-unskippable': { cls: 'html5-video-player ad-showing', js: `setTimeout(() => player.classList.remove('ad-showing'), 2000);` },
    content: { cls: 'html5-video-player', js: `button('ytp-skip-ad-button');` },
    wall: { cls: 'html5-video-player', js: `document.body.appendChild(document.createElement('ytd-enforcement-message-view-model')).textContent = 'Ad blockers are not allowed';` },
    jw: { cls: 'jwplayer jw-flag-ads', js: `setTimeout(() => button('jw-skip jw-skippable', () => player.classList.remove('jw-flag-ads')), 800);` },
    twitch: { cls: 'video-player', js: `const l = document.createElement('span'); l.setAttribute('data-a-target', 'video-ad-label'); l.textContent = 'Ad'; player.appendChild(l); setTimeout(() => l.remove(), 2000);` },
};
const playerPage = (kind) => `<!doctype html><html><head><meta charset="utf-8"><title>player</title></head><body>
<div id="player" class="${PLAYERS[kind].cls}" style="width:320px;height:180px"><video id="video" style="width:100%"></video></div>
<script>${PLAYER_SETUP}\n${PLAYERS[kind].js}\nfinish();</script></body></html>`;

// Known video-ad endpoints (VAST/VMAP servers and ad SDKs) and video content that must keep working.
const ENDPOINTS = [
    ['Google Ad Manager VAST', S('pubads.g.doubleclick.net', '/gampad/ads?iu=/1/video&output=vast&env=vp'), 'block'],
    ['Google IMA SDK (page load)', S('imasdk.googleapis.com', '/js/sdkloader/ima3.js?x=1'), 'block'],
    ['DoubleClick in-stream', S('ad.doubleclick.net', '/ddm/pfadx/N123.video;sz=0x0'), 'block'],
    ['FreeWheel', S('7cee0.v.fwmrm.net', '/ad/g/1?nw=1&prof=x'), 'block'],
    ['SpotX', S('search.spotxchange.com', '/vast/2.00/85394'), 'block'],
    ['SpringServe', S('vid.springserve.com', '/vast/123456'), 'block'],
    ['Teads', S('a.teads.tv', '/page/12345/tag'), 'block'],
    ['Aniview', S('player.aniview.com', '/script/6.1/AVmanager.js'), 'block'],
    ['Connatix', S('cd.connatix.com', '/connatix.player.js'), 'block'],
    ['Primis', S('live.primis.tech', '/live/liveView.php?s=1'), 'block'],
    ['YouTube player (control)', S('www.youtube.com', '/s/player/abc/player_ias.vflset/en_US/base.js'), 'allow'],
    ['YouTube video stream (control)', S('rr1---sn-abc.googlevideo.com', '/videoplayback?expire=1&itag=18'), 'allow'],
    ['video.js library (control)', S('vjs.zencdn.net', '/8.10.0/video.min.js'), 'allow'],
    ['JW Player library (control)', S('cdn.jwplayer.com', '/libraries/abcdef.js'), 'allow'],
    ['Vimeo player (control)', S('player.vimeo.com', '/api/player.js'), 'allow'],
];
const ENDPOINT_PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>endpoints</title></head><body><script>
Promise.all(${JSON.stringify(ENDPOINTS.map(e => e[1]))}.map(u => fetch(u, { mode: 'no-cors' }).then(() => 'reached', () => 'failed')))
  .then(r => fetch('/report?kind=endpoints', { method: 'POST', body: JSON.stringify(r) }));
</script></body></html>`;

const t = await start(which, (u, req, res) => {
    const send = (type, body) => { res.setHeader('content-type', type); res.setHeader('access-control-allow-origin', '*'); res.end(body); };
    if (u.hostname === 'imasdk.googleapis.com' && u.pathname === '/js/sdkloader/ima3.js') return send('application/javascript', REAL_IMA);
    if (u.pathname === '/ima.html') return send('text/html', IMA_PAGE);
    if (u.pathname === '/player.html') return send('text/html', playerPage(u.searchParams.get('kind')));
    if (u.pathname === '/endpoints.html') return send('text/html', ENDPOINT_PAGE);
    return false;
});
const { call, check, hits } = t;
const readLocal = (key) => call(async (key) => (await chrome.storage.local.get(key))[key], key);
const shield = async (patch) => {
    const cur = (await readLocal('shieldConfig')) || {};
    await call(async (v) => chrome.storage.local.set({ shieldConfig: v }),
        { version: 2, enabled: true, mode: 'standard', custom: { rulesets: [] }, video: { enabled: true, autoSkip: true }, sites: {}, ...cur, ...patch });
    await sleep(2000);
};
async function report(kind, url) {
    t.reports[kind] = undefined;
    const p = await t.browser.newPage();
    await p.goto(url, { waitUntil: 'load' }).catch(() => {});
    for (let i = 0; i < 40 && !t.reports[kind]; i++) await sleep(250);
    await p.close();
    return t.reports[kind];
}
const activity = () => call(async () => (await chrome.storage.session.get('shieldVideoActivity')).shieldVideoActivity || []);
const clearActivity = () => call(async () => chrome.storage.session.remove('shieldVideoActivity'));

try {
    // ---- IMA SDK stand-in (needs port 443: the IMA rules do not match a URL with a port) ----
    check('Test server listens on 443 (needed for the IMA checks)', t.has443);
    let r = await report('ima', S('news.test', '/ima.html'));
    check('IMA player (Standard): gets the Marquis stand-in and plays the video, no ad', r && r.sdk === 'marquis' && r.result === 'content', r);
    r = await report('ima', S('cbsnews.com', '/ima.html'));
    check('IMA player on a site the lists keep the real SDK for (Standard): real SDK, ad shown (lists decide)', r && r.sdk === 'real' && r.result === 'ads', r);
    await shield({ mode: 'aggressive' });
    r = await report('ima', S('cbsnews.com', '/ima.html'));
    check('IMA player on that site (Aggressive): stand-in, video plays, no ad', r && r.sdk === 'marquis' && r.result === 'content', r);
    await shield({ mode: 'standard', video: { enabled: false, autoSkip: true } });
    r = await report('ima', S('news.test', '/ima.html'));
    check('Video protection off: the lists still block the SDK and this player stalls (why the stand-in exists)', r && r.sdk === 'none' && r.result === 'stuck', r);

    // ---- Player guard ----
    await clearActivity();
    r = await report('player', S('m.youtube.com', '/player.html?kind=yt'));
    check('Video off: the guard does not touch the player', r && r.clicked === 0, r);
    await shield({ video: { enabled: true, autoSkip: true } });
    await clearActivity();
    r = await report('player', S('m.youtube.com', '/player.html?kind=yt'));
    let act = await activity();
    check('Skippable ad (YouTube player): own Skip control clicked once, logged as skipped', r && r.clicked === 1 && !/ad-showing/.test(r.ad)
        && act.some(e => e.host === 'm.youtube.com' && e.player === 'youtube' && e.outcome === 'skipped'), { r, act });
    check('Skippable ad: video never sped up, muted by the guard or seeked', r && r.rate === 1 && r.jumps === 0, r);
    await clearActivity();
    r = await report('player', S('m.youtube.com', '/player.html?kind=yt-unskippable'));
    act = await activity();
    check('Unskippable ad: nothing clicked, no seek or speed-up, logged honestly as unsuccessful', r && r.clicked === 0 && r.rate === 1 && r.jumps === 0
        && act.some(e => e.player === 'youtube' && e.outcome === 'unsuccessful'), { r, act });
    await clearActivity();
    r = await report('player', S('m.youtube.com', '/player.html?kind=content'));
    act = await activity();
    check('Normal video: a skip-looking button outside an ad is left alone, nothing logged', r && r.clicked === 0 && act.length === 0, { r, act });
    r = await report('player', S('m.youtube.com', '/player.html?kind=wall'));
    act = await activity();
    // Phase 8: walls and player errors are reported as a compatibility warning ('compat'; it was 'detected').
    check('Anti-adblock wall noticed and logged', act.some(e => e.kind === 'anti-adblock' && e.outcome === 'compat'), act);
    await clearActivity();
    r = await report('player', S('news.test', '/player.html?kind=jw'));
    act = await activity();
    check('JW Player on any site: own Skip control clicked, logged as skipped', r && r.clicked === 1
        && act.some(e => e.host === 'news.test' && e.player === 'jwplayer' && e.outcome === 'skipped'), { r, act });
    await clearActivity();
    r = await report('player', S('www.twitch.tv', '/player.html?kind=twitch'));
    act = await activity();
    check('Twitch stream ad: reported as not removable (stitched into the stream), nothing clicked', r && r.clicked === 0
        && act.some(e => e.player === 'twitch' && e.outcome === 'not-removable'), { r, act });
    await shield({ sites: { 'news.test': { scope: 'subdomains', video: false } } });
    r = await report('player', S('news.test', '/player.html?kind=jw'));
    check('Per-site "video off": guard not active on that site', r && r.clicked === 0, r);
    await shield({ sites: {}, video: { enabled: true, autoSkip: false } });
    r = await report('player', S('news.test', '/player.html?kind=jw'));
    check('Auto-skip off: guard logs but does not click', r && r.clicked === 0, r);
    await shield({ video: { enabled: true, autoSkip: true } });

    // ---- Network coverage of known video-ad endpoints (measured, not assumed) ----
    const from = hits.length;
    await report('endpoints', S('news.test', '/endpoints.html'));
    const seen = hits.slice(from);
    const res = ENDPOINTS.map(([name, url, want]) => { const u = new URL(url); return { name, want, got: seen.includes(u.hostname + u.pathname) ? 'allow' : 'block' }; });
    const blocked = res.filter(e => e.want === 'block' && e.got === 'block').length;
    const controlsOk = res.filter(e => e.want === 'allow').every(e => e.got === 'allow');
    check(`Video-ad endpoints blocked: ${blocked}/${res.filter(e => e.want === 'block').length}; video content and player libraries load`, controlsOk, res.filter(e => e.got !== e.want));
} catch (e) {
    check('harness', false, String(e && e.stack || e));
}
await t.finish('stage5');
