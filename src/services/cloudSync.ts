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
import type { Vocabulary } from '../types';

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
  return () => {
    currentUser = null;
    unsubscribe();
    window.clearInterval(pollTimer);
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
      if (result.added + result.updated > 0) onCloudChange?.();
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
