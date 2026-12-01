// Marquis Shield element picker. Injected into a tab's top frame only when the user asks (background.js
// "SHIELD REPAIR AND ELEMENT PICKER"), and gone again after Save or Cancel: nothing of it stays in the page.
// Hover to highlight, click to pick. Keys: Up = wider (parent), Down = narrower, P = preview, Enter = save,
// Esc = cancel. Saving stores "<site>##<selector>" as a custom filter (worker checks it first).
(() => {
    if (globalThis.__marquisShieldPicker) return;
    globalThis.__marquisShieldPicker = true;

    // Generated names (hashes, long digit runs, CSS-in-JS prefixes) change between page loads; never build on them.
    const RANDOM = /\d{3,}|[a-f0-9]{6,}|^(css|sc|jsx|emotion|styled|svelte|chakra)-|__[a-z0-9]{4,}$|^_[a-zA-Z0-9]{5,}$/i;
    // Also any name with 3+ digits anywhere ("x8f3k2l9q"): conservative, it may skip a few real names.
    const stable = (s) => /^[a-zA-Z][\w-]{1,40}$/.test(s) && !RANDOM.test(s) && !/(?:\d\D*){3}/.test(s);
    const ATTRS = ['data-ad', 'data-ad-slot', 'data-testid', 'aria-label', 'role', 'name'];

    function part(el) {
        if (el.id && stable(el.id)) return `#${CSS.escape(el.id)}`;
        const classes = [...el.classList].filter(stable).slice(0, 3);
        let s = el.localName + classes.map(c => '.' + CSS.escape(c)).join('');
        if (!classes.length) {
            for (const a of ATTRS) {
                const v = el.getAttribute(a);
                if (v && v.length <= 60 && !RANDOM.test(v)) { s += `[${a}="${CSS.escape(v)}"]`; break; }
            }
        }
        return s;
    }

    // Shortest stable selector: the element's own part, then up to three parents for context while it still
    // matches more than one element. No :nth-child; the match count is shown so the user can widen or narrow.
    function selectorFor(el) {
        let s = part(el);
        let node = el;
        for (let i = 0; i < 3 && document.querySelectorAll(s).length > 1 && node.parentElement && node.parentElement !== document.body; i++) {
            node = node.parentElement;
            s = `${part(node)} > ${s}`;
        }
        return s;
    }

    const host = document.createElement('marquis-shield-picker');
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>
        .box { position: fixed; pointer-events: none; z-index: 2147483646; outline: 2px solid #f59e0b; background: rgba(245,158,11,.15); }
        .panel { position: fixed; right: 16px; bottom: 16px; z-index: 2147483647; width: 340px; padding: 12px; border-radius: 8px;
            background: #0f172a; color: #f8fafc; font: 13px/1.4 system-ui, sans-serif; box-shadow: 0 8px 24px rgba(0,0,0,.4); }
        .sel { font: 12px ui-monospace, monospace; word-break: break-all; background: #1e293b; padding: 6px; border-radius: 4px; margin: 6px 0; }
        .row { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
        button { font: inherit; font-size: 12px; padding: 4px 10px; border-radius: 4px; border: 1px solid #475569; background: #1e293b; color: #f8fafc; cursor: pointer; }
        button:hover { background: #334155; } button:focus-visible { outline: 2px solid #60a5fa; outline-offset: 2px; }
        button.primary { background: #2563eb; border-color: #2563eb; }
        .muted { color: #cbd5e1; font-size: 12px; } .err { color: #fca5a5; font-size: 12px; }
    </style>
    <div class="box" hidden></div>
    <div class="panel" role="dialog" aria-label="Marquis Shield element picker">
        <div><strong>Hide an element</strong></div>
        <div class="muted" id="hint">Point at the element to hide and click it.</div>
        <div class="sel" id="sel" hidden></div>
        <div class="muted" id="count"></div>
        <div class="err" id="err" role="alert"></div>
        <div class="row">
            <button id="wider" disabled>Wider</button><button id="narrower" disabled>Narrower</button>
            <button id="preview" disabled>Preview</button><button id="save" class="primary" disabled>Save</button>
            <button id="cancel">Cancel</button>
        </div>
    </div>`;
    const $ = (id) => root.getElementById(id);
    const box = root.querySelector('.box');
    document.documentElement.appendChild(host);

    let hovered = null, picked = null, trail = [], previewStyle = null;

    const frame = (el) => {
        if (!el) { box.hidden = true; return; }
        const r = el.getBoundingClientRect();
        Object.assign(box.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
        box.hidden = false;
    };
    const selector = () => picked ? selectorFor(picked) : '';
    const unpreview = () => { if (previewStyle) { previewStyle.remove(); previewStyle = null; $('preview').textContent = 'Preview'; } };
    function show() {
        unpreview();
        const s = selector();
        $('sel').textContent = s;
        $('sel').hidden = !s;
        const n = s ? document.querySelectorAll(s).length : 0;
        $('count').textContent = s ? `Matches ${n} element${n === 1 ? '' : 's'} on this page.` : '';
        $('hint').textContent = 'Wider / Narrower adjust the pick. Preview hides it now; Save keeps it hidden on this site.';
        for (const id of ['preview', 'save', 'wider', 'narrower']) $(id).disabled = !s;
        $('narrower').disabled = !trail.length;
        frame(picked);
    }

    const inPicker = (e) => e.composedPath().includes(host);
    function onMove(e) {
        if (picked || inPicker(e)) return;
        hovered = e.target instanceof Element ? e.target : null;
        frame(hovered);
    }
    function onClick(e) {
        if (inPicker(e)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!(e.target instanceof Element)) return;
        picked = e.target;
        trail = [];
        show();
    }
    function wider() {
        if (picked && picked.parentElement && picked.parentElement !== document.body && picked.parentElement !== document.documentElement) {
            trail.push(picked); picked = picked.parentElement; show();
        }
    }
    function narrower() { if (trail.length) { picked = trail.pop(); show(); } }
    function preview() {
        if (previewStyle) return unpreview();
        previewStyle = document.createElement('style');
        previewStyle.textContent = `${selector()} { display: none !important; }`;
        (document.head || document.documentElement).appendChild(previewStyle);
        $('preview').textContent = 'Show again';
    }
    async function save() {
        const s = selector();
        if (!s) return;
        $('save').disabled = true;
        const res = await chrome.runtime.sendMessage({ action: 'shieldPickerSave', selector: s }).catch(err => ({ ok: false, error: err.message }));
        if (res && res.ok) { close(); return; }
        $('err').textContent = (res && res.error) || 'Could not save.';
        $('save').disabled = false;
    }
    function onKey(e) {
        const keys = { Escape: close, Enter: save, ArrowUp: wider, ArrowDown: narrower, p: preview, P: preview };
        if (!keys[e.key] || (e.key !== 'Escape' && !picked)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        keys[e.key]();
    }
    function close() {
        unpreview();
        removeEventListener('mousemove', onMove, true);
        removeEventListener('click', onClick, true);
        removeEventListener('keydown', onKey, true);
        host.remove();
        delete globalThis.__marquisShieldPicker;
    }

    $('wider').onclick = wider;
    $('narrower').onclick = narrower;
    $('preview').onclick = preview;
    $('save').onclick = save;
    $('cancel').onclick = close;
    addEventListener('mousemove', onMove, true);
    addEventListener('click', onClick, true);
    addEventListener('keydown', onKey, true);
})();
