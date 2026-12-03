// Controlled file server routes for the Download Manager tests (e2e_downloads*.mjs and native/test).
// Every file is deterministic bytes, so a saved file can be checked by SHA-256 without keeping a copy.
//   /files/<name>?size=N&rate=BPS&ranges=0&etag=v&drop=K&status=S&disposition=...&delay=ms
//     size     bytes (default 65536)        rate     bytes per second per connection (0 = as fast as possible)
//     ranges=0 ignore Range (always 200)    etag     validator; "none" sends neither ETag nor Last-Modified
//     drop=K   the first K requests for this URL+id stop after half the body (network failure)
//     status   answer with this status and no body (403 expired link, 404, 500)
//     disposition  Content-Disposition value     redirect=path  302 to path first
//     chunked=1  no Content-Length (size unknown)  limitconn=N  429 once N transfers of this path are running
//     total=BPS  one bandwidth shared by all transfers of this path (a slow link: more connections cannot help)
//   overrides.set(pathname, { etag, seed }) changes a file in place (the same URL now serves other bytes)
import crypto from 'node:crypto';

export function bytes(size, seed = 7) {
    const b = Buffer.alloc(size);
    for (let i = 0; i < size; i++) b[i] = (i * 31 + seed + (i >> 12)) & 255;
    return b;
}
export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const cache = new Map();
const body = (size, seed) => { const k = `${size}:${seed}`; if (!cache.has(k)) cache.set(k, bytes(size, seed)); return cache.get(k); };
export const expected = (size = 65536, seed = 7) => sha256(body(size, seed));

const drops = new Map();
export const overrides = new Map();
const running = new Map();
const links = new Map(); // path -> time the shared link is free again (total=)
export const stats = { requests: [], ranges: [], active: 0, maxActive: 0 };

export function fileRoute(u, req, res) {
    if (!u.pathname.startsWith('/files/')) return false;
    const q = u.searchParams;
    stats.requests.push({ path: u.pathname + u.search, range: req.headers.range || '', ifRange: req.headers['if-range'] || '', method: req.method });
    if (q.get('redirect') && !q.has('r')) { res.writeHead(302, { location: `${q.get('redirect')}${q.get('redirect').includes('?') ? '&' : '?'}r=1` }); return void res.end(); }
    if (q.get('status')) { res.writeHead(Number(q.get('status')), { 'content-type': 'text/plain' }); return void res.end('no'); }
    // errs=N: the first N requests for this URL+id answer 503 with Retry-After: 1 (a server that is briefly busy)
    const errKey = 'e' + u.pathname + (q.get('id') || '');
    if (Number(q.get('errs') || 0) > (drops.get(errKey) || 0)) { drops.set(errKey, (drops.get(errKey) || 0) + 1); res.writeHead(503, { 'retry-after': '1' }); return void res.end('busy'); }
    const ov = overrides.get(u.pathname) || {};
    if (q.get('limitconn') && (running.get(u.pathname) || 0) >= Number(q.get('limitconn'))) { res.writeHead(429, { 'retry-after': '1' }); return void res.end(); }
    const size = Number(q.get('size') || 65536), seed = Number(ov.seed || q.get('seed') || 7);
    const data = body(size, seed);
    const etag = q.get('etag') === 'none' ? '' : `"${ov.etag || q.get('etag') || 'v1'}-${size}-${seed}"`;
    const headers = { 'content-type': q.get('type') || 'application/octet-stream', 'cache-control': 'no-store' };
    if (etag) { headers.etag = etag; headers['last-modified'] = ov.etag ? 'Wed, 02 Dec 2026 10:00:00 GMT' : 'Tue, 01 Dec 2026 10:00:00 GMT'; }
    if (q.get('disposition')) headers['content-disposition'] = q.get('disposition');
    const ranges = q.get('ranges') !== '0';
    if (ranges) headers['accept-ranges'] = 'bytes';
    let start = 0, end = size - 1, status = 200;
    const m = ranges && /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    const ifRange = req.headers['if-range'];
    if (m && (!ifRange || ifRange === etag || ifRange === headers['last-modified'])) {
        start = Number(m[1]); end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
        if (start >= size) { res.writeHead(416, { 'content-range': `bytes */${size}` }); return void res.end(); }
        status = 206; headers['content-range'] = `bytes ${start}-${end}/${size}`;
        stats.ranges.push([start, end]);
    }
    if (!q.get('chunked')) headers['content-length'] = end - start + 1;
    res.writeHead(status, headers);
    if (req.method === 'HEAD') return void res.end();
    const key = u.pathname + (q.get('id') || '');
    const dropLeft = Number(q.get('drop') || 0) - (drops.get(key) || 0);
    if (dropLeft > 0) drops.set(key, (drops.get(key) || 0) + 1);
    const stopAt = dropLeft > 0 ? start + Math.floor((end - start + 1) / 2) : end + 1;
    const rate = Number(q.get('rate') || 0);
    stats.active++; stats.maxActive = Math.max(stats.maxActive, stats.active);
    running.set(u.pathname, (running.get(u.pathname) || 0) + 1);
    let pos = start, closed = false;
    res.on('close', () => { if (!closed) { closed = true; stats.active--; running.set(u.pathname, running.get(u.pathname) - 1); } });
    const total = Number(q.get('total') || 0);
    // total=: slices of 1/20 s, so one connection can fill the link (16 KB per Windows timer tick would cap it near 1 MB/s)
    const chunk = total ? Math.max(16384, Math.round(total / 20)) : 16384, tick = rate ? Math.max(1, Math.round(chunk * 1000 / rate)) : 0;
    const pump = () => {
        if (closed) return;
        if (pos >= stopAt) {
            if (stopAt <= end) { res.socket && res.socket.destroy(); return; }
            return void res.end();
        }
        const n = Math.min(chunk, stopAt - pos);
        const ok = res.write(data.subarray(pos, pos + n));
        pos += n;
        if (total) { const at = Math.max(Date.now(), links.get(u.pathname) || 0) + chunk * 1000 / total; links.set(u.pathname, at); setTimeout(pump, Math.max(0, at - Date.now())); }
        else if (tick) setTimeout(pump, tick); else if (ok) setImmediate(pump); else res.once('drain', pump);
    };
    setTimeout(pump, Number(q.get('delay') || 0));
}
