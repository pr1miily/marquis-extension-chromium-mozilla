// Uninstall feedback page + uninstall flow.
//   node tools/build.js chrome firefox pages && node tools/shield-poc/e2e_uninstall.mjs [chrome|brave|firefox]
// 1. Serves dist/pages exactly as GitHub Pages lays it out (https://pr1miily.github.io/marquis-extension-chromium-mozilla/)
//    on this machine and checks the page: assets, form fields, privacy (no third-party requests, no CSP errors),
//    small screens, and a submit. The Web3Forms post is answered here; nothing is sent to the real service.
// 2. Uninstalls the test extension and checks the browser opens CONFIG.UNINSTALL_URL (https, never a packaged page).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { start, sleep } from './harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.resolve(HERE, '../../dist/pages');
const ORIGIN = 'pr1miily.github.io';
const PREFIX = '/marquis-extension-chromium-mozilla/';
const PAGE = `https://${ORIGIN}${PREFIX}uninstall-feedback/`;
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'application/javascript', '.png': 'image/png', '.gif': 'image/gif' };
const which = process.argv[2] || 'chrome';
if (!fs.existsSync(path.join(SITE, 'uninstall-feedback/index.html'))) throw new Error('Run "node tools/build.js pages" first');
const configUrl = fs.readFileSync(path.resolve(HERE, '../../config.js'), 'utf8').match(/UNINSTALL_URL:\s*"([^"]+)"/)[1];

const posts = [];
const t = await start(which, (u, req, res) => {
    if (u.hostname === 'api.web3forms.com' && u.pathname === '/submit' && req.method === 'POST') {
        let body = '';
        req.on('data', c => body += c);
        req.on('end', () => {
            const form = new URLSearchParams(body);
            posts.push({ type: req.headers['content-type'], fields: Object.fromEntries(form) });
            res.writeHead(303, { location: form.get('redirect') });
            res.end();
        });
        return;
    }
    if (u.hostname === ORIGIN && u.pathname.startsWith(PREFIX)) {
        let rel = decodeURIComponent(u.pathname.slice(PREFIX.length));
        if (rel === '' || rel.endsWith('/')) rel += 'index.html';
        const file = path.join(SITE, rel);
        if (!file.startsWith(SITE) || !fs.existsSync(file)) { res.statusCode = 404; res.end('not found'); return; }
        res.setHeader('content-type', TYPES[path.extname(file)] || 'application/octet-stream');
        res.end(fs.readFileSync(file));
        return;
    }
    return false;
});
const { check } = t;
check('https on port 443 available (the page URL has no port)', t.has443);

const page = await t.browser.newPage();
const hosts = new Set(), errors = [];
page.on('request', r => { try { hosts.add(new URL(r.url()).host); } catch { /* data: etc. */ } });
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', e => errors.push(String(e)));
await page.goto(PAGE, { waitUntil: 'load' });
await sleep(1200);

const info = await page.evaluate(() => {
    const f = document.getElementById('feedback-form');
    const imgs = [...document.images];
    return {
        title: document.title, h1: document.querySelector('h1')?.textContent,
        action: f?.action, method: f?.method, key: f?.elements.access_key?.value, redirect: f?.elements.redirect?.value,
        subject: f?.elements.subject?.value, botVisible: f ? getComputedStyle(f.elements.botcheck).display !== 'none' : null,
        feedbackRequired: f?.elements.feedback?.required, emailRequired: f?.elements.email?.required,
        labels: [...document.querySelectorAll('label')].map(l => l.htmlFor),
        names: f ? [...f.elements].map(e => e.name).filter(Boolean) : [],
        gifs: document.querySelectorAll('.collage-gif').length,
        broken: imgs.filter(i => !i.complete || !i.naturalWidth).map(i => i.getAttribute('src')),
        privacy: document.querySelector('.privacy')?.textContent,
    };
});
check('page title is branded', info.title === "Goodbye from Marquis of Meow'An", info.title);
check('persona heading kept', /Marquis of Meow'An is in big trouble/.test(info.h1 || ''), info.h1);
check('form posts to Web3Forms', info.action === 'https://api.web3forms.com/submit' && info.method === 'post', info.action);
check('Web3Forms access key kept', info.key === '40c9596d-231b-4628-94c4-5403ae4b76b7');
check('redirect goes to this site\'s thanks page', info.redirect === `${PAGE}thanks.html`, info.redirect);
check('feedback is required, email is optional', info.feedbackRequired === true && info.emailRequired === false);
check('fields have labels', info.labels.includes('feedback') && info.labels.includes('email'), info.labels);
check('form sends only the fixed fields and what the visitor types',
    JSON.stringify(info.names.sort()) === JSON.stringify(['access_key', 'botcheck', 'email', 'feedback', 'from_name', 'redirect', 'subject']), info.names);
check('spam trap is hidden', info.botVisible === false);
check('28 collage GIFs + logo, all loaded', info.gifs === 28 && info.broken.length === 0, { gifs: info.gifs, broken: info.broken });
check('privacy note shown', /Only what you type here is sent/.test(info.privacy || ''));
check('no requests to other sites while viewing', [...hosts].every(h => h === ORIGIN), [...hosts]);
check('no script or CSP errors', errors.length === 0, errors);

// Short phone screen: the form must still be reachable (the original page had overflow:hidden on a 100vh body).
await page.setViewport({ width: 360, height: 480 });
await sleep(300);
const reach = await page.evaluate(() => {
    const b = document.querySelector('button[type="submit"]');
    b.scrollIntoView({ block: 'end' });
    const r = b.getBoundingClientRect();
    return { bottom: Math.round(r.bottom), h: innerHeight, scrolled: Math.round(scrollY), wide: document.documentElement.scrollWidth > innerWidth };
});
check('send button reachable on a 360x480 screen', reach.bottom <= reach.h && reach.scrolled > 0, reach);
check('no sideways scrolling on a small screen', !reach.wide, reach);
await page.setViewport({ width: 1280, height: 800 });

// Submit (answered locally).
await page.type('#feedback', 'Test feedback from e2e_uninstall');
await Promise.all([page.waitForNavigation({ waitUntil: 'load' }).catch(() => {}), page.click('button[type="submit"]')]);
await sleep(800);
const sent = posts[0]?.fields || {};
check('one post sent on submit', posts.length === 1, posts.length);
check('post carries the typed feedback, empty email, no spam flag',
    sent.feedback === 'Test feedback from e2e_uninstall' && sent.email === '' && !('botcheck' in sent), sent);
const landed = await page.evaluate(() => ({ url: location.href, h1: document.querySelector('h1')?.textContent }));
check('lands on the thanks page', landed.url === `${PAGE}thanks.html` && /testimony/i.test(landed.h1 || ''), landed);
check('still no requests to other sites (Web3Forms only on submit)', [...hosts].every(h => h === ORIGIN || h === 'api.web3forms.com'), [...hosts]);
check('still no script or CSP errors', errors.length === 0, errors);
await page.close();

// Uninstall flow.
check('CONFIG.UNINSTALL_URL is https and not an extension page', /^https:\/\//.test(configUrl), configUrl);
await t.call(() => (globalThis.browser || chrome).management.uninstallSelf({ showConfirmDialog: false })).catch(() => { /* the page closes */ });
let opened = null;
for (let i = 0; i < 20 && !opened; i++) {
    await sleep(500);
    for (const p of await t.browser.pages()) {
        const url = await p.evaluate(() => location.href).catch(() => p.url());
        if (url.startsWith(configUrl)) opened = { p, url };
    }
}
check('uninstalling opens CONFIG.UNINSTALL_URL', !!opened, opened?.url);
if (opened && configUrl.startsWith(PAGE)) {
    await sleep(800);
    const form = await opened.p.evaluate(() => !!document.getElementById('feedback-form')).catch(() => false);
    check('the opened page is the feedback form', form);
}
await t.finish('uninstall');
