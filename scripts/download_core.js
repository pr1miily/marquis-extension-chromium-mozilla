// Marquis Download Manager core: the job model and the pure rules every entry point shares. Used by background.js
// (importScripts, after url_list.js), download_manager.html, site_grabber.html, the popup section and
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
//   Sha256                           streaming SHA-256 (update(bytes) ... hex()) for checksum checks of big files
//   fmtBytes, fmtSpeed, fmtEta, hostOf, globToRegex
const DownloadCore = (() => {
    const SCHEMA = 1;
    const STATUS = ['queued', 'scheduled', 'active', 'paused', 'completed', 'failed', 'canceled'];
    const SOURCES = {
        context: 'Right-click menu', floating: 'Floating button', intercept: 'Captured browser download', manual: 'Added by address',
        clipboard: 'Clipboard', drop: 'Drag and drop', links: 'Page links', selection: 'Selected links', grabber: 'Site Grabber',
        media: 'Media panel', modifier: 'Modifier click', tool: 'Marquis tool'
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
        v: 1,
        maxActive: 3,               // all queues together
        backend: 'browser',         // 'browser' | 'native' (native only once the engine answered)
        conflict: 'uniquify',       // same file name already in the folder: 'uniquify' (keep both) | 'overwrite' (replace)
        duplicate: 'ask',           // same address already downloaded or queued: 'ask' | 'skip' | 'allow'
        categoryFolders: false,     // save into Downloads/<category folder>/
        notifyComplete: true, notifyFail: true, silent: false,
        sound: false,               // a short chime from an open Download Manager page (the worker cannot play sound)
        clipboard: false,           // offer file links found on the clipboard when the Download Manager page gets focus
        contextMenu: true,
        floating: false, floatingExclude: [],
        modifiers: false,           // Shift+Alt+click a link = download with Marquis; Alt+Shift is never used by browsers
        intercept: { enabled: false, exts: ['exe', 'msi', 'zip', 'rar', '7z', 'iso', 'dmg', 'pdf', 'mp4', 'mkv', 'mp3'], minSizeKB: 0, excludeSites: [], excludeUrls: [] },
        native: { enabled: false, profile: 'balanced', limitKBps: 0, maxPerServer: 8 }
    };

    const hostOf = (url) => { try { return new URL(url).hostname.toLowerCase(); } catch { return ''; } };
    const hostMatches = (host, list) => (list || []).some(s => { s = String(s).trim().toLowerCase().replace(/^\*\./, ''); return s && (host === s || host.endsWith('.' + s)); });
    const globToRegex = (glob) => new RegExp('^' + String(glob).trim().replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i');

    function checkUrl(raw) {
        const s = String(raw == null ? '' : raw).trim();
        if (!s) return { error: 'No address' };
        if (s.length > 8192) return { error: 'Address is too long' };
        const parsed = (typeof MarquisUrlList !== 'undefined') ? MarquisUrlList.normalize(s) : (() => { try { return { url: new URL(s).href }; } catch { return { error: 'Not a valid URL' }; } })();
        if (parsed.error) return { error: /^blob:|^data:/i.test(s) ? 'Page-generated data (blob:/data:) cannot be downloaded by address' : parsed.error };
        const u = new URL(parsed.url);
        if (!/^https?:$/.test(u.protocol)) return { error: 'Only http and https addresses can be downloaded' };
        if (u.username || u.password) return { error: 'Remove the user name and password from the address (they would be stored)' };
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

    const SECRET = /^(token|access_token|id_token|refresh_token|auth|authorization|key|apikey|api_key|sig|signature|password|pass|secret|session|sessionid|sid|policy|key-pair-id|hmac|x-amz-[a-z-]+|x-goog-[a-z-]+|se|sp|sv|sr|st|skoid|sktid|code)$/i;
    function redactUrl(url) {
        try {
            const u = new URL(url);
            u.username = ''; u.password = '';
            [...u.searchParams.keys()].filter(k => SECRET.test(k)).forEach(k => u.searchParams.delete(k));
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
            createdAt: now
        });
        job.category = classify(job, categories);
        return { job };
    }

    // Every record read from storage passes here: fills fields added by later versions, drops unknown status,
    // and refuses records that cannot be a job (no id or no valid address) so one bad record never breaks the list.
    function migrate(r) {
        if (!r || typeof r !== 'object' || !r.id || typeof r.id !== 'string') return null;
        const url = typeof r.url === 'string' && /^https?:\/\//i.test(r.url) ? r.url : '';
        if (!url) return null;
        const status = STATUS.includes(r.status) ? r.status : 'failed';
        return {
            v: SCHEMA, id: r.id, url, originalUrl: r.originalUrl || url, finalUrl: r.finalUrl || '',
            filename: sanitizeName(r.filename) || filenameFrom({ url }), ext: extOf(r.filename || ''), mime: String(r.mime || ''),
            size: num(r.size), site: String(r.site || hostOf(url)), referrer: String(r.referrer || ''),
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
            conflict: r.conflict === 'overwrite' ? 'overwrite' : 'uniquify', pausedBy: r.pausedBy === 'queue' ? 'queue' : (r.pausedBy ? 'user' : ''),
            profile: ['balanced', 'max', 'low'].includes(r.profile) ? r.profile : ''
        };
    }

    // Automatic capture of a download the browser started. item: { url, finalUrl, filename, mime, totalBytes, referrer, incognito }
    function intercepts(item, settings) {
        const rules = (settings && settings.intercept) || {};
        if (!rules.enabled || item.incognito) return false;
        const url = item.finalUrl || item.url || '';
        if (!/^https?:/i.test(url)) return false; // blob:/data: downloads come from the page itself
        const ext = extOf(item.filename) || extOf(new URL(url).pathname);
        if ((rules.exts || []).length && !rules.exts.includes(ext)) return false;
        if (rules.minSizeKB > 0 && item.totalBytes > 0 && item.totalBytes < rules.minSizeKB * 1024) return false;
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

    return { SCHEMA, STATUS, SOURCES, DEFAULT_CATEGORIES, DEFAULT_QUEUES, DEFAULT_SETTINGS, checkUrl, classify, extOf, sanitizeName, dispositionName,
        filenameFrom, safeSubdir, dedupeKey, redactUrl, createJob, migrate, intercepts, nextAt, Sha256, fmtBytes, fmtSpeed, fmtEta, hostOf, hostMatches, globToRegex };
})();
