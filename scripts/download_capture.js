// Marquis download capture on web pages (content script). download_service.js registers it only while the floating
// button, modifier clicks or automatic capture is on, and leaves excluded sites out of its matches.
//   Floating button: hovering a direct http(s) video/audio element or a link to a downloadable file shows one small
//     "Download with Marquis" button next to it. One delegated pointerover listener, no DOM scans or observers; the
//     button lives in a closed shadow root, never moves or grows on hover, and only it takes clicks.
//   Shift+Alt+click on a link (modifier clicks on): download it with Marquis instead of following it.
//   Alt+click on a link (automatic capture on): the download that follows is left to the browser.
// Streams (blob: / MediaSource), DRM media and page-generated data get no button: Marquis cannot download them.
(() => {
    if (window.__marquisDownloadCapture) return;
    window.__marquisDownloadCapture = true;
    let cfg = { floating: false, modifiers: false, intercept: false };
    const ask = (msg) => chrome.runtime.sendMessage({ action: 'dl', ...msg }).catch(() => null);
    ask({ op: 'config' }).then((c) => { if (c && c.ok) cfg = c; });

    const FILE = /\.(zip|rar|7z|tar|gz|tgz|bz2|xz|zst|iso|exe|msi|msix|dmg|pkg|deb|rpm|apk|appimage|pdf|docx?|xlsx?|pptx?|odt|ods|epub|csv|mp4|m4v|webm|mkv|mov|avi|wmv|flv|mp3|m4a|flac|wav|ogg|oga|opus|aac|torrent)$/i;
    const httpUrl = (u) => { try { const x = new URL(u, location.href); return /^https?:$/.test(x.protocol) ? x.href : ''; } catch { return ''; } };
    // What the pointer is over that Marquis can download: { el, url, media }
    function candidate(target) {
        const el = target && target.closest && target.closest('a[href], video, audio');
        if (!el) return null;
        if (el.tagName === 'A') {
            const url = httpUrl(el.href);
            if (!url) return null;
            let path = '';
            try { path = new URL(url).pathname; } catch { /* checked above */ }
            return (el.hasAttribute('download') || FILE.test(path)) ? { el, url, media: false } : null;
        }
        const url = httpUrl(el.currentSrc || el.src);
        return url ? { el, url, media: true } : null; // blob:/MediaSource players have no direct file
    }

    let host = null, button = null, current = null, hideTimer = 0, flashTimer = 0;
    function build() {
        host = document.createElement('marquis-dl');
        host.style.cssText = 'all:initial;position:fixed;left:0;top:0;width:0;height:0;z-index:2147483646;pointer-events:none;';
        const root = host.attachShadow({ mode: 'closed' });
        chrome.storage.sync.get('marquis_theme').then(({ marquis_theme: t }) => { if (/^(light|ghost)$/.test(t || '')) host.setAttribute('data-light', ''); }).catch(() => {});
        root.innerHTML = `<style>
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
            svg { width: 14px; height: 14px; flex: none; }
        </style><button type="button" aria-label="Download with Marquis"><svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M8 1a.75.75 0 0 1 .75.75v6.69l2.22-2.22a.75.75 0 1 1 1.06 1.06l-3.5 3.5a.75.75 0 0 1-1.06 0l-3.5-3.5a.75.75 0 0 1 1.06-1.06l2.22 2.22V1.75A.75.75 0 0 1 8 1zM2.75 12a.75.75 0 0 1 .75.75v.5c0 .14.11.25.25.25h8.5a.25.25 0 0 0 .25-.25v-.5a.75.75 0 0 1 1.5 0v.5A1.75 1.75 0 0 1 12.25 15h-8.5A1.75 1.75 0 0 1 2 13.25v-.5a.75.75 0 0 1 .75-.75z"/></svg><span>Download with Marquis</span></button>`;
        button = root.querySelector('button');
        button.addEventListener('click', onButton);
        button.addEventListener('pointerleave', scheduleHide);
        button.addEventListener('pointerenter', () => clearTimeout(hideTimer));
        (document.body || document.documentElement).appendChild(host);
    }

    function place() {
        if (!current || !button) return;
        const r = current.el.getBoundingClientRect();
        if (!r.width || !r.height || r.bottom < 0 || r.top > innerHeight || document.fullscreenElement) return hide();
        const w = button.offsetWidth || 180, h = 28, m = 8;
        // Media: inside the top-right corner. Links: just right of the link, or above it when there is no room.
        let x = current.media ? r.right - w - m : r.right + 6, y = current.media ? Math.max(r.top + m, m) : r.top + (r.height - h) / 2;
        if (!current.media && x + w > innerWidth - m) { x = Math.min(r.left, innerWidth - w - m); y = r.top - h - 4; }
        button.style.left = `${Math.round(Math.min(Math.max(x, m), innerWidth - w - m))}px`;
        button.style.top = `${Math.round(Math.min(Math.max(y, m), innerHeight - h - m))}px`;
    }
    function show(c) {
        if (!host || !host.isConnected) build();
        current = c;
        clearTimeout(hideTimer);
        button.removeAttribute('data-state');
        button.lastChild.textContent = 'Download with Marquis';
        button.classList.add('show');
        place();
    }
    function hide() { current = null; if (button) button.classList.remove('show'); }
    function scheduleHide() { clearTimeout(hideTimer); hideTimer = setTimeout(hide, 500); }

    async function onButton(e) {
        e.preventDefault(); e.stopPropagation();
        if (!current || !e.isTrusted) return;
        const c = current;
        const res = await ask({ op: 'capture', url: c.url, text: (c.el.textContent || c.el.title || '').trim().slice(0, 200), source: 'floating' });
        button.setAttribute('data-state', res && res.ok ? 'ok' : 'err');
        button.lastChild.textContent = res && res.ok ? 'Added to Marquis' : (res && res.error ? 'Not added' : 'Marquis is unavailable');
        button.title = res && !res.ok && res.error ? res.error : '';
        clearTimeout(flashTimer);
        flashTimer = setTimeout(() => { if (current === c) hide(); }, 1600);
    }

    document.addEventListener('pointerover', (e) => {
        if (!cfg.floating || e.pointerType === 'touch') return;
        if (host && e.composedPath().includes(host)) return;
        const c = candidate(e.target);
        if (c) { if (!current || current.el !== c.el) show(c); else clearTimeout(hideTimer); }
        else if (current && !current.el.contains(e.target)) scheduleHide();
    }, { capture: true, passive: true });
    addEventListener('scroll', () => { if (current) place(); }, { capture: true, passive: true });
    addEventListener('resize', () => { if (current) place(); }, { passive: true });
    document.addEventListener('fullscreenchange', hide);

    // Modifier clicks act only on the user's explicit chord; every other click goes to the page untouched.
    // Chords come from Settings (default Shift+Alt = download with Marquis, Alt = leave to the browser); exact modifier set.
    const chord = (spec, e) => { const want = new Set(String(spec || '').split('+').filter(Boolean)); return want.size > 0 && ['ctrl', 'shift', 'alt', 'meta'].every(k => want.has(k) === !!e[`${k}Key`]); };
    document.addEventListener('click', (e) => {
        if (!e.isTrusted || e.button !== 0 || !(e.altKey || e.ctrlKey || e.shiftKey || e.metaKey)) return; // a page's own synthetic click must never start a download
        const a = e.target && e.target.closest && e.target.closest('a[href]');
        const url = a && httpUrl(a.href);
        if (!url) return;
        const keys = cfg.keys || { force: 'shift+alt', bypass: 'alt' };
        if (cfg.modifiers && chord(keys.force, e)) {
            e.preventDefault(); e.stopImmediatePropagation();
            ask({ op: 'capture', url, text: (a.textContent || '').trim().slice(0, 200), source: 'modifier' });
        } else if (cfg.intercept && chord(keys.bypass, e)) ask({ op: 'bypass' });
    }, true);
})();
