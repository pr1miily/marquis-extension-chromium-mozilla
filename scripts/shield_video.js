// Marquis Shield universal video guard: content script in every frame of http(s) pages while video protection is on
// (registered by background.js after scripts/video/registry.js and the adapters, not on sites where video
// protection is off). It costs nothing until a <video> plays: it only listens for media events at the document.
// For each playing video it picks a platform adapter (by host), else a framework adapter (by player element), else
// its own generic detection. While an ad is CONFIRMED it may click the player's own Skip control once it appears
// (auto-skip on) and close in-player ad overlays; it notices anti-adblock walls and playback errors, and tells the
// worker what happened. It never seeks, speeds up, mutes, hides or pauses a video, and leaves playback alone whenever
// it cannot establish that an ad is playing. Cross-origin player frames run their own copy (allFrames); nothing here
// can reach inside a frame it is not running in.
// Outcomes: skipped (moved past the ad through its own Skip control), unsuccessful (the ad played), overlay-removed,
// not-removable (stitched into the stream), detected (identified, not removed), compat (anti-adblock wall or player
// error). The worker adds network-blocked and sdk-replaced from the network side.
// Lifecycle: tracked players live in a Map (one entry per <video>) and are released as soon as the player leaves the
// page or no longer holds its video (removed, or moved into another player). One document-level childList observer
// exists only while something is tracked (it only looks for removals); each player also gets a class observer (ad
// start/end) while there is room, else media events alone drive it.
(() => {
    if (globalThis.__marquisShieldVideo) return; // isolated world: the page cannot see this flag
    globalThis.__marquisShieldVideo = true;
    const registry = globalThis.MarquisVideo || { adapters: [] };
    const host = location.hostname;
    const platform = registry.adapters.filter(a => a.kind === 'platform' && a.hosts && a.hosts.test(host));
    const frameworks = registry.adapters.filter(a => a.kind === 'framework');

    // Generic signals, used for players no adapter knows (or adapters that declare no ad markup). Each is a strong sign
    // of an ad on its own; Skip is only ever looked for after one of them holds.
    const AD_CLASS = /(^|\s)(ad-showing|ad-playing|ads-playing|ad-mode|is-ad|ad-active|ads-active|vjs-ad-playing|jw-flag-ads|ad-interrupting|playing-ad|preroll-active|midroll-active)(\s|$)/;
    const AD_LABEL = /^(ad|advertisement|anzeige|publicité|publicidad|pubblicità|reclame)\s*[·•:|-]?\s*\(?\d{1,2}:\d{2}\)?$/i;
    const SKIP_TEXT = /^\s*skip(\s+ads?)?\s*[›»>]?\s*$/i; // "Skip" / "Skip ad" only: never "Skip intro", "Next", "Continue"
    const IMA = '.ima-ad-container, [id^="ima-ad-container"]';
    const GENERIC = { name: 'html5', kind: 'generic', delivery: 'unknown' };
    const MAX_CLASS_OBSERVERS = 20;

    let autoSkip = true;
    chrome.storage.local.get('shieldConfig').then(({ shieldConfig }) => {
        autoSkip = !(shieldConfig && shieldConfig.video && shieldConfig.video.autoSkip === false);
    }).catch(() => {});
    chrome.storage.onChanged.addListener((c, area) => {
        if (area === 'local' && c.shieldConfig) autoSkip = !(c.shieldConfig.newValue && c.shieldConfig.newValue.video && c.shieldConfig.newValue.video.autoSkip === false);
    });
    const report = (event) => chrome.runtime.sendMessage({ action: 'shieldVideoEvent', ...event }).catch(() => {});
    const visible = (el) => el && el.isConnected && !el.disabled && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
    const label = (el) => (el.textContent || el.getAttribute('aria-label') || '').trim();

    const tracked = new Map(); // player element -> { a, video, ad, since, skipped, reported: Set, observer }
    const pageReported = new Set(); // one report per page for walls
    let classObservers = 0;
    let removalObserver = null;

    // The player around a video: platform adapter, then framework adapter, then the nearest sized wrapper (generic).
    function playerOf(video) {
        for (const a of [...platform, ...frameworks]) {
            const p = a.player && video.closest(a.player);
            if (p) return { a, p };
        }
        // Climb while the parent is about the video's size and holds no other video, so sibling players stay apart.
        let p = video.parentElement;
        const v = video.getBoundingClientRect();
        for (let i = 0; i < 3 && p; i++) {
            const up = p.parentElement;
            if (!up || up === document.body || up === document.documentElement) break;
            const r = up.getBoundingClientRect();
            if (r.width > v.width * 1.5 || r.height > v.height * 1.5 || up.querySelectorAll('video').length > 1) break;
            p = up;
        }
        return p && p !== document.body ? { a: GENERIC, p } : null;
    }

    // An IMA ad plays in its own <video> inside the ad container: its events stand for the content video of that player.
    function contentVideoOf(video) {
        const box = video.closest(IMA);
        if (!box) return video;
        const found = playerOf(box);
        const main = found && [...found.p.querySelectorAll('video')].find(v => !v.closest(IMA));
        return main || video;
    }

    // Generic ad state: a known ad class on the player, an IMA ad video actually playing over most of the content, or an
    // "Ad 0:15"-style label with its countdown inside the player. A loaded SDK or an empty IMA container is not an ad.
    function genericAd(p, video) {
        if (AD_CLASS.test(typeof p.className === 'string' ? p.className : '')) return 'ad class';
        const v = video.getBoundingClientRect();
        for (const box of p.querySelectorAll(IMA)) {
            for (const ad of box.querySelectorAll('video')) {
                if (ad === video || ad.paused || ad.ended || ad.readyState < 2 || !visible(ad)) continue;
                const r = ad.getBoundingClientRect();
                if (v.width * v.height > 0 && r.width * r.height >= 0.5 * v.width * v.height) return 'IMA ad video playing';
            }
        }
        let n = 0;
        for (const el of p.querySelectorAll('span, div')) {
            if (++n > 300) break;
            if (el.childElementCount === 0 && AD_LABEL.test((el.textContent || '').trim()) && visible(el)) return 'ad label';
        }
        return null;
    }

    function adState(a, p, video) {
        // Adapters that declare no ad markup of their own (Plyr, Vimeo, Dailymotion) use the generic signals.
        if (a === GENERIC || (!a.ad && !a.adInside)) return genericAd(p, video);
        if ((a.ad && p.matches(a.ad)) || (a.adInside && [...p.querySelectorAll(a.adInside)].some(visible))) return 'adapter';
        return null;
    }

    function skipControl(a, p) {
        if (a.skip) {
            const own = [...p.querySelectorAll(a.skip)].find(visible);
            if (own) return own;
        }
        return [...p.querySelectorAll('button, [role="button"]')].find(b => visible(b) && SKIP_TEXT.test(label(b)));
    }

    // ---- lifecycle ----
    function release(p) {
        const s = tracked.get(p);
        if (!s) return;
        if (s.observer) { s.observer.disconnect(); classObservers--; }
        tracked.delete(p);
        if (!tracked.size && removalObserver) { removalObserver.disconnect(); removalObserver = null; }
    }
    const releaseAll = () => { for (const p of [...tracked.keys()]) release(p); pageReported.clear(); };
    // A player is released once it no longer holds its video: removed, the video removed, or the video moved elsewhere.
    function sweep() { for (const [p, s] of [...tracked]) if (!p.isConnected || !p.contains(s.video)) release(p); }

    function track(a, p, video) {
        let s = tracked.get(p);
        if (s && s.video !== video) { release(p); s = null; } // the player now shows another <video>
        if (s) return s;
        // One entry per <video>: a video re-wrapped inside its old player (still connected, still holding it) moves over.
        for (const [q, o] of [...tracked]) if (o.video === video) release(q);
        s = { a, video, ad: false, since: 0, skipped: false, reported: new Set(), observer: null };
        if (classObservers < MAX_CLASS_OBSERVERS && typeof MutationObserver === 'function') {
            // Ad start/end shows as a class change on many players: react at once instead of waiting for timeupdate.
            s.observer = new MutationObserver(() => { if (tracked.get(p) === s) check(video); });
            s.observer.observe(p, { attributes: true, attributeFilter: ['class'] });
            classObservers++;
        }
        tracked.set(p, s);
        if (!removalObserver && typeof MutationObserver === 'function') {
            // Removals do not change a detached player's attributes, so watch the document for removed nodes instead.
            removalObserver = new MutationObserver((records) => { if (records.some(r => r.removedNodes.length)) sweep(); });
            removalObserver.observe(document.documentElement || document, { childList: true, subtree: true });
        }
        return s;
    }

    function check(eventVideo) {
        const video = contentVideoOf(eventVideo);
        if (!video.isConnected) return;
        const found = playerOf(video);
        if (!found) return;
        const { a, p } = found;
        const s = track(a, p, video);
        if (a.detectOnly) {
            // A label reading exactly "Sponsored" / "Ad" in the post around the video; reported once per player.
            if (!s.reported.has('detected') && [...p.querySelectorAll('span, a')].some(el => el.childElementCount === 0 && a.adText.test((el.textContent || '').trim()))) {
                s.reported.add('detected');
                report({ kind: 'ad', player: a.name, outcome: 'detected', detail: 'sponsored video (Shield does not remove it)' });
            }
            return;
        }
        const why = adState(a, p, video);
        if (why && !s.ad) {
            Object.assign(s, { ad: true, since: Date.now(), skipped: false });
            if (a.serverSide) report({ kind: 'ad', player: a.name, outcome: 'not-removable', detail: 'ad is part of the video stream' });
        }
        if (why && autoSkip && !a.serverSide && !s.skipped) {
            const control = skipControl(a, p);
            if (control) { control.click(); s.skipped = true; }
        }
        if (!why && s.ad) {
            s.ad = false;
            if (!a.serverSide) report({ kind: 'ad', player: a.name, outcome: s.skipped ? 'skipped' : 'unsuccessful', seconds: Math.round((Date.now() - s.since) / 1000),
                detail: a === GENERIC ? 'generic detection' : undefined });
        }
        if (a.overlayClose) {
            const close = [...p.querySelectorAll(a.overlayClose)].find(visible);
            if (close) { close.click(); report({ kind: 'overlay', player: a.name, outcome: 'overlay-removed' }); }
        }
        if (a.wall && !pageReported.has('wall') && document.querySelector(a.wall)) {
            pageReported.add('wall');
            report({ kind: 'anti-adblock', player: a.name, outcome: 'compat' });
        }
    }

    // Media events do not bubble, but capture listeners on the document see them. timeupdate is throttled. A new
    // source (loadstart) outside an ad starts the player's report state over; an in-page navigation releases everything.
    const last = new WeakMap();
    const onMedia = (e) => {
        const v = e.target;
        if (!(v instanceof HTMLVideoElement)) return;
        const now = performance.now();
        if (e.type === 'timeupdate' && now - (last.get(v) || 0) < 400) return;
        last.set(v, now);
        if (e.type === 'loadstart') { for (const s of tracked.values()) if (s.video === v && !s.ad) s.reported.clear(); }
        check(v);
    };
    for (const type of ['play', 'playing', 'timeupdate', 'pause', 'ended', 'emptied', 'loadedmetadata', 'loadstart']) document.addEventListener(type, onMedia, true);
    for (const nav of new Set(platform.map(a => a.navigation).filter(Boolean))) window.addEventListener(nav, releaseAll);
    document.addEventListener('error', (e) => {
        const v = e.target;
        if (!(v instanceof HTMLVideoElement) || !v.error) return;
        const found = playerOf(v);
        report({ kind: 'error', player: found ? found.a.name : 'html5', outcome: 'compat', detail: `media error ${v.error.code}` });
    }, true);

    // State for Marquis' own pages and tests (tabs.sendMessage from the extension only; pages cannot send this).
    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
        if (!request || request.action !== 'shieldVideoState' || sender.id !== chrome.runtime.id || !String(sender.url || '').startsWith(chrome.runtime.getURL(''))) return false;
        sendResponse({ host, tracked: tracked.size, classObservers, removalObserver: !!removalObserver,
            players: [...tracked].map(([p, s]) => ({ adapter: s.a.name, ad: s.ad, observed: !!s.observer, id: p.id || null, video: s.video.id || null })) });
        return false;
    });
})();
