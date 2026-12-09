// Marquis Shield section of the toolbar popup (template tmpl_shieldSection in Marquis.html), laid out as a shield
// panel: this site and its switch, what Shield blocked on this page, and Advanced Options: the setting for all sites,
// links into shield.html and the options for this site. Writes go through ShieldCore; the worker applies them.
// Text from pages is set as text only. Styles: .shd-* in styles/main.css.
(async () => {
    const root = document.getElementById('shieldPopup');
    if (!root || root.dataset.ready) return;
    root.dataset.ready = '1';
    const h = (tag, props, ...kids) => {
        const el = document.createElement(tag);
        for (const [k, v] of Object.entries(props || {})) {
            if (v == null || v === false) continue;
            if (k === 'class') el.className = v;
            else if (k === 'text') el.textContent = v;
            else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
            else if (k === 'checked' || k === 'selected' || k === 'disabled' || k === 'open') el[k] = v;
            else el.setAttribute(k, v === true ? '' : v);
        }
        for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
        return el;
    };
    const n = (v) => Number(v || 0).toLocaleString();
    const time = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const icon = (name) => h('i', { class: `bi ${name}`, 'aria-hidden': 'true' });
    const btn = (label, iconName, onclick, cls = 'btn-outline-secondary') => h('button', { type: 'button', class: `btn btn-sm ${cls}`, onclick }, iconName && icon(iconName), label);
    const sw = (id, label, checked, onchange, { big, disabled } = {}) => h('div', { class: `form-switch shd-switch${big ? ' shd-switch-lg' : ''}` },
        h('input', { class: 'form-check-input', type: 'checkbox', role: 'switch', id, checked, disabled, 'aria-label': label, onchange: (e) => onchange(e.target.checked) }));
    const select = (id, label, options, value, onchange) => h('div', { class: 'shd-ctl' },
        h('select', { class: 'form-select form-select-sm', id, 'aria-label': label, onchange: (e) => onchange(e.target.value) },
            options.map(([v, t]) => h('option', { value: v, selected: v === value, text: t }))));
    // Setting row: icon, label (a <label> when the control is one input), control.
    const row = (iconName, label, control, forId) => h('div', { class: 'shd-row' }, icon(iconName),
        h('div', { class: 'shd-row-text' }, h(forId ? 'label' : 'div', { class: 'shd-row-label', for: forId, text: label })), control);
    const openPage = (hash, tabId, host) => {
        const q = new URLSearchParams(Object.entries({ tab: tabId, host }).filter(([, v]) => v)).toString();
        chrome.tabs.create({ url: chrome.runtime.getURL(`shield.html${q ? `?${q}` : ''}#${hash}`) });
    };
    const STATE = {
        on: ['bi-shield-fill-check', 'Shield is up for this site'],
        down: ['bi-shield-slash-fill', 'Shield is down for this site'],
        off: ['bi-shield-fill-x', 'Shield is off on every site'],
        blocked: ['bi-slash-circle', 'On your Website Blocklist: this site does not open'],
        none: ['bi-shield', 'Shield filters web pages; this tab is not one'],
    };

    let tab = null;
    let countEl = null;
    const openCats = new Set(); // categories the user opened in this popup; all start closed

    // What Shield blocked in this tab since its page loaded (the Inspector log; it keeps the newest 200).
    async function count(state) {
        if (state !== 'on') {
            return h('div', { class: 'shd-count' }, h('div', { class: 'shd-count-text' },
                h('div', { class: 'shd-count-label', text: state === 'down' ? 'Nothing is filtered on this site.' : 'Nothing is filtered while Shield is off.' }),
                h('div', { class: 'shd-count-meta', text: state === 'down' ? 'Turn the switch back on to block ads and trackers here.' : 'Focus Mode and the Website Blocklist keep working.' })));
        }
        const res = await chrome.runtime.sendMessage({ action: 'shieldInspect', tabId: tab.id }).catch(() => null);
        // Requests (every blocked request, = the toolbar badge) and domains (where they went; one domain can get many)
        // come from the worker's per-host tally, which the 200-entry log does not cap.
        const total = (res && res.total) || 0, other = (res && res.other) || 0;
        const domains = ((res && res.domains) || []).filter(d => d.n > 0);
        const identified = domains.filter(d => d.service).length;
        const more = res && res.more ? '+' : '';
        const plural = (v, one, many) => `${n(v)} ${v === 1 ? one : many}`;
        const domainRow = (d) => h('li', null, h('button', { type: 'button', class: 'shd-domain', onclick: () => openPage('inspector', tab.id, d.host),
            title: [d.host, d.service && d.service.company, d.firstParty && 'Part of this site', ShieldCore.listLabel(d.category) && `Blocked by: ${ShieldCore.listLabel(d.category)}`, 'Show its requests in the Inspector'].filter(Boolean).join('\n') },
            h('span', { class: 'shd-domain-text' },
                h('span', { class: 'shd-domain-name', text: d.service ? d.service.name : d.host }),
                h('span', { class: 'shd-domain-host', text: d.service ? d.host : ['Unknown service', d.firstParty && 'part of this site', ShieldCore.listLabel(d.category)].filter(Boolean).join(' · ') })),
            h('span', { class: 'shd-domain-n', text: n(d.n), 'aria-label': plural(d.n, 'request', 'requests') })));
        // One closed section per purpose (its header names it, so the rows do not), most requests first. A host the
        // tracker data does not know goes under "Unknown service", its row naming the filters that blocked it.
        // Which sections are open survives the live refresh.
        const groups = new Map();
        for (const d of domains) { const k = ShieldCore.PURPOSES[d.kind] ? d.kind : ShieldCore.purposeOf(d.service); groups.set(k, [...(groups.get(k) || []), d]); }
        const cats = [...groups].map(([kind, list]) => ({ kind, list, n: list.reduce((s, d) => s + d.n, 0) })).sort((a, b) => b.n - a.n || b.list.length - a.list.length);
        const category = (c) => h('details', { class: 'shd-cat', open: openCats.has(c.kind), ontoggle: (e) => { if (e.target.open) openCats.add(c.kind); else openCats.delete(c.kind); } },
            h('summary', null, h('span', { class: 'shd-cat-name', text: ShieldCore.PURPOSES[c.kind] }),
                h('span', { class: 'shd-cat-meta', text: `${plural(c.list.length, 'domain', 'domains')} · ${plural(c.n, 'request', 'requests')}` }),
                h('i', { class: 'bi bi-chevron-down shd-chev', 'aria-hidden': 'true' })),
            h('ul', { class: 'shd-domains' }, c.list.map(domainRow)));
        return h('div', null,
            h('div', { class: 'shd-count', role: 'status' },
                h('div', { class: 'shd-count-value', text: n(total) }),
                h('div', { class: 'shd-count-text' },
                    h('div', { class: 'shd-count-label', text: total === 1 ? 'request blocked on this page' : 'requests blocked on this page' }),
                    h('div', { class: 'shd-count-meta', text: total ? 'Since this page loaded.' : 'Nothing blocked since this page loaded.' }),
                    other > 0 && h('div', { class: 'shd-count-meta', text: `${n(other)} more blocked, not traced to Shield.`,
                        title: 'Your browser reported these as blocked by an extension, but no Shield list names the host: another extension, or a Shield rule that does not name a host.' })),
                total > 0 && h('ul', { class: 'shd-split', 'aria-label': 'Domains' },
                    h('li', { title: 'Different domains the blocked requests went to. One domain can receive many requests.' },
                        h('b', { text: n(domains.length) + more }), h('span', { text: domains.length === 1 && !more ? 'domain' : 'domains' })),
                    h('li', { title: 'Domains matched to a known company or service, using a database that ships with Marquis. Not every identified domain is a tracker: see its purpose.' },
                        h('b', { text: n(identified) }), h('span', { text: 'identified' })))),
            cats.length > 0 && h('div', { class: 'shd-cats', role: 'group', 'aria-label': 'Blocked domains by purpose, most requests first' }, cats.map(category)));
    }

    async function render() {
        [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        const site = tab && ShieldCore.hostOf(tab.url || '');
        const [config, blocklist] = await Promise.all([ShieldCore.load(), SiteBlocklist.load()]);
        const state = !site ? 'none' : SiteBlocklist.match(blocklist, site) ? 'blocked' : !config.enabled ? 'off' : ShieldCore.siteOff(config, site) ? 'down' : 'on';
        const matches = site ? ShieldCore.siteMatches(config, site) : [];
        const allowEntry = matches.find(s => s.off);
        const pending = matches.find(s => s.temp && s.temp.length && s.until);
        const [stateIcon, stateText] = STATE[state];

        const hero = h('div', { class: 'shd-hero' }, h('span', { class: 'shd-badge' }, icon(stateIcon)),
            h('div', { class: 'shd-hero-text' },
                h('div', { class: 'shd-title', title: site || '', text: site || 'No website in this tab' }),
                h('div', { class: 'shd-state', text: state === 'down' && allowEntry.until && (allowEntry.temp || []).includes('off') ? `${stateText} until ${time(allowEntry.until)}` : stateText })),
            state === 'off' && btn('Turn on', 'bi-power', () => ShieldCore.update({ enabled: true }), 'btn-primary'),
            (state === 'on' || state === 'down') && sw('shieldSite', `Shield on ${site}`, state === 'on',
                (v) => v ? ShieldCore.unallowSite(allowEntry ? allowEntry.host : site) : ShieldCore.allowSite(site), { big: true }));

        countEl = site && state !== 'blocked' ? await count(state) : null;

        const note = pending && state !== 'off' && h('div', { class: 'shd-note' }, icon('bi-clock-history'),
            h('span', { text: `Repair changes on ${pending.host} end at ${time(pending.until)}.` }),
            btn('Keep', null, () => ShieldCore.keepRepair(pending.host), 'btn-primary'), btn('Undo', null, () => ShieldCore.undoRepair(pending.host)));

        let siteRows = [], changed = false;
        if (state === 'on') {
            const OPTION_KEYS = ['cosmetic', 'scriptlets', 'video', 'level', 'block3p', 'js', 'forget'];
            const eff = (k) => ShieldCore.effective(config, site, k);
            // What this site would get without its own setting (its parents', else the default).
            const inherited = (k) => { const e = matches.find(x => x.host !== site && x[k] !== undefined); return e ? e[k] : config.defaults[k]; };
            // Writes on this host only (never a parent, so other sites keep theirs); the inherited value removes the override.
            const set = (k, v) => ShieldCore.setProfile(site, { [k]: v === inherited(k) ? null : v });
            changed = OPTION_KEYS.some(k => matches.some(x => x.host === site && x[k] !== undefined));
            const caps = ShieldPrivacy.caps();
            const ask = (permission) => permission ? chrome.permissions.request({ permissions: [permission] }).catch(() => false) : Promise.resolve(true);
            siteRows = [h('div', { class: 'shd-group-title', text: `Only on ${site}` }),
                row('bi-eye-slash', 'Hide ad spaces', sw('shdCosmetic', 'Hide ad spaces', eff('cosmetic').value, (v) => set('cosmetic', v)), 'shdCosmetic'),
                row('bi-code-slash', 'Anti-adblock fixes', sw('shdScriptlets', 'Anti-adblock fixes', eff('scriptlets').value, (v) => set('scriptlets', v)), 'shdScriptlets'),
                row('bi-play-btn', 'Video ad protection', sw('shdVideo', 'Video ad protection', eff('video').value, (v) => set('video', v), { disabled: !config.video.enabled }), 'shdVideo'),
                row('bi-filetype-js', 'Block JavaScript', sw('shdJs', 'Block JavaScript', eff('js').value === 'block', async (v) => {
                    // The permission prompt must come straight from the click.
                    if (v && !(await ask(caps.js.permission))) return render();
                    set('js', v ? 'block' : 'allow');
                }, { disabled: caps.js.level === 'unsupported' }), 'shdJs'),
                row('bi-clock-history', 'Forget me when I close this site', sw('shdForget', 'Forget me when I close this site', eff('forget').value, async (v) => {
                    if (v && !(await ask(caps.forget.permission))) return render();
                    set('forget', v);
                }), 'shdForget'),
                row('bi-layers', 'Hiding strength', select('shdLevel', 'Hiding strength', [['standard', 'Standard'], ['aggressive', 'Aggressive']], eff('level').value, (v) => set('level', v))),
                row('bi-diagram-3', 'Third-party requests', select('shdBlock3p', 'Third-party requests', [['lists', 'As filter lists'], ['scripts', 'Block scripts'], ['all', 'Block all']], eff('block3p').value,
                    (v) => set('block3p', v))),
                changed && h('div', { class: 'shd-actions' }, btn('Use the defaults on this site', 'bi-arrow-counterclockwise',
                    () => ShieldCore.setProfile(site, Object.fromEntries(OPTION_KEYS.map(k => [k, null])))))];
        }
        // The first part is global, whatever the site in this tab.
        const options = h('details', { class: 'shd-group', open: localStorage.getItem('shieldPopupOptions') === '1',
            ontoggle: (e) => localStorage.setItem('shieldPopupOptions', e.target.open ? '1' : '0') },
            h('summary', null, icon('bi-sliders'), 'Advanced Options', changed && h('span', { class: 'shd-tag', text: 'Changed' }), h('i', { class: 'bi bi-chevron-down shd-chev', 'aria-hidden': 'true' })),
            row('bi-globe2', 'Shield on all sites',
                h('div', { class: 'd-flex align-items-center gap-3' },
                    select('shieldMode', 'Blocking mode', [['standard', 'Standard'], ['aggressive', 'Aggressive'], ['adblock', 'Adblock-Only'], ['custom', 'Custom']], config.mode, (v) => ShieldCore.setMode(v)),
                    sw('shieldOn', 'Shield on all sites', config.enabled, (v) => ShieldCore.update({ enabled: v })))),
            h('div', { class: 'shd-links' },
                h('button', { type: 'button', class: 'shd-link', onclick: () => openPage('statistics') }, icon('bi-bar-chart'), 'Statistics'),
                h('button', { type: 'button', class: 'shd-link', onclick: () => openPage('sites') }, icon('bi-globe2'), 'Sites'),
                h('button', { type: 'button', class: 'shd-link', onclick: () => openPage('lists') }, icon('bi-funnel'), 'Filter lists'),
                h('button', { type: 'button', class: 'shd-link ms-auto', onclick: () => openPage('overview') }, icon('bi-box-arrow-up-right'), 'Open Marquis Shield')),
            siteRows);

        const actions = state === 'blocked' && h('div', { class: 'shd-actions' }, btn('Manage blocked sites', 'bi-globe2', () => openPage('sites')));

        root.replaceChildren(...[
            h('div', { class: `shd-tone-${state}` }, hero),
            countEl, note, actions, options,
        ].filter(Boolean)); // replaceChildren would print an empty slot as "undefined"
        if (window.MarquisFloat) MarquisFloat.enhanceAll(root);
    }

    // Re-render on setting changes; refresh only the counter when this tab's Inspector log grows.
    let refresh = 0;
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && (changes.shieldConfig || changes.siteBlocklist)) { render(); return; }
        if (area !== 'session' || !tab || !changes[`shieldInspect_${tab.id}`] || !countEl) return;
        clearTimeout(refresh);
        refresh = setTimeout(async () => {
            const config = await ShieldCore.load();
            const site = ShieldCore.hostOf(tab.url || '');
            if (!countEl || !countEl.isConnected || !site || !config.enabled || ShieldCore.siteOff(config, site)) return;
            const next = await count('on');
            countEl.replaceWith(next);
            countEl = next;
        }, 400);
    });
    render();
})();
