# Naon — Offline English Reader

An English reading app that runs entirely offline: read sentence-by-sentence,
tap any word for an instant meaning, and keep your own vocabulary highlighted
across everything you read — books, articles, notes, and video/audio material
with synced subtitles. No cloud, no account, no tracking; all data lives in
IndexedDB on the device.

The same React codebase ships as a **PWA**, a standalone **macOS** app, and an
**Android** app (Capacitor). Full app specification: `docs/SPECIFICATION.md`.

## Run locally (dev)

Prerequisite: Node.js.

```
npm install
npm run dev        # http://localhost:3000
```

## Build & use

| Command | What you get |
|---|---|
| `npm run build` | Production web build into `dist/` (with a versioned service worker) |
| `npm run preview` | Serve that build at http://localhost:4173 — then **Install Naon** from the address bar to install it as a PWA (works fully offline afterwards) |
| `npm run build:macos` | Standalone `release/Naon.app` (double-click, no terminal). Requires Xcode CLT |
| `npm run open:macos` | Launch the built macOS app |
| `npm run build:android` | Debug APK at `android/app/build/outputs/apk/debug/app-debug.apk` (requires JDK 17 + Android SDK, no signing setup) |
| `npm run android:sync` | Re-copy only the web assets into the Android shell after a web build |

> macOS note: `Naon.app` bundles `dist/` at packaging time. After changing web
> code, run `npm run build` **and** `npm run build:macos` before relaunching.

## Android app updates

The Android build has an in-app updater (Settings → **App update**). It reads
the newest public GitHub Release, downloads its `.apk` asset and opens the
system installer, so local data is kept. Point the build at the repository:

```
VITE_GITHUB_REPO=owner/repo
```

Each release must raise `versionCode` and be signed with the same key as the
installed app; otherwise Android refuses to replace it. A repository that is
private cannot be used, because the app would need a token to download.

## Release signing & CI

`android/keystore/naon-release.jks` is the release key for this project and
`android/keystore.properties` holds its passwords. Both are gitignored. **Back
them up somewhere safe**: losing them means installed copies can never be
updated, only uninstalled (which erases local data).

Replacing an existing *debug-signed* install needs a one-time backup and
reinstall; follow [`docs/RELEASE_MIGRATION.md`](docs/RELEASE_MIGRATION.md). The
debug build shows the same checklist under Settings.

### Version numbers

The Gradle version comes from the Git tag (or the `VERSION_NAME` environment
variable): `v1.2.3` → `versionName 1.2.3`, and the code is computed as
`major*10000 + minor*100 + patch` (`10203`). No manual `versionCode` edit is
needed; override with `-PversionCode=…` only if a number must be reserved.

### Local signed build

```
npm run build
npx cap sync android
(cd android && ./gradlew assembleRelease)
# android/app/build/outputs/apk/release/app-release.apk
```

Without the keystore file this produces an unsigned APK instead of failing.

### GitHub Actions release

`.github/workflows/android-release.yml` builds and signs the APK on a `v*` tag,
verifies the signature, and attaches it to the GitHub Release. The build also
sets `VITE_GITHUB_REPO` to the workflow's own repository, so the released app
checks the right place for updates (the repository must be public).

Add these repository secrets once (requires the GitHub CLI, logged in):

```
gh secret set ANDROID_KEYSTORE_BASE64 < android/keystore/naon-release.jks.b64
gh secret set ANDROID_KEYSTORE_PASSWORD --body "$(sed -n 's/^storePassword=//p' android/keystore.properties)"
gh secret set ANDROID_KEY_ALIAS --body "naon"
gh secret set ANDROID_KEY_PASSWORD --body "$(sed -n 's/^keyPassword=//p' android/keystore.properties)"
```

Optionally add `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`,
`VITE_FIREBASE_PROJECT_ID` and `VITE_FIREBASE_APP_ID` to keep Cloud Sync in
release builds.

Then publish:

```
git tag v1.0.0
git push origin v1.0.0
```


The macOS app is a universal binary (Apple Silicon + Intel, macOS 12+) that
serves the web build from a stable loopback port, so IndexedDB data survives
relaunches. `npm run smoke:macos` headlessly verifies the packaged app (page
load, React, IndexedDB, PDF import, service worker, speech synthesis).

## Backups & moving data between devices

Settings → **メールでデータ移行** has both:

- **バックアップを作成** — a full-device backup for when the phone or Mac
  breaks. It is the same JSON file plus your dictation-revealed keys and the
  app-settings snapshot. Save it somewhere safe outside the device (cloud
  storage, mail to yourself, USB). Restoring is the import flow below on any
  new device: vocabulary, books, notes, attachments, media, dictation state
  and settings all come back.
- **データを送信** — the regular cross-device merge described below.

### Move data between devices (Mac ↔ Android)

A transfer export is a single JSON file (`naon-transfer`, version 2) that carries:

- vocabulary + expression records, highlights (appearances), person names
- books, notes' full text (with page breaks), and sentence bodies
- **note attachments** (images / audio / video) and **device-stored media
  files** (base64 in the same file) — they play out of the box on the other
  device; blobs over ~75 MB each are skipped

Import merges safely: duplicates are skipped, newer vocabulary wins, books are
only added (local reading progress always wins), and an automatic backup is
written before anything is applied. Send via the share sheet / email
attachment, then pick the file on the other device under the same card.

(An earlier "LAN Sync" feature described here was never implemented and has
been removed from the docs.)

## Tests

```
npx tsx scripts/test-transfer.ts          # transfer unit tests
npx tsx scripts/test-transfer-db.ts       # transfer + DB integration tests
npx tsx scripts/test-text-encoding.ts     # text decoding tests
npx tsx scripts/test-media-db.ts          # media store round-trip tests
npm run lint                              # tsc --noEmit
```

## Offline / privacy

Only network uses: the first Whisper model download (choose another size
later, cached in the browser) and the file/email you send yourself. User data
never leaves the device except when you explicitly export it.
