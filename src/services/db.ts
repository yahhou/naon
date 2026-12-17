import { Book, Sentence, Vocabulary, Appearance, ReadingSettings, VocabularySense, TrainingState, TrainingLog } from '../types';
import { getSenses } from '../utils/vocabDisplay';
import { QUICK_BOOK_ID, areQuickRowsCanonical, normalizeQuickRows } from './quickBook';

const DB_NAME = 'LuminaReaderDB';
const DB_VERSION = 10;

/** Fields left behind by features that are no longer part of the app. */
const OBSOLETE_VOCAB_FIELDS = ['personalNote', 'meaningHighlights', 'color', 'fontColor'];
const OBSOLETE_SENSE_FIELDS = ['meaningHighlights', 'note'];

function stripFields(record: Record<string, unknown>, fields: string[]): boolean {
  let changed = false;
  for (const field of fields) {
    if (field in record) {
      delete record[field];
      changed = true;
    }
  }
  return changed;
}

/** One-time cleanup of data written by removed features (DB v10). */
function removeUnusedData(tx: IDBTransaction): void {
  const vocabRequest = tx.objectStore('vocabulary').openCursor();
  vocabRequest.onsuccess = () => {
    const cursor = vocabRequest.result;
    if (!cursor) return;
    const record = { ...(cursor.value as Record<string, unknown>) };
    let changed = stripFields(record, OBSOLETE_VOCAB_FIELDS);
    if (Array.isArray(record.senses)) {
      record.senses = record.senses.map((sense) => {
        if (!sense || typeof sense !== 'object') return sense;
        const copy = { ...(sense as Record<string, unknown>) };
        if (stripFields(copy, OBSOLETE_SENSE_FIELDS)) changed = true;
        return copy;
      });
    }
    if (changed) cursor.update(record);
    cursor.continue();
  };

  for (const storeName of ['trainingStates', 'trainingLogs']) {
    if (!tx.objectStoreNames.contains(storeName)) continue;
    const request = tx.objectStore(storeName).openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      const record = { ...(cursor.value as Record<string, unknown>) };
      if (stripFields(record, ['xpEarned'])) cursor.update(record);
      cursor.continue();
    };
  }
}

/**
 * Legacy records stored only `meaning` + `sourceSentence`. View-level
 * migration: derive the `senses` array (one sense per stored meaning) so the
 * app can treat every record uniformly. The migrated array is persisted the
 * next time the record is saved.
 */
function migrateVocabularySenses(list: Vocabulary[]): Vocabulary[] {
  return list.map((vocab) => {
    if (vocab.senses && vocab.senses.length > 0) return vocab;
    const migrated = getSenses(vocab);
    if (migrated.length === 0) return vocab;
    return { ...vocab, senses: migrated as VocabularySense[] };
  });
}

/** How many pre-import backups to keep in the `backups` store. */
const MAX_IMPORT_BACKUPS = 5;

/** `mediaFiles` key of a book's listening track. Kept apart from the
 *  media-learning file (`book.id`) so attach audio never overwrites it. */
const bookAudioKey = (bookId: string): string => `audio_${bookId}`;
const LEGACY_SAMPLE_BOOK_IDS = [
  'book_shining_sample',
  'book_hobbit_sample',
  'book_timemachine_sample',
];
const LEGACY_SAMPLE_VOCAB_IDS = [
  'vocab_haggard',
  'vocab_keep_going',
  'vocab_take_it_for_granted',
  'vocab_somberly',
  'vocab_elevator',
];

export const DEFAULT_SETTINGS: ReadingSettings = {
  theme: 'sepia',
  readingMode: 'focus',
  fontFamily: 'serif',
  fontSize: 24,
  lineHeight: 1.8,
  letterSpacing: 0,
  popupTrigger: 'hover',
  bridgeLineStyle: 'subtle',
  enableTTS: true,
  ttsSpeed: 1.0,
  keyboardShortcutsEnabled: true,
  autoSaveProgress: true,
  audioSeekStep: 1,
};

interface ImportBackupRecord {
  id: string;
  createdAt: number;
  kind: string;
  /** Full backup JSON (same shape as exportFullBackup()). */
  payload: string;
  vocabCount: number;
  appearanceCount: number;
}

class DatabaseService {
  private dbPromise: Promise<IDBDatabase> | null = null;

  private getDB(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;

    this.dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = (event) => {
        const db = (event.target as IDBOpenDBRequest).result;

        // Books store
        if (!db.objectStoreNames.contains('books')) {
          const bookStore = db.createObjectStore('books', { keyPath: 'id' });
          bookStore.createIndex('lastReadAt', 'lastReadAt', { unique: false });
        }

        // Sentences store
        if (!db.objectStoreNames.contains('sentences')) {
          const sentenceStore = db.createObjectStore('sentences', { keyPath: 'id' });
          sentenceStore.createIndex('bookId', 'bookId', { unique: false });
          sentenceStore.createIndex('bookId_index', ['bookId', 'index'], { unique: true });
        }

        // Vocabulary store (universal user dictionary)
        if (!db.objectStoreNames.contains('vocabulary')) {
          const vocabStore = db.createObjectStore('vocabulary', { keyPath: 'id' });
          vocabStore.createIndex('normalizedTerm', 'normalizedTerm', { unique: true });
          vocabStore.createIndex('status', 'status', { unique: false });
          vocabStore.createIndex('appearanceCount', 'appearanceCount', { unique: false });
          vocabStore.createIndex('updatedAt', 'updatedAt', { unique: false });
        }

        // Appearances store (citations: Vocab -> Book -> Sentence)
        if (!db.objectStoreNames.contains('appearances')) {
          const appStore = db.createObjectStore('appearances', { keyPath: 'id' });
          appStore.createIndex('vocabularyId', 'vocabularyId', { unique: false });
          appStore.createIndex('bookId', 'bookId', { unique: false });
        }

        // Settings store
        if (!db.objectStoreNames.contains('settings')) {
          db.createObjectStore('settings', { keyPath: 'id' });
        }

        // Import backups (full snapshots taken before an email/file import)
        if (!db.objectStoreNames.contains('backups')) {
          const backupStore = db.createObjectStore('backups', { keyPath: 'id' });
          backupStore.createIndex('createdAt', 'createdAt', { unique: false });
        }

        // Media learning (v4): the video/audio FILE is stored as a Blob so the
        // media plays without re-selecting the file every session.
        if (!db.objectStoreNames.contains('mediaFiles')) {
          db.createObjectStore('mediaFiles', { keyPath: 'id' });
        }

        // Dictation blanks (v5): words the user has tapped to reveal in the
        // media player. Revealed is PERMANENT — the list only ever grows
        // (one record per book).
        if (!db.objectStoreNames.contains('revealedTokens')) {
          db.createObjectStore('revealedTokens', { keyPath: 'id' });
        }

        // Notes (v6): image / audio / video attachments attached to a note.
        // Only the metadata travels on the Book record; the Blob itself is
        // stored here, keyed by the NoteAttachment id.
        if (!db.objectStoreNames.contains('attachments')) {
          const attachStore = db.createObjectStore('attachments', { keyPath: 'id' });
          attachStore.createIndex('bookId', 'bookId', { unique: false });
        }

        // Training (v7): per-vocabulary review state + the append-only answer
        // history. Keyed by vocabulary id — Vocabulary records themselves are
        // never modified by training.
        if (!db.objectStoreNames.contains('trainingStates')) {
          const trainStore = db.createObjectStore('trainingStates', { keyPath: 'id' });
          trainStore.createIndex('vocabularyId', 'vocabularyId', { unique: false });
          trainStore.createIndex('nextReviewAt', 'nextReviewAt', { unique: false });
        }
        if (!db.objectStoreNames.contains('trainingLogs')) {
          const logStore = db.createObjectStore('trainingLogs', { keyPath: 'id' });
          logStore.createIndex('vocabularyId', 'vocabularyId', { unique: false });
          logStore.createIndex('reviewedAt', 'reviewedAt', { unique: false });
        }

        // v10: drop fields from removed features (XP, free-form notes and
        // text-colour highlights). Only existing databases need this.
        if (event.oldVersion > 0 && request.transaction) {
          removeUnusedData(request.transaction);
        }
      };

      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });

    return this.dbPromise;
  }

  // ===================== BOOKS =====================

  async getAllBooks(): Promise<Book[]> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('books', 'readonly');
      const store = tx.objectStore('books');
      const req = store.getAll();
      req.onsuccess = () => {
        const books = (req.result || []) as Book[];
        // Sort by lastReadAt descending
        books.sort((a, b) => (b.lastReadAt || 0) - (a.lastReadAt || 0));
        resolve(books);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async getBook(id: string): Promise<Book | null> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('books', 'readonly');
      const store = tx.objectStore('books');
      const req = store.get(id);
      req.onsuccess = () => resolve((req.result as Book) || null);
      req.onerror = () => reject(req.error);
    });
  }

  async saveBook(book: Book, sentences: Sentence[]): Promise<void> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['books', 'sentences'], 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);

      const bookStore = tx.objectStore('books');
      bookStore.put(book);

      const sentenceStore = tx.objectStore('sentences');
      // Store sentences in chunks
      for (const sentence of sentences) {
        sentenceStore.put(sentence);
      }
    });
  }

  // ===================== NOTES (editable text + attachments) =====================

  /** Replaces a note's book record AND re-splits its sentences: every old
   *  sentence row for the book is deleted first so text edits never leave
   *  stale lines behind. Word/appearance citations survive (they keep a
   *  sentence-text snapshot), only their indices may shift.
   *
   *  The deletion runs in its OWN transaction: a cursor iterating the
   *  `bookId` index must never share a transaction with the re-inserts —
   *  the new sentences carry the same `bookId`, so the cursor would walk
   *  straight into them and delete the fresh rows (this is what made an
   *  edited note lose all its text). */
  async saveNote(book: Book, sentences: Sentence[]): Promise<void> {
    const db = await this.getDB();

    // Phase 1 — clear out the old sentence rows (cursor-only transaction).
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('sentences', 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      const store = tx.objectStore('sentences');
      const delReq = store.index('bookId').openKeyCursor(IDBKeyRange.only(book.id));
      delReq.onsuccess = () => {
        const cursor = delReq.result;
        if (cursor) {
          store.delete(cursor.primaryKey);
          cursor.continue();
        }
      };
    });

    // Phase 2 — write the updated book record + the fresh sentences.
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['books', 'sentences'], 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.objectStore('books').put(book);
      const sentenceStore = tx.objectStore('sentences');
      for (const s of sentences) {
        sentenceStore.put(s);
      }
    });
  }

  /** Stores the Blob of one note attachment (metadata lives on the Book). */
  async saveNoteAttachment(
    noteId: string,
    attachmentId: string,
    blob: Blob,
    name: string,
    mimeType: string,
  ): Promise<void> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('attachments', 'readwrite');
      tx.objectStore('attachments').put({
        id: attachmentId,
        bookId: noteId,
        blob,
        name,
        mimeType,
        createdAt: Date.now(),
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  /** Metadata-free blob lookup used by the Reader to render a note's media. */
  async getNoteAttachmentBlob(
    attachmentId: string,
  ): Promise<{ blob: Blob; mimeType: string } | null> {
    const db = await this.getDB();
    return new Promise((resolve) => {
      const tx = db.transaction('attachments', 'readonly');
      const req = tx.objectStore('attachments').get(attachmentId);
      req.onsuccess = () => {
        const rec = req.result as { blob: Blob; mimeType: string } | undefined;
        resolve(rec ? { blob: rec.blob, mimeType: rec.mimeType } : null);
      };
      req.onerror = () => resolve(null);
    });
  }

  /** Deletes the attachment Blob of the given ids (called when an edit
   *  removes attachments from a note). Never throws. */
  async deleteNoteAttachments(attachmentIds: string[]): Promise<void> {
    const db = await this.getDB();
    return new Promise((resolve) => {
      const tx = db.transaction('attachments', 'readwrite');
      const store = tx.objectStore('attachments');
      for (const id of attachmentIds) store.delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  }

  /** Save the exact playback position (seconds) for a media item so the
   *  next session resumes from that moment instead of the start. */
  async updateMediaPosition(bookId: string, mediaPosition: number): Promise<void> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('books', 'readwrite');
      const store = tx.objectStore('books');
      const req = store.get(bookId);

      req.onsuccess = () => {
        const book = req.result as Book;
        if (book) {
          book.mediaPosition = mediaPosition;
          book.lastReadAt = Date.now();
          store.put(book);
        }
        resolve();
      };
      req.onerror = () => reject(req.error);
    });
  }

  // ===================== BOOK AUDIO (listening track) =====================

  /** Attaches (or replaces) the audio file a book plays in the Reader. The
   *  Blob is stored locally; only the file name travels on the Book. */
  async saveBookAudio(
    bookId: string,
    file: Blob,
    name: string,
    mimeType: string,
  ): Promise<void> {
    await this.saveMediaFile(bookAudioKey(bookId), file, name, mimeType);
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('books', 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      const store = tx.objectStore('books');
      const req = store.get(bookId);
      req.onsuccess = () => {
        const book = req.result as Book | undefined;
        if (!book) return;
        // A new file means the old marks no longer fit it.
        store.put({ ...book, audioFileName: name, audioMimeType: mimeType, audioMarks: [] });
      };
      req.onerror = () => reject(req.error);
    });
  }

  /** The stored audio file of a book (null when the book has none). */
  async getBookAudio(
    bookId: string,
  ): Promise<{ blob: Blob; name: string; mimeType: string } | null> {
    return this.getMediaFile(bookAudioKey(bookId));
  }

  /** Stores the "did not catch" marks of a book's audio file. */
  async saveBookAudioMarks(bookId: string, marks: number[]): Promise<void> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('books', 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      const store = tx.objectStore('books');
      const req = store.get(bookId);
      req.onsuccess = () => {
        const book = req.result as Book | undefined;
        if (!book) return;
        store.put({ ...book, audioMarks: marks });
      };
      req.onerror = () => reject(req.error);
    });
  }

  /** Removes the book's audio file and clears its metadata. */
  async removeBookAudio(bookId: string): Promise<void> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['books', 'mediaFiles'], 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      const store = tx.objectStore('books');
      const req = store.get(bookId);
      req.onsuccess = () => {
        const book = req.result as Book | undefined;
        if (!book) return;
        const next = { ...book };
        delete next.audioFileName;
        delete next.audioMimeType;
        delete next.audioMarks;
        store.put(next);
      };
      req.onerror = () => reject(req.error);
      tx.objectStore('mediaFiles').delete(bookAudioKey(bookId));
    });
  }

  async updateBookProgress(bookId: string, currentSentenceIndex: number): Promise<void> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('books', 'readwrite');
      const store = tx.objectStore('books');
      const req = store.get(bookId);

      req.onsuccess = () => {
        const book = req.result as Book;
        if (book) {
          book.currentSentenceIndex = currentSentenceIndex;
          book.readSentenceCount = Math.max(book.readSentenceCount, currentSentenceIndex + 1);
          book.lastReadAt = Date.now();
          store.put(book);
        }
        resolve();
      };
      req.onerror = () => reject(req.error);
    });
  }

  /** Remove the book's own rows. Appearances are kept by default so word
   *  cards survive the book (the full-purge path deletes them too). */
  private async deleteBookRows(bookId: string, withAppearances: boolean): Promise<void> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const stores = ['books', 'sentences', 'mediaFiles', 'revealedTokens', 'attachments'];
      if (withAppearances) stores.push('appearances');
      const tx = db.transaction(stores, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);

      // Delete the stored media file Blob (if any) for this media item,
      // and the book's listening track.
      tx.objectStore('mediaFiles').delete(bookId);
      tx.objectStore('mediaFiles').delete(bookAudioKey(bookId));
      // Delete the revealed-word list for this media item.
      tx.objectStore('revealedTokens').delete(bookId);
      tx.objectStore('books').delete(bookId);

      const deleteByBookIndex = (storeName: string): void => {
        const store = tx.objectStore(storeName);
        const req = store.index('bookId').openKeyCursor(IDBKeyRange.only(bookId));
        req.onsuccess = () => {
          const cursor = req.result;
          if (cursor) {
            store.delete(cursor.primaryKey);
            cursor.continue();
          }
        };
      };

      // Note attachments and sentences belong to this book.
      deleteByBookIndex('attachments');
      deleteByBookIndex('sentences');
      // Citations are normally kept (vocabulary history), but a full purge
      // removes this book's appearances as well.
      if (withAppearances) deleteByBookIndex('appearances');
    });
  }

  /** Delete the library item / file / text. Vocabulary history survives. */
  async deleteBook(bookId: string): Promise<void> {
    return this.deleteBookRows(bookId, false);
  }

  /** Delete a book AND everything derived from it: the item, its sentences,
   *  media/attachments, its citations, and vocabulary entries whose only
   *  source was this book. Words also found in another book stay, minus this
   *  book's source reference. Returns the number of vocabulary entries removed. */
  async deleteBookData(bookId: string): Promise<number> {
    const vocabulary = await this.getAllVocabulary();
    // Words can be linked either by the denormalized source list or by an
    // older citation row, so collect both before the rows are deleted.
    const cited = await this.getAppearancesByBook(bookId);
    const citedIds = new Set(cited.map((appearance) => appearance.vocabularyId));
    const affected = vocabulary.filter((vocab) =>
      citedIds.has(vocab.id)
      || (vocab.sourceBooks || []).some((source) => source.bookId === bookId),
    );
    await this.deleteBookRows(bookId, true);
    let deleted = 0;
    for (const vocab of affected) {
      const sources = vocab.sourceBooks || [];
      const hadSource = sources.some((source) => source.bookId === bookId);
      const remainingSources = sources.filter((source) => source.bookId !== bookId);
      // この本を登録元にしていた単語は、別 bookId の引用 (再インポートや
      // 別経路で記録された appearance) が残っていても単語ごと削除する。
      // 出典が他にもある単語だけ、その出典を残して単語を維持する。
      if (hadSource && remainingSources.length === 0) {
        await this.deleteVocabulary(vocab.id);
        deleted += 1;
        continue;
      }
      if (hadSource) {
        await this.saveVocabulary({ ...vocab, sourceBooks: remainingSources, updatedAt: Date.now() });
      }
    }
    return deleted;
  }

  /** Delete citation rows by primary key (used by the orphan cleanup). */
  private async deleteAppearancesByIds(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('appearances', 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      const store = tx.objectStore('appearances');
      for (const id of ids) store.delete(id);
    });
  }

  /** Garbage-collect data left behind by books deleted with the old
   *  history-preserving behavior. A vocabulary entry is removed only when
   *  every source/citation it has points at a book that no longer exists;
   *  manual (custom_source) and Quick registrations are always preserved.
   *  Returns the number of vocabulary entries removed. */
  async cleanupDeletedBookData(): Promise<number> {
    const [books, vocabulary, appearances] = await Promise.all([
      this.getAllBooks(),
      this.getAllVocabulary(),
      this.getAllAppearances(),
    ]);
    const liveBooks = new Set(books.map((book) => book.id));
    const keepSource = (bookId: string): boolean =>
      liveBooks.has(bookId) || bookId === 'custom_source' || bookId === QUICK_BOOK_ID;

    const missingAppearances = appearances.filter((appearance) => !keepSource(appearance.bookId));
    const hasMissingSource = vocabulary.some((vocab) =>
      (vocab.sourceBooks || []).some((source) => !keepSource(source.bookId)),
    );
    if (missingAppearances.length === 0 && !hasMissingSource) return 0;

    const survivingCited = new Set(
      appearances
        .filter((appearance) => keepSource(appearance.bookId))
        .map((appearance) => appearance.vocabularyId),
    );
    const missingCited = new Set(missingAppearances.map((appearance) => appearance.vocabularyId));
    await this.deleteAppearancesByIds(missingAppearances.map((appearance) => appearance.id));

    let deleted = 0;
    for (const vocab of vocabulary) {
      const sources = vocab.sourceBooks || [];
      const hadMissingSource = sources.some((source) => !keepSource(source.bookId));
      if (!hadMissingSource && !missingCited.has(vocab.id)) continue;
      const remainingSources = sources.filter((source) => keepSource(source.bookId));
      if (remainingSources.length === 0 && !survivingCited.has(vocab.id)) {
        await this.deleteVocabulary(vocab.id);
        deleted += 1;
        continue;
      }
      if (remainingSources.length !== sources.length) {
        await this.saveVocabulary({ ...vocab, sourceBooks: remainingSources, updatedAt: Date.now() });
      }
    }
    return deleted;
  }

  /**
   * Repairs the quick-registration book after an older import appended rows
   * without advancing the book's counters or the rows' paragraph indexes.
   *
   * The reader orders by `index`; the quick editor groups by `paragraphIndex`.
   * If the two disagree the same list looks scrambled in one of them. This
   * rewrites only positional metadata (id/index/paragraphIndex/totalSentences)
   * and keeps every stored row and text — including exact duplicate texts that
   * an older merge created. It is idempotent and does nothing when the book is
   * already consistent.
   */
  async repairQuickBook(): Promise<boolean> {
    const db = await this.getDB();
    return new Promise<boolean>((resolve) => {
      let repaired = false;
      let settled = false;
      const finish = (value: boolean) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };

      const tx = db.transaction(['books', 'sentences'], 'readwrite');
      tx.oncomplete = () => finish(repaired);
      tx.onerror = () => finish(false);
      tx.onabort = () => finish(false);

      const bookStore = tx.objectStore('books');
      const sentenceStore = tx.objectStore('sentences');
      const bookReq = bookStore.get(QUICK_BOOK_ID);
      const rowsReq = sentenceStore.index('bookId').getAll(IDBKeyRange.only(QUICK_BOOK_ID));
      let book: Book | null = null;
      let rows: Sentence[] = [];
      let pending = 2;

      const repairIfReady = () => {
        if (--pending > 0) return;
        if (!book) return;

        rows.sort((a, b) => a.index - b.index);
        if (rows.length === 0) {
          if ((book.totalSentences || 0) === 0) return;
          bookStore.put({
            ...book,
            totalSentences: 0,
            currentSentenceIndex: 0,
            readSentenceCount: 0,
          });
          repaired = true;
          return;
        }

        const totalMatches = (book.totalSentences || 0) === rows.length;
        if (totalMatches && areQuickRowsCanonical(rows)) return;

        const rebuilt = normalizeQuickRows(rows);
        for (const row of rows) sentenceStore.delete(row.id);
        bookStore.put({
          ...book,
          totalSentences: rebuilt.length,
          currentSentenceIndex: Math.max(
            0,
            Math.min(book.currentSentenceIndex || 0, rebuilt.length - 1),
          ),
          readSentenceCount: Math.max(
            0,
            Math.min(book.readSentenceCount || 0, rebuilt.length),
          ),
        });
        for (const row of rebuilt) sentenceStore.put(row);
        repaired = true;
      };

      bookReq.onsuccess = () => {
        book = (bookReq.result as Book) || null;
        repairIfReady();
      };
      rowsReq.onsuccess = () => {
        rows = (rowsReq.result || []) as Sentence[];
        repairIfReady();
      };
      bookReq.onerror = () => finish(false);
      rowsReq.onerror = () => finish(false);
    });
  }

  // Remove only the demo content that older app versions created automatically.
  // User-imported books and user-created vocabulary are never included here.
  async removeLegacySampleData(): Promise<void> {
    const books = await this.getAllBooks();
    for (const book of books) {
      if (LEGACY_SAMPLE_BOOK_IDS.includes(book.id)) {
        await this.deleteBook(book.id);
      }
    }

    const vocabulary = await this.getAllVocabulary();
    for (const vocab of vocabulary) {
      if (LEGACY_SAMPLE_VOCAB_IDS.includes(vocab.id)) {
        await this.deleteVocabulary(vocab.id);
      }
    }
  }

  // ===================== SENTENCES =====================

  async getSentencesByBook(bookId: string): Promise<Sentence[]> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('sentences', 'readonly');
      const store = tx.objectStore('sentences');
      const index = store.index('bookId');
      const req = index.getAll(IDBKeyRange.only(bookId));

      req.onsuccess = () => {
        const list = (req.result || []) as Sentence[];
        list.sort((a, b) => a.index - b.index);
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async getAllSentences(): Promise<Sentence[]> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('sentences', 'readonly');
      const req = tx.objectStore('sentences').getAll();

      req.onsuccess = () => resolve((req.result || []) as Sentence[]);
      req.onerror = () => reject(req.error);
    });
  }

  // ===================== MEDIA FILES (video/audio Blobs) =====================

  /** Stores the actual media file so it auto-loads on every play session. */
  async saveMediaFile(id: string, file: Blob, name: string, mimeType: string): Promise<void> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('mediaFiles', 'readwrite');
      tx.objectStore('mediaFiles').put({ id, blob: file, name, mimeType, createdAt: Date.now() });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  /** Existing attachment keys, so a transfer import never overwrites the
   *  blob of a locally-existing note attachment with the same id. */
  async getAllAttachmentIds(): Promise<string[]> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('attachments', 'readonly');
      const req = tx.objectStore('attachments').getAllKeys();
      req.onsuccess = () => resolve((req.result || []) as string[]);
      req.onerror = () => reject(req.error);
    });
  }

  /** Existing media-file keys, used by the transfer planner so a book that
   *  already has a stored file never gets its blob overwritten. */
  async getAllMediaFileIds(): Promise<string[]> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('mediaFiles', 'readonly');
      const req = tx.objectStore('mediaFiles').getAllKeys();
      req.onsuccess = () => resolve((req.result || []) as string[]);
      req.onerror = () => reject(req.error);
    });
  }

  async getMediaFile(
    id: string,
  ): Promise<{ blob: Blob; name: string; mimeType: string } | null> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('mediaFiles', 'readonly');
      const req = tx.objectStore('mediaFiles').get(id);
      req.onsuccess = () => {
        const rec = req.result as { blob: Blob; name: string; mimeType: string } | undefined;
        resolve(rec ? { blob: rec.blob, name: rec.name, mimeType: rec.mimeType } : null);
      };
      req.onerror = () => reject(req.error);
    });
  }

  // ===================== REVEALED TOKENS (dictation blanks) =====================

  /** All dictation-revealed-key rows (full-backup export). */
  async getAllRevealedTokens(): Promise<Array<{ id: string; keys: string[] }>> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('revealedTokens', 'readonly');
      const req = tx.objectStore('revealedTokens').getAll();
      req.onsuccess = () =>
        resolve((req.result || []).map((r: any) => ({ id: String(r.id), keys: (r.keys || []) as string[] })));
      req.onerror = () => reject(req.error);
    });
  }

  /** Existing revealed-key row ids, so a backup restore never overwrites them. */
  async getAllRevealedTokenIds(): Promise<string[]> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('revealedTokens', 'readonly');
      const req = tx.objectStore('revealedTokens').getAllKeys();
      req.onsuccess = () => resolve((req.result || []) as string[]);
      req.onerror = () => reject(req.error);
    });
  }

  /** Token keys already revealed by the user for this book (permanent). */
  async getRevealedTokens(bookId: string): Promise<string[]> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('revealedTokens', 'readonly');
      const req = tx.objectStore('revealedTokens').get(bookId);
      req.onsuccess = () => {
        const rec = req.result as { keys: string[] } | undefined;
        resolve(Array.isArray(rec?.keys) ? rec.keys : []);
      };
      req.onerror = () => reject(req.error);
    });
  }

  /** Stores the book's full revealed-key list (only ever grows). */
  async saveRevealedTokens(bookId: string, keys: string[]): Promise<void> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('revealedTokens', 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.objectStore('revealedTokens').put({ id: bookId, keys });
    });
  }

  async deleteMediaFile(id: string): Promise<void> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('mediaFiles', 'readwrite');
      tx.objectStore('mediaFiles').delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async getSentenceAt(bookId: string, sentenceIndex: number): Promise<Sentence | null> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('sentences', 'readonly');
      const store = tx.objectStore('sentences');
      const index = store.index('bookId_index');
      const req = index.get([bookId, sentenceIndex]);

      req.onsuccess = () => resolve((req.result as Sentence) || null);
      req.onerror = () => reject(req.error);
    });
  }

  // ===================== VOCABULARY (Universal Database) =====================

  async getAllVocabulary(): Promise<Vocabulary[]> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('vocabulary', 'readonly');
      const store = tx.objectStore('vocabulary');
      const req = store.getAll();

      req.onsuccess = () => {
        const list = (req.result || []) as Vocabulary[];
        list.sort((a, b) => b.updatedAt - a.updatedAt);
        resolve(migrateVocabularySenses(list));
      };
      req.onerror = () => reject(req.error);
    });
  }

  async getVocabularyByNormalizedTerm(normalizedTerm: string): Promise<Vocabulary | null> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('vocabulary', 'readonly');
      const store = tx.objectStore('vocabulary');
      const index = store.index('normalizedTerm');
      const req = index.get(normalizedTerm);

      req.onsuccess = () =>
        resolve(req.result ? migrateVocabularySenses([req.result as Vocabulary])[0] : null);
      req.onerror = () => reject(req.error);
    });
  }

  async getVocabularyById(id: string): Promise<Vocabulary | null> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const request = db.transaction('vocabulary', 'readonly').objectStore('vocabulary').get(id);
      request.onsuccess = () => resolve(request.result ? migrateVocabularySenses([request.result as Vocabulary])[0] : null);
      request.onerror = () => reject(request.error);
    });
  }

  async saveVocabulary(vocab: Vocabulary): Promise<void> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('vocabulary', 'readwrite');
      const store = tx.objectStore('vocabulary');
      const req = store.put(vocab);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  async deleteVocabulary(id: string): Promise<void> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
    const tx = db.transaction(['vocabulary', 'appearances', 'trainingStates', 'trainingLogs'], 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);

    tx.objectStore('vocabulary').delete(id);

    // Training data of the deleted word is orphaned record-keeping — the
    // aggregate state and its history are removed in the same transaction.
    tx.objectStore('trainingStates').delete(id);
    const logStore = tx.objectStore('trainingLogs');
    const logReq = logStore.index('vocabularyId').openKeyCursor(IDBKeyRange.only(id));
    logReq.onsuccess = () => {
      const cursor = logReq.result;
      if (cursor) {
        logStore.delete(cursor.primaryKey);
        cursor.continue();
      }
    };

    const appStore = tx.objectStore('appearances');
    const index = appStore.index('vocabularyId');
    const req = index.openKeyCursor(IDBKeyRange.only(id));
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) {
        appStore.delete(cursor.primaryKey);
        cursor.continue();
      }
    };
  });
  }

  // ===================== APPEARANCES =====================

  async recordAppearance(app: Appearance): Promise<void> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('appearances', 'readwrite');
      const store = tx.objectStore('appearances');
      const req = store.put(app);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  async getAppearancesByBook(bookId: string): Promise<Appearance[]> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('appearances', 'readonly');
      const store = tx.objectStore('appearances');
      const index = store.index('bookId');
      const req = index.getAll(IDBKeyRange.only(bookId));

      req.onsuccess = () => resolve((req.result || []) as Appearance[]);
      req.onerror = () => reject(req.error);
    });
  }

  async getAppearancesByVocabulary(vocabularyId: string): Promise<Appearance[]> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('appearances', 'readonly');
      const store = tx.objectStore('appearances');
      const index = store.index('vocabularyId');
      const req = index.getAll(IDBKeyRange.only(vocabularyId));

      req.onsuccess = () => {
        const list = (req.result || []) as Appearance[];
        list.sort((a, b) => b.timestamp - a.timestamp);
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async getAllAppearances(): Promise<Appearance[]> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('appearances', 'readonly');
      const store = tx.objectStore('appearances');
      const req = store.getAll();

      req.onsuccess = () => {
        const list = (req.result || []) as Appearance[];
        list.sort((a, b) => b.timestamp - a.timestamp);
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  }

  // ===================== TRAINING (review state + history) =====================

  /** All training states (scheduler + Status aggregation + backup). */
  async getAllTrainingStates(): Promise<TrainingState[]> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('trainingStates', 'readonly');
      const req = tx.objectStore('trainingStates').getAll();
      req.onsuccess = () => resolve((req.result || []) as TrainingState[]);
      req.onerror = () => reject(req.error);
    });
  }

  /** Aggregate state for one vocabulary (null when never trained). */
  async getTrainingState(vocabularyId: string): Promise<TrainingState | null> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('trainingStates', 'readonly');
      const req = tx.objectStore('trainingStates').get(vocabularyId);
      req.onsuccess = () => resolve((req.result as TrainingState) || null);
      req.onerror = () => reject(req.error);
    });
  }

  /** Persists one training-state row on its own (no history log). Used by
   *  Master Mode's mistake rule: a Forgotten answer demotes the word back
   *  to the regular pool without polluting the practice history. */
  async saveTrainingState(state: TrainingState): Promise<void> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('trainingStates', 'readwrite');
      tx.objectStore('trainingStates').put(state);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  /** Existing training-state row ids (transfer merge: add only when missing). */
  async getAllTrainingStateIds(): Promise<string[]> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('trainingStates', 'readonly');
      const req = tx.objectStore('trainingStates').getAllKeys();
      req.onsuccess = () => resolve((req.result || []) as string[]);
      req.onerror = () => reject(req.error);
    });
  }

  async getAllTrainingLogIds(): Promise<string[]> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('trainingLogs', 'readonly');
      const req = tx.objectStore('trainingLogs').getAllKeys();
      req.onsuccess = () => resolve((req.result || []) as string[]);
      req.onerror = () => reject(req.error);
    });
  }

  /** Writes the answer atomically: state update + history row in ONE
   *  transaction, so a crash can never leave one without the other. */
  async applyTrainingAnswer(state: TrainingState, log: TrainingLog): Promise<void> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['trainingStates', 'trainingLogs'], 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.objectStore('trainingStates').put(state);
      tx.objectStore('trainingLogs').put(log);
    });
  }

  /** Writes ONLY a history row (Test mode: no state / schedule change). */
  async saveTrainingLog(log: TrainingLog): Promise<void> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('trainingLogs', 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.objectStore('trainingLogs').put(log);
    });
  }

  /** Full answer history (backup / transfer export). */
  async getAllTrainingLogs(): Promise<TrainingLog[]> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('trainingLogs', 'readonly');
      const req = tx.objectStore('trainingLogs').getAll();
      req.onsuccess = () => resolve((req.result || []) as TrainingLog[]);
      req.onerror = () => reject(req.error);
    });
  }

  // ===================== SETTINGS =====================

  async getSettings(): Promise<ReadingSettings> {
    const db = await this.getDB();
    return new Promise((resolve) => {
      const tx = db.transaction('settings', 'readonly');
      const store = tx.objectStore('settings');
      const req = store.get('user_settings');

      req.onsuccess = () => {
        if (req.result && req.result.settings) {
          const merged = { ...DEFAULT_SETTINGS, ...req.result.settings };
          // 'full' reading mode was removed; migrate legacy stored values to 'focus'.
          if (merged.readingMode !== 'focus' && merged.readingMode !== 'context') {
            merged.readingMode = 'focus';
          }
          resolve(merged);
        } else {
          resolve(DEFAULT_SETTINGS);
        }
      };
      req.onerror = () => resolve(DEFAULT_SETTINGS);
    });
  }

  async saveSettings(settings: ReadingSettings): Promise<void> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('settings', 'readwrite');
      const store = tx.objectStore('settings');
      const req = store.put({ id: 'user_settings', settings });
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  // ===================== BACKUP & EXPORT/IMPORT =====================

  async exportFullBackup(): Promise<string> {
    const books = await this.getAllBooks();
    const vocabulary = await this.getAllVocabulary();
    const settings = await this.getSettings();

    // Also get all appearances
    const db = await this.getDB();
    const appearances = await new Promise<Appearance[]>((resolve) => {
      const tx = db.transaction('appearances', 'readonly');
      const req = tx.objectStore('appearances').getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => resolve([]);
    });

    const [trainingStates, trainingLogs] = await Promise.all([
      this.getAllTrainingStates(),
      this.getAllTrainingLogs(),
    ]);

    const backupPayload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      appName: 'Naon',
      settings,
      books,
      vocabulary,
      appearances,
      // Training progress rides along (add-only on import, so an older
      // restore target is unaffected). Omitted when the stores are empty so
      // fresh installs still produce byte-identical classic backups.
      ...(trainingStates.length > 0 ? { trainingStates } : {}),
      ...(trainingLogs.length > 0 ? { trainingLogs } : {}),
    };

    return JSON.stringify(backupPayload, null, 2);
  }

  async countVocabulary(): Promise<number> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('vocabulary', 'readonly');
      const req = tx.objectStore('vocabulary').count();
      req.onsuccess = () => resolve(req.result || 0);
      req.onerror = () => reject(req.error);
    });
  }

  async countAppearances(): Promise<number> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('appearances', 'readonly');
      const req = tx.objectStore('appearances').count();
      req.onsuccess = () => resolve(req.result || 0);
      req.onerror = () => reject(req.error);
    });
  }

  // ===================== IMPORT BACKUPS =====================

  /**
   * Stores a full snapshot of the current DB before an import, pruning old
   * backups so the store stays small. Never throws: a failed backup write
   * must not block the import itself.
   */
  async saveImportBackup(payload: string, kind: string): Promise<ImportBackupRecord> {
    let vocabCount = 0;
    let appearanceCount = 0;
    try {
      [vocabCount, appearanceCount] = await Promise.all([
        this.countVocabulary(),
        this.countAppearances(),
      ]);
    } catch {
      // Counts are informational only.
    }

    const record: ImportBackupRecord = {
      id: `backup_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      createdAt: Date.now(),
      kind,
      payload,
      vocabCount,
      appearanceCount,
    };

    try {
      const db = await this.getDB();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('backups', 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
        tx.objectStore('backups').put(record);
      });

      // Prune the oldest backups beyond the cap.
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('backups', 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
        const store = tx.objectStore('backups');
        const req = store.index('createdAt').getAllKeys();
        req.onsuccess = () => {
          const keys = (req.result || []) as IDBValidKey[];
          if (keys.length <= MAX_IMPORT_BACKUPS) return;
          for (const key of keys.slice(0, keys.length - MAX_IMPORT_BACKUPS)) {
            store.delete(key);
          }
        };
        req.onerror = () => reject(req.error);
      });
    } catch {
      // Backup is best-effort; the import proceeds either way.
    }

    return record;
  }

  async listImportBackups(): Promise<Omit<ImportBackupRecord, 'payload'>[]> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('backups', 'readonly');
      const req = tx.objectStore('backups').getAll();
      req.onsuccess = () => {
        const list = ((req.result || []) as ImportBackupRecord[])
          .map(({ payload, ...meta }) => meta)
          .sort((a, b) => b.createdAt - a.createdAt);
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async getImportBackup(id: string): Promise<ImportBackupRecord | null> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('backups', 'readonly');
      const req = tx.objectStore('backups').get(id);
      req.onsuccess = () => resolve((req.result as ImportBackupRecord) || null);
      req.onerror = () => reject(req.error);
    });
  }

  /**
   * Applies planned vocabulary/appearance records in ONE read-write
   * transaction: either everything is written or nothing is (IndexedDB
   * rollback), so a mid-import failure can never corrupt existing data.
   *
   * Books/sentences arrive from the device-transfer merge: the merge plan only
   * passes books that are missing locally (never overwriting reading
   * progress) and sentences that do not exist locally yet.
   */
  async applyTransferWrites(
    vocabularies: Vocabulary[],
    appearances: Appearance[],
    books: Book[] = [],
    sentences: Sentence[] = [],
    mediaFiles: { id: string; blob: Blob; name?: string; mimeType?: string }[] = [],
    attachments: {
      id: string;
      blob: Blob;
      bookId?: string;
      name?: string;
      mimeType?: string;
    }[] = [],
    revealedTokens: { id: string; keys: string[] }[] = [],
    settings?: ReadingSettings,
    trainingStates: TrainingState[] = [],
    trainingLogs: TrainingLog[] = [],
    quickRebuild?: {
      book: Book;
      sentences: Sentence[];
      deleteIds: string[];
    } | null,
  ): Promise<void> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(
        ['vocabulary', 'appearances', 'books', 'sentences', 'mediaFiles', 'attachments', 'revealedTokens', 'settings', 'trainingStates', 'trainingLogs'],
        'readwrite',
      );
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);

      const vocabStore = tx.objectStore('vocabulary');
      for (const vocab of vocabularies) {
        vocabStore.put(vocab);
      }

      const appStore = tx.objectStore('appearances');
      for (const appearance of appearances) {
        appStore.put(appearance);
      }

      const bookStore = tx.objectStore('books');
      for (const book of books) {
        bookStore.put(book);
      }

      const sentenceStore = tx.objectStore('sentences');
      for (const sentence of sentences) {
        sentenceStore.put(sentence);
      }

      // Quick-registration book: its rows are positions shared by every device
      // (see planTransfer), so an import rewrites the whole list. The old rows
      // are deleted first — a scrambled id/index pair would otherwise collide
      // with the unique (bookId, index) index — then the renumbered rows are
      // put back. Every stored text is present in `sentences`, so nothing is
      // lost.
      if (quickRebuild) {
        for (const id of quickRebuild.deleteIds) sentenceStore.delete(id);
        bookStore.put(quickRebuild.book);
        for (const sentence of quickRebuild.sentences) {
          sentenceStore.put(sentence);
        }
      }

      const mediaStore = tx.objectStore('mediaFiles');
      for (const media of mediaFiles) {
        mediaStore.put({
          id: media.id,
          blob: media.blob,
          name: media.name || '',
          mimeType: media.mimeType || 'application/octet-stream',
          createdAt: Date.now(),
        });
      }

      const attachStore = tx.objectStore('attachments');
      for (const attachment of attachments) {
        attachStore.put({
          id: attachment.id,
          bookId: attachment.bookId || '',
          blob: attachment.blob,
          name: attachment.name || '',
          mimeType: attachment.mimeType || 'application/octet-stream',
          createdAt: Date.now(),
        });
      }

      const revealStore = tx.objectStore('revealedTokens');
      for (const row of revealedTokens) {
        revealStore.put({ id: row.id, keys: row.keys });
      }

      // Training progress: add-only records keyed by their own stable ids.
      const trainStore = tx.objectStore('trainingStates');
      for (const state of trainingStates) {
        trainStore.put(state);
      }
      const trainLogStore = tx.objectStore('trainingLogs');
      for (const log of trainingLogs) {
        trainLogStore.put(log);
      }

      if (settings) {
        // Same record shape/ID the app reads at startup (getSettings).
        tx.objectStore('settings').put({ id: 'user_settings', settings });
      }
    });
  }

  }


export const dbService = new DatabaseService();
