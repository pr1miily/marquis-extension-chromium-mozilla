// Marquis on web pages (content script, every http(s) frame). download_service.js registers it while one of its features
// is on and leaves excluded sites out; the settings reach it through storage.local "marquisCapture", live.
//   Video control: pointing at a video player shows one small Marquis button in its upper right corner. A direct file is
//     downloaded; a stream opens the Media Grabber with that player chosen; YouTube and protected players only say what
//     they are (Marquis does not download them).
//   File links (setting): the same button next to a link to a downloadable file.
//   Modifier clicks (setting): a held key downloads a link with Marquis, or leaves the download to the browser.
// Players are found from the pointer: one delegated pointerover listener, no polling and no page-wide observers, so
// replaced players, single-page navigation and open shadow roots need nothing extra. Only the player that shows the
// button is observed (moved, resized, removed). The button lives in a closed shadow root and never moves on hover.
(() => {
    const old = window.__marquisCapture;
    if (old && old.alive()) return;
    if (old) old.stop(); // left over from before an extension update
    const alive = () => { try { return !!chrome.runtime.id; } catch { return false; } };
    const off = new AbortController();
    const on = (types, fn, opts) => types.split(' ').forEach(type => document.addEventListener(type, fn, { capture: true, passive: true, signal: off.signal, ...opts }));
    const ask = (msg) => chrome.runtime.sendMessage({ action: 'dl', ...msg }).catch(() => null);
    let host = null, button = null, label = null, shape = null, current = null, last = null, hideTimer = 0, lookTimer = 0;

    // ---------- settings ----------
    const OFF = { video: false, links: false, modifiers: false, intercept: false, keys: {}, exclude: [] };
    let cfg = OFF;
    const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase(); } catch { return ''; } };
    // The site the user sees: an embedded player on an excluded site is excluded too.
    const site = self === top ? location.hostname : hostOf([...(location.ancestorOrigins || [])].pop() || document.referrer);
    function setCfg(c) {
        cfg = c && !(c.ok === false) && ![site, location.hostname].some(h => (c.exclude || []).some(x => h === x || h.endsWith(`.${x}`))) ? c : OFF;
        if (chrome.extension && chrome.extension.inIncognitoContext) cfg = { ...cfg, video: false, links: false }; // a click there would put a private site into the saved list
        if (current && !(current.kind === 'link' ? cfg.links : cfg.video)) hide();
    }
    const onStored = (changes, area) => { if (area === 'local' && changes.marquisCapture && changes.marquisCapture.newValue) setCfg(changes.marquisCapture.newValue); };
    chrome.storage.onChanged.addListener(onStored);
    chrome.storage.local.get('marquisCapture').then(async ({ marquisCapture: c }) => setCfg(c || await ask({ op: 'config' }))).catch(() => {});
    function stop() {
        off.abort(); hide();
        if (host) host.remove();
        try { chrome.storage.onChanged.removeListener(onStored); } catch { /* the extension was updated */ }
    }
    window.__marquisCapture = { alive, stop };

    // ---------- what the pointer is on ----------
    const FILE = /\.(zip|rar|7z|tar|gz|tgz|bz2|xz|zst|iso|exe|msi|msix|dmg|pkg|deb|rpm|apk|appimage|pdf|docx?|xlsx?|pptx?|odt|ods|epub|csv|mp4|m4v|webm|mkv|mov|avi|wmv|flv|mp3|m4a|flac|wav|ogg|oga|opus|aac|torrent)$/i;
    const YOUTUBE = /(^|\.)(youtube\.com|youtube-nocookie\.com|googlevideo\.com)$/;
    const httpUrl = (u) => { try { const x = new URL(u, location.href); return /^https?:$/.test(x.protocol) ? x.href : ''; } catch { return ''; } };
    const pathOf = (u) => { try { return new URL(u).pathname; } catch { return ''; } };
    const linkIn = (path) => path.find(n => n.tagName === 'A' && n.href);
    function fileLink(path) {
        const el = linkIn(path), url = el && httpUrl(el.href);
        return url && (el.hasAttribute('download') || FILE.test(pathOf(url))) ? { el, url, kind: 'link' } : null;
    }
    // kind: file (a direct address), stream (needs the Media Grabber), youtube, protected. Nothing loaded, or a camera: none.
    function describe(el) {
        const src = el.currentSrc || el.src || '', url = /^https?:/i.test(src) ? src : '';
        if (!src && !el.srcObject || el.srcObject && 'getTracks' in el.srcObject) return null;
        if (YOUTUBE.test(location.hostname) || YOUTUBE.test(hostOf(url))) return { el, kind: 'youtube' };
        if (el.mediaKeys) return { el, kind: 'protected' };
        return url && !/\.(m3u8|mpd)$/i.test(pathOf(url)) ? { el, url, kind: 'file' } : { el, kind: 'stream' };
    }
    const up = (n) => n.assignedSlot || n.parentNode || n.host || null; // out through shadow roots
    function player({ x, y, path }) {
        const hit = path.find(n => n.tagName === 'VIDEO' || n.tagName === 'AUDIO');
        if (hit) return describe(hit);
        // Players draw their own layers over the video, so the pointer is rarely on the video itself.
        const roots = new Set([document, ...path.filter(n => n instanceof ShadowRoot)]);
        for (const r of roots) for (const el of r.elementsFromPoint(x, y)) if (el.shadowRoot) roots.add(el.shadowRoot);
        let above = null;
        for (const r of roots) for (const v of r.querySelectorAll('video')) {
            const b = v.getBoundingClientRect();
            if (b.width < 160 || b.height < 90 || x < b.left || x > b.right || y < b.top || y > b.bottom) continue;
            if (!above) { above = new Set(); for (let n = path[0]; n; n = up(n)) above.add(n); }
            // Same player only: what holds both the pointer's element and the video is about as large as the video. A
            // dialog or menu that merely covers it shares just the page with it.
            let both = v;
            while (both && !above.has(both)) both = up(both);
            const box = both && (both.getBoundingClientRect ? both : document.documentElement).getBoundingClientRect();
            if (box && box.width * box.height <= b.width * b.height * 2.5) return describe(v);
        }
        return null;
    }

    // ---------- the button ----------
    const TEXT = { link: 'Download with Marquis', file: 'Download', stream: 'Inspect video', youtube: 'YouTube video', protected: 'Protected video' };
    const HINT = { link: 'Download this file with Marquis', file: 'Download this file with Marquis', stream: 'Open the Media Grabber to see what this player offers',
        youtube: 'YouTube player detected. Marquis does not download from YouTube. Open the details', protected: 'This player is protected (DRM) and cannot be downloaded. Open the details' };
    const ARROW = 'M8 1a.75.75 0 0 1 .75.75v6.69l2.22-2.22a.75.75 0 1 1 1.06 1.06l-3.5 3.5a.75.75 0 0 1-1.06 0l-3.5-3.5a.75.75 0 0 1 1.06-1.06l2.22 2.22V1.75A.75.75 0 0 1 8 1zM2.75 12a.75.75 0 0 1 .75.75v.5c0 .14.11.25.25.25h8.5a.25.25 0 0 0 .25-.25v-.5a.75.75 0 0 1 1.5 0v.5A1.75 1.75 0 0 1 12.25 15h-8.5A1.75 1.75 0 0 1 2 13.25v-.5a.75.75 0 0 1 .75-.75z';
    const INFO = 'M8 15A7 7 0 1 1 8 1a7 7 0 0 1 0 14m0 1A8 8 0 1 0 8 0a8 8 0 0 0 0 16m.93-9.412-1 4.705c-.07.34.029.533.304.533.194 0 .487-.07.686-.246l-.088.416c-.287.346-.92.598-1.465.598-.703 0-1.002-.422-.808-1.319l.738-3.468c.064-.293.006-.399-.287-.47l-.451-.081.082-.381 2.29-.287zM8 5.5a1 1 0 1 1 0-2 1 1 0 0 1 0 2';
    const svg = (tag, attrs, ...kids) => { const el = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); el.append(...kids); return el; };
    function build() { // no innerHTML: some sites (YouTube) refuse it on their pages
        host = document.createElement('marquis-dl');
        host.style.cssText = 'all:initial;position:fixed;left:0;top:0;width:0;height:0;z-index:2147483646;pointer-events:none;';
        const root = host.attachShadow({ mode: 'closed' }), style = document.createElement('style');
        chrome.storage.sync.get('marquis_theme').then(({ marquis_theme: t }) => { if (/^(light|ghost)$/.test(t || '')) host.setAttribute('data-light', ''); }).catch(() => {});
        style.textContent = `
            :host { color-scheme: dark; }
            button { all: initial; position: fixed; display: none; box-sizing: border-box; height: 28px; padding: 0 10px 0 8px; gap: 6px; align-items: center;
                font: 600 12px/1 system-ui, -apple-system, "Segoe UI", sans-serif; color: #f8fafc; background: #0f172a; border: 1px solid #334155;
                border-radius: 6px; box-shadow: 0 2px 8px rgba(0,0,0,.35); cursor: pointer; pointer-events: auto; white-space: nowrap; }
            :host([data-light]) button { color: #0f172a; background: #ffffff; border-color: #cbd5e1; box-shadow: 0 2px 8px rgba(15,23,42,.18); }
            button.show { display: inline-flex; }
            button:hover { background: #1e293b; }
            :host([data-light]) button:hover { background: #f1f5f9; }
            button:focus-visible { outline: 2px solid #38bdf8; outline-offset: 2px; }
            button[data-state="ok"] { border-color: #22c55e; }
            button[data-state="err"] { border-color: #ef4444; }
            svg { width: 14px; height: 14px; flex: none; }`;
        button = document.createElement('button');
        button.type = 'button';
        label = document.createElement('span');
        button.append(svg('svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true' }, shape = svg('path', { fill: 'currentColor' })), label);
        button.addEventListener('click', onButton);
        button.addEventListener('pointerleave', scheduleHide);
        button.addEventListener('pointerenter', () => clearTimeout(hideTimer));
        root.append(style, button);
    }
    const seen = new IntersectionObserver((es) => { if (es[es.length - 1].isIntersecting) place(); else hide(); }, { threshold: [0, 0.5, 1] });
    const sized = new ResizeObserver(() => place());

    function place() {
        if (!current) return;
        const r = current.el.getBoundingClientRect();
        if (!current.el.isConnected || !r.width || !r.height || r.bottom < 0 || r.top > innerHeight || document.fullscreenElement) return hide();
        const w = button.offsetWidth || 120, h = 28, m = 8;
        // Players: inside the upper right corner (below YouTube's own buttons there). Links: right of the link, or above it.
        let x = r.right + 6, y = r.top + (r.height - h) / 2;
        if (current.kind !== 'link') { x = r.right - w - m; y = Math.max(r.top, 0) + (current.kind === 'youtube' && r.height > 240 ? 56 : m); }
        else if (x + w > innerWidth - m) { x = Math.min(r.left, innerWidth - w - m); y = r.top - h - 4; }
        button.style.left = `${Math.round(Math.min(Math.max(x, m), innerWidth - w - m))}px`;
        button.style.top = `${Math.round(Math.min(Math.max(y, m), innerHeight - h - m))}px`;
    }
    function show(c) {
        hide();
        if (!host) build();
        if (!host.isConnected) { document.querySelectorAll('marquis-dl').forEach(x => x.remove()); (document.body || document.documentElement).append(host); }
        current = c;
        button.removeAttribute('data-state');
        label.textContent = TEXT[c.kind];
        shape.setAttribute('d', c.kind === 'youtube' || c.kind === 'protected' ? INFO : ARROW); // no download arrow where there is no download
        button.title = HINT[c.kind];
        button.setAttribute('aria-label', HINT[c.kind]);
        button.classList.add('show');
        place();
        if (current && c.kind !== 'link') { seen.observe(c.el); sized.observe(c.el); }
    }
    function hide() { clearTimeout(hideTimer); current = null; seen.disconnect(); sized.disconnect(); if (button) button.classList.remove('show'); }
    function scheduleHide() { clearTimeout(hideTimer); hideTimer = setTimeout(hide, 500); }

    function look() {
        if (!last || document.fullscreenElement) return;
        const c = (cfg.links && fileLink(last.path)) || (cfg.video && player(last)) || null;
        if (!c) { if (current) scheduleHide(); } else if (current && current.el === c.el && current.kind === c.kind) { current.url = c.url; clearTimeout(hideTimer); } else show(c);
    }
    const lookSoon = () => { lookTimer ||= setTimeout(() => { lookTimer = 0; look(); }, 80); };

    async function onButton(e) {
        e.preventDefault(); e.stopPropagation();
        if (!current || !e.isTrusted) return;
        const c = current;
        let res;
        if (c.kind === 'link' || c.kind === 'file') res = await ask({ op: 'capture', url: c.url, text: (c.el.textContent || c.el.title || '').trim().slice(0, 200), source: 'floating' });
        else { window.__marquisPicked = new WeakRef(c.el); res = await ask({ op: 'inspect' }); } // the scan runs in this same private context and finds it
        const ok = !!(res && res.ok);
        button.setAttribute('data-state', ok ? 'ok' : 'err');
        label.textContent = ok ? (res.job ? 'Added to Marquis' : 'Opened in Marquis') : res && res.error ? 'Not added' : 'Marquis is unavailable';
        if (!ok && res && res.error) button.title = res.error;
        setTimeout(() => { if (current === c) hide(); }, 1600);
    }

    on('pointerover', (e) => {
        if (e.pointerType === 'touch' || !(cfg.video || cfg.links)) return;
        if (!alive()) return stop();
        const path = e.composedPath();
        if (host && path.includes(host)) return clearTimeout(hideTimer);
        last = { x: e.clientX, y: e.clientY, path };
        lookSoon();
    });
    on('pointerout', (e) => { if (!e.relatedTarget) { last = null; if (current) scheduleHide(); } }); // left the page, or entered a frame
    on('loadedmetadata playing emptied encrypted', () => { if (last && cfg.video) lookSoon(); }); // a player that changes under a resting pointer
    on('scroll', () => { if (current) place(); });
    on('fullscreenchange', () => hide());
    addEventListener('resize', () => { if (current) place(); }, { passive: true, signal: off.signal });

    // ---------- modifier clicks: only the user's own chord; every other click goes to the page untouched ----------
    const chord = (spec, e) => { const want = new Set(String(spec || '').split('+').filter(Boolean)); return want.size > 0 && ['ctrl', 'shift', 'alt', 'meta'].every(k => want.has(k) === !!e[`${k}Key`]); };
    on('click', (e) => {
        if (!e.isTrusted || e.button !== 0 || !(e.altKey || e.ctrlKey || e.shiftKey || e.metaKey)) return; // a page's own synthetic click must never start a download
        const a = linkIn(e.composedPath()), url = a && httpUrl(a.href);
        if (!url) return;
        if (cfg.modifiers && chord(cfg.keys.force, e)) {
            e.preventDefault(); e.stopImmediatePropagation();
            ask({ op: 'capture', url, text: (a.textContent || '').trim().slice(0, 200), source: 'modifier' });
        } else if (cfg.intercept && chord(cfg.keys.bypass, e)) ask({ op: 'bypass' });
    }, { passive: false });
})();
