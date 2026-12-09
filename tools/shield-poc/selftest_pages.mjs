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
let failed = 0;
for (const f of pages) {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e && e.message)));
    await page.goto(pathToFileURL(path.join(TESTS, f)).href);
    const summary = await page.waitForFunction(() => /passed|failed/.test(document.getElementById('summary')?.textContent || ''), { timeout: 20000 })
        .then(() => page.$eval('#summary', e => e.textContent.trim())).catch(() => 'no summary within 20 s');
    const ok = /^all \d+ passed$/.test(summary) && !errors.length;
    if (!ok) failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${f}  ${summary}${errors.length ? '  page errors: ' + JSON.stringify(errors.slice(0, 3)) : ''}`);
    // The failing checks themselves (both pages keep their results in window.__mqResults)
    if (!ok) for (const r of await page.evaluate(() => (window.__mqResults || []).filter(x => !x.ok).map(x => `${x.name}: ${String(x.detail).slice(0, 300)}`)).catch(() => [])) console.log(`FAIL   ${r}`);
    await page.close();
}
await browser.close();
console.log(`${which}: ${pages.length - failed}/${pages.length} passed`);
process.exitCode = failed ? 1 : 0;
