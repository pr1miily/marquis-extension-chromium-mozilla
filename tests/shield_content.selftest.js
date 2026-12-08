// Self-test for scripts/shield_content.js (bundled from tools/shield/content.js) in a tab that outlives its extension:
// the script starts while the extension works; after a reload or update chrome.runtime.sendMessage throws
// "Extension context invalidated" before it returns a promise. The next page change must not raise an error on the
// page, and the script must stop watching the page.
//   node tests/shield_content.selftest.js [bundle]     (default: scripts/shield_content.js)
const fs = require('fs'), path = require('path'), vm = require('vm');
const file = process.argv[2] || path.resolve(__dirname, '..', 'scripts', 'shield_content.js');

const element = (nodeName, attrs = {}) => ({ nodeType: 1, nodeName, id: attrs.id || '', getAttribute: (k) => attrs[k] ?? null,
    classList: attrs.class ? attrs.class.split(' ') : [], querySelectorAll: () => [] });
let observing = 0, onMutations = null, invalidated = false, sentAfter = 0;
class MutationObserver { constructor(cb) { onMutations = cb; } observe() { observing++; } disconnect() { observing--; } }
const document = { readyState: 'complete', documentElement: element('HTML'), addEventListener() {} };
const chrome = { runtime: { sendMessage() {
    if (!invalidated) return Promise.resolve({});
    sentAfter++;
    throw new Error('Extension context invalidated.');
} } };
const sandbox = { window: null, document, MutationObserver, chrome, console, Promise, setTimeout, clearTimeout };
sandbox.window = sandbox.globalThis = sandbox;
const errors = [];
process.on('uncaughtException', e => errors.push(e.message));
process.on('unhandledRejection', e => errors.push(e && e.message));
const wait = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
    try { vm.runInNewContext(fs.readFileSync(file, 'utf8'), sandbox, { filename: file }); } catch (e) { errors.push(e.message); }
    await wait(50);
    const started = observing === 1 && !!onMutations;
    invalidated = true; // the extension reloads; the page then adds an element with a new class
    onMutations([{ type: 'childList', addedNodes: [element('DIV', { class: 'ad-banner' })] }]);
    await wait(150);
    const ok = started && sentAfter > 0 && errors.length === 0 && observing === 0;
    console.log(ok ? 'PASS extension reloaded under an open page: no error on the page, the old script stops watching it'
        : `FAIL ${JSON.stringify({ started, sentAfter, errors, observing })}`);
    process.exitCode = ok ? 0 : 1;
})();
