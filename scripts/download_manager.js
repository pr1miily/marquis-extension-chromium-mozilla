// Marquis Download Manager page (download_manager.html): Downloads, Media Grabber, Site Grabber (its views come from
// site_grabber.js), Queues, Categories, Insights, Settings, plus the
// link picker (#pick=<key>, filled by the right-click "Choose links" actions) and adding by address, clipboard or
// drag and drop. It shows what the worker's DownloadService reports and sends every change back to it; it never
// starts a download itself. Strings from pages and servers are set as text (MarquisUI.h).
(() => {
    const { h, icon, btn, iconBtn, sw, sel, ctl, row, panel, body, advanced, empty, table, tile, rank, chart, twoStep, n, when } = MarquisUI;
    const C = DownloadCore;
    const $ = (id) => document.getElementById(id);
    const send = (op, extra = {}) => chrome.runtime.sendMessage({ action: 'dl', op, ...extra }).catch(e => ({ ok: false, error: e.message }));
    const S = { jobs: new Map(), queues: [], categories: [], settings: C.DEFAULT_SETTINGS, permissions: {}, native: { status: 'absent' }, ready: false, stats: [] };
    const view = { status: 'all', q: '', category: '', queue: '', selected: new Set(), open: null, limit: 200, addOpen: false, addText: '', addSource: 'manual', addResult: null, pick: null, notice: null };
    const STATUS = { active: 'Downloading', queued: 'Waiting', scheduled: 'Scheduled', paused: 'Paused', completed: 'Completed', failed: 'Failed', canceled: 'Cancelled' };
    const TONE = { active: 'info', queued: 'muted', scheduled: 'muted', paused: 'warning', completed: 'success', failed: 'danger', canceled: 'muted' };
    const live = (j) => ['queued', 'scheduled', 'active', 'paused'].includes(j.status);
    const cat = (id) => S.categories.find(c => c.id === id) || { name: 'Other', icon: 'bi-file-earmark' };
    const qname = (id) => (S.queues.find(q => q.id === id) || { name: id }).name;
    const pct = (j) => (j.size ? Math.min(100, Math.floor((j.received / j.size) * 100)) : null);

    // ---------- live connection ----------
    let port = null;
    function connect() {
        port = chrome.runtime.connect({ name: 'downloads' });
        port.onMessage.addListener(onPort);
        port.onDisconnect.addListener(() => { port = null; setTimeout(connect, 1000); }); // the worker restarted
    }
    function onPort(m) {
        if (m.type === 'snapshot') {
            S.jobs = new Map(m.jobs.map(j => [j.id, j]));
            Object.assign(S, { queues: m.queues, categories: m.categories, settings: m.settings, permissions: m.permissions || {}, native: m.native || S.native, ready: true });
            render();
            if (view.info) { const r = view.info; view.info = null; openInfo(r); }
        } else if (m.type === 'jobs') {
            for (const j of m.jobs) {
                const old = S.jobs.get(j.id);
                S.jobs.set(j.id, j);
                if (old && old.status !== 'completed' && j.status === 'completed' && S.settings.sound) chime();
            }
            onJobs(m.jobs);
        } else if (m.type === 'removed') { m.ids.forEach(id => S.jobs.delete(id)); scheduleRender(); }
        else if (m.type === 'state') { Object.assign(S, { queues: m.queues, categories: m.categories, settings: m.settings }); scheduleRender(); }
        else if (m.type === 'permissions' || m.type === 'native') refresh();
    }
    async function refresh() {
        const s = await send('snapshot');
        if (s && s.ok) onPort({ type: 'snapshot', ...s });
    }
    // A short tone from this page when a download completes (the worker cannot play sound).
    function chime() {
        try {
            const ctx = new AudioContext(), o = ctx.createOscillator(), g = ctx.createGain();
            o.frequency.value = 880; g.gain.setValueAtTime(0.08, ctx.currentTime); g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.35);
            o.connect(g).connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.35); o.onended = () => ctx.close();
        } catch { /* no audio device */ }
    }

    // ---------- rendering ----------
    let renderTimer = 0;
    const typing = () => { const a = document.activeElement; return a && $('dmMain').contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && a.type !== 'checkbox' && a.type !== 'radio'; };
    function scheduleRender() {
        if (inGrabber()) return sidebar(); // its views hold what the user is typing and follow the crawl, not the download list
        clearTimeout(renderTimer);
        renderTimer = setTimeout(() => { if (typing()) return scheduleRender(); render(); }, 300);
    }
    const AREAS = [
        ['downloads', 'My Downloads', 'bi-download', downloads, 'Everything you downloaded, or are downloading, with Marquis.'],
        ['media', 'Videos & Audio', 'bi-film', media, 'See which videos and audio on an open page can be downloaded.'],
        ['site-crawl', 'Scan Website', 'bi-search', () => SiteGrabber.crawl(), 'Marquis reads a website\'s public pages and lists the files it finds. Nothing is downloaded until you choose.', 'Find Website Files'],
        ['site-files', 'Found Files', 'bi-collection', () => SiteGrabber.files(), 'Choose the files you want, then download them.', 'Find Website Files'],
        ['site-projects', 'Saved Projects', 'bi-folder2', () => SiteGrabber.projects(), 'Website scans saved on this device. Open one to see its files or to continue it.', 'Find Website Files'],
        ['queues', 'Download Queues', 'bi-list-ol', queues, 'Downloads wait in a queue and start in order. Choose how many run at once, and when.'],
        ['categories', 'Categories', 'bi-folder2', categories, 'How files are sorted, and the folder each kind is saved in.'],
        ['insights', 'Statistics', 'bi-bar-chart', insights, 'How much you downloaded with Marquis. Counted on this device only.'],
        ['settings', 'Settings', 'bi-sliders', settings, 'How Marquis downloads, what it adds to web pages, and when it notifies you.'],
    ];
    const current = () => AREAS.find(a => a[0] === location.hash.slice(1).split('=')[0]) || AREAS[0];
    const inGrabber = () => current()[0].startsWith('site-');

    function sidebar() {
        const all = [...S.jobs.values()];
        const act = all.filter(j => j.status === 'active').length, queued = all.filter(j => j.status === 'queued').length;
        $('dmBrand').className = `shd-brand shd-tone-${act ? 'on' : 'off'}`;
        $('dmState').textContent = !S.permissions.downloads ? 'Not allowed yet' : act ? `${act} downloading${queued ? ` · ${queued} waiting` : ''}` : queued ? `${queued} waiting` : 'Nothing downloading';
        const [id] = current();
        const tags = { downloads: act, 'site-files': SiteGrabber.count() };
        $('dmNav').replaceChildren(...AREAS.flatMap(([aid, label, ic, , , group], i) => [
            group && group !== AREAS[i - 1][5] && h('a', { class: 'mdl-nav-group', href: `#${aid}` }, icon('bi-diagram-3'), group),
            h('a', { class: [aid === id && 'active', group && 'mdl-nav-sub'].filter(Boolean).join(' ') || null, href: `#${aid}`, 'aria-current': aid === id ? 'page' : null, 'aria-label': group ? `${group}: ${label}` : null },
                icon(ic), label, tags[aid] ? h('span', { class: 'shd-tag ms-auto', text: n(tags[aid]) }) : null)]).filter(Boolean));
        const crawl = $('sgState');
        if (crawl) crawl.textContent = SiteGrabber.status();
        const native = S.native.status === 'connected';
        $('dmFoot').replaceChildren(icon('bi-lock'), ' Your download list stays on this device. ',
            h('div', { class: 'mt-1' }, icon(native ? 'bi-cpu' : 'bi-globe2'), native ? ' Download engine connected' : ' Downloads use your browser'));
    }

    async function render() {
        if (!S.ready) return;
        try {
            sidebar();
            const [, title, , fn, desc, group] = current();
            const content = await fn();
            const keepScroll = scrollY;
            $('dmMain').replaceChildren(h('div', { class: `shd-main-inner${current()[0] === 'downloads' ? ' mdl-wide' : ''}` },
                h('header', { class: 'shd-head' }, h('h1', { text: title }), h('p', { text: desc }), group && h('div', { class: 'mdl-sub', id: 'sgState', text: SiteGrabber.status() })),
                h('div', { id: 'dmNotice', class: view.notice ? `mdl-notice mdl-tone-${view.notice.tone}` : 'mdl-notice', role: 'status', hidden: !view.notice, text: view.notice ? view.notice.text : '' }), ...[content].flat()));
            if (window.MarquisFloat) MarquisFloat.enhanceAll(document);
            scrollTo(0, keepScroll);
        } catch (err) {
            $('dmMain').replaceChildren(h('div', { class: 'alert alert-danger m-3', text: `Could not show this page: ${err.message}` }));
        }
    }

    // ---------- Downloads ----------
    const rows = new Map(); // job id -> { tr, refs } for in-place progress updates
    function matches(j) {
        if (view.status !== 'all' && !(view.status === j.status || (view.status === 'queued' && j.status === 'scheduled') || (view.status === 'failed' && j.status === 'canceled'))) return false;
        if (view.category && j.category !== view.category) return false;
        if (view.queue && j.queueId !== view.queue) return false;
        const q = view.q.trim().toLowerCase();
        return !q || `${j.filename} ${j.site} ${j.url} ${j.description}`.toLowerCase().includes(q);
    }
    // Columns of the list: chosen, ordered and sorted by the user (Settings ui.columns / ui.sort, saved in the worker).
    const avgSpeed = (j) => { const end = j.completedAt || (j.status === 'active' ? Date.now() : 0); return j.startedAt && end > j.startedAt && j.received ? j.received / ((end - j.startedAt) / 1000) : 0; };
    const ORDER = { active: 0, paused: 1, queued: 2, scheduled: 3, failed: 4, canceled: 5, completed: 6 };
    // The browser says whether it can continue a download only once that download has stopped.
    const unknownResume = (j) => j.backend !== 'native' && !j.resume.canResume && ['queued', 'active'].includes(j.status);
    const COLS = {
        name: { label: 'Name', sort: j => j.filename.toLowerCase(), cell: j => nameCell(j) },
        type: { label: 'Type', sort: j => j.ext, cell: j => (j.ext || '').toUpperCase() },
        category: { label: 'Category', sort: j => cat(j.category).name, cell: j => cat(j.category).name },
        status: { label: 'Status', sort: j => ORDER[j.status], cell: j => statusCell(j), live: true },
        progress: { label: 'Progress', sort: j => pct(j) ?? -1, cell: j => progressCell(j), live: true },
        percent: { label: '%', sort: j => pct(j) ?? -1, cell: j => (pct(j) == null ? '' : `${pct(j)}%`), live: true },
        bytes: { label: 'Downloaded', sort: j => j.received, cell: j => C.fmtBytes(j.received) || '0 B', live: true },
        size: { label: 'Size', sort: j => j.size ?? -1, cell: j => sizeText(j), live: true },
        speed: { label: 'Speed', sort: j => (j.status === 'active' ? j.speed : 0), cell: j => (j.status === 'active' ? C.fmtSpeed(j.speed) : ''), live: true },
        avgSpeed: { label: 'Average speed', sort: j => avgSpeed(j), cell: j => C.fmtSpeed(avgSpeed(j)), live: true },
        eta: { label: 'Time left', sort: j => (j.status === 'active' && j.eta != null ? j.eta : Infinity), cell: j => (j.status === 'active' && j.eta != null ? C.fmtEta(j.eta) : ''), live: true },
        connections: { label: 'Connections', sort: j => j.connections || 0, cell: j => (j.status === 'active' ? String(j.backend === 'browser' ? 1 : j.connections || 0) : ''), live: true },
        site: { label: 'Site', sort: j => j.site, cell: j => j.site },
        queue: { label: 'Queue', sort: j => qname(j.queueId), cell: j => qname(j.queueId) },
        added: { label: 'Added', sort: j => j.createdAt, cell: j => when(j.createdAt) },
        completed: { label: 'Finished', sort: j => j.completedAt || 0, cell: j => when(j.completedAt), live: true },
        location: { label: 'Saved as', sort: j => j.path, cell: j => h('span', { class: 'mdl-cell-path', title: j.path, text: j.path }), live: true },
        resume: { label: 'Can resume', sort: j => (j.resume.canResume ? 1 : 0), cell: j => (j.status === 'completed' || unknownResume(j) ? '' : j.resume.canResume ? 'Yes' : 'No'), live: true },
        checksum: { label: 'File check', sort: j => (j.checksum?.verified === true ? 2 : j.checksum?.actual ? 1 : 0), cell: j => (j.checksum?.verified === true ? 'Matches' : j.checksum?.verified === false ? 'Mismatch' : j.checksum?.actual ? 'Computed' : ''), live: true },
        backend: { label: 'Downloaded by', sort: j => j.backend, cell: j => (j.backend === 'native' ? 'Engine' : 'Browser') },
    };
    const columns = () => (S.settings.ui?.columns || ['name', 'size', 'progress', 'speed', 'eta', 'status']).filter(c => COLS[c]);
    function sorted(list) {
        if (view.status === 'queued') return list.sort((a, b) => (b.priority - a.priority) || (a.position ?? a.createdAt) - (b.position ?? b.createdAt));
        const { key, dir } = S.settings.ui?.sort || { key: 'added', dir: 'desc' };
        const f = (COLS[key] || COLS.added).sort, m = dir === 'asc' ? 1 : -1;
        return list.sort((a, b) => { const x = f(a), y = f(b); return (x < y ? -1 : x > y ? 1 : 0) * m || (b.createdAt - a.createdAt); });
    }
    const saveUi = (ui) => send('setSettings', { patch: { ui: { ...S.settings.ui, ...ui } } });

    function permissionPanel() {
        return panel('Allow Marquis to manage downloads', 'Your browser asks once. You can take the permission back in Settings at any time.', null,
            body(h('div', { class: 'd-flex flex-wrap align-items-center gap-2' },
                btn('Allow downloads', async () => {
                    const ok = await chrome.permissions.request({ permissions: ['downloads'] }).catch(() => false);
                    if (ok) await send('permissionsChanged');
                    await refresh();
                }, 'btn-primary', 'bi-check2'),
                h('span', { class: 'small text-body-secondary', text: 'Needed to start, pause and resume downloads. Nothing is sent anywhere.' }))));
    }

    // First use: one offer to add the downloads websites start, with the browser's permission asked from that click.
    // Shown until it is answered (settings.intercept.asked); "Not now" or a refused permission is never asked again here.
    function captureOffer() {
        const ic = S.settings.intercept, P = S.permissions;
        if (ic.asked) return null;
        const answer = (patch) => send('setSettings', { patch: { intercept: { ...patch, asked: true } } }).then(refresh);
        if (P.downloads && ic.enabled) {
            return panel('Downloads from websites now appear here', 'Each one shows its progress in this list. Your browser still downloads the file and lists it too.', null,
                body(h('div', { class: 'd-flex flex-wrap gap-2' }, btn('OK', () => answer({}), 'btn-primary'), btn('Turn this off', () => answer({ enabled: false })))));
        }
        const turnOn = async () => {
            const ok = P.downloads || await chrome.permissions.request({ permissions: ['downloads'] }).catch(() => false);
            await send('setSettings', { patch: { intercept: ok ? { enabled: true, asked: true } : { asked: true } } });
            if (ok) await send('permissionsChanged');
            else flash('Your browser did not give the permission, so nothing is added automatically. You can allow it later in Settings.');
            await refresh();
        };
        return panel('Add the files you download from websites', 'They appear in this list with their progress. Your browser still downloads them. Never in private windows.', null,
            body(h('div', { class: 'd-flex flex-wrap align-items-center gap-2' }, btn('Turn on', turnOn, 'btn-primary', 'bi-check2'), btn('Not now', () => answer({ enabled: false })),
                !P.downloads && h('span', { class: 'small text-body-secondary', text: 'Your browser asks for permission to manage downloads.' }))));
    }

    function statusBar() {
        const all = [...S.jobs.values()];
        const count = (s) => all.filter(j => s === 'all' || j.status === s || (s === 'queued' && j.status === 'scheduled') || (s === 'failed' && j.status === 'canceled')).length;
        const tabs = [['all', 'All'], ['active', 'Active'], ['queued', 'Waiting'], ['paused', 'Paused'], ['completed', 'Completed'], ['failed', 'Failed']];
        return h('div', { class: 'mdl-filters' },
            h('div', { class: 'btn-group btn-group-sm flex-wrap', role: 'group', 'aria-label': 'Show downloads' }, tabs.map(([s, label]) =>
                h('button', { type: 'button', class: `btn btn-outline-secondary${view.status === s ? ' active' : ''}`, 'aria-pressed': String(view.status === s), onclick: () => { view.status = s; view.limit = 200; render(); } },
                    label, h('span', { class: 'mdl-count', text: String(count(s)) })))),
            h('input', { class: 'form-control form-control-sm mdl-search', type: 'search', placeholder: 'Search downloads', 'aria-label': 'Search downloads', value: view.q,
                oninput: (e) => { view.q = e.target.value; clearTimeout(statusBar.t); statusBar.t = setTimeout(renderList, 200); } }),
            S.settings.ui?.tree === false && ctl(sel([['', 'All categories'], ...S.categories.map(c => [c.id, c.name])], view.category, (v) => { view.category = v; render(); }, 'Category'), '10rem'),
            S.settings.ui?.tree === false && ctl(sel([['', 'All queues'], ...S.queues.map(q => [q.id, q.name])], view.queue, (v) => { view.queue = v; render(); }, 'Queue'), '9rem'));
    }

    function actions(j) {
        const a = [];
        const c = (label, ic, cmd) => iconBtn(label, ic, async () => { const r = await send('control', { id: j.id, cmd }); if (!r.ok) flash(r.error); });
        if (j.status === 'active') a.push(c('Pause', 'bi-pause-fill', 'pause'));
        if (j.status === 'paused' || (j.status === 'failed' && j.resume && j.resume.canResume)) a.push(c('Resume', 'bi-play-fill', 'resume'));
        if (j.status === 'failed' || j.status === 'canceled') a.push(c(j.backend === 'native' ? 'Try again (continues where it stopped when that is safe)' : 'Try again from the start', 'bi-arrow-clockwise', 'retry'));
        if (live(j)) a.push(c('Cancel', 'bi-slash-circle', 'cancel'));
        if (j.status === 'completed' && j.backend === 'browser' && j.browserId != null) {
            if (j.category !== 'programs') a.push(iconBtn('Open file', 'bi-box-arrow-up-right', () => openFile(j)));
            a.push(c('Show in folder', 'bi-folder2-open', 'show'));
        }
        if (j.status === 'completed' && j.backend === 'native') a.push(c('Show in folder', 'bi-folder2-open', 'show'));
        if (!live(j)) a.push(c('Remove from list (the file stays)', 'bi-x-lg', 'remove'));
        return h('div', { class: 'mdl-actions' }, a);
    }

    // Opening a file needs "downloads.open", asked for on the first click (the browser needs that click).
    async function openFile(j) {
        try {
            // Firefox accepts the request only before the handler's first await; granted already = true, no prompt.
            if (!(await chrome.permissions.request({ permissions: ['downloads.open'] }))) return flash('Opening files was not allowed.');
            await chrome.downloads.open(j.browserId);
        } catch (e) { flash(e.message); }
    }

    function progressCell(j) {
        const p = pct(j);
        if (j.status === 'completed') return h('span', { class: 'small text-body-secondary', title: when(j.completedAt), text: new Date(j.completedAt).toLocaleDateString() });
        if ((!live(j) && j.status !== 'failed') || ((j.status === 'queued' || j.status === 'failed') && !j.received)) return h('span', { class: 'small text-body-secondary', text: j.status === 'queued' ? 'Waiting' : '' });
        return h('div', { class: 'mdl-progress-wrap' },
            h('div', { class: `mdl-progress mdl-tone-${TONE[j.status]}`, role: 'progressbar', 'aria-label': `${j.filename} progress`, 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': p == null ? null : String(p) },
                h('div', { class: `mdl-progress-bar${p == null && j.status === 'active' ? ' mdl-indeterminate' : ''}`, style: `width:${p == null ? (j.status === 'active' ? 30 : 0) : p}%` })),
            h('span', { class: 'mdl-pct', text: p == null ? (j.received ? C.fmtBytes(j.received) : '') : `${p}%` }));
    }
    const sizeText = (j) => (live(j) && j.received && j.size ? `${C.fmtBytes(j.received)} of ${C.fmtBytes(j.size)}` : C.fmtBytes(j.size) || (j.received ? C.fmtBytes(j.received) : 'Unknown'));
    const statusCell = (j) => h('div', null, h('span', { class: `mdl-status mdl-tone-${TONE[j.status]}`, text: STATUS[j.status] }),
        j.status === 'active' && h('div', { class: 'mdl-sub', text: [!columns().includes('speed') && C.fmtSpeed(j.speed), !columns().includes('eta') && j.eta != null ? `${C.fmtEta(j.eta)} left` : ''].filter(Boolean).join(' · ') }),
        j.status === 'active' && j.safetyHold && h('div', { class: 'mdl-sub text-warning-emphasis', text: 'Held by the browser\'s safety check: keep or delete it in the browser\'s downloads list' }),
        j.pausedBy === 'quota' && j.status === 'paused' && h('div', { class: 'mdl-sub', text: 'Download limit reached' }),
        j.status === 'failed' && j.error && h('div', { class: 'mdl-sub text-danger-emphasis', title: j.error.message, text: j.error.message }));

    function nameCell(j) {
        const c = cat(j.category);
        return h('button', { type: 'button', class: 'mdl-name', 'aria-expanded': String(view.open === j.id), onclick: () => { view.open = view.open === j.id ? null : j.id; renderList(); } },
            h('span', { class: 'mdl-file-icon' }, icon(c.icon || 'bi-file-earmark')),
            h('span', { class: 'mdl-name-text' }, h('span', { class: 'mdl-file', title: j.filename, text: j.filename }),
                h('span', { class: 'mdl-sub', text: [j.site, via(j), j.warning ? 'Check details' : null].filter(Boolean).join(' · ') })));
    }
    // Who moves the bytes. A captured download stays the browser's unless the engine really took it over.
    function via(j) {
        if (j.takeover === 'pending') return 'Captured, handing over to the engine';
        if (j.takeover === 'done') return 'Captured, taken over by the engine';
        if (j.takeover === 'fallback') return 'Captured, your browser kept it';
        if (j.stream && j.stream.kind === 'page') return 'Made by the page, kept by your browser';
        if (j.source === 'intercept') return 'Captured from your browser';
        if (j.stream && j.stream.kind === 'mse') return 'MediaSource stream, joined by Marquis';
        if (j.stream && j.stream.kind === 'blob') return 'Blob, saved from the page';
        if (j.stream) return `${j.stream.kind === 'dash' ? 'DASH' : 'HLS'} stream, Download engine`;
        return j.backend === 'native' ? 'Download engine' : null;
    }
    const method = (j, connections) => j.stream && (j.stream.kind === 'mse' || j.stream.kind === 'blob') ? 'Collected from the page\'s player by Marquis, checked, then saved by your browser'
        : j.takeover === 'pending' ? 'Your browser, paused while the engine takes over'
        : j.backend === 'native' ? `Download engine${j.takeover === 'done' ? ' (took it over from your browser)' : ''}${connections && j.connections ? ` · ${j.connections} connections` : ''}`
        : j.takeover === 'fallback' ? 'Your browser (the engine could not take it over)'
        : j.stream && j.stream.kind === 'page' ? 'Your browser (the page made this file in memory; Marquis lists and follows it)' : 'Your browser';
    function jobRow(j) {
        const check = h('input', { class: 'form-check-input', type: 'checkbox', 'aria-label': `Select ${j.filename}`, checked: view.selected.has(j.id),
            onclick: (e) => e.stopPropagation(), onchange: (e) => { e.target.checked ? view.selected.add(j.id) : view.selected.delete(j.id); renderBulk(); } });
        const refs = {};
        const cells = columns().map(c => (refs[c] = h('td', { class: c === 'name' ? 'mdl-name-cell' : `mdl-col-${c}` }, COLS[c].cell(j))));
        const tr = h('tr', { class: view.open === j.id ? 'mdl-open' : null, 'data-id': j.id, oncontextmenu: (e) => { e.preventDefault(); rowMenu(j.id, e.clientX, e.clientY); },
            ondblclick: (e) => { if (!e.target.closest('button, input')) openProps(j.id); } },
            h('td', { class: 'mdl-check' }, check), ...cells, h('td', { class: 'text-end' }, actions(j)));
        rows.set(j.id, { tr, refs, status: j.status, filename: j.filename, act: tr.lastChild });
        return tr;
    }

    function onJobs(changed) {
        sidebar();
        if (current()[0] !== 'downloads') { if (current()[0] !== 'settings') scheduleRender(); return; }
        let structural = false;
        for (const j of changed) {
            const r = rows.get(j.id);
            if (!r || !r.tr.isConnected) { if (matches(j)) structural = true; continue; }
            if (!matches(j) || r.status !== j.status || r.filename !== j.filename) { structural = true; continue; }
            for (const [c, td] of Object.entries(r.refs)) if (COLS[c].live) { const v = COLS[c].cell(j); v instanceof Node ? td.replaceChildren(v) : (td.textContent = v); }
        }
        for (const j of changed) if (openDialogs.progress && openDialogs.progress.id === j.id) openDialogs.progress.update(j);
        if (structural) { clearTimeout(onJobs.t); onJobs.t = setTimeout(function again() { if (typing() && listHost && listHost.contains(document.activeElement)) onJobs.t = setTimeout(again, 500); else renderList(); }, 250); }
    }

    function details(j) {
        const q = sel(S.queues.map(x => [x.id, x.name]), j.queueId, (v) => send('move', { id: j.id, queueId: v }), 'Queue');
        const pr = sel([[2, 'High'], [1, 'Normal'], [0, 'Low']], j.priority, (v) => send('move', { id: j.id, priority: Number(v) }), 'Priority');
        const ca = sel(S.categories.map(c => [c.id, c.name]), j.category, (v) => send('edit', { id: j.id, patch: { category: v } }), 'Category');
        const desc = h('input', { class: 'form-control form-control-sm', value: j.description, placeholder: 'Add a note', 'aria-label': 'Description',
            onchange: (e) => send('edit', { id: j.id, patch: { description: e.target.value } }) });
        const item = (label, value) => value ? [h('dt', { text: label }), h('dd', null, value)] : [];
        const mono = (t) => h('span', { class: 'shd-mono', text: t });
        const resume = j.backend === 'native' ? (j.resume.canResume ? 'Can continue where it stopped: the website confirmed the file has not changed.' : 'If it is interrupted, it starts again from the beginning.')
            : (j.status === 'completed' ? '' : j.resume.canResume ? 'Can continue where it stopped.' : 'Cannot continue where it stopped: it starts again from the beginning.');
        return h('div', { class: 'mdl-details' },
            h('dl', { class: 'mdl-dl' },
                item(j.stream && j.stream.kind === 'page' ? 'Made on page' : 'Link', mono(j.url)), item('Final link', j.finalUrl && j.finalUrl !== j.url ? mono(j.finalUrl) : ''),
                item('Saved as', j.path ? mono(j.path) : ''), item('Site', j.site), item('Added from', C.SOURCES[j.source] || j.source),
                item('Type', j.mime), item('Added', when(j.createdAt)), item('Started', when(j.startedAt)), item('Finished', when(j.completedAt)),
                item('Downloaded by', method(j, true)),
                item('If interrupted', resume), item('Note', j.warning), item('Error', j.error ? `${j.error.message} (${j.error.code})` : '')),
            h('div', { class: 'mdl-detail-controls' },
                h('label', { class: 'form-label small mb-0', text: 'Queue' }), q, h('label', { class: 'form-label small mb-0', text: 'Priority' }), pr,
                h('label', { class: 'form-label small mb-0', text: 'Category' }), ca, h('label', { class: 'form-label small mb-0', text: 'Note' }), desc),
            checksumBox(j),
            j.status === 'completed' && j.backend === 'browser' && j.browserId != null && !/deleted/i.test(j.warning) && h('div', { class: 'mt-2' },
                twoStep('Delete the file from disk', async () => { const r = await send('control', { id: j.id, cmd: 'removeFile' }); if (!r.ok) flash(r.error); })));
    }

    // SHA-256 check of a file the user picks (the extension cannot read the download folder itself).
    function checksumBox(j) {
        const out = h('div', { class: 'mdl-sub', role: 'status' });
        const say = (cs) => { if (cs && cs.actual) out.textContent = cs.verified === true ? `Matches: ${cs.file || 'file'} has the expected SHA-256.` : cs.verified === false ? `Does not match: ${cs.file || 'file'} has SHA-256 ${cs.actual}.` : `SHA-256 of ${cs.file || 'file'}: ${cs.actual}`; };
        const cs = j.checksum || {};
        say(cs);
        const expected = h('input', { class: 'form-control form-control-sm shd-mono', value: cs.expected || '', placeholder: 'SHA-256 from the website (64 characters)', 'aria-label': 'Expected SHA-256',
            onchange: async (e) => { const r = await send('edit', { id: j.id, patch: { expected: e.target.value } }); if (!r.ok) flash(r.error); } });
        const file = h('input', { type: 'file', class: 'd-none', onchange: async (e) => {
            const f = e.target.files[0];
            if (!f) return;
            out.textContent = 'Checking 0%';
            const hex = await hashFile(f, (p) => { out.textContent = `Checking ${Math.floor(p * 100)}%`; });
            const r = await send('edit', { id: j.id, patch: { actual: hex, file: f.name, size: f.size } });
            if (!r.ok) out.textContent = r.error; else say(r.job.checksum);
        } });
        return h('div', { class: 'mdl-checksum' }, h('div', { class: 'small fw-semibold', title: 'Compares the file\'s SHA-256 with the one the website lists', text: 'Check that the file is complete (SHA-256)' }),
            h('div', { class: 'd-flex flex-wrap gap-2 align-items-center' }, expected, btn('Check a file…', () => file.click(), 'btn-outline-secondary', 'bi-shield-check'), file), out);
    }
    async function hashFile(f, onProgress) {
        if (f.size <= 256 * 1024 * 1024 && crypto.subtle) { // small enough to hash in one piece (fast, native)
            const d = await crypto.subtle.digest('SHA-256', await f.arrayBuffer());
            onProgress(1);
            return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
        }
        const hasher = new C.Sha256(), reader = f.stream().getReader();
        let done = 0, last = 0;
        for (;;) {
            const { value, done: end } = await reader.read();
            if (end) break;
            hasher.update(value); done += value.length;
            if (Date.now() - last > 200) { last = Date.now(); onProgress(done / f.size); }
        }
        return hasher.hex();
    }

    let listHost = null, bulkHost = null;
    function renderBulk() {
        if (toolHost) toolHost.replaceChildren(toolbar());
        if (!bulkHost) return;
        const ids = [...view.selected].filter(id => S.jobs.has(id));
        if (!ids.length) return bulkHost.replaceChildren();
        const each = async (cmd) => { for (const id of ids) await send('control', { id, cmd }); };
        bulkHost.replaceChildren(h('div', { class: 'shd-actions' }, h('strong', { class: 'small', text: `${ids.length} selected` }),
            btn('Resume', () => each('resume'), 'btn-outline-secondary', 'bi-play-fill'), btn('Pause', () => each('pause'), 'btn-outline-secondary', 'bi-pause-fill'),
            btn('Try again', () => each('retry'), 'btn-outline-secondary', 'bi-arrow-clockwise'), btn('Cancel', () => each('cancel'), 'btn-outline-secondary', 'bi-slash-circle'),
            ctl(sel([['', 'Move to queue…'], ...S.queues.map(q => [q.id, q.name])], '', async (v) => { if (!v) return; for (const id of ids) await send('move', { id, queueId: v }); }, 'Move to queue'), '10rem'),
            btn('Remove from list', async () => { for (const id of ids) if (!live(S.jobs.get(id))) await send('control', { id, cmd: 'remove' }); view.selected.clear(); renderBulk(); }, 'btn-outline-secondary', 'bi-x-lg'),
            btn('Clear selection', () => { view.selected.clear(); renderList(); }, 'btn-link btn-sm')));
    }

    function renderList() {
        if (!listHost) return;
        rows.clear();
        const list = sorted([...S.jobs.values()].filter(matches));
        if (!list.length) {
            listHost.replaceChildren(body(empty(S.jobs.size ? 'No download matches. Choose All, or clear the search.' : 'No downloads yet. Choose Add download and paste a link, drop a link here, or right-click a link on any page.', 'bi-download')));
            return renderBulk();
        }
        const shown = list.slice(0, view.limit);
        const all = h('input', { class: 'form-check-input', type: 'checkbox', 'aria-label': 'Select all shown', checked: shown.every(j => view.selected.has(j.id)),
            onchange: (e) => { shown.forEach(j => e.target.checked ? view.selected.add(j.id) : view.selected.delete(j.id)); renderList(); } });
        const trs = [], cols = columns();
        for (const j of shown) {
            trs.push(jobRow(j));
            if (view.open === j.id) trs.push(h('tr', { class: 'mdl-detail-row' }, h('td', { colspan: String(cols.length + 2) }, details(j))));
        }
        const sort = S.settings.ui?.sort || { key: 'added', dir: 'desc' };
        const head = cols.map(c => h('th', { scope: 'col', class: `mdl-col-${c}`, 'aria-sort': sort.key === c ? (sort.dir === 'asc' ? 'ascending' : 'descending') : null },
            h('button', { type: 'button', class: 'mdl-sort', onclick: () => saveUi({ sort: { key: c, dir: sort.key === c && sort.dir === 'desc' ? 'asc' : 'desc' } }) },
                COLS[c].label, sort.key === c && icon(sort.dir === 'asc' ? 'bi-caret-up-fill' : 'bi-caret-down-fill'))));
        listHost.replaceChildren(h('div', { class: 'shd-table-wrap mdl-table-wrap' }, h('table', { class: 'table shd-table mdl-table' },
            h('thead', null, h('tr', null, h('th', { scope: 'col', class: 'mdl-check' }, all), ...head,
                h('th', { scope: 'col', class: 'text-end' }, iconBtn('Choose columns', 'bi-layout-three-columns', (e) => columnChooser(e.currentTarget))))),
            h('tbody', null, trs))),
            list.length > shown.length && h('div', { class: 'shd-actions' }, h('span', { class: 'small text-body-secondary', text: `Showing ${shown.length} of ${list.length}.` }),
                btn('Show more', () => { view.limit += 200; renderList(); })) || '');
        renderBulk();
    }

    // ---------- toolbar, column chooser, row menu ----------
    const selectedJobs = () => [...view.selected].map(id => S.jobs.get(id)).filter(Boolean);
    function toolbar() {
        const sel_ = selectedJobs(), any = sel_.length > 0;
        const bulk = async (cmd, jobs) => { const r = await send('bulk', { ids: jobs.map(j => j.id), cmd }); if (r.failed) flash(`${r.failed} could not be changed.`); };
        const queueNow = view.queue || 'main', q = S.queues.find(x => x.id === queueNow);
        // Takes the selected records off the list (files on disk stay); cancels first what still runs, and says so.
        const del = twoStep(sel_.some(live) ? 'Cancel and remove' : 'Remove', async () => {
            await send('bulk', { ids: sel_.filter(live).map(j => j.id), cmd: 'cancel' });
            const r = await send('bulk', { ids: sel_.map(j => j.id), cmd: 'remove' });
            if (r.failed) flash(`${r.failed} still stopping: choose Remove again in a moment.`);
            view.selected.clear(); renderList();
        }, 'btn-outline-secondary', 'bi-x-lg');
        del.disabled = !any;
        del.title = 'Remove the selected downloads from the list (the files stay)';
        const b = (label, ic, fn, disabled, title) => btn(label, fn, 'btn-outline-secondary', ic, { disabled: disabled || null, title });
        return h('div', { class: 'mdl-toolbar', role: 'toolbar', 'aria-label': 'Download controls' },
            btn('Add', () => { view.addOpen = true; render(); setTimeout(() => $('dmAddText')?.focus(), 50); }, 'btn-primary', 'bi-plus-lg', { title: 'Add download', 'aria-label': 'Add download' }),
            b('Resume', 'bi-play-fill', () => bulk('resume', sel_), !sel_.some(j => j.status === 'paused' || j.status === 'failed' || j.status === 'canceled'), 'Continue the selected downloads, or try them again'),
            b('Pause', 'bi-pause-fill', () => bulk('pause', sel_), !sel_.some(j => j.status === 'active' || j.status === 'queued'), 'Pause the selected downloads'),
            b('Pause all', 'bi-stop-fill', () => bulk('pause', [...S.jobs.values()].filter(j => j.status === 'active' || j.status === 'queued')), ![...S.jobs.values()].some(j => j.status === 'active' || j.status === 'queued')),
            del,
            b('Clear list', 'bi-eraser', clearList, [...S.jobs.values()].every(live), 'Remove finished, failed and cancelled downloads from the list (the files stay)'),
            ctl(sel([['', 'Move to queue…'], ...S.queues.map(x => [x.id, x.name])], '', async (v) => { if (v) await send('bulk', { ids: sel_.map(j => j.id), cmd: 'move', queueId: v }); }, 'Add selected to queue', { disabled: !any || null }), '10rem'),
            q && (q.running ? b('Stop queue', 'bi-stop-circle', () => send('queueRun', { id: q.id, running: false }), false, `Stop the queue ${q.name}`) : b('Start queue', 'bi-play-circle', () => send('queueRun', { id: q.id, running: true }), false, `Start the queue ${q.name}`)),
            h('span', { class: 'mdl-toolbar-gap' }),
            ...[['Download Queues', 'bi-calendar-week', '#queues'], ['Settings', 'bi-gear', '#settings'], ['Videos & Audio', 'bi-film', '#media'], ['Find Website Files', 'bi-diagram-3', '#site-crawl']].map(([label, ic, href]) =>
                h('a', { class: 'mq-icon-btn', href, title: label }, icon(ic), h('span', { class: 'visually-hidden', text: label }))));
    }

    function clearList() {
        const count = [...S.jobs.values()].filter(j => !live(j)).length;
        const d = dialog('Clear list?', [h('p', { class: 'mb-1', text: `This removes ${count} finished, failed or cancelled download${count === 1 ? '' : 's'} from the list. The files stay on your device.` }),
            h('p', { class: 'mdl-sub mb-0', text: 'Running, waiting, paused and scheduled downloads stay in the list.' })],
        [btn('Keep the list', () => d.close()), btn('Clear list', async () => { d.close(); const r = await send('clearHistory'); if (!r.ok) flash(r.error); }, 'btn-primary', 'bi-eraser')]);
    }

    // Floating panel at a point (row menu, column chooser): closes on outside click, Escape, scroll; arrow keys move.
    let floatPanel = null;
    function closeFloat() { if (floatPanel) { floatPanel.remove(); floatPanel = null; } }
    function showFloat(el, x, y) {
        closeFloat();
        floatPanel = el;
        document.body.append(el);
        const r = el.getBoundingClientRect();
        el.style.left = `${Math.max(8, Math.min(x, innerWidth - r.width - 8))}px`;
        el.style.top = `${Math.max(8, Math.min(y, innerHeight - r.height - 8))}px`;
        const items = () => [...el.querySelectorAll('[role="menuitem"]:not([disabled]), input, button')];
        el.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') { closeFloat(); return; }
            if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
            e.preventDefault();
            const list = items(), i = list.indexOf(document.activeElement);
            list[(i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus();
        });
        items()[0]?.focus();
    }
    addEventListener('pointerdown', (e) => { if (floatPanel && !floatPanel.contains(e.target)) closeFloat(); }, true);
    addEventListener('scroll', () => closeFloat(), true);

    function rowMenu(id, x, y) {
        const j = S.jobs.get(id);
        if (!j) return;
        const item = (label, ic, fn, disabled) => h('button', { type: 'button', role: 'menuitem', class: 'mdl-menu-item', disabled: disabled || null, onclick: async () => { closeFloat(); await fn(); } }, icon(ic), label);
        const ctlr = (cmd) => async () => { const r = await send('control', { id, cmd }); if (!r.ok) flash(r.error); };
        const done = j.status === 'completed';
        showFloat(h('div', { class: 'mdl-menu', role: 'menu', 'aria-label': j.filename },
            done && j.backend === 'browser' && j.category !== 'programs' && item('Open', 'bi-box-arrow-up-right', () => openFile(j), j.browserId == null),
            done && item('Show in folder', 'bi-folder2-open', ctlr('show')),
            (j.status === 'active' || j.pausedBy === 'quota') && item(j.pausedBy === 'quota' ? 'Keep paused' : 'Pause', 'bi-pause-fill', ctlr('pause')),
            (j.status === 'paused' || (j.status === 'failed' && j.resume.canResume)) && item('Resume', 'bi-play-fill', ctlr('resume')),
            (j.status === 'failed' || j.status === 'canceled') && item('Try again', 'bi-arrow-clockwise', ctlr('retry')),
            live(j) && item('Cancel', 'bi-slash-circle', ctlr('cancel')),
            h('hr'),
            item('Progress…', 'bi-activity', () => openProgress(id)),
            item('Properties…', 'bi-sliders', () => openProps(id)),
            j.stream && j.stream.kind === 'page' // the file has no address of its own: offer the page it was made on
                ? item('Copy page address', 'bi-clipboard', () => navigator.clipboard.writeText(j.url).then(() => flash('Page address copied.', 'success')))
                : item('Copy link', 'bi-clipboard', () => navigator.clipboard.writeText(j.url).then(() => flash('Link copied.', 'success'))),
            ...S.queues.filter(q => q.id !== j.queueId).map(q => item(`Move to ${q.name}`, 'bi-list-ol', () => send('move', { id, queueId: q.id }), done)),
            h('hr'),
            !live(j) && item('Remove from list', 'bi-x-lg', ctlr('remove'))), x, y);
    }

    function columnChooser(anchor) {
        let cols = columns();
        const all = Object.keys(COLS);
        const box = h('div', { class: 'mdl-menu mdl-columns', role: 'dialog', 'aria-label': 'Columns' });
        const draw = () => box.replaceChildren(h('div', { class: 'small fw-semibold mb-1', text: 'Columns' }), ...[...cols, ...all.filter(c => !cols.includes(c))].map(c => {
            const on = cols.includes(c), i = cols.indexOf(c);
            const move = (d) => { const k = i + d; if (k < 1 || k >= cols.length) return; [cols[i], cols[k]] = [cols[k], cols[i]]; draw(); saveUi({ columns: cols }); };
            return h('div', { class: 'mdl-col-row' },
                h('label', { class: 'form-check mb-0' }, h('input', { type: 'checkbox', class: 'form-check-input', checked: on, disabled: c === 'name' || null,
                    onchange: (e) => { cols = e.target.checked ? [...cols, c] : cols.filter(x => x !== c); draw(); saveUi({ columns: cols }); } }), ' ', COLS[c].label),
                on && c !== 'name' && iconBtn(`Move ${COLS[c].label} left`, 'bi-arrow-up', () => move(-1), { disabled: i <= 1 || null }),
                on && c !== 'name' && iconBtn(`Move ${COLS[c].label} right`, 'bi-arrow-down', () => move(1), { disabled: i >= cols.length - 1 || null }));
        }));
        draw();
        const r = anchor.getBoundingClientRect();
        showFloat(box, r.right - 260, r.bottom + 4);
    }

    // ---------- dialogs (native <dialog>: focus trap, Escape) ----------
    const openDialogs = {};
    function dialog(title, kids, foot, { wide } = {}) {
        const d = h('dialog', { class: `mdl-dialog${wide ? ' mdl-dialog-wide' : ''}`, 'aria-label': title },
            h('div', { class: 'mdl-dialog-head' }, h('h2', { text: title }), iconBtn('Close', 'bi-x-lg', () => d.close())),
            h('div', { class: 'mdl-dialog-body' }, ...[kids].flat()), foot && h('div', { class: 'mdl-dialog-foot' }, ...[foot].flat()));
        d.addEventListener('close', () => d.remove());
        document.body.append(d);
        d.showModal();
        (d.querySelector('.mdl-dialog-body :is(input, select):not([disabled])') || d.querySelector('.mdl-dialog-foot .btn-primary') || d).focus(); // not the Close button
        return d;
    }
    const field = (label, control, hint) => h('label', { class: 'mdl-field' }, h('span', { class: 'mdl-field-label', text: label }), control, hint && h('span', { class: 'mdl-sub', text: hint }));
    const input = (value, attrs = {}) => h('input', { class: 'form-control form-control-sm', value: value ?? '', ...attrs });

    function segmentBar(j) {
        const total = j.size || 0;
        if (j.items && j.items.total) return h('div', { class: 'mdl-seg-bar', role: 'img', 'aria-label': `${j.items.done} of ${j.items.total} pieces` }, h('span', { class: 'mdl-seg-done', style: `left:0;width:${(j.items.done / j.items.total) * 100}%` }));
        if (!total || !(j.segments || []).length) return h('div', { class: 'mdl-seg-bar', role: 'img', 'aria-label': 'Overall progress' }, h('span', { class: 'mdl-seg-done', style: `left:0;width:${pct(j) || 0}%` }));
        return h('div', { class: 'mdl-seg-bar', role: 'img', 'aria-label': `${j.segments.length} parts` }, j.segments.map(([s, e, p]) => [
            h('span', { class: 'mdl-seg-done', style: `left:${(s / total) * 100}%;width:${(Math.max(0, p - s) / total) * 100}%` }),
            p <= e && h('span', { class: 'mdl-seg-edge', style: `left:${(p / total) * 100}%` })]));
    }

    // Live progress of one download: real numbers from the backend, and the engine's real parts.
    function openProgress(id) {
        const j0 = S.jobs.get(id);
        if (!j0) return;
        const stats = h('dl', { class: 'mdl-dl' }), bar = h('div');
        const act = (cmd) => async () => { const r = await send('control', { id, cmd }); if (!r.ok) flash(r.error); };
        const pauseBtn = btn('Pause', act('pause'), 'btn-outline-secondary', 'bi-pause-fill'), resumeBtn = btn('Resume', act('resume'), 'btn-outline-secondary', 'bi-play-fill');
        const fill = (j) => {
            const p = pct(j);
            pauseBtn.disabled = j.status !== 'active' && j.status !== 'queued';
            resumeBtn.disabled = !(j.status === 'paused' || (j.status === 'failed' && j.resume.canResume));
            stats.replaceChildren(...[
                ['Status', `${STATUS[j.status]}${j.pausedBy === 'quota' ? ' (download limit reached)' : ''}`], ['Downloaded', `${C.fmtBytes(j.received) || '0 B'}${j.size ? ` of ${C.fmtBytes(j.size)} (${p}%)` : ''}`],
                ['Speed', j.status === 'active' ? C.fmtSpeed(j.speed) || '0 B/s' : ''], ['Average speed', C.fmtSpeed(avgSpeed(j))], ['Time left', j.status === 'active' && j.eta != null ? C.fmtEta(j.eta) : ''],
                ['Connections', j.backend === 'browser' ? '' : String(j.connections || 0)], ['Parts', j.items ? `${j.items.done} of ${j.items.total} pieces` : j.backend === 'native' ? String((j.segments || []).length) : ''],
                ['Tried again', j.backend === 'native' ? String(j.retries || 0) : ''], ['If interrupted', unknownResume(j) ? 'Your browser decides when the download stops' : j.resume.canResume ? 'Continues where it stopped' : 'Starts again from the beginning'],
                ['Server', j.server], ['Problems', (j.errors || []).join(' | ')], ['Note', j.notes || j.warning], ['Error', j.error ? j.error.message : ''],
            ].filter(([, v]) => v).flatMap(([k, v]) => [h('dt', { text: k }), h('dd', { text: v })]));
            bar.replaceChildren(segmentBar(j), h('div', { class: 'mdl-sub', text: j.backend === 'native' ? 'The filled parts are saved. Each mark shows a part being downloaded now.' : '' }));
        };
        fill(j0);
        const d = dialog(`Progress: ${j0.filename}`, [bar, stats], [
            pauseBtn, resumeBtn,
            btn('Close', () => d.close(), 'btn-primary')]);
        openDialogs.progress = { id, update: fill };
        d.addEventListener('close', () => { if (openDialogs.progress && openDialogs.progress.id === id) openDialogs.progress = null; });
    }

    // Properties: what can safely change is editable; address, name and folder only when not running (and confirmed
    // when the download has data, because it starts over).
    function openProps(id) {
        const j = S.jobs.get(id);
        if (!j) return;
        const running = j.status === 'active', done = j.status === 'completed', engine = j.backend === 'native';
        const f = {
            url: input(j.url, { 'aria-label': 'Link', disabled: running || done || null }), filename: input(j.filename, { 'aria-label': 'File name', disabled: running || done || null }),
            subdir: input(j.subdir, { 'aria-label': 'Folder', disabled: running || done || null, placeholder: 'inside the download folder' }),
            description: input(j.description, { 'aria-label': 'Note' }), referrer: input(j.referrer, { 'aria-label': 'From page', disabled: running || done || null }),
            category: sel(S.categories.map(c => [c.id, c.name]), j.category, () => {}, 'Category'), queue: sel(S.queues.map(q => [q.id, q.name]), j.queueId, () => {}, 'Queue'),
            priority: sel([[2, 'High'], [1, 'Normal'], [0, 'Low']], j.priority, () => {}, 'Priority'), expected: input(j.checksum?.expected || '', { 'aria-label': 'Expected SHA-256', class: 'form-control form-control-sm shd-mono' }),
            ua: input(j.userAgent, { 'aria-label': 'User agent', disabled: !engine || null, placeholder: engine ? 'same as your browser' : 'download engine only' }),
            profile: sel([['', 'Engine default'], ['balanced', 'Balanced'], ['max', 'Maximum'], ['low', 'Low resource']], j.profile, () => {}, 'Profile', { disabled: !engine || null }),
            limit: input(j.limitKBps || '', { type: 'number', min: '0', 'aria-label': 'Speed limit (KB/s)', disabled: !engine || null, placeholder: engine ? '0 = none' : 'download engine only' }),
        };
        const err = h('div', { class: 'shd-form-error', role: 'status' });
        const save = async (reset) => {
            const patch = { description: f.description.value, category: f.category.value, expected: f.expected.value };
            if (engine) Object.assign(patch, { userAgent: f.ua.value, profile: f.profile.value, limitKBps: Number(f.limit.value) || 0 });
            for (const k of ['url', 'filename', 'subdir', 'referrer']) if (!f[k].disabled && f[k].value !== (j[k] || '')) patch[k] = f[k].value;
            if (reset) patch.reset = true;
            const r = await send('edit', { id, patch });
            if (!r.ok && r.confirm) { err.replaceChildren(r.error, ' ', twoStep('Start over with these changes', () => save(true), 'btn-outline-danger', 'bi-arrow-repeat')); return; }
            if (!r.ok) { err.textContent = r.error; return; }
            if (f.queue.value !== j.queueId || Number(f.priority.value) !== j.priority) await send('move', { id, queueId: f.queue.value, priority: Number(f.priority.value) });
            d.close();
        };
        const ro = (k, v) => v ? [h('dt', { text: k }), h('dd', null, v)] : [];
        const d = dialog(`Properties: ${j.filename}`, [
            h('div', { class: 'mdl-form-grid' }, field('File name', f.filename), field('Folder', f.subdir), field('Link', f.url, running ? 'Pause it first to change the link.' : 'If the link expired, paste a new one.'),
                field('Note', f.description), field('Category', f.category), field('Download queue', f.queue), field('Priority', f.priority)),
            advanced(null, { class: 'mdl-more' }, h('div', { class: 'mdl-form-grid' }, field('From page', f.referrer, 'The page that links to the file (referrer).'), field('Expected SHA-256', f.expected, 'To check that the file is complete.'),
                field('User agent', f.ua), field('Connections', f.profile), field('Speed limit (KB/s)', f.limit))),
            h('dl', { class: 'mdl-dl mt-3' }, ...ro('Final link', j.finalUrl), ...ro('Saved as', j.path), ...ro('Downloaded by', method(j)),
                ...ro('If interrupted', done ? '' : unknownResume(j) ? 'Your browser decides when the download stops' : j.resume.canResume ? 'Continues where it stopped' : 'Starts again from the beginning'),
                ...ro('Server', j.server), ...ro('SHA-256', j.checksum?.actual ? `${j.checksum.actual}${j.checksum.verified === true ? ' (matches)' : j.checksum.verified === false ? ' (does not match)' : ''}` : ''),
                ...ro('Virus scan', j.scan), ...ro('Error', j.error ? `${j.error.message} (${j.error.code})` : ''), ...ro('Problems', (j.errors || []).join(' | '))),
            h('div', { class: 'mdl-history' }, h('div', { class: 'small fw-semibold', text: 'History' }),
                h('ol', null, (j.history || []).slice().reverse().map(x => h('li', null, h('span', { class: 'mdl-sub', text: when(x.t) }), x.what)))),
            err], [btn('Cancel', () => d.close()), btn('Save', () => save(false), 'btn-primary', 'bi-check2')], { wide: true });
    }

    // Archive contents before downloading: only the end of the file is read (Range requests), never the whole archive.
    async function zipPreview(url, size, out) {
        out.replaceChildren(h('span', { class: 'mdl-sub', text: 'Reading the list of files…' }));
        try {
            const get = async (start, end) => { const r = await fetch(url, { credentials: 'omit', headers: { Range: `bytes=${start}-${end}` } }); if (r.status !== 206) throw new Error('This website does not allow looking inside before downloading'); return new Uint8Array(await r.arrayBuffer()); };
            let start = Math.max(0, size - 65557), res = C.parseZipTail(await get(start, size - 1), start);
            if (res.need) { start = res.need.start; if (size - start > 32 * 1024 * 1024) throw new Error('The list of files is too long to show'); res = C.parseZipTail(await get(start, size - 1), start); }
            if (res.error) throw new Error(res.error);
            out.replaceChildren(h('div', { class: 'small fw-semibold', text: `${res.total} file${res.total === 1 ? '' : 's'} and folders` }), h('ul', { class: 'mdl-zip' },
                res.entries.slice(0, 500).map(e => h('li', null, icon(e.folder ? 'bi-folder' : 'bi-file-earmark'), ' ', e.name, !e.folder && h('span', { class: 'mdl-sub', text: C.fmtBytes(e.size) })))));
        } catch (e) { out.replaceChildren(h('span', { class: 'shd-form-error', text: e.message })); }
    }

    // Download details: what will be downloaded, where and how, before anything starts.
    async function openInfo(req, onAdded) {
        const p = await send('probe', { url: req.url });
        if (!p.ok) return flash(p.error);
        const info = p.info || {}, engineOn = S.native.status === 'connected';
        const f = {
            name: input(req.filename || p.filename, { 'aria-label': 'File name' }), subdir: input(req.subdir || '', { 'aria-label': 'Folder', placeholder: 'inside the download folder' }),
            desc: input(req.description || '', { 'aria-label': 'Note' }), sum: input('', { 'aria-label': 'Expected SHA-256', class: 'form-control form-control-sm shd-mono' }),
            cat: sel([...S.categories.map(c => [c.id, c.name]), ['__new', 'New category…']], p.category, (v) => { newCat.hidden = v !== '__new'; }, 'Category'),
            queue: sel([...S.queues.map(q => [q.id, q.name]), ['__new', 'New queue…']], 'main', (v) => { newQueue.hidden = v !== '__new'; }, 'Queue'),
            priority: sel([[1, 'Normal'], [2, 'High'], [0, 'Low']], 1, () => {}, 'Priority'),
            backend: sel([['browser', 'Your browser'], ...(engineOn ? [['native', 'Download engine']] : [])], engineOn ? S.settings.backend : 'browser', (v) => { engineBox.hidden = v !== 'native'; }, 'Download with'),
            profile: sel([['', 'Engine default'], ['balanced', 'Balanced'], ['max', 'Maximum'], ['low', 'Low resource']], '', () => {}, 'Profile'),
            limit: input('', { type: 'number', min: '0', 'aria-label': 'Speed limit (KB/s)', placeholder: '0 = none' }),
            headers: h('textarea', { class: 'form-control form-control-sm font-monospace', rows: '2', 'aria-label': 'Extra request headers', placeholder: 'X-Api-Key: value' }),
            user: input('', { 'aria-label': 'Site user name', autocomplete: 'off' }), pass: input('', { type: 'password', 'aria-label': 'Site password', autocomplete: 'off' }),
        };
        const newCat = input('', { 'aria-label': 'New category name', placeholder: 'New category name', hidden: true });
        const newQueue = input('', { 'aria-label': 'New queue name', placeholder: 'New queue name', hidden: true });
        const engineBox = h('div', { class: 'mdl-form-grid', hidden: f.backend.value !== 'native' }, field('Connections', f.profile), field('Speed limit (KB/s)', f.limit),
            field('Website user name', f.user, 'Only if the website asks. Used for this download only, never saved.'), field('Website password', f.pass),
            field('Extra request headers', f.headers, 'One per line. Sent only to this website, never saved.'));
        const err = h('div', { class: 'shd-form-error', role: 'status' }), zip = h('div');
        const go = async (paused) => {
            if (!(await allow(f.backend.value === 'native'))) { err.textContent = 'Not allowed: nothing was downloaded.'; return; }
            let category = f.cat.value, queueId = f.queue.value;
            if (category === '__new') { const r = await send('saveCategory', { category: { name: newCat.value, exts: C.extOf(f.name.value) } }); if (!r.ok) { err.textContent = r.error; return; } category = r.category.id; }
            if (queueId === '__new') { const r = await send('saveQueue', { queue: { name: newQueue.value, concurrency: 2 } }); if (!r.ok) { err.textContent = r.error; return; } queueId = r.queue.id; }
            const native = f.backend.value === 'native';
            const r = await send('add', { req: { url: p.url, filename: f.name.value, subdir: f.subdir.value, description: f.desc.value, checksum: f.sum.value.trim() || undefined,
                queueId, priority: Number(f.priority.value), paused, backend: f.backend.value, referrer: req.referrer, source: req.source || 'manual', size: info.size, mime: info.mime,
                profile: native ? f.profile.value : '', limitKBps: native ? Number(f.limit.value) || 0 : 0, auth: native && f.user.value ? { user: f.user.value, password: f.pass.value } : undefined, headers: native ? f.headers.value : '',
                duplicate: req.duplicate } });
            if (r.ask) { err.replaceChildren(r.error, ' ', btn('Download again', () => { req.duplicate = 'allow'; go(paused); }, 'btn-outline-secondary')); return; }
            if (!r.ok) { err.textContent = r.error; return; }
            if (category !== r.job.category) await send('edit', { id: r.job.id, patch: { category } });
            d.close();
            flash(`${paused ? 'Added (paused)' : 'Added'}: ${r.job.filename}`, 'success');
            if (onAdded) onAdded();
        };
        const isZip = /\.zip$/i.test(p.filename) && info.ranges && info.size;
        const ask = !S.permissions.downloads && !engineOn;
        const d = dialog('Download this file', [
            ask && h('div', { class: 'mdl-notice mdl-tone-info', text: 'Marquis needs your permission to manage downloads. Your browser asks once; you can take it back in Settings.' }),
            h('dl', { class: 'mdl-dl' }, h('dt', { text: 'Link' }), h('dd', { class: 'shd-mono', text: p.url }), h('dt', { text: 'Site' }), h('dd', { text: C.hostOf(req.referrer || p.url) }),
                h('dt', { text: 'Size' }), h('dd', { text: info.size ? C.fmtBytes(info.size) : 'Unknown until the download starts' }), h('dt', { text: 'Type' }), h('dd', { text: info.mime || 'Unknown' }),
                h('dt', { text: 'If interrupted' }), h('dd', { text: info.ranges ? 'Can continue where it stopped' : 'Starts again from the beginning' })),
            h('div', { class: 'mdl-form-grid' }, field('File name', f.name), field('Folder', f.subdir), field('Category', h('div', null, f.cat, newCat))),
            advanced(null, { class: 'mdl-more' }, h('div', { class: 'mdl-form-grid' }, field('Download queue', h('div', null, f.queue, newQueue)), field('Priority', f.priority), field('Download with', f.backend), field('Note', f.desc),
                field('Expected SHA-256', f.sum, 'To check that the file is complete.')), engineBox), isZip && btn('See what is inside', () => zipPreview(p.url, info.size, zip), 'btn-outline-secondary', 'bi-file-zip'), zip, err],
            [btn('Cancel', () => d.close()), btn('Download later', () => go(true), 'btn-outline-secondary', 'bi-clock'), btn(ask ? 'Allow and download' : 'Start download', () => go(false), 'btn-primary', 'bi-download')], { wide: true });
    }

    let flashTimer = 0;
    function flash(text, tone = 'danger') {
        view.notice = { text, tone };
        const el = $('dmNotice');
        if (el) { el.className = `mdl-notice mdl-tone-${tone}`; el.textContent = text; el.hidden = false; }
        clearTimeout(flashTimer);
        flashTimer = setTimeout(() => { view.notice = null; const x = $('dmNotice'); if (x) x.hidden = true; }, 6000);
    }

    // ---------- permission ----------
    // The browser asks only during a click: call this before anything else in the click's handler.
    async function allow(engine) {
        if (S.permissions.downloads || (engine && S.native.status === 'connected')) return true;
        const ok = await chrome.permissions.request({ permissions: ['downloads'] }).catch(() => false);
        if (!ok) { flash('Marquis cannot download without your permission to manage downloads.'); return false; }
        S.permissions.downloads = true;
        await send('permissionsChanged');
        return true;
    }

    // ---------- adding ----------
    function parseLines(text) {
        const ok = [], bad = [], seen = new Set();
        for (const raw of String(text).split(/\r?\n/)) {
            const line = raw.trim();
            if (!line || line.startsWith('#')) continue;
            const r = C.checkUrl(line);
            const urls = r.url ? [r.url] : MarquisUrlList.extract(line).map(u => C.checkUrl(u).url).filter(Boolean);
            if (!urls.length) { bad.push({ line, error: r.error }); continue; }
            urls.forEach(u => { if (!seen.has(u)) { seen.add(u); ok.push(u); } });
        }
        return { ok, bad };
    }
    function addPanel() {
        const ta = h('textarea', { class: 'form-control font-monospace', rows: '4', id: 'dmAddText', placeholder: 'Paste one or more links here', 'aria-label': 'Links to download', value: view.addText });
        const info = h('div', { class: 'small text-body-secondary', role: 'status' });
        const one = h('div', { class: 'mdl-add-one' });
        const name = h('input', { class: 'form-control form-control-sm', placeholder: 'File name (optional)', 'aria-label': 'File name' });
        const note = h('input', { class: 'form-control form-control-sm', placeholder: 'Note (optional)', 'aria-label': 'Note' });
        const sum = h('input', { class: 'form-control form-control-sm shd-mono', placeholder: 'Expected SHA-256 (optional)', 'aria-label': 'Expected SHA-256' });
        let queue = 'main', when_ = 'now', priority = 1, backend = S.settings.backend, startAt = '';
        const engineOn = S.native.status === 'connected';
        const update = () => {
            view.addText = ta.value;
            const { ok, bad } = parseLines(ta.value);
            info.textContent = ta.value.trim() ? `${ok.length} link${ok.length === 1 ? '' : 's'} ready${bad.length ? `, ${bad.length} line${bad.length === 1 ? '' : 's'} skipped (${bad[0].error})` : ''}.` : '';
            one.hidden = ok.length !== 1;
        };
        ta.addEventListener('input', update);
        const result = h('div', { id: 'dmAddResult' });
        const showResult = (r) => { view.addResult = r; result.replaceChildren(r ? r : ''); };
        const details_ = () => {
            const u = parseLines(ta.value).ok[0];
            if (u) openInfo({ url: u, filename: name.value.trim() || undefined, description: note.value, source: view.addSource }, () => { ta.value = ''; name.value = ''; note.value = ''; sum.value = ''; update(); });
        };
        async function submit(extra = {}) {
            const { ok } = parseLines(ta.value);
            if (!ok.length) return showResult(h('div', { class: 'shd-form-error', text: 'Paste at least one web link first, starting with http:// or https://.' }));
            if (!(await allow(backend === 'native'))) return;
            if (ok.length === 1 && S.settings.askInfo?.manual && !extra.duplicate) return details_(); // setting: show the details first
            const common = { queueId: queue, priority, source: view.addSource, paused: when_ === 'later', backend: engineOn ? backend : 'browser',
                startAt: engineOn && backend === 'native' && startAt ? new Date(startAt).getTime() : undefined };
            if (ok.length === 1) {
                const r = await send('add', { req: { ...common, url: ok[0], filename: name.value.trim() || undefined, description: note.value, checksum: sum.value.trim() || undefined, ...extra } });
                if (r.ok) { ta.value = ''; name.value = ''; note.value = ''; sum.value = ''; update(); view.addSource = 'manual'; return showResult(h('div', { class: 'mdl-sub', text: `Added ${r.job.filename}.` })); }
                if (r.ask) return showResult(duplicateChoice(r.existing, submit, name));
                return showResult(h('div', { class: 'shd-form-error', text: r.error }));
            }
            const r = await send('addMany', { reqs: ok.map(url => ({ url })), common: { ...common, duplicate: 'skip' } });
            if (!r.ok) return showResult(h('div', { class: 'shd-form-error', text: r.error }));
            ta.value = ''; update(); view.addSource = 'manual';
            showResult(h('div', { class: 'mdl-sub' }, `Added ${r.added}.`, r.skipped.length ? ` Skipped ${r.skipped.length}: ${r.skipped.slice(0, 3).map(s => s.error).join(' ')}${r.skipped.length > 3 ? ' …' : ''}` : ''));
        }
        // Native scheduler: the engine starts it at this time even if the browser is closed.
        const at = h('input', { type: 'datetime-local', class: 'form-control form-control-sm', style: 'width:13rem', title: 'Start at this time, even if the browser is closed', 'aria-label': 'Start at', hidden: backend !== 'native', onchange: (e) => { startAt = e.target.value; } });
        one.replaceChildren(name, note, sum, btn('More options…', details_, 'btn-outline-secondary', 'bi-info-circle', { title: 'See the size, and choose the folder, category and more' }));
        update();
        return panel('Add a download', 'Paste a link to a file. You can also drop links anywhere on this page.',
            [btn('Choose links from a page…', choosePage, 'btn-outline-secondary', 'bi-list-check', { title: 'Pick an open page and choose which of its links to download' }), iconBtn('Close', 'bi-x-lg', () => { view.addOpen = false; render(); })],
            body(ta, info,
                h('div', { class: 'mdl-add-row' },
                    ctl(sel(S.queues.map(q => [q.id, q.name]), queue, (v) => { queue = v; }, 'Queue'), '9rem'),
                    ctl(sel([[1, 'Normal priority'], [2, 'High priority'], [0, 'Low priority']], priority, (v) => { priority = Number(v); }, 'Priority'), '9.5rem'),
                    ctl(sel([['now', 'Start now'], ['later', 'Start later (paused)']], when_, (v) => { when_ = v; }, 'When'), '13rem'),
                    engineOn && ctl(sel([['browser', 'Your browser'], ['native', 'Download engine']], backend, (v) => { backend = v; at.hidden = v !== 'native'; }, 'Download with'), '11rem'),
                    engineOn && at,
                    btn('Paste from clipboard', async () => {
                        try { const t = await navigator.clipboard.readText(); ta.value = [ta.value.trim(), t.trim()].filter(Boolean).join('\n'); view.addSource = 'clipboard'; update(); }
                        catch { flash('The clipboard could not be read.'); }
                    }, 'btn-outline-secondary', 'bi-clipboard'),
                    btn('Download', () => submit(), 'btn-primary', 'bi-download')),
                h('div', { class: 'mdl-add-one-wrap' }, one), result));
        function duplicateChoice(existing, again, nameInput) {
            return h('div', { class: 'shd-note mt-2' }, h('span', { text: `${existing.filename} was already downloaded${existing.completedAt ? ` on ${when(existing.completedAt)}` : ''}.` }),
                btn('Skip', () => showResult(null)),
                btn('Keep both', () => again({ duplicate: 'allow', conflict: 'uniquify' }), 'btn-outline-secondary'),
                btn('Rename…', () => { one.hidden = false; nameInput.focus(); showResult(h('div', { class: 'mdl-sub', text: 'Type the new name, then choose Download.' })); }, 'btn-outline-secondary'),
                twoStep('Replace the existing file', () => again({ duplicate: 'allow', conflict: 'overwrite' }), 'btn-outline-danger', 'bi-arrow-repeat'));
        }
    }

    const webTabs = async () => (await chrome.tabs.query({})).filter(t => /^https?:/.test(t.url || ''));
    const tabName = (t) => `${C.hostOf(t.url)}: ${(t.title || '').slice(0, 70)}`;
    // An open page whose links go to the link picker below, like the right-click "Choose links on this page".
    async function choosePage() {
        const tabs = (await webTabs()).sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0)); // the page you came from first
        if (!tabs.length) return flash('No web pages are open. Open the page in another tab, then come back.');
        let tab = tabs[0];
        const d = dialog('Choose links from a page', field('Open page', ctl(sel(tabs.map(t => [t.id, tabName(t)]), tab.id, (v) => { tab = tabs.find(t => t.id === Number(v)); }, 'Open page'), '100%')),
            [btn('Cancel', () => d.close()), btn('Show links', async () => {
                d.close();
                const r = await send('menu', { tabId: tab.id, info: { menuItemId: 'mqdl-page', pageUrl: tab.url } });
                if (r && r.ok === false) flash(r.error);
            }, 'btn-primary', 'bi-list-check')]);
    }

    // Link picker: links from a page or a selection (right-click), chosen here, added in one go.
    function pickPanel() {
        const p = view.pick;
        const items = p.links.map(l => {
            let filename = '';
            try { filename = decodeURIComponent(new URL(l.url).pathname.split('/').pop() || ''); } catch { /* keep empty */ }
            const ext = C.extOf(filename);
            const page = !ext || /^(html?|xhtml|php\d?|aspx?|jsp|cfm|shtml|cgi)$/.test(ext);
            return { ...l, ext, category: page ? 'page' : C.classify({ filename, url: l.url }, S.categories) };
        });
        const groups = new Map();
        items.forEach(i => groups.set(i.category, (groups.get(i.category) || 0) + 1));
        const label = (id) => (id === 'page' ? 'Web pages' : cat(id).name);
        if (!p.filter) p.filter = { type: groups.has('page') && groups.size > 1 ? 'files' : 'all', q: '', chosen: new Set() };
        const f = p.filter;
        const visible = items.filter(i => (f.type === 'all' || (f.type === 'files' ? i.category !== 'page' : i.category === f.type)) && (!f.q || `${i.url} ${i.text}`.toLowerCase().includes(f.q.toLowerCase())));
        let queue = 'main';
        const host = (() => { try { return new URL(p.pageUrl || p.referrer).hostname; } catch { return 'the page'; } })();
        const list = visible.slice(0, 2000).map(i => h('label', { class: 'mdl-pick-item' },
            h('input', { class: 'form-check-input', type: 'checkbox', checked: f.chosen.has(i.url), onchange: (e) => { e.target.checked ? f.chosen.add(i.url) : f.chosen.delete(i.url); count.textContent = `${f.chosen.size} chosen`; } }),
            h('span', { class: 'shd-tag', text: i.category === 'page' ? 'page' : (i.ext || label(i.category)) }),
            h('span', { class: 'mdl-pick-url', title: i.url, text: i.url }), i.text && h('span', { class: 'mdl-sub', text: i.text })));
        const count = h('span', { class: 'small text-body-secondary', text: `${f.chosen.size} chosen` });
        return panel(`Choose links from ${host}`, `${items.length} link${items.length === 1 ? '' : 's'} found ${p.source === 'selection' ? 'in your selection' : 'on the page'}. Nothing is downloaded until you choose Download.`,
            iconBtn('Close', 'bi-x-lg', () => { view.pick = null; history.replaceState(null, '', '#downloads'); render(); }),
            h('div', { class: 'shd-actions' },
                ctl(sel([['files', 'Files only'], ['all', 'Everything'], ...[...groups].map(([k, v]) => [k, `${label(k)} (${v})`])], f.type, (v) => { f.type = v; render(); }, 'Show'), '12rem'),
                h('input', { class: 'form-control form-control-sm', style: 'max-width:16rem', type: 'search', placeholder: 'Filter', 'aria-label': 'Filter links', value: f.q, onchange: (e) => { f.q = e.target.value; render(); } }),
                btn('Choose all shown', () => { visible.forEach(i => f.chosen.add(i.url)); render(); }), btn('Choose none', () => { f.chosen.clear(); render(); })),
            h('div', { class: 'mdl-pick-list' }, list.length ? list : empty('No links of this kind. Choose Everything to see all links.')),
            h('div', { class: 'shd-actions' }, count, ctl(sel(S.queues.map(q => [q.id, q.name]), queue, (v) => { queue = v; }, 'Queue'), '9rem'),
                btn('Download chosen', async () => {
                    if (!f.chosen.size) return flash('Choose at least one link.');
                    if (!(await allow(S.settings.backend === 'native'))) return;
                    const r = await send('addMany', { reqs: [...f.chosen].map(url => ({ url, referrer: p.referrer || p.pageUrl })), common: { queueId: queue, source: p.source === 'selection' ? 'selection' : 'links', duplicate: 'skip' } });
                    if (!r.ok) return flash(r.error);
                    flash(`Added ${r.added}${r.skipped.length ? `, skipped ${r.skipped.length} (already in the list or not downloadable)` : ''}.`, 'success');
                    view.pick = null; history.replaceState(null, '', '#downloads'); render();
                }, 'btn-primary', 'bi-download')));
    }

    // Category and queue tree beside the list (collapsible; the choice is saved).
    function tree() {
        const all = [...S.jobs.values()];
        const open = S.settings.ui?.tree !== false;
        const node = (label, ic, count, active, pick) => h('button', { type: 'button', class: `mdl-tree-item${active ? ' active' : ''}`, 'aria-pressed': String(active), onclick: pick },
            icon(ic), h('span', { class: 'mdl-tree-label', text: label }), h('span', { class: 'mdl-count', text: String(count) }));
        const toggle = iconBtn(open ? 'Hide categories and queues' : 'Show categories and queues', open ? 'bi-layout-sidebar-inset' : 'bi-layout-sidebar', () => saveUi({ tree: !open }), { 'aria-expanded': String(open) });
        if (!open) return h('nav', { class: 'mdl-tree mdl-tree-closed', 'aria-label': 'Categories and queues' }, toggle);
        const pick = (category, queue) => () => { view.category = category; view.queue = queue; render(); };
        return h('nav', { class: 'mdl-tree', 'aria-label': 'Categories and queues' },
            h('div', { class: 'mdl-tree-head' }, h('span', { text: 'Browse' }), toggle),
            node('All downloads', 'bi-collection', all.length, !view.category && !view.queue, pick('', '')),
            h('div', { class: 'mdl-tree-group', text: 'Categories' }),
            ...S.categories.map(c => node(c.name, c.icon || 'bi-folder', all.filter(j => j.category === c.id).length, view.category === c.id, pick(c.id, ''))),
            h('div', { class: 'mdl-tree-group', text: 'Download queues' }),
            ...S.queues.map(q => node(q.name, q.running ? 'bi-play-circle' : 'bi-stop-circle', all.filter(j => j.queueId === q.id && live(j)).length, view.queue === q.id, pick('', q.id))));
    }

    let toolHost = null;
    function downloads() {
        listHost = h('div'); bulkHost = h('div'); toolHost = h('div');
        const parts = [];
        const offer = captureOffer() || (!S.permissions.downloads && permissionPanel());
        if (offer) parts.push(offer);
        if (view.pick) parts.push(pickPanel());
        if (view.addOpen || (!S.jobs.size && S.permissions.downloads && !view.pick)) parts.push(addPanel());
        parts.push(h('section', { class: 'card bg-body-tertiary border shd-panel' }, toolHost, h('div', { class: 'mdl-split' }, tree(), h('div', { class: 'mdl-split-main' }, statusBar(), bulkHost, listHost))));
        renderList();
        return parts;
    }

    // ---------- Media (scanned on request; streams and protected media are only labelled) ----------
    const mediaView = { tabId: null, result: null, busy: false };
    async function media() {
        const tabs = await webTabs();
        const scan = async () => { mediaView.busy = true; mediaView.result = null; render(); mediaView.result = await send('mediaScan', { tabId: mediaView.tabId }); mediaView.busy = false; render(); };
        const asked = /media=(\d+)/.exec(location.hash);
        if (asked) { mediaView.tabId = Number(asked[1]); history.replaceState(null, '', '#media'); setTimeout(scan, 0); }
        if (!tabs.some(t => t.id === mediaView.tabId)) mediaView.tabId = tabs.length ? (tabs.find(t => t.active) || tabs[0]).id : null;
        const picker = panel('Choose a page', 'Pick an open tab, then choose Find videos. If something cannot be downloaded, Marquis tells you why.',
            btn(mediaView.busy ? 'Looking…' : 'Find videos', scan, 'btn-primary', 'bi-search', { disabled: mediaView.busy || !tabs.length }),
            tabs.length ? h('div', { class: 'shd-form' }, ctl(sel(tabs.map(t => [t.id, tabName(t)]), mediaView.tabId, (v) => { mediaView.tabId = Number(v); mediaView.result = null; render(); }, 'Tab'), '100%'))
                : body(empty('No web pages are open. Open the page with the video in another tab, then come back.', 'bi-window')));
        const r = mediaView.result;
        if (!r) return picker;
        if (!r.ok) return [picker, h('div', { class: 'mdl-notice mdl-tone-danger', role: 'status', text: r.error })];
        const TAG = { file: ['Can be downloaded', 'success'], stream: ['Streaming only', 'muted'], hls: ['Stream', 'muted'], dash: ['Stream', 'muted'], protected: ['Protected', 'warning'], youtube: ['YouTube player', 'info'], unsupported: ['Not available', 'muted'],
            blob: ['Can be saved', 'success'], capture: ['Stream, can be captured', 'info'] };
        const TYPE = { file: 'Direct', hls: 'HLS', dash: 'DASH', stream: 'MediaSource', blob: 'Blob', protected: 'Protected', unsupported: 'Unsupported' }; // how the page plays it
        const capturable = (it) => it.type === 'stream' && it.via === 'mse' && !it.live;
        const tag = (it) => TAG[capturable(it) ? 'capture' : it.type];
        const STATE = { playing: 'Playing', paused: 'Paused', loading: 'Loading', ended: 'Ended', error: 'Cannot be played here' };
        const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
        const add = async (url, filename) => { if (!(await allow(S.settings.backend === 'native'))) return; const res = await send('add', { req: { url, filename, referrer: r.page.url, source: 'media' } }); flash(res.ok ? `Added ${res.job.filename}.` : res.error, res.ok ? 'success' : 'danger'); };
        const rows = r.items.map(it => [
            h('div', { class: 'mdl-name-text' }, h('span', { class: 'mdl-file', title: it.url || '', text: it.filename || it.title || (it.kind === 'audio' ? 'Audio' : 'Video') }),
                h('span', { class: 'mdl-sub', title: it.url || '', text: it.url || it.frame || '' })),
            h('div', { class: 'small' }, [TYPE[it.type] || '', it.picked ? 'The video you chose' : '', STATE[it.state] || '', it.width ? `${it.width}×${it.height}` : '', it.live ? 'Live' : it.duration ? mmss(it.duration) : '', it.type === 'stream' && it.hosts && it.hosts.length ? `from ${it.hosts.join(', ')}` : '', it.size ? C.fmtBytes(it.size) : '', it.mime || '',
                it.variants && it.variants.length ? `qualities: ${it.variants.join(', ')}` : '', it.tracks && it.tracks.length ? `${it.tracks.length} subtitle track${it.tracks.length === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ')),
            h('div', null, h('span', { class: `mdl-status mdl-tone-${it.type === 'file' && !it.confirmed ? 'muted' : tag(it)[1]}`, text: it.type === 'file' && !it.confirmed ? 'File' : tag(it)[0] }), !(it.type === 'file' && it.confirmed) && h('span', { class: 'mdl-sub', title: it.label, text: it.label }),
                it.player && h('span', { class: 'mdl-sub', title: 'Where Marquis found it', text: `Found in the page's ${it.player}` })),
            h('div', { class: 'mdl-actions' }, it.type === 'file' && btn('Download', () => add(it.url, it.filename), 'btn-primary', 'bi-download'),
                (it.type === 'hls' || it.type === 'dash') && btn('Choose quality…', () => streamDialog(it, r.page), 'btn-outline-secondary', 'bi-sliders'),
                capturable(it) && btn('Capture stream…', () => captureDialog(it, r.page), 'btn-outline-secondary', 'bi-record-circle'),
                it.type === 'blob' && btn('Download', () => saveBlob(it, r.page), 'btn-primary', 'bi-download'),
                (it.tracks || []).map(tr => btn(`Subtitles${tr.label ? ` (${tr.label})` : ''}`, () => add(tr.url), 'btn-outline-secondary', 'bi-badge-cc')),
                it.url && iconBtn('Copy link', 'bi-clipboard', () => navigator.clipboard.writeText(it.url).then(() => flash('Link copied.', 'success'))))]);
        return [picker,
            panel(`Found on ${r.page.site}`, r.page.title, null, rows.length ? table(['Name', 'Details', 'Can I download it?', ''], rows, '') : body(empty('No video or audio found on this page. If there is one, start playing it, then choose Find videos again.', 'bi-film')))];
    }

    // Media Source capture (media_capture.js): the tab is reloaded with the capture on, the player's pieces are collected
    // while it plays, and Save builds one file that must pass its checks before it is saved. A partial capture is never
    // saved as if it were the whole video.
    const STAGES = [['detecting', 'Detecting the player'], ['collecting', 'Collecting segments'], ['combining', 'Combining audio and video'], ['validating', 'Validating output'], ['done', 'Completed']];
    async function captureDialog(it, page) {
        if (MediaCapture.active() && MediaCapture.tabId() !== mediaView.tabId) await MediaCapture.stop();
        const tabId = mediaView.tabId, out = h('div'), err = h('div', { class: 'shd-form-error', role: 'status' });
        const name = input(it.title || page.title || 'video', { 'aria-label': 'File name' });
        const save = btn('Save video', async () => {
            err.textContent = '';
            if (!(await allow(false))) return;
            save.disabled = true;
            try {
                const res = await MediaCapture.save(name.value);
                const rec = await send('adoptSaved', { browserId: res.browserId, filename: res.filename, page: page.url, kind: res.kind, size: res.size, container: res.container, tracks: res.tracks });
                flash(rec.ok ? `Saved ${res.filename}.` : `Saved ${res.filename}, but it could not be listed: ${rec.error}`, rec.ok ? 'success' : 'warning');
            } catch (e) { if ((MediaCapture.status() || {}).stage !== 'failed') err.textContent = e.message; } // a failed capture shows its reason once, above
        }, 'btn-primary', 'bi-download', { disabled: true });
        const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
        const draw = (st) => {
            if (!st || !out.isConnected && st.stage !== 'detecting') return;
            const at = STAGES.findIndex(s => s[0] === st.stage), failed = st.stage === 'failed';
            const pct = st.complete ? 100 : st.duration ? Math.min(99, Math.round((st.covered / st.duration) * 100)) : 0;
            const gaps = (st.missing || []).slice(0, 3).map(([a, b]) => `${clock(a)} to ${clock(Math.ceil(b))}`).join(', ');
            out.replaceChildren(...[ // DOM replaceChildren would print false as text
                h('ol', { class: 'mdl-stages', 'aria-label': 'Steps' }, STAGES.map(([k, label], i) => {
                    const state = failed ? (i < Math.max(1, at) ? 'done' : '') : st.stage === 'done' || i < at ? 'done' : i === at ? 'now' : '';
                    return h('li', { class: state ? `is-${state}` : '' }, icon(state === 'done' ? 'bi-check2' : state === 'now' ? 'bi-arrow-right-short' : 'bi-dot'), label);
                }), failed && h('li', { class: 'is-failed' }, icon('bi-x-lg'), 'Failed')),
                failed && h('div', { class: 'mdl-notice mdl-tone-danger', role: 'status', text: st.error }),
                st.stage === 'detecting' && h('div', { class: 'mdl-sub mb-2', text: 'The page was reloaded with the capture on. Start the video in its tab.' }),
                st.stage === 'collecting' && h('div', { class: 'mb-2' },
                    h('div', { class: 'mdl-progress-wrap' }, h('div', { class: 'mdl-progress mdl-tone-info', role: 'progressbar', 'aria-label': 'Collected', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct) },
                        h('div', { class: 'mdl-progress-bar', style: `width:${pct}%` })), h('span', { class: 'mdl-pct', text: `${pct}%` })),
                    h('div', { class: 'mdl-sub', text: `${clock(st.covered)} of ${st.duration ? clock(st.duration) : 'unknown length'} collected${st.tracks.length ? ` (${[...new Set(st.tracks)].join(' and ')})` : ''}. ${st.complete ? 'Everything is here: you can save it.' : st.duration ? `${gaps ? `Missing ${gaps}. ` : ''}Let it play to the end without skipping.` : 'The player has not said how long the video is (a live stream never does), so it cannot be saved yet. Only finished videos can be saved.'}` })),
                st.stage === 'done' && st.saved && h('div', { class: 'mdl-notice mdl-tone-success', role: 'status', text: `Saved ${st.saved.filename} (${C.fmtBytes(st.saved.size)}). It opened and played to its end in your browser before it was saved.` }),
                (st.stage === 'detecting' || st.stage === 'collecting') && field('File name', name),
                err].filter(Boolean));
            save.disabled = !(st.stage === 'collecting' && st.complete);
        };
        const d = dialog(`Capture: ${it.title || page.title || 'video'}`, [
            h('div', { class: 'mdl-sub mb-2', text: 'Marquis collects the pieces this page\'s player loads and joins them into one file. Play the video in its tab from the start to the end; parts you skip are missing and the file is not saved until it is complete. Keep this page open. Nothing is sent anywhere.' }),
            out], [save, btn('Show the tab', () => chrome.tabs.update(tabId, { active: true }).catch(() => {}), 'btn-outline-secondary', 'bi-box-arrow-up-right'),
            btn('Stop and close', () => d.close(), 'btn-outline-secondary')], { wide: true });
        d.addEventListener('close', () => { MediaCapture.stop(); }); // closing it ends the capture and puts the page back
        try { await MediaCapture.start(tabId, draw); } catch (e) { draw({ stage: 'failed', error: e.message, tracks: [] }); }
    }
    async function saveBlob(it, page) {
        if (!(await allow(false))) return;
        flash(`Checking ${it.title || 'the video'}…`, 'info');
        try {
            const res = await MediaCapture.saveBlob(mediaView.tabId, it.frameId, it.src, it.title || page.title, { duration: it.duration });
            const rec = await send('adoptSaved', { browserId: res.browserId, filename: res.filename, page: page.url, kind: 'blob', size: res.size, rebuilt: res.rebuilt });
            flash(rec.ok ? `Saved ${res.filename}.` : `Saved ${res.filename}, but it could not be listed: ${rec.error}`, rec.ok ? 'success' : 'warning');
        } catch (e) { flash(e.message); }
    }

    // Stream (HLS/DASH): the manifest is read first; only an unencrypted, finished stream gets a Download button, and
    // only with the native engine (it fetches the parts in order and joins them; FFmpeg only if the user set it up).
    async function streamDialog(it, page) {
        const out = h('div', null, h('span', { class: 'mdl-sub', text: 'Checking this video…' }));
        const d = dialog(`Video: ${it.title || C.hostOf(it.url)}`, [h('div', { class: 'mdl-sub shd-mono mb-2', text: it.url }), out], [btn('Close', () => d.close())], { wide: true });
        const r = await send('streamInfo', { url: it.url, kind: it.type === 'dash' ? 'dash' : 'hls' });
        if (!r.ok) return out.replaceChildren(h('div', { class: 'shd-form-error', text: r.error }));
        if (r.blocked) return out.replaceChildren(h('div', { class: 'mdl-notice mdl-tone-warning', text: r.blocked }));
        const engineOn = S.native.status === 'connected', caps = S.native.capabilities || {};
        const video = sel(r.video.map(v => [v.value, v.label]), r.video[0].value, () => syncAudio(), 'Quality');
        const audio = sel([['', 'Included in the video (or none)'], ...r.audio.map(a => [a.value, a.label])], '', () => {}, 'Audio');
        const syncAudio = () => { // HLS: the audio group the chosen quality refers to, its default first
            const g = (r.video.find(v => v.value === video.value) || {}).group;
            const pick = r.audio.find(a => a.group === g && a.default) || r.audio.find(a => a.group === g) || (r.kind === 'dash' ? r.audio[0] : null);
            audio.value = pick ? pick.value : '';
        };
        syncAudio();
        const container = sel(r.containers.map(c => [c, c === 'ts' ? 'TS (.ts)' : 'MP4 (.mp4)']), r.containers[0], () => {}, 'File type');
        const name = input(it.title || page.title || 'video', { 'aria-label': 'File name' });
        const err = h('div', { class: 'shd-form-error', role: 'status' });
        out.replaceChildren(
            h('div', { class: 'mdl-notice mdl-tone-success', text: `This video${r.duration ? ` (${Math.round(r.duration / 60)} min)` : ''} can be downloaded.` }),
            h('div', { class: 'mdl-form-grid' }, field('Quality', video), field('Audio', audio, r.audio.length ? 'Separate audio is saved with the video.' : ''), field('File type', container), field('File name', name)),
            h('div', { class: 'mdl-sub mb-2', text: caps.ffmpeg ? 'Picture and sound are joined into one file.' : 'Picture and sound may be saved as two files. To join them, set up FFmpeg (Settings > Advanced settings > Safety and media).' }),
            err);
        const foot = d.querySelector('.mdl-dialog-foot');
        foot.prepend(engineOn
            ? btn('Download', async () => {
                const res = await send('addStream', { kind: r.kind, manifest: r.manifest, video: video.value, audio: audio.value, container: container.value, title: name.value, referrer: page.url });
                if (!res.ok) { err.textContent = res.error; return; }
                d.close(); flash(`Added ${res.job.filename}.`, 'success');
            }, 'btn-primary', 'bi-download')
            : h('span', { class: 'small text-body-secondary', text: 'This kind of video needs the Marquis Download Engine (Settings > Advanced settings).' }));
    }

    // ---------- Queues ----------
    function queues() {
        const all = [...S.jobs.values()];
        const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        const top = panel('All download queues', 'The Priority queue starts first, then the others.',
            h('div', { class: 'd-flex gap-2' }, btn('Start all', () => send('queueAll', { running: true }), 'btn-outline-secondary', 'bi-play-fill'), btn('Stop all', () => send('queueAll', { running: false }), 'btn-outline-secondary', 'bi-stop-fill')),
            row('bi-speedometer2', 'Downloads at the same time', ctl(sel([1, 2, 3, 4, 5, 6, 8, 10].map(x => [x, String(x)]), S.settings.maxActive, (v) => send('setSettings', { patch: { maxActive: Number(v) } }), 'Simultaneous downloads'), '6rem'),
                'More at once is not always faster: they share your internet connection.'));
        const cards = [...S.queues].sort((a, b) => (a.kind === 'priority' ? -1 : 0) - (b.kind === 'priority' ? -1 : 0) || (a.order ?? 9) - (b.order ?? 9)).map(q => {
            const mine = all.filter(j => j.queueId === q.id);
            const act = mine.filter(j => j.status === 'active').length, waiting = mine.filter(j => j.status === 'queued').sort((a, b) => b.priority - a.priority || (a.position ?? a.createdAt) - (b.position ?? b.createdAt));
            const failed = mine.filter(j => j.status === 'failed');
            const sc = q.schedule ? { ...q.schedule } : null;
            const nextStart = sc && sc.enabled ? C.nextStart(sc) : null;
            const saveSc = (patch) => send('saveQueue', { queue: { id: q.id, schedule: { ...sc, ...patch } } });
            const scheduleRows = sc ? [
                row('bi-clock', 'Start and stop on a schedule', sw('Start and stop on a schedule', sc.enabled, (v) => send('saveQueue', { queue: { id: q.id, schedule: { ...sc, enabled: v } } })),
                    sc.enabled ? `Next start: ${nextStart ? when(nextStart) : 'none'}. Your browser must be open. If it was closed at that time, the queue starts when you open it.` : 'Off: start and stop this queue yourself.'),
                sc.enabled && h('div', { class: 'shd-form' },
                    ctl(sel([['daily', 'Every week'], ['once', 'Once, on a date']], sc.mode || 'daily', (v) => saveSc({ mode: v }), 'Repeat'), '10rem'),
                    sc.mode === 'once' && h('input', { type: 'date', class: 'form-control form-control-sm', style: 'width:10rem', value: sc.date || '', 'aria-label': 'Date', onchange: (e) => saveSc({ date: e.target.value }) }),
                    h('label', { class: 'form-label small mb-0', text: 'Start' }), h('input', { type: 'time', class: 'form-control form-control-sm mdl-time', value: sc.start, 'aria-label': 'Start time', onchange: (e) => send('saveQueue', { queue: { id: q.id, schedule: { ...sc, start: e.target.value } } }) }),
                    h('label', { class: 'form-label small mb-0', text: 'Stop' }), h('input', { type: 'time', class: 'form-control form-control-sm mdl-time', value: sc.stop, 'aria-label': 'Stop time (optional)', onchange: (e) => send('saveQueue', { queue: { id: q.id, schedule: { ...sc, stop: e.target.value } } }) }),
                    sc.mode !== 'once' && h('div', { class: 'd-flex flex-wrap gap-1', role: 'group', 'aria-label': 'Days' }, DAYS.map((d, i) => h('label', { class: 'mdl-day' },
                        h('input', { type: 'checkbox', class: 'form-check-input', checked: sc.days.includes(i), onchange: (e) => send('saveQueue', { queue: { id: q.id, schedule: { ...sc, days: e.target.checked ? [...sc.days, i] : sc.days.filter(x => x !== i) } } }) }), d))))
            ] : [];
            const move = (j, dir) => {
                const i = waiting.indexOf(j);
                const before = dir < 0 ? waiting[i - 1] : waiting[i + 2];
                return send('move', { id: j.id, before: before ? before.id : (dir < 0 ? waiting[0].id : null) });
            };
            return panel(q.name, `${{ general: 'General queue', priority: 'Starts before the others', scheduled: 'Starts on its schedule', custom: 'Your queue' }[q.kind] || ''} · ${act} downloading, ${waiting.length} waiting${failed.length ? `, ${failed.length} failed` : ''}`,
                h('div', { class: 'd-flex gap-2' },
                    q.running ? btn('Stop', () => send('queueRun', { id: q.id, running: false }), 'btn-outline-secondary', 'bi-stop-fill') : btn('Start', () => send('queueRun', { id: q.id, running: true }), 'btn-primary', 'bi-play-fill'),
                    q.kind === 'custom' && twoStep('Delete queue', () => send('deleteQueue', { id: q.id }))),
                row('bi-layers', 'Downloads at the same time in this queue', ctl(sel([1, 2, 3, 4, 5, 6, 8, 10].map(x => [x, String(x)]), q.concurrency, (v) => send('saveQueue', { queue: { id: q.id, concurrency: Number(v) } }), 'Downloads at once'), '6rem'),
                    q.running ? 'On: waiting downloads start by themselves.' : 'Stopped: nothing in this queue downloads until you choose Start.'),
                ...scheduleRows,
                row('bi-skip-end', 'When this queue is finished', h('div', { class: 'd-flex flex-wrap gap-2 align-items-center' },
                    ctl(sel([['', 'Do nothing more'], ...S.queues.filter(x => x.id !== q.id).map(x => [x.id, `Start ${x.name}`])], q.onDone?.next || '', (v) => send('saveQueue', { queue: { id: q.id, onDone: { ...(q.onDone || {}), next: v } } }), 'Then'), '12rem'),
                    h('label', { class: 'form-check mb-0 small' }, h('input', { type: 'checkbox', class: 'form-check-input', checked: !!q.onDone?.reveal, 'aria-label': 'Show the last file in its folder',
                        onchange: (e) => send('saveQueue', { queue: { id: q.id, onDone: { ...(q.onDone || {}), reveal: e.target.checked } } }) }), ' Show the last file in its folder')),
                    'Marquis never shuts down your computer or puts it to sleep.'),
                S.native.status === 'connected' && row('bi-speedometer2', 'Speed limit for this queue', ctl(sel([[0, 'No limit'], [128, '128 KB/s'], [256, '256 KB/s'], [512, '512 KB/s'], [1024, '1 MB/s'], [2048, '2 MB/s'], [5120, '5 MB/s']], q.limitKBps || 0,
                    (v) => send('saveQueue', { queue: { id: q.id, limitKBps: Number(v) } }), 'Queue speed limit'), '9rem'), 'Only for downloads made by the download engine. Your browser\'s own downloads cannot be slowed down.'),
                failed.length ? h('div', { class: 'shd-actions' }, btn(`Try ${failed.length} failed again`, async () => { for (const j of failed) await send('control', { id: j.id, cmd: 'retry' }); }, 'btn-outline-secondary', 'bi-arrow-clockwise')) : null,
                waiting.length ? table(['#', 'Waiting', 'Priority', ''], waiting.slice(0, 100).map((j, i) => [String(i + 1), h('span', { class: 'mdl-file', title: j.url, text: j.filename }),
                    ['Low', 'Normal', 'High'][j.priority],
                    h('div', { class: 'mdl-actions' }, iconBtn('Move up', 'bi-arrow-up', () => move(j, -1), { disabled: i === 0 }), iconBtn('Move down', 'bi-arrow-down', () => move(j, 1), { disabled: i === waiting.length - 1 }))]), '') : null);
        });
        const nameIn = h('input', { class: 'form-control form-control-sm', placeholder: 'Queue name', 'aria-label': 'New queue name', maxlength: '40' });
        const err = h('div', { class: 'shd-form-error' });
        const add = panel('New queue', 'Your own queue, for example for large files at night. It can have its own schedule.', null,
            h('div', { class: 'shd-form' }, nameIn, btn('Add queue', async () => {
                const r = await send('saveQueue', { queue: { name: nameIn.value, concurrency: 2, schedule: { enabled: false, start: '01:00', stop: '07:00', days: [0, 1, 2, 3, 4, 5, 6] } } });
                if (!r.ok) err.textContent = r.error; else nameIn.value = '';
            }, 'btn-primary', 'bi-plus-lg'), err));
        return [top, ...cards, add];
    }

    // ---------- Categories ----------
    function categories() {
        const counts = new Map();
        S.jobs.forEach(j => counts.set(j.category, (counts.get(j.category) || 0) + 1));
        const head = panel('Folders', null, null,
            row('bi-folder-symlink', 'Save each category in its own folder', sw('Save each category in its own folder', S.settings.categoryFolders, (v) => send('setSettings', { patch: { categoryFolders: v } })),
                'For example, videos go to Downloads/Videos.'));
        const rowsEls = S.categories.map(c => {
            const folder = h('input', { class: 'form-control form-control-sm', value: c.folder || '', 'aria-label': `${c.name} folder` });
            const exts = h('input', { class: 'form-control form-control-sm', value: (c.exts || []).join(', '), 'aria-label': `${c.name} extensions`, disabled: c.id === 'other' });
            const save = btn('Save', async () => { const r = await send('saveCategory', { category: { id: c.id, folder: folder.value, exts: exts.value } }); flash(r.ok ? `${c.name} saved.` : r.error, r.ok ? 'success' : 'danger'); });
            return [h('span', { class: 'd-inline-flex align-items-center gap-2' }, icon(c.icon || 'bi-folder'), c.name, !c.builtin && h('span', { class: 'shd-tag', text: [c.sites?.length ? 'site' : '', c.pattern ? 'name' : ''].filter(Boolean).join(' + ') || 'yours' })),
                folder, exts, n(counts.get(c.id) || 0), h('div', { class: 'mdl-actions' }, save, !c.builtin && twoStep('Delete', () => send('deleteCategory', { id: c.id })))];
        });
        const f = { name: h('input', { class: 'form-control form-control-sm', placeholder: 'Name', 'aria-label': 'Category name' }),
            folder: h('input', { class: 'form-control form-control-sm', placeholder: 'Folder (default: the name)', 'aria-label': 'Folder' }),
            exts: h('input', { class: 'form-control form-control-sm', placeholder: 'File endings: psd, ai', 'aria-label': 'Extensions' }),
            mimes: h('input', { class: 'form-control form-control-sm', placeholder: 'File type: image/vnd.adobe', 'aria-label': 'MIME types' }),
            sites: h('input', { class: 'form-control form-control-sm', placeholder: 'From website: example.com', 'aria-label': 'Sites' }),
            pattern: h('input', { class: 'form-control form-control-sm', placeholder: 'File name like: invoice-*.pdf', 'aria-label': 'File name pattern' }) };
        const err = h('div', { class: 'shd-form-error' });
        return [head, panel('Categories', 'Change where a kind of file is saved, then choose Save.', null,
            table(['Category', 'Folder', 'File endings', 'Files', ''], rowsEls, '')),
        panel('New category', 'Fill in at least one rule. A file that matches it goes to this category.', null,
            h('div', { class: 'mdl-cat-form' }, Object.values(f), btn('Add category', async () => {
                const r = await send('saveCategory', { category: { name: f.name.value, folder: f.folder.value || f.name.value, exts: f.exts.value, mimes: f.mimes.value, sites: f.sites.value, pattern: f.pattern.value } });
                if (!r.ok) err.textContent = r.error; else Object.values(f).forEach(i => { i.value = ''; });
            }, 'btn-primary', 'bi-plus-lg'), err))];
    }

    // ---------- Insights (only what was observed) ----------
    async function insights() {
        const r = await send('stats');
        const days = (r.ok ? r.days : []).sort((a, b) => a.day.localeCompare(b.day));
        const since = Date.now() - 30 * 864e5;
        const recent = days.filter(d => new Date(`${d.day}T12:00:00`).getTime() >= since);
        const sum = (k) => recent.reduce((a, d) => a + (d[k] || 0), 0);
        const avg = sum('ms') ? sum('bytes') / Math.max(1, sum('ms') / 1000) : 0; // from the stored days: clearing the list keeps it
        if (!recent.length) return panel('Nothing to show yet', 'Your numbers appear here once a download finishes. They stay on this device for 90 days.', null, body(empty('Nothing downloaded in the last 30 days.', 'bi-bar-chart')));
        const series = [];
        for (let i = 29; i >= 0; i--) { const key = DownloadStoreDay(Date.now() - i * 864e5); series.push({ day: key, value: (days.find(d => d.day === key) || {}).completed || 0 }); }
        const merge = (k) => { const m = new Map(); recent.forEach(d => Object.entries(d[k] || {}).forEach(([x, v]) => m.set(x, (m.get(x) || 0) + v))); return [...m].sort((a, b) => b[1] - a[1]).slice(0, 10); };
        const reasons = new Map();
        S.jobs.forEach(j => { if (j.status === 'failed' && j.error) reasons.set(j.error.message, (reasons.get(j.error.message) || 0) + 1); });
        return [h('div', { class: 'shd-tiles' },
            tile('bi-check2-circle', 'Completed', n(sum('completed')), 'last 30 days'),
            tile('bi-hdd', 'Downloaded', C.fmtBytes(sum('bytes')) || '0 B', 'last 30 days'),
            tile('bi-speedometer', 'Average speed', avg ? C.fmtSpeed(avg) : 'n/a', avg ? 'last 30 days' : 'no finished downloads yet'),
            tile('bi-exclamation-octagon', 'Failed', n(sum('failed')), 'last 30 days')),
        panel('Completed downloads per day', 'Last 30 days.', null, body(chart(series, 'Completed downloads'))),
        h('div', { class: 'row g-3' },
            h('div', { class: 'col-lg-6' }, panel('By category', 'Last 30 days.', null, body(rank(merge('byCategory'), (k) => cat(k).name)))),
            h('div', { class: 'col-lg-6' }, panel('By website', 'Last 30 days, top 10 websites.', null, body(rank(merge('bySite')))))),
        panel('Why downloads failed', 'Failed downloads still in your list.', null, body(rank([...reasons].sort((a, b) => b[1] - a[1]).slice(0, 8), (k) => k, 'No failed downloads in the list.')))];
    }
    const DownloadStoreDay = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

    // ---------- Settings ----------
    function settings() {
        const s = S.settings, set = (patch) => send('setSettings', { patch });
        const perm = (name, label, hint, ic) => row(ic, label, S.permissions[name === 'downloads.open' ? 'open' : name]
            ? btn('Remove', async () => { await chrome.permissions.remove({ permissions: [name] }).catch(() => {}); await send('permissionsChanged'); refresh(); }, 'btn-outline-secondary')
            : btn('Allow', async () => { if (await chrome.permissions.request({ permissions: [name] }).catch(() => false)) await send('permissionsChanged'); refresh(); }, 'btn-primary'),
            [S.permissions[name === 'downloads.open' ? 'open' : name] ? 'Allowed.' : 'Not allowed.', hint].join(' '));
        const listInput = (value, label, onsave, rows_ = 3, ph = '') => {
            const ta = h('textarea', { class: 'form-control form-control-sm font-monospace', rows: String(rows_), 'aria-label': label, placeholder: ph, value: (value || []).join('\n') });
            return h('div', { class: 'mdl-list-input' }, ta, btn('Save', () => onsave(ta.value.split(/\n/).map(x => x.trim()).filter(Boolean)), 'btn-outline-secondary'));
        };
        const ic = s.intercept, filters = ic.exts.length + ic.mimes.length > 0;
        const native = S.native || {};
        const engineOn = native.status === 'connected';
        const keyName = (c) => (c ? c.split('+').map(k => k[0].toUpperCase() + k.slice(1)).join('+') : 'Off');
        const chordSel = (label, value, onchange) => ctl(sel([['', 'Off'], ['alt', 'Alt'], ['shift+alt', 'Shift+Alt'], ['ctrl+alt', 'Ctrl+Alt'], ['ctrl+shift', 'Ctrl+Shift'], ['shift', 'Shift'], ['ctrl', 'Ctrl']], value, onchange, label), '9rem');
        const P = S.permissions, ask = (what) => btn('Allow', async () => { if (await chrome.permissions.request(what).catch(() => false)) await send('permissionsChanged'); refresh(); }, 'btn-primary');
        const SITES = { origins: ['http://*/*', 'https://*/*'] }, DOWNLOADS = { permissions: ['downloads'] };
        // A feature whose permission is missing shows what it needs instead of a switch that does nothing.
        const feature = (ic_, label, name, isOn, set_, hint, missing) => (missing ? row(ic_, label, ask(missing), [hint, missing === SITES ? 'Not working: Marquis has no access to web pages.' : 'Not working: your browser has not given Marquis permission to manage downloads, or it was taken back.']) : row(ic_, label, sw(name, isOn, set_), hint));
        const tag = (id, el) => { el.id = id; return el; };
        const jump = (id) => { const box = $(id)?.closest('details'); if (box) box.open = true; $(id)?.scrollIntoView({ block: 'start' }); };
        const nav = (label, list) => h('nav', { class: 'mdl-optnav', 'aria-label': label }, list.map(([id, text]) => h('button', { type: 'button', class: 'btn btn-sm btn-outline-secondary', onclick: () => jump(id) }, text)));
        const script = (isOn) => (!isOn ? 'Off' : !P.sites ? 'Needs access to web pages' : P.pageScript ? 'On' : `Could not start${P.pageScriptError ? `: ${P.pageScriptError}` : ''}`);
        const states = [['Button on videos', script(s.videoControl), s.videoControl && !P.sites && ask(SITES)], ['Button next to links to files', script(s.floating)], ['Right-click menu', s.contextMenu ? 'On' : 'Off'],
            ['Click with a key held', s.modifiers ? `${script(true)} (${keyName(s.keys.force)})` : 'Off'], ['Automatically capture browser downloads', !ic.enabled ? 'Off' : !P.downloads ? 'Not working: no permission to manage downloads' : filters ? `On, only: ${[...ic.exts, ...ic.mimes].join(', ')}` : 'On, every file type', ic.enabled && !P.downloads && ask(DOWNLOADS)],
            ['Websites without buttons', s.floatingExclude.length ? s.floatingExclude.join(', ') : 'None'], ['Permission to manage downloads', P.downloads ? 'Allowed' : 'Not allowed', !P.downloads && ask(DOWNLOADS)], ['Download engine', engineOn ? 'Connected' : 'Not connected']];
        return [nav('Settings sections', [['opt-dl', 'Downloading'], ['opt-capture', 'On web pages'], ['opt-notify', 'Notifications'], ['opt-perm', 'Permissions'], ['opt-data', 'Your list'], ['opt-advanced', 'Advanced settings']]),
            tag('opt-dl', panel('Downloading', null, null,
                row('bi-speedometer2', 'Downloads at the same time', ctl(sel([1, 2, 3, 4, 5, 6, 8, 10].map(x => [x, String(x)]), s.maxActive, (v) => set({ maxActive: Number(v) }), 'Downloads at the same time'), '6rem')),
                row('bi-files', 'When a file with the same name exists', ctl(sel([['uniquify', 'Keep both'], ['overwrite', 'Replace it']], s.conflict, (v) => set({ conflict: v }), 'Same name')),
                    s.conflict === 'overwrite' ? 'The older file with that name is deleted when the new one is saved.' : 'The new file gets a number, like report (1).pdf.'),
                row('bi-link-45deg', 'When you add the same link again', ctl(sel([['ask', 'Ask me'], ['skip', 'Skip it'], ['allow', 'Download it again']], s.duplicate, (v) => set({ duplicate: v }), 'Same link'))))),
            tag('opt-capture', panel('On web pages', 'Ways to download from the pages you visit.', null,
                feature('bi-funnel', 'Automatically capture browser downloads', 'Automatically capture browser downloads', ic.enabled, (v) => set({ intercept: { enabled: v, asked: true } }),
                    `Downloads that websites start are added to My Downloads with their progress${filters ? ' (only the file types you chose)' : ''}. Your browser still downloads the file and shows it in its own list too. ${s.keys.bypass ? `Hold ${keyName(s.keys.bypass)} while clicking a link to leave that one out. ` : ''}Never in private windows.`, !P.downloads && DOWNLOADS),
                ic.enabled && engineOn && row('bi-cpu', 'Let Marquis Download Engine take over', sw('Let Marquis Download Engine take over', ic.engine, (v) => set({ intercept: { engine: v } })),
                    'The engine downloads the file instead of your browser. Your browser\'s copy waits until the engine has really started the same file; if the engine cannot get it (for example because the website needs your sign-in), your browser continues it.'),
                row('bi-mouse2', 'Right-click menu', sw('Right-click menu', s.contextMenu, (v) => set({ contextMenu: v })), 'Right-click a link, picture, video or page to download with Marquis.'),
                feature('bi-play-btn', 'Button on videos', 'Button on videos', s.videoControl, (v) => set({ videoControl: v }), 'Point at a video to see a small Marquis button. It downloads the video when the website allows it, or tells you why it cannot. YouTube videos cannot be downloaded.', !P.sites && SITES),
                feature('bi-cursor', 'Button next to links to files', 'File link button', s.floating, (v) => set({ floating: v }), 'Point at a link to a document, archive, program, picture or video to see the same button.', !P.sites && SITES),
                (s.videoControl || s.floating) && h('div', { class: 'shd-panel-body' }, h('div', { class: 'small fw-semibold mb-1', text: 'Do not show these buttons on (one website per line)' }),
                    listInput(s.floatingExclude, 'Websites without buttons', (v) => set({ floatingExclude: v }), 2, 'example.com')))),
            tag('opt-notify', panel('Notifications', null, null,
                row('bi-bell', 'When a download is finished', sw('Notify on completion', s.notifyComplete, (v) => set({ notifyComplete: v }))),
                row('bi-exclamation-triangle', 'When a download fails', sw('Notify on failure', s.notifyFail, (v) => set({ notifyFail: v }))),
                row('bi-volume-up', 'Play a sound when a download is finished', sw('Completion sound', s.sound, (v) => set({ sound: v })), 'Only while this page is open.'),
                row('bi-bell-slash', 'Silent mode', sw('Silent mode', s.silent, (v) => set({ silent: v })), 'No download notifications at all.'),
                row('bi-clipboard-check', 'Offer links you copied', sw('Clipboard links', s.clipboard, (v) => set({ clipboard: v })), 'When you come back to this page, Marquis offers to download the file links you copied.'))),
            tag('opt-perm', panel('Permissions', 'Your browser asks before Marquis gets a permission. You can take it back here.', null,
                perm('downloads', 'Manage downloads', 'Start, pause and resume downloads.', 'bi-download'),
                perm('downloads.open', 'Open finished files from this page', 'Without it, use Show in folder. Programs are never opened from here.', 'bi-box-arrow-up-right'))),
            tag('opt-data', panel('Your list', 'The list of your downloads stays in this browser.', null,
                h('div', { class: 'shd-actions' },
                    btn('Save as spreadsheet (CSV)', exportCsv, 'btn-outline-secondary', 'bi-filetype-csv'),
                    btn('Save links (text)', exportUrls, 'btn-outline-secondary', 'bi-file-earmark-text', { title: 'One link per line, to open in another browser. Private parts of the links are removed.' }),
                    btn('Add links from a file…', importUrls, 'btn-outline-secondary', 'bi-upload', { title: 'A text file with one link per line. Nothing starts by itself.' })))),
            advanced('Automatic downloads, keyboard shortcuts, data limits and the download engine. Most people never need these.', { class: 'mdl-advanced', id: 'opt-advanced', open: view.advanced, ontoggle: (e) => { view.advanced = e.target.open; } },
                nav('Advanced sections', [['opt-status', 'What works now'], ['opt-info', 'Before downloading'], ['opt-auto', 'Automatic and shortcuts'], ['opt-quota', 'Limits'], ['opt-engine', 'Download engine'],
                    ...(engineOn ? [['opt-conn', 'Connections'], ['opt-servers', 'Servers'], ['opt-proxy', 'Proxy'], ['opt-safety', 'Safety and media']] : [])]),
                tag('opt-status', panel('What works now', 'Look here when a button or menu does not appear.', null, table(['Feature', 'State', ''], states.map(([name, state, action]) => [name, state, h('div', { class: 'mdl-actions' }, action || null)]), ''))),
                tag('opt-info', panel('Before downloading', 'See the size and choose the name and folder before a download starts.', null,
                    row('bi-info-circle', 'Show details for links I add', sw('Details for links I add', s.askInfo.manual, (v) => set({ askInfo: { manual: v } }))),
                    row('bi-info-square', 'Show details for downloads from web pages', sw('Details for downloads from pages', s.askInfo.capture, (v) => set({ askInfo: { capture: v } })), 'For the right-click menu, the buttons on pages and keyboard shortcuts.'))),
                tag('opt-auto', panel('Automatic downloads and shortcuts', null, null,
                    row('bi-keyboard', `${keyName(s.keys.force)}+click a link to download it with Marquis`, sw('Download with a key held', s.modifiers, (v) => set({ modifiers: v })), 'Normal clicks never change.'),
                    s.modifiers && row('bi-keyboard', 'Keys to hold', chordSel('Download with Marquis keys', s.keys.force, (v) => set({ keys: { force: v } })), 'Must differ from the keys that leave a download to your browser.'),
                    ic.enabled && row('bi-keyboard', 'Keys that leave a download to your browser', chordSel('Bypass keys', s.keys.bypass, (v) => set({ keys: { bypass: v } })), 'Hold them while clicking a link.'),
                    ic.enabled && h('div', { class: 'shd-panel-body mdl-capture' },
                        h('label', { class: 'form-label small', text: 'Only these file endings (leave both lists empty to capture every file type)' }),
                        listInput(ic.exts, 'Captured extensions', (v) => set({ intercept: { exts: v.join(' ').split(/[\s,]+/) } }), 2, 'zip exe pdf'),
                        h('label', { class: 'form-label small mt-2', text: 'Only these file types (a file that matches either list is added)' }),
                        listInput(ic.mimes, 'Captured content types', (v) => set({ intercept: { mimes: v.join(' ').split(/[\s,]+/) } }), 2, 'application/zip video/'),
                        h('div', { class: 'd-flex flex-wrap gap-3 mt-2' },
                            h('label', { class: 'small' }, 'Smallest file (KB, 0 = any)', h('input', { type: 'number', min: '0', class: 'form-control form-control-sm', style: 'max-width:10rem', value: String(ic.minSizeKB), 'aria-label': 'Smallest file in KB', onchange: (e) => set({ intercept: { minSizeKB: Number(e.target.value) } }) })),
                            h('label', { class: 'small' }, 'Largest file (KB, 0 = any)', h('input', { type: 'number', min: '0', class: 'form-control form-control-sm', style: 'max-width:10rem', value: String(ic.maxSizeKB || 0), 'aria-label': 'Largest file in KB', onchange: (e) => set({ intercept: { maxSizeKB: Number(e.target.value) } }) }))),
                        h('label', { class: 'form-label small mt-2', text: 'Never from these websites' }),
                        listInput(ic.excludeSites, 'Sites never captured', (v) => set({ intercept: { excludeSites: v } }), 2, 'example.com'),
                        h('label', { class: 'form-label small mt-2', text: 'Never when the link contains (* stands for anything)' }),
                        listInput(ic.excludeUrls, 'Addresses never captured', (v) => set({ intercept: { excludeUrls: v } }), 2, '*/private/*')))),
                tag('opt-quota', quotaPanel()),
                tag('opt-engine', nativePanel(native)),
                ...(engineOn ? engineOptions() : []))
        ];
    }

    // Rolling download quotas, for browser and engine downloads.
    function quotaPanel() {
        const set = (patch) => send('setSettings', { patch });
        // Quotas
        const quotas = S.settings.quotas || [];
        const qMb = input('', { type: 'number', min: '1', 'aria-label': 'Limit (MB)', placeholder: 'MB' });
        const qWin = sel([[3600, 'per hour'], [21600, 'per 6 hours'], [86400, 'per day']], 3600, () => {}, 'Limit period');
        const win = (s) => ({ 3600: 'hour', 21600: '6 hours', 86400: 'day' }[s] || `${Math.round(s / 60)} minutes`);
        return panel('Download limits', 'Useful for a limited internet plan. When a limit is reached, downloads pause and continue by themselves later.', null,
                quotas.length ? table(['Limit', 'Period', ''], quotas.map((q, i) => [`${n(q.mb)} MB`, `per ${win(q.seconds)}`, iconBtn('Remove limit', 'bi-x-lg', () => set({ quotas: quotas.filter((_, k) => k !== i) }))]), '') : body(h('div', { class: 'small text-body-secondary', text: 'No limit set.' })),
                h('div', { class: 'shd-form' }, qMb, ctl(qWin, '9rem'), btn('Add limit', () => { if (!(Number(qMb.value) > 0)) return flash('Type the number of MB.'); set({ quotas: [...quotas, { mb: Number(qMb.value), seconds: Number(qWin.value) }] }); }, 'btn-primary', 'bi-plus-lg')));
    }

    // Engine options: shown only while the engine is connected (each one changes what the engine does).
    function engineOptions() {
        const ns = S.settings.native, caps = S.native.capabilities || {}, set = (patch) => send('setSettings', { patch });
        const num = (label, key, min, max, hint, ic) => row(ic, label, ctl(h('input', { type: 'number', class: 'form-control form-control-sm', min: String(min), max: String(max), value: String(ns[key]), 'aria-label': label,
            onchange: (e) => set({ native: { [key]: Number(e.target.value) } }) }), '7rem'), hint);
        const tag = (id, el) => { el.id = id; return el; };
        // Per-server overrides
        const servers = Object.entries(ns.servers || {});
        const sHost = input('', { 'aria-label': 'Server host name', placeholder: 'files.example.com' });
        const sConn = input('', { type: 'number', min: '0', max: '32', 'aria-label': 'Connections for this server', placeholder: 'connections (0 = default)' });
        const sLimit = input('', { type: 'number', min: '0', 'aria-label': 'Speed limit for this server (KB/s)', placeholder: 'KB/s (0 = none)' });
        // Proxy (password only travels to the engine's memory; never stored)
        const pMode = sel([['system', 'System proxy'], ['none', 'No proxy'], ['http', 'HTTP proxy'], ['socks5', 'SOCKS5 proxy']], ns.proxyMode, (v) => { pBox.hidden = v === 'system' || v === 'none'; }, 'Proxy');
        const pHost = input(ns.proxyHost, { 'aria-label': 'Proxy host' }), pPort = input(ns.proxyPort || '', { type: 'number', min: '1', max: '65535', 'aria-label': 'Proxy port' });
        const pUser = input(ns.proxyUser, { 'aria-label': 'Proxy user name', autocomplete: 'off' }), pPass = input('', { type: 'password', 'aria-label': 'Proxy password', autocomplete: 'off', placeholder: S.native.settings?.proxyUser ? 'kept by the engine until it restarts' : '' });
        const pBox = h('div', { class: 'mdl-form-grid', hidden: ns.proxyMode === 'system' || ns.proxyMode === 'none' }, field('Host', pHost), field('Port', pPort), field('User name (optional)', pUser), field('Password', pPass, 'Sent to the engine only; never saved by Marquis. Type it again after the engine restarts.'));
        const pErr = h('div', { class: 'shd-form-error', role: 'status' });
        return [
            tag('opt-conn', panel('Connections', 'How the engine splits and retries each file. Defaults suit most servers.', null,
                num('Most connections per file', 'maxConnections', 1, 128, 'An upper bound; the engine adds a connection only while it makes the file faster (10% or more).', 'bi-diagram-3'),
                num('Smallest part (KB)', 'segmentKB', 256, 65536, 'Parts smaller than this are never split again. The Maximum profile uses half.', 'bi-grid-3x3'),
                num('Retries per part', 'retries', 0, 20, 'Network errors and 5xx answers are retried; Retry-After from the server is respected.', 'bi-arrow-repeat'),
                num('First retry delay (ms)', 'retryDelayMs', 100, 60000, 'Doubles on each retry, with jitter, up to one minute.', 'bi-hourglass'),
                num('Connect timeout (s)', 'connectTimeoutS', 3, 120, null, 'bi-plug'),
                num('Read timeout (s)', 'readTimeoutS', 5, 600, 'A connection that sends nothing for this long is closed and its part retried.', 'bi-stopwatch'))),
            tag('opt-servers', panel('Servers', 'Limits for one host name, for servers that block many connections or need to be slowed down.', null,
                servers.length ? table(['Server', 'Connections', 'Speed limit', ''], servers.map(([host, v]) => [host, v.maxConnections ? String(v.maxConnections) : 'Default', v.limitKBps ? `${n(v.limitKBps)} KB/s` : 'None',
                    iconBtn(`Remove ${host}`, 'bi-x-lg', () => { const next = { ...ns.servers }; delete next[host]; set({ native: { servers: next } }); })]), '') : null,
                h('div', { class: 'shd-form' }, sHost, sConn, sLimit, btn('Add server', () => {
                    const host = C.hostOf(/^https?:/.test(sHost.value) ? sHost.value : `https://${sHost.value.trim()}`);
                    if (!host) return flash('Type a host name, like files.example.com.');
                    set({ native: { servers: { ...ns.servers, [host]: { maxConnections: Number(sConn.value) || 0, limitKBps: Number(sLimit.value) || 0 } } } });
                }, 'btn-primary', 'bi-plus-lg')))),
            tag('opt-proxy', panel('Proxy', 'For engine downloads only (browser downloads follow the browser\'s proxy).', null,
                h('div', { class: 'shd-panel-body' }, field('Proxy', pMode), pBox, pErr,
                    h('div', { class: 'shd-actions' }, btn('Apply', async () => {
                        await set({ native: { proxyMode: pMode.value, proxyHost: pHost.value, proxyPort: Number(pPort.value) || 0, proxyUser: pUser.value } });
                        if (pPass.value || pUser.value !== (ns.proxyUser || '')) { const r = await send('engineSettings', { secret: { proxyPassword: pPass.value } }); pPass.value = ''; if (!r.ok) { pErr.textContent = r.error; return; } }
                        flash('Proxy applied.', 'success');
                    }, 'btn-primary', 'bi-check2'))))),
            tag('opt-safety', panel('Safety and media', null, null,
                row('bi-shield-check', 'Scan finished files with Microsoft Defender', caps.defender
                    ? sw('Scan with Microsoft Defender', ns.scan === 'defender', (v) => set({ native: { scan: v ? 'defender' : 'none' } }))
                    : h('span', { class: 'small text-body-secondary', text: 'Not available on this computer' }),
                    'The engine asks Defender to scan each file it finished (no files are removed by Marquis). The result shows in Properties. Off by default.'),
                row('bi-film', 'FFmpeg for joining video and audio', null, [caps.ffmpeg ? `Using ${S.native.settings?.ffmpegPath || 'FFmpeg'}.` : 'Not set: a stream with separate video and audio is saved as two files.',
                    'Optional. Install FFmpeg yourself and give the full path to ffmpeg.exe. Marquis only runs it to copy the streams into one file (no re-encoding).']),
                h('div', { class: 'shd-panel-body' }, h('div', { class: 'mdl-list-input' }, input(ns.ffmpegPath, { 'aria-label': 'FFmpeg path', placeholder: 'C:\\Tools\\ffmpeg\\bin\\ffmpeg.exe', id: 'dmFfmpeg' }),
                    btn('Save', () => set({ native: { ffmpegPath: $('dmFfmpeg').value } }), 'btn-outline-secondary')))))];
    }

    function exportUrls() {
        const urls = [...S.jobs.values()].sort((a, b) => a.createdAt - b.createdAt).map(j => C.redactUrl(j.url));
        const a = h('a', { href: URL.createObjectURL(new Blob([[...new Set(urls)].join('\n')], { type: 'text/plain' })), download: 'marquis-addresses.txt' });
        a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }
    function importUrls() {
        const f = h('input', { type: 'file', accept: '.txt,.csv,text/plain', onchange: async () => {
            const file = f.files[0];
            if (!file) return;
            if (file.size > 5 * 1024 * 1024) return flash('That file is larger than 5 MB.');
            const lines = parseLines(await file.text()).ok;
            if (!lines.length) return flash('No web links in that file.');
            view.addText = [view.addText.trim(), ...lines].filter(Boolean).join('\n'); view.addSource = 'manual'; view.addOpen = true;
            location.hash = 'downloads';
        } });
        f.click();
    }
    // Download engine: real controls only once the engine answered; before that, how to install it.
    function nativePanel(native) {
        const s = S.settings, set = (patch) => send('setSettings', { patch });
        const desc = 'An optional desktop app for Windows. It can download faster, limit the speed and run with the browser closed.';
        const connect = async () => {
            // Asked first in the click (Firefox refuses it after an await); granted already = true, no prompt.
            if (!(await chrome.permissions.request({ permissions: ['nativeMessaging'] }).catch(() => false))) return flash('Talking to the engine was not allowed.');
            const r = await send('native', { cmd: 'connect' });
            if (!r.ok) flash(r.native && r.native.status === 'not-installed' ? 'The engine is not installed for this browser yet.' : ((r.native && r.native.error) || r.error || 'The engine did not answer.'));
            refresh();
        };
        if (native.status !== 'connected') {
            const firefox = chrome.runtime.getURL('').startsWith('moz-extension:');
            const cmd = `dotnet MarquisDownloadEngine.dll install ${firefox ? '--firefox' : `--chrome-id ${chrome.runtime.id}`}`;
            const label = { 'not-installed': 'Not installed for this browser', error: 'Could not talk to the engine', connecting: 'Connecting…' }[native.status] || 'Not connected';
            return panel('Download engine', desc, btn('Connect', connect, 'btn-primary', 'bi-plug'),
                row('bi-cpu', label, null, [native.error ? `Your browser said: ${native.error}` : '', 'You do not need it: downloads work in your browser.'].filter(Boolean)),
                h('div', { class: 'shd-panel-body' },
                    h('div', { class: 'small fw-semibold mb-1', text: 'Install once (Windows, needs the .NET 10 runtime)' }),
                    h('div', { class: 'small text-body-secondary mb-2', text: 'Build or unpack the engine folder (see native/README.md), run this command in it, then choose Connect.' }),
                    h('div', { class: 'mdl-list-input' }, h('input', { class: 'form-control form-control-sm font-monospace', readonly: true, value: cmd, 'aria-label': 'Install command' }),
                        btn('Copy', () => navigator.clipboard.writeText(cmd).then(() => flash('Copied.', 'success')), 'btn-outline-secondary', 'bi-clipboard'))));
        }
        const PROFILE = { balanced: ['Balanced', 'Up to 4 connections per file, added only while each one makes it faster.'], max: ['Maximum', 'Up to 16 connections and smaller parts, still added only while they help.'], low: ['Low bandwidth', 'One connection per file.'] };
        return panel('Download engine', desc, btn('Disconnect', async () => { await send('native', { cmd: 'disconnect' }); refresh(); }, 'btn-outline-secondary', 'bi-plug'),
            row('bi-cpu', `Connected: Marquis Download Engine ${native.version || ''}`, null, `Saves into ${native.root || 'its own folder'}.`),
            row('bi-hdd-network', 'Use the engine for new downloads', sw('Use the engine for new downloads', s.backend === 'native', (v) => set({ backend: v ? 'native' : 'browser' })),
                'If a website refuses the engine (for example because you must sign in), your browser downloads the file instead.'),
            row('bi-sliders2', 'Connection profile', ctl(sel(Object.entries(PROFILE).map(([k, v]) => [k, v[0]]), s.native.profile, (v) => set({ native: { profile: v } }), 'Connection profile')), PROFILE[s.native.profile][1]),
            row('bi-speedometer2', 'Speed limit for engine downloads', ctl(sel([[0, 'No limit'], [128, '128 KB/s'], [256, '256 KB/s'], [512, '512 KB/s'], [1024, '1 MB/s'], [2048, '2 MB/s'], [5120, '5 MB/s'], [10240, '10 MB/s']], s.native.limitKBps, (v) => set({ native: { limitKBps: Number(v) } }), 'Speed limit')), 'For all downloads made by the engine together.'),
            row('bi-diagram-2', 'Connections per server', ctl(sel([1, 2, 4, 6, 8, 12, 16].map(x => [x, String(x)]), s.native.maxPerServer, (v) => set({ native: { maxPerServer: Number(v) } }), 'Connections per server')), 'For all downloads made by the engine from one website.'));
    }
    function exportCsv() {
        const cell = (v) => { const s = String(v ?? ''); const safe = /^[=+\-@]/.test(s) ? `'${s}` : s; return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe; };
        const lines = [['Name', 'Status', 'Size', 'Category', 'Queue', 'Site', 'Address', 'Added', 'Finished', 'SHA-256'].join(',')];
        [...S.jobs.values()].sort((a, b) => a.createdAt - b.createdAt).forEach(j => lines.push([j.filename, STATUS[j.status], j.size ?? '', cat(j.category).name, qname(j.queueId), j.site,
            C.redactUrl(j.url), new Date(j.createdAt).toISOString(), j.completedAt ? new Date(j.completedAt).toISOString() : '', j.checksum?.actual || ''].map(cell).join(',')));
        const a = h('a', { href: URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' })), download: 'marquis-downloads.csv' });
        a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }

    // ---------- page wiring ----------
    $('dmAddBtn').addEventListener('click', () => { view.addOpen = true; if (current()[0] !== 'downloads') location.hash = 'downloads'; else render(); setTimeout(() => $('dmAddText')?.focus(), 50); });
    // Site Grabber: "#site-crawl=<address>" starts a new crawl there, "#site-run=<project>" is a scheduled run (the worker's
    // alarm). A run does not take over a page the user is looking at.
    function readGrabber(before) {
        const m = /^#site-(crawl|run)=(.+)$/.exec(location.hash);
        if (!m) return;
        const away = m[1] === 'run' && before && !document.hidden && !/^#site-/.test(before);
        history.replaceState(null, '', away ? before : '#site-crawl');
        let value = m[2];
        try { value = decodeURIComponent(value); } catch { /* as it is */ }
        if (m[1] === 'run') { SiteGrabber.runProject(value.replace(/\W/g, '')); if (away) flash('A scheduled website scan has started. See Scan Website.', 'info'); return; }
        const no = SiteGrabber.begin(value);
        if (no) flash(no);
    }
    SiteGrabber.mount({ render: () => { if (inGrabber()) render(); else sidebar(); }, status: sidebar, go: (id) => { if (location.hash === `#${id}`) render(); else location.hash = id; }, allow: () => allow(S.settings.backend === 'native'), queues: () => S.queues });
    addEventListener('hashchange', async (e) => { readGrabber(new URL(e.oldURL).hash || '#downloads'); await readPick(); render(); $('dmMain').focus(); });
    async function readPick() {
        const i = /info=([a-z0-9]+)/i.exec(location.hash); // a captured download waiting for File Information
        if (i) {
            const r = await send('pendingInfo', { key: i[1] });
            history.replaceState(null, '', '#downloads');
            if (r.ok) { if (S.ready) setTimeout(() => openInfo(r.req), 0); else view.info = r.req; }
            return;
        }
        const m = /pick=([a-z0-9]+)/i.exec(location.hash);
        if (!m) return;
        const r = await send('pendingLinks', { key: m[1] });
        if (r.ok) { view.pick = { links: r.links, referrer: r.referrer, source: r.source, pageUrl: r.pageUrl }; }
        history.replaceState(null, '', '#downloads');
    }
    // Drag and drop: links (text/uri-list) or text with links, dropped anywhere, go to the Add form.
    let dragDepth = 0;
    const accepts = (e) => [...(e.dataTransfer?.types || [])].some(t => t === 'text/uri-list' || t === 'text/plain');
    addEventListener('dragenter', (e) => { if (!accepts(e)) return; dragDepth++; $('dmDrop').classList.add('show'); });
    addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('dmDrop').classList.remove('show'); } });
    addEventListener('dragover', (e) => { if (accepts(e)) e.preventDefault(); });
    addEventListener('drop', (e) => {
        if (!accepts(e)) return;
        e.preventDefault(); dragDepth = 0; $('dmDrop').classList.remove('show');
        const text = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain') || '';
        const lines = text.split(/\r?\n/).filter(l => l && !l.startsWith('#'));
        if (!lines.length) return;
        view.addText = [view.addText.trim(), ...lines].filter(Boolean).join('\n');
        view.addSource = 'drop'; view.addOpen = true;
        location.hash === '#downloads' || !location.hash ? render() : (location.hash = 'downloads');
    });
    // Clipboard offer (setting): file links on the clipboard when this page comes to the front.
    let lastClip = '';
    addEventListener('focus', async () => {
        if (!S.settings.clipboard) return;
        try {
            const t = (await navigator.clipboard.readText()).slice(0, 20000);
            if (!t || t === lastClip) return;
            lastClip = t;
            const files = MarquisUrlList.extract(t).filter(u => /\.[a-z0-9]{2,5}(\?|$)/i.test(new URL(C.checkUrl(u).url || 'https://x/').pathname));
            if (!files.length) return;
            view.notice = null;
            flash(`${files.length} file link${files.length === 1 ? '' : 's'} copied.`, 'info');
            const el = $('dmNotice');
            if (el) el.append(' ', btn('Add to My Downloads', () => { view.addText = [view.addText.trim(), ...files].filter(Boolean).join('\n'); view.addSource = 'clipboard'; view.addOpen = true; render(); }, 'btn-link btn-sm p-0'));
        } catch { /* clipboard not readable now */ }
    });

    readGrabber('');
    readPick().then(connect);
})();
