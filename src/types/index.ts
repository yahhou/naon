export type ReadingMode = 'focus' | 'context';

export type VocabularyStatus = 'new' | 'learning' | 'familiar' | 'mastered';

export type VocabularyType = 'word' | 'continuous' | 'discontinuous';

export interface ExpressionToken {
  normalizedWord: string;
  originalWord?: string;
  tokenIndex: number;
  positionInSentence?: number;
}

export interface SourceBookRef {
  bookId: string;
  bookTitle: string;
  firstEncounteredAt: number;
  count: number;
}

/**
 * One meaning of a term. The same spelling can carry several senses, each
 * keeping its own source sentence (the context it was saved from).
 */
export interface VocabularySense {
  id: string;
  meaning: string;
  sourceSentence?: string;      // Sentence this sense was saved from
  sourceSentenceIndex?: number;
  sourceBookId?: string;
  sourceBookTitle?: string;
  createdAt: number;
}

export interface Vocabulary {
  id: string;
  term: string;               // canonical search term or base expression e.g. "keep going" or "haggard"
  normalizedTerm: string;     // lowercase, trimmed
  type: VocabularyType;
  displayExpression?: string; // e.g. "keep ... going" for discontinuous, or "take it for granted"
  tokens?: ExpressionToken[]; // Constituent tokens for discontinuous expressions
  meaning: string;            // Japanese meaning (kept in sync with senses[0])
  senses?: VocabularySense[]; // All meanings of this spelling (senses[0] == meaning)
  ipa?: string;               // International Phonetic Alphabet
  explanation?: string;       // Usage/definition
  encounterPlace?: string;    // Where the expression was encountered (book, film, conversation, ...)
  status: VocabularyStatus;
  inflections?: string[];     // Alternative or inflected forms e.g. ["kept ... going"]
  createdAt: number;
  updatedAt: number;
  sourceBooks: SourceBookRef[];
  sourceSentence?: string;       // Sentence the term was extracted from (context at save time)
  sourceSentenceIndex?: number;  // Index of that sentence within its book
  appearanceCount: number;
  maxGap?: number;            // Max intervening words for discontinuous expressions (default: 5)
  /** Correct test answers known on any device (synced max, never decreases).
   *  Combined with the test history when grades (A-E) are computed. */
  testCorrectCount?: number;
}

export interface Appearance {
  id: string;
  vocabularyId: string;
  bookId: string;
  bookTitle: string;
  sentenceIndex: number;
  sentenceText: string;
  timestamp: number;
}

export type BookCategory = 'book' | 'article' | 'text' | 'note' | 'video' | 'audio';

/** An image / audio / video file attached to a NOTE. The Blob lives in the
 *  `attachments` store keyed by this id — only the metadata travels on the
 *  Book record (same pattern as media files). */
export interface NoteAttachment {
  id: string;
  type: 'image' | 'audio' | 'video';
  fileName?: string;
  mimeType?: string;
  size?: number;
  createdAt: number;
  /** Page this attachment belongs to (legacy rows: undefined = page 0). */
  page?: number;
}

/** Reading categories (text-based) vs. media-learning categories. */
export type MediaCategory = 'video' | 'audio';

export interface Book {
  id: string;
  title: string;
  author: string;
  totalSentences: number;
  currentSentenceIndex: number;
  readSentenceCount: number;
  createdAt: number;
  lastReadAt: number;
  fileType: 'txt' | 'pdf' | 'video' | 'audio';
  /** Reading category shown in the Library filters (optional for legacy DB rows). */
  category?: BookCategory;
  fileSize?: number;
  coverAccent?: string;
  /** Media-learning items reference the media file on the user's device.
   *  We never copy the file into the DB: it is re-selected on each play
   *  session and matched against these fields so the memory stays small. */
  mediaFileName?: string;
  mediaMimeType?: string;
  mediaFileLastModified?: number;
  /** Precise playback position in seconds, saved when the media player view
   *  unmounts so playback resumes exactly where the user paused it. */
  mediaPosition?: number;
  /** True once the media file Blob is stored inside the DB (auto-plays
   *  without re-selecting the file). */
  mediaStored?: boolean;
  /** Notes only: ordered attachments (images / audio / video) shown at the
   *  top of the note in the Reader. Blobs live in the `attachments` store. */
  noteAttachments?: NoteAttachment[];
  /** Any book: an audio file for listening while reading. The Blob lives in
   *  the `mediaFiles` store under `audio_<bookId>`. */
  audioFileName?: string;
  audioMimeType?: string;
  /** Playback seconds (seconds, sorted) marked with Shift as "did not catch".
   *  Z jumps back to the last one. */
  audioMarks?: number[];
}

export interface Sentence {
  id: string;
  bookId: string;
  index: number;
  text: string;
  paragraphIndex: number;
  /** Notes only: page the sentence belongs to (legacy: undefined = 0). */
  pageIndex?: number;
  /** Media-learning sync: cue start/end in seconds (subtitle formats).
   *  Undefined for plain-text scripts (no time sync). */
  startTime?: number;
  endTime?: number;
}

export interface ReadingSettings {
  theme: 'light' | 'sepia' | 'dark';
  readingMode: ReadingMode;
  fontFamily: 'serif' | 'merriweather' | 'sans';
  fontSize: number; // in px: 18 - 36
  lineHeight: number; // 1.5 - 2.4
  letterSpacing: number; // -0.02 to 0.05
  // Colors are fixed by app design, not user settings: saved words are yellow
  // (see InteractiveSentence).
  popupTrigger: 'hover' | 'click';
  bridgeLineStyle: 'always' | 'hover' | 'subtle';
  enableTTS: boolean;
  ttsSpeed: number; // 0.8 - 1.2
  keyboardShortcutsEnabled: boolean;
  autoSaveProgress: boolean;
  /** Seconds moved by Z (back) and X (forward) in the Reader's audio bar. */
  audioSeekStep: number; // 0.5 - 10
}

// ===================== Training (review scheduling & history) =====================

/** Result of one review answer. */
export type TrainingResult = 'remembered' | 'forgotten';

/**
 * Per-vocabulary aggregate training state. Kept in its OWN object store
 * (`trainingStates`, keyed by the vocabulary id) so the Vocabulary records
 * themselves are never modified — existing data, backup payloads and the
 * Vocabulary card flow are untouched by this feature. The state is fully
 * derivable from the logs; storing it separately lets the scheduler and
 * Status view aggregate without replaying the whole history.
 */
export interface TrainingState {
  id: string;              // == vocabularyId
  vocabularyId: string;
  rememberedCount: number;
  forgottenCount: number;
  /** Consecutive remembered answers; reset to 0 on a forgotten answer. */
  streak: number;
  /** Distinct local calendar days covered by the current streak (counted
   *  since rows written by this feature version; legacy rows omit it).
   *  Mastering requires the streak to span multiple days — hammering 3
   *  remembered answers in one sitting never masters a word. */
  streakDays?: number;
  lastReviewedAt?: number;
  lastResult?: TrainingResult;
  /** Epoch ms when this card should be served again. 0 = due immediately
   *  (never trained yet). */
  nextReviewAt: number;
  createdAt: number;
  updatedAt: number;
}

/** Which mode produced an answer. Missing = 'regular' (legacy rows). */
export type TrainingLogMode = 'regular' | 'mastered' | 'test';

/** One training answer. Append-only history; ids are unique. */
export interface TrainingLog {
  id: string;
  vocabularyId: string;
  result: TrainingResult;
  reviewedAt: number;
  /** Mode that produced this answer (absent on legacy rows = regular). */
  mode?: TrainingLogMode;
  /** Test mode only: question format (choice / fill / order / spell). */
  format?: 'choice' | 'fill' | 'order' | 'spell';
  /** Test mode only: id of the wrong meaning the user picked. */
  pickedVocabularyId?: string;
  /** Test mode only: the word's normalized term. It is the same on every
   *  device (unlike vocabularyId), so synced test grades match across devices. */
  normalizedTerm?: string;
}

export interface DictionaryEntry {
  term: string;
  lemma: string;
  pos: string;
  ipa: string;
  meaning: string;
  explanation?: string;
}
