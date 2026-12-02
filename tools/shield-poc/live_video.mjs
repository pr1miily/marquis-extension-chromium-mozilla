// Live-site video check: real sites on the real network, with the built extension (Standard mode, video protection
// on, auto-skip on). Each visit records separate results (Phase 3.4): website loaded, player detected (and which
// adapter handled it, read from the engine in every frame), playback progressed, ad requests blocked, SDK replaced,
// ad state seen, ad skipped, overlay removed, ad left playing, anti-adblock warning, and "no ad encountered". Ads are
// not guaranteed on any visit, so "no ad encountered" is a result, not a pass. Automated-traffic checks and consent
// screens are recorded, never bypassed. The test itself starts playback (muted, as an autoplay would); the extension
// never does. node live_video.mjs chrome|brave|firefox [outFile]   (HEADFUL=1 visible browser, ONLY=Name,Name, WAIT=ms)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXES = { chrome: 'C:/Program Files/Google/Chrome/Application/chrome.exe', brave: 'C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe',
    firefox: 'C:/Program Files/Mozilla Firefox/firefox.exe' };
const FF_UUID = '6f1d0c52-3a59-4e0b-9a51-2f0c5e7d9b11';
const which = process.argv[2] || 'chrome';
const out = process.argv[3] || path.join(HERE, `live_video_${which}.json`);
const ff = which === 'firefox';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
const wait = Number(process.env.WAIT) || 8000;
const SITES = [
    { name: 'YouTube', url: 'https://www.youtube.com/watch?v=kJQP7kiw5Fk', adSel: '.html5-video-player.ad-showing', watch: 40 },
    { name: 'YouTube 2', url: 'https://www.youtube.com/watch?v=JGwWNGJdvx8', adSel: '.html5-video-player.ad-showing', watch: 40 },
    { name: 'YouTube 3', url: 'https://www.youtube.com/watch?v=RgKAFK5djSk', adSel: '.html5-video-player.ad-showing', watch: 40 },
    { name: 'YouTube embed', url: 'https://www.youtube-nocookie.com/embed/kJQP7kiw5Fk', adSel: '.html5-video-player.ad-showing' },
    { name: 'Vimeo', url: 'https://vimeo.com/76979871' },
    { name: 'Dailymotion', url: 'https://www.dailymotion.com/', pick: 'a[href*="/video/"]', watch: 40 },
    { name: 'Twitch', url: 'https://www.twitch.tv/directory/all', pick: 'a[data-a-target="preview-card-image-link"]', adSel: '[data-a-target="video-ad-label"]', watch: 40 },
    { name: 'Video.js', url: 'https://videojs.com/', adSel: '.vjs-ad-playing' },
    { name: 'Plyr', url: 'https://plyr.io/', adSel: '.plyr__ads .ima-ad-container video' },
    { name: 'JW Player', url: 'https://jwplayer.com/developers/web-player-demos/', pick: 'a[href*="web-player-demos/"]', adSel: '.jw-flag-ads' },
    { name: 'Shaka Player', url: 'https://shaka-player-demo.appspot.com/demo/', adSel: '.shaka-ad-counter' },
    { name: 'Facebook', url: 'https://www.facebook.com/watch/', login: true },
    { name: 'Instagram', url: 'https://www.instagram.com/reels/', login: true },
];
const RESTRICTED = /google\.com\/sorry|unusual traffic|verify (you are|that you are) (a )?human|are you a robot|captcha|access denied|cf-chl|challenge-platform/i;
const CONSENT = /consent\.|\/consent|before you continue/i;
const LOGIN = /\/login|\/accounts\/login|log in to|sign in to/i;

const profile = path.join(HERE, 'profiles', 'live-' + which);
fs.rmSync(profile, { recursive: true, force: true });
const browser = ff
    ? await puppeteer.launch({ browser: 'firefox', executablePath: EXES.firefox, headless: !process.env.HEADFUL, userDataDir: profile,
        env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' },
        extraPrefsFirefox: { 'extensions.webextensions.uuids': JSON.stringify({ '@marquis-of-meowan': FF_UUID }), 'media.autoplay.default': 0, 'media.autoplay.blocking_policy': 0 } })
    : await puppeteer.launch({ executablePath: EXES[which], headless: !process.env.HEADFUL, pipe: true, enableExtensions: true, userDataDir: profile,
        args: ['--no-first-run', '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required'] });
const version = await browser.version();
const id = await browser.installExtension(path.resolve(HERE, '../../dist', ff ? 'firefox' : 'chrome'));
const base = ff ? `moz-extension://${FF_UUID}` : `chrome-extension://${id}`;
await sleep(4000);
const ext = await browser.newPage();
if (ff) { await ext.goto('https://example.com/').catch(() => {}); await ext.evaluate((u) => { location.href = u; }, `${base}/blocked.html`); await sleep(2500); }
else await ext.goto(`${base}/blocked.html`).catch(() => {});
const extOk = await ext.evaluate(() => typeof chrome !== 'undefined' && !!(chrome.runtime && chrome.runtime.id)).catch(() => false);
const call = (fn, arg) => ext.evaluate(fn, arg);

const results = [];
const seenAt = new Set(); // activity entries already attributed to an earlier visit
for (const site of SITES.filter(s => !only || only.includes(s.name))) {
    const r = { site: site.name, browser: which, version, url: site.url };
    const page = await browser.newPage();
    try {
        await page.goto(site.url, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(e => { r.loadError = String(e.message || e).slice(0, 120); });
        await sleep(wait);
        if (site.pick && !r.loadError) {
            const href = await page.evaluate((s) => (document.querySelector(s) || {}).href || null, site.pick).catch(() => null);
            if (href) { r.url = href; await page.goto(href, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {}); await sleep(wait); }
            else r.note = 'no video link found to open';
        }
        r.finalUrl = page.url();
        const text = await page.evaluate(() => (document.title + ' ' + (document.body ? document.body.innerText.slice(0, 3000) : ''))).catch(() => '');
        r.websiteLoaded = !r.loadError && /^https?:/.test(r.finalUrl);
        r.automatedTrafficBlock = RESTRICTED.test(r.finalUrl + ' ' + text);
        r.consentScreen = CONSENT.test(r.finalUrl) || /before you continue/i.test(text);
        r.loginRequired = !!site.login && (LOGIN.test(r.finalUrl) || /log in|sign up/i.test(text.slice(0, 600)));
        const start = async () => { for (const f of page.frames()) await f.evaluate(() => { for (const v of document.querySelectorAll('video')) { v.muted = true; v.play().catch(() => {}); } }).catch(() => {}); };
        const sample = async () => {
            let videos = 0, time = 0, ad = false;
            for (const f of page.frames()) {
                const x = await f.evaluate((sel) => ({ n: document.querySelectorAll('video').length, t: Math.max(0, ...[...document.querySelectorAll('video')].map(v => v.currentTime || 0)),
                    ad: !!(sel && document.querySelector(sel)) }), site.adSel || '').catch(() => null);
                if (x) { videos += x.n; time = Math.max(time, x.t); ad = ad || x.ad; }
            }
            return { videos, time, ad };
        };
        await start();
        const t0 = await sample();
        let adSeen = t0.ad, prev = t0, progress = 0, restarts = 0, videos = t0.videos;
        const rounds = Math.round((site.watch || 20) / 2);
        // Progress is summed between samples: a player that goes back to an earlier position (a new source, a restart)
        // is counted as a restart, not as negative playback.
        for (let i = 0; i < rounds; i++) {
            await sleep(2000);
            const s = await sample();
            adSeen = adSeen || s.ad; videos = Math.max(videos, s.videos);
            if (s.time >= prev.time) progress += s.time - prev.time; else restarts++;
            prev = s;
            if (i === 2) await start();
        }
        Object.assign(r, { videoElements: videos, playbackSeconds: Math.round(progress * 10) / 10, playerRestarts: restarts, adStateSeenInMarkup: adSeen });
        r.playbackProgressed = r.playbackSeconds >= 2;
        if (extOk) {
            const tab = (await call(async () => (await chrome.tabs.query({})).map(t => ({ id: t.id, url: t.url })))).find(t => t.url && t.url.startsWith(r.finalUrl.slice(0, 30)));
            if (tab) {
                // Which adapter the engine used, in every frame it runs in.
                const players = await call(async (tid) => {
                    const frames = await chrome.webNavigation.getAllFrames({ tabId: tid }).catch(() => []);
                    const all = [];
                    for (const f of frames || []) {
                        const s = await chrome.tabs.sendMessage(tid, { action: 'shieldVideoState' }, { frameId: f.frameId }).catch(() => null);
                        if (s && s.players) all.push(...s.players.map(p => ({ ...p, frame: s.host })));
                    }
                    return all;
                }, tab.id);
                r.playerDetected = players.length > 0;
                r.adapters = [...new Set(players.map(p => `${p.adapter}@${p.frame}`))];
                const insp = await call((tid) => chrome.runtime.sendMessage({ action: 'shieldInspect', tabId: tid }), tab.id).catch(() => null);
                r.blockedRequests = insp && insp.events ? insp.events.length : null;
            }
            const act = await call(async () => (await chrome.storage.session.get('shieldVideoActivity')).shieldVideoActivity || []);
            const dom = new URL(r.finalUrl).hostname.split('.').slice(-2).join('.');
            const mine = act.filter(e => (e.host || '').endsWith(dom) && !seenAt.has(e.at));
            mine.forEach(e => seenAt.add(e.at));
            const has = (o) => mine.filter(e => e.outcome === o).length;
            Object.assign(r, { adRequestsBlocked: has('network-blocked'), sdkReplaced: has('sdk-replaced'), adDetected: has('detected') + has('skipped') + has('unsuccessful') + has('not-removable'),
                adSkipped: has('skipped'), overlayRemoved: has('overlay-removed'), adRemainedPlaying: has('unsuccessful'), notRemovable: has('not-removable'), antiAdblockWarning: has('compat') });
            r.noAdEncountered = !adSeen && !r.adDetected;
        } else r.note = (r.note ? r.note + '; ' : '') + 'extension page not reachable: Shield data not collected';
    } catch (e) { r.error = String(e.message || e).slice(0, 200); }
    await page.close().catch(() => {});
    results.push(r);
    console.log(JSON.stringify(r));
}
fs.writeFileSync(out, JSON.stringify({ browser: which, version, at: new Date().toISOString(), results }, null, 1));
await browser.close();
