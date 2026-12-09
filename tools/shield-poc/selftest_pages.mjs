// Opens every tests/*.selftest.html (file://) in one browser and reads the page's own summary (#summary:
// "all N passed" or "K failed"). node selftest_pages.mjs chrome|brave|edge|firefox
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer-core';
import { browserPath } from './harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TESTS = path.resolve(HERE, '../../tests');
const which = process.argv[2] || 'chrome';
const pages = fs.readdirSync(TESTS).filter(f => f.endsWith('.selftest.html')).sort();
const browser = which === 'firefox'
    ? await puppeteer.launch({ browser: 'firefox', executablePath: browserPath('firefox'), headless: true })
    : await puppeteer.launch({ executablePath: browserPath(which), headless: true, args: ['--no-first-run', '--no-default-browser-check'] });
// Chromium runs each page with reduced motion off and on (Windows turns it on where animations are off, as on CI
// runners); Firefox's driver cannot set it, so Firefox runs each page once with the system's setting.
const runs = pages.flatMap(f => which === 'firefox' ? [[f, null]] : [[f, 'no-preference'], [f, 'reduce']]);
let failed = 0;
for (const [f, motion] of runs) {
    const page = await browser.newPage();
    if (motion) await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: motion }]);
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e && e.message)));
    await page.goto(pathToFileURL(path.join(TESTS, f)).href);
    const summary = await page.waitForFunction(() => /passed|failed/.test(document.getElementById('summary')?.textContent || ''), { timeout: 20000 })
        .then(() => page.$eval('#summary', e => e.textContent.trim())).catch(() => 'no summary within 20 s');
    const ok = /^all \d+ passed$/.test(summary) && !errors.length;
    if (!ok) failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${f}${motion ? ` (reduced motion: ${motion})` : ''}  ${summary}${errors.length ? '  page errors: ' + JSON.stringify(errors.slice(0, 3)) : ''}`);
    // The failing checks themselves (both pages keep their results in window.__mqResults)
    if (!ok) for (const r of await page.evaluate(() => (window.__mqResults || []).filter(x => !x.ok).map(x => `${x.name}: ${String(x.detail).slice(0, 300)}`)).catch(() => [])) console.log(`FAIL   ${r}`);
    await page.close();
}
await browser.close();
console.log(`${which}: ${runs.length - failed}/${runs.length} passed`);
process.exitCode = failed ? 1 : 0;
