#!/usr/bin/env node
// Runs the browser suites in tools/shield-poc against dist/ in one or more browsers, one suite at a time (they share
// the harness ports 8765, 8766 and 443), and fails when any suite fails. A failed suite is not retried.
//   node tools/ci/e2e.mjs [--set required|full] [--clean] chrome [firefox brave edge]
// Needs: node tools/build.js chrome firefox pages; npm install in tools/shield-poc (puppeteer-core); the browsers
// (paths: tools/shield-poc/harness.mjs, or MARQUIS_<BROWSER>_PATH). The "full" set also needs the download engine
// (dotnet build native/engine -c Release -o dist/native/engine) and, for e2e_join, an FFmpeg (FFMPEG=<path>).
// --clean removes the test browsers' profiles and downloads (tools/shield-poc/profiles) afterwards.
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const POC = path.join(ROOT, 'tools', 'shield-poc');

// Deterministic: every page and server is local (the harness maps every host to this machine). Required on each
// push and pull request: the popup and Command Center, the uninstall page, download capture, Focus Mode next to
// Shield, filtering, the Inspector, the popup counts and Shield 2.0.
const REQUIRED = ['selftest_pages', 'e2e_command_center', 'e2e_uninstall', 'e2e_capture_all', 'e2e_downloads', 'e2e_downloads_capture',
    'e2e_stage2', 'e2e_stage3', 'e2e_stage6', 'popup_real', 'e2e_shield2'];
// Everything else that is deterministic. Native suites need the engine; e2e_join also needs FFmpeg and runs once.
const FULL = [...REQUIRED, 'e2e_downloads_ui', 'e2e_grabber', 'e2e_v2', 'e2e_v2_grabber', 'e2e_media', 'e2e_mse', 'e2e_players', 'e2e_video',
    'e2e_stage4', 'e2e_stage5', 'e2e_stage7', 'e2e_stage8', 'e2e_hardening', 'e2e_native', 'e2e_v2_native', 'e2e_join'];
const NEEDS_ENGINE = new Set(['e2e_native', 'e2e_v2_native', 'e2e_join']);

const args = process.argv.slice(2);
const set = args.includes('--set') ? args[args.indexOf('--set') + 1] : 'required';
const browsers = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--set');
if (!['required', 'full'].includes(set) || !browsers.length) {
    console.error('usage: node tools/ci/e2e.mjs [--set required|full] [--clean] <chrome|firefox|brave|edge>...');
    process.exit(2);
}
const engine = fs.existsSync(path.join(ROOT, 'dist', 'native', 'engine', 'MarquisDownloadEngine.dll')) && (() => {
    try { execFileSync('dotnet', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
})();
const ffmpeg = !!process.env.FFMPEG || (() => {
    const pw = path.join(process.env.LOCALAPPDATA || path.join(process.env.HOME || '', 'AppData', 'Local'), 'ms-playwright');
    return fs.existsSync(pw) && fs.readdirSync(pw).some(d => d.startsWith('ffmpeg-'));
})();

const rows = [];
for (const browser of browsers) {
    for (const suite of set === 'full' ? FULL : REQUIRED) {
        if (suite === 'e2e_join' && browser !== 'chrome') continue; // it drives Chrome only: the engine joins files, Chrome plays them
        const why = NEEDS_ENGINE.has(suite) && !engine ? 'download engine not built (dist/native/engine) or dotnet missing'
            : suite === 'e2e_join' && !ffmpeg ? 'no FFmpeg (set FFMPEG=<path>)' : '';
        if (why) { rows.push({ browser, suite, state: 'skipped', detail: why }); console.log(`SKIP ${browser} ${suite}: ${why}`); continue; }
        const t0 = Date.now();
        const r = spawnSync(process.execPath, [`${suite}.mjs`, ...(suite === 'e2e_join' ? [] : [browser])], { cwd: POC, encoding: 'utf8', timeout: 900000, maxBuffer: 64 * 1024 * 1024 });
        const out = `${r.stdout || ''}${r.stderr || ''}`;
        const lines = out.split(/\r?\n/);
        const summary = [...lines].reverse().find(l => /\d+\/\d+ passed/.test(l)) || '';
        const ok = r.status === 0 && !r.signal && !!summary;
        const secs = Math.round((Date.now() - t0) / 1000);
        rows.push({ browser, suite, state: ok ? 'passed' : 'FAILED', detail: summary.trim() || `exit ${r.status}${r.signal ? ' ' + r.signal : ''}`, secs });
        console.log(`${ok ? 'PASS' : 'FAIL'} ${browser} ${suite}  ${summary.trim() || `exit ${r.status}`}  ${secs}s`);
        const notes = lines.filter(l => /^FAIL|^Marquis errors|^ {2}(worker|page)/.test(l));
        if (notes.length) console.log('    ' + notes.slice(0, 30).join('\n    '));
        if (!ok && !notes.length) console.log(`--- ${suite} output (last 40 lines) ---\n${lines.slice(-40).join('\n')}\n---`);
    }
}
if (args.includes('--clean')) fs.rmSync(path.join(POC, 'profiles'), { recursive: true, force: true });

const failed = rows.filter(r => r.state === 'FAILED'), skipped = rows.filter(r => r.state === 'skipped');
if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Browser suites (${set}): ${browsers.join(', ')}\n\n| Browser | Suite | Result | Detail |\n| --- | --- | --- | --- |\n`
        + rows.map(r => `| ${r.browser} | \`${r.suite}\` | ${r.state} | ${r.detail} |`).join('\n') + '\n\n');
}
console.log(`browser suites (${set}): ${rows.length - failed.length - skipped.length} passed, ${failed.length} failed, ${skipped.length} skipped`);
process.exitCode = failed.length ? 1 : 0;
