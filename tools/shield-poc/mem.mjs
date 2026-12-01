import fs from 'node:fs';
import { FiltersEngine } from '@ghostery/adblocker';
const L = process.argv[2];
const STD = ['easylist', 'easyprivacy', 'ubo-filters', 'ubo-privacy', 'ubo-badware', 'ubo-unbreak', 'ubo-quick-fixes', 'ubo-resource-abuse'];
const text = STD.map(f => fs.readFileSync(`${L}/${f}.txt`, 'utf8')).join('\n');
for (const net of [true, false]) {
  const buf = FiltersEngine.parse(text, { loadCosmeticFilters: true, loadNetworkFilters: net }).serialize();
  globalThis.gc(); const h0 = process.memoryUsage().heapUsed;
  const t0 = performance.now(); const e = FiltersEngine.deserialize(buf); const ms = performance.now() - t0;
  globalThis.gc(); const mb = (process.memoryUsage().heapUsed - h0) / 1048576;
  console.log(`network filters ${net ? 'in' : 'out'}: serialized ${(buf.length / 1048576).toFixed(2)} MB, deserialize ${ms.toFixed(0)} ms, heap after deserialize +${mb.toFixed(1)} MB (${e ? 'ok' : ''})`);
}
