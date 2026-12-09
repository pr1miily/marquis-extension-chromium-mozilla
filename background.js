// ==========================================
// 🔔 NOTIFICATIONS
// ==========================================
importScripts('/scripts/tool_registry.js', '/scripts/notify_sources.js', '/scripts/badge.js');

const NOTIFY_MAX = 50;
let notifyChain = Promise.resolve(); 
let notifyIconUrl = null;

function notify(event) {
    notifyChain = notifyChain.then(() => notifyNow(event)).catch(err => console.warn('Notify failed:', err));
    return notifyChain;
}

async function notifyNow({ id, source, title, message = '', level = 'info', silent = false }) {
    const src = MarquisNotifySources[source] ? source : 'marquis';
    id = String(id || `${src}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
    const { marquisNotifications: list = [], notifyPrefs: prefs = {} } =
        await chrome.storage.local.get(['marquisNotifications', 'notifyPrefs']);
    const entry = { id, source: src, title: String(title), message: String(message), level, isRead: false, date: new Date().toISOString() };
    const next = [entry, ...list.filter(n => String(n.id) !== id)].slice(0, NOTIFY_MAX);
    await chrome.storage.local.set({ marquisNotifications: next, unreadNotifCount: next.filter(n => !n.isRead).length });
    if (silent || !wantsPopup(prefs, src, level)) return;
    notifyIconUrl ||= await getPaddedIcon(chrome.runtime.getURL('img/46087a1c-4b4d-4a36-a268-1b57cb06908c.png'));
    const options = {
        type: 'basic',
        iconUrl: notifyIconUrl,
        title: entry.title,
        message: entry.message,
        contextMessage: `Marquis · ${MarquisNotifySources[src].label}`,
        priority: level === 'reminder' ? 2 : level === 'error' ? 1 : 0
    };

    try { await chrome.notifications.create(id, { ...options, requireInteraction: level === 'reminder' }); }
    catch { await chrome.notifications.create(id, options); }
}

function wantsPopup(prefs, source, level) {
    if (prefs.popups && prefs.popups[source] === false) return false;
    if (prefs.dnd) return level === 'reminder' && !!prefs.dndReminders;
    return true;
}

function editNotifications(edit) {
    notifyChain = notifyChain.then(async () => {
        const { marquisNotifications: list = [] } = await chrome.storage.local.get('marquisNotifications');
        const next = edit(list);
        if (next === list) return;
        list.filter(n => !next.some(m => m.id === n.id)).forEach(n => chrome.notifications.clear(String(n.id)));
        await chrome.storage.local.set({ marquisNotifications: next, unreadNotifCount: next.filter(n => !n.isRead).length });
    }).catch(err => console.warn('Notification edit failed:', err));
    return notifyChain;
}

function notifyDismiss({ id, source, text }) {
    const hit = (n) => (id != null && String(n.id) === String(id)) || (source && text && n.source === source && `${n.title} ${n.message}`.includes(text));
    return editNotifications(list => (list.some(hit) ? list.filter(n => !hit(n)) : list));
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === 'notify') notify(request.event || {});
    else if (request.action === 'notifyDismiss') notifyDismiss(request);
    else if (request.action === 'notifyEdit' && request.op === 'readAll') editNotifications(list => (list.some(n => !n.isRead) ? list.map(n => ({ ...n, isRead: true })) : list));
    else if (request.action === 'notifyEdit' && request.op === 'clear') editNotifications(list => (list.length ? [] : list));
    else return false;
    sendResponse({ ok: true });
    return false;
});

chrome.notifications.onClicked.addListener(async (id) => {
    chrome.notifications.clear(id);
    const { marquisNotifications: list = [] } = await chrome.storage.local.get('marquisNotifications');
    const entry = list.find(n => String(n.id) === id);
    if (!entry) return;
    editNotifications(l => l.map(n => (String(n.id) === id ? { ...n, isRead: true } : n)));
    const page = MarquisNotifySources[entry.source]?.open;
    if (page) chrome.tabs.create({ url: chrome.runtime.getURL(page) });
});

// Toolbar badge (scripts/badge.js coordinates every owner): the unread count, except while the recorder window is
// open (it shows REC / II there and outranks the count anyway).
async function syncNotifyBadge() {
    const { recorderWindowId } = await chrome.storage.session.get('recorderWindowId');
    if (recorderWindowId) return;
    const { marquisNotifications: list = [] } = await chrome.storage.local.get('marquisNotifications');
    const unread = list.filter(n => !n.isRead).length;
    MarquisBadge.set('notifications', { text: unread ? (unread > 99 ? '99+' : String(unread)) : '', color: '#ef4444' });
}
// The recorder window shows its state (REC, II, countdown) through the coordinator, so nothing else covers it.
chrome.runtime.onMessage.addListener((request, sender) => {
    if (request.action !== 'marquisBadge' || request.owner !== 'recorder' || !String(sender.url || '').startsWith(chrome.runtime.getURL(''))) return false;
    if (request.text) MarquisBadge.set('recorder', { text: String(request.text).slice(0, 4), color: /^#[0-9a-f]{6}$/i.test(request.color) ? request.color : '#ef4444' });
    else MarquisBadge.clear('recorder');
    return false;
});
chrome.tabs.onRemoved.addListener((tabId) => MarquisBadge.forgetTab(tabId));
chrome.webNavigation.onCommitted.addListener(({ tabId, frameId }) => { if (frameId === 0) MarquisBadge.refresh(tabId); });

async function recoverRecorderBadge() {
    const { recorderWindowId } = await chrome.storage.session.get('recorderWindowId');
    const alive = recorderWindowId && await chrome.windows.get(recorderWindowId).then(() => true, () => false);
    if (!alive) {
        if (recorderWindowId) await chrome.storage.session.remove('recorderWindowId');
        return MarquisBadge.clear('recorder');
    }
    const state = await chrome.runtime.sendMessage({ action: 'marquisRecorderState' }).catch(() => null);
    return state && state.text ? MarquisBadge.set('recorder', { text: String(state.text).slice(0, 4), color: state.color || '#ef4444' }) : MarquisBadge.clear('recorder');
}
const badgeRecovery = (async () => {
    await MarquisBadge.restore();
    await MarquisBadge.reconcile({ tabs: (await chrome.tabs.query({})).map(t => t.id), drop: ['scan'] });
    await recoverRecorderBadge();
    await syncNotifyBadge();
    await syncShieldBadges();
})().catch(err => console.warn('Badge recovery failed:', err));
chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.marquisNotifications) syncNotifyBadge();
});

const TASK_ALARM = 'task_due_';
async function syncTaskReminders() {
    const { marquisTasks: tasks = [] } = await chrome.storage.local.get('marquisTasks');
    const want = new Map();
    for (const t of tasks) {
        if (!t || t.completed || !t.date || t.id == null) continue;
        const when = new Date(`${t.date}T09:00`).getTime();
        if (Number.isFinite(when) && when > Date.now()) want.set(TASK_ALARM + t.id, when);
    }
    for (const a of await chrome.alarms.getAll()) {
        if (a.name.startsWith(TASK_ALARM) && want.get(a.name) !== a.scheduledTime) await chrome.alarms.clear(a.name);
    }
    const have = new Set((await chrome.alarms.getAll()).map(a => a.name));
    for (const [name, when] of want) if (!have.has(name)) await chrome.alarms.create(name, { when });
}
chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.marquisTasks) syncTaskReminders().catch(err => console.warn('Task reminders:', err));
});
syncTaskReminders().catch(() => {});

chrome.alarms.onAlarm.addListener(async (alarm) => {
    if (!alarm.name.startsWith(TASK_ALARM)) return;
    const { marquisTasks: tasks = [] } = await chrome.storage.local.get('marquisTasks');
    const task = tasks.find(t => t && TASK_ALARM + t.id === alarm.name);
    if (!task || task.completed) return;
    notify({ id: alarm.name, source: 'tasks', level: 'reminder', title: 'Task due today', message: task.title || 'Untitled task' });
});

// True while the toolbar popup is open: it shows results itself, so events from it need no pop-up.
async function popupIsOpen() {
    try { return (await chrome.runtime.getContexts({ contextTypes: ['POPUP'] })).length > 0; } catch { return false; }
}

// ==========================================
// 📸 SCREENSHOT CAPTURE ENGINE
// ==========================================
importScripts('/scripts/capture_store.js', '/scripts/fullpage_stitch.js');

const CAPTURE_TYPES = ['visible', 'full', 'region'];
const TILE_INTERVAL_MS = 550; // Chrome allows 2 captureVisibleTab calls per second
const FULL = { maxTiles: 400, maxParts: 10, maxMs: 240000, captureRetries: 4 };
let _capture = null;

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === 'captureCancel') {
        _capture?.cancel('Capture cancelled.', 'CANCELLED');
        sendResponse({ ok: !!_capture });
        return false;
    }
    if (request.action === 'capture') {
        if (!CAPTURE_TYPES.includes(request.type)) return false;
        const tabId = Number.isInteger(request.tabId) ? request.tabId : null;
        runCapture(request.type, tabId, sender).then(
            (result) => sendResponse({ ok: true, ...result }),
            (err) => sendResponse({ ok: false, error: err.message || String(err), state: err.state || 'FAILED' })
        );
        return true;
    }
    return false;
});

function newCapture(type) {
    const c = {
        type, state: 'IDLE', startedAt: Date.now(), stop: null, stopState: null,
        cancel(message, state = 'CANCELLED') {
            if (c.stop) return;
            c.stop = message; c.stopState = state;
            if (c.tabId) chrome.scripting.executeScript({ target: { tabId: c.tabId }, func: () => window.__marquisFullPage?.cancel() }).catch(() => {});
        },
        check() {
            if (!c.stop && Date.now() - c.startedAt > FULL.maxMs) { c.stop = 'The capture took longer than 4 minutes and was stopped.'; c.stopState = 'TIMED_OUT'; }
            if (c.stop) throw Object.assign(new Error(c.stop), { state: c.stopState });
        },
    };
    return c;
}

function captureProgress(c, state, text, done = 0, total = 0) {
    c.state = state;
    chrome.runtime.sendMessage({ action: 'captureProgress', state, text, done, total }).catch(() => {});
}

async function runCapture(type, tabId, sender) {
    if (_capture) throw new Error('Another capture is still running. Wait for it to finish.');
    const c = _capture = newCapture(type);
    let tab = null, previous = null;
    try {
        tab = tabId ? await chrome.tabs.get(tabId)
            : sender.tab || (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
        if (!tab) throw new Error('No tab to capture.');
        if (!tab.url || !isUrlAllowed(tab.url)) throw new Error('Chrome does not allow capturing this page.');
        Object.assign(c, { tabId: tab.id, windowId: tab.windowId });
        MarquisBadge.clear('capture', tab.id); // clear an ERR left by a previous failure

        [previous] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
        await chrome.tabs.update(tab.id, { active: true });
        if (type !== 'visible') await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
        await sleep(300);

        if (type === 'full') return await saveFullPage(c, tab, await captureFullPage(c, tab));

        const rect = type === 'region' ? await selectRegion(tab.id) : null;
        if (type === 'region' && !rect) return { id: null };
        const blob = await captureViewport(tab, rect);
        const bmp = await createImageBitmap(blob);
        const record = { type, createdAt: Date.now(), title: tab.title || '', url: tab.url, width: bmp.width, height: bmp.height, blob, thumb: await makeThumb(bmp) };
        bmp.close();
        const id = await CaptureStore.add(record);
        await chrome.tabs.create({ url: chrome.runtime.getURL(`preview.html?id=${id}`), windowId: tab.windowId, index: tab.index + 1, openerTabId: tab.id });
        return { id };
    } catch (err) {
        const state = err.state || 'FAILED';
        if (type === 'full') captureProgress(c, state, err.message);
        if (tab && state !== 'CANCELLED') {
            MarquisBadge.set('capture', { text: 'ERR', color: '#ef4444' }, tab.id);
        }
        if (type === 'full' && previous && previous.id !== tab?.id && state !== 'INTERRUPTED') {
            chrome.tabs.update(previous.id, { active: true }).catch(() => {});
        }
        if (state === 'FAILED') console.error('Capture error:', err);
        if (state !== 'CANCELLED') {
            notify({ source: 'capture', level: 'error', title: type === 'full' ? 'Full-page screenshot failed' : 'Screenshot failed',
                message: err.message || 'The capture did not finish.', silent: await popupIsOpen() });
        }
        throw err;
    } finally {
        _capture = null;
    }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

function captureVisibleTab(windowId) {
    return new Promise((resolve, reject) => {
        chrome.tabs.captureVisibleTab(windowId, { format: 'png' }, (dataUrl) => {
            if (chrome.runtime.lastError || !dataUrl) reject(new Error(chrome.runtime.lastError?.message || 'Capture failed'));
            else resolve(dataUrl);
        });
    });
}

const dataUrlToBlob = async (dataUrl) => (await fetch(dataUrl)).blob();

async function makeThumb(bmp) {
    const tw = Math.min(320, bmp.width);
    const th = Math.min(Math.round(bmp.height * tw / bmp.width), 240);
    const canvas = new OffscreenCanvas(tw, th);
    canvas.getContext('2d').drawImage(bmp, 0, 0, bmp.width, th * bmp.width / tw, 0, 0, tw, th);
    return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
}

function setOwnUiHidden(tabId, hidden, progressText) {
    return chrome.scripting.executeScript({
        target: { tabId },
        func: (h, text) => new Promise((paintDone) => {
            for (const id of ['marquis-floating-root', 'odh-capture-hud']) {
                const el = document.getElementById(id);
                if (el) el.style.visibility = h ? 'hidden' : '';
            }
            const prog = document.getElementById('odh-capture-progress');
            if (prog && text) prog.textContent = text;
            requestAnimationFrame(() => requestAnimationFrame(paintDone));
        }),
        args: [hidden, progressText || '']
    }).catch(() => {}); 
}

async function captureViewport(tab, rect) {
    await setOwnUiHidden(tab.id, true);
    let dataUrl;
    try {
        dataUrl = await captureVisibleTab(tab.windowId);
    } finally {
        await setOwnUiHidden(tab.id, false);
    }
    const blob = await dataUrlToBlob(dataUrl);
    return rect ? cropBlob(blob, rect) : blob;
}

async function cropBlob(blob, { x, y, w, h, vw }) {
    const bmp = await createImageBitmap(blob);
    try {
        const scale = bmp.width / vw;
        const sx = Math.round(x * scale), sy = Math.round(y * scale);
        const sw = Math.max(1, Math.min(Math.round(w * scale), bmp.width - sx));
        const sh = Math.max(1, Math.min(Math.round(h * scale), bmp.height - sy));
        const canvas = new OffscreenCanvas(sw, sh);
        canvas.getContext('2d').drawImage(bmp, sx, sy, sw, sh, 0, 0, sw, sh);
        return await canvas.convertToBlob({ type: 'image/png' });
    } finally {
        bmp.close();
    }
}

function regionPicker() {
    return new Promise((resolve) => {
        const overlay = document.createElement('div');
        overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;cursor:crosshair;background:rgba(15,23,42,.35);';
        const box = document.createElement('div');
        box.style.cssText = 'position:fixed;display:none;border:2px solid #6366f1;box-shadow:0 0 0 100vmax rgba(15,23,42,.45);pointer-events:none;';
        const hint = document.createElement('div');
        hint.textContent = 'Drag to select an area · Esc to cancel';
        hint.style.cssText = 'position:fixed;top:16px;left:50%;transform:translateX(-50%);padding:8px 16px;border-radius:999px;background:#0f172a;color:#f8fafc;font:600 13px system-ui,sans-serif;pointer-events:none;';
        overlay.append(box, hint);
        document.documentElement.appendChild(overlay);

        let start = null;
        const rectFrom = (e) => ({ x: Math.min(start.x, e.clientX), y: Math.min(start.y, e.clientY), w: Math.abs(e.clientX - start.x), h: Math.abs(e.clientY - start.y) });
        const finish = (rect) => {
            removeEventListener('keydown', onKey, true);
            overlay.remove();
            requestAnimationFrame(() => requestAnimationFrame(() => resolve(rect))); 
        };
        const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(null); } };
        addEventListener('keydown', onKey, true);

        overlay.addEventListener('pointerdown', (e) => {
            start = { x: e.clientX, y: e.clientY };
            overlay.setPointerCapture(e.pointerId);
            overlay.style.background = 'transparent';
            hint.remove();
        });
        overlay.addEventListener('pointermove', (e) => {
            if (!start) return;
            const r = rectFrom(e);
            Object.assign(box.style, { display: 'block', left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px' });
        });
        overlay.addEventListener('pointerup', (e) => {
            if (!start) return;
            const r = rectFrom(e);
            finish(r.w > 4 && r.h > 4 ? { ...r, vw: innerWidth } : null);
        });
    });
}

async function selectRegion(tabId) {
    const [injection] = await chrome.scripting.executeScript({ target: { tabId }, func: regionPicker });
    return injection?.result || null;
}

async function captureFullPage(c, tab) {
    const tabId = tab.id;
    const page = async (name, ...args) => {
        c.check();
        const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: (n, a) => window.__marquisFullPage[n](...a), args: [name, args] });
        c.check();
        return res?.result;
    };
    
    const onRemoved = (id) => { if (id === tabId) c.cancel('The tab was closed during the capture.', 'INTERRUPTED'); };
    const onUpdated = (id, info) => { if (id === tabId && info.status === 'loading') c.cancel('The page navigated away during the capture.', 'INTERRUPTED'); };
    const onActivated = (info) => {
        if (info.windowId === tab.windowId && info.tabId !== tabId) c.cancel('Another tab came to the front, so the capture stopped (Chrome can only capture the visible tab).', 'INTERRUPTED');
    };
    chrome.tabs.onRemoved.addListener(onRemoved);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onActivated.addListener(onActivated);
    try {
        captureProgress(c, 'ANALYZING', 'Analyzing page...');
        try {
            await chrome.scripting.executeScript({ target: { tabId }, files: ['scripts/fullpage.js'] });
        } catch {
            throw new Error('Chrome does not let extensions scroll this page (Chrome Web Store, PDF viewer or another protected page). Use Visible Area instead.');
        }
        await page('hud', 'Preparing page...');
        captureProgress(c, 'PREPARING', 'Loading the whole page...');
        MarquisBadge.set('scan', { text: 'SCAN', color: '#6366f1' }, tabId);
        const info = await page('prepare');
        if (!info) throw new Error('The page stopped responding while it was prepared.');
        if (info.pdf) throw new Error('PDFs open in the Chrome viewer cannot be scrolled by extensions. Use Visible Area instead.');
        const notes = fullPageNotes(info);

        let m = info, stitcher = null, scale = 0, done = 0, limitH = Infinity;
        const remaining = (after) => FullPageStitch.plan({ ...m, fullH: Math.min(m.fullH, limitH) })
            .filter((q) => !after || q.y > after.y || (q.y === after.y && q.x > after.x));
        let queue = remaining(null);
        captureProgress(c, 'CAPTURING', 'Capturing...', 0, queue.length);
        while (queue.length) {
            if (done >= FULL.maxTiles) { notes.push(`Stopped after ${FULL.maxTiles} screenshots; the rest of the page is not in the image.`); break; }
            const p = queue.shift();
            const r = await page('shot', p.x, p.y, p.y === 0);
            const wait = TILE_INTERVAL_MS - (Date.now() - (c.lastShot || 0));
            if (wait > 0) await sleep(wait);
            const [front] = await chrome.tabs.query({ active: true, windowId: c.windowId });
            if (front?.id !== tabId) c.cancel('Another tab came to the front, so the capture stopped (Chrome can only capture the visible tab).', 'INTERRUPTED');
            c.check();
            const dataUrl = await captureWithRetry(c);
            c.lastShot = Date.now();
            done++;
            const bmp = await createImageBitmap(await dataUrlToBlob(dataUrl));
            const s = bmp.width / r.innerW;                        // device px per CSS px, including zoom
            if (!stitcher) {
                scale = s;
                stitcher = new FullPageStitch.Stitcher({ width: Math.round(m.fullW * s), height: Math.round(m.fullH * s), bg: info.bg });
                const maxRows = Math.max(1, Math.floor(FULL.maxParts / stitcher.cols));
                if (stitcher.rows > maxRows) {                    
                    limitH = Math.floor(maxRows * stitcher.segH / s);
                    stitcher.H = Math.round(limitH * s);
                    notes.push(`The page is ${Math.round(m.fullH).toLocaleString()} px tall; the first ${limitH.toLocaleString()} px were captured (${FULL.maxParts} images is the limit).`);
                    queue = remaining(p);
                }
            } else if (Math.abs(s - scale) > 0.01) {
                bmp.close();
                throw new Error('The page zoom changed during the capture. Try again without zooming.');
            }
            if (r.fullH > m.fullH + 1 && m.fullH < limitH) {     
                m = { ...m, fullH: r.fullH };
                stitcher.setHeight(Math.round(Math.min(m.fullH, limitH) * s));
                queue = remaining(p);
            }
            const sx = Math.round(r.clipX * s), sy = Math.round(r.clipY * s);
            await stitcher.add({ bmp, sx, sy, sw: Math.min(Math.round(r.viewW * s), bmp.width - sx), sh: Math.min(Math.round(r.viewH * s), bmp.height - sy),
                dx: Math.round(r.x * s), dy: Math.round(r.y * s) });
            const total = done + queue.length;
            captureProgress(c, 'CAPTURING', `Capturing ${done} of ${total}...`, done, total);
            if (queue.length) await page('hud', `Capturing ${done} of ${total}... Esc to cancel`);
        }
        captureProgress(c, 'STITCHING', 'Stitching images...');
        await page('hud', 'Stitching images...').catch(() => {});
        const parts = await stitcher.finish();
        if (parts.length > 1) notes.push(`The page was too large for one image, so it was saved as ${parts.length} images in order.`);
        return { parts, notes };
    } finally {
        chrome.tabs.onRemoved.removeListener(onRemoved);
        chrome.tabs.onUpdated.removeListener(onUpdated);
        chrome.tabs.onActivated.removeListener(onActivated);
        MarquisBadge.clear('scan', tabId);
        await chrome.scripting.executeScript({ target: { tabId }, func: () => window.__marquisFullPage?.restore() }).catch(() => {});
    }
}

function fullPageNotes(info) {
    const notes = [];
    if (info.mode === 'element') notes.push('This page scrolls inside a panel, so the image shows that panel in full.');
    if (info.frames?.crossOrigin) notes.push(`${info.frames.crossOrigin} embedded frame(s) from other sites appear as shown on screen; content scrolled inside them is not captured.`);
    if (info.notes?.includes('growing')) notes.push('The page kept loading more content (an endless feed), so it was captured as far as it had loaded.');
    if (info.notes?.includes('limit')) notes.push('The page is extremely long; it was captured up to 60,000 px.');
    if (info.notes?.includes('slow')) notes.push('Some content was still loading after 15 seconds and may be missing.');
    return notes;
}

async function captureWithRetry(c) {
    for (let attempt = 1; ; attempt++) {
        try {
            return await captureVisibleTab(c.windowId);
        } catch (err) {
            const rate = /MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND|quota/i.test(err.message);
            if (!rate || attempt >= FULL.captureRetries) {
                throw new Error(rate ? 'Chrome kept refusing screenshots (too many requests). Try again in a moment.' : `Chrome refused the screenshot: ${err.message}`);
            }
            await sleep(TILE_INTERVAL_MS * attempt);            
            c.check();
        }
    }
}

async function saveFullPage(c, tab, { parts, notes }) {
    captureProgress(c, 'EXPORTING', 'Saving...');
    const createdAt = Date.now();
    const ids = [];
    for (const [i, part] of parts.entries()) {
        const bmp = await createImageBitmap(part.blob);
        const suffix = parts.length > 1 ? ` (part ${i + 1} of ${parts.length})` : '';
        ids.push(await CaptureStore.add({ type: 'full', createdAt, title: (tab.title || '') + suffix, url: tab.url, width: part.width, height: part.height,
            blob: part.blob, thumb: await makeThumb(bmp), ...(parts.length > 1 ? { part: i + 1, parts: parts.length } : {}) }));
        bmp.close();
    }
    await chrome.tabs.create({ url: chrome.runtime.getURL(`preview.html?id=${ids[0]}`), windowId: tab.windowId, index: tab.index + 1, openerTabId: tab.id });
    captureProgress(c, 'COMPLETED', parts.length > 1 ? `Saved as ${parts.length} images.` : 'Saved.');
    return { id: ids[0], parts: parts.length, notes };
}

function isUrlAllowed(url) {
  return !['chrome://', 'chrome-extension://', 'moz-extension://', 'edge://', 'about:'].some(p => url.startsWith(p));
}

// ==========================================
// 🎬 SCREEN RECORDER WINDOW
// ==========================================
let _openingRecorder = null;

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action !== 'openRecorder') return false;
    _openingRecorder = _openingRecorder || openRecorder(request, sender).finally(() => { _openingRecorder = null; });
    _openingRecorder.then(() => sendResponse({ ok: true }), (err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
});

async function openRecorder(request, sender) {
    const { recorderWindowId } = await chrome.storage.session.get('recorderWindowId');
    if (recorderWindowId) {
        try {
            await chrome.windows.update(recorderWindowId, { focused: true, drawAttention: true });
            return;
        } catch { /* the window is gone: open a new one */ }
    }
    const params = new URLSearchParams();
    const tabId = Number.isInteger(request.tabId) ? request.tabId : sender.tab?.id;
    if (tabId) params.set('tab', String(tabId));
    const o = request.options || {};
    for (const k of ['mic', 'cam', 'draw']) if (k in o) params.set(k, o[k] ? '1' : '0');
    if (o.mode === 'screen' || o.mode === 'camera') params.set('mode', o.mode);
    const host = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
    const fit = host && host.state !== 'minimized' && host.width && host.height ? host : null;
    const width = Math.min(680, fit ? fit.width : 680), height = Math.min(680, fit ? fit.height : 680);
    const place = fit ? { left: fit.left + Math.round((fit.width - width) / 2), top: fit.top + Math.round((fit.height - height) / 2) } : {};
    const win = await chrome.windows.create({ url: chrome.runtime.getURL(`recorder.html?${params}`), type: 'popup', width, height, ...place, focused: true });
    await chrome.storage.session.set({ recorderWindowId: win.id });
}

chrome.windows.onRemoved.addListener(async (windowId) => {
    const { recorderWindowId } = await chrome.storage.session.get('recorderWindowId');
    if (windowId !== recorderWindowId) return;
    await chrome.storage.session.remove('recorderWindowId');
    MarquisBadge.clear('recorder');
    syncNotifyBadge(); 
});

// ==========================================
// UNINSTALL EXTENSION
// ==========================================
try {
    importScripts('/config.js'); 
} catch (e) {}

chrome.runtime.onInstalled.addListener(() => {
    if (typeof CONFIG !== "undefined" && CONFIG.UNINSTALL_URL) {
        chrome.runtime.setUninstallURL(CONFIG.UNINSTALL_URL);
        console.log("✅ Uninstall URL set:", CONFIG.UNINSTALL_URL);
    } else {
        console.warn("⚠️ CONFIG.UNINSTALL_URL not found");
    }

    Promise.all([chrome.storage.sync.get('marquis_theme'), chrome.storage.local.get('dockTheme')])
        .then(([sync, local]) => {
            if (!sync.marquis_theme && local.dockTheme) chrome.storage.sync.set({ marquis_theme: local.dockTheme });
        })
        .catch(err => console.warn('Theme migration skipped:', err));

    chrome.storage.local.get('screenshotMeta').then(({ screenshotMeta: meta }) => {
        if (!meta) return;
        const count = meta.type === 'visible' ? 1 : (meta.totalChunks || 0);
        return chrome.storage.local.remove(['screenshotMeta', ...Array.from({ length: count }, (_, i) => `chunk_${i}`)]);
    }).catch(err => console.warn('Screenshot buffer cleanup skipped:', err));

    injectDockLoaderIntoOpenTabs().catch(() => {});

    // An update can land mid-session: rebuild the focus rules and alarm from storage.
    syncFocus();
});


// ==========================================
// 🛡️ FOCUS TIMER: SITE BLOCKER + SESSION END
// ==========================================
importScripts('/scripts/dnr_registry.js', '/scripts/focus_timer.js');

const FOCUS_MAX_RULES = MarquisDnr.OWNERS.focus.last - MarquisDnr.OWNERS.focus.first + 1;
const FOCUS_ALARM = 'focusTimerEnd';

let focusSyncChain = Promise.resolve();
function syncFocus() {
    focusSyncChain = focusSyncChain.then(syncFocusNow).catch(err => console.warn('Focus sync failed:', err));
    return focusSyncChain;
}

async function syncFocusNow() {
    const { focusState: state, focusBlockedSites } = await chrome.storage.local.get(['focusState', 'focusBlockedSites']);
    if (state && state.isRunning && FocusTimer.secondsLeft(state) === 0) {
        await chrome.storage.local.remove('focusState'); 
        notifyFocusEnded(state.mode);
        return;
    }
    const blocking = !!(state && state.isRunning && state.mode === 'focus');
    await MarquisDnr.replace('focus', blocking ? await focusRules(focusBlockedSites || FocusTimer.DEFAULT_SITES) : []);
    if (state && state.isRunning) await chrome.alarms.create(FOCUS_ALARM, { when: FocusTimer.endsAt(state) });
    else await chrome.alarms.clear(FOCUS_ALARM);
}

async function focusRules(sites) {
    const rules = [];
    for (const site of sites) {
        const regex = FocusTimer.siteRegex(site);
        if (!regex || rules.length >= FOCUS_MAX_RULES) continue;
        const { isSupported } = await chrome.declarativeNetRequest.isRegexSupported({ regex });
        if (!isSupported) continue;
        rules.push({
            action: { type: 'redirect', redirect: { extensionPath: '/blocked.html' } },
            condition: { regexFilter: regex, resourceTypes: ['main_frame'] }
        });
    }
    return rules;
}

function notifyFocusEnded(mode) {
    notify(mode === 'focus'
        ? { id: 'focus_timer_ended', source: 'focus', level: 'success', title: 'Focus session complete', message: 'Blocked sites are open again. Time for a break.' }
        : { id: 'focus_timer_ended', source: 'focus', title: 'Break is over', message: 'Start another focus session when you are ready.' });
}

chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.focusState || changes.focusBlockedSites)) syncFocus();
});
chrome.alarms.onAlarm.addListener((alarm) => { if (alarm.name === FOCUS_ALARM) syncFocus(); });
chrome.runtime.onStartup.addListener(() => syncFocus());

chrome.runtime.onMessage.addListener((request) => {
    if (request.action === 'focusCheck') syncFocus();
});


// ==========================================
// DEVICE SIMULATOR FRAMING
// ==========================================
const SIMULATOR_URL = chrome.runtime.getURL('simulator.html');
let simulatorChain = Promise.resolve();

function setSimulatorTab(tabId, on) {
    const run = simulatorChain.then(async () => {
        const { simulatorTabs: list = [] } = await chrome.storage.session.get('simulatorTabs');
        if (on === list.includes(tabId)) return;
        const tabs = on ? [...list, tabId] : list.filter(id => id !== tabId);
        await chrome.storage.session.set({ simulatorTabs: tabs });
        await MarquisDnr.replace('simulator', tabs.length ? [{
            action: {
                type: 'modifyHeaders',
                responseHeaders: [
                    { header: 'X-Frame-Options', operation: 'remove' },
                    { header: 'Content-Security-Policy', operation: 'remove' }
                ]
            },
            condition: { tabIds: tabs, resourceTypes: ['sub_frame'] }
        }] : []);
    });
    simulatorChain = run.catch(err => console.warn('Simulator framing rule failed:', err));
    return run;
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action !== 'simulatorFraming') return false;
    // Only the simulator page itself, top level in a tab: it is web-accessible, so a site could frame it.
    if (!sender.tab || sender.frameId !== 0 || !String(sender.url).startsWith(SIMULATOR_URL)) {
        sendResponse({ ok: false, error: 'Not the simulator page' });
        return false;
    }
    setSimulatorTab(sender.tab.id, !!request.on)
        .then(() => sendResponse({ ok: true }), err => sendResponse({ ok: false, error: err.message }));
    return true;
});
chrome.tabs.onRemoved.addListener((tabId) => { setSimulatorTab(tabId, false).catch(() => {}); });
chrome.webNavigation.onCommitted.addListener(({ tabId, frameId, url }) => {
    if (frameId === 0 && !url.startsWith(SIMULATOR_URL)) setSimulatorTab(tabId, false).catch(() => {});
});


// ==========================================
// MARQUIS SHIELD
// ==========================================
importScripts('/scripts/shield.js', '/scripts/shield_engine.js', '/scripts/shield_custom.js', '/scripts/shield_privacy.js');
const SHIELD_SUBSCRIPTION_ALARM = 'shieldSubscriptions';
const SHIELD_SITE_ALARM = 'shieldSiteExpiry'; // next temporary Allowlist entry ends
chrome.alarms.onAlarm.addListener((alarm) => { if (alarm.name === SHIELD_SITE_ALARM) syncShield(); });
const SHIELD_SUBSCRIPTION_MAX = 5 * 1024 * 1024;
let shieldChain = Promise.resolve();
let shieldConfigLoad = null; 
let shieldEngineLoad = null;  

function syncShield() {
    shieldChain = shieldChain.then(syncShieldNow).catch(err => {
        console.warn('Shield sync failed:', err);
        return chrome.storage.session.set({ shieldStatus: { appliedAt: Date.now(), error: err.message } });
    });
    return shieldChain;
}

async function syncShieldNow() {
    const config = await ShieldCore.load();
    const now = Date.now();
    const expired = Object.keys(config.sites).filter(h => config.sites[h].until && config.sites[h].until <= now);
    if (expired.length) {
        for (const h of expired) ShieldCore.endTemporary(config.sites[h]);
        await ShieldCore.update({ sites: config.sites });
        return;
    }
    const next = ShieldCore.nextExpiry(config, now);
    if (next < Infinity) await chrome.alarms.create(SHIELD_SITE_ALARM, { when: next });
    else await chrome.alarms.clear(SHIELD_SITE_ALARM);
    const dnr = chrome.declarativeNetRequest;
    const enabled = await dnr.getEnabledRulesets();
    const ours = enabled.filter(id => id.startsWith('shield_'));
    const lists = await ShieldCore.catalog();
    const sizeOf = (ids) => lists.filter(r => ids.includes(r.id)).reduce((n, r) => n + r.rules, 0);
    const room = {
        rules: (await dnr.getAvailableStaticRuleCount()) + sizeOf(ours),
        rulesets: MarquisDnr.limits().enabledRulesets - (enabled.length - ours.length),
    };
    const { enable, skipped } = ShieldCore.rulesetsFor(config, lists, room);
    const disableRulesetIds = ours.filter(id => !enable.includes(id));
    const enableRulesetIds = enable.filter(id => !ours.includes(id));
    if (disableRulesetIds.length || enableRulesetIds.length) await dnr.updateEnabledRulesets({ disableRulesetIds, enableRulesetIds });
    const siteRules = ShieldCore.siteRules(config, Date.now(), { cspJs: !!ShieldPrivacy.caps().firefox });
    await MarquisDnr.replace('shieldSites', siteRules);
    const socialRules = ShieldCore.socialRules(config);
    await MarquisDnr.replace('shieldSocial', socialRules);
    const customRules = await syncShieldCustom(config, MarquisDnr.limits().shieldDynamic - siteRules.length - socialRules.length);
    const privacy = await ShieldPrivacy.apply(config).catch(err => ({ error: err.message }));
    const scripts = await syncShieldScripts(config, lists.filter(l => enable.includes(l.id)));
    await chrome.storage.session.set({ shieldStatus: {
        appliedAt: Date.now(), enabledRulesets: enable, skippedRulesets: skipped, siteRules: siteRules.length, socialRules: socialRules.length, scripts, customRules, privacy } });
    shieldEngineLoad = null; 
}

async function shieldCustomSources() {
    const { shieldCustomRules = '', shieldSubscriptions = [] } = await chrome.storage.local.get(['shieldCustomRules', 'shieldSubscriptions']);
    return [{ source: 'custom', text: shieldCustomRules },
        ...shieldSubscriptions.filter(s => s.enabled && s.text).map(s => ({ source: s.url, text: s.text }))];
}

async function syncShieldCustom(config, room) {
    if (!config.enabled) {
        await MarquisDnr.replace('shieldCustom', []);
        return 0;
    }
    const { network, report } = ShieldCustom.compile(await shieldCustomSources(), room);
    const kept = [];
    let r = 0;
    for (const entry of report) {
        if (entry.status !== 'network') continue;
        const rule = network[r++];
        if (rule.condition.regexFilter) {
            const { isSupported, reason } = await chrome.declarativeNetRequest.isRegexSupported({ regex: rule.condition.regexFilter, isCaseSensitive: !!rule.condition.isUrlFilterCaseSensitive });
            if (!isSupported) { Object.assign(entry, { status: 'unsupported', reason: `regex not supported by this browser (${reason})` }); continue; }
        }
        kept.push(rule);
    }
    try { await MarquisDnr.replace('shieldCustom', kept); }
    catch (err) { report.unshift({ source: 'custom', line: 0, text: '', status: 'invalid', reason: `The browser refused the custom rules: ${err.message}` }); }
    await chrome.storage.session.set({ shieldCustomReport: report });
    return kept.length;
}

async function refreshShieldSubscriptions(all) {
    const { shieldSubscriptions: subs = [] } = await chrome.storage.local.get('shieldSubscriptions');
    let changed = false;
    for (const sub of subs) {
        
        if (!sub.enabled || (!all && (sub.text || sub.checkedAt))) continue;
        try {
            if (!/^https:\/\//.test(sub.url)) throw new Error('only https:// subscriptions are downloaded');
            const res = await fetch(sub.url, { credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-cache' });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            if (/text\/html/i.test(res.headers.get('content-type') || '')) throw new Error('the server sent a web page, not a filter list');
            const text = await res.text();
            if (text.length > SHIELD_SUBSCRIPTION_MAX) throw new Error('larger than 5 MB');
            if (/^\s*</.test(text) || !text.split('\n').some(l => l.trim() && !/^\s*[![]/.test(l))) throw new Error('no filters found');
            const title = (text.split('\n', 40).find(l => /^!\s*Title:/i.test(l)) || '').replace(/^!\s*Title:\s*/i, '').trim().slice(0, 120);
            Object.assign(sub, { text, title: title || sub.title, fetchedAt: Date.now(), error: null });
        } catch (err) {
            Object.assign(sub, { error: err.message, checkedAt: Date.now() });
        }
        changed = true;
    }
    if (changed) await chrome.storage.local.set({ shieldSubscriptions: subs });
}
chrome.alarms.onAlarm.addListener((alarm) => { if (alarm.name === SHIELD_SUBSCRIPTION_ALARM) refreshShieldSubscriptions(true); });
chrome.runtime.onInstalled.addListener(() => chrome.alarms.create(SHIELD_SUBSCRIPTION_ALARM, { periodInMinutes: 24 * 60 }));

async function syncShieldScripts(config, lists) {
    const ours = (await chrome.scripting.getRegisteredContentScripts()).map(s => s.id).filter(id => id.startsWith('shield_'));
    const ALL = ['http://*/*', 'https://*/*'];
    const want = [];
    const register = (id, key, matches, extra) => {
        const scope = ShieldCore.scriptScope(config, key);
        const opts = (exclude) => ({ runAt: 'document_start', allFrames: true, excludeMatches: exclude, ...extra });
        if (scope.base) want.push({ id, matches, ...opts(scope.base) });
        scope.extra.forEach((x, i) => {
            const m = matches === ALL ? x.matches : x.matches.filter(p => matches.some(q => patternOverlap(p, q)));
            if (m.length) want.push({ id: `${id}_site${i}`, matches: m, ...opts(x.exclude) });
        });
    };
    if (config.enabled) {
        register('shield_cosmetics', 'cosmetic', ALL, { js: ['scripts/shield_content.js'] });
        for (const l of lists) {
            if (l.scriptlets && l.scriptlets.file) register(`shield_js_${l.id}`, 'scriptlets', l.scriptlets.hosts.map(h => ShieldCore.hostPattern(h)), { js: [l.scriptlets.file], world: 'MAIN' });
        }
        if (config.video.enabled) register('shield_video', 'video', ALL, { js: VIDEO_SCRIPTS });
    }
    const drop = ours.filter(id => !want.some(s => s.id === id));
    const keep = want.filter(s => ours.includes(s.id));
    const add = want.filter(s => !ours.includes(s.id));
    if (drop.length) await chrome.scripting.unregisterContentScripts({ ids: drop });
    if (keep.length) await chrome.scripting.updateContentScripts(keep);
    if (add.length) await chrome.scripting.registerContentScripts(add);
    return want.length;
}

const VIDEO_SCRIPTS = ['scripts/video/registry.js', ...['youtube', 'twitch', 'facebook', 'instagram', 'vimeo', 'dailymotion', 'jwplayer', 'videojs', 'plyr', 'shaka']
    .map(n => `scripts/video/adapters/${n}.js`), 'scripts/shield_video.js'];

function patternOverlap(a, b) {
    const h = (p) => p.replace(/^\*:\/\/(\*\.)?/, '').replace(/\/\*$/, '');
    const sub = (p) => p.startsWith('*://*.');
    const x = h(a), y = h(b);
    return x === y || (sub(b) && x.endsWith('.' + y)) || (sub(a) && y.endsWith('.' + x));
}

function shieldEngine(kind = 'lists') {
    shieldEngineLoad ||= {};
    shieldEngineLoad[kind] ||= (async () => {
        const presets = await (await fetch(chrome.runtime.getURL('shield/cosmetic/presets.json'))).json();
        const { shieldStatus } = await chrome.storage.session.get('shieldStatus');
        const withCosmetics = (await ShieldCore.catalog()).filter(l => l.cosmetic).map(l => l.id);
        const ids = (kind === 'aggressive' ? presets.aggressive : (shieldStatus && shieldStatus.enabledRulesets) || [])
            .filter(id => withCosmetics.includes(id));
        const bin = async (name) => ShieldEngine.FiltersEngine.deserialize(new Uint8Array(
            await (await fetch(chrome.runtime.getURL(`shield/cosmetic/${name}.bin`))).arrayBuffer()));
        const preset = Object.keys(presets).find(m => presets[m].length === ids.length && presets[m].every(id => ids.includes(id)));
        const engines = preset ? [await bin(`preset_${preset}`)] : await Promise.all(ids.map(bin));
        const { cosmetic } = ShieldCustom.compile(await shieldCustomSources(), 0);
        if (cosmetic) engines.push(ShieldEngine.FiltersEngine.parse(cosmetic, { loadCosmeticFilters: true, loadNetworkFilters: true, loadExtendedSelectors: true }));
        return engines.length > 1 ? ShieldEngine.FiltersEngine.merge(engines) : engines[0] || null;
    })().catch(err => { if (shieldEngineLoad) delete shieldEngineLoad[kind]; throw err; });
    return shieldEngineLoad[kind];
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action !== 'shieldCosmetics' || !sender.tab || !/^https?:/.test(sender.url || '')) return false;
    shieldCosmetics(request, sender).then(sendResponse, (err) => { console.warn('Shield cosmetics failed:', err); sendResponse(null); });
    return true;
});

async function shieldCosmetics(request, sender) {
    const config = await (shieldConfigLoad ||= ShieldCore.load());
    const hostname = ShieldCore.hostOf(sender.url);
    if (!config.enabled || !hostname || ShieldCore.siteOff(config, hostname)) return null;
    if (!ShieldCore.effective(config, hostname, 'cosmetic').value) return null;
    const engine = await shieldEngine(ShieldCore.effective(config, hostname, 'level').value === 'aggressive' ? 'aggressive' : 'lists');
    if (!engine) return null;
    const start = !!request.start;
    const list = (v) => Array.isArray(v) ? v.filter(s => typeof s === 'string').slice(0, 5000) : [];
    const { styles, extended } = engine.getCosmeticsFilters({
        url: sender.url, hostname, domain: ShieldEngine.getDomain(hostname) || hostname,
        classes: list(request.classes), ids: list(request.ids), hrefs: list(request.hrefs),
        getBaseRules: start, getRulesFromHostname: start, getExtendedRules: start, getRulesFromDOM: !start, getInjectionRules: false,
    });
    if (styles) await chrome.scripting.insertCSS({ target: { tabId: sender.tab.id, frameIds: [sender.frameId] }, css: styles, origin: 'USER' });
    return start ? { extended } : {};
}

chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.shieldConfig) shieldConfigLoad = null;
    if (changes.shieldSubscriptions) refreshShieldSubscriptions(false);
    if (changes.shieldConfig || changes.shieldCustomRules || changes.shieldSubscriptions) syncShield();
});
chrome.runtime.onStartup.addListener(() => syncShield());
if (chrome.permissions && chrome.permissions.onAdded) chrome.permissions.onAdded.addListener(() => syncShield());
if (chrome.permissions && chrome.permissions.onRemoved) chrome.permissions.onRemoved.addListener(() => syncShield());
chrome.runtime.onInstalled.addListener(() => syncShield());

const VIDEO_KINDS = ['ad', 'overlay', 'error', 'anti-adblock', 'ad-request', 'sdk'];
const VIDEO_OUTCOMES = ['skipped', 'unsuccessful', 'overlay-removed', 'not-removable', 'detected', 'compat', 'network-blocked', 'sdk-replaced'];
let videoChain = Promise.resolve();
function logVideo(entry, incognito) {
    videoChain = videoChain.then(async () => {
        const { shieldVideoActivity: list = [] } = await chrome.storage.session.get('shieldVideoActivity');
        await chrome.storage.session.set({ shieldVideoActivity: [entry, ...list].slice(0, 200) });
    }).catch(err => console.warn('Video activity not saved:', err));
    if (!incognito) queueShieldStat({ at: entry.at, video: entry.outcome });
}
chrome.runtime.onMessage.addListener((request, sender) => {
    if (request.action !== 'shieldVideoEvent' || !sender.tab) return;
    const host = ShieldCore.hostOf(sender.url || '');
    const outcome = request.outcome === 'hidden' ? 'overlay-removed' : request.outcome; // 2.0 name
    if (!host || !VIDEO_KINDS.includes(request.kind) || !VIDEO_OUTCOMES.slice(0, 6).includes(outcome)) return;
    const entry = { at: Date.now(), host, player: String(request.player || 'html5').slice(0, 20), kind: request.kind, outcome };
    if (Number.isFinite(request.seconds)) entry.seconds = Math.max(0, Math.min(86400, Math.round(request.seconds)));
    if (request.detail) entry.detail = String(request.detail).slice(0, 80);
    logVideo(entry, sender.tab.incognito);
});

const VIDEO_AD_REQUEST = /imasdk\.googleapis\.com\/js\/sdkloader|\/gampad\/ads\?[^#]*(output=(xml_)?vast|output=vmap|env=vp|ad_type=video)|[/?&._-]v(ast|map)([/?&.=_-]|\d|$)/i;
function videoAdRequest(url, listId) { return /^shield_marquis_video/.test(listId || '') || VIDEO_AD_REQUEST.test(url); }

chrome.webRequest.onBeforeRedirect.addListener((d) => {
    if (d.tabId < 0 || !String(d.redirectUrl || '').startsWith(chrome.runtime.getURL('shield/redirects/google-ima3.js'))) return;
    const site = ShieldCore.hostOf(d.initiator || d.documentUrl || d.originUrl || '') || ShieldCore.hostOf(d.url);
    tabIncognito(d.tabId).then(incognito => logVideo({ at: Date.now(), host: site, player: 'ima', kind: 'sdk', outcome: 'sdk-replaced', detail: 'IMA SDK stand-in' }, incognito));
}, { urls: ['http://*/*', 'https://*/*'], types: ['script'] });


// ==========================================
// SHIELD INSPECTOR AND STATISTICS
// ==========================================
importScripts('/scripts/shield_stats.js');
const SHIELD_INSPECT_MAX = 200;
const SHIELD_HOSTS_MAX = 1000;
const FEEDBACK = { permissions: ['declarativeNetRequestFeedback'] };
let hostIndexLoad = null;
let trackerLoad = null;
const inspectQueue = new Map(); 
let statQueue = [];
let shieldFlushTimer = 0;
let shieldFlushChain = Promise.resolve();

function hostIndex() {
    hostIndexLoad ||= fetch(chrome.runtime.getURL('shield/hostindex.json')).then(r => r.json())
        .catch(err => { hostIndexLoad = null; throw err; });
    return hostIndexLoad;
}

function trackerDb() {
    trackerLoad ||= fetch(chrome.runtime.getURL('shield/trackers.json')).then(r => r.json())
        .catch(err => { trackerLoad = null; throw err; });
    return trackerLoad;
}

async function likelyList(host, enabled) {
    const index = await hostIndex();
    const labels = host.split('.');
    for (let i = 0; i < labels.length - 1; i++) {
        const hit = index.hosts[labels.slice(i).join('.')];
        const id = hit && hit.map(n => index.lists[n]).find(l => enabled.includes(l));
        if (id) return id;
    }
    return null;
}

async function exactRule(d) {
    const dnr = chrome.declarativeNetRequest;
    if (typeof dnr.testMatchOutcome !== 'function' || !(await chrome.permissions.contains(FEEDBACK))) return null;
    try {
        const { matchedRules = [] } = await dnr.testMatchOutcome({ url: d.url, type: d.type, tabId: d.tabId,
            initiator: d.originUrl || d.documentUrl || d.initiator, method: (d.method || 'get').toLowerCase() });
        return shieldRuleOwner(matchedRules.find(m => m.rulesetId.startsWith('shield_') || shieldRuleOwner(m)));
    } catch { return null; }
}

function shieldRuleOwner(m) {
    if (!m) return null;
    if (m.rulesetId.startsWith('shield_')) return { listId: m.rulesetId };
    const o = MarquisDnr.OWNERS.shieldCustom;
    return m.rulesetId === '_dynamic' && m.ruleId >= o.first && m.ruleId <= o.last ? { listId: 'custom' } : null;
}

chrome.webRequest.onErrorOccurred.addListener((d) => {
    if (d.tabId < 0 || d.type === 'main_frame') return;
    const chromeBlock = /ERR_BLOCKED_BY_CLIENT/.test(d.error);
    if (!chromeBlock && d.error !== 'NS_ERROR_ABORT') return;
    recordShieldBlock(d, chromeBlock).catch(err => console.warn('Shield inspector:', err));
}, { urls: ['http://*/*', 'https://*/*'] });

async function recordShieldBlock(d, chromeBlock) {
    const host = ShieldCore.hostOf(d.url);
    if (!host) return;
    const config = await (shieldConfigLoad ||= ShieldCore.load());
    if (!config.enabled) return;
    const site = ShieldCore.hostOf(d.initiator || d.documentUrl || d.originUrl || '');
    if (site && ShieldCore.siteOff(config, site)) return;
    blocklistCache ||= await SiteBlocklist.load();
    if (SiteBlocklist.match(blocklistCache, host)) return;
    const { shieldStatus } = await chrome.storage.session.get('shieldStatus');
    const enabled = (shieldStatus && shieldStatus.enabledRulesets) || [];
    const exact = chromeBlock ? null : await exactRule(d);
    const listId = exact ? exact.listId : await likelyList(host, enabled);
    if (!listId && !chromeBlock) return; // Firefox: an abort Shield cannot account for
    const list = listId && (await ShieldCore.catalog()).find(l => l.id === listId);
    const event = {
        at: Date.now(), t: d.timeStamp, url: d.url.slice(0, 500), host, type: d.type, site,
        thirdParty: site ? (ShieldEngine.getDomain(site) || site) !== (ShieldEngine.getDomain(host) || host) : null,
        listId, category: listId === 'custom' ? 'custom' : list ? list.category : null,
        basis: exact ? 'exact' : listId ? 'likely' : 'unattributed', result: chromeBlock ? 'blocked' : 'stopped',
    };
    if (!inspectQueue.has(d.tabId)) inspectQueue.set(d.tabId, []);
    inspectQueue.get(d.tabId).push(event);
    shieldFlushTimer ||= setTimeout(flushShieldEvents, 1000); 
    const incognito = d.incognito ?? await tabIncognito(d.tabId);
    if (!incognito) queueShieldStat({ at: event.at, category: event.category, basis: event.basis, listId, site, domain: host });
    if (videoAdRequest(d.url, listId)) logVideo({ at: event.at, host: site || host, player: 'network', kind: 'ad-request', outcome: 'network-blocked', detail: host }, incognito);
}

const incognitoTabs = new Map(); 
async function tabIncognito(tabId) {
    if (!incognitoTabs.has(tabId)) incognitoTabs.set(tabId, await chrome.tabs.get(tabId).then(t => !!t.incognito, () => false));
    return incognitoTabs.get(tabId);
}

async function showShieldCount(tabId, count) {
    const config = await (shieldConfigLoad ||= ShieldCore.load());
    if (config.badge && config.enabled && count > 0) MarquisBadge.set('shield', { text: count > 999 ? '999+' : String(count), color: '#475569' }, tabId);
    else MarquisBadge.clear('shield', tabId);
}
async function syncShieldBadges() {
    await MarquisBadge.restore();
    const all = await chrome.storage.session.get(null);
    const counts = Object.entries(all).filter(([k]) => k.startsWith('shieldCount_')).map(([k, v]) => [Number(k.slice(12)), v]);
    const shown = Object.entries(MarquisBadge.state().tabs).filter(([, owners]) => owners.shield).map(([t]) => Number(t));
    for (const tabId of new Set([...shown, ...counts.map(([t]) => t)])) await showShieldCount(tabId, (counts.find(([t]) => t === tabId) || [0, 0])[1]);
}

function queueShieldStat(e) {
    statQueue.push(e);
    shieldFlushTimer ||= setTimeout(flushShieldEvents, 1000);
}

function flushShieldEvents() {
    shieldFlushTimer = 0;
    const tabs = [...inspectQueue];
    inspectQueue.clear();
    const stats = statQueue;
    statQueue = [];
    shieldFlushChain = shieldFlushChain.then(async () => {
        const db = tabs.length ? await trackerDb().catch(() => null) : null;
        for (const [tabId, events] of tabs) {
            const key = `shieldInspect_${tabId}`, countKey = `shieldCount_${tabId}`, hostsKey = `shieldHosts_${tabId}`;
            const { [key]: list = [], [countKey]: count = 0, [hostsKey]: tally = { hosts: {}, more: 0 } } =
                await chrome.storage.session.get([key, countKey, hostsKey]);
            const attributed = count + events.filter(e => e.basis !== 'unattributed').length;
            for (const e of events) {
                let h = tally.hosts[e.host];
                if (!h && Object.keys(tally.hosts).length >= SHIELD_HOSTS_MAX) { tally.more++; continue; }
                h ||= tally.hosts[e.host] = { n: 0, u: 0, listId: null, category: null, service: ShieldCore.serviceOf(db, e.host) };
                if (e.basis === 'unattributed') h.u++;
                else { h.n++; h.listId ||= e.listId; h.category ||= e.category; }
                if (e.thirdParty === false) h.firstParty = true; // the page's own site (same registrable domain): where first-party tracking hides
                h.kind = ShieldCore.purposeOf(h.service); // purpose; the list category stays in h.category
            }
            await chrome.storage.session.set({ [key]: [...events.reverse(), ...list].slice(0, SHIELD_INSPECT_MAX), [countKey]: attributed, [hostsKey]: tally });
            if (attributed) await showShieldCount(tabId, attributed);
        }
        if (!stats.length) return;
        const s = await ShieldStats.load();
        for (const e of stats) {
            if (e.video) ShieldStats.addVideo(s, e.at, e.video);
            else ShieldStats.addBlock(s, e);
        }
        await chrome.storage.local.set({ shieldStats: ShieldStats.trim(s) });
    }).catch(err => console.warn('Shield statistics not saved:', err));
    return shieldFlushChain;
}

chrome.webNavigation.onCommitted.addListener(({ tabId, frameId }) => {
    if (frameId !== 0) return;
    inspectQueue.delete(tabId);
    chrome.storage.session.remove([`shieldInspect_${tabId}`, `shieldCount_${tabId}`, `shieldHosts_${tabId}`]).catch(() => {});
    MarquisBadge.clear('shield', tabId);
});
chrome.tabs.onRemoved.addListener((tabId) => {
    inspectQueue.delete(tabId);
    incognitoTabs.delete(tabId);
    chrome.storage.session.remove([`shieldInspect_${tabId}`, `shieldCount_${tabId}`, `shieldHosts_${tabId}`]).catch(() => {});
});
chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes.shieldConfig) syncShieldBadges().catch(() => {}); });

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action !== 'shieldInspect') return false;
    if (!String(sender.url || '').startsWith(chrome.runtime.getURL(''))) { sendResponse(null); return false; }
    shieldInspect(Number(request.tabId)).then(sendResponse, err => sendResponse({ events: [], error: err.message }));
    return true;
});

async function shieldInspect(tabId) {
    await flushShieldEvents();
    const key = `shieldInspect_${tabId}`, countKey = `shieldCount_${tabId}`, hostsKey = `shieldHosts_${tabId}`;
    const { [key]: events = [], [countKey]: total = 0, [hostsKey]: tally = { hosts: {}, more: 0 } } =
        await chrome.storage.session.get([key, countKey, hostsKey]);
    const domains = Object.entries(tally.hosts).map(([host, h]) => ({ host, ...h }))
        .sort((a, b) => b.n - a.n || b.u - a.u || a.host.localeCompare(b.host));
    const summary = { total, other: domains.reduce((s, d) => s + d.u, 0), cap: SHIELD_INSPECT_MAX, more: tally.more, domains };
    const exact = await chrome.permissions.contains(FEEDBACK).catch(() => false);
    const dnr = chrome.declarativeNetRequest;
    if (exact && typeof dnr.getMatchedRules === 'function' && events.some(e => e.basis !== 'exact')) {
        const { rulesMatchedInfo = [] } = await dnr.getMatchedRules({ tabId, minTimeStamp: Math.min(...events.map(e => e.t || e.at)) - 1000 });
        const lists = await ShieldCore.catalog();
        for (const e of events) {
            if (e.basis === 'exact' || !e.t) continue;
            const m = rulesMatchedInfo.filter(r => Math.abs(r.timeStamp - e.t) < 1000).sort((a, b) => Math.abs(a.timeStamp - e.t) - Math.abs(b.timeStamp - e.t))[0];
            const owner = m && shieldRuleOwner(m.rule);
            if (!owner) continue;
            const list = lists.find(l => l.id === owner.listId);
            Object.assign(e, { basis: 'exact', listId: owner.listId, category: owner.listId === 'custom' ? 'custom' : list ? list.category : null, rule: m.rule.ruleId });
        }
    }
    return { events, exact, ...summary };
}


// ==========================================
// SHIELD REPAIR AND ELEMENT PICKER
// ==========================================
const isExtensionPage = (sender) => String(sender.url || '').startsWith(chrome.runtime.getURL(''));

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (!['shieldRepairInfo', 'shieldPickerStart', 'shieldPickerSave'].includes(request.action)) return false;
    const work = request.action === 'shieldPickerSave' ? shieldPickerSave(request, sender)
        : !isExtensionPage(sender) ? Promise.resolve({ ok: false, error: 'Not an extension page' })
        : request.action === 'shieldRepairInfo' ? shieldRepairInfo(Number(request.tabId))
        : chrome.scripting.executeScript({ target: { tabId: Number(request.tabId) }, files: ['scripts/shield_picker.js'] }).then(() => ({ ok: true }));
    work.then(sendResponse, err => sendResponse({ ok: false, error: err.message }));
    return true;
});

async function shieldRepairInfo(tabId) {
    const tab = await chrome.tabs.get(tabId);
    const site = ShieldCore.hostOf(tab.url || '');
    if (!site) return { ok: false, error: 'Shield does not filter this page.' };
    const config = await ShieldCore.load();
    const [{ events }, lists, { shieldStatus }, { shieldVideoActivity: video = [] }] = await Promise.all([
        shieldInspect(tabId), ShieldCore.catalog(), chrome.storage.session.get('shieldStatus'), chrome.storage.session.get('shieldVideoActivity')]);
    const enabled = (shieldStatus && shieldStatus.enabledRulesets) || [];
    const labels = site.split('.');
    const chain = labels.map((_, i) => labels.slice(i).join('.'));
    const scriptletLists = lists.filter(l => enabled.includes(l.id) && l.scriptlets && l.scriptlets.hosts && l.scriptlets.hosts.some(h => chain.includes(h))).map(l => l.name);
    const byHost = {};
    for (const e of events) (byHost[e.host] ||= { host: e.host, count: 0, firstParty: e.thirdParty === false, lists: new Set() }).count++, e.listId && byHost[e.host].lists.add(e.listId);
    const blocked = Object.values(byHost).map(b => ({ ...b, lists: [...b.lists] })).sort((a, b) => (b.firstParty - a.firstParty) || (b.count - a.count));
    const state = { enabled: config.enabled, off: ShieldCore.siteOff(config, site), profile: ShieldCore.siteProfile(config, site),
        blockedByBlocklist: !!SiteBlocklist.match(blocklistCache ||= await SiteBlocklist.load(), site) };
    const suggestions = [];

    for (const b of blocked.slice(0, 5)) suggestions.push({ kind: 'allow', hosts: [b.host],
        why: `${b.count} request${b.count > 1 ? 's' : ''} to ${b.host} ${b.firstParty ? '(part of this site) ' : ''}did not load${b.lists.length ? ` (blocked by ${b.lists.map(id => id === 'custom' ? 'your filters' : (lists.find(l => l.id === id) || {}).name || id).join(', ')})` : ''}.` });
    suggestions.push({ kind: 'cosmetic', why: 'Element hiding may be hiding something the page needs (a button, a form, a video).' });
    if (scriptletLists.length) suggestions.push({ kind: 'scriptlets', why: `Scriptlets from ${scriptletLists.join(', ')} change how this site's scripts run.` });
    suggestions.push({ kind: 'pause', why: 'Turns Shield off for this site only, for a while. Use it to check whether Shield is involved at all.' });
    return { ok: true, site, state, evidence: { blocked, scriptletLists, video: video.filter(v => v.host === site).slice(0, 20), inspector: events.length }, suggestions };
}

async function shieldPickerSave(request, sender) {
    if (!sender.tab || sender.frameId !== 0) return { ok: false, error: 'Only the page itself can save' };
    const site = ShieldCore.hostOf(sender.url || '');
    const selector = String(request.selector || '').trim();
    if (!site || !selector || selector.length > 500 || /[\r\n]|#@?[?$%]?#|^\+js/.test(selector)) return { ok: false, error: 'Not a usable selector' };
    const rule = `${site}##${selector}`;
    if (!ShieldEngine.parseFilters(rule, { loadNetworkFilters: false, loadCosmeticFilters: true }).cosmeticFilters.length) {
        return { ok: false, error: 'The filter engine does not accept that selector' };
    }
    const { shieldCustomRules = '' } = await chrome.storage.local.get('shieldCustomRules');
    const lines = shieldCustomRules.split('\n');
    if (!lines.includes(rule)) await ShieldCore.setCustomRules([...lines.filter(Boolean), rule].join('\n'));
    return { ok: true, rule };
}


// ==========================================
// SHIELD "FORGET ME WHEN I CLOSE THIS SITE"
// ==========================================
const FORGET_MAX_ATTEMPTS = 5;
let forgetChain = Promise.resolve();
const queueForget = (fn) => (forgetChain = forgetChain.then(fn).catch(err => console.warn('Forget me:', err)));
const forgetDomain = (host) => (globalThis.ShieldEngine && ShieldEngine.getDomain(host)) || host;
const tabHost = (t) => ShieldCore.hostOf(t.url || t.pendingUrl || '');

// The site entry whose Forget me applies to host now, or null.
function forgetOwner(config, host) {
    if (!host || !config.enabled) return null;
    const e = ShieldCore.effective(config, host, 'forget');
    return e.value === true && e.source === 'site' ? e.host : null;
}

async function loadForgetPending() {
    const { shieldForgetPending: raw = {} } = await chrome.storage.local.get('shieldForgetPending');
    const out = {};
    for (const [key, v] of Object.entries(raw || {})) {
        const hosts = Array.isArray(v) ? v : v && Array.isArray(v.hosts) ? v.hosts : [];
        if (!hosts.length) continue;
        out[key] = { hosts: [...new Set(hosts)].slice(0, 50), attempts: (v && v.attempts) || 0 };
        if (v && v.error) out[key].error = String(v.error).slice(0, 200);
    }
    return out;
}

function regroupForget(config, pending, tabs) {
    const next = {};
    const add = (owner, host, from) => {
        const e = next[owner] ||= { hosts: [], attempts: from ? from.attempts : 0, ...(from && from.error ? { error: from.error } : {}) };
        if (!e.hosts.includes(host) && e.hosts.length < 50) e.hosts.push(host);
    };
    for (const [key, e] of Object.entries(pending)) {
        for (const host of e.hosts) { const owner = forgetOwner(config, host); if (owner) add(owner, host, owner === key ? e : null); }
    }
    for (const t of tabs) {
        if (t.incognito) continue;
        const host = tabHost(t), owner = forgetOwner(config, host);
        if (owner) add(owner, host, pending[owner]);
    }
    return next;
}

async function reconcileForget(tabs) {
    const config = await ShieldCore.load();
    if (!config.enabled) return null;
    const before = await loadForgetPending();
    const pending = regroupForget(config, before, tabs || await chrome.tabs.query({}));
    if (JSON.stringify(pending) !== JSON.stringify(before)) await chrome.storage.local.set({ shieldForgetPending: pending });
    return pending;
}

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
    if (!info.url || tab.incognito) return;
    queueForget(async () => {
        const config = await ShieldCore.load();
        const host = ShieldCore.hostOf(info.url), owner = forgetOwner(config, host);
        if (!owner) return;
        const pending = await loadForgetPending();
        const e = pending[owner] ||= { hosts: [], attempts: 0 };
        if (e.hosts.includes(host) || e.hosts.length >= 50) return;
        e.hosts.push(host);
        await chrome.storage.local.set({ shieldForgetPending: pending });
    });
});
chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes.shieldConfig) queueForget(() => reconcileForget()); });

function forgetClosedSites({ retry = false } = {}) {
    return queueForget(async () => {
        const tabs = await chrome.tabs.query({});
        const pending = await reconcileForget(tabs);
        if (!pending) return;
        const open = new Set(tabs.map(tabHost).filter(Boolean).map(forgetDomain));
        for (const [key, entry] of Object.entries(pending)) {
            if (retry) entry.attempts = 0;
            if (entry.attempts >= FORGET_MAX_ATTEMPTS || entry.hosts.some(h => open.has(forgetDomain(h)))) continue;
            
            const config = await ShieldCore.load();
            const hosts = entry.hosts.filter(h => forgetOwner(config, h) === key);
            if (!hosts.length) { delete pending[key]; continue; }
            const result = await ShieldPrivacy.forget(hosts);
            const { shieldForgetLog: log = [] } = await chrome.storage.session.get('shieldForgetLog');
            await chrome.storage.session.set({ shieldForgetLog: [{ at: Date.now(), site: key, ...result }, ...log].slice(0, 50) });
            if (result.ok) delete pending[key];
            else Object.assign(entry, { attempts: entry.attempts + 1, error: String(result.error || 'unknown error').slice(0, 200) });
        }
        await chrome.storage.local.set({ shieldForgetPending: pending });
    });
}

async function tabsSettled() {
    let last = -1, stable = 0;
    for (let i = 0; i < 60 && stable < 3; i++) {
        await new Promise(r => setTimeout(r, 1000));
        const n = (await chrome.tabs.query({})).length;
        stable = n === last ? stable + 1 : 0;
        last = n;
    }
}
chrome.tabs.onRemoved.addListener(() => { forgetClosedSites(); });
chrome.runtime.onStartup.addListener(() => { tabsSettled().then(() => forgetClosedSites()); });
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action !== 'shieldForgetRetry' || !String(sender.url || '').startsWith(chrome.runtime.getURL(''))) return false;
    forgetClosedSites({ retry: true }).then(() => sendResponse({ ok: true }), err => sendResponse({ ok: false, error: err.message }));
    return true;
});


// ==========================================
// WEBSITE BLOCKLIST
// ==========================================
importScripts('/scripts/site_blocklist.js');
const SITE_BLOCKED_URL = chrome.runtime.getURL('site_blocked.html');
let blocklistChain = Promise.resolve();
let blocklistCache = null;

function syncBlocklist() {
    const run = blocklistChain.then(async () => {
        blocklistCache = await SiteBlocklist.load();
        await MarquisDnr.replace('blocklist', SiteBlocklist.rules(blocklistCache));
    });
    blocklistChain = run.catch(err => console.warn('Blocklist sync failed:', err));
    return run;
}
chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes.siteBlocklist) syncBlocklist(); });
chrome.runtime.onStartup.addListener(() => syncBlocklist());
chrome.runtime.onInstalled.addListener(() => syncBlocklist());

chrome.webNavigation.onBeforeNavigate.addListener(async ({ tabId, frameId, url }) => {
    if (frameId !== 0) return;
    const host = ShieldCore.hostOf(url);
    if (!host) return;
    blocklistCache ||= await SiteBlocklist.load();
    const entry = SiteBlocklist.match(blocklistCache, host);
    if (entry) await chrome.storage.session.set({ [`siteBlocked_${tabId}`]: { host: entry.host, scope: entry.scope, url } });
});
chrome.tabs.onRemoved.addListener((tabId) => { chrome.storage.session.remove(`siteBlocked_${tabId}`).catch(() => {}); });

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action !== 'siteBlockedInfo' && request.action !== 'siteUnblock') return false;
    if (!sender.tab || sender.frameId !== 0 || !String(sender.url).startsWith(SITE_BLOCKED_URL)) {
        sendResponse({ ok: false, error: 'Not the blocked-site page' });
        return false;
    }
    const key = `siteBlocked_${sender.tab.id}`;
    (async () => {
        const { [key]: info } = await chrome.storage.session.get(key);
        if (request.action === 'siteBlockedInfo') return info || {};
        if (!info) return { ok: false, error: 'This tab has no blocked site to open.' };
        await SiteBlocklist.remove(info.host);
        await syncBlocklist(); 
        await chrome.storage.session.remove(key);
        return { ok: true, url: info.url };
    })().then(sendResponse, err => sendResponse({ ok: false, error: err.message }));
    return true;
});


// ==========================================
// 🧩 FLOATING DOCK INJECTION
// ==========================================
const DOCK_FILES = ['scripts/safe_html.js', 'scripts/kanban_store.js', 'scripts/focus_timer.js', 'scripts/mq_float.js', 'scripts/screen_picker.js', 'scripts/tool_registry.js', 'scripts/inject_dock.js'];

chrome.runtime.onMessage.addListener((request, sender) => {
    if (request.action !== 'injectDock' || !sender.tab) return;
    chrome.scripting.executeScript({ target: { tabId: sender.tab.id, frameIds: [sender.frameId] }, files: DOCK_FILES })
        .catch(err => console.warn('Dock injection skipped:', err.message));
});

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action !== 'captureVisibleForPicker' || !sender.tab) return false;
    const tab = sender.tab;
    (async () => {
        await setOwnUiHidden(tab.id, true);
        try { return { dataUrl: await captureVisibleTab(tab.windowId) }; }
        finally { await setOwnUiHidden(tab.id, false); }
    })().then(sendResponse, err => sendResponse({ error: err.message || String(err) }));
    return true;
});

async function injectDockLoaderIntoOpenTabs() {
    const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
    await Promise.allSettled(tabs.map(tab =>
        chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['scripts/dock_loader.js'] })));
}

chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.dockEnabled && changes.dockEnabled.newValue === true) {
        injectDockLoaderIntoOpenTabs().catch(() => {});
    }
});

const DOCK_API_HOSTS = new Set(['api.datamuse.com', 'api.dictionaryapi.dev', 'api.open-meteo.com', 'geocoding-api.open-meteo.com']);

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action !== 'dockFetchJson') return false;
    let url;
    try { url = new URL(request.url); } catch (err) { url = null; }
    if (!url || url.protocol !== 'https:' || !DOCK_API_HOSTS.has(url.hostname)) {
        sendResponse({ ok: false, status: 0, error: 'URL not allowed' });
        return false;
    }
    fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer' })
        .then(async (res) => sendResponse({ ok: res.ok, status: res.status, data: await res.json().catch(() => null) }))
        .catch(err => sendResponse({ ok: false, status: 0, error: err.message }));
    return true;
});

const DOCK_LOGO_PX = 128;
let dockAssets = null;

function bytesToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
}

async function shrinkImage(blob, px) {
    const bmp = await createImageBitmap(blob);
    const scale = Math.min(1, px / Math.max(bmp.width, bmp.height));
    const canvas = new OffscreenCanvas(Math.round(bmp.width * scale), Math.round(bmp.height * scale));
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    return canvas.convertToBlob({ type: 'image/png' });
}

async function loadDockAssets() {
    const [font, logo] = await Promise.all([
        fetch(chrome.runtime.getURL('styles/bootstrap-icons.woff2')).then(r => r.arrayBuffer()),
        fetch(chrome.runtime.getURL('img/46087a1c-4b4d-4a36-a268-1b57cb06908c.png'))
            .then(r => r.blob()).then(b => shrinkImage(b, DOCK_LOGO_PX)).then(b => b.arrayBuffer()),
    ]);
    return { ok: true, font: bytesToBase64(font), logo: bytesToBase64(logo) };
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action !== 'dockAssets') return false;
    dockAssets ||= loadDockAssets().catch(err => { dockAssets = null; return { ok: false, error: err.message }; });
    dockAssets.then(sendResponse);
    return true;
});

// ==========================================
// 🗂️ WORKSPACE SWITCH
// ==========================================
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action !== 'switchWorkspace') return false;
    switchWorkspace(request.id, request.windowId).then(
        () => sendResponse({ ok: true }),
        async (err) => {
            sendResponse({ ok: false, error: err.message || String(err) });
            notify({ source: 'workspace', level: 'error', title: 'Workspace switch failed', message: err.message || String(err), silent: await popupIsOpen() });
        });
    return true;
});

const isWorkspaceUrl = (url) => !!url && !['chrome://', 'chrome-extension://', 'moz-extension://', 'edge://', 'about:', 'file://'].some(p => url.startsWith(p));

async function switchWorkspace(id, windowId) {
    const { odh_workspaces: workspaces = [] } = await chrome.storage.local.get('odh_workspaces');
    const workspace = workspaces.find(w => w.id === id);
    if (!workspace) throw new Error('That workspace no longer exists.');
    const scope = typeof windowId === 'number' ? { windowId } : { lastFocusedWindow: true };

    const oldTabIds = (await chrome.tabs.query({ ...scope, pinned: false })).map(t => t.id);
    const urls = workspace.tabs.map(t => t.url).filter(isWorkspaceUrl);
    const target = typeof windowId === 'number' ? { windowId } : {};

    if (urls.length > 0) {
        const newTabIds = [];
        for (const [i, url] of urls.entries()) {
            newTabIds.push((await chrome.tabs.create({ ...target, url, active: i === 0 })).id);
        }
        try {
            const groupId = await chrome.tabs.group({ tabIds: newTabIds });
            await chrome.tabGroups.update(groupId, { title: workspace.name, collapsed: false });
        } catch (e) {
            console.warn('Tab grouping failed:', e);
        }
    } else {

        await chrome.tabs.create({ ...target, active: true });
    }

    if (oldTabIds.length > 0) await chrome.tabs.remove(oldTabIds);
}

// ==========================================
// ⚡ POWER & TIMER LOGIC
// ==========================================

chrome.runtime.onMessage.addListener((req, sender, sendResponse) => {
    if (req.action === 'setPowerMode') {
        setPowerMode(req.mode);
        sendResponse({ success: true });
    }
    if (req.action === 'startPowerTimer') {
        createPowerTimer(req.minutes, req.actions);
        sendResponse({ success: true });
    }
    if (req.action === 'stopPowerTimer') {
        clearPowerTimer();
        sendResponse({ success: true });
    }
});

async function setPowerMode(mode) {
    if (!chrome.power) return void chrome.storage.local.set({ kaCurrentMode: 'default' });
    if (mode === 'display') {
        chrome.power.requestKeepAwake('display');
        await manageHeartbeat(true); 
    } else if (mode === 'system') {
        chrome.power.requestKeepAwake('system');
        await manageHeartbeat(true); 
    } else {
        chrome.power.releaseKeepAwake();
        await manageHeartbeat(false); 
    }
    chrome.storage.local.set({ kaCurrentMode: mode });
}

async function manageHeartbeat(start) {
    const offscreenUrl = chrome.runtime.getURL('heartbeat.html');
    const existingContexts = await chrome.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT'],
        documentUrls: [offscreenUrl]
    });

    if (start && existingContexts.length === 0) {
        await chrome.offscreen.createDocument({
            url: 'heartbeat.html',
            reasons: ['AUDIO_PLAYBACK'], 
            justification: 'Keep device awake for productivity session'
        });
    } else if (!start && existingContexts.length > 0) {
        await chrome.offscreen.closeDocument();
    }
}

function createPowerTimer(minutes, actions) {
    const endTime = Date.now() + (minutes * 60 * 1000);
    chrome.storage.local.set({ 
        kaTimer: { endTime, actions } 
    });
    chrome.alarms.create('kaTimerAlarm', { when: endTime });
}

function clearPowerTimer() {
    chrome.alarms.clear('kaTimerAlarm');
    chrome.storage.local.remove('kaTimer');
}


// ==========================================
// 🟢 KANBAN AND KA TIMER
// ==========================================
chrome.alarms.onAlarm.addListener(async (alarm) => {
    if (alarm.name === 'kaTimerAlarm') {
        const data = await chrome.storage.local.get(['kaTimer']);
        if (data.kaTimer && data.kaTimer.actions) {
            const actions = data.kaTimer.actions;
            notify({
                id: 'ka_timer_ended', source: 'keepawake', title: 'Keep Awake timer ended',
                message: actions.resetMode ? 'Normal sleep settings are back.' : 'The timer has run out.'
            });

            if (actions.closeTab) {
                const audibleTabs = await chrome.tabs.query({ audible: true });
                if (audibleTabs.length > 0) {
                    chrome.tabs.remove(audibleTabs[0].id);
                } else {
                    const activeTabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
                    if (activeTabs.length > 0) chrome.tabs.remove(activeTabs[0].id);
                }
            }

            if (actions.resetMode) setPowerMode('default');
        }
        clearPowerTimer();
    }

    // ── Kanban Due Notifications ──────────────────────────────────────────────
    if (alarm.name.startsWith('kanban_due_')) {
        const data = await chrome.storage.local.get(['kanbanAlarms']);
        const title = (data.kanbanAlarms && data.kanbanAlarms[alarm.name]) ? data.kanbanAlarms[alarm.name] : 'A scheduled card';
        // The id is the alarm name (kanban_due_<cardId>): completing the card removes this entry (kanban.js).
        notify({ id: alarm.name, source: 'kanban', level: 'reminder', title: 'Card due now', message: title });
        if (data.kanbanAlarms) {
            delete data.kanbanAlarms[alarm.name];
            chrome.storage.local.set({ kanbanAlarms: data.kanbanAlarms });
        }
    }
});

// ==========================================
// 🟢 BULK URL OPENER
// ==========================================
importScripts('/scripts/url_list.js');

let bulkJob = null; // { cancelled } while a batch runs in this worker

// A worker restart ends a running batch: say so instead of showing it as running forever.
chrome.storage.session.get('bulkJob').then(({ bulkJob: j }) => {
    if (j && j.state === 'running') chrome.storage.session.set({ bulkJob: { ...j, state: 'interrupted', endedAt: Date.now() } });
}).catch(() => {});

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === 'bulk_stop') {
        if (bulkJob) bulkJob.cancelled = true;
        sendResponse({ ok: true });
        return false;
    }
    if (request.action !== 'bulk_open_urls') return false;
    if (bulkJob) {
        sendResponse({ ok: false, busy: true, error: 'A batch is still opening. Stop it or wait for it to finish.' });
        return false;
    }
    const urls = [], skipped = [], seen = new Set();
    let duplicates = 0;
    for (const line of Array.isArray(request.urls) ? request.urls.map(String) : []) {
        if (!line.trim()) continue;
        const { url } = MarquisUrlList.normalize(line);
        if (!url) { skipped.push(line.trim()); continue; }
        if (request.dedupe !== false && seen.has(url)) { duplicates++; continue; }
        seen.add(url);
        urls.push(url);
    }
    const max = Number(request.max) > 0 ? Number(request.max) : Infinity;
    const list = urls.slice(0, max);
    const target = request.sequential ? 'tabs' : (request.target || 'tabs');
    const delayMs = request.sequential ? 1000 : Math.min(600000, Math.max(0, Number(request.delayMs) || 0));
    sendResponse({ ok: true, total: list.length, skipped, duplicates });
    if (!list.length) return false;
    const job = bulkJob = { cancelled: false };
    runBulkJob(job, list, target, delayMs)
        .catch(err => console.warn('Bulk open stopped:', err))
        .finally(() => { if (bulkJob === job) bulkJob = null; });
    return false;
});

async function runBulkJob(job, urls, target, delayMs) {
    const status = { id: Date.now(), state: 'running', target, total: urls.length, opened: 0, failed: [], startedAt: Date.now() };
    const publish = () => chrome.storage.session.set({ bulkJob: status }).catch(() => {});
    await publish();
    const windows = new Map(), groups = new Map();
    for (const [i, url] of urls.entries()) {
        if (i > 0 && delayMs) await workerSleep(delayMs, job);
        if (job.cancelled) break;
        try {
            await openOne(url, target, windows, groups);
            status.opened++;
        } catch (err) {
            status.failed.push({ url, error: err.message || String(err) });
        }
        await publish();
    }
    status.state = job.cancelled ? 'stopped' : 'done';
    status.endedAt = Date.now();
    await publish();
    if (status.failed.length || delayMs || urls.length > 20) {
        const done = `${status.opened} of ${status.total} opened`;
        notify({
            id: `bulk_${status.id}`, source: 'bulk', level: status.failed.length ? 'error' : status.state === 'stopped' ? 'info' : 'success',
            title: status.state === 'stopped' ? 'Batch stopped' : status.failed.length ? 'Batch finished with errors' : 'Batch opened',
            message: status.failed.length ? `${done}, ${status.failed.length} failed.` : `${done}.`,
            silent: await popupIsOpen()
        });
    }
}

async function openOne(url, target, windows, groups) {
    if (target === 'windowPerUrl') return void await chrome.windows.create({ url });
    if (target === 'window' || target === 'windowPerHost') {
        const key = target === 'window' ? '' : MarquisUrlList.groupKey(url);
        if (windows.has(key)) {
            try { return void await chrome.tabs.create({ windowId: windows.get(key), url, active: false }); }
            catch { windows.delete(key); } // the user closed that window: start a new one
        }
        windows.set(key, (await chrome.windows.create({ url })).id);
        return;
    }
    const tab = await chrome.tabs.create({ url, active: false });
    if (target !== 'groupPerHost') return;
    const key = MarquisUrlList.groupKey(url);
    if (groups.has(key)) {
        try { return void await chrome.tabs.group({ groupId: groups.get(key), tabIds: tab.id }); }
        catch { groups.delete(key); } // the group was closed or ungrouped
    }
    const groupId = await chrome.tabs.group({ tabIds: tab.id });
    groups.set(key, groupId);
    await chrome.tabGroups.update(groupId, { title: key }).catch(() => {});
}

async function workerSleep(ms, job) {
    const end = Date.now() + ms;
    let pinged = Date.now();
    while (Date.now() < end && !job?.cancelled) {
        await new Promise(r => setTimeout(r, Math.min(250, end - Date.now())));
        if (Date.now() - pinged >= 20000) { pinged = Date.now(); await chrome.runtime.getPlatformInfo(); }
    }
}

// ==========================================
// 🟢 DOCK "OPEN IN HUB" -> POPUP SECTION
// ==========================================
chrome.runtime.onMessage.addListener((request, sender) => {
    if (request.action !== 'launch_tool') return;
    const section = MarquisTools.byDock(request.tool)?.id; // dock widget id -> popup section (scripts/tool_registry.js)
    if (!section || !sender.tab) return;

    chrome.storage.session.set({ marquisOpenSection: section }).then(() =>
        chrome.action.openPopup({ windowId: sender.tab.windowId })
    ).catch(() =>
        // openPopup can fail (unfocused window, older Chrome): show the hub in a popup-sized window instead.
        chrome.windows.create({ url: chrome.runtime.getURL('Marquis.html'), type: 'popup', width: 616, height: 640 })
    );
});

// ==========================================
// DOWNLOAD MANAGER
// ==========================================
importScripts('/scripts/download_core.js', '/scripts/download_store.js', '/scripts/download_service.js', '/scripts/download_engine_bridge.js');
DownloadService.init();

// ==========================================
// 🟢 NOTIFICATION ICON PADDER (Fixes OS Cropping)
// ==========================================
async function getPaddedIcon(imageUrl) {
    try {
        const response = await fetch(imageUrl);
        const blob = await response.blob();
        const bitmap = await createImageBitmap(blob);
        
        // Create a virtual canvas
        const canvas = new OffscreenCanvas(256, 256);
        const ctx = canvas.getContext('2d');
        
        // Draw the image with a 50px transparent padding on all sides
        const pad = 50; 
        ctx.drawImage(bitmap, pad, pad, 256 - (pad * 2), 256 - (pad * 2));
        
        // Convert back to a Data URL that the OS can read
        const outBlob = await canvas.convertToBlob({ type: 'image/png' });
        return new Promise(resolve => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(reader.result);
            reader.readAsDataURL(outBlob);
        });
    } catch (err) {
        console.error("Failed to pad icon:", err);
        return imageUrl; // Fallback to the original image if anything fails
    }
}