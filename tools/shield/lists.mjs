// Marquis Shield filter-list catalog: what build_lists.mjs downloads, converts and ships.
// Order matters: when a browser runs out of static-rule room (Firefox: 30,000), lists later in this order are
// the ones skipped. Standard lists come first, then Aggressive additions by value.
//   header   expected "! Title:" text; the build fails if a download does not carry it (wrong file / error page)
//   license  the license Marquis uses the list under; `licenseLine` must match the list's own header
//   ship     'source' = GPL-only list: its source text ships next to the converted ruleset (GPL-3.0 section 6)
const EASYLIST_LICENCE = /easylist\.to\/pages\/licence\.html/;
const EASYLIST = { license: 'CC BY-SA 3.0 (dual-licensed GPL-3.0+ / CC BY-SA 3.0+; used under CC BY-SA)',
    licenseUrl: 'https://easylist.to/pages/licence.html', licenseLine: EASYLIST_LICENCE, attribution: 'The EasyList authors (https://easylist.to/)' };
const UBO = { license: 'GPL-3.0', licenseUrl: 'https://github.com/uBlockOrigin/uAssets/blob/master/LICENSE',
    licenseLine: /uBlockOrigin\/uAssets\/blob\/master\/LICENSE/, attribution: 'uBlock Origin filter authors (https://github.com/uBlockOrigin/uAssets)', ship: 'source' };
const ADGUARD = { license: 'GPL-3.0', licenseUrl: 'https://github.com/AdguardTeam/AdguardFilters/blob/master/LICENSE',
    licenseLine: /AdguardTeam\/AdguardFilters\/blob\/master\/LICENSE/, attribution: 'AdGuard filter authors (https://github.com/AdguardTeam/AdguardFilters)', ship: 'source' };
const FANBOY_CC_BY = { license: 'CC BY 3.0', licenseUrl: 'http://creativecommons.org/licenses/by/3.0/',
    licenseLine: /creativecommons\.org\/licenses\/by\/3\.0/, attribution: 'Fanboy and the EasyList authors (https://easylist.to/)' };

const STD = ['standard', 'aggressive'];
const AGG = ['aggressive'];
const UBO_ASSETS = 'https://ublockorigin.github.io/uAssets/filters/';

export const LISTS = [
    { id: 'shield_easylist', name: 'EasyList', category: 'ads', modes: STD, header: 'EasyList',
        url: 'https://easylist.to/easylist/easylist.txt', description: 'Main advertising list.', ...EASYLIST },
    { id: 'shield_easyprivacy', name: 'EasyPrivacy', category: 'privacy', modes: STD, header: 'EasyPrivacy',
        url: 'https://easylist.to/easylist/easyprivacy.txt', description: 'Trackers, analytics and tracking pixels.', ...EASYLIST },
    { id: 'shield_ubo_filters', name: 'uBlock filters', category: 'ads', modes: STD, header: 'uBlock filters',
        url: UBO_ASSETS + 'filters.txt', description: 'Fixes and additions on top of EasyList.', ...UBO },
    { id: 'shield_ubo_privacy', name: 'uBlock filters - Privacy', category: 'privacy', modes: STD, header: 'uBlock filters – Privacy',
        url: UBO_ASSETS + 'privacy.txt', description: 'Extra tracker and tracking-redirect protection.', ...UBO },
    { id: 'shield_ubo_badware', name: 'uBlock filters - Badware risks', category: 'malware', modes: STD, header: 'uBlock₀ filters – Badware risks',
        url: 'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/badware.txt', description: 'Sites known to push adware, scams or malware.', ...UBO },
    { id: 'shield_ubo_unbreak', name: 'uBlock filters - Unbreak', category: 'compatibility', modes: STD, header: 'uBlock filters – Unbreak',
        url: UBO_ASSETS + 'unbreak.txt', description: 'Exceptions that keep sites working when other lists over-block.', ...UBO },
    { id: 'shield_ubo_quick_fixes', name: 'uBlock filters - Quick fixes', category: 'ads', modes: STD, header: 'uBlock₀ filters – Quick fixes',
        url: UBO_ASSETS + 'quick-fixes.txt', description: 'Short-lived fixes for current site changes.', ...UBO },
    { id: 'shield_ubo_resource_abuse', name: 'uBlock filters - Resource abuse', category: 'malware', modes: STD, header: 'uBlock filters – Resource abuse',
        url: UBO_ASSETS + 'resource-abuse.txt', description: 'Cryptominers and other resource abuse.', ...UBO },

    { id: 'shield_adguard_base', name: 'AdGuard Base', category: 'ads', modes: AGG, header: 'AdGuard Base filter',
        url: 'https://filters.adtidy.org/extension/ublock/filters/2_without_easylist.txt', description: 'Broader ad blocking, including some first-party ads.', ...ADGUARD },
    { id: 'shield_easylist_cookie', name: 'EasyList Cookie', category: 'cookies', modes: AGG, header: 'Easylist Cookie List',
        url: 'https://secure.fanboy.co.nz/fanboy-cookiemonster.txt', description: 'Hides cookie and consent notices. Does not accept or refuse cookies for you.', ...FANBOY_CC_BY },
    { id: 'shield_fanboy_annoyance', name: "Fanboy's Annoyance", category: 'annoyances', modes: AGG, header: "Fanboy's Annoyance List",
        url: 'https://secure.fanboy.co.nz/fanboy-annoyance.txt', description: 'Pop-ups, newsletter prompts, floating banners.', ...FANBOY_CC_BY },

    { id: 'shield_fanboy_social', name: "Fanboy's Social", category: 'annoyances', modes: [], header: "Fanboy's Social Blocking List",
        url: 'https://easylist.to/easylist/fanboy-social.txt', description: 'Social media buttons and widgets.', ...EASYLIST },
    { id: 'shield_adguard_annoyances', name: 'AdGuard Annoyances', category: 'annoyances', modes: [], header: 'AdGuard Annoyances filter',
        url: 'https://filters.adtidy.org/extension/ublock/filters/14.txt', description: 'Pop-ups, widgets, in-page prompts.', ...ADGUARD },
    { id: 'shield_adguard_cookies', name: 'AdGuard Cookie Notices', category: 'cookies', modes: [], header: 'AdGuard Cookie Notices filter',
        url: 'https://filters.adtidy.org/extension/ublock/filters/18.txt', description: 'Hides cookie notices. Does not accept or refuse cookies for you.', ...ADGUARD },
    { id: 'shield_easylist_germany', name: 'EasyList Germany', category: 'regional', region: 'de', modes: [], header: 'EasyList Germany',
        url: 'https://easylist.to/easylistgermany/easylistgermany.txt', description: 'German-language sites.', ...EASYLIST },
    { id: 'shield_easylist_italy', name: 'EasyList Italy', category: 'regional', region: 'it', modes: [], header: 'EasyList Italy',
        url: 'https://easylist-downloads.adblockplus.org/easylistitaly.txt', description: 'Italian-language sites.', ...EASYLIST },
    { id: 'shield_easylist_spanish', name: 'EasyList Spanish', category: 'regional', region: 'es', modes: [], header: 'EasyList Spanish',
        url: 'https://easylist-downloads.adblockplus.org/easylistspanish.txt', description: 'Spanish-language sites.', ...EASYLIST },
    { id: 'shield_easylist_dutch', name: 'EasyList Dutch', category: 'regional', region: 'nl', modes: [], header: 'EasyList Dutch',
        url: 'https://easylist-downloads.adblockplus.org/easylistdutch.txt', description: 'Dutch-language sites.', ...EASYLIST },
    { id: 'shield_easylist_china', name: 'EasyList China', category: 'regional', region: 'zh', modes: [], header: 'EasyList China',
        url: 'https://easylist-downloads.adblockplus.org/easylistchina.txt', description: 'Chinese-language sites.', ...EASYLIST },
];
