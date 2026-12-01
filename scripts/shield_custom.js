// Marquis Shield custom filters: the user's own rules (local shieldCustomRules, text) and filter lists they
// subscribed to (local shieldSubscriptions). Loaded by background.js after scripts/shield_engine.js.
//
// compile(sources, room) -> { network: [DNR rule], cosmetic: 'filter text', report: [line result] }
//   sources: [{ source: 'custom' | <subscription url>, text }]
//   room:    dynamic DNR rules Shield may still use (what does not fit is reported, not dropped silently)
// Ghostery parses each filter (syntax, options, domains). DNR's urlFilter uses the same pattern syntax as filter
// lists, so the pattern is passed through as written; options are mapped one by one. Anything DNR or Marquis
// cannot do is reported with the reason, never half-applied.
//   report entry: { source, line, text, status, reason? }
//   status: network | cosmetic | comment | invalid | unsupported | duplicate | quota
//   reason on a network/cosmetic line = a warning (broad rule, conflicting exception), the rule still applies.
globalThis.ShieldCustom = globalThis.ShieldCustom || (() => {
    const TYPES = { fromScript: 'script', fromImage: 'image', fromStylesheet: 'stylesheet', fromXmlHttpRequest: 'xmlhttprequest',
        fromSubdocument: 'sub_frame', fromMedia: 'media', fromFont: 'font', fromWebsocket: 'websocket', fromPing: 'ping',
        fromObject: 'object', fromOther: 'other' };
    // uBO resource names for Marquis' neutral redirect files (shield/redirects).
    const REDIRECTS = { noopjs: 'noopjs.js', 'noop.js': 'noopjs.js', nooptext: 'nooptext.js', 'noop.txt': 'nooptext.js',
        noopcss: 'noopcss.css', 'noop.css': 'noopcss.css', noopjson: 'noopjson.json', 'noop.json': 'noopjson.json',
        noopframe: 'noopframe.html', 'noop.html': 'noopframe.html', '1x1.gif': '1x1-transparent.gif', '1x1-transparent.gif': '1x1-transparent.gif',
        '2x2.png': '2x2-transparent.png', '2x2-transparent.png': '2x2-transparent.png', '32x32.png': '32x32-transparent.png',
        noopmp3: 'noopmp3.mp3', 'noop-0.1s.mp3': 'noopmp3.mp3', noopmp4: 'noopmp4.mp4', 'noop-1s.mp4': 'noopmp4.mp4',
        noopvast2: 'noopvast02.xml', 'noop-vast2.xml': 'noopvast02.xml', noopvast3: 'noopvast03.xml', 'noop-vast3.xml': 'noopvast03.xml',
        noopvast4: 'noopvast04.xml', 'noop-vast4.xml': 'noopvast04.xml',
        'google-ima3': 'google-ima3.js', 'google-ima.js': 'google-ima3.js', 'google-ima3.js': 'google-ima3.js',
        'googletagservices_gpt.js': 'googletagservices-gpt.js', 'googletagservices-gpt.js': 'googletagservices-gpt.js', 'googletagservices-gpt': 'googletagservices-gpt.js',
        'googlesyndication_adsbygoogle.js': 'googlesyndication-adsbygoogle.js', 'googlesyndication-adsbygoogle.js': 'googlesyndication-adsbygoogle.js',
        'googlesyndication-adsbygoogle': 'googlesyndication-adsbygoogle.js', 'amazon_apstag.js': 'amazon-apstag.js', 'amazon-apstag.js': 'amazon-apstag.js',
        'amazon-apstag': 'amazon-apstag.js', 'prebid-ads.js': 'prebid-ads.js', 'prebid-ads': 'prebid-ads.js' };
    const UNSUPPORTED_OPTION = /\$(?:.*,)?\s*(csp|removeparam|replace|redirect-rule|header|permissions|denyallow|popunder|cname|to|method|uritransform|urltransform|ipaddress|badfilter)\b/;
    const HIDE_EXCEPTION = /^@@.*\$(?:[^,]*,)*(?:generichide|ghide|elemhide|ehide|specifichide|shide)(?:,|$)/;
    const COSMETIC = /#@?[?$%]?#/;
    const HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;

    function patternOf(raw, filter) {
        let s = raw.startsWith('@@') ? raw.slice(2) : raw;
        if (filter.isFullRegex()) return s.slice(0, s.lastIndexOf('/') + 1);
        const dollar = s.lastIndexOf('$');
        return dollar >= 0 ? s.slice(0, dollar) : s;
    }

    // One network filter -> DNR rule, or { reason } when it cannot be expressed.
    function networkRule(raw, filter) {
        const optionError = UNSUPPORTED_OPTION.exec(raw);
        if (optionError) return { reason: `$${optionError[1]} is not supported` };
        const pattern = patternOf(raw, filter);
        const condition = {};
        if (filter.isFullRegex()) {
            condition.regexFilter = pattern.slice(1, -1);
        } else if (pattern && pattern !== '*') {
            if (/[^\x20-\x7e]/.test(pattern)) return { reason: 'non-ASCII pattern' };
            condition.urlFilter = pattern;
        }
        if (filter.isCaseSensitive) condition.isUrlFilterCaseSensitive = true;
        const third = filter.thirdParty(), first = filter.firstParty();
        if (third !== first) condition.domainType = third ? 'thirdParty' : 'firstParty';
        const document = filter.fromDocument() && !filter.fromAny();
        if (!filter.fromAny()) {
            const types = Object.entries(TYPES).filter(([m]) => filter[m]()).map(([, t]) => t);
            if (filter.fromDocument()) types.push('main_frame');
            if (types.length) condition.resourceTypes = types;
        }
        const parts = filter.domains && filter.domains.parts;
        if (parts) {
            const all = parts.split('|').map(d => d.trim().toLowerCase()).filter(Boolean);
            const bad = all.find(d => !HOST.test(d.replace(/^~/, '')));
            if (bad) return { reason: `domain "${bad}" (wildcard or invalid) is not supported` };
            const yes = all.filter(d => !d.startsWith('~')), no = all.filter(d => d.startsWith('~')).map(d => d.slice(1));
            if (yes.length) condition.initiatorDomains = yes;
            if (no.length) condition.excludedInitiatorDomains = no;
        }
        let action;
        if (filter.isException()) {
            action = document ? { type: 'allowAllRequests' } : { type: 'allow' };
            if (document) condition.resourceTypes = ['main_frame', 'sub_frame'];
        } else if (filter.isRedirect()) {
            const file = REDIRECTS[filter.getRedirect()];
            if (!file) return { reason: `redirect resource "${filter.getRedirect()}" is not available` };
            action = { type: 'redirect', redirect: { extensionPath: `/shield/redirects/${file}` } };
        } else action = { type: 'block' };
        // Allow wins over block at equal priority; $important rises above both.
        const rule = { priority: filter.isImportant() ? 1000001 : 1, action, condition };
        const broad = action.type === 'block' && !condition.initiatorDomains && !condition.resourceTypes && !filter.isHostnameAnchor()
            && (condition.urlFilter || condition.regexFilter || '').replace(/[*^|]/g, '').length < 5;
        return { rule, warning: broad ? 'very broad: may block parts of many sites' : undefined };
    }

    function compile(sources, room) {
        const network = [], cosmetic = [], report = [];
        const seen = new Map();            // normalized line -> first report entry
        const patterns = new Map();         // pattern -> { block, allow } entries, for conflict warnings
        for (const { source, text } of sources) {
            String(text || '').split(/\r?\n/).forEach((rawLine, i) => {
                const raw = rawLine.trim();
                const entry = { source, line: i + 1, text: raw.slice(0, 300) };
                if (!raw || raw.startsWith('!') || raw.startsWith('[')) return;
                report.push(entry);
                if (seen.has(raw)) { Object.assign(entry, { status: 'duplicate', reason: `same as ${seen.get(raw).source} line ${seen.get(raw).line}` }); return; }
                seen.set(raw, entry);
                if (COSMETIC.test(raw)) {
                    if (/#@?#\+js\(|#%#/.test(raw)) { Object.assign(entry, { status: 'unsupported', reason: 'scriptlet filters only run from the built-in lists' }); return; }
                    const { cosmeticFilters } = ShieldEngine.parseFilters(raw, { loadNetworkFilters: false, loadCosmeticFilters: true, loadExtendedSelectors: true });
                    if (!cosmeticFilters.length) { Object.assign(entry, { status: 'invalid', reason: 'not a valid cosmetic filter' }); return; }
                    entry.status = 'cosmetic';
                    const generic = /^#@?#/.test(raw), selector = raw.replace(/^[^#]*#@?#/, '').trim();
                    if (generic && /^(\*|[a-z]+|body \*|html \*|div|span|a|img|section)$/i.test(selector)) entry.reason = 'very broad: hides this on every site';
                    cosmetic.push(raw);
                    return;
                }
                if (HIDE_EXCEPTION.test(raw)) { entry.status = 'cosmetic'; cosmetic.push(raw); return; }
                if (/\$(.*,)?\s*popup\b/.test(raw)) { Object.assign(entry, { status: 'unsupported', reason: '$popup is not supported' }); return; }
                let filter = null;
                try { filter = ShieldEngine.NetworkFilter.parse(raw, true); } catch { filter = null; }
                if (!filter) { Object.assign(entry, { status: 'invalid', reason: 'not a valid filter' }); return; }
                const { rule, reason, warning } = networkRule(raw, filter);
                if (!rule) { Object.assign(entry, { status: 'unsupported', reason }); return; }
                const key = JSON.stringify([rule.condition, rule.action.type === 'redirect' ? 'block' : rule.action.type]);
                const pair = JSON.stringify(rule.condition);
                const p = patterns.get(pair) || {};
                const kind = rule.action.type.startsWith('allow') ? 'allow' : 'block';
                const other = p[kind === 'allow' ? 'block' : 'allow'];
                if (other) entry.reason = `conflicts with ${other.source} line ${other.line}`;
                p[kind] = p[kind] || entry;
                patterns.set(pair, p);
                if (seen.has(key)) { Object.assign(entry, { status: 'duplicate', reason: `same rule as ${seen.get(key).source} line ${seen.get(key).line}` }); return; }
                seen.set(key, entry);
                if (network.length >= room) { Object.assign(entry, { status: 'quota', reason: `no room: this browser leaves Shield ${room} custom network rules` }); return; }
                entry.status = 'network';
                if (warning && !entry.reason) entry.reason = warning;
                network.push(rule);
            });
        }
        return { network, cosmetic: cosmetic.join('\n'), report };
    }

    return { compile, networkRule, REDIRECTS };
})();
