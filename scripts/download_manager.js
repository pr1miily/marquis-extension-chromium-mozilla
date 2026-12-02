// Marquis Download Manager page (download_manager.html): Downloads, Queues, Categories, Insights, Settings, plus the
// link picker (#pick=<key>, filled by the right-click "Choose links" actions) and adding by address, clipboard or
// drag and drop. It shows what the worker's DownloadService reports and sends every change back to it; it never
// starts a download itself. Strings from pages and servers are set as text (MarquisUI.h).
(() => {
    const { h, icon, btn, iconBtn, sw, sel, ctl, row, panel, body, empty, table, tile, rank, chart, twoStep, n, when } = MarquisUI;
    const C = DownloadCore;
    const $ = (id) => document.getElementById(id);
    const send = (op, extra = {}) => chrome.runtime.sendMessage({ action: 'dl', op, ...extra }).catch(e => ({ ok: false, error: e.message }));
    const S = { jobs: new Map(), queues: [], categories: [], settings: C.DEFAULT_SETTINGS, permissions: {}, native: { status: 'absent' }, ready: false, stats: [] };
    const view = { status: 'all', q: '', category: '', queue: '', selected: new Set(), open: null, limit: 200, addOpen: false, addText: '', addSource: 'manual', addResult: null, pick: null, notice: null };
    const STATUS = { active: 'Downloading', queued: 'Queued', scheduled: 'Scheduled', paused: 'Paused', completed: 'Completed', failed: 'Failed', canceled: 'Cancelled' };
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
        clearTimeout(renderTimer);
        renderTimer = setTimeout(() => { if (typing()) return scheduleRender(); render(); }, 300);
    }
    const AREAS = [
        ['downloads', 'Downloads', 'bi-download', downloads, 'Everything Marquis downloaded or is downloading, with its progress and actions.'],
        ['media', 'Media', 'bi-film', media, 'Video and audio on an open tab: what can be downloaded, and what cannot.'],
        ['queues', 'Queues', 'bi-list-ol', queues, 'The order and number of downloads that run at once, and when scheduled queues start and stop.'],
        ['categories', 'Categories', 'bi-folder2', categories, 'How files are sorted by type, site or name, and the folder each type is saved in.'],
        ['insights', 'Insights', 'bi-bar-chart', insights, 'What this browser downloaded through Marquis. Counted on this device only.'],
        ['settings', 'Settings', 'bi-sliders', settings, 'Permissions, capture from web pages, notifications and the native engine.'],
    ];
    const current = () => AREAS.find(a => a[0] === location.hash.slice(1).split('=')[0]) || AREAS[0];

    function sidebar() {
        const all = [...S.jobs.values()];
        const act = all.filter(j => j.status === 'active').length, queued = all.filter(j => j.status === 'queued').length;
        $('dmBrand').className = `shd-brand shd-tone-${act ? 'on' : 'off'}`;
        $('dmState').textContent = !S.permissions.downloads ? 'Not allowed yet' : act ? `${act} downloading${queued ? ` · ${queued} queued` : ''}` : queued ? `${queued} queued` : 'Idle';
        const [id] = current();
        $('dmNav').replaceChildren(...AREAS.map(([aid, label, ic]) => h('a', { class: aid === id ? 'active' : null, href: `#${aid}`, 'aria-current': aid === id ? 'page' : null },
            icon(ic), label, aid === 'downloads' && act ? h('span', { class: 'shd-tag ms-auto', text: String(act) }) : null)),
            h('a', { href: 'site_grabber.html', target: '_blank' }, icon('bi-diagram-3'), 'Site Grabber'));
        const native = S.native.status === 'connected';
        $('dmFoot').replaceChildren(icon('bi-lock'), ' Download records stay on this device. ',
            h('div', { class: 'mt-1' }, icon(native ? 'bi-cpu' : 'bi-globe2'), native ? ' Native engine connected' : ' Downloads run in the browser'));
    }

    async function render() {
        if (!S.ready) return;
        try {
            sidebar();
            const [, title, , fn, desc] = current();
            const content = await fn();
            const keepScroll = scrollY;
            $('dmMain').replaceChildren(h('div', { class: 'shd-main-inner' },
                h('header', { class: 'shd-head' }, h('h1', { text: title }), h('p', { text: desc })), ...[content].flat()));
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
    function sorted(list) {
        return list.sort((a, b) => view.status === 'queued'
            ? (b.priority - a.priority) || (a.position ?? a.createdAt) - (b.position ?? b.createdAt)
            : (b.status === 'active') - (a.status === 'active') || (b.createdAt - a.createdAt));
    }

    function permissionPanel() {
        return panel('Allow Marquis to manage downloads', 'Marquis downloads through the browser\'s own download system. The browser asks once; you can take the permission back here in Settings at any time.', null,
            body(h('div', { class: 'd-flex flex-wrap align-items-center gap-2' },
                btn('Allow downloads', async () => {
                    const ok = await chrome.permissions.request({ permissions: ['downloads'] }).catch(() => false);
                    if (ok) await send('permissionsChanged');
                    await refresh();
                }, 'btn-primary', 'bi-check2'),
                h('span', { class: 'small text-body-secondary', text: 'Needed for adding, pausing, resuming and capturing downloads. Nothing is sent anywhere.' }))));
    }

    function statusBar() {
        const all = [...S.jobs.values()];
        const count = (s) => all.filter(j => s === 'all' || j.status === s || (s === 'queued' && j.status === 'scheduled') || (s === 'failed' && j.status === 'canceled')).length;
        const tabs = [['all', 'All'], ['active', 'Active'], ['queued', 'Queued'], ['paused', 'Paused'], ['completed', 'Completed'], ['failed', 'Failed']];
        return h('div', { class: 'mdl-filters' },
            h('div', { class: 'btn-group btn-group-sm flex-wrap', role: 'group', 'aria-label': 'Show downloads' }, tabs.map(([s, label]) =>
                h('button', { type: 'button', class: `btn btn-outline-secondary${view.status === s ? ' active' : ''}`, 'aria-pressed': String(view.status === s), onclick: () => { view.status = s; view.limit = 200; render(); } },
                    label, h('span', { class: 'mdl-count', text: String(count(s)) })))),
            h('input', { class: 'form-control form-control-sm mdl-search', type: 'search', placeholder: 'Search downloads', 'aria-label': 'Search downloads', value: view.q,
                oninput: (e) => { view.q = e.target.value; clearTimeout(statusBar.t); statusBar.t = setTimeout(renderList, 200); } }),
            ctl(sel([['', 'All categories'], ...S.categories.map(c => [c.id, c.name])], view.category, (v) => { view.category = v; render(); }, 'Category'), '10rem'),
            ctl(sel([['', 'All queues'], ...S.queues.map(q => [q.id, q.name])], view.queue, (v) => { view.queue = v; render(); }, 'Queue'), '9rem'));
    }

    function actions(j) {
        const a = [];
        const c = (label, ic, cmd) => iconBtn(label, ic, async () => { const r = await send('control', { id: j.id, cmd }); if (!r.ok) flash(r.error); });
        if (j.status === 'active') a.push(c('Pause', 'bi-pause-fill', 'pause'));
        if (j.status === 'paused' || (j.status === 'failed' && j.resume && j.resume.canResume)) a.push(c('Resume', 'bi-play-fill', 'resume'));
        if (j.status === 'failed' || j.status === 'canceled') a.push(c(j.backend === 'native' ? 'Retry (the engine continues only what it can verify)' : 'Retry from the start', 'bi-arrow-clockwise', 'retry'));
        if (live(j)) a.push(c('Cancel', 'bi-x-lg', 'cancel'));
        if (j.status === 'completed' && j.backend === 'browser' && j.browserId != null) {
            if (j.category !== 'programs') a.push(iconBtn('Open file', 'bi-box-arrow-up-right', () => openFile(j)));
            a.push(c('Show in folder', 'bi-folder2-open', 'show'));
        }
        if (j.status === 'completed' && j.backend === 'native') a.push(c('Show in folder', 'bi-folder2-open', 'show'));
        if (!live(j)) a.push(iconBtn('Remove from the list (the file stays)', 'bi-x-circle', () => send('control', { id: j.id, cmd: 'remove' })));
        return h('div', { class: 'mdl-actions' }, a);
    }

    // Opening a file needs "downloads.open", asked for on the first click (the browser needs that click).
    async function openFile(j) {
        try {
            if (!(await chrome.permissions.contains({ permissions: ['downloads.open'] })) && !(await chrome.permissions.request({ permissions: ['downloads.open'] }))) return flash('Opening files was not allowed.');
            await chrome.downloads.open(j.browserId);
        } catch (e) { flash(e.message); }
    }

    function progressCell(j) {
        const p = pct(j);
        if (j.status === 'completed') return h('span', { class: 'small text-body-secondary', text: when(j.completedAt) });
        if ((!live(j) && j.status !== 'failed') || ((j.status === 'queued' || j.status === 'failed') && !j.received)) return h('span', { class: 'small text-body-secondary', text: j.status === 'queued' ? 'Waiting' : '' });
        return h('div', { class: 'mdl-progress-wrap' },
            h('div', { class: `mdl-progress mdl-tone-${TONE[j.status]}`, role: 'progressbar', 'aria-label': `${j.filename} progress`, 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': p == null ? null : String(p) },
                h('div', { class: `mdl-progress-bar${p == null && j.status === 'active' ? ' mdl-indeterminate' : ''}`, style: `width:${p == null ? (j.status === 'active' ? 30 : 0) : p}%` })),
            h('span', { class: 'mdl-pct', text: p == null ? (j.received ? C.fmtBytes(j.received) : '') : `${p}%` }));
    }
    const sizeText = (j) => (live(j) && j.received && j.size ? `${C.fmtBytes(j.received)} of ${C.fmtBytes(j.size)}` : C.fmtBytes(j.size) || (j.received ? C.fmtBytes(j.received) : 'Unknown'));
    const statusCell = (j) => h('div', null, h('span', { class: `mdl-status mdl-tone-${TONE[j.status]}`, text: STATUS[j.status] }),
        j.status === 'active' && h('div', { class: 'mdl-sub', text: [C.fmtSpeed(j.speed), j.eta != null ? `${C.fmtEta(j.eta)} left` : ''].filter(Boolean).join(' · ') }),
        j.status === 'failed' && j.error && h('div', { class: 'mdl-sub text-danger-emphasis', title: j.error.message, text: j.error.message }));

    function jobRow(j) {
        const check = h('input', { class: 'form-check-input', type: 'checkbox', 'aria-label': `Select ${j.filename}`, checked: view.selected.has(j.id),
            onclick: (e) => e.stopPropagation(), onchange: (e) => { e.target.checked ? view.selected.add(j.id) : view.selected.delete(j.id); renderBulk(); } });
        const c = cat(j.category);
        const name = h('button', { type: 'button', class: 'mdl-name', 'aria-expanded': String(view.open === j.id), onclick: () => { view.open = view.open === j.id ? null : j.id; renderList(); } },
            h('span', { class: 'mdl-file-icon' }, icon(c.icon || 'bi-file-earmark')),
            h('span', { class: 'mdl-name-text' }, h('span', { class: 'mdl-file', title: j.filename, text: j.filename }),
                h('span', { class: 'mdl-sub', text: [j.site, j.backend === 'native' ? 'Native engine' : null, j.warning ? 'Check details' : null].filter(Boolean).join(' · ') })));
        const refs = { size: h('td', { class: 'mdl-size', text: sizeText(j) }), prog: h('td', null, progressCell(j)), status: h('td', null, statusCell(j)), act: h('td', { class: 'text-end' }, actions(j)) };
        const tr = h('tr', { class: view.open === j.id ? 'mdl-open' : null }, h('td', { class: 'mdl-check' }, check), h('td', { class: 'mdl-name-cell' }, name), refs.size, refs.prog, refs.status, refs.act);
        rows.set(j.id, { tr, refs, status: j.status, filename: j.filename });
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
            r.refs.size.textContent = sizeText(j);
            r.refs.prog.replaceChildren(progressCell(j));
            r.refs.status.replaceChildren(statusCell(j));
        }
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
        const resume = j.backend === 'native' ? (j.resume.canResume ? 'The engine can continue it: the server confirmed the same file (ETag or Last-Modified).' : 'Cannot continue safely: an interruption restarts it from the beginning.')
            : (j.status === 'completed' ? '' : j.resume.canResume ? 'The browser can continue this download.' : 'The browser cannot continue it: Retry starts from the beginning.');
        return h('div', { class: 'mdl-details' },
            h('dl', { class: 'mdl-dl' },
                item('Address', mono(j.url)), item('Final address', j.finalUrl && j.finalUrl !== j.url ? mono(j.finalUrl) : ''),
                item('Saved as', j.path ? mono(j.path) : ''), item('Site', j.site), item('Added from', C.SOURCES[j.source] || j.source),
                item('Type', j.mime), item('Added', when(j.createdAt)), item('Started', when(j.startedAt)), item('Finished', when(j.completedAt)),
                item('Backend', j.backend === 'native' ? `Native engine${j.connections ? ` · ${j.connections} connections` : ''}` : 'Browser download (one connection)'),
                item('Resume', resume), item('Note', j.warning), item('Error', j.error ? `${j.error.message} (${j.error.code})` : '')),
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
        const expected = h('input', { class: 'form-control form-control-sm shd-mono', value: cs.expected || '', placeholder: 'Expected SHA-256 (64 hex characters)', 'aria-label': 'Expected SHA-256',
            onchange: async (e) => { const r = await send('edit', { id: j.id, patch: { expected: e.target.value } }); if (!r.ok) flash(r.error); } });
        const file = h('input', { type: 'file', class: 'd-none', onchange: async (e) => {
            const f = e.target.files[0];
            if (!f) return;
            out.textContent = 'Checking 0%';
            const hex = await hashFile(f, (p) => { out.textContent = `Checking ${Math.floor(p * 100)}%`; });
            const r = await send('edit', { id: j.id, patch: { actual: hex, file: f.name, size: f.size } });
            if (!r.ok) out.textContent = r.error; else say(r.job.checksum);
        } });
        return h('div', { class: 'mdl-checksum' }, h('div', { class: 'small fw-semibold', text: 'Integrity (SHA-256)' }),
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
        if (!bulkHost) return;
        const ids = [...view.selected].filter(id => S.jobs.has(id));
        if (!ids.length) return bulkHost.replaceChildren();
        const each = async (cmd) => { for (const id of ids) await send('control', { id, cmd }); };
        bulkHost.replaceChildren(h('div', { class: 'shd-actions' }, h('strong', { class: 'small', text: `${ids.length} selected` }),
            btn('Resume', () => each('resume'), 'btn-outline-secondary', 'bi-play-fill'), btn('Pause', () => each('pause'), 'btn-outline-secondary', 'bi-pause-fill'),
            btn('Retry', () => each('retry'), 'btn-outline-secondary', 'bi-arrow-clockwise'), btn('Cancel', () => each('cancel'), 'btn-outline-secondary', 'bi-x-lg'),
            ctl(sel([['', 'Move to queue…'], ...S.queues.map(q => [q.id, q.name])], '', async (v) => { if (!v) return; for (const id of ids) await send('move', { id, queueId: v }); }, 'Move to queue'), '10rem'),
            btn('Remove from list', async () => { for (const id of ids) if (!live(S.jobs.get(id))) await send('control', { id, cmd: 'remove' }); view.selected.clear(); renderBulk(); }, 'btn-outline-secondary', 'bi-x-circle'),
            btn('Clear selection', () => { view.selected.clear(); renderList(); }, 'btn-link btn-sm')));
    }

    function renderList() {
        if (!listHost) return;
        rows.clear();
        const list = sorted([...S.jobs.values()].filter(matches));
        if (!list.length) {
            listHost.replaceChildren(body(empty(S.jobs.size ? 'Nothing matches these filters.' : 'No downloads yet. Add an address, drop links here, or right-click a link on any page.', 'bi-download')));
            return renderBulk();
        }
        const shown = list.slice(0, view.limit);
        const all = h('input', { class: 'form-check-input', type: 'checkbox', 'aria-label': 'Select all shown', checked: shown.every(j => view.selected.has(j.id)),
            onchange: (e) => { shown.forEach(j => e.target.checked ? view.selected.add(j.id) : view.selected.delete(j.id)); renderList(); } });
        const trs = [];
        for (const j of shown) {
            trs.push(jobRow(j));
            if (view.open === j.id) trs.push(h('tr', { class: 'mdl-detail-row' }, h('td', { colspan: '6' }, details(j))));
        }
        listHost.replaceChildren(h('div', { class: 'shd-table-wrap mdl-table-wrap' }, h('table', { class: 'table shd-table mdl-table' },
            h('thead', null, h('tr', null, h('th', { scope: 'col', class: 'mdl-check' }, all), ...['Name', 'Size', 'Progress', 'Status', ''].map(t => h('th', { scope: 'col', text: t })))),
            h('tbody', null, trs))),
            list.length > shown.length && h('div', { class: 'shd-actions' }, h('span', { class: 'small text-body-secondary', text: `Showing ${shown.length} of ${list.length}.` }),
                btn('Show more', () => { view.limit += 200; renderList(); })));
        renderBulk();
    }

    let flashTimer = 0;
    function flash(text, tone = 'danger') {
        view.notice = { text, tone };
        const el = $('dmNotice');
        if (el) { el.className = `mdl-notice mdl-tone-${tone}`; el.textContent = text; el.hidden = false; }
        clearTimeout(flashTimer);
        flashTimer = setTimeout(() => { view.notice = null; const x = $('dmNotice'); if (x) x.hidden = true; }, 6000);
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
        const ta = h('textarea', { class: 'form-control font-monospace', rows: '4', id: 'dmAddText', placeholder: 'One address per line, or paste text with links in it', 'aria-label': 'Addresses to download', value: view.addText });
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
            info.textContent = ta.value.trim() ? `${ok.length} address${ok.length === 1 ? '' : 'es'} ready${bad.length ? `, ${bad.length} line${bad.length === 1 ? '' : 's'} skipped (${bad[0].error})` : ''}.` : '';
            one.hidden = ok.length !== 1;
        };
        ta.addEventListener('input', update);
        const result = h('div', { id: 'dmAddResult' });
        const showResult = (r) => { view.addResult = r; result.replaceChildren(r ? r : ''); };
        async function submit(extra = {}) {
            const { ok } = parseLines(ta.value);
            if (!ok.length) return showResult(h('div', { class: 'shd-form-error', text: 'Add at least one http or https address.' }));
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
        const at = h('input', { type: 'datetime-local', class: 'form-control form-control-sm', style: 'width:13rem', title: 'Start at (native scheduler: runs with the browser closed)', 'aria-label': 'Start at (native engine)', hidden: backend !== 'native', onchange: (e) => { startAt = e.target.value; } });
        one.replaceChildren(name, note, sum);
        update();
        return panel('Add downloads', 'Type or paste addresses, use the clipboard, or drop links anywhere on this page.', iconBtn('Close', 'bi-x-lg', () => { view.addOpen = false; render(); }),
            body(ta, info,
                h('div', { class: 'mdl-add-row' },
                    ctl(sel(S.queues.map(q => [q.id, q.name]), queue, (v) => { queue = v; }, 'Queue'), '9rem'),
                    ctl(sel([[1, 'Normal priority'], [2, 'High priority'], [0, 'Low priority']], priority, (v) => { priority = Number(v); }, 'Priority'), '9.5rem'),
                    ctl(sel([['now', 'Start when the queue allows'], ['later', 'Add paused']], when_, (v) => { when_ = v; }, 'When'), '13rem'),
                    engineOn && ctl(sel([['browser', 'Browser download'], ['native', 'Native engine']], backend, (v) => { backend = v; at.hidden = v !== 'native'; }, 'Download with'), '11rem'),
                    engineOn && at,
                    btn('Paste from clipboard', async () => {
                        try { const t = await navigator.clipboard.readText(); ta.value = [ta.value.trim(), t.trim()].filter(Boolean).join('\n'); view.addSource = 'clipboard'; update(); }
                        catch { flash('The clipboard could not be read.'); }
                    }, 'btn-outline-secondary', 'bi-clipboard'),
                    btn('Add', () => submit(), 'btn-primary', 'bi-plus-lg')),
                h('div', { class: 'mdl-add-one-wrap' }, one), result));
        function duplicateChoice(existing, again, nameInput) {
            return h('div', { class: 'shd-note mt-2' }, h('span', { text: `${existing.filename} was already downloaded${existing.completedAt ? ` on ${when(existing.completedAt)}` : ''}.` }),
                btn('Skip', () => showResult(null)),
                btn('Keep both', () => again({ duplicate: 'allow', conflict: 'uniquify' }), 'btn-outline-secondary'),
                btn('Rename…', () => { one.hidden = false; nameInput.focus(); showResult(h('div', { class: 'mdl-sub', text: 'Type the new name, then Add.' })); }, 'btn-outline-secondary'),
                twoStep('Replace the existing file', () => again({ duplicate: 'allow', conflict: 'overwrite' }), 'btn-outline-danger', 'bi-arrow-repeat'));
        }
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
        return panel(`Choose links from ${host}`, `${items.length} link${items.length === 1 ? '' : 's'} found ${p.source === 'selection' ? 'in your selection' : 'on the page'}. Nothing is downloaded until you choose Add.`,
            iconBtn('Close', 'bi-x-lg', () => { view.pick = null; history.replaceState(null, '', '#downloads'); render(); }),
            h('div', { class: 'shd-actions' },
                ctl(sel([['files', 'Files only'], ['all', 'Everything'], ...[...groups].map(([k, v]) => [k, `${label(k)} (${v})`])], f.type, (v) => { f.type = v; render(); }, 'Show'), '12rem'),
                h('input', { class: 'form-control form-control-sm', style: 'max-width:16rem', type: 'search', placeholder: 'Filter', 'aria-label': 'Filter links', value: f.q, onchange: (e) => { f.q = e.target.value; render(); } }),
                btn('Choose all shown', () => { visible.forEach(i => f.chosen.add(i.url)); render(); }), btn('Choose none', () => { f.chosen.clear(); render(); })),
            h('div', { class: 'mdl-pick-list' }, list.length ? list : empty('No links of this kind.')),
            h('div', { class: 'shd-actions' }, count, ctl(sel(S.queues.map(q => [q.id, q.name]), queue, (v) => { queue = v; }, 'Queue'), '9rem'),
                btn('Add chosen', async () => {
                    if (!f.chosen.size) return flash('Choose at least one link.');
                    const r = await send('addMany', { reqs: [...f.chosen].map(url => ({ url, referrer: p.referrer || p.pageUrl })), common: { queueId: queue, source: p.source === 'selection' ? 'selection' : 'links', duplicate: 'skip' } });
                    if (!r.ok) return flash(r.error);
                    flash(`Added ${r.added}${r.skipped.length ? `, skipped ${r.skipped.length} (already in the list or not downloadable)` : ''}.`, 'success');
                    view.pick = null; history.replaceState(null, '', '#downloads'); render();
                }, 'btn-primary', 'bi-download')));
    }

    function downloads() {
        listHost = h('div'); bulkHost = h('div');
        const parts = [];
        if (!S.permissions.downloads) parts.push(permissionPanel());
        parts.push(h('div', { id: 'dmNotice', class: view.notice ? `mdl-notice mdl-tone-${view.notice.tone}` : 'mdl-notice', role: 'status', hidden: !view.notice, text: view.notice ? view.notice.text : '' }));
        if (view.pick) parts.push(pickPanel());
        if (view.addOpen || (!S.jobs.size && S.permissions.downloads && !view.pick)) parts.push(addPanel());
        parts.push(h('section', { class: 'card bg-body-tertiary border shd-panel' }, statusBar(), bulkHost, listHost));
        renderList();
        return parts;
    }

    // ---------- Media (scanned on request; streams and protected media are only labelled) ----------
    const mediaView = { tabId: null, result: null, busy: false };
    async function media() {
        const tabs = (await chrome.tabs.query({})).filter(t => /^https?:/.test(t.url || ''));
        const scan = async () => { mediaView.busy = true; mediaView.result = null; render(); mediaView.result = await send('mediaScan', { tabId: mediaView.tabId }); mediaView.busy = false; render(); };
        const asked = /media=(\d+)/.exec(location.hash);
        if (asked) { mediaView.tabId = Number(asked[1]); history.replaceState(null, '', '#media'); setTimeout(scan, 0); }
        if (!tabs.some(t => t.id === mediaView.tabId)) mediaView.tabId = tabs.length ? (tabs.find(t => t.active) || tabs[0]).id : null;
        const picker = panel('Find media on a tab', 'Reads the video and audio a page shows, only when you ask. Streams and protected video are listed with the reason they cannot be downloaded.',
            btn(mediaView.busy ? 'Scanning…' : 'Scan', scan, 'btn-primary', 'bi-search', { disabled: mediaView.busy || !tabs.length }),
            tabs.length ? h('div', { class: 'shd-form' }, ctl(sel(tabs.map(t => [t.id, `${C.hostOf(t.url)}: ${(t.title || '').slice(0, 70)}`]), mediaView.tabId, (v) => { mediaView.tabId = Number(v); mediaView.result = null; render(); }, 'Tab'), '100%'))
                : body(empty('No web pages are open.', 'bi-window')));
        const r = mediaView.result;
        if (!r) return picker;
        if (!r.ok) return [picker, h('div', { class: 'mdl-notice mdl-tone-danger', role: 'status', text: r.error })];
        const TAG = { file: ['Downloadable', 'success'], stream: ['Stream', 'muted'], hls: ['Stream', 'muted'], dash: ['Stream', 'muted'], protected: ['Protected', 'warning'] };
        const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
        const add = async (url, filename) => { const res = await send('add', { req: { url, filename, referrer: r.page.url, source: 'media' } }); flash(res.ok ? `Added ${res.job.filename}.` : res.error, res.ok ? 'success' : 'danger'); };
        const rows = r.items.map(it => [
            h('div', { class: 'mdl-name-text' }, h('span', { class: 'mdl-file', title: it.url || '', text: it.filename || it.title || (it.kind === 'audio' ? 'Audio' : 'Video') }),
                h('span', { class: 'mdl-sub', title: it.url || '', text: it.url || it.frame || '' })),
            h('div', { class: 'small' }, [it.width ? `${it.width}×${it.height}` : '', it.duration ? mmss(it.duration) : '', it.size ? C.fmtBytes(it.size) : '', it.mime || '',
                it.variants && it.variants.length ? `qualities: ${it.variants.join(', ')}` : '', it.tracks && it.tracks.length ? `${it.tracks.length} subtitle track${it.tracks.length === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ')),
            h('div', null, h('span', { class: `mdl-status mdl-tone-${TAG[it.type][1]}`, text: TAG[it.type][0] }), h('span', { class: 'mdl-sub', title: it.label, text: it.label })),
            h('div', { class: 'mdl-actions' }, it.type === 'file' && btn('Download', () => add(it.url, it.filename), 'btn-primary', 'bi-download'),
                (it.tracks || []).map(tr => btn(`Subtitles${tr.label ? ` (${tr.label})` : ''}`, () => add(tr.url), 'btn-outline-secondary', 'bi-badge-cc')),
                it.url && iconBtn('Copy address', 'bi-clipboard', () => navigator.clipboard.writeText(it.url).then(() => flash('Address copied.', 'success'))))]);
        return [picker, h('div', { id: 'dmNotice', class: view.notice ? `mdl-notice mdl-tone-${view.notice.tone}` : 'mdl-notice', role: 'status', hidden: !view.notice, text: view.notice ? view.notice.text : '' }),
            panel(`Media on ${r.page.site}`, r.page.title, null, rows.length ? table(['Media', 'Details', 'Status', ''], rows, '') : body(empty('No video or audio found on this page.', 'bi-film')))];
    }

    // ---------- Queues ----------
    function queues() {
        const all = [...S.jobs.values()];
        const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        const top = panel('All queues', 'Downloads start in order: the Priority queue first, then the others. Paused and finished downloads do not count.', null,
            row('bi-speedometer2', 'Simultaneous downloads (all queues)', ctl(sel([1, 2, 3, 4, 5, 6, 8, 10].map(x => [x, String(x)]), S.settings.maxActive, (v) => send('setSettings', { patch: { maxActive: Number(v) } }), 'Simultaneous downloads'), '6rem'),
                'More at once is not always faster: each download shares your connection.'));
        const cards = [...S.queues].sort((a, b) => (a.kind === 'priority' ? -1 : 0) - (b.kind === 'priority' ? -1 : 0) || (a.order ?? 9) - (b.order ?? 9)).map(q => {
            const mine = all.filter(j => j.queueId === q.id);
            const act = mine.filter(j => j.status === 'active').length, waiting = mine.filter(j => j.status === 'queued').sort((a, b) => b.priority - a.priority || (a.position ?? a.createdAt) - (b.position ?? b.createdAt));
            const failed = mine.filter(j => j.status === 'failed');
            const sc = q.schedule ? { ...q.schedule } : null;
            const nextStart = sc && sc.enabled ? C.nextAt(sc.start, sc.days) : null;
            const scheduleRows = sc ? [
                row('bi-clock', 'Start and stop on a schedule', sw('Start and stop on a schedule', sc.enabled, (v) => send('saveQueue', { queue: { id: q.id, schedule: { ...sc, enabled: v } } })),
                    sc.enabled ? `Next start: ${nextStart ? when(nextStart) : 'none'}. Runs while the browser is open (Marquis extension scheduler); a start missed while it was closed happens when it opens.` : 'Off: start and stop this queue yourself.'),
                sc.enabled && h('div', { class: 'shd-form' },
                    h('label', { class: 'form-label small mb-0', text: 'Start' }), h('input', { type: 'time', class: 'form-control form-control-sm mdl-time', value: sc.start, 'aria-label': 'Start time', onchange: (e) => send('saveQueue', { queue: { id: q.id, schedule: { ...sc, start: e.target.value } } }) }),
                    h('label', { class: 'form-label small mb-0', text: 'Stop' }), h('input', { type: 'time', class: 'form-control form-control-sm mdl-time', value: sc.stop, 'aria-label': 'Stop time (optional)', onchange: (e) => send('saveQueue', { queue: { id: q.id, schedule: { ...sc, stop: e.target.value } } }) }),
                    h('div', { class: 'd-flex flex-wrap gap-1', role: 'group', 'aria-label': 'Days' }, DAYS.map((d, i) => h('label', { class: 'mdl-day' },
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
                row('bi-layers', 'Downloads at once in this queue', ctl(sel([1, 2, 3, 4, 5, 6, 8, 10].map(x => [x, String(x)]), q.concurrency, (v) => send('saveQueue', { queue: { id: q.id, concurrency: Number(v) } }), 'Downloads at once'), '6rem'),
                    q.running ? 'Running: waiting downloads start as places free up.' : 'Stopped: nothing in this queue starts; stopping paused what was running.'),
                ...scheduleRows,
                failed.length ? h('div', { class: 'shd-actions' }, btn(`Retry ${failed.length} failed`, async () => { for (const j of failed) await send('control', { id: j.id, cmd: 'retry' }); }, 'btn-outline-secondary', 'bi-arrow-clockwise')) : null,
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
        const head = panel('Sorting into folders', 'Files are classified by your categories first (site, name pattern, extension, type), then by the built-in ones.', null,
            row('bi-folder-symlink', 'Save each category in its own folder', sw('Save each category in its own folder', S.settings.categoryFolders, (v) => send('setSettings', { patch: { categoryFolders: v } })),
                'Inside the browser\'s download folder (for example Downloads/Videos). Browsers do not let extensions save anywhere else; the native engine uses its own folder.'));
        const rowsEls = S.categories.map(c => {
            const folder = h('input', { class: 'form-control form-control-sm', value: c.folder || '', 'aria-label': `${c.name} folder` });
            const exts = h('input', { class: 'form-control form-control-sm', value: (c.exts || []).join(', '), 'aria-label': `${c.name} extensions`, disabled: c.id === 'other' });
            const save = btn('Save', async () => { const r = await send('saveCategory', { category: { id: c.id, folder: folder.value, exts: exts.value } }); flash(r.ok ? `${c.name} saved.` : r.error, r.ok ? 'success' : 'danger'); });
            return [h('span', { class: 'd-inline-flex align-items-center gap-2' }, icon(c.icon || 'bi-folder'), c.name, !c.builtin && h('span', { class: 'shd-tag', text: [c.sites?.length ? 'site' : '', c.pattern ? 'name' : ''].filter(Boolean).join(' + ') || 'yours' })),
                folder, exts, n(counts.get(c.id) || 0), h('div', { class: 'mdl-actions' }, save, !c.builtin && twoStep('Delete', () => send('deleteCategory', { id: c.id })))];
        });
        const f = { name: h('input', { class: 'form-control form-control-sm', placeholder: 'Name', 'aria-label': 'Category name' }),
            folder: h('input', { class: 'form-control form-control-sm', placeholder: 'Folder (default: the name)', 'aria-label': 'Folder' }),
            exts: h('input', { class: 'form-control form-control-sm', placeholder: 'Extensions: psd, ai', 'aria-label': 'Extensions' }),
            mimes: h('input', { class: 'form-control form-control-sm', placeholder: 'Types: image/vnd.adobe', 'aria-label': 'MIME types' }),
            sites: h('input', { class: 'form-control form-control-sm', placeholder: 'Sites: example.com', 'aria-label': 'Sites' }),
            pattern: h('input', { class: 'form-control form-control-sm', placeholder: 'Name pattern: invoice-*.pdf', 'aria-label': 'File name pattern' }) };
        const err = h('div', { class: 'shd-form-error' });
        return [head, panel('Categories', 'Edit a folder or the extension list, then Save. Built-in categories cannot be deleted.', null,
            table(['Category', 'Folder', 'Extensions', 'Files', ''], rowsEls, '')),
        panel('New category', 'A file goes to the first of your categories it matches by site, name pattern, extension or type.', null,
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
        const done = [...S.jobs.values()].filter(j => j.status === 'completed' && j.startedAt && j.completedAt > since && j.size);
        const avg = done.length ? done.reduce((a, j) => a + j.size, 0) / Math.max(1, done.reduce((a, j) => a + (j.completedAt - j.startedAt), 0) / 1000) : 0;
        if (!recent.length) return panel('No data yet', 'Insights appear once downloads finish. They are counts kept on this device for 90 days.', null, body(empty('Nothing downloaded in the last 30 days.', 'bi-bar-chart')));
        const series = [];
        for (let i = 29; i >= 0; i--) { const key = DownloadStoreDay(Date.now() - i * 864e5); series.push({ day: key, value: (days.find(d => d.day === key) || {}).completed || 0 }); }
        const merge = (k) => { const m = new Map(); recent.forEach(d => Object.entries(d[k] || {}).forEach(([x, v]) => m.set(x, (m.get(x) || 0) + v))); return [...m].sort((a, b) => b[1] - a[1]).slice(0, 10); };
        const reasons = new Map();
        S.jobs.forEach(j => { if (j.status === 'failed' && j.error) reasons.set(j.error.message, (reasons.get(j.error.message) || 0) + 1); });
        return [h('div', { class: 'shd-tiles' },
            tile('bi-check2-circle', 'Completed', n(sum('completed')), 'last 30 days'),
            tile('bi-hdd', 'Downloaded', C.fmtBytes(sum('bytes')) || '0 B', 'last 30 days'),
            tile('bi-speedometer', 'Average speed', avg ? C.fmtSpeed(avg) : 'n/a', done.length ? `over ${done.length} finished download${done.length === 1 ? '' : 's'}` : 'no timed downloads'),
            tile('bi-exclamation-octagon', 'Failed', n(sum('failed')), 'last 30 days')),
        panel('Completed downloads per day', 'Last 30 days.', null, body(chart(series, 'Completed downloads'))),
        h('div', { class: 'row g-3' },
            h('div', { class: 'col-lg-6' }, panel('By category', 'Last 30 days.', null, body(rank(merge('byCategory'), (k) => cat(k).name)))),
            h('div', { class: 'col-lg-6' }, panel('By site', 'Last 30 days, top 10 host names.', null, body(rank(merge('bySite')))))),
        panel('Why downloads failed', 'Downloads still in the list that failed.', null, body(rank([...reasons].sort((a, b) => b[1] - a[1]).slice(0, 8), (k) => k, 'No failed downloads in the list.')))];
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
        const ic = s.intercept;
        const native = S.native || {};
        return [
            panel('Permissions', 'Each is asked for only when needed, and can be taken back here.', null,
                perm('downloads', 'Manage downloads', 'Start, pause, resume and capture downloads.', 'bi-download'),
                perm('downloads.open', 'Open finished files from this page', 'Without it, use Show in folder. Programs are never opened from here.', 'bi-box-arrow-up-right')),
            panel('Downloading', null, null,
                row('bi-files', 'When a file with the same name exists', ctl(sel([['uniquify', 'Keep both'], ['overwrite', 'Replace it']], s.conflict, (v) => set({ conflict: v }), 'Same name')),
                    s.conflict === 'overwrite' ? 'Replace deletes the older file with that name when the new one is saved.' : 'The new file gets a number, like report (1).pdf.'),
                row('bi-link-45deg', 'When the same address is added again', ctl(sel([['ask', 'Ask me'], ['skip', 'Skip it'], ['allow', 'Download it again']], s.duplicate, (v) => set({ duplicate: v }), 'Same address')),
                    'Compared by address (not by file name), ignoring tracking and signature parameters.')),
            panel('Capture from web pages', 'How Marquis takes downloads from the pages you visit. Changes apply to pages opened afterwards.', null,
                row('bi-mouse2', 'Right-click menu', sw('Right-click menu', s.contextMenu, (v) => set({ contextMenu: v })), 'Download a link, image, audio or video file, the links in a selection, or choose links on a page.'),
                row('bi-cursor', 'Floating "Download with Marquis" button', sw('Floating button', s.floating, (v) => set({ floating: v })), 'Next to links to files and inside direct video or audio players. Never on streams or protected video.'),
                s.floating && h('div', { class: 'shd-panel-body' }, h('div', { class: 'small fw-semibold mb-1', text: 'Sites without the button (one per line)' }),
                    listInput(s.floatingExclude, 'Sites without the floating button', (v) => set({ floatingExclude: v }), 3, 'example.com')),
                row('bi-keyboard', 'Shift+Alt+click a link to download it with Marquis', sw('Shift+Alt+click', s.modifiers, (v) => set({ modifiers: v })), 'Other clicks are never changed.'),
                row('bi-funnel', 'Capture downloads the browser starts', sw('Capture downloads', ic.enabled, (v) => set({ intercept: { enabled: v } })),
                    'Matching downloads join the Marquis list (queue, category, history). The browser keeps doing the transfer. Hold Alt while clicking a link to leave that download alone. Private windows are never captured.'),
                ic.enabled && h('div', { class: 'shd-panel-body mdl-capture' },
                    h('label', { class: 'form-label small', text: 'File extensions (empty = all)' }),
                    listInput(ic.exts, 'Captured extensions', (v) => set({ intercept: { exts: v.join(' ').split(/[\s,]+/) } }), 2, 'zip exe pdf'),
                    h('label', { class: 'form-label small mt-2', text: 'Smallest file to capture (KB, 0 = any)' }),
                    h('input', { type: 'number', min: '0', class: 'form-control form-control-sm', style: 'max-width:10rem', value: String(ic.minSizeKB), 'aria-label': 'Smallest file in KB', onchange: (e) => set({ intercept: { minSizeKB: Number(e.target.value) } }) }),
                    h('label', { class: 'form-label small mt-2', text: 'Never capture from these sites' }),
                    listInput(ic.excludeSites, 'Sites never captured', (v) => set({ intercept: { excludeSites: v } }), 2, 'example.com'),
                    h('label', { class: 'form-label small mt-2', text: 'Never capture addresses containing (* wildcards)' }),
                    listInput(ic.excludeUrls, 'Addresses never captured', (v) => set({ intercept: { excludeUrls: v } }), 2, '*/private/*'))),
            panel('Notifications', null, null,
                row('bi-bell', 'When a download completes', sw('Notify on completion', s.notifyComplete, (v) => set({ notifyComplete: v }))),
                row('bi-exclamation-triangle', 'When a download fails', sw('Notify on failure', s.notifyFail, (v) => set({ notifyFail: v }))),
                row('bi-volume-up', 'Play a sound when a download completes', sw('Completion sound', s.sound, (v) => set({ sound: v })), 'Only while this page is open (the background worker cannot play sound).'),
                row('bi-bell-slash', 'Silent mode', sw('Silent mode', s.silent, (v) => set({ silent: v })), 'No pop-ups from the Download Manager at all.'),
                row('bi-clipboard-check', 'Offer file links from the clipboard', sw('Clipboard links', s.clipboard, (v) => set({ clipboard: v })), 'When this page comes to the front, links to files on the clipboard are offered (never added by themselves).')),
            nativePanel(native),
            panel('Data', 'Download records (names, addresses with secrets removed, sizes, dates) stay in this browser. Files are never stored by the extension.', null,
                h('div', { class: 'shd-actions' },
                    btn('Export list (CSV)', exportCsv, 'btn-outline-secondary', 'bi-filetype-csv'),
                    twoStep('Clear finished and cancelled downloads from the list', async () => { const r = await send('clearHistory'); flash(`Removed ${r.removed || 0} records. Files on disk stay.`, 'success'); }, 'btn-outline-danger', 'bi-trash')))
        ];
    }
    // Native engine: real controls only once the engine answered; before that, how to install it.
    function nativePanel(native) {
        const s = S.settings, set = (patch) => send('setSettings', { patch });
        const desc = 'A separate desktop app: several connections per file where the server allows it, resume checked with the server, real speed limits, and a scheduler that runs with the browser closed.';
        const connect = async () => {
            if (!(await chrome.permissions.contains({ permissions: ['nativeMessaging'] })) && !(await chrome.permissions.request({ permissions: ['nativeMessaging'] }).catch(() => false))) return flash('Talking to the engine was not allowed.');
            const r = await send('native', { cmd: 'connect' });
            if (!r.ok) flash(r.native && r.native.status === 'not-installed' ? 'The engine is not installed for this browser yet.' : ((r.native && r.native.error) || r.error || 'The engine did not answer.'));
            refresh();
        };
        if (native.status !== 'connected') {
            const firefox = chrome.runtime.getURL('').startsWith('moz-extension:');
            const cmd = `dotnet MarquisDownloadEngine.dll install ${firefox ? '--firefox' : `--chrome-id ${chrome.runtime.id}`}`;
            const label = { 'not-installed': 'Not installed for this browser', error: 'Could not talk to the engine', connecting: 'Connecting…' }[native.status] || 'Not connected';
            return panel('Native engine', desc, btn('Connect', connect, 'btn-primary', 'bi-plug'),
                row('bi-cpu', label, null, [native.error ? `The browser said: ${native.error}` : '', 'Until then downloads run in the browser: one connection each, the browser\'s own resume, no speed limit.'].filter(Boolean)),
                h('div', { class: 'shd-panel-body' },
                    h('div', { class: 'small fw-semibold mb-1', text: 'Install once (Windows, needs the .NET 10 runtime)' }),
                    h('div', { class: 'small text-body-secondary mb-2', text: 'Build or unpack the engine folder (see native/README.md), run this command in it, then choose Connect.' }),
                    h('div', { class: 'mdl-list-input' }, h('input', { class: 'form-control form-control-sm font-monospace', readonly: true, value: cmd, 'aria-label': 'Install command' }),
                        btn('Copy', () => navigator.clipboard.writeText(cmd).then(() => flash('Copied.', 'success')), 'btn-outline-secondary', 'bi-clipboard'))));
        }
        const PROFILE = { balanced: ['Balanced', 'Up to 4 connections per file, added only while each one makes it faster.'], max: ['Maximum', 'Up to 16 connections and smaller parts, still added only while they help.'], low: ['Low bandwidth', 'One connection per file.'] };
        return panel('Native engine', desc, btn('Disconnect', async () => { await send('native', { cmd: 'disconnect' }); refresh(); }, 'btn-outline-secondary', 'bi-plug'),
            row('bi-cpu', `Connected: Marquis Download Engine ${native.version || ''}`, null, `Saves into ${native.root || 'its folder'}.`),
            row('bi-hdd-network', 'Use the engine for new downloads', sw('Use the engine for new downloads', s.backend === 'native', (v) => set({ backend: v ? 'native' : 'browser' })),
                'A file the server refuses to the engine (it may need your sign-in) goes back to the browser automatically.'),
            row('bi-sliders2', 'Connection profile', ctl(sel(Object.entries(PROFILE).map(([k, v]) => [k, v[0]]), s.native.profile, (v) => set({ native: { profile: v } }), 'Connection profile')), PROFILE[s.native.profile][1]),
            row('bi-speedometer2', 'Speed limit for engine downloads', ctl(sel([[0, 'No limit'], [128, '128 KB/s'], [256, '256 KB/s'], [512, '512 KB/s'], [1024, '1 MB/s'], [2048, '2 MB/s'], [5120, '5 MB/s'], [10240, '10 MB/s']], s.native.limitKBps, (v) => set({ native: { limitKBps: Number(v) } }), 'Speed limit')), 'Enforced by the engine on the bytes it reads, for all its downloads together.'),
            row('bi-diagram-2', 'Connections per server', ctl(sel([1, 2, 4, 6, 8, 12, 16].map(x => [x, String(x)]), s.native.maxPerServer, (v) => set({ native: { maxPerServer: Number(v) } }), 'Connections per server')), 'All engine downloads together, per host.'));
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
    addEventListener('hashchange', async () => { await readPick(); render(); $('dmMain').focus(); });
    async function readPick() {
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
            flash(`${files.length} file link${files.length === 1 ? '' : 's'} on the clipboard.`, 'info');
            const el = $('dmNotice');
            if (el) el.append(' ', btn('Add to the form', () => { view.addText = [view.addText.trim(), ...files].filter(Boolean).join('\n'); view.addSource = 'clipboard'; view.addOpen = true; render(); }, 'btn-link btn-sm p-0'));
        } catch { /* clipboard not readable now */ }
    });

    readPick().then(connect);
})();
