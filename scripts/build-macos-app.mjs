#!/usr/bin/env node
// Builds release/Naon.app — a standalone macOS desktop app.
//
// The .app bundles the production web build and serves it from an embedded
// loopback server inside a WKWebView, so it launches with a double-click:
// no terminal, no manually started local server, no browser chrome.
//
// Usage: node scripts/build-macos-app.mjs [--skip-web-build]
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXEC_NAME = 'Naon';
// Keep the original bundle identifier so existing local books and vocabulary
// remain available after the app's display name changes.
const BUNDLE_ID = 'com.lumina.reader';
const MACOS_TARGETS = process.arch === 'arm64'
  ? ['arm64-apple-macosx12.0']
  : ['x86_64-apple-macosx12.0'];
const skipWebBuild = process.argv.includes('--skip-web-build');

const outDir = path.join(root, 'release');
const appDir = path.join(outDir, `${EXEC_NAME}.app`);
const contentsDir = path.join(appDir, 'Contents');

function log(message) {
  process.stdout.write(`[build-macos] ${message}\n`);
}

function run(cmd, args, { allowFailure = false, quiet = false } = {}) {
  const result = spawnSync(cmd, args, { cwd: root, encoding: 'utf8' });
  if (result.status !== 0 && !allowFailure) {
    if (!quiet) {
      process.stderr.write(result.stdout ?? '');
      process.stderr.write(result.stderr ?? '');
    }
    throw new Error(`command failed (exit ${result.status}): ${cmd} ${args.join(' ')}`);
  }
  return result;
}

// 1. Production web build --------------------------------------------------
if (!skipWebBuild) {
  log('building the web app (vite build + service worker stamp)...');
  run('npm', ['run', 'build']);
} else {
  log('skipping web build (--skip-web-build)');
}
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) {
  throw new Error('dist/index.html not found — run `npm run build` first.');
}

// 2. Bundle layout ---------------------------------------------------------
log(`creating ${path.relative(root, appDir)}`);
fs.rmSync(appDir, { recursive: true, force: true });
fs.mkdirSync(path.join(contentsDir, 'MacOS'), { recursive: true });
fs.mkdirSync(path.join(contentsDir, 'Resources', 'web'), { recursive: true });

fs.cpSync(path.join(root, 'dist'), path.join(contentsDir, 'Resources', 'web'), { recursive: true });
fs.copyFileSync(path.join(root, 'macos', 'Info.plist'), path.join(contentsDir, 'Info.plist'));

// 3. App icon (.icns from the PWA icon) ------------------------------------
const iconSource = path.join(root, 'public', 'icons', 'icon-512.png');
if (fs.existsSync(iconSource)) {
  const iconsetDir = path.join(outDir, '.AppIcon.iconset');
  fs.rmSync(iconsetDir, { recursive: true, force: true });
  fs.mkdirSync(iconsetDir, { recursive: true });
  const entries = [
    [16, 'icon_16x16.png'],
    [32, 'icon_16x16@2x.png'],
    [32, 'icon_32x32.png'],
    [64, 'icon_32x32@2x.png'],
    [128, 'icon_128x128.png'],
    [256, 'icon_128x128@2x.png'],
    [256, 'icon_256x256.png'],
    [512, 'icon_256x256@2x.png'],
    [512, 'icon_512x512.png'],
    [1024, 'icon_512x512@2x.png'],
  ];
  for (const [size, name] of entries) {
    run('sips', ['-z', String(size), String(size), iconSource, '--out', path.join(iconsetDir, name)], {
      quiet: true,
    });
  }
  const iconResult = run(
    'iconutil',
    ['-c', 'icns', iconsetDir, '-o', path.join(contentsDir, 'Resources', 'AppIcon.icns')],
    { allowFailure: true, quiet: true },
  );
  fs.rmSync(iconsetDir, { recursive: true, force: true });
  if (iconResult.status === 0) {
    log('icon: AppIcon.icns generated');
  } else {
    log('warning: could not generate AppIcon.icns; building with the default app icon');
  }
} else {
  log('warning: public/icons/icon-512.png missing — building without an icon');
}

// 4. Compile the Swift shell ----------------------------------------------
const sourcesDir = path.join(root, 'macos', 'Sources');
const sources = fs
  .readdirSync(sourcesDir)
  .filter((file) => file.endsWith('.swift'))
  .sort()
  .map((file) => path.join(sourcesDir, file));
if (sources.length === 0) throw new Error('no Swift sources found in macos/Sources');

const exePath = path.join(contentsDir, 'MacOS', EXEC_NAME);
const builtExes = [];
for (const target of MACOS_TARGETS) {
  const targetExe = path.join(outDir, `.build`, `${EXEC_NAME}-${target}`);
  fs.mkdirSync(path.dirname(targetExe), { recursive: true });
  const result = run(
    'swiftc',
    ['-O', '-module-name', EXEC_NAME, '-target', target, ...sources, '-o', targetExe],
    { allowFailure: true, quiet: true },
  );
  if (result.status === 0) {
    builtExes.push(targetExe);
    log(`compiled for ${target}`);
  } else {
    log(`warning: could not compile for ${target}:\n${(result.stderr ?? '').trim()}`);
  }
}
if (builtExes.length === 0) throw new Error('Swift compilation failed for every target');

if (builtExes.length > 1) {
  run('lipo', ['-create', ...builtExes, '-output', exePath]);
  log('linked a universal binary (lipo)');
} else {
  fs.copyFileSync(builtExes[0], exePath);
}
fs.chmodSync(exePath, 0o755);
fs.rmSync(path.join(outDir, '.build'), { recursive: true, force: true });

// 5. Sign (ad-hoc, so it runs locally without any developer certificate) ----
run('codesign', ['--force', '--sign', '-', '--identifier', BUNDLE_ID, appDir]);
run('codesign', ['--verify', '--strict', '--verbose=2', appDir]);

// 6. Report ----------------------------------------------------------------
const arch = run('lipo', ['-archs', exePath], { allowFailure: true }).stdout?.trim() ?? 'unknown';
const webFiles = fs.readdirSync(path.join(contentsDir, 'Resources', 'web')).length;
log('done.');
log(`  app:      ${path.relative(root, appDir)}`);
log(`  arch:     ${arch}`);
log(`  web root: Contents/Resources/web (${webFiles} entries)`);
log('launch it with:  open release/Naon.app');
