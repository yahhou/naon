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
  getDocs,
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
  inflections?: string[];
  createdAt: number;
  updatedAt: number;
  deleted?: boolean;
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
let automaticSyncTimer: number | null = null;
let syncInProgress = false;
let syncRequestedAgain = false;

export function startAutomaticVocabularySync(onCloudChange: () => void): () => void {
  const unsubscribe = watchCloudUser((user) => {
    currentUser = user;
    if (user) queueVocabularySync(onCloudChange);
  });
  const pollTimer = window.setInterval(() => {
    if (document.visibilityState === 'visible') queueVocabularySync(onCloudChange);
  }, 5 * 60 * 1000);
  const onVisibility = () => {
    if (document.visibilityState === 'visible') queueVocabularySync(onCloudChange);
  };
  document.addEventListener('visibilitychange', onVisibility);
  return () => {
    currentUser = null;
    unsubscribe();
    window.clearInterval(pollTimer);
    document.removeEventListener('visibilitychange', onVisibility);
    if (automaticSyncTimer !== null) window.clearTimeout(automaticSyncTimer);
  };
}

export function queueVocabularySync(onCloudChange?: () => void): void {
  if (!currentUser || !isCloudSyncConfigured()) return;
  if (automaticSyncTimer !== null) window.clearTimeout(automaticSyncTimer);
  automaticSyncTimer = window.setTimeout(async () => {
    if (syncInProgress) {
      syncRequestedAgain = true;
      return;
    }
    syncInProgress = true;
    try {
      const result = await syncVocabularyNow(currentUser!);
      const logResult = await syncTrainingLogsNow(currentUser!);
      if (result.added + result.updated + logResult.added + logResult.updated > 0) onCloudChange?.();
    } catch (error) {
      console.warn('Naon cloud sync failed:', error);
    } finally {
      syncInProgress = false;
      if (syncRequestedAgain) {
        syncRequestedAgain = false;
        queueVocabularySync(onCloudChange);
      }
    }
  }, 700);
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

export function queueCloudVocabularyDelete(normalizedTerm: string): void {
  const next = getPendingDeletes().filter((row) => row.normalizedTerm !== normalizedTerm);
  next.push({ normalizedTerm, deletedAt: Date.now() });
  localStorage.setItem(tombstoneKey, JSON.stringify(next));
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
    inflections: word.inflections,
    createdAt: word.createdAt,
    updatedAt: word.updatedAt,
  };
}

function mergeCloudVocabulary(remote: CloudVocabulary, local?: Vocabulary): Vocabulary {
  if (!local) {
    return {
      ...remote,
      status: 'new',
      sourceBooks: [],
      appearanceCount: 1,
    };
  }
  const localSenseById = new Map((local.senses || []).map((sense) => [sense.id, sense]));
  return {
    ...local,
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
export async function syncVocabularyNow(user: User): Promise<{ added: number; updated: number }> {
  const { firestore } = services();
  const words = collection(firestore, 'users', user.uid, 'vocabulary');
  const pendingDeletes = getPendingDeletes();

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
    if (!local) {
      await dbService.saveVocabulary(mergeCloudVocabulary(remote));
      added++;
    } else {
      const remoteUpdatedAt = remote.updatedAt || 0;
      // Equal timestamps still exchange example sentences, so words synced
      // before sentence support get their 例文 filled in on both devices.
      if (
        remoteUpdatedAt > local.updatedAt
        || (remoteUpdatedAt === local.updatedAt && localMissingSentences(remote, local))
      ) {
        await dbService.saveVocabulary(mergeCloudVocabulary(remote, local));
        updated++;
      } else if (local.updatedAt > remoteUpdatedAt || cloudMissingSentences(remote, local)) {
        await setDoc(ref, toCloudVocabulary(local));
        updated++;
      }
    }
  }

  for (const local of localWords) {
    if (localByTerm.has(local.normalizedTerm) && !cloudByTerm.has(local.normalizedTerm)) {
      await setDoc(doc(words, pathKey(local.normalizedTerm)), toCloudVocabulary(local));
      added++;
    }
  }

  if (pendingDeletes.length) localStorage.removeItem(tombstoneKey);
  return { added, updated };
}

interface CloudTrainingLog {
  id: string;
  vocabularyId: string;
  result: TrainingLog['result'];
  reviewedAt: number;
  mode?: TrainingLog['mode'];
  format?: TrainingLog['format'];
  pickedVocabularyId?: string;
}

function toCloudTrainingLog(log: TrainingLog): CloudTrainingLog {
  return {
    id: log.id,
    vocabularyId: log.vocabularyId,
    result: log.result,
    reviewedAt: log.reviewedAt,
    mode: log.mode,
    format: log.format,
    pickedVocabularyId: log.pickedVocabularyId,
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
  };
}

/**
 * Merge this device's TEST answer history with the cloud copy. Test logs are
 * what grades (A-E) are derived from, so syncing them keeps ranks identical on
 * every signed-in device. Logs are merged by id and never removed.
 */
export async function syncTrainingLogsNow(user: User): Promise<{ added: number; updated: number }> {
  const { firestore } = services();
  const logsCol = collection(firestore, 'users', user.uid, 'trainingLogs');
  const snapshot = await getDocs(logsCol);
  const cloudById = new Map<string, CloudTrainingLog>();
  for (const row of snapshot.docs) {
    const parsed = parseCloudTrainingLog(row.data());
    if (parsed) cloudById.set(parsed.id, parsed);
  }
  const localLogs = (await dbService.getAllTrainingLogs()).filter((log) => log.mode === 'test');
  const localIds = new Set(localLogs.map((log) => log.id));
  let added = 0;
  let updated = 0;

  for (const remote of cloudById.values()) {
    if (localIds.has(remote.id)) continue;
    await dbService.saveTrainingLog({
      id: remote.id,
      vocabularyId: remote.vocabularyId,
      result: remote.result,
      reviewedAt: remote.reviewedAt,
      mode: 'test',
      ...(remote.format ? { format: remote.format } : {}),
      ...(remote.pickedVocabularyId ? { pickedVocabularyId: remote.pickedVocabularyId } : {}),
    });
    added++;
  }

  for (const log of localLogs) {
    if (cloudById.has(log.id)) continue;
    await setDoc(doc(logsCol, encodeURIComponent(log.id)), toCloudTrainingLog(log));
    added++;
  }
  return { added, updated };
}
