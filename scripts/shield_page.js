// Marquis Shield page (shield.html): Overview, Statistics, Site Management, Inspector, Repair, Filter Lists,
// Video Protection, Advanced. It only reads and writes storage through ShieldCore / SiteBlocklist / ShieldStats and
// asks the worker (Inspector, Repair, picker); background.js applies every change. All text from storage, lists or
// pages is set as text (h() never parses HTML). Layout and components: .shd-* in styles/main.css.
(() => {
    const $ = (id) => document.getElementById(id);
    const h = (tag, props, ...kids) => {
        const el = document.createElement(tag);
        for (const [k, v] of Object.entries(props || {})) {
            if (v == null || v === false) continue;
            if (k === 'class') el.className = v;
            else if (k === 'text') el.textContent = v;
            else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
            else if (k === 'checked' || k === 'disabled' || k === 'selected' || k === 'value' || k === 'open') el[k] = v;
            else el.setAttribute(k, v === true ? '' : v);
        }
        for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
        return el;
    };
    const icon = (name) => h('i', { class: `bi ${name}`, 'aria-hidden': 'true' });
    const n = (v) => Number(v || 0).toLocaleString();
    const when = (t) => t ? new Date(t).toLocaleString() : '';
    const dayLabel = (day) => new Date(`${day}T12:00:00`).toLocaleDateString([], { month: 'short', day: 'numeric' });
    const btn = (label, onclick, cls = 'btn-outline-secondary', iconName) => h('button', { type: 'button', class: `btn btn-sm ${cls}`, onclick }, iconName && icon(iconName), label);
    let uid = 0;
    const sw = (label, checked, onchange, { id = `sw${++uid}`, disabled } = {}) => h('div', { class: 'form-switch shd-switch' },
        h('input', { class: 'form-check-input', type: 'checkbox', role: 'switch', id, checked, disabled, 'aria-label': label, onchange: (e) => onchange(e.target.checked) }));
    const sel = (options, value, onchange, label) => h('select', { class: 'form-select form-select-sm', 'aria-label': label, onchange: (e) => onchange(e.target.value) },
        options.map(([v, t]) => h('option', { value: v, selected: v === value, text: t })));
    const ctl = (el) => h('div', { class: 'shd-ctl' }, el);
    // Setting row: icon, label (a <label> for a switch), hint, control.
    const row = (iconName, label, control, hint) => {
        const input = control && control.querySelector && control.querySelector('input[type="checkbox"]');
        return h('div', { class: 'shd-row' }, iconName && icon(iconName),
            h('div', { class: 'shd-row-text' }, h(input ? 'label' : 'div', { class: 'shd-row-label', for: input && input.id, text: label }),
                [hint].flat().filter(Boolean).map(t => t instanceof Node ? t : h('div', { class: 'shd-row-hint', text: t }))),
            control);
    };
    // Panel: card with a title, what it is for, optional actions on the right; rows, tables or a body below.
    const panel = (title, desc, actions, ...kids) => h('section', { class: 'card bg-body-tertiary border shd-panel' },
        h('div', { class: 'shd-panel-head' }, h('div', null, h('h2', { text: title }), desc && h('p', { text: desc })), actions), ...kids);
    const body = (...kids) => h('div', { class: 'shd-panel-body' }, ...kids);
    const empty = (text, iconName = 'bi-inbox') => h('div', { class: 'shd-empty' }, icon(iconName), text);
    const table = (head, rows, emptyText) => rows.length
        ? h('div', { class: 'shd-table-wrap' }, h('table', { class: 'table shd-table' },
            h('thead', null, h('tr', null, head.map(t => h('th', { scope: 'col', text: t })))),
            h('tbody', null, rows.map(r => h('tr', null, r.map(c => h('td', null, c)))))))
        : body(empty(emptyText));
    const tile = (iconName, label, value, sub) => h('div', { class: 'shd-tile' },
        h('div', { class: 'shd-tile-label' }, icon(iconName), label), h('div', { class: 'shd-tile-value', text: value }), sub && h('div', { class: 'shd-tile-sub', text: sub }));
    // Ranked list with magnitude bars (counts of one kind of thing).
    const rank = (entries, label = (k) => k, emptyText = 'Nothing yet.') => {
        if (!entries.length) return empty(emptyText);
        const max = Math.max(1, ...entries.map(e => e[1]));
        return h('ul', { class: 'shd-rank' }, entries.map(([k, v]) => h('li', null,
            h('div', { class: 'shd-rank-label', title: label(k), text: label(k) }),
            h('div', { class: 'shd-rank-track' }, h('div', { class: 'shd-rank-bar', style: `width:${(v / max) * 100}%` })),
            h('div', { class: 'shd-rank-value', text: n(v) }))));
    };
    // Requests blocked per day: one series, so no legend; each column's title is its tooltip.
    const chart = (series) => {
        const max = Math.max(1, ...series.map(d => d.blocked));
        const first = dayLabel(series[0].day), last = dayLabel(series[series.length - 1].day);
        return h('div', null,
            h('div', { class: 'shd-chart', role: 'img', 'aria-label': `Blocked requests per day from ${first} to ${last}; the highest day had ${n(max)}.` },
                series.map(d => h('div', { class: 'shd-chart-col', title: `${dayLabel(d.day)}: ${n(d.blocked)} blocked` },
                    d.blocked > 0 && h('div', { class: 'shd-chart-bar', style: `height:${(d.blocked / max) * 100}%` })))),
            h('div', { class: 'shd-chart-axis' }, h('span', { text: first }), h('span', { text: last })));
    };
    // Destructive buttons ask once more in place (3 s), like the rest of Marquis.
    const twoStep = (label, action, cls = 'btn-outline-danger', iconName = 'bi-trash') => {
        let armed = 0;
        const b = btn(label, async () => {
            if (!armed) { b.lastChild.textContent = `Click again: ${label}`; armed = setTimeout(() => { armed = 0; b.lastChild.textContent = label; }, 3000); return; }
            clearTimeout(armed); armed = 0; b.disabled = true; await action();
        }, cls, iconName);
        return b;
    };
    const total = (s) => Object.values(s.blocked).reduce((a, b) => a + b, 0);
    const CATEGORY = { ads: 'Ads', privacy: 'Trackers and privacy', malware: 'Malicious and unwanted', annoyances: 'Annoyances', cookies: 'Cookie notices',
        compatibility: 'Site fixes', regional: 'Regional', video: 'Video ads', custom: 'Your filters', unattributed: 'Blocked by an extension (no Shield list identified)', other: 'Other' };
    const BASIS = { exact: 'Exact: the browser named the rule', likely: 'Likely: a Shield list blocks this host', unattributed: 'Unattributed' };
    const MODE = { standard: 'Standard', aggressive: 'Aggressive', adblock: 'Adblock-Only', custom: 'Custom' };
    const VIDEO = { networkBlocked: 'Video-ad requests blocked (requests, not ads)', sdkReplaced: 'Ad SDK answered by the stand-in', skipped: 'Skipped with the player\'s Skip button',
        hidden: 'Ad overlay removed', detected: 'Detected, not removed', notRemovable: 'Part of the video stream (cannot be removed)',
        unsuccessful: 'Played to the end (not stopped)', compat: 'Compatibility warning (anti-adblock wall or player error)' };

    let S = null;
    async function load() {
        const [local, session, catalog] = await Promise.all([
            chrome.storage.local.get(['shieldConfig', 'siteBlocklist', 'shieldStats', 'shieldCustomRules', 'shieldSubscriptions']),
            chrome.storage.session.get(['shieldStatus', 'shieldCustomReport', 'shieldVideoActivity']),
            ShieldCore.catalog()]);
        S = { config: ShieldCore.normalize(local.shieldConfig), blocklist: SiteBlocklist.normalize(local.siteBlocklist),
            stats: ShieldStats.normalize(local.shieldStats), custom: local.shieldCustomRules || '', subs: local.shieldSubscriptions || [],
            status: session.shieldStatus || {}, report: session.shieldCustomReport || [], video: session.shieldVideoActivity || [], catalog };
    }
    const listName = (id) => id === 'custom' ? 'Your filters' : (S.catalog.find(l => l.id === id) || {}).name || id || '';
    const webTabs = async () => (await chrome.tabs.query({})).filter(t => /^https?:/.test(t.url || ''));
    const tabSelect = async (current, onchange) => {
        const tabs = await webTabs();
        if (!tabs.length) return null;
        return h('div', { class: 'shd-ctl', style: 'width:22rem;max-width:100%' },
            sel(tabs.map(t => [String(t.id), `${new URL(t.url).hostname} — ${(t.title || '').slice(0, 60)}`]), String(current || tabs[0].id), onchange, 'Tab'));
    };

    // ---------- Overview ----------
    function overview() {
        const c = S.config, st = S.status;
        const on = S.catalog.filter(l => (st.enabledRulesets || []).includes(l.id));
        const day = ShieldStats.summary(S.stats, 1), week = ShieldStats.summary(S.stats, 7);
        const videoWeek = (week.video.skipped || 0) + (week.video.hidden || 0);
        const mode = (value, iconName, title, text) => h('div', { class: 'col-md-6 col-xl-3' },
            h('input', { type: 'radio', class: 'btn-check', name: 'mode', id: `mode_${value}`, autocomplete: 'off', checked: c.mode === value,
                onchange: () => ShieldCore.setMode(value) }),
            h('label', { class: 'btn btn-outline-secondary mq-choice w-100 h-100 text-start p-2', for: `mode_${value}` },
                h('span', { class: 'd-flex align-items-center gap-2 fw-bold' }, icon(iconName), title),
                h('span', { class: 'mq-choice-desc d-block small fw-normal mt-1', text })));
        return [
            h('section', { class: 'card bg-body-tertiary border shd-panel' },
                h('div', { class: `shd-hero shd-tone-${c.enabled ? 'on' : 'off'}` },
                    h('span', { class: 'shd-badge' }, icon(c.enabled ? 'bi-shield-fill-check' : 'bi-shield-fill-x')),
                    h('div', { class: 'shd-hero-text' },
                        h('div', { class: 'shd-title', text: c.enabled ? 'Protection is on' : 'Protection is off' }),
                        h('div', { class: 'shd-state', text: c.enabled ? `${MODE[c.mode]} mode · ${on.length} filter ${on.length === 1 ? 'list' : 'lists'} · ${n(on.reduce((a, l) => a + l.rules, 0))} network rules`
                            : 'No ads or trackers are blocked. Focus Mode and the Website Blocklist keep working.' })),
                    !c.enabled && btn('Turn on', () => ShieldCore.update({ enabled: true }), 'btn-primary', 'bi-power')),
                st.error && body(h('div', { class: 'alert alert-danger py-2 small mb-0', role: 'alert', text: `Last update failed: ${st.error}` })),
                (st.skippedRulesets || []).length > 0 && body(h('div', { class: 'small text-body-secondary' },
                    icon('bi-info-circle'), ` Not on in this browser (no room for more rules): ${st.skippedRulesets.map(listName).join(', ')}.`)),
                body(h('h3', { class: 'shd-sub', id: 'modeLabel', text: 'Blocking mode' }),
                    h('div', { class: 'row g-2', role: 'radiogroup', 'aria-labelledby': 'modeLabel' },
                        mode('standard', 'bi-shield-check', 'Standard', 'Ads, trackers and malicious sites, while keeping sites working. Recommended.'),
                        mode('aggressive', 'bi-shield-fill-plus', 'Aggressive', 'Adds broader ad lists, cookie notices and annoyances. More sites may break; Repair fixes one site at a time.'),
                        mode('adblock', 'bi-badge-ad', 'Adblock-Only', 'Ads and malicious sites only. Tracker lists, cookie and fingerprinting protection are off.'),
                        mode('custom', 'bi-ui-checks', 'Custom', 'You choose the lists under Filter Lists.')),
                    c.mode === 'adblock' && h('div', { class: 'alert alert-warning small py-2 mt-2 mb-0 d-flex flex-wrap align-items-center gap-2', role: 'status' },
                        icon('bi-exclamation-triangle'), h('span', { class: 'flex-grow-1', text: 'Adblock-Only: privacy protections are off (tracker lists, cookie policy, fingerprinting). Your filters, site settings, subscriptions and statistics are kept.' }),
                        btn(`Return to ${MODE[c.previousMode]}`, () => ShieldCore.setMode(c.previousMode), 'btn-outline-secondary', 'bi-arrow-return-left')))),
            h('div', { class: 'shd-tiles' },
                tile('bi-shield-check', 'Blocked today', n(total(day)), 'requests'),
                tile('bi-calendar-week', 'Last 7 days', n(total(week)), 'requests'),
                tile('bi-globe2', 'Sites today', day.topSites.length >= 20 ? '20+' : n(day.topSites.length), 'with something blocked'),
                tile('bi-play-btn', 'Video ads, 7 days', n(videoWeek), 'skipped or closed')),
            h('div', { class: 'row g-3' },
                h('div', { class: 'col-lg-7' }, panel('Blocked requests, last 7 days', 'One blocked request is not one ad: an ad can need several requests, or none.',
                    btn('Statistics', () => go('statistics'), 'btn-outline-secondary', 'bi-bar-chart'), body(chart(week.series)))),
                h('div', { class: 'col-lg-5' }, panel('Most blocked today', 'Hosts that Shield stopped most often.', null,
                    body(rank(day.topDomains.slice(0, 7), undefined, 'Nothing blocked today yet.'))))),
            panel('Quick settings', null, null,
                row('bi-play-btn', 'Video ad protection', sw('Video ad protection', c.video.enabled, (v) => ShieldCore.update({ video: { ...c.video, enabled: v } })),
                    'Works on every site with a video player: IMA ad SDK stand-in and the player guard.'),
                row('bi-123', 'Show the blocked count on the toolbar icon', sw('Show the blocked count on the toolbar icon', c.badge, (v) => ShieldCore.update({ badge: v })),
                    'Requests a Shield list blocked in the tab since its page loaded. Not a count of ads: one ad can need several requests. Hidden elements are not counted. Notifications, recordings and captures show above it.')),
        ];
    }

    // ---------- Statistics ----------
    let range = 7;
    function statistics() {
        const s = ShieldStats.summary(S.stats, range);
        const cats = Object.entries(s.blocked).sort((a, b) => b[1] - a[1]);
        const period = h('div', { class: 'btn-group btn-group-sm', role: 'group', 'aria-label': 'Period' },
            [[1, 'Today'], [7, '7 days'], [30, '30 days'], [90, '90 days']].map(([d, t]) => h('button', { type: 'button',
                class: `btn ${range === d ? 'btn-primary' : 'btn-outline-secondary'}`, 'aria-pressed': String(range === d), onclick: () => { range = d; render(); } }, t)));
        const span = range === 1 ? 'today' : `in the last ${range} days`;
        return [
            h('div', { class: 'd-flex align-items-center gap-2 mb-3' }, h('span', { class: 'small fw-semibold text-body-secondary', text: 'Period' }), period),
            h('div', { class: 'shd-tiles' },
                tile('bi-shield-check', 'Blocked requests', n(total(s)), span),
                cats.slice(0, 3).map(([k, v]) => tile('bi-tag', CATEGORY[k] || k, n(v), span))),
            range > 1 && panel('Blocked requests per day', 'Requests that did not load because a Shield rule matched.', null, body(chart(s.series))),
            panel('By category', 'From the category of the list that blocked each request.', null, body(rank(cats, (k) => CATEGORY[k] || k, 'Nothing blocked in this period.'))),
            h('div', { class: 'row g-3' },
                h('div', { class: 'col-lg-6' }, panel('Sites', 'Where the blocked requests came from.', null, body(rank(s.topSites.slice(0, 10), undefined, 'None yet.')))),
                h('div', { class: 'col-lg-6' }, panel('Blocked hosts', 'What Shield stopped from loading.', null, body(rank(s.topDomains.slice(0, 10), undefined, 'None yet.'))))),
            panel('By filter list', null, null, body(rank(Object.entries(s.lists).sort((a, b) => b[1] - a[1]), listName, 'None yet.'))),
            panel('Video ads', 'Counted separately and never added to blocked requests.', null,
                body(rank(Object.keys(VIDEO).map(k => [k, s.video[k] || 0]).filter(e => e[1]), (k) => VIDEO[k], 'No video ads seen in this period.'))),
            panel('How blocks were attributed', 'Firefox counts only blocks it can attribute to a Shield list.', null,
                body(rank(Object.entries(s.basis).sort((a, b) => b[1] - a[1]), (k) => BASIS[k] || k, 'None yet.'))),
            panel('Reset statistics', 'Deletes all Shield statistics on this device. Settings stay.', twoStep('Reset statistics', () => ShieldStats.reset())),
        ];
    }

    // ---------- Site Management ----------
    let siteFilter = '';
    function sites() {
        const c = S.config;
        const match = (host) => !siteFilter || host.includes(siteFilter);
        const mono = (text) => h('span', { class: 'shd-mono', text });
        const scopeText = (s) => s.scope === 'host' ? 'This address only' : 'With subdomains';
        const allowRows = Object.entries(c.sites).filter(([k, s]) => s.off && match(k)).map(([host, s]) => [mono(host), scopeText(s),
            s.until && (s.temp || ['off']).includes('off') ? `Until ${when(s.until)}` : 'Permanent', btn('Remove', () => ShieldCore.unallowSite(host), 'btn-outline-secondary', 'bi-x-lg')]);
        const blockRows = Object.entries(S.blocklist.sites).filter(([k]) => match(k)).map(([host, s]) => [mono(host), scopeText(s), when(s.addedAt),
            btn('Unblock', () => SiteBlocklist.remove(host), 'btn-outline-secondary', 'bi-unlock')]);
        const addForm = (placeholder, extra, onadd, withScope = true) => {
            const input = h('input', { class: 'form-control form-control-sm', placeholder, 'aria-label': placeholder });
            const err = h('div', { class: 'shd-form-error', role: 'alert' });
            const scope = sel([['subdomains', 'With subdomains'], ['host', 'This address only']], 'subdomains', () => {}, 'Scope');
            const submit = async () => { err.textContent = ''; try { await onadd(input.value, scope.value, extra && extra.value); input.value = ''; } catch (e) { err.textContent = e.message; } };
            input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
            return h('div', { class: 'shd-form' }, input, withScope && ctl(scope), extra && ctl(extra), btn('Add', submit, 'btn-primary', 'bi-plus-lg'), err);
        };
        const duration = sel([['', 'Permanent'], ['30', '30 minutes'], ['60', '1 hour'], ['1440', '1 day']], '', () => {}, 'Duration');
        // One site's settings. Each control is three-way: "Default" (inherit from a parent site or the global default,
        // shown with the value it gives now), or an explicit value for this site and its subdomains (or this address only).
        const caps = ShieldPrivacy.caps();
        const LABEL = { true: 'On', false: 'Off', standard: 'Standard', aggressive: 'Aggressive', lists: 'As filter lists', scripts: 'Block scripts', all: 'Block all',
            allow: 'Allow', block: 'Block', session: 'Session only' };
        const NAME = { cosmetic: 'Hiding', scriptlets: 'Anti-adblock fixes', video: 'Video guard', level: 'Hiding strength', block3p: 'Third parties', js: 'JavaScript',
            cookies: 'Cookies', forget: 'Forget me', socialFacebook: 'Facebook', socialX: 'X', socialLinkedin: 'LinkedIn' };
        const profile = ([host, s]) => {
            const set = (patch) => ShieldCore.setProfile(host, patch);
            const inherited = (k) => { const e = ShieldCore.siteMatches(c, host).find(x => x.host !== host && x[k] !== undefined); return e ? { v: e[k], from: e.host } : { v: c.defaults[k], from: null }; };
            const tri = (k, label, values, iconName, hint) => {
                const inh = inherited(k);
                const opts = [['', `Default (${LABEL[inh.v]}${inh.from ? ` from ${inh.from}` : ''})`], ...values.map(v => [String(v), LABEL[v]])];
                return row(iconName, label, ctl(sel(opts, s[k] === undefined ? '' : String(s[k]), async (v) => {
                    const value = v === '' ? null : v === 'true' ? true : v === 'false' ? false : v;
                    // Settings the browser enforces need their optional permission; the prompt comes from this change.
                    const cap = k === 'js' && value === 'block' ? caps.js : k === 'cookies' && value && value !== 'allow' ? caps.siteCookies : k === 'forget' && value ? caps.forget : null;
                    if (cap && cap.permission && !(await chrome.permissions.request({ permissions: [cap.permission] }).catch(() => false))) return render();
                    set({ [k]: value });
                }, label)), hint);
            };
            const tags = [...Object.keys(c.defaults).filter(k => s[k] !== undefined).map(k => `${NAME[k]}: ${LABEL[s[k]]}`),
                (s.allow || []).length > 0 && `${s.allow.length} always allowed`, s.temp && 'Repair pending'].filter(Boolean);
            return h('details', { class: 'shd-group' },
                h('summary', null, icon('bi-globe2'), h('span', { class: 'shd-mono text-body', text: s.scope === 'host' ? host : `${host} and subdomains` }),
                    h('span', { class: 'd-flex flex-wrap gap-1' }, tags.map(t => h('span', { class: 'shd-tag', text: t }))),
                    h('i', { class: 'bi bi-chevron-down shd-chev', 'aria-hidden': 'true' })),
                row('bi-bounding-box', 'Applies to', ctl(sel([['subdomains', 'This site and subdomains'], ['host', 'This address only']], s.scope, (v) => set({ scope: v }), 'Applies to')),
                    'Hiding, anti-adblock fixes, video, JavaScript and cookies follow this exactly. Third-party blocking and social exceptions always include subdomains (browser rule conditions).'),
                tri('cosmetic', 'Hide ad spaces', [true, false], 'bi-eye-slash'),
                tri('scriptlets', 'Anti-adblock fixes', [true, false], 'bi-code-slash'),
                tri('video', 'Video ad protection', [true, false], 'bi-play-btn'),
                tri('level', 'Hiding strength', ['standard', 'aggressive'], 'bi-layers', 'Element hiding only; network rules follow the mode.'),
                tri('block3p', 'Third-party requests', ['lists', 'scripts', 'all'], 'bi-diagram-3'),
                caps.js.level !== 'unsupported' && tri('js', 'Page JavaScript', ['allow', 'block'], 'bi-filetype-js', caps.js.level === 'partial' ? caps.js.note : null),
                caps.siteCookies.level !== 'unsupported' && tri('cookies', 'Cookies', ['allow', 'session', 'block'], 'bi-database',
                    c.mode === 'adblock' ? `Paused in Adblock-Only: kept, applied again when you return to ${MODE[c.previousMode]}.` : null),
                tri('forget', 'Forget me when I close this site', [true, false], 'bi-clock-history', 'Cookies and storage are deleted after its last tab closes.'),
                tri('socialFacebook', 'Facebook logins and embedded posts', [true, false], 'bi-facebook'),
                tri('socialX', 'X embedded posts', [true, false], 'bi-twitter'),
                tri('socialLinkedin', 'LinkedIn embedded posts', [true, false], 'bi-linkedin'),
                (s.allow || []).map(a => row('bi-check2-circle', a, btn('Remove', async () => {
                    const k = await ShieldCore.load(); k.sites[host].allow = k.sites[host].allow.filter(x => x !== a); await ShieldCore.update({ sites: k.sites });
                }), 'Always allowed on this site (saved by Repair).')),
                s.temp && h('div', { class: 'shd-note' }, icon('bi-clock-history'), h('span', { text: `Repair changes end ${when(s.until)}.` }),
                    btn('Keep', () => ShieldCore.keepRepair(host), 'btn-primary'), btn('Undo', () => ShieldCore.undoRepair(host))),
                h('div', { class: 'shd-actions' }, twoStep('Clear settings for this site', async () => { const k = await ShieldCore.load(); delete k.sites[host]; await ShieldCore.update({ sites: k.sites }); })));
        };
        const profiles = Object.entries(c.sites).filter(([k, s]) => !s.off && match(k));
        const defaults = panel('Defaults for every site', 'Each site uses these unless it has its own setting below. Changing one site never changes these.', null,
            row('bi-eye-slash', 'Hide ad spaces', sw('Hide ad spaces (default)', c.defaults.cosmetic, (v) => ShieldCore.setDefaults({ cosmetic: v }))),
            row('bi-code-slash', 'Anti-adblock fixes', sw('Anti-adblock fixes (default)', c.defaults.scriptlets, (v) => ShieldCore.setDefaults({ scriptlets: v }))),
            row('bi-layers', 'Hiding strength', ctl(sel([['standard', 'Standard'], ['aggressive', 'Aggressive']], c.defaults.level, (v) => ShieldCore.setDefaults({ level: v }), 'Hiding strength (default)')),
                'Element hiding only. Aggressive everywhere loads the larger hiding rules on every page.'),
            row('bi-diagram-3', 'Third-party requests', ctl(sel([['lists', 'As filter lists'], ['scripts', 'Block scripts'], ['all', 'Block all']], c.defaults.block3p, (v) => ShieldCore.setDefaults({ block3p: v }), 'Third-party requests (default)')),
                'Blocking all third-party requests breaks many sites.'),
            row('bi-incognito', 'JavaScript, cookies, fingerprinting, social media', btn('Privacy', () => go('privacy'), 'btn-outline-secondary')));
        return [
            h('div', { class: 'input-group input-group-sm mb-3' }, h('span', { class: 'input-group-text' }, icon('bi-search')),
                h('input', { class: 'form-control', type: 'search', placeholder: 'Search sites', 'aria-label': 'Search sites', value: siteFilter,
                    oninput: (e) => { siteFilter = e.target.value.trim().toLowerCase(); render(); } })),
            defaults,
            panel('Allowlist', 'Shield is off on these sites. They never reopen a site that the Website Blocklist or Focus Mode blocks.', null,
                addForm('example.com or https://example.com/page', duration, (v, scope, min) => ShieldCore.allowSite(v, { scope, minutes: min ? Number(min) : undefined })),
                table(['Site', 'Scope', 'Ends', ''], allowRows, 'No sites on the Allowlist.')),
            panel('Website Blocklist', 'These sites do not open. It works even with Shield off, and the Allowlist cannot override it.', null,
                addForm('example.com', null, (v, scope) => SiteBlocklist.add(v, scope)),
                table(['Site', 'Scope', 'Added', ''], blockRows, 'No blocked sites.')),
            panel('Site settings', 'Stronger or lighter protection for one site, or one address. For each setting the most specific site that sets it wins; the rest come from the defaults above.', null,
                addForm('example.com', null, (v, scope) => {
                    // An entry needs one setting to exist: start from what the site gets now (no change in behaviour).
                    const host = ShieldCore.parseSiteInput(v).host;
                    return ShieldCore.setProfile(host, { scope, cosmetic: ShieldCore.effective(c, host, 'cosmetic').value });
                }),
                profiles.length ? profiles.map(profile) : body(empty('No site settings yet.'))),
        ];
    }

    // ---------- Privacy ----------
    // Settings only the browser can enforce. Each shows what this browser really does (ShieldPrivacy.caps()) and asks
    // for its optional permission from the user's own change.
    const LEVEL = { native: 'Browser setting', partial: 'Partial', 'best-effort': 'Best effort', unsupported: 'Not supported by this browser' };
    async function privacy() {
        const c = S.config, caps = ShieldPrivacy.caps(), st = S.status.privacy || {};
        const granted = {};
        for (const p of ['contentSettings', 'privacy', 'browsingData']) granted[p] = await ShieldPrivacy.has(p);
        const { shieldForgetLog: log = [] } = await chrome.storage.session.get('shieldForgetLog');
        const capTag = (cap) => h('span', { class: 'shd-tag', title: cap.how, text: LEVEL[cap.level] });
        const ask = (cap) => !cap || !cap.permission || granted[cap.permission] ? Promise.resolve(true)
            : chrome.permissions.request({ permissions: [cap.permission] }).catch(() => false);
        const needs = (cap) => cap.permission && !granted[cap.permission] ? `Needs the browser's "${cap.permission}" permission; it asks when you turn this on.` : null;
        // What the browser is really doing, next to each control: refused, not active (permission), or paused (mode).
        const err = (x) => x && x.error ? h('div', { class: 'shd-form-error', role: 'alert', text: `The browser did not apply it: ${x.error}` })
            : x && x.inactive ? h('div', { class: 'shd-form-error', role: 'status', text: 'Not active: the browser permission was not given or was removed. Choose the setting again to ask for it.' }) : null;
        const adblock = c.mode === 'adblock';
        const paused = (what) => adblock && h('div', { class: 'shd-row-hint text-warning-emphasis', role: 'status' }, icon('bi-pause-circle'),
            ` Paused in Adblock-Only: ${what} is kept but not applied now. It comes back when you return to ${MODE[c.previousMode]}.`);
        const { shieldForgetPending: pendingRaw = {} } = await chrome.storage.local.get('shieldForgetPending');
        const pending = Object.entries(pendingRaw).map(([site, v]) => ({ site, hosts: Array.isArray(v) ? v : v.hosts || [], attempts: v.attempts || 0, error: v.error }));
        const privacyLists = S.catalog.filter(l => l.category === 'privacy' && (S.status.enabledRulesets || []).includes(l.id)).map(l => l.name);
        const cookieOptions = [['allow', 'Allow (browser default)'], ['block-third-party', 'Block third-party cookies'],
            caps.sessionCookies.level !== 'unsupported' && ['session', 'Session only, every site'], caps.allCookies.level !== 'unsupported' && ['block', 'Block all cookies']].filter(Boolean);
        const forgetSites = Object.entries(c.sites).filter(([, s]) => s.forget === true);
        const forgetInput = h('input', { class: 'form-control form-control-sm', placeholder: 'example.com', 'aria-label': 'Site to forget when closed' });
        const forgetErr = h('div', { class: 'shd-form-error', role: 'alert' });
        return [
            adblock && h('div', { class: 'alert alert-warning small py-2 d-flex flex-wrap align-items-center gap-2' }, icon('bi-exclamation-triangle'),
                h('span', { class: 'flex-grow-1', text: 'Adblock-Only mode: the cookie policy and fingerprinting protection below are not applied, and tracker lists are off.' }),
                btn(`Return to ${MODE[c.previousMode]}`, () => ShieldCore.setMode(c.previousMode), 'btn-outline-secondary', 'bi-arrow-return-left')),
            panel('Scripts', 'Third-party blocking uses Shield\'s network rules; page JavaScript uses the browser itself. Sites can differ under Site Management.', null,
                row('bi-diagram-3', 'Third-party scripts and requests', ctl(sel([['lists', 'As filter lists'], ['scripts', 'Block third-party scripts'], ['all', 'Block all third-party requests']],
                    c.defaults.block3p, (v) => ShieldCore.setDefaults({ block3p: v }), 'Third-party scripts and requests')),
                    'Third-party scripts are scripts from other sites; this is not the same as turning JavaScript off.'),
                row('bi-filetype-js', 'Page JavaScript', ctl(sel([['allow', 'Allow'], ['block', 'Block on every site']], c.defaults.js, async (v) => {
                    if (v === 'block' && !(await ask(caps.js))) return render();
                    ShieldCore.setDefaults({ js: v });
                }, 'Page JavaScript')), [h('div', { class: 'shd-row-hint' }, capTag(caps.js), ' ', caps.js.how, ' ', caps.js.note),
                    'Many sites depend on JavaScript. Allow it for one site from the popup or Site Management.', needs(caps.js), err(st.js)])),
            panel('Fingerprinting', 'Sites can recognise a browser from its properties. Shield never changes or randomises them itself; that makes a browser easier to single out and breaks sites.', capTag(caps.fingerprinting),
                caps.fingerprinting.level === 'native'
                    ? row('bi-fingerprint', 'Resist fingerprinting (whole browser)', sw('Resist fingerprinting', c.privacy.fingerprinting === 'on', async (v) => {
                        if (v && !(await ask(caps.fingerprinting))) return render();
                        ShieldCore.update({ privacy: { ...c.privacy, fingerprinting: v ? 'on' : 'off' } });
                    }), [caps.fingerprinting.how, caps.fingerprinting.note, needs(caps.fingerprinting), paused('fingerprinting resistance'), err(st.fingerprinting)])
                    : row('bi-fingerprint', 'Best-effort protection', null, [caps.fingerprinting.how, caps.fingerprinting.note,
                        privacyLists.length ? `On now: ${privacyLists.join(', ')}.` : 'Off now: no privacy list is on in this mode.'])),
            panel('Cookies', 'A cookie policy here is the browser\'s own setting, so it applies in every tab. Blocking third-party cookies is not the same as blocking all cookies: "Block all" signs you out everywhere.', null,
                row('bi-database', 'Cookies on every site', ctl(sel(cookieOptions, c.privacy.cookies, async (v) => {
                    const cap = { 'block-third-party': caps.thirdPartyCookies, session: caps.sessionCookies, block: caps.allCookies }[v];
                    if (cap && !(await ask(cap))) return render();
                    ShieldCore.update({ privacy: { ...c.privacy, cookies: v } });
                }, 'Cookie policy')), [h('div', { class: 'shd-row-hint' }, capTag(c.privacy.cookies === 'block-third-party' ? caps.thirdPartyCookies : caps.allCookies), ' ',
                    c.privacy.cookies === 'block-third-party' ? caps.thirdPartyCookies.how : caps.allCookies.how), paused('this cookie policy'), err(st.cookieBrowser), err(st.cookies)]),
                row('bi-sliders', 'Cookies for one site', null, caps.siteCookies.level === 'unsupported' ? caps.siteCookies.how
                    : ['Allow, Session only or Block for one site under Site Management (sign-ins keep working where you allow them).', paused('every per-site cookie setting')])),
            panel('Forget me when I close a site', 'When the last tab of a chosen site closes, Shield asks the browser to delete that site\'s cookies and storage. Off unless you turn it on for a site.', capTag(caps.forget),
                row('bi-clock-history', 'What is deleted', null, [caps.forget.note, 'Never passwords, history, downloads, private windows or other sites. Navigating away does not count; closing the last tab does, and a tab of the same domain (for example www and shop of one site) keeps it waiting. If the browser closes with the site open, it is cleared at the next start, after restored tabs have reopened. Turning Forget me off cancels a waiting cleanup.', needs(caps.forget),
                    !c.enabled && h('div', { class: 'shd-row-hint text-warning-emphasis', text: 'Paused while Shield is off: nothing is recorded or cleared.' })]),
                h('div', { class: 'shd-form' }, forgetInput, btn('Add', async () => {
                    forgetErr.textContent = '';
                    try {
                        if (!(await ask(caps.forget))) throw new Error('The browser did not give permission to clear site data.');
                        await ShieldCore.setProfile(ShieldCore.parseSiteInput(forgetInput.value).host, { forget: true });
                        forgetInput.value = '';
                    } catch (e) { forgetErr.textContent = e.message; }
                }, 'btn-primary', 'bi-plus-lg'), forgetErr),
                table(['Site', 'Scope', ''], forgetSites.map(([host, s]) => [h('span', { class: 'shd-mono', text: host }), s.scope === 'host' ? 'This address only' : 'With subdomains',
                    btn('Turn off', () => ShieldCore.setProfile(host, { forget: null }), 'btn-outline-secondary', 'bi-x-lg')]), 'No sites are forgotten when closed.'),
                pending.length > 0 && table(['Waiting', 'Host names seen', 'State'], pending.map(e => [h('span', { class: 'shd-mono', text: e.site }), e.hosts.join(', '),
                    e.error ? h('div', null, h('span', { class: 'text-danger', text: `Failed ${e.attempts} time(s): ${e.error}` }), ' ',
                        btn('Retry now', () => chrome.runtime.sendMessage({ action: 'shieldForgetRetry' }).then(render), 'btn-outline-secondary', 'bi-arrow-repeat'))
                        : 'Cleared when its last tab closes']), ''),
                log.length > 0 && table(['When', 'Site', 'Result'], log.slice(0, 10).map(e => [when(e.at), e.site,
                    e.ok ? `The browser removed ${e.types.join(', ')} for ${(e.scope || []).join(', ')}${e.note ? `. ${e.note}` : ''}` : h('span', { class: 'text-danger', text: `Not cleared: ${e.error}` })]), '')),
            panel('Social media', 'Narrow exceptions so sign-ins and embedded posts keep working when a filter list would block them. Their trackers (for example the Facebook Pixel) stay blocked. Sites can differ under Site Management; the Website Blocklist and Focus Mode still win.', null,
                row('bi-facebook', 'Allow Facebook logins and embedded posts', sw('Allow Facebook logins and embedded posts', c.defaults.socialFacebook, (v) => ShieldCore.setDefaults({ socialFacebook: v })),
                    'Facebook\'s login SDK and dialog, and embedded post and video frames.'),
                row('bi-twitter', 'Allow X (formerly Twitter) embedded posts', sw('Allow X embedded posts', c.defaults.socialX, (v) => ShieldCore.setDefaults({ socialX: v })),
                    'X\'s widgets script, embed frames and the service that fills them.'),
                row('bi-linkedin', 'Allow LinkedIn embedded posts', sw('Allow LinkedIn embedded posts', c.defaults.socialLinkedin, (v) => ShieldCore.setDefaults({ socialLinkedin: v })),
                    'LinkedIn embed frames only.')),
        ];
    }

    // ---------- Inspector ----------
    const inspectQuery = new URLSearchParams(location.search);
    let inspectTab = Number(inspectQuery.get('tab')) || null, inspectFilter = inspectQuery.get('host') || '', groupHosts = false;
    // What the browser reported for a request: Chrome says an extension blocked it; Firefox only says it was aborted.
    const RESULT = { blocked: 'Blocked', stopped: 'Stopped' };
    async function inspector() {
        const tabs = await webTabs();
        inspectTab ||= tabs[0] && tabs[0].id;
        const res = inspectTab ? await chrome.runtime.sendMessage({ action: 'shieldInspect', tabId: inspectTab }) : { events: [] };
        const all = res.events || [], domains = res.domains || [];
        const byHost = Object.fromEntries(domains.map(d => [d.host, d]));
        const match = (host, url) => !inspectFilter || host.includes(inspectFilter) || (url || '').includes(inspectFilter);
        const events = all.filter(e => match(e.host, e.url));
        const kind = (k) => h('span', { class: 'shd-tag', text: ShieldCore.PURPOSES[k] || ShieldCore.PURPOSES.unknown });
        const service = (host) => byHost[host] && byHost[host].service;
        const who = (host) => { const s = service(host); return s ? [s.name, s.company].filter(Boolean).join(' · ') : 'Unknown service'; };
        // Two lines per cell keep every field without a 9-column table: list over result and attribution, type over
        // party and the page that made the request, address over who runs the host.
        const by = (e) => h('div', null, listName(e.listId) || 'No Shield list',
            h('div', { class: 'shd-row-hint', text: [ShieldCore.listLabel(e.category), RESULT[e.result], e.basis === 'unattributed' ? 'not traced to Shield' : (BASIS[e.basis] || e.basis).split(':')[0]].filter(Boolean).join(' · ') }));
        const show = (host) => h('button', { type: 'button', class: 'shd-link p-0 text-start', title: 'Show its requests', onclick: () => { inspectFilter = host; groupHosts = false; render(); } },
            service(host) ? service(host).name : host);
        const rows = groupHosts
            ? domains.filter(d => match(d.host)).map(d => [h('div', null, show(d.host), h('div', { class: 'shd-row-hint shd-cell-host', text: d.service ? d.host : ['Unknown service', d.firstParty && 'part of this site'].filter(Boolean).join(' · ') })),
                h('div', null, n(d.n), d.u > 0 && h('div', { class: 'shd-row-hint', text: `+${n(d.u)} not traced to Shield` })),
                h('div', null, listName(d.listId) || 'No Shield list', h('div', { class: 'shd-row-hint', text: [ShieldCore.listLabel(d.category), d.service && d.service.company].filter(Boolean).join(' · ') })), kind(d.kind)])
            : events.map(e => [h('span', { class: 'text-nowrap', text: new Date(e.at).toLocaleTimeString() }),
                h('div', null, h('div', { class: 'shd-cell-url', title: e.url, text: e.url }), h('div', { class: 'shd-row-hint shd-cell-host', text: `${e.host} · ${who(e.host)}` })),
                h('div', null, e.type, h('div', { class: 'shd-row-hint', text: [e.thirdParty ? 'Third party' : 'Same site', e.site && `from ${e.site}`].filter(Boolean).join(', ') })),
                by(e), kind(byHost[e.host] ? byHost[e.host].kind : 'unknown')]);
        const picker = await tabSelect(inspectTab, (v) => { inspectTab = Number(v); render(); });
        if (!picker) return [panel('No website open', 'Open a website in a tab, then come back here.', null)];
        const shown = domains.filter(d => d.n > 0), more = res.more ? '+' : '';
        const summary = [`${n(res.total || 0)} ${res.total === 1 ? 'request' : 'requests'} blocked since the page loaded, to ${n(shown.length)}${more} ${shown.length === 1 && !more ? 'domain' : 'domains'}`
            + ` (${n(shown.filter(d => d.service).length)} matched to a known service).`,
            res.other > 0 && `${n(res.other)} more blocked, not traced to Shield.`,
            all.length >= (res.cap || 200) && `Addresses are kept for the newest ${n(res.cap || 200)} requests; the counts include every request.`].filter(Boolean).join(' ');
        return [
            panel('Tab', summary, picker,
                h('div', { class: 'shd-form' },
                    h('input', { class: 'form-control form-control-sm', type: 'search', placeholder: 'Filter by address', 'aria-label': 'Filter by address', value: inspectFilter,
                        oninput: (e) => { inspectFilter = e.target.value.trim(); render(); } }),
                    h('label', { class: 'd-flex align-items-center gap-2 small fw-semibold mb-0', for: 'groupHosts' }, sw('Group by domain', groupHosts, (v) => { groupHosts = v; render(); }, { id: 'groupHosts' }), 'Group by domain')),
                table(groupHosts ? ['Domain', 'Requests', 'Blocked by', 'Purpose'] : ['Time', 'Address', 'Type', 'Blocked by', 'Purpose'], rows,
                    'Nothing blocked on this page since it loaded. The list starts over when the tab opens another page.')),
            panel('What "Attribution" means', 'Elements hidden on the page are not requests and are not listed here.', null,
                Object.values(BASIS).map(t => row('bi-info-circle', t)),
                row('bi-info-circle', 'Blocked: the browser reported that an extension blocked the request (Chrome-based browsers).'),
                row('bi-info-circle', 'Stopped: Firefox reported the request as aborted. Shield counts it only when one of its lists or rules accounts for it.'),
                row('bi-info-circle', 'Service and category: matched on this device against a database that ships with Marquis (AdGuard companies database). Hosts it does not know show "Unknown service" with the list that blocked them; nothing is guessed. A host of the page\'s own site ("part of this site") may still track you: such addresses can point to a tracker\'s servers (CNAME cloaking), which an address alone cannot show.')),
            !res.exact && panel('Exact attribution', 'Asks the browser which rule matched. It needs one more permission, which the browser describes as reading your browsing history; nothing leaves this device.',
                btn('Allow exact attribution', async () => { await chrome.permissions.request({ permissions: ['declarativeNetRequestFeedback'] }); render(); }, 'btn-outline-secondary', 'bi-key')),
        ];
    }

    // ---------- Repair ----------
    async function repair() {
        const tabs = await webTabs();
        inspectTab ||= tabs[0] && tabs[0].id;
        if (!inspectTab) return [panel('No website open', 'Open the website that does not work, then come back here.', null)];
        const picker = await tabSelect(inspectTab, (v) => { inspectTab = Number(v); render(); });
        const info = await chrome.runtime.sendMessage({ action: 'shieldRepairInfo', tabId: inspectTab });
        if (!info || !info.ok) return [panel('Tab', (info && info.error) || 'No information for this tab.', picker)];
        const entry = S.config.sites[info.site];
        const state = info.state.blockedByBlocklist ? 'blocked' : info.state.off || !S.config.enabled ? 'down' : 'on';
        const KIND = { allow: 'bi-check2-circle', pause: 'bi-pause-circle', cosmetic: 'bi-eye', scriptlets: 'bi-code-slash' };
        const label = (s) => s.kind === 'allow' ? `Allow ${s.hosts[0]}` : s.kind === 'pause' ? 'Pause Shield here'
            : s.kind === 'cosmetic' ? 'Stop hiding elements here' : 'Turn off anti-adblock fixes here';
        return [
            h('section', { class: 'card bg-body-tertiary border shd-panel' },
                h('div', { class: `shd-hero shd-tone-${state}` }, h('span', { class: 'shd-badge' }, icon('bi-tools')),
                    h('div', { class: 'shd-hero-text' }, h('div', { class: 'shd-title', text: info.site }),
                        h('div', { class: 'shd-state', text: state === 'blocked' ? 'On your Website Blocklist; Repair does not change that.'
                            : state === 'down' ? 'Shield is already off here, so Shield is not what breaks it.' : 'Try one change at a time, reload the page, and keep what fixes it.' })),
                    picker),
                entry && entry.temp && h('div', { class: 'shd-note' }, icon('bi-clock-history'), h('span', { text: `Repair changes on this site end ${when(entry.until)}.` }),
                    btn('Keep them', () => ShieldCore.keepRepair(info.site), 'btn-primary'), btn('Undo now', () => ShieldCore.undoRepair(info.site)))),
            panel('Try', 'Narrowest change first. Each lasts 30 minutes unless you keep it. Shield cannot tell for sure what broke a page.', null,
                info.suggestions.length ? info.suggestions.map((s, i) => row(KIND[s.kind] || 'bi-wrench', label(s),
                    btn('Try for 30 minutes', () => ShieldCore.repairSite(info.site, s.kind, { hosts: s.hosts, minutes: 30 }), i ? 'btn-outline-secondary' : 'btn-primary'), s.why))
                    : body(empty('Nothing to suggest for this page.'))),
            panel('What Shield blocked here', info.evidence.scriptletLists.length ? `Anti-adblock fixes here come from: ${info.evidence.scriptletLists.join(', ')}.` : null, null,
                table(['Host', 'Requests', 'Lists'], info.evidence.blocked.map(b => [h('span', { class: 'shd-mono', text: b.host + (b.firstParty ? ' (part of this site)' : '') }), n(b.count), b.lists.map(listName).join(', ')]),
                    'Nothing blocked on this page since it loaded. Reload the page and look again.')),
            panel('Hide an element yourself', 'Point at the element on the page, click it, then Save. Saved elements are listed under Advanced and can be removed. In a private window the picker works when the browser allows Marquis there; what you hide is saved as a normal filter and also applies in regular windows.',
                btn('Pick an element', async () => { const r = await chrome.runtime.sendMessage({ action: 'shieldPickerStart', tabId: inspectTab }); if (r && r.ok) chrome.tabs.update(inspectTab, { active: true }); }, 'btn-outline-secondary', 'bi-cursor')),
        ];
    }

    // ---------- Filter Lists ----------
    function lists() {
        const c = S.config;
        const on = new Set(S.status.enabledRulesets || []);
        const wanted = (l) => ShieldCore.listWanted(c, l);
        const setList = (id, v) => {
            const set = new Set(S.catalog.filter(wanted).map(l => l.id));
            if (v) set.add(id); else set.delete(id);
            return ShieldCore.update({ mode: 'custom', custom: { rulesets: [...set] } });
        };
        const groups = {};
        for (const l of S.catalog) if (l.category !== 'regional') (groups[l.category] ||= []).push(l);
        const unsupported = (l) => Object.entries({ ...l.unsupported.conversion,
            ...Object.fromEntries(Object.entries(l.unsupported.redirects || {}).map(([k, v]) => [`redirect to ${k} (not available)`, v])) });
        const listRow = (l) => row(null, l.name, sw(l.name, wanted(l), (v) => setList(l.id, v)), [l.description,
            h('div', { class: 'shd-row-hint' }, `${n(l.rules)} rules`, l.version ? ` · version ${l.version}` : '', ` · ${l.license}`,
                wanted(l) && !on.has(l.id) && c.enabled ? ' · not on in this browser (no room for more rules)' : ''),
            l.unsupported && unsupported(l).length > 0 && h('details', { class: 'shd-row-hint' }, h('summary', { text: 'Filters this browser cannot apply' }),
                unsupported(l).map(([k, v]) => h('div', { class: 'shd-mono', text: `${n(v)} × ${k}` })))]);
        const subRows = S.subs.map(s => [h('div', null, h('div', { text: s.title || s.url }), h('div', { class: 'shd-cell-url text-body-secondary', text: s.url })),
            s.error ? h('span', { class: 'text-danger', text: s.error }) : s.fetchedAt ? `Updated ${when(s.fetchedAt)}` : 'Downloading',
            btn('Remove', () => ShieldCore.removeSubscription(s.url), 'btn-outline-secondary', 'bi-x-lg')]);
        const subInput = h('input', { class: 'form-control form-control-sm', placeholder: 'https://example.com/list.txt', 'aria-label': 'Subscription address' });
        const subErr = h('div', { class: 'shd-form-error', role: 'alert' });
        return [
            h('div', { class: 'alert alert-secondary small py-2' }, icon('bi-info-circle'),
                c.mode === 'custom' ? ' Custom mode: your choice of lists.' : ` ${MODE[c.mode]} mode. Regional lists turn on and off without changing the mode; changing another list switches Shield to Custom, starting from the lists of ${MODE[c.mode]}.`,
                ' Built-in lists update with Marquis releases (browsers do not let extensions change these rules while running).'),
            regionalPanel(c, on, wanted),
            Object.entries(groups).map(([cat, ls]) => panel(CATEGORY[cat] || cat, `${ls.filter(wanted).length} of ${ls.length} on`, null, ls.map(listRow))),
            panel('Your subscriptions', 'Lists you add are downloaded from the address you give (https only), when added and once a day. Only filters are used; nothing downloaded is run.', null,
                h('div', { class: 'shd-form' }, subInput, btn('Add', async () => {
                    subErr.textContent = '';
                    try { await ShieldCore.addSubscription(subInput.value.trim()); subInput.value = ''; } catch (e) { subErr.textContent = e.message; }
                }, 'btn-primary', 'bi-plus-lg'), subErr),
                table(['List', 'Status', ''], subRows, 'No subscriptions.')),
        ];
    }

    // Regional and language lists: on or off one by one, in any mode, without switching to Custom. The browser's
    // languages only suggest lists; nothing turns on by itself.
    const REGION = { de: ['Germany, Austria, Switzerland', 'German'], it: ['Italy', 'Italian'], es: ['Spain and Latin America', 'Spanish'],
        nl: ['Netherlands, Belgium', 'Dutch'], zh: ['China, Taiwan, Hong Kong', 'Chinese'] };
    function regionalPanel(c, on, wanted) {
        const langs = (navigator.languages || [navigator.language]).map(l => String(l).slice(0, 2).toLowerCase());
        const ls = S.catalog.filter(l => l.category === 'regional');
        return panel('Regional and language filters', `${ls.filter(wanted).length} of ${ls.length} on. Ads that the main lists miss on sites in these languages. They add rules, so turn on only the languages you read.`, null,
            ls.map(l => {
                const [where, lang] = REGION[l.region] || ['', ''];
                const room = wanted(l) && !on.has(l.id) && c.enabled;
                return row('bi-translate', `${lang || l.name} · ${l.name}`, sw(l.name, wanted(l), (v) => ShieldCore.setRegional(l.id, v)), [
                    h('div', { class: 'shd-row-hint' }, `${where}. ${l.description}`, langs.includes(l.region) ? [' ', h('span', { class: 'shd-tag', text: 'Matches your browser language' })] : null),
                    h('div', { class: 'shd-row-hint' }, `${n(l.rules)} rules · version ${l.version || 'unknown'} · updated ${l.fetchedAt ? new Date(l.fetchedAt).toLocaleDateString() : 'unknown'} · ${l.license} · source ${new URL(l.source).hostname}`),
                    room && h('div', { class: 'shd-form-error', text: 'Not on in this browser: no room for more rules (Firefox allows 30,000).' })]);
            }));
    }

    // ---------- Video Protection ----------
    function video() {
        const c = S.config;
        const OUT = { 'network-blocked': 'Network blocked', 'sdk-replaced': 'SDK replaced', skipped: 'Skipped', 'overlay-removed': 'Overlay removed', hidden: 'Overlay removed',
            detected: 'Detected', 'not-removable': 'Not removable', unsuccessful: 'Unsuccessful (played)', compat: 'Compatibility warning' };
        // Capabilities as each adapter declares them (scripts/video/adapters), plus the generic engine for any other player.
        const adapters = (globalThis.MarquisVideo && MarquisVideo.adapters) || [];
        const DELIVERY = { csai: 'Client-side', ssai: 'Server-side (in the stream)', hybrid: 'Both', 'in-feed': 'Sponsored posts', unknown: 'Not known' };
        const matrix = [...adapters.map(a => [a.label || a.name, a.kind === 'platform' ? 'Site' : 'Player', DELIVERY[a.delivery] || '', a.capabilities.adState, a.capabilities.skip,
            a.capabilities.overlay, a.capabilities.sdk, a.capabilities.antiAdblock, a.limits]),
            ['Any other video player', 'Generic', 'Not known', 'Ad classes, a visible IMA layer, or an "Ad 0:15" label', 'A "Skip" / "Skip ad" button, only during a confirmed ad', 'None', 'IMA stand-in', 'None',
                'Leaves playback alone when no ad is confirmed.']];
        return [
            panel('Video ad protection', 'Works on every site with a video player. The filter lists keep blocking video ad servers either way.', null,
                row('bi-play-btn', 'Video ad protection', sw('Video ad protection', c.video.enabled, (v) => ShieldCore.update({ video: { ...c.video, enabled: v } })),
                    'Gives video players a stand-in for the Google IMA ad SDK (it reports "no ad") and runs the player guard.'),
                row('bi-skip-forward', 'Skip ads with the player\'s Skip button', sw('Skip ads with the player\'s Skip button', c.video.autoSkip, (v) => ShieldCore.update({ video: { ...c.video, autoSkip: v } }), { disabled: !c.video.enabled }),
                    'Only the player\'s own Skip control, only while the player shows an ad. Shield never seeks, speeds up, mutes or hides a video.'),
                row('bi-broadcast', 'Ads inside the stream', null,
                    'Many live and TV streams (and Twitch) put ads into the video itself. Shield cannot tell them apart from the video, so it reports them and leaves them. Turn the guard off for one site under Site Management.')),
            panel('What each player gets', 'One engine for every site: a site or player adapter where one exists, careful generic detection everywhere else. Network rules and hiding come from the filter lists on every site. These are the capabilities each adapter has; handling of real ads has not yet been confirmed on every site.', null,
                table(['Site or player', 'Type', 'Ad delivery', 'Ad detection', 'Skip', 'Overlays', 'Ad SDK', 'Anti-adblock', 'Limits'], matrix, '')),
            panel('Recent video activity', 'This browser session.', null,
                table(['Time', 'Site', 'Player', 'What', 'Result'], S.video.map(v => [new Date(v.at).toLocaleTimeString(), v.host, v.player, v.kind, h('span', { class: 'shd-tag', text: OUT[v.outcome] || v.outcome })]),
                    'No video ads seen yet.')),
        ];
    }

    // ---------- Advanced ----------
    let reportFilter = 'problems';
    async function advanced() {
        const area = h('textarea', { class: 'form-control shd-mono', rows: '10', 'aria-label': 'Your filters', spellcheck: 'false' });
        area.value = S.custom;
        const saved = h('span', { class: 'small text-body-secondary', role: 'status' });
        const picked = S.custom.split('\n').filter(l => /^[a-z0-9.-]+##/.test(l.trim()));
        const report = S.report.filter(r => reportFilter === 'all' || !['network', 'cosmetic'].includes(r.status) || r.reason);
        const file = h('input', { type: 'file', accept: '.txt,text/plain', class: 'd-none', 'aria-label': 'Filter file', onchange: async (e) => {
            const f = e.target.files[0]; if (!f || f.size > 1000000) return;
            area.value = (area.value ? area.value + '\n' : '') + await f.text(); } });
        const limits = MarquisDnr.limits();
        const caps = ShieldPrivacy.caps();
        const privateOk = await chrome.extension.isAllowedIncognitoAccess();
        const { shieldContact = '' } = await chrome.storage.local.get('shieldContact');
        const contact = h('input', { class: 'form-control form-control-sm', type: 'text', maxlength: '200', value: shieldContact, placeholder: 'name@example.com or another way to reach you', 'aria-label': 'Contact for reports' });
        const contactSaved = h('span', { class: 'small text-body-secondary', role: 'status' });
        const FEATURES = [['js', 'Page JavaScript'], ['siteCookies', 'Cookies per site'], ['thirdPartyCookies', 'Block third-party cookies'], ['allCookies', 'Block all cookies'],
            ['sessionCookies', 'Session-only cookies'], ['fingerprinting', 'Fingerprinting protection'], ['forget', 'Forget me (site data)'], ['badge', 'Toolbar count'], ['attribution', 'Exact attribution']];
        // Broken-site report: built here for the user to read, copy and send themselves. Shield never sends it.
        const reportOut = h('textarea', { class: 'form-control shd-mono mt-2 d-none', rows: '10', readonly: true, 'aria-label': 'Report text' });
        const withContact = h('input', { class: 'form-check-input', type: 'checkbox', id: 'reportContact', disabled: !shieldContact });
        const reportTab = await tabSelect(inspectTab, (v) => { inspectTab = Number(v); });
        const buildReport = async () => {
            const tabs = await webTabs();
            const tabId = inspectTab || (tabs[0] && tabs[0].id);
            const info = tabId ? await chrome.runtime.sendMessage({ action: 'shieldRepairInfo', tabId }) : null;
            const site = info && info.ok ? info.site : '(no website tab)';
            const own = info && info.ok ? ShieldCore.siteMatches(S.config, info.site).map(e => `${e.host}: ${JSON.stringify(Object.fromEntries(Object.entries(e).filter(([k]) => k !== 'host')))}`) : [];
            reportOut.value = ['Marquis Shield broken-site report', `Site: ${site}`, `Marquis ${chrome.runtime.getManifest().version}, ${caps.browser}`,
                `Mode: ${MODE[S.config.mode]}; lists on: ${(S.status.enabledRulesets || []).map(listName).join(', ')}`,
                `Site settings: ${own.length ? own.join('; ') : 'none'}`,
                `Blocked on this page (hosts): ${info && info.ok ? info.evidence.blocked.map(b => `${b.host} x${b.count}`).join(', ') || 'none' : 'unknown'}`,
                withContact.checked && shieldContact ? `Contact: ${shieldContact}` : null, 'What is broken: '].filter(Boolean).join(String.fromCharCode(10));
            reportOut.classList.remove('d-none');
        };
        return [
            panel('What this browser supports', `${caps.browser}. Settings a browser cannot enforce are shown as not supported instead of being imitated.`, null,
                table(['Feature', 'Level', 'How', 'Permission'], FEATURES.map(([k, label]) => [label, h('span', { class: 'shd-tag', text: LEVEL[caps[k].level] }), [caps[k].how, ' ', caps[k].note].join(''),
                    caps[k].permission ? `Optional: ${caps[k].permission}` : 'None']), ''),
                row('bi-incognito', 'Private windows', null, privateOk
                    ? 'Marquis may run in private windows: the popup and the element picker work there. Blocks there are not added to statistics.'
                    : caps.firefox ? 'Not allowed. To allow it: about:addons > Marquis > Run in Private Windows > Allow. Marquis cannot turn this on itself.'
                        : "Not allowed. To allow it: the browser's Extensions page > Marquis > Details > Allow in Incognito. Marquis cannot turn this on itself.")),
            panel('Contact for broken-site reports', 'Saved only in this browser. Never sent by Shield; you can add it to a report you send yourself.', null,
                h('div', { class: 'shd-form' }, contact,
                    btn('Save', async () => { await chrome.storage.local.set({ shieldContact: contact.value.trim().slice(0, 200) }); contactSaved.textContent = 'Saved.'; }, 'btn-primary', 'bi-check2'),
                    btn('Delete', async () => { await chrome.storage.local.remove('shieldContact'); contact.value = ''; contactSaved.textContent = 'Deleted.'; }, 'btn-outline-secondary', 'bi-trash'), contactSaved)),
            panel('Report a broken site', 'Shield does not send reports. This writes the report text so you can read exactly what it says, copy it and send it yourself. Host names only, never full addresses.', null,
                body(h('div', { class: 'd-flex flex-wrap gap-2 align-items-center' }, reportTab,
                    h('div', { class: 'form-check mb-0' }, withContact, h('label', { class: 'form-check-label small', for: 'reportContact', text: shieldContact ? 'Include my contact' : 'Include my contact (none saved)' })),
                    btn('Write report', buildReport, 'btn-primary', 'bi-bug'),
                    btn('Copy', () => navigator.clipboard.writeText(reportOut.value), 'btn-outline-secondary', 'bi-clipboard')), reportOut)),
            panel('Your filters', 'One filter per line, in the usual list syntax (||ads.example^, example.com##.banner). Each line is checked when saved.', null,
                body(area, h('div', { class: 'd-flex flex-wrap gap-2 mt-2 align-items-center' },
                    btn('Save', async () => { await ShieldCore.setCustomRules(area.value); saved.textContent = 'Saved.'; }, 'btn-primary', 'bi-check2'),
                    btn('Import from file', () => file.click(), 'btn-outline-secondary', 'bi-upload'), file,
                    btn('Export', () => { const a = h('a', { href: URL.createObjectURL(new Blob([area.value], { type: 'text/plain' })), download: 'marquis-shield-filters.txt' }); a.click(); URL.revokeObjectURL(a.href); }, 'btn-outline-secondary', 'bi-download'),
                    saved))),
            panel('Check results', 'How each line of your filters and subscriptions was understood.',
                ctl(sel([['problems', 'Problems and warnings'], ['all', 'All lines']], reportFilter, (v) => { reportFilter = v; render(); }, 'Show')),
                table(['Source', 'Line', 'Filter', 'Status', 'Note'], report.map(r => [r.source === 'custom' ? 'Your filters' : r.source, String(r.line), h('span', { class: 'shd-mono', text: r.text }), r.status, r.reason || '']),
                    'No problems found.')),
            panel('Elements you hid with the picker', null, null,
                table(['Rule', ''], picked.map(l => [h('span', { class: 'shd-mono', text: l }),
                    btn('Delete', () => ShieldCore.setCustomRules(S.custom.split('\n').filter(x => x !== l).join('\n')), 'btn-outline-secondary', 'bi-trash')]), 'None yet.')),
            panel('Browser limits', 'What this browser lets extensions use.', null,
                table(['Limit', 'This browser'], [['Static rules guaranteed', n(limits.staticGuaranteed)], ['Rulesets on at once', n(limits.enabledRulesets)],
                    ['Dynamic rules (all Marquis)', n(limits.dynamic)], ['Of those, for Shield', n(limits.shieldDynamic)], ['Exact attribution API', limits.matchedRules || limits.testMatchOutcome ? 'Available' : 'Not available']], '')),
            panel('Reset filter lists', 'Back to Standard with the default lists. Your Allowlist, Blocklist, site settings, filters and statistics stay.',
                twoStep('Reset lists and mode', () => ShieldCore.update({ mode: 'standard', custom: { rulesets: [] } }), 'btn-outline-danger', 'bi-arrow-counterclockwise')),
        ];
    }

    const AREAS = [
        ['overview', 'Overview', 'bi-shield-check', overview, 'Blocks ads, trackers and malicious sites in this browser.'],
        ['statistics', 'Statistics', 'bi-bar-chart', statistics, 'What Shield blocked on this device. Hostnames only; nothing leaves this device.'],
        ['sites', 'Site Management', 'bi-globe2', sites, 'Turn Shield off for a site, stop a site from opening, or change protection for one site.'],
        ['privacy', 'Privacy', 'bi-incognito', privacy, 'Scripts, fingerprinting, cookies, site data and social media: what this browser can enforce, and how.'],
        ['inspector', 'Inspector', 'bi-list-ul', inspector, 'Every request Shield blocked in a tab since its page loaded.'],
        ['repair', 'Repair', 'bi-tools', repair, 'When a site breaks, see what Shield did there and undo the narrowest part, for this site only.'],
        ['lists', 'Filter Lists', 'bi-funnel', lists, 'The lists Shield uses, grouped by what they block.'],
        ['video', 'Video Protection', 'bi-play-btn', video, 'Stops video ads before they load and skips them with the player\'s own Skip button.'],
        ['advanced', 'Advanced', 'bi-sliders', advanced, 'Your own filters, elements you hid, browser limits and reset.'],
    ];
    const current = () => (AREAS.find(a => a[0] === location.hash.slice(1)) || AREAS[0]);
    const go = (id) => { location.hash = id; };

    async function render() {
        try {
            await load();
            const [id, title, , fn, desc] = current();
            const c = S.config;
            $('globalSwitch').checked = c.enabled;
            $('shieldBrand').className = `shd-brand shd-tone-${c.enabled ? 'on' : 'off'}`;
            $('brandIcon').className = `bi ${c.enabled ? 'bi-shield-fill-check' : 'bi-shield-fill-x'}`;
            $('headerState').textContent = c.enabled ? `On · ${MODE[c.mode]}` : 'Off';
            $('shieldNav').replaceChildren(...AREAS.map(([aid, label, iconName]) => h('a', { class: aid === id ? 'active' : null, href: `#${aid}`,
                'aria-current': aid === id ? 'page' : null }, icon(iconName), label)));
            const content = await fn();
            $('shieldMain').replaceChildren(h('div', { class: 'shd-main-inner' },
                h('header', { class: 'shd-head' }, h('h1', { text: title }), h('p', { text: desc })), ...[content].flat()));
            if (window.MarquisFloat) MarquisFloat.enhanceAll(document);
        } catch (err) {
            $('shieldMain').replaceChildren(h('div', { class: 'alert alert-danger m-3', text: `Could not show this page: ${err.message}` }));
        }
    }

    $('globalSwitch').addEventListener('change', (e) => ShieldCore.update({ enabled: e.target.checked }));
    addEventListener('hashchange', () => { render(); $('shieldMain').focus(); });
    // Re-render on changes from the worker or other pages, but never while the user is typing here.
    let pending = 0;
    chrome.storage.onChanged.addListener(() => {
        clearTimeout(pending);
        pending = setTimeout(() => {
            const a = document.activeElement;
            if (a && $('shieldMain').contains(a) && /^(INPUT|TEXTAREA)$/.test(a.tagName) && a.type !== 'checkbox' && a.type !== 'radio') return;
            render();
        }, 300);
    });
    render();
})();
