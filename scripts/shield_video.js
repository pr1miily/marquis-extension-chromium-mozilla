// Marquis Shield video guard: content script in every frame of http(s) pages while video protection is on
// (registered by background.js, not on switched-off sites). It costs nothing until a <video> plays: it only listens
// for media events at the document. While a known player says an ad is playing it clicks that player's own Skip
// control once it appears, closes in-player ad overlays, notices anti-adblock walls and playback errors, and tells
// the worker what happened. It never seeks, speeds up, mutes or hides a video.
//   outcomes: skipped (the player moved past the ad through its Skip control), unsuccessful (the ad played),
//   hidden (an ad overlay was closed), not-removable (ad stitched into the stream, e.g. Twitch), detected.
(() => {
    if (globalThis.__marquisShieldVideo) return; // isolated world: the page cannot see this flag
    globalThis.__marquisShieldVideo = true;

    // Player adapters. `ad` matches the player element while an ad plays, `adInside` an element inside it.
    // Generic ones (no `hosts`) cover player frameworks used on many sites.
    const ADAPTERS = [
        { name: 'youtube', hosts: /(^|\.)(youtube|youtube-nocookie|youtubekids)\.com$/, player: '.html5-video-player',
            ad: '.ad-showing, .ad-interrupting', skip: '.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern',
            overlayClose: '.ytp-ad-overlay-close-button', wall: 'ytd-enforcement-message-view-model' },
        { name: 'twitch', hosts: /(^|\.)twitch\.tv$/, player: '.video-player, [data-a-target="video-player"]',
            adInside: '[data-a-target="video-ad-label"], [data-a-target="video-ad-countdown"]', serverSide: true },
        // Facebook and Instagram: sponsored videos are posts of their own, and in-stream ads have no Skip control.
        // Observe only (detectOnly): report the ad once per player, never click anything. Not validated on the live
        // sites (their markup changes often); docs/shield/SHIELD2-REPORT.md lists the manual checks.
        { name: 'facebook', hosts: /(^|\.)facebook\.com$/, player: '[role="article"], [data-pagelet^="FeedUnit"], [data-video-id]',
            adText: /^(Sponsored|Ad)$/, detectOnly: true },
        { name: 'instagram', hosts: /(^|\.)instagram\.com$/, player: 'article, [role="presentation"]', adText: /^Sponsored$/, detectOnly: true },
        { name: 'jwplayer', player: '.jwplayer', ad: '.jw-flag-ads', skip: '.jw-skip.jw-skippable' },
        { name: 'videojs', player: '.video-js', ad: '.vjs-ad-playing, .vjs-ad-loading' },
    ];
    const adapters = ADAPTERS.filter(a => !a.hosts || a.hosts.test(location.hostname));
    const SKIP_TEXT = /^\s*skip(\s+ads?)?\s*[›»>]?\s*$/i; // a plain "Skip" / "Skip ad" button inside an ad-playing player

    let autoSkip = true;
    chrome.storage.local.get('shieldConfig').then(({ shieldConfig }) => {
        autoSkip = !(shieldConfig && shieldConfig.video && shieldConfig.video.autoSkip === false);
    }).catch(() => {});
    const report = (event) => chrome.runtime.sendMessage({ action: 'shieldVideoEvent', ...event }).catch(() => {});
    const visible = (el) => el && el.isConnected && !el.disabled && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';

    const states = new WeakMap(); // player element -> { ad, since, skipped }
    const reported = new Set();   // one report per page for walls and overlays

    function playerOf(video) {
        for (const a of adapters) {
            const p = video.closest(a.player);
            if (p) return { a, p };
        }
        return null;
    }

    function skipControl(a, p) {
        if (a.skip) {
            const own = [...p.querySelectorAll(a.skip)].find(visible);
            if (own) return own;
        }
        return [...p.querySelectorAll('button, [role="button"]')].find(b => visible(b) && SKIP_TEXT.test(b.textContent || b.getAttribute('aria-label') || ''));
    }

    function check(video) {
        const found = playerOf(video);
        if (!found) return;
        const { a, p } = found;
        if (a.detectOnly) {
            // A label reading exactly "Sponsored" / "Ad" in the post around the video; reported once per player.
            if (!states.has(p) && [...p.querySelectorAll('span, a')].some(el => el.childElementCount === 0 && a.adText.test((el.textContent || '').trim()))) {
                states.set(p, { ad: true });
                report({ kind: 'ad', player: a.name, outcome: 'detected', detail: 'sponsored video (Shield does not remove it)' });
            }
            return;
        }
        const ad = (a.ad && p.matches(a.ad)) || (a.adInside && !!p.querySelector(a.adInside));
        let s = states.get(p);
        if (ad && !(s && s.ad)) {
            s = { ad: true, since: Date.now(), skipped: false };
            states.set(p, s);
            if (a.serverSide) report({ kind: 'ad', player: a.name, outcome: 'not-removable', detail: 'ad is part of the video stream' });
        }
        if (ad && autoSkip && !a.serverSide && !s.skipped) {
            const control = skipControl(a, p);
            if (control) { control.click(); s.skipped = true; }
        }
        if (!ad && s && s.ad) {
            s.ad = false;
            if (!a.serverSide) report({ kind: 'ad', player: a.name, outcome: s.skipped ? 'skipped' : 'unsuccessful', seconds: Math.round((Date.now() - s.since) / 1000) });
        }
        if (a.overlayClose) {
            const close = [...p.querySelectorAll(a.overlayClose)].find(visible);
            if (close) { close.click(); report({ kind: 'overlay', player: a.name, outcome: 'hidden' }); }
        }
        if (a.wall && !reported.has('wall') && document.querySelector(a.wall)) {
            reported.add('wall');
            report({ kind: 'anti-adblock', player: a.name, outcome: 'detected' });
        }
    }

    // Media events do not bubble, but capture listeners on the document see them. timeupdate is throttled.
    const last = new WeakMap();
    const onMedia = (e) => {
        const v = e.target;
        if (!(v instanceof HTMLVideoElement)) return;
        const now = performance.now();
        if (e.type === 'timeupdate' && now - (last.get(v) || 0) < 400) return;
        last.set(v, now);
        check(v);
    };
    for (const type of ['play', 'playing', 'timeupdate', 'pause', 'ended', 'emptied', 'loadedmetadata']) document.addEventListener(type, onMedia, true);
    document.addEventListener('error', (e) => {
        const v = e.target;
        if (!(v instanceof HTMLVideoElement) || !v.error) return;
        const found = playerOf(v);
        report({ kind: 'error', player: found ? found.a.name : 'html5', outcome: 'detected', detail: `media error ${v.error.code}` });
    }, true);
})();
