// Stage 1 PoC: fold pure "||host^" rules with identical other conditions into one requestDomains rule.
// Same match semantics: both match the host and its subdomains. Measures whether Standard fits Chrome's
// guaranteed 30,000 static rules. node dnr_optimize.mjs <rulesetsDir> <outDir>
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';

const HOST_ONLY = /^\|\|([a-z0-9.-]+)\^$/;

export function optimize(rules) {
    const groups = new Map();
    const out = [];
    for (const r of rules) {
        const m = typeof r.condition.urlFilter === 'string' && HOST_ONLY.exec(r.condition.urlFilter);
        const foldable = m && !r.condition.requestDomains && !r.condition.isUrlFilterCaseSensitive &&
            ['block', 'allow'].includes(r.action.type);
        if (!foldable) { out.push(r); continue; }
        const { urlFilter, ...rest } = r.condition;
        const key = JSON.stringify([r.priority ?? 1, r.action, rest]);
        if (!groups.has(key)) groups.set(key, { priority: r.priority ?? 1, action: r.action, condition: rest, hosts: [] });
        groups.get(key).hosts.push(m[1]);
    }
    for (const g of groups.values()) {
        // Lazy: no subdomain de-duplication (a.b.com under b.com); harmless, only a little larger.
        out.push({ priority: g.priority, action: g.action, condition: { ...g.condition, requestDomains: [...new Set(g.hosts)] } });
    }
    return out.map((r, i) => ({ ...r, id: i + 1 }));
}

// Self-check on a tiny synthetic input.
const sample = optimize([
    { id: 1, action: { type: 'block' }, condition: { urlFilter: '||ads.example^' } },
    { id: 2, action: { type: 'block' }, condition: { urlFilter: '||track.example^' } },
    { id: 3, action: { type: 'block' }, condition: { urlFilter: '||x.example^', domainType: 'thirdParty' } },
    { id: 4, action: { type: 'block' }, condition: { urlFilter: '/banner/*' } },
]);
assert.equal(sample.length, 3);
assert.deepEqual(sample.find(r => r.condition.requestDomains?.length === 2).condition.requestDomains, ['ads.example', 'track.example']);

const [dir, out] = process.argv.slice(2);
if (dir) {
    fs.mkdirSync(out, { recursive: true });
    const rows = [];
    for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort()) {
        const rules = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        const opt = optimize(rules);
        fs.writeFileSync(path.join(out, f), JSON.stringify(opt));
        rows.push({ ruleset: f, before: rules.length, after: opt.length, kb: Math.round(fs.statSync(path.join(out, f)).size / 1024) });
    }
    console.table(rows);
}
