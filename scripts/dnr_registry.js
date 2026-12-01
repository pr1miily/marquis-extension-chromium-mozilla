// The one place Marquis writes declarativeNetRequest dynamic and session rules (loaded by background.js).
// Every rule belongs to an owner with its own id range and priority band, and replace(owner, rules) swaps that
// owner's rules in a single atomic update, so one feature can never remove or override another's rules.
//
// Priority decides between rules of different owners (DNR compares priority across all of an extension's rules,
// and at equal priority allow > block > redirect). Chrome compares priorities correctly only up to 16,777,215
// (2^24 - 1): measured, a rule at 16,777,216 loses to one at 16,777,215. So every band ends below that.
// Bands, highest first:
//   14,500,000  blocklist          Website Blocklist (above Focus: a site in both shows the Blocklist page)
//   14,000,000  focus              access restrictions: nothing Shield allows may reopen a blocked site
//   12,000,000  simulator          header removal that a Shield allow must not cancel
//    8,000,000  shield exceptions  site switches / allowlist / repair: beat every filter-list rule
//    4,000,000  shield custom      user filters: above the lists, below exceptions
//    2,000,000  shield social      narrow login / embed exceptions: above the lists, below the user's own filters
//   1 .. 1,999,999  Shield static rulesets (filter lists, built by tools; not managed here)
// A rule may carry its own priority (1 .. BAND_WIDTH); it is added to the band so order inside an owner holds.
// Static rulesets belong to Shield alone, and Shield touches only ruleset ids starting with "shield_".
// Measurements behind the bands: docs/shield/STAGE1-ENGINE-AUDIT.md.
globalThis.MarquisDnr = globalThis.MarquisDnr || (() => {
    const BAND_WIDTH = 2000000;
    const OWNERS = {
        focus:        { store: 'dynamic', first: 7000,    last: 7999,    band: 14000000 },
        blocklist:    { store: 'dynamic', first: 8000,    last: 8999,    band: 14500000 },
        shieldSites:  { store: 'dynamic', first: 10000,   last: 14999,   band: 8000000, shield: true },
        shieldCustom: { store: 'dynamic', first: 100000,  last: 129999,  band: 4000000, shield: true },
        shieldSocial: { store: 'dynamic', first: 15000,   last: 15999,   band: 2000000, shield: true },
        shieldTemp:   { store: 'session', first: 20000,   last: 24999,   band: 8000000, shield: true },
        simulator:    { store: 'session', first: 1000000, last: 1000009, band: 12000000 },
    };
    // Dynamic ids kept free for access restrictions, so Shield can never use up the room Focus needs
    // (Firefox allows only 5,000 dynamic rules in total).
    const RESERVED_DYNAMIC = ['focus', 'blocklist'].reduce((n, k) => n + OWNERS[k].last - OWNERS[k].first + 1, 0);

    const dnr = () => chrome.declarativeNetRequest;
    const api = (store) => store === 'session'
        ? { get: () => dnr().getSessionRules(), update: (o) => dnr().updateSessionRules(o) }
        : { get: () => dnr().getDynamicRules(), update: (o) => dnr().updateDynamicRules(o) };
    const inRange = (o, id) => id >= o.first && id <= o.last;

    function owner(name) {
        const o = OWNERS[name];
        if (!o) throw new Error(`Unknown DNR owner "${name}"`);
        return o;
    }

    // What this browser allows. Firefox has no shared static pool and far fewer dynamic rules than Chrome.
    function limits() {
        const d = dnr();
        return {
            staticGuaranteed: d.GUARANTEED_MINIMUM_STATIC_RULES ?? 30000,
            enabledRulesets: d.MAX_NUMBER_OF_ENABLED_STATIC_RULESETS ?? 50,
            dynamic: d.MAX_NUMBER_OF_DYNAMIC_RULES ?? 5000,
            session: d.MAX_NUMBER_OF_SESSION_RULES ?? 5000,
            regex: d.MAX_NUMBER_OF_REGEX_RULES ?? 1000,
            shieldDynamic: (d.MAX_NUMBER_OF_DYNAMIC_RULES ?? 5000) - RESERVED_DYNAMIC,
            matchedRules: typeof d.getMatchedRules === 'function',
            testMatchOutcome: typeof d.testMatchOutcome === 'function',
        };
    }

    // One update at a time in this context: two overlapping replaces of the same owner could add the same ids.
    let chain = Promise.resolve();
    function replace(name, rules) {
        const run = chain.then(() => replaceNow(name, rules));
        chain = run.catch(() => {});
        return run;
    }

    async function replaceNow(name, rules) {
        const o = owner(name);
        if (rules.length > o.last - o.first + 1) throw new Error(`${name}: ${rules.length} rules, room for ${o.last - o.first + 1}`);
        const addRules = rules.map((r, i) => {
            const p = r.priority ?? 1;
            if (!Number.isInteger(p) || p < 1 || p > BAND_WIDTH) throw new Error(`${name}: rule priority ${p} outside 1..${BAND_WIDTH}`);
            return { ...r, id: o.first + i, priority: o.band + p - 1 };
        });
        const { get, update } = api(o.store);
        const current = await get();
        const removeRuleIds = current.filter(r => inRange(o, r.id)).map(r => r.id);
        if (o.shield && o.store === 'dynamic') {
            const otherShield = current.filter(r => !inRange(o, r.id) &&
                Object.values(OWNERS).some(x => x.shield && x.store === 'dynamic' && inRange(x, r.id))).length;
            const cap = limits().shieldDynamic;
            if (otherShield + addRules.length > cap) throw new Error(`Shield rules would need ${otherShield + addRules.length} dynamic rules; this browser leaves room for ${cap}`);
        }
        await update({ removeRuleIds, addRules });
        return { owner: name, count: addRules.length };
    }

    async function rulesOf(name) {
        const o = owner(name);
        return (await api(o.store).get()).filter(r => inRange(o, r.id));
    }

    return { OWNERS, BAND_WIDTH, limits, replace, rulesOf };
})();
