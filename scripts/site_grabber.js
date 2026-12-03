// Site Grabber, a section of the Download Manager (download_manager.js shows its three views): crawls one site's public pages, lists the files they link to or embed
// (images, video, audio, documents, archives, programs, and on request the pages' own styles, scripts and fonts), lets
// the user filter and choose, and hands the chosen ones to the Download Manager (worker DownloadService) with a
// relative folder structure, or saves an offline copy (a ZIP of the pages with their links rewritten). Projects are
// saved in the Download Manager's IndexedDB ("projects") and can be resumed, duplicated, exported or run on a schedule.
// Politeness and limits: robots.txt is always respected (Crawl-delay up to 10 s), at most four requests at a time
// (two by default) with a pause between them, no cookies or sign-ins (credentials: 'omit'), pages that need a sign-in
// are listed as restricted and never retried with credentials, and JavaScript-built content is not executed or seen.
const SiteGrabber = (() => {
    const { h, icon, btn, iconBtn, sel, ctl, panel, body, advanced, empty, table, tile, twoStep, n, when } = MarquisUI;
    const C = DownloadCore, X = MarquisSeoCrawler;
    const $ = (id) => document.getElementById(id);
    const send = (op, extra = {}) => chrome.runtime.sendMessage({ action: 'dl', op, ...extra }).catch(e => ({ ok: false, error: e.message }));
    const MAX_RESOURCES = 20000, MAX_PAGES = 2000;
    const PAGE_EXT = /^(html?|xhtml|php\d?|aspx?|jsp|cfm|shtml|cgi)$/;
    const ASSET_EXT = /^(css|js|mjs|woff2?|ttf|otf|eot)$/;
    const TYPE_NAMES = { images: 'Images', videos: 'Videos', audio: 'Audio', documents: 'Documents', archives: 'Archives', programs: 'Programs', assets: 'Page design files', other: 'Other files' };
    const EMBED = new Set(['img', 'source', 'video', 'audio', 'track', 'embed', 'object', 'stylesheet', 'script', 'icon', 'font', 'css-url']);
    const naps = new Map();
    let nap = 0, clock; // undefined: not started, null: no workers here (the page's own timers)
    function startClock() {
        try { clock = new Worker('scripts/timer_worker.js'); clock.onmessage = (e) => { naps.get(e.data.id)?.(); naps.delete(e.data.id); }; clock.onerror = () => { clock = null; naps.forEach(r => r()); naps.clear(); }; } catch { clock = null; }
    }
    const sleep = (ms) => new Promise(r => { if (clock === undefined) startClock(); if (!clock) return void setTimeout(r, ms); const id = ++nap; naps.set(id, r); clock.postMessage({ id, ms }); });
    // Starting points for the wizard: each only fills in the settings, which stay editable.
    const TEMPLATES = {
        custom: ['All files', 'Every kind of file on the page you enter and on the pages it links to.', { depth: 1, types: [], assets: false, mirror: false }],
        page: ['Only this page', 'Every file on the page you enter. No other pages are read.', { depth: 0, types: [], assets: false, mirror: false }],
        docs: ['Documents', 'PDFs, office files and archives, up to two links away.', { depth: 2, types: ['documents', 'archives'], assets: false, mirror: false }],
        images: ['Images', 'Images on the page you enter and on the pages it links to.', { depth: 1, types: ['images'], assets: false, mirror: false }],
        media: ['Videos and audio', 'Video and audio files, up to two links away.', { depth: 2, types: ['videos', 'audio'], assets: false, mirror: false }],
        mirror: ['Whole pages to read offline', 'The pages with their pictures and design, saved as one ZIP file you can open without internet.', { depth: 2, types: ['images'], assets: true, mirror: true }],
    };

    let P = null; // the open project
    let app = null; // the page: { render, status, go, allow, queues } (mount)
    const render = () => app.render();
    const run = { state: 'idle', busy: 0, current: '', abort: null, robots: null, delay: 500, note: '' };
    const view = { type: '', ext: '', host: '', pattern: '', minKB: '', maxKB: '', chosen: new Set(), limit: 300, folders: 'site', queue: 'main', checking: false, message: '', mirrorLinked: false, mirrorBusy: false };
    const defaults = () => ({ start: '', template: 'custom', depth: 1, maxPages: 100, scope: 'host', include: [], exclude: [], delayMs: 500,
        types: [], assets: false, mirror: false, maxFiles: MAX_RESOURCES, workers: 2 });
    const wiz = { step: 0, draft: defaults(), more: false, filters: false }; // more, filters: the Advanced settings the user opened

    // ---------- project ----------
    function newProject(config) {
        return { id: `gp_${Date.now().toString(36)}`, name: new URL(config.start).hostname, createdAt: Date.now(), updatedAt: Date.now(), config,
            pages: new Map(), queue: [], resources: new Map(), cssSeen: new Set(), robots: null, restricted: [], errors: [], capped: false, schedule: null, runs: 0 };
    }
    const serialize = (p) => ({ id: p.id, name: p.name, createdAt: p.createdAt, updatedAt: Date.now(), config: p.config, robots: p.robots, capped: p.capped, schedule: p.schedule || null, runs: p.runs || 0,
        lastRun: p.lastRun || 0, pages: [...p.pages.values()].slice(0, MAX_PAGES * 2), queue: p.queue.slice(0, 20000), resources: [...p.resources.values()], cssSeen: [...(p.cssSeen || [])].slice(0, 2000),
        restricted: p.restricted.slice(0, 500), errors: p.errors.slice(0, 500) });
    const revive = (r) => ({ ...r, config: { ...defaults(), ...r.config }, pages: new Map((r.pages || []).map(x => [x.url, x])), queue: r.queue || [], resources: new Map((r.resources || []).map(x => [x.key, x])),
        cssSeen: new Set(r.cssSeen || []), restricted: r.restricted || [], errors: r.errors || [] });
    async function saveProject() { if (P) { P.updatedAt = Date.now(); await DownloadStore.put('projects', serialize(P)); } }

    // Start address, scope and limits, checked before anything is fetched.
    function readConfig(f) {
        const start = C.checkUrl(f.start.value);
        if (start.error) return { error: `Website address: ${start.error}` };
        return { config: cleanConfig({ start: start.url, template: f.template.value, depth: f.depth.value, maxPages: f.maxPages.value, scope: f.scope.value, include: f.include.value, exclude: f.exclude.value, delayMs: f.delay.value,
            types: f.types.filter(x => x.checked).map(x => x.value), assets: f.assets.checked, mirror: f.mirror.checked, maxFiles: f.maxFiles.value, workers: f.workers.value }) };
    }
    // Settings within their limits, whoever wrote them (the form, or an imported project file). start: already checked.
    function cleanConfig(c) {
        const lines = (v) => (Array.isArray(v) ? v : String(v || '').split(/\n/)).map(x => String(x).trim().slice(0, 500)).filter(Boolean).slice(0, 100);
        const num = (v, lo, hi, d) => Math.min(hi, Math.max(lo, Number(v) || d));
        const types = (Array.isArray(c.types) ? c.types : []).filter(t => t !== 'assets' && Object.hasOwn(TYPE_NAMES, t));
        return { start: c.start, template: Object.hasOwn(TEMPLATES, c.template) ? c.template : 'custom', depth: num(c.depth, 0, 5, 0), maxPages: num(c.maxPages, 1, MAX_PAGES, 100),
            scope: c.scope === 'subdomains' ? 'subdomains' : 'host', include: lines(c.include), exclude: lines(c.exclude), delayMs: num(c.delayMs, 250, 10000, 500),
            types: types.length === Object.keys(TYPE_NAMES).length - 1 ? [] : types, assets: !!c.assets || !!c.mirror, mirror: !!c.mirror, maxFiles: num(c.maxFiles, 1, MAX_RESOURCES, MAX_RESOURCES), workers: num(c.workers, 1, 4, 2) };
    }
    // A project file someone exported: only known fields, with every address checked and every value rebuilt here.
    function fromFile(j) {
        const start = C.checkUrl(j && j.config && j.config.start);
        if (!j || j.marquisSiteGrabber !== 1 || start.error) throw new Error('This is not a project file saved by Marquis');
        const url = (u) => { const r = C.checkUrl(u); return r.error ? '' : r.url; }, arr = (v, max) => (Array.isArray(v) ? v.slice(0, max) : []), text = (v) => String(v ?? '').slice(0, 300);
        const p = { ...newProject(cleanConfig({ ...j.config, start: start.url })), name: text(j.name).slice(0, 100) || C.hostOf(start.url), capped: !!j.capped };
        arr(j.pages, MAX_PAGES * 2).forEach(x => { const u = url(x && x.url); if (u) p.pages.set(u, { url: u, status: typeof x.status === 'number' ? x.status : text(x.status), depth: Number(x.depth) || 0, html: !!x.html, ...(url(x.to) ? { to: url(x.to) } : {}) }); });
        p.queue = arr(j.queue, 20000).map(x => ({ url: url(x && x.url), depth: Number(x && x.depth) || 0, from: url(x && x.from), css: !!(x && x.css) })).filter(x => x.url);
        arr(j.resources, MAX_RESOURCES).forEach(x => {
            const u = url(x && x.url);
            if (!u) return;
            const filename = C.filenameFrom({ url: u, mime: text(x.mime) }), key = C.dedupeKey(u);
            p.resources.set(key, { key, url: u, filename, ext: C.extOf(filename), type: Object.hasOwn(TYPE_NAMES, x.type) ? x.type : 'other', host: C.hostOf(u), from: arr(x.from, 3).map(url).filter(Boolean), how: text(x.how), embedded: !!x.embedded,
                seen: Number(x.seen) || 1, size: Number(x.size) > 0 ? Number(x.size) : null, mime: text(x.mime), found: 0 });
        });
        return p;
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
        if (r) { if (r.from.length < 3 && !r.from.includes(from)) r.from.push(from); r.seen++; if (EMBED.has(how)) r.embedded = true; return; }
        const filename = C.filenameFrom({ url, mime });
        const ext = C.extOf(filename);
        const type = ASSET_EXT.test(ext) && how !== 'link' ? 'assets' : C.classify({ filename, url, mime });
        if (type === 'assets' && !P.config.assets) return;
        if (P.config.types.length && type !== 'assets' && !P.config.types.includes(type)) return;
        if (P.resources.size >= Math.min(MAX_RESOURCES, P.config.maxFiles || MAX_RESOURCES)) { P.capped = true; return; }
        P.resources.set(key, { key, url, filename, ext, type, host: C.hostOf(url), from: [from], how, embedded: EMBED.has(how), seen: 1, size: null, mime: mime || '', found: P.runs || 0 });
    }

    // Every file a page links to or embeds; pages in scope go to the queue. With page assets on, its stylesheets,
    // scripts, icons and fonts too (stylesheets are read in turn for the fonts and images they use).
    const cssUrls = (text) => [...String(text).matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)|@import\s+(['"])([^'"]+)\3/g)].map(m => m[2] || m[4]).filter(u => u && !/^data:/i.test(u));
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
        if (!P.config.assets) return;
        doc.querySelectorAll('link[href]').forEach(l => {
            const rel = (l.getAttribute('rel') || '').toLowerCase(), u = norm(l.getAttribute('href'));
            if (!u) return;
            if (/\bstylesheet\b/.test(rel)) { addResource(u, pageUrl, 'stylesheet', 'text/css'); queueCss(u, pageUrl, depth); }
            else if (/\bicon\b/.test(rel)) addResource(u, pageUrl, 'icon');
            else if (/\b(preload|prefetch)\b/.test(rel) && /^(font|style|script|image)$/.test(l.getAttribute('as') || '')) addResource(u, pageUrl, l.getAttribute('as') === 'font' ? 'font' : l.getAttribute('as') === 'style' ? 'stylesheet' : l.getAttribute('as') === 'script' ? 'script' : 'img');
        });
        doc.querySelectorAll('script[src]').forEach(s => { const u = norm(s.getAttribute('src')); if (u) addResource(u, pageUrl, 'script'); });
        [...doc.querySelectorAll('style')].map(s => s.textContent).concat([...doc.querySelectorAll('[style]')].map(e => e.getAttribute('style')))
            .forEach(css => cssUrls(css).forEach(v => { const u = norm(v); if (u) addResource(u, pageUrl, 'css-url'); }));
    }
    function queueCss(url, from, depth) {
        if (P.cssSeen.has(url) || P.cssSeen.size >= 500 || P.queue.some(q => q.url === url)) return;
        P.queue.unshift({ url, depth, from, css: true });
    }

    // robots.txt per RFC 9309: a 2xx file is parsed and followed; 4xx means "unavailable" (no rules, crawling allowed);
    // 5xx or no answer means "unreachable": nothing may be crawled while it stays so (fetched again on the next start).
    async function fetchRobots() {
        const origin = new URL(P.config.start).origin;
        try {
            const res = await fetch(`${origin}/robots.txt`, { credentials: 'omit', redirect: 'follow', signal: AbortSignal.timeout(8000) });
            const text = res.ok ? (await res.text()).slice(0, 512000) : '';
            P.robots = { status: res.status, text, policy: res.ok ? 'rules' : res.status >= 400 && res.status < 500 ? 'allow' : 'deny' };
        } catch (e) { P.robots = { status: 0, text: '', error: e.message, policy: 'deny' }; }
    }
    // robots.txt speaks for the start host only; files on other hosts are fetched as a visitor's browser would.
    function robotsRule(url) {
        let same = false;
        try { same = new URL(url).origin === new URL(P.config.start).origin; } catch { /* not an address */ }
        if (!same) return { allowed: true };
        if (P.robots.policy === 'deny') return { allowed: false, rule: `robots.txt unreachable (${P.robots.status || 'no answer'})` };
        return run.robots ? X.robotsAllows(run.robots, url) : { allowed: true };
    }

    async function visitCss(item) {
        P.cssSeen.add(item.url);
        if (!robotsRule(item.url).allowed) return;
        try {
            const res = await fetch(item.url, { credentials: 'omit', redirect: 'follow', signal: AbortSignal.any([run.abort.signal, AbortSignal.timeout(15000)]) });
            if (!res.ok) return;
            const text = (await res.text()).slice(0, 2 * 1024 * 1024);
            for (const v of cssUrls(text)) {
                const u = X.normalizeUrl(v, item.url);
                if (!u) continue;
                if (extOfUrl(u) === 'css') { addResource(u, item.from, 'stylesheet', 'text/css'); queueCss(u, item.from, item.depth); } else addResource(u, item.from, extOfUrl(u).startsWith('woff') || /^(ttf|otf|eot)$/.test(extOfUrl(u)) ? 'font' : 'css-url');
            }
        } catch { if (run.abort.signal.aborted) P.cssSeen.delete(item.url); }
    }

    async function visit(item) {
        if (item.css) return visitCss(item);
        const { url, depth } = item;
        if (P.pages.has(url)) return;
        const rule = robotsRule(url);
        if (!rule.allowed) { P.pages.set(url, { url, status: 'robots', depth, note: rule.rule }); return; }
        run.current = url;
        let res;
        try {
            res = await fetch(url, { credentials: 'omit', redirect: 'follow', cache: 'no-store', signal: AbortSignal.any([run.abort.signal, AbortSignal.timeout(15000)]) });
        } catch (e) {
            if (run.abort.signal.aborted) { P.queue.unshift(item); return; } // stopped: try it again on resume
            P.pages.set(url, { url, status: 'error', depth }); P.errors.push({ url, error: e.name === 'TimeoutError' ? 'The page took too long to answer' : 'The page could not be opened' }); return;
        }
        if ([401, 403, 407].includes(res.status)) { P.pages.set(url, { url, status: res.status, depth }); P.restricted.push({ url, why: 'You must sign in, or the website refused' }); return; }
        if (res.status === 429 || res.status === 503) { // the site asks for less: slow down and try once more later
            run.delay = Math.min(10000, run.delay * 2);
            if (!item.retried) P.queue.push({ ...item, retried: true }); else P.pages.set(url, { url, status: res.status, depth });
            return;
        }
        if (!res.ok) { P.pages.set(url, { url, status: res.status, depth }); P.errors.push({ url, error: res.status === 404 || res.status === 410 ? 'The page does not exist any more' : `The website answered with an error (${res.status})` }); return; }
        const finalUrl = X.normalizeUrl(res.url, res.url) || url;
        P.pages.set(url, { url, status: res.status, depth });
        if (finalUrl !== url) {
            if (/\/(log-?in|sign-?in|auth|account\/login)\b/i.test(new URL(finalUrl).pathname)) { P.restricted.push({ url, why: 'You must sign in' }); return; }
            if (!inScope(finalUrl)) { P.pages.set(url, { url, status: 'left', depth }); return; }
            P.pages.get(url).to = finalUrl;
            P.pages.set(finalUrl, { url: finalUrl, status: res.status, depth });
        }
        const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        if (type !== 'text/html' && type !== 'application/xhtml+xml') { addResource(finalUrl, item.from || url, 'link', type); res.body?.cancel().catch(() => {}); return; }
        P.pages.get(finalUrl).html = true;
        const html = (await res.text()).slice(0, 5 * 1024 * 1024);
        extract(new DOMParser().parseFromString(html, 'text/html'), finalUrl, depth);
    }

    async function crawl() {
        if (run.state === 'running') return;
        run.state = 'running'; run.abort = new AbortController(); run.note = '';
        if (!P.robots || P.robots.policy !== 'rules' && P.robots.policy !== 'allow') await fetchRobots(); // an unreachable file is asked for again
        run.robots = P.robots.policy === 'rules' ? X.parseRobots(P.robots.text) : null;
        const robotsDelay = run.robots ? ((run.robots.groups.find(g => g.agents.includes('*')) || {}).delay || 0) * 1000 : 0;
        run.delay = Math.max(P.config.delayMs, Math.min(10000, robotsDelay));
        if (!P.pages.size && !P.queue.length) P.queue.push({ url: P.config.start, depth: 0, from: '' });
        const saver = setInterval(saveProject, 30000);
        paint();
        await Promise.all(Array.from({ length: Math.min(4, Math.max(1, P.config.workers || 2)) }, () => worker()));
        clearInterval(saver);
        if (run.state === 'running') { run.state = P.queue.some(q => !q.css) ? 'capped' : 'done'; P.capped ||= P.queue.some(q => !q.css); }
        run.current = '';
        P.lastRun = Date.now();
        await saveProject();
        render();
        if (run.state === 'done' || run.state === 'capped') await afterScheduledRun();
        if (waiting.length && run.state !== 'paused') startScheduled(waiting.shift());
    }
    async function worker() {
        while (run.state === 'running') {
            const next = P.queue.shift();
            if (!next) { if (!run.busy) return; await sleep(200); continue; }
            if (!next.css && [...P.pages.values()].filter(p => typeof p.status === 'number').length >= P.config.maxPages) {
                P.queue.unshift(next);
                if (P.queue.every(q => !q.css)) return;
                const css = P.queue.findIndex(q => q.css); // the pages are done: still read the stylesheets they use
                P.queue.unshift(P.queue.splice(css, 1)[0]);
                continue;
            }
            run.busy++;
            try { await visit(next); } finally { run.busy--; }
            paint();
            if (run.state === 'running') await sleep(run.delay);
        }
    }
    function pause(state) { run.state = state; run.abort?.abort(); saveProject().then(render); }

    // ---------- scheduled runs (the worker's alarm opens the page at #site-run=<id>) ----------
    let scheduled = null; // { id, run } while a scheduled run of the open project is going
    const waiting = []; // projects whose time came while another crawl was running
    async function startScheduled(id) {
        if (run.state === 'running') { if (!waiting.includes(id)) waiting.push(id); return; }
        const rec = await DownloadStore.get('projects', id).catch(() => null);
        if (!rec) return;
        P = revive(rec);
        // A fresh read of the same pages: files already known keep their record; new ones are marked with this run.
        P.runs = (P.runs || 0) + 1; P.pages = new Map(); P.queue = []; P.cssSeen = new Set(); P.restricted = []; P.errors = []; P.capped = false; P.robots = null;
        scheduled = { id, run: P.runs };
        crawl();
        render();
    }
    async function afterScheduledRun() {
        if (!scheduled || !P || scheduled.id !== P.id) return;
        const fresh = [...P.resources.values()].filter(r => r.found === scheduled.run);
        scheduled = null;
        view.message = `Scheduled scan finished: ${fresh.length} new file${fresh.length === 1 ? '' : 's'}.`;
        if (P.schedule && P.schedule.autoDownload && fresh.length) {
            const r = await send('addMany', { reqs: fresh.map(x => ({ url: x.url, referrer: x.from[0] || P.config.start, subdir: subdirFor(x), size: x.size, mime: x.mime })), common: { queueId: P.schedule.queue || 'main', source: 'grabber', duplicate: 'skip', noProbe: true } });
            view.message += r.ok ? ` Added ${r.added} to My Downloads.` : ` ${r.error}`;
        }
        render();
    }
    async function saveSchedule(rec, schedule) {
        rec.schedule = schedule && schedule.mode !== 'off' ? schedule : null;
        await DownloadStore.put('projects', rec);
        if (P && P.id === rec.id) P.schedule = rec.schedule;
        await send('grabberSchedule', { id: rec.id });
        render();
    }

    // ---------- offline copy ----------
    const SAFE = (s) => (String(s).replace(/[<>:"\\/|?*\u0000-\u001f]/g, '_').replace(/^[. ]+|[. ]+$/g, '').slice(0, 120) || '_').replace(/^(con|prn|aux|nul|com\d|lpt\d)(?=\.|$)/i, '_$1');
    const decoded = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
    // Address -> path inside the ZIP: host/path, pages end in .html, a query string becomes part of the name.
    function zipPath(url, page) {
        const u = new URL(url);
        const segs = u.pathname.split('/').filter(Boolean).map(s => SAFE(decoded(s)));
        if (page && (u.pathname.endsWith('/') || !segs.length)) segs.push('index.html');
        else if (!segs.length) segs.push('index');
        let last = segs.pop();
        if (u.search) { const q = C.crc32(new TextEncoder().encode(u.search)).toString(36); const dot = last.lastIndexOf('.'); last = dot > 0 ? `${last.slice(0, dot)}_${q}${last.slice(dot)}` : `${last}_${q}`; }
        if (page && !/\.x?html?$/i.test(last)) last += '.html';
        return [SAFE(u.host.replace(/:/g, '_')), ...segs, last].join('/');
    }
    const relPath = (from, to) => {
        const a = from.split('/').slice(0, -1), b = to.split('/');
        let i = 0;
        while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
        return [...a.slice(i).map(() => '..'), ...b.slice(i).map(encodeURIComponent)].join('/') || encodeURIComponent(b[b.length - 1]);
    };
    async function buildMirror() {
        if (view.mirrorBusy) return;
        const pages = [...P.pages.values()].filter(p => p.html && typeof p.status === 'number' && p.status < 400);
        if (!pages.length) { view.message = 'No pages were read yet. Scan the website first.'; return render(); }
        const files = [...P.resources.values()].filter(r => r.embedded || (view.mirrorLinked && r.size != null && r.size <= 50 * 1024 * 1024)).slice(0, 5000);
        // One path per address. Names that differ only in case, or a file named like another's folder, would clash on disk.
        const local = new Map(), used = new Set(), dirs = new Set();
        const place = (url, page) => {
            let p = zipPath(url, page);
            const parents = (x) => x.toLowerCase().split('/').slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join('/'));
            if (parents(p).some(d => used.has(d))) p = [...p.split('/').slice(0, 1), '_more', p.split('/').slice(1).join('_')].join('/');
            for (let i = 2, base = p; used.has(p.toLowerCase()) || dirs.has(p.toLowerCase()); i++) p = base.replace(/(\.[^./]*)?$/, (e) => `_${i}${e}`);
            used.add(p.toLowerCase()); parents(p).forEach(d => dirs.add(d));
            local.set(url, p);
        };
        pages.forEach(p => place(p.url, true));
        files.forEach(r => { if (!local.has(r.url)) place(r.url, false); });
        P.pages.forEach(p => { if (p.to && local.has(p.to) && !local.has(p.url)) local.set(p.url, local.get(p.to)); }); // addresses that redirect to a saved page
        view.mirrorBusy = true; view.message = 'Saving the offline copy…'; render();
        const entries = [], skipped = [];
        let total = 0, done = 0;
        const say = () => { view.message = `Saving the offline copy: ${done} of ${pages.length + files.length}…`; const m = $('sgMirrorMsg'); if (m) m.textContent = view.message; };
        const get = async (url) => {
            if (!robotsRule(url).allowed) throw new Error('robots.txt');
            const res = await fetch(url, { credentials: 'omit', redirect: 'follow', signal: AbortSignal.timeout(20000) });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const len = Number(res.headers.get('content-length'));
            if (len > 50 * 1024 * 1024) throw new Error('larger than 50 MB');
            return new Uint8Array(await res.arrayBuffer());
        };
        const rewrite = (value, base, from) => {
            let abs; try { abs = new URL(value, base); } catch { return value; }
            if (!/^https?:$/.test(abs.protocol)) return value;
            const hash = abs.hash; abs.hash = '';
            const key = X.normalizeUrl(abs.href, abs.href) || abs.href;
            const to = local.get(key) || local.get(abs.href);
            return to ? relPath(from, to) + hash : abs.href + hash;
        };
        const rewriteCss = (css, base, from) => css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (m, q, u) => (/^data:/i.test(u) ? m : `url(${q}${rewrite(u, base, from)}${q})`))
            .replace(/@import\s+(['"])([^'"]+)\1/g, (m, q, u) => `@import ${q}${rewrite(u, base, from)}${q}`);
        const ATTRS = [['a[href], area[href], link[href]', 'href'], ['script[src], img[src], source[src], video[src], audio[src], track[src], embed[src], iframe[src]', 'src'], ['video[poster]', 'poster'], ['object[data]', 'data'], ['img[data-src]', 'data-src']];
        let i = 0;
        await Promise.all([0, 1].map(async () => {
            while (i < files.length) {
                const r = files[i++];
                try {
                    let data = await get(r.url);
                    if (total + data.length > 500 * 1024 * 1024) throw new Error('the copy would be larger than 500 MB');
                    if (r.ext === 'css' || /text\/css/.test(r.mime)) data = new TextEncoder().encode(rewriteCss(new TextDecoder().decode(data), r.url, local.get(r.url)));
                    total += data.length;
                    entries.push({ name: local.get(r.url), data });
                } catch (e) { skipped.push(`${r.url}: ${e.message}`); local.delete(r.url); }
                done++; say();
                await sleep(Math.max(100, P.config.delayMs / 2));
            }
        }));
        for (const p of pages) {
            try {
                const doc = new DOMParser().parseFromString(new TextDecoder().decode(await get(p.url)), 'text/html');
                const from = local.get(p.url);
                const baseHref = doc.querySelector('base[href]')?.getAttribute('href');
                const base = baseHref ? new URL(baseHref, p.url).href : p.url;
                doc.querySelectorAll('base').forEach(b => b.remove());
                for (const [q, attr] of ATTRS) doc.querySelectorAll(q).forEach(el => el.setAttribute(attr, rewrite(el.getAttribute(attr), base, from)));
                doc.querySelectorAll('img[srcset], source[srcset]').forEach(el => el.setAttribute('srcset', el.getAttribute('srcset').split(',').map(s => { const [u, d] = s.trim().split(/\s+/); return u ? [rewrite(u, base, from), d].filter(Boolean).join(' ') : ''; }).filter(Boolean).join(', ')));
                doc.querySelectorAll('style').forEach(s => { s.textContent = rewriteCss(s.textContent, base, from); });
                doc.querySelectorAll('[style]').forEach(el => el.setAttribute('style', rewriteCss(el.getAttribute('style'), base, from)));
                doc.querySelectorAll('link[integrity], script[integrity]').forEach(el => el.removeAttribute('integrity')); // rewritten CSS no longer matches its hash
                entries.push({ name: from, data: new TextEncoder().encode(`<!DOCTYPE html>\n${doc.documentElement.outerHTML}`) });
            } catch (e) { skipped.push(`${p.url}: ${e.message}`); }
            done++; say();
            await sleep(Math.max(100, P.config.delayMs / 2));
        }
        const startPath = local.get(P.config.start) || local.get(pages[0].url);
        const list = pages.filter(p => entries.some(e => e.name === local.get(p.url))).map(p => `<li><a href="${relPath('index.html', local.get(p.url))}">${p.url.replace(/[<>&"]/g, '')}</a></li>`).join('');
        entries.unshift({ name: 'index.html', data: new TextEncoder().encode(`<!DOCTYPE html><meta charset="utf-8"><meta http-equiv="refresh" content="0; url=${relPath('index.html', startPath)}"><title>Offline copy of ${P.name.replace(/[<>&"]/g, '')}</title>`
            + `<p>Offline copy of ${P.config.start.replace(/[<>&"]/g, '')}, saved ${new Date().toLocaleString()} by Marquis.</p><ul>${list}</ul>`) });
        if (skipped.length) entries.push({ name: 'not-saved.txt', data: new TextEncoder().encode(skipped.join('\n')) });
        const blob = new Blob(C.zipStore(entries), { type: 'application/zip' });
        const a = h('a', { href: URL.createObjectURL(blob), download: `${SAFE(P.name)}-offline.zip` });
        a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
        view.mirrorBusy = false;
        view.message = `Offline copy saved: ${entries.length - 1 - (skipped.length ? 1 : 0)} files, ${C.fmtBytes(blob.size)}${skipped.length ? `; ${skipped.length} could not be saved (listed in not-saved.txt)` : ''}. Open index.html in it.`;
        render();
    }

    // ---------- views ----------
    let paintTimer = 0;
    function paint() { // progress numbers, at most 4 times a second
        if (paintTimer) return;
        paintTimer = setTimeout(() => { paintTimer = 0; app.status(); const live = $('sgLive'); if (live) live.replaceChildren(...progress().filter(Boolean)); foundLabel(); }, 250);
    }
    function foundLabel() { // the way to the files, as soon as the scan finds some
        const b = $('sgFound'), k = P ? P.resources.size : 0;
        if (b) { b.hidden = !k; b.lastChild.textContent = `See ${n(k)} found file${k === 1 ? '' : 's'}`; }
    }
    function counts() {
        const pages = [...(P ? P.pages.values() : [])];
        return { visited: pages.filter(p => typeof p.status === 'number' && p.status < 400).length, robots: pages.filter(p => p.status === 'robots').length,
            files: P ? P.resources.size : 0, queued: P ? P.queue.filter(q => !q.css).length : 0, restricted: P ? P.restricted.length : 0, errors: P ? P.errors.length : 0 };
    }
    function status() {
        const c = counts();
        const label = { idle: P ? 'Saved project' : 'Ready', running: 'Scanning…', paused: 'Paused', stopped: 'Stopped', done: 'Finished', capped: 'Page limit reached' }[run.state] || '';
        return P ? `${label} · ${n(c.visited)} pages · ${n(c.files)} files` : label;
    }
    function progress() {
        const c = counts();
        return [h('div', { class: 'shd-tiles' }, tile('bi-file-earmark-text', 'Pages read', n(c.visited), `${n(c.queued)} waiting`), tile('bi-collection', 'Files found', n(c.files), P && P.capped ? 'limit reached' : ''),
            tile('bi-lock', 'Sign-in needed', n(c.restricted), 'pages skipped'), tile('bi-sign-stop', 'Not allowed', n(c.robots), c.errors ? `${n(c.errors)} pages did not open` : 'the website asks not to read them')),
            run.state === 'running' && run.current ? h('div', { class: 'mdl-sub mb-3', text: `Reading ${run.current}` }) : null];
    }

    // Settings fields, shared by the wizard (one step at a time) and an open project (all at once, to edit and resume).
    function fields(c, onDraft) {
        const set = (k, v) => { if (onDraft) onDraft(k, v); };
        const f = {
            start: h('input', { class: 'form-control', type: 'url', value: c.start, placeholder: 'https://example.com/downloads/', 'aria-label': 'Website address', disabled: !!P, onchange: (e) => set('start', e.target.value) }),
            template: sel(Object.entries(TEMPLATES).map(([k, v]) => [k, v[0]]), c.template || 'custom', (v) => { set('template', v); if (onDraft) { Object.assign(wiz.draft, TEMPLATES[v][2]); render(); } }, 'What to find', { disabled: !!P || null }),
            depth: sel([[0, 'Only this page'], [1, '1 link away'], [2, '2 links away'], [3, '3 links away'], [4, '4 links away'], [5, '5 links away']], c.depth, (v) => set('depth', Number(v)), 'Depth'),
            maxPages: h('input', { class: 'form-control form-control-sm', type: 'number', min: '1', max: String(MAX_PAGES), value: String(c.maxPages), 'aria-label': 'Most pages', onchange: (e) => set('maxPages', Number(e.target.value)) }),
            maxFiles: h('input', { class: 'form-control form-control-sm', type: 'number', min: '1', max: String(MAX_RESOURCES), value: String(c.maxFiles || MAX_RESOURCES), 'aria-label': 'Most files', onchange: (e) => set('maxFiles', Number(e.target.value)) }),
            scope: sel([['host', 'This website only'], ['subdomains', 'Also its subdomains (like files.example.com)']], c.scope, (v) => set('scope', v), 'Scope'),
            delay: h('input', { class: 'form-control form-control-sm', type: 'number', min: '250', max: '10000', step: '250', value: String(c.delayMs), 'aria-label': 'Pause between pages (ms)', onchange: (e) => set('delayMs', Number(e.target.value)) }),
            workers: sel([[1, 'One at a time'], [2, 'Two at a time'], [3, 'Three at a time'], [4, 'Four at a time']], c.workers || 2, (v) => set('workers', Number(v)), 'Pages at the same time'),
            include: h('textarea', { class: 'form-control form-control-sm font-monospace', rows: '2', placeholder: '/downloads/', value: c.include.join('\n'), 'aria-label': 'Only pages containing', onchange: (e) => set('include', e.target.value.split('\n')) }),
            exclude: h('textarea', { class: 'form-control form-control-sm font-monospace', rows: '2', placeholder: '*/logout*', value: c.exclude.join('\n'), 'aria-label': 'Skip pages containing', onchange: (e) => set('exclude', e.target.value.split('\n')) }),
            types: Object.keys(TYPE_NAMES).filter(t => t !== 'assets').map(t => h('input', { class: 'form-check-input', type: 'checkbox', value: t, checked: !c.types.length || c.types.includes(t), 'aria-label': TYPE_NAMES[t],
                onchange: () => set('types', f.types.filter(x => x.checked).map(x => x.value)) })),
            assets: h('input', { class: 'form-check-input', type: 'checkbox', role: 'switch', checked: !!c.assets, 'aria-label': 'Page design files (styles, scripts, fonts)', onchange: (e) => set('assets', e.target.checked) }),
            mirror: h('input', { class: 'form-check-input', type: 'checkbox', role: 'switch', checked: !!c.mirror, 'aria-label': 'Offline copy', onchange: (e) => set('mirror', e.target.checked) }),
        };
        const lab = (text, el) => h('div', null, h('label', { class: 'form-label small', text }), el);
        const sections = [
            h('div', { class: 'sg-form' }, h('div', { class: 'sg-grid sg-grid-2 mt-0' }, lab('Website address', f.start), lab('What to find', f.template)),
                h('div', { class: 'small text-body-secondary mt-2', text: TEMPLATES[c.template || 'custom'][1] })),
            h('div', { class: 'sg-form' }, h('div', { class: 'sg-grid sg-grid-2 mt-0' }, lab('How far to follow links', f.depth), lab('Pages to read', f.scope)),
                h('div', { class: 'sg-grid sg-grid-2' }, lab('Only pages with this in the address (one per line, * stands for anything)', f.include), lab('Skip pages with this in the address', f.exclude))),
            h('div', { class: 'sg-form' }, h('div', { class: 'small fw-semibold mb-1', text: 'Kinds of files to list' }),
                h('div', { class: 'sg-types' }, f.types.map(x => h('label', { class: 'form-check' }, x, ' ', TYPE_NAMES[x.value]))),
                h('label', { class: 'form-check form-switch mt-2' }, f.assets, ' Page design files: the styles, scripts, fonts and icons the pages use'),
                h('label', { class: 'form-check form-switch' }, f.mirror, ' Prepare an offline copy: pages you can open later without internet')),
            h('div', { class: 'sg-form' }, h('div', { class: 'sg-grid mt-0' }, lab('Most pages to read', f.maxPages), lab('Most files to list', f.maxFiles), lab('Pause between pages (ms)', f.delay), lab('Pages at the same time', f.workers)),
                h('div', { class: 'small text-body-secondary mt-2', text: 'Marquis follows the website\'s rules for automatic visitors (robots.txt) and never uses your sign-ins or cookies.' })),
        ];
        return { f, sections };
    }

    function crawlArea() {
        const err = h('div', { class: 'shd-form-error', text: run.note });
        if (!P) return wizard(err);
        const { f, sections } = fields(P.config);
        const c = counts(), found = btn(`See ${n(c.files)} found file${c.files === 1 ? '' : 's'}`, () => app.go('site-files'), run.state === 'running' || P.queue.length ? 'btn-outline-secondary' : 'btn-primary', 'bi-collection', { id: 'sgFound', hidden: !c.files });
        const actions = run.state === 'running' ? h('div', { class: 'd-flex flex-wrap gap-2' }, found, btn('Pause', () => pause('paused'), 'btn-outline-secondary', 'bi-pause-fill'), btn('Stop', () => pause('stopped'), 'btn-outline-secondary', 'bi-stop-fill'))
            : h('div', { class: 'd-flex flex-wrap gap-2' }, P.queue.length ? btn('Resume', () => { const r = readConfig(f); P.config = { ...P.config, ...(r.config || {}), start: P.config.start }; crawl(); render(); }, 'btn-primary', 'bi-play-fill') : null, found,
                btn('Scan another website', () => { P = null; run.state = 'idle'; view.chosen.clear(); wiz.step = 0; wiz.draft = defaults(); render(); }, 'btn-outline-secondary', 'bi-plus-lg'));
        const say = { running: 'Looking for files. Keep this page open until the scan is finished.', paused: 'Paused. Choose Resume to continue.', stopped: 'Stopped. Choose Resume to continue.',
            done: c.files ? 'Finished. Choose the files you want to download.' : 'Finished, but no files were found. Choose Scan another website and enter a page closer to the files.',
            capped: `Stopped after ${n(P.config.maxPages)} pages, the most it may read. To go on, raise that number in Advanced settings and choose Resume.` }[run.state] || 'Opened from Saved Projects.';
        const rowsR = [...P.restricted.map(r => [h('span', { class: 'shd-cell-url', title: r.url, text: r.url }), r.why]), ...P.errors.slice(0, 50).map(e => [h('span', { class: 'shd-cell-url', title: e.url, text: e.url }), e.error])];
        return [
            panel(`Scan of ${P.name}`, P.robots && P.robots.policy === 'deny' ? 'This website\'s rules for automatic visitors (robots.txt) could not be read, so Marquis does not scan it. Try again later.' : say, actions,
                h('div', { class: 'shd-panel-body', id: 'sgLive' }, ...progress()), view.message && h('div', { class: 'shd-panel-body small', role: 'status', text: view.message }), err,
                advanced(P.queue.length ? 'Change these, then choose Resume.' : 'What this scan used.', { open: wiz.more, ontoggle: (e) => { wiz.more = e.target.open; } }, h('div', { class: 'sg-sections' }, sections))),
            rowsR.length ? panel('Pages that were skipped', 'Marquis never signs in for you.', null, table(['Page', 'Why'], rowsR, '')) : null
        ];
    }

    // A new scan: the address, what to find and the button. The rest, in steps, under Advanced settings.
    function wizard(err) {
        const STEPS = ['Pages', 'Files', 'Limits', 'Summary'];
        const d = wiz.draft;
        const { f, sections } = fields(d, (k, v) => { d[k] = v; });
        const startNew = async () => {
            const r = readConfig(f);
            d.start = f.start.value; // Enter submits before the field's change event
            if (r.error) { run.note = r.error; return render(); }
            P = newProject(r.config);
            view.chosen.clear(); view.message = '';
            crawl();
            render();
        };
        const review = () => {
            const r = readConfig(f), c = r.config;
            if (r.error) return h('div', { class: 'shd-form-error', text: r.error });
            return h('dl', { class: 'mdl-dl' }, ...[['Website address', c.start], ['What to find', TEMPLATES[c.template][0]], ['Follow links', c.depth ? `Up to ${c.depth} away` : 'Only this page'], ['Pages', c.scope === 'subdomains' ? 'This website and its subdomains' : 'This website only'],
                ['Only / skip', [c.include.join(', '), c.exclude.join(', ')].filter(Boolean).join(' / ') || 'Every page'], ['Files', c.types.length ? c.types.map(t => TYPE_NAMES[t]).join(', ') : 'Every type'],
                ['Page design files', c.assets ? 'Yes' : 'No'], ['Offline copy', c.mirror ? 'Yes (save it from Found Files when the scan is finished)' : 'No'],
                ['Limits', `${c.maxPages} pages, ${n(c.maxFiles)} files, ${c.workers} at the same time, ${c.delayMs} ms between pages`]].flatMap(([k, v]) => [h('dt', { text: k }), h('dd', { text: v })]));
        };
        const main = sections.shift();
        sections.push(h('div', { class: 'sg-form' }, review()));
        sections.forEach((s, i) => { s.hidden = i !== wiz.step; });
        const go = (k) => { wiz.step = Math.min(STEPS.length - 1, Math.max(0, k)); render(); };
        f.start.addEventListener('keydown', (e) => { if (e.key === 'Enter') startNew(); });
        return panel('Scan a website', 'Enter the page where the files are, or a page that links to them.', null, main, err,
            h('div', { class: 'shd-actions' }, btn('Scan website', startNew, 'btn-primary', 'bi-search')),
            advanced('How many pages to read, which pages to skip, kinds of files, speed.', { open: wiz.more, ontoggle: (e) => { wiz.more = e.target.open; } },
                h('ol', { class: 'sg-steps', 'aria-label': 'Advanced settings' }, STEPS.map((s, i) => h('li', { class: i === wiz.step ? 'active' : i < wiz.step ? 'done' : null, 'aria-current': i === wiz.step ? 'step' : null },
                    h('button', { type: 'button', onclick: () => go(i) }, h('span', { class: 'sg-step-n', text: String(i + 1) }), s)))),
                h('div', { class: 'sg-sections' }, sections),
                h('div', { class: 'shd-actions sg-wizard-foot' }, btn('Back', () => go(wiz.step - 1), 'btn-outline-secondary', 'bi-arrow-left', { disabled: wiz.step === 0 || null }),
                    wiz.step < STEPS.length - 1 && btn('Next', () => go(wiz.step + 1), 'btn-outline-secondary', 'bi-arrow-right'))));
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
        const parts = view.folders === 'site' ? [r.host, ...path] : view.folders === 'type' ? [P.name, r.type === 'assets' ? 'Page assets' : TYPE_NAMES[r.type] || 'Other files'] : [P.name];
        return C.safeSubdir(['Site Grabber', ...parts].join('/'));
    }
    async function downloadChosen() {
        if (!(await app.allow())) return;
        const list = [...P.resources.values()].filter(r => view.chosen.has(r.key));
        if (!list.length) { view.message = 'Choose at least one file.'; return render(); }
        view.message = `Adding ${list.length}…`; render();
        const r = await send('addMany', { reqs: list.map(x => ({ url: x.url, referrer: x.from[0] || P.config.start, subdir: subdirFor(x), size: x.size, mime: x.mime })), common: { queueId: view.queue, source: 'grabber', duplicate: 'skip', noProbe: true } });
        view.message = r.ok ? `Added ${r.added} to My Downloads${r.skipped.length ? `; skipped ${r.skipped.length} (already in the list or not downloadable)` : ''}.` : r.error;
        render();
    }
    const saveText = (text, type, name) => { const a = h('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); };
    function exportList(kind, list) {
        const rows = list.map(r => ({ url: r.url, file: r.filename, type: TYPE_NAMES[r.type], host: r.host, size: r.size ?? '', mime: r.mime, foundOn: r.from[0] || '' }));
        const cell = (v) => { const s = String(v ?? ''); const safe = /^[=+\-@]/.test(s) ? `'${s}` : s; return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe; };
        const text = kind === 'json' ? JSON.stringify({ site: P.config.start, exported: new Date().toISOString(), files: rows }, null, 1)
            : [Object.keys(rows[0] || { url: 1 }).join(','), ...rows.map(r => Object.values(r).map(cell).join(','))].join('\n');
        saveText(text, kind === 'json' ? 'application/json' : 'text/csv', `site-grabber-${P.name}.${kind}`);
    }

    function filesArea() {
        if (!P || !P.resources.size) return panel('No files yet', run.state === 'running' ? 'Files appear here as soon as the scan finds them.' : 'Scan a website first, or open a saved project.', btn('Scan Website', () => app.go('site-crawl'), 'btn-primary', 'bi-search'), body(empty('Nothing found yet.', 'bi-collection')));
        const all = [...P.resources.values()];
        const byType = new Map(), exts = new Set(), hosts = new Set();
        all.forEach(r => { byType.set(r.type, (byType.get(r.type) || 0) + 1); if (r.ext) exts.add(r.ext); hosts.add(r.host); });
        const list = filtered();
        const shown = list.slice(0, view.limit);
        const chosenCount = h('strong', { class: 'small', text: `${n(view.chosen.size)} chosen` });
        const dlLabel = () => (view.chosen.size ? `Download ${n(view.chosen.size)} chosen` : 'Download chosen files');
        const dlBtn = btn(dlLabel(), downloadChosen, 'btn-primary', 'bi-download');
        const recount = () => { chosenCount.textContent = `${n(view.chosen.size)} chosen`; dlBtn.lastChild.textContent = dlLabel(); };
        const allBox = h('input', { class: 'form-check-input', type: 'checkbox', 'aria-label': 'Choose all shown', checked: shown.length > 0 && shown.every(r => view.chosen.has(r.key)),
            onchange: (e) => { list.forEach(r => (e.target.checked ? view.chosen.add(r.key) : view.chosen.delete(r.key))); render(); } });
        const trs = shown.map(r => h('tr', null,
            h('td', { class: 'mdl-check' }, h('input', { class: 'form-check-input', type: 'checkbox', 'aria-label': `Choose ${r.filename}`, checked: view.chosen.has(r.key),
                onchange: (e) => { e.target.checked ? view.chosen.add(r.key) : view.chosen.delete(r.key); recount(); } })),
            h('td', { class: 'mdl-name-cell' }, h('div', { class: 'mdl-name-text' }, h('span', { class: 'mdl-file', title: r.url, text: r.filename }), h('span', { class: 'mdl-sub', title: r.url, text: r.url }))),
            h('td', null, h('span', { class: 'shd-tag', text: r.ext || TYPE_NAMES[r.type] })), h('td', { class: 'mdl-size', text: r.size != null ? C.fmtBytes(r.size) : (r.status === 0 || r.status >= 400 ? 'Not available' : '') }),
            h('td', null, h('span', { class: 'mdl-sub', title: r.from.join('\n'), text: r.seen > 1 ? `${r.seen} places` : 'one page' }))));
        const filter = (k) => (v) => { view[k] = v; view.limit = 300; render(); };
        const htmlPages = [...P.pages.values()].filter(p => p.html).length;
        return [
            h('div', { class: 'mdl-filters mb-2' }, h('div', { class: 'btn-group btn-group-sm flex-wrap', role: 'group', 'aria-label': 'File types' },
                [['', 'All', all.length], ...Object.keys(TYPE_NAMES).filter(t => byType.has(t)).map(t => [t, TYPE_NAMES[t], byType.get(t)])].map(([t, label, c]) =>
                    h('button', { type: 'button', class: `btn btn-outline-secondary${view.type === t ? ' active' : ''}`, 'aria-pressed': String(view.type === t), onclick: () => filter('type')(t) }, label, h('span', { class: 'mdl-count', text: n(c) }))))),
            h('section', { class: 'card bg-body-tertiary border shd-panel' },
                h('div', { class: 'mdl-filters' },
                    h('input', { class: 'form-control form-control-sm mdl-search', type: 'search', placeholder: 'Search by name', title: 'Part of the name or address (* stands for anything)', 'aria-label': 'Address pattern', value: view.pattern, onchange: (e) => filter('pattern')(e.target.value.trim()) }),
                    h('span', { class: 'small text-body-secondary', text: `${n(list.length)} shown of ${n(all.length)}` }), h('span', { class: 'mdl-toolbar-gap' }), chosenCount, dlBtn),
                view.message && h('div', { class: 'shd-note' }, h('span', { role: 'status', text: view.message })),
                advanced('Filter by size or website, choose folders, save the list.', { open: wiz.filters, ontoggle: (e) => { wiz.filters = e.target.open; } },
                    h('div', { class: 'mdl-filters' },
                        ctl(sel([['', 'Any file ending'], ...[...exts].sort().map(e => [e, `.${e}`])], view.ext, filter('ext'), 'Extension'), '9rem'),
                        ctl(sel([['', 'Any website'], ...[...hosts].sort().map(x => [x, x])], view.host, filter('host'), 'Host'), '12rem'),
                        h('input', { class: 'form-control form-control-sm sg-kb', type: 'number', min: '0', placeholder: 'Min KB', 'aria-label': 'Smallest size in KB', value: view.minKB, onchange: (e) => filter('minKB')(e.target.value) }),
                        h('input', { class: 'form-control form-control-sm sg-kb', type: 'number', min: '0', placeholder: 'Max KB', 'aria-label': 'Largest size in KB', value: view.maxKB, onchange: (e) => filter('maxKB')(e.target.value) }),
                        view.checking ? btn('Stop checking', () => { view.checking = false; }, 'btn-outline-secondary', 'bi-stop-fill')
                            : btn('Check sizes', () => checkSizes(list), 'btn-outline-secondary', 'bi-rulers', { title: 'Asks the website how large each shown file is. Nothing is downloaded.' })),
                    (view.minKB || view.maxKB) && !all.some(r => r.size != null) ? h('div', { class: 'shd-note' }, h('span', { text: 'File sizes are not known yet. Choose Check sizes first.' })) : null,
                    h('div', { class: 'shd-actions' },
                        ctl(sel([['site', 'Folders like the website'], ['type', 'One folder per kind of file'], ['flat', 'One folder']], view.folders, (v) => { view.folders = v; }, 'Folders'), '14rem'),
                        ctl(sel(app.queues().map(q => [q.id, `${q.name} queue`]), view.queue, (v) => { view.queue = v; }, 'Queue'), '11rem'),
                        btn('Save list as spreadsheet (CSV)', () => exportList('csv', list), 'btn-outline-secondary', 'bi-filetype-csv'), btn('Save list as JSON', () => exportList('json', list), 'btn-outline-secondary', 'bi-filetype-json'))),
                trs.length ? h('div', { class: 'shd-table-wrap' }, h('table', { class: 'table shd-table mdl-table sg-files' },
                    h('thead', null, h('tr', null, h('th', { scope: 'col', class: 'mdl-check' }, allBox), ...['File', 'Type', 'Size', 'Found on'].map(t => h('th', { scope: 'col', text: t })))),
                    h('tbody', null, trs))) : body(empty('No file matches. Choose All, or clear the search and filters.')),
                list.length > shown.length && h('div', { class: 'shd-actions' }, btn('Show more', () => { view.limit += 300; render(); }))),
            panel('Offline copy', `Save the ${n(htmlPages)} page${htmlPages === 1 ? '' : 's'} Marquis read as one ZIP file. Open index.html in it to read them without internet.`,
                view.mirrorBusy ? h('span', { class: 'small', id: 'sgMirrorMsg', role: 'status', text: view.message }) : btn('Save offline copy (ZIP)', buildMirror, P.config.mirror ? 'btn-primary' : 'btn-outline-secondary', 'bi-file-zip', { disabled: !htmlPages || run.state === 'running' || null }),
                h('div', { class: 'shd-panel-body' },
                    h('label', { class: 'form-check mb-1' }, h('input', { class: 'form-check-input', type: 'checkbox', checked: view.mirrorLinked, onchange: (e) => { view.mirrorLinked = e.target.checked; } }),
                        ' Also include the files the pages link to (choose Check sizes first; up to 50 MB each)'),
                    h('div', { class: 'small text-body-secondary', text: P.config.assets ? 'Pictures and page design are included.' : 'This copy will have pictures but plain text pages. For the full design, scan again and choose "Whole pages to read offline".' })))
        ];
    }

    async function projectsArea() {
        const list = (await DownloadStore.all('projects')).sort((a, b) => b.updatedAt - a.updatedAt);
        const scheduleCell = (p) => {
            const sc = p.schedule || { mode: 'off', time: '03:00', date: '', autoDownload: false, queue: 'main' };
            const mode = sel([['off', 'Not scheduled'], ['daily', 'Every day'], ['once', 'Once']], sc.mode, (v) => saveSchedule(p, { ...sc, mode: v }), `Schedule ${p.name}`);
            return h('div', { class: 'sg-sched' }, mode,
                sc.mode === 'once' && h('input', { type: 'date', class: 'form-control form-control-sm', value: sc.date, 'aria-label': `Date for ${p.name}`, onchange: (e) => saveSchedule(p, { ...sc, date: e.target.value }) }),
                sc.mode !== 'off' && h('input', { type: 'time', class: 'form-control form-control-sm', value: sc.time, 'aria-label': `Time for ${p.name}`, onchange: (e) => saveSchedule(p, { ...sc, time: e.target.value }) }),
                sc.mode !== 'off' && h('label', { class: 'form-check small mb-0' }, h('input', { class: 'form-check-input', type: 'checkbox', checked: !!sc.autoDownload, 'aria-label': `Download new files of ${p.name}`,
                    onchange: (e) => saveSchedule(p, { ...sc, autoDownload: e.target.checked }) }), ' download new files'));
        };
        return [panel('Saved projects', 'Open a project to see its files or continue the scan. A project can also scan again by itself while your browser is open.',
            P ? btn('Save this project', async () => { await saveProject(); render(); }, 'btn-primary', 'bi-save') : null,
            table(['Project', 'Pages', 'Files', 'Saved', 'Run again', ''], list.map(p => [h('div', { class: 'mdl-name-text' }, h('span', { class: 'mdl-file', text: p.name }), h('span', { class: 'mdl-sub', text: p.config.start })),
                n((p.pages || []).length), n((p.resources || []).length), when(p.updatedAt), scheduleCell(p),
                h('div', { class: 'mdl-actions' }, btn('Open', () => { if (run.state === 'running') pause('paused'); P = revive(p); run.state = 'idle'; view.chosen.clear(); app.go('site-files'); }, 'btn-outline-secondary', 'bi-folder2-open'),
                    iconBtn(`Duplicate ${p.name}`, 'bi-copy', async () => { const copy = { ...newProject(p.config), name: `${p.name} (copy)` }; await DownloadStore.put('projects', serialize(copy)); render(); }),
                    iconBtn(`Save ${p.name} as a file`, 'bi-box-arrow-down', () => saveText(JSON.stringify({ marquisSiteGrabber: 1, ...p, schedule: undefined }, null, 1), 'application/json', `site-grabber-project-${SAFE(p.name)}.json`)),
                    twoStep('Delete', async () => { await saveSchedule(p, null); await DownloadStore.del('projects', p.id); if (P && P.id === p.id) P = null; render(); }))]), 'No saved projects yet. Every scan is saved here by itself.')),
        panel('Open a project file', 'A project someone saved from Marquis as a file.', null,
            h('div', { class: 'shd-panel-body' }, h('input', { type: 'file', accept: '.json,application/json', class: 'form-control form-control-sm', 'aria-label': 'Project file', onchange: async (e) => {
                const file = e.target.files[0];
                if (!file || file.size > 50 * 1024 * 1024) return;
                try {
                    await DownloadStore.put('projects', serialize(fromFile(JSON.parse(await file.text()))));
                    view.message = ''; render();
                } catch (x) { view.message = x.message; render(); }
            } }), view.message && h('div', { class: 'small mt-2', role: 'status', text: view.message })))];
    }

    // A new crawl of this address ("Grab files from this site"). Returns why not, or ''.
    function begin(url) {
        if (run.state === 'running') return 'A scan is running. Pause or stop it before starting another.';
        saveProject();
        P = null; run.state = 'idle'; view.chosen.clear(); view.message = '';
        wiz.step = 0; wiz.draft = { ...defaults(), start: C.checkUrl(url).url || '' };
        return '';
    }
    addEventListener('beforeunload', () => { if (P && run.state === 'running') saveProject(); });
    return { mount: (page) => { app = page; }, crawl: crawlArea, files: filesArea, projects: projectsArea, status, begin, runProject: startScheduled, count: () => (P ? P.resources.size : 0), running: () => run.state === 'running' };
})();
