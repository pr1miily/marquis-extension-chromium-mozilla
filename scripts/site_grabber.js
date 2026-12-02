// Marquis Site Grabber (site_grabber.html): crawls one site's public pages, lists the files they link to or embed
// (images, video, audio, documents, archives, programs), lets the user filter and choose, and hands the chosen ones
// to the Download Manager (worker DownloadService) with a relative folder structure. Projects are saved in the
// Download Manager's IndexedDB ("projects") and can be resumed or exported.
// Politeness and limits: robots.txt is always respected (Crawl-delay up to 10 s), at most two requests at a time
// with a pause between them, no cookies or sign-ins (credentials: 'omit'), pages that need a sign-in are listed as
// restricted and never retried with credentials, and JavaScript-built content is not executed or seen.
(() => {
    const { h, icon, btn, iconBtn, sw, sel, ctl, row, panel, body, empty, table, tile, twoStep, n, when } = MarquisUI;
    const C = DownloadCore, X = MarquisSeoCrawler;
    const $ = (id) => document.getElementById(id);
    const send = (op, extra = {}) => chrome.runtime.sendMessage({ action: 'dl', op, ...extra }).catch(e => ({ ok: false, error: e.message }));
    const MAX_RESOURCES = 20000, MAX_PAGES = 2000, WORKERS = 2;
    const PAGE_EXT = /^(html?|xhtml|php\d?|aspx?|jsp|cfm|shtml|cgi)$/;
    const TYPE_NAMES = { images: 'Images', videos: 'Videos', audio: 'Audio', documents: 'Documents', archives: 'Archives', programs: 'Programs', other: 'Other files' };
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));

    let P = null; // the open project
    const run = { state: 'idle', busy: 0, current: '', abort: null, robots: null, delay: 500, note: '' };
    const view = { type: '', ext: '', host: '', pattern: '', minKB: '', maxKB: '', chosen: new Set(), limit: 300, folders: 'site', queue: 'main', checking: false, message: '' };

    // ---------- project ----------
    function newProject(config) {
        return { id: `gp_${Date.now().toString(36)}`, name: new URL(config.start).hostname, createdAt: Date.now(), updatedAt: Date.now(), config,
            pages: new Map(), queue: [], resources: new Map(), robots: null, restricted: [], errors: [], capped: false };
    }
    const serialize = (p) => ({ id: p.id, name: p.name, createdAt: p.createdAt, updatedAt: Date.now(), config: p.config, robots: p.robots, capped: p.capped,
        pages: [...p.pages.values()].slice(0, MAX_PAGES * 2), queue: p.queue.slice(0, 20000), resources: [...p.resources.values()],
        restricted: p.restricted.slice(0, 500), errors: p.errors.slice(0, 500) });
    const revive = (r) => ({ ...r, pages: new Map((r.pages || []).map(x => [x.url, x])), queue: r.queue || [], resources: new Map((r.resources || []).map(x => [x.key, x])),
        restricted: r.restricted || [], errors: r.errors || [] });
    async function saveProject() { if (P) { P.updatedAt = Date.now(); await DownloadStore.put('projects', serialize(P)); } }

    // Start address, scope and limits, checked before anything is fetched.
    function readConfig(f) {
        const start = C.checkUrl(f.start.value);
        if (start.error) return { error: `Start address: ${start.error}` };
        const lines = (v) => String(v || '').split(/\n/).map(x => x.trim()).filter(Boolean).slice(0, 100);
        return { config: { start: start.url, depth: Math.min(5, Math.max(0, Number(f.depth.value) || 0)), maxPages: Math.min(MAX_PAGES, Math.max(1, Number(f.maxPages.value) || 100)),
            scope: f.scope.value === 'subdomains' ? 'subdomains' : 'host', include: lines(f.include.value), exclude: lines(f.exclude.value),
            delayMs: Math.min(10000, Math.max(250, Number(f.delay.value) || 500)) } };
    }

    // ---------- crawler ----------
    const bare = (host) => host.replace(/^www\./, '');
    const matchList = (list, url) => list.some(p => C.globToRegex(p.includes('*') ? p : `*${p}*`).test(url));
    function inScope(url) {
        const c = P.config;
        let u;
        try { u = new URL(url); } catch { return false; }
        const site = bare(new URL(c.start).hostname), host = bare(u.hostname);
        const hostOk = c.scope === 'subdomains' ? (host === site || host.endsWith(`.${site}`)) : host === site;
        if (!hostOk) return false;
        if (c.include.length && !matchList(c.include, url)) return false;
        return !matchList(c.exclude, url);
    }
    const extOfUrl = (url) => { try { return C.extOf(decodeURIComponent(new URL(url).pathname)); } catch { return ''; } };
    const isPageUrl = (url) => { const e = extOfUrl(url); return !e || PAGE_EXT.test(e); };

    function addResource(url, from, how, mime) {
        const key = C.dedupeKey(url);
        const r = P.resources.get(key);
        if (r) { if (r.from.length < 3 && !r.from.includes(from)) r.from.push(from); r.seen++; return; }
        if (P.resources.size >= MAX_RESOURCES) { P.capped = true; return; }
        const filename = C.filenameFrom({ url, mime });
        P.resources.set(key, { key, url, filename, ext: C.extOf(filename), type: C.classify({ filename, url, mime }), host: C.hostOf(url), from: [from], how, seen: 1, size: null, mime: mime || '' });
    }

    // Every file a page links to or embeds; pages in scope go to the queue.
    function extract(doc, pageUrl, depth) {
        const baseHref = doc.querySelector('base[href]')?.getAttribute('href');
        let base = pageUrl;
        try { if (baseHref) base = new URL(baseHref, pageUrl).href; } catch { /* keep the page address */ }
        const norm = (v) => X.normalizeUrl(v, base);
        const srcset = (v) => String(v || '').split(',').map(s => s.trim().split(/\s+/)).filter(p => p[0])
            .map(([u, d]) => ({ u, w: parseFloat(d) || 1 })).sort((a, b) => b.w - a.w).map(x => x.u)[0];
        doc.querySelectorAll('a[href], area[href]').forEach(a => {
            const u = norm(a.getAttribute('href'));
            if (!u) return;
            if (!isPageUrl(u)) addResource(u, pageUrl, 'link');
            else if (depth < P.config.depth && inScope(u) && !P.pages.has(u) && !P.queue.some(q => q.url === u)) P.queue.push({ url: u, depth: depth + 1, from: pageUrl });
        });
        doc.querySelectorAll('img, source, video, audio, track, embed, object').forEach(el => {
            const vals = [el.getAttribute('src'), el.getAttribute('data-src'), el.getAttribute('data-original'), el.getAttribute('poster'), el.getAttribute('data'), srcset(el.getAttribute('srcset')), srcset(el.getAttribute('data-srcset'))];
            vals.filter(Boolean).forEach(v => { const u = norm(v); if (u) addResource(u, pageUrl, el.tagName.toLowerCase()); });
        });
    }

    async function fetchRobots() {
        const origin = new URL(P.config.start).origin;
        try {
            const res = await fetch(`${origin}/robots.txt`, { credentials: 'omit', redirect: 'follow', signal: AbortSignal.timeout(8000) });
            const text = res.ok ? (await res.text()).slice(0, 262144) : '';
            P.robots = { status: res.status, text };
        } catch (e) { P.robots = { status: 0, text: '', error: e.message }; }
    }

    async function visit(item) {
        const { url, depth } = item;
        if (P.pages.has(url)) return;
        const rule = run.robots ? X.robotsAllows(run.robots, url) : { allowed: true };
        if (!rule.allowed) { P.pages.set(url, { url, status: 'robots', depth, note: rule.rule }); return; }
        run.current = url;
        let res;
        try {
            res = await fetch(url, { credentials: 'omit', redirect: 'follow', cache: 'no-store', signal: AbortSignal.any([run.abort.signal, AbortSignal.timeout(15000)]) });
        } catch (e) {
            if (run.abort.signal.aborted) { P.queue.unshift(item); return; } // stopped: try it again on resume
            P.pages.set(url, { url, status: 'error', depth }); P.errors.push({ url, error: e.message }); return;
        }
        if ([401, 403, 407].includes(res.status)) { P.pages.set(url, { url, status: res.status, depth }); P.restricted.push({ url, why: `Needs a sign-in or is refused (${res.status})` }); return; }
        if (res.status === 429 || res.status === 503) { // the site asks for less: slow down and try once more later
            run.delay = Math.min(10000, run.delay * 2);
            if (!item.retried) P.queue.push({ ...item, retried: true }); else P.pages.set(url, { url, status: res.status, depth });
            return;
        }
        if (!res.ok) { P.pages.set(url, { url, status: res.status, depth }); P.errors.push({ url, error: `HTTP ${res.status}` }); return; }
        const finalUrl = X.normalizeUrl(res.url, res.url) || url;
        P.pages.set(url, { url, status: res.status, depth });
        if (finalUrl !== url) {
            if (/\/(log-?in|sign-?in|auth|account\/login)\b/i.test(new URL(finalUrl).pathname)) { P.restricted.push({ url, why: 'Redirected to a sign-in page' }); return; }
            if (!inScope(finalUrl)) { P.pages.set(url, { url, status: 'left', depth }); return; }
            P.pages.set(finalUrl, { url: finalUrl, status: res.status, depth });
        }
        const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        if (type !== 'text/html' && type !== 'application/xhtml+xml') { addResource(finalUrl, item.from || url, 'link', type); res.body?.cancel().catch(() => {}); return; }
        const html = (await res.text()).slice(0, 5 * 1024 * 1024);
        extract(new DOMParser().parseFromString(html, 'text/html'), finalUrl, depth);
    }

    async function crawl() {
        if (run.state === 'running') return;
        run.state = 'running'; run.abort = new AbortController(); run.note = '';
        if (!P.robots) await fetchRobots();
        run.robots = P.robots.text ? X.parseRobots(P.robots.text) : null;
        const robotsDelay = run.robots ? ((run.robots.groups.find(g => g.agents.includes('*')) || {}).delay || 0) * 1000 : 0;
        run.delay = Math.max(P.config.delayMs, Math.min(10000, robotsDelay));
        if (!P.pages.size && !P.queue.length) P.queue.push({ url: P.config.start, depth: 0, from: '' });
        const saver = setInterval(saveProject, 30000);
        paint();
        await Promise.all(Array.from({ length: WORKERS }, () => worker()));
        clearInterval(saver);
        if (run.state === 'running') { run.state = P.queue.length ? 'capped' : 'done'; P.capped ||= P.queue.length > 0; }
        run.current = '';
        await saveProject();
        render();
    }
    async function worker() {
        while (run.state === 'running') {
            const next = P.queue.shift();
            if (!next) { if (!run.busy) return; await sleep(200); continue; }
            if ([...P.pages.values()].filter(p => typeof p.status === 'number').length >= P.config.maxPages) { P.queue.unshift(next); return; }
            run.busy++;
            try { await visit(next); } finally { run.busy--; }
            paint();
            if (run.state === 'running') await sleep(run.delay);
        }
    }
    function pause(state) { run.state = state; run.abort?.abort(); saveProject().then(render); }

    // ---------- views ----------
    let paintTimer = 0;
    function paint() { // progress numbers, at most 4 times a second
        if (paintTimer) return;
        paintTimer = setTimeout(() => { paintTimer = 0; header(); const live = $('sgLive'); if (live) live.replaceChildren(...progress()); }, 250);
    }
    function counts() {
        const pages = [...(P ? P.pages.values() : [])];
        return { visited: pages.filter(p => typeof p.status === 'number' && p.status < 400).length, robots: pages.filter(p => p.status === 'robots').length,
            files: P ? P.resources.size : 0, queued: P ? P.queue.length : 0, restricted: P ? P.restricted.length : 0, errors: P ? P.errors.length : 0 };
    }
    function header() {
        const c = counts();
        const label = { idle: P ? 'Project open' : 'Ready', running: 'Crawling…', paused: 'Paused', stopped: 'Stopped', done: 'Finished', capped: 'Page limit reached' }[run.state] || '';
        $('sgBrand').className = `shd-brand shd-tone-${run.state === 'running' ? 'on' : 'off'}`;
        $('sgState').textContent = P ? `${label} · ${n(c.visited)} pages · ${n(c.files)} files` : label;
        const [id] = current();
        $('sgNav').replaceChildren(...AREAS.map(([aid, lbl, ic]) => h('a', { class: aid === id ? 'active' : null, href: `#${aid}`, 'aria-current': aid === id ? 'page' : null }, icon(ic), lbl,
            aid === 'files' && P && P.resources.size ? h('span', { class: 'shd-tag ms-auto', text: n(P.resources.size) }) : null)),
            h('a', { href: 'download_manager.html', target: '_blank' }, icon('bi-download'), 'Download Manager'));
    }
    function progress() {
        const c = counts();
        return [h('div', { class: 'shd-tiles' }, tile('bi-file-earmark-text', 'Pages read', n(c.visited), `${n(c.queued)} waiting`), tile('bi-collection', 'Files found', n(c.files), P && P.capped ? 'limit reached' : ''),
            tile('bi-lock', 'Restricted', n(c.restricted), 'need a sign-in: skipped'), tile('bi-sign-stop', 'Blocked by robots.txt', n(c.robots), c.errors ? `${n(c.errors)} errors` : '')),
            run.state === 'running' && run.current ? h('div', { class: 'mdl-sub mb-3', text: `Reading ${run.current}` }) : null];
    }

    function crawlArea() {
        const c = P ? P.config : { start: new URLSearchParams(location.search).get('url') || '', depth: 1, maxPages: 100, scope: 'host', include: [], exclude: [], delayMs: 500 };
        const f = {
            start: h('input', { class: 'form-control', type: 'url', value: c.start, placeholder: 'https://example.com/downloads/', 'aria-label': 'Start address', disabled: !!P }),
            depth: sel([[0, 'Only this page'], [1, '1 link deep'], [2, '2 links deep'], [3, '3 links deep'], [4, '4 links deep'], [5, '5 links deep']], c.depth, () => {}, 'Depth'),
            maxPages: h('input', { class: 'form-control form-control-sm', type: 'number', min: '1', max: String(MAX_PAGES), value: String(c.maxPages), 'aria-label': 'Most pages' }),
            scope: sel([['host', 'This host only'], ['subdomains', 'Include subdomains']], c.scope, () => {}, 'Scope'),
            delay: h('input', { class: 'form-control form-control-sm', type: 'number', min: '250', max: '10000', step: '250', value: String(c.delayMs), 'aria-label': 'Pause between requests (ms)' }),
            include: h('textarea', { class: 'form-control form-control-sm font-monospace', rows: '2', placeholder: '/downloads/', value: c.include.join('\n'), 'aria-label': 'Only pages containing' }),
            exclude: h('textarea', { class: 'form-control form-control-sm font-monospace', rows: '2', placeholder: '*/logout*', value: c.exclude.join('\n'), 'aria-label': 'Skip pages containing' }) };
        const err = h('div', { class: 'shd-form-error', text: run.note });
        const startNew = async () => {
            const r = readConfig(f);
            if (r.error) { err.textContent = r.error; return; }
            if (P && P.pages.size) await saveProject();
            P = newProject(r.config);
            view.chosen.clear();
            crawl();
            render();
        };
        const actions = run.state === 'running' && P ? h('div', { class: 'd-flex gap-2' }, btn('Pause', () => pause('paused'), 'btn-outline-secondary', 'bi-pause-fill'), btn('Stop', () => pause('stopped'), 'btn-outline-secondary', 'bi-stop-fill'))
                : !P ? btn('Start crawling', startNew, 'btn-primary', 'bi-play-fill') : h('div', { class: 'd-flex gap-2' }, P.queue.length ? btn('Resume', () => { P.config = { ...P.config, ...(readConfig(f).config || {}), start: P.config.start }; crawl(); render(); }, 'btn-primary', 'bi-play-fill') : null,
                    btn('New crawl', () => { P = null; run.state = 'idle'; view.chosen.clear(); render(); }, 'btn-outline-secondary', 'bi-plus-lg'));
        const rowsR = P ? [...P.restricted.map(r => [h('span', { class: 'shd-cell-url', title: r.url, text: r.url }), r.why]), ...P.errors.slice(0, 50).map(e => [h('span', { class: 'shd-cell-url', title: e.url, text: e.url }), e.error])] : [];
        return [
            panel(P ? `Crawl of ${P.name}` : 'What to crawl', 'Pages are read the way a visitor without an account sees them. Files on other hosts that the pages embed or link to are listed too.', actions,
                h('div', { class: 'sg-form' },
                    h('label', { class: 'form-label small', text: 'Start address' }), f.start,
                    h('div', { class: 'sg-grid' },
                        h('div', null, h('label', { class: 'form-label small', text: 'Follow links' }), f.depth),
                        h('div', null, h('label', { class: 'form-label small', text: 'Pages' }), f.scope),
                        h('div', null, h('label', { class: 'form-label small', text: 'Most pages to read' }), f.maxPages),
                        h('div', null, h('label', { class: 'form-label small', text: 'Pause between requests (ms)' }), f.delay)),
                    h('div', { class: 'sg-grid sg-grid-2' },
                        h('div', null, h('label', { class: 'form-label small', text: 'Only pages containing (one per line, * wildcards)' }), f.include),
                        h('div', null, h('label', { class: 'form-label small', text: 'Skip pages containing' }), f.exclude)),
                    err)),
            P ? panel('Progress', P.robots ? (P.robots.status === 200 ? 'robots.txt found and followed.' : `No robots.txt (${P.robots.status || 'unreachable'}): every page is allowed.`) : null, null,
                h('div', { class: 'shd-panel-body', id: 'sgLive' }, ...progress())) : null,
            P && rowsR.length ? panel('Skipped pages', 'Pages that need a sign-in are never retried with your cookies; errors are listed as the site answered.', null, table(['Address', 'Why'], rowsR, '')) : null
        ];
    }

    // ---------- explorer ----------
    function filtered() {
        if (!P) return [];
        const re = view.pattern ? C.globToRegex(view.pattern.includes('*') ? view.pattern : `*${view.pattern}*`) : null;
        const min = Number(view.minKB) * 1024, max = Number(view.maxKB) * 1024;
        return [...P.resources.values()].filter(r => (!view.type || r.type === view.type) && (!view.ext || r.ext === view.ext) && (!view.host || r.host === view.host)
            && (!re || re.test(r.url)) && (!view.minKB || (r.size != null && r.size >= min)) && (!view.maxKB || (r.size != null && r.size <= max)));
    }
    async function checkSizes(list) { // HEAD, two at a time, no cookies
        view.checking = true; render();
        const todo = list.filter(r => r.size == null).slice(0, 500);
        let i = 0;
        await Promise.all([0, 1].map(async () => {
            while (i < todo.length && view.checking) {
                const r = todo[i++];
                try {
                    const res = await fetch(r.url, { method: 'HEAD', credentials: 'omit', redirect: 'follow', signal: AbortSignal.timeout(8000) });
                    const len = Number(res.headers.get('content-length'));
                    r.size = res.ok && len > 0 ? len : null; r.mime = (res.headers.get('content-type') || '').split(';')[0]; r.status = res.status;
                } catch { r.status = 0; }
                await sleep(P.config.delayMs / 2);
            }
        }));
        view.checking = false;
        await saveProject();
        render();
    }
    // Folder under the browser's download folder: Site Grabber/<host>/<the file's own folders on the site>, or by type.
    function subdirFor(r) {
        let path = [];
        try { path = decodeURIComponent(new URL(r.url).pathname).split('/').filter(Boolean).slice(0, -1); } catch { /* keep flat */ }
        const parts = view.folders === 'site' ? [r.host, ...path] : view.folders === 'type' ? [P.name, TYPE_NAMES[r.type] || 'Other files'] : [P.name];
        return C.safeSubdir(['Site Grabber', ...parts].join('/'));
    }
    async function downloadChosen() {
        const list = [...P.resources.values()].filter(r => view.chosen.has(r.key));
        if (!list.length) { view.message = 'Choose at least one file.'; return render(); }
        view.message = `Adding ${list.length}…`; render();
        const r = await send('addMany', { reqs: list.map(x => ({ url: x.url, referrer: x.from[0] || P.config.start, subdir: subdirFor(x), size: x.size, mime: x.mime })), common: { queueId: view.queue, source: 'grabber', duplicate: 'skip', noProbe: true } });
        view.message = r.ok ? `Added ${r.added} to the Download Manager${r.skipped.length ? `; skipped ${r.skipped.length} (already in the list or not downloadable)` : ''}.` : r.error;
        render();
    }
    function exportList(kind, list) {
        const rows = list.map(r => ({ url: r.url, file: r.filename, type: TYPE_NAMES[r.type], host: r.host, size: r.size ?? '', mime: r.mime, foundOn: r.from[0] || '' }));
        const cell = (v) => { const s = String(v ?? ''); const safe = /^[=+\-@]/.test(s) ? `'${s}` : s; return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe; };
        const text = kind === 'json' ? JSON.stringify({ site: P.config.start, exported: new Date().toISOString(), files: rows }, null, 1)
            : [Object.keys(rows[0] || { url: 1 }).join(','), ...rows.map(r => Object.values(r).map(cell).join(','))].join('\n');
        const a = h('a', { href: URL.createObjectURL(new Blob([text], { type: kind === 'json' ? 'application/json' : 'text/csv' })), download: `site-grabber-${P.name}.${kind}` });
        a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }

    function filesArea() {
        if (!P || !P.resources.size) return panel('No files yet', 'Start a crawl, or open a saved project.', null, body(empty('Nothing found yet.', 'bi-collection')));
        const all = [...P.resources.values()];
        const byType = new Map(), exts = new Set(), hosts = new Set();
        all.forEach(r => { byType.set(r.type, (byType.get(r.type) || 0) + 1); if (r.ext) exts.add(r.ext); hosts.add(r.host); });
        const list = filtered();
        const shown = list.slice(0, view.limit);
        const chosenCount = h('strong', { class: 'small', text: `${n(view.chosen.size)} chosen` });
        const dlBtn = btn(`Download ${n(view.chosen.size)} chosen`, downloadChosen, 'btn-primary', 'bi-download');
        const recount = () => { chosenCount.textContent = `${n(view.chosen.size)} chosen`; dlBtn.lastChild.textContent = `Download ${n(view.chosen.size)} chosen`; };
        const allBox = h('input', { class: 'form-check-input', type: 'checkbox', 'aria-label': 'Choose all shown', checked: shown.length > 0 && shown.every(r => view.chosen.has(r.key)),
            onchange: (e) => { list.forEach(r => (e.target.checked ? view.chosen.add(r.key) : view.chosen.delete(r.key))); render(); } });
        const trs = shown.map(r => h('tr', null,
            h('td', { class: 'mdl-check' }, h('input', { class: 'form-check-input', type: 'checkbox', 'aria-label': `Choose ${r.filename}`, checked: view.chosen.has(r.key),
                onchange: (e) => { e.target.checked ? view.chosen.add(r.key) : view.chosen.delete(r.key); recount(); } })),
            h('td', { class: 'mdl-name-cell' }, h('div', { class: 'mdl-name-text' }, h('span', { class: 'mdl-file', title: r.url, text: r.filename }), h('span', { class: 'mdl-sub', title: r.url, text: r.url }))),
            h('td', null, h('span', { class: 'shd-tag', text: r.ext || TYPE_NAMES[r.type] })), h('td', { class: 'mdl-size', text: r.size != null ? C.fmtBytes(r.size) : (r.status === 0 || r.status >= 400 ? 'unavailable' : '') }),
            h('td', null, h('span', { class: 'mdl-sub', title: r.from.join('\n'), text: r.seen > 1 ? `${r.seen} places` : 'one page' }))));
        const filter = (k) => (v) => { view[k] = v; view.limit = 300; render(); };
        return [
            h('div', { class: 'mdl-filters mb-2' }, h('div', { class: 'btn-group btn-group-sm flex-wrap', role: 'group', 'aria-label': 'File types' },
                [['', 'All', all.length], ...Object.keys(TYPE_NAMES).filter(t => byType.has(t)).map(t => [t, TYPE_NAMES[t], byType.get(t)])].map(([t, label, c]) =>
                    h('button', { type: 'button', class: `btn btn-outline-secondary${view.type === t ? ' active' : ''}`, 'aria-pressed': String(view.type === t), onclick: () => filter('type')(t) }, label, h('span', { class: 'mdl-count', text: n(c) }))))),
            h('section', { class: 'card bg-body-tertiary border shd-panel' },
                h('div', { class: 'mdl-filters' },
                    ctl(sel([['', 'Any extension'], ...[...exts].sort().map(e => [e, `.${e}`])], view.ext, filter('ext'), 'Extension'), '9rem'),
                    ctl(sel([['', 'Any host'], ...[...hosts].sort().map(x => [x, x])], view.host, filter('host'), 'Host'), '12rem'),
                    h('input', { class: 'form-control form-control-sm mdl-search', type: 'search', placeholder: 'Address or name contains (* ok)', 'aria-label': 'Address pattern', value: view.pattern, onchange: (e) => filter('pattern')(e.target.value.trim()) }),
                    h('input', { class: 'form-control form-control-sm sg-kb', type: 'number', min: '0', placeholder: 'Min KB', 'aria-label': 'Smallest size in KB', value: view.minKB, onchange: (e) => filter('minKB')(e.target.value) }),
                    h('input', { class: 'form-control form-control-sm sg-kb', type: 'number', min: '0', placeholder: 'Max KB', 'aria-label': 'Largest size in KB', value: view.maxKB, onchange: (e) => filter('maxKB')(e.target.value) })),
                (view.minKB || view.maxKB) && !all.some(r => r.size != null) ? h('div', { class: 'shd-note' }, h('span', { text: 'Sizes are unknown until checked: use Check sizes, then filter by size.' })) : null,
                h('div', { class: 'shd-actions' }, chosenCount, h('span', { class: 'small text-body-secondary', text: `${n(list.length)} shown of ${n(all.length)}` }),
                    view.checking ? btn('Stop checking', () => { view.checking = false; }, 'btn-outline-secondary', 'bi-stop-fill')
                        : btn('Check sizes', () => checkSizes(list), 'btn-outline-secondary', 'bi-rulers', { title: 'Asks the server for each shown file\'s size and type (no download)' }),
                    btn('Export CSV', () => exportList('csv', list), 'btn-outline-secondary', 'bi-filetype-csv'), btn('Export JSON', () => exportList('json', list), 'btn-outline-secondary', 'bi-filetype-json')),
                trs.length ? h('div', { class: 'shd-table-wrap' }, h('table', { class: 'table shd-table mdl-table' },
                    h('thead', null, h('tr', null, h('th', { scope: 'col', class: 'mdl-check' }, allBox), ...['File', 'Type', 'Size', 'Found on'].map(t => h('th', { scope: 'col', text: t })))),
                    h('tbody', null, trs))) : body(empty('No file matches these filters.')),
                list.length > shown.length && h('div', { class: 'shd-actions' }, btn('Show more', () => { view.limit += 300; render(); })),
                h('div', { class: 'shd-actions' },
                    ctl(sel([['site', 'Folders like the site'], ['type', 'One folder per type'], ['flat', 'One folder']], view.folders, (v) => { view.folders = v; }, 'Folders'), '12rem'),
                    ctl(sel([['main', 'General queue'], ['priority', 'Priority queue'], ['scheduled', 'Scheduled queue']], view.queue, (v) => { view.queue = v; }, 'Queue'), '11rem'),
                    dlBtn,
                    view.message && h('span', { class: 'small', role: 'status', text: view.message })))
        ];
    }

    async function projectsArea() {
        const list = (await DownloadStore.all('projects')).sort((a, b) => b.updatedAt - a.updatedAt);
        return panel('Saved projects', 'A project keeps its settings, the pages read, the pages still waiting and the files found. Saved on this device.',
            P ? btn('Save this project', async () => { await saveProject(); render(); }, 'btn-primary', 'bi-save') : null,
            table(['Project', 'Pages', 'Files', 'Saved', ''], list.map(p => [h('div', { class: 'mdl-name-text' }, h('span', { class: 'mdl-file', text: p.name }), h('span', { class: 'mdl-sub', text: p.config.start })),
                n((p.pages || []).length), n((p.resources || []).length), when(p.updatedAt),
                h('div', { class: 'mdl-actions' }, btn('Open', () => { if (run.state === 'running') pause('paused'); P = revive(p); run.state = 'idle'; view.chosen.clear(); location.hash = 'files'; render(); }, 'btn-outline-secondary', 'bi-folder2-open'),
                    twoStep('Delete', async () => { await DownloadStore.del('projects', p.id); if (P && P.id === p.id) P = null; render(); }))]), 'No saved projects.'));
    }

    const AREAS = [
        ['crawl', 'Crawl', 'bi-diagram-3', crawlArea, 'Find the files a site offers: pick where to start, how deep to follow links and what to skip.'],
        ['files', 'Files', 'bi-collection', filesArea, 'Everything found, by type. Filter, check sizes, choose, then download or export the list.'],
        ['projects', 'Projects', 'bi-folder2', projectsArea, 'Crawls saved on this device: open one to continue it or download more of its files.'],
    ];
    const current = () => AREAS.find(a => a[0] === location.hash.slice(1)) || AREAS[0];
    async function render() {
        try {
            header();
            const [, title, , fn, desc] = current();
            const content = await fn();
            const keep = scrollY;
            $('sgMain').replaceChildren(h('div', { class: 'shd-main-inner' }, h('header', { class: 'shd-head' }, h('h1', { text: title }), h('p', { text: desc })), ...[content].flat()));
            if (window.MarquisFloat) MarquisFloat.enhanceAll(document);
            scrollTo(0, keep);
        } catch (err) {
            $('sgMain').replaceChildren(h('div', { class: 'alert alert-danger m-3', text: `Could not show this page: ${err.message}` }));
        }
    }
    addEventListener('hashchange', () => { render(); $('sgMain').focus(); });
    addEventListener('beforeunload', () => { if (P && run.state === 'running') saveProject(); });
    render();
})();
