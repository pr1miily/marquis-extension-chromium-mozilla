// Live-site Shield identification on real sites, on the real network, with the built extension (Standard mode,
// default settings, no extra permissions: attribution is "likely", as for a user who has not allowed exact attribution).
// Per site: page still usable, requests blocked (= the toolbar badge), domains, how many were matched to a known service,
// the purposes found, unknown hosts, and any service whose purpose contradicts its data (CDN/monitoring/security shown as
// advertising). A robot check or sign-in wall is recorded as such, never bypassed.
//   node tools/build.js && node tools/shield-poc/live_shield.mjs chrome|brave|firefox   (ONLY=News,Search)
// Writes live_shield_<browser>.json next to this file.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXES = { chrome: 'C:/Program Files/Google/Chrome/Application/chrome.exe', brave: 'C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe',
    firefox: 'C:/Program Files/Mozilla Firefox/firefox.exe' };
const FF_UUID = '6f1d0c52-3a59-4e0b-9a51-2f0c5e7d9b11';
const which = process.argv[2] || 'chrome', ff = which === 'firefox';
const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
// One or two sites per architecture category; public pages only (no sign-in).
const SITES = [
    ['Search', 'https://duckduckgo.com/?q=weather+forecast'], ['Search', 'https://www.bing.com/search?q=weather+forecast'],
    ['Social', 'https://www.pinterest.com/ideas/'], ['Social', 'https://www.reddit.com/r/aww/'],
    ['E-commerce', 'https://www.ebay.com/'], ['E-commerce', 'https://www.walmart.com/'],
    ['News', 'https://www.theguardian.com/international'], ['News', 'https://edition.cnn.com/'],
    ['Video', 'https://www.dailymotion.com/'], ['Video', 'https://vimeo.com/watch'],
    ['SaaS', 'https://www.notion.com/'], ['SaaS', 'https://slack.com/'],
    ['Developer', 'https://developer.mozilla.org/en-US/'], ['Developer', 'https://stackoverflow.com/questions'],
    ['Education', 'https://www.khanacademy.org/'], ['Education', 'https://en.wikipedia.org/wiki/Cat'],
    ['Government', 'https://www.gov.uk/'], ['Financial', 'https://www.bankofamerica.com/'],
    ['Independent', 'https://www.allrecipes.com/'], ['Independent', 'https://www.weather.com/'],
];
const RESTRICTED = /unusual traffic|verify (you are|that you are) (a )?human|are you a robot|captcha|access denied|cf-chl|challenge-platform|press & hold/i;

const profile = path.join(HERE, 'profiles', `live-shield-${which}`);
fs.rmSync(profile, { recursive: true, force: true });
const browser = ff
    ? await puppeteer.launch({ browser: 'firefox', executablePath: EXES.firefox, headless: !process.env.HEADFUL, userDataDir: profile, env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' },
        extraPrefsFirefox: { 'extensions.webextensions.uuids': JSON.stringify({ '@marquis-of-meowan': FF_UUID }) } })
    : await puppeteer.launch({ executablePath: EXES[which], headless: !process.env.HEADFUL, pipe: true, enableExtensions: true, userDataDir: profile,
        args: ['--no-first-run', '--no-default-browser-check', '--window-size=1280,900'] });
const id = await browser.installExtension(path.resolve(HERE, '../../dist', ff ? 'firefox' : 'chrome'));
const base = ff ? `moz-extension://${FF_UUID}` : `chrome-extension://${id}`;
await sleep(5000); // Shield turns its lists on after install
const ext = await browser.newPage();
if (ff) { await ext.goto('https://example.com/').catch(() => {}); await ext.evaluate((u) => { location.href = u; }, `${base}/blocked.html`); await sleep(1500); }
else await ext.goto(`${base}/blocked.html`);
const call = (fn, arg) => ext.evaluate(fn, arg);
// the toolbar count is off by default; turn it on so the badge can be compared with the blocked count
await call(async () => { const api = globalThis.browser || chrome; const { shieldConfig: c = {} } = await api.storage.local.get('shieldConfig');
    await api.storage.local.set({ shieldConfig: { ...c, badge: true } }); });
await sleep(1000);
const ua = (await browser.userAgent()).replace('HeadlessChrome', 'Chrome');
const results = [];

for (const [category, url] of SITES.filter(([c]) => !only || only.includes(c))) {
    const r = { category, url, browser: which };
    let page;
    try {
        page = await browser.newPage(); // Firefox can lose a new tab's context: count the site as an error, go on
        if (!ff) await page.setUserAgent(ua);
        await page.setViewport({ width: 1280, height: 900 }).catch(() => {});
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(e => { r.loadError = String(e.message || e).slice(0, 120); });
        await sleep(12000);
        const view = await page.evaluate(() => ({ title: document.title, text: (document.body && document.body.innerText || '').length,
            snippet: (document.body && document.body.innerText || '').slice(0, 400) })).catch(() => ({ title: '', text: 0, snippet: '' }));
        r.title = view.title.slice(0, 80);
        r.usable = view.text > 300;
        r.restricted = RESTRICTED.test(view.snippet + ' ' + view.title);
        const tabUrl = await page.evaluate(() => location.href).catch(() => url);
        const res = await call(async (u) => {
            const api = globalThis.browser || chrome;
            const tabs = await api.tabs.query({});
            const tab = tabs.find(t => t.url === u) || tabs.find(t => t.url && t.url.startsWith(new URL(u).origin));
            if (!tab) return null;
            await new Promise(r => setTimeout(r, 1500)); // let the worker flush its 1 s queue
            const inspect = await api.runtime.sendMessage({ action: 'shieldInspect', tabId: tab.id });
            const badge = await api.action.getBadgeText({ tabId: tab.id }).catch(() => null);
            return { inspect, badge };
        }, tabUrl);
        const d = (res && res.inspect && res.inspect.domains || []).filter(x => x.n > 0);
        r.total = res && res.inspect ? res.inspect.total : null;
        r.badge = res ? res.badge : null;
        r.badgeMatches = res ? (r.total ? res.badge === (r.total > 999 ? '999+' : String(r.total)) : !res.badge) : null;
        r.domains = d.length;
        r.identified = d.filter(x => x.service).length;
        r.unknown = d.filter(x => !x.service).length;
        r.unknownAllLabelledUnknown = d.filter(x => !x.service).every(x => x.kind === 'unknown');
        r.purposes = d.reduce((m, x) => (m[x.kind] = (m[x.kind] || 0) + 1, m), {});
        r.lists = d.reduce((m, x) => (m[x.category || 'none'] = (m[x.category || 'none'] || 0) + 1, m), {});
        // A known service whose data says CDN / hosting / monitoring / security must never show as advertising.
        r.mislabelled = d.filter(x => x.service && ['cdn', 'hosting', 'telemetry', 'diagnostics', 'security'].includes(x.service.category) && x.kind === 'advertising').map(x => x.host);
        r.sampleUnknown = d.filter(x => !x.service).slice(0, 5).map(x => `${x.host} (${x.category || '-'})`);
        r.sampleKnown = d.filter(x => x.service).slice(0, 5).map(x => `${x.host} = ${x.service.name} [${x.kind}]`);
    } catch (e) { r.error = String(e.message || e).slice(0, 160); }
    if (page) await page.close().catch(() => {});
    results.push(r);
    console.log(`${category.padEnd(11)} ${new URL(url).host.padEnd(28)} usable=${r.usable} restricted=${r.restricted} blocked=${r.total} badgeOK=${r.badgeMatches} domains=${r.domains} identified=${r.identified} unknown=${r.unknown} unknownOK=${r.unknownAllLabelledUnknown} mislabelled=${(r.mislabelled || []).length} ${JSON.stringify(r.purposes || {})}`);
}
await browser.close();
fs.writeFileSync(path.join(HERE, `live_shield_${which}.json`), JSON.stringify(results, null, 1));
const bad = results.filter(r => r.mislabelled && r.mislabelled.length || r.unknownAllLabelledUnknown === false || r.badgeMatches === false);
console.log(`${which}: ${results.length} sites, ${results.filter(r => r.usable).length} usable, ${results.filter(r => r.restricted).length} robot checks, `
    + `${results.reduce((s, r) => s + (r.domains || 0), 0)} blocked domains (${results.reduce((s, r) => s + (r.identified || 0), 0)} identified), problems on ${bad.length} sites`);
