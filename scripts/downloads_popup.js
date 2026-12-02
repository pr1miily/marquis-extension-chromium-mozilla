// Download Manager section of the toolbar popup (tmpl_downloadsSection in Marquis.html): what is downloading now,
// a quick "add an address" field and the ways into the full pages (download_manager.html, site_grabber.html).
// Everything goes through the worker's DownloadService; live progress over the "downloads" port.
(() => {
    const root = document.getElementById('downloadsPopup');
    if (!root || root.dataset.ready) return;
    root.dataset.ready = '1';
    const { h, icon, btn } = MarquisUI;
    const C = DownloadCore;
    const send = (op, extra = {}) => chrome.runtime.sendMessage({ action: 'dl', op, ...extra }).catch(e => ({ ok: false, error: e.message }));
    const open = (path) => chrome.tabs.create({ url: chrome.runtime.getURL(path) });
    const S = { jobs: new Map(), permissions: {} };
    let note = '';

    const input = h('input', { class: 'form-control form-control-sm', type: 'url', placeholder: 'Paste a file address', 'aria-label': 'File address to download',
        onkeydown: (e) => { if (e.key === 'Enter') addNow(); } });
    async function addNow() {
        const url = input.value.trim();
        if (!url) return;
        const r = await send('add', { req: { url, source: 'manual' } });
        note = r.ok ? `Added ${r.job.filename}.` : r.error;
        if (r.ok) input.value = '';
        render();
    }
    async function activeTab() { const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }); return t; }

    function render() {
        const all = [...S.jobs.values()];
        const act = all.filter(j => j.status === 'active'), queued = all.filter(j => j.status === 'queued').length;
        const today = all.filter(j => j.status === 'completed' && j.completedAt > new Date().setHours(0, 0, 0, 0)).length;
        const recent = [...act, ...all.filter(j => j.status !== 'active').sort((a, b) => (b.completedAt || b.createdAt) - (a.completedAt || a.createdAt))].slice(0, 4);
        const item = (j) => {
            const p = j.size ? Math.min(100, Math.floor((j.received / j.size) * 100)) : null;
            const status = { active: [C.fmtSpeed(j.speed), p != null ? `${p}%` : C.fmtBytes(j.received)].filter(Boolean).join(' · '), queued: 'Queued', paused: 'Paused', completed: 'Done',
                failed: j.error ? `Failed: ${j.error.message}` : 'Failed', canceled: 'Cancelled', scheduled: 'Scheduled' }[j.status];
            return h('li', null, h('span', { class: 'mdl-file-icon' }, icon(j.status === 'completed' ? 'bi-check2' : j.status === 'failed' ? 'bi-exclamation-triangle' : 'bi-download')),
                h('span', { class: 'mdl-name-text' }, h('span', { class: 'mdl-file', title: j.filename, text: j.filename }), h('span', { class: 'mdl-sub', text: status }),
                    j.status === 'active' && h('div', { class: 'mdl-progress mdl-tone-info' }, h('div', { class: 'mdl-progress-bar', style: `width:${p == null ? 30 : p}%` }))));
        };
        root.replaceChildren(...[
            h('div', { class: 'shd-count' },
                h('div', { class: 'shd-count-value', text: String(act.length) }),
                h('div', { class: 'shd-count-text' }, h('div', { class: 'shd-count-label', text: act.length === 1 ? 'download running' : 'downloads running' }),
                    h('div', { class: 'shd-count-meta', text: S.permissions.downloads ? 'Through the browser\'s own downloads' : 'Not allowed yet: open the Download Manager to allow' })),
                h('ul', { class: 'shd-split' }, h('li', null, h('b', { text: String(queued) }), h('span', { text: 'queued' })), h('li', null, h('b', { text: String(today) }), h('span', { text: 'done today' })))),
            S.permissions.downloads && h('div', { class: 'shd-form' }, input, btn('Add', addNow, 'btn-primary', 'bi-plus-lg')),
            note && h('div', { class: 'shd-hint', role: 'status', text: note }),
            recent.length ? h('ul', { class: 'mdl-pop-list' }, recent.map(item)) : null,
            h('div', { class: 'shd-links' },
                h('button', { type: 'button', class: 'shd-link', onclick: () => open('download_manager.html') }, icon('bi-box-arrow-up-right'), 'Open Download Manager'),
                S.permissions.downloads && h('button', { type: 'button', class: 'shd-link', onclick: async () => {
                    const t = await activeTab();
                    if (!t || !/^https?:/.test(t.url || '')) { note = 'Open a web page first.'; return render(); }
                    const r = await send('menu', { tabId: t.id, info: { menuItemId: 'mqdl-page', pageUrl: t.url } });
                    if (r && r.ok === false) { note = r.error; render(); }
                } }, icon('bi-list-check'), 'Choose links on this page'),
                h('button', { type: 'button', class: 'shd-link', onclick: async () => {
                    const t = await activeTab();
                    open(`site_grabber.html${t && /^https?:/.test(t.url || '') ? `?url=${encodeURIComponent(t.url)}` : ''}`);
                } }, icon('bi-diagram-3'), 'Grab files from this site'),
                S.permissions.downloads && h('button', { type: 'button', class: 'shd-link', onclick: async () => {
                    const t = await activeTab();
                    open(`download_manager.html${t && /^https?:/.test(t.url || '') ? `#media=${t.id}` : '#media'}`);
                } }, icon('bi-film'), 'Media on this page'))].filter(Boolean));
    }

    let renderTimer = 0;
    const port = chrome.runtime.connect({ name: 'downloads' });
    port.onMessage.addListener((m) => {
        if (m.type === 'snapshot') { S.jobs = new Map(m.jobs.map(j => [j.id, j])); S.permissions = m.permissions || {}; }
        else if (m.type === 'jobs') m.jobs.forEach(j => S.jobs.set(j.id, j));
        else if (m.type === 'removed') m.ids.forEach(id => S.jobs.delete(id));
        else return;
        // Never rebuild under the user's typing (the field would lose focus): wait until they leave it.
        clearTimeout(renderTimer);
        const later = () => { if (document.activeElement === input) renderTimer = setTimeout(later, 1000); else render(); };
        later();
    });
    render();
})();
