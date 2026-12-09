// Native engine + FFmpeg: a stream with separate video and audio becomes one playable file, without re-encoding.
// Real media: Chrome records a canvas and a tone, the engine downloads both as one-item tracks and joins them, and Chrome
// plays the result (picture size and decoded audio are checked). Also the refusals and the fallback to two files.
// node e2e_join.mjs   needs the built engine and an FFmpeg with WebM support: FFMPEG=<path>, or Playwright's own copy.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { browserPath } from './harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DLL = path.resolve(HERE, '../../dist/native/engine/MarquisDownloadEngine.dll');
const WORK = path.join(HERE, 'profiles', 'join');
fs.rmSync(WORK, { recursive: true, force: true });
fs.mkdirSync(path.join(WORK, 'tool'), { recursive: true });
const pw = path.join(os.homedir(), 'AppData/Local/ms-playwright');
const found = process.env.FFMPEG || (fs.existsSync(pw) ? fs.readdirSync(pw).filter(d => d.startsWith('ffmpeg-')).map(d => path.join(pw, d, 'ffmpeg-win64.exe')).find(f => fs.existsSync(f)) : '');
if (!found) { console.log('SKIPPED: no FFmpeg on this computer'); process.exit(); }
const FFMPEG = path.join(WORK, 'tool', 'ffmpeg.exe'); // the engine accepts only a program with this name, outside its download folder
fs.copyFileSync(found, FFMPEG);

let failed = 0, total = 0;
const check = (name, ok, info) => { total++; if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`, info === undefined ? '' : JSON.stringify(info)); };
const files = { '/page.html': Buffer.from('<!doctype html><title>media</title>') }, U = 'http://127.0.0.1:8795';
const server = http.createServer((req, res) => { const b = files[req.url.split('?')[0]]; if (!b) { res.statusCode = 404; return res.end(); } res.setHeader('content-length', b.length); if (req.url.endsWith('.webm')) res.setHeader('content-type', 'video/webm'); res.end(b); }).listen(8795);
const browser = await puppeteer.launch({ executablePath: browserPath('chrome'), headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
try {
    const page = await browser.newPage();
    await page.goto(`${U}/page.html`);
    const record = (kind) => page.evaluate(async (kind) => {
        let stream, draw = () => {};
        if (kind === 'video') {
            const c = Object.assign(document.createElement('canvas'), { width: 320, height: 180 }), g = c.getContext('2d', { alpha: false });
            document.body.append(c); // headless Chrome captures frames only from a canvas in the page
            stream = c.captureStream(0);
            let i = 0;
            draw = () => { g.fillStyle = `hsl(${i++ * 7} 80% 50%)`; g.fillRect(0, 0, 320, 180); stream.getVideoTracks()[0].requestFrame(); };
        } else { const a = new AudioContext(), o = a.createOscillator(), d = a.createMediaStreamDestination(); o.connect(d); o.start(); stream = d.stream; }
        const r = new MediaRecorder(stream, { mimeType: kind === 'video' ? 'video/webm;codecs=vp8' : 'audio/webm;codecs=opus' }), parts = [];
        r.ondataavailable = (e) => parts.push(e.data);
        const end = new Promise(res => { r.onstop = res; });
        r.start();
        for (let k = 0; k < 50; k++) { draw(); await new Promise(res => setTimeout(res, 40)); } // frames drawn before the recorder runs are lost
        r.stop(); await end;
        const b = new Uint8Array(await new Blob(parts).arrayBuffer());
        let s = ''; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode(...b.subarray(i, i + 32768));
        return btoa(s);
    }, kind);
    files['/v.webm'] = Buffer.from(await record('video'), 'base64');
    files['/a.webm'] = Buffer.from(await record('audio'), 'base64');
    check('Recorded real video and audio', files['/v.webm'].length > 500 && files['/a.webm'].length > 1000, [files['/v.webm'].length, files['/a.webm'].length]);
    const run = (name, video, ffmpeg = FFMPEG) => new Promise((resolve) => {
        const list = path.join(WORK, `${name}.json`), dir = path.join(WORK, name);
        fs.writeFileSync(list, JSON.stringify([[`${U}/${video}`], [`${U}/a.webm`]]));
        execFile('dotnet', [DLL, 'get', `${U}/x.mpd`, '--dir', dir, '--id', name, '--name', 'Show.mp4', '--tracks', list, '--container', 'mp4', '--settings', JSON.stringify({ ffmpegPath: ffmpeg })], { encoding: 'utf8' },
            (e, out) => { let r; try { r = JSON.parse(out.trim().split('\n').pop()); } catch { r = { status: 'crash', error: String(e) }; } resolve({ ...r, files: fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [] }); });
    });
    const r = await run('ok', 'v.webm');
    check('Engine joins video and audio into one .webm (streams copied)', r.status === 'completed' && r.files.join() === 'Show.webm' && /joined with FFmpeg/.test(r.notes), { status: r.status, files: r.files, notes: r.notes, error: r.error });
    if (r.status === 'completed' && r.files.length === 1) {
        files['/joined.webm'] = fs.readFileSync(r.path);
        const play = await page.evaluate(async () => {
            const v = document.createElement('video'); v.src = '/joined.webm'; document.body.append(v);
            await v.play(); await new Promise(res => setTimeout(res, 1200));
            return { w: v.videoWidth, h: v.videoHeight, audio: v.webkitAudioDecodedByteCount, video: v.webkitVideoDecodedByteCount };
        }).catch(e => ({ error: String(e) }));
        check('The joined file plays: picture and sound', play.w === 320 && play.h === 180 && play.audio > 0 && play.video > 0, play);
    }
    files['/bad.webm'] = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(5000, 7)]);
    const b = await run('bad', 'bad.webm');
    check('When joining fails, both files are kept and the reason is given', b.status === 'completed' && b.files.join() === 'Show.audio.webm,Show.video.webm' && /could not join/.test(b.notes), { files: b.files, notes: b.notes, error: b.error });
    files['/evil.ts'] = Buffer.from('#EXTM3U\n#EXTINF:1,\nfile:///C:/Windows/win.ini\n#EXT-X-ENDLIST\n');
    const x = await run('evil', 'evil.ts');
    check('A playlist posing as a segment is saved as it is, never given to FFmpeg', x.status === 'completed' && x.files.length === 2 && /not one Marquis knows/.test(x.notes), { files: x.files, notes: x.notes });
    const inside = path.join(WORK, 'inside', 'ffmpeg.exe');
    fs.mkdirSync(path.dirname(inside)); fs.copyFileSync(found, inside);
    const d = await run('inside', 'v.webm', inside);
    check('A program in the download folder is never used as FFmpeg', d.status === 'completed' && /set an FFmpeg path/.test(d.notes), { notes: d.notes });
} catch (e) { check('harness', false, String(e && e.stack || e)); }
await browser.close();
server.close();
console.log(`chrome: ${total - failed}/${total} passed`);
process.exit(failed ? 1 : 0);
