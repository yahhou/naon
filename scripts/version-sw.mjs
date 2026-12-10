// Stamps dist/sw.js with a build id derived from the hashed bundle filenames.
// Each build therefore gets its own cache, and the changed bytes make the browser
// pick up the new service worker (which then cleans up the previous cache).
// Run after `vite build`.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const dist = path.resolve('dist');
const swPath = path.join(dist, 'sw.js');

if (!fs.existsSync(swPath)) {
  console.error('dist/sw.js not found — run `vite build` first.');
  process.exit(1);
}

const assetsDir = path.join(dist, 'assets');
const assets = fs.existsSync(assetsDir) ? fs.readdirSync(assetsDir) .sort() : [];
const buildId = crypto.createHash('sha1').update(assets.join('|')).digest('hex').slice(0, 8);

// Media assets (sprites/audio/etc.) are loaded dynamically from JS — unlike
// the hashed JS bundles they never appear in index.html, so the service
// worker must precache them explicitly for first-launch offline playback.
const MEDIA_RE = /\.(png|jpe?g|webp|avif|gif|svg|mp3|ogg|wav|m4a|webm)$/i;
const mediaAssets = assets
  .filter((f) => MEDIA_RE.test(f))
  .map((f) => `/assets/${f}`);

const source = fs.readFileSync(swPath, 'utf8');
if (!source.includes('__BUILD_ID__')) {
  console.error('dist/sw.js has no __BUILD_ID__ placeholder — is public/sw.js up to date?');
  process.exit(1);
}

let output = source.replaceAll('__BUILD_ID__', buildId);
if (output.includes('__PRECACHE_MANIFEST__')) {
  output = output.replaceAll('__PRECACHE_MANIFEST__', JSON.stringify(mediaAssets));
}
fs.writeFileSync(swPath, output);
console.log(`service worker cache id: naon-v1-${buildId} (${mediaAssets.length} media precached)`);
