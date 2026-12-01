// Stage 7 check on the real Marquis build: Shield Repair and the element picker.
// node e2e_stage7.mjs chrome|brave|firefox   (after `node tools/build.js`)
import { start, sleep } from './harness.mjs';

const which = process.argv[2] || 'chrome';
const S = (host, p = '/') => `https://${host}:8766${p}`;
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>p</title></head><body>
<div id="x8f3k2l9q" class="promo-box css-1x9fh3a" style="height:40px;width:300px;background:#fc0">promo</div>
<div class="ADBox" id="generic">generic</div>
<button id="btn" onclick="window.__clicks = (window.__clicks || 0) + 1">button</button>
<script>for (const [k, u] of [['gpt', '${S('securepubads.g.doubleclick.net', '/tag/js/gpt.js')}'], ['ga', '${S('www.google-analytics.com', '/analytics.js')}']]) {
  const s = document.createElement('script'); s.src = u; s.onload = () => { window['__' + k] = 'load'; }; s.onerror = () => { window['__' + k] = 'error'; }; document.head.appendChild(s); }</script>
</body></html>`;

const t = await start(which, (u, req, res) => {
    if (u.pathname !== '/page.html') return false;
    res.setHeader('content-type', 'text/html');
    res.end(PAGE);
});
const { call, check } = t;
// Shield's own page API (scripts/shield.js), loaded into the extension page the harness drives.
await call(async () => { if (!window.ShieldCore) await new Promise(r => { const s = document.createElement('script'); s.src = '/scripts/shield.js'; s.onload = r; document.head.appendChild(s); }); });
const core = (fn, ...args) => call(async ([fn, args]) => ShieldCore[fn](...args), [fn, args]);
const local = (key) => call(async (key) => (await chrome.storage.local.get(key))[key], key);
const state = (p) => p.evaluate(() => ({ gpt: window.__gpt, ga: window.__ga, generic: getComputedStyle(document.getElementById('generic')).display === 'none',
    promo: getComputedStyle(document.getElementById('x8f3k2l9q')).display === 'none', picker: !!document.querySelector('marquis-shield-picker'), clicks: window.__clicks || 0 }));
async function open(host) {
    const p = await t.browser.newPage();
    await p.goto(S(host, '/page.html'), { waitUntil: 'load' }).catch(() => {});
    await sleep(2000);
    const tabId = await call(async (host) => (await chrome.tabs.query({})).find(x => x.url && new URL(x.url).hostname === host)?.id, host);
    return { p, tabId };
}
const reload = async (p) => { await p.reload({ waitUntil: 'load' }).catch(() => {}); await sleep(2000); };

try {
    const { p, tabId } = await open('news.test');
    let s = await state(p);
    check('Baseline: ad blocked, generic hidden', s.gpt === 'error' && s.generic, s);
    const info = await call(async (tabId) => chrome.runtime.sendMessage({ action: 'shieldRepairInfo', tabId }), tabId);
    const blocked = (info.evidence && info.evidence.blocked) || [];
    check('Repair: evidence lists what did not load and from which list', info.ok && info.site === 'news.test'
        && blocked.some(b => b.host === 'securepubads.g.doubleclick.net' && b.lists.length), blocked);
    check('Repair: narrow suggestions first, pausing Shield last', info.suggestions[0].kind === 'allow'
        && info.suggestions.some(x => x.kind === 'cosmetic') && info.suggestions[info.suggestions.length - 1].kind === 'pause', info.suggestions.map(x => x.kind));

    await core('repairSite', 'news.test', 'allow', { hosts: ['securepubads.g.doubleclick.net'], minutes: 10 });
    await sleep(1500);
    await reload(p);
    s = await state(p);
    check('Repair "allow this host": it loads on this site, the rest stays blocked', s.gpt === 'load' && s.ga === 'error' && s.generic, s);
    const other = await open('other.test');
    s = await state(other.p);
    check('Repair "allow this host": still blocked on other sites', s.gpt === 'error', s);
    await other.p.close();
    await core('keepRepair', 'news.test');
    let entry = (await local('shieldConfig')).sites['news.test'];
    check('Repair: keep saves it as a narrow exception (no end time)', entry.allow && entry.allow.includes('securepubads.g.doubleclick.net') && !entry.until && !entry.tempAllow, entry);

    await core('repairSite', 'news.test', 'cosmetic', { minutes: 10 });
    await sleep(1500);
    await reload(p);
    s = await state(p);
    check('Repair "turn off hiding for a while": hiding off on this site', !s.generic, s);
    await core('undoRepair', 'news.test');
    await sleep(1500);
    await reload(p);
    s = await state(p);
    entry = (await local('shieldConfig')).sites['news.test'];
    check('Repair: undo restores hiding and keeps the saved exception', s.generic && s.gpt === 'load' && entry.allow && entry.cosmetic === undefined, { s, entry });

    // ---- Element picker ----
    const started = await call(async (tabId) => chrome.runtime.sendMessage({ action: 'shieldPickerStart', tabId }), tabId);
    await sleep(800);
    check('Picker: injected on request', started.ok && (await state(p)).picker, started);
    const [x, y] = await p.evaluate(() => { const r = document.getElementById('x8f3k2l9q').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
    await p.mouse.move(x, y);
    await p.mouse.click(x, y);
    await sleep(300);
    check('Picker: the click picks the element instead of reaching the page', (await state(p)).clicks === 0);
    await p.keyboard.press('Enter');
    await sleep(2500);
    const rules = (await local('shieldCustomRules')) || '';
    check('Picker: saved a stable selector (no random id, no generated class)', rules.includes('news.test##div.promo-box') && !rules.includes('x8f3k2l9q') && !rules.includes('css-1x9'), rules);
    s = await state(p);
    check('Picker: gone after saving', !s.picker, s);
    await p.click('#btn').catch(() => {});
    check('Picker: page clicks work again after it closes', (await state(p)).clicks === 1);
    await reload(p);
    s = await state(p);
    check('Picker: saved rule hides the element on reload', s.promo, s);
    const forged = await call(async () => chrome.runtime.sendMessage({ action: 'shieldPickerSave', selector: '.anything' }));
    check('Picker: saving refused from a page that is not a website', forged.ok === false, forged);
    await p.close();
} catch (e) {
    check('harness', false, String(e && e.stack || e));
}
await t.finish('stage7');
