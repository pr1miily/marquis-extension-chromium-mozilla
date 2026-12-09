#!/usr/bin/env node
// Runs every Node self-test in tests/ (*.selftest.js and *.selftest.mjs) one after another and fails when any fails.
// Self-tests that run inside a browser page (a tests/<name>.selftest.html exists) are skipped here: run them with
// tools/shield-poc/selftest_pages.mjs. No dependencies. Used by .github/workflows/ci.yml; run locally the same way:
//   node tools/ci/selftests.mjs
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TESTS = path.join(ROOT, 'tests');
const names = fs.readdirSync(TESTS).filter(f => /\.selftest\.(js|mjs)$/.test(f)).sort();
const inPage = (f) => fs.existsSync(path.join(TESTS, f.replace(/\.selftest\.m?js$/, '.selftest.html')));

const rows = [];
for (const f of names) {
    if (inPage(f)) { rows.push([f, 'browser page', 0]); continue; }
    const t0 = Date.now();
    const r = spawnSync(process.execPath, [path.join(TESTS, f)], { cwd: ROOT, encoding: 'utf8', timeout: 300000, maxBuffer: 64 * 1024 * 1024 });
    const out = `${r.stdout || ''}${r.stderr || ''}`;
    const ok = r.status === 0 && !r.signal;
    rows.push([f, ok ? 'passed' : `FAILED (exit ${r.status}${r.signal ? ', ' + r.signal : ''})`, Date.now() - t0]);
    if (!ok) console.log(`--- ${f} output (last 40 lines) ---\n${out.trim().split(/\r?\n/).slice(-40).join('\n')}\n---`);
}
for (const [f, state, ms] of rows) console.log(`${state === 'passed' ? 'PASS' : state === 'browser page' ? 'SKIP' : 'FAIL'} ${f}  ${state}${ms ? `  ${(ms / 1000).toFixed(1)}s` : ''}`);
const failed = rows.filter(r => r[1].startsWith('FAILED'));
const inPages = rows.filter(r => r[1] === 'browser page').length;
if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Node self-tests\n\n| Test | Result |\n| --- | --- |\n${rows.map(([f, s]) => `| \`${f}\` | ${s} |`).join('\n')}\n\n`);
}
console.log(`self-tests: ${rows.length - failed.length - inPages} passed, ${failed.length} failed, ${inPages} run in a browser page instead`);
process.exitCode = failed.length ? 1 : 0;
