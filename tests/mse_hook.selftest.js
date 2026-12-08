// Self-test for scripts/mse_hook.js (the page side of Videos & Audio > Capture stream), run in a stub page:
// it must stay out without a valid token, copy what the player appends, hand it over, and put the page back.
//   node tests/mse_hook.selftest.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'mse_hook.js'), 'utf8');
const KEY = 'marquis-mse-capture';
let failed = 0;
const check = (name, ok) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`); if (!ok) failed++; };

function page(token, now = 1e12) {
    const store = new Map(token ? [[KEY, token]] : []);
    const timers = [];
    function MediaSource() { this.readyState = 'open'; this.duration = 6; }
    const added = function (type) { return new SourceBuffer(type); };
    function SourceBuffer(type) { this.type = type; this.timestampOffset = 0; this.got = []; }
    const append = function (d) { this.got.push(d); };
    MediaSource.prototype.addSourceBuffer = added;
    SourceBuffer.prototype.appendBuffer = append;
    SourceBuffer.prototype.abort = function () {};
    const win = {
        MediaSource, SourceBuffer, Uint8Array, ArrayBuffer, Symbol, Number, String, Date: { now: () => now }, btoa,
        sessionStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) },
        document: { querySelectorAll: () => [], querySelector: () => null },
        setInterval: (fn) => { timers.push(fn); return timers.length; }, clearInterval: (id) => { timers[id - 1] = null; },
    };
    win.window = win;
    vm.runInNewContext(SRC, win);
    return { win, store, timers, api: () => win[Symbol.for(KEY)], orig: { added, append }, tick: (ms) => { now += ms; timers.forEach(f => f && f()); } };
}

{
    const p = page(null);
    check('no token: nothing changes in the page', !p.api() && p.win.MediaSource.prototype.addSourceBuffer === p.orig.added);
}
{
    const p = page(`abc.${1e12 - 1}`);
    check('expired token: nothing changes and the token is removed', !p.api() && p.win.SourceBuffer.prototype.appendBuffer === p.orig.append && !p.store.has(KEY));
}
{
    const p = page(`abc.${1e12 + 600000}`);
    const ms = new p.win.MediaSource(), sb = ms.addSourceBuffer('video/mp4; codecs="avc1.42E01E"');
    sb.appendBuffer(new Uint8Array([1, 2, 3]));
    sb.abort();
    const st = p.api().state(), got = p.api().take();
    check('valid token: the player still gets its data', sb.got.length === 1);
    check('valid token: one buffer with its type and size', st.buffers.length === 1 && st.buffers[0].appended === 3 && /avc1/.test(st.buffers[0].type));
    check('take hands over the copy and the reset, in order', got.parts.length === 2 && got.parts[0].data === Buffer.from([1, 2, 3]).toString('base64') && got.parts[1].reset === true && !got.more);
    p.api().stop();
    check('stop puts the methods back and removes the token', !p.api() && p.win.MediaSource.prototype.addSourceBuffer === p.orig.added && p.win.SourceBuffer.prototype.appendBuffer === p.orig.append && !p.store.has(KEY));
}
{
    const p = page(`abc.${1e12 + 600000}`);
    p.tick(60000); p.api().take(); p.tick(120000);
    check('asked recently: still collecting', !!p.api());
    p.tick(200000);
    check('nobody asked for 3 minutes (My Downloads closed): it stops and puts the page back', !p.api() && p.win.SourceBuffer.prototype.appendBuffer === p.orig.append);
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
