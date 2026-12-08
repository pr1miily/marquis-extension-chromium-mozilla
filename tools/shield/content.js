// Marquis Shield cosmetic filtering, page side. tools/shield/build_lists.mjs bundles this file into
// scripts/shield_content.js. background.js registers it at document_start in every frame of http(s) pages
// while Shield is on, except on switched-off sites.
// The worker inserts the hiding CSS itself (chrome.scripting.insertCSS, user origin, so a page cannot override
// it). This script only tells the worker which classes, ids and links appear (Ghostery's DOMMonitor reports
// each one once), and applies procedural rules (:has-text() and similar) that plain CSS cannot express.
import { DOMMonitor } from '@ghostery/adblocker-content';
import { querySelectorAll, handlePseudoDirective } from '@ghostery/adblocker-extended-selectors';

// Content scripts run in an isolated world, so this flag is invisible to the page.
if (!globalThis.__marquisShieldCosmetics) {
    globalThis.__marquisShieldCosmetics = true;
    // After the extension reloads or updates, this copy stays in open tabs and sendMessage throws before it returns a
    // promise ("Extension context invalidated"): stop watching the page, quietly.
    const send = (msg) => {
        try { return chrome.runtime.sendMessage({ action: 'shieldCosmetics', ...msg }).catch(() => null); }
        catch { monitor.stop(); return Promise.resolve(null); }
    };
    let extended = [];

    const applyExtended = (roots) => {
        for (const rule of extended) {
            for (const root of roots) {
                let found;
                try { found = querySelectorAll(root, rule.ast); } catch { continue; }
                for (const el of found) {
                    if (rule.directive) handlePseudoDirective(el, rule.directive);
                    else el.style.setProperty('display', 'none', 'important');
                }
            }
        }
    };

    const monitor = new DOMMonitor((update) => {
        if (update.type === 'features') send({ classes: update.classes, ids: update.ids, hrefs: update.hrefs });
        else if (extended.length) applyExtended(update.elements);
    });

    send({ start: true }).then((res) => {
        if (res && res.extended && res.extended.length) {
            extended = res.extended;
            if (document.documentElement) applyExtended([document.documentElement]);
        }
    });
    monitor.start(window);
    const scan = () => monitor.queryAll(window);
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scan, { once: true });
    else scan();
}
