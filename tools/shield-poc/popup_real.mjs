// The Shield section in the real toolbar popup (not Marquis.html in a tab): opens the popup with action.openPopup()
// while a test news page is the active tab, then checks what the popup shows and does.
// node popup_real.mjs chrome|brave|firefox [outDir]     (after `node tools/build.js`)
// HEADFUL=1 runs a visible Chromium, where popups resize to their content as they do for users (headless keeps the
// size of the first section shown). Firefox: the harness sets extensions.openPopupWithoutUserGesture.enabled; the
// driver cannot attach to the popup, so checks run on its window from an extension page (extension.getViews), and
// there are no screenshots.
import fs from 'node:fs';
import path from 'node:path';
import { start, sleep } from './harness.mjs';

const which = process.argv[2] || 'chrome';
const out = path.resolve(process.argv[3] || 'shots');
fs.mkdirSync(out, { recursive: true });
const ff = which === 'firefox';
// gpt.js twice: two requests to one host must count as two requests and one domain
const ADS = ['securepubads.g.doubleclick.net/tag/js/gpt.js', 'securepubads.g.doubleclick.net/tag/js/gpt.js?v=2', 'www.google-analytics.com/analytics.js', 'sb.scorecardresearch.com/beacon.js', 'ib.adnxs.com/ttj'];
const t = await start(which, (u, req, res) => {
    if (u.pathname !== '/news.html') return false;
    res.setHeader('content-type', 'text/html');
    res.end(`<!doctype html><title>Daily News</title><h1>Daily News</h1>${ADS.map(a => `<script src="https://${a.replace('/', ':8766/')}"></script>`).join('')}`);
});
const { call, check } = t;
const config = () => call(async () => (await chrome.storage.local.get('shieldConfig')).shieldConfig);
let popup = null; // Chromium: the popup page
// Runs fn(popupWindow) inside the popup (Chromium) or on the popup window from an extension page (Firefox).
const ev = (fn) => ff ? call(`(${fn})(browser.extension.getViews({ type: 'popup' })[0])`) : popup.evaluate(`(${fn})(window)`);
const openPopup = async () => {
    if (ff) { await call(() => browser.action.openPopup()); await sleep(2500); return; }
    const swTarget = await t.browser.waitForTarget(x => x.type() === 'service_worker' && x.url().startsWith(t.base));
    const worker = await swTarget.worker();
    const opened = t.browser.waitForTarget(x => x.url().startsWith(`${t.base}/Marquis.html`), { timeout: 8000 });
    await worker.evaluate(() => chrome.action.openPopup());
    popup = await (await opened).asPage();
    await sleep(1500);
};
const shot = (name) => !ff && popup.screenshot({ path: path.join(out, `${name}_${which}.png`) });
try {
    const site = await t.browser.newPage();
    await site.goto('https://news.test:8766/news.html').catch(() => {});
    await sleep(2500);
    await site.bringToFront();
    await openPopup();
    const size = await ev((w) => ({ window: [w.innerWidth, w.innerHeight], body: Math.round(w.document.body.getBoundingClientRect().width),
        popup: w.document.body.classList.contains('popup-mode') }));
    // 600 px, or the whole width the browser gives when that is less (Edge fits a popup inside a narrow window)
    check('Real popup opens with the popup body: 600 px, or all the width it is given', size && size.popup && size.body === Math.min(600, size.window[0]), size);
    // Shield and My Downloads open from the header, beside Notifications, and no tool list shows them.
    const head = await ev((w) => {
        const d = w.document, bell = d.getElementById('notifContainer'), next = [bell.nextElementSibling, bell.nextElementSibling.nextElementSibling];
        const box = (b) => { const r = b.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height), Math.round(r.top)]; };
        d.getElementById('navModal').dispatchEvent(new w.Event('show.bs.modal')); // fills the tools window
        return { next: next.map(b => [b.dataset.openTool, b.title]), boxes: [bell, ...next].map(box), tools: d.getElementById('navModalList').textContent,
            home: [...d.querySelectorAll('#homeDashboard [data-value]')].map(x => x.dataset.value), picker: [...d.querySelectorAll('#menuSelector option:not([hidden])')].map(o => o.value) };
    });
    check('Header: Marquis Shield and My Downloads beside Notifications, same height and line', JSON.stringify(head.next) === '[["shieldSection","Marquis Shield"],["downloadsSection","My Downloads"]]'
        && head.boxes.every(b => b[1] === head.boxes[0][1] && b[2] === head.boxes[0][2]), head);
    check('No tool list shows them', !/Marquis Shield|My Downloads/.test(head.tools) && /Kanban Board/.test(head.tools) && ![...head.home, ...head.picker].some(v => /^(shield|downloads)Section$/.test(v)));
    await ev((w) => w.document.querySelector('[data-open-tool="downloadsSection"]').click());
    await sleep(1500);
    check('Header: My Downloads opens its section', await ev((w) => !!w.document.querySelector('#downloadsSection:not(.d-none) #downloadsPopup .shd-links')));

    // Power Settings are plain settings: no window of their own, and they still drive the worker.
    const power = () => call(async () => chrome.storage.local.get(['kaCurrentMode', 'kaTimer']));
    const ka = await ev((w) => ({ inline: !!w.document.querySelector('#settingsModal #keepAwakeContainer #kaToggleTimerBtn'), modal: !!w.document.getElementById('keepAwakeModal'),
        off: w.document.getElementById('kaModeDisplay').disabled, why: !w.document.getElementById('kaPowerUnsupported').classList.contains('d-none') }));
    await ev((w) => w.document.getElementById('kaModeDisplay').click());
    await sleep(600);
    const awake = await power();
    check(ff ? 'Power Settings: inside Settings; Firefox says why the computer cannot be kept awake' : 'Power Settings: inside Settings, Screen On reaches the worker',
        ka.inline && !ka.modal && (ff ? ka.off && ka.why : !ka.off && !ka.why && awake.kaCurrentMode === 'display'), { ka, awake });
    await ev((w) => w.document.getElementById('kaToggleTimerBtn').click());
    await sleep(800);
    const timer = { stored: (await power()).kaTimer, shown: await ev((w) => [w.document.getElementById('kaToggleTimerBtn').textContent.trim(), w.document.getElementById('kaTimerStatus').textContent]) };
    await ev((w) => w.document.getElementById('kaToggleTimerBtn').click());
    await sleep(800);
    check('Power Settings: the countdown starts, shows and stops', timer.stored && timer.stored.endTime > Date.now() && timer.shown[0] === 'Stop' && /^00:59:|^01:00:/.test(timer.shown[1]) && !(await power()).kaTimer, timer);
    // The worker resets the state (as when the timer ends): the open Settings follow.
    await call(() => chrome.storage.local.set({ kaCurrentMode: 'default' }));
    await sleep(400);
    check('Power Settings follow a change made by the worker', await ev((w) => w.document.getElementById('kaModeDefault').checked));

    await ev((w) => w.document.querySelector('[data-open-tool="shieldSection"]').click());
    await sleep(2000);
    const shown = await ev((w) => {
        const r = w.document.getElementById('shieldPopup');
        return { host: r.querySelector('.shd-title')?.textContent, state: r.querySelector('.shd-state')?.textContent,
            count: Number(r.querySelector('.shd-count-value')?.textContent.replace(/\D/g, '')), siteSwitch: !!r.querySelector('#shieldSite'),
            width: w.innerWidth, overflowX: w.document.documentElement.scrollWidth > w.innerWidth, undefinedText: /undefined|null/.test(r.textContent),
            // Which elements reach past the window, if any (a failure in another browser names them)
            wide: w.document.documentElement.scrollWidth > w.innerWidth ? { scrollWidth: w.document.documentElement.scrollWidth, innerWidth: w.innerWidth,
                clientWidth: w.document.documentElement.clientWidth, past: [...w.document.querySelectorAll('body *')].filter(e => e.getClientRects().length && e.getBoundingClientRect().right > w.innerWidth + 0.5)
                    .slice(0, 6).map(e => `${e.tagName.toLowerCase()}${e.id ? '#' + e.id : ''}.${[...e.classList].slice(0, 3).join('.')} right=${Math.round(e.getBoundingClientRect().right)}`) } : null };
    });
    check('Popup shows the active tab, its state and what was blocked on it', shown.host === 'news.test' && /up for this site/.test(shown.state) && shown.count >= 1 && shown.siteSwitch, shown);
    check('No horizontal overflow and no stray text', !shown.overflowX && !shown.undefinedText, shown);
    // Chrome gives a popup the width it asks for: narrowing to the width given (for Edge) must not leave it narrower
    if (which === 'chrome') check('Popup keeps its full 600px width when the browser gives it', shown.width === 600, shown.width);
    const blocked = () => ev((w) => {
        const r = w.document.getElementById('shieldPopup');
        return { count: Number(r.querySelector('.shd-count-value')?.textContent.replace(/\D/g, '')),
            tiles: [...r.querySelectorAll('.shd-split li')].map(li => li.textContent.trim()),
            rows: [...r.querySelectorAll('.shd-domain')].map(b => ({ name: b.querySelector('.shd-domain-name').textContent, host: b.querySelector('.shd-domain-host').textContent,
                kind: b.closest('.shd-cat').querySelector('.shd-cat-name').textContent, n: Number(b.querySelector('.shd-domain-n').textContent.replace(/\D/g, '')) })),
            cats: [...r.querySelectorAll('.shd-cat')].map(c => ({ name: c.querySelector('.shd-cat-name').textContent, meta: c.querySelector('.shd-cat-meta').textContent, open: c.open,
                rows: c.querySelectorAll('.shd-domain').length, n: [...c.querySelectorAll('.shd-domain-n')].reduce((a, x) => a + Number(x.textContent.replace(/\D/g, '')), 0) })),
            link: [...r.querySelectorAll('.shd-link')].some(b => /Inspector/.test(b.textContent)) };
    });
    const list = await blocked();
    const dom = (l, host) => l.rows.find(x => x.host === host) || {};
    check('Popup: requests and domains counted apart (two requests to one host = one domain)', dom(list, 'securepubads.g.doubleclick.net').n === 2
        && list.count === list.rows.reduce((a, x) => a + x.n, 0) && list.count > list.rows.length && list.tiles[0] === `${list.rows.length}domains`, list);
    check('Popup: domains named by service, filed under their category, most requests first', dom(list, 'securepubads.g.doubleclick.net').name === 'Google Marketing'
        && dom(list, 'securepubads.g.doubleclick.net').kind === 'Advertising' && dom(list, 'www.google-analytics.com').name === 'Google Analytics'
        && dom(list, 'www.google-analytics.com').kind === 'Analytics'
        // most requests first in each section (hosts with as many requests may come in either order: Firefox sometimes
        // asks a page script twice, which ties ib.adnxs.com with doubleclick)
        && list.rows.every((x, i, a) => i === 0 || a[i - 1].kind !== x.kind || a[i - 1].n >= x.n) && list.rows[0].n === Math.max(...list.rows.map(x => x.n)), list);
    const plural = (v, one) => `${v} ${v === 1 ? one : one + 's'}`;
    check('Popup: one closed section per category, its header counting its domains and requests, most requests first, no Inspector link', list.cats.length > 1
        && new Set(list.cats.map(c => c.name)).size === list.cats.length && list.cats.every(c => !c.open && c.meta === `${plural(c.rows, 'domain')} · ${plural(c.n, 'request')}`)
        && list.cats.every((c, i) => i === 0 || list.cats[i - 1].n >= c.n) && list.cats.reduce((a, c) => a + c.n, 0) === list.count && !list.link, list.cats);
    await ev((w) => [...w.document.querySelectorAll('#shieldPopup .shd-cat')].find(c => c.querySelector('.shd-cat-name').textContent === 'Analytics').querySelector('summary').click());
    await site.evaluate(() => { const s = document.createElement('script'); s.src = 'https://www.google-analytics.com:8766/analytics.js?live=1'; document.head.appendChild(s); });
    await sleep(3000);
    const live = await blocked();
    check('Popup: a section the user opened stays open while new blocks arrive; the others stay closed', live.cats.every(c => c.open === (c.name === 'Analytics'))
        && live.cats.find(c => c.name === 'Analytics').n === list.cats.find(c => c.name === 'Analytics').n + 1, live.cats);
    check('Popup: a new blocked request updates the request count and its domain while open', live.count === list.count + 1
        && dom(live, 'www.google-analytics.com').n === dom(list, 'www.google-analytics.com').n + 1 && live.rows.length === list.rows.length, { list, live });
    await shot('popup_real');
    const layout = await ev((w) => {
        const r = w.document.getElementById('shieldPopup'), adv = r.querySelector('details.shd-group');
        return { buttons: [...r.querySelectorAll('button')].map(b => b.textContent.trim()), hint: /Site not working/.test(r.textContent), title: adv.querySelector('summary').textContent.trim(), open: adv.open,
            inside: ['#shieldOn', '#shieldMode'].every(s => adv.querySelector(s)), label: /Shield on all sites/.test(adv.textContent), links: [...adv.querySelectorAll('.shd-link')].map(b => b.textContent.trim()) };
    });
    check('Shield popup: no Repair site, Hide an element or Block site, no Repair message', !layout.hint && !layout.buttons.some(b => /Repair site|Hide an element|Block site/.test(b)), layout);
    check('Advanced Options (closed) hold Shield on all sites, its mode and the four pages', layout.title === 'Advanced Options' && !layout.open && layout.inside && layout.label
        && layout.links.join() === 'Statistics,Sites,Filter lists,Open Marquis Shield', layout);
    const set = async (fn) => { await ev(fn); await sleep(1000); return config(); };
    const mode = await set((w) => { const s = w.document.getElementById('shieldMode'); s.value = 'aggressive'; s.dispatchEvent(new w.Event('change', { bubbles: true })); });
    const allOff = await set((w) => w.document.getElementById('shieldOn').click());
    const offState = await ev((w) => w.document.querySelector('#shieldPopup .shd-state').textContent);
    const allOn = await set((w) => w.document.getElementById('shieldOn').click());
    check('Mode and switch there are global: no setting for the open site', mode.mode === 'aggressive' && allOff.enabled === false && /off on every site/.test(offState) && allOn.enabled === true && !(allOn.sites || {})['news.test'],
        { mode: mode.mode, off: allOff.enabled, offState, on: allOn.enabled, sites: allOn.sites });
    await set((w) => { const s = w.document.getElementById('shieldMode'); s.value = 'standard'; s.dispatchEvent(new w.Event('change', { bubbles: true })); });

    await ev((w) => w.document.getElementById('shieldSite').click());
    await sleep(1000);
    const off = await config();
    check('Site switch puts the active site on the Allowlist', off.sites['news.test'] && off.sites['news.test'].off === true, off.sites);
    const down = await ev((w) => w.document.querySelector('#shieldPopup .shd-state')?.textContent);
    check('Popup shows the site as down at once', /down for this site/.test(down || ''), down);
    await ev((w) => w.document.getElementById('shieldSite').click());
    await sleep(1000);
    check('Switch on again removes it from the Allowlist', !((await config()).sites['news.test'] || {}).off);

    // Opening the popup straight on the Shield section (session marquisOpenSection, as script.js reads it); the options rows.
    await ev((w) => w.close()).catch(() => {});
    await sleep(500);
    await site.bringToFront();
    await call(() => chrome.storage.session.set({ marquisOpenSection: 'shieldSection' }));
    await openPopup();
    await sleep(1500);
    const again = await ev((w) => !!w.document.querySelector('#shieldPopup .shd-hero'));
    check('Popup opened on the Shield section shows it', again);
    if (again) {
        await ev((w) => { w.document.querySelector('#shieldPopup details.shd-group').open = true; });
        await sleep(300);
        const plain = await ev((w) => { const r = w.document.getElementById('shieldPopup'); return { rows: r.querySelectorAll('.shd-row').length, hints: r.querySelectorAll('.shd-row-hint').length, text: r.textContent }; });
        check('Settings are names and controls only; the state and the blocked count stay', plain.rows === 8 && plain.hints === 0 && !/Default for all sites|Set for |blocked today/.test(plain.text)
            && /up for this site/.test(plain.text) && /blocked on this page/.test(plain.text), plain);
        await ev((w) => w.document.getElementById('shdCosmetic').click());
        await sleep(1000);
        const prof = (await config()).sites['news.test'];
        check('Options row writes this site\'s setting', prof && prof.cosmetic === false, prof);
        await shot('popup_real_options');
    }
    const opened = [];
    for (const name of ['Statistics', 'Sites', 'Filter lists', 'Open Marquis Shield']) {
        await ev((w) => w.close()).catch(() => {});
        await sleep(500);
        await site.bringToFront();
        await call(() => chrome.storage.session.set({ marquisOpenSection: 'shieldSection' }));
        await openPopup();
        await sleep(1000);
        const before = await call(async () => (await chrome.tabs.query({})).map(x => x.id));
        await (ff ? call(`[...browser.extension.getViews({ type: 'popup' })[0].document.querySelectorAll('.shd-link')].find(b => b.textContent.trim() === '${name}').click()`)
            : popup.evaluate((n) => [...document.querySelectorAll('.shd-link')].find(b => b.textContent.trim() === n).click(), name).catch(() => {}));
        await sleep(1500);
        const tab = await call(async (ids) => (await chrome.tabs.query({})).find(x => !ids.includes(x.id)), before);
        opened.push(tab && tab.url.split('/').pop());
        if (tab) await call((id) => chrome.tabs.remove(id), tab.id);
    }
    {
        await ev((w) => w.close()).catch(() => {});
        await sleep(500);
        await site.bringToFront();
        await call(() => chrome.storage.session.set({ marquisOpenSection: 'shieldSection' }));
        await openPopup();
        await sleep(1000);
        const before = await call(async () => (await chrome.tabs.query({})).map(x => x.id));
        // The first domain of the first section; its row's tooltip starts with its host
        const clicked = await ev((w) => { w.document.querySelector('.shd-cat > summary').click(); return new Promise(r => setTimeout(r, 300))
            .then(() => { const b = w.document.querySelector('.shd-cat[open] .shd-domain'); b.click(); return b.title.split('\n')[0]; }); }).catch(() => null);
        await sleep(1500);
        const tab = await call(async (ids) => (await chrome.tabs.query({})).find(x => !ids.includes(x.id)), before);
        check('A domain opens the Inspector on this tab, filtered to that host', !!tab && !!clicked && /\.(test|com|net)$/.test(clicked)
            && new RegExp(`shield\\.html\\?tab=\\d+&host=${clicked.replace(/\./g, '\\.')}#inspector$`).test(tab.url), { url: tab && tab.url, clicked });
        if (tab) await call((id) => chrome.tabs.remove(id), tab.id);
    }
    check('The four actions open their pages', opened.join() === 'shield.html#statistics,shield.html#sites,shield.html#lists,shield.html#overview', opened);
} catch (e) {
    check('harness', false, String(e && e.stack || e));
}
await t.finish('popup_real');
