// Universal video engine on fixture pages (Phase 8): generic players (custom wrapper, IMA layer, dynamic, several on one
// page, cross-origin frame), Skip only during a confirmed ad, misleading Skip-like buttons left alone, non-skippable
// ads, auto-skip off, per-site off, framework and platform adapters (JW Player, Video.js, Shaka, Plyr, Twitch SSAI),
// and the network side (blocked VAST request, IMA SDK answered by the stand-in).
// node e2e_video.mjs chrome|brave|firefox   (after `node tools/build.js`). Fixtures imitate markup: they prove the
// engine's logic, not support on the real sites (live checks: live_video.mjs).
import { start, sleep } from './harness.mjs';

const which = process.argv[2] || 'chrome';
// A player: wrapper with an id, a <video>, optional extra markup. Media events are dispatched by the test (no media).
const player = (id, cls, extra = '') => `<div id="${id}" class="${cls}" style="width:320px"><video id="${id}v" width="320" height="180"></video>${extra}</div>`;
const SCRIPT = `<script>window.clicks = {}; document.addEventListener('click', e => { const id = e.target.id; if (id) clicks[id] = (clicks[id] || 0) + 1;
  if (e.target.dataset.endsAd) { const w = document.getElementById(e.target.dataset.endsAd); w.className = w.className.replace(/\\b(ad-showing|ad-playing|jw-flag-ads|vjs-ad-playing)\\b/g, '');
  w.querySelectorAll('.ima-ad-container, .shaka-ad-counter').forEach(x => x.remove()); e.target.remove(); } }, true);
  window.fire = (id, type) => document.getElementById(id + 'v').dispatchEvent(new Event(type));</script>`;
const PAGES = {
    '/generic.html': '<!doctype html><title>g</title>' + SCRIPT
        + player('p1', 'my-player', '<button id="intro">Skip intro</button>')
        + player('p2', 'my-player ad-showing', '<button id="skip2" data-ends-ad="p2">Skip Ad</button>')
        + player('p3', 'my-player ad-playing')
        + player('p4', 'my-player', '<button id="plainskip">Skip</button>')
        + player('p5', 'my-player', '<div class="ima-ad-container" style="position:absolute;width:320px;height:180px"></div><button id="skip5" data-ends-ad="p5">Skip ad</button>'),
    '/frameworks.html': '<!doctype html><title>f</title>' + SCRIPT
        + player('jw', 'jwplayer jw-flag-ads', '<div id="jwskip" class="jw-skip jw-skippable" data-ends-ad="jw" style="width:80px;height:20px">Skip</div>')
        + player('vj', 'video-js vjs-ad-playing')
        + player('sh', 'shaka-video-container', '<span class="shaka-ad-counter">Ad 0:10</span><button id="shskip" class="shaka-skip-ad-button" data-ends-ad="sh">Skip ad</button>')
        + player('pl', 'plyr', '<div class="plyr__ads"><div class="ima-ad-container" style="width:320px;height:180px"></div></div>'),
    '/frame-host.html': '<!doctype html><title>h</title><iframe src="https://player.test:8766/generic-frame.html" width="400" height="300"></iframe>',
    '/generic-frame.html': '<!doctype html><title>fr</title>' + SCRIPT + player('fp', 'embed-player ad-showing', '<button id="fskip" data-ends-ad="fp">Skip Ad</button>'),
    '/twitch.html': '<!doctype html><title>t</title>' + SCRIPT + player('tw', 'video-player', '<span data-a-target="video-ad-label">Ad</span>'),
    '/vast.html': '<!doctype html><title>v</title><script>fetch("https://adserver.test:8766/vast/?zid=1").catch(() => {}); fetch("https://search.spotxchange.com:8766/vast/2.00/1").catch(() => {});</script>',
    '/sdk.html': '<!doctype html><title>s</title><script src="https://imasdk.googleapis.com/js/sdkloader/ima3.js"></script><script>setTimeout(() => { window.ima = !!(window.google && google.ima); }, 300);</script>',
};
const t = await start(which, (u, req, res) => {
    const body = PAGES[u.pathname];
    if (!body) return false;
    res.setHeader('content-type', 'text/html');
    res.end(body);
});
const { call, check } = t;
const cfg = (patch) => call(async (p) => { const { shieldConfig: c = {} } = await chrome.storage.local.get('shieldConfig'); await chrome.storage.local.set({ shieldConfig: { ...c, ...p } }); }, patch);
const activity = () => call(async () => (await chrome.storage.session.get('shieldVideoActivity')).shieldVideoActivity || []);
const open = async (url, wait = 1500) => { const p = await t.browser.newPage(); await p.goto(url, { waitUntil: 'load', timeout: 10000 }).catch(() => {}); await sleep(wait); return p; };
const fire = async (p, id, type = 'playing', wait = 400) => { await p.evaluate((i, ty) => window.fire(i, ty), id, type); await sleep(wait); };
const clicks = (p) => p.evaluate(() => window.clicks);

try {
    // Generic engine on unknown players.
    let p = await open('https://news.test:8766/generic.html');
    for (const id of ['p1', 'p4']) await fire(p, id);
    let c = await clicks(p);
    check('Generic: no ad confirmed -> "Skip intro" and a plain "Skip" are never clicked', !c.intro && !c.plainskip, c);
    await fire(p, 'p2'); await fire(p, 'p2', 'timeupdate');
    c = await clicks(p);
    check('Generic: ad class on a custom wrapper -> its own "Skip Ad" button clicked once', c.skip2 === 1, c);
    await fire(p, 'p5'); await fire(p, 'p5', 'timeupdate');
    c = await clicks(p);
    check('Generic: a visible IMA layer covering the video counts as an ad -> "Skip ad" clicked', c.skip5 === 1, c);
    await fire(p, 'p3');
    await p.evaluate(() => { document.getElementById('p3').className = 'my-player'; });
    await fire(p, 'p3', 'timeupdate', 800);
    // Dynamically inserted player (after load).
    await p.evaluate(() => { document.body.insertAdjacentHTML('beforeend', '<div id="p6" class="late ad-showing" style="width:320px"><video id="p6v" width="320" height="180"></video><button id="skip6" data-ends-ad="p6">Skip Ad</button></div>'); });
    await fire(p, 'p6'); await fire(p, 'p6', 'timeupdate', 800);
    c = await clicks(p);
    check('Generic: a player inserted after load is handled too', c.skip6 === 1, c);
    await p.close();
    await sleep(800);
    let act = (await activity()).filter(e => e.host === 'news.test');
    check('Generic: outcomes recorded per player (skipped x3, unsuccessful x1 for the non-skippable ad)',
        act.filter(e => e.outcome === 'skipped' && e.player === 'html5').length === 3 && act.some(e => e.outcome === 'unsuccessful' && e.player === 'html5'), act.map(e => e.outcome));

    // Auto-skip off: still detected and reported, never clicked.
    await cfg({ video: { enabled: true, autoSkip: false } });
    await sleep(1500);
    p = await open('https://autooff.test:8766/generic.html');
    await fire(p, 'p2'); await fire(p, 'p2', 'timeupdate');
    c = await clicks(p);
    await p.evaluate(() => { document.getElementById('p2').className = 'my-player'; });
    await fire(p, 'p2', 'timeupdate', 800);
    await p.close(); await sleep(800);
    act = (await activity()).filter(e => e.host === 'autooff.test');
    check('Auto-skip off: ad detected and reported as played, Skip never clicked', !c.skip2 && act.some(e => e.outcome === 'unsuccessful'), { c, act });
    await cfg({ video: { enabled: true, autoSkip: true } });

    // Per-site off: no video handling on that site.
    await cfg({ sites: { 'novideo.test': { video: false } } });
    await sleep(2000);
    p = await open('https://novideo.test:8766/generic.html');
    await fire(p, 'p2'); await fire(p, 'p2', 'timeupdate');
    c = await clicks(p); await p.close(); await sleep(600);
    check('Per-site video protection off: nothing clicked, nothing reported', !c.skip2 && !(await activity()).some(e => e.host === 'novideo.test'), c);
    await cfg({ sites: {} });
    await sleep(1500);

    // Frameworks.
    p = await open('https://pub.test:8766/frameworks.html');
    for (const id of ['jw', 'vj', 'sh', 'pl']) { await fire(p, id); await fire(p, id, 'timeupdate'); }
    c = await clicks(p);
    check('JW Player and Shaka: their own Skip controls clicked during an ad', c.jwskip === 1 && c.shskip === 1, c);
    await p.evaluate(() => { document.getElementById('vj').className = 'video-js'; document.querySelector('#pl .ima-ad-container').remove(); });
    for (const id of ['jw', 'vj', 'sh', 'pl']) await fire(p, id, 'timeupdate', 300);
    await p.close(); await sleep(800);
    act = (await activity()).filter(e => e.host === 'pub.test');
    const by = (n) => act.filter(e => e.player === n).map(e => e.outcome);
    check('Frameworks identified by their adapters: jwplayer and shaka skipped, videojs played, plyr (IMA layer) played',
        by('jwplayer').includes('skipped') && by('shaka').includes('skipped') && by('videojs').includes('unsuccessful') && by('plyr').includes('unsuccessful'), act.map(e => [e.player, e.outcome]));

    // Cross-origin frame: the engine runs inside the frame and reports that frame's host.
    p = await open('https://host.test:8766/frame-host.html', 2000);
    const frame = p.frames().find(f => f.url().includes('player.test'));
    if (frame) { await frame.evaluate(() => window.fire('fp', 'playing')); await sleep(400); await frame.evaluate(() => window.fire('fp', 'timeupdate')); await sleep(800); }
    const fc = frame ? await frame.evaluate(() => window.clicks) : null;
    await p.close(); await sleep(600);
    check('Cross-origin player frame: handled by the copy running in that frame', fc && fc.fskip === 1 && (await activity()).some(e => e.host === 'player.test' && e.outcome === 'skipped'), fc);

    // Server-side ads (Twitch adapter): reported, never acted on.
    p = await open('https://www.twitch.tv:8766/twitch.html');
    await fire(p, 'tw'); await p.close(); await sleep(600);
    check('Twitch (SSAI): stream ad reported as not removable', (await activity()).some(e => e.player === 'twitch' && e.outcome === 'not-removable'));

    // Network side: a VAST ad call blocked, the IMA SDK answered by the stand-in.
    p = await open('https://news.test:8766/vast.html', 2500); await p.close(); await sleep(1500);
    // Firefox reports only blocks it can attribute to a Shield list (a host-level rule); a path-only rule is attributed in Chromium.
    const nb = (await activity()).filter(e => e.outcome === 'network-blocked' && e.kind === 'ad-request').map(e => e.detail);
    check('Network: blocked VAST requests recorded as network-blocked (requests, not ads)', nb.includes('search.spotxchange.com') && (which === 'firefox' || nb.includes('adserver.test'))
        && !t.hits.some(h => h.startsWith('adserver.test/vast') || h.startsWith('search.spotxchange.com/vast')), nb);
    if (t.has443) {
        p = await open('https://video.test/sdk.html', 2500);
        const ima = await p.evaluate(() => window.ima);
        await p.close(); await sleep(1500);
        check('SDK: the IMA SDK is answered by the stand-in, recorded as sdk-replaced', ima === true && (await activity()).some(e => e.outcome === 'sdk-replaced' && e.host === 'video.test'), { ima });
    }
    const stats = await call(async () => { const s = (await chrome.storage.local.get('shieldStats')).shieldStats; const d = Object.values(s.days).pop(); return d.video; });
    check('Statistics keep video outcomes apart (networkBlocked, skipped, unsuccessful...)', stats && stats.networkBlocked >= 1 && stats.skipped >= 3, stats);
} catch (e) {
    check('harness', false, String(e && e.stack || e));
}
await t.finish('video');
