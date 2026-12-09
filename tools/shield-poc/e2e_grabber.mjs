// Download Manager Stage 5: Site Grabber against a local multi-page site.
// node e2e_grabber.mjs chrome|brave|firefox   (after `node tools/build.js`)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { start, sleep } from './harness.mjs';
import { fileRoute } from './dl_fixtures.mjs';

const which = process.argv[2] || 'chrome';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(HERE, 'profiles', `grabber-${which}`);
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });
const cookies = [];
const page = (body) => `<!doctype html><meta charset="utf-8"><title>t</title><body>${body}</body>`;
const SITE = {
    '/robots.txt': 'User-agent: *\nDisallow: /blocked/\n',
    '/': page(`<a href="/gallery.html">Gallery</a> <a href="/docs/">Docs</a> <a href="/files/manual.pdf?size=3000">Manual</a> <a href="/private.html">Private</a>
        <a href="/account">Account</a> <a href="/blocked/secret.html">Secret</a> <a href="https://other.test:8766/page.html">Elsewhere</a>
        <a href="https://sub.site.test:8766/sub.html">Sub</a> <img src="/files/logo.png?size=500&type=image/png">`),
    '/gallery.html': page(`<img src="/files/a.jpg?size=800" srcset="/files/a-small.jpg?size=100 300w, /files/a-big.jpg?size=2000 1200w">
        <img data-src="/files/lazy.webp?size=700"> <img src="/files/logo.png?size=500&type=image/png"> <a href="/deep1.html">deeper</a>
        <video src="/files/clip.mp4?size=9000"><track src="/files/subs.vtt?size=100"></video> <img src="https://cdn.test:8766/files/cdn.png?size=400">`),
    '/docs/': page(`<a href="/files/guide.docx?size=1200">Guide</a> <a href="/files/pack.zip?size=6000">Pack</a> <a href="/files/setup.exe?size=5000">Setup</a>`),
    '/deep1.html': page(`<a href="/deep2.html">deeper</a> <a href="/files/deep1.mp3?size=900">Song</a>`),
    '/deep2.html': page(`<a href="/files/deep2.flac?size=900">Deep song</a>`),
    '/blocked/secret.html': page('<a href="/files/secret.zip?size=100">Secret</a>'),
    '/login': page('Sign in'),
    '/many.html': page(Array.from({ length: 3000 }, (_, i) => `<a href="/files/img${i}.png?size=200">${i}</a>`).join(' ')),
    '/list.html': page(Array.from({ length: 12 }, (_, i) => `<a href="/p${i}.html">p${i}</a>`).join(' ')),
};
const t = await start(which, (u, req, res) => {
    // Only the test sites (*.test) are crawled: a browser's own requests to its vendor (Edge fetches
    // /bloomfilterfiles/... for its tracking prevention) also land here and are not crawl requests.
    if (req.headers.cookie && u.hostname.endsWith('.test')) cookies.push(u.pathname);
    // robots.txt answer classes (RFC 9309) on their own hosts: 404 = no rules, 500 / dropped = unreachable
    if (u.pathname === '/robots.txt' && u.hostname === 'r404.test') { res.statusCode = 404; res.end('none'); return; }
    if (u.pathname === '/robots.txt' && u.hostname === 'r500.test') { res.statusCode = 503; res.end('busy'); return; }
    if (u.pathname === '/robots.txt' && u.hostname === 'rdown.test') { req.socket.destroy(); return; }
    if (u.pathname === '/set-cookie') { res.setHeader('set-cookie', 'sid=secret; Path=/; SameSite=None; Secure'); res.end(page('cookie set')); return; }
    if (u.pathname === '/private.html') { res.statusCode = 403; res.end('no'); return; }
    if (u.pathname === '/account') { res.statusCode = 302; res.setHeader('location', '/login'); res.end(); return; }
    if (/^\/p\d+\.html$/.test(u.pathname)) { setTimeout(() => { res.setHeader('content-type', 'text/html'); res.end(page(`<a href="/files${u.pathname}.pdf?size=100">f</a>`)); }, 250); return; }
    const body = SITE[u.pathname] || (u.hostname.startsWith('sub.') && u.pathname === '/sub.html' ? page('<a href="/files/sub.pdf?size=100">s</a>') : null);
    if (body) { res.setHeader('content-type', u.pathname.endsWith('.txt') ? 'text/plain' : 'text/html'); res.end(body); return; }
    return fileRoute(u, req, res);
}, { grant: ['downloads'], downloadDir: DIR });
const { check } = t;
const errors = [];
const openGrabber = async (q = '') => {
    const p = await t.browser.newPage();
    await p.setViewport({ width: 1280, height: 900 });
    await p.goto('http://hop.test:8765/').catch(() => {});
    p.on('pageerror', e => errors.push(String(e.message || e)));
    p.on('console', m => { if (m.type() === 'error' && !/Failed to load resource|net::ERR|status of 403/.test(m.text())) errors.push(m.text()); });
    await p.evaluate((u) => { location.href = u; }, `${t.base}/blocked.html`); await sleep(1200);
    await p.evaluate((u) => { location.href = u; }, `${t.base}/site_grabber.html${q}`); await sleep(1500);
    return p;
};
const until = async (fn, ms = 20000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(300); } return v; };
const state = (p) => p.evaluate(() => document.getElementById('sgState').textContent);
const setField = (p, label, value) => p.evaluate((label, value) => { const el = document.querySelector(`[aria-label="${label}"]`); el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })); }, label, value);
const click = (p, label) => p.evaluate((label) => { const b = [...document.querySelectorAll('#dmMain button, #dmMain a')].find(x => x.textContent.trim() === label); if (b) b.click(); return !!b; }, label);
const hit = (pathname) => t.hits.filter(x => x.endsWith(pathname)).length;
const dl = (msg) => t.call((m) => chrome.runtime.sendMessage({ action: 'dl', ...m }), msg);

try {
    const c = await t.browser.newPage();
    await c.goto('https://site.test:8766/set-cookie').catch(() => {}); // the browser now has a cookie for the site
    await c.close();
    cookies.length = 0;

    let g = await openGrabber(`?url=${encodeURIComponent('https://site.test:8766/')}`);
    check('Start address comes from ?url=', (await g.evaluate(() => document.querySelector('[aria-label="Website address"]').value)) === 'https://site.test:8766/');
    await setField(g, 'Depth', '1');
    await click(g, 'Scan website');
    check('Crawl finishes', await until(async () => /Finished/.test(await state(g))), await state(g));
    const P = await g.evaluate(() => document.getElementById('sgLive')?.innerText || '');
    check('Depth 1: start page and its links read, deeper page not', hit('/gallery.html') === 1 && hit('/docs/') === 1 && hit('/deep1.html') === 0, { gallery: hit('/gallery.html'), deep1: hit('/deep1.html') });
    check('robots.txt respected: disallowed page never requested', hit('/blocked/secret.html') === 0 && /Not allowed\s*1/.test(P), P);
    check('Other host and subdomain pages not crawled (host scope)', hit('/page.html') === 0 && hit('/sub.html') === 0);
    check('Restricted: 403 page and sign-in redirect listed, requested once', hit('/private.html') === 1 && /Sign-in needed\s*2/.test(P), P);
    // /favicon.ico is the browser's own request for the cookie page's icon, not the crawler's.
    check('No cookies sent with any crawl request', cookies.filter(p => p !== '/favicon.ico').length === 0, cookies);

    await g.evaluate(() => { location.hash = 'site-files'; }); await sleep(800);
    const files = await g.evaluate(() => [...document.querySelectorAll('.mdl-table tbody tr')].map(r => r.querySelector('.mdl-sub').title));
    const has = (s) => files.some(f => f.includes(s));
    check('Files: linked, embedded, srcset (largest), lazy data-src, video, subtitles, other host', ['manual.pdf', 'logo.png', 'a.jpg', 'a-big.jpg', 'lazy.webp', 'clip.mp4', 'subs.vtt', 'cdn.png', 'guide.docx', 'pack.zip', 'setup.exe'].every(has) && !has('a-small.jpg'), files);
    check('Dedupe: the logo used on two pages is listed once', files.filter(f => f.includes('logo.png')).length === 1);
    const types = await g.evaluate(() => [...document.querySelectorAll('.mdl-filters .btn-group button')].map(b => b.innerText.replace(/\s+/g, ' ')));
    check('Grouped by type with counts', types.some(x => /^Images \d/.test(x)) && types.some(x => /^Documents \d/.test(x)) && types.some(x => /^Programs 1/.test(x)), types);
    await g.evaluate(() => [...document.querySelectorAll('.mdl-filters .btn-group button')].find(b => b.innerText.startsWith('Images')).click()); await sleep(400);
    const imgs = await g.evaluate(() => [...document.querySelectorAll('.mdl-table tbody .mdl-file')].map(x => x.textContent));
    check('Filter by type: images only', imgs.length >= 5 && imgs.every(x => /\.(png|jpg|webp)$/.test(x)), imgs);
    await setField(g, 'Host', 'cdn.test'); await sleep(400);
    check('Filter by host', (await g.evaluate(() => document.querySelectorAll('.mdl-table tbody tr').length)) === 1);
    await setField(g, 'Host', ''); await sleep(300);
    await g.evaluate(() => [...document.querySelectorAll('.mdl-filters .btn-group button')].find(b => b.innerText.startsWith('All')).click()); await sleep(300);
    await setField(g, 'Address pattern', '*/files/*.zip*'); await sleep(400);
    check('Filter by address pattern', (await g.evaluate(() => [...document.querySelectorAll('.mdl-table tbody .mdl-file')].map(x => x.textContent))).join() === 'pack.zip');
    await setField(g, 'Address pattern', ''); await sleep(300);
    await click(g, 'Check sizes');
    await until(async () => !(await g.evaluate(() => [...document.querySelectorAll('#dmMain button')].some(b => b.textContent.trim() === 'Stop checking'))), 30000);
    await setField(g, 'Smallest size in KB', '4'); await sleep(500);
    const big = await g.evaluate(() => [...document.querySelectorAll('.mdl-table tbody .mdl-file')].map(x => x.textContent));
    check('Check sizes, then filter by size (>= 4 KB)', big.length >= 3 && big.includes('clip.mp4') && big.includes('pack.zip') && !big.includes('logo.png'), big);
    await setField(g, 'Smallest size in KB', ''); await sleep(300);

    // Choose two files and download with the site's folder structure.
    await g.evaluate(() => ['manual.pdf', 'guide.docx'].forEach(name => { const tr = [...document.querySelectorAll('.mdl-table tbody tr')].find(r => r.querySelector('.mdl-file').textContent === name); tr.querySelector('input').click(); }));
    await g.evaluate(() => [...document.querySelectorAll('#dmMain button')].find(b => /^Download 2 chosen/.test(b.textContent.trim())).click());
    check('Download chosen: saved under Site Grabber/<host>/<site folders>', await until(() => fs.existsSync(path.join(DIR, 'Site Grabber', 'site.test', 'files', 'manual.pdf')) && fs.existsSync(path.join(DIR, 'Site Grabber', 'site.test', 'files', 'guide.docx'))));
    const jobs = (await dl({ op: 'snapshot' })).jobs.filter(j => j.source === 'grabber');
    check('Grabber downloads go through the Download Manager (source Site Grabber)', jobs.length === 2, jobs.map(j => j.filename));

    // Project saved and reopened.
    await g.evaluate(() => { location.hash = 'site-projects'; }); await sleep(800);
    await click(g, 'Save this project'); await sleep(800);
    await g.close();
    g = await openGrabber('#projects');
    check('Saved project listed after reopening the page', /site\.test/.test(await g.evaluate(() => document.getElementById('dmMain').innerText)));
    await click(g, 'Open'); await sleep(1200);
    check('Opened project shows its files', (await g.evaluate(() => document.querySelectorAll('.mdl-table tbody tr').length)) >= 10);

    // Subdomains + deeper crawl, page cap, pause/resume, large result set.
    await g.evaluate(() => { location.hash = 'site-crawl'; }); await sleep(600);
    await click(g, 'Scan another website'); await sleep(500);
    await setField(g, 'Website address', 'https://site.test:8766/'); await setField(g, 'Depth', '3'); await setField(g, 'Scope', 'subdomains');
    await click(g, 'Scan website');
    await until(async () => /Finished/.test(await state(g)));
    check('Depth 3 reaches deeper pages; subdomain pages included', hit('/deep2.html') === 1 && hit('/sub.html') === 1, { deep2: hit('/deep2.html'), sub: hit('/sub.html') });
    await click(g, 'Scan another website'); await sleep(500);
    await setField(g, 'Website address', 'https://site.test:8766/list.html'); await setField(g, 'Depth', '1'); await setField(g, 'Most pages', '5');
    await click(g, 'Scan website');
    check('Page cap: stops at 5 pages read', await until(async () => /Page limit reached/.test(await state(g))) && /5 pages/.test(await state(g)), await state(g));
    await click(g, 'Scan another website'); await sleep(500);
    await setField(g, 'Website address', 'https://site.test:8766/list.html'); await setField(g, 'Depth', '1'); await setField(g, 'Most pages', '50');
    await click(g, 'Scan website'); await sleep(1500);
    await click(g, 'Pause');
    const pausedAt = await until(async () => /Paused/.test(await state(g)) && await state(g));
    const readAtPause = Number((pausedAt.match(/(\d+) pages/) || [])[1]);
    await sleep(1500);
    check('Pause: nothing more is read while paused', /Paused/.test(await state(g)) && Number(((await state(g)).match(/(\d+) pages/) || [])[1]) === readAtPause && readAtPause < 13, await state(g));
    await click(g, 'Resume');
    check('Resume: the crawl finishes all 13 pages', await until(async () => /Finished · 13 pages/.test(await state(g)), 30000), await state(g));
    await click(g, 'Scan another website'); await sleep(500);
    await setField(g, 'Website address', 'https://site.test:8766/many.html'); await setField(g, 'Depth', '0');
    const t0 = Date.now();
    await click(g, 'Scan website');
    await until(async () => /Finished/.test(await state(g)));
    await g.evaluate(() => { location.hash = 'site-files'; }); await sleep(1000);
    const many = await g.evaluate(() => ({ rows: document.querySelectorAll('.mdl-table tbody tr').length, text: document.getElementById('dmMain').innerText.match(/(\d[\d,]*) shown of (\d[\d,]*)/)?.[0] }));
    check('Large result set: 3000 files found, 300 rows drawn at a time', many.rows === 300 && /3,?000 shown of 3,?000/.test(many.text || ''), { ...many, ms: Date.now() - t0 });
    // robots.txt classes: 4xx allows crawling, 5xx and network failure allow nothing.
    for (const [host, allowed] of [['r404.test', true], ['r500.test', false], ['rdown.test', false]]) {
        await g.evaluate(() => { location.hash = 'site-crawl'; }); await sleep(500);
        await click(g, 'Scan another website'); await sleep(400);
        await setField(g, 'Website address', `https://${host}:8766/`); await setField(g, 'Depth', '1');
        await click(g, 'Scan website');
        await until(async () => /Finished|Page limit/.test(await state(g)), 30000);
        const pages = t.hits.filter(h => h.startsWith(host) && h !== `${host}/robots.txt`).length;
        const note = await g.evaluate(() => document.getElementById('dmMain').innerText);
        check(`robots.txt ${host.slice(1, 4) === '404' ? '404' : host === 'r500.test' ? '503' : 'network failure'}: ${allowed ? 'crawl allowed' : 'nothing crawled'}`,
            allowed ? pages >= 3 : pages === 0 && /could not be read/.test(note), { pages, state: await state(g) });
    }
    check('No script errors', errors.length === 0, errors);
} catch (e) {
    check('harness', false, String(e && e.stack || e));
}
await t.finish('grabber');
