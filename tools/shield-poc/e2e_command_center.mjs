// Main navigation + Command Center dock, both built from scripts/tool_registry.js.
//   node tools/build.js && node tools/shield-poc/e2e_command_center.mjs [chrome|brave|firefox]
// Popup: picker = registry, every tool opens its section without errors, search finds by description,
//        the tools window lists the same tools, header tools open, the dock switch asks for a license when there is none.
// Dock:  turned on (as a licensed user would), it lists the registry's default tools in order, a button opens its
//        widget, and switching it off and on leaves exactly one dock (no double start).
//        Chromium only for the dock's buttons (its shadow root is closed; read through CDP); Firefox checks the dock exists.
import { start, sleep } from './harness.mjs';

const which = process.argv[2] || 'chrome';
const t = await start(which, (u, req, res) => {
    if (u.pathname === '/article.html') { res.setHeader('content-type', 'text/html'); res.end('<!doctype html><title>Article</title><body><h1>Article</h1><p>Some text to read.</p></body>'); return; }
    return false;
});
const { check } = t;
const registry = await t.call(async () => {
    const s = document.createElement('script');
    s.src = '/scripts/tool_registry.js';
    await new Promise(r => { s.onload = r; document.head.append(s); });
    return { ids: MarquisTools.list.map(x => x.id), visible: MarquisTools.list.filter(x => !x.hidden).map(x => x.id), dock: MarquisTools.dockDefaults() };
});

// ---------- Popup ----------
// Firefox only lets an extension page open Marquis.html (not web-accessible): hop through blocked.html.
const popup = await t.open(`${t.base}/blocked.html`);
await popup.evaluate(() => { location.href = '/Marquis.html'; });
const errors = [];
popup.on('pageerror', e => errors.push(String(e)));
popup.on('console', m => { if (m.type() === 'error' && !/Failed to load resource|net::ERR|NS_ERROR/.test(m.text())) errors.push(m.text()); });
// The picker and Home are filled once script.js has run: wait for them (a fixed 1.5 s pause was too short on a busy CI runner)
await popup.waitForFunction(() => document.getElementById('menuSelector')?.options.length > 0 && document.querySelector('#homeSection [data-value]'), { timeout: 15000 }).catch(() => {});

const picker = await popup.evaluate(() => {
    const sel = document.getElementById('menuSelector');
    return { values: [...sel.options].map(o => o.value), value: sel.value, groups: [...sel.querySelectorAll('optgroup')].map(g => g.label) };
});
check('picker lists the registry, Home selected', JSON.stringify(picker.values) === JSON.stringify(registry.ids) && picker.value === 'homeSection', picker);
check('picker keeps its categories', picker.groups.join('|') === 'Productivity|Web & Media Tools', picker.groups);

const homeTiles = await popup.evaluate(() => document.querySelectorAll('#homeSection [data-value]').length);
check('Home shows tool tiles', homeTiles > 0, homeTiles);

const search = await popup.evaluate(async () => {
    const box = document.getElementById('homeSearch');
    box.value = 'palettes';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(r => setTimeout(r, 200));
    const hits = [...document.querySelectorAll('#homeResults [data-value]')].map(b => b.dataset.value);
    box.value = '';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    return hits;
});
check('Home search matches descriptions ("palettes" finds the colour picker)', search.includes('designSection'), search);

// Every tool opens its section.
const opened = [];
for (const id of registry.ids) {
    const res = await popup.evaluate(async (id) => {
        const sel = document.getElementById('menuSelector');
        sel.value = id;
        sel.dispatchEvent(new Event('change'));
        const sectionId = id === 'worldTime' ? 'worldTimeSection' : id;
        for (let i = 0; i < 40; i++) {
            const el = document.getElementById(sectionId);
            if (el && !el.classList.contains('d-none') && el.childElementCount) return { ok: true, n: document.querySelectorAll(`[id="${sectionId}"]`).length };
            await new Promise(r => setTimeout(r, 100));
        }
        return { ok: false };
    }, id);
    if (res.ok && res.n === 1) opened.push(id); else check(`opens ${id}`, false, res);
}
await sleep(800);
check(`every tool opens its section once (${opened.length}/${registry.ids.length})`, opened.length === registry.ids.length);
check('no script errors while opening every tool', errors.length === 0, errors.slice(0, 5));

const nav = await popup.evaluate(async () => {
    const el = document.getElementById('navModal');
    bootstrap.Modal.getOrCreateInstance(el).show();
    await new Promise(r => setTimeout(r, 500));
    const all = [...document.querySelectorAll('#navModalList [data-value]')].map(b => b.dataset.value);
    const s = document.getElementById('navModalSearch');
    s.value = 'tabs';
    s.dispatchEvent(new Event('input'));
    const hits = [...document.querySelectorAll('#navModalList [data-value]')].map(b => b.dataset.value);
    bootstrap.Modal.getOrCreateInstance(el).hide();
    await new Promise(r => setTimeout(r, 400));
    return { all, hits };
});
check('tools window lists every visible tool', registry.visible.every(id => nav.all.includes(id)), { missing: registry.visible.filter(id => !nav.all.includes(id)) });
check('tools window search ("tabs" finds Workspace Manager)', nav.hits.includes('workspaceSection'), nav.hits);

const header = await popup.evaluate(async () => {
    const out = {};
    for (const b of document.querySelectorAll('[data-open-tool]')) {
        b.click();
        await new Promise(r => setTimeout(r, 300));
        out[b.dataset.openTool] = document.getElementById('menuSelector').value === b.dataset.openTool;
    }
    return out;
});
check('header buttons open Shield and My Downloads', header.shieldSection && header.downloadsSection, header);

const gate = await popup.evaluate(async () => {
    await chrome.storage.sync.remove(['marquis_license', 'license_status']);
    document.getElementById('commandCenterToggle').click();
    await new Promise(r => setTimeout(r, 800));
    const { dockEnabled } = await chrome.storage.local.get('dockEnabled');
    return { modal: document.getElementById('licenseModal').classList.contains('show'), dockEnabled: !!dockEnabled };
});
check('Command Center switch without a license asks for one and stays off', gate.modal && !gate.dockEnabled, gate);
await popup.close();
await sleep(500);

// ---------- Dock ----------
const cdpButtons = async (page) => {
    if (which === 'firefox') return null;
    const cdp = await page.createCDPSession();
    const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
    const found = [];
    let launcher = null;
    const walk = (n) => {
        const a = n.attributes || [];
        const attr = (k) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : null; };
        // The dock's own settings button ("Dock Position") is not a tool.
        if (n.localName === 'button' && (attr('class') || '').split(' ').includes('dock-item-btn') && attr('data-action') !== 'settings') found.push({ id: attr('data-action'), title: attr('title'), nodeId: n.backendNodeId });
        if (attr('id') === 'launcher') launcher = n.backendNodeId;
        for (const c of [...(n.children || []), ...(n.shadowRoots || [])]) walk(c);
    };
    walk(root);
    return { cdp, found, launcher };
};
const roots = (page) => page.evaluate(() => document.querySelectorAll('#marquis-floating-root').length);
const shown = (page) => page.evaluate(() => { const r = document.getElementById('marquis-floating-root'); return !!r && getComputedStyle(r).display !== 'none'; });

await t.call(() => chrome.storage.local.set({ dockEnabled: true, dockToolsConfig: null, activeMarquisWidget: null }));
const page = await t.browser.newPage();
await page.goto('http://news.test:8765/article.html', { waitUntil: 'load' });
let n = 0;
for (let i = 0; i < 30 && !(n = await roots(page)); i++) await sleep(200);
check('dock appears on a page when switched on', n === 1, n);
await sleep(1200);

const expected = registry.dock.filter(d => d.enabled).map(d => `${d.id}:${d.title}`);
let dock = await cdpButtons(page);
if (dock) {
    check('dock buttons = registry defaults, in order', JSON.stringify(dock.found.map(b => `${b.id}:${b.title}`)) === JSON.stringify(expected), dock.found.map(b => `${b.id}:${b.title}`));
    const first = dock.found[0];
    const clickNode = async (backendNodeId) => {
        const { model } = await dock.cdp.send('DOM.getBoxModel', { backendNodeId }).catch(() => ({}));
        if (!model) return;
        const [x1, y1, , , x3, y3] = model.content;
        await page.mouse.click((x1 + x3) / 2, (y1 + y3) / 2);
        await sleep(600);
    };
    await clickNode(dock.launcher); // the floating dock opens its buttons from the launcher
    await clickNode(first.nodeId);
    const { activeMarquisWidget } = await t.call(() => chrome.storage.local.get('activeMarquisWidget'));
    check(`a dock button opens its widget (${first?.id})`, activeMarquisWidget === first?.id, activeMarquisWidget);
}

await t.call(() => chrome.storage.local.set({ dockEnabled: false }));
let visible = true;
for (let i = 0; i < 20 && (visible = await shown(page)); i++) await sleep(200);
check('switching the dock off hides it', !visible);
await t.call(() => chrome.storage.local.set({ dockEnabled: true }));
for (let i = 0; i < 30 && !(visible = await shown(page)); i++) await sleep(200);
await sleep(1200);
check('switching it back on shows exactly one dock', visible && (await roots(page)) === 1, await roots(page));
dock = await cdpButtons(page);
if (dock) check('after the toggle the dock lists the same tools once', JSON.stringify(dock.found.map(b => `${b.id}:${b.title}`)) === JSON.stringify(expected), dock.found.map(b => b.id));
await page.close();

await t.finish('command_center');
