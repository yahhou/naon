# Moving an existing install to the signed release

The development APK is signed with this machine's debug key. Android refuses to
install the release-signed APK over it (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`),
and uninstalling erases the app's IndexedDB — so **the backup must be created
and copied off the device before uninstalling**. This is a one-time step; every
release after that installs over the previous one and keeps the data.

## 1. Prepare

- Confirm the app is a debug build: Settings shows a **“Switching to the signed
  release”** card only on a debug-signed install. It also shows the installed
  version under **App update**.
- Keep the current debug APK (`android/app/build/outputs/apk/debug/app-debug.apk`)
  as a rollback.
- Install the newest debug build first if the card is missing: it is signed with
  the same key, so it replaces the old install without touching the data.

## 2. Create the backup (in the app)

Settings → **Backup & Restore** → **Create Backup** (or the button on the
migration card), then send the file to yourself with email, Drive, or Files.

The file is named `naon-backup-YYYY-MM-DD.json` and contains:

- vocabulary, meanings/senses, highlights, source books
- books, sentences, reading progress, notes and page text
- note attachments (images / audio / video) and stored media files
- training state and answer history
- dictation-revealed keys
- app settings snapshot

Do not cancel the share sheet. A file that only exists inside the app is erased
by the uninstall.

## 3. Verify the file

- It is a `.json` file, not `.txt`, and it is non-trivial in size.
- Open it on a computer if possible: `"format": "naon-transfer"` and the
  `counts` fields should match your library.
- Keep a second copy (another email or cloud folder) until the restore is
  verified.

### Optional emergency copy (debug build only)

With the phone connected and USB debugging enabled, this copies the raw app
data directory (WebView/IndexedDB) byte for byte:

```
adb exec-out run-as com.lumina.reader tar cf - . > naon-appdata-$(date +%Y%m%d).tar
```

It is a safety net, not the primary path: the release build is not debuggable,
so this archive cannot be pushed back into it directly. Restoring would mean
re-installing the debug APK, restoring the archive, exporting the JSON, and
repeating the switch.

## 4. Install the release

Download `naon-<version>.apk` from the GitHub Release, then either tap it on the
phone or use:

```
adb uninstall com.lumina.reader
adb install naon-1.0.0.apk
```

Allow “Install unknown apps” for the app doing the install if Android asks.
Android's Auto Backup may restore some data automatically after the reinstall;
treat that as a bonus — the JSON import below is what guarantees the data.

## 5. Restore

1. Open Settings → **Backup & Restore** → **Load Data**.
2. Pick the `naon-backup-….json` file.
3. Read the confirmation summary (words / books / sentences / training /
   settings) and confirm. Nothing is written before the summary is accepted,
   and an automatic backup is created first.
4. Verify: vocabulary count, a book's reading position, a note attachment, and
   the training history.
5. Re-enable word reminders and sign in to Cloud Sync — both are stored outside
   IndexedDB and therefore outside the backup.

## 6. Rollback

If anything is missing: uninstall the release, install the saved debug APK,
restore the same JSON backup, and report what the import summary showed. Keep
backups until the release install is verified.

## What the backup does not include

- The cached speech/Whisper model (downloadable again).
- Cloud Sync sign-in session.
- The word-reminder on/off flag (`localStorage`).
- Individual blobs larger than roughly 75 MB (skipped with a warning).
- Service-worker caches (rebuilt from the new APK).
