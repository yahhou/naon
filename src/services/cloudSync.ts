import {
  createUserWithEmailAndPassword,
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  increment,
  initializeFirestore,
  setDoc,
  type Firestore,
} from 'firebase/firestore';
import { getApp, getApps, initializeApp } from 'firebase/app';
import { dbService } from './db';
import type { TrainingLog, Vocabulary } from '../types';

interface CloudVocabulary {
  id: string;
  term: string;
  normalizedTerm: string;
  type: Vocabulary['type'];
  displayExpression?: string;
  tokens?: Vocabulary['tokens'];
  meaning: string;
  senses?: Array<{
    id: string;
    meaning: string;
    createdAt: number;
    sourceSentence?: string;
    sourceSentenceIndex?: number;
    sourceBookId?: string;
    sourceBookTitle?: string;
  }>;
  /** The sentence the word was saved from (shown as its example sentence). */
  sourceSentence?: string;
  sourceSentenceIndex?: number;
  ipa?: string;
  explanation?: string;
  encounterPlace?: string;
  inflections?: string[];
  createdAt: number;
  updatedAt: number;
  deleted?: boolean;
  /** Other device-local ids this word had before merging. Lets each device
   *  map synced test logs back to its own vocabulary id. */
  aliases?: string[];
  /** Correct test answers for this word on any device (max-merged). */
  testCorrectCount?: number;
}

const config = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

export const isCloudSyncConfigured = (): boolean =>
  Object.values(config).every((value) => typeof value === 'string' && value.length > 0);

let firestoreInstance: Firestore | null = null;

function services() {
  if (!isCloudSyncConfigured()) throw new Error('Firebase is not configured yet.');
  const app = getApps().length ? getApp() : initializeApp(config);
  // Optional vocabulary fields (displayExpression, ipa, inflections, ...) are
  // absent on most words. Firestore rejects `undefined` values by default, so
  // every upload failed with "Unsupported field value: undefined".
  if (!firestoreInstance) {
    firestoreInstance = initializeFirestore(app, { ignoreUndefinedProperties: true });
  }
  return { auth: getAuth(app), firestore: firestoreInstance };
}

export const watchCloudUser = (callback: (user: User | null) => void): (() => void) => {
  if (!isCloudSyncConfigured()) return () => undefined;
  return onAuthStateChanged(services().auth, callback);
};

export const registerCloudAccount = (email: string, password: string) =>
  createUserWithEmailAndPassword(services().auth, email.trim(), password);

export const loginCloudAccount = (email: string, password: string) =>
  signInWithEmailAndPassword(services().auth, email.trim(), password);

export const logoutCloudAccount = () => signOut(services().auth);

let currentUser: User | null = null;
let wordUploadTimer: number | null = null;

type CloudWordDeletion = { normalizedTerm: string; deleted: true; updatedAt: number };
type PendingWordUpload = CloudVocabulary | CloudWordDeletion;
const pendingWordUploads = new Map<string, PendingWordUpload>();

/** Tracks the signed-in cloud user. Reads happen only on the explicit
 *  "Sync now" button (Settings) to stay well inside the Firestore free tier;
 *  local edits and test answers are written as single documents (0 reads). */
export function startAutomaticVocabularySync(_onCloudChange: () => void): () => void {
  const unsubscribe = watchCloudUser((user) => {
    currentUser = user;
  });
  return () => {
    currentUser = null;
    unsubscribe();
    if (wordUploadTimer !== null) window.clearTimeout(wordUploadTimer);
  };
}

/** Queues one changed word for a single-document write (no reads). */
export function queueVocabularyUpload(word: Vocabulary): void {
  if (!currentUser || !isCloudSyncConfigured()) return;
  pendingWordUploads.set(word.normalizedTerm, toCloudVocabulary(word));
  scheduleWordUpload();
}

function scheduleWordUpload(): void {
  if (wordUploadTimer !== null) window.clearTimeout(wordUploadTimer);
  wordUploadTimer = window.setTimeout(() => {
    wordUploadTimer = null;
    void flushWordUploads();
  }, 700);
}

async function flushWordUploads(): Promise<void> {
  const user = currentUser;
  if (!user || !isCloudSyncConfigured() || pendingWordUploads.size === 0) return;
  const entries = Array.from(pendingWordUploads.entries());
  pendingWordUploads.clear();
  const { firestore } = services();
  const words = collection(firestore, 'users', user.uid, 'vocabulary');
  for (const [normalizedTerm, entry] of entries) {
    try {
      // merge keeps cloud-only fields such as `aliases` written by sync.
      await setDoc(doc(words, pathKey(normalizedTerm)), entry, { merge: true });
      if ('deleted' in entry) removePendingDelete(normalizedTerm);
    } catch (error) {
      console.warn('Naon cloud vocabulary upload failed:', error);
      if (!pendingWordUploads.has(normalizedTerm)) pendingWordUploads.set(normalizedTerm, entry);
    }
  }
}

const tombstoneKey = 'naon.cloud-vocab-deletions';
function getPendingDeletes(): Array<{ normalizedTerm: string; deletedAt: number }> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(tombstoneKey) || '[]');
    return Array.isArray(parsed) ? parsed.filter((row) => row && typeof row.normalizedTerm === 'string') : [];
  } catch {
    return [];
  }
}

function removePendingDelete(normalizedTerm: string): void {
  const next = getPendingDeletes().filter((row) => row.normalizedTerm !== normalizedTerm);
  localStorage.setItem(tombstoneKey, JSON.stringify(next));
}

export function queueCloudVocabularyDelete(normalizedTerm: string): void {
  const next = getPendingDeletes().filter((row) => row.normalizedTerm !== normalizedTerm);
  next.push({ normalizedTerm, deletedAt: Date.now() });
  localStorage.setItem(tombstoneKey, JSON.stringify(next));
  if (!currentUser || !isCloudSyncConfigured()) return;
  pendingWordUploads.set(normalizedTerm, { normalizedTerm, deleted: true, updatedAt: Date.now() });
  scheduleWordUpload();
}

function toCloudVocabulary(word: Vocabulary): CloudVocabulary {
  return {
    id: word.id,
    term: word.term,
    normalizedTerm: word.normalizedTerm,
    type: word.type,
    displayExpression: word.displayExpression,
    tokens: word.tokens,
    meaning: word.meaning,
    senses: word.senses?.map(
      ({ id, meaning, createdAt, sourceSentence, sourceSentenceIndex, sourceBookId, sourceBookTitle }) => ({
        id,
        meaning,
        createdAt,
        sourceSentence,
        sourceSentenceIndex,
        sourceBookId,
        sourceBookTitle,
      }),
    ),
    sourceSentence: word.sourceSentence,
    sourceSentenceIndex: word.sourceSentenceIndex,
    ipa: word.ipa,
    explanation: word.explanation,
    encounterPlace: word.encounterPlace,
    inflections: word.inflections,
    createdAt: word.createdAt,
    updatedAt: word.updatedAt,
  };
}

function mergeCloudVocabulary(remote: CloudVocabulary, local?: Vocabulary): Vocabulary {
  if (!local) {
    const { aliases: _aliases, ...word } = remote;
    return {
      ...word,
      status: 'new',
      sourceBooks: [],
      appearanceCount: 1,
    };
  }
  const localSenseById = new Map((local.senses || []).map((sense) => [sense.id, sense]));
  const syncedCount = Math.max(remote.testCorrectCount || 0, local.testCorrectCount || 0);
  return {
    ...local,
    ...(syncedCount > 0 ? { testCorrectCount: syncedCount } : {}),
    id: local.id,
    term: remote.term,
    normalizedTerm: remote.normalizedTerm,
    type: remote.type,
    displayExpression: remote.displayExpression,
    tokens: remote.tokens,
    meaning: remote.meaning,
    senses: remote.senses?.map((sense) => ({ ...localSenseById.get(sense.id), ...sense })),
    // Example sentences travel with the word: keep the local one when the
    // cloud copy predates sentence sync and has none stored.
    sourceSentence: remote.sourceSentence ?? local.sourceSentence,
    sourceSentenceIndex: remote.sourceSentenceIndex ?? local.sourceSentenceIndex,
    ipa: remote.ipa,
    explanation: remote.explanation,
    encounterPlace: remote.encounterPlace ?? local.encounterPlace,
    inflections: remote.inflections,
    updatedAt: remote.updatedAt,
  };
}

/** True when this device has an example sentence the cloud copy lacks. */
function cloudMissingSentences(remote: CloudVocabulary, local: Vocabulary): boolean {
  if (local.sourceSentence && !remote.sourceSentence) return true;
  return (local.senses || []).some((sense) => {
    if (!sense.sourceSentence) return false;
    const remoteSense = (remote.senses || []).find((row) => row.id === sense.id);
    return !remoteSense?.sourceSentence;
  });
}

/** True when the cloud copy has an example sentence this device lacks. */
function localMissingSentences(remote: CloudVocabulary, local: Vocabulary): boolean {
  if (remote.sourceSentence && !local.sourceSentence) return true;
  return (remote.senses || []).some((sense) => {
    if (!sense.sourceSentence) return false;
    const localSense = (local.senses || []).find((row) => row.id === sense.id);
    return !localSense?.sourceSentence;
  });
}

function pathKey(normalizedTerm: string): string {
  return encodeURIComponent(normalizedTerm.toLowerCase().trim());
}

/** Merge this device's vocabulary with the signed-in user's cloud copy. */
export async function syncVocabularyNow(user: User): Promise<{
  added: number;
  updated: number;
  /** Any device's vocabulary id → this device's vocabulary id. */
  idRemap: Map<string, string>;
}> {
  const { firestore } = services();
  const words = collection(firestore, 'users', user.uid, 'vocabulary');
  const pendingDeletes = getPendingDeletes();
  const idRemap = new Map<string, string>();
  const uniqueIds = (...lists: Array<Array<string | undefined> | undefined>): string[] =>
    Array.from(new Set(lists.flat().filter((id): id is string => typeof id === 'string' && id.length > 0)));

  for (const tombstone of pendingDeletes) {
    await setDoc(doc(words, pathKey(tombstone.normalizedTerm)), {
      normalizedTerm: tombstone.normalizedTerm,
      deleted: true,
      updatedAt: tombstone.deletedAt,
    });
  }

  const snapshot = await getDocs(words);
  const cloudByTerm = new Map(snapshot.docs.map((row) => [
    String(row.data().normalizedTerm || row.id),
    row.data() as CloudVocabulary,
  ]));
  const localWords = await dbService.getAllVocabulary();
  const localByTerm = new Map(localWords.map((word) => [word.normalizedTerm, word]));
  // Correct test answers this device knows for each word: max of its stored
  // synced count and its local test history. Grades are derived from this.
  const localLogs = await dbService.getAllTrainingLogs();
  const logCountById = new Map<string, number>();
  for (const log of localLogs) {
    if (log.mode !== 'test' || log.result !== 'remembered') continue;
    logCountById.set(log.vocabularyId, (logCountById.get(log.vocabularyId) || 0) + 1);
  }
  const testCountForLocal = (local: Vocabulary): number =>
    Math.max(local.testCorrectCount || 0, logCountById.get(local.id) || 0);
  let added = 0;
  let updated = 0;

  for (const [normalizedTerm, remote] of cloudByTerm) {
    const local = localByTerm.get(normalizedTerm);
    const ref = doc(words, pathKey(normalizedTerm));
    if (remote.deleted) {
      if (local && (remote.updatedAt || 0) >= local.updatedAt) {
        await dbService.deleteVocabulary(local.id);
        localByTerm.delete(normalizedTerm);
        updated++;
      }
      continue;
    }
    const remoteCount = typeof remote.testCorrectCount === 'number' && remote.testCorrectCount > 0
      ? Math.floor(remote.testCorrectCount)
      : 0;
    const localCount = local ? testCountForLocal(local) : 0;
    const mergedCount = Math.max(remoteCount, localCount);
    const remoteIds = uniqueIds([remote.id], remote.aliases);
    if (!local) {
      const mergedWord = mergeCloudVocabulary(remote);
      if (mergedCount > 0) mergedWord.testCorrectCount = mergedCount;
      await dbService.saveVocabulary(mergedWord);
      for (const id of remoteIds) idRemap.set(id, remote.id);
      added++;
    } else {
      const localId = local.id;
      // Every id another device used for this word now points at our local id,
      // so test logs download under the word this device has.
      for (const id of remoteIds) idRemap.set(id, localId);
      const allIds = uniqueIds(remoteIds, [localId]);
      const aliasesComplete = allIds.every((id) => remoteIds.includes(id));
      const remoteUpdatedAt = remote.updatedAt || 0;
      let countWritten = false;
      // Equal timestamps still exchange example sentences, so words synced
      // before sentence support get their 例文 filled in on both devices.
      if (
        remoteUpdatedAt > local.updatedAt
        || (remoteUpdatedAt === local.updatedAt && localMissingSentences(remote, local))
      ) {
        const merged = mergeCloudVocabulary(remote, local);
        if (mergedCount > 0) merged.testCorrectCount = mergedCount;
        await dbService.saveVocabulary(merged);
        if (!aliasesComplete) await setDoc(ref, { aliases: allIds }, { merge: true });
        updated++;
      } else if (local.updatedAt > remoteUpdatedAt || cloudMissingSentences(remote, local)) {
        await setDoc(ref, {
          ...toCloudVocabulary(local),
          aliases: allIds,
          ...(mergedCount > 0 ? { testCorrectCount: mergedCount } : {}),
        });
        countWritten = mergedCount > 0;
        if (mergedCount > 0 && (local.testCorrectCount || 0) !== mergedCount) {
          await dbService.saveVocabulary({ ...local, testCorrectCount: mergedCount });
        }
        updated++;
      } else {
        if (!aliasesComplete) await setDoc(ref, { aliases: allIds }, { merge: true });
        // Keep the stored local count in step with the synced maximum.
        if ((local.testCorrectCount || 0) !== mergedCount && mergedCount > 0) {
          await dbService.saveVocabulary({ ...local, testCorrectCount: mergedCount });
        }
      }
      if (mergedCount > remoteCount && !countWritten) {
        await setDoc(ref, { testCorrectCount: mergedCount }, { merge: true });
      }
    }
  }

  for (const local of localWords) {
    if (localByTerm.has(local.normalizedTerm) && !cloudByTerm.has(local.normalizedTerm)) {
      const count = testCountForLocal(local);
      await setDoc(doc(words, pathKey(local.normalizedTerm)), {
        ...toCloudVocabulary(local),
        ...(count > 0 ? { testCorrectCount: count } : {}),
      });
      added++;
    }
  }

  if (pendingDeletes.length) localStorage.removeItem(tombstoneKey);
  return { added, updated, idRemap };
}

interface CloudTrainingLog {
  id: string;
  vocabularyId: string;
  result: TrainingLog['result'];
  reviewedAt: number;
  mode?: TrainingLog['mode'];
  format?: TrainingLog['format'];
  pickedVocabularyId?: string;
  /** Stable word key shared by all devices (vocabulary ids are device-local). */
  normalizedTerm?: string;
}

function toCloudTrainingLog(log: TrainingLog, normalizedTerm?: string): CloudTrainingLog {
  return {
    id: log.id,
    vocabularyId: log.vocabularyId,
    result: log.result,
    reviewedAt: log.reviewedAt,
    mode: log.mode,
    format: log.format,
    pickedVocabularyId: log.pickedVocabularyId,
    ...(normalizedTerm ? { normalizedTerm } : {}),
  };
}

function parseCloudTrainingLog(raw: unknown): CloudTrainingLog | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id.trim()) return null;
  if (typeof r.vocabularyId !== 'string' || !r.vocabularyId.trim()) return null;
  if (r.result !== 'remembered' && r.result !== 'forgotten') return null;
  if (typeof r.reviewedAt !== 'number' || !Number.isFinite(r.reviewedAt) || r.reviewedAt <= 0) return null;
  if (r.mode !== 'test') return null;
  const format = r.format === 'choice' || r.format === 'fill' || r.format === 'order' || r.format === 'spell'
    ? r.format
    : undefined;
  return {
    id: r.id,
    vocabularyId: r.vocabularyId,
    result: r.result,
    reviewedAt: r.reviewedAt,
    mode: 'test',
    ...(format ? { format } : {}),
    ...(typeof r.pickedVocabularyId === 'string' && r.pickedVocabularyId
      ? { pickedVocabularyId: r.pickedVocabularyId }
      : {}),
    ...(typeof r.normalizedTerm === 'string' && r.normalizedTerm
      ? { normalizedTerm: r.normalizedTerm }
      : {}),
  };
}

// ---------------------------------------------------------------------------
// Training history sync (tags what grades are derived from)
//
// Writes: each finished test answer is uploaded directly as ONE document
// write (no reads).
// Reads: only the explicit "Sync now" button reads. Every test log is read
// and deduped by id. A timestamp filter cannot work here: a device that
// syncs later may upload answers older than this device's newest answer,
// so those logs would never arrive and grades (A-E) would differ per device.

const uploadedKey = (uid: string) => `naon.cloud-training-uploaded-${uid}`;

function getUploadedIds(uid: string): Set<string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(uploadedKey(uid)) || '[]');
    return new Set(Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

function saveUploadedIds(uid: string, ids: Set<string>): void {
  try {
    const list = Array.from(ids).slice(-5000);
    localStorage.setItem(uploadedKey(uid), JSON.stringify(list));
  } catch {
    // Storage full / unavailable: the next sync just re-checks local logs.
  }
}

/** Uploads one test answer directly (1 write, 0 reads). */
export async function uploadTrainingLog(log: TrainingLog): Promise<void> {
  if (!currentUser || !isCloudSyncConfigured() || log.mode !== 'test') return;
  try {
    const { firestore } = services();
    const logsCol = collection(firestore, 'users', currentUser.uid, 'trainingLogs');
    let normalizedTerm = log.normalizedTerm;
    if (!normalizedTerm) {
      const words = await dbService.getAllVocabulary();
      normalizedTerm = words.find((word) => word.id === log.vocabularyId)?.normalizedTerm;
    }
    await setDoc(doc(logsCol, encodeURIComponent(log.id)), toCloudTrainingLog(log, normalizedTerm));
    const uploaded = getUploadedIds(currentUser.uid);
    uploaded.add(log.id);
    saveUploadedIds(currentUser.uid, uploaded);
    // A correct test answer raises the word's synced score right away, so the
    // grade travels with the word even before the history sync runs.
    if (log.result === 'remembered' && normalizedTerm) {
      const words = await dbService.getAllVocabulary();
      const localWord = words.find((word) => word.normalizedTerm === normalizedTerm);
      if (localWord) {
        const remembered = (await dbService.getAllTrainingLogs()).filter(
          (row) => row.mode === 'test' && row.result === 'remembered' && row.vocabularyId === localWord.id,
        ).length;
        const nextCount = Math.max(localWord.testCorrectCount || 0, remembered, 1);
        if (nextCount !== (localWord.testCorrectCount || 0)) {
          await dbService.saveVocabulary({ ...localWord, testCorrectCount: nextCount });
        }
        const wordRef = doc(
          collection(firestore, 'users', currentUser.uid, 'vocabulary'),
          pathKey(normalizedTerm),
        );
        if ((await getDoc(wordRef)).exists()) {
          await setDoc(wordRef, { testCorrectCount: increment(1) }, { merge: true });
        }
      }
    }
  } catch (error) {
    console.warn('Naon training log upload failed:', error);
  }
}

/**
 * Merges TEST answer history with the cloud copy (manual sync). Test logs are
 * what grades (A-E) are derived from, so this keeps ranks identical on every
 * signed-in device. Local logs not yet uploaded are pushed; all cloud logs
 * are fetched, saved locally and deduped by id.
 */
export async function syncTrainingLogsNow(
  user: User,
  idRemap?: Map<string, string>,
): Promise<{ added: number; updated: number }> {
  const { firestore } = services();
  const logsCol = collection(firestore, 'users', user.uid, 'trainingLogs');
  const localLogs = (await dbService.getAllTrainingLogs()).filter((log) => log.mode === 'test');
  const localById = new Map(localLogs.map((log) => [log.id, log]));
  const localVocab = await dbService.getAllVocabulary();
  const termByLocalId = new Map(localVocab.map((word) => [word.id, word.normalizedTerm]));
  const localIdByTerm = new Map(localVocab.map((word) => [word.normalizedTerm, word.id]));
  const uploaded = getUploadedIds(user.uid);
  let added = 0;
  let updated = 0;

  // 1. Push local test logs that were not uploaded yet (1 write each, no reads).
  for (const log of localLogs) {
    if (uploaded.has(log.id)) continue;
    const term = log.normalizedTerm ?? termByLocalId.get(log.vocabularyId);
    await setDoc(doc(logsCol, encodeURIComponent(log.id)), toCloudTrainingLog(log, term));
    uploaded.add(log.id);
    added++;
  }
  if (added > 0) saveUploadedIds(user.uid, uploaded);

  // 2. Fetch all cloud logs; local ids skip what this device already has.
  const snapshot = await getDocs(logsCol);
  for (const row of snapshot.docs) {
    const remote = parseCloudTrainingLog(row.data());
    if (!remote) continue;
    // A log uploaded from another device carries that device's vocabulary id.
    // Match it by its device-independent normalizedTerm first; fall back to
    // the id map for old logs that have no term stored yet.
    const byTerm = remote.normalizedTerm
      ? localIdByTerm.get(remote.normalizedTerm)
      : undefined;
    const vocabularyId = byTerm ?? idRemap?.get(remote.vocabularyId) ?? remote.vocabularyId;
    const pickedVocabularyId = remote.pickedVocabularyId
      ? idRemap?.get(remote.pickedVocabularyId) ?? remote.pickedVocabularyId
      : undefined;
    if (!remote.normalizedTerm) {
      // Heal old cloud logs so other devices can match them by term too.
      const knownTerm = termByLocalId.get(vocabularyId);
      if (knownTerm) await setDoc(row.ref, { normalizedTerm: knownTerm }, { merge: true });
    }
    const existing = localById.get(remote.id);
    if (existing) {
      if (existing.vocabularyId !== vocabularyId || (!existing.normalizedTerm && remote.normalizedTerm)) {
        // Repair logs saved before the two devices' ids were matched.
        await dbService.saveTrainingLog({
          ...existing,
          vocabularyId,
          ...(remote.normalizedTerm ? { normalizedTerm: remote.normalizedTerm } : {}),
        });
        updated++;
      }
      continue;
    }
    const saved: TrainingLog = {
      id: remote.id,
      vocabularyId,
      result: remote.result,
      reviewedAt: remote.reviewedAt,
      mode: 'test',
      ...(remote.format ? { format: remote.format } : {}),
      ...(pickedVocabularyId ? { pickedVocabularyId } : {}),
      ...(remote.normalizedTerm ? { normalizedTerm: remote.normalizedTerm } : {}),
    };
    await dbService.saveTrainingLog(saved);
    localById.set(saved.id, saved);
    added++;
  }
  return { added, updated };
}

/** Manual sync: words (full merge) + test history (full merge). */
export async function syncAllNow(user: User): Promise<{
  wordsAdded: number;
  wordsUpdated: number;
  logsAdded: number;
  logsUpdated: number;
}> {
  const words = await syncVocabularyNow(user);
  const logs = await syncTrainingLogsNow(user, words.idRemap);
  return {
    wordsAdded: words.added,
    wordsUpdated: words.updated,
    logsAdded: logs.added,
    logsUpdated: logs.updated,
  };
}
