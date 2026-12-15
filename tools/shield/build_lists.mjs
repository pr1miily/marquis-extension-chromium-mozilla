// Builds Marquis Shield's filter data from the lists in lists.mjs. Run before a release (Node 22+):
//   cd tools/shield && npm install && npm run lists          download, convert, write
//   npm run lists:offline                                     reuse tools/shield/cache (no network)
// Writes (all shipped with the extension):
//   shield/rulesets/<id>.json   DNR static ruleset per list (converted by @adguard/dnr-converter, a GPL build
//                               tool that is never shipped; plain "||host^" rules folded into requestDomains)
//   shield/redirects/*          neutral redirect targets (empty script, transparent image, empty VAST, ...)
//   shield/sources/<id>.txt     source text of GPL-only lists (GPL-3.0 section 6: source next to the object form)
//   shield/licenses/GPL-3.0.txt
//   shield/cosmetic/<id>.bin    Ghostery cosmetic engine per list (hiding rules + the $generichide/$elemhide/
//                               $document exceptions that switch them off), merged at runtime for enabled lists
//   shield/scriptlets/<id>.js   the list's scriptlet filters for Marquis' own scriptlets (tools/shield/scriptlets.js)
//   shield/catalog.json         what each list is, its license, version, rule counts and what could not be converted
//   scripts/shield_engine.js    Ghostery engine bundle for the worker (MPL-2.0)
//   scripts/shield_content.js   cosmetic content script bundle (tools/shield/content.js + Ghostery DOM helpers)
// Lists are expanded first: "!#include" (same directory only) and "!#if" blocks resolved for an MV3 Chromium-style
// blocker (ENV). A list whose download fails validation keeps its previous output (marked stale); with no
// previous output the build stops. Nothing downloaded is ever executed.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { Filter, FilterConverter } from '@adguard/dnr-converter';
import { FiltersEngine, evaluatePreprocessor } from '@ghostery/adblocker';
import { RuleParser } from '@adguard/agtree';
import { build as esbuild } from 'esbuild';
import { LISTS } from './lists.mjs';
import { HELPERS, SCRIPTLETS, ALIASES } from './scriptlets.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const OUT = path.join(ROOT, 'shield');
const CACHE = path.join(HERE, 'cache');
const OFFLINE = process.argv.includes('--offline');
const LIST_PRIORITY_MAX = 1999999; // scripts/dnr_registry.js: list rules stay below Shield's custom band (4,000,000)
const STATIC_GUARANTEE = 30000;    // Firefox's hard cap; Standard must fit it on its own
const MAX_BYTES = 25 * 1024 * 1024;
const CHROME_ONLY_TYPES = ['webtransport', 'webbundle'];
// "!#if" environment: an MV3 declarativeNetRequest blocker like uBO Lite, with user stylesheets. Anything not
// listed (env_firefox, env_safari, env_mobile, cap_html_filtering, ext_abp, ...) is false. One output serves
// Chrome and Firefox, so Firefox gets the ~20 env_chromium lines and not the ~20 env_firefox lines.
const ENV = new Map([['env_chromium', true], ['env_mv3', true], ['ext_ubol', true], ['cap_user_stylesheet', true]]);

async function expand(text, url, depth = 0) {
    const out = [], stack = [];
    for (const raw of text.split(/\r?\n/)) {
        const l = raw.trim();
        if (l.startsWith('!#if ')) {
            const cond = l.slice(5).trim();
            if (!/^!?\w+$/.test(cond)) throw new Error(`unsupported !#if condition "${cond}"`);
            stack.push(evaluatePreprocessor(cond, ENV));
            continue;
        }
        if (l === '!#else') { if (!stack.length) throw new Error('!#else without !#if'); stack.push(!stack.pop()); continue; }
        if (l === '!#endif') { stack.pop(); continue; }
        if (!stack.every(Boolean)) continue;
        if (l.startsWith('!#include ')) {
            const name = l.slice(10).trim();
            if (depth >= 2 || !/^[\w.-]+\.txt$/.test(name)) throw new Error(`refused !#include ${name}`);
            const sub = new URL(name, url).href;
            const res = await fetch(sub);
            const body = await res.text();
            if (!res.ok || /^\s*</.test(body)) throw new Error(`!#include ${name}: HTTP ${res.status}`);
            out.push(`! ---- included: ${name}`, await expand(body, sub, depth + 1));
            continue;
        }
        out.push(raw);
    }
    return out.join('\n');
}

// Cosmetic part of a list: hiding/scriptlet filters plus the network exceptions that turn hiding off for a site.
const COSMETIC = /#@?[?$%]?#/;
const HIDE_EXCEPTION = /^@@.*\$(?:[^,]*,)*(?:generichide|ghide|elemhide|ehide|specifichide|shide|document|doc)(?:,|=|$)/;
function cosmeticEngine(text) {
    const lines = text.split('\n').filter(l => COSMETIC.test(l) || HIDE_EXCEPTION.test(l));
    const engine = FiltersEngine.parse(lines.join('\n'), { loadCosmeticFilters: true, loadNetworkFilters: true, loadExtendedSelectors: true });
    return { bin: engine.serialize(), filters: lines.length };
}

// The list's "##+js(...)" filters for the scriptlets Marquis implements, as one self-contained page script.
const HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;
function scriptletFile(list, text) {
    const hosts = {}, except = {}, unsupported = {};
    const count = (k) => { unsupported[k] = (unsupported[k] || 0) + 1; };
    let rules = 0;
    for (const line of text.split('\n')) {
        if (!line.includes('#+js(')) continue;
        let node;
        try { node = RuleParser.parse(line.trim()); } catch { count('unparsable'); continue; }
        if (node.type !== 'ScriptletInjectionRule') continue;
        const [rawName, ...args] = (node.body.children[0]?.children || []).map(p => p?.value ?? '');
        const name = rawName ? (ALIASES[rawName.replace(/\.js$/, '')] || rawName.replace(/\.js$/, '')) : '';
        const sig = name ? JSON.stringify([name, ...args]) : '*';
        const domains = node.domains.children.map(d => ({ host: d.value.toLowerCase(), not: d.exception }));
        if (node.exception) {
            for (const d of domains) if (HOST.test(d.host) && !d.not) (except[d.host] ||= []).push(sig);
            continue;
        }
        if (!SCRIPTLETS[name]) { count(`scriptlet ${rawName}`); continue; }
        const positive = domains.filter(d => !d.not);
        if (!positive.length) { count('generic (no site)'); continue; }
        for (const d of domains) {
            if (!HOST.test(d.host)) { count(d.host.includes('*') ? 'entity (example.*)' : 'invalid host'); continue; }
            if (d.not) (except[d.host] ||= []).push(sig);
            else (hosts[d.host] ||= []).push([name, ...args]);
        }
        rules++;
    }
    const used = new Set(Object.values(hosts).flat().map(e => e[0]));
    if (!used.size) return { unsupported, rules: 0 };
    for (const h of Object.keys(hosts)) hosts[h] = [...new Map(hosts[h].map(e => [JSON.stringify(e), e])).values()];
    const source = `// Generated by tools/shield/build_lists.mjs from ${list.name} (${list.license}; source: ${list.url}).
// Marquis Shield scriptlets (tools/shield/scriptlets.js) for the sites this list names. Runs in the page's world.
(function () {
'use strict';
${HELPERS.map(f => f.toString()).join('\n')}
${[...used].map(n => SCRIPTLETS[n].toString()).join('\n')}
const F = { ${[...used].map(n => `${JSON.stringify(n)}: ${SCRIPTLETS[n].name}`).join(', ')} };
const H = ${JSON.stringify(hosts)};
const X = ${JSON.stringify(except)};
const labels = location.hostname.split('.');
const chain = labels.map((_, i) => labels.slice(i).join('.')).slice(0, -1);
const off = new Set(chain.flatMap(h => X[h] || []));
if (off.has('*')) return;
for (const h of chain) for (const entry of H[h] || []) {
    if (off.has(JSON.stringify(entry))) continue;
    try { F[entry[0]].apply(null, entry.slice(1)); } catch (e) { /* one broken filter must not stop the others */ }
}
})();
`;
    fs.writeFileSync(path.join(OUT, 'scriptlets', list.id + '.js'), source);
    return { file: `shield/scriptlets/${list.id}.js`, hosts: Object.keys(hosts), rules, unsupported };
}

// Neutral redirect targets written by Marquis. Rules that redirect to anything else (API surrogates such as
// google-ima3.js, which upstream ships under GPL) are dropped and counted as unsupported.
const png = (w, h) => {
    const chunk = (type, data) => {
        const b = Buffer.concat([Buffer.from(type), data]);
        const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
        const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(b));
        return Buffer.concat([len, b, crc]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
    const raw = Buffer.alloc(h * (1 + w * 4)); // filter byte 0 + transparent pixels
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr),
        chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
};
const NEUTRAL = {
    'noopjs.js': '(function () {})();\n',
    'nooptext.js': '',
    'noopcss.css': '',
    'noopjson.json': '{}',
    'noopframe.html': '<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>\n',
    'noopvast02.xml': '<?xml version="1.0" encoding="UTF-8"?><VAST version="2.0"></VAST>\n',
    'noopvast03.xml': '<?xml version="1.0" encoding="UTF-8"?><VAST version="3.0"></VAST>\n',
    'noopvast04.xml': '<?xml version="1.0" encoding="UTF-8"?><VAST version="4.0"></VAST>\n',
    'noopmp3.mp3': Buffer.alloc(0),
    'noopmp4.mp4': Buffer.alloc(0),
    '1x1-transparent.gif': Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'),
    '2x2-transparent.png': png(2, 2),
    '32x32-transparent.png': png(32, 32),
};
// Marquis-written stand-ins for ad SDKs (tools/shield/surrogates). List rules that redirect to these are kept.
for (const f of fs.readdirSync(path.join(HERE, 'surrogates'))) NEUTRAL[f] = fs.readFileSync(path.join(HERE, 'surrogates', f));
const REDIRECT_PREFIX = '/shield/redirects/';

// Marquis video rulesets: the IMA SDK goes to the stand-in instead of being blocked, so IMA players start the
// video with no ad. Standard ranks above the lists' blocks and empty-script redirects (priority <= ~1,300) but
// below their site exceptions (100,001+) and $important blocks; Aggressive ranks above every list rule.
const MARQUIS_VIDEO = [
    { id: 'shield_marquis_video', name: 'Marquis video ads', modes: ['standard', 'aggressive'], priority: 50000,
        description: 'Video players that use the Google IMA ad SDK get a stand-in that reports "no ad", so the video starts without one (where the lists do not keep the real SDK).' },
    { id: 'shield_marquis_video_strict', name: 'Marquis video ads (strict)', modes: ['aggressive'], priority: 1500000,
        description: 'The IMA stand-in on every site, including those where the lists keep the real ad SDK. May break some players.' },
];
const IMA_SDK = ['||imasdk.googleapis.com/js/sdkloader/ima3.js', '||imasdk.googleapis.com/js/sdkloader/ima3_debug.js'];

const HOST_ONLY = /^\|\|([a-z0-9.-]+)\^$/;
// Same match either way: "||host^" and requestDomains both cover the host and its subdomains.
function fold(rules) {
    const groups = new Map();
    const out = [];
    for (const r of rules) {
        const m = typeof r.condition.urlFilter === 'string' && HOST_ONLY.exec(r.condition.urlFilter);
        if (!m || r.condition.requestDomains || r.condition.isUrlFilterCaseSensitive || !['block', 'allow'].includes(r.action.type)) { out.push(r); continue; }
        const { urlFilter, ...rest } = r.condition;
        const key = JSON.stringify([r.priority ?? 1, r.action, rest]);
        if (!groups.has(key)) groups.set(key, { priority: r.priority ?? 1, action: r.action, condition: rest, hosts: new Set() });
        groups.get(key).hosts.add(m[1]);
    }
    for (const g of groups.values()) out.push({ priority: g.priority, action: g.action, condition: { ...g.condition, requestDomains: [...g.hosts] } });
    return out.map((r, i) => ({ ...r, id: i + 1 }));
}

function validateText(list, text) {
    if (text.length > MAX_BYTES) throw new Error(`larger than ${MAX_BYTES} bytes`);
    if (text.length < 1000) throw new Error('suspiciously small');
    if (/^\s*</.test(text)) throw new Error('looks like HTML, not a filter list');
    const head = text.split('\n', 60);
    const title = head.find(l => /^!\s*Title:/i.test(l));
    if (!title || !title.replace(/^!\s*Title:\s*/i, '').trim().startsWith(list.header)) throw new Error(`header title is "${title}", expected "${list.header}"`);
    if (!head.some(l => /^!\s*Licen[cs]e|^!\s*Licenza/i.test(l) && list.licenseLine.test(l))) throw new Error('license line missing or changed');
    const version = (head.find(l => /^!\s*(Version|Last modified):/i.test(l)) || '').replace(/^!\s*[^:]+:\s*/, '').trim();
    return { version: version && !version.includes('%') ? version : null }; // some lists ship an unfilled %timestamp%
}

async function fetchList(list) {
    const cached = path.join(CACHE, list.id + '.txt');
    if (OFFLINE) return { text: fs.readFileSync(cached, 'utf8'), fetchedAt: fs.statSync(cached).mtime.toISOString() };
    const res = await fetch(list.url, { redirect: 'follow' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (/text\/html/i.test(res.headers.get('content-type') || '')) throw new Error('server sent HTML');
    const main = await res.text();
    validateText(list, main);
    const text = await expand(main, res.url || list.url); // the cache keeps the expanded text, so --offline skips this
    return { text, fetchedAt: new Date().toISOString(), save: () => { fs.mkdirSync(CACHE, { recursive: true }); fs.writeFileSync(cached, text); } };
}

function checkRules(list, rules) {
    let regex = 0;
    const ids = new Set();
    for (const r of rules) {
        if (ids.has(r.id)) throw new Error(`duplicate rule id ${r.id}`);
        ids.add(r.id);
        if (!Number.isInteger(r.priority) || r.priority < 1 || r.priority > LIST_PRIORITY_MAX) throw new Error(`rule ${r.id} priority ${r.priority} outside 1..${LIST_PRIORITY_MAX}`);
        if (r.condition.regexFilter) regex++;
        const target = r.action.type === 'redirect' && r.action.redirect.extensionPath;
        if (target && !(target.slice(REDIRECT_PREFIX.length) in NEUTRAL)) throw new Error(`rule ${r.id} redirects to a missing resource`);
    }
    if (regex > 1000) throw new Error(`${regex} regex rules; browsers allow 1,000 per ruleset`);
    return regex;
}

const kind = (e) => String(e && e.message || e).replace(/"[^"]*"/g, '"…"').replace(/\s+/g, ' ').slice(0, 90);

async function main() {
    fs.mkdirSync(path.join(OUT, 'rulesets'), { recursive: true });
    fs.mkdirSync(path.join(OUT, 'redirects'), { recursive: true });
    fs.mkdirSync(path.join(OUT, 'sources'), { recursive: true });
    fs.mkdirSync(path.join(OUT, 'licenses'), { recursive: true });
    fs.mkdirSync(path.join(OUT, 'cosmetic'), { recursive: true });
    fs.mkdirSync(path.join(OUT, 'scriptlets'), { recursive: true });
    for (const [name, body] of Object.entries(NEUTRAL)) fs.writeFileSync(path.join(OUT, 'redirects', name), body);
    fs.copyFileSync(path.join(HERE, 'node_modules/@adguard/dnr-converter/LICENSE'), path.join(OUT, 'licenses/GPL-3.0.txt'));
    const previous = fs.existsSync(path.join(OUT, 'catalog.json')) ? JSON.parse(fs.readFileSync(path.join(OUT, 'catalog.json'), 'utf8')) : [];
    const converter = new FilterConverter();
    const catalog = [];

    for (const [index, list] of LISTS.entries()) {
        const { header, licenseLine, ship, url, ...meta } = list;
        const rulesetFile = path.join(OUT, 'rulesets', list.id + '.json');
        let entry;
        try {
            const { text, fetchedAt, save } = await fetchList(list);
            const { version } = validateText(list, text);
            const filters = text.split('\n').filter(l => l.trim() && !/^\s*[![]/.test(l)).length;
            const [{ ruleset, errors }] = await converter.convert([new Filter(index + 1, text)], { resourcesPath: '/shield/redirects' });
            const unsupported = { conversion: {}, redirects: {} };
            for (const e of errors) unsupported.conversion[kind(e)] = (unsupported.conversion[kind(e)] || 0) + 1;
            const kept = ruleset.getDeclarativeRules().filter(r => {
                const p = r.action.type === 'redirect' && r.action.redirect.extensionPath;
                if (!p) return true;
                const name = p.slice(REDIRECT_PREFIX.length);
                if (p.startsWith(REDIRECT_PREFIX) && name in NEUTRAL) return true;
                unsupported.redirects[name] = (unsupported.redirects[name] || 0) + 1;
                return false;
            }).filter(r => {
                // Firefox rejects a whole rule that names a resource type it lacks (measured: 263 Standard rules).
                // Dropping only those types keeps the rule everywhere; Chrome then skips them for this rule.
                for (const k of ['resourceTypes', 'excludedResourceTypes']) {
                    if (!r.condition[k]) continue;
                    const rest = r.condition[k].filter(t => !CHROME_ONLY_TYPES.includes(t));
                    if (rest.length) { r.condition[k] = rest; continue; }
                    if (k === 'excludedResourceTypes') { delete r.condition[k]; continue; }
                    // Only Chrome-only types: without its type list the rule would match every type. Drop it.
                    unsupported.chromeOnlyType = (unsupported.chromeOnlyType || 0) + 1;
                    return false;
                }
                return true;
            });
            const rules = fold(kept);
            const regexRules = checkRules(list, rules);
            const cosmetic = cosmeticEngine(text);
            const scriptlets = scriptletFile(list, text);
            fs.writeFileSync(rulesetFile, JSON.stringify(rules));
            fs.writeFileSync(path.join(OUT, 'cosmetic', list.id + '.bin'), cosmetic.bin);
            if (!scriptlets.file) fs.rmSync(path.join(OUT, 'scriptlets', list.id + '.js'), { force: true });
            if (ship === 'source') fs.writeFileSync(path.join(OUT, 'sources', list.id + '.txt'), text);
            if (save) save();
            entry = { ...meta, source: url, version, fetchedAt, sha256: crypto.createHash('sha256').update(text).digest('hex'),
                sourceShipped: ship === 'source' ? `shield/sources/${list.id}.txt` : null,
                filters, dnrRules: rules.length, regexRules, unsupported,
                cosmetic: { filters: cosmetic.filters, bytes: cosmetic.bin.length }, scriptlets, stale: false };
        } catch (err) {
            const old = previous.find(p => p.id === list.id);
            if (!old || !fs.existsSync(rulesetFile)) throw new Error(`${list.id}: ${err.message} (no previous ruleset to keep)`);
            console.warn(`KEPT PREVIOUS ${list.id}: ${err.message}`);
            entry = { ...old, stale: true, staleReason: err.message };
        }
        catalog.push(entry);
        console.log(`${list.id.padEnd(28)} ${String(entry.dnrRules).padStart(6)} rules  ${entry.version || ''}${entry.stale ? '  (stale)' : ''}`);
    }

    // Marquis video rulesets go right after the Standard lists (kept before the big Aggressive lists when room is short).
    const afterStandard = catalog.findLastIndex(c => c.modes.includes('standard')) + 1;
    const video = MARQUIS_VIDEO.map(v => {
        const rules = IMA_SDK.map((urlFilter, i) => ({ id: i + 1, priority: v.priority,
            action: { type: 'redirect', redirect: { extensionPath: `${REDIRECT_PREFIX}google-ima3.js` } }, condition: { urlFilter, resourceTypes: ['script'] } }));
        fs.writeFileSync(path.join(OUT, 'rulesets', v.id + '.json'), JSON.stringify(rules));
        const { priority, ...meta } = v;
        return { ...meta, category: 'video', license: 'Marquis', licenseUrl: null, attribution: 'Marquis Shield',
            source: 'tools/shield/build_lists.mjs', version: null, fetchedAt: null, sourceShipped: null, filters: rules.length,
            dnrRules: rules.length, regexRules: 0, unsupported: {}, cosmetic: null, scriptlets: null, stale: false, marquis: true };
    });
    catalog.splice(afterStandard, 0, ...video);

    const standard = catalog.filter(c => c.modes.includes('standard')).reduce((n, c) => n + c.dnrRules, 0);
    if (standard > STATIC_GUARANTEE) throw new Error(`Standard needs ${standard} rules, more than the ${STATIC_GUARANTEE} every browser guarantees`);
    fs.writeFileSync(path.join(OUT, 'catalog.json'), JSON.stringify(catalog, null, 1) + '\n');
    console.log(`Standard ${standard} rules; Aggressive ${catalog.filter(c => c.modes.includes('aggressive')).reduce((n, c) => n + c.dnrRules, 0)} rules`);

    // Pre-merged cosmetic engines for the fixed mode sets: merging at runtime costs ~0.2-0.5 s per worker start.
    const presets = {};
    for (const mode of ['standard', 'aggressive']) {
        const ids = catalog.filter(c => c.modes.includes(mode) && c.cosmetic).map(c => c.id);
        const engines = ids.map(id => FiltersEngine.deserialize(new Uint8Array(fs.readFileSync(path.join(OUT, 'cosmetic', id + '.bin')))));
        fs.writeFileSync(path.join(OUT, 'cosmetic', `preset_${mode}.bin`), FiltersEngine.merge(engines).serialize());
        presets[mode] = ids;
    }
    fs.writeFileSync(path.join(OUT, 'cosmetic', 'presets.json'), JSON.stringify(presets) + '\n');

    // Host index for the Inspector / statistics: which lists block a host outright (DNR block rules that only name
    // hosts). Lets the worker name a likely list for a blocked request without the feedback permission.
    // shield/hostindex.json: { lists: [id], hosts: { host: [list index] } }
    const index = { lists: catalog.map(c => c.id), hosts: {} };
    catalog.forEach((c, i) => {
        for (const r of JSON.parse(fs.readFileSync(path.join(OUT, 'rulesets', c.id + '.json'), 'utf8'))) {
            const keys = Object.keys(r.condition);
            if (r.action.type !== 'block' || !r.condition.requestDomains || keys.some(k => !['requestDomains', 'domainType', 'resourceTypes'].includes(k))) continue;
            for (const h of r.condition.requestDomains) if (!(index.hosts[h] ||= []).includes(i)) index.hosts[h].push(i);
        }
    });
    fs.writeFileSync(path.join(OUT, 'hostindex.json'), JSON.stringify(index));
    console.log(`shield/hostindex.json ${Object.keys(index.hosts).length} hosts`);

    // Runtime bundles (MPL-2.0 Ghostery code + MIT tldts; license comments kept at the end of each file).
    const common = { bundle: true, minify: false, target: 'es2022', legalComments: 'eof', absWorkingDir: HERE, logLevel: 'warning' };
    const banner = { js: '// Marquis Shield: generated by tools/shield/build_lists.mjs. Contains @ghostery/adblocker (MPL-2.0, https://github.com/ghostery/adblocker) and tldts (MIT).' };
    // Ghostery's fetch.js downloads lists and uBO's resources.json (scriptlet code) from GitHub. Marquis never calls it,
    // but the Chrome Web Store rejects a package that contains it as remotely hosted code, so it is swapped for stubs.
    const noRemoteFetch = { name: 'no-remote-fetch', setup(b) {
        b.onResolve({ filter: /^\.\.?\/fetch\.js$/ }, a => /[\\/]@ghostery[\\/]adblocker[\\/]/.test(a.importer) ? { path: 'fetch.js', namespace: 'no-remote-fetch' } : undefined);
        b.onLoad({ filter: /.*/, namespace: 'no-remote-fetch' }, () => ({ contents: "const off = () => Promise.reject(new Error('Marquis Shield downloads no lists at run time')); export const adsLists = [], adsAndTrackingLists = [], fullLists = []; export const fetchLists = off, fetchResources = off, fetchWithRetry = off;" }));
    } };
    await esbuild({ ...common, banner, format: 'iife', globalName: 'ShieldEngine', outfile: path.join(ROOT, 'scripts/shield_engine.js'), plugins: [noRemoteFetch],
        stdin: { contents: "export { FiltersEngine, NetworkFilter, parseFilters } from '@ghostery/adblocker'; export { getDomain } from 'tldts-experimental';", resolveDir: HERE } });
    await esbuild({ ...common, banner, format: 'iife', entryPoints: [path.join(HERE, 'content.js')], outfile: path.join(ROOT, 'scripts/shield_content.js') });
    for (const f of ['shield_engine.js', 'shield_content.js']) console.log(`scripts/${f} ${fs.statSync(path.join(ROOT, 'scripts', f)).size} bytes`);
}

main().catch(err => { console.error(err.message); process.exitCode = 1; });
