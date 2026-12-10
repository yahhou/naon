import { Capacitor, registerPlugin } from '@capacitor/core';

/**
 * In-app updater for the Android build.
 *
 * The only network call is the GitHub Releases lookup: the app asks for the
 * newest published release, compares its tag with the installed versionName,
 * then hands the APK asset to Android's DownloadManager. Installation always
 * goes through the system installer, so saved words, books and settings stay
 * in place when the APK is signed with the same key and carries a higher
 * versionCode.
 *
 * The repository is configured at build time with VITE_GITHUB_REPO
 * (for example "nao/naon"). It must be public: a private repository would
 * need an access token that cannot be shipped inside the app.
 */

const GITHUB_REPO = (import.meta.env.VITE_GITHUB_REPO ?? '').trim();

/** Native bridge (android/.../AppUpdaterPlugin.java). */
interface AppUpdaterNativePlugin {
  getVersion(): Promise<{ versionCode: number; versionName: string; debuggable: boolean }>;
  canInstall(): Promise<{ allowed: boolean }>;
  openInstallSettings(): Promise<void>;
  downloadAndInstall(options: { url: string }): Promise<void>;
}

const AppUpdaterNative = registerPlugin<AppUpdaterNativePlugin>('AppUpdater');

export const isAndroidUpdaterSupported = (): boolean =>
  Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';

/** True when this build knows which repository to look at. */
export const isUpdaterConfigured = (): boolean =>
  isAndroidUpdaterSupported() && GITHUB_REPO.length > 0;

export interface UpdateCheckResult {
  available: boolean;
  currentVersion: string;
  latestVersion: string;
  apkUrl?: string;
  apkSize?: number;
  notes?: string;
}

export type InstallResult = 'started' | 'permission-required';

/** Numeric comparison of dotted versions, so 1.2.10 is newer than 1.2.9. */
export function compareVersions(a: string, b: string): number {
  const parse = (value: string) =>
    value
      .replace(/^v/i, '')
      .split(/[.+-]/)
      .map((part) => Number.parseInt(part, 10) || 0);
  const left = parse(a);
  const right = parse(b);
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export async function getCurrentVersion(): Promise<{
  versionName: string;
  versionCode: number;
  debuggable: boolean;
}> {
  if (!isAndroidUpdaterSupported()) {
    return { versionName: 'web', versionCode: 0, debuggable: false };
  }
  return AppUpdaterNative.getVersion();
}

/**
 * Asks GitHub for the newest release and reports whether its APK is newer
 * than the installed app. Throws with a readable message when the lookup
 * itself fails (offline, no release, repository not public, …).
 */
export async function checkForUpdate(): Promise<UpdateCheckResult> {
  if (!isUpdaterConfigured()) {
    throw new Error(
      'Update checks are not configured for this build (set VITE_GITHUB_REPO).',
    );
  }

  const current = await getCurrentVersion();
  const response = await fetch(
    `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`,
    { headers: { Accept: 'application/vnd.github+json' } },
  );

  if (!response.ok) {
    throw new Error(
      response.status === 404
        ? 'No public release found. Check that the GitHub repository is public and has a release with an APK.'
        : `GitHub returned ${response.status}. Try again later.`,
    );
  }

  const release = (await response.json()) as {
    tag_name?: string;
    body?: string;
    assets?: Array<{ name?: string; browser_download_url?: string; size?: number }>;
  };
  const latestVersion = (release.tag_name ?? '').replace(/^v/i, '').trim();
  const apk = (release.assets ?? []).find((asset) =>
    (asset.name ?? '').toLowerCase().endsWith('.apk'),
  );
  const available = Boolean(
    latestVersion
    && apk?.browser_download_url
    && compareVersions(latestVersion, current.versionName) > 0,
  );

  return {
    available,
    currentVersion: current.versionName,
    latestVersion: latestVersion || current.versionName,
    apkUrl: apk?.browser_download_url,
    apkSize: apk?.size,
    notes: release.body?.slice(0, 500),
  };
}

/**
 * Starts the download. When Android has not allowed this app to install
 * packages yet, the system settings screen opens instead and the caller asks
 * the user to try again afterwards.
 */
export async function installUpdate(apkUrl: string): Promise<InstallResult> {
  if (!isAndroidUpdaterSupported()) {
    throw new Error('Updates can only be installed from the Android app.');
  }
  const { allowed } = await AppUpdaterNative.canInstall();
  if (!allowed) {
    await AppUpdaterNative.openInstallSettings();
    return 'permission-required';
  }
  await AppUpdaterNative.downloadAndInstall({ url: apkUrl });
  return 'started';
}
