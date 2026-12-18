// Email-based transfer of saved vocabulary between devices (Mac <-> Android).
//
// Everything here is deliberately free of IndexedDB writes except the final
// commit step, so the parsing / merge planning can be unit-tested in Node and
// so a corrupt file can never touch the local database: the file is fully
// validated and planned first, a full backup is written to the `backups`
// store, and only then are the planned records applied in one transaction.

import { Appearance, Book, BookCategory, NoteAttachment, ReadingSettings, Sentence, TrainingLog, TrainingState, Vocabulary, VocabularySense, VocabularyStatus, VocabularyType } from '../types';
import type { ReadingMode } from '../types';
import { fallbackBookCategory } from '../utils/bookCategory';
import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { Share as NativeShare } from '@capacitor/share';
import { dbService } from './db';
import { QUICK_BOOK_ID, areQuickRowsCanonical, normalizeQuickRows } from './quickBook';

export const TRANSFER_FORMAT = 'naon-transfer';
/** Exports written before the Yomerun→Naon rename used this format string. */
export const LEGACY_TRANSFER_FORMAT = 'yomerun-transfer';
export const TRANSFER_VERSION = 3;

/**
 * Total sanity cap on the transfer JSON. Vocabulary/book text is small, but
 * the payload now also carries media blobs (base64) when the sender stored
 * them in the DB, so it can legitimately reach several hundred MB of text.
 */
const MAX_PAYLOAD_CHARS = 500_000_000;
/** One blob larger than this is left out of the export (counted, not sent). */
const MAX_BLOB_BASE64_CHARS = 100_000_000;
/** Above this size, a native share failure must NOT fall back to the Web Share
 *  API / Blob path: it would copy the whole JSON into the WebView again and
 *  trigger the same Android OOM. */
const MAX_NATIVE_FALLBACK_CHARS = 8_000_000;
/** Bridge-safe chunk size for writing a large export to the Android cache. */
const NATIVE_WRITE_CHUNK_CHARS = 1_000_000;

const VALID_STATUS = new Set<VocabularyStatus>(['new', 'learning', 'familiar', 'mastered']);
const VALID_TYPE = new Set<VocabularyType>(['word', 'continuous', 'discontinuous']);

export interface TransferPayload {
  format: typeof TRANSFER_FORMAT;
  version: number;
  exportedAt: string;
  app: string;
  counts: {
    vocabulary: number;
    appearances: number;
    books: number;
    sentences: number;
    mediaFiles: number;
    attachments: number;
  };
  vocabulary: Vocabulary[];
  appearances: Appearance[];
  /** Books (metadata only) + their sentence texts, for device-to-device sharing. */
  books?: Book[];
  sentences?: Sentence[];
  /**
   * Media files (video / audio) that the sender stored in the DB, keyed by
   * book id — base64-encoded so a single JSON file carries everything.
   * Written by version-2 exports; older files simply omit the field.
   */
  mediaFiles?: TransferMediaFile[];
  /** Note attachment blobs (images / audio / video), keyed by attachment id. */
  attachments?: TransferAttachment[];
  /** Dictation-revealed keys per book — full-backup exports only. */
  revealedTokens?: Array<{ id: string; keys: string[] }>;
  /** App settings snapshot — full-backup exports only. */
  settings?: ReadingSettings;
  /** Training progress (review state + answer history). Turns up empty
   *  quickly, so it ships in every export — never worth conditionally
   *  dropping from a standard transfer. */
  trainingStates?: TrainingState[];
  trainingLogs?: TrainingLog[];
}

/** One device-stored video/audio blob exported for transfer. `id` is a book id. */
export interface TransferMediaFile {
  id: string;
  name?: string;
  mimeType?: string;
  base64: string;
}

/** One note attachment blob exported for transfer. `id` is the attachment id
 *  used by Book.noteAttachments; the Reader resolves it against that list. */
export interface TransferAttachment {
  id: string;
  /** Owning note's book id (informational; the Book record is authoritative). */
  bookId?: string;
  type?: NoteAttachment['type'];
  fileName?: string;
  mimeType?: string;
  base64: string;
}

export interface ParsedTransfer {
  vocabulary: Vocabulary[];
  appearances: Appearance[];
  /** Only populated for the `transfer` format — see parseTransferPayload. */
  books: Book[];
  sentences: Sentence[];
  /** Device-stored media blobs (base64), version-2 exports only. */
  mediaFiles: TransferMediaFile[];
  /** Note-attachment blobs (base64), version-2 exports only. */
  attachments: TransferAttachment[];
  /** Dictation-revealed keys, full-backup exports only. */
  revealedTokens: Array<{ id: string; keys: string[] }>;
  /** App settings snapshot, full-backup exports only; null when absent. */
  settings: ReadingSettings | null;
  /** Training records (duplicates already dropped; vocabularyId kept as-is —
   *  remapping happens in the merge plan, where local vocab ids are known). */
  trainingStates: TrainingState[];
  trainingLogs: TrainingLog[];
  /** Books present in the file but dropped (legacy backup format). */
  booksSkippedInFile: number;
  /** Sentence records dropped (invalid, or their book is not in the file). */
  sentencesSkipped: number;
  /** Valid records dropped because their shape was invalid. */
  invalidEntries: number;
  /** "transfer" (our format) or "backup" (the existing full-backup format). */
  sourceFormat: 'transfer' | 'backup';
}

/**
 * The rebuilt quick-registration book (`book_quick`).
 *
 * Every device stores its quick sentences in ONE book with the SAME id, and
 * the sentence ids (`book_quick_s_0`, `_1`, …) plus their indexes are just
 * POSITIONS: index 0 holds a different sentence on each device. Importing by
 * id therefore threw the sender's newly registered lines away (a colliding id
 * "already exists") or dropped them onto colliding indexes while the book's
 * `totalSentences` stayed at the receiver's count — which is why an imported
 * quick item read differently in the editor than in the reader, in a scrambled
 * order. The merge instead rebuilds the book: every local line keeps its
 * place, the sender's lines that are not present yet are appended in their own
 * order, and everything is renumbered so ids, indexes and `totalSentences`
 * agree again. Nothing is ever removed.
 */
export interface QuickBookRebuild {
  /** The updated local book record (same title / progress / timestamps). */
  book: Book;
  /** The full ordered list, renumbered from 0. */
  sentences: Sentence[];
  /** Every sentence id currently stored for the book (deleted before the
   *  rewritten rows are put — a scrambled id/index would otherwise hit the
   *  unique (bookId, index) index). Their text all survives in `sentences`. */
  deleteIds: string[];
  /** Sentences only the incoming file had (0 when only the order was fixed). */
  added: number;
}

export interface TransferPlan {
  toAdd: Vocabulary[];
  /** Records to overwrite in place (local `id` is always preserved). */
  toUpdate: Vocabulary[];
  /** Incoming records identical-or-older than the local copy. */
  duplicates: number;
  invalidEntries: number;
  appearancesToAdd: Appearance[];
  appearancesDuplicate: number;
  /** Appearances whose vocabulary does not exist after the merge. */
  appearancesSkipped: number;
  /** Books only added when missing locally — reading progress is never overwritten. */
  booksToAdd: Book[];
  booksDuplicate: number;
  /** Books skipped because the file carries no sentence text for them. */
  booksSkipped: number;
  sentencesToAdd: Sentence[];
  sentencesDuplicate: number;
  /** Quick-registration book merge (see QuickBookRebuild); null when the
   *  file carries no quick sentences or the local device has no quick book. */
  quickBookRebuild: QuickBookRebuild | null;
  /** Device-stored media blobs for planned/known books (id remapped to the
   *  LOCAL book id for title-matched books); never overwrites local files. */
  mediaFilesToAdd: TransferMediaFile[];
  mediaFilesDuplicate: number;
  /** Media blobs whose book is unknown after the merge (orphan risk). */
  mediaFilesSkipped: number;
  /** Note-attachment blobs belonging to books that are actually added. */
  attachmentsToAdd: TransferAttachment[];
  attachmentsDuplicate: number;
  /** Attachment blobs whose book was reused locally (local copy wins) or is
   *  unknown after the merge. */
  attachmentsSkipped: number;
  /** Dictation-revealed keys whose local row is missing (added only when
   *  missing — the fillable state is never overwritten). */
  revealedTokensToAdd: Array<{ id: string; keys: string[] }>;
  /** Training progress records whose vocabulary exists after the merge and
   *  whose local row is missing. Existing local rows are NEVER overwritten —
   *  the receiving device's own progress always wins. */
  trainingStatesToAdd: TrainingState[];
  trainingStatesDuplicate: number;
  trainingLogsToAdd: TrainingLog[];
  trainingLogsDuplicate: number;
  /** True when the file carries a settings snapshot (it will be restored,
   *  overwriting the local settings once). */
  settingsRestore: boolean;
  /** The sanitized snapshot itself (null outside full backups). */
  settingsSnapshot: ReadingSettings | null;
}

export interface ImportResult {
  added: number;
  updated: number;
  duplicates: number;
  invalidEntries: number;
  appearancesAdded: number;
  appearancesDuplicate: number;
  appearancesSkipped: number;
  booksAdded: number;
  booksDuplicate: number;
  booksSkipped: number;
  sentencesAdded: number;
  sentencesDuplicate: number;
  /** Quick-registration sentences appended by the rebuild. */
  quickSentencesAdded: number;
  mediaFilesAdded: number;
  mediaFilesDuplicate: number;
  mediaFilesSkipped: number;
  attachmentsAdded: number;
  attachmentsDuplicate: number;
  attachmentsSkipped: number;
  revealedTokensAdded: number;
  trainingStatesAdded: number;
  trainingLogsAdded: number;
  settingsRestored: boolean;

  /** Backup record id written before the import (null when nothing to do). */
  backupId: string | null;
  backupVocabCount: number;
  backupAppearanceCount: number;
}

// ---------------------------------------------------------------------------
// Sanitizing / validation

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function asFiniteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list = value.filter((v): v is string => typeof v === 'string');
  return list.length > 0 ? list : undefined;
}

/**
 * Accepts a base64 string (standard alphabet, optional padding). Returns the
 * trimmed value or undefined for anything that is not valid base64 — corrupt
 * blob payloads are dropped individually instead of breaking the import.
 */
function sanitizeBase64(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.replace(/\s+/g, '');
  if (trimmed.length === 0) return undefined;
  return /^[A-Za-z0-9+/]+={0,2}$/.test(trimmed) ? trimmed : undefined;
}

/**
 * Returns a well-formed Vocabulary for any input object, or null when the
 * record is too broken to trust (missing identity or wrong core types).
 */
export function sanitizeVocabulary(raw: unknown): Vocabulary | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;

  if (!isNonEmptyString(r.id) || !isNonEmptyString(r.term)) return null;
  if (typeof r.meaning !== 'string') return null;

  const term = r.term.trim();
  const normalizedTerm =
    typeof r.normalizedTerm === 'string' && r.normalizedTerm.trim().length > 0
      ? r.normalizedTerm.trim().toLowerCase()
      : term.toLowerCase();
  const now = Date.now();
  const createdAt = asFiniteNumber(r.createdAt, now);
  const updatedAt = Math.max(createdAt, asFiniteNumber(r.updatedAt, createdAt));
  const status: VocabularyStatus = VALID_STATUS.has(r.status as VocabularyStatus)
    ? (r.status as VocabularyStatus)
    : 'new';
  const type: VocabularyType = VALID_TYPE.has(r.type as VocabularyType)
    ? (r.type as VocabularyType)
    : 'word';

  const vocab: Vocabulary = {
    id: r.id.trim(),
    term,
    normalizedTerm,
    type,
    meaning: r.meaning,
    status,
    createdAt,
    updatedAt,
    sourceBooks: Array.isArray(r.sourceBooks)
      ? r.sourceBooks.filter(
          (b): b is Vocabulary['sourceBooks'][number] =>
            !!b &&
            typeof b === 'object' &&
            isNonEmptyString((b as Record<string, unknown>).bookId) &&
            isNonEmptyString((b as Record<string, unknown>).bookTitle),
        )
      : [],
    appearanceCount: Math.max(0, Math.floor(asFiniteNumber(r.appearanceCount, 1))),
  };

  const displayExpression = asOptionalString(r.displayExpression);
  if (displayExpression) vocab.displayExpression = displayExpression;
  const ipa = asOptionalString(r.ipa);
  if (ipa) vocab.ipa = ipa;
  const explanation = asOptionalString(r.explanation);
  if (explanation) vocab.explanation = explanation;
  const encounterPlace = asOptionalString(r.encounterPlace);
  if (encounterPlace) vocab.encounterPlace = encounterPlace;
  // Senses (per-meaning records). Kept as-is when structurally valid; a
  // record without senses falls back to the legacy single-meaning fields.
  if (Array.isArray(r.senses)) {
    const senses = (r.senses as unknown[]).filter((s): s is VocabularySense => {
      if (!s || typeof s !== 'object') return false;
      const meaning = (s as Record<string, unknown>).meaning;
      return typeof meaning === 'string' && meaning.length > 0;
    });
    if (senses.length > 0) vocab.senses = senses;
  }

  const inflections = asStringArray(r.inflections);
  if (inflections) vocab.inflections = inflections;
  const sourceSentence = asOptionalString(r.sourceSentence);
  if (sourceSentence) vocab.sourceSentence = sourceSentence;
  if (typeof r.sourceSentenceIndex === 'number' && Number.isFinite(r.sourceSentenceIndex)) {
    vocab.sourceSentenceIndex = Math.floor(r.sourceSentenceIndex);
  }
  if (Array.isArray(r.tokens)) {
    const tokens = r.tokens.filter(
      (t): t is NonNullable<Vocabulary['tokens']>[number] =>
        !!t &&
        typeof t === 'object' &&
        isNonEmptyString((t as Record<string, unknown>).normalizedWord) &&
        typeof (t as Record<string, unknown>).tokenIndex === 'number',
    );
    if (tokens.length > 0) vocab.tokens = tokens;
  }
  if (typeof r.maxGap === 'number' && Number.isFinite(r.maxGap)) {
    vocab.maxGap = Math.max(0, Math.floor(r.maxGap));
  }

  return vocab;
}

/** Same contract as sanitizeVocabulary, for appearance (highlight) records. */
export function sanitizeAppearance(raw: unknown): Appearance | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (
    !isNonEmptyString(r.id) ||
    !isNonEmptyString(r.vocabularyId) ||
    !isNonEmptyString(r.bookTitle)
  ) {
    return null;
  }
  const appearance: Appearance = {
    id: r.id.trim(),
    vocabularyId: r.vocabularyId.trim(),
    bookId: isNonEmptyString(r.bookId) ? r.bookId.trim() : '',
    bookTitle: r.bookTitle,
    sentenceIndex: Math.max(0, Math.floor(asFiniteNumber(r.sentenceIndex, 0))),
    sentenceText: typeof r.sentenceText === 'string' ? r.sentenceText : '',
    timestamp: asFiniteNumber(r.timestamp, 0),
  };
  return appearance;
}

/** Same contract as sanitizeVocabulary, for book (imported reading text) records. */
export function sanitizeBook(raw: unknown): Book | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!isNonEmptyString(r.id) || !isNonEmptyString(r.title)) return null;

  const VALID_FILE_TYPE = new Set<Book['fileType']>(['txt', 'pdf', 'video', 'audio']);
  const now = Date.now();
  const totalSentences = Math.max(0, Math.floor(asFiniteNumber(r.totalSentences, 0)));
  const book: Book = {
    id: r.id.trim(),
    title: r.title.trim(),
    author: typeof r.author === 'string' ? r.author.trim() : '',
    totalSentences,
    currentSentenceIndex: Math.min(
      totalSentences,
      Math.max(0, Math.floor(asFiniteNumber(r.currentSentenceIndex, 0))),
    ),
    readSentenceCount: Math.min(
      totalSentences,
      Math.max(0, Math.floor(asFiniteNumber(r.readSentenceCount, 0))),
    ),
    createdAt: asFiniteNumber(r.createdAt, now),
    lastReadAt: asFiniteNumber(r.lastReadAt, now),
    fileType: VALID_FILE_TYPE.has(r.fileType as Book['fileType'])
      ? (r.fileType as Book['fileType'])
      : 'txt',
  };
  // 'note' books carry their text in sentences (per page) and optional
  // attachments — they import like any other book.
  const VALID_CATEGORY = new Set<BookCategory>(['book', 'article', 'text', 'note', 'video', 'audio']);
  book.category = VALID_CATEGORY.has(r.category as BookCategory)
    ? (r.category as BookCategory)
    : fallbackBookCategory(book.fileType);
  if (typeof r.fileSize === 'number' && Number.isFinite(r.fileSize) && r.fileSize > 0) {
    book.fileSize = r.fileSize;
  }
  if (isNonEmptyString(r.coverAccent)) book.coverAccent = r.coverAccent;
  if (isNonEmptyString(r.mediaFileName)) book.mediaFileName = r.mediaFileName;
  if (isNonEmptyString(r.mediaMimeType)) book.mediaMimeType = r.mediaMimeType;
  if (
    typeof r.mediaFileLastModified === 'number' &&
    Number.isFinite(r.mediaFileLastModified) &&
    r.mediaFileLastModified > 0
  ) {
    book.mediaFileLastModified = r.mediaFileLastModified;
  }
  // Media-learning + note-attachment metadata that rides on the Book record.
  // The Blobs themselves travel in `mediaFiles` / `attachments` (version 2+).
  if (r.mediaStored === true) book.mediaStored = true;
  if (
    typeof r.mediaPosition === 'number' &&
    Number.isFinite(r.mediaPosition) &&
    r.mediaPosition >= 0
  ) {
    book.mediaPosition = r.mediaPosition;
  }
  if (Array.isArray(r.noteAttachments)) {
    const attachments = (r.noteAttachments as unknown[]).filter((a): a is NoteAttachment => {
      if (!a || typeof a !== 'object') return false;
      const cand = a as Record<string, unknown>;
      if (!isNonEmptyString(cand.id)) return false;
      return (cand.type === 'image' || cand.type === 'audio' || cand.type === 'video');
    });
    if (attachments.length > 0) {
      book.noteAttachments = attachments.map((a) => {
        const cleaned: NoteAttachment = {
          id: a.id,
          type: a.type,
          createdAt: asFiniteNumber((a as unknown as Record<string, unknown>).createdAt, 0),
        };
        // Metadata fields are all optional.
        const rec = a as unknown as Record<string, unknown>;
        if (isNonEmptyString(rec.fileName)) cleaned.fileName = rec.fileName;
        if (isNonEmptyString(rec.mimeType)) cleaned.mimeType = rec.mimeType;
        if (
          typeof rec.size === 'number' && Number.isFinite(rec.size) && rec.size > 0
        ) {
          cleaned.size = Math.floor(rec.size);
        }
        if (
          typeof rec.page === 'number' && Number.isFinite(rec.page) && rec.page >= 0
        ) {
          cleaned.page = Math.floor(rec.page);
        }
        return cleaned;
      });
    }
  }
  return book;
}

/** Same contract as sanitizeVocabulary, for sentence (book body) records. * Returns null when the book referenced by `bookId` is not in the file. */
export function sanitizeSentence(raw: unknown, validBookIds: Set<string>): Sentence | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!isNonEmptyString(r.id) || !isNonEmptyString(r.bookId) || !isNonEmptyString(r.text)) {
    return null;
  }
  if (!validBookIds.has(r.bookId)) return null;
  if (typeof r.index !== 'number' || !Number.isFinite(r.index) || r.index < 0) return null;
  const sentence: Sentence = {
    id: r.id.trim(),
    bookId: r.bookId.trim(),
    index: Math.floor(r.index),
    text: r.text,
    paragraphIndex: Math.max(0, Math.floor(asFiniteNumber(r.paragraphIndex, 0))),
  };
  // Notes are paged: the page number must survive the trip or the note's
  // text merges into the wrong page on the other device.
  if (typeof r.pageIndex === 'number' && Number.isFinite(r.pageIndex) && r.pageIndex >= 0) {
    sentence.pageIndex = Math.floor(r.pageIndex);
  }
  // Media scripts keep their cue timestamps for playback sync.
  if (typeof r.startTime === 'number' && Number.isFinite(r.startTime) && r.startTime >= 0) {
    sentence.startTime = r.startTime;
  }
  if (typeof r.endTime === 'number' && Number.isFinite(r.endTime) && r.endTime >= 0) {
    sentence.endTime = r.endTime;
  }
  return sentence;
}

/** Same contract as sanitizeVocabulary, for one exported media blob. */
export function sanitizeTransferMedia(raw: unknown): TransferMediaFile | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const base64 = sanitizeBase64(r.base64);
  if (!isNonEmptyString(r.id) || !base64) return null;
  const media: TransferMediaFile = { id: r.id.trim(), base64 };
  if (isNonEmptyString(r.name)) media.name = r.name;
  if (isNonEmptyString(r.mimeType)) media.mimeType = r.mimeType;
  return media;
}

/**
 * Sanitizes the optional full-backup fields: one dictation-revealed-keys row
 * per book, and (joined one per file) the settings snapshot. Both are only
 * trusted when structurally valid; a broken row is dropped individually.
 */
export function sanitizeRevealedTokenRow(raw: unknown): { id: string; keys: string[] } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!isNonEmptyString(r.id) || !Array.isArray(r.keys)) return null;
  const keys = [...new Set(r.keys.filter((k): k is string => typeof k === 'string' && k.length > 0))];
  if (keys.length === 0) return null;
  return { id: r.id.trim(), keys };
}

export function sanitizeReadingSettings(raw: unknown): ReadingSettings | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const THEMES = new Set(['sepia', 'light', 'dark'] as const);
  const MODES = new Set(['focus', 'context'] as const);
  const FONTS = new Set(['serif', 'merriweather', 'sans'] as const);
  const TRIGGERS = new Set(['hover', 'click'] as const);
  const BRIDGE = new Set(['always', 'hover', 'subtle'] as const);
  const pick = <T>(value: unknown, allowed: Set<T>, fallback: T): T =>
    (allowed as Set<unknown>).has(value) ? (value as T) : fallback;
  const clamp = (v: unknown, min: number, max: number, fallback: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
  return {
    theme: pick(r.theme, THEMES, 'sepia' as const),
    readingMode: pick(r.readingMode, MODES, 'focus') as ReadingMode,
    fontFamily: pick(r.fontFamily, FONTS, 'serif') as ReadingSettings['fontFamily'],
    fontSize: clamp(r.fontSize, 18, 36, 24),
    lineHeight: clamp(r.lineHeight, 1.4, 2.4, 1.8),
    letterSpacing: clamp(r.letterSpacing, -0.02, 0.05, 0),
    popupTrigger: pick(r.popupTrigger, TRIGGERS, 'hover') as ReadingSettings['popupTrigger'],
    bridgeLineStyle: pick(r.bridgeLineStyle, BRIDGE, 'subtle') as ReadingSettings['bridgeLineStyle'],
    enableTTS: typeof r.enableTTS === 'boolean' ? r.enableTTS : true,
    ttsSpeed: clamp(r.ttsSpeed, 0.8, 1.2, 1),
    keyboardShortcutsEnabled:
      typeof r.keyboardShortcutsEnabled === 'boolean' ? r.keyboardShortcutsEnabled : true,
    autoSaveProgress: typeof r.autoSaveProgress === 'boolean' ? r.autoSaveProgress : true,
    audioSeekStep: clamp(r.audioSeekStep, 0.5, 10, 1),
  };
}

/** Same contract as sanitizeVocabulary, for one exported attachment blob. */
export function sanitizeTransferAttachment(raw: unknown): TransferAttachment | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const base64 = sanitizeBase64(r.base64);
  if (!isNonEmptyString(r.id) || !base64) return null;
  const attachment: TransferAttachment = { id: r.id.trim(), base64 };
  if (isNonEmptyString(r.bookId)) attachment.bookId = r.bookId.trim();
  if (r.type === 'image' || r.type === 'audio' || r.type === 'video') attachment.type = r.type;
  if (isNonEmptyString(r.fileName)) attachment.fileName = r.fileName;
  if (isNonEmptyString(r.mimeType)) attachment.mimeType = r.mimeType;
  return attachment;
}

/** Same contract as sanitizeVocabulary, for one training-state row. */
export function sanitizeTrainingState(raw: unknown): TrainingState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!isNonEmptyString(r.id) || !isNonEmptyString(r.vocabularyId)) return null;
  const now = Date.now();
  const state: TrainingState = {
    id: r.id.trim(),
    vocabularyId: r.vocabularyId.trim(),
    rememberedCount: Math.max(0, Math.floor(asFiniteNumber(r.rememberedCount, 0))),
    forgottenCount: Math.max(0, Math.floor(asFiniteNumber(r.forgottenCount, 0))),
    streak: Math.max(0, Math.floor(asFiniteNumber(r.streak, 0))),
    nextReviewAt: Math.max(0, asFiniteNumber(r.nextReviewAt, 0)),
    createdAt: asFiniteNumber(r.createdAt, now),
    updatedAt: asFiniteNumber(r.updatedAt, now),
  };
  const lastReviewedAt = asFiniteNumber(r.lastReviewedAt, 0);
  if (lastReviewedAt > 0) state.lastReviewedAt = lastReviewedAt;
  if (r.lastResult === 'remembered' || r.lastResult === 'forgotten') {
    state.lastResult = r.lastResult;
  }
  return state;
}

/** Same contract as sanitizeVocabulary, for one training-log row. */
export function sanitizeTrainingLog(raw: unknown): TrainingLog | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!isNonEmptyString(r.id) || !isNonEmptyString(r.vocabularyId)) return null;
  if (r.result !== 'remembered' && r.result !== 'forgotten') return null;
  const reviewedAt = asFiniteNumber(r.reviewedAt, 0);
  if (reviewedAt <= 0) return null;
  const log: TrainingLog = {
    id: r.id.trim(),
    vocabularyId: r.vocabularyId.trim(),
    result: r.result as TrainingLog['result'],
    reviewedAt,
  };
  if (r.mode === 'regular' || r.mode === 'mastered' || r.mode === 'test') {
    log.mode = r.mode;
  }
  if (r.format === 'choice' || r.format === 'fill' || r.format === 'order' || r.format === 'spell') {
    log.format = r.format;
  }
  if (isNonEmptyString(r.pickedVocabularyId)) {
    log.pickedVocabularyId = r.pickedVocabularyId.trim();
  }
  return log;
}

/**
 * Parses and fully validates a transfer file. Throws (in Japanese) for files
 * that are corrupt or not a Naon export at all; individual broken records
 * are dropped and counted instead of failing the whole file.
 */
export function parseTransferPayload(jsonText: string): ParsedTransfer {
  if (typeof jsonText !== 'string' || jsonText.trim().length === 0) {
    throw new Error('The file is empty. Choose a JSON file exported from Naon.');
  }
  if (jsonText.length > MAX_PAYLOAD_CHARS) {
    throw new Error('The file is too large. This is not a Naon transfer file.');
  }

  let data: unknown;
  try {
    data = JSON.parse(jsonText);
  } catch {
    throw new Error('Could not read the file. It is not valid JSON (corrupted).');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('This is not a Naon transfer file (not an object).');
  }
  const obj = data as Record<string, unknown>;

  const isTransfer =
    obj.format === TRANSFER_FORMAT || obj.format === LEGACY_TRANSFER_FORMAT;
  const isBackup = Array.isArray(obj.vocabulary);
  if (!isTransfer && !isBackup) {
    throw new Error('This is not a Naon transfer file: it contains no vocabulary data.');
  }
  if (
    isTransfer &&
    typeof obj.version === 'number' &&
    Number.isFinite(obj.version) &&
    obj.version > TRANSFER_VERSION
  ) {
    throw new Error(
      'This file was created by a newer version of Naon. Update the app on both devices and try again.',
    );
  }
  if (!Array.isArray(obj.vocabulary)) {
    throw new Error('No vocabulary data found in the file.');
  }

  let invalidEntries = 0;
  const vocabulary: Vocabulary[] = [];
  const seenVocabIds = new Set<string>();
  for (const raw of obj.vocabulary) {
    const vocab = sanitizeVocabulary(raw);
    if (!vocab) {
      invalidEntries++;
      continue;
    }
    if (seenVocabIds.has(vocab.id)) {
      invalidEntries++; // duplicate id inside the same file
      continue;
    }
    seenVocabIds.add(vocab.id);
    vocabulary.push(vocab);
  }

  const appearances: Appearance[] = [];
  if (Array.isArray(obj.appearances)) {
    const seenAppearanceIds = new Set<string>();
    for (const raw of obj.appearances) {
      const appearance = sanitizeAppearance(raw);
      if (!appearance) {
        invalidEntries++;
        continue;
      }
      if (seenAppearanceIds.has(appearance.id)) {
        invalidEntries++;
        continue;
      }
      seenAppearanceIds.add(appearance.id);
      appearances.push(appearance);
    }
  }

  // Book + sentence sharing is only meaningful in our own `transfer` format:
  // the legacy full-backup export stores book metadata *without* sentences, so
  // importing those would create empty books. Backups therefore get books
  // skipped and counted instead.
  const books: Book[] = [];
  const sentences: Sentence[] = [];
  let booksSkippedInFile = 0;
  let sentencesSkipped = 0;
  if (isTransfer) {
    const bookIdsInFile = new Set<string>();
    if (Array.isArray(obj.books)) {
      for (const raw of obj.books) {
        const book = sanitizeBook(raw);
        if (!book) {
          invalidEntries++;
          continue;
        }
        if (bookIdsInFile.has(book.id)) {
          invalidEntries++; // duplicate book id inside the same file
          continue;
        }
        bookIdsInFile.add(book.id);
        books.push(book);
      }
    }

    const seenSentenceIds = new Set<string>();
    if (Array.isArray(obj.sentences)) {
      for (const raw of obj.sentences) {
        const sentence = sanitizeSentence(raw, bookIdsInFile);
        if (!sentence) {
          sentencesSkipped++; // malformed, or its book is not in the file
          continue;
        }
        if (seenSentenceIds.has(sentence.id)) {
          invalidEntries++; // duplicate sentence id inside the same file
          continue;
        }
        seenSentenceIds.add(sentence.id);
        sentences.push(sentence);
      }
    }
  } else if (Array.isArray(obj.books)) {
    booksSkippedInFile = (obj.books as unknown[]).length;
  }

  // Version-2 exports carry device-stored media + note attachments, but the
  // records are only kept when their base64 payload is intact; a corrupt or
  // oversized blob is dropped individually rather than rejected with the file.
  const mediaFiles: TransferMediaFile[] = [];
  if (isTransfer && Array.isArray(obj.mediaFiles)) {
    for (const raw of obj.mediaFiles) {
      const media = sanitizeTransferMedia(raw);
      if (!media) {
        invalidEntries++;
        continue;
      }
      if (mediaFiles.some((m) => m.id === media.id)) {
        invalidEntries++; // duplicate book id inside the same file
        continue;
      }
      mediaFiles.push(media);
    }
  }
  const attachments: TransferAttachment[] = [];
  if (isTransfer && Array.isArray(obj.attachments)) {
    const seenAttachmentIds = new Set<string>();
    for (const raw of obj.attachments) {
      const attachment = sanitizeTransferAttachment(raw);
      if (!attachment) {
        invalidEntries++;
        continue;
      }
      if (seenAttachmentIds.has(attachment.id)) {
        invalidEntries++; // duplicate attachment id inside the same file
        continue;
      }
      seenAttachmentIds.add(attachment.id);
      attachments.push(attachment);
    }
  }

  // Full-backup-only fields (Settings で作る「バックアップファイル」)。通常の
  // 転送ファイルには含まれないので、存在する場合のみ取り込む。
  const revealedTokens: Array<{ id: string; keys: string[] }> = [];
  if (isTransfer && Array.isArray(obj.revealedTokens)) {
    for (const raw of obj.revealedTokens) {
      const row = sanitizeRevealedTokenRow(raw);
      if (!row) {
        invalidEntries++;
        continue;
      }
      if (revealedTokens.some((k) => k.id === row.id)) {
        invalidEntries++;
        continue;
      }
      revealedTokens.push(row);
    }
  }
  const settings: ReadingSettings | null =
    isTransfer && obj.settings && typeof obj.settings === 'object' && !Array.isArray(obj.settings)
      ? sanitizeReadingSettings(obj.settings)
      : null;

  // Training progress is included in both formats (the same single source of
  // truth serves full backups and device-to-device transfers).
  const trainingStates: TrainingState[] = [];
  if (Array.isArray(obj.trainingStates)) {
    const seenStateIds = new Set<string>();
    for (const raw of obj.trainingStates) {
      const state = sanitizeTrainingState(raw);
      if (!state) {
        invalidEntries++;
        continue;
      }
      if (seenStateIds.has(state.id)) {
        invalidEntries++;
        continue;
      }
      seenStateIds.add(state.id);
      trainingStates.push(state);
    }
  }
  const trainingLogs: TrainingLog[] = [];
  if (Array.isArray(obj.trainingLogs)) {
    const seenLogIds = new Set<string>();
    for (const raw of obj.trainingLogs) {
      const log = sanitizeTrainingLog(raw);
      if (!log) {
        invalidEntries++;
        continue;
      }
      if (seenLogIds.has(log.id)) {
        invalidEntries++;
        continue;
      }
      seenLogIds.add(log.id);
      trainingLogs.push(log);
    }
  }

  if (
    vocabulary.length === 0 &&
    appearances.length === 0 &&
    books.length === 0 &&
    mediaFiles.length === 0 &&
    attachments.length === 0
  ) {
    throw new Error(
      'No valid vocabulary records were found in the file. Existing data was not changed.',
    );
  }

  return {
    vocabulary,
    appearances,
    books,
    sentences,
    mediaFiles,
    attachments,
    revealedTokens,
    settings,
    trainingStates,
    trainingLogs,
    booksSkippedInFile,
    sentencesSkipped,
    invalidEntries,
    sourceFormat: isTransfer ? 'transfer' : 'backup',
  };
}

// ---------------------------------------------------------------------------
// Merge planning (pure)

/**
 * Decides, record by record, what an import would do — without writing.
 *
 * Vocabulary is matched by `id` first, then by `normalizedTerm` (devices
 * generate their own ids, so the same word saved on both sides has two ids).
 * Updates always keep the *local* id so existing highlight links stay intact.
 */
export function planTransfer(
  incoming: Pick<ParsedTransfer, 'vocabulary' | 'appearances' | 'invalidEntries'> &
    Partial<Pick<ParsedTransfer, 'books' | 'sentences' | 'mediaFiles' | 'attachments' | 'revealedTokens' | 'settings' | 'trainingStates' | 'trainingLogs'>>,
  local: {
    vocabulary: Vocabulary[];
    appearances: Appearance[];
    /** Existing blob-store ids, so local files are never overwritten. */
    mediaFileIds?: string[];
    attachmentIds?: string[];
    /** Existing dictation-revealed-key row ids (added only when missing). */
    revealedTokenIds?: string[];
    /** Existing training-row ids (added only when missing; local wins). */
    trainingStateIds?: string[];
    trainingLogIds?: string[];
  } & Partial<Pick<ParsedTransfer, 'books' | 'sentences'>>,
): TransferPlan {
  const incomingBooks = incoming.books ?? [];
  const incomingSentences = incoming.sentences ?? [];
  const localBooks = local.books ?? [];
  const localSentences = local.sentences ?? [];
  const localById = new Map(local.vocabulary.map((v) => [v.id, v]));
  const localByTerm = new Map(local.vocabulary.map((v) => [v.normalizedTerm, v]));
  const localAppearanceIds = new Set(local.appearances.map((a) => a.id));
  const localBookIds = new Set(localBooks.map((b) => b.id));
  const localSentenceIds = new Set(localSentences.map((s) => s.id));

  const toAdd: Vocabulary[] = [];
  const toUpdate: Vocabulary[] = [];
  let duplicates = 0;
  // Remote vocabulary id -> the local id that survived the merge. Training
  // rows keyed by a remapped vocabulary follow their word to the local id.
  const vocabIdRemap = new Map<string, string>();

  for (const remote of incoming.vocabulary) {
    const sameId = localById.get(remote.id);
    if (sameId) {
      if ((remote.updatedAt || 0) > (sameId.updatedAt || 0)) {
        toUpdate.push(withLocalIdentity(remote, sameId, localByTerm));
      } else {
        duplicates++;
      }
      continue;
    }

    const sameTerm = localByTerm.get(remote.normalizedTerm);
    if (sameTerm) {
      if (remote.id !== sameTerm.id) vocabIdRemap.set(remote.id, sameTerm.id);
      if ((remote.updatedAt || 0) > (sameTerm.updatedAt || 0)) {
        toUpdate.push(withLocalIdentity(remote, sameTerm, localByTerm));
      } else {
        duplicates++;
      }
      continue;
    }

    // Guard against the same term appearing twice inside the incoming file.
    if (localByTerm.has(remote.normalizedTerm)) {
      duplicates++;
      continue;
    }
    toAdd.push(remote);
    localById.set(remote.id, remote);
    localByTerm.set(remote.normalizedTerm, remote);
  }
  // The final vocabulary-id set is built after the loop (finalVocabIds below).

  // Appearances whose vocabulary is not present locally *after* the merge are
  // dropped so the UI never shows orphaned highlights.
  const finalVocabIds = new Set<string>([
    ...local.vocabulary.map((v) => v.id),
    ...toAdd.map((v) => v.id),
    ...toUpdate.map((v) => v.id),
  ]);

  const appearancesToAdd: Appearance[] = [];
  let appearancesDuplicate = 0;
  let appearancesSkipped = 0;
  const plannedAppearanceIds = new Set<string>();
  for (const remote of incoming.appearances) {
    if (localAppearanceIds.has(remote.id) || plannedAppearanceIds.has(remote.id)) {
      appearancesDuplicate++;
      continue;
    }
    if (!finalVocabIds.has(remote.vocabularyId)) {
      appearancesSkipped++;
      continue;
    }
    plannedAppearanceIds.add(remote.id);
    appearancesToAdd.push(remote);
  }

  // Books exist on many devices in identical metadata, so they are only ever
  // *added*, never overwritten (local reading progress wins). A book without
  // any sentence text in the file is skipped — empty books are useless.
  //
  // Book ids are device-created (`book_<timestamp>`), so the SAME book can be
  // registered with different ids on two devices. When an unknown book(id)
  // has the same title AND the same sentence texts as a local book, it is the
  // same work: reuse the local book (its id, via remap) instead of adding a
  // duplicate copy — that also lets vocabulary links ride along to the book
  // the user actually opens.
  const normalizeBookTitle = (t: string): string =>
    (t || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const localBookByTitle = new Map(localBooks.map((b) => [normalizeBookTitle(b.title), b]));
  const localSentenceTextsByBook = new Map<string, Set<string>>();
  for (const s of localSentences) {
    let texts = localSentenceTextsByBook.get(s.bookId);
    if (!texts) localSentenceTextsByBook.set(s.bookId, (texts = new Set()));
    texts.add(s.text.trim());
  }
  const incomingSentenceTextsByBook = new Map<string, string[]>();
  for (const s of incomingSentences) {
    let texts = incomingSentenceTextsByBook.get(s.bookId);
    if (!texts) incomingSentenceTextsByBook.set(s.bookId, (texts = []));
    texts.push(s.text.trim());
  }
  /** incoming bookId -> local bookId (same work, separately registered). */
  const bookIdRemap = new Map<string, string>();
  const booksToAdd: Book[] = [];
  const plannedBookIds = new Set<string>();
  let booksDuplicate = 0;
  let booksSkipped = 0;
  for (const remote of incomingBooks) {
    if (localBookIds.has(remote.id) || plannedBookIds.has(remote.id) || bookIdRemap.has(remote.id)) {
      booksDuplicate++;
      continue;
    }
    const incomingTexts = incomingSentenceTextsByBook.get(remote.id) ?? [];
    if (incomingTexts.length === 0) {
      booksSkipped++;
      continue;
    }
    const titleMatch = localBookByTitle.get(normalizeBookTitle(remote.title));
    if (titleMatch) {
      const localTexts = localSentenceTextsByBook.get(titleMatch.id);
      if (localTexts && incomingTexts.every((t) => localTexts.has(t))) {
        bookIdRemap.set(remote.id, titleMatch.id);
        booksDuplicate++;
        continue;
      }
    }
    plannedBookIds.add(remote.id);
    booksToAdd.push(remote);
  }

  // Sentences belong to a planned/existing book and are added by unique id,
  // so partial re-imports of the same book fill in nothing-duplicate texts.
  // For remapped books (same work, different device ids), sentences whose text
  // the local book already has are duplicates; genuinely new sentences are
  // filled in under the LOCAL book id.
  const finalBookIds = new Set<string>([
    ...localBookIds,
    ...plannedBookIds,
  ]);
  // ---- Quick registration book ------------------------------------------
  // `book_quick` is ONE book shared by every device, so its sentence ids and
  // indexes are positions, not identities: index 0 holds a different sentence
  // on each device. Matching them by id (the rule for every other book) drops
  // the sender's lines and leaves `totalSentences` stale, which is what made
  // the imported quick item read differently in the editor than in the reader.
  //
  // Rules, in order:
  //   1. every locally stored line is kept, in the order it already has;
  //   2. a line that only the sender has is appended (sender order first to
  //      last) — matching on trimmed text, so neither side duplicates the
  //      other and neither side ever replaces an existing line;
  //   3. every row becomes its own quick paragraph (paragraphIndex = its
  //      position); older imports left appended rows at paragraph 0, which is
  //      why the reader and the editor showed the same list in different
  //      orders. A quick registration is one line per row, so this is the
  //      canonical grouping — no row/text is removed;
  //   4. everything is renumbered 0..n-1 (ids `book_quick_s_<i>`) and the
  //      book's `totalSentences` is corrected, so reader, editor and counters
  //      agree again. Reading progress / title / timestamps stay local.
  const quickSortByIndex = (a: Sentence, b: Sentence) => a.index - b.index;
  const localQuickBook = localBooks.find((b) => b.id === QUICK_BOOK_ID);
  const incomingQuickRows = incomingSentences
    .filter((s) => s.bookId === QUICK_BOOK_ID)
    .sort(quickSortByIndex);
  let quickBookRebuild: QuickBookRebuild | null = null;
  if (localQuickBook && incomingQuickRows.length > 0) {
    const localQuickRows = localSentences
      .filter((s) => s.bookId === QUICK_BOOK_ID)
      .sort(quickSortByIndex);
    const knownTexts = new Set(localQuickRows.map((s) => s.text.trim()));
    const merged = [...localQuickRows];
    let quickAdded = 0;
    for (const remote of incomingQuickRows) {
      const text = remote.text.trim();
      if (knownTexts.has(text)) continue;
      knownTexts.add(text);
      merged.push({ ...remote });
      quickAdded++;
    }
    // Also repair a book damaged by an older import: rows whose id/index pair
    // is not canonical, a `totalSentences` that disagrees with the rows, or
    // paragraph indexes that don't match their position (the editor/reader
    // scramble). Every existing row is kept.
    const canonical = areQuickRowsCanonical(localQuickRows);
    const totalMatches = (localQuickBook.totalSentences || 0) === localQuickRows.length;
    if (quickAdded > 0 || !canonical || !totalMatches) {
      const rebuilt = normalizeQuickRows(merged);
      quickBookRebuild = {
        book: {
          ...localQuickBook,
          totalSentences: rebuilt.length,
          currentSentenceIndex: Math.max(
            0,
            Math.min(localQuickBook.currentSentenceIndex || 0, rebuilt.length - 1),
          ),
          readSentenceCount: Math.min(localQuickBook.readSentenceCount || 0, rebuilt.length),
        },
        sentences: rebuilt,
        deleteIds: localQuickRows.map((s) => s.id),
        added: quickAdded,
      };
    }
  }

  const sentencesToAdd: Sentence[] = [];
  const plannedSentenceIds = new Set<string>();
  let sentencesDuplicate = 0;
  for (const remote of incomingSentences) {
    if (quickBookRebuild && remote.bookId === QUICK_BOOK_ID) continue;
    let bookId = remote.bookId;
    if (bookIdRemap.has(bookId)) {
      bookId = bookIdRemap.get(bookId)!;
      const localTexts = localSentenceTextsByBook.get(bookId);
      if (!localTexts || !localTexts.has(remote.text.trim())) {
        if (localSentenceIds.has(remote.id) || plannedSentenceIds.has(remote.id)) {
          sentencesDuplicate++;
          continue;
        }
        plannedSentenceIds.add(remote.id);
        sentencesToAdd.push({ ...remote, bookId });
        continue;
      }
      sentencesDuplicate++;
      continue;
    }
    if (!finalBookIds.has(bookId)) continue;
    if (localSentenceIds.has(remote.id) || plannedSentenceIds.has(remote.id)) {
      sentencesDuplicate++;
      continue;
    }
    plannedSentenceIds.add(remote.id);
    sentencesToAdd.push(remote);
  }

  // Device-stored media + note-attachment blobs ride along with books.
  //
  // Media rows are keyed by book id: when the book was reused locally (title
  // match), the blob is re-keyed to the LOCAL book id so playback of the book
  // the user actually opens picks it up. A book that already has a stored
  // file never gets overwritten, and blobs for unknown books are skipped —
  // they would sit in the store as unreachable orphans.
  const finalBookIdsAfterMerge = finalBookIds;
  const localMediaIds = new Set(local.mediaFileIds ?? []);
  const mediaFilesToAdd: TransferMediaFile[] = [];
  const plannedMediaIds = new Set<string>();
  let mediaFilesDuplicate = 0;
  let mediaFilesSkipped = 0;
  for (const remote of incoming.mediaFiles ?? []) {
    const targetId = bookIdRemap.get(remote.id) ?? remote.id;
    if (!finalBookIdsAfterMerge.has(targetId)) {
      mediaFilesSkipped++;
      continue;
    }
    if (localMediaIds.has(targetId) || plannedMediaIds.has(targetId)) {
      mediaFilesDuplicate++;
      continue;
    }
    plannedMediaIds.add(targetId);
    mediaFilesToAdd.push(remote.id === targetId ? remote : { ...remote, id: targetId });
  }

  // Attachment blobs are keyed by attachment id. When the note itself was
  // reused locally (title match), the local note keeps its own attachment
  // list and the incoming blobs would be unreachable — skipped. Blobs for
  // unknown books are skipped for the same orphan reason.
  const localAttachmentIds = new Set(local.attachmentIds ?? []);
  const attachmentsToAdd: TransferAttachment[] = [];
  let attachmentsDuplicate = 0;
  let attachmentsSkipped = 0;
  for (const remote of incoming.attachments ?? []) {
    if (remote.bookId && !finalBookIdsAfterMerge.has(remote.bookId)) {
      attachmentsSkipped++;
      continue;
    }
    if (remote.bookId && bookIdRemap.has(remote.bookId)) {
      attachmentsSkipped++;
      continue;
    }
    if (localAttachmentIds.has(remote.id)) {
      attachmentsDuplicate++;
      continue;
    }
    attachmentsToAdd.push(remote);
  }

  // Dictation-revealed keys ride on full-backup files. The list only ever
  // grows, so rows missing locally are added while existing rows are never
  // overwritten (the local fill state wins).
  const localRevealedIds = new Set(local.revealedTokenIds ?? []);
  const revealedTokensToAdd: Array<{ id: string; keys: string[] }> = [];
  let revealedTokensDuplicate = 0;
  for (const remote of incoming.revealedTokens ?? []) {
    if (localRevealedIds.has(remote.id)) {
      revealedTokensDuplicate++;
      continue;
    }
    localRevealedIds.add(remote.id);
    revealedTokensToAdd.push(remote);
  }

  // Training progress rides along in both formats. It is ADD-ONLY: a state
  // whose vocabulary survives the merge is added when no local state exists;
  // an existing local state is never overwritten (the receiving device wins).
  // Logs are append-only rows with unique ids — they merge the same way.
  const localTrainingStateIds = new Set(local.trainingStateIds ?? []);
  const trainingStatesToAdd: TrainingState[] = [];
  const plannedStateVocabIds = new Set<string>();
  let trainingStatesDuplicate = 0;
  for (const remote of incoming.trainingStates ?? []) {
    const targetId = vocabIdRemap.get(remote.vocabularyId) ?? remote.vocabularyId;
    if (!finalVocabIds.has(targetId)) {
      continue; // orphaned record — nothing to attach it to
    }
    if (localTrainingStateIds.has(targetId) || plannedStateVocabIds.has(targetId)) {
      trainingStatesDuplicate++;
      continue;
    }
    plannedStateVocabIds.add(targetId);
    trainingStatesToAdd.push(
      remote.id === targetId ? remote : { ...remote, id: targetId, vocabularyId: targetId },
    );
  }
  const localTrainingLogIds = new Set(local.trainingLogIds ?? []);
  const trainingLogsToAdd: TrainingLog[] = [];
  let trainingLogsDuplicate = 0;
  for (const remote of incoming.trainingLogs ?? []) {
    const targetVocabId = vocabIdRemap.get(remote.vocabularyId) ?? remote.vocabularyId;
    if (!finalVocabIds.has(targetVocabId)) {
      continue; // orphaned record — nothing to attach it to
    }
    if (localTrainingLogIds.has(remote.id)) {
      trainingLogsDuplicate++;
      continue;
    }
    localTrainingLogIds.add(remote.id);
    trainingLogsToAdd.push(
      remote.vocabularyId === targetVocabId
        ? remote
        : { ...remote, vocabularyId: targetVocabId },
    );
  }
  // The settings snapshot is restored when present — it is the one field
  // where "local wins" would defeat the purpose of a full backup.
  const settingsRestore = !!incoming.settings;

  return {
    toAdd,
    toUpdate,
    duplicates,
    invalidEntries: incoming.invalidEntries,
    appearancesToAdd,
    appearancesDuplicate,
    appearancesSkipped,
    booksToAdd,
    booksDuplicate,
    booksSkipped,
    sentencesToAdd,
    sentencesDuplicate,
    quickBookRebuild,
    mediaFilesToAdd,
    mediaFilesDuplicate,
    mediaFilesSkipped,
    attachmentsToAdd,
    attachmentsDuplicate,
    attachmentsSkipped,
    revealedTokensToAdd,
    trainingStatesToAdd,
    trainingStatesDuplicate,
    trainingLogsToAdd,
    trainingLogsDuplicate,
    settingsRestore,
    settingsSnapshot: incoming.settings ?? null,
  };
}

/**
 * Adopts an incoming record onto an existing local record: the local id (and, when the incoming term would collide with yet another local word, the local
 * normalizedTerm) are kept so unique indexes and highlight links survive.
 */
function withLocalIdentity(
  remote: Vocabulary,
  local: Vocabulary,
  localByTerm: Map<string, Vocabulary>,
): Vocabulary {
  const merged: Vocabulary = { ...remote, id: local.id };
  const termOwner = localByTerm.get(remote.normalizedTerm);
  if (termOwner && termOwner.id !== local.id) {
    merged.normalizedTerm = local.normalizedTerm;
  }
  return merged;
}

// ---------------------------------------------------------------------------
// Import (backup + atomic apply)

/** Parses + validates and computes the merge plan. Never writes to the DB. */
export async function prepareImport(jsonText: string): Promise<TransferPlan> {
  const parsed = parseTransferPayload(jsonText);
  const [localVocabulary, localAppearances, localBooks, localSentences, localMediaFileIds, localAttachmentIds, localRevealedTokenIds, localTrainingStateIds, localTrainingLogIds] =
    await Promise.all([
      dbService.getAllVocabulary(),
      dbService.getAllAppearances(),
      dbService.getAllBooks(),
      dbService.getAllSentences(),
      dbService.getAllMediaFileIds(),
      dbService.getAllAttachmentIds(),
      dbService.getAllRevealedTokenIds(),
      dbService.getAllTrainingStateIds(),
      dbService.getAllTrainingLogIds(),
    ]);
  return planTransfer(parsed, {
    vocabulary: localVocabulary,
    appearances: localAppearances,
    books: localBooks,
    sentences: localSentences,
    mediaFileIds: localMediaFileIds,
    attachmentIds: localAttachmentIds,
    revealedTokenIds: localRevealedTokenIds,
    trainingStateIds: localTrainingStateIds,
    trainingLogIds: localTrainingLogIds,
  });
}

/**
 * Writes a full backup to the `backups` store first, then applies the plan in
 * a single read-write transaction. If the transaction fails, IndexedDB rolls
 * it back — existing data is never deleted or left half-written.
 */
export async function commitImport(plan: TransferPlan): Promise<ImportResult> {
  const nothingToDo =
    plan.toAdd.length === 0 &&
    plan.toUpdate.length === 0 &&
    plan.appearancesToAdd.length === 0 &&
    plan.booksToAdd.length === 0 &&
    plan.sentencesToAdd.length === 0 &&
    plan.mediaFilesToAdd.length === 0 &&
    plan.attachmentsToAdd.length === 0 &&
    plan.revealedTokensToAdd.length === 0 &&
    plan.trainingStatesToAdd.length === 0 &&
    plan.trainingLogsToAdd.length === 0 &&
    plan.quickBookRebuild === null &&
    !plan.settingsRestore;

  if (nothingToDo) {
    return {
      added: 0,
      updated: 0,
      duplicates: plan.duplicates,
      invalidEntries: plan.invalidEntries,
      appearancesAdded: 0,
      appearancesDuplicate: plan.appearancesDuplicate,
      appearancesSkipped: plan.appearancesSkipped,
      booksAdded: 0,
      booksDuplicate: plan.booksDuplicate,
      booksSkipped: plan.booksSkipped,
      sentencesAdded: 0,
      sentencesDuplicate: plan.sentencesDuplicate,
      quickSentencesAdded: plan.quickBookRebuild?.added ?? 0,
      mediaFilesAdded: 0,
      mediaFilesDuplicate: plan.mediaFilesDuplicate,
      mediaFilesSkipped: plan.mediaFilesSkipped,
      attachmentsAdded: 0,
      attachmentsDuplicate: plan.attachmentsDuplicate,
      attachmentsSkipped: plan.attachmentsSkipped,
      revealedTokensAdded: 0,
      trainingStatesAdded: 0,
      trainingLogsAdded: 0,
      settingsRestored: false,
      backupId: null,
      backupVocabCount: 0,
      backupAppearanceCount: 0,
    };
  }

  const [backupVocabCount, backupAppearanceCount] = await Promise.all([
    dbService.countVocabulary(),
    dbService.countAppearances(),
  ]);
  const backupPayload = await dbService.exportFullBackup();
  const backup = await dbService.saveImportBackup(backupPayload, 'before-import');

  // Blobs ride in the plan as base64; decode them only once the import is
  // committed so a cancelled confirm never wastes memory.
  const mediaRows = plan.mediaFilesToAdd.map((m) => ({
    id: m.id,
    blob: base64ToBlob(m.base64, m.mimeType),
    name: m.name,
    mimeType: m.mimeType,
  }));
  const attachmentRows = plan.attachmentsToAdd.map((a) => ({
    id: a.id,
    bookId: a.bookId,
    blob: base64ToBlob(a.base64, a.mimeType),
    name: a.fileName,
    mimeType: a.mimeType,
  }));

  await dbService.applyTransferWrites(
    [...plan.toAdd, ...plan.toUpdate],
    plan.appearancesToAdd,
    plan.booksToAdd,
    plan.sentencesToAdd,
    mediaRows,
    attachmentRows,
    plan.revealedTokensToAdd,
    plan.settingsRestore && plan.settingsSnapshot ? plan.settingsSnapshot : undefined,
    plan.trainingStatesToAdd,
    plan.trainingLogsToAdd,
    plan.quickBookRebuild,
  );

  return {
    added: plan.toAdd.length,
    updated: plan.toUpdate.length,
    duplicates: plan.duplicates,
    invalidEntries: plan.invalidEntries,
    appearancesAdded: plan.appearancesToAdd.length,
    appearancesDuplicate: plan.appearancesDuplicate,
    appearancesSkipped: plan.appearancesSkipped,
    booksAdded: plan.booksToAdd.length,
    booksDuplicate: plan.booksDuplicate,
    booksSkipped: plan.booksSkipped,
    sentencesAdded: plan.sentencesToAdd.length,
    sentencesDuplicate: plan.sentencesDuplicate,
    quickSentencesAdded: plan.quickBookRebuild?.added ?? 0,
    mediaFilesAdded: plan.mediaFilesToAdd.length,
    mediaFilesDuplicate: plan.mediaFilesDuplicate,
    mediaFilesSkipped: plan.mediaFilesSkipped,
    attachmentsAdded: plan.attachmentsToAdd.length,
    attachmentsDuplicate: plan.attachmentsDuplicate,
    attachmentsSkipped: plan.attachmentsSkipped,
    revealedTokensAdded: plan.revealedTokensToAdd.length,
    trainingStatesAdded: plan.trainingStatesToAdd.length,
    trainingLogsAdded: plan.trainingLogsToAdd.length,
    settingsRestored: plan.settingsRestore,
    backupId: backup.id,
    backupVocabCount,
    backupAppearanceCount,
  };
}

// ---------------------------------------------------------------------------
// Blob coding helpers

/** Blob -> base64 (without the data-URL prefix), in 8kB-safe chunks. */
async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/** base64 -> Blob (mimeType optional). Same encoding as the browser File API. */
function base64ToBlob(base64: string, mimeType?: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mimeType || 'application/octet-stream' });
}

// ---------------------------------------------------------------------------
// Export

/**
 * Builds the JSON file used for email / share-sheet transfer, or (with
 * `fullBackup: true`) the device-loss backup file that additionally carries
 * the dictation-revealed keys and the current settings snapshot.
 */
export async function buildTransferPayload(
  options?: { fullBackup?: boolean },
): Promise<{ json: string; filename: string }> {
  const fullBackup = !!options?.fullBackup;
  const [vocabulary, appearances, books, sentences, revealedTokens, settings, trainingStates, trainingLogs] =
    await Promise.all([
      dbService.getAllVocabulary(),
      dbService.getAllAppearances(),
      dbService.getAllBooks(),
      dbService.getAllSentences(),
      fullBackup ? dbService.getAllRevealedTokens() : Promise.resolve([]),
      fullBackup ? dbService.getSettings() : Promise.resolve(null),
      dbService.getAllTrainingStates(),
      dbService.getAllTrainingLogs(),
    ]);

  // Notes + media: carry the device-stored Blobs along as base64, so the
  // receiving device gets a fully playable / viewable copy without having to
  // re-select the original file. Oversized blobs are left out individually.
  const mediaFiles: TransferMediaFile[] = [];
  const attachments: TransferAttachment[] = [];
  for (const book of books) {
    if (book.mediaStored) {
      const stored = await dbService.getMediaFile(book.id);
      if (stored) {
        const base64 = await blobToBase64(stored.blob);
        if (base64.length <= MAX_BLOB_BASE64_CHARS) {
          mediaFiles.push({
            id: book.id,
            name: stored.name,
            mimeType: stored.mimeType,
            base64,
          });
        } else {
          console.warn(
            `transfer: media file for "${book.title}" is too large to export (${base64.length} base64 chars)`,
          );
        }
      }
    }
    for (const meta of book.noteAttachments ?? []) {
      const stored = await dbService.getNoteAttachmentBlob(meta.id);
      if (!stored) continue;
      const base64 = await blobToBase64(stored.blob);
      if (base64.length > MAX_BLOB_BASE64_CHARS) {
        console.warn(
          `transfer: attachment "${meta.fileName || meta.id}" is too large to export (${base64.length} base64 chars)`,
        );
        continue;
      }
      attachments.push({
        id: meta.id,
        bookId: book.id,
        type: meta.type,
        fileName: meta.fileName,
        mimeType: stored.mimeType || meta.mimeType,
        base64,
      });
    }
  }

  const payload: TransferPayload = {
    format: TRANSFER_FORMAT,
    version: TRANSFER_VERSION,
    exportedAt: new Date().toISOString(),
    app: 'Naon',
    counts: {
      vocabulary: vocabulary.length,
      appearances: appearances.length,
      books: books.length,
      sentences: sentences.length,
      mediaFiles: mediaFiles.length,
      attachments: attachments.length,
    },
    vocabulary,
    appearances,
    books,
    sentences,
    mediaFiles,
    attachments,
    // Training progress is additive on import (local rows win), so shipping
    // it in every export is safe. Empty arrays are omitted to keep the JSON
    // compact when the user has not trained yet.
    ...(trainingStates.length > 0 ? { trainingStates } : {}),
    ...(trainingLogs.length > 0 ? { trainingLogs } : {}),
    // Full-backup-only fields: omitted entirely from regular transfers so a
    // cross-device merge never changes the receiving device's settings.
    ...(fullBackup ? { revealedTokens, settings: settings ?? undefined } : {}),
  };
  const stamp = new Date().toISOString().slice(0, 10);
  const name = fullBackup ? `naon-backup-${stamp}.json` : `naon-data-${stamp}.json`;
  return { json: JSON.stringify(payload, null, 2), filename: name };
}

// ---------------------------------------------------------------------------
// Platform sending (share sheet / mail app / file save / download)

export type SendMode = 'share-file' | 'share-text' | 'save-file' | 'download' | 'cancelled';

interface ShareNavigator {
  canShare?: (data: unknown) => boolean;
  share?: (data: unknown) => Promise<void>;
}

interface SaveFileBridge {
  postMessage: (message: { name: string; content: string }) => void;
}

function mailtoHref(filename: string): string {
  const subject = encodeURIComponent('Naon vocabulary data');
  const body = encodeURIComponent(
    [
      'Please attach the Naon vocabulary data (JSON) to this email and send it.',
      '',
      `Attachment filename: ${filename}`,
      'If your mail app cannot attach it, attach the saved file manually.',
    ].join('\n'),
  );
  return `mailto:?subject=${subject}&body=${body}`;
}

/**
 * Hands the export to the platform, trying the best option first:
 *  1. share sheet with the file attached (Android -> Gmail / メール apps)
 *  2. macOS shell save panel + default mail app draft
 *  3. share sheet with the JSON as text (last resort before downloading)
 *  4. plain browser download
 */
/**
 * Writes a JSON export to the native cache in small pieces.
 *
 * A single Filesystem.writeFile({ data: json }) call sends the whole string
 * through Capacitor's bridge; Android's native JSObject parser then tries to
 * allocate a second copy of it. Large exports (media attachments encoded as
 * base64) therefore crashed with OutOfMemoryError before the share sheet
 * opened. appendFile keeps each bridge message small.
 */
async function writeNativeCacheFile(filename: string, content: string): Promise<string> {
  const write = async (data: string, append: boolean): Promise<string | null> => {
    if (!append) {
      const result = await Filesystem.writeFile({
        path: filename,
        data,
        directory: Directory.Cache,
        encoding: Encoding.UTF8,
      });
      return result.uri;
    }
    await Filesystem.appendFile({
      path: filename,
      data,
      directory: Directory.Cache,
      encoding: Encoding.UTF8,
    });
    return null;
  };

  if (content.length === 0) return (await write('', false)) ?? '';
  let uri = '';
  for (let offset = 0; offset < content.length; offset += NATIVE_WRITE_CHUNK_CHARS) {
    const chunk = content.slice(offset, offset + NATIVE_WRITE_CHUNK_CHARS);
    const nextUri = await write(chunk, offset > 0);
    if (nextUri) uri = nextUri;
  }
  return uri;
}

export async function sendTransferFile(json: string, filename: string): Promise<SendMode> {
  const nav = navigator as unknown as ShareNavigator;

  // Native Android/iOS shell (Capacitor): the WebView's Web Share API cannot
  // attach files, so write the JSON to the shareable cache dir and hand the
  // file:// URI to the native share sheet. Gmail/メール apps then receive a
  // real attachment.
  if (Capacitor.isNativePlatform()) {
    try {
      const uri = await writeNativeCacheFile(filename, json);
      await NativeShare.share({
        title: 'Naon vocabulary data',
        text: 'Naon vocabulary data. Pick your mail app and send it to the other device.',
        files: [uri],
        dialogTitle: 'Choose how to send',
      });
      return 'share-file';
    } catch (error) {
      const err = error as { name?: string; message?: string } | null;
      const detail = err?.message || String(error ?? '');
      if (err?.name === 'AbortError' || /cancel/i.test(detail)) return 'cancelled';
      // A huge Web Share/File fallback would copy the same JSON again and can
      // crash the Android app. Only use the web paths for small payloads.
      if (json.length > MAX_NATIVE_FALLBACK_CHARS) {
        throw new Error(
          'The export is too large to share on this device. Your data is unchanged. Try again after reducing the export size, or use a computer to copy the JSON file.',
        );
      }
      // Otherwise fall through to the web fallbacks below.
    }
  }

  const file = new File([json], filename, { type: 'application/json' });
  if (typeof nav.canShare === 'function' && typeof nav.share === 'function') {
    if (nav.canShare({ files: [file] })) {
      try {
        await nav.share({
          files: [file],
          title: 'Naon vocabulary data',
          text: 'Naon vocabulary data. Pick your mail app and send it to the other device.',
        });
        return 'share-file';
      } catch (error) {
        if ((error as { name?: string } | null)?.name === 'AbortError') return 'cancelled';
        // Otherwise fall through to the next option.
      }
    }
  }

  // macOS desktop shell: native save panel, then open the default mail app.
  const bridge = (window as unknown as { webkit?: { messageHandlers?: { saveFile?: SaveFileBridge } } })
    .webkit?.messageHandlers?.saveFile;
  if (bridge) {
    bridge.postMessage({ name: filename, content: json });
    window.location.href = mailtoHref(filename);
    return 'save-file';
  }

  // Text-only share (JSON ends up in the email body — fine for small sets).
  if (typeof nav.share === 'function') {
    try {
      await nav.share({ title: filename, text: json });
      return 'share-text';
    } catch (error) {
      if ((error as { name?: string } | null)?.name === 'AbortError') return 'cancelled';
    }
  }

  // Browser download fallback.
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
  window.location.href = mailtoHref(filename);
  return 'download';
}
