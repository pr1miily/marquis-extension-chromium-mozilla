// Test media for the Media Source capture tests (e2e_mse.mjs), recorded by Chrome's own MediaRecorder so no outside
// encoder is needed: a 320x180 picture with a frame counter and a 440 Hz tone, 6 seconds.
//   node make_mse_fixtures.mjs   ->  fixtures/mse/{av.mp4, v.mp4, a.mp4, av.webm}
// av.mp4: video and sound in one fragmented MP4; v.mp4 / a.mp4: the same, as separate video and sound streams (how
// DASH-style players feed them); av.webm: VP8 + Opus WebM.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import puppeteer from 'puppeteer-core';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'fixtures', 'mse');
fs.mkdirSync(OUT, { recursive: true });
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage();
await page.goto('about:blank');
const out = await page.evaluate(async () => {
    const c = Object.assign(document.createElement('canvas'), { width: 320, height: 180 });
    document.body.append(c);
    const g = c.getContext('2d');
    let n = 0;
    const draw = () => { g.fillStyle = `hsl(${(n * 4) % 360} 60% 40%)`; g.fillRect(0, 0, 320, 180); g.fillStyle = '#fff'; g.font = 'bold 64px sans-serif'; g.fillText(String(n), 20, 110); g.fillRect((n * 5) % 320, 150, 30, 20); n++; };
    draw();
    const timer = setInterval(draw, 1000 / 30);
    const ac = new AudioContext();
    const osc = ac.createOscillator(), dest = ac.createMediaStreamDestination();
    osc.frequency.value = 440; osc.connect(dest); osc.start();
    const video = c.captureStream(30).getVideoTracks()[0], audio = dest.stream.getAudioTracks()[0];
    const rec = (tracks, type) => new Promise((resolve) => {
        const r = new MediaRecorder(new MediaStream(tracks), { mimeType: type, videoBitsPerSecond: 400000, audioBitsPerSecond: 64000 }), parts = [];
        r.ondataavailable = (e) => e.data.size && parts.push(e.data);
        r.onstop = async () => { const b = new Blob(parts); const bytes = new Uint8Array(await b.arrayBuffer()); let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); resolve(btoa(s)); };
        r.start(1000);
        setTimeout(() => r.stop(), 6000);
    });
    const [av, v, a, webm] = await Promise.all([
        rec([video, audio], 'video/mp4;codecs=avc1.42E01E,mp4a.40.2'), rec([video.clone()], 'video/mp4;codecs=avc1.42E01E'),
        rec([audio.clone()], 'audio/mp4;codecs=mp4a.40.2'), rec([video.clone(), audio.clone()], 'video/webm;codecs=vp8,opus')]);
    clearInterval(timer);
    return { av, v, a, webm };
});
for (const [name, file] of [['av', 'av.mp4'], ['v', 'v.mp4'], ['a', 'a.mp4'], ['webm', 'av.webm']]) {
    const buf = Buffer.from(out[name], 'base64');
    fs.writeFileSync(path.join(OUT, file), buf);
    console.log(file, buf.length, 'bytes');
}
// plain.mp4: the same clip as one standard MP4 (sample tables, length stated), made by MediaMux from av.mp4
{
    const MediaMux = createRequire(import.meta.url)('../../scripts/media_mux.js');
    const c = MediaMux.collector('video/mp4', (b) => b);
    c.push(new Uint8Array(fs.readFileSync(path.join(OUT, 'av.mp4')))); c.flush();
    const r = MediaMux.build([c], {});
    const buf = Buffer.concat(r.parts.map(p => Buffer.from(p instanceof Uint8Array ? p : p[0].slice(p[1], p[2]))));
    fs.writeFileSync(path.join(OUT, 'plain.mp4'), buf);
    console.log('plain.mp4', buf.length, 'bytes');
}
await browser.close();
