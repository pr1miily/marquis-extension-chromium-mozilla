// Marquis Shield stand-in for AdSense (pagead2.googlesyndication.com/pagead/js/adsbygoogle.js), written for Marquis
// from AdSense's public tag documentation. Used where a filter list redirects the AdSense script: the page's
// (adsbygoogle = window.adsbygoogle || []).push({}) calls keep working, and each ad slot is marked the way AdSense
// marks a slot it could not fill (data-ad-status="unfilled"). It requests and shows nothing.
(function () {
    'use strict';
    const w = window;
    if (w.adsbygoogle && w.adsbygoogle.__marquis) return;
    const queued = Array.isArray(w.adsbygoogle) ? w.adsbygoogle.slice() : [];
    const mark = () => {
        const el = document.querySelector('ins.adsbygoogle:not([data-adsbygoogle-status])');
        if (el) { el.setAttribute('data-adsbygoogle-status', 'done'); el.setAttribute('data-ad-status', 'unfilled'); }
    };
    const ads = [];
    Object.defineProperty(ads, '__marquis', { value: true });
    ads.loaded = true;
    ads.push = function (...items) {
        for (const item of items) {
            if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mark, { once: true }); else mark();
            Array.prototype.push.call(this, item);
        }
        return this.length;
    };
    w.adsbygoogle = ads;
    queued.forEach(item => ads.push(item));
})();
