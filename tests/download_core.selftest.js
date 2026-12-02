// Self-test for scripts/download_core.js (job model, URL rules, names, categories, capture rules, SHA-256):
//   node tests/download_core.selftest.js
const fs = require('fs'), path = require('path'), vm = require('vm'), crypto = require('crypto');
const ctx = vm.createContext({ URL, TextEncoder, console });
for (const f of ['url_list.js', 'download_core.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'scripts', f), 'utf8'), ctx);
vm.runInContext('this.D = DownloadCore;', ctx);
const D = ctx.D;
let failed = 0;
const check = (name, ok, got) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  got: ${JSON.stringify(got)}`}`); if (!ok) failed++; };

// URLs
check('https kept, fragment dropped', D.checkUrl('https://a.com/f.zip#x').url === 'https://a.com/f.zip');
check('bare host gets https', D.checkUrl('files.example.com/a.pdf').url === 'https://files.example.com/a.pdf', D.checkUrl('files.example.com/a.pdf'));
for (const bad of ['javascript:alert(1)', 'data:text/plain,hi', 'blob:https://a.com/1-2', 'file:///C:/x', 'ftp://a.com/f', 'chrome://settings', ''])
    check(`refused: ${bad || '(empty)'}`, !!D.checkUrl(bad).error, D.checkUrl(bad));
check('credentials in the address are refused', /password/.test(D.checkUrl('https://user:pw@a.com/f').error || ''), D.checkUrl('https://user:pw@a.com/f'));

// File names
const fn = (o) => D.filenameFrom(o);
check('name from path, percent-decoded', fn({ url: 'https://a.com/dir/My%20File%20(1).pdf?x=1' }) === 'My File (1).pdf', fn({ url: 'https://a.com/dir/My%20File%20(1).pdf?x=1' }));
check('Content-Disposition filename* wins', fn({ url: 'https://a.com/get?id=1', disposition: "attachment; filename=\"plain.txt\"; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf" }) === 'résumé.pdf');
check('Content-Disposition plain filename', fn({ url: 'https://a.com/get', disposition: 'attachment; filename="report 2026.xlsx"' }) === 'report 2026.xlsx');
check('reserved characters replaced', fn({ url: 'https://a.com/x', name: 'a<b>:c"d|e?.txt' }) === 'a_b_c_d_e_.txt', fn({ url: 'https://a.com/x', name: 'a<b>:c"d|e?.txt' }));
check('path traversal in a name cannot escape', !fn({ url: 'https://a.com/x', name: '../../evil.exe' }).includes('/'), fn({ url: 'https://a.com/x', name: '../../evil.exe' }));
check('Windows reserved name prefixed', fn({ url: 'https://a.com/x', name: 'CON.txt' }) === '_CON.txt', fn({ url: 'https://a.com/x', name: 'CON.txt' }));
check('extension from MIME when missing', fn({ url: 'https://a.com/download', mime: 'application/pdf' }) === 'download.pdf', fn({ url: 'https://a.com/download', mime: 'application/pdf' }));
check('host name when the path is empty', fn({ url: 'https://www.a.com/' }) === 'a.com', fn({ url: 'https://www.a.com/' }));
const long = fn({ url: 'https://a.com/x', name: 'x'.repeat(400) + '.tar.gz' });
check('long names capped, extension kept', long.length <= 150 && long.endsWith('.gz'), long.length);
check('subdir: no .., no drive, no root', D.safeSubdir('/../C:/Images/../a\\b') === 'Images/a/b', D.safeSubdir('/../C:/Images/../a\\b'));

// Categories
const cls = (filename, mime, url = 'https://a.com/' + filename) => D.classify({ filename, mime, url });
check('classify by extension', cls('setup.exe') === 'programs' && cls('x.7z') === 'archives' && cls('a.pdf') === 'documents' && cls('p.webp') === 'images' && cls('v.mkv') === 'videos' && cls('s.flac') === 'audio');
check('classify by MIME when no extension', cls('download', 'video/mp4') === 'videos' && cls('download', 'image/png') === 'images');
check('octet-stream without extension is Other', cls('download', 'application/octet-stream') === 'other');
const custom = [...D.DEFAULT_CATEGORIES, { id: 'work', name: 'Work', sites: ['corp.example'], exts: [], mimes: [] }, { id: 'books', name: 'Books', pattern: '*-ebook.*', exts: [], mimes: [] }];
check('custom category by site (subdomain too)', D.classify({ filename: 'a.pdf', url: 'https://files.corp.example/a.pdf' }, custom) === 'work');
check('custom category by name pattern', D.classify({ filename: 'novel-ebook.pdf', url: 'https://b.com/x' }, custom) === 'books');

// Duplicates and redaction
check('dedupe: fragment and utm ignored, host case ignored', D.dedupeKey('https://A.com/f.zip?utm_source=x&v=2#top') === D.dedupeKey('https://a.com/f.zip?v=2'));
check('dedupe: other query values differ', D.dedupeKey('https://a.com/f.zip?v=2') !== D.dedupeKey('https://a.com/f.zip?v=3'));
check('redact: signature and token removed, others kept', D.redactUrl('https://s3.x.com/f.zip?X-Amz-Signature=abc&token=t&v=2') === 'https://s3.x.com/f.zip?v=2', D.redactUrl('https://s3.x.com/f.zip?X-Amz-Signature=abc&token=t&v=2'));

// Job model
const { job } = D.createJob({ url: 'https://cdn.example.com/files/app.msi', source: 'context', referrer: 'https://example.com/download?session=s3cret&page=2', size: '1024' });
check('createJob: fields', job.v === 1 && job.status === 'queued' && job.category === 'programs' && job.filename === 'app.msi' && job.size === 1024 && job.site === 'example.com', job);
check('createJob: referrer has no secret', !/s3cret/.test(job.referrer), job.referrer);
check('createJob: bad URL refused', !!D.createJob({ url: 'javascript:1' }).error);
check('migrate: bad records become null', [null, 7, {}, { id: 'x' }, { id: 'x', url: 'ftp://a' }].every(r => D.migrate(r) === null));
const old = D.migrate({ id: 'old', url: 'https://a.com/f.zip', status: 'weird', size: 'NaN' });
check('migrate: fills defaults, unknown status -> failed', old.status === 'failed' && old.size === null && old.queueId === 'main' && old.resume.canResume === false, old);

// Interception rules
const S = { intercept: { enabled: true, exts: ['zip', 'pdf'], minSizeKB: 10, excludeSites: ['skip.example'], excludeUrls: ['*/private/*'] } };
const item = (o) => ({ url: 'https://a.com/f.zip', filename: 'C:\\D\\f.zip', totalBytes: 50000, ...o });
check('intercept: matching download', D.intercepts(item({}), S) === true);
check('intercept: off when disabled', D.intercepts(item({}), { intercept: { ...S.intercept, enabled: false } }) === false);
check('intercept: other extension skipped', D.intercepts(item({ url: 'https://a.com/f.exe', filename: 'f.exe' }), S) === false);
check('intercept: small file skipped', D.intercepts(item({ totalBytes: 100 }), S) === false);
check('intercept: excluded site (subdomain)', D.intercepts(item({ url: 'https://dl.skip.example/f.zip' }), S) === false);
check('intercept: excluded URL pattern', D.intercepts(item({ url: 'https://a.com/private/f.zip' }), S) === false);
check('intercept: private windows never', D.intercepts(item({ incognito: true }), S) === false);
check('intercept: blob downloads never', D.intercepts(item({ url: 'blob:https://a.com/x', filename: 'f.zip' }), S) === false);

// SHA-256
const hex = (chunks) => { const h = new D.Sha256(); chunks.forEach(c => h.update(c)); return h.hex(); };
check('sha256 empty', hex([]) === 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
check('sha256 abc', hex([Buffer.from('abc')]) === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
check('sha256 million a', hex([Buffer.alloc(1000000, 'a')]) === 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0');
let ok = true;
for (let i = 0; i < 40; i++) {
    const data = crypto.randomBytes(Math.floor(Math.random() * 5000));
    const parts = []; let p = 0;
    while (p < data.length) { const n = 1 + Math.floor(Math.random() * 200); parts.push(data.subarray(p, p + n)); p += n; }
    if (hex(parts) !== crypto.createHash('sha256').update(data).digest('hex')) ok = false;
}
check('sha256 matches Node for random data in random slices', ok);

const base = new Date(2026, 11, 2, 10, 0, 0).getTime(); // a Wednesday
check('nextAt: later today', D.nextAt('11:30', [3], base) === new Date(2026, 11, 2, 11, 30).getTime());
check('nextAt: past time rolls to the next allowed day', D.nextAt('09:00', [5], base) === new Date(2026, 11, 4, 9, 0).getTime());
check('nextAt: bad input', D.nextAt('25:00', [1], base) === null && D.nextAt('10:00', [], base) === null);
check('format helpers', D.fmtBytes(1536) === '1.5 KB' && D.fmtSpeed(0) === '' && D.fmtEta(65) === '1 min 5 s', [D.fmtBytes(1536), D.fmtEta(65)]);

console.log(failed ? `${failed} FAILED` : 'all passed');
process.exitCode = failed ? 1 : 0;
