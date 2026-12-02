// Marquis Download Manager storage: IndexedDB "marquis-downloads" (its own database; the Recorder's
// marquis-captures is never touched). Metadata only: no file bytes, no Base64, no cookies or headers.
// Used by background.js (importScripts; the only writer of jobs, queues and settings) and by
// download_manager.html / site_grabber.html (reads, and the Site Grabber's own projects).
//   jobs        DownloadCore job records (schema v1), key id; index status, dedupeKey
//   queues      { id, name, kind, concurrency, running, order, schedule? }
//   categories  { id, name, icon, builtin, folder, exts[], mimes[], sites?[], pattern? }
//   kv          { key, value }   'settings' (DownloadCore.DEFAULT_SETTINGS shape), 'meta'
//   stats       { day: 'YYYY-MM-DD', completed, failed, bytes, ms, byCategory: { id: n }, bySite: { host: n } }  90 days kept
//   projects    Site Grabber projects { id, name, updatedAt, config, resources[], queue[], visited[] }
// Upgrades are additive (onupgradeneeded only creates); records are migrated on read (DownloadCore.migrate).
const DownloadStore = (() => {
    const DB_NAME = 'marquis-downloads';
    const VERSION = 1;
    let dbPromise = null;
    const done = (req) => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
    const finished = (tx) => new Promise((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = tx.onabort = () => reject(tx.error || new Error('Transaction aborted')); });

    function open() {
        if (!dbPromise) {
            const req = indexedDB.open(DB_NAME, VERSION);
            req.onupgradeneeded = (e) => {
                const db = req.result;
                if (e.oldVersion < 1) {
                    const jobs = db.createObjectStore('jobs', { keyPath: 'id' });
                    jobs.createIndex('status', 'status');
                    jobs.createIndex('dedupeKey', 'dedupeKey');
                    db.createObjectStore('queues', { keyPath: 'id' });
                    db.createObjectStore('categories', { keyPath: 'id' });
                    db.createObjectStore('kv', { keyPath: 'key' });
                    db.createObjectStore('stats', { keyPath: 'day' });
                    db.createObjectStore('projects', { keyPath: 'id' });
                }
            };
            dbPromise = done(req).then((db) => {
                db.onversionchange = () => { db.close(); dbPromise = null; };
                db.onclose = () => { dbPromise = null; };
                return db;
            }).catch((err) => { dbPromise = null; throw err; });
        }
        return dbPromise;
    }

    async function all(store) { return done((await open()).transaction(store).objectStore(store).getAll()); }
    async function get(store, key) { return done((await open()).transaction(store).objectStore(store).get(key)); }
    async function put(store, ...values) {
        const tx = (await open()).transaction(store, 'readwrite');
        values.flat().forEach(v => tx.objectStore(store).put(v));
        return finished(tx);
    }
    async function del(store, ...keys) {
        const tx = (await open()).transaction(store, 'readwrite');
        keys.flat().forEach(k => tx.objectStore(store).delete(k));
        return finished(tx);
    }
    async function clear(store) { const tx = (await open()).transaction(store, 'readwrite'); tx.objectStore(store).clear(); return finished(tx); }

    // Jobs that fail migration are reported, not thrown: one damaged record must not hide the rest.
    async function jobs() {
        const raw = await all('jobs');
        const ok = [], bad = [];
        raw.forEach(r => { const j = DownloadCore.migrate(r); if (j) ok.push(j); else bad.push(r && r.id); });
        return { jobs: ok, bad };
    }
    async function kvGet(key, fallback) { const r = await get('kv', key); return r ? r.value : fallback; }
    const kvSet = (key, value) => put('kv', { key, value });

    const day = (t = Date.now()) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
    // One finished job into today's totals; days older than 90 are dropped.
    async function addStat(job) {
        const key = day(job.completedAt || Date.now());
        const s = (await get('stats', key)) || { day: key, completed: 0, failed: 0, bytes: 0, ms: 0, byCategory: {}, bySite: {} };
        if (job.status === 'completed') {
            s.completed++;
            s.bytes += job.size || job.received || 0;
            if (job.startedAt && job.completedAt) s.ms += Math.max(0, job.completedAt - job.startedAt);
            s.byCategory[job.category] = (s.byCategory[job.category] || 0) + 1;
            if (job.site) s.bySite[job.site] = (s.bySite[job.site] || 0) + 1;
        } else s.failed++;
        await put('stats', s);
        const old = (await all('stats')).map(x => x.day).filter(d => d < day(Date.now() - 90 * 864e5));
        if (old.length) await del('stats', old);
    }

    return { open, all, get, put, del, clear, jobs, kvGet, kvSet, addStat, day };
})();
