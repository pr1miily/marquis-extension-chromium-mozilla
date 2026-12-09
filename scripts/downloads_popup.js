// My Downloads section of the toolbar popup (tmpl_downloadsSection in Marquis.html): what is downloading now,
// a quick "add an address" field and the way into My Downloads (download_manager.html).
// Everything goes through the worker's DownloadService; live progress over the "downloads" port.
(() => {
    const root = document.getElementById('downloadsPopup');
    if (!root || root.dataset.ready) return;
    root.dataset.ready = '1';
    const { h, icon, btn, iconBtn } = MarquisUI;
    const C = DownloadCore;
    const send = (op, extra = {}) => chrome.runtime.sendMessage({ action: 'dl', op, ...extra }).catch(e => ({ ok: false, error: e.message }));
    const S = { jobs: new Map(), permissions: {}, today: 0 };
    let note = '';
    const live = (j) => ['queued', 'scheduled', 'active', 'paused'].includes(j.status);

    const input = h('input', { class: 'form-control form-control-sm', type: 'url', placeholder: 'Paste a link to a file', 'aria-label': 'Link to a file',
        onkeydown: (e) => { if (e.key === 'Enter') addNow(); } });
    async function addNow() {
        const url = input.value.trim();
        if (!url) return;
        const r = await send('add', { req: { url, source: 'manual' } });
        note = r.ok ? `Added ${r.job.filename}.` : r.error;
        if (r.ok) input.value = '';
        render();
    }

    // Both take records off the list only: the downloaded files stay where they are (as in My Downloads).
    async function removeOne(j) {
        const r = await send('control', { id: j.id, cmd: 'remove' });
        if (!r.ok) { note = r.error; render(); }
    }
    async function clearList() {
        const r = await send('clearHistory');
        note = r.ok ? `Cleared ${r.removed} download${r.removed === 1 ? '' : 's'} from the list. The files stay on your device.` : r.error;
        render();
    }

    function render() {
        const all = [...S.jobs.values()];
        const act = all.filter(j => j.status === 'active'), queued = all.filter(j => j.status === 'queued').length;
        // The statistics keep what was cleared from the list; the list has what finished since the popup opened.
        const today = Math.max(S.today, all.filter(j => j.status === 'completed' && j.completedAt > new Date().setHours(0, 0, 0, 0)).length);
        const recent = [...act, ...all.filter(j => j.status !== 'active').sort((a, b) => (b.completedAt || b.createdAt) - (a.completedAt || a.createdAt))].slice(0, 4);
        const item = (j) => {
            const p = j.size ? Math.min(100, Math.floor((j.received / j.size) * 100)) : null;
            const status = { active: j.safetyHold ? 'Held by the browser\'s safety check' : [C.fmtSpeed(j.speed), p != null ? `${p}%` : C.fmtBytes(j.received)].filter(Boolean).join(' · '), queued: 'Waiting', paused: 'Paused', completed: 'Done',
                failed: j.error ? `Failed: ${j.error.message}` : 'Failed', canceled: 'Cancelled', scheduled: 'Scheduled' }[j.status];
            return h('li', null, h('span', { class: 'mdl-file-icon' }, icon(j.status === 'completed' ? 'bi-check2' : j.status === 'failed' ? 'bi-exclamation-triangle' : 'bi-download')),
                h('span', { class: 'mdl-name-text' }, h('span', { class: 'mdl-file', title: j.filename, text: j.filename }), h('span', { class: 'mdl-sub', text: status }),
                    j.status === 'active' && h('div', { class: 'mdl-progress mdl-tone-info' }, h('div', { class: 'mdl-progress-bar', style: `width:${p == null ? 30 : p}%` }))),
                !live(j) && iconBtn(`Remove ${j.filename} from the list (the file stays)`, 'bi-x-lg', () => removeOne(j)));
        };
        root.replaceChildren(...[
            h('div', { class: 'shd-count' },
                h('div', { class: 'shd-count-value', text: String(act.length) }),
                h('div', { class: 'shd-count-text' }, h('div', { class: 'shd-count-label', text: act.length === 1 ? 'download running' : 'downloads running' }),
                    h('div', { class: 'shd-count-meta', text: S.permissions.downloads ? 'Saved by your browser' : 'Not allowed yet. Open My Downloads to allow it' })),
                h('ul', { class: 'shd-split' }, h('li', null, h('b', { text: String(queued) }), h('span', { text: 'waiting' })), h('li', null, h('b', { text: String(today) }), h('span', { text: 'done today' })))),
            S.permissions.downloads && h('div', { class: 'shd-form' }, input, btn('Download', addNow, 'btn-primary', 'bi-download')),
            note && h('div', { class: 'shd-hint', role: 'status', text: note }),
            recent.length ? h('ul', { class: 'mdl-pop-list' }, recent.map(item)) : null,
            h('div', { class: 'shd-links' },
                h('button', { type: 'button', class: 'shd-link', onclick: () => send('open', { hash: 'downloads' }) }, icon('bi-box-arrow-up-right'), 'Open My Downloads'),
                all.some(j => !live(j)) && h('button', { type: 'button', class: 'shd-link', title: 'Remove finished, failed and cancelled downloads from the list (the files stay)', onclick: clearList }, icon('bi-eraser'), 'Clear list'))].filter(Boolean));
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
    send('stats').then((r) => {
        const day = new Date().toLocaleDateString('sv'); // yyyy-mm-dd, the key of the stored days
        S.today = ((r.days || []).find(d => d.day === day) || {}).completed || 0;
        if (S.today && document.activeElement !== input) render();
    });
})();
