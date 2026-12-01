// Self-test for scripts/shield_custom.js (custom filters -> DNR rules + cosmetic text + per-line report), run
// with the real Ghostery bundle scripts/shield_engine.js:   node tests/shield_custom.selftest.js
const fs = require('fs'), path = require('path'), vm = require('vm');
const root = path.resolve(__dirname, '..');
const context = vm.createContext({ console, TextEncoder, TextDecoder, URL });
context.globalThis = context;
for (const f of ['scripts/shield_engine.js', 'scripts/shield_custom.js']) vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), context, { filename: f });
const { compile } = context.ShieldCustom;

let failed = 0;
const check = (name, ok, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : '  ' + JSON.stringify(detail)}`); if (!ok) failed++; };
const plain = (v) => JSON.parse(JSON.stringify(v));

const custom = [
    '! comment',
    '||ads.example^$script,third-party,domain=news.test|~live.news.test',
    '@@||cdn.example/lib.js$important',
    '/banner[0-9]+\\.gif/$image',
    '||x.test^$popup',
    '||x.test^$csp=script-src none',
    '||track.test^$redirect=noopjs',
    '||track2.test^$redirect=fingerprintjs2',
    '||ads.example^$script,third-party,domain=news.test|~live.news.test',
    '||ent.test^$domain=example.*',
    'news.test##.sponsored',
    '##div',
    'news.test##+js(set, x, true)',
    '@@||news.test^$generichide',
    '||ok.test^',
    '@@||ok.test^',
    'ad',
    'not a filter ##[',
].join('\n');
const out = plain(compile([{ source: 'custom', text: custom }, { source: 'https://list.test/l.txt', text: '||ok.test^\n||more.test^' }], 1000));
const byLine = (n, src = 'custom') => out.report.find(r => r.source === src && r.line === n) || {};

check('comments are not reported', !out.report.some(r => r.text.startsWith('!')));
const r2 = out.network[0];
check('block rule: pattern, types, party, domains', r2 && r2.action.type === 'block' && r2.condition.urlFilter === '||ads.example^'
    && r2.condition.resourceTypes.join() === 'script' && r2.condition.domainType === 'thirdParty'
    && r2.condition.initiatorDomains.join() === 'news.test' && r2.condition.excludedInitiatorDomains.join() === 'live.news.test', r2);
const r3 = out.network[1];
check('exception + $important: allow above important', r3.action.type === 'allow' && r3.priority === 1000001 && r3.condition.urlFilter === '||cdn.example/lib.js', r3);
const r4 = out.network[2];
check('regex filter -> regexFilter', r4.condition.regexFilter === 'banner[0-9]+\\.gif' && r4.condition.resourceTypes.join() === 'image', r4);
check('$popup unsupported, with reason', byLine(5).status === 'unsupported' && /popup/.test(byLine(5).reason), byLine(5));
check('$csp unsupported, with reason', byLine(6).status === 'unsupported' && /csp/.test(byLine(6).reason), byLine(6));
check('neutral redirect mapped to Marquis file', out.network.some(r => r.action.type === 'redirect' && r.action.redirect.extensionPath === '/shield/redirects/noopjs.js'));
// Stand-ins Marquis does not ship stay unsupported (GPT, AdSense, apstag and prebid-ads have Marquis files since Shield 2.0).
check('surrogate redirect unsupported', byLine(8).status === 'unsupported' && /fingerprintjs2/.test(byLine(8).reason), byLine(8));
const sdk = plain(compile([{ source: 'custom', text: ['||g.test^$redirect=googletagservices_gpt.js', '||a.test^$redirect=amazon-apstag.js'].join('\n') }], 10));
check('Marquis ad-SDK stand-ins mapped (uBO and AdGuard names)', sdk.network.map(r => r.action.redirect && r.action.redirect.extensionPath).join() === '/shield/redirects/googletagservices-gpt.js,/shield/redirects/amazon-apstag.js', sdk.network);
check('exact duplicate line reported', byLine(9).status === 'duplicate' && /line 2/.test(byLine(9).reason), byLine(9));
check('wildcard domain unsupported', byLine(10).status === 'unsupported' && /example\.\*/.test(byLine(10).reason), byLine(10));
check('site cosmetic filter kept', byLine(11).status === 'cosmetic' && out.cosmetic.includes('news.test##.sponsored'), byLine(11));
check('generic tag-only hiding warned as broad', byLine(12).status === 'cosmetic' && /broad/.test(byLine(12).reason), byLine(12));
check('custom scriptlet unsupported', byLine(13).status === 'unsupported' && /scriptlet/.test(byLine(13).reason), byLine(13));
check('$generichide exception goes to the cosmetic engine', byLine(14).status === 'cosmetic' && out.cosmetic.includes('@@||news.test^$generichide'), byLine(14));
check('block + matching exception flagged as conflict', /conflicts with custom line 15/.test(byLine(16).reason || ''), byLine(16));
check('very short unanchored pattern warned', byLine(17).status === 'network' && /broad/.test(byLine(17).reason || ''), byLine(17));
check('subscription duplicate of a custom rule reported', byLine(1, 'https://list.test/l.txt').status === 'duplicate', byLine(1, 'https://list.test/l.txt'));
check('no unexpected invalid lines', out.report.filter(r => r.status === 'invalid').length <= 1, out.report.filter(r => r.status === 'invalid'));

const tight = plain(compile([{ source: 'custom', text: '||a.test^\n||b.test^\n||c.test^' }], 2));
check('over the room: extra rules reported as quota, not dropped silently', tight.network.length === 2 && tight.report[2].status === 'quota' && /2/.test(tight.report[2].reason), tight.report);

console.log(failed ? `${failed} FAILED` : 'ALL PASS');
process.exitCode = failed ? 1 : 0;
