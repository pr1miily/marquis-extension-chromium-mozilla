// Marquis Download Manager core: the job model and the pure rules every entry point shares. Used by background.js
// (importScripts, after url_list.js), download_manager.html, the popup section and
// tests/download_core.selftest.js (Node). No browser APIs beyond URL and TextEncoder.
//   SCHEMA, STATUS, SOURCES, DEFAULT_CATEGORIES, DEFAULT_QUEUES, DEFAULT_SETTINGS
//   checkUrl(raw)                    -> { url } | { error }   http(s) only, no user:password in the address
//   classify(info, categories)       -> category id            custom categories first, then extension, then MIME
//   filenameFrom({ url, disposition, mime, name }) -> safe file name (Windows rules, length cap, extension kept)
//   safeSubdir(path)                 -> 'a/b' relative folder or ''   (no '..', no drive, no leading slash)
//   dedupeKey(url)                   -> URL identity (not file name): host lowercased, no fragment, no tracking params
//   redactUrl(url)                   -> URL without credentials and secret-looking query parameters
//   createJob(req, ctx) / migrate(record) -> job | null      versioned record; bad records -> null
//   intercepts(item, settings)       -> boolean                automatic capture rules for a browser download
//   pageMade(item) / pageOf(item)    -> a file the page made in memory (blob:, data:) / the page it came from ('' if unknown)
//   Sha256                           streaming SHA-256 (update(bytes) ... hex()) for checksum checks of big files
//   fmtBytes, fmtSpeed, fmtEta, hostOf, globToRegex
const DownloadCore = (() => {
    const SCHEMA = 1;
    const STATUS = ['queued', 'scheduled', 'active', 'paused', 'completed', 'failed', 'canceled'];
    const SOURCES = {
        context: 'Right-click menu', floating: 'Button on a page', intercept: 'Captured from your browser', manual: 'Added by you',
        clipboard: 'Clipboard', drop: 'Drag and drop', links: 'Links on a page', selection: 'Selected links', grabber: 'Website scan',
        media: 'Videos & Audio', modifier: 'Click with a key held', tool: 'Marquis tool'
    };

    const DEFAULT_CATEGORIES = [
        { id: 'programs', name: 'Programs', icon: 'bi-window-stack', builtin: true, folder: 'Programs',
            exts: ['exe', 'msi', 'msix', 'appx', 'dmg', 'pkg', 'deb', 'rpm', 'apk', 'appimage', 'jar'],
            mimes: ['application/x-msdownload', 'application/x-msi', 'application/vnd.microsoft.portable-executable', 'application/x-apple-diskimage', 'application/vnd.android.package-archive', 'application/java-archive'] },
        { id: 'archives', name: 'Archives', icon: 'bi-file-zip', builtin: true, folder: 'Archives',
            exts: ['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'zst', 'iso', 'cab'],
            mimes: ['application/zip', 'application/x-zip-compressed', 'application/vnd.rar', 'application/x-rar-compressed', 'application/x-7z-compressed', 'application/x-tar', 'application/gzip', 'application/x-bzip2', 'application/x-xz', 'application/x-iso9660-image'] },
        { id: 'documents', name: 'Documents', icon: 'bi-file-earmark-text', builtin: true, folder: 'Documents',
            exts: ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'rtf', 'txt', 'csv', 'md', 'epub', 'json', 'xml'],
            mimes: ['application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument', 'application/vnd.ms-excel', 'application/vnd.ms-powerpoint', 'application/vnd.oasis.opendocument', 'application/rtf', 'text/plain', 'text/csv', 'application/epub+zip'] },
        { id: 'images', name: 'Images', icon: 'bi-image', builtin: true, folder: 'Images',
            exts: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'svg', 'bmp', 'tif', 'tiff', 'ico', 'heic'], mimes: ['image/'] },
        { id: 'videos', name: 'Videos', icon: 'bi-film', builtin: true, folder: 'Videos',
            exts: ['mp4', 'm4v', 'webm', 'mkv', 'mov', 'avi', 'wmv', 'flv', 'mpg', 'mpeg', '3gp', 'ts'], mimes: ['video/'] },
        { id: 'audio', name: 'Audio', icon: 'bi-music-note-beamed', builtin: true, folder: 'Audio',
            exts: ['mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg', 'oga', 'opus', 'wma', 'mid', 'midi'], mimes: ['audio/'] },
        { id: 'other', name: 'Other', icon: 'bi-file-earmark', builtin: true, folder: 'Other', exts: [], mimes: [] }
    ];
    // kind: 'priority' starts before the others; 'scheduled' starts and stops on its schedule.
    const DEFAULT_QUEUES = [
        { id: 'main', name: 'General', kind: 'general', concurrency: 3, running: true, order: 1 },
        { id: 'priority', name: 'Priority', kind: 'priority', concurrency: 2, running: true, order: 0 },
        { id: 'scheduled', name: 'Scheduled', kind: 'scheduled', concurrency: 2, running: false, order: 2,
            schedule: { enabled: false, start: '02:00', stop: '06:00', days: [0, 1, 2, 3, 4, 5, 6] } }
    ];
    const DEFAULT_SETTINGS = {
        v: 2,                       // 2: capture of every file type, on by default (2026-12-08)
        maxActive: 3,               // all queues together
        backend: 'browser',         // 'browser' | 'native' (native only once the engine answered)
        conflict: 'uniquify',       // same file name already in the folder: 'uniquify' (keep both) | 'overwrite' (replace)
        duplicate: 'ask',           // same address already downloaded or queued: 'ask' | 'skip' | 'allow'
        categoryFolders: false,     // save into Downloads/<category folder>/
        notifyComplete: true, notifyFail: true, silent: false,
        sound: false,               // a short chime from an open Download Manager page (the worker cannot play sound)
        clipboard: false,           // offer file links found on the clipboard when the Download Manager page gets focus
        contextMenu: true,
        videoControl: true,         // the floating control on video players
        floating: false,            // the same button next to links to files
        floatingExclude: [],        // sites without either, and without media scans
        modifiers: false,           // Shift+Alt+click a link = download with Marquis; Alt+Shift is never used by browsers
        // Automatic capture of downloads websites start. On for new users; it works once the Downloads permission is
        // granted. asked: the user answered the offer in My Downloads (never shown again). Empty exts and mimes = every
        // file type. Settings saved before v2 keep their switch (see mergeSettings in download_service.js).
        intercept: { enabled: true, asked: false, engine: false, exts: [], mimes: [], minSizeKB: 0, maxSizeKB: 0, excludeSites: [], excludeUrls: [] },
        keys: { force: 'shift+alt', bypass: 'alt' }, // link-click chords (download with Marquis / leave to the browser)
        askInfo: { manual: false, capture: false },    // File Information dialog before adding (the Add form already shows name, queue, checksum)
        quotas: [],                                     // [{ mb, seconds }]: rolling quotas (browser downloads by the minute, the engine exactly)
        ui: { columns: ['name', 'size', 'progress', 'speed', 'eta', 'status'], sort: { key: 'added', dir: 'desc' }, tree: true },
        native: { enabled: false, profile: 'balanced', limitKBps: 0, maxPerServer: 8, maxConnections: 32, retries: 5, retryDelayMs: 500, connectTimeoutS: 15,
            readTimeoutS: 30, segmentKB: 1024, servers: {}, proxyMode: 'system', proxyHost: '', proxyPort: 0, proxyUser: '', scan: 'none', ffmpegPath: '' }
    };

    const hostOf = (url) => { try { return new URL(url).hostname.toLowerCase(); } catch { return ''; } };
    const hostMatches = (host, list) => (list || []).some(s => { s = String(s).trim().toLowerCase().replace(/^\*\./, ''); return s && (host === s || host.endsWith('.' + s)); });
    const globToRegex = (glob) => new RegExp('^' + String(glob).trim().replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i');

    // YouTube is recognised, never downloaded (store rules and YouTube's terms): its pages, and the addresses that serve its video.
    const YOUTUBE = /(^|\.)(youtube\.com|youtube-nocookie\.com|youtu\.be|googlevideo\.com)$/;
    const isYouTube = (url) => YOUTUBE.test(hostOf(url));
    const youtubeVideo = (url) => { if (!isYouTube(url)) return false; const u = new URL(url); return /googlevideo\.com$|youtu\.be$/.test(u.hostname) || /^\/(watch|shorts|embed|live|v)\b/.test(u.pathname); };

    function checkUrl(raw) {
        const s = String(raw == null ? '' : raw).trim();
        if (!s) return { error: 'No link' };
        if (s.length > 8192) return { error: 'This link is too long' };
        const parsed = (typeof MarquisUrlList !== 'undefined') ? MarquisUrlList.normalize(s) : (() => { try { return { url: new URL(s).href }; } catch { return { error: 'Not a valid URL' }; } })();
        if (parsed.error) return { error: /^blob:|^data:/i.test(s) ? 'This link only works inside its own page, so it cannot be downloaded from here' : parsed.error };
        const u = new URL(parsed.url);
        if (!/^https?:$/.test(u.protocol)) return { error: 'Only web links (http or https) can be downloaded' };
        if (u.username || u.password) return { error: 'Remove the user name and password from the link (they would be stored)' };
        u.hash = '';
        return { url: u.href };
    }

    const extOf = (name) => { const m = /\.([a-z0-9]{1,10})$/i.exec(String(name || '')); return m ? m[1].toLowerCase() : ''; };

    function classify({ filename, url, mime }, categories = DEFAULT_CATEGORIES) {
        const ext = extOf(filename), host = hostOf(url), type = String(mime || '').toLowerCase().split(';')[0].trim();
        const custom = categories.filter(c => !c.builtin);
        for (const c of custom) {
            const bySite = (c.sites || []).length && hostMatches(host, c.sites);
            const byName = c.pattern && globToRegex(c.pattern).test(filename || '');
            const byExt = ext && (c.exts || []).includes(ext);
            const byMime = type && (c.mimes || []).some(m => type.startsWith(m));
            if (bySite || byName || byExt || byMime) return c.id;
        }
        const builtin = categories.filter(c => c.builtin && c.id !== 'other');
        return (ext && builtin.find(c => c.exts.includes(ext)))?.id
            || (type && type !== 'application/octet-stream' && builtin.find(c => c.mimes.some(m => type.startsWith(m))))?.id
            || 'other';
    }

    const MIME_EXT = { 'application/pdf': 'pdf', 'application/zip': 'zip', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp',
        'image/svg+xml': 'svg', 'video/mp4': 'mp4', 'video/webm': 'webm', 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg', 'audio/wav': 'wav', 'text/plain': 'txt',
        'text/html': 'html', 'application/json': 'json', 'text/csv': 'csv', 'application/x-msdownload': 'exe' };
    const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

    function sanitizeName(name, max = 150) {
        let s = String(name || '').normalize('NFC').replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, '_').replace(/^[\s.]+|[\s.]+$/g, '').replace(/\s+/g, ' ');
        if (!s) return '';
        const ext = extOf(s), stem = ext ? s.slice(0, -(ext.length + 1)) : s;
        const safeStem = RESERVED.test(stem) ? `_${stem}` : stem;
        const room = Math.max(1, max - (ext ? ext.length + 1 : 0));
        return (safeStem.slice(0, room) || 'download') + (ext ? `.${ext}` : '');
    }

    // Content-Disposition: filename*=UTF-8''... wins over filename="..."
    function dispositionName(header) {
        const h = String(header || '');
        const star = /filename\*\s*=\s*([^']*)'[^']*'([^;]+)/i.exec(h);
        if (star) { try { return decodeURIComponent(star[2].trim().replace(/^"|"$/g, '')); } catch { /* fall through */ } }
        const plain = /filename\s*=\s*("([^"]*)"|[^;]+)/i.exec(h);
        return plain ? (plain[2] != null ? plain[2] : plain[1]).trim() : '';
    }

    function filenameFrom({ url, disposition, mime, name } = {}) {
        let n = sanitizeName(name) || sanitizeName(dispositionName(disposition));
        if (!n) {
            try {
                const u = new URL(url);
                const last = u.pathname.split('/').filter(Boolean).pop() || '';
                let decoded = last;
                try { decoded = decodeURIComponent(last); } catch { /* keep raw */ }
                n = sanitizeName(decoded) || sanitizeName(u.hostname.replace(/^www\./, ''));
            } catch { n = ''; }
        }
        n = n || 'download';
        const type = String(mime || '').toLowerCase().split(';')[0].trim();
        if (!extOf(n) && MIME_EXT[type]) n = sanitizeName(`${n}.${MIME_EXT[type]}`);
        return n;
    }

    function safeSubdir(path) {
        return String(path || '').split(/[\\/]+/).filter(p => !/^[a-z]:$/i.test(p.trim())).map(p => sanitizeName(p, 60)).filter(p => p && p !== '.' && p !== '..').slice(0, 8).join('/');
    }

    const TRACKING = /^(utm_[a-z]+|gclid|fbclid|msclkid|dclid|yclid|mc_cid|mc_eid|_ga|_gl|ref_src)$/i;
    // Signature/token parameters are left out too: two signed links to the same file are the same file, and the key
    // can be kept in history without the secret.
    function dedupeKey(url) {
        try {
            const u = new URL(url);
            u.hash = ''; u.username = ''; u.password = '';
            [...u.searchParams.keys()].filter(k => TRACKING.test(k) || SECRET.test(k)).forEach(k => u.searchParams.delete(k));
            return u.href;
        } catch { return ''; }
    }

    const SECRET = /^(token|access_token|id_token|refresh_token|auth|authorization|key|apikey|api_key|sig|signature|password|pass|secret|session|sessionid|sid|policy|key-pair-id|hmac|x-amz-[a-z-]+|x-goog-[a-z-]+|se|sp|sv|sr|st|skoid|sktid|hdnea|hdnts|hdntl|jwt|ticket|wmsauthsign|auth_key|auth_token|x-oss-[a-z-]+|x-cos-[a-z-]+|code)$/i;
    // Some CDNs put the token in the path: /hdnts=exp=1~hmac=abc/video.m3u8
    const PATH_SECRET = /\/(?:hdn[a-z]{2,3}|token|sig|signature|hmac|jwt|exp|st|acl)=[^/]*/gi;
    function redactUrl(url) {
        try {
            const u = new URL(url);
            u.username = ''; u.password = '';
            [...u.searchParams.keys()].filter(k => SECRET.test(k)).forEach(k => u.searchParams.delete(k));
            u.pathname = u.pathname.replace(PATH_SECRET, '');
            return u.href;
        } catch { return ''; }
    }

    const uid = () => `dl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const num = (v) => (v != null && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : null);

    // req: { url, filename?, mime?, size?, referrer?, description?, queueId?, priority?, backend?, source, checksum?, subdir? }
    function createJob(req, { categories = DEFAULT_CATEGORIES, settings = DEFAULT_SETTINGS, now = Date.now() } = {}) {
        const checked = checkUrl(req.url);
        if (checked.error) return { error: checked.error };
        const filename = filenameFrom({ url: checked.url, name: req.filename, disposition: req.disposition, mime: req.mime });
        const ref = req.referrer ? redactUrl(req.referrer) : '';
        const job = migrate({
            v: SCHEMA, id: req.id || uid(), url: checked.url, originalUrl: checked.url, finalUrl: '', filename, mime: req.mime || '',
            size: num(req.size), site: hostOf(ref) || hostOf(checked.url), referrer: ref, category: '', queueId: req.queueId || 'main',
            priority: [0, 1, 2].includes(req.priority) ? req.priority : 1, backend: req.backend || settings.backend || 'browser',
            status: 'queued', source: SOURCES[req.source] ? req.source : 'tool', description: String(req.description || '').slice(0, 500),
            subdir: safeSubdir(req.subdir), checksum: req.checksum && /^[a-f0-9]{64}$/i.test(req.checksum) ? { algo: 'sha256', expected: req.checksum.toLowerCase() } : null,
            createdAt: now, stream: req.stream || null, limitKBps: req.limitKBps, userAgent: req.userAgent || "", profile: req.profile || ""
        });
        job.category = classify(job, categories);
        return { job };
    }

    // Settings saved before v2 (capture off by default, 11 file endings only): the switch is kept as it was, because an
    // "off" there may be the user's own choice; My Downloads offers to turn it on once (intercept.asked). The old default
    // list of endings, never edited, becomes "every file type". Returns a copy; v2 settings come back unchanged.
    const OLD_CAPTURE_EXTS = 'exe,msi,zip,rar,7z,iso,dmg,pdf,mp4,mkv,mp3';
    function migrateSettings(saved) {
        const s = saved && typeof saved === 'object' ? JSON.parse(JSON.stringify(saved)) : {};
        if (saved && (s.v || 1) < 2) {
            s.intercept = { enabled: false, ...(s.intercept || {}) };
            if (String(s.intercept.exts || OLD_CAPTURE_EXTS) === OLD_CAPTURE_EXTS) s.intercept.exts = [];
            s.intercept.asked = !!s.intercept.enabled;
            s.v = 2;
        }
        return s;
    }

    // Every record read from storage passes here: fills fields added by later versions, drops unknown status,
    // and refuses records that cannot be a job (no id or no valid address) so one bad record never breaks the list.
    function migrate(r) {
        if (!r || typeof r !== 'object' || !r.id || typeof r.id !== 'string') return null;
        const url = typeof r.url === 'string' && /^https?:\/\//i.test(r.url) ? r.url : '';
        if (!url) return null;
        const status = STATUS.includes(r.status) ? r.status : 'failed';
        // Records from before 2026-12-03 could keep signed addresses after the end: finished records never do.
        const done = status === 'completed' || status === 'canceled';
        const clean = (v) => (done && v ? redactUrl(v) || v : v);
        return {
            v: SCHEMA, id: r.id, url: clean(url), originalUrl: clean(r.originalUrl || url), finalUrl: clean(r.finalUrl || ''),
            filename: sanitizeName(r.filename) || filenameFrom({ url }), ext: extOf(r.filename || ''), mime: String(r.mime || ''),
            size: num(r.size), site: String(r.site || hostOf(url)), referrer: clean(String(r.referrer || '')),
            category: String(r.category || ''), queueId: String(r.queueId || 'main'), priority: [0, 1, 2].includes(r.priority) ? r.priority : 1,
            backend: r.backend === 'native' ? 'native' : 'browser', status, received: num(r.received) || 0, speed: num(r.speed) || 0, eta: num(r.eta),
            createdAt: num(r.createdAt) || Date.now(), startedAt: num(r.startedAt), completedAt: num(r.completedAt),
            error: r.error && typeof r.error === 'object' ? { code: String(r.error.code || ''), message: String(r.error.message || '') } : null,
            resume: r.resume && typeof r.resume === 'object' ? { canResume: !!r.resume.canResume, etag: String(r.resume.etag || ''), lastModified: String(r.resume.lastModified || '') } : { canResume: false, etag: '', lastModified: '' },
            source: SOURCES[r.source] ? r.source : 'tool', description: String(r.description || ''), subdir: safeSubdir(r.subdir),
            checksum: r.checksum && typeof r.checksum === 'object' ? { algo: 'sha256', expected: String(r.checksum.expected || ''), actual: String(r.checksum.actual || ''), verified: r.checksum.verified ?? null, file: String(r.checksum.file || ''), size: num(r.checksum.size) } : null,
            dedupeKey: r.dedupeKey || dedupeKey(url), browserId: Number.isInteger(r.browserId) ? r.browserId : null,
            path: String(r.path || ''), warning: String(r.warning || ''), connections: num(r.connections) || 0,
            scheduledAt: num(r.scheduledAt), position: num(r.position), target: String(r.target || ''),
            conflict: r.conflict === 'overwrite' ? 'overwrite' : 'uniquify', pausedBy: ['queue', 'quota'].includes(r.pausedBy) ? r.pausedBy : (r.pausedBy ? 'user' : ''),
            profile: ['balanced', 'max', 'low'].includes(r.profile) ? r.profile : '',
            limitKBps: num(r.limitKBps) || 0, userAgent: String(r.userAgent || '').slice(0, 400),
            // stream kind mse/blob: captured from a page's player; page: a blob:/data: file the page itself made (browser-managed)
            stream: r.stream && typeof r.stream === 'object' ? { kind: ['dash', 'mse', 'blob', 'page'].includes(r.stream.kind) ? r.stream.kind : 'hls', manifest: clean(String(r.stream.manifest || '')), video: clean(String(r.stream.video || '')), audio: clean(String(r.stream.audio || '')), container: String(r.stream.container || '') } : null,
            history: Array.isArray(r.history) ? r.history.filter(h => h && typeof h.t === 'number').slice(-30).map(h => ({ t: h.t, what: String(h.what || '').slice(0, 200) })) : [],
            items: r.items && typeof r.items === 'object' ? { done: num(r.items.done) || 0, total: num(r.items.total) || 0 } : null,
            segments: Array.isArray(r.segments) ? r.segments.slice(0, 64) : [], server: String(r.server || ''), retries: num(r.retries) || 0,
            errors: Array.isArray(r.errors) ? r.errors.slice(-8).map(String) : [], notes: String(r.notes || ''), scan: String(r.scan || ''),
            maxConnections: num(r.maxConnections) || 0,
            handover: Number.isInteger(r.handover) ? r.handover : null, // a captured browser download waiting (paused) for the engine to take it
            // captured downloads the engine was offered: 'pending' (browser copy paused), 'done' (engine has it), 'fallback' (browser kept it)
            takeover: ['pending', 'done', 'fallback'].includes(r.takeover) ? r.takeover : null
        };
    }

    // Automatic capture of a download the browser started. item: { url, finalUrl, filename, mime, totalBytes, referrer, incognito }
    // A file a web page made in memory (an export, a generated image): the browser saves it from a blob: or data: URL
    // that only that page can read, so nobody can fetch it again. Its page: the referrer, else the blob's own origin.
    const pageMade = (item) => /^(blob|data):/i.test(item.finalUrl || item.url || '');
    function pageOf(item) {
        const url = item.finalUrl || item.url || '', ref = /^https?:/i.test(item.referrer || '') ? item.referrer : '';
        if (/^data:/i.test(url)) return ref;
        if (!/^blob:/i.test(url)) return url;
        let origin = '';
        try { origin = new URL(url.slice(5)).origin; } catch { return ''; }
        if (!/^https?:/i.test(origin)) return ''; // made by an extension page (Marquis' own saves included)
        return ref && ref.startsWith(origin + '/') ? ref : origin + '/';
    }

    function intercepts(item, settings) {
        const rules = (settings && settings.intercept) || {};
        if (!rules.enabled || item.incognito) return false;
        const made = pageMade(item);
        if (made && item.byExtensionId) return false; // a file an extension saved, not the page
        const url = made ? pageOf(item) : item.finalUrl || item.url || '';
        if (!/^https?:/i.test(url) || isYouTube(url)) return false;
        const ext = extOf(item.filename) || (made ? '' : extOf(new URL(url).pathname));
        const mime = String(item.mime || '').toLowerCase();
        const byExt = (rules.exts || []).length && rules.exts.includes(ext), byMime = (rules.mimes || []).length && mime && rules.mimes.some(m => mime.startsWith(m));
        if (((rules.exts || []).length || (rules.mimes || []).length) && !byExt && !byMime) return false; // either list may match; both empty = everything
        if (rules.minSizeKB > 0 && item.totalBytes > 0 && item.totalBytes < rules.minSizeKB * 1024) return false;
        if (rules.maxSizeKB > 0 && item.totalBytes > rules.maxSizeKB * 1024) return false;
        if (hostMatches(hostOf(url), rules.excludeSites) || hostMatches(hostOf(item.referrer || ''), rules.excludeSites)) return false;
        if ((rules.excludeUrls || []).some(p => p && globToRegex(p.includes('*') ? p : `*${p}*`).test(url))) return false;
        return true;
    }

    // Streaming SHA-256 (FIPS 180-4) so a multi-gigabyte file can be checked in slices without holding it in memory.
    class Sha256 {
        constructor() {
            this.h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
            this.buf = new Uint8Array(64); this.len = 0; this.total = 0; this.w = new Uint32Array(64);
        }
        update(bytes) {
            const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
            this.total += data.length;
            let i = 0;
            if (this.len) {
                const take = Math.min(64 - this.len, data.length);
                this.buf.set(data.subarray(0, take), this.len); this.len += take; i = take;
                if (this.len === 64) { this.block(this.buf, 0); this.len = 0; }
            }
            for (; i + 64 <= data.length; i += 64) this.block(data, i);
            if (i < data.length) { this.buf.set(data.subarray(i), 0); this.len = data.length - i; }
            return this;
        }
        block(d, o) {
            const w = this.w, K = Sha256.K;
            for (let t = 0; t < 16; t++) w[t] = (d[o + 4 * t] << 24) | (d[o + 4 * t + 1] << 16) | (d[o + 4 * t + 2] << 8) | d[o + 4 * t + 3];
            for (let t = 16; t < 64; t++) {
                const a = w[t - 15], b = w[t - 2];
                const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
                const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
                w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0;
            }
            let [a, b, c, e, f, g, hh, dd] = [this.h[0], this.h[1], this.h[2], this.h[4], this.h[5], this.h[6], this.h[7], this.h[3]];
            for (let t = 0; t < 64; t++) {
                const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
                const t1 = (hh + S1 + ((e & f) ^ (~e & g)) + K[t] + w[t]) | 0;
                const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
                const t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
                hh = g; g = f; f = e; e = (dd + t1) | 0; dd = c; c = b; b = a; a = (t1 + t2) | 0;
            }
            const h = this.h;
            h[0] += a; h[1] += b; h[2] += c; h[3] += dd; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
        }
        hex() {
            const bits = this.total * 8, pad = new Uint8Array(((this.len < 56 ? 56 : 120) - this.len) + 8);
            pad[0] = 0x80;
            const view = new DataView(pad.buffer);
            view.setUint32(pad.length - 8, Math.floor(bits / 0x100000000)); view.setUint32(pad.length - 4, bits >>> 0);
            const total = this.total; this.update(pad); this.total = total;
            return [...this.h].map(x => (x >>> 0).toString(16).padStart(8, '0')).join('');
        }
    }
    Sha256.K = new Uint32Array([0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);

    // Next time (ms) a daily "HH:MM" falls on one of the week days (0 = Sunday), after `from`; null when none.
    function nextAt(hm, days, from = Date.now()) {
        const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(hm || ''));
        if (!m || !Array.isArray(days) || !days.length) return null;
        for (let d = 0; d < 8; d++) {
            const t = new Date(from);
            t.setDate(t.getDate() + d);
            t.setHours(Number(m[1]), Number(m[2]), 0, 0);
            if (t.getTime() > from && days.includes(t.getDay())) return t.getTime();
        }
        return null;
    }

    // Queue schedule start: "once" on a date, or the next allowed week day.
    function nextStart(sc, from = Date.now()) {
        if (!sc || !sc.enabled) return null;
        if (sc.mode === 'once') { const t = new Date(`${sc.date}T${sc.start}:00`).getTime(); return Number.isFinite(t) && t > from ? t : null; }
        return nextAt(sc.start, sc.days, from);
    }

    // Rolling quotas over bytes counted per minute: usage { minute: bytes }. The quota that is used up, or null.
    function quotaHit(usage, quotas, now = Date.now()) {
        const sum = (seconds) => Object.entries(usage).reduce((a, [m, b]) => a + (Number(m) * 60000 > now - seconds * 1000 - 60000 ? b : 0), 0);
        return (quotas || []).find(q => q.mb > 0 && sum(q.seconds) >= q.mb * 1048576) || null;
    }

    // Extra request headers for an engine download, typed one per line ("X-Api-Key: abc"). { headers } or { error }.
    function parseHeaders(text) {
        const headers = {};
        for (const line of String(text || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean)) {
            const m = /^([A-Za-z0-9_-]{1,64})\s*:\s*(.{1,4096})$/.exec(line);
            if (!m) return { error: `Write each request header as "Name: value" (${line.slice(0, 40)})` };
            if (/^(host|cookie|authorization|range|connection|keep-alive|te|trailer|transfer-encoding|upgrade|expect|accept-encoding|user-agent|referer|(content|proxy|if)-.*)$/i.test(m[1])) return { error: `The request header ${m[1]} cannot be set${/^authorization$/i.test(m[1]) ? ': use the site sign-in' : ''}` };
            headers[m[1]] = m[2];
        }
        return Object.keys(headers).length > 10 ? { error: 'At most 10 request headers' } : { headers };
    }

    // Link-click chord like "shift+alt" against a mouse event (exact modifier set; "" = never).
    function keyMatch(chord, e) {
        const want = new Set(String(chord || '').toLowerCase().split('+').map(x => x.trim()).filter(Boolean));
        if (!want.size) return false;
        return ['ctrl', 'shift', 'alt', 'meta'].every(k => want.has(k) === !!e[`${k}Key`]);
    }

    // ---------- streaming manifests (pure text parsing: shared by the worker, the pages and the Node self-test) ----------
    const absUrl = (u, base) => { try { return new URL(u, base).href; } catch { return ''; } };
    // One item of a stream: an address, or "from-to address" when it is a part of a larger file (byte ranges).
    const MAX_ITEMS = 50000;
    const part = (url, from, len) => (url && len > 0 && from >= 0 ? `${from}-${from + len - 1} ${url}` : url);
    const hlsAttrs = (line) => Object.fromEntries([...String(line).matchAll(/([A-Z0-9-]+)=("([^"]*)"|[^,]*)/g)].map(m => [m[1], m[3] !== undefined ? m[3] : m[2]]));
    // HLS: a master playlist lists variants (and audio renditions); a media playlist lists segments.
    // maps: how many different init parts the playlist uses (more than one cannot be joined into one file).
    function parseHls(text, base) {
        const lines = String(text).split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        if (lines[0] !== '#EXTM3U') return { error: 'Not an HLS playlist' };
        const out = { variants: [], audios: [], segments: [], map: '', maps: 0, encrypted: false, endlist: false, duration: 0 };
        const next = new Map(); // where the next range of a file starts when a BYTERANGE gives only a length
        let range = null;
        const seen = new Set();
        for (let i = 1; i < lines.length; i++) {
            const l = lines[i];
            if (l.startsWith('#EXT-X-STREAM-INF:')) {
                const a = hlsAttrs(l.slice(18)), url = absUrl(lines[i + 1] || '', base);
                if (url) out.variants.push({ url, bandwidth: Number(a.BANDWIDTH) || 0, resolution: a.RESOLUTION || '', codecs: a.CODECS || '', audio: a.AUDIO || '' });
                i++;
            } else if (l.startsWith('#EXT-X-MEDIA:')) {
                const a = hlsAttrs(l.slice(13));
                if (a.TYPE === 'AUDIO') out.audios.push({ group: a['GROUP-ID'] || '', name: a.NAME || '', lang: a.LANGUAGE || '', url: a.URI ? absUrl(a.URI, base) : '', default: a.DEFAULT === 'YES' });
            } else if (l.startsWith('#EXT-X-KEY:') || l.startsWith('#EXT-X-SESSION-KEY:')) {
                if ((hlsAttrs(l.slice(l.indexOf(':') + 1)).METHOD || 'NONE') !== 'NONE') out.encrypted = true;
            } else if (l.startsWith('#EXT-X-MAP:')) {
                const a = hlsAttrs(l.slice(11)), [len, at] = String(a.BYTERANGE || '').split('@').map(Number);
                out.map = part(absUrl(a.URI || '', base), at || 0, len || 0);
                seen.add(out.map); out.maps = seen.size;
            } else if (l.startsWith('#EXT-X-BYTERANGE:')) range = l.slice(17).split('@').map(Number);
            else if (l === '#EXT-X-ENDLIST') out.endlist = true;
            else if (l.startsWith('#EXTINF:')) out.duration += parseFloat(l.slice(8)) || 0;
            else if (!l.startsWith('#')) {
                const u = absUrl(l, base);
                if (u && range) { const from = range[1] ?? next.get(u) ?? 0; next.set(u, from + range[0]); out.segments.push(part(u, from, range[0])); } else if (u) out.segments.push(u);
                range = null;
            }
        }
        out.type = out.variants.length ? 'master' : 'media';
        out.variants.sort((a, b) => b.bandwidth - a.bandwidth);
        return out;
    }

    // The elements read below must open and close in pairs, so that no expression has to search a broken text again
    // and again (a manifest comes from the page and could be built to hang the worker).
    function xmlBalanced(x, names) {
        const open = {};
        for (const chunk of x.split('>')) {
            const at = chunk.indexOf('<');
            if (at < 0) continue;
            if (chunk.indexOf('<', at + 1) >= 0) return false;
            const tag = /^(\/?)([\w:]+)/.exec(chunk.slice(at + 1, at + 80));
            if (tag && names.includes(tag[2]) && !chunk.endsWith('/')) open[tag[2]] = (open[tag[2]] || 0) + (tag[1] ? -1 : 1);
        }
        return Object.values(open).every(n => n === 0);
    }
    // DASH (MPD): static presentations with SegmentTemplate ($Number$ or SegmentTimeline $Time$), SegmentList (files or byte
    // ranges) or one file per representation. ContentProtection = protected (never downloaded); type="dynamic" = live;
    // periods > 1 = several parts that do not join into one file. A representation that cannot be listed in full is left out.
    // shortcut: a small reader for common MPDs (double-quoted attributes, no xlink); a full XML parser if real sites need it.
    function parseMpd(text, base) {
        const x = String(text).split('<!--').map((s, i) => (i ? s.slice(s.indexOf('-->') < 0 ? s.length : s.indexOf('-->') + 3) : s)).join('');
        if (!/<MPD[\s>]/.test(x)) return { error: 'Not a DASH manifest' };
        if (!xmlBalanced(x, ['AdaptationSet', 'Representation', 'SegmentTemplate', 'SegmentList', 'BaseURL', 'Period'])) return { error: 'The DASH manifest is damaged' };
        const out = { protected: /<ContentProtection[\s/>]/.test(x), live: /<MPD[^>]*type="dynamic"/.test(x), periods: (x.match(/<Period[\s>]/g) || []).length, video: [], audio: [], duration: 0 };
        const dur = /mediaPresentationDuration="PT(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?"/.exec(x);
        if (dur) out.duration = (Number(dur[1] || 0) * 3600) + (Number(dur[2] || 0) * 60) + Number(dur[3] || 0);
        // XML text: attribute values and BaseURL can hold entities (a query string is written "?a=1&amp;b=2").
        const xmlText = (s) => String(s).replace(/&(amp|lt|gt|quot|apos|#(\d{1,7})|#x([0-9a-f]{1,6}));/gi, (m, n, d, hx) => {
            const c = d ? Number(d) : hx ? parseInt(hx, 16) : 0;
            return d || hx ? (c <= 0x10ffff ? String.fromCodePoint(c) : '') : { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[n.toLowerCase()];
        });
        const tagAttrs = (tag) => Object.fromEntries([...tag.matchAll(/([\w:]+)="([^"]*)"/g)].map(m => [m[1], xmlText(m[2])]));
        const under = (xml, parent) => absUrl(xmlText((/<BaseURL[^>]*>([^<]+)<\/BaseURL>/.exec(xml) || [])[1] || '').trim(), parent) || parent;
        const root = under(x.split(/<Period[\s>]/)[0], base);
        const period = under((x.split(/<Period[\s>]/)[1] || '').split('<AdaptationSet')[0], root);
        let total = 0;
        for (const set of x.matchAll(/<AdaptationSet([^>]*)>([\s\S]*?)<\/AdaptationSet>/g)) {
            const sa = tagAttrs(set[1]), inner = set[2], shared = inner.split(/<Representation[\s>]/)[0];
            const setBase = under(shared, period);
            const setTemplate = /<SegmentTemplate([^>]*?)(\/>|>([\s\S]*?)<\/SegmentTemplate>)/.exec(shared);
            for (const rep of inner.matchAll(/<Representation([^>]*?)(\/>|>([\s\S]*?)<\/Representation>)/g)) {
                const ra = tagAttrs(rep[1]), body = rep[3] || '';
                const mime = ra.mimeType || sa.mimeType || '';
                const kind = /^audio/.test(mime) || sa.contentType === 'audio' ? 'audio' : /^video/.test(mime) || sa.contentType === 'video' ? 'video' : '';
                if (!kind) continue;
                const urls = representation(body, ra, under(body, setBase), /<SegmentTemplate([^>]*?)(\/>|>([\s\S]*?)<\/SegmentTemplate>)/.exec(body) || setTemplate);
                total += urls ? urls.length : 0;
                if (total > MAX_ITEMS * 8) return out; // far more than any real presentation lists
                if (urls && urls.length) out[kind].push({ id: ra.id || '', bandwidth: Number(ra.bandwidth) || 0, width: Number(ra.width) || 0, height: Number(ra.height) || 0,
                    codecs: ra.codecs || sa.codecs || '', mime, lang: sa.lang || '', urls });
            }
        }
        // Every part of one representation in order, or null when the list would be incomplete.
        function representation(body, ra, repBase, tm) {
            const urls = [];
            if (tm && tm[1]) {
                const ta = tagAttrs(tm[1]), scale = Number(ta.timescale || 1), start = Number(ta.startNumber || 1);
                if (!ta.media) return null;
                const fill = (t, num, time) => t.replace(/\$RepresentationID\$/g, () => ra.id || '').replace(/\$Bandwidth\$/g, () => ra.bandwidth || '')
                    .replace(/\$Number(?:%0(\d{1,2})d)?\$/g, (_, w) => String(num).padStart(Number(w || 0), '0')).replace(/\$Time(?:%0(\d{1,2})d)?\$/g, (_, w) => String(time).padStart(Number(w || 0), '0')).replace(/\$\$/g, () => '$');
                if (ta.initialization) urls.push(absUrl(fill(ta.initialization, 0, 0), repBase));
                const timeline = ((tm[3] || '').match(/<S\s[^>]*>/g) || []).map(tagAttrs);
                if (timeline.length) {
                    let t = 0, n = start;
                    for (let i = 0; i < timeline.length; i++) {
                        const s = timeline[i], d = Number(s.d);
                        if (s.t) t = Number(s.t);
                        if (!(d > 0)) return null;
                        let count = Number(s.r || 0) + 1;
                        if (count <= 0) { // r="-1": repeats until the next entry, or the end of the presentation
                            const end = timeline[i + 1] && timeline[i + 1].t ? Number(timeline[i + 1].t) : out.duration ? out.duration * scale + Number(ta.presentationTimeOffset || 0) : 0;
                            count = Math.ceil((end - t) / d);
                            if (!(count > 0)) return null;
                        }
                        if (!(urls.length + count <= MAX_ITEMS)) return null;
                        for (; count > 0; count--) { urls.push(absUrl(fill(ta.media, n++, t), repBase)); t += d; }
                    }
                } else {
                    const count = ta.duration && out.duration ? Math.ceil(out.duration / (Number(ta.duration) / scale)) : 0;
                    if (!(count > 0 && count <= MAX_ITEMS)) return null;
                    for (let n = 0; n < count; n++) urls.push(absUrl(fill(ta.media, start + n, 0), repBase));
                }
            } else if (/<SegmentList[\s>]/.test(body)) {
                const ranged = (a, file, r) => { const m = /^(\d+)-(\d+)$/.exec(a[r] || ''); const u = absUrl(a[file] || '', repBase); return m ? part(u, Number(m[1]), Number(m[2]) - Number(m[1]) + 1) : a[file] ? u : ''; };
                const init = /<Initialization\s([^>]*)>/.exec(body);
                if (init) urls.push(ranged(tagAttrs(init[1]), 'sourceURL', 'range'));
                const segs = (body.match(/<SegmentURL\s[^>]*>/g) || []).map(s => ranged(tagAttrs(s), 'media', 'mediaRange'));
                if (!segs.length || segs.length > MAX_ITEMS) return null;
                urls.push(...segs);
            } else if (/<BaseURL/.test(body)) urls.push(repBase);
            return urls.every(Boolean) ? urls : null;
        }
        out.video.sort((a, b) => b.bandwidth - a.bandwidth);
        out.audio.sort((a, b) => b.bandwidth - a.bandwidth);
        return out;
    }

    // ZIP listing from the end of the file (end record + central directory), for a preview before downloading.
    // tail: bytes ending at the file's end; tailStart: their offset. Returns { entries }, or { need: { start, end } }
    // when the central directory starts before the bytes given.
    function parseZipTail(tail, tailStart) {
        const b = tail instanceof Uint8Array ? tail : new Uint8Array(tail);
        const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
        let e = -1;
        for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (v.getUint32(i, true) === 0x06054b50) { e = i; break; }
        if (e < 0) return { error: 'Not a ZIP file (no end record)' };
        let count = v.getUint16(e + 10, true), size = v.getUint32(e + 12, true), offset = v.getUint32(e + 16, true);
        if (offset === 0xffffffff || count === 0xffff) { // ZIP64: the locator sits just before the end record
            const loc = e - 20;
            if (loc < 0 || v.getUint32(loc, true) !== 0x07064b50) return { error: 'ZIP64 record not found' };
            const at = Number(v.getBigUint64(loc + 8, true));
            if (at < tailStart) return { need: { start: at, end: tailStart + b.length - 1 } };
            const z = at - tailStart;
            count = Number(v.getBigUint64(z + 32, true)); size = Number(v.getBigUint64(z + 40, true)); offset = Number(v.getBigUint64(z + 48, true));
        }
        if (offset < tailStart) return { need: { start: offset, end: tailStart + b.length - 1 } };
        const entries = [], dec = new TextDecoder();
        let p = offset - tailStart;
        for (let i = 0; i < count && p + 46 <= b.length && entries.length < 20000; i++) {
            if (v.getUint32(p, true) !== 0x02014b50) break;
            const nameLen = v.getUint16(p + 28, true), extraLen = v.getUint16(p + 30, true), commentLen = v.getUint16(p + 32, true);
            const name = dec.decode(b.subarray(p + 46, p + 46 + nameLen));
            entries.push({ name, size: v.getUint32(p + 24, true), packed: v.getUint32(p + 20, true), folder: name.endsWith('/') });
            p += 46 + nameLen + extraLen + commentLen;
        }
        return { entries, total: count, centralSize: size };
    }

    const fmtBytes = (b) => {
        if (b == null || !Number.isFinite(b)) return '';
        const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0, v = b;
        while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
        return `${i ? v.toFixed(v < 10 ? 1 : 0) : v} ${u[i]}`;
    };
    const fmtSpeed = (bps) => (bps > 0 ? `${fmtBytes(bps)}/s` : '');
    const fmtEta = (s) => {
        if (s == null || !Number.isFinite(s) || s < 0) return '';
        if (s < 60) return `${Math.ceil(s)} s`;
        if (s < 3600) return `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
        return `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;
    };

    // ---------- ZIP writer (stored, no compression): the Site Grabber's offline copy ----------
    let crcTable = null;
    function crc32(bytes) {
        if (!crcTable) { crcTable = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; crcTable[i] = c >>> 0; } }
        let c = 0xFFFFFFFF;
        for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 255] ^ (c >>> 8);
        return (c ^ 0xFFFFFFFF) >>> 0;
    }
    // entries: [{ name: 'host/dir/file.html', data: Uint8Array }] -> array of Uint8Array parts (new Blob(parts) is the file).
    // UTF-8 names (flag bit 11). shortcut: no ZIP64, so at most 65535 entries and 4 GB; the grabber caps far below that.
    function zipStore(entries, now = new Date()) {
        const enc = new TextEncoder(), parts = [], central = [];
        const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
        const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
        let off = 0;
        for (const e of entries.slice(0, 65535)) {
            const name = enc.encode(e.name), data = e.data, crc = crc32(data);
            const lh = new DataView(new ArrayBuffer(30));
            [[0, 0x04034b50, 4], [4, 20, 2], [6, 0x0800, 2], [8, 0, 2], [10, time, 2], [12, date, 2], [14, crc, 4], [18, data.length, 4], [22, data.length, 4], [26, name.length, 2], [28, 0, 2]]
                .forEach(([o, v, s]) => (s === 4 ? lh.setUint32(o, v, true) : lh.setUint16(o, v, true)));
            const ch = new DataView(new ArrayBuffer(46));
            [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [8, 0x0800, 2], [10, 0, 2], [12, time, 2], [14, date, 2], [16, crc, 4], [20, data.length, 4], [24, data.length, 4], [28, name.length, 2], [42, off, 4]]
                .forEach(([o, v, s]) => (s === 4 ? ch.setUint32(o, v, true) : ch.setUint16(o, v, true)));
            parts.push(new Uint8Array(lh.buffer), name, data);
            central.push(new Uint8Array(ch.buffer), name);
            off += 30 + name.length + data.length;
        }
        const cdSize = central.reduce((a, p) => a + p.length, 0), n = Math.min(entries.length, 65535);
        const end = new DataView(new ArrayBuffer(22));
        [[0, 0x06054b50, 4], [8, n, 2], [10, n, 2], [12, cdSize, 4], [16, off, 4]].forEach(([o, v, s]) => (s === 4 ? end.setUint32(o, v, true) : end.setUint16(o, v, true)));
        return [...parts, ...central, new Uint8Array(end.buffer)];
    }

    return { SCHEMA, STATUS, SOURCES, DEFAULT_CATEGORIES, DEFAULT_QUEUES, DEFAULT_SETTINGS, checkUrl, classify, extOf, sanitizeName, dispositionName,
        filenameFrom, safeSubdir, dedupeKey, redactUrl, createJob, migrate, migrateSettings, intercepts, pageMade, pageOf, nextAt, nextStart, quotaHit, parseHeaders, isYouTube, youtubeVideo, keyMatch, parseHls, parseMpd, parseZipTail, crc32, zipStore, Sha256, fmtBytes, fmtSpeed, fmtEta, hostOf, hostMatches, globToRegex };
})();
