// Self-test for the Marquis-written no-fetch-if / no-xhr-if scriptlets (tools/shield/scriptlets.js), run in Node with
// a stand-in page: requests that match get an empty successful answer without reaching the network; everything else
// keeps its original behaviour; repeated filters share one wrapper.   node tests/scriptlets.selftest.mjs
import { noFetchIf, noXhrIf, parseProps, matchProps } from '../tools/shield/scriptlets.js';

let failed = 0;
const check = (name, ok, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`); if (!ok) { failed++; if (detail !== undefined) console.log('   ', JSON.stringify(detail)); } };

// Stand-in page globals.
const calls = [];
globalThis.window = globalThis;
const realFetch = async (input, init) => { calls.push({ url: typeof input === 'string' ? input : input.url, method: (init && init.method) || 'GET' }); return new Response('network', { status: 200 }); };
window.fetch = realFetch;
class FakeXHR extends EventTarget {
    open(method, url) { this._m = method; this._u = url; }
    send() { FakeXHR.sent.push(this._u); this.readyState = 4; this.status = 200; this.responseText = 'network'; this.dispatchEvent(new Event('load')); }
}
FakeXHR.sent = [];
window.XMLHttpRequest = FakeXHR;

// parseProps / matchProps
check('parseProps: nothing given = do nothing', parseProps('') === null);
check('parseProps: "*" matches every request', matchProps(parseProps('*'), { url: 'https://x.test/' }));
check('parseProps: bare text = URL, key:value pairs, regex values', matchProps(parseProps('ads.example method:POST'), { url: 'https://ads.example/v', method: 'POST' })
    && !matchProps(parseProps('ads.example method:POST'), { url: 'https://ads.example/v', method: 'GET' })
    && matchProps(parseProps('/vast\\d?\\.xml/'), { url: 'https://cdn.test/vast3.xml' }));
check('parseProps: an invalid regex matches nothing (never everything)', !matchProps(parseProps('/[/'), { url: 'https://anything.test/' }));
check('parseProps: "https://..." is a URL, not a key', matchProps(parseProps('https://ads.example/'), { url: 'https://ads.example/x' }));

// no-fetch-if
noFetchIf('ads.example');
const first = window.fetch;
let r = await fetch('https://site.test/data.json', { method: 'POST' });
check('no-fetch-if: an unmatched request goes to the network unchanged (method kept, real answer)', calls.length === 1 && calls[0].method === 'POST' && await r.text() === 'network', calls);
r = await fetch('https://ads.example/vast?x=1');
check('no-fetch-if: a matched request gets an empty 200 answer and never reaches the network', calls.length === 1 && r.status === 200 && r.ok && await r.text() === '');
noFetchIf('tracker.test', 'emptyObj');
check('no-fetch-if: a second filter joins the same wrapper (no nested proxy)', window.fetch === first);
r = await fetch(new Request('https://tracker.test/t'));
check('no-fetch-if: Request objects are matched; emptyObj answers {}', calls.length === 1 && JSON.stringify(await r.json()) === '{}');
r = await fetch('https://ads.example/again');
check('no-fetch-if: the first filter still applies after the second joined', calls.length === 1 && await r.text() === '');
noFetchIf('');
check('no-fetch-if: an empty filter adds nothing', window.fetch === first);

// no-xhr-if
noXhrIf('method:POST /ads\\.example/');
const send = FakeXHR.prototype.send;
const run = (method, url, type = '') => new Promise((resolve) => {
    const x = new XMLHttpRequest(); x.responseType = type; x.open(method, url);
    x.addEventListener('load', () => resolve(x)); x.send();
});
let x = await run('GET', 'https://ads.example/v');
check('no-xhr-if: an unmatched request (GET) is sent normally', FakeXHR.sent.length === 1 && x.responseText === 'network');
x = await run('POST', 'https://ads.example/v');
check('no-xhr-if: a matched request is not sent and finishes empty (readyState 4, status 200, load fired)', FakeXHR.sent.length === 1 && x.readyState === 4 && x.status === 200 && x.responseText === '');
x = await run('POST', 'https://ads.example/v', 'json');
const blob = await run('POST', 'https://ads.example/v', 'blob');
const buf = await run('POST', 'https://ads.example/v', 'arraybuffer');
check('no-xhr-if: response matches responseType (json null, blob Blob, arraybuffer ArrayBuffer)', x.response === null && blob.response instanceof Blob && buf.response instanceof ArrayBuffer);
noXhrIf('beacon.test');
check('no-xhr-if: a second filter joins the same patch (send not wrapped again)', FakeXHR.prototype.send === send);
await run('GET', 'https://beacon.test/b');
check('no-xhr-if: the joined filter applies', FakeXHR.sent.length === 1);

console.log(failed ? `${failed} FAILED` : 'ALL PASS');
process.exitCode = failed ? 1 : 0;
