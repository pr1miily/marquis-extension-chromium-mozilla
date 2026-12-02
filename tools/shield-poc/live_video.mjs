// Live-site video check (Phase 8): real sites on the real network, with the built extension (Standard mode, video
// protection on). For each site it records whether a <video> was found (any frame it can read), whether playback
// moved forward, which player adapter reported anything, what Shield blocked on the page, and whether an ad state was
// seen. Ads are not guaranteed on any visit, so "no ad seen" is a result, not a pass. The test itself starts playback
// (muted, as an autoplay would); the extension never does.
// node live_video.mjs chrome|brave|firefox [outFile]     (after `node tools/build.js`; HEADFUL=1 shows the browser)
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
const SITES = [
    { name: 'YouTube', url: 'https://www.youtube.com/watch?v=kJQP7kiw5Fk', adSel: '.html5-video-player.ad-showing' },
    { name: 'YouTube embed', url: 'https://www.youtube-nocookie.com/embed/kJQP7kiw5Fk', adSel: '.html5-video-player.ad-showing' },
    { name: 'Vimeo', url: 'https://vimeo.com/76979871' },
    { name: 'Dailymotion', url: 'https://www.dailymotion.com/', pick: 'a[href*="/video/"]' },
    { name: 'Twitch', url: 'https://www.twitch.tv/directory/all', pick: 'a[data-a-target="preview-card-image-link"]', adSel: '[data-a-target="video-ad-label"]' },
    { name: 'Video.js', url: 'https://videojs.com/', adSel: '.vjs-ad-playing' },
    { name: 'Plyr', url: 'https://plyr.io/', adSel: '.plyr__ads .ima-ad-container' },
    { name: 'JW Player', url: 'https://jwplayer.com/developers/web-player-demos/', pick: 'a[href*="web-player-demos/"]', adSel: '.jw-flag-ads' },
    { name: 'Shaka Player', url: 'https://shaka-player-demo.appspot.com/demo/', adSel: '.shaka-ad-counter' },
];

const profile = path.join(HERE, 'profiles', 'live-' + which);
fs.rmSync(profile, { recursive: true, force: true });
const browser = ff
    ? await puppeteer.launch({ browser: 'firefox', executablePath: EXES.firefox, headless: !process.env.HEADFUL, userDataDir: profile,
        extraPrefsFirefox: { 'extensions.webextensions.uuids': JSON.stringify({ '@marquis-of-meowan': FF_UUID }), 'media.autoplay.default': 0, 'media.autoplay.blocking_policy': 0 } })
    : await puppeteer.launch({ executablePath: EXES[which], headless: !process.env.HEADFUL, pipe: true, enableExtensions: true, userDataDir: profile,
        args: ['--no-first-run', '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required'] });
const id = await browser.installExtension(path.resolve(HERE, '../../dist', ff ? 'firefox' : 'chrome'));
const base = ff ? `moz-extension://${FF_UUID}` : `chrome-extension://${id}`;
await sleep(4000);
const ext = await browser.newPage();
if (ff) { await ext.goto('https://example.com/').catch(() => {}); await ext.evaluate((u) => { location.href = u; }, `${base}/blocked.html`); await sleep(1500); }
else await ext.goto(`${base}/blocked.html`).catch(() => {});
const call = (fn, arg) => ext.evaluate(fn, arg);

// ONLY=YouTube,Vimeo runs a subset; WAIT=ms after each load (default 5000).
const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
const wait = Number(process.env.WAIT) || 5000;
const results = [];
for (const site of SITES.filter(s => !only || only.includes(s.name))) {
    const r = { site: site.name, url: site.url };
    const page = await browser.newPage();
    try {
        await page.goto(site.url, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(e => { r.loadError = String(e.message || e).slice(0, 120); });
        await sleep(wait);
        if (site.pick) {
            const href = await page.evaluate((s) => (document.querySelector(s) || {}).href || null, site.pick).catch(() => null);
            if (href) { r.url = href; await page.goto(href, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {}); await sleep(wait); }
            else r.note = 'no video link found to open';
        }
        r.finalUrl = page.url();
        r.consentPage = /consent\.|\/consent|before you continue/i.test(r.finalUrl + ' ' + (await page.title().catch(() => '')));
        // Start playback the way an autoplay would (muted), in every frame the test can reach.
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
        let adSeen = t0.ad;
        for (let i = 0; i < 10; i++) { await sleep(2000); const s = await sample(); adSeen = adSeen || s.ad; if (i === 2) await start(); }
        const t1 = await sample();
        Object.assign(r, { videos: Math.max(t0.videos, t1.videos), playbackSeconds: Math.round((t1.time - t0.time) * 10) / 10, adStateSeen: adSeen });
        const host = new URL(r.finalUrl).hostname;
        const tabs = await call(async () => (await chrome.tabs.query({})).map(t => ({ id: t.id, url: t.url })));
        const tab = tabs.find(t => t.url && t.url.startsWith(r.finalUrl.slice(0, 30)));
        const insp = tab ? await call((tid) => chrome.runtime.sendMessage({ action: 'shieldInspect', tabId: tid }), tab.id).catch(() => null) : null;
        r.blockedRequests = insp && insp.events ? insp.events.length : null;
        r.videoAdRequestsBlocked = insp && insp.events ? insp.events.filter(e => /imasdk|gampad\/ads|vast|vmap/i.test(e.url)).length : null;
        const act = await call(async () => (await chrome.storage.session.get('shieldVideoActivity')).shieldVideoActivity || []);
        const dom = host.split('.').slice(-2).join('.');
        r.videoActivity = act.filter(e => (e.host || '').endsWith(dom)).map(e => `${e.player}:${e.kind}:${e.outcome}`);
    } catch (e) { r.error = String(e.message || e).slice(0, 200); }
    await page.close().catch(() => {});
    results.push(r);
    console.log(JSON.stringify(r));
}
fs.writeFileSync(out, JSON.stringify({ browser: which, at: new Date().toISOString(), results }, null, 1));
await browser.close();
