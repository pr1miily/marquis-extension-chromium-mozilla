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
const ADS = ['securepubads.g.doubleclick.net/tag/js/gpt.js', 'www.google-analytics.com/analytics.js', 'sb.scorecardresearch.com/beacon.js', 'ib.adnxs.com/ttj'];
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
    check('Real popup opens with the 600 px popup body', size && size.popup && size.body === 600, size);
    await ev((w) => { const s = w.document.getElementById('menuSelector'); s.value = 'shieldSection'; s.dispatchEvent(new w.Event('change', { bubbles: true })); });
    await sleep(2000);
    const shown = await ev((w) => {
        const r = w.document.getElementById('shieldPopup');
        return { host: r.querySelector('.shd-title')?.textContent, state: r.querySelector('.shd-state')?.textContent,
            count: Number(r.querySelector('.shd-count-value')?.textContent.replace(/\D/g, '')), siteSwitch: !!r.querySelector('#shieldSite'),
            overflowX: w.document.documentElement.scrollWidth > w.innerWidth, undefinedText: /undefined|null/.test(r.textContent) };
    });
    check('Popup shows the active tab, its state and what was blocked on it', shown.host === 'news.test' && /up for this site/.test(shown.state) && shown.count >= 1 && shown.siteSwitch, shown);
    check('No horizontal overflow and no stray text', !shown.overflowX && !shown.undefinedText, shown);
    await shot('popup_real');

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
        await ev((w) => w.document.getElementById('shdCosmetic').click());
        await sleep(1000);
        const prof = (await config()).sites['news.test'];
        check('Options row writes this site\'s setting', prof && prof.cosmetic === false, prof);
        await shot('popup_real_options');
    }
} catch (e) {
    check('harness', false, String(e && e.stack || e));
}
await t.finish('popup_real');
