// Downloads the candidate filter lists the PoC measures. Data only: nothing here is executed.
// node fetch_lists.mjs <outDir>
import fs from 'node:fs';
import path from 'node:path';

const LISTS = {
    'easylist.txt': 'https://easylist.to/easylist/easylist.txt',
    'easyprivacy.txt': 'https://easylist.to/easylist/easyprivacy.txt',
    'peterlowe.txt': 'https://pgl.yoyo.org/adservers/serverlist.php?hostformat=adblockplus&showintro=1&mimetype=plaintext',
    'ubo-filters.txt': 'https://ublockorigin.github.io/uAssets/filters/filters.txt',
    'ubo-privacy.txt': 'https://ublockorigin.github.io/uAssets/filters/privacy.txt',
    'ubo-badware.txt': 'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/badware.txt',
    'ubo-unbreak.txt': 'https://ublockorigin.github.io/uAssets/filters/unbreak.txt',
    'ubo-quick-fixes.txt': 'https://ublockorigin.github.io/uAssets/filters/quick-fixes.txt',
    'ubo-resource-abuse.txt': 'https://ublockorigin.github.io/uAssets/filters/resource-abuse.txt',
    'adguard-base.txt': 'https://filters.adtidy.org/extension/ublock/filters/2_without_easylist.txt',
    'adguard-tracking.txt': 'https://filters.adtidy.org/extension/ublock/filters/3.txt',
    'adguard-annoyances.txt': 'https://filters.adtidy.org/extension/ublock/filters/14.txt',
    'adguard-cookies.txt': 'https://filters.adtidy.org/extension/ublock/filters/18.txt',
    'adguard-mobile.txt': 'https://filters.adtidy.org/extension/ublock/filters/11.txt',
    'easylist-cookie.txt': 'https://secure.fanboy.co.nz/fanboy-cookiemonster.txt',
    'fanboy-annoyance.txt': 'https://secure.fanboy.co.nz/fanboy-annoyance.txt',
    'fanboy-social.txt': 'https://easylist.to/easylist/fanboy-social.txt',
    'urlhaus.txt': 'https://malware-filter.gitlab.io/malware-filter/urlhaus-filter-ag-online.txt',
    'easylist-germany.txt': 'https://easylist.to/easylistgermany/easylistgermany.txt',
};

const out = process.argv[2] || 'lists';
fs.mkdirSync(out, { recursive: true });
for (const [name, url] of Object.entries(LISTS)) {
    const res = await fetch(url);
    const text = await res.text();
    // A list starts with a comment or "[Adblock" header; an HTML error page means the download failed.
    if (!res.ok || /^\s*<(!doctype|html)/i.test(text)) { console.error(`FAIL ${name}: HTTP ${res.status}`); continue; }
    fs.writeFileSync(path.join(out, name), text);
    console.log(`${name.padEnd(26)} ${text.length.toString().padStart(9)} chars`);
}
