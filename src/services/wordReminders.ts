import { Capacitor, registerPlugin } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { dbService } from './db';
import { applyAnswerToState } from './training';
import type { TrainingResult, Vocabulary } from '../types';

const ENABLED_KEY = 'naon.word-reminders-enabled';
/** Written by older builds that chained reminders through the plugin. */
const LEGACY_NEXT_AT_KEY = 'naon.word-reminders-next-at';

/** Reminder slot this app uses (the native service uses the same id). */
const REMINDER_NOTIFICATION_ID = 41800;
/** End of the id window, including slots older builds left behind. */
const REMINDER_ID_END = 41828;
/** Follow-up slot used by older builds; removed when it is found. */
const LEGACY_FOLLOW_UP_ID = 41900;

/** One answer (「わかった」 / 「まだ」) made on a notification while the app
 *  was closed. */
interface ReminderAck {
  vocabularyId: string;
  /** When the button was pressed (epoch ms), used as the review time. */
  at: number;
  /** Missing on rows queued by builds that only had 「わかった」. */
  result?: TrainingResult;
}

/**
 * Native reminder engine (android/app/src/main/java/.../WordReminderService.java).
 *
 * The plugin-based chain could only move on when a notification tap launched
 * the app. The native side builds the reminder itself, so its "わかった" /
 * "まだ" actions record the answer and queue the next one without opening
 * the app; only the word list comes from here.
 */
interface WordReminderNativePlugin {
  configure(options: {
    enabled: boolean;
    words: Array<{ id: string; label: string }>;
  }): Promise<void>;
  scheduleNext(): Promise<void>;
  cancel(): Promise<void>;
  consumePending(): Promise<{ vocabularyId?: string; acknowledged?: ReminderAck[] }>;
}

const WordReminderNative = registerPlugin<WordReminderNativePlugin>('WordReminders');

export const isAndroidApp = (): boolean =>
  Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';

export const areWordRemindersEnabled = (): boolean =>
  localStorage.getItem(ENABLED_KEY) === 'true';

export async function setWordRemindersEnabled(enabled: boolean): Promise<boolean> {
  if (!isAndroidApp()) return false;
  if (!enabled) {
    localStorage.removeItem(ENABLED_KEY);
    localStorage.removeItem(LEGACY_NEXT_AT_KEY);
    await cancelWordReminders();
    return true;
  }
  let permissions = await LocalNotifications.checkPermissions();
  if (permissions.display !== 'granted') permissions = await LocalNotifications.requestPermissions();
  if (permissions.display !== 'granted') return false;
  localStorage.setItem(ENABLED_KEY, 'true');
  return true;
}

export type ExactAlarmStatus = 'granted' | 'denied' | 'unknown';

/**
 * Whether Android lets this app fire exact alarms. From Android 12 this can
 * be off; Android < 12 always reports granted. `unknown` means the check is
 * not available on this platform.
 */
export async function checkExactReminderSetting(): Promise<ExactAlarmStatus> {
  if (!isAndroidApp()) return 'unknown';
  try {
    const { exact_alarm } = await LocalNotifications.checkExactNotificationSetting();
    return exact_alarm === 'granted' ? 'granted' : 'denied';
  } catch {
    return 'unknown';
  }
}

/**
 * Opens the system "Alarms & reminders" screen for this app and reports the
 * state once the user comes back (Android 14+ needs this for exact alarms).
 */
export async function requestExactReminderSetting(): Promise<ExactAlarmStatus> {
  if (!isAndroidApp()) return 'unknown';
  try {
    const { exact_alarm } = await LocalNotifications.changeExactNotificationSetting();
    return exact_alarm === 'granted' ? 'granted' : 'denied';
  } catch {
    return 'unknown';
  }
}

/** Cancels the pending reminder, including slots older builds scheduled. */
export async function cancelWordReminders(): Promise<void> {
  if (!isAndroidApp()) return;
  localStorage.removeItem(LEGACY_NEXT_AT_KEY);
  await WordReminderNative.cancel().catch(() => undefined);
  await clearLegacyScheduledReminders();
}

/** One-time sweep of plugin-scheduled slots from earlier builds. */
let legacyCleared = false;
async function clearLegacyScheduledReminders(): Promise<void> {
  if (legacyCleared) return;
  legacyCleared = true;
  const pending = await LocalNotifications.getPending();
  const owned = pending.notifications
    .filter(
      (item) =>
        item.id === LEGACY_FOLLOW_UP_ID
        || (item.id >= REMINDER_NOTIFICATION_ID && item.id < REMINDER_ID_END),
    )
    .map((item) => ({ id: item.id }));
  if (owned.length) await LocalNotifications.cancel({ notifications: owned });
}

function reminderWords(words: Vocabulary[]): Array<{ id: string; label: string }> {
  return words.map((word) => ({
    id: word.id,
    label: word.displayExpression || word.term,
  }));
}

/**
 * Queues the next reminder 10 minutes from now. The native side picks the
 * word itself (it remembers when each word was last reminded and picks the
 * oldest), so `excludeVocabularyId` is only kept for callers of the old
 * signature.
 */
export async function scheduleNextWordReminder(
  words: Vocabulary[],
  _excludeVocabularyId?: string,
): Promise<void> {
  if (!isAndroidApp() || !areWordRemindersEnabled() || words.length === 0) return;
  await WordReminderNative.configure({ enabled: true, words: reminderWords(words) });
  await WordReminderNative.scheduleNext();
}

/**
 * Hands the current word pool to the native side. A reminder that is already
 * waiting keeps its due time (editing a word or a sync must not push it back
 * another 10 minutes); when nothing is armed, the next one is queued.
 */
export async function refreshWordReminders(words: Vocabulary[]): Promise<void> {
  if (!isAndroidApp() || !areWordRemindersEnabled()) return;
  await clearLegacyScheduledReminders();
  // An empty dictionary has nothing to remind about, so the chain stops.
  if (words.length === 0) {
    await WordReminderNative.cancel();
    return;
  }
  await WordReminderNative.configure({ enabled: true, words: reminderWords(words) });
}

/**
 * Writes every notification answer (「わかった」 → remembered, 「まだ」 →
 * forgotten) as a Training answer, so notification reviews count towards
 * streaks and the review schedule — and forgotten words become due again,
 * which keeps them in the reminder rotation. Each tap keeps the time it was
 * made, so the history and the intervals match when the user actually saw the
 * word.
 */
async function applyReminderTrainingAnswers(acks: ReminderAck[]): Promise<number> {
  if (acks.length === 0) return 0;
  let applied = 0;
  for (const ack of [...acks].sort((a, b) => a.at - b.at)) {
    try {
      // The word may have been deleted since the reminder was shown.
      const vocab = await dbService.getVocabularyById(ack.vocabularyId);
      if (!vocab) continue;
      const state = await dbService.getTrainingState(vocab.id);
      const reviewedAt = ack.at > 0 ? ack.at : Date.now();
      const result: TrainingResult = ack.result === 'forgotten' ? 'forgotten' : 'remembered';
      const answer = applyAnswerToState(vocab.id, state, result, reviewedAt);
      await dbService.applyTrainingAnswer(answer.state, answer.log);
      applied += 1;
    } catch (error) {
      console.error('Failed to record a reminder answer:', error);
    }
  }
  return applied;
}

/** Everything the user did on a reminder while the app was closed. */
async function consumePendingReminders(): Promise<{
  vocabularyId?: string;
  acknowledged: ReminderAck[];
}> {
  if (!isAndroidApp()) return { acknowledged: [] };
  try {
    const pending = await WordReminderNative.consumePending();
    return { vocabularyId: pending.vocabularyId, acknowledged: pending.acknowledged ?? [] };
  } catch {
    return { acknowledged: [] };
  }
}

/**
 * Watches reminder interactions: `onOpen` gets the tapped word's id (so the
 * app can search the vocabulary list for that expression), Training answers
 * are written for every 「わかった」 / 「まだ」 press, and a reminder is queued
 * again.
 * Returns an unsubscribe function, matching the other `start…` helpers.
 *
 * Opening a reminder from its content tap does NOT acknowledge it (only the
 * action button does), so the app re-arms the chain here. A tap while the app
 * is already in front delivers no visibility event, hence the polling.
 */
export function startReminderTapFollowUp(
  loadWords: () => Promise<Vocabulary[]>,
  onOpen?: (vocabularyId?: string) => void,
  onTrainingChanged?: () => void | Promise<void>,
): () => void {
  if (!isAndroidApp()) return () => undefined;
  let disposed = false;
  let running = false;

  const reconcile = async (rearm: boolean) => {
    if (disposed || running) return;
    running = true;
    try {
      const pending = await consumePendingReminders();
      if (pending.vocabularyId) onOpen?.(pending.vocabularyId);
      const applied = await applyReminderTrainingAnswers(pending.acknowledged);
      if (applied > 0) await onTrainingChanged?.();
      if (pending.vocabularyId || rearm) await refreshWordReminders(await loadWords());
    } finally {
      running = false;
    }
  };

  const onVisibility = () => {
    if (document.visibilityState === 'visible') void reconcile(true);
  };
  document.addEventListener('visibilitychange', onVisibility);
  const timer = window.setInterval(() => {
    if (document.visibilityState === 'visible') void reconcile(false);
  }, 3000);

  void reconcile(true);

  return () => {
    disposed = true;
    window.clearInterval(timer);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}
