// Live-site stream capture (Videos & Audio > Capture stream) on real sites, on the real network, with the built
// extension (Downloads allowed, as after the user's Allow). Per site it records: page loaded, how the player plays
// (MediaSource / Blob / direct), whether Marquis collected everything, and whether the saved file is one ordinary file
// that the browser opens, shows and plays to its end. A sign-in wall, a robot check or a video that does not play is
// recorded as such, never bypassed. The test acts as the user: it presses play (muted) after the capture reloads the
// page. node live_mse.mjs chrome|brave|firefox   (HEADFUL=1 visible browser, ONLY=TikTok,Vimeo)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import puppeteer from 'puppeteer-core';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MediaMux = createRequire(import.meta.url)('../../scripts/media_mux.js');
const EXES = { chrome: 'C:/Program Files/Google/Chrome/Application/chrome.exe', brave: 'C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe', firefox: 'C:/Program Files/Mozilla Firefox/firefox.exe' };
const FF_UUID = '6f1d0c52-3a59-4e0b-9a51-2f0c5e7d9b11';
const which = process.argv[2] || 'chrome', ff = which === 'firefox';
const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(1000); } return null; };
const SITES = [
    { name: 'TikTok', url: 'https://www.tiktok.com/explore', pick: 'a[href*="/video/"]' },
    { name: 'Vimeo', url: 'https://vimeo.com/76979871' },
];
const RESTRICTED = /unusual traffic|verify (you are|that you are) (a )?human|are you a robot|captcha|access denied|cf-chl|challenge-platform/i;

const profile = path.join(HERE, 'profiles', `live-mse-${which}`), DIR = path.join(HERE, 'profiles', `live-mse-dl-${which}`);
for (const d of [profile, DIR]) fs.rmSync(d, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });
if (!ff) { fs.mkdirSync(path.join(profile, 'Default'), { recursive: true }); fs.writeFileSync(path.join(profile, 'Default', 'Preferences'), JSON.stringify({ download: { default_directory: DIR, prompt_for_download: false } })); }
const extDir = path.join(HERE, 'profiles', `ext-live-mse-${which}`); // a copy whose manifest has Downloads granted
fs.rmSync(extDir, { recursive: true, force: true });
fs.cpSync(path.resolve(HERE, '../../dist', ff ? 'firefox' : 'chrome'), extDir, { recursive: true });
const mf = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));
mf.permissions = [...new Set([...mf.permissions, 'downloads'])]; mf.optional_permissions = mf.optional_permissions.filter(p => p !== 'downloads');
fs.writeFileSync(path.join(extDir, 'manifest.json'), JSON.stringify(mf, null, 2));

const browser = ff
    ? await puppeteer.launch({ browser: 'firefox', executablePath: EXES.firefox, headless: !process.env.HEADFUL, userDataDir: profile, env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' },
        extraPrefsFirefox: { 'extensions.webextensions.uuids': JSON.stringify({ '@marquis-of-meowan': FF_UUID }), 'media.autoplay.default': 0, 'browser.download.dir': DIR, 'browser.download.folderList': 2,
            'browser.download.useDownloadDir': true, 'browser.download.always_ask_before_handling_new_types': false } })
    : await puppeteer.launch({ executablePath: EXES[which], headless: !process.env.HEADFUL, pipe: true, enableExtensions: true, userDataDir: profile,
        args: ['--no-first-run', '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required', '--window-size=1280,900'] });
const id = await browser.installExtension(extDir);
const base = ff ? `moz-extension://${FF_UUID}` : `chrome-extension://${id}`;
await sleep(4000);
const open = async (url) => { const p = await browser.newPage(); if (ff && url.startsWith('moz-extension:')) { await p.goto('https://example.com/').catch(() => {}); await p.evaluate((u) => { location.href = u; }, url); await sleep(2500); } else await p.goto(url).catch(() => {}); return p; };
const ext = await open(`${base}/blocked.html`);
const call = (fn, arg) => ext.evaluate(fn, arg);
const results = [];
const ua = (await browser.userAgent()).replace('HeadlessChrome', 'Chrome');

for (const site of SITES.filter(s => !only || only.includes(s.name))) {
    const r = { site: site.name, browser: which, version: await browser.version() };
    const page = await browser.newPage();
    try {
        if (!ff) await page.setUserAgent(ua);
        await page.setViewport({ width: 1280, height: 900 }).catch(() => {});
        await page.goto(site.url, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(e => { r.loadError = String(e.message || e).slice(0, 120); });
        await sleep(8000);
        if (site.pick) {
            for (let i = 0; i < 4; i++) { await page.mouse.wheel({ deltaY: 800 }).catch(() => {}); await sleep(2000); }
            const href = await page.evaluate((s) => (document.querySelector(s) || {}).href || null, site.pick).catch(() => null);
            if (!href) { r.result = 'no video link found to open'; throw null; }
            await page.goto(href, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
            await sleep(8000);
        }
        r.url = page.url().split('?')[0];
        const text = await page.evaluate(() => document.title + ' ' + document.body.innerText.slice(0, 2000)).catch(() => '');
        if (RESTRICTED.test(text)) { r.result = 'robot check shown (not bypassed)'; throw null; }
        const play = () => page.evaluate(() => { const v = [...document.querySelectorAll('video')].sort((a, b) => b.clientWidth - a.clientWidth)[0]; if (!v) return null; v.muted = true; v.play().catch(() => {}); return { src: (v.currentSrc || '').slice(0, 5), duration: v.duration }; }).catch(() => null);
        r.player = await play();
        const tabId = await call(async (u) => (await chrome.tabs.query({})).find(t => (t.url || '').split('?')[0] === u)?.id, r.url);
        const mgr = await open(`${base}/blocked.html`); // web-accessible: Firefox enters extension pages only from here
        await mgr.evaluate((u) => { location.href = u; }, `${base}/download_manager.html#media=${tabId}`);
        const row = await until(async () => { const s = await mgr.evaluate(() => document.getElementById('dmMain').innerText); return /Found on/.test(s) && s; }, 30000);
        r.scan = row ? (row.match(/(MediaSource|Blob|Direct|HLS|DASH|Protected)[^\n]*/g) || []).slice(0, 4) : null;
        const can = await mgr.evaluate(() => !![...document.querySelectorAll('#dmMain button')].find(b => b.textContent.trim().startsWith('Capture stream'))).catch(() => false);
        if (!can) { r.result = 'no stream offered for capture'; throw null; }
        await mgr.evaluate(() => [...document.querySelectorAll('#dmMain button')].find(b => b.textContent.trim().startsWith('Capture stream')).click());
        await sleep(1500);
        await page.bringToFront(); // the dialog asks to play the video in its tab: browsers hold back video in a hidden tab
        await sleep(12000); // the page reloads with the capture on
        r.playerAfterReload = await play();
        const dialog = () => mgr.evaluate(() => document.querySelector('dialog')?.innerText || '');
        const ready = await until(async () => { await play(); const s = await dialog(); return /Everything is here|Failed/.test(s) && s; }, 240000);
        r.collected = (await dialog()).split('\n').find(l => /collected|Failed/.test(l)) || null;
        if (!ready || /Failed/.test(ready)) { r.result = ready ? `capture failed: ${ready.split('\n').find(l => l.length > 30) || ''}` : 'not complete within 4 minutes'; throw null; }
        await (ff ? mgr.evaluate(async () => chrome.tabs.update((await chrome.tabs.getCurrent()).id, { active: true })) : mgr.bringToFront()); // Firefox cannot activate an extension page from outside
        await mgr.evaluate(() => [...document.querySelectorAll('dialog button')].find(b => b.textContent.trim() === 'Save video').click());
        const done = await until(async () => { const s = await dialog(); return /It opened and played to its end|Failed/.test(s) && s; }, 60000);
        if (!done || /Failed/.test(done)) { r.result = `not saved: ${done ? done.split('\n').find(l => /Failed|could|not/.test(l)) : 'timeout'}`; throw null; }
        await sleep(3000);
        const file = fs.readdirSync(DIR).filter(f => !/\.(crdownload|part|tmp)$/.test(f)).map(f => path.join(DIR, f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
        const bytes = new Uint8Array(fs.readFileSync(file));
        r.file = { name: path.basename(file), size: bytes.length, check: MediaMux.check(bytes.subarray(0, Math.min(bytes.length, 8 << 20)), bytes.length) };
        const v = await browser.newPage();
        await v.goto(`file:///${file.replace(/\\/g, '/')}`).catch(() => {});
        await sleep(3000);
        r.plays = await v.evaluate(async () => {
            const el = document.querySelector('video, audio');
            if (!el) return { error: 'no player for the file' };
            el.muted = true;
            if (el.readyState < 1) await new Promise(ok => { el.onloadedmetadata = ok; setTimeout(ok, 8000); });
            const out = { duration: el.duration, width: el.videoWidth, height: el.videoHeight };
            await new Promise(ok => { el.onseeked = ok; el.currentTime = Math.max(0, el.duration - 0.5); setTimeout(ok, 8000); });
            out.end = el.currentTime; out.error = el.error ? el.error.message || String(el.error.code) : null;
            return out;
        }).catch(e => ({ error: String(e.message || e) }));
        await v.close();
        r.result = r.file.check.ok && r.plays && !r.plays.error && r.plays.duration > 0 && r.plays.end > r.plays.duration - 1.5 ? 'saved, checked and plays to its end' : 'saved, but the independent check failed';
        await mgr.close();
    } catch (e) { if (e) r.error = String(e.message || e).slice(0, 200); }
    results.push(r);
    console.log(JSON.stringify(r));
    await page.close().catch(() => {});
}
fs.writeFileSync(path.join(HERE, `live_mse_${which}.json`), JSON.stringify(results, null, 1));
await browser.close();
process.exit();
