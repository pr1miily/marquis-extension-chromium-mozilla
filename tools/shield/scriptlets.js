// Marquis Shield scriptlets: Marquis-authored implementations of the most used filter-list scriptlets, written
// from the documented filter syntax (no upstream code). build_lists.mjs copies the source of the ones a list
// uses into shield/scriptlets/<list>.js, which runs in the page's own JavaScript world at document_start on the
// sites the list names. Each function only ever runs in a page; they must stay self-contained (no imports).
// Filters naming any other scriptlet are reported as unsupported in shield/catalog.json.

// "/regex/flags" or plain text (literal match); empty = matches everything.
export function toRegex(s) {
    if (!s) return /^/;
    const m = /^\/(.+)\/([gimsu]*)$/.exec(s);
    if (m) { try { return new RegExp(m[1], m[2]); } catch (e) { return /(?!)/; } }
    return new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
}

// Property descriptor of obj[prop], looking up the prototype chain (document.write lives on Document.prototype).
export function findDescriptor(obj, prop) {
    for (let o = obj; o; o = Object.getPrototypeOf(o)) {
        const d = Object.getOwnPropertyDescriptor(o, prop);
        if (d) return d;
    }
    return undefined;
}

// Calls onReady(owner, lastProp) once every object along "a.b.c" exists, catching later assignments.
export function whenOwner(chain, onReady) {
    const props = chain.split('.');
    const step = (owner, i) => {
        const prop = props[i];
        if (i === props.length - 1) return onReady(owner, prop);
        let value = owner[prop];
        if (value instanceof Object) return step(value, i + 1);
        try {
            Object.defineProperty(owner, prop, {
                configurable: true, enumerable: true,
                get() { return value; },
                set(v) { value = v; if (v instanceof Object) step(v, i + 1); },
            });
        } catch (e) { /* not ours to change */ }
    };
    step(window, 0);
}

// set-constant (set): the property always reads as the given value; writes are ignored.
export function setConstant(chain = '', raw = '') {
    const named = {
        undefined: undefined, false: false, true: true, null: null, '': '', emptyStr: '', yes: true, no: false,
        noopFunc: function () {}, trueFunc: function () { return true; }, falseFunc: function () { return false; },
        emptyObj: {}, emptyArr: [],
    };
    let value;
    if (Object.prototype.hasOwnProperty.call(named, raw)) value = named[raw];
    else if (/^-?\d+$/.test(raw) && Math.abs(Number(raw)) <= 0x7fff) value = Number(raw);
    else return;
    if (!chain) return;
    whenOwner(chain, (owner, prop) => {
        try { Object.defineProperty(owner, prop, { configurable: false, enumerable: true, get() { return value; }, set() {} }); } catch (e) {}
    });
}

// abort-on-property-read (aopr): reading the property throws, which stops the script that read it.
export function abortOnPropertyRead(chain = '') {
    if (!chain) return;
    whenOwner(chain, (owner, prop) => {
        try { Object.defineProperty(owner, prop, { configurable: false, get() { throw new ReferenceError('Marquis Shield'); }, set() {} }); } catch (e) {}
    });
}

// abort-on-property-write (aopw): assigning the property throws.
export function abortOnPropertyWrite(chain = '') {
    if (!chain) return;
    whenOwner(chain, (owner, prop) => {
        try { Object.defineProperty(owner, prop, { configurable: false, get() { return undefined; }, set() { throw new ReferenceError('Marquis Shield'); } }); } catch (e) {}
    });
}

// abort-current-script (acs): accessing the property throws only while a script whose source (or src URL)
// matches the needle is running; other scripts see the property unchanged.
export function abortCurrentScript(chain = '', needle = '') {
    if (!chain) return;
    const re = toRegex(needle);
    const self = document.currentScript;
    const check = () => {
        const s = document.currentScript;
        if (!(s instanceof HTMLScriptElement) || s === self) return;
        if (re.test(s.src || s.textContent || '')) throw new ReferenceError('Marquis Shield');
    };
    whenOwner(chain, (owner, prop) => {
        const d = findDescriptor(owner, prop);
        if (d && !d.configurable && Object.getOwnPropertyDescriptor(owner, prop)) return;
        let value = d && 'value' in d ? d.value : undefined;
        try {
            Object.defineProperty(owner, prop, {
                configurable: true, enumerable: d ? !!d.enumerable : true,
                get() { check(); return d && d.get ? d.get.call(this) : value; },
                set(v) { check(); if (d && d.set) d.set.call(this, v); else value = v; },
            });
        } catch (e) {}
    });
}

// addEventListener-defuser (aeld): listeners whose event type and handler source match are not added.
export function addEventListenerDefuser(type = '', needle = '') {
    if (!type && !needle) return;
    const reType = toRegex(type), reNeedle = toRegex(needle);
    const proto = EventTarget.prototype;
    proto.addEventListener = new Proxy(proto.addEventListener, {
        apply(target, thisArg, args) {
            let handler = '';
            try { handler = String(typeof args[1] === 'function' ? args[1] : args[1] && args[1].handleEvent); } catch (e) {}
            if (reType.test(String(args[0])) && reNeedle.test(handler)) return undefined;
            return Reflect.apply(target, thisArg, args);
        },
    });
}

// no-setTimeout-if (nostif): matching timers run an empty function instead. "!" before needle or delay negates it.
export function noSetTimeoutIf(needle = '', delay = '') {
    if (!needle && !delay) return;
    const notNeedle = needle.startsWith('!');
    const notDelay = delay.startsWith('!');
    const re = toRegex(notNeedle ? needle.slice(1) : needle);
    const ms = parseInt(notDelay ? delay.slice(1) : delay, 10);
    window.setTimeout = new Proxy(window.setTimeout, {
        apply(target, thisArg, args) {
            let hit = re.test(String(args[0])) !== notNeedle;
            if (hit && !isNaN(ms)) hit = (Number(args[1]) === ms) !== notDelay;
            if (hit) args[0] = function () {};
            return Reflect.apply(target, thisArg, args);
        },
    });
}

// no-window-open-if (nowoif): window.open with a matching URL opens nothing and returns null, as a pop-up
// blocker would. No needle = every window.open on that site. "!" negates.
export function noWindowOpenIf(needle = '') {
    const not = needle.startsWith('!');
    const re = toRegex(not ? needle.slice(1) : needle);
    window.open = new Proxy(window.open, {
        apply(target, thisArg, args) {
            if (re.test(String(args[0] == null ? '' : args[0])) !== not) return null;
            return Reflect.apply(target, thisArg, args);
        },
    });
}

// Property paths for the json-prune scriptlets: "a.b.c"; "*" or "[]" = every key / array item;
// "[-]" = remove each array item in which the rest of the path exists.
export function hasPath(o, parts) {
    if (!parts.length) return true;
    if (!o || typeof o !== 'object') return false;
    const [k, ...rest] = parts;
    if (k === '*' || k === '[]' || k === '[-]') return Object.keys(o).some(key => hasPath(o[key], rest));
    return Object.prototype.hasOwnProperty.call(o, k) && hasPath(o[k], rest);
}

export function removePath(o, parts) {
    if (!o || typeof o !== 'object' || !parts.length) return;
    const [k, ...rest] = parts;
    if (k === '[-]') {
        if (Array.isArray(o)) for (let i = o.length - 1; i >= 0; i--) if (hasPath(o[i], rest)) o.splice(i, 1);
        return;
    }
    if (k === '*' || k === '[]') { for (const key of Object.keys(o)) removePath(o[key], rest); return; }
    if (!rest.length) { delete o[k]; return; }
    removePath(o[k], rest);
}

// Removes the prune paths from obj when every needle path is present (or no needle is given). Returns obj.
export function pruneObject(obj, prune, needles) {
    if (!obj || typeof obj !== 'object') return obj;
    if (needles.length && !needles.every(p => hasPath(obj, p.split('.')))) return obj;
    for (const p of prune) removePath(obj, p.split('.'));
    return obj;
}

// json-prune: every JSON.parse result loses the given properties (space-separated paths), optionally only when
// the needle paths are present.
export function jsonPrune(prunePaths = '', needlePaths = '') {
    const prune = prunePaths.split(/\s+/).filter(Boolean);
    const needles = needlePaths.split(/\s+/).filter(Boolean);
    if (!prune.length) return;
    JSON.parse = new Proxy(JSON.parse, {
        apply(target, thisArg, args) { return pruneObject(Reflect.apply(target, thisArg, args), prune, needles); },
    });
}

// json-prune-fetch-response: same, applied to JSON answers of fetch() calls whose URL matches "propsToMatch"
// (optional; "url:" prefix allowed). Answers that are not JSON pass through untouched.
export function jsonPruneFetchResponse(prunePaths = '', needlePaths = '', ...extra) {
    const prune = prunePaths.split(/\s+/).filter(Boolean);
    const needles = needlePaths.split(/\s+/).filter(Boolean);
    if (!prune.length) return;
    const i = extra.indexOf('propsToMatch');
    const match = toRegex(i >= 0 ? String(extra[i + 1] || '').replace(/^url:/, '') : '');
    window.fetch = new Proxy(window.fetch, {
        apply(target, thisArg, args) {
            const url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || String(args[0]);
            const answer = Reflect.apply(target, thisArg, args);
            if (!match.test(url)) return answer;
            return answer.then(res => res.clone().json().then(data => {
                const out = new Response(JSON.stringify(pruneObject(data, prune, needles)), { status: res.status, statusText: res.statusText, headers: res.headers });
                Object.defineProperty(out, 'url', { value: res.url });
                Object.defineProperty(out, 'redirected', { value: res.redirected });
                return out;
            }).catch(() => res));
        },
    });
}

// "propsToMatch" of no-fetch-if / no-xhr-if: space-separated "key:value" pairs (value plain or /regex/), a bare
// value meaning the URL; "*" matches every request. null when nothing is given (the scriptlet does nothing).
export function parseProps(text) {
    const s = String(text || '').trim();
    if (!s) return null;
    if (s === '*') return [];
    return s.split(/\s+/).map(tok => {
        const m = /^([a-zA-Z]+):(.+)$/.exec(tok);
        return m && !/^https?$/i.test(m[1]) ? [m[1], toRegex(m[2])] : ['url', toRegex(tok)];
    });
}
export function matchProps(needles, req) {
    return needles.every(([k, re]) => re.test(String(req[k] === undefined ? '' : req[k])));
}

// no-fetch-if (prevent-fetch): fetch() calls matching propsToMatch get an empty successful answer instead of
// reaching the network (ad and ad-check requests). responseBody: '' (default), 'emptyObj' -> {}, 'emptyArr' -> [].
// Other bodies are trusted-only upstream and are not supported here (an empty body is answered instead).
// Several no-fetch-if filters on one page share one wrapper (its rule list grows) instead of nesting proxies.
export function noFetchIf(propsToMatch = '', responseBody = '') {
    const needles = parseProps(propsToMatch);
    if (!needles) return;
    const body = { emptyObj: '{}', emptyArr: '[]' }[responseBody] || '';
    const KEY = Symbol.for('marquis.no-fetch-if');
    if (window.fetch && window.fetch[KEY]) { window.fetch[KEY].push([needles, body]); return; }
    const rules = [[needles, body]];
    window.fetch = new Proxy(window.fetch, {
        apply(target, thisArg, args) {
            const r = args[0], init = args[1] || {};
            let req;
            try { req = { url: typeof r === 'string' ? r : (r && r.url) || String(r), method: String(init.method || (r && r.method) || 'GET').toUpperCase() }; }
            catch (e) { return Reflect.apply(target, thisArg, args); }
            const hit = rules.find(([n]) => matchProps(n, req));
            if (!hit) return Reflect.apply(target, thisArg, args);
            return Promise.resolve(new Response(hit[1], { status: 200, statusText: 'OK', headers: { 'content-type': hit[1] ? 'application/json' : 'text/plain' } }));
        },
        get(target, prop, receiver) { return prop === KEY ? rules : Reflect.get(target, prop, receiver); },
    });
}

// no-xhr-if (prevent-xhr): XMLHttpRequests matching propsToMatch are not sent; they finish at once with an empty
// successful answer (readyState 4, status 200) and the usual load events.
// Several no-xhr-if filters share one patch of XMLHttpRequest (its rule list grows) instead of wrapping it again.
export function noXhrIf(propsToMatch = '') {
    const needles = parseProps(propsToMatch);
    if (!needles) return;
    const XHR = window.XMLHttpRequest;
    if (!XHR) return;
    const KEY = Symbol.for('marquis.no-xhr-if');
    if (XHR.prototype[KEY]) { XHR.prototype[KEY].push(needles); return; }
    const rules = [needles];
    Object.defineProperty(XHR.prototype, KEY, { value: rules });
    const requests = new WeakMap();
    const open = XHR.prototype.open, send = XHR.prototype.send;
    XHR.prototype.open = function (method, url, ...rest) {
        requests.set(this, { method: String(method).toUpperCase(), url: String(url) });
        return open.call(this, method, url, ...rest);
    };
    XHR.prototype.send = function (...args) {
        const req = requests.get(this);
        if (!req || !rules.some(n => matchProps(n, req))) return send.apply(this, args);
        const xhr = this;
        const set = (k, v) => Object.defineProperty(xhr, k, { value: v, configurable: true });
        const type = xhr.responseType;
        set('readyState', 4); set('status', 200); set('statusText', 'OK'); set('responseURL', req.url); set('responseText', '');
        set('response', type === 'json' || type === 'document' ? null : type === 'arraybuffer' ? new ArrayBuffer(0) : type === 'blob' ? new Blob([]) : '');
        setTimeout(() => { for (const t of ['readystatechange', 'load', 'loadend']) xhr.dispatchEvent(new Event(t)); }, 0);
    };
}

export const HELPERS = [toRegex, findDescriptor, whenOwner, hasPath, removePath, pruneObject, parseProps, matchProps];
export const SCRIPTLETS = {
    'set-constant': setConstant,
    'abort-on-property-read': abortOnPropertyRead,
    'abort-on-property-write': abortOnPropertyWrite,
    'abort-current-script': abortCurrentScript,
    'addEventListener-defuser': addEventListenerDefuser,
    'no-setTimeout-if': noSetTimeoutIf,
    'no-window-open-if': noWindowOpenIf,
    'json-prune': jsonPrune,
    'json-prune-fetch-response': jsonPruneFetchResponse,
    'no-fetch-if': noFetchIf,
    'no-xhr-if': noXhrIf,
};
// Names filter lists use for the same scriptlets (".js" suffixes are removed before lookup).
export const ALIASES = {
    set: 'set-constant',
    aopr: 'abort-on-property-read',
    aopw: 'abort-on-property-write',
    acs: 'abort-current-script', acis: 'abort-current-script', 'abort-current-inline-script': 'abort-current-script',
    aeld: 'addEventListener-defuser', 'prevent-addEventListener': 'addEventListener-defuser',
    nostif: 'no-setTimeout-if', 'prevent-setTimeout': 'no-setTimeout-if', 'setTimeout-defuser': 'no-setTimeout-if',
    nowoif: 'no-window-open-if', 'prevent-window-open': 'no-window-open-if', 'window.open-defuser': 'no-window-open-if',
    'prevent-fetch': 'no-fetch-if', 'prevent-xhr': 'no-xhr-if',
};
