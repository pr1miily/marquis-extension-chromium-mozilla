// Stage 8 check: shield.html renders all eight areas without errors, its controls write the right storage, and
// the popup section renders in Marquis.html. node e2e_stage8.mjs chrome|brave|firefox   (after `node tools/build.js`)
import { start, sleep } from './harness.mjs';

const which = process.argv[2] || 'chrome';
const t = await start(which);
const { call, check } = t;
const errors = [];
// Pages that are not web-accessible: open an extension page first, then navigate from there (same origin).
const openExt = async (path) => { const p = await t.open(`${t.base}/blocked.html`); await p.evaluate((u) => { location.href = u; }, path); await sleep(2000); return p; };
try {
    const site = await t.browser.newPage();
    await site.goto('https://news.test:8766/page.html').catch(() => {});
    const page = await openExt('/shield.html#overview');
    page.on('pageerror', e => errors.push(String(e.message || e)));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    const areas = ['overview', 'statistics', 'sites', 'inspector', 'repair', 'lists', 'video', 'advanced'];
    const shown = {};
    for (const a of areas) {
        await page.evaluate((a) => { location.hash = a; }, a);
        await sleep(1200);
        shown[a] = await page.evaluate(() => ({ cards: document.querySelectorAll('#shieldMain .card').length,
            failed: !!document.querySelector('#shieldMain .alert-danger'), active: document.querySelector('#shieldNav .active')?.textContent }));
    }
    check('All eight areas render with content and no error', areas.every(a => shown[a].cards > 0 && !shown[a].failed), shown);
    await page.evaluate(() => { location.hash = 'overview'; });
    await sleep(800);
    await page.evaluate(() => document.getElementById('mode_aggressive').click());
    await sleep(800);
    check('Overview: mode radio writes the setting', (await call(async () => (await chrome.storage.local.get('shieldConfig')).shieldConfig.mode)) === 'aggressive');
    await page.evaluate(() => { location.hash = 'sites'; });
    await sleep(1000);
    await page.evaluate(() => { const i = document.querySelector('#shieldMain input[placeholder^="example.com or"]'); i.value = 'https://Shop.Example.com/x'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); });
    await sleep(1200);
    const cfg = await call(async () => (await chrome.storage.local.get('shieldConfig')).shieldConfig);
    check('Site Management: Allowlist form adds the parsed host', cfg.sites['shop.example.com'] && cfg.sites['shop.example.com'].off === true, cfg.sites);
    check('Site Management: the new entry is listed', await page.evaluate(() => document.getElementById('shieldMain').textContent.includes('shop.example.com')));
    await page.evaluate(() => document.getElementById('globalSwitch').click());
    await sleep(800);
    check('Header switch turns Shield off', (await call(async () => (await chrome.storage.local.get('shieldConfig')).shieldConfig.enabled)) === false);
    check('No script errors on the page', errors.length === 0, errors);

    // Popup section inside Marquis.html (opened as a page; the popup itself is the same document).
    const popup = await openExt('/Marquis.html');
    await popup.evaluate(() => { const s = document.getElementById('menuSelector'); s.value = 'shieldSection'; s.dispatchEvent(new Event('change', { bubbles: true })); });
    await sleep(2000);
    const pop = await popup.evaluate(() => { const r = document.getElementById('shieldPopup'); return r ? { switch: !!r.querySelector('#shieldOn'), text: r.textContent } : null; });
    check('Popup: Shield section opens from the menu and shows its controls', pop && pop.switch && /Open Marquis Shield/.test(pop.text), pop);
} catch (e) {
    check('harness', false, String(e && e.stack || e));
}
await t.finish('stage8');
