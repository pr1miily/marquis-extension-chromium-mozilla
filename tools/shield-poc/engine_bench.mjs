// Stage 1 PoC: what the Ghostery engine accepts from each list, how fast, how big.
// node engine_bench.mjs <listsDir>
import fs from 'node:fs';
import path from 'node:path';
import { FiltersEngine, parseFilters, Request } from '@ghostery/adblocker';

const dir = process.argv[2];
const files = fs.readdirSync(dir).filter(f => f.endsWith('.txt')).sort();
const rows = [];
for (const f of files) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    const t0 = performance.now();
    const { networkFilters, cosmeticFilters, notSupportedFilters } =
        parseFilters(text, { loadNetworkFilters: true, loadCosmeticFilters: true, debug: false });
    const ms = performance.now() - t0;
    const lines = text.split('\n').filter(l => l.trim() && !l.startsWith('!') && !l.startsWith('[')).length;
    rows.push({ list: f, rules: lines, network: networkFilters.length, cosmetic: cosmeticFilters.length,
        scriptlet: cosmeticFilters.filter(c => c.isScriptInject()).length,
        procedural: cosmeticFilters.filter(c => c.isExtended()).length,
        unsupported: notSupportedFilters.length, parseMs: Math.round(ms) });
}
console.table(rows);

// Engine built from the proposed Standard set; serialized size + match speed.
const STANDARD = ['easylist.txt', 'easyprivacy.txt', 'ubo-filters.txt', 'ubo-privacy.txt', 'ubo-badware.txt',
    'ubo-unbreak.txt', 'ubo-quick-fixes.txt', 'ubo-resource-abuse.txt'];
const text = STANDARD.map(f => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
const m0 = process.memoryUsage().heapUsed;
let t0 = performance.now();
const engine = FiltersEngine.parse(text, { loadCosmeticFilters: true, loadExtendedSelectors: true });
const buildMs = performance.now() - t0;
const resources = fs.readFileSync(path.join(dir, 'ubo-resources.json'), 'utf8');
engine.updateResources(resources, 'poc');
const heapMb = (process.memoryUsage().heapUsed - m0) / 1048576;
t0 = performance.now();
const buf = engine.serialize();
const serMs = performance.now() - t0;
t0 = performance.now();
FiltersEngine.deserialize(buf);
const deserMs = performance.now() - t0;
console.log(`Standard engine: build ${Math.round(buildMs)} ms, heap +${heapMb.toFixed(1)} MB, serialized ${(buf.length / 1048576).toFixed(2)} MB, serialize ${Math.round(serMs)} ms, deserialize ${Math.round(deserMs)} ms`);

// Match checks on a fixed corpus (expected verdicts written by hand, not taken from the engine).
const corpus = [
    ['https://securepubads.g.doubleclick.net/tag/js/gpt.js', 'https://news.example/', 'script', true],
    ['https://www.google-analytics.com/analytics.js', 'https://shop.example/', 'script', true],
    ['https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js', 'https://blog.example/', 'script', true],
    ['https://connect.facebook.net/en_US/fbevents.js', 'https://shop.example/', 'script', true],
    ['https://imasdk.googleapis.com/js/sdkloader/ima3.js', 'https://video.example/', 'script', true],
    ['https://cdn.jsdelivr.net/npm/bootstrap@5/dist/js/bootstrap.min.js', 'https://site.example/', 'script', false],
    ['https://fonts.googleapis.com/css2?family=Inter', 'https://site.example/', 'stylesheet', false],
    ['https://www.youtube.com/watch?v=abc', 'https://www.youtube.com/', 'main_frame', false],
    ['https://i.ytimg.com/vi/abc/hqdefault.jpg', 'https://www.youtube.com/', 'image', false],
    ['https://www.google.com/recaptcha/api.js', 'https://login.example/', 'script', false],
];
let ok = 0;
t0 = performance.now();
for (const [url, sourceUrl, type, expect] of corpus) {
    const r = engine.match(Request.fromRawDetails({ url, sourceUrl, type }));
    if (!!r.match === expect) ok++;
    else console.log(`MISMATCH ${url}: expected ${expect}, got ${!!r.match} via ${r.filter ? r.filter.toString() : '-'}`);
}
console.log(`Corpus: ${ok}/${corpus.length} as expected, ${((performance.now() - t0) / corpus.length).toFixed(3)} ms/match`);

// Cosmetic + scriptlet output for a page, i.e. what a content script would receive.
const cos = engine.getCosmeticsFilters({ url: 'https://www.youtube.com/watch?v=x', hostname: 'www.youtube.com', domain: 'youtube.com',
    getBaseRules: true, getInjectionRules: true, getExtendedRules: true, getRulesFromHostname: true, getRulesFromDOM: false });
console.log(`youtube.com cosmetics: styles ${cos.styles.length} chars, scripts ${cos.scripts.length}, extended ${cos.extended.length}`);
console.log(`resources.json scriptlets: ${JSON.parse(resources).scriptlets?.length ?? '?'}`);
