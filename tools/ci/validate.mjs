#!/usr/bin/env node
// Checks the built packages without a browser. Run after `node tools/build.js chrome firefox pages`:
//   node tools/ci/validate.mjs
// For dist/chrome and dist/firefox:
//   - the manifest: version, name and description as in the source; MV3; the right background for each browser;
//     an extension-page CSP that allows only the extension's own scripts (plus WebAssembly);
//   - every file the manifest, an HTML page (script, stylesheet, image) or a script ("scripts/x.js" literals,
//     importScripts, page names) points to is in the package;
//   - nothing from development is packaged (tools, tests, docs, native, keys, logs, source maps, archives);
//   - no personal path, private key or access token in any packaged file;
//   - the store zip holds exactly the files of the folder.
// Also: every permission either manifest asks for is explained in README.md, and CONFIG.UNINSTALL_URL is an https page.
// No dependencies. Exit code 1 when a check fails.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DIST = path.join(ROOT, 'dist');
const problems = [];
const fail = (msg) => problems.push(msg);
const rel = (p) => p.split(path.sep).join('/');

function walk(dir, base = dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
        const p = path.join(dir, e.name);
        return e.isDirectory() ? walk(p, base) : [rel(path.relative(base, p))];
    });
}

// Entry names of a zip file (central directory), enough for the store zips tools/build.js writes.
function zipNames(file) {
    const b = fs.readFileSync(file);
    let eocd = b.length - 22;
    while (eocd >= 0 && b.readUInt32LE(eocd) !== 0x06054b50) eocd--;
    if (eocd < 0) throw new Error('not a zip file');
    const count = b.readUInt16LE(eocd + 10);
    let at = b.readUInt32LE(eocd + 16);
    const names = [];
    for (let i = 0; i < count; i++) {
        if (b.readUInt32LE(at) !== 0x02014b50) throw new Error('broken central directory');
        const n = b.readUInt16LE(at + 28), x = b.readUInt16LE(at + 30), c = b.readUInt16LE(at + 32);
        names.push(b.toString('utf8', at + 46, at + 46 + n));
        at += 46 + n + x + c;
    }
    return names;
}

const source = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
const DEV = /^(tools|tests|docs|native|node_modules|dist|profiles|uninstall|uninstall-feedback|platform\/firefox\/manifest\.json|\.github|\.git|Marquis Store Images)(\/|$)|\.(map|log|pem|key|p12|pfx|zip|tgz)$|(^|\/)\.env|(^|\/)(package(-lock)?\.json|\.DS_Store|Thumbs\.db)$/i;
// Personal paths are checked outside the filter lists (whose URL rules may contain any path); secrets everywhere.
const PERSONAL = [/[A-Za-z]:[\\/]{1,2}Users[\\/]{1,2}[A-Za-z]/, /\/home\/[a-z][\w-]*\/(?:[\w.-]+\/)*[\w.-]+\.(?:js|json|html|mjs|txt)/];
const SECRET = [/ghp_[A-Za-z0-9]{36}/, /github_pat_[A-Za-z0-9_]{40,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /AKIA[0-9A-Z]{16}/, /xox[abprs]-[A-Za-z0-9-]{10,}/, /\bsk-[A-Za-z0-9]{32,}/];
const TEXT = /\.(js|mjs|json|html|css|md|txt|svg)$/i;
const FILTER_DATA = /^shield\/(rulesets|cosmetic|scriptlets|sources)\//;

for (const target of ['chrome', 'firefox']) {
    const dir = path.join(DIST, target);
    if (!fs.existsSync(path.join(dir, 'manifest.json'))) { fail(`${target}: dist/${target} is missing; run node tools/build.js first`); continue; }
    const files = new Set(walk(dir).filter(f => !f.startsWith('_metadata/'))); // _metadata: written by Chrome when it loads the folder
    const has = (p) => files.has(p.replace(/^\//, '').split(/[?#]/)[0]);
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    const where = (what) => `${target}: ${what}`;

    // Manifest
    if (m.manifest_version !== 3) fail(where('manifest_version is not 3'));
    for (const k of ['version', 'name', 'description']) if (m[k] !== source[k]) fail(where(`manifest ${k} "${m[k]}" differs from the source "${source[k]}"`));
    if (target === 'chrome' && !(m.background && m.background.service_worker)) fail(where('no background.service_worker'));
    if (target === 'firefox') {
        if (!(m.background && Array.isArray(m.background.scripts)) || m.background.service_worker) fail(where('Firefox needs background.scripts and no service_worker'));
        if (!(m.browser_specific_settings && m.browser_specific_settings.gecko && m.browser_specific_settings.gecko.id)) fail(where('no gecko id'));
    }
    const csp = (m.content_security_policy && m.content_security_policy.extension_pages) || '';
    const scriptSrc = (csp.match(/script-src([^;]*)/) || [, ''])[1].trim().split(/\s+/).filter(Boolean);
    if (!scriptSrc.length || scriptSrc.some(s => !["'self'", "'wasm-unsafe-eval'"].includes(s))) fail(where(`extension page CSP script-src must be only 'self' (and 'wasm-unsafe-eval'): "${csp}"`));

    // Files the manifest points to
    const refs = [];
    if (m.background) refs.push(...[m.background.service_worker, ...(m.background.scripts || [])].filter(Boolean));
    if (m.action) refs.push(m.action.default_popup, ...Object.values(m.action.default_icon || {}));
    refs.push(...Object.values(m.icons || {}));
    for (const cs of m.content_scripts || []) refs.push(...(cs.js || []), ...(cs.css || []));
    if (m.options_ui) refs.push(m.options_ui.page);
    for (const r of (m.declarative_net_request && m.declarative_net_request.rule_resources) || []) refs.push(r.path);
    for (const r of refs.filter(Boolean)) if (!has(r)) fail(where(`manifest points to a missing file: ${r}`));
    for (const w of m.web_accessible_resources || []) for (const r of w.resources || []) {
        if (r.includes('*')) { const prefix = r.slice(0, r.indexOf('*')); if (![...files].some(f => f.startsWith(prefix))) fail(where(`web_accessible_resources "${r}" matches no file`)); }
        else if (!has(r)) fail(where(`web_accessible_resources lists a missing file: ${r}`));
    }

    // Development files, personal paths, secrets
    for (const f of files) {
        if (DEV.test(f) && !(target === 'firefox' && f.startsWith('platform/firefox/') && !f.endsWith('manifest.json'))) fail(where(`development file in the package: ${f}`));
        if (!TEXT.test(f)) continue;
        const text = fs.readFileSync(path.join(dir, f), 'utf8');
        for (const re of SECRET) if (re.test(text)) fail(where(`${f} contains something that looks like a secret (${re})`));
        if (!FILTER_DATA.test(f)) for (const re of PERSONAL) { const hit = text.match(re); if (hit) fail(where(`${f} contains a personal path: ${hit[0]}`)); }
    }

    // References from HTML pages and scripts
    for (const f of [...files].filter(x => x.endsWith('.html'))) {
        const html = fs.readFileSync(path.join(dir, f), 'utf8');
        for (const [, attr, ref] of html.matchAll(/<(?:script|link|img)\b[^>]*?\b(src|href)\s*=\s*["']([^"']+)["']/gi)) {
            if (/^(https?:)?\/\//i.test(ref)) { if (/<script/i.test(html) && attr === 'src' && /\.js(\?|$)/.test(ref)) fail(where(`${f} loads a remote script: ${ref}`)); continue; }
            if (/^(data:|blob:|#|mailto:|javascript:)/i.test(ref) || ref.includes('${')) continue;
            const target2 = rel(path.posix.normalize(path.posix.join(path.posix.dirname(f), ref.split(/[?#]/)[0])));
            if (!files.has(target2)) fail(where(`${f} links to a missing file: ${ref}`));
        }
    }
    // A path literal ("scripts/x.js", "/styles/x.css") or a page opened with getURL("x.html"). Bare names such as
    // "noop.html" are not checked: Shield uses them as redirect resource names, the website tools as web page names.
    const literal = /['"`](\/?(?:scripts|styles|shield|img|platform)\/[\w./-]+\.(?:js|css|json|png|svg|gif|jpg|webp|html|wasm))['"`]|getURL\(\s*['"`]\/?([\w./-]+\.html)[?#'"`]/g;
    for (const f of [...files].filter(x => x.endsWith('.js') && !FILTER_DATA.test(x))) {
        const js = fs.readFileSync(path.join(dir, f), 'utf8');
        for (const [, a, b] of js.matchAll(literal)) if (!has(a || b)) fail(where(`${f} refers to a missing file: ${a || b}`));
    }

    // Store zip = folder
    const zipFile = path.join(DIST, `marquis-${target}-${m.version}.zip`);
    if (!fs.existsSync(zipFile)) fail(where(`no store zip ${path.basename(zipFile)}`));
    else {
        const names = new Set(zipNames(zipFile));
        const extra = [...names].filter(n => !files.has(n)), missing = [...files].filter(n => !names.has(n));
        if (extra.length || missing.length) fail(where(`zip and folder differ: ${[...extra.map(n => '+' + n), ...missing.map(n => '-' + n)].slice(0, 10).join(', ')}`));
    }
    console.log(`${target}: ${files.size} files checked`);
}

// Permissions explained in README.md (the table under "Permissions")
const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
const firefox = JSON.parse(fs.readFileSync(path.join(ROOT, 'platform', 'firefox', 'manifest.json'), 'utf8'));
for (const m of [source, firefox]) {
    for (const p of new Set([...(m.permissions || []), ...(m.optional_permissions || []), ...(m.host_permissions || [])])) {
        if (!readme.includes('`' + p + '`')) fail(`README.md does not explain the permission \`${p}\``);
    }
}

// Uninstall page address
const config = fs.readFileSync(path.join(ROOT, 'config.js'), 'utf8');
const uninstall = (config.match(/UNINSTALL_URL:\s*["']([^"']+)["']/) || [])[1] || '';
if (!/^https:\/\/[^/]+\//.test(uninstall)) fail(`CONFIG.UNINSTALL_URL must be an https page: "${uninstall}"`);

// Uninstall page build (dist/pages), when it was built
const pages = path.join(DIST, 'pages', 'uninstall-feedback', 'index.html');
if (fs.existsSync(pages)) {
    const html = fs.readFileSync(pages, 'utf8');
    if (!/http-equiv=["']Content-Security-Policy["']/i.test(html)) fail('dist/pages: the feedback page has no Content-Security-Policy');
    console.log('pages: feedback page checked');
}

if (problems.length) {
    console.log(`\n${problems.length} problem(s):`);
    for (const p of problems) console.log(`FAIL ${p}`);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Package checks\n\n${problems.map(p => `- ${p}`).join('\n')}\n\n`);
}
else console.log('package checks: all passed');
process.exitCode = problems.length ? 1 : 0;
