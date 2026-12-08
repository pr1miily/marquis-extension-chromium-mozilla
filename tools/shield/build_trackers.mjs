// Builds shield/trackers.json, the local data Shield uses to name the company or service behind a blocked domain.
// Source: AdGuard companiesdb (https://github.com/AdguardTeam/companiesdb), CC BY-SA 4.0. Run before a release:
//   cd tools/shield && npm run trackers            download dist/trackers.json and dist/companies.json, write
//   npm run trackers:offline                       reuse tools/shield/cache/companiesdb (no network)
// Output (shipped; the extension never fetches it from the network):
//   { source, url, license, updated, services: [[name, category, company|null]], domains: { domain: service index } }
//   category is AdGuard's category name (advertising, site_analytics, social_media, cdn, ...) or a Marquis purpose
//   from tracker_overrides.json (diagnostics, security, fingerprinting, cross_site, consent); ShieldCore.purposeOf maps
//   it to the purpose Shield shows. company is the company's name when AdGuard records one.
// A download that fails validation keeps the previous shield/trackers.json and the build stops.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CACHE = path.join(HERE, 'cache', 'companiesdb');
const OUT = path.join(HERE, '..', '..', 'shield', 'trackers.json');
const BASE = 'https://raw.githubusercontent.com/AdguardTeam/companiesdb/main/dist/';
const offline = process.argv.includes('--offline');

async function load(name) {
    const file = path.join(CACHE, name);
    if (!offline) {
        const res = await fetch(BASE + name);
        if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
        fs.mkdirSync(CACHE, { recursive: true });
        fs.writeFileSync(file, await res.text());
    }
    return JSON.parse(fs.readFileSync(file, 'utf8'));
}

const trackers = await load('trackers.json');
const companies = await load('companies.json');
const count = (o) => Object.keys(o || {}).length;
if (count(trackers.trackers) < 1000 || count(trackers.trackerDomains) < 2000 || count(trackers.categories) < 10 || count(companies.companies) < 500) {
    throw new Error('companiesdb looks incomplete; shield/trackers.json left as it was');
}

const services = [];
const index = new Map();
const domains = {};
for (const [domain, id] of Object.entries(trackers.trackerDomains).sort(([a], [b]) => a.localeCompare(b))) {
    const t = trackers.trackers[id];
    const host = domain.toLowerCase().replace(/\.$/, '');
    if (!t || !t.name || !/^[a-z0-9.-]+$/.test(host)) continue;
    if (!index.has(id)) {
        const company = t.companyId && companies.companies[t.companyId];
        index.set(id, services.length);
        services.push([t.name, trackers.categories[t.categoryId] || 'unknown', company && company.name ? company.name : null]);
    }
    domains[host] = index.get(id);
}

// Marquis purpose corrections (tracker_overrides.json): each entry sets the category of its domains and of every
// AdGuard domain under them (longest match wins), and adds the domains AdGuard lacks. Name and company replace
// AdGuard's only when the entry gives them. Services that end up identical share one index.
const overrides = JSON.parse(fs.readFileSync(path.join(HERE, 'tracker_overrides.json'), 'utf8')).services;
const MARQUIS_CATEGORIES = ['diagnostics', 'security', 'fingerprinting', 'cross_site', 'consent'];
const byDomain = new Map();
for (const o of overrides) {
    if (!MARQUIS_CATEGORIES.includes(o.category) && !Object.values(trackers.categories).includes(o.category)) throw new Error(`tracker_overrides.json: unknown category ${o.category}`);
    for (const d of o.domains) {
        if (!/^[a-z0-9.-]+$/.test(d) || byDomain.has(d)) throw new Error(`tracker_overrides.json: bad or repeated domain ${d}`);
        byDomain.set(d, o);
    }
}
const overrideFor = (host) => {
    const labels = host.split('.');
    for (let i = 0; i < labels.length - 1; i++) { const o = byDomain.get(labels.slice(i).join('.')); if (o) return o; }
    return null;
};
const tuples = new Map(services.map((s, i) => [JSON.stringify(s), i]));
const indexOf = (s) => {
    const key = JSON.stringify(s);
    if (!tuples.has(key)) { tuples.set(key, services.length); services.push(s); }
    return tuples.get(key);
};
let corrected = 0;
for (const host of new Set([...Object.keys(domains), ...byDomain.keys()])) {
    const o = overrideFor(host);
    if (!o) continue;
    const [name, , company] = host in domains ? services[domains[host]] : [null, null, null];
    domains[host] = indexOf([o.name || name, o.category, o.company !== undefined ? o.company : company]);
    corrected++;
}
// Drop services no domain points at any more, and renumber.
const used = new Set(Object.values(domains));
const renumber = [], kept = [];
services.forEach((s, i) => { if (used.has(i)) { renumber[i] = kept.length; kept.push(s); } });
for (const host of Object.keys(domains)) domains[host] = renumber[domains[host]];
const sorted = Object.fromEntries(Object.entries(domains).sort(([a], [b]) => a.localeCompare(b)));

const out = {
    source: 'AdGuard companiesdb, with Marquis purpose corrections (tools/shield/tracker_overrides.json)',
    url: 'https://github.com/AdguardTeam/companiesdb', license: 'CC BY-SA 4.0',
    updated: trackers.timeUpdated || null, services: kept, domains: sorted,
};
console.log(`${corrected} domains corrected from tracker_overrides.json`);
fs.writeFileSync(OUT, JSON.stringify(out));
console.log(`shield/trackers.json: ${kept.length} services, ${count(domains)} domains, ${(fs.statSync(OUT).size / 1024).toFixed(0)} KB (data from ${out.updated})`);
