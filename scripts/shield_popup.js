// Marquis Shield section of the toolbar popup (template tmpl_shieldSection in Marquis.html), laid out as a shield
// panel: this site and its switch, what Shield blocked on this page, options for this site, Repair / picker /
// Blocklist, then the setting for all sites and links into shield.html. Writes go through ShieldCore / SiteBlocklist;
// the worker applies them. Text from pages is set as text only. Styles: .shd-* in styles/main.css.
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
    // Setting row: icon, label (a <label> when the control is one input), optional hint, control.
    const row = (iconName, label, control, hint, forId) => h('div', { class: 'shd-row' }, icon(iconName),
        h('div', { class: 'shd-row-text' }, h(forId ? 'label' : 'div', { class: 'shd-row-label', for: forId, text: label }), hint && h('div', { class: 'shd-row-hint', text: hint })),
        control);
    const openPage = (hash, tabId) => chrome.tabs.create({ url: chrome.runtime.getURL(`shield.html${tabId ? `?tab=${tabId}` : ''}#${hash}`) });
    const CATEGORY = { ads: 'Ads', privacy: 'Trackers', malware: 'Malicious', annoyances: 'Annoyances', cookies: 'Cookie notices', compatibility: 'Site fixes',
        regional: 'Regional ads', video: 'Video ads', custom: 'Your filters', unattributed: 'Unidentified', other: 'Other' };
    const STATE = {
        on: ['bi-shield-fill-check', 'Shield is up for this site'],
        down: ['bi-shield-slash-fill', 'Shield is down for this site'],
        off: ['bi-shield-fill-x', 'Shield is off on every site'],
        blocked: ['bi-slash-circle', 'On your Website Blocklist: this site does not open'],
        none: ['bi-shield', 'Shield filters web pages; this tab is not one'],
    };

    let tab = null;
    let countEl = null;

    // What Shield blocked in this tab since its page loaded (the Inspector log; it keeps the newest 200).
    async function count(state) {
        if (state !== 'on') {
            return h('div', { class: 'shd-count' }, h('div', { class: 'shd-count-text' },
                h('div', { class: 'shd-count-label', text: state === 'down' ? 'Nothing is filtered on this site.' : 'Nothing is filtered while Shield is off.' }),
                h('div', { class: 'shd-count-meta', text: state === 'down' ? 'Turn the switch back on to block ads and trackers here.' : 'Focus Mode and the Website Blocklist keep working.' })));
        }
        const res = await chrome.runtime.sendMessage({ action: 'shieldInspect', tabId: tab.id }).catch(() => null);
        const events = (res && res.events) || [];
        const hosts = new Set(events.map(e => e.host)).size;
        const byCat = {};
        for (const e of events) { const c = e.category || (e.basis === 'unattributed' ? 'unattributed' : 'other'); byCat[c] = (byCat[c] || 0) + 1; }
        const top = Object.entries(byCat).sort((a, b) => b[1] - a[1]);
        return h('div', { class: 'shd-count', role: 'status' },
            h('div', { class: 'shd-count-value', text: events.length >= 200 ? '200+' : n(events.length) }),
            h('div', { class: 'shd-count-text' },
                h('div', { class: 'shd-count-label', text: events.length === 1 ? 'request blocked on this page' : 'requests blocked on this page' }),
                h('div', { class: 'shd-count-meta', text: events.length ? `From ${n(hosts)} ${hosts === 1 ? 'host' : 'hosts'} since the page loaded.` : 'Nothing blocked since this page loaded.' })),
            top.length > 0 && h('ul', { class: 'shd-split', 'aria-label': 'By category' },
                top.slice(0, 3).map(([k, v]) => h('li', null, h('b', { text: n(v) }), h('span', { text: CATEGORY[k] || k })))));
    }

    async function render() {
        [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        const site = tab && ShieldCore.hostOf(tab.url || '');
        const [config, blocklist, stats] = await Promise.all([ShieldCore.load(), SiteBlocklist.load(), ShieldStats.load()]);
        const state = !site ? 'none' : SiteBlocklist.match(blocklist, site) ? 'blocked' : !config.enabled ? 'off' : ShieldCore.siteOff(config, site) ? 'down' : 'on';
        const today = Object.values(ShieldStats.summary(stats, 1).blocked).reduce((a, b) => a + b, 0);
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

        let options = null;
        if (state === 'on') {
            const OPTION_KEYS = ['cosmetic', 'scriptlets', 'video', 'level', 'block3p', 'js', 'forget'];
            const eff = (k) => ShieldCore.effective(config, site, k);
            // What this site would get without its own setting (its parents', else the default).
            const inherited = (k) => { const e = matches.find(x => x.host !== site && x[k] !== undefined); return e ? e[k] : config.defaults[k]; };
            // Writes on this host only (never a parent, so other sites keep theirs); the inherited value removes the override.
            const set = (k, v) => ShieldCore.setProfile(site, { [k]: v === inherited(k) ? null : v });
            const changed = OPTION_KEYS.some(k => matches.some(x => x.host === site && x[k] !== undefined));
            const tag = (k) => eff(k).source === 'site' ? ` Set for ${eff(k).host}.` : ' Default for all sites.';
            const caps = ShieldPrivacy.caps();
            const ask = (permission) => permission ? chrome.permissions.request({ permissions: [permission] }).catch(() => false) : Promise.resolve(true);
            options = h('details', { class: 'shd-group', open: changed || localStorage.getItem('shieldPopupOptions') === '1',
                ontoggle: (e) => localStorage.setItem('shieldPopupOptions', e.target.open ? '1' : '0') },
                h('summary', null, icon('bi-sliders'), 'Options for this site', changed && h('span', { class: 'shd-tag', text: 'Changed' }), h('i', { class: 'bi bi-chevron-down shd-chev', 'aria-hidden': 'true' })),
                row('bi-eye-slash', 'Hide ad spaces', sw('shdCosmetic', 'Hide ad spaces', eff('cosmetic').value, (v) => set('cosmetic', v)),
                    'Removes banners and empty ad frames.' + tag('cosmetic'), 'shdCosmetic'),
                row('bi-code-slash', 'Anti-adblock fixes', sw('shdScriptlets', 'Anti-adblock fixes', eff('scriptlets').value, (v) => set('scriptlets', v)),
                    'Small fixes from the filter lists that stop ad walls.' + tag('scriptlets'), 'shdScriptlets'),
                row('bi-play-btn', 'Video ad protection', sw('shdVideo', 'Video ad protection', eff('video').value, (v) => set('video', v), { disabled: !config.video.enabled }),
                    config.video.enabled ? 'Ad SDK stand-in and the player\'s own Skip button.' + tag('video') : 'Off for all sites (Marquis Shield, Video Protection).', 'shdVideo'),
                row('bi-filetype-js', 'Block JavaScript', sw('shdJs', 'Block JavaScript', eff('js').value === 'block', async (v) => {
                    // The permission prompt must come straight from the click.
                    if (v && !(await ask(caps.js.permission))) return render();
                    set('js', v ? 'block' : 'allow');
                }, { disabled: caps.js.level === 'unsupported' }), 'Many sites need JavaScript; turn it back on if this one breaks.' + tag('js'), 'shdJs'),
                row('bi-clock-history', 'Forget me when I close this site', sw('shdForget', 'Forget me when I close this site', eff('forget').value, async (v) => {
                    if (v && !(await ask(caps.forget.permission))) return render();
                    set('forget', v);
                }), 'Clears its cookies and storage after its last tab closes; you will be signed out.', 'shdForget'),
                row('bi-layers', 'Hiding strength', select('shdLevel', 'Hiding strength', [['standard', 'Standard'], ['aggressive', 'Aggressive']], eff('level').value, (v) => set('level', v)),
                    'Element hiding only.'),
                row('bi-diagram-3', 'Third-party requests', select('shdBlock3p', 'Third-party requests', [['lists', 'As filter lists'], ['scripts', 'Block scripts'], ['all', 'Block all']], eff('block3p').value,
                    (v) => set('block3p', v))),
                changed && h('div', { class: 'shd-actions' }, btn('Use the defaults on this site', 'bi-arrow-counterclockwise',
                    () => ShieldCore.setProfile(site, Object.fromEntries(OPTION_KEYS.map(k => [k, null]))))));
        }

        let armed = 0;
        const blockBtn = site && state !== 'blocked' && btn('Block site', 'bi-slash-circle', async () => {
            if (!armed) { blockBtn.lastChild.textContent = 'Click again to block'; armed = setTimeout(() => { armed = 0; blockBtn.lastChild.textContent = 'Block site'; }, 3000); return; }
            clearTimeout(armed); await SiteBlocklist.add(site);
        }, 'btn-outline-danger ms-auto');
        const actions = site && h('div', { class: 'shd-actions' },
            state === 'on' && btn('Repair site', 'bi-tools', () => openPage('repair', tab.id), 'btn-primary'),
            state === 'on' && btn('Hide an element', 'bi-cursor', async () => {
                const r = await chrome.runtime.sendMessage({ action: 'shieldPickerStart', tabId: tab.id });
                if (r && r.ok) window.close();
            }),
            state === 'blocked' && btn('Manage blocked sites', 'bi-globe2', () => openPage('sites')),
            state === 'on' && chrome.extension.inIncognitoContext && h('span', { class: 'shd-row-hint', text: 'Hidden elements are saved as normal filters and also apply in regular windows.' }),
            blockBtn);

        root.replaceChildren(...[
            h('div', { class: `shd-tone-${state}` }, hero),
            countEl, note, options, actions,
            row('bi-globe2', 'Shield on all sites',
                h('div', { class: 'd-flex align-items-center gap-3' },
                    select('shieldMode', 'Blocking mode', [['standard', 'Standard'], ['aggressive', 'Aggressive'], ['adblock', 'Adblock-Only'], ['custom', 'Custom']], config.mode, (v) => ShieldCore.setMode(v)),
                    sw('shieldOn', 'Shield on all sites', config.enabled, (v) => ShieldCore.update({ enabled: v }))),
                `${n(today)} requests blocked today on this device.`),
            h('div', { class: 'shd-links' },
                h('button', { type: 'button', class: 'shd-link', onclick: () => openPage('statistics') }, icon('bi-bar-chart'), 'Statistics'),
                h('button', { type: 'button', class: 'shd-link', onclick: () => openPage('sites') }, icon('bi-globe2'), 'Sites'),
                h('button', { type: 'button', class: 'shd-link', onclick: () => openPage('lists') }, icon('bi-funnel'), 'Filter lists'),
                h('button', { type: 'button', class: 'shd-link ms-auto', onclick: () => openPage('overview') }, icon('bi-box-arrow-up-right'), 'Open Marquis Shield')),
            state === 'on' && h('div', { class: 'shd-hint', text: 'Site not working? Repair shows what Shield blocked here and fixes this site only.' }),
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
