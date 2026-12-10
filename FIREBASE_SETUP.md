# Firebase setup for Mac ↔ Android word sync

The app keeps books and reading data on each device. Only vocabulary entries
are copied to Firebase. The client uses Firebase Authentication and Cloud
Firestore; no paid server function is needed for this sync.

## Create the free Firebase project

1. Create a Firebase project and keep it on the Spark (no-cost) plan.
2. In **Authentication → Sign-in method**, enable **Email/Password**.
3. In **Firestore Database**, create a database in production mode.
4. In **Project settings → General**, register a Web app and copy its config.
5. Put the Web app's `apiKey`, `authDomain`, `projectId`, and `appId` in a
   `.env.local` file in the project root, using `.env.example` as the template.
6. In **Firestore → Rules**, publish the contents of `firestore.rules`.

Use the same email and password in Naon on both devices. The first device's
initial sync uploads its existing vocabulary; the other device downloads it.
Edits sync automatically while Naon is open and connected, with a manual
**Sync now** button in Settings. The app checks for changes every five minutes.

Firebase Web config values are public client identifiers; access is restricted
by Firebase Authentication and the per-user rules in `firestore.rules`. Do not
enable public read/write rules.

After `.env.local` is ready, rebuild the Mac app with `npm run build:macos` and
the Android app with `npm run build:android`.
