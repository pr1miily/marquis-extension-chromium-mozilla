// Video players: recognition, floating control, right-click entries and the merged manager, as on a fresh install: no
// optional permission is granted and no setting is changed first. Real playable video (recorded by the browser, then
// played directly and through MediaSource), and a YouTube-like player on a youtube.com address served from here.
// node e2e_players.mjs chrome|brave|firefox   (after `node tools/build.js`). DRM (ClearKey): e2e_media.mjs.
import { start, sleep } from './harness.mjs';

const which = process.argv[2] || 'chrome';
let clip = Buffer.alloc(0);
const MSE = `const mse = async (v, play = true) => {
    const ms = new MediaSource(); v.muted = true; v.loop = true; v.src = URL.createObjectURL(ms);
    await new Promise(r => ms.addEventListener('sourceopen', r, { once: true }));
    const sb = ms.addSourceBuffer('video/webm; codecs="vp8"'); sb.appendBuffer(await (await fetch('/clip.webm')).arrayBuffer());
    await new Promise(r => sb.addEventListener('updateend', r, { once: true })); ms.endOfStream(); if (play) await v.play().catch(() => {});
};`;
const html = (title, body) => `<!doctype html><meta charset="utf-8"><title>${title}</title><style>body{margin:20px;background:#eee} video{background:#222;display:block} #wrap,#moved{position:relative;width:400px;height:225px} .layer{position:absolute;inset:0} my-player{display:block;width:400px}</style>${body}`;
const PLAYERS = html('Players', `
<video title="Direct film" id="direct" src="/clip.webm" width="400" height="225" muted loop></video>
<audio title="Direct sound" src="/clip.webm?audio"></audio>
<div id="wrap"><video title="Streamed film" id="mse" width="400" height="225"></video><div class="layer" id="layer"></div></div>
<my-player id="shadow"></my-player>
<iframe src="/frame.html" width="420" height="250"></iframe>
<video title="Broken film" id="bad"><source src="data:video/mp4;base64,AAAA"></video>
<div id="late"></div>
<script>${MSE}
window.clicks = 0; document.getElementById('layer').addEventListener('click', (e) => { window.clicks++; if (e.ctrlKey) document.getElementById('wrap').requestFullscreen().catch(() => {}); });
customElements.define('my-player', class extends HTMLElement { connectedCallback() { const r = this.attachShadow({ mode: 'open' }); r.innerHTML = '<div style="position:relative;width:400px;height:225px"><video title="Shadow film" width="400" height="225" style="background:#333"></video><div style="position:absolute;inset:0"></div></div>'; mse(r.querySelector('video'), false); } });
mse(document.getElementById('mse'));
for (const u of ['/media/vod.m3u8', '/media/vod.mpd', '/track?u=.m3u8x']) fetch(u);
</script>`);
const WATCH = html('Song - YouTube', `<div id="movie_player" class="html5-video-player" style="position:relative;width:640px;height:360px"><video class="html5-main-video" width="640" height="360"></video><div class="layer"></div></div>
<script>${MSE}
let song = 'First song'; document.getElementById('movie_player').getVideoData = () => ({ title: song, isLive: false, video_id: 'abc' });
mse(document.querySelector('video'));
fetch('https://rr1---sn-test.googlevideo.com:8766/videoplayback?expire=1&sig=SECRET').catch(() => {});
window.next = () => { song = 'Second song'; history.pushState({}, '', '/watch?v=two'); const v = document.createElement('video'); v.width = 640; v.height = 360; document.querySelector('video').replaceWith(v); return mse(v); };
</script>`);
const TEXT = {
    '/media/vod.m3u8': ['#EXTM3U', '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360', 'v.m3u8', ''].join('\n'),
    '/media/v.m3u8': ['#EXTM3U', '#EXTINF:4,', '/clip.webm', '#EXT-X-ENDLIST', ''].join('\n'),
    '/media/vod.mpd': '<MPD type="static" mediaPresentationDuration="PT2S"><Period><AdaptationSet mimeType="video/webm"><Representation id="v"><BaseURL>/clip.webm</BaseURL></Representation></AdaptationSet></Period></MPD>',
};
const t = await start(which, (u, req, res) => {
    res.setHeader('access-control-allow-origin', '*');
    if (u.pathname === '/clip.webm') { res.setHeader('content-type', 'video/webm'); res.setHeader('content-length', clip.length); res.end(clip); return; }
    if (TEXT[u.pathname]) { res.end(TEXT[u.pathname]); return; }
    if (u.hostname.endsWith('googlevideo.com')) { res.end('x'); return; }
    const page = { '/players.html': PLAYERS, '/frame.html': html('Frame', '<video title="Framed film" src="/clip.webm?framed" width="400" height="225" muted></video>'), '/watch': WATCH, '/embed/abc': WATCH,
        '/embedding.html': html('Embeds', '<iframe id="yt" src="https://www.youtube-nocookie.com:8766/embed/abc" width="680" height="400" allow="autoplay"></iframe>') }[u.pathname];
    if (!page) return false;
    res.setHeader('content-type', 'text/html'); res.end(page);
});
const { check } = t;
const dl = (msg) => t.call((m) => chrome.runtime.sendMessage({ action: 'dl', ...m }), msg);
const snap = () => dl({ op: 'snapshot' });
const until = async (fn, ms = 12000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(250); } return v; };
const tabOf = (re) => t.call(async (s) => ((await chrome.tabs.query({})).find(x => new RegExp(s).test(x.url || '')) || {}).id, re);
const scan = async (re) => dl({ op: 'mediaScan', tabId: await tabOf(re) });
const visit = async (url) => { const p = await t.browser.newPage(); await p.setViewport({ width: 1100, height: 1500 }); await p.goto(url).catch(() => {}); await sleep(2000); return p; };
const rect = (p, sel) => p.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; }, sel);
const point = async (p, sel) => { const r = await rect(p, sel); await p.mouse.move(r.x + r.w / 2 - 30, r.y + r.h / 2); await p.mouse.move(r.x + r.w / 2, r.y + r.h / 2); await sleep(500); return r; };
const spot = (r, dy = 22) => [r.x + r.w - 45, r.y + dy];
const shown = (p, r, dy) => p.evaluate(([x, y]) => { const el = document.elementFromPoint(x, y); return !!el && el.tagName === 'MARQUIS-DL'; }, spot(r, dy));
const press = async (p, r, dy) => { const [x, y] = spot(r, dy); await p.mouse.move(x, y); await sleep(200); await p.mouse.click(x, y); };
const managers = async () => { const out = []; for (const p of await t.browser.pages()) if (await p.evaluate(() => /download_manager\.html/.test(location.href)).catch(() => false)) out.push(p); return out; };
const managerText = async (re, ms) => until(async () => { const [m] = await managers(); const s = m && await m.evaluate(() => `${location.hash}\n${document.getElementById('dmMain').innerText}\n${document.querySelector('dialog')?.innerText || ''}`).catch(() => ''); return s && re.test(s) && s; }, ms);
const errors = [];

try {
    const rec = await visit('https://site.test:8766/blank');
    clip = Buffer.from(await rec.evaluate(async () => {
        const c = Object.assign(document.createElement('canvas'), { width: 320, height: 180 }), g = c.getContext('2d', { alpha: false });
        document.body.append(c);
        const s = c.captureStream(0), tr = s.getVideoTracks()[0], frame = () => (tr.requestFrame ? tr : s).requestFrame();
        const r = new MediaRecorder(s, { mimeType: 'video/webm;codecs=vp8' }), parts = [];
        r.ondataavailable = (e) => parts.push(e.data);
        const end = new Promise(res => { r.onstop = res; });
        r.start();
        for (let i = 0; i < 50; i++) { g.fillStyle = `hsl(${i * 7} 80% 50%)`; g.fillRect(0, 0, 320, 180); frame(); await new Promise(res => setTimeout(res, 40)); }
        r.stop(); await end;
        return btoa(String.fromCharCode(...new Uint8Array(await new Blob(parts).arrayBuffer())));
    }), 'base64');
    await rec.close();
    check('Test clip recorded', clip.length > 500, clip.length);

    // ---------- fresh install ----------
    const s0 = await snap();
    check('Fresh install: video control and right-click menu are on, nothing optional is granted', s0.settings.videoControl === true && s0.settings.contextMenu === true && s0.permissions.downloads === false && s0.permissions.pageScript === true, s0.permissions);
    const menus = await t.call(async () => { const out = []; for (const id of ['mqdl-link', 'mqdl-image', 'mqdl-media', 'mqdl-selection', 'mqdl-inspect', 'mqdl-page', 'mqdl-grab']) out.push([id, await new Promise(r => chrome.contextMenus.update(id, { enabled: true }, () => r(!chrome.runtime.lastError)))]); return out; });
    check('Right-click: every entry exists without the Downloads permission', menus.every(m => m[1]), menus);

    // Switched off and on again: no install or startup event comes, the next worker start sets everything up
    if (which !== 'firefox') {
        await t.call(async () => { await chrome.scripting.unregisterContentScripts({ ids: ['marquis-download-capture'] }); await chrome.contextMenus.removeAll(); await chrome.storage.session.remove('dlSetup'); });
        const cdp = await t.browser.target().createCDPSession();
        const { targetInfos } = await cdp.send('Target.getTargets');
        for (const w of targetInfos.filter(x => x.type === 'service_worker' && x.url.startsWith(t.base))) await cdp.send('Target.closeTarget', { targetId: w.targetId }).catch(() => {});
        await sleep(1500);
        const again = await until(async () => { const s = await snap(); return s && s.permissions && s.permissions.pageScript && s; });
        check('After the extension was stopped: page script and menus are set up again', again && await until(() => t.call(() => new Promise(r => chrome.contextMenus.update('mqdl-inspect', { enabled: true }, () => r(!chrome.runtime.lastError))))));
    }

    // ---------- recognition ----------
    const page = await visit('https://site.test:8766/players.html');
    page.on('pageerror', e => errors.push(String(e.message || e)));
    let r = await scan('players\\.html');
    const by = (title) => (r.items || []).find(i => i.title === title);
    const brief = () => (r.items || []).map(i => [i.type, i.title, i.state, i.width]);
    check('Direct video and audio: downloadable', by('Direct film')?.type === 'file' && by('Direct sound')?.type === 'file', brief());
    check('MediaSource (blob:) player: recognised as a stream, playing, with its size', by('Streamed film')?.type === 'stream' && by('Streamed film').state === 'playing' && by('Streamed film').width === 320, by('Streamed film'));
    check('Player in an open shadow root: recognised, paused', by('Shadow film')?.type === 'stream' && by('Shadow film').state === 'paused', by('Shadow film'));
    check('Player in a frame: recognised', by('Framed film')?.type === 'file');
    check('HLS and DASH playlists: recognised', r.items.some(i => i.type === 'hls' && i.variants.join() === '640x360') && r.items.some(i => i.type === 'dash'), brief());
    check('A request that only looks like a playlist is left out', !r.items.some(i => /track/.test(i.url || '')));
    check('No playable source: said so, not offered', by('Broken film')?.type === 'unsupported', by('Broken film'));
    await page.evaluate(() => { document.getElementById('mse').pause(); const v = document.createElement('video'); v.title = 'Late film'; v.width = 400; v.height = 225; v.id = 'lateV'; document.getElementById('late').append(v); return mse(v); });
    await sleep(500);
    r = await scan('players\\.html');
    check('Added later: recognised; paused state follows', by('Late film')?.type === 'stream' && by('Streamed film').state === 'paused', brief());

    // ---------- floating control ----------
    let box = await point(page, '#direct');
    check('Control: appears on a direct video, inside its upper right corner', await shown(page, box));
    box = await point(page, '#wrap');
    check('Control: appears on a streamed player under its own layer', await shown(page, box));
    await page.mouse.click(box.x + box.w / 2, box.y + box.h / 2);
    check('Control: the player\'s own clicks still reach it', await page.evaluate(() => window.clicks) === 1);
    await page.keyboard.down('Control'); await page.mouse.click(box.x + box.w / 2, box.y + box.h / 2); await page.keyboard.up('Control'); await sleep(1200);
    if (await page.evaluate(() => !!document.fullscreenElement)) {
        await page.mouse.move(300, 300); await page.mouse.move(320, 320); await sleep(500);
        check('Control: hidden in fullscreen', await page.evaluate(() => { for (let y = 5; y < 120; y += 10) for (let x = innerWidth - 200; x < innerWidth; x += 15) if (document.elementFromPoint(x, y)?.tagName === 'MARQUIS-DL') return false; return true; }));
        await page.evaluate(() => document.exitFullscreen()).catch(() => {}); await sleep(1000);
    } else check('Fullscreen check skipped: this automated browser does not enter fullscreen', true);
    box = await point(page, '#shadow');
    check('Control: appears on a player in an open shadow root', await shown(page, box));
    check('Control: never more than one', await page.evaluate(() => document.querySelectorAll('marquis-dl').length) === 1);
    box = await rect(page, '#wrap');
    await page.evaluate(() => { const d = document.createElement('div'); d.id = 'cover'; d.style.cssText = 'position:fixed;inset:0;background:#fff8;z-index:5'; document.body.append(d); });
    await page.mouse.move(5, 5); await sleep(800);
    await point(page, '#wrap');
    check('Control: not on a video that a dialog covers', !(await shown(page, box)));
    await page.evaluate(() => document.getElementById('cover').remove());
    await page.mouse.move(5, 5); await sleep(700);
    box = await point(page, '#wrap');
    await page.evaluate(() => { const v = document.createElement('video'); v.title = 'Replaced film'; v.id = 'mse'; v.width = 400; v.height = 225; document.getElementById('mse').replaceWith(v); return mse(v); });
    await sleep(900);
    check('Control: stays when the player is replaced under a resting pointer', await shown(page, box));
    r = await scan('players\\.html');
    check('Replaced player: the new one is recognised, the old one is gone', by('Replaced film')?.type === 'stream' && !by('Streamed film'), brief());
    await page.evaluate(() => { document.getElementById('mse').remove(); });
    check('Control: goes when the player is removed', await until(async () => !(await shown(page, box)), 3000));
    await page.mouse.move(5, 5); await sleep(700);

    // without the permission: a direct download explains itself and asks, nothing is added
    box = await point(page, '#direct');
    await press(page, box);
    const ask = await managerText(/Allow and download/);
    check('Direct video without permission: the manager explains why it must ask; nothing was added', ask && /needs your permission/.test(ask) && (await snap()).jobs.length === 0, ask && ask.slice(-300));
    const [mgr] = await managers();
    mgr.on('pageerror', e => errors.push(String(e.message || e)));
    await mgr.evaluate(() => document.querySelector('dialog')?.close());
    // a streamed player opens the Media Grabber with that player chosen
    await page.bringToFront();
    box = await point(page, '#late video');
    await press(page, box);
    const insp = await managerText(/Late film/);
    const first = insp && await mgr.evaluate(() => document.querySelector('#dmMain .shd-table tbody tr').innerText.replace(/\s+/g, ' '));
    check('Streamed player: opens Videos & Audio with that player first', /Late film/.test(first || '') && /The video you chose/.test(first), first);

    // settings apply to the open page at once
    await page.bringToFront();
    await dl({ op: 'setSettings', patch: { videoControl: false } }); await sleep(600);
    await page.mouse.move(5, 5); await sleep(700);
    box = await point(page, '#direct');
    check('Switched off: no control, at once', !(await shown(page, box)));
    await dl({ op: 'setSettings', patch: { videoControl: true, floatingExclude: ['site.test'] } }); await sleep(600);
    await page.mouse.move(5, 5); await sleep(300);
    await point(page, '#direct');
    check('Excluded site: no control, on the open page', !(await shown(page, box)));
    await page.reload().catch(() => {}); await sleep(1500);
    box = await point(page, '#direct');
    check('Excluded site: no control after a reload', !(await shown(page, box)));
    await dl({ op: 'setSettings', patch: { floatingExclude: [] } }); await sleep(600);
    await page.close();

    // ---------- YouTube ----------
    const yt = await visit('https://www.youtube.com:8766/watch?v=one');
    r = await scan('youtube\\.com');
    const y = (r.items || [])[0];
    check('YouTube: player recognised, playing, with title, size and the reason it is not offered', r.ok && r.items.length === 1 && y.type === 'youtube' && y.state === 'playing' && y.title === 'First song' && y.width === 320 && /playback active/.test(y.label) && /Download unavailable/.test(y.label), r);
    check('YouTube: no playback address or token is read or kept', !/googlevideo|SECRET|blob:/.test(JSON.stringify(r)));
    await yt.evaluate(() => window.next()); await sleep(800);
    r = await scan('youtube\\.com');
    check('YouTube: next video without a page load (new player, new address)', r.items.length === 1 && r.items[0].title === 'Second song' && r.items[0].state === 'playing', r.items);
    box = await point(yt, '#movie_player');
    check('YouTube: the control appears on the player', await shown(yt, box, 70));
    await press(yt, box, 70);
    const ytText = await managerText(/YouTube player detected/);
    const ytRow = ytText && await mgr.evaluate(() => [...document.querySelectorAll('#dmMain .shd-table tbody tr button')].map(b => b.textContent.trim()).filter(Boolean));
    check('YouTube: the control opens the details, with no download offered', ytText && /Second song/.test(ytText) && !/No video/.test(ytText) && ytRow.length === 0, ytRow);
    const refusals = [await dl({ op: 'add', req: { url: 'https://www.youtube.com/watch?v=abc' } }), await dl({ op: 'add', req: { url: 'https://rr1.googlevideo.com/videoplayback?x=1' } })];
    const str = await dl({ op: 'streamInfo', url: 'https://manifest.googlevideo.com/a.m3u8', kind: 'hls' });
    check('YouTube: addresses typed, pasted or taken from playlists are refused', refusals.every(x => !x.ok && /does not download from YouTube/.test(x.error)) && /does not download from YouTube/.test(str.blocked), [refusals.map(x => x.error), str]);
    const emb = await visit('https://site.test:8766/embedding.html'); await sleep(1500);
    r = await scan('embedding\\.html');
    check('YouTube embedded on another site: recognised', r.items.length === 1 && r.items[0].type === 'youtube', r.items);
    await emb.close();

    // ---------- right-click actions ----------
    await yt.bringToFront();
    const ytTab = await tabOf('youtube\\.com');
    const blob = await yt.evaluate(() => document.querySelector('video').currentSrc);
    await mgr.evaluate(() => { location.hash = 'downloads'; }); await sleep(600);
    await dl({ op: 'menu', tabId: ytTab, info: { menuItemId: 'mqdl-inspect', srcUrl: blob, frameId: 0, pageUrl: 'https://www.youtube.com:8766/watch?v=two' } });
    const menuText = await managerText(/YouTube player detected/);
    check('Right-click "Find videos and audio" on a blob: YouTube player: scans that tab, player chosen', menuText && /The video you chose/.test(menuText), menuText && menuText.slice(0, 200));
    await dl({ op: 'menu', tabId: ytTab, info: { menuItemId: 'mqdl-grab', pageUrl: 'https://site.test:8766/players.html' } });
    const grab = await managerText(/^#site-crawl[^]*Scan Website/);
    check('Right-click "Find files on this website": opens Scan Website in the same manager, address filled in', grab && (await mgr.evaluate(() => document.querySelector('[aria-label="Website address"]').value)) === 'https://site.test:8766/players.html');
    await dl({ op: 'menu', tabId: ytTab, info: { menuItemId: 'mqdl-link', linkUrl: 'https://site.test:8766/clip.webm', pageUrl: 'https://site.test:8766/players.html' } });
    check('Right-click "Download link" without permission: asks in the manager', await managerText(/Allow and download/));
    await mgr.evaluate(() => document.querySelector('dialog')?.close());

    // ---------- one application ----------
    const nav = await mgr.evaluate(() => [...document.querySelectorAll('#dmNav a')].map(a => a.textContent.trim()));
    check('One sidebar with every section, the website scan inside it', nav.join('|') === 'My Downloads|Videos & Audio|Find Website Files|Scan Website|Found Files|Saved Projects|Download Queues|Categories|Statistics|Settings' && await mgr.evaluate(() => document.querySelectorAll('aside').length === 1), nav);
    for (const [id, title] of [['site-files', 'Found Files'], ['site-projects', 'Saved Projects'], ['queues', 'Download Queues'], ['settings', 'Settings']]) {
        await mgr.evaluate((id) => document.querySelector(`#dmNav a[href="#${id}"]:not(.mdl-nav-group)`).click(), id); await sleep(700);
        const now = await mgr.evaluate(() => ({ h1: document.querySelector('#dmMain h1').textContent, active: [...document.querySelectorAll('#dmNav a.active')].map(a => a.textContent.trim()) }));
        check(`Navigation: ${title}, one active entry`, now.h1 === title && now.active.length === 1, now);
    }
    await mgr.evaluate(() => { document.getElementById('opt-advanced').open = true; }); await sleep(300);
    const status = await mgr.evaluate(() => [...document.querySelectorAll('#opt-status tbody tr')].map(x => x.innerText.replace(/\s+/g, ' ').trim()));
    check('Settings show what works: control on, capture waiting for the permission, downloads not allowed with a button', status.some(x => /^Button on videos On/.test(x))
        && status.some(x => /^Automatically capture browser downloads Not working: no permission to manage downloads Allow/.test(x)) && status.some(x => /^Permission to manage downloads Not allowed Allow/.test(x)) && status.length === 8, status);
    check('A capture switch that cannot work is replaced by what it needs', await mgr.evaluate(() => { const row = [...document.querySelectorAll('.shd-row')].find(x => x.innerText.startsWith('Automatically capture browser downloads')); return !row.querySelector('input') && /permission to manage downloads/.test(row.innerText) && !!row.querySelector('button'); }));
    check('Every action used the one manager tab', (await managers()).length === 1, (await managers()).length);
    check('No script errors', errors.length === 0, errors);
} catch (e) { check('harness', false, String(e && e.stack || e)); }
await t.finish('players');
process.exit();
