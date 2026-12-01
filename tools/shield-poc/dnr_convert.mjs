// Stage 1 PoC: build-time list -> DNR static ruleset conversion with @adguard/dnr-converter (GPL tool, not shipped).
// node dnr_convert.mjs <listsDir> <outDir>
import fs from 'node:fs';
import path from 'node:path';
import { Filter, FilterConverter } from '@adguard/dnr-converter';

const [dir, out] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const LISTS = ['easylist.txt', 'easyprivacy.txt', 'peterlowe.txt', 'ubo-filters.txt', 'ubo-privacy.txt', 'ubo-badware.txt',
    'ubo-unbreak.txt', 'ubo-quick-fixes.txt', 'ubo-resource-abuse.txt', 'adguard-base.txt', 'adguard-tracking.txt',
    'adguard-annoyances.txt', 'adguard-cookies.txt', 'easylist-cookie.txt', 'fanboy-annoyance.txt', 'fanboy-social.txt',
    'urlhaus.txt', 'easylist-germany.txt'];
const converter = new FilterConverter();
const rows = [];
for (const [i, f] of LISTS.entries()) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    const t0 = performance.now();
    const [{ ruleset, errors, limitations }] = await converter.convert([new Filter(i + 1, text)],
        { resourcesPath: '/shield/redirects' });
    const ms = performance.now() - t0;
    const rules = ruleset.getDeclarativeRules();
    const actions = {};
    for (const r of rules) actions[r.action.type] = (actions[r.action.type] || 0) + 1;
    fs.writeFileSync(path.join(out, f.replace('.txt', '.json')), JSON.stringify(rules));
    rows.push({ list: f, dnr: rules.length, safe: ruleset.getSafeRulesCount(), unsafe: ruleset.getUnsafeRulesCount(),
        regex: ruleset.getRegexpRulesCount(), errors: errors.length, limits: limitations.length,
        block: actions.block || 0, allow: (actions.allow || 0) + (actions.allowAllRequests || 0),
        redirect: actions.redirect || 0, modifyHeaders: actions.modifyHeaders || 0, ms: Math.round(ms),
        kb: Math.round(fs.statSync(path.join(out, f.replace('.txt', '.json'))).size / 1024) });
    if (f === 'easylist.txt') {
        const kinds = {};
        for (const e of errors) { const k = String(e.message || e).replace(/".*?"/g, '"…"').slice(0, 70); kinds[k] = (kinds[k] || 0) + 1; }
        console.log('easylist conversion errors by kind:', Object.entries(kinds).sort((a, b) => b[1] - a[1]).slice(0, 8));
    }
}
console.table(rows);
// Priorities the converter assigns: needed to place Shield in a band below access-blocking rules.
const pri = new Set();
for (const f of fs.readdirSync(out)) for (const r of JSON.parse(fs.readFileSync(path.join(out, f), 'utf8'))) pri.add(r.priority ?? 1);
console.log('priorities used:', [...pri].sort((a, b) => a - b).slice(0, 20), 'max', Math.max(...pri));
