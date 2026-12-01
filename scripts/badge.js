// Toolbar badge coordinator: the only writer of the action badge (text and colour) in the service worker.
// Features own badge states; the highest-priority state shown wins, and when it is cleared the next one comes back.
//   set(owner, { text, color }, tabId?)   global state, or a state for one tab only
//   clear(owner, tabId?)                  remove that state (a tab state when tabId is given)
//   forgetTab(tabId)                      drop every state of a closed tab
// Pages (the recorder window) send { action: 'marquisBadge', owner, text, color } instead of calling the API.
// Per-tab text wins over the global text in both browsers, so a tab's badge is always written as the winner of its
// own states and the global ones; a tab with no states of its own gets null (inherit the global badge) again.
globalThis.MarquisBadge = globalThis.MarquisBadge || (() => {
    // Higher wins. Errors and running operations first; the Shield count never covers another indicator.
    const PRIORITY = { capture: 90, recorder: 80, scan: 70, notifications: 50, shield: 10 };
    const global = new Map();   // owner -> { text, color }
    const tabs = new Map();     // tabId -> Map(owner -> { text, color })
    const colored = new Set();  // tabs that hold a tab-specific colour, refreshed when the global winner changes
    let chain = Promise.resolve();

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

    const queue = (fn) => (chain = chain.then(fn).catch(err => console.warn('Badge update failed:', err)));

    function set(owner, value, tabId) {
        if (!(owner in PRIORITY)) throw new Error(`Unknown badge owner "${owner}"`);
        const v = { text: String((value && value.text) || ''), color: value && value.color };
        if (tabId == null) { global.set(owner, v); return queue(applyGlobal); }
        if (!tabs.has(tabId)) tabs.set(tabId, new Map());
        tabs.get(tabId).set(owner, v);
        return queue(() => applyTab(tabId));
    }

    function clear(owner, tabId) {
        if (tabId == null) {
            if (!global.delete(owner)) return chain;
            return queue(applyGlobal);
        }
        const own = tabs.get(tabId);
        if (!own || !own.delete(owner)) return chain;
        if (!own.size) tabs.delete(tabId);
        return queue(() => applyTab(tabId));
    }

    function forgetTab(tabId) {
        tabs.delete(tabId);
        colored.delete(tabId);
    }

    const state = () => ({ global: Object.fromEntries(global), tabs: Object.fromEntries([...tabs].map(([t, m]) => [t, Object.fromEntries(m)])) });
    return { PRIORITY, set, clear, forgetTab, state, flush: () => chain };
})();
