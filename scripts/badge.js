// Toolbar badge coordinator: the only writer of the action badge (text and colour) in the service worker.
// Features own badge states; the highest-priority state shown wins, and when it is cleared the next one comes back.
//   set(owner, { text, color }, tabId?)   global state, or a state for one tab only
//   clear(owner, tabId?)                  remove that state (a tab state when tabId is given)
//   forgetTab(tabId)                      drop every state of a closed tab
//   refresh(tabId)                        write a tab's badge again (the browser may reset it when the tab navigates)
//   reconcile({ tabs, drop })             after a worker start: keep only states of tabs that still exist, drop owners
//                                         whose operation cannot outlive the worker (a full-page capture), rewrite all
// Pages (the recorder window) send { action: 'marquisBadge', owner, text, color } instead of calling the API.
// Per-tab text wins over the global text in both browsers, so a tab's badge is always written as the winner of its
// own states and the global ones; a tab with no states of its own gets null (inherit the global badge) again.
// A Manifest V3 worker can stop at any time, so the states live in storage.session (marquisBadgeState; gone when the
// browser closes, as the badge itself is): every change is saved, and nothing is written before the saved states are
// read back (restore). Owners whose truth lives elsewhere (notifications, Shield counts, the recorder) are also
// rebuilt from that truth by background.js after a restart.
globalThis.MarquisBadge = globalThis.MarquisBadge || (() => {
    // Higher wins. Errors and running operations first; the Shield count never covers another indicator.
    const PRIORITY = { capture: 90, recorder: 80, scan: 70, notifications: 50, shield: 10 };
    const KEY = 'marquisBadgeState';
    const global = new Map();   // owner -> { text, color }
    const tabs = new Map();     // tabId -> Map(owner -> { text, color })
    const colored = new Set();  // tabs that hold a tab-specific colour, refreshed when the global winner changes
    let chain = Promise.resolve();
    let restored = null;
    let saved = null; // last written snapshot: unchanged states are not written again

    const session = () => (globalThis.chrome && chrome.storage && chrome.storage.session) || null;
    const owned = (entries) => new Map(Object.entries(entries || {}).filter(([o, v]) => o in PRIORITY && v && typeof v.text === 'string'));

    // Reads the saved states once per worker start; every queued change waits for it.
    function restore() {
        restored ||= (async () => {
            const s = session();
            if (!s) return;
            const { [KEY]: saved } = await s.get(KEY);
            if (!saved) return;
            for (const [o, v] of owned(saved.global)) global.set(o, v);
            for (const [t, m] of Object.entries(saved.tabs || {})) { const own = owned(m); if (own.size) tabs.set(Number(t), own); }
            for (const t of saved.colored || []) colored.add(Number(t));
        })().catch(err => console.warn('Badge state not restored:', err));
        return restored;
    }

    async function persist() {
        const s = session();
        if (!s) return;
        const snapshot = { global: Object.fromEntries(global), colored: [...colored],
            tabs: Object.fromEntries([...tabs].map(([t, m]) => [t, Object.fromEntries(m)])) };
        const json = JSON.stringify(snapshot);
        if (json === saved) return;
        await s.set({ [KEY]: snapshot });
        saved = json;
    }

    const winner = (...maps) => {
        let best = null;
        for (const m of maps) for (const [owner, v] of m) if (v.text && (!best || PRIORITY[owner] > PRIORITY[best.owner])) best = { owner, ...v };
        return best;
    };
    const action = () => chrome.action;

    async function applyGlobal() {
        const w = winner(global);
        await action().setBadgeText({ text: w ? w.text : '' });
        if (w && w.color) await action().setBadgeBackgroundColor({ color: w.color });
        for (const tabId of [...new Set([...colored, ...tabs.keys()])]) await applyTab(tabId);
    }

    async function applyTab(tabId) {
        const own = tabs.get(tabId);
        const w = winner(global, own || new Map());
        try {
            if (own && own.size) {
                await action().setBadgeText({ text: w ? w.text : '', tabId });
                if (w && w.color) { await action().setBadgeBackgroundColor({ color: w.color, tabId }); colored.add(tabId); }
            } else {
                await action().setBadgeText({ text: null, tabId });
                const g = winner(global);
                if (colored.has(tabId) && g && g.color) await action().setBadgeBackgroundColor({ color: g.color, tabId });
            }
        } catch { colored.delete(tabId); tabs.delete(tabId); } // the tab is gone
    }

    // Serialised: restore first, then the change, then save.
    const queue = (fn) => (chain = chain.then(restore).then(fn).then(persist).catch(err => console.warn('Badge update failed:', err)));

    function set(owner, value, tabId) {
        if (!(owner in PRIORITY)) throw new Error(`Unknown badge owner "${owner}"`);
        const v = { text: String((value && value.text) || ''), color: value && value.color };
        return queue(() => {
            if (tabId == null) { global.set(owner, v); return applyGlobal(); }
            if (!tabs.has(tabId)) tabs.set(tabId, new Map());
            tabs.get(tabId).set(owner, v);
            return applyTab(tabId);
        });
    }

    function clear(owner, tabId) {
        return queue(() => {
            if (tabId == null) return global.delete(owner) ? applyGlobal() : undefined;
            const own = tabs.get(tabId);
            if (!own || !own.delete(owner)) return undefined;
            if (!own.size) tabs.delete(tabId);
            return applyTab(tabId);
        });
    }

    function forgetTab(tabId) {
        return queue(() => { tabs.delete(tabId); colored.delete(tabId); });
    }

    const refresh = (tabId) => queue(() => (tabs.has(tabId) || colored.has(tabId) ? applyTab(tabId) : undefined));

    function reconcile({ tabs: alive, drop = [] } = {}) {
        return queue(async () => {
            const live = alive ? new Set(alive) : null;
            const touched = new Set(); // live tabs that lost a state: the browser still shows it until rewritten
            for (const o of drop) global.delete(o);
            for (const [t, m] of [...tabs]) {
                if (live && !live.has(t)) { tabs.delete(t); colored.delete(t); continue; }
                for (const o of drop) if (m.delete(o)) touched.add(t);
                if (!m.size) tabs.delete(t);
            }
            for (const t of [...colored]) if (live && !live.has(t)) colored.delete(t);
            await applyGlobal();
            for (const t of touched) if (!tabs.has(t) && !colored.has(t)) await applyTab(t);
        });
    }

    const state = () => ({ global: Object.fromEntries(global), tabs: Object.fromEntries([...tabs].map(([t, m]) => [t, Object.fromEntries(m)])) });
    return { PRIORITY, set, clear, forgetTab, refresh, reconcile, restore, state, flush: () => chain };
})();
