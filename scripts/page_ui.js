// Small DOM builders for Marquis full pages that use the .shd-* components (styles/main.css): the Download
// Manager and the Site Grabber. Same shapes as the private helpers in scripts/shield_page.js. h() sets text as
// text and never parses HTML, so page, server and user strings are always safe to pass.
const MarquisUI = (() => {
    const h = (tag, props, ...kids) => {
        const el = document.createElement(tag);
        for (const [k, v] of Object.entries(props || {})) {
            if (v == null || v === false) continue;
            if (k === 'class') el.className = v;
            else if (k === 'text') el.textContent = v;
            else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
            else if (['checked', 'disabled', 'selected', 'value', 'open', 'indeterminate'].includes(k)) el[k] = v;
            else el.setAttribute(k, v === true ? '' : v);
        }
        for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
        return el;
    };
    const icon = (name) => h('i', { class: `bi ${name}`, 'aria-hidden': 'true' });
    const btn = (label, onclick, cls = 'btn-outline-secondary', iconName, extra = {}) => h('button', { type: 'button', class: `btn btn-sm ${cls}`, onclick, ...extra }, iconName && icon(iconName), label);
    // Icon-only button: always a tooltip and an accessible name.
    const iconBtn = (label, iconName, onclick, extra = {}) => h('button', { type: 'button', class: 'mq-icon-btn', title: label, 'aria-label': label, onclick, ...extra }, icon(iconName));
    let uid = 0;
    const nextId = (p = 'ui') => `${p}${++uid}`;
    const sw = (label, checked, onchange, { id = nextId('sw'), disabled } = {}) => h('div', { class: 'form-switch shd-switch' },
        h('input', { class: 'form-check-input', type: 'checkbox', role: 'switch', id, checked, disabled, 'aria-label': label, onchange: (e) => onchange(e.target.checked, e) }));
    const sel = (options, value, onchange, label, extra = {}) => h('select', { class: 'form-select form-select-sm', 'aria-label': label, onchange: (e) => onchange(e.target.value, e), ...extra },
        options.map(([v, t]) => h('option', { value: v, selected: String(v) === String(value), text: t })));
    const ctl = (el, width) => h('div', { class: 'shd-ctl', style: width ? `width:${width}` : null }, el);
    const row = (iconName, label, control, hint) => {
        const input = control && control.querySelector && control.querySelector('input[type="checkbox"]');
        return h('div', { class: 'shd-row' }, iconName && icon(iconName),
            h('div', { class: 'shd-row-text' }, h(input ? 'label' : 'div', { class: 'shd-row-label', for: input && input.id, text: label }),
                [hint].flat().filter(Boolean).map(t => (t instanceof Node ? t : h('div', { class: 'shd-row-hint', text: t })))),
            control);
    };
    const panel = (title, desc, actions, ...kids) => h('section', { class: 'card bg-body-tertiary border shd-panel' },
        h('div', { class: 'shd-panel-head' }, h('div', null, h('h2', { text: title }), desc && h('p', { text: desc })), actions), ...kids);
    const body = (...kids) => h('div', { class: 'shd-panel-body' }, ...kids);
    // Closed until asked for: what most people never need. props: { class, id, open, ontoggle }.
    const advanced = (hint, props, ...kids) => h('details', { ...props, class: `shd-group${props && props.class ? ` ${props.class}` : ''}` },
        h('summary', null, icon('bi-sliders2'), h('span', null, 'Advanced settings', hint && h('span', { class: 'shd-row-hint d-block fw-normal', text: hint })), icon('bi-chevron-down shd-chev')), ...kids);
    const empty = (text, iconName = 'bi-inbox') => h('div', { class: 'shd-empty' }, icon(iconName), text);
    const table = (head, rows, emptyText) => (rows.length
        ? h('div', { class: 'shd-table-wrap' }, h('table', { class: 'table shd-table' },
            h('thead', null, h('tr', null, head.map(t => h('th', { scope: 'col', text: t })))),
            h('tbody', null, rows.map(r => (r instanceof Node ? r : h('tr', null, r.map(c => h('td', null, c))))))))
        : body(empty(emptyText)));
    const tile = (iconName, label, value, sub) => h('div', { class: 'shd-tile' },
        h('div', { class: 'shd-tile-label' }, icon(iconName), label), h('div', { class: 'shd-tile-value', text: value }), sub && h('div', { class: 'shd-tile-sub', text: sub }));
    const n = (v) => Number(v || 0).toLocaleString();
    const rank = (entries, label = (k) => k, emptyText = 'Nothing yet.', fmt = n) => {
        if (!entries.length) return empty(emptyText);
        const max = Math.max(1, ...entries.map(e => e[1]));
        return h('ul', { class: 'shd-rank' }, entries.map(([k, v]) => h('li', null,
            h('div', { class: 'shd-rank-label', title: label(k), text: label(k) }),
            h('div', { class: 'shd-rank-track' }, h('div', { class: 'shd-rank-bar', style: `width:${(v / max) * 100}%` })),
            h('div', { class: 'shd-rank-value', text: fmt(v) }))));
    };
    const dayLabel = (day) => new Date(`${day}T12:00:00`).toLocaleDateString([], { month: 'short', day: 'numeric' });
    // One series per day: [{ day: 'YYYY-MM-DD', value }]; each column's title is its tooltip.
    const chart = (series, what, fmt = n) => {
        const max = Math.max(1, ...series.map(d => d.value));
        const first = dayLabel(series[0].day), last = dayLabel(series[series.length - 1].day);
        return h('div', null,
            h('div', { class: 'shd-chart', role: 'img', 'aria-label': `${what} per day from ${first} to ${last}; the highest day had ${fmt(max)}.` },
                series.map(d => h('div', { class: 'shd-chart-col', title: `${dayLabel(d.day)}: ${fmt(d.value)}` },
                    d.value > 0 && h('div', { class: 'shd-chart-bar', style: `height:${(d.value / max) * 100}%` })))),
            h('div', { class: 'shd-chart-axis' }, h('span', { text: first }), h('span', { text: last })));
    };
    // Destructive buttons ask once more in place (3 s), like the rest of Marquis.
    const twoStep = (label, action, cls = 'btn-outline-danger', iconName = 'bi-trash') => {
        let armed = 0;
        const b = btn(label, async () => {
            if (!armed) { b.lastChild.textContent = `Click again: ${label}`; armed = setTimeout(() => { armed = 0; b.lastChild.textContent = label; }, 3000); return; }
            clearTimeout(armed); armed = 0; b.disabled = true;
            try { await action(); } finally { b.disabled = false; b.lastChild.textContent = label; }
        }, cls, iconName);
        return b;
    };
    const when = (t) => (t ? new Date(t).toLocaleString() : '');
    return { h, icon, btn, iconBtn, sw, sel, ctl, row, panel, body, advanced, empty, table, tile, rank, chart, twoStep, n, when, dayLabel, nextId };
})();
