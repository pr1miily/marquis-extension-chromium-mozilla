// Shared real-browser harness for the Shield end-to-end checks (e2e_stage*.mjs).
// Every hostname resolves to this machine: http on 8765, https on 8766 (throwaway self-signed certificate,
// accepted by the test browser only), so ad and tracker hosts can be tested without the network and without
// HSTS upgrades getting in the way. Installs dist/<target> (run `node tools/build.js` first).
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// Browser programs: MARQUIS_<NAME>_PATH (e.g. MARQUIS_CHROME_PATH) wins, else the usual install path on this system.
const DEFAULT_EXES = process.platform === 'win32' ? {
    chrome: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    brave: 'C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe',
    edge: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    firefox: 'C:/Program Files/Mozilla Firefox/firefox.exe',
} : process.platform === 'darwin' ? {
    chrome: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    brave: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    edge: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    firefox: '/Applications/Firefox.app/Contents/MacOS/firefox',
} : { chrome: '/usr/bin/google-chrome', brave: '/usr/bin/brave-browser', edge: '/usr/bin/microsoft-edge', firefox: '/usr/bin/firefox' };
export const browserPath = (which) => process.env[`MARQUIS_${String(which).toUpperCase()}_PATH`] || DEFAULT_EXES[which];
const EXES = new Proxy({}, { get: (_, which) => browserPath(which) });
const FF_UUID = '6f1d0c52-3a59-4e0b-9a51-2f0c5e7d9b11';
export const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function certificate() {
    const dir = path.join(HERE, 'profiles', 'cert');
    const key = path.join(dir, 'key.pem'), cert = path.join(dir, 'cert.pem');
    if (!fs.existsSync(cert)) {
        fs.mkdirSync(dir, { recursive: true });
        execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '30', '-subj', '/CN=marquis-test'], { stdio: 'ignore' });
    }
    return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
}

// route(url, req, res) answers a request or returns false; /report?kind=X collects JSON bodies.
// opts.grant: optional permissions to install as granted (tests cannot click the browser's permission prompt), using a
// copy of dist/<target> whose manifest lists them as required.
export async function start(which, route, opts = {}) {
    const hits = [], reports = {};
    const handler = (req, res) => {
        const u = new URL(req.url, `${req.socket.encrypted ? 'https' : 'http'}://${req.headers.host}`);
        if (u.pathname === '/report') {
            let body = '';
            req.on('data', c => body += c);
            req.on('end', () => { reports[u.searchParams.get('kind')] = JSON.parse(body || 'null'); res.end('ok'); });
            return;
        }
        hits.push(u.hostname + u.pathname);
        if (route && route(u, req, res) !== false) return;
        res.setHeader('content-type', u.pathname.endsWith('.js') ? 'application/javascript' : 'text/html');
        res.end(u.pathname.endsWith('.js') ? '/* ok */' : '<!doctype html><title>page</title>site page');
    };
    const servers = [http.createServer(handler).listen(8765), https.createServer(certificate(), handler).listen(8766)];
    // Also the standard HTTPS port when the system allows it: filters written as "||host/path" do not match a URL
    // with a port (":8766/path"), so rules like that can only be tested on 443.
    const tls443 = https.createServer(certificate(), handler);
    const has443 = await new Promise(resolve => { tls443.once('error', () => resolve(false)); tls443.listen(443, () => resolve(true)); });
    if (has443) servers.push(tls443);
    const profile = path.join(HERE, 'profiles', 'e2e-' + which);
    fs.rmSync(profile, { recursive: true, force: true });
    // opts.downloadDir: where the test browser saves downloads (Firefox: prefs below; Chromium: the profile's own
    // preference, so the browser's real naming rules apply, e.g. "file (1).bin" instead of overwriting).
    if (opts.downloadDir && which !== 'firefox') {
        fs.mkdirSync(path.join(profile, 'Default'), { recursive: true });
        fs.writeFileSync(path.join(profile, 'Default', 'Preferences'), JSON.stringify({ download: { default_directory: opts.downloadDir, prompt_for_download: false, directory_upgrade: true } }));
    }
    const browser = which === 'firefox'
        ? await puppeteer.launch({ browser: 'firefox', executablePath: EXES.firefox, headless: true, userDataDir: profile, acceptInsecureCerts: true,
            env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' },
            extraPrefsFirefox: { 'network.dns.forceResolve': '127.0.0.1', 'dom.security.https_first': false,
                'dom.security.https_only_mode': false, 'extensions.openPopupWithoutUserGesture.enabled': true, 'extensions.webextensions.uuids': JSON.stringify({ '@marquis-of-meowan': FF_UUID }),
                ...(opts.downloadDir ? { 'browser.download.dir': opts.downloadDir, 'browser.download.folderList': 2, 'browser.download.useDownloadDir': true,
                    'browser.download.always_ask_before_handling_new_types': false, 'browser.download.alwaysOpenPanel': false, 'browser.download.start_downloads_in_tmp_dir': false } : {}) } })
        : await puppeteer.launch({ executablePath: EXES[which], headless: !process.env.HEADFUL, pipe: true, enableExtensions: true, userDataDir: profile, acceptInsecureCerts: true,
            args: ['--host-resolver-rules=MAP * 127.0.0.1, EXCLUDE localhost', '--no-first-run', '--no-default-browser-check'] });
    let extDir = path.resolve(HERE, '../../dist', which === 'firefox' ? 'firefox' : 'chrome');
    if (opts.grant && opts.grant.length) {
        const copy = path.join(HERE, 'profiles', 'ext-grant-' + which);
        fs.rmSync(copy, { recursive: true, force: true });
        fs.cpSync(extDir, copy, { recursive: true });
        const mf = JSON.parse(fs.readFileSync(path.join(copy, 'manifest.json'), 'utf8'));
        mf.permissions = [...new Set([...(mf.permissions || []), ...opts.grant])];
        mf.optional_permissions = (mf.optional_permissions || []).filter(x => !opts.grant.includes(x));
        fs.writeFileSync(path.join(copy, 'manifest.json'), JSON.stringify(mf, null, 2));
        extDir = copy;
    }
    const id = await browser.installExtension(extDir);
    const base = which === 'firefox' ? `moz-extension://${FF_UUID}` : `chrome-extension://${id}`;
    // Diagnostics: uncaught exceptions and unhandled rejections thrown by Marquis code (its worker, its pages, its
    // content scripts) while a suite runs. Errors of the test pages themselves are not counted.
    const extErrors = [];
    let closing = false; // errors raised by the browser closing at the end are not the extension's
    const ours = (text) => text.includes(base) || text.includes('-extension://');
    const note = (where, text) => { if (!closing && extErrors.length < 200) extErrors.push(`${where}: ${String(text).slice(0, 400)}`); };
    const watchPage = (p) => {
        p.on('pageerror', (e) => { const s = `${e && e.message}\n${e && e.stack || ''}`; if (p.url().startsWith(base) || ours(s)) note(`page ${p.url().slice(0, 80)}`, s); });
    };
    // The worker (Chromium) only with MARQUIS_WATCH_WORKER=1: watching it attaches DevTools, and Chrome does not stop a
    // worker that DevTools is attached to, so the checks that stop the worker (e2e_downloads, e2e_players,
    // e2e_hardening) cannot pass while it is watched. Run a full pass with it to look for worker errors.
    const watchWorker = async (t) => {
        if (process.env.MARQUIS_WATCH_WORKER !== '1') return;
        try {
            const s = await t.createCDPSession();
            s.on('Runtime.exceptionThrown', ({ exceptionDetails: d }) => note('worker', `${d.text} ${d.exception && d.exception.description || ''}`));
            await s.send('Runtime.enable');
        } catch { /* the worker stopped before it could be watched */ }
    };
    browser.on('targetcreated', async (t) => {
        if (t.type() === 'page') { const p = await t.page().catch(() => null); if (p) watchPage(p); }
        else if (which !== 'firefox' && t.type() === 'service_worker' && t.url().startsWith(base)) watchWorker(t);
    });
    for (const t of browser.targets()) if (which !== 'firefox' && t.type() === 'service_worker' && t.url().startsWith(base)) watchWorker(t);
    await sleep(2500); // onInstalled work (Focus + Shield sync)

    // Firefox (BiDi) never reports a navigation to a moz-extension page as finished, though the page loads:
    // go there from a normal page with location.href and read URLs from inside the page.
    const open = async (url) => {
        const p = await browser.newPage();
        if (which === 'firefox' && url.startsWith('moz-extension:')) {
            await p.goto('http://hop.test:8765/');
            await p.evaluate((u) => { location.href = u; }, url);
            await sleep(1500);
        } else await p.goto(url, { waitUntil: 'load' });
        return p;
    };
    const ext = await open(`${base}/blocked.html`);
    const results = [];
    return {
        browser, base, hits, reports, open, results, has443,
        call: (fn, arg) => ext.evaluate(fn, arg),
        async visit(url) {
            const p = await browser.newPage();
            try { await p.goto(url, { waitUntil: 'load', timeout: 8000 }); } catch { /* a redirect to an extension page can stall the goto */ }
            await sleep(500);
            const final = await p.evaluate(() => location.href).catch(() => p.url());
            await p.close();
            return final;
        },
        check(name, ok, detail) {
            results.push({ name, ok: !!ok, detail });
            console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail !== undefined ? '  ' + JSON.stringify(detail) : ''}`);
        },
        async finish(label) {
            closing = true;
            await browser.close();
            servers.forEach(s => s.close());
            fs.writeFileSync(path.join(HERE, `result_${label}_${which}.json`), JSON.stringify(results, null, 1));
            if (extErrors.length) {
                console.log(`Marquis errors during this run (${extErrors.length}):`);
                for (const e of extErrors.slice(0, 20)) console.log('  ' + e.replace(/\s+/g, ' ').slice(0, 300));
            }
            fs.writeFileSync(path.join(HERE, `result_${label}_${which}.errors.json`), JSON.stringify(extErrors, null, 1));
            const failed = results.filter(r => !r.ok).length;
            console.log(`${which}: ${results.length - failed}/${results.length} passed`);
            process.exitCode = failed ? 1 : 0;
        },
    };
}
