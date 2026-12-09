// Site Grabber 2.0 against a local site with styles, scripts, fonts and images: the five-step wizard and its
// templates, page assets found through stylesheets (@import, url(), fonts), file-type and file-count limits, the
// offline copy (a ZIP, extracted and checked: links rewritten, start page), project duplicate / export / import, and a
// scheduled run fired by the real alarm that finds a new file and hands it to the Download Manager.
// node e2e_v2_grabber.mjs chrome|brave|firefox   (after `node tools/build.js`)
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { start, sleep } from './harness.mjs';
import { fileRoute } from './dl_fixtures.mjs';

const which = process.argv[2] || 'chrome';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(HERE, 'profiles', `grabber2-${which}`);
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });
const page = (head, body) => `<!doctype html><html><head><meta charset="utf-8"><title>t</title>${head}</head><body>${body}</body></html>`;
const SITE = {
    '/robots.txt': 'User-agent: *\nDisallow: /private/\n',
    '/': page('<link rel="stylesheet" href="/css/site.css"><link rel="icon" href="/img/icon.png"><script src="/js/app.js"></script>',
        '<h1 style="background:url(/img/bg.jpg)">Home</h1><img src="/img/logo.png"><a href="/about.html">About</a> <a href="/files/report.pdf?size=500">Report</a> <a href="/private/x.html">x</a>'),
    '/about.html': page('<link rel="stylesheet" href="/css/site.css">', '<a href="/">Home</a> <a href="/about.html#team">Team</a> <img src="/img/logo.png"> <a href="https://elsewhere.test:8766/page.html">Out</a>'),
    '/css/site.css': '@import "base.css";\nbody { background: url(\'../img/bg2.png\'); }\n@font-face { font-family: f; src: url(/fonts/f.woff2) format("woff2"); }\n',
    '/css/base.css': 'h1 { background-image: url("/img/h1.png"); }\n',
    '/js/app.js': 'console.log("app");\n',
};
const BIN = { '/img/logo.png': 'image/png', '/img/bg.jpg': 'image/jpeg', '/img/bg2.png': 'image/png', '/img/h1.png': 'image/png', '/img/icon.png': 'image/png', '/fonts/f.woff2': 'font/woff2' };
let extra = '';
const t = await start(which, (u, req, res) => {
    if (u.hostname !== 'site.test') return fileRoute(u, req, res);
    if (u.pathname === '/' && extra) { res.setHeader('content-type', 'text/html'); res.end(SITE['/'].replace('</body>', `${extra}</body>`)); return; }
    if (SITE[u.pathname]) { res.setHeader('content-type', u.pathname.endsWith('.css') ? 'text/css' : u.pathname.endsWith('.js') ? 'application/javascript' : u.pathname.endsWith('.txt') ? 'text/plain' : 'text/html'); res.end(SITE[u.pathname]); return; }
    if (BIN[u.pathname]) { res.setHeader('content-type', BIN[u.pathname]); res.end(Buffer.from(`bytes of ${u.pathname}`)); return; }
    return fileRoute(u, req, res);
}, { grant: ['downloads'], downloadDir: DIR });
const { check } = t;
const errors = [];
const dl = (msg) => t.call((m) => chrome.runtime.sendMessage({ action: 'dl', ...m }), msg);
const until = async (fn, ms = 20000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(300); } return v; };
async function openGrabber(q = '') {
    const p = await t.browser.newPage();
    await p.setViewport({ width: 1300, height: 950 });
    await p.goto('http://hop.test:8765/').catch(() => {});
    p.on('pageerror', e => errors.push(String(e.message || e)));
    await p.evaluate((u) => { location.href = u; }, `${t.base}/blocked.html`); await sleep(1200);
    await p.evaluate((u) => { location.href = u; }, `${t.base}/site_grabber.html${q}`); await sleep(1500);
    return p;
}
const state = (p) => p.evaluate(() => document.getElementById('sgState').textContent);
const setField = (p, label, value) => p.evaluate((label, value) => { const el = document.querySelector(`[aria-label="${label}"]`); el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })); }, label, value);
const click = (p, label, scope = '#dmMain') => p.evaluate((label, scope) => { const b = [...document.querySelectorAll(`${scope} button, ${scope} a`)].find(x => x.textContent.trim() === label || x.getAttribute('aria-label') === label); if (b && !b.disabled) b.click(); return !!b && !b.disabled; }, label, scope);
const visibleStep = (p) => p.evaluate(() => { const i = [...document.querySelectorAll('.sg-sections > *')].findIndex(s => !s.hidden); return { i, current: document.querySelector('.sg-steps li.active')?.innerText.trim() }; });
const fileNames = (p) => p.evaluate(() => [...document.querySelectorAll('.mdl-table tbody tr')].map(r => r.querySelector('.mdl-sub').title));
const START = 'https://site.test:8766/';
const newCrawl = async (g) => { await g.evaluate(() => { location.hash = 'site-crawl'; }); await sleep(500); await click(g, 'Scan another website'); await sleep(400); };

try {
    let g = await openGrabber(`?url=${encodeURIComponent(START)}`);
    // Wizard
    const closed = await g.evaluate(() => !document.querySelector('#dmMain details').open);
    await g.evaluate(() => { document.querySelector('#dmMain details').open = true; }); await sleep(300);
    check('Advanced settings: closed at first, four steps, starting at Pages', closed && (await g.evaluate(() => [...document.querySelectorAll('.sg-steps li')].map(l => l.innerText.replace(/\s+/g, ' ').trim()))).join('|') === '1 Pages|2 Files|3 Limits|4 Summary' && (await visibleStep(g)).i === 0);
    await setField(g, 'What to find', 'mirror'); await sleep(500);
    const tpl = await g.evaluate(() => ({ depth: document.querySelector('[aria-label="Depth"]').value, assets: document.querySelector('[aria-label="Page design files (styles, scripts, fonts)"]').checked, mirror: document.querySelector('[aria-label="Offline copy"]').checked,
        images: document.querySelector('.sg-types input[value="images"]').checked, docs: document.querySelector('.sg-types input[value="documents"]').checked }));
    check('Template "Offline copy" fills in depth 2, page assets, offline copy, images only', tpl.depth === '2' && tpl.assets && tpl.mirror && tpl.images && !tpl.docs, tpl);
    await click(g, 'Next'); await sleep(300);
    check('Next shows step 2 (Files)', (await visibleStep(g)).i === 1 && /Files/.test((await visibleStep(g)).current));
    await click(g, 'Next'); await click(g, 'Next'); await sleep(300);
    const review = await g.evaluate(() => document.querySelector('.sg-sections > :not([hidden])').innerText);
    check('Summary lists the settings', /Offline copy\s+Yes/.test(review) && /Up to 2 away/.test(review) && /Images/.test(review) && /Page design files\s+Yes/.test(review), review);
    await click(g, 'Back'); await sleep(300);
    check('Back returns to step 3', (await visibleStep(g)).i === 2);
    await click(g, 'Scan website');
    check('Crawl finishes', await until(async () => /Finished/.test(await state(g))), await state(g));
    await g.evaluate(() => { location.hash = 'site-files'; }); await sleep(800);
    const all = await fileNames(g);
    const has = (re) => all.some(u => re.test(u));
    check('Page assets: stylesheet, @import, script, icon, font from CSS', has(/\/css\/site\.css$/) && has(/\/css\/base\.css$/) && has(/\/js\/app\.js$/) && has(/\/img\/icon\.png$/) && has(/\/fonts\/f\.woff2$/), all);
    check('Images from markup, style attributes and stylesheets', ['logo.png', 'bg.jpg', 'bg2.png', 'h1.png'].every(n => has(new RegExp(`/img/${n.replace('.', '\\.')}$`))), all);
    check('Type limit: documents not collected (images-only template)', !has(/report\.pdf/), all);
    // site.css, base.css, app.js, f.woff2 (the PNG icon is listed under Images)
    const tabs = await g.evaluate(() => [...document.querySelectorAll('.mdl-filters .btn-group button')].map(b => b.innerText.replace(/\s+/g, ' ')));
    check('Page assets have their own type tab', tabs.some(x => /^Page design files 4/.test(x)) && tabs.some(x => /^Images 5/.test(x)), tabs);

    // Offline copy: a ZIP that opens offline
    const before = new Set(fs.readdirSync(DIR));
    await click(g, 'Save offline copy (ZIP)');
    const zipName = await until(() => fs.readdirSync(DIR).find(f => /offline\.zip$/.test(f) && !before.has(f)), 30000);
    check('Offline copy saved as a ZIP', !!zipName, fs.readdirSync(DIR));
    if (zipName) {
        const out = path.join(DIR, 'mirror');
        fs.mkdirSync(out, { recursive: true });
        // The system's own unzip (Windows bsdtar, not Git's GNU tar): the archive must be a standard ZIP.
        execFileSync(process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'unzip', process.platform === 'win32' ? ['-xf', path.join(DIR, zipName), '-C', out] : ['-q', path.join(DIR, zipName), '-d', out]);
        const R = (p) => fs.readFileSync(path.join(out, p), 'utf8');
        const home = R('site.test_8766/index.html'), about = R('site.test_8766/about.html'), css = R('site.test_8766/css/site.css');
        check('Offline copy: start page redirects to the copied home page', /url=site\.test_8766\/index\.html/.test(R('index.html')));
        check('Offline copy: home page points at local copies (styles, script, images, other page)', /href="css\/site\.css"/.test(home) && /src="js\/app\.js"/.test(home) && /src="img\/logo\.png"/.test(home) && /href="about\.html"/.test(home) && /url\(img\/bg\.jpg\)/.test(home), home.slice(0, 600));
        check('Offline copy: links to what was not copied stay absolute; fragments kept', /href="https:\/\/site\.test:8766\/files\/report\.pdf\?size=500"/.test(home) && /href="about\.html#team"/.test(about) && /href="index\.html"/.test(about), about.slice(0, 500));
        check('Offline copy: stylesheets rewritten relative to their own folder', /url\('\.\.\/img\/bg2\.png'\)/.test(css) && /@import "base\.css"/.test(css) && /url\(\.\.\/fonts\/f\.woff2\)/.test(css), css);
        check('Offline copy: files present with their bytes', fs.readFileSync(path.join(out, 'site.test_8766/img/logo.png'), 'utf8') === 'bytes of /img/logo.png' && fs.existsSync(path.join(out, 'site.test_8766/fonts/f.woff2')));
        check('Offline copy: robots.txt kept (the disallowed page was never fetched)', !t.hits.some(h => h.endsWith('/private/x.html')));
    }

    // Types and file count limits
    await newCrawl(g);
    await setField(g, 'Website address', START); await setField(g, 'What to find', 'docs'); await sleep(400);
    await click(g, 'Scan website');
    await until(async () => /Finished/.test(await state(g)));
    await g.evaluate(() => { location.hash = 'site-files'; }); await sleep(800);
    const docs = await fileNames(g);
    check('Template "Documents in a section": only documents and archives listed', docs.length === 1 && /report\.pdf/.test(docs[0]), docs);
    await newCrawl(g);
    await setField(g, 'Website address', START); await setField(g, 'Most files', '2');
    await click(g, 'Scan website');
    await until(async () => /Finished|limit/.test(await state(g)));
    check('Most files: stops listing at the limit', /· 2 files/.test(await state(g)), await state(g));

    // Projects: duplicate, export, import, schedule
    await g.evaluate(() => { location.hash = 'site-projects'; }); await sleep(900);
    const projCount = async () => g.evaluate(() => document.querySelectorAll('#dmMain .shd-table tbody tr').length);
    const n0 = await projCount();
    await g.evaluate(() => document.querySelector('#dmMain .shd-table tbody tr button[aria-label^="Duplicate"]').click()); await sleep(800);
    check('Duplicate adds a copy of the project (settings, no results)', (await projCount()) === n0 + 1 && /\(copy\)/.test(await g.evaluate(() => document.getElementById('dmMain').innerText)));
    const beforeExp = new Set(fs.readdirSync(DIR));
    await g.evaluate(() => document.querySelector('#dmMain .shd-table tbody tr button[aria-label$="as a file"]').click());
    const exp = await until(() => fs.readdirSync(DIR).find(f => /^site-grabber-project-.*\.json$/.test(f) && !beforeExp.has(f)), 10000);
    const expJson = exp && JSON.parse(fs.readFileSync(path.join(DIR, exp), 'utf8'));
    check('Export writes the project as JSON (settings and results)', expJson && expJson.marquisSiteGrabber === 1 && expJson.config.start === START && Array.isArray(expJson.resources), exp);
    if (exp) {
        await g.evaluate((text) => { // (Firefox automation cannot pick files for extension pages)
            const i = document.querySelector('input[aria-label="Project file"]'), d = new DataTransfer();
            d.items.add(new File([text], 'project.json', { type: 'application/json' })); i.files = d.files; i.dispatchEvent(new Event('change'));
        }, fs.readFileSync(path.join(DIR, exp), 'utf8'));
        await until(async () => (await projCount()) === n0 + 2, 8000);
        check('Import adds the exported project', (await projCount()) === n0 + 2);
    }
    // A tampered project file: limits are restored, unusable addresses dropped, other files refused
    const importText = (text) => g.evaluate((text) => {
        const i = document.querySelector('input[aria-label="Project file"]'), d = new DataTransfer();
        d.items.add(new File([text], 'p.json', { type: 'application/json' })); i.files = d.files; i.dispatchEvent(new Event('change'));
    }, text);
    await importText(JSON.stringify({ marquisSiteGrabber: 1, name: '<img src=x>', config: { start: START, delayMs: 0, workers: 99, maxPages: 1e9, include: 'x', types: ['constructor'] }, pages: [{ url: 'javascript:1' }], resources: [{ url: 'javascript:alert(1)' }, { url: `${START}a.pdf`, from: 'x', type: '__proto__' }, { url: `${START}b.pdf` }] }));
    await sleep(900);
    const bad = await t.call(() => new Promise(r => { const q = indexedDB.open('marquis-downloads'); q.onsuccess = () => { const s = q.result.transaction('projects').objectStore('projects').getAll(); s.onsuccess = () => r(s.result.find(p => p.name === '<img src=x>')); }; }));
    check('Import: limits restored and unusable addresses dropped', bad && bad.config.delayMs >= 250 && bad.config.workers === 4 && bad.config.maxPages === 2000 && bad.config.types.length === 0 && bad.pages.length === 0 && bad.resources.length === 2 && bad.resources[0].type === 'other', bad && { config: bad.config, resources: bad.resources });
    await importText('{"config":{}}'); await sleep(700);
    check('Import: another file is refused with the reason', /not a project file saved by Marquis/.test(await g.evaluate(() => document.getElementById('dmMain').innerText)));

    // Schedule the documents crawl (the project with 1 file) daily, with new files downloaded
    const docsRow = `#dmMain .shd-table tbody tr:nth-child(${await g.evaluate(() => [...document.querySelectorAll('#dmMain .shd-table tbody tr')].findIndex(r => r.children[2].textContent === '1') + 1)})`;
    await g.evaluate((q) => { const s = document.querySelector(`${q} select`); s.value = 'daily'; s.dispatchEvent(new Event('change')); }, docsRow);
    await sleep(800);
    await g.evaluate((q) => { const tm = document.querySelector(`${q} input[type="time"]`); tm.value = '04:15'; tm.dispatchEvent(new Event('change')); }, docsRow); await sleep(600);
    await g.evaluate((q) => document.querySelector(`${q} input[aria-label^="Download new files of"]`).click(), docsRow); await sleep(800);
    const alarms = await t.call(async () => (await chrome.alarms.getAll()).filter(a => a.name.startsWith('sg_')).map(a => ({ name: a.name, at: a.scheduledTime })));
    const at = alarms[0] && new Date(alarms[0].at);
    check('Schedule: an alarm is set for the next 04:15', alarms.length === 1 && at.getHours() === 4 && at.getMinutes() === 15 && alarms[0].at > Date.now(), alarms);
    // The alarm fires: the grabber opens by itself, crawls again, and the new file goes to the Download Manager
    const sid = alarms[0] && alarms[0].name.slice(3);
    const rec = await t.call(async (id) => new Promise(r => { const q = indexedDB.open('marquis-downloads'); q.onsuccess = () => { const s = q.result.transaction('projects').objectStore('projects').get(id); s.onsuccess = () => r(s.result); }; }), sid);
    extra = '<a href="/files/new-report.pdf?size=700">New</a> <img src="/img/fresh.png">';
    BIN['/img/fresh.png'] = 'image/png';
    await t.call((name) => chrome.alarms.create(name, { when: Date.now() + 1500 }), alarms[0].name);
    const ran = await until(async () => (await dl({ op: 'snapshot' })).jobs.find(j => /new-report\.pdf/.test(j.url) && j.source === 'grabber'), 45000);
    const recAfter = await t.call(async (id) => new Promise(r => { const q = indexedDB.open('marquis-downloads'); q.onsuccess = () => { const s = q.result.transaction('projects').objectStore('projects').get(id); s.onsuccess = () => r(s.result); }; }), sid);
    check('Scheduled run: the page opens, crawls again and adds only the new file found', !!ran && (await dl({ op: 'snapshot' })).jobs.filter(j => j.source === 'grabber').length === 1 && recAfter.runs === (rec.runs || 0) + 1, { ran: ran && ran.url, runs: recAfter && recAfter.runs });
    const after = await t.call(async () => (await chrome.alarms.getAll()).map(a => ({ name: a.name, at: a.scheduledTime })));
    check('Scheduled run: the daily alarm is set again', after.some(a => a.name.startsWith('sg_') && a.at > Date.now() + 60000), { now: Date.now(), alarms: after });

    check('No script errors', errors.length === 0, errors);
} catch (e) {
    check('harness', false, String(e && e.stack || e));
}
await t.finish('grabber_v2');
process.exit();
