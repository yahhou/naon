import React, { useEffect, useRef, useState } from 'react';
import {
  Type,
  CheckCircle2,
  AlertCircle,
  FileJson,
  Archive,
  Cloud,
  RefreshCw,
  Download,
  ShieldAlert,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import { ReadingSettings } from '../types';
import {
  isCloudSyncConfigured,
  loginCloudAccount,
  logoutCloudAccount,
  registerCloudAccount,
  syncAllNow,
  watchCloudUser,
} from '../services/cloudSync';
import { dbService } from '../services/db';
import {
  areWordRemindersEnabled,
  checkExactReminderSetting,
  isAndroidApp,
  refreshWordReminders,
  requestExactReminderSetting,
  setWordRemindersEnabled,
  type ExactAlarmStatus,
} from '../services/wordReminders';
import {
  checkForUpdate,
  getCurrentVersion,
  installUpdate,
  isAndroidUpdaterSupported,
  isUpdaterConfigured,
  type UpdateCheckResult,
} from '../services/updater';
import {
  buildTransferPayload,
  commitImport,
  prepareImport,
  sendTransferFile,
  TransferPlan,
} from '../services/transfer';

interface SettingsViewProps {
  settings: ReadingSettings;
  onUpdateSettings: (newSettings: ReadingSettings) => void;
  onDataImported: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  onUpdateSettings,
  onDataImported,
}) => {
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Backup / restore (device loss) and the JSON import
  const [backingUp, setBackingUp] = useState(false);
  const [transferImporting, setTransferImporting] = useState(false);
  const transferFileInputRef = useRef<HTMLInputElement>(null);
  const [cloudUser, setCloudUser] = useState<User | null>(null);
  const [cloudEmail, setCloudEmail] = useState('');
  const [cloudPassword, setCloudPassword] = useState('');
  const [cloudBusy, setCloudBusy] = useState(false);
  const [remindersEnabled, setRemindersEnabled] = useState(areWordRemindersEnabled());
  // Android 14+ needs "Alarms & reminders" before 10-minute timing is exact.
  const [exactAlarms, setExactAlarms] = useState<ExactAlarmStatus>('unknown');
  const [exactAlarmsBusy, setExactAlarmsBusy] = useState(false);
  // In-app updater (Android): installed version and the last check result.
  const [appVersion, setAppVersion] = useState<string | null>(null);
  // Debug-signed install: it cannot be replaced by the release APK, so the
  // one-time backup → uninstall → restore guide is shown in Settings.
  const [debuggableBuild, setDebuggableBuild] = useState(false);
  const [updateCheck, setUpdateCheck] = useState<UpdateCheckResult | null>(null);
  const [updateBusy, setUpdateBusy] = useState(false);
  const [updateMessage, setUpdateMessage] = useState<string | null>(null);

  useEffect(() => watchCloudUser(setCloudUser), []);

  useEffect(() => {
    if (!isAndroidApp()) return;
    void checkExactReminderSetting().then(setExactAlarms);
  }, []);

  useEffect(() => {
    if (!isAndroidUpdaterSupported()) return;
    void getCurrentVersion()
      .then((info) => {
        setAppVersion(info.versionName);
        setDebuggableBuild(info.debuggable);
      })
      .catch(() => undefined);
  }, []);

  /** Manual check: the app never polls GitHub on its own. */
  const handleCheckUpdate = async () => {
    try {
      setUpdateBusy(true);
      setErrorMessage(null);
      setSuccessMessage(null);
      setUpdateMessage(null);
      const result = await checkForUpdate();
      setUpdateCheck(result);
      setUpdateMessage(
        result.available
          ? `Version ${result.latestVersion} is available. Your saved data stays on this device.`
          : 'You are on the latest version.',
      );
    } catch (err: any) {
      setUpdateCheck(null);
      setErrorMessage(err?.message || 'Could not check for updates.');
    } finally {
      setUpdateBusy(false);
    }
  };

  const handleInstallUpdate = async () => {
    if (!updateCheck?.apkUrl) return;
    try {
      setUpdateBusy(true);
      setErrorMessage(null);
      setSuccessMessage(null);
      const result = await installUpdate(updateCheck.apkUrl);
      setUpdateMessage(
        result === 'permission-required'
          ? 'Allow “Install unknown apps” for Naon, come back, and tap Update again.'
          : 'Download started. Your saved words, books and settings are kept. The installer opens when the download finishes.',
      );
    } catch (err: any) {
      setErrorMessage(err?.message || 'Could not start the update.');
    } finally {
      setUpdateBusy(false);
    }
  };

  /** Sends the user to the system switch and re-reads it on return. */
  const handleRequestExactAlarms = async () => {
    try {
      setExactAlarmsBusy(true);
      setErrorMessage(null);
      setSuccessMessage(null);
      const status = await requestExactReminderSetting();
      setExactAlarms(status);
      if (status === 'granted') {
        setSuccessMessage('Alarms & reminders allowed. Notifications will arrive exactly every 10 minutes.');
      } else {
        setErrorMessage('Alarms & reminders is still off. You can also turn it on in Settings > Apps > Naon > Alarms & reminders.');
      }
    } finally {
      setExactAlarmsBusy(false);
    }
  };

  const handleCloudAction = async (action: 'register' | 'login' | 'sync' | 'logout') => {
    try {
      setCloudBusy(true);
      setErrorMessage(null);
      setSuccessMessage(null);
      if (action === 'register') await registerCloudAccount(cloudEmail, cloudPassword);
      if (action === 'login') await loginCloudAccount(cloudEmail, cloudPassword);
      if (action === 'logout') await logoutCloudAccount();
      if (action === 'sync' && cloudUser) {
        const result = await syncAllNow(cloudUser);
        onDataImported();
        await refreshWordReminders(await dbService.getAllVocabulary());
        setSuccessMessage(
          `Sync complete (words: +${result.wordsAdded} added, ${result.wordsUpdated} updated; test history: +${result.logsAdded} added, ${result.logsUpdated} updated).`,
        );
      }
    } catch (err: any) {
      setErrorMessage(err?.message || 'Cloud sync failed.');
    } finally {
      setCloudBusy(false);
    }
  };

  /** Full-device backup (for when the phone / Mac breaks): the same file as
   *  the transfer export, plus the dictation keys and the settings snapshot. */
  const handleBackup = async () => {
    try {
      setBackingUp(true);
      setErrorMessage(null);
      const { json, filename } = await buildTransferPayload({ fullBackup: true });
      const mode = await sendTransferFile(json, filename);
      if (mode === 'cancelled') {
        setSuccessMessage('Backup creation cancelled. Your data was not changed.');
      } else {
        setSuccessMessage(
          `Backup "${filename}" saved. If a device is ever lost or broken, choose this file under "Load data" to restore words, books, attachments and settings. Keep it somewhere safe.`,
        );
      }
      setTimeout(() => setSuccessMessage(null), 12000);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Creating the backup failed.');
    } finally {
      setBackingUp(false);
    }
  };

  const describePlan = (plan: TransferPlan): string => {
    const parts: string[] = [];
    if (plan.toAdd.length > 0) parts.push(`${plan.toAdd.length} new words`);
    if (plan.toUpdate.length > 0) parts.push(`${plan.toUpdate.length} updates`);
    if (plan.duplicates > 0) parts.push(`${plan.duplicates} duplicates (skipped)`);
    if (plan.invalidEntries > 0) parts.push(`${plan.invalidEntries} invalid (dropped)`);
    const highlights = plan.appearancesToAdd.length;
    if (highlights > 0) parts.push(`${highlights} highlights`);
    if (plan.appearancesSkipped > 0) parts.push(`${plan.appearancesSkipped} highlights skipped (orphan)`);
    if (plan.booksToAdd.length > 0) parts.push(`${plan.booksToAdd.length} new books`);
    if (plan.sentencesToAdd.length > 0) parts.push(`${plan.sentencesToAdd.length} sentences`);
    if (plan.booksDuplicate > 0) parts.push(`${plan.booksDuplicate} existing books (skipped)`);
    if (plan.sentencesDuplicate > 0) parts.push(`${plan.sentencesDuplicate} existing sentences (skipped)`);
    if (plan.booksSkipped > 0) parts.push(`${plan.booksSkipped} books dropped (no text in file)`);
    if (plan.mediaFilesToAdd.length > 0)
      parts.push(`${plan.mediaFilesToAdd.length} stored audio files`);
    if (plan.mediaFilesDuplicate > 0)
      parts.push(`${plan.mediaFilesDuplicate} existing stored audio files (skipped)`);
    if (plan.mediaFilesSkipped > 0)
      parts.push(`${plan.mediaFilesSkipped} stored audio files skipped (book missing)`);
    if (plan.attachmentsToAdd.length > 0)
      parts.push(`${plan.attachmentsToAdd.length} note attachments`);
    if (plan.attachmentsDuplicate > 0)
      parts.push(`${plan.attachmentsDuplicate} existing note attachments (skipped)`);
    if (plan.attachmentsSkipped > 0)
      parts.push(`${plan.attachmentsSkipped} note attachments skipped (book missing)`);
    if (plan.revealedTokensToAdd.length > 0)
      parts.push(`${plan.revealedTokensToAdd.length} revealed-key rows`);
    if (plan.trainingStatesToAdd.length + plan.trainingLogsToAdd.length > 0)
      parts.push(`${plan.trainingStatesToAdd.length} training states · ${plan.trainingLogsToAdd.length} training logs`);
    if (plan.quickBookRebuild) {
      const quick = plan.quickBookRebuild;
      parts.push(
        quick.added > 0
          ? `${quick.added} quick-registration sentences appended (kept in order, renumbered)`
          : 'quick-registration sentences renumbered (nothing removed)',
      );
    }
    if (plan.settingsRestore) parts.push('app settings will be restored from this file');
    return parts.length > 0 ? parts.join(' / ') : 'Nothing to import (everything is a duplicate)';
  };

  const handleTransferImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      setTransferImporting(true);
      setErrorMessage(null);
      setSuccessMessage(null);

      const text = await file.text();
      // Phase 1: fully validate and plan. Nothing is written yet, so a
      // corrupt or foreign file can never damage existing data.
      const plan = await prepareImport(text);

      const proceed = window.confirm(
        `Confirm import\n\n${describePlan(plan)}\n\nA backup is created automatically before importing. Existing words are never deleted. Proceed?`,
      );
      if (!proceed) {
        setSuccessMessage('Import cancelled. Your data was not changed.');
        setTimeout(() => setSuccessMessage(null), 5000);
        return;
      }

      // Phase 2: backup + atomic apply.
      const result = await commitImport(plan);
      const summary = [
        `${result.added} added`,
        `${result.updated} updated`,
        `${result.duplicates} duplicates`,
        result.booksAdded > 0 ? `${result.booksAdded} books` : null,
        result.sentencesAdded > 0 ? `${result.sentencesAdded} sentences` : null,
        result.quickSentencesAdded > 0 ? `${result.quickSentencesAdded} quick sentences merged` : null,
        result.mediaFilesAdded > 0 ? `${result.mediaFilesAdded} stored audio files` : null,
        result.attachmentsAdded > 0 ? `${result.attachmentsAdded} note attachments` : null,
        result.revealedTokensAdded > 0 ? `${result.revealedTokensAdded} revealed-key rows` : null,
        result.settingsRestored ? 'settings restored' : null,
        result.invalidEntries > 0 ? `${result.invalidEntries} invalid` : null,
      ].filter(Boolean).join(' / ');
      const backupNote = result.backupId
        ? ` A backup was created before importing (${result.backupVocabCount} words).`
        : '';
      setSuccessMessage(`Import complete: ${summary}.${backupNote}`);
      onDataImported();
      setTimeout(() => setSuccessMessage(null), 9000);
    } catch (err: any) {
      // The file was rejected before any write, or the transaction failed
      // (rolled back). Existing data is untouched in both cases.
      setErrorMessage(err?.message || 'Import failed. Existing data was not changed.');
    } finally {
      setTransferImporting(false);
      if (transferFileInputRef.current) transferFileInputRef.current.value = '';
    }
  };

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 py-8">
      {/* Header */}
      <div className="pb-6 border-b border-stone-200/80 dark:border-stone-800 mb-8">
        <div className="text-xs uppercase tracking-widest font-mono text-stone-500 mb-1">
          Preferences & Storage
        </div>
        <h2 className="text-3xl font-serif font-bold tracking-tight text-stone-900 dark:text-stone-100">
          Settings
        </h2>
        <p className="text-xs text-stone-500 mt-1">
          Customize reading typography and offline storage. Saved words are
          yellow — this color is fixed.
        </p>
      </div>

      {successMessage && (
        <div className="mb-6 p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-xs text-emerald-700 dark:text-emerald-400 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{successMessage}</span>
        </div>
      )}

      {errorMessage && (
        <div className="mb-6 p-4 rounded-xl bg-rose-500/10 border border-rose-500/20 text-xs text-rose-700 dark:text-rose-400 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{errorMessage}</span>
        </div>
      )}

      <div className="space-y-8">
        <div className="p-6 rounded-2xl border border-stone-200/80 dark:border-stone-800 bg-white/70 dark:bg-stone-900/70">
          <div className="flex items-center gap-2 mb-3">
            <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400" />
            <h3 className="text-base font-serif font-semibold text-stone-900 dark:text-stone-100">Word reminders</h3>
          </div>
          {isAndroidApp() ? (
            <>
              <p className="text-xs text-stone-500 mb-4">When reminders are on, one saved word is sent as a notification every 10 minutes. Tap “Got it” to mark a word as remembered, or “Not yet” to mark it as forgotten; either queues the next word 10 minutes later without opening the app. Swiping it away skips the word without recording an answer. Everything runs on the device, so no server is needed.</p>
              <button
                onClick={async () => {
                  const next = !remindersEnabled;
                  const allowed = await setWordRemindersEnabled(next);
                  if (!allowed) {
                    setErrorMessage('Please allow notifications for Naon in Android settings.');
                    return;
                  }
                  setRemindersEnabled(next);
                  if (next) {
                    await refreshWordReminders(await dbService.getAllVocabulary());
                    setExactAlarms(await checkExactReminderSetting());
                  }
                  setSuccessMessage(next ? 'Word reminders enabled.' : 'Word reminders turned off.');
                }}
                className={`px-4 py-2 text-xs font-medium rounded-lg ${remindersEnabled ? 'bg-amber-600 text-white hover:bg-amber-700' : 'border border-stone-300 dark:border-stone-700 hover:bg-stone-100 dark:hover:bg-stone-800'}`}
              >
                {remindersEnabled ? 'Turn off reminders' : 'Turn on reminders'}
              </button>
              {remindersEnabled && exactAlarms === 'denied' && (
                <div className="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-300">
                  <p className="leading-relaxed mb-2">
                    Exact 10-minute timing needs Android's “Alarms & reminders” permission. Reminders still arrive without it, but they can be a few minutes late.
                  </p>
                  <button
                    onClick={handleRequestExactAlarms}
                    disabled={exactAlarmsBusy}
                    className="px-3 py-1.5 text-xs font-medium rounded-lg bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-40"
                  >
                    {exactAlarmsBusy ? 'Checking…' : 'Allow “Alarms & reminders”'}
                  </button>
                </div>
              )}
            </>
          ) : (
            <p className="text-xs text-stone-500">Word reminders can be set up in the Android app.</p>
          )}
        </div>

        {/* One-time migration from a debug-signed install (debug builds only) */}
        {isAndroidUpdaterSupported() && debuggableBuild && (
          <div className="p-6 rounded-2xl border border-amber-500/40 bg-amber-500/5 dark:bg-amber-500/10">
            <div className="flex items-center gap-2 mb-3">
              <ShieldAlert className="w-4 h-4 text-amber-600 dark:text-amber-400" />
              <h3 className="text-base font-serif font-semibold text-stone-900 dark:text-stone-100">
                Switching to the signed release
              </h3>
            </div>
            <p className="text-xs text-stone-600 dark:text-stone-400 mb-3 leading-relaxed">
              This is a test (debug-signed) build. Android cannot install the signed release
              over it, and uninstalling erases the app's local data. Create a backup and keep
              it outside the app first, then restore it after installing the release.
            </p>
            <ol className="list-decimal ml-5 mb-4 space-y-1.5 text-xs text-stone-600 dark:text-stone-400 leading-relaxed">
              <li>Tap <strong>Create Backup</strong> and send the file to yourself (email, Drive or Files). Make sure it finished saving.</li>
              <li>Uninstall Naon, then install the signed APK from the GitHub Release.</li>
              <li>Open Settings → <strong>Load Data</strong> and choose <span className="font-mono">naon-backup-….json</span>.</li>
              <li>Check the import summary, then re-enable word reminders and sign in to Cloud Sync again.</li>
            </ol>
            <button
              onClick={handleBackup}
              disabled={backingUp || transferImporting}
              className="flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-40"
            >
              <Archive className="w-4 h-4" />
              <span>{backingUp ? 'Creating…' : 'Create Backup'}</span>
            </button>
            <p className="mt-3 text-[11px] text-stone-500 leading-relaxed">
              Cloud Sync only carries words — books, note attachments, training history and
              settings need this backup file. Full details: docs/RELEASE_MIGRATION.md.
            </p>
          </div>
        )}

        {/* Android in-app update */}
        <div className="p-6 rounded-2xl border border-stone-200/80 dark:border-stone-800 bg-white/70 dark:bg-stone-900/70">
          <div className="flex items-center gap-2 mb-3">
            <Download className="w-4 h-4 text-stone-700 dark:text-stone-300" />
            <h3 className="text-base font-serif font-semibold text-stone-900 dark:text-stone-100">App update</h3>
          </div>
          {isAndroidUpdaterSupported() ? (
            <>
              <p className="text-xs text-stone-500 mb-4">
                Checks the latest GitHub Release for a newer APK and opens Android's installer.
                Downloaded and installed on the device; saved words, books and settings are kept.
              </p>
              {!isUpdaterConfigured() ? (
                <p className="text-xs text-amber-700 dark:text-amber-400">
                  Update checks are not configured for this build (set VITE_GITHUB_REPO before building).
                </p>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="text-xs text-stone-500">
                      Installed version {appVersion ?? '…'}
                    </span>
                    <button
                      onClick={handleCheckUpdate}
                      disabled={updateBusy}
                      className="flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg border border-stone-300 dark:border-stone-700 hover:bg-stone-100 dark:hover:bg-stone-800 disabled:opacity-40"
                    >
                      <RefreshCw className={`w-4 h-4 ${updateBusy ? 'animate-spin' : ''}`} />
                      {updateBusy ? 'Checking…' : 'Check for updates'}
                    </button>
                    {updateCheck?.available && updateCheck.apkUrl && (
                      <button
                        onClick={handleInstallUpdate}
                        disabled={updateBusy}
                        className="flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-40"
                      >
                        <Download className="w-4 h-4" />
                        Update to {updateCheck.latestVersion}
                      </button>
                    )}
                  </div>
                  {updateMessage && (
                    <p className="mt-3 text-xs text-stone-500 leading-relaxed">{updateMessage}</p>
                  )}
                </>
              )}
            </>
          ) : (
            <p className="text-xs text-stone-500">App updates can be installed from the Android app.</p>
          )}
        </div>

        {/* Mac ↔ Android vocabulary cloud sync */}
        <div className="p-6 rounded-2xl border border-stone-200/80 dark:border-stone-800 bg-white/70 dark:bg-stone-900/70">
          <div className="flex items-center gap-2 mb-4 pb-2 border-b border-stone-100 dark:border-stone-800">
            <Cloud className="w-4 h-4 text-sky-600 dark:text-sky-400" />
            <h3 className="text-base font-serif font-semibold text-stone-900 dark:text-stone-100">
              Cloud Sync (Mac ↔ Android)
            </h3>
          </div>
          <p className="text-xs text-stone-500 mb-4 leading-relaxed">
            Syncs registered words, meanings and test ranks through your private Firebase account. Use the same email and password on both devices. Tap "Sync now" to fetch changes from the other device; new words and test answers upload automatically. Books and reading data stay on each device.
          </p>
          {!isCloudSyncConfigured() ? (
            <p className="text-xs text-amber-700 dark:text-amber-400">
              Firebase project settings are needed before cloud sync can be used.
            </p>
          ) : cloudUser ? (
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-xs text-stone-500">Signed in as {cloudUser.email}</span>
              <button
                onClick={() => handleCloudAction('sync')}
                disabled={cloudBusy}
                className="flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg bg-sky-600 text-white hover:bg-sky-700 disabled:opacity-40"
              >
                <RefreshCw className={`w-4 h-4 ${cloudBusy ? 'animate-spin' : ''}`} />
                Sync now
              </button>
              <button onClick={() => handleCloudAction('logout')} disabled={cloudBusy} className="text-xs text-stone-500 hover:text-stone-800 dark:hover:text-stone-200">
                Sign out
              </button>
            </div>
          ) : (
            <div className="flex flex-col sm:flex-row gap-2 max-w-2xl">
              <input type="email" autoComplete="email" value={cloudEmail} onChange={(e) => setCloudEmail(e.target.value)} placeholder="Email" className="min-w-0 flex-1 px-3 py-2 text-xs rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900" />
              <input type="password" autoComplete="current-password" value={cloudPassword} onChange={(e) => setCloudPassword(e.target.value)} placeholder="Password (6+ characters)" className="min-w-0 flex-1 px-3 py-2 text-xs rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900" />
              <button onClick={() => handleCloudAction('login')} disabled={cloudBusy || !cloudEmail || !cloudPassword} className="px-4 py-2 text-xs font-medium rounded-lg bg-sky-600 text-white hover:bg-sky-700 disabled:opacity-40">Sign in</button>
              <button onClick={() => handleCloudAction('register')} disabled={cloudBusy || !cloudEmail || cloudPassword.length < 6} className="px-4 py-2 text-xs font-medium rounded-lg border border-stone-300 dark:border-stone-700 hover:bg-stone-100 dark:hover:bg-stone-800 disabled:opacity-40">Create account</button>
            </div>
          )}
        </div>

        {/* Section 1: Typography & Reading Experience */}
        <div className="p-6 rounded-2xl border border-stone-200/80 dark:border-stone-800 bg-white/70 dark:bg-stone-900/70">
          <div className="flex items-center gap-2 mb-4 pb-2 border-b border-stone-100 dark:border-stone-800">
            <Type className="w-4 h-4 text-stone-700 dark:text-stone-300" />
            <h3 className="text-base font-serif font-semibold text-stone-900 dark:text-stone-100">
              Typography & Display
            </h3>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {/* Font Family */}
            <div>
              <label className="block text-xs font-semibold text-stone-500 mb-2">
                Font Family
              </label>
              <div className="grid grid-cols-3 gap-2">
                {[
                  { id: 'serif', label: 'Source Serif', sample: 'Aa Serif' },
                  { id: 'merriweather', label: 'Merriweather', sample: 'Aa Classic' },
                  { id: 'sans', label: 'Jakarta Sans', sample: 'Aa Sans' },
                ].map((f) => (
                  <button
                    key={f.id}
                    onClick={() => onUpdateSettings({ ...settings, fontFamily: f.id as any })}
                    className={`p-3 rounded-xl border text-center transition-all ${
                      settings.fontFamily === f.id
                        ? 'border-stone-800 dark:border-stone-200 bg-stone-100 dark:bg-stone-800 font-semibold text-stone-900 dark:text-white'
                        : 'border-stone-200 dark:border-stone-800 hover:border-stone-300'
                    }`}
                  >
                    <div className="text-sm font-medium">{f.sample}</div>
                    <div className="text-[10px] text-stone-400 mt-0.5">{f.label}</div>
                  </button>
                ))}
              </div>
            </div>

            {/* Theme */}
            <div>
              <label className="block text-xs font-semibold text-stone-500 mb-2">
                Color Theme
              </label>
              <div className="grid grid-cols-3 gap-2">
                {[
                  { id: 'sepia', label: 'Sepia', bg: 'bg-[#f7f3e8] border-[#ded5bf] text-[#2d261e]' },
                  { id: 'light', label: 'Light', bg: 'bg-white border-stone-300 text-stone-900' },
                  { id: 'dark', label: 'Dark', bg: 'bg-stone-900 border-stone-700 text-stone-100' },
                ].map((th) => (
                  <button
                    key={th.id}
                    onClick={() => onUpdateSettings({ ...settings, theme: th.id as any })}
                    className={`p-3 rounded-xl border text-center transition-all ${th.bg} ${
                      settings.theme === th.id ? 'ring-2 ring-stone-800 dark:ring-stone-200' : 'opacity-80 hover:opacity-100'
                    }`}
                  >
                    <div className="text-xs font-semibold">{th.label}</div>
                  </button>
                ))}
              </div>
            </div>

            {/* Font Size Slider */}
            <div>
              <div className="flex justify-between items-center text-xs font-semibold text-stone-500 mb-2">
                <span>Font Size</span>
                <span className="font-mono">{settings.fontSize}px</span>
              </div>
              <input
                type="range"
                min={18}
                max={36}
                value={settings.fontSize}
                onChange={(e) => onUpdateSettings({ ...settings, fontSize: Number(e.target.value) })}
                className="w-full accent-stone-700"
              />
            </div>

            {/* Line Height Slider */}
            <div>
              <div className="flex justify-between items-center text-xs font-semibold text-stone-500 mb-2">
                <span>Line Height</span>
                <span className="font-mono">{settings.lineHeight}</span>
              </div>
              <input
                type="range"
                min={1.4}
                max={2.4}
                step={0.1}
                value={settings.lineHeight}
                onChange={(e) => onUpdateSettings({ ...settings, lineHeight: Number(e.target.value) })}
                className="w-full accent-stone-700"
              />
            </div>

            {/* Audio seek step: how far Z / X jump in the Reader's audio bar */}
            <div>
              <div className="flex justify-between items-center text-xs font-semibold text-stone-500 mb-2">
                <span>Audio Seek Step (Z / X)</span>
                <span className="font-mono">{settings.audioSeekStep || 1}s</span>
              </div>
              <input
                type="range"
                min={0.5}
                max={10}
                step={0.5}
                value={settings.audioSeekStep || 1}
                onChange={(e) =>
                  onUpdateSettings({ ...settings, audioSeekStep: Number(e.target.value) })
                }
                className="w-full accent-stone-700"
              />
              <p className="mt-1 text-[11px] text-stone-400">
                Z moves back this many seconds. X moves forward the same amount. Applies while
                a book has an audio file attached.
              </p>
            </div>
          </div>
        </div>

        {/* Saved-word color is FIXED by design (yellow); no user-facing color
            setting is offered. */}

        {/* Section 5: Backup & restore (lost device) */}
        <div className="p-6 rounded-2xl border border-stone-200/80 dark:border-stone-800 bg-white/70 dark:bg-stone-900/70">
          <div className="flex items-center gap-2 mb-4 pb-2 border-b border-stone-100 dark:border-stone-800">
            <Archive className="w-4 h-4 text-stone-700 dark:text-stone-300" />
            <h3 className="text-base font-serif font-semibold text-stone-900 dark:text-stone-100">
              Backup & Restore
            </h3>
          </div>

          <p className="text-xs text-stone-500 mb-4 leading-relaxed">
            Creates a JSON backup of your saved words and expressions, books, note text,
            and note attachments (images / audio / video) so it can be restored
            on this device or a new one. Restoring merges safely with existing data and skips
            duplicates; an automatic backup is created first. To move words between Mac and
            Android, use Cloud Sync above.
          </p>

          <div className="flex flex-wrap gap-3 mb-4">
            <button
              onClick={handleBackup}
              disabled={backingUp || transferImporting}
              className="flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg border border-emerald-600/40 bg-emerald-600/10 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-600/20 transition-colors disabled:opacity-40"
              title="Full backup to protect against a lost or broken device"
            >
              <Archive className="w-4 h-4" />
              <span>{backingUp ? 'Creating…' : 'Create Backup'}</span>
            </button>

            <button
              onClick={() => transferFileInputRef.current?.click()}
              disabled={transferImporting}
              className="flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg border border-stone-300 dark:border-stone-700 hover:bg-stone-100 dark:hover:bg-stone-800 text-stone-800 dark:text-stone-200 transition-colors shadow-xs disabled:opacity-40"
            >
              <FileJson className="w-4 h-4" />
              <span>{transferImporting ? 'Loading…' : 'Load Data'}</span>
            </button>
            <input
              ref={transferFileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleTransferImport}
              className="hidden"
            />
          </div>

          <ul className="text-[11px] text-stone-400 space-y-1 leading-relaxed">
            <li>
              • <strong>Create Backup</strong>: a full backup for a lost or replaced device. Contains words, books, note attachments, training history and app settings. Keep it in a safe place afterwards (e.g. cloud storage). Restore by choosing the file under "Load Data", on this device or a new one.
            </li>
            <li>
              • <strong>Load Data</strong>: choose a backup JSON to see what will be imported (new / updated / duplicate counts) before anything is written.
            </li>
            <li>
              • Attachment files embed the actual stored data (base64), so the file can be large. Files over roughly 75 MB each are excluded from the export.
            </li>
            <li>
              • Corrupted files and files from other apps are rejected; existing data is never changed.
            </li>
          </ul>
        </div>

      </div>

    </div>
  );
};
