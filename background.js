// ==========================================
// 🔔 NOTIFICATIONS
// ==========================================
// One path for every Marquis event, notify(event): it records the event in the in-app list (storage.local
// marquisNotifications, newest first, at most 50; unreadNotifCount mirrors the unread count) and, unless the
// preferences say otherwise, shows one device notification with the same title and text.
//   event: { id?, source, title, message, level?: 'info' | 'success' | 'error' | 'reminder', silent? }
//     id      the same id replaces the earlier entry and pop-up (no duplicates); default: a new id
//     source  a key of MarquisNotifySources (scripts/notify_sources.js)
//     silent  record it in the list only (the user is already looking at the result)
//   other contexts -> SW  { action: 'notify', event }  |  { action: 'notifyDismiss', id?, source?, text? }
// Preferences, storage.local notifyPrefs: { dnd, dndReminders, popups: { [source]: false } }
//   Do Not Disturb pauses device pop-ups only: events still land in the list (unread), background work goes
//   on, nothing is replayed when it ends, and due-date reminders get through only when dndReminders is on.
//   A tool switched off in popups records to the list without a pop-up.
importScripts('/scripts/notify_sources.js', '/scripts/badge.js');

const NOTIFY_MAX = 50;
let notifyChain = Promise.resolve(); // one list write at a time, so two events at once cannot drop one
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
    // requireInteraction keeps a reminder on screen; Firefox rejects the option, so show it without there.
    try { await chrome.notifications.create(id, { ...options, requireInteraction: level === 'reminder' }); }
    catch { await chrome.notifications.create(id, options); }
}

function wantsPopup(prefs, source, level) {
    if (prefs.popups && prefs.popups[source] === false) return false;
    if (prefs.dnd) return level === 'reminder' && !!prefs.dndReminders;
    return true;
}

// Every list edit runs here, in the same queue as notify(), so an edit from the popup cannot overwrite an
// event recorded at the same moment.
//   { action: 'notifyDismiss', id?, source?, text? }  remove by id, or a source's entries whose text mentions
//                                                    `text` (older entries had numeric ids); closes their pop-ups
//   { action: 'notifyEdit', op: 'readAll' | 'clear' }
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

// A click marks the entry read, closes the pop-up and opens the tool's page when it has one.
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
// A tab that opens a new page may have its tab-specific badge reset by the browser: write it again.
chrome.webNavigation.onCommitted.addListener(({ tabId, frameId }) => { if (frameId === 0) MarquisBadge.refresh(tabId); });

// After any worker start (browser start, or the worker waking after being stopped), the badge states come back from
// storage.session, then each owner is checked against its source of truth: tabs that closed meanwhile are dropped, a
// full-page capture's SCAN is dropped (that operation ran in the stopped worker), the recorder window is asked for its
// real state, and the unread and Shield counts are recomputed.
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

// Notes & Tasks reminders: one alarm per open task with a due date, at 9:00 that day (tasks carry a date, no
// time). Rebuilt from marquisTasks whenever it changes, so editing, completing or deleting a task moves or
// drops its reminder.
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
//
// Message contract
//   popup / dock -> SW  { action: 'capture', type: 'visible' | 'full' | 'region', tabId? }
//                <- SW  { ok: true, id, parts?, notes? }  saved to CaptureStore, preview.html?id= opened
//                       { ok: true, id: null }             region selection cancelled
//                       { ok: false, error, state? }       nothing saved; error is user-readable
//   popup / page HUD -> SW  { action: 'captureCancel' }    stops a running full-page capture
//   SW -> anyone         { action: 'captureProgress', state, text, done, total }   (nobody may be listening)
//
// Full page: scripts/fullpage.js (in the page) measures, prepares and scrolls; this worker plans the tiles,
// captures them at most twice a second, stitches them into segments (scripts/fullpage_stitch.js), saves
// them and always has the page restored. States: ANALYZING -> PREPARING -> CAPTURING -> STITCHING ->
// EXPORTING -> COMPLETED, or CANCELLED / FAILED / TIMED_OUT / INTERRUPTED. `_capture` is the lock: claimed
// synchronously, released in runCapture's finally.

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
        // Throws once the capture was cancelled, interrupted or ran out of time.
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

        // Chrome can only capture the visible tab of a window: show the chosen tab, and put the previous one
        // back if a full-page capture does not finish.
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
        // The popup usually closed when the tab was activated, so an error would go unseen: record it, with a
        // device pop-up unless the popup is still open to show it. A cancel is the user's own doing.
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

// 320 px wide JPEG of the top of the capture, for the history list (full-page captures are very tall).
async function makeThumb(bmp) {
    const tw = Math.min(320, bmp.width);
    const th = Math.min(Math.round(bmp.height * tw / bmp.width), 240);
    const canvas = new OffscreenCanvas(tw, th);
    canvas.getContext('2d').drawImage(bmp, 0, 0, bmp.width, th * bmp.width / tw, 0, 0, tw, th);
    return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
}

// Hide Marquis' own floating UI so it never appears in a screenshot. Resolves after the next paint.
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
    }).catch(() => {}); // pages Chrome won't script (e.g. the Web Store) are still captured, just without hiding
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

// rect is in CSS px of a viewport `vw` CSS px wide; the capture is in device px.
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

// Injected: lets the user drag a rectangle. Resolves { x, y, w, h, vw } in CSS px, or null on Esc / click.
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
            requestAnimationFrame(() => requestAnimationFrame(() => resolve(rect))); // overlay gone from the next frame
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

// Drives scripts/fullpage.js tile by tile. Returns { parts: [{ blob, width, height }], notes: [text] }.
async function captureFullPage(c, tab) {
    const tabId = tab.id;
    const page = async (name, ...args) => {
        c.check();
        const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: (n, a) => window.__marquisFullPage[n](...a), args: [name, args] });
        c.check();
        return res?.result;
    };
    // Chrome captures whatever tab is visible: stop rather than capture the wrong tab or a new page.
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
                if (stitcher.rows > maxRows) {                     // never more than maxParts images: stop there, and say so
                    limitH = Math.floor(maxRows * stitcher.segH / s);
                    stitcher.H = Math.round(limitH * s);
                    notes.push(`The page is ${Math.round(m.fullH).toLocaleString()} px tall; the first ${limitH.toLocaleString()} px were captured (${FULL.maxParts} images is the limit).`);
                    queue = remaining(p);
                }
            } else if (Math.abs(s - scale) > 0.01) {
                bmp.close();
                throw new Error('The page zoom changed during the capture. Try again without zooming.');
            }
            if (r.fullH > m.fullH + 1 && m.fullH < limitH) {       // the page grew (lazy sections): extend the plan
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

// What the user should know about the result: parts of the page that cannot be in it, and why.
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
            await sleep(TILE_INTERVAL_MS * attempt);            // back off, then retry
            c.check();
        }
    }
}

// Each part becomes one capture; titles and fields (part / parts) keep them in order.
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
//   popup / dock -> SW  { action: 'openRecorder', tabId?, options?: { mic, cam, draw, mode: 'screen' | 'camera' } }
//                <- SW  { ok: true } | { ok: false, error }
// recorder.html owns the streams, MediaRecorder and the recording state machine. Only one recorder window
// exists at a time (its id is kept in storage.session), so a second request focuses it instead of
// starting an overlapping session.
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
    // Chrome's share picker (Chrome Tab / Window / Entire Screen) opens inside this window and can be no wider
    // than it: at 400px its tabs and previews were clipped. 680px fits the picker; it is clamped to, and centred
    // on, the browser window the user is in so it never opens past the edge of a small screen.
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
    syncNotifyBadge(); // the window can't clear REC itself when it is closed mid-recording; the unread count comes back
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

    // Theme key migration (4.0.x): sync.marquis_theme is now the only theme key. Before, the dock wrote
    // local.dockTheme alone, so a dock-only choice is adopted once. local.dockTheme is left in place.
    Promise.all([chrome.storage.sync.get('marquis_theme'), chrome.storage.local.get('dockTheme')])
        .then(([sync, local]) => {
            if (!sync.marquis_theme && local.dockTheme) chrome.storage.sync.set({ marquis_theme: local.dockTheme });
        })
        .catch(err => console.warn('Theme migration skipped:', err));

    // Screenshots now go through IndexedDB (CaptureStore). The old transfer buffer, the last capture's
    // base64 tiles in local.screenshotMeta + chunk_N, is no longer read by anything; drop only those keys.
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
// focusState is written by the popup and the dock (scripts/focus_timer.js). This worker:
//   - redirects the block list to blocked.html with DNR rules while a focus session runs, so the
//     request never reaches the site (the old tabs.onUpdated redirect let the page start loading);
//   - ends sessions: an alarm at the end time clears focusState and shows one notification.
// Rules and alarm are rebuilt from storage, so a restarted browser or worker resumes correctly.
// The rules belong to the "focus" owner of MarquisDnr (ids 7000-7999, the top priority band), so Shield's
// allow rules can never reopen a site Focus blocks.
importScripts('/scripts/dnr_registry.js', '/scripts/focus_timer.js');

const FOCUS_MAX_RULES = MarquisDnr.OWNERS.focus.last - MarquisDnr.OWNERS.focus.first + 1;
const FOCUS_ALARM = 'focusTimerEnd';

// Serialized: overlapping syncs could add the same rule ids twice.
let focusSyncChain = Promise.resolve();
function syncFocus() {
    focusSyncChain = focusSyncChain.then(syncFocusNow).catch(err => console.warn('Focus sync failed:', err));
    return focusSyncChain;
}

async function syncFocusNow() {
    const { focusState: state, focusBlockedSites } = await chrome.storage.local.get(['focusState', 'focusBlockedSites']);
    if (state && state.isRunning && FocusTimer.secondsLeft(state) === 0) {
        await chrome.storage.local.remove('focusState'); // that change queues the sync that lifts the rules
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

// popup / dock -> SW { action: 'focusCheck' }: a visible countdown reached 0, end the session now rather
// than at the alarm (alarms may fire a little late).
chrome.runtime.onMessage.addListener((request) => {
    if (request.action === 'focusCheck') syncFocus();
});


// ==========================================
// DEVICE SIMULATOR FRAMING
// ==========================================
// simulator.html frames other sites, which often refuse it (X-Frame-Options / CSP frame-ancestors). While
// simulator tabs are open, one session rule (MarquisDnr owner "simulator") strips those headers for
// sub-frames of those tabs only. The tab list is kept in storage.session simulatorTabs.
//   simulator page -> SW { action: 'simulatorFraming', on } <- { ok: true } | { ok: false, error }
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
// The page also says "off" on pagehide; these cover a closed tab or a lost message.
chrome.tabs.onRemoved.addListener((tabId) => { setSimulatorTab(tabId, false).catch(() => {}); });
chrome.webNavigation.onCommitted.addListener(({ tabId, frameId, url }) => {
    if (frameId === 0 && !url.startsWith(SIMULATOR_URL)) setSimulatorTab(tabId, false).catch(() => {});
});


// ==========================================
// MARQUIS SHIELD
// ==========================================
// Applies local shieldConfig (scripts/shield.js) to the browser whenever it changes: Shield's static rulesets
// (ids "shield_*", only those) and its per-site exception rules (MarquisDnr owner "shieldSites"). Other
// owners' rules are never touched, and Shield's exceptions sit below the Focus band, so turning Shield off or
// allowing a site never unblocks a site that Focus or the Website Blocklist blocks.
// Cosmetic filtering follows the same enabled lists: content scripts registered here (ids "shield_*") run at
// document_start on http(s) pages except switched-off sites. scripts/shield_content.js asks for hiding CSS
// ({ action: 'shieldCosmetics' }), which this worker inserts with the user origin; each list's
// shield/scriptlets/<id>.js runs in the page's world on the sites that list names.
// Custom filters and subscriptions (scripts/shield_custom.js) become MarquisDnr owner "shieldCustom" rules plus
// cosmetic rules merged into the engine; every line's outcome goes to storage.session shieldCustomReport.
// Outcome, for Shield's pages: storage.session shieldStatus
//   { appliedAt, enabledRulesets: [id], skippedRulesets: [id] (no room in this browser), siteRules, scripts,
//     customRules, error? }
importScripts('/scripts/shield.js', '/scripts/shield_engine.js', '/scripts/shield_custom.js', '/scripts/shield_privacy.js');
const SHIELD_SUBSCRIPTION_ALARM = 'shieldSubscriptions';
const SHIELD_SITE_ALARM = 'shieldSiteExpiry'; // next temporary Allowlist entry ends
chrome.alarms.onAlarm.addListener((alarm) => { if (alarm.name === SHIELD_SITE_ALARM) syncShield(); });
const SHIELD_SUBSCRIPTION_MAX = 5 * 1024 * 1024;
let shieldChain = Promise.resolve();
let shieldConfigLoad = null;  // cached config for the cosmetic requests (many per page)
let shieldEngineLoad = null;  // merged cosmetic engine of the enabled lists

function syncShield() {
    shieldChain = shieldChain.then(syncShieldNow).catch(err => {
        console.warn('Shield sync failed:', err);
        return chrome.storage.session.set({ shieldStatus: { appliedAt: Date.now(), error: err.message } });
    });
    return shieldChain;
}

async function syncShieldNow() {
    const config = await ShieldCore.load();
    // Temporary site entries that ended: remove them; that storage change runs this sync again.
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
    // Firefox has no JavaScript content setting: page JavaScript blocking there is a CSP response header (DNR).
    const siteRules = ShieldCore.siteRules(config, Date.now(), { cspJs: !!ShieldPrivacy.caps().firefox });
    await MarquisDnr.replace('shieldSites', siteRules);
    const socialRules = ShieldCore.socialRules(config);
    await MarquisDnr.replace('shieldSocial', socialRules);
    const customRules = await syncShieldCustom(config, MarquisDnr.limits().shieldDynamic - siteRules.length - socialRules.length);
    const privacy = await ShieldPrivacy.apply(config).catch(err => ({ error: err.message }));
    const scripts = await syncShieldScripts(config, lists.filter(l => enable.includes(l.id)));
    await chrome.storage.session.set({ shieldStatus: {
        appliedAt: Date.now(), enabledRulesets: enable, skippedRulesets: skipped, siteRules: siteRules.length, socialRules: socialRules.length, scripts, customRules, privacy } });
    shieldEngineLoad = null; // next cosmetic request loads the engine for the lists just enabled
}

async function shieldCustomSources() {
    const { shieldCustomRules = '', shieldSubscriptions = [] } = await chrome.storage.local.get(['shieldCustomRules', 'shieldSubscriptions']);
    return [{ source: 'custom', text: shieldCustomRules },
        ...shieldSubscriptions.filter(s => s.enabled && s.text).map(s => ({ source: s.url, text: s.text }))];
}

// Custom network rules -> owner "shieldCustom" (none while Shield is off). Returns how many were installed.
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
        // Chrome and Firefox use RE2 and refuse some regex features; check before installing.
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

// Downloads enabled subscriptions that have no text yet, or all of them when `all` (daily alarm).
// Data only: the text is parsed by the filter engine, never run. A failed download keeps the previous text.
async function refreshShieldSubscriptions(all) {
    const { shieldSubscriptions: subs = [] } = await chrome.storage.local.get('shieldSubscriptions');
    let changed = false;
    for (const sub of subs) {
        // Without `all`, only new entries: a failed one is retried by the daily alarm, not on its own storage write.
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

// Brings Shield's registered content scripts (only ids "shield_*") to what config and lists need. Scripts that
// stay are updated in place, so pages loading during a settings change are never left without them.
// Returns how many are registered.
async function syncShieldScripts(config, lists) {
    const ours = (await chrome.scripting.getRegisteredContentScripts()).map(s => s.id).filter(id => id.startsWith('shield_'));
    // Each feature: one registration everywhere minus Allowlist and "off" sites, plus one per site that turns it back
    // on below an "off" parent (ShieldCore.scriptScope), so a parent's exclusion never hides a child's override.
    const ALL = ['http://*/*', 'https://*/*'];
    const want = [];
    const register = (id, key, matches, extra) => {
        const scope = ShieldCore.scriptScope(config, key);
        // excludeMatches always given (even empty): updateContentScripts keeps an old value when the key is missing.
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

// The universal video guard: adapter registry, one module per platform or framework, then the engine.
const VIDEO_SCRIPTS = ['scripts/video/registry.js', ...['youtube', 'twitch', 'facebook', 'instagram', 'vimeo', 'dailymotion', 'jwplayer', 'videojs', 'plyr', 'shaka']
    .map(n => `scripts/video/adapters/${n}.js`), 'scripts/shield_video.js'];

// Two match patterns "*://host/*" / "*://*.host/*" can match the same page (one host equals or contains the other).
function patternOverlap(a, b) {
    const h = (p) => p.replace(/^\*:\/\/(\*\.)?/, '').replace(/\/\*$/, '');
    const sub = (p) => p.startsWith('*://*.');
    const x = h(a), y = h(b);
    return x === y || (sub(b) && x.endsWith('.' + y)) || (sub(a) && y.endsWith('.' + x));
}

// kind 'lists': the enabled lists; 'aggressive': the Aggressive set, for sites whose profile asks for it.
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
        // Standard / Aggressive come pre-merged by tools/shield; other sets (Custom, Aggressive cut to fit) merge here.
        const preset = Object.keys(presets).find(m => presets[m].length === ids.length && presets[m].every(id => ids.includes(id)));
        const engines = preset ? [await bin(`preset_${preset}`)] : await Promise.all(ids.map(bin));
        // Custom cosmetic rules must be in the same engine: their exceptions (#@#, $generichide) act on list rules.
        // shortcut: this merge costs ~0.2 s per worker start for users with custom rules; cache the merged engine if that shows.
        const { cosmetic } = ShieldCustom.compile(await shieldCustomSources(), 0);
        if (cosmetic) engines.push(ShieldEngine.FiltersEngine.parse(cosmetic, { loadCosmeticFilters: true, loadNetworkFilters: true, loadExtendedSelectors: true }));
        return engines.length > 1 ? ShieldEngine.FiltersEngine.merge(engines) : engines[0] || null;
    })().catch(err => { if (shieldEngineLoad) delete shieldEngineLoad[kind]; throw err; });
    return shieldEngineLoad[kind];
}

// content script -> SW { action: 'shieldCosmetics', start?, classes?, ids?, hrefs? } <- { extended } | {} | null
//   start: hiding rules for this host plus the generic base rules; later: generic rules for new classes/ids/links.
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
// A permission granted later applies the waiting settings; a revoked one turns them into "not active" in the status.
if (chrome.permissions && chrome.permissions.onAdded) chrome.permissions.onAdded.addListener(() => syncShield());
if (chrome.permissions && chrome.permissions.onRemoved) chrome.permissions.onRemoved.addListener(() => syncShield());
chrome.runtime.onInstalled.addListener(() => syncShield());

// Video protection activity -> storage.session shieldVideoActivity, newest first, at most 200:
//   { at, host, player, kind, outcome, seconds?, detail? }. The host comes from the sender (or the blocked request's
//   page), never from page content. Outcomes are kept apart and never added to the blocked-request statistics:
//   from the page guard (scripts/shield_video.js): skipped, unsuccessful, overlay-removed, not-removable, detected,
//   compat (anti-adblock wall or player error); from the network side (below): network-blocked (a video-ad request
//   such as a VAST/VMAP or IMA ad call did not load), sdk-replaced (the IMA SDK was answered by Marquis' stand-in).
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
// A request that only video ads make (ad SDKs, VAST/VMAP ad calls). Used to label blocks, never to block.
const VIDEO_AD_REQUEST = /imasdk\.googleapis\.com\/js\/sdkloader|\/gampad\/ads\?[^#]*(output=(xml_)?vast|output=vmap|env=vp|ad_type=video)|[/?&._-]v(ast|map)([/?&.=_-]|\d|$)/i;
function videoAdRequest(url, listId) { return /^shield_marquis_video/.test(listId || '') || VIDEO_AD_REQUEST.test(url); }
// The IMA SDK answered by Marquis' stand-in (a list redirect): the player starts without an ad.
chrome.webRequest.onBeforeRedirect.addListener((d) => {
    if (d.tabId < 0 || !String(d.redirectUrl || '').startsWith(chrome.runtime.getURL('shield/redirects/google-ima3.js'))) return;
    const site = ShieldCore.hostOf(d.initiator || d.documentUrl || d.originUrl || '') || ShieldCore.hostOf(d.url);
    tabIncognito(d.tabId).then(incognito => logVideo({ at: Date.now(), host: site, player: 'ima', kind: 'sdk', outcome: 'sdk-replaced', detail: 'IMA SDK stand-in' }, incognito));
}, { urls: ['http://*/*', 'https://*/*'], types: ['script'] });


// ==========================================
// SHIELD INSPECTOR AND STATISTICS
// ==========================================
// Observes requests that did not load (webRequest.onErrorOccurred: observation only, it never blocks anything)
// and attributes each to Shield:
//   exact         the browser named the matching rule. Needs the optional permission declarativeNetRequestFeedback
//                 (asked from the Inspector). Chrome: getMatchedRules when the Inspector asks; Firefox:
//                 testMatchOutcome for each request.
//   likely        a Shield list that is on blocks this host outright (shield/hostindex.json)
//   unattributed  Chrome says an extension blocked it (net::ERR_BLOCKED_BY_CLIENT) but no Shield list names the
//                 host: another extension, or a Shield rule that is not host-only. Firefox reports NS_ERROR_ABORT
//                 for other aborts too, so there only attributed requests count.
// Not counted: Shield off, sites on the Allowlist, Website Blocklist blocks (that is access control, not Shield).
// Inspector log per tab, cleared when the tab loads a new page: storage.session shieldInspect_<tabId>, newest first,
//   at most 200: [{ at, t, url, host, type, site, thirdParty, listId, category, basis, rule? }]. Full addresses stay
//   in session storage (gone when the browser closes); statistics keep hostnames only (scripts/shield_stats.js).
//   Shield page -> SW { action: 'shieldInspect', tabId } <- { events, exact: boolean }
importScripts('/scripts/shield_stats.js');
const SHIELD_INSPECT_MAX = 200;
const FEEDBACK = { permissions: ['declarativeNetRequestFeedback'] };
let hostIndexLoad = null;
const inspectQueue = new Map(); // tabId -> new events, saved by flushShieldEvents
let statQueue = [];
let shieldFlushTimer = 0;
let shieldFlushChain = Promise.resolve();

function hostIndex() {
    hostIndexLoad ||= fetch(chrome.runtime.getURL('shield/hostindex.json')).then(r => r.json())
        .catch(err => { hostIndexLoad = null; throw err; });
    return hostIndexLoad;
}

// The first list that is on and blocks host (or a parent domain) outright.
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

// Rule the browser says matched (Firefox, with the feedback permission). { listId } | null
async function exactRule(d) {
    const dnr = chrome.declarativeNetRequest;
    if (typeof dnr.testMatchOutcome !== 'function' || !(await chrome.permissions.contains(FEEDBACK))) return null;
    try {
        const { matchedRules = [] } = await dnr.testMatchOutcome({ url: d.url, type: d.type, tabId: d.tabId,
            initiator: d.originUrl || d.documentUrl || d.initiator, method: (d.method || 'get').toLowerCase() });
        return shieldRuleOwner(matchedRules.find(m => m.rulesetId.startsWith('shield_') || shieldRuleOwner(m)));
    } catch { return null; }
}

// Shield list for a matched DNR rule: a static Shield ruleset, or 'custom' for the user's rules.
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
        basis: exact ? 'exact' : listId ? 'likely' : 'unattributed',
    };
    if (!inspectQueue.has(d.tabId)) inspectQueue.set(d.tabId, []);
    inspectQueue.get(d.tabId).push(event);
    // Private windows: the per-tab log (session storage, gone when the browser closes) but no saved statistics.
    const incognito = d.incognito ?? await tabIncognito(d.tabId);
    if (!incognito) queueShieldStat({ at: event.at, category: event.category, basis: event.basis, listId, site, domain: host });
    // Video-ad requests also go to the video activity (as requests, not ads: one ad can need several).
    if (videoAdRequest(d.url, listId)) logVideo({ at: event.at, host: site || host, player: 'network', kind: 'ad-request', outcome: 'network-blocked', detail: host }, incognito);
}

const incognitoTabs = new Map(); // tabId -> incognito, so statistics never record private-window sites
async function tabIncognito(tabId) {
    if (!incognitoTabs.has(tabId)) incognitoTabs.set(tabId, await chrome.tabs.get(tabId).then(t => !!t.incognito, () => false));
    return incognitoTabs.get(tabId);
}

// Toolbar count (setting "badge"): requests a Shield list is known to have blocked in the tab since its page loaded
// (exact or likely attribution; "unattributed" blocks may come from another extension and are left out). Kept in
// storage.session shieldCount_<tabId>; shown through the badge coordinator below every other badge state.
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

// Writes the queued Inspector events and statistics (once a second at most, one write at a time).
function flushShieldEvents() {
    shieldFlushTimer = 0;
    const tabs = [...inspectQueue];
    inspectQueue.clear();
    const stats = statQueue;
    statQueue = [];
    shieldFlushChain = shieldFlushChain.then(async () => {
        for (const [tabId, events] of tabs) {
            const key = `shieldInspect_${tabId}`, countKey = `shieldCount_${tabId}`;
            const { [key]: list = [], [countKey]: count = 0 } = await chrome.storage.session.get([key, countKey]);
            const attributed = count + events.filter(e => e.basis !== 'unattributed').length;
            await chrome.storage.session.set({ [key]: [...events.reverse(), ...list].slice(0, SHIELD_INSPECT_MAX), [countKey]: attributed });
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

// A new page in the tab starts a new Inspector log.
chrome.webNavigation.onCommitted.addListener(({ tabId, frameId }) => {
    if (frameId !== 0) return;
    inspectQueue.delete(tabId);
    chrome.storage.session.remove([`shieldInspect_${tabId}`, `shieldCount_${tabId}`]).catch(() => {});
    MarquisBadge.clear('shield', tabId);
});
chrome.tabs.onRemoved.addListener((tabId) => {
    inspectQueue.delete(tabId);
    incognitoTabs.delete(tabId);
    chrome.storage.session.remove([`shieldInspect_${tabId}`, `shieldCount_${tabId}`]).catch(() => {});
});
chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes.shieldConfig) syncShieldBadges().catch(() => {}); });

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action !== 'shieldInspect') return false;
    if (!String(sender.url || '').startsWith(chrome.runtime.getURL(''))) { sendResponse(null); return false; }
    shieldInspect(Number(request.tabId)).then(sendResponse, err => sendResponse({ events: [], error: err.message }));
    return true;
});

// Chrome with the feedback permission: match getMatchedRules (rule + time) to the logged requests of the tab.
async function shieldInspect(tabId) {
    await flushShieldEvents();
    const key = `shieldInspect_${tabId}`;
    const { [key]: events = [] } = await chrome.storage.session.get(key);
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
    return { events, exact };
}


// ==========================================
// SHIELD REPAIR AND ELEMENT PICKER
// ==========================================
// Repair gathers what Shield did on a tab's site and offers narrow, reversible changes. It reports evidence and
// candidates; it never claims to know what broke the page.
//   Shield page -> SW { action: 'shieldRepairInfo', tabId } <- { site, state, evidence, suggestions }
//   suggestions: [{ kind: 'allow' | 'cosmetic' | 'scriptlets' | 'pause', hosts?, why }] narrowest first.
//   Changes go through ShieldCore.repairSite / keepRepair / undoRepair (pages write storage; the sync applies them).
// Element picker: injected into the tab's top frame on request (never present otherwise). It saves
// "<site>##<selector>" as a custom filter, so it is checked, reported and removable like any custom rule.
//   Shield page -> SW { action: 'shieldPickerStart', tabId } <- { ok } | { ok: false, error }
//   picker (top frame) -> SW { action: 'shieldPickerSave', selector } <- { ok, rule } | { ok: false, error }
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
    // Same-site hosts first: a site's own CDN or API blocked by a list is a common cause of broken pages.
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
// A site entry with forget: true has its data cleared once no tab shows it any more: when its last tab closes, or
// at the next browser start if the browser closed with it open. Navigating away in a tab does not count (login
// redirects leave and come back). Only what the browser's site-data API removes for the host names seen while open
// (scripts/shield_privacy.js forget); never passwords, history, downloads, private windows or other sites.
// Safety rules (docs/shield/SHIELD2-REPORT.md, "Forget me lifecycle"):
//   - Only explicit site entries count (never a global default). While Shield is off, Forget me is paused: nothing is
//     recorded, dropped or cleared.
//   - The settings are read again right before each deletion. A host whose site no longer has Forget me on is dropped
//     without deleting anything; a host now covered by another Forget me entry moves to that entry.
//   - Turning Forget me on (or changing settings) records the matching tabs that are already open.
//   - "Still open" means any tab, in any window, on the same registrable domain: Chromium removes cookies for the
//     whole registrable domain, so a sibling site's open tab postpones the cleanup.
//   - After a browser start, cleanup waits until restored tabs stop appearing.
//   - A failed removal stays pending and is retried on the next tab close or start, at most FORGET_MAX_ATTEMPTS times
//     (then only from the Shield page's "Retry").
//   local shieldForgetPending: { [site entry host]: { hosts: [host names seen], attempts, error? } }  (2.0: plain arrays)
//   session shieldForgetLog: [{ at, site, ok, types?, scope?, error? }], newest first, at most 50 (what the browser confirmed)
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

// Files every remembered host, and every open tab's host, under the entry that owns it now; hosts without an owner are
// dropped (cancelled: nothing is deleted for them). Private-window tabs are never recorded.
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

// Brings the pending records in line with the settings and the open tabs. null while Shield is off (paused).
async function reconcileForget(tabs) {
    const config = await ShieldCore.load();
    if (!config.enabled) return null;
    const before = await loadForgetPending();
    const pending = regroupForget(config, before, tabs || await chrome.tabs.query({}));
    // Only written when something changed (this runs on every tab close and settings change).
    if (JSON.stringify(pending) !== JSON.stringify(before)) await chrome.storage.local.set({ shieldForgetPending: pending });
    return pending;
}

// A tab shows a Forget me site: remember the host name so its data can be cleared later.
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
    if (!info.url || tab.incognito) return; // private windows lose their data when they close anyway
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
// Turning Forget me on or off (or any settings change): record open tabs, cancel what no longer applies.
chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes.shieldConfig) queueForget(() => reconcileForget()); });

// Clears every pending site whose registrable domain no open tab shows. retry: also sites that reached the attempt cap.
function forgetClosedSites({ retry = false } = {}) {
    return queueForget(async () => {
        const tabs = await chrome.tabs.query({});
        const pending = await reconcileForget(tabs);
        if (!pending) return;
        const open = new Set(tabs.map(tabHost).filter(Boolean).map(forgetDomain));
        for (const [key, entry] of Object.entries(pending)) {
            if (retry) entry.attempts = 0;
            if (entry.attempts >= FORGET_MAX_ATTEMPTS || entry.hosts.some(h => open.has(forgetDomain(h)))) continue;
            // Last check against the settings as they are now, immediately before the browser deletes anything.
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

// Restored tabs appear during the first seconds of a start: wait until the tab list stops changing (3 equal counts a
// second apart, at most 60 s), so a site that is coming back is not cleared.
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
// Shield page "Retry" for a site whose cleanup failed.
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action !== 'shieldForgetRetry' || !String(sender.url || '').startsWith(chrome.runtime.getURL(''))) return false;
    forgetClosedSites({ retry: true }).then(() => sendResponse({ ok: true }), err => sendResponse({ ok: false, error: err.message }));
    return true;
});


// ==========================================
// WEBSITE BLOCKLIST
// ==========================================
// local siteBlocklist (scripts/site_blocklist.js) -> MarquisDnr owner "blocklist" (the band above Focus): page
// loads go to site_blocked.html, frames are blocked. It does not depend on Shield and applies with Shield off.
// site_blocked.html learns from this worker which site its tab tried to open (recorded on navigation, only for
// blocked sites), so no page can ask to unblock a site of its own choosing:
//   site_blocked.html -> SW { action: 'siteBlockedInfo' } <- { host, scope, url } | {}
//                            { action: 'siteUnblock' }     <- { ok: true, url } | { ok: false, error }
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
        await syncBlocklist(); // the rule is gone before the page opens the site
        await chrome.storage.session.remove(key);
        return { ok: true, url: info.url };
    })().then(sendResponse, err => sendResponse({ ok: false, error: err.message }));
    return true;
});


// ==========================================
// 🧩 FLOATING DOCK INJECTION
// ==========================================
// scripts/dock_loader.js is the only declared content script. While dockEnabled is true it asks for the dock:
//   loader -> SW { action: 'injectDock' }; the dock is injected into that frame only.
const DOCK_FILES = ['scripts/safe_html.js', 'scripts/kanban_store.js', 'scripts/focus_timer.js', 'scripts/mq_float.js', 'scripts/screen_picker.js', 'scripts/inject_dock.js'];

chrome.runtime.onMessage.addListener((request, sender) => {
    if (request.action !== 'injectDock' || !sender.tab) return;
    chrome.scripting.executeScript({ target: { tabId: sender.tab.id, frameIds: [sender.frameId] }, files: DOCK_FILES })
        .catch(err => console.warn('Dock injection skipped:', err.message));
});

// Colour picker for browsers without the EyeDropper API (scripts/screen_picker.js, Firefox): a screenshot of
// the sender's visible tab, taken with Marquis' own floating UI hidden.
//   content script -> SW { action: 'captureVisibleForPicker' } -> { dataUrl } | { error }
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

// Tabs opened before an install/update never got the declared loader, and switching the dock on must
// reach them too. Injecting it is cheap and idempotent; it then loads the dock if the dock is enabled.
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

// Dock widget APIs are fetched here so the request carries the extension's origin, not the visited site's.
//   dock -> SW { action: 'dockFetchJson', url } <- { ok, status, data } | { ok: false, status: 0, error }
// Only these hosts, over https; nothing else can be fetched through this message.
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

// Dock icon font and launcher logo, read here (the extension's own origin) and sent as bytes, so the dock
// never loads a chrome-extension:// URL from the visited page (some sites refuse it: "Unsafe attempt to
// load URL ...") and a site's CSP cannot block them either.
//   dock -> SW { action: 'dockAssets' } <- { ok: true, font: base64 woff2, logo: base64 PNG } | { ok: false, error }
const DOCK_LOGO_PX = 128; // drawn at 40px; 128 stays sharp on high-DPI screens (the source PNG is 900 KB)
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
// popup / workspace page -> SW { action: 'switchWorkspace', id, windowId } <- { ok: true } | { ok: false, error }
// Runs here because the popup closes as soon as the first new tab is activated, which cut the switch short.
// Same order as before: open the workspace's tabs (first one active), group them, close the window's old
// unpinned tabs. Saved tabs are read from local `odh_workspaces` ([{ id, name, tabs: [{ url, title, favIconUrl }] }]).
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action !== 'switchWorkspace') return false;
    switchWorkspace(request.id, request.windowId).then(
        () => sendResponse({ ok: true }),
        async (err) => {
            sendResponse({ ok: false, error: err.message || String(err) });
            // The popup closes as soon as the first new tab opens, so a failure part-way would go unseen.
            notify({ source: 'workspace', level: 'error', title: 'Workspace switch failed', message: err.message || String(err), silent: await popupIsOpen() });
        });
    return true;
});

// Same refusal list as isAllowedUrl in scripts/workspace.js.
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
        // Empty workspace: keep the window open with a blank tab.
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
    // Firefox has no power API: the state stays at default there, and the Keep Awake panel says why (script.js).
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
    // ── Keep Awake Timer ─────────────────────────────────────────────────────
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

// 🟢 BULK URL OPENER
// popup / bulk page / dock -> SW
//   { action: 'bulk_open_urls', urls: [lines of user text], target?, delayMs?, max?, sequential?, dedupe? }
//     target: 'tabs' | 'window' (one new window) | 'windowPerHost' | 'groupPerHost' (tab group per domain)
//             | 'windowPerUrl';  sequential: true is the dock's "one by one" (tabs, 1 s apart)
//   <- { ok: true, total, skipped: [lines], duplicates }   answered before the tabs open, so the sender may close
//      { ok: false, busy: true, error }                     a batch is still opening
//   { action: 'bulk_stop' } <- { ok: true }                 no URL that has not opened yet will open
// Progress for any open Bulk URL view: storage.session bulkJob
//   { id, state: 'running' | 'done' | 'stopped' | 'interrupted', target, total, opened, failed: [{ url, error }],
//     startedAt, endedAt? }
// One batch at a time, one URL after another (never hundreds of tab requests at once), parsed by the same
// MarquisUrlList the views use. Already opened tabs are not closed by Stop.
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
    const windows = new Map(), groups = new Map(); // group key -> window id / tab group id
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
    // Long or failed batches end while the user is elsewhere: say how it went (no pop-up if the popup shows it).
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

// Waits ms, or less once job.cancelled is set (checked every 250 ms). The worker is stopped after 30 s without
// events or extension API calls, so a long wait pings an API every 20 s (each call resets that timer, Chrome 110+).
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
// The popup reads marquisOpenSection on boot (script.js) and shows that section.
// ==========================================
const DOCK_TOOL_SECTIONS = { qa: 'qadevSection' };

chrome.runtime.onMessage.addListener((request, sender) => {
    if (request.action !== 'launch_tool') return;
    const section = DOCK_TOOL_SECTIONS[request.tool];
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
// scripts/download_service.js owns every Marquis download (job model in download_core.js, IndexedDB in
// download_store.js). The worker only starts it; its messages are { action: 'dl', op, ... } and the
// runtime port "downloads". url_list.js is imported above (Bulk URL).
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