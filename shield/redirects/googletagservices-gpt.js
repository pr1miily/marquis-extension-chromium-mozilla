// Marquis Shield stand-in for Google Publisher Tag (securepubads.g.doubleclick.net/tag/js/gpt.js), written for
// Marquis from GPT's public API reference. Used where a filter list redirects gpt.js instead of blocking it: pages
// keep a working googletag (command queue, slots, services, events) and every slot reports "no ad"
// (slotRenderEnded with isEmpty: true), which is what GPT itself does when nothing fills a slot. Requests nothing.
(function () {
    'use strict';
    const w = window;
    if (w.googletag && w.googletag.__marquis) return;
    const noop = function () {};
    const self = function () { return this; };
    const run = (fn) => { try { if (typeof fn === 'function') fn.call(w); } catch (e) { /* a page callback failing must not stop the queue */ } };
    const slots = [];
    const listeners = {};
    const fire = (type, slot) => (listeners[type] || []).slice().forEach(fn => run(() => fn({ type, slot, serviceName: 'publisher_ads',
        isEmpty: true, size: null, creativeId: null, lineItemId: null, advertiserId: null, campaignId: null, isBackfill: false })));
    const render = (list) => setTimeout(() => list.forEach(s => fire('slotRenderEnded', s)), 0);

    function Slot(path, div) { this._path = String(path || ''); this._div = typeof div === 'string' ? div : (div && div.id) || ''; this._t = {}; }
    Object.assign(Slot.prototype, {
        addService: self, clearCategoryExclusions: self, defineSizeMapping: self, set: self, setCategoryExclusion: self, setClickUrl: self,
        setCollapseEmptyDiv: self, setConfig: self, setForceSafeFrame: self, setSafeFrameConfig: self,
        clearTargeting(k) { if (k == null) this._t = {}; else delete this._t[k]; return this; },
        setTargeting(k, v) { this._t[k] = [].concat(v).map(String); return this; },
        updateTargetingFromMap(m) { for (const k in m) this.setTargeting(k, m[k]); return this; },
        get: () => null, getAttributeKeys: () => [], getCategoryExclusions: () => [], getResponseInformation: () => null,
        getAdUnitPath() { return this._path; }, getDomId() { return this._div; }, getSlotElementId() { return this._div; },
        getTargeting(k) { return this._t[k] || []; }, getTargetingKeys() { return Object.keys(this._t); }, getTargetingMap() { return { ...this._t }; },
        getSlotId() { const p = this._path, d = this._div; return { getAdUnitPath: () => p, getDomId: () => d, getId: () => p + '_0', getName: () => p, toString: () => p }; },
    });

    const service = (extra) => Object.assign({
        addEventListener(type, fn) { if (typeof fn === 'function') (listeners[type] ||= []).push(fn); return this; },
        removeEventListener(type, fn) { const l = listeners[type] || []; const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); return i >= 0; },
        getSlots: () => slots.slice(), getName: () => 'publisher_ads',
    }, extra);
    const pubads = service({
        clear(list) { (list || slots).forEach(s => s.clearTargeting()); return true; }, clearCategoryExclusions: self, clearTagForChildDirectedTreatment: self,
        clearTargeting: self, collapseEmptyDivs: self, defineOutOfPagePassback: () => null, definePassback: () => null, disableInitialLoad: noop,
        display: noop, enableAsyncRendering: () => true, enableLazyLoad: noop, enableSingleRequest: () => true, enableSyncRendering: () => true,
        enableVideoAds: noop, get: () => null, getAttributeKeys: () => [], getTargeting: () => [], getTargetingKeys: () => [],
        isInitialLoadDisabled: () => false, refresh(list) { render(list || slots); }, set: self, setCategoryExclusion: self, setCentering: noop,
        setCookieOptions: self, setForceSafeFrame: self, setLocation: self, setPrivacySettings: self, setPublisherProvidedId: self,
        setRequestNonPersonalizedAds: self, setSafeFrameConfig: self, setTagForChildDirectedTreatment: self, setTargeting: self,
        setVideoContent: self, updateCorrelator: noop,
    });
    const companion = service({ setRefreshUnfilledSlots: noop });
    const content = service({ setContent: noop });
    const sizes = { addSize() { return this; }, build: () => [] };

    const g = w.googletag = w.googletag || {};
    const queued = Array.isArray(g.cmd) ? g.cmd.slice() : [];
    Object.assign(g, {
        __marquis: true, apiReady: true, pubadsReady: true,
        cmd: { push(...fns) { fns.forEach(run); return fns.length; } },
        companionAds: () => companion, content: () => content, pubads: () => pubads, sizeMapping: () => sizes,
        defineSlot(path, size, div) { const s = new Slot(path, div); slots.push(s); return s; },
        // Format slots (interstitial, anchors) may return null in GPT too; pages handle that.
        defineOutOfPageSlot(path, div) { if (typeof div === 'number') return null; const s = new Slot(path, div); slots.push(s); return s; },
        destroySlots(list) { for (const s of list || slots.slice()) { const i = slots.indexOf(s); if (i >= 0) slots.splice(i, 1); } return true; },
        disablePublisherConsole: noop,
        display(div) { render(slots.filter(s => !div || s === div || s._div === div || (div && s._div === div.id))); },
        enableServices: noop, getConfig: () => null, getVersion: () => 'marquis-stand-in', openConsole: noop, setAdIframeTitle: noop, setConfig: noop,
        enums: { OutOfPageFormat: { BOTTOM_ANCHOR: 3, INTERSTITIAL: 5, LEFT_SIDE_RAIL: 6, REWARDED: 4, RIGHT_SIDE_RAIL: 7, TOP_ANCHOR: 2 } },
    });
    queued.forEach(run);
})();
