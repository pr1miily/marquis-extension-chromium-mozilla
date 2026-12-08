// Self-test for scripts/download_core.js (job model, URL rules, names, categories, capture rules, SHA-256):
//   node tests/download_core.selftest.js
const fs = require('fs'), path = require('path'), vm = require('vm'), crypto = require('crypto');
const ctx = vm.createContext({ URL, TextEncoder, TextDecoder, console });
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
const oldDone = D.migrate({ id: 'o1', url: 'https://s3.x.com/f.zip?X-Amz-Signature=abc&v=1', finalUrl: 'https://cdn.x.com/f.zip?token=t1', referrer: 'https://x.com/p?session=s', status: 'completed' });
check('migrate: finished records from older versions lose signatures and tokens', !/abc|t1|session=s/.test(JSON.stringify(oldDone)) && /v=1/.test(oldDone.url), oldDone);
const oldFailed = D.migrate({ id: 'o2', url: 'https://s3.x.com/f.zip?X-Amz-Signature=abc', status: 'failed' });
check('migrate: a failed record keeps its address for a retry', /abc/.test(oldFailed.url));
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
// Files a page made in memory (blob:, data:) are listed as browser-managed; their site is the page that made them.
check('intercept: a blob: file a web page made is listed', D.intercepts(item({ url: 'blob:https://a.com/1-2', filename: 'f.zip' }), S) === true
    && D.pageMade(item({ url: 'blob:https://a.com/1-2' })) && D.pageOf(item({ url: 'blob:https://a.com/1-2', referrer: '' })) === 'https://a.com/');
check('intercept: blob: page is the referrer when it is the same site', D.pageOf(item({ url: 'blob:https://a.com/1-2', referrer: 'https://a.com/report?id=4' })) === 'https://a.com/report?id=4'
    && D.pageOf(item({ url: 'blob:https://a.com/1-2', referrer: 'https://other.com/' })) === 'https://a.com/');
check('intercept: a data: file with a web page as referrer is listed', D.intercepts(item({ url: 'data:application/zip;base64,UEsFBg==', filename: 'f.zip', referrer: 'https://a.com/tool' }), S) === true
    && D.pageOf(item({ url: 'data:text/plain,hi', referrer: 'https://a.com/tool' })) === 'https://a.com/tool');
check('intercept: a data: file with no known page is not listed', D.intercepts(item({ url: 'data:application/zip;base64,UEsFBg==', filename: 'f.zip', referrer: '' }), S) === false);
check("intercept: files an extension page made (including Marquis's own saves) never", D.intercepts(item({ url: 'blob:chrome-extension://abc/1-2', filename: 'f.zip' }), S) === false
    && D.intercepts(item({ url: 'blob:moz-extension://abc/1-2', filename: 'f.zip' }), S) === false
    && D.intercepts(item({ url: 'blob:https://a.com/1-2', filename: 'f.zip', byExtensionId: 'abc' }), S) === false);
check('intercept: page-made files follow the same rules (site exclusion, file types, private windows)', D.intercepts(item({ url: 'blob:https://dl.skip.example/1', filename: 'f.zip' }), S) === false
    && D.intercepts(item({ url: 'blob:https://a.com/1', filename: 'f.exe' }), S) === false && D.intercepts(item({ url: 'blob:https://a.com/1', filename: 'f.zip', incognito: true }), S) === false);
check('migrate: a page-made file keeps its kind', D.migrate({ id: 'p', url: 'https://a.com/', stream: { kind: 'page' } }).stream.kind === 'page');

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
// 2.0: capture rules by MIME and maximum size, key chords, dated schedules
const S2 = { intercept: { enabled: true, exts: ['zip'], mimes: ['video/'], minSizeKB: 0, maxSizeKB: 100, excludeSites: [], excludeUrls: [] } };
check('intercept: MIME rule matches a file with another extension', D.intercepts({ url: 'https://a.com/watch', filename: 'clip', mime: 'video/mp4', totalBytes: 5000 }, S2) === true);
check('intercept: maximum size', D.intercepts({ url: 'https://a.com/f.zip', filename: 'f.zip', totalBytes: 200 * 1024 }, S2) === false);
// v2 (2026-12-08): no file-type lists = every file type; the defaults capture; private windows never
const ALL = { intercept: D.DEFAULT_SETTINGS.intercept };
check('intercept v2: on by default, every file type', ALL.intercept.enabled === true && ['a.qzx9', 'b.exe', 'c', 'd.tar.gz', 'e.msi', 'f.jpg', 'g.mp3'].every(f => D.intercepts({ url: `https://a.com/dl/${f}`, filename: f, totalBytes: 1 }, ALL)));
check('intercept v2: unknown content type and no ending in the address', D.intercepts({ url: 'https://a.com/getfile?id=7', filename: 'invoice.docx', mime: 'application/x-totally-unknown', totalBytes: 0 }, ALL));
check('intercept v2: private-window downloads never, even with capture on', D.intercepts({ url: 'https://a.com/f.zip', filename: 'f.zip', incognito: true }, ALL) === false);
const v1 = D.migrateSettings({ intercept: { enabled: false, exts: ['exe', 'msi', 'zip', 'rar', '7z', 'iso', 'dmg', 'pdf', 'mp4', 'mkv', 'mp3'], excludeSites: ['x.com'] }, floating: true });
check('migrateSettings: v1 "off" kept, old default endings become every type, offer shown once', v1.v === 2 && v1.intercept.enabled === false && !v1.intercept.exts.length
    && v1.intercept.asked === false && v1.intercept.excludeSites[0] === 'x.com' && v1.floating === true, v1);
const v1on = D.migrateSettings({ intercept: { enabled: true, exts: ['pdf'] } });
check('migrateSettings: v1 "on" with the user\'s own endings kept as they were, not asked again', v1on.intercept.enabled === true && v1on.intercept.exts.join() === 'pdf' && v1on.intercept.asked === true, v1on);
const v2off = { v: 2, intercept: { enabled: false, asked: true, exts: [] } };
check('migrateSettings: a v2 user who turned capture off stays off', D.migrateSettings(v2off).intercept.enabled === false && D.migrateSettings(v2off) !== v2off);
check('migrateSettings: nothing saved (new user) adds nothing, so the defaults apply', JSON.stringify(D.migrateSettings(undefined)) === '{}');
check('keyMatch: exact modifier set', D.keyMatch('shift+alt', { shiftKey: true, altKey: true }) && !D.keyMatch('shift+alt', { shiftKey: true, altKey: true, ctrlKey: true }) && !D.keyMatch('', { altKey: true }));
check('nextStart: once on a date, never in the past', D.nextStart({ enabled: true, mode: 'once', date: '2026-12-05', start: '08:15' }, base) === new Date(2026, 11, 5, 8, 15).getTime()
    && D.nextStart({ enabled: true, mode: 'once', date: '2026-12-01', start: '08:15' }, base) === null);

// HLS
const master = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="en",DEFAULT=YES,URI="audio/en.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,AUDIO="aud"\nlow/index.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2",AUDIO="aud"\nhigh/index.m3u8\n';
const hm = D.parseHls(master, 'https://cdn.x/v/master.m3u8');
check('HLS master: variants sorted best first, audio rendition, absolute URLs', hm.type === 'master' && hm.variants[0].resolution === '1280x720' && hm.variants[0].url === 'https://cdn.x/v/high/index.m3u8'
    && hm.audios[0].url === 'https://cdn.x/v/audio/en.m3u8' && hm.audios[0].default, hm);
const media = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:6,\nseg0.m4s\n#EXTINF:5.5,\nseg1.m4s\n#EXT-X-ENDLIST\n';
const hmed = D.parseHls(media, 'https://cdn.x/v/high/index.m3u8');
check('HLS media: segments, init map, end list, duration', hmed.type === 'media' && hmed.segments.length === 2 && hmed.map === 'https://cdn.x/v/high/init.mp4' && hmed.endlist && hmed.duration === 11.5 && !hmed.encrypted, hmed);
check('HLS: AES key marks the stream encrypted; METHOD=NONE does not', D.parseHls('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="k"\n#EXTINF:6,\na.ts\n', 'https://x/').encrypted && !D.parseHls('#EXTM3U\n#EXT-X-KEY:METHOD=NONE\n#EXTINF:6,\na.ts\n', 'https://x/').encrypted);
// DASH
const mpd = `<?xml version="1.0"?><MPD type="static" mediaPresentationDuration="PT0H0M12.0S"><Period>
<AdaptationSet mimeType="video/mp4"><SegmentTemplate initialization="$RepresentationID$/init.mp4" media="$RepresentationID$/seg-$Number%03d$.m4s" startNumber="1" duration="4" timescale="1"/>
<Representation id="v720" bandwidth="2000000" width="1280" height="720"/><Representation id="v360" bandwidth="600000" width="640" height="360"/></AdaptationSet>
<AdaptationSet mimeType="audio/mp4" lang="en"><Representation id="a1" bandwidth="128000"><SegmentTemplate initialization="a/init.mp4" media="a/$Time$.m4s"><SegmentTimeline><S t="0" d="4" r="2"/></SegmentTimeline></SegmentTemplate></Representation></AdaptationSet>
</Period></MPD>`;
const dm = D.parseMpd(mpd, 'https://cdn.x/d/show.mpd');
check('DASH: template with $Number%03d$ (3 segments + init), best video first', dm.video[0].id === 'v720' && dm.video[0].urls.length === 4 && dm.video[0].urls[3] === 'https://cdn.x/d/v720/seg-003.m4s' && dm.video[0].urls[0] === 'https://cdn.x/d/v720/init.mp4', dm.video[0]);
check('DASH: SegmentTimeline $Time$ with repeats', dm.audio[0].urls.join() === ['init.mp4', '0.m4s', '4.m4s', '8.m4s'].map(x => 'https://cdn.x/d/a/' + x).join(), dm.audio[0].urls);
const ent = D.parseMpd('<MPD type="static" mediaPresentationDuration="PT4S"><BaseURL>https://cdn.x/a&amp;b/</BaseURL><Period><AdaptationSet mimeType="video/mp4"><Representation id="v" bandwidth="1"><SegmentList><Initialization sourceURL="i.mp4?k=1&amp;t=2"/><SegmentURL media="s1.m4s?k=1&amp;t=2"/></SegmentList></Representation></AdaptationSet><AdaptationSet mimeType="audio/mp4"><SegmentTemplate initialization="a.mp4?x=1&amp;y=2" media="a$Number$.m4s?x=1&amp;y=2" duration="4"/><Representation id="a" bandwidth="1"/></AdaptationSet></Period></MPD>', 'https://cdn.x/m.mpd');
check('DASH: XML entities decoded in addresses (&amp; in queries and BaseURL)', ent.video[0].urls.join() === 'https://cdn.x/a&b/i.mp4?k=1&t=2,https://cdn.x/a&b/s1.m4s?k=1&t=2' && ent.audio[0].urls[1] === 'https://cdn.x/a&b/a1.m4s?x=1&y=2', [ent.video[0] && ent.video[0].urls, ent.audio[0] && ent.audio[0].urls]);
const br = D.parseHls('#EXTM3U\n#EXT-X-MAP:URI="v.mp4",BYTERANGE="100@0"\n#EXTINF:4,\n#EXT-X-BYTERANGE:500@100\nv.mp4\n#EXTINF:4,\n#EXT-X-BYTERANGE:700\nv.mp4\n#EXT-X-ENDLIST', 'https://x/a/');
check('HLS byte ranges: init, given start, and a start that follows the previous part', br.map === '0-99 https://x/a/v.mp4' && br.segments.join() === '100-599 https://x/a/v.mp4,600-1299 https://x/a/v.mp4' && br.maps === 1, br);
check('HLS: several init parts are counted (they do not join into one file)', D.parseHls('#EXTM3U\n#EXT-X-MAP:URI="a.mp4"\n#EXTINF:4,\n1.m4s\n#EXT-X-MAP:URI="b.mp4"\n#EXTINF:4,\n2.m4s\n', 'https://x/').maps === 2);
const D1 = (inner) => D.parseMpd(`<MPD type="static" mediaPresentationDuration="PT12S">${inner}</MPD>`, 'https://x/m/a.mpd');
const tl = (s) => D1(`<Period><BaseURL>p/</BaseURL><AdaptationSet mimeType="video/mp4"><BaseURL>s/</BaseURL><SegmentTemplate timescale="10" media="$Time$.m4s"><SegmentTimeline>${s}</SegmentTimeline></SegmentTemplate><Representation id="v" bandwidth="1"></Representation></AdaptationSet></Period>`);
check('DASH: r="-1" repeats to the end; BaseURLs nest', tl('<S t="0" d="40" r="-1"/>').video[0].urls.join() === [0, 40, 80].map(t => `https://x/m/p/s/${t}.m4s`).join(), tl('<S t="0" d="40" r="-1"/>').video);
const t0 = Date.now();
check('DASH: a list too long to be real, or a damaged manifest, is refused at once', tl('<S t="0" d="1" r="999999999"/>').video.length === 0 && !!D.parseMpd('<MPD><Period>' + '<AdaptationSet x="y">'.repeat(200000), 'https://x/').error && Date.now() - t0 < 1500, Date.now() - t0);
check('DASH: several periods are counted', D1('<Period></Period><Period></Period>').periods === 2);
const mr = D1('<Period><AdaptationSet mimeType="video/mp4"><Representation id="v"><BaseURL>one.mp4</BaseURL><SegmentList><Initialization range="0-9"/><SegmentURL mediaRange="10-99"/><SegmentURL mediaRange="100-149"/></SegmentList></Representation></AdaptationSet></Period>');
check('DASH: byte ranges of one file', mr.video[0] && mr.video[0].urls.join() === '0-9 https://x/m/one.mp4,10-99 https://x/m/one.mp4,100-149 https://x/m/one.mp4', mr.video);
check('Signed CDN addresses: tokens removed from the query and from the path', D.redactUrl('https://c.x/hdnts=exp=1~hmac=ab/v.m3u8?hdnea=zz&q=1') === 'https://c.x/v.m3u8?q=1', D.redactUrl('https://c.x/hdnts=exp=1~hmac=ab/v.m3u8?hdnea=zz&q=1'));
const fsr = D.migrate({ id: 'a', url: 'https://c.x/m.m3u8?token=1', status: 'completed', stream: { kind: 'hls', manifest: 'https://c.x/m.m3u8?token=1', video: 'https://c.x/v.m3u8?sig=2', audio: '' } });
check('Finished stream records keep no signed addresses', fsr && !/token|sig/.test(JSON.stringify(fsr.stream)) && fsr.stream.video === 'https://c.x/v.m3u8', fsr && fsr.stream);
check('DASH: ContentProtection and dynamic flagged', D.parseMpd('<MPD type="dynamic"><Period><AdaptationSet mimeType="video/mp4"><ContentProtection schemeIdUri="x"/></AdaptationSet></Period></MPD>', 'https://x/').protected
    && D.parseMpd('<MPD type="dynamic"></MPD>', 'https://x/').live);
// ZIP central directory, from a stored (uncompressed) archive written here
function zipOf(files) {
    const local = [], central = []; let off = 0;
    for (const [name, data] of files) {
        const n = Buffer.from(name), h = Buffer.alloc(30), c = Buffer.alloc(46);
        h.writeUInt32LE(0x04034b50, 0); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(n.length, 26);
        c.writeUInt32LE(0x02014b50, 0); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42);
        local.push(h, n, data); central.push(c, n); off += 30 + n.length + data.length;
    }
    const cd = Buffer.concat(central), e = Buffer.alloc(22);
    e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
    return Buffer.concat([...local, cd, e]);
}
const zbuf = zipOf([['docs/', Buffer.alloc(0)], ['docs/readme.txt', Buffer.from('hello')], ['big.bin', crypto.randomBytes(100000)]]);
const zall = D.parseZipTail(zbuf, 0);
check('ZIP preview: names, sizes and folders from the central directory', zall.entries.length === 3 && zall.entries[1].name === 'docs/readme.txt' && zall.entries[1].size === 5 && zall.entries[0].folder, zall);
const ztail = D.parseZipTail(zbuf.subarray(zbuf.length - 100), zbuf.length - 100); // shorter than directory + end record (187 bytes)
check('ZIP preview: asks for more bytes when the directory starts before the tail', ztail.need && ztail.need.start === 100000 + 30 * 3 + 'docs/'.length + 'docs/readme.txt'.length + 'big.bin'.length + 5, ztail);
check('ZIP preview: not a zip', !!D.parseZipTail(Buffer.from('plain text file'), 0).error);

const qn = 1800000000000, qm = qn / 60000, qu = { [qm - 59]: 600000, [qm]: 500000, [qm - 90]: 9e9 };
check('Quotas: bytes inside the window count, older ones do not', D.quotaHit(qu, [{ mb: 1, seconds: 3600 }], qn) && !D.quotaHit(qu, [{ mb: 2, seconds: 3600 }], qn) && !!D.quotaHit(qu, [{ mb: 2, seconds: 3600 }, { mb: 5000, seconds: 86400 }], qn) && !D.quotaHit(qu, [], qn));
check('Request headers: read line by line; sign-in and engine headers refused', D.parseHeaders('X-Api-Key: a b\n\nX-Two:2').headers['X-Api-Key'] === 'a b' && ['Cookie: a=1', 'authorization: Bearer x', 'Range: bytes=0-1', 'If-Match: x', 'no colon', 'Bad Name: x'].every(l => D.parseHeaders(l).error));
check('CRC-32 matches the standard value', D.crc32(Buffer.from('hello')) === 0x3610a686 && D.crc32(Buffer.alloc(0)) === 0, D.crc32(Buffer.from('hello')).toString(16));
const zw = Buffer.concat(D.zipStore([{ name: 'site/index.html', data: Buffer.from('<p>hi</p>') }, { name: 'site/é.css', data: Buffer.from('a{}') }]).map(p => Buffer.from(p)));
const zr = D.parseZipTail(zw, 0);
check('ZIP writer: its own reader lists the entries with UTF-8 names and sizes', zr.entries && zr.entries.map(e => `${e.name}:${e.size}`).join() === 'site/index.html:9,site/é.css:3', zr);
check('ZIP writer: each entry stores its CRC-32 and data after the local header', zw.readUInt32LE(14) === D.crc32(Buffer.from('<p>hi</p>')) && zw.subarray(30 + 15, 30 + 15 + 9).toString() === '<p>hi</p>');

check('format helpers', D.fmtBytes(1536) === '1.5 KB' && D.fmtSpeed(0) === '' && D.fmtEta(65) === '1 min 5 s', [D.fmtBytes(1536), D.fmtEta(65)]);

console.log(failed ? `${failed} FAILED` : 'all passed');
process.exitCode = failed ? 1 : 0;
