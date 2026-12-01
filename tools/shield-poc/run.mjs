// Shield PoC harness: local server for every hostname (browser DNS forced to 127.0.0.1) + real browser with the
// PoC extension installed. node run.mjs chrome|edge|brave|firefox
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const which = process.argv[2] || 'chrome';
const EXES = {
    chrome: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    edge: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    brave: 'C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe',
    firefox: 'C:/Program Files/Mozilla Firefox/firefox.exe',
};
const P = 'http://';
const port = ':8765';
// [name, url, expected verdict under Standard]
const RES = [
    ['gpt', P + 'securepubads.g.doubleclick.net' + port + '/tag/js/gpt.js', 'block'],
    ['adsbygoogle', P + 'pagead2.googlesyndication.com' + port + '/pagead/js/adsbygoogle.js', 'block'],
    ['ga', P + 'www.google-analytics.com' + port + '/analytics.js', 'block'],
    ['fbevents', P + 'connect.facebook.net' + port + '/en_US/fbevents.js', 'block'],
    ['criteo', P + 'static.criteo.net' + port + '/js/ld/publishertag.js', 'block'],
    ['taboola', P + 'cdn.taboola.com' + port + '/libtrc/x/loader.js', 'block'],
    ['ima3', P + 'imasdk.googleapis.com' + port + '/js/sdkloader/ima3.js', 'block'],
    ['coinhive', P + 'coinhive.com' + port + '/lib/coinhive.min.js', 'block'],
    ['ctl-jsdelivr', P + 'cdn.jsdelivr.net' + port + '/npm/bootstrap.js', 'allow'],
    ['ctl-firstparty', P + 'news.test' + port + '/app.js', 'allow'],
    ['ctl-cdnjs', P + 'cdnjs.cloudflare.com' + port + '/ajax/libs/jquery/3.7.1/jquery.min.js', 'allow'],
    ['ctl-unpkg', P + 'unpkg.com' + port + '/react@18/umd/react.production.min.js', 'allow'],
];
const ADS_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>ads</title>
<script>window.__inline = { dynamic: window.canRunAds === true, static: window.canRunAdsStatic === true };</script></head><body>
<div class="ad-banner-300x250" id="c-generic" style="height:40px">generic ad slot</div>
<div id="div-gpt-ad-123456" style="height:40px">gpt slot</div>
<div class="news-test-sponsored" id="c-specific" style="height:40px">site-specific</div>
<div class="advantage-card" id="ctl-advantage" style="height:40px">control: class contains "ad"</div>
<div class="header" id="ctl-header" style="height:40px">control header</div>
<script>
const RES = ${JSON.stringify(RES)};
const out = { inline: window.__inline, resources: {} };
let pending = RES.length;
for (const [name, url, expect] of RES) {
  const s = document.createElement('script'); s.src = url;
  s.onload = () => { out.resources[name] = { expect, got: 'allow' }; fin(); };
  s.onerror = () => { out.resources[name] = { expect, got: 'block' }; fin(); };
  document.head.appendChild(s);
}
function fin() { if (--pending) return; setTimeout(() => {
  out.hidden = {}; for (const id of ['c-generic', 'div-gpt-ad-123456', 'c-specific', 'ctl-advantage', 'ctl-header'])
    out.hidden[id] = getComputedStyle(document.getElementById(id)).display === 'none';
  out.canRunAdsAtEnd = window.canRunAds === true;
  fetch('/report?kind=page', { method: 'POST', body: JSON.stringify(out) });
}, 800); }
</script></body></html>`;

const reports = {};
const hits = [];
const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://' + req.headers.host);
    if (u.pathname === '/report') {
        let body = '';
        req.on('data', c => body += c);
        req.on('end', () => { reports[u.searchParams.get('kind')] = JSON.parse(body); res.end('ok'); });
        return;
    }
    hits.push(req.headers.host + u.pathname);
    if (u.pathname === '/ads.html') { res.setHeader('content-type', 'text/html'); return res.end(ADS_HTML); }
    if (u.pathname.endsWith('.html')) { res.setHeader('content-type', 'text/html'); return res.end('<!doctype html><title>page</title>ok'); }
    res.setHeader('content-type', 'application/javascript');
    res.end('/* ok */');
}).listen(8765);

const EXT = path.resolve('ext');
const profile = path.resolve('profiles', which);
fs.rmSync(profile, { recursive: true, force: true });
const browser = which === 'firefox'
    ? await puppeteer.launch({ browser: 'firefox', executablePath: EXES.firefox, headless: true, userDataDir: profile,
        extraPrefsFirefox: { 'network.dns.forceResolve': '127.0.0.1', 'dom.security.https_first': false,
            'dom.security.https_only_mode': false, 'network.dns.disablePrefetch': true } })
    : await puppeteer.launch({ executablePath: EXES[which], headless: true, pipe: true, enableExtensions: true, userDataDir: profile,
        args: ['--host-resolver-rules=MAP * 127.0.0.1, EXCLUDE localhost', '--no-first-run', '--no-default-browser-check'] });
const version = await browser.version();
try {
    await browser.installExtension(EXT);
    const until = Date.now() + 90000;
    while (!(reports.bg && reports.page) && Date.now() < until) await new Promise(r => setTimeout(r, 250));
} catch (e) { reports.harnessError = String(e && e.message || e); }
await browser.close();
server.close();
const result = { browser: which, version, ...reports, serverHits: hits };
fs.writeFileSync(`result_${which}.json`, JSON.stringify(result, null, 1));
const page = reports.page || {};
const res = page.resources || {};
// Verdict from the network layer, not script onerror: only an extension block counts as "block".
const BLOCK_ERR = /BLOCKED_BY_CLIENT|NS_ERROR_ABORT|blocked/i;
for (const [name, url] of RES) {
    const e = (reports.bg?.webRequestErrors || []).find(x => x.url.replace(/^https/, 'http') === url);
    if (res[name]) res[name].got = !e ? (res[name].got === 'allow' ? 'allow' : 'error-unseen') : BLOCK_ERR.test(e.error) ? 'block' : 'inconclusive (' + e.error + ')';
}
const wrong = Object.entries(res).filter(([, v]) => v.expect !== v.got).map(([k, v]) => `${k}: expected ${v.expect}, got ${v.got}`);
console.log(JSON.stringify({ browser: which, version,
    resources: `${Object.values(res).filter(v => v.expect === v.got).length}/${RES.length} as expected`, wrong,
    hidden: page.hidden, scriptletBeforeInline: page.inline, scriptletAtEnd: page.canRunAdsAtEnd, registeredMainWorld: reports.bg?.registeredMainWorld,
    constants: reports.bg?.constants, api: reports.bg?.api, available: [reports.bg?.availableBefore, reports.bg?.availableAfter],
    enableRulesetsMs: reports.bg?.enableRulesetsMs, enabled: reports.bg?.enabled, priorityAccepted: reports.bg?.priorityAccepted,
    over30k: reports.bg?.over30k, focusAlone: reports.bg?.focusAlone, focusP1_vs_shieldAllowP2: reports.bg?.focusP1_vs_shieldAllowP2,
    focusHighBand_vs_shieldAllowMax: reports.bg?.focusHighBand_vs_shieldAllowMax,
    matchedRules: reports.bg?.matchedRules && (reports.bg.matchedRules.count ?? reports.bg.matchedRules),
    debugMatches: reports.bg?.debugMatches, webRequestErrors: [...new Set((reports.bg?.webRequestErrors || []).map(e => e.error))],
    webRequestErrorCount: (reports.bg?.webRequestErrors || []).length,
    engineDeserializeMs: reports.bg?.engineDeserializeMs, cosmetics: reports.bg?.cosmetics, errors: reports.bg?.errors,
    fatal: reports.bg?.fatal, harnessError: reports.harnessError }, null, 1));
