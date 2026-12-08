// Builds shield/trackers.json, the local data Shield uses to name the company or service behind a blocked domain.
// Source: AdGuard companiesdb (https://github.com/AdguardTeam/companiesdb), CC BY-SA 4.0. Run before a release:
//   cd tools/shield && npm run trackers            download dist/trackers.json and dist/companies.json, write
//   npm run trackers:offline                       reuse tools/shield/cache/companiesdb (no network)
// Output (shipped; the extension never fetches it from the network):
//   { source, url, license, updated, services: [[name, category, company|null]], domains: { domain: service index } }
//   category is AdGuard's category name (advertising, site_analytics, social_media, cdn, ...); ShieldCore maps it to
//   the label Shield shows. company is the company's name when AdGuard records one.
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

const out = {
    source: 'AdGuard companiesdb', url: 'https://github.com/AdguardTeam/companiesdb', license: 'CC BY-SA 4.0',
    updated: trackers.timeUpdated || null, services, domains,
};
fs.writeFileSync(OUT, JSON.stringify(out));
console.log(`shield/trackers.json: ${services.length} services, ${count(domains)} domains, ${(fs.statSync(OUT).size / 1024).toFixed(0)} KB (data from ${out.updated})`);
