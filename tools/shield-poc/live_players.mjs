// Real YouTube: is the playing video recognised, does the control appear on it, and does it open the details without
// offering a download?  node live_players.mjs chrome|brave|firefox   (needs the network; nothing is downloaded)
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
const which = process.argv[2] || 'chrome', ff = which === 'firefox', UUID = '6f1d0c52-3a59-4e0b-9a51-2f0c5e7d9b11';
const EXE = { chrome: 'C:/Program Files/Google/Chrome/Application/chrome.exe', brave: 'C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe', firefox: 'C:/Program Files/Mozilla Firefox/firefox.exe' }[which];
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const profile = path.resolve('profiles/live-players-' + which); fs.rmSync(profile, { recursive: true, force: true });
const b = await puppeteer.launch(ff
    ? { browser: 'firefox', executablePath: EXE, headless: true, userDataDir: profile, env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' }, extraPrefsFirefox: { 'extensions.webextensions.uuids': JSON.stringify({ '@marquis-of-meowan': UUID }), 'media.autoplay.default': 0, 'media.autoplay.blocking_policy': 0 } }
    : { executablePath: EXE, headless: true, pipe: true, enableExtensions: true, userDataDir: profile, args: ['--no-first-run', '--autoplay-policy=no-user-gesture-required'] });
const id = await b.installExtension(path.resolve('../../dist', ff ? 'firefox' : 'chrome')), base = ff ? `moz-extension://${UUID}` : `chrome-extension://${id}`;
await sleep(4000);
let failed = 0;
const check = (name, ok, info) => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}  ${JSON.stringify(info ?? null).slice(0, 600)}`); };
const ext = await b.newPage();
if (ff) { await ext.goto('https://example.com/').catch(() => {}); await ext.evaluate((u) => { location.href = u; }, `${base}/blocked.html`); await sleep(2500); } else await ext.goto(`${base}/blocked.html`).catch(() => {});
const p = await b.newPage(); await p.setViewport({ width: 1280, height: 850 });
await p.goto('https://www.youtube.com/watch?v=kJQP7kiw5Fk', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
await sleep(12000);
const video = await p.evaluate(() => { const v = document.querySelector('#movie_player video'); if (!v) return null; const r = v.getBoundingClientRect(); return { blob: v.currentSrc.startsWith('blob:'), paused: v.paused, x: r.left, y: r.top, w: r.width, h: r.height }; });
check('YouTube plays a blob: video', video && video.blob && !video.paused, video);
if (video) {
    await p.mouse.move(video.x + 100, video.y + 200); await p.mouse.move(video.x + video.w / 2, video.y + video.h / 2); await sleep(900);
    const at = [video.x + video.w - 50, Math.max(video.y, 0) + 70];
    check('The control is on the player', await p.evaluate(([x, y]) => document.elementFromPoint(x, y)?.tagName === 'MARQUIS-DL', at), at);
    await p.screenshot({ path: path.resolve(`shots/live_youtube_${which}.png`) });
    await p.mouse.move(...at); await sleep(200); await p.mouse.click(...at); await sleep(6000);
    let text = '';
    for (const q of await b.pages()) text = await q.evaluate(() => (/download_manager/.test(location.href) ? document.getElementById('dmMain').innerText : '')).catch(() => '') || text;
    check('Videos & Audio: player detected, playback, size, length, download unavailable', /YouTube player detected/.test(text) && /Download unavailable/.test(text) && /\d+×\d+/.test(text) && !/No video/.test(text), text.slice(text.indexOf('Found on'), text.indexOf('Found on') + 420));
}
await b.close();
process.exit(failed ? 1 : 0);
