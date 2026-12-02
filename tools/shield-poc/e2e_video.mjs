// Universal video engine on fixture pages (Phase 8): generic players (custom wrapper, IMA layer, dynamic, several on one
// page, cross-origin frame), Skip only during a confirmed ad, misleading Skip-like buttons left alone, non-skippable
// ads, auto-skip off, per-site off, framework and platform adapters (JW Player, Video.js, Shaka, Plyr, Twitch SSAI),
// the network side (blocked VAST request, IMA SDK answered by the stand-in), the player lifecycle, and a <video> moved
// between players that stay on the page (reparenting).
// node e2e_video.mjs chrome|brave|firefox   (after `node tools/build.js`). Fixtures imitate markup: they prove the
// engine's logic, not support on the real sites (live checks: live_video.mjs).
import { start, sleep } from './harness.mjs';

const which = process.argv[2] || 'chrome';
// A player: wrapper with an id, a <video>, optional extra markup. Media events are dispatched by the test (no media).
const player = (id, cls, extra = '') => `<div id="${id}" class="${cls}" style="width:320px"><video id="${id}v" width="320" height="180"></video>${extra}</div>`;
const SCRIPT = `<script>window.clicks = {}; document.addEventListener('click', e => { const id = e.target.id; if (id) clicks[id] = (clicks[id] || 0) + 1;
  if (e.target.dataset.endsAd) { const w = document.getElementById(e.target.dataset.endsAd); w.className = w.className.replace(/\\b(ad-showing|ad-playing|jw-flag-ads|vjs-ad-playing)\\b/g, '');
  w.querySelectorAll('.ima-ad-container, .shaka-ad-counter').forEach(x => x.remove()); e.target.remove(); } }, true);
  window.fire = (id, type) => document.getElementById(id + 'v').dispatchEvent(new Event(type));
  // A really playing "ad video" inside an IMA container (a canvas stream: no media file needed).
  window.playAd = (id) => { const v = document.querySelector('#' + id + ' .ima-ad-container video'); const c = document.createElement('canvas'); c.width = 32; c.height = 18;
    const g = c.getContext('2d'); setInterval(() => { g.fillStyle = '#' + (Math.random() * 4095 | 0).toString(16).padStart(3, '0'); g.fillRect(0, 0, 32, 18); }, 100);
    v.srcObject = c.captureStream(10); v.muted = true; return v.play().then(() => true, () => false); };
  // Lifecycle fixtures: players added and removed without any class change.
  window.add = (id, cls, extra = '') => { document.getElementById('box').insertAdjacentHTML('beforeend', '<div id="' + id + '" class="' + cls + '" style="width:320px"><video id="' + id + 'v" width="320" height="180"></video>' + extra + '</div>'); };
  window.del = (id) => document.getElementById(id).remove();
  // Reparenting fixtures: an empty player (optionally inside another element) and a <video> moved into another player.
  window.shell = (id, cls, into) => { const d = document.createElement('div'); d.id = id; d.className = cls; d.style.width = '320px'; document.getElementById(into || 'box').append(d); };
  window.move = (vid, to) => document.getElementById(to).append(document.getElementById(vid));</script>`;
const IMA_AD = '<div class="ima-ad-container" style="position:absolute;width:320px;height:180px"><video width="320" height="180"></video></div>';
const PAGES = {
    '/generic.html': '<!doctype html><title>g</title>' + SCRIPT
        + player('p1', 'my-player', '<button id="intro">Skip intro</button>')
        + player('p2', 'my-player ad-showing', '<button id="skip2" data-ends-ad="p2">Skip Ad</button>')
        + player('p3', 'my-player ad-playing')
        + player('p4', 'my-player', '<button id="plainskip">Skip</button>')
        + player('p5', 'my-player', IMA_AD + '<button id="skip5" data-ends-ad="p5">Skip ad</button>')
        // An IMA container that is present and sized but plays no ad (SDK loaded, nothing served): not an ad.
        + player('p7', 'my-player', '<div class="ima-ad-container" style="position:absolute;width:320px;height:180px"><video width="320" height="180"></video></div><button id="skip7">Skip ad</button>'),
    '/frameworks.html': '<!doctype html><title>f</title>' + SCRIPT
        + player('jw', 'jwplayer jw-flag-ads', '<div id="jwskip" class="jw-skip jw-skippable" data-ends-ad="jw" style="width:80px;height:20px">Skip</div>')
        + player('vj', 'video-js vjs-ad-playing')
        + player('sh', 'shaka-video-container', '<span class="shaka-ad-counter">Ad 0:10</span><button id="shskip" class="shaka-skip-ad-button" data-ends-ad="sh">Skip ad</button>')
        + player('pl', 'plyr', '<div class="plyr__ads">' + IMA_AD + '</div>'),
    '/life.html': '<!doctype html><title>l</title>' + SCRIPT + '<div id="box"></div>',
    '/novideo.html': '<!doctype html><title>n</title><p>No video on this page.</p><div id="x"></div><script>for (let i = 0; i < 200; i++) document.getElementById("x").append(document.createElement("span"));</script>',
    '/yt.html': '<!doctype html><title>y</title>' + SCRIPT + '<div id="box"></div>',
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
    await fire(p, 'p7'); await fire(p, 'p7', 'timeupdate');
    c = await clicks(p);
    check('Generic: an IMA container that plays no ad is not an ad -> its "Skip ad" is left alone', !c.skip7, c);
    const adPlays = await p.evaluate(() => window.playAd('p5'));
    await sleep(500);
    await fire(p, 'p5'); await fire(p, 'p5', 'timeupdate');
    c = await clicks(p);
    check('Generic: an IMA ad video really playing over the content counts as an ad -> "Skip ad" clicked', adPlays === true && c.skip5 === 1, { adPlays, c });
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
    await p.evaluate(() => window.playAd('pl')); await sleep(500);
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
    // ---- Lifecycle: resources really released (the engine's own counters, asked through tabs.sendMessage) ----
    const vstate = (part) => call(async (s) => {
        const tab = (await chrome.tabs.query({})).find(x => (x.url || '').includes(s));
        return tab ? chrome.tabs.sendMessage(tab.id, { action: 'shieldVideoState' }, { frameId: 0 }).catch(e => ({ error: e.message })) : null;
    }, part);
    p = await open('https://quiet.test:8766/novideo.html', 1200);
    const quiet = await vstate('quiet.test');
    check('No video on the page: nothing tracked, no observers at all', quiet && quiet.tracked === 0 && quiet.classObservers === 0 && quiet.removalObserver === false, quiet);
    await p.close();

    p = await open('https://life.test:8766/life.html', 1200);
    await p.evaluate(() => { add('a', 'w'); add('b', 'w'); add('c', 'w'); });
    for (const id of ['a', 'b', 'c']) await fire(p, id, 'play', 100);
    let st = await vstate('life.test');
    check('Lifecycle: three players tracked, each with its class observer, one removal observer', st.tracked === 3 && st.classObservers === 3 && st.removalObserver, st);
    await p.evaluate(() => del('a')); await sleep(300);
    st = await vstate('life.test');
    check('Lifecycle: a player removed without any class change is released (observer disconnected)', st.tracked === 2 && st.classObservers === 2, st);
    await p.evaluate(() => document.getElementById('bv').remove()); await sleep(300);
    st = await vstate('life.test');
    check('Lifecycle: a video removed while its player stays is released', st.tracked === 1 && st.classObservers === 1, st);
    await p.evaluate(() => { del('c'); add('c', 'w2'); }); await fire(p, 'c', 'play', 300);
    st = await vstate('life.test');
    check('Lifecycle: a player replaced by a new element -> the old one released, the new one tracked once', st.tracked === 1 && st.classObservers === 1, st);
    await p.evaluate(() => { add('d', 'w'); add('e', 'w'); }); for (const id of ['d', 'e']) await fire(p, id, 'play', 100);
    await p.evaluate(() => { document.getElementById('box').innerHTML = ''; }); await sleep(300);
    st = await vstate('life.test');
    check('Lifecycle: several players removed at once -> all released, the removal observer stops too', st.tracked === 0 && st.classObservers === 0 && st.removalObserver === false, st);
    const before = (await activity()).filter(e => e.host === 'life.test').length;
    const CYCLES = 30;
    for (let i = 0; i < CYCLES; i++) {
        await p.evaluate((n) => add('z' + n, 'w ad-showing', '<button id="zs' + n + '" data-ends-ad="z' + n + '">Skip Ad</button>'), i);
        await fire(p, 'z' + i, 'playing', 40);
        await p.evaluate((n) => del('z' + n), i);
    }
    await sleep(400);
    st = await vstate('life.test');
    const cyc = (await activity()).filter(e => e.host === 'life.test').length - before;
    check(`Lifecycle: ${CYCLES} insert / ad / remove cycles (more than the 20-observer cap) leave nothing behind`, st.tracked === 0 && st.classObservers === 0 && st.removalObserver === false, st);
    check('Lifecycle: exactly one report per ad, no duplicates', cyc === CYCLES, { cyc });
    await p.evaluate(() => add('late', 'w ad-showing', '<button id="lateskip" data-ends-ad="late">Skip Ad</button>'));
    await fire(p, 'late', 'playing', 300);
    st = await vstate('life.test');
    check('Lifecycle: a new player is still detected after many removals (observer room not exhausted)', (await clicks(p)).lateskip === 1, { st, clicks: await clicks(p) });
    await p.close();

    p = await open('https://www.youtube.com:8766/yt.html', 1200);
    await p.evaluate(() => { add('y1', 'html5-video-player'); add('y2', 'html5-video-player'); });
    for (const id of ['y1', 'y2']) await fire(p, id, 'play', 100);
    const ytBefore = await vstate('youtube.com:8766');
    for (let i = 0; i < 5; i++) { await p.evaluate(() => window.dispatchEvent(new Event('yt-navigate-finish'))); await sleep(100); await fire(p, 'y1', 'play', 100); }
    await p.evaluate(() => window.dispatchEvent(new Event('yt-navigate-finish'))); await sleep(200);
    const ytAfter = await vstate('youtube.com:8766');
    check('SPA navigation (YouTube adapter): players identified, then released on each navigation without piling up',
        ytBefore.tracked === 2 && ytBefore.players.every(x => x.adapter === 'youtube') && ytAfter.tracked === 0 && ytAfter.classObservers === 0, { ytBefore, ytAfter });
    await p.close();

    // ---- Reparenting: a <video> moved between players that both stay on the page ----
    // at(): the engine's associations as "player:video:adapter"; consistent(): every tracked player still holds its video.
    const at = (s) => (s && s.players ? s.players.map(x => `${x.id}:${x.video}:${x.adapter}`).sort().join(' ') : String(s && s.error));
    const consistent = (pg, s) => pg.evaluate((players) => players.every(x => { const pl = document.getElementById(x.id), v = document.getElementById(x.video); return !!(pl && v && pl.contains(v)); }), s.players);
    p = await open('https://move.test:8766/life.html', 1200);
    await p.evaluate(() => { add('ma', 'w'); shell('mb', 'w'); });
    await fire(p, 'ma', 'play', 200);
    await p.evaluate(() => move('mav', 'mb')); await sleep(300);
    st = await vstate('move.test');
    check('Reparent: a video moved to another connected player -> the old association is released at once', st.tracked === 0 && st.classObservers === 0 && st.removalObserver === false, st);
    await fire(p, 'ma', 'play', 300);
    st = await vstate('move.test');
    check('Reparent: the new player is tracked once, with its own class observer', at(st) === 'mb:mav:html5' && st.classObservers === 1 && await consistent(p, st), at(st));
    // Detection follows the video: the new player's ad is handled; the old player (ad class, Skip, no video) is ignored.
    await p.evaluate(() => {
        const a = document.getElementById('ma'), b = document.getElementById('mb');
        a.insertAdjacentHTML('beforeend', '<button id="maskip">Skip Ad</button>'); a.className = 'w ad-showing';
        b.insertAdjacentHTML('beforeend', '<button id="mbskip" data-ends-ad="mb">Skip Ad</button>'); b.className = 'w ad-showing';
    });
    await sleep(400); await fire(p, 'ma', 'timeupdate', 600);
    const mc = await clicks(p);
    const mact = (await activity()).filter(e => e.host === 'move.test');
    check('Reparent: detection follows the video (new player\'s Skip clicked once, old player ignored), one report', mc.mbskip === 1 && !mc.maskip && mact.length === 1 && mact[0].outcome === 'skipped', { mc, mact });
    await p.evaluate(() => { shell('mj', 'jwplayer'); move('mav', 'mj'); }); await fire(p, 'ma', 'play', 300);
    const toJw = await vstate('move.test');
    await p.evaluate(() => { shell('mv', 'video-js'); move('mav', 'mv'); }); await fire(p, 'ma', 'play', 300);
    const toVjs = await vstate('move.test');
    check('Reparent across adapter types (generic -> JW Player -> Video.js): one entry each time, under the right adapter',
        at(toJw) === 'mj:mav:jwplayer' && at(toVjs) === 'mv:mav:videojs' && toVjs.classObservers === 1, { toJw: at(toJw), toVjs: at(toVjs) });
    // Nested wrappers: into the inner wrapper of another player; then wrapped in place by a Video.js player inside it.
    await p.evaluate(() => { shell('mn', 'w'); shell('mni', 'w-inner', 'mn'); move('mav', 'mni'); }); await fire(p, 'ma', 'play', 300);
    const nested = await vstate('move.test');
    await p.evaluate(() => { shell('mnv', 'video-js', 'mni'); move('mav', 'mnv'); }); await fire(p, 'ma', 'play', 300);
    const wrapped = await vstate('move.test');
    check('Reparent into nested wrappers: the outer wrapper is the player; re-wrapped in place by Video.js -> replaced, not duplicated',
        at(nested) === 'mn:mav:html5' && at(wrapped) === 'mnv:mav:videojs' && wrapped.classObservers === 1 && await consistent(p, wrapped), { nested: at(nested), wrapped: at(wrapped) });
    await p.evaluate(() => { shell('mo', 'w'); move('mav', 'mo'); }); await fire(p, 'ma', 'play', 300);
    await p.evaluate(() => { for (const id of ['ma', 'mb', 'mj', 'mv', 'mn']) del(id); }); await sleep(300);
    st = await vstate('move.test');
    check('Reparent, then every old player removed: the new player stays tracked, nothing else left', at(st) === 'mo:mav:html5' && st.classObservers === 1 && st.removalObserver === true, at(st));
    const HOPS = 25;
    for (let i = 0; i < HOPS; i++) { await p.evaluate((n) => { shell('h' + n, 'w'); move('mav', 'h' + n); }, i); await fire(p, 'ma', 'play', 40); }
    await sleep(300);
    st = await vstate('move.test');
    check(`Reparent ${HOPS} times through new players (more than the 20-observer cap): one entry, still observed`,
        at(st) === `h${HOPS - 1}:mav:html5` && st.classObservers === 1 && st.players[0].observed === true, { at: at(st), classObservers: st.classObservers });
    await p.evaluate(() => add('mz', 'w', '<button id="mzskip" data-ends-ad="mz">Skip Ad</button>')); await fire(p, 'mz', 'play', 200);
    await p.evaluate(() => { document.getElementById('mz').className = 'w ad-showing'; }); await sleep(500);
    check('Reparent: after many moves a new player still gets a class observer (its ad seen from the class change alone)', (await clicks(p)).mzskip === 1, await clicks(p));
    // Several videos moved in one task: three players rotate their videos.
    await p.evaluate(() => { document.getElementById('box').innerHTML = ''; add('r1', 'w'); add('r2', 'w'); add('r3', 'w'); });
    for (const id of ['r1', 'r2', 'r3']) await fire(p, id, 'play', 100);
    await p.evaluate(() => { const [a, b, c] = ['r1v', 'r2v', 'r3v'].map(i => document.getElementById(i)); document.getElementById('r2').append(a); document.getElementById('r3').append(b); document.getElementById('r1').append(c); });
    await sleep(300);
    const rot = await vstate('move.test');
    for (const id of ['r1', 'r2', 'r3']) await fire(p, id, 'play', 100);
    st = await vstate('move.test');
    check('Several videos moved at once (rotated between three players): stale entries dropped, then one correct entry per player',
        rot.tracked === 0 && at(st) === 'r1:r3v:html5 r2:r1v:html5 r3:r2v:html5' && st.classObservers === 3 && await consistent(p, st), { rot: at(rot), after: at(st) });
    await p.evaluate(() => { document.getElementById('box').innerHTML = ''; }); await sleep(300);
    st = await vstate('move.test');
    const mrep = (await activity()).filter(e => e.host === 'move.test').map(e => e.outcome);
    check('Reparent: everything removed -> nothing tracked, every observer disconnected', st.tracked === 0 && st.classObservers === 0 && st.removalObserver === false, st);
    check('Reparent: exactly one report per ad across all moves (2 ads, 2 reports, no duplicates)', mrep.length === 2 && mrep.every(o => o === 'skipped'), mrep);
    await p.close();

    const stats = await call(async () => { const s = (await chrome.storage.local.get('shieldStats')).shieldStats; const d = Object.values(s.days).pop(); return d.video; });
    check('Statistics keep video outcomes apart (networkBlocked, skipped, unsuccessful...)', stats && stats.networkBlocked >= 1 && stats.skipped >= 3, stats);
} catch (e) {
    check('harness', false, String(e && e.stack || e));
}
await t.finish('video');
