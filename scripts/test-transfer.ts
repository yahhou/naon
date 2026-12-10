// Unit tests for the email-transfer logic (src/services/transfer.ts).
//
// Run with: npx tsx scripts/test-transfer.ts
//
// Only the pure functions are exercised here (parsing / validation / merge
// planning); the IndexedDB writes in commitImport() are thin wrappers covered
// by the manual verification described with this change.

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  TRANSFER_FORMAT,
  TRANSFER_VERSION,
  parseTransferPayload,
  planTransfer,
  sanitizeAppearance,
  sanitizeBook,
  sanitizeReadingSettings,
  sanitizeRevealedTokenRow,
  sanitizeSentence,
  sanitizeTransferAttachment,
  sanitizeTransferMedia,
  sanitizeVocabulary,
} from '../src/services/transfer';
import { Appearance, Book, Sentence, Vocabulary } from '../src/types';

// ---------------------------------------------------------------------------
// Fixtures

function makeVocab(overrides: Partial<Vocabulary> = {}): Vocabulary {
  return {
    id: 'vocab_1',
    term: 'haggard',
    normalizedTerm: 'haggard',
    type: 'word',
    meaning: 'やつれた、憔悴した',
    status: 'new',
    createdAt: 1000,
    updatedAt: 1000,
    sourceBooks: [],
    appearanceCount: 1,
    ...overrides,
  };
}

function makeAppearance(overrides: Partial<Appearance> = {}): Appearance {
  return {
    id: 'app_1',
    vocabularyId: 'vocab_1',
    bookId: 'book_1',
    bookTitle: 'Sample Book',
    sentenceIndex: 3,
    sentenceText: 'He looked haggard after the long journey.',
    timestamp: 1500,
    ...overrides,
  };
}

function makePayload(vocabulary: unknown[], appearances: unknown[] = []): string {
  return JSON.stringify({
    format: TRANSFER_FORMAT,
    version: TRANSFER_VERSION,
    exportedAt: new Date().toISOString(),
    app: 'Naon',
    counts: { vocabulary: vocabulary.length, appearances: appearances.length },
    vocabulary,
    appearances,
  });
}

// ---------------------------------------------------------------------------
// sanitizeVocabulary

test('sanitizeVocabulary keeps a valid record intact', () => {
  const vocab = sanitizeVocabulary(makeVocab());
  assert.ok(vocab);
  assert.equal(vocab.id, 'vocab_1');
  assert.equal(vocab.term, 'haggard');
  assert.equal(vocab.meaning, 'やつれた、憔悴した');
  assert.equal(vocab.createdAt, 1000);
  assert.equal(vocab.updatedAt, 1000);
});

test('sanitizeVocabulary rejects records without identity', () => {
  assert.equal(sanitizeVocabulary(null), null);
  assert.equal(sanitizeVocabulary('haggard'), null);
  assert.equal(sanitizeVocabulary({}), null);
  assert.equal(sanitizeVocabulary({ id: '', term: 'x', meaning: 'y' }), null);
  assert.equal(sanitizeVocabulary({ id: 'a', term: '   ', meaning: 'y' }), null);
  assert.equal(sanitizeVocabulary({ id: 'a', term: 'x', meaning: 42 }), null);
});

test('sanitizeVocabulary normalizes defaults instead of crashing', () => {
  const vocab = sanitizeVocabulary({ id: 'a', term: 'Keep Going', meaning: '' });
  assert.ok(vocab);
  assert.equal(vocab.normalizedTerm, 'keep going');
  assert.equal(vocab.status, 'new');
  assert.equal(vocab.type, 'word');
  assert.equal(vocab.appearanceCount, 1);
  assert.deepEqual(vocab.sourceBooks, []);
  assert.ok(vocab.createdAt > 0);
  assert.ok(vocab.updatedAt >= vocab.createdAt);
});

test('sanitizeVocabulary never lets updatedAt fall before createdAt', () => {
  const vocab = sanitizeVocabulary(
    makeVocab({ createdAt: 5000, updatedAt: 100 }),
  );
  assert.ok(vocab);
  assert.equal(vocab.updatedAt, 5000);
});

test('sanitizeVocabulary ignores fields from removed features', () => {
  const vocab = sanitizeVocabulary({
    ...makeVocab(),
    personalNote: 'メモ',
    fontColor: '#123456',
    meaningHighlights: [{ start: 0, end: 2, color: '#123456' }],
  });
  assert.ok(vocab);
  assert.equal('personalNote' in vocab, false);
  assert.equal('fontColor' in vocab, false);
  assert.equal('meaningHighlights' in vocab, false);
});

// ---------------------------------------------------------------------------
// sanitizeAppearance

test('sanitizeAppearance keeps a valid record and rejects broken ones', () => {
  const app = sanitizeAppearance(makeAppearance());
  assert.ok(app);
  assert.equal(app.vocabularyId, 'vocab_1');

  assert.equal(sanitizeAppearance(null), null);
  assert.equal(sanitizeAppearance({ id: 'x' }), null);
  assert.equal(
    sanitizeAppearance({ id: 'x', vocabularyId: 'v', bookTitle: 5 }),
    null,
  );
});

// ---------------------------------------------------------------------------
// parseTransferPayload

test('parses a well-formed transfer file', () => {
  const parsed = parseTransferPayload(
    makePayload([makeVocab(), makeVocab({ id: 'vocab_2', term: 'keep going', normalizedTerm: 'keep going' })], [makeAppearance()]),
  );
  assert.equal(parsed.vocabulary.length, 2);
  assert.equal(parsed.appearances.length, 1);
  assert.equal(parsed.invalidEntries, 0);
  assert.equal(parsed.sourceFormat, 'transfer');
});

test('accepts the existing full-backup format too', () => {
  const parsed = parseTransferPayload(
    JSON.stringify({ version: 1, exportedAt: 'x', vocabulary: [makeVocab()], appearances: [] }),
  );
  assert.equal(parsed.sourceFormat, 'backup');
  assert.equal(parsed.vocabulary.length, 1);
});

test('rejects corrupt or foreign files with clear error messages', () => {
  assert.throws(() => parseTransferPayload(''), /empty/);
  assert.throws(() => parseTransferPayload('{not json'), /valid JSON/);
  assert.throws(() => parseTransferPayload('[1,2,3]'), /not a Naon transfer file/);
  assert.throws(() => parseTransferPayload('{"foo": 1}'), /not a Naon transfer file/);
  assert.throws(() => parseTransferPayload(JSON.stringify({ format: TRANSFER_FORMAT })), /vocabulary/);
  assert.throws(() => parseTransferPayload(makePayload([{}, {}, 'junk'])), /valid vocabulary/);
});

test('rejects files from a newer app version', () => {
  assert.throws(
    () =>
      parseTransferPayload(
        JSON.stringify({ format: TRANSFER_FORMAT, version: TRANSFER_VERSION + 1, vocabulary: [makeVocab()] }),
      ),
    /newer version/,
  );
});

test('still accepts legacy pre-rename exports (yomerun-transfer)', () => {
  const parsed = parseTransferPayload(
    JSON.stringify({
      format: 'yomerun-transfer',
      version: 1,
      exportedAt: new Date().toISOString(),
      app: 'Yomerun',
      counts: { vocabulary: 1, appearances: 0 },
      vocabulary: [makeVocab()],
      appearances: [],
    }),
  );
  assert.equal(parsed.sourceFormat, 'transfer');
  assert.equal(parsed.vocabulary.length, 1);
});

test('drops invalid and duplicate records instead of failing the file', () => {
  const parsed = parseTransferPayload(
    makePayload(
      [
        makeVocab(),
        makeVocab(), // duplicate id inside the same file
        { id: 'broken' }, // missing term/meaning
        makeVocab({ id: 'vocab_3', term: 'somber', normalizedTerm: 'somber' }),
      ],
      [makeAppearance(), makeAppearance()], // duplicate appearance id
    ),
  );
  assert.equal(parsed.vocabulary.length, 2);
  assert.equal(parsed.appearances.length, 1);
  assert.equal(parsed.invalidEntries, 3);
});

// ---------------------------------------------------------------------------
// planTransfer (merge / duplicate handling)

test('plan: brand-new records are added', () => {
  const plan = planTransfer(
    { vocabulary: [makeVocab(), makeVocab({ id: 'vocab_2', term: 'keep going', normalizedTerm: 'keep going' })], appearances: [makeAppearance()], invalidEntries: 0 },
    { vocabulary: [], appearances: [] },
  );
  assert.equal(plan.toAdd.length, 2);
  assert.equal(plan.toUpdate.length, 0);
  assert.equal(plan.duplicates, 0);
  assert.equal(plan.appearancesToAdd.length, 1);
});

test('plan: identical records (same id) count as duplicates', () => {
  const plan = planTransfer(
    { vocabulary: [makeVocab()], appearances: [makeAppearance()], invalidEntries: 0 },
    { vocabulary: [makeVocab()], appearances: [makeAppearance()] },
  );
  assert.equal(plan.toAdd.length, 0);
  assert.equal(plan.toUpdate.length, 0);
  assert.equal(plan.duplicates, 1);
  assert.equal(plan.appearancesToAdd.length, 0);
  assert.equal(plan.appearancesDuplicate, 1);
});

test('plan: same word with a different device id merges by normalizedTerm and keeps the local id', () => {
  // Android and Mac both saved "haggard", so the ids differ but the term matches.
  const local = makeVocab({ id: 'local_id', status: 'learning', appearanceCount: 3 });
  const remote = makeVocab({ id: 'remote_id', meaning: 'やつれた(更新版)', updatedAt: 9000 });
  const plan = planTransfer(
    { vocabulary: [remote], appearances: [], invalidEntries: 0 },
    { vocabulary: [local], appearances: [] },
  );
  assert.equal(plan.toAdd.length, 0);
  assert.equal(plan.toUpdate.length, 1);
  assert.equal(plan.duplicates, 0);
  // Local id preserved so existing highlight links survive.
  assert.equal(plan.toUpdate[0].id, 'local_id');
  assert.equal(plan.toUpdate[0].meaning, 'やつれた(更新版)');
  assert.equal(plan.toUpdate[0].updatedAt, 9000);
});

test('plan: an older remote copy never overwrites the local one', () => {
  const local = makeVocab({ updatedAt: 9000, meaning: '新しい意味' });
  const remote = makeVocab({ id: 'remote_id', updatedAt: 1000, meaning: '古い意味' });
  const plan = planTransfer(
    { vocabulary: [remote], appearances: [], invalidEntries: 0 },
    { vocabulary: [local], appearances: [] },
  );
  assert.equal(plan.toUpdate.length, 0);
  assert.equal(plan.duplicates, 1);
});

test('plan: two incoming records for the same term do not double-add', () => {
  // Older duplicate: first wins (added), second is a duplicate.
  const older = planTransfer(
    {
      vocabulary: [makeVocab({ id: 'r_a', updatedAt: 9000 }), makeVocab({ id: 'r_b', updatedAt: 8000 })],
      appearances: [],
      invalidEntries: 0,
    },
    { vocabulary: [], appearances: [] },
  );
  assert.equal(older.toAdd.length, 1);
  assert.equal(older.toUpdate.length, 0);
  assert.equal(older.duplicates, 1);

  // Newer duplicate: first wins (added), second updates it in place.
  const newer = planTransfer(
    {
      vocabulary: [makeVocab({ id: 'r_a', updatedAt: 1000 }), makeVocab({ id: 'r_b', updatedAt: 9000 })],
      appearances: [],
      invalidEntries: 0,
    },
    { vocabulary: [], appearances: [] },
  );
  assert.equal(newer.toAdd.length, 1);
  assert.equal(newer.toUpdate.length, 1);
  // The update keeps the first record's id, so it overwrites instead of duplicating.
  assert.equal(newer.toUpdate[0].id, 'r_a');
});

test('plan: an update that would collide with another local term keeps the local normalizedTerm', () => {
  const localKeepGoing = makeVocab({ id: 'local_keep', term: 'keep going', normalizedTerm: 'keep going' });
  const localHaggard = makeVocab({ id: 'local_haggard', updatedAt: 100 });
  // Remote re-uses the local_haggard id but claims the "keep going" term.
  const remote = makeVocab({ id: 'local_haggard', term: 'keep going', normalizedTerm: 'keep going', updatedAt: 9999 });
  const plan = planTransfer(
    { vocabulary: [remote], appearances: [], invalidEntries: 0 },
    { vocabulary: [localKeepGoing, localHaggard], appearances: [] },
  );
  assert.equal(plan.toUpdate.length, 1);
  // Keeping the local term avoids breaking the unique normalizedTerm index.
  assert.equal(plan.toUpdate[0].normalizedTerm, 'haggard');
});

test('plan: orphaned appearances are skipped, not imported', () => {
  const plan = planTransfer(
    {
      vocabulary: [makeVocab({ id: 'vocab_9', term: 'ghost', normalizedTerm: 'ghost' })],
      appearances: [makeAppearance({ id: 'app_orphan', vocabularyId: 'not_imported' })],
      invalidEntries: 0,
    },
    { vocabulary: [], appearances: [] },
  );
  assert.equal(plan.appearancesToAdd.length, 0);
  assert.equal(plan.appearancesSkipped, 1);
});

test('plan: imported vocabulary supports the appearance of a newly added record', () => {
  const plan = planTransfer(
    {
      vocabulary: [makeVocab()],
      appearances: [makeAppearance({ id: 'app_new' })],
      invalidEntries: 0,
    },
    { vocabulary: [], appearances: [] },
  );
  assert.equal(plan.appearancesToAdd.length, 1);
  assert.equal(plan.appearancesSkipped, 0);
});

test('plan: local data is never mutated by planning', () => {
  const local = makeVocab({ id: 'local_id', updatedAt: 100 });
  const localSnapshot = JSON.parse(JSON.stringify(local));
  const remote = makeVocab({ id: 'remote_id', updatedAt: 9999, meaning: '更新' });
  planTransfer(
    { vocabulary: [remote], appearances: [], invalidEntries: 0 },
    { vocabulary: [local], appearances: [] },
  );
  assert.deepEqual(local, localSnapshot);
});

test('plan: books are added only when their sentences exist in the file', () => {
  const book = { id: 'book_1', title: 'Test Book', author: '', totalSentences: 2, currentSentenceIndex: 1, readSentenceCount: 2, createdAt: 100, lastReadAt: 200, fileType: 'pdf' as const };
  const sentences = [
    { id: 'book_1_s_0', bookId: 'book_1', index: 0, text: 'First sentence.', paragraphIndex: 0 },
    { id: 'book_1_s_1', bookId: 'book_1', index: 1, text: 'Second sentence.', paragraphIndex: 1 },
  ];

  // With sentences: the book is planned for add, sentence by sentence.
  const withText = planTransfer(
    { vocabulary: [], appearances: [], invalidEntries: 0, books: [book], sentences },
    { vocabulary: [], appearances: [] },
  );
  assert.equal(withText.booksToAdd.length, 1);
  assert.equal(withText.sentencesToAdd.length, 2);

  // Without sentences: the same book would create an empty reader -> skipped.
  const withoutText = planTransfer(
    { vocabulary: [], appearances: [], invalidEntries: 0, books: [book], sentences: [] },
    { vocabulary: [], appearances: [] },
  );
  assert.equal(withoutText.booksToAdd.length, 0);
  assert.equal(withoutText.booksSkipped, 1);
});

test('plan: existing books and their sentences are never overwritten', () => {
  const book = { id: 'book_1', title: 'Renamed on Mac', author: '', totalSentences: 1, currentSentenceIndex: 0, readSentenceCount: 0, createdAt: 100, lastReadAt: 100, fileType: 'txt' as const };
  const localBook = { ...book, title: 'Local Title', currentSentenceIndex: 1, readSentenceCount: 1, lastReadAt: 999 };
  const sentence = { id: 'book_1_s_0', bookId: 'book_1', index: 0, text: 'Same sentence text.', paragraphIndex: 0 };
  const plan = planTransfer(
    { vocabulary: [], appearances: [], invalidEntries: 0, books: [book], sentences: [sentence] },
    { vocabulary: [], appearances: [], books: [localBook], sentences: [sentence] },
  );
  assert.equal(plan.booksToAdd.length, 0);
  assert.equal(plan.booksDuplicate, 1);
  assert.equal(plan.sentencesToAdd.length, 0);
  assert.equal(plan.sentencesDuplicate, 1);

  // Missing sentence of an existing book is filled in without touching progress.
  const missingSentence = { id: 'book_1_s_1', bookId: 'book_1', index: 1, text: 'Later sentence.', paragraphIndex: 0 };
  const fill = planTransfer(
    { vocabulary: [], appearances: [], invalidEntries: 0, books: [book], sentences: [sentence, missingSentence] },
    { vocabulary: [], appearances: [], books: [localBook], sentences: [sentence] },
  );
  assert.equal(fill.booksToAdd.length, 0);
  assert.equal(fill.sentencesToAdd.length, 1);
  assert.equal(fill.sentencesToAdd[0].id, 'book_1_s_1');
});
// ---------------------------------------------------------------------------
// Newer tests below.

test('sanitizeSentence keeps the note page index (paged text data)', () => {
  const sentence = sanitizeSentence(
    { id: 'n_s_0', bookId: 'note_1', index: 0, text: 'Page text.', paragraphIndex: 0, pageIndex: 2 },
    new Set(['note_1']),
  );
  assert.ok(sentence);
  assert.equal(sentence.pageIndex, 2);

  const noPage = sanitizeSentence(
    { id: 'n_s_1', bookId: 'note_1', index: 1, text: 'No page.', paragraphIndex: 0 },
    new Set(['note_1']),
  );
  assert.equal(noPage?.pageIndex, undefined);
});

test('sanitizeBook keeps note category, stored-media flag and attachment metadata', () => {
  const note = sanitizeBook({
    id: 'note_1',
    title: 'My Note',
    author: '',
    totalSentences: 1,
    currentSentenceIndex: 0,
    readSentenceCount: 0,
    createdAt: 100,
    lastReadAt: 100,
    fileType: 'txt',
    category: 'note',
    mediaStored: true,
    mediaPosition: 12.5,
    noteAttachments: [
      { id: 'att_1', type: 'image', fileName: 'shot.png', mimeType: 'image/png', size: 12, createdAt: 5, page: 1 },
      { id: '', type: 'video' },
      { id: 'att_2', type: 'drink' },
    ],
  });
  assert.ok(note);
  assert.equal(note.category, 'note');
  assert.equal(note.mediaStored, true);
  assert.equal(note.mediaPosition, 12.5);
  assert.equal(note.noteAttachments?.length, 1);
  assert.equal(note.noteAttachments?.[0].id, 'att_1');
  assert.equal(note.noteAttachments?.[0].page, 1);
});

test('sanitizeTransferMedia / sanitizeTransferAttachment validate base64 payloads', () => {
  const media = sanitizeTransferMedia({ id: 'book_1', name: 'clip.mp4', mimeType: 'video/mp4', base64: 'SGVsbG8=' });
  assert.ok(media);
  assert.equal(media.mimeType, 'video/mp4');

  assert.equal(sanitizeTransferMedia({ id: 'book_1', base64: 'not+valid!' }), null);
  assert.equal(sanitizeTransferMedia({ id: 'book_1', base64: '' }), null);
  assert.equal(sanitizeTransferMedia({ id: '', base64: 'SGVsbG8=' }), null);

  const attachment = sanitizeTransferAttachment({
    id: 'att_1',
    bookId: 'note_1',
    type: 'image',
    fileName: 'shot.png',
    mimeType: 'image/png',
    base64: 'aGVsbG8=',
  });
  assert.ok(attachment);
  assert.equal(attachment.bookId, 'note_1');
  assert.equal(attachment.type, 'image');
  assert.equal(attachment.base64, 'aGVsbG8=');

  assert.equal(sanitizeTransferAttachment({ id: 'att_1', base64: 'not base64!' }), null);
});

test('parseTransferPayload carries media + attachment blobs through', () => {
  const payload = JSON.stringify({
    format: TRANSFER_FORMAT,
    version: TRANSFER_VERSION,
    exportedAt: new Date().toISOString(),
    app: 'Naon',
    counts: { vocabulary: 1, appearances: 0, books: 0, sentences: 0, mediaFiles: 1, attachments: 1 },
    vocabulary: [makeVocab()],
    appearances: [],
    mediaFiles: [
      { id: 'book_1', name: 'clip.mp4', mimeType: 'video/mp4', base64: 'SGVsbG8=' },
      { id: 'book_2', base64: 'not base64!' },
    ],
    attachments: [
      { id: 'att_1', bookId: 'note_1', type: 'image', base64: 'aGVsbG8=' },
      { id: 'att_1', bookId: 'note_1', type: 'image', base64: 'aGVsbG8=' },
    ],
  });
  const parsed = parseTransferPayload(payload);
  assert.equal(parsed.mediaFiles.length, 1);
  assert.equal(parsed.mediaFiles[0].base64, 'SGVsbG8=');
  assert.equal(parsed.attachments.length, 1);
  assert.equal(parsed.attachments[0].id, 'att_1');
  assert.equal(parsed.invalidEntries, 2);
});

test('plan: media + attachments ride with planned (added) books', () => {
  const book = { id: 'book_1', title: 'With Media', author: '', totalSentences: 1, currentSentenceIndex: 0, readSentenceCount: 0, createdAt: 100, lastReadAt: 100, fileType: 'video' as const, mediaStored: true };
  const sentence = { id: 'book_1_s_0', bookId: 'book_1', index: 0, text: 'Hello there.', paragraphIndex: 0 };

  const plan = planTransfer(
    {
      vocabulary: [], appearances: [], invalidEntries: 0,
      books: [book], sentences: [sentence],
      mediaFiles: [{ id: 'book_1', mimeType: 'video/mp4', base64: 'SGVsbG8=' }],
      attachments: [{ id: 'att_1', bookId: 'book_1', type: 'image', base64: 'aGVsbG8=' }],
    },
    { vocabulary: [], appearances: [] },
  );
  assert.equal(plan.booksToAdd.length, 1);
  assert.equal(plan.mediaFilesToAdd.length, 1);
  assert.equal(plan.mediaFilesToAdd[0].id, 'book_1');
  assert.equal(plan.attachmentsToAdd.length, 1);
});

test('plan: media/attachments for an unknown book are skipped', () => {
  const mediaOrphan = planTransfer(
    { vocabulary: [], appearances: [], invalidEntries: 0, mediaFiles: [{ id: 'book_x', base64: 'SGVsbG8=' }] },
    { vocabulary: [], appearances: [] },
  );
  assert.equal(mediaOrphan.mediaFilesToAdd.length, 0);
  assert.equal(mediaOrphan.mediaFilesSkipped, 1);

  const attachmentOrphan = planTransfer(
    { vocabulary: [], appearances: [], invalidEntries: 0, attachments: [{ id: 'att_x', bookId: 'book_x', base64: 'aGVsbG8=' }] },
    { vocabulary: [], appearances: [] },
  );
  assert.equal(attachmentOrphan.attachmentsToAdd.length, 0);
  assert.equal(attachmentOrphan.attachmentsSkipped, 1);
});

test('plan: media is re-keyed on title-matched books and never overwrites a local file', () => {
  const localBook = { id: 'book_mac', title: 'A Tale', author: '', totalSentences: 1, currentSentenceIndex: 0, readSentenceCount: 0, createdAt: 100, lastReadAt: 100, fileType: 'video' as const };
  const androidBook = { id: 'book_android', title: 'A Tale', author: '', totalSentences: 1, currentSentenceIndex: 0, readSentenceCount: 0, createdAt: 200, lastReadAt: 200, fileType: 'video' as const };
  const sentence = { id: 'book_android_s_0', bookId: 'book_android', index: 0, text: 'Same words.', paragraphIndex: 0 };
  const localSentence = { id: 'book_mac_s_0', bookId: 'book_mac', index: 0, text: 'Same words.', paragraphIndex: 0 };

  const plan = planTransfer(
    {
      vocabulary: [], appearances: [], invalidEntries: 0,
      books: [androidBook], sentences: [sentence],
      mediaFiles: [{ id: 'book_android', base64: 'SGVsbG8=' }],
      attachments: [{ id: 'att_d1', bookId: 'book_android', base64: 'aGVsbG8=' }],
    },
    { vocabulary: [], appearances: [], books: [localBook], sentences: [localSentence], mediaFileIds: [] },
  );
  assert.equal(plan.booksToAdd.length, 0, 'the same work is reused locally');
  assert.equal(plan.mediaFilesToAdd.length, 1);
  assert.equal(plan.mediaFilesToAdd[0].id, 'book_mac');
  assert.equal(plan.attachmentsToAdd.length, 0);
  assert.equal(plan.attachmentsSkipped, 1);

  const dupPlan = planTransfer(
    {
      vocabulary: [], appearances: [], invalidEntries: 0,
      books: [androidBook], sentences: [sentence],
      mediaFiles: [{ id: 'book_android', base64: 'SGVsbG8=' }],
    },
    { vocabulary: [], appearances: [], books: [localBook], sentences: [localSentence], mediaFileIds: ['book_mac'] },
  );
  assert.equal(dupPlan.mediaFilesToAdd.length, 0);
  assert.equal(dupPlan.mediaFilesDuplicate, 1);
});

// ---------------------------------------------------------------------------
// Full backup (device-loss): revealed keys + settings snapshot

test('sanitizeRevealedTokenRow / sanitizeReadingSettings validate backup fields', () => {
  const row = sanitizeRevealedTokenRow({ id: 'book_1', keys: ['came up', 'came up', ''] });
  assert.ok(row);
  assert.deepEqual(row.keys, ['came up'], 'empty + duplicate keys are dropped');
  assert.equal(sanitizeRevealedTokenRow({ id: '', keys: ['x'] }), null);
  assert.equal(sanitizeRevealedTokenRow({ id: 'b', keys: 'nope' }), null);
  assert.equal(sanitizeRevealedTokenRow({ id: 'b', keys: [] }), null);

  const settings = sanitizeReadingSettings({
    theme: 'dark',
    readingMode: 'context',
    fontFamily: 'sans',
    fontSize: 99, // out of range -> clamped
    lineHeight: 2,
    letterSpacing: 0.02,
    popupTrigger: 'click',
    bridgeLineStyle: 'always',
    enableTTS: false,
    ttsSpeed: 1.1,
    keyboardShortcutsEnabled: false,
    autoSaveProgress: true,
  });
  assert.ok(settings);
  assert.equal(settings.fontSize, 36, 'out-of-range values clamp');
  assert.equal(settings.theme, 'dark');

  // garbage fields fall back to the app defaults instead of crashing.
  assert.equal(sanitizeReadingSettings(null), null);
  assert.equal(sanitizeReadingSettings({ theme: 'neon' as never })?.theme, 'sepia');
  assert.equal(sanitizeReadingSettings({})?.fontSize, 24);
});

test('parse: full-backup files carry revealed keys + settings; normal files do not', () => {
  const backupJson = JSON.stringify({
    format: TRANSFER_FORMAT,
    version: TRANSFER_VERSION,
    exportedAt: new Date().toISOString(),
    app: 'Naon',
    counts: { vocabulary: 1, appearances: 0, books: 0, sentences: 0, mediaFiles: 0, attachments: 0 },
    vocabulary: [makeVocab()],
    appearances: [],
    revealedTokens: [
      { id: 'book_1', keys: ['came up'] },
      { id: '', keys: ['broken'] },
    ],
    settings: { theme: 'dark', fontSize: 30 },
  });
  const parsed = parseTransferPayload(backupJson);
  assert.deepEqual(parsed.revealedTokens, [{ id: 'book_1', keys: ['came up'] }]);
  assert.equal(parsed.invalidEntries, 1);
  assert.ok(parsed.settings);
  assert.equal(parsed.settings!.theme, 'dark');

  // A regular transfer without the optional fields parses identically.
  const plain = parseTransferPayload(makePayload([makeVocab()]));
  assert.deepEqual(plain.revealedTokens, []);
  assert.equal(plain.settings, null);
});

test('plan: missing revealed-key rows are added, existing ones kept; settings always restore', () => {
  const parsedRevealed = [{ id: 'book_1', keys: ['came up'] }];
  const parsedSettings = sanitizeReadingSettings({ theme: 'dark' })!;
  const plan = planTransfer(
    {
      vocabulary: [], appearances: [], invalidEntries: 0,
      revealedTokens: parsedRevealed,
      settings: parsedSettings,
    },
    { vocabulary: [], appearances: [], revealedTokenIds: ['book_other'] },
  );
  assert.deepEqual(plan.revealedTokensToAdd, parsedRevealed);
  assert.equal(plan.settingsRestore, true);

  const dupPlan = planTransfer(
    { vocabulary: [], appearances: [], invalidEntries: 0, revealedTokens: parsedRevealed, settings: parsedSettings },
    { vocabulary: [], appearances: [], revealedTokenIds: ['book_1'] },
  );
  assert.equal(dupPlan.revealedTokensToAdd.length, 0);
  assert.equal(dupPlan.settingsRestore, true);

  // Regular transfer files never touch settings.
  const plainPlan = planTransfer(
    { vocabulary: [], appearances: [], invalidEntries: 0 },
    { vocabulary: [], appearances: [] },
  );
  assert.equal(plainPlan.settingsRestore, false);
  assert.equal(plainPlan.settingsSnapshot, null);
});

// ---------------------------------------------------------------------------
// Quick registration book: its sentence ids/indexes are shared POSITIONS, so
// two devices store different text under the same ids. The merge must combine
// the texts (never drop either side) and renumber.

const quickBookRecord = (overrides: Partial<Book> = {}): Book => ({
  id: 'book_quick',
  title: 'Local first line',
  author: 'Quick',
  totalSentences: 2,
  currentSentenceIndex: 1,
  readSentenceCount: 2,
  createdAt: 10,
  lastReadAt: 20,
  fileType: 'txt',
  category: 'text',
  ...overrides,
});

const quickRow = (index: number, text: string, overrides: Partial<Sentence> = {}): Sentence => ({
  id: `book_quick_s_${index}`,
  bookId: 'book_quick',
  index,
  text,
  paragraphIndex: index,
  ...overrides,
});

test('plan: quick-registration lines merge by text instead of by position id', () => {
  const localBook = quickBookRecord();
  const localRows = [quickRow(0, 'Local only one.'), quickRow(1, 'Shared line.')];
  const remoteBook = quickBookRecord({ title: 'Mac first line', totalSentences: 3, currentSentenceIndex: 0 });
  const remoteRows = [
    quickRow(0, 'Mac only one.'),
    quickRow(1, 'Shared line.'),
    quickRow(2, 'Mac only two.'),
  ];

  const plan = planTransfer(
    { vocabulary: [], appearances: [], invalidEntries: 0, books: [remoteBook], sentences: remoteRows },
    { vocabulary: [], appearances: [], books: [localBook], sentences: localRows },
  );

  const rebuild = plan.quickBookRebuild;
  assert.ok(rebuild, 'the quick book is rebuilt, not matched by id');
  // Local lines keep their place; the sender's new lines are appended in its
  // order; the shared line is not duplicated.
  assert.deepEqual(
    rebuild!.sentences.map((s) => s.text),
    ['Local only one.', 'Shared line.', 'Mac only one.', 'Mac only two.'],
  );
  assert.equal(rebuild!.added, 2);
  assert.equal(rebuild!.book.totalSentences, 4);
  // The receiver's book identity, progress and reading position stay local.
  assert.equal(rebuild!.book.title, 'Local first line');
  assert.equal(rebuild!.book.currentSentenceIndex, 1);
  assert.deepEqual(rebuild!.sentences.map((s) => s.index), [0, 1, 2, 3]);
  assert.deepEqual(
    rebuild!.sentences.map((s) => s.id),
    ['book_quick_s_0', 'book_quick_s_1', 'book_quick_s_2', 'book_quick_s_3'],
  );
  // Every quick row is its own paragraph, so the editor's grouping follows
  // the reader's order (local 0/1, then the sender's appended rows 2/3).
  assert.deepEqual(
    rebuild!.sentences.map((s) => s.paragraphIndex),
    [0, 1, 2, 3],
  );
  // Every stored row is replaced through the rebuild, so its old id is listed.
  assert.deepEqual(rebuild!.deleteIds.sort(), ['book_quick_s_0', 'book_quick_s_1']);
  // Quick rows never go through the ordinary add path (which would collide).
  assert.equal(plan.sentencesToAdd.length, 0);
  assert.equal(plan.booksToAdd.length, 0);
  assert.equal(plan.booksDuplicate, 1);
});

test('plan: quick merge never drops local lines and repairs a stale counter', () => {
  // A book already damaged by an old import: the counter disagrees with the
  // rows, and the same local line is stored twice.
  const localBook = quickBookRecord({ totalSentences: 1, currentSentenceIndex: 5 });
  const localRows = [quickRow(0, 'Repeated line.'), quickRow(1, 'Repeated line.')];
  const remoteBook = quickBookRecord();
  const remoteRows = [quickRow(0, 'Repeated line.')];

  const plan = planTransfer(
    { vocabulary: [], appearances: [], invalidEntries: 0, books: [remoteBook], sentences: remoteRows },
    { vocabulary: [], appearances: [], books: [localBook], sentences: localRows },
  );

  const rebuild = plan.quickBookRebuild;
  assert.ok(rebuild, 'a stale book is renumbered even with nothing new to add');
  assert.equal(rebuild!.added, 0);
  assert.deepEqual(rebuild!.sentences.map((s) => s.text), ['Repeated line.', 'Repeated line.']);
  assert.equal(rebuild!.book.totalSentences, 2);
  assert.equal(rebuild!.book.currentSentenceIndex, 1);
  // Both rows survive (no data is deleted) and now have distinct paragraphs.
  assert.deepEqual(
    rebuild!.sentences.map((s) => s.paragraphIndex),
    [0, 1],
  );
});

test('plan: quick rows with matching counters but stale paragraph indexes are rebuilt', () => {
  const localBook = quickBookRecord({ totalSentences: 2, currentSentenceIndex: 1 });
  const localRows = [
    quickRow(0, 'Repeated line.'),
    quickRow(1, 'Repeated line.', { paragraphIndex: 0 }),
  ];
  const remoteRows = [quickRow(0, 'Repeated line.')];
  const remoteBook = quickBookRecord({ totalSentences: 2 });

  const plan = planTransfer(
    { vocabulary: [], appearances: [], invalidEntries: 0, books: [remoteBook], sentences: remoteRows },
    { vocabulary: [], appearances: [], books: [localBook], sentences: localRows },
  );

  const rebuild = plan.quickBookRebuild;
  assert.ok(rebuild, 'stale paragraph indexes alone trigger the repair');
  assert.equal(rebuild!.added, 0);
  assert.deepEqual(rebuild!.sentences.map((s) => s.text), ['Repeated line.', 'Repeated line.']);
  assert.deepEqual(
    rebuild!.sentences.map((s) => s.paragraphIndex),
    [0, 1],
  );
  assert.equal(rebuild!.book.totalSentences, 2);
});

test('plan: a device without the quick book imports it normally', () => {
  const remoteBook = quickBookRecord();
  const remoteRows = [quickRow(0, 'One.'), quickRow(1, 'Two.')];
  const plan = planTransfer(
    { vocabulary: [], appearances: [], invalidEntries: 0, books: [remoteBook], sentences: remoteRows },
    { vocabulary: [], appearances: [] },
  );
  assert.equal(plan.quickBookRebuild, null);
  assert.equal(plan.booksToAdd.length, 1);
  assert.equal(plan.sentencesToAdd.length, 2);
});

console.log('--- transfer tests done ---');
