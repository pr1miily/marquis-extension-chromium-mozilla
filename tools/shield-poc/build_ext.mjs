// Builds the PoC test extension in ./ext: engine bundle + serialized engine + DNR rulesets + manifest.
// node build_ext.mjs <listsDir>
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import { FiltersEngine } from '@ghostery/adblocker';

const lists = process.argv[2];
const EXT = path.resolve('ext');
fs.mkdirSync(EXT, { recursive: true });

// 1. Engine bundle (IIFE global for importScripts in a classic SW / Firefox event page).
await build({ stdin: { contents: "export { FiltersEngine, Request } from '@ghostery/adblocker';", resolveDir: '.' },
    bundle: true, minify: true, format: 'iife', globalName: 'ShieldEngine', outfile: path.join(EXT, 'engine.js'), target: 'es2022' });

// 2. Serialized engine for cosmetics (network blocking is DNR's job; engine kept for cosmetics + explain).
const STANDARD = ['easylist.txt', 'easyprivacy.txt', 'ubo-filters.txt', 'ubo-privacy.txt', 'ubo-badware.txt',
    'ubo-unbreak.txt', 'ubo-quick-fixes.txt', 'ubo-resource-abuse.txt'];
const custom = 'news.test##.news-test-sponsored\n';
const engine = FiltersEngine.parse(STANDARD.map(f => fs.readFileSync(path.join(lists, f), 'utf8')).join('\n') + '\n' + custom,
    { loadCosmeticFilters: true, loadNetworkFilters: true });
fs.writeFileSync(path.join(EXT, 'engine.bin'), engine.serialize());

// 3. DNR static rulesets (converted + folded earlier).
const opt = (f) => JSON.parse(fs.readFileSync(path.join('rulesets_opt', f), 'utf8'));
const renumber = (rules) => rules.map((r, i) => ({ ...r, id: i + 1 }));
const sets = {
    easylist: opt('easylist.json'),
    easyprivacy: opt('easyprivacy.json'),
    ubo_core: renumber(['ubo-filters', 'ubo-privacy', 'ubo-badware', 'ubo-unbreak', 'ubo-quick-fixes', 'ubo-resource-abuse']
        .flatMap(n => opt(n + '.json'))),
    adguard_base: opt('adguard-base.json'), fanboy_annoyance: opt('fanboy-annoyance.json'), easylist_cookie: opt('easylist-cookie.json'),
};
fs.mkdirSync(path.join(EXT, 'rulesets'), { recursive: true });
for (const [id, rules] of Object.entries(sets)) fs.writeFileSync(path.join(EXT, 'rulesets', id + '.json'), JSON.stringify(rules));

// 4. Manifest valid for Chrome (service_worker) and Firefox (scripts); each ignores the other key.
fs.writeFileSync(path.join(EXT, 'manifest.json'), JSON.stringify({
    manifest_version: 3, name: 'Shield PoC', version: '0.0.1',
    permissions: ['declarativeNetRequest', 'declarativeNetRequestFeedback', 'webRequest', 'webNavigation', 'scripting', 'tabs', 'storage'],
    host_permissions: ['<all_urls>'],
    background: { service_worker: 'background.js', scripts: ['engine.js', 'background.js'] },
    declarative_net_request: { rule_resources: Object.keys(sets).map(id => ({ id, enabled: false, path: `rulesets/${id}.json` })) },
    web_accessible_resources: [{ resources: ['blocked.html'], matches: ['<all_urls>'] }],
    content_scripts: [{ matches: ['http://*/*', 'https://*/*'], js: ['cosmetic_cs.js'], run_at: 'document_end', all_frames: true }],
    browser_specific_settings: { gecko: { id: 'shield-poc@marquis.test', strict_min_version: '140.0' } },
}, null, 1));
for (const [id, rules] of Object.entries(sets)) console.log(id, rules.length, 'rules');
console.log('engine.js', fs.statSync(path.join(EXT, 'engine.js')).size, 'B; engine.bin', fs.statSync(path.join(EXT, 'engine.bin')).size, 'B');
