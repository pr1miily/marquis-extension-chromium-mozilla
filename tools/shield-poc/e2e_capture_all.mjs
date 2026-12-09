// Automatic capture of ordinary browser downloads (My Downloads, 2026-12-08): every file type by default, one job per
// browser download, the fields a captured job keeps, and what stays out.   node e2e_capture_all.mjs chrome|brave|firefox
// (after `node tools/build.js`). The Downloads permission is installed as granted (tests cannot click the prompt);
// e2e_players covers the case without it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { start, sleep } from './harness.mjs';
import { fileRoute, stats } from './dl_fixtures.mjs';

const which = process.argv[2] || 'chrome';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(HERE, 'profiles', `capture-all-${which}`);
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });
const F = (name, q) => `/files/${name}?${new URLSearchParams(q)}`;
const LINKS = {
    pdf: [F('manual.pdf', { size: 40000, type: 'application/pdf' }), 'download'],
    zip: [F('archive.zip', { size: 50000, type: 'application/zip', disposition: 'attachment' })],
    exe: [F('setup.exe', { size: 60000, type: 'application/x-msdownload', disposition: 'attachment' })],
    msi: [F('tool.msi', { size: 30000, type: 'application/x-msi', disposition: 'attachment' })],
    mp4: [F('movie.mp4', { size: 80000, type: 'video/mp4' }), 'download'],
    jpg: [F('photo.jpg', { size: 3000, type: 'image/jpeg' }), 'download'],
    mp3: [F('song.mp3', { size: 9000, type: 'audio/mpeg' }), 'download'],
    cd: [F('getfile', { size: 2000, type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', disposition: 'attachment; filename="invoice-77.docx"' })],
    redirect: [F('start', { redirect: F('final-data.tar.gz', { size: 3000, type: 'application/gzip', disposition: 'attachment' }) })],
    weird: [F('data.qzx9', { size: 1500, disposition: 'attachment' })],
    unknown: [F('blob.dat', { size: 1500, type: 'application/x-totally-unknown', disposition: 'attachment' })],
    tiny: [F('tiny.txt', { size: 10, type: 'text/plain', disposition: 'attachment' })],
    a: [F('multi-a.bin', { size: 40000, rate: 20000, disposition: 'attachment' })],
    b: [F('multi-b.bin', { size: 40000, rate: 20000, disposition: 'attachment' })],
    c: [F('multi-c.bin', { size: 40000, rate: 20000, disposition: 'attachment' })],
    excluded: [F('private-plan.zip', { size: 2000, disposition: 'attachment' })],
};
const PAGE = `<!doctype html><meta charset="utf-8"><title>files</title><body style="font:14px sans-serif;margin:20px">
${Object.entries(LINKS).map(([id, [href, dl]]) => `<p><a id="${id}" href="${href}"${dl ? ' download' : ''}>${id}</a></p>`).join('')}
<button id="js">Export</button>
<script>document.getElementById('js').onclick = () => { const a = document.createElement('a'); a.href = '${F('export.csv', { size: 1200, type: 'text/csv' })}'; a.download = 'export.csv'; document.body.append(a); a.click(); a.remove(); };</script>`;
const route = (u, req, res) => {
    if (u.pathname === '/page.html') { res.setHeader('content-type', 'text/html'); res.end(PAGE); return; }
    return fileRoute(u, req, res);
};
const t = await start(which, route, { grant: ['downloads'], downloadDir: DIR });
const { check } = t;
const dl = (msg) => t.call((m) => chrome.runtime.sendMessage({ action: 'dl', ...m }), msg);
const jobs = async () => (await dl({ op: 'snapshot' })).jobs;
const find = async (re, ms = 10000) => { const end = Date.now() + ms; while (Date.now() < end) { const j = (await jobs()).filter(x => re.test(x.url) || re.test(x.filename)); if (j.length) return j; await sleep(250); } return []; };
const done = async (id, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const x = (await jobs()).find(y => y.id === id); if (x && ['completed', 'failed', 'canceled'].includes(x.status)) return x; await sleep(250); } return (await jobs()).find(y => y.id === id); };
const requests = (re) => stats.requests.filter(r => re.test(r.path) && r.method !== 'HEAD').length;
// Firefox's WebDriver BiDi forgets element references after a click that starts a download, so Firefox clicks in the page
const click = (page, id) => which === 'firefox' ? page.evaluate((i) => document.getElementById(i).click(), id) : page.click(`#${id}`);
const addLink = (page, id, href) => page.evaluate(([id, href]) => { const a = document.createElement('a'); a.href = href; a.id = id; a.textContent = id; document.body.append(a); }, [id, href]);

try {
    const snap = await dl({ op: 'snapshot' });
    const ic = snap.settings.intercept;
    check('Defaults: capture on, every file type, first-use note not answered yet', ic.enabled === true && !ic.exts.length && !ic.mimes.length && ic.asked === false && snap.settings.v === 2, ic);
    await dl({ op: 'setSettings', patch: { intercept: { excludeUrls: ['*private-plan*'] } } });
    const page = await t.browser.newPage();
    await page.goto('https://site.test:8766/page.html').catch(() => {});
    await sleep(800);

    const one = async (id, re, label, extra = () => true) => {
        await click(page, id);
        const list = await find(re);
        const j = list[0] && await done(list[0].id);
        // Completed, or held by the browser's own safety check (Edge's SmartScreen holds installers from an unknown
        // site until the person keeps them): the browser's decision, which Marquis must report as such.
        check(label, list.length === 1 && j && j.source === 'intercept' && (j.status === 'completed' || (j.status === 'active' && !!j.safetyHold)) && extra(j),
            j && { n: list.length, status: j.status, safetyHold: j.safetyHold, filename: j.filename, category: j.category, mime: j.mime, size: j.size, url: j.url, finalUrl: j.finalUrl });
        return j;
    };
    const pdf = await one('pdf', /manual\.pdf/, '1. PDF link (download attribute) captured and completed, category Documents', (j) => j.category === 'documents' && j.ext === 'pdf');
    check('Captured job keeps the browser id, size, bytes, type, site, start and finish time', pdf && Number.isInteger(pdf.browserId) && pdf.size === 40000 && pdf.received === 40000
        && pdf.mime === 'application/pdf' && pdf.site === 'site.test' && pdf.startedAt > 0 && pdf.completedAt >= pdf.startedAt, pdf);
    check('The file was fetched once: Marquis follows the browser download, it does not download it again', requests(/manual\.pdf/) === 1, requests(/manual\.pdf/));
    await one('zip', /archive\.zip/, '2. ZIP archive captured, category Archives', (j) => j.category === 'archives');
    await one('exe', /setup\.exe/, '3. EXE installer captured, category Programs', (j) => j.category === 'programs');
    await one('msi', /tool\.msi/, '3. MSI installer captured, category Programs', (j) => j.category === 'programs');
    await one('mp4', /movie\.mp4/, '4. MP4 video captured, category Videos', (j) => j.category === 'videos');
    await one('jpg', /photo\.jpg/, '5. Image captured, category Images', (j) => j.category === 'images');
    await one('mp3', /song\.mp3/, '5. Audio captured, category Audio', (j) => j.category === 'audio');
    await one('js', /export\.csv/, '6. Download started by a page script (a.click()) captured');
    await one('cd', /invoice-77\.docx|getfile/, '7. Content-Disposition attachment: the server\'s file name is kept', (j) => j.filename === 'invoice-77.docx' && j.category === 'documents');
    if (which === 'firefox') await one('redirect', /files\/start|final-data/, '8. Redirect: captured once under the final address (Firefox gives extensions only the final address)', (j) => /final-data\.tar\.gz/.test(j.url) && j.filename === 'final-data.tar.gz');
    else await one('redirect', /files\/start|final-data/, '8. Redirect: original and final addresses both kept', (j) => /\/files\/start\?/.test(j.url) && /final-data\.tar\.gz/.test(j.finalUrl || '') && j.filename === 'final-data.tar.gz');
    await one('weird', /data\.qzx9/, '9. Unfamiliar file ending captured (category Other)', (j) => j.category === 'other');
    await one('unknown', /blob\.dat/, '10. Unknown content type captured', (j) => j.mime === 'application/x-totally-unknown');
    await one('tiny', /tiny\.txt/, '12. A 10-byte file that finishes at once is captured as completed', (j) => j.size === 10 && j.received === 10);
    // a user's clicks are apart; in Firefox a second link click in the same instant replaces the first navigation
    await click(page, 'a'); await sleep(300); await click(page, 'b'); await sleep(300); await click(page, 'c');
    await find(/multi-[abc]\.bin/);
    await sleep(5000);
    const all3 = (await jobs()).filter(x => /multi-[abc]\.bin/.test(x.url));
    check('11. Three downloads at once: three jobs, each completed once', all3.length === 3 && all3.every(x => x.status === 'completed') && new Set(all3.map(x => x.browserId)).size === 3, all3.map(x => [x.filename, x.status]));

    // 15. Files the page makes in memory: blob: and data: downloads are listed, kept by the browser (nobody else can
    // read them), saved once, and Try again explains instead of fetching a page address.
    // a real click: Chrome blocks script-started downloads after the first one from a site (multiple downloads prompt)
    await page.evaluate(() => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['a,b\n1,2\n'.repeat(500)], { type: 'text/csv' }));
        a.download = 'report-blob.csv'; a.id = 'madeblob'; a.textContent = 'blob'; document.body.append(a); });
    await click(page, 'madeblob');
    const blobs = await find(/report-blob\.csv/);
    const bj = blobs[0] && await done(blobs[0].id);
    check('15. A file the page made in memory (blob:) is listed once, browser-managed, completed, its site the page', blobs.length === 1 && bj && bj.status === 'completed'
        && bj.stream && bj.stream.kind === 'page' && bj.backend === 'browser' && bj.site === 'site.test' && /^https:\/\/site\.test(:8766)?\//.test(bj.url) && !bj.finalUrl
        && bj.size === 4000 && fs.existsSync(path.join(DIR, 'report-blob.csv')) && fs.statSync(path.join(DIR, 'report-blob.csv')).size === 4000,
        bj && { n: blobs.length, status: bj.status, kind: bj.stream && bj.stream.kind, url: bj.url, finalUrl: bj.finalUrl, size: bj.size, site: bj.site });
    const again = bj && await dl({ op: 'control', id: bj.id, cmd: 'retry' });
    check('15. Try again on a page-made file says to save it from the page (no fetch of the page address)', again && !again.ok && /page made this file/.test(again.error || ''), again);
    await page.evaluate(() => { const a = document.createElement('a'); a.href = 'data:text/plain;base64,' + btoa('hello marquis\n'.repeat(50)); a.download = 'note-data.txt';
        a.id = 'madedata'; a.textContent = 'data'; document.body.append(a); });
    await click(page, 'madedata');
    const datas = await find(/note-data\.txt/, 6000);
    await sleep(1500);
    // Chrome, Brave and Firefox report no page (no referrer) for a data: download, so Marquis cannot say whose file it
    // is: the browser keeps it unlisted rather than Marquis guessing a site (download_core.selftest covers a reported page).
    const stored = JSON.stringify(await jobs());
    check('15. A data: file with no page reported is saved by the browser, not listed, and no data: address is stored', datas.length === 0
        && fs.existsSync(path.join(DIR, 'note-data.txt')) && !/"data:/.test(stored) && !/"blob:/.test(stored),
        { n: datas.length, saved: fs.existsSync(path.join(DIR, 'note-data.txt')), dataStored: /"data:/.test(stored), blobStored: /"blob:/.test(stored) });

    const own = await dl({ op: 'add', req: { url: `https://site.test:8766${F('marquis-own.zip', { size: 4000 })}` } });
    const ownDone = own.job && await done(own.job.id);
    await sleep(1000);
    const owns = (await jobs()).filter(x => /marquis-own\.zip/.test(x.url));
    check('13. A download Marquis starts itself is listed once, not captured again', ownDone && ownDone.status === 'completed' && owns.length === 1 && owns[0].source !== 'intercept', owns.map(x => [x.source, x.status]));

    await click(page, 'excluded');
    await sleep(2500);
    check('14. An address the user excluded is left to the browser', !(await find(/private-plan\.zip/, 1000)).length);
    await dl({ op: 'setSettings', patch: { intercept: { excludeUrls: [], excludeSites: ['site.test'] } } });
    await addLink(page, 'siteoff', '/files/site-off.zip?size=900&disposition=attachment');
    await click(page, 'siteoff');
    await sleep(2500);
    check('14. A website the user excluded is left to the browser', !(await find(/site-off\.zip/, 1000)).length);
    await dl({ op: 'setSettings', patch: { intercept: { excludeSites: [], exts: ['pdf'] } } });
    await addLink(page, 'onlypdf', '/files/filtered.pdf?size=900&type=application/pdf&disposition=attachment');
    await addLink(page, 'notzip', '/files/filtered.zip?size=900&disposition=attachment');
    await click(page, 'onlypdf'); await sleep(500); await click(page, 'notzip');
    await sleep(3000);
    check('14. With a file-type filter only the chosen types are captured', (await find(/filtered\.pdf/, 2000)).length === 1 && !(await find(/filtered\.zip/, 500)).length);
    await dl({ op: 'setSettings', patch: { intercept: { exts: [], enabled: false } } });
    await addLink(page, 'whenoff', '/files/when-off.zip?size=900&disposition=attachment');
    await click(page, 'whenoff');
    await sleep(2500);
    check('14. Capture switched off: nothing is added', !(await find(/when-off\.zip/, 1000)).length);
    await dl({ op: 'setSettings', patch: { intercept: { enabled: true, engine: true } } });
    await addLink(page, 'noengine', '/files/no-engine.zip?size=5000&disposition=attachment');
    await one('noengine', /no-engine\.zip/, 'Engine takeover on but the engine is not connected: the browser keeps the download, captured once', (j) => j.backend === 'browser' && j.takeover == null);
    await dl({ op: 'setSettings', patch: { intercept: { engine: false } } });

    const mgr = await t.open(`${t.base}/blocked.html`); // web-accessible: Firefox enters extension pages only from here
    await mgr.evaluate((u) => { location.href = u; }, `${t.base}/download_manager.html`);
    await sleep(2000);
    const rows = await mgr.evaluate(() => [...document.querySelectorAll('.mdl-name')].map(b => b.innerText.replace(/\s+/g, ' ')));
    check('17. Captured downloads are listed when My Downloads is opened again, marked as captured',
        ['manual.pdf', 'setup.exe', 'invoice-77.docx'].every(n => rows.some(r => r.includes(n) && /Captured from your browser/.test(r))), rows.slice(0, 6));
    const text = () => mgr.evaluate(() => document.getElementById('dmMain').innerText);
    check('First use: My Downloads says downloads from websites now appear here, with a way to turn it off', /Downloads from websites now appear here/.test(await text()) && /Turn this off/.test(await text()));
    await mgr.evaluate(() => [...document.querySelectorAll('#dmMain button')].find(b => b.textContent.trim() === 'OK').click());
    await sleep(1000);
    const after = (await dl({ op: 'snapshot' })).settings.intercept;
    check('First use: the answer is kept and the note does not come back', after.asked === true && after.enabled === true && !/Downloads from websites now appear here/.test(await text()), after);
} catch (e) {
    check('harness', false, String(e && e.stack || e));
}
await t.finish('capture_all');
