// PoC generic cosmetics: send the page's classes/ids/hrefs once; the worker answers with matching generic CSS.
(() => {
    const classes = new Set(), ids = new Set(), hrefs = new Set();
    for (const el of document.querySelectorAll('[class],[id],a[href]')) {
        for (const c of el.classList) classes.add(c);
        if (el.id) ids.add(el.id);
        if (el.href) hrefs.add(el.href);
    }
    chrome.runtime.sendMessage({ shieldDom: { classes: [...classes], ids: [...ids], hrefs: [...hrefs].slice(0, 500) } });
})();
