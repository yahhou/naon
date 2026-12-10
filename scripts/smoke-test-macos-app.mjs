#!/usr/bin/env node
// Launches release/Naon.app headlessly twice and verifies that the
// real app renders, can read/write IndexedDB (its book/vocabulary database),
// registers the service worker, logs no JavaScript errors — and that data
// written in one launch is still there in the next (the embedded server must
// reuse the same port, otherwise the origin — and IndexedDB — resets).
//
// Usage: node scripts/smoke-test-macos-app.mjs
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const exe = path.join(root, 'release', 'Naon.app', 'Contents', 'MacOS', 'Naon');

if (!fs.existsSync(exe)) {
  process.stderr.write('release/Naon.app not found — run `npm run build:macos` first.\n');
  process.exit(1);
}

function launch(persistMode) {
  const result = spawnSync(exe, {
    cwd: root,
    encoding: 'utf8',
    timeout: 120_000,
    killSignal: 'SIGKILL',
    env: { ...process.env, LUMINA_SMOKE_TEST: '1', LUMINA_PERSISTENCE_PROBE: persistMode },
  });

  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  process.stdout.write(output);

  const line = output.split('\n').find((l) => l.startsWith('SMOKE_RESULT '));
  if (!line) {
    process.stderr.write(
      `\n[smoke] FAIL: no SMOKE_RESULT from launch (${persistMode}) (status=${result.status}, signal=${result.signal})\n`
    );
    process.exit(1);
  }
  try {
    return JSON.parse(line.slice('SMOKE_RESULT '.length));
  } catch {
    process.stderr.write(`\n[smoke] FAIL: could not parse SMOKE_RESULT JSON (${persistMode})\n`);
    process.exit(1);
  }
}

process.stdout.write('[smoke] launch 1/2: write a persistence marker ...\n');
const writeReport = launch('write');
if (writeReport.persistence !== 'write:written') {
  process.stderr.write(
    `\n[smoke] FAIL: could not write the persistence marker (=${writeReport.persistence})\n`
  );
  process.exit(1);
}

process.stdout.write('\n[smoke] launch 2/2: verify data survives a relaunch ...\n');
const report = launch('verify');

const checks = [
  ['page loaded', report.readyState === 'complete', report.readyState],
  ['React rendered (#root has children)', (report.rootChildren ?? -1) >= 1, report.rootChildren],
  ['IndexedDB available', Array.isArray(report.databases), JSON.stringify(report.databases)],
  ['books store available', (report.books ?? -1) >= 0, report.books],
  ['vocabulary store available', (report.vocabulary ?? -1) >= 0, report.vocabulary],
  ['PDF import works (bundled pdf.js worker)', report.pdfExtract === 'ok', report.pdfExtract],
  ['service worker registered', report.serviceWorker === true, report.serviceWorker],
  ['speech synthesis available', report.speech === true, report.speech],
  ['data persists across app launches', report.persistence === 'verify:ok', report.persistence],
  ['no JavaScript console errors', Array.isArray(report.consoleErrors) && report.consoleErrors.length === 0,
    JSON.stringify(report.consoleErrors ?? [])],
];

process.stdout.write('\n[smoke] checks:\n');
let failed = 0;
for (const [name, ok, actual] of checks) {
  process.stdout.write(`  ${ok ? 'PASS' : 'FAIL'}  ${name} (=${actual})\n`);
  if (!ok) failed += 1;
}
process.stdout.write(failed === 0 ? '\n[smoke] ALL PASSED\n' : `\n[smoke] ${failed} check(s) failed\n`);
process.exit(failed === 0 && report.ok === true ? 0 : 1);
