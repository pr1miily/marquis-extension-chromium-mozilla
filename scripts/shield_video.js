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
(() => {
    if (globalThis.__marquisShieldVideo) return; // isolated world: the page cannot see this flag
    globalThis.__marquisShieldVideo = true;
    const registry = globalThis.MarquisVideo || { adapters: [] };
    const host = location.hostname;
    const platform = registry.adapters.filter(a => a.kind === 'platform' && a.hosts && a.hosts.test(host));
    const frameworks = registry.adapters.filter(a => a.kind === 'framework');

    // Generic signals, used for players no adapter knows. Each is a strong sign of an ad on its own; Skip is only ever
    // looked for after one of them holds.
    const AD_CLASS = /(^|\s)(ad-showing|ad-playing|ads-playing|ad-mode|is-ad|ad-active|ads-active|vjs-ad-playing|jw-flag-ads|ad-interrupting|playing-ad|preroll-active|midroll-active)(\s|$)/;
    const AD_LABEL = /^(ad|advertisement|anzeige|publicité|publicidad|pubblicità|reclame)\s*[·•:|-]?\s*\(?\d{1,2}:\d{2}\)?$/i;
    const SKIP_TEXT = /^\s*skip(\s+ads?)?\s*[›»>]?\s*$/i; // "Skip" / "Skip ad" only: never "Skip intro", "Next", "Continue"
    const GENERIC = { name: 'html5', kind: 'generic', delivery: 'unknown' };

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

    let states = new WeakMap(); // player element -> { a, ad, since, skipped, reported: Set, observer }
    const pageReported = new Set(); // one report per page for walls
    let observers = 0;

    // The player around a video: platform adapter, then framework adapter, then the nearest sized wrapper (generic).
    function playerOf(video) {
        for (const a of [...platform, ...frameworks]) {
            const p = a.player && video.closest(a.player);
            if (p) return { a, p };
        }
        let p = video.parentElement;
        for (let i = 0; i < 3 && p && p.parentElement && p.parentElement !== document.body; i++) {
            const r = p.getBoundingClientRect(), v = video.getBoundingClientRect();
            if (r.width > v.width * 1.5 || r.height > v.height * 1.5) break;
            p = p.parentElement;
        }
        return p ? { a: GENERIC, p } : null;
    }

    // Generic ad state: a known ad class on the player, a visible IMA layer covering most of the video, or an
    // "Ad 0:15"-style label with its countdown inside the player.
    function genericAd(p, video) {
        if (AD_CLASS.test(typeof p.className === 'string' ? p.className : '')) return 'ad class';
        const v = video.getBoundingClientRect();
        const ima = p.querySelector('.ima-ad-container, [id^="ima-ad-container"], iframe[src*="imasdk.googleapis.com"]');
        if (ima && visible(ima) && getComputedStyle(ima).display !== 'none') {
            const r = ima.getBoundingClientRect();
            if (r.width * r.height >= 0.5 * v.width * v.height && v.width * v.height > 0) return 'IMA layer';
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

    function watch(video, p) {
        // React to the player's own class changes (ad start/end) without polling; scoped to that element.
        if (observers >= 20 || typeof MutationObserver !== 'function') return null;
        observers++;
        const o = new MutationObserver(() => {
            if (!p.isConnected || !video.isConnected) { o.disconnect(); observers--; states.delete(p); return; }
            check(video);
        });
        o.observe(p, { attributes: true, attributeFilter: ['class'] });
        return o;
    }

    function check(video) {
        const found = playerOf(video);
        if (!found) return;
        const { a, p } = found;
        let s = states.get(p);
        if (!s) { s = { a, ad: false, since: 0, skipped: false, reported: new Set() }; s.observer = watch(video, p); states.set(p, s); }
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
    // source (loadstart) or an in-page navigation starts the player's state over.
    const last = new WeakMap();
    const onMedia = (e) => {
        const v = e.target;
        if (!(v instanceof HTMLVideoElement)) return;
        const now = performance.now();
        if (e.type === 'timeupdate' && now - (last.get(v) || 0) < 400) return;
        last.set(v, now);
        if (e.type === 'loadstart') { const f = playerOf(v); if (f && states.has(f.p) && !states.get(f.p).ad) states.get(f.p).reported.clear(); }
        check(v);
    };
    for (const type of ['play', 'playing', 'timeupdate', 'pause', 'ended', 'emptied', 'loadedmetadata', 'loadstart']) document.addEventListener(type, onMedia, true);
    for (const nav of new Set(platform.map(a => a.navigation).filter(Boolean))) {
        window.addEventListener(nav, () => { states = new WeakMap(); pageReported.clear(); });
    }
    document.addEventListener('error', (e) => {
        const v = e.target;
        if (!(v instanceof HTMLVideoElement) || !v.error) return;
        const found = playerOf(v);
        report({ kind: 'error', player: found ? found.a.name : 'html5', outcome: 'compat', detail: `media error ${v.error.code}` });
    }, true);
})();
