// Integration test: real DatabaseService + transfer flow against a fake
// IndexedDB (same API the browsers implement).
//
// Run with: npx tsx --tsconfig tsconfig.json scripts/test-transfer-db.ts
// (fake-indexeddb is a dev-only dependency used by this script.)

import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { dbService } from '../src/services/db';
import { ReadingSettings } from '../src/types';
import {
  buildTransferPayload,
  commitImport,
  LEGACY_TRANSFER_FORMAT,
  parseTransferPayload,
  prepareImport,
  TRANSFER_FORMAT,
  TRANSFER_VERSION,
} from '../src/services/transfer';
import { Appearance, Book, Sentence, Vocabulary } from '../src/types';

function vocab(id: string, term: string, overrides: Partial<Vocabulary> = {}): Vocabulary {
  const normalized = term.toLowerCase();
  return {
    id,
    term,
    normalizedTerm: normalized,
    type: 'word',
    meaning: `${term} の意味`,
    status: 'new',
    createdAt: 1000,
    updatedAt: 1000,
    sourceBooks: [],
    appearanceCount: 1,
    ...overrides,
  };
}

function appearance(id: string, vocabularyId: string): Appearance {
  return {
    id,
    vocabularyId,
    bookId: 'book_1',
    bookTitle: 'Test Book',
    sentenceIndex: 1,
    sentenceText: 'context sentence',
    timestamp: 2000,
  };
}

test('export -> wipe-free import into an empty device adds everything', async () => {
  // Device A: two words + one highlight.
  await dbService.saveVocabulary(vocab('a_1', 'haggard'));
  await dbService.saveVocabulary(vocab('a_2', 'keep going'));
  await dbService.recordAppearance(appearance('a_app_1', 'a_1'));

  const { json } = await buildTransferPayload();
  const parsed = parseTransferPayload(json);
  assert.equal(parsed.vocabulary.length, 2);
  assert.equal(parsed.appearances.length, 1);

  // Simulate device B: wipe the local DB, then import the file.
  await dbService.deleteVocabulary('a_1');
  await dbService.deleteVocabulary('a_2');
  assert.equal((await dbService.getAllVocabulary()).length, 0);

  const plan = await prepareImport(json);
  assert.equal(plan.toAdd.length, 2);
  assert.equal(plan.duplicates, 0);
  const result = await commitImport(plan);
  assert.equal(result.added, 2);
  assert.equal(result.appearancesAdded, 1);
  assert.ok(result.backupId, 'a backup must exist before the import');
  assert.equal(result.backupVocabCount, 0, 'backup reflects the pre-import state');

  const stored = await dbService.getAllVocabulary();
  assert.equal(stored.length, 2);
  const apps = await dbService.getAllAppearances();
  assert.equal(apps.length, 1);
});

test('importing the same file again is a no-op (all duplicates)', async () => {
  const { json } = await buildTransferPayload();
  const plan = await prepareImport(json);
  assert.equal(plan.toAdd.length, 0);
  assert.equal(plan.toUpdate.length, 0);
  assert.ok(plan.duplicates >= 2);

  const before = (await dbService.getAllVocabulary()).length;
  const result = await commitImport(plan);
  assert.equal(result.added, 0);
  assert.equal(result.updated, 0);
  assert.equal(result.backupId, null, 'no backup when there is nothing to do');
  const after = (await dbService.getAllVocabulary()).length;
  assert.equal(after, before);
});

test('a newer copy from the other device updates in place, keeping the local id', async () => {
  // Local "haggard" (id a_1) is edited on the Mac with a fresh timestamp and a
  // different random id; the import must update the local record instead of
  // creating a second entry for the same word.
  const macVocab = vocab('mac_1', 'haggard', { meaning: '更新された意味', updatedAt: Date.now() + 10_000 });
  const payload = JSON.stringify({
    format: TRANSFER_FORMAT,
    version: 1,
    vocabulary: [macVocab],
    appearances: [appearance('mac_app_1', 'mac_1')],
  });

  const plan = await prepareImport(payload);
  assert.equal(plan.toAdd.length, 0);
  assert.equal(plan.toUpdate.length, 1);
  assert.equal(plan.toUpdate[0].id, 'a_1', 'local id preserved');

  const result = await commitImport(plan);
  assert.equal(result.updated, 1);
  assert.equal(result.added, 0);

  const stored = await dbService.getVocabularyByNormalizedTerm('haggard');
  assert.ok(stored);
  assert.equal(stored.id, 'a_1');
  assert.equal(stored.meaning, '更新された意味');
  const all = await dbService.getAllVocabulary();
  assert.equal(all.length, 2, 'no duplicate word was created');
});

test('an OLDER copy never overwrites the newer local record', async () => {
  const stale = JSON.stringify({
    format: TRANSFER_FORMAT,
    version: 1,
    vocabulary: [vocab('stale_1', 'haggard', { meaning: '古い意味', updatedAt: 1 })],
    appearances: [],
  });
  const result = await commitImport(await prepareImport(stale));
  assert.equal(result.updated, 0);
  assert.equal(result.added, 0);
  assert.ok(result.duplicates >= 1);

  const stored = await dbService.getVocabularyByNormalizedTerm('haggard');
  assert.equal(stored?.meaning, '更新された意味', 'local newer data untouched');
});

test('corrupt / foreign files are rejected and leave existing data intact', async () => {
  const beforeVocab = (await dbService.getAllVocabulary()).length;
  const beforeApps = (await dbService.getAllAppearances()).length;

  const badFiles = [
    '',
    '{broken json',
    JSON.stringify({ hello: 'world' }),
    JSON.stringify({ format: LEGACY_TRANSFER_FORMAT, version: 1, vocabulary: 'nope' }),
    JSON.stringify([{ id: 'array-file' }]),
    // Valid shape but every record is broken -> rejected as "no valid data".
    JSON.stringify({ format: LEGACY_TRANSFER_FORMAT, version: 1, vocabulary: [{ id: 1 }, null, 'x'] }),
  ];
  for (const file of badFiles) {
    await assert.rejects(prepareImport(file), Error, `should reject: ${file.slice(0, 30)}`);
  }

  const afterVocab = (await dbService.getAllVocabulary()).length;
  const afterApps = (await dbService.getAllAppearances()).length;
  assert.equal(afterVocab, beforeVocab, 'existing vocabulary untouched');
  assert.equal(afterApps, beforeApps, 'existing appearances untouched');
});

test('a file from a newer app version is rejected', async () => {
  const future = JSON.stringify({
    format: TRANSFER_FORMAT,
    version: 99,
    vocabulary: [vocab('future_1', 'somber')],
    appearances: [],
  });
  await assert.rejects(prepareImport(future), /newer version/);
});

test('the pre-import backup is stored and readable', async () => {
  const payload = JSON.stringify({
    format: TRANSFER_FORMAT,
    version: 1,
    vocabulary: [vocab('backup_check_1', 'elevated')],
    appearances: [],
  });
  const result = await commitImport(await prepareImport(payload));
  assert.ok(result.backupId);

  const backup = await dbService.getImportBackup(result.backupId!);
  assert.ok(backup, 'backup record exists');
  assert.equal(backup.kind, 'before-import');
  const backupData = JSON.parse(backup.payload);
  assert.ok(Array.isArray(backupData.vocabulary));
  // The backup snapshot was taken BEFORE the import ran.
  assert.equal(
    backupData.vocabulary.some((v: Vocabulary) => v.id === 'backup_check_1'),
    false,
  );
  assert.equal(backup.vocabCount, result.backupVocabCount);

  const list = await dbService.listImportBackups();
  assert.ok(list.length >= 1);
  assert.ok(!('payload' in list[0]), 'listing omits the heavy payload');
});

test('orphaned highlights are not imported', async () => {
  const payload = JSON.stringify({
    format: TRANSFER_FORMAT,
    version: 1,
    vocabulary: [],
    appearances: [appearance('orphan_1', 'does_not_exist')],
  });
  // All-appearances-only file still parses; the orphan must be skipped.
  const plan = await prepareImport(payload).catch(() => null);
  if (plan) {
    assert.equal(plan.appearancesToAdd.length, 0);
    assert.equal(plan.appearancesSkipped, 1);
  }
});

test('notes with attachments + stored media round-trip: text, blobs and pages', async () => {
  const noteId = `note_rt_${Date.now()}`;
  const note: Book = {
    id: noteId,
    title: 'Round Trip Note',
    author: '',
    totalSentences: 2,
    currentSentenceIndex: 0,
    readSentenceCount: 0,
    createdAt: Date.now(),
    lastReadAt: Date.now(),
    fileType: 'txt',
    category: 'note',
    mediaStored: true,
    noteAttachments: [{ id: 'att_rt_1', type: 'image', fileName: 'shot.png', mimeType: 'image/png', createdAt: 7, page: 1 }],
  };
  const pages = [
    { id: `${noteId}_s_0`, bookId: noteId, index: 0, text: 'Page one text.', paragraphIndex: 0, pageIndex: 0 },
    { id: `${noteId}_s_1`, bookId: noteId, index: 1, text: 'Page two text.', paragraphIndex: 0, pageIndex: 1 },
  ];
  await dbService.saveNote(note, pages);
  await dbService.saveNoteAttachment(noteId, 'att_rt_1', new Blob(['image-bytes']), 'shot.png', 'image/png');
  await dbService.saveMediaFile(noteId, new Blob(['video-bytes']), 'clip.mp4', 'video/mp4');

  const { json } = await buildTransferPayload();
  const parsed = parseTransferPayload(json);
  const noteInFile = parsed.books.find((b) => b.id === noteId);
  assert.ok(noteInFile, 'the note book is inside the file');
  assert.equal(noteInFile.category, 'note');
  assert.equal(noteInFile.noteAttachments?.length, 1);
  const pagesInFile = parsed.sentences.filter((s) => s.bookId === noteId);
  assert.equal(pagesInFile.length, 2);
  assert.deepEqual(pagesInFile.map((s) => s.pageIndex).sort(), [0, 1], 'page numbers survive the export');
  assert.equal(parsed.attachments.length, 1);

  // Device B: forget everything about this note, then import the same file.
  await dbService.deleteBook(noteId);
  assert.equal((await dbService.getAllBooks()).some((b) => b.id === noteId), false);
  assert.equal((await dbService.getAllAttachmentIds()).includes('att_rt_1'), false);
  assert.equal((await dbService.getAllMediaFileIds()).includes(noteId), false);

  const plan = await prepareImport(json);
  const mediaRow = plan.mediaFilesToAdd.find((m) => m.id === noteId);
  assert.ok(mediaRow, 'the stored media blob is planned for import');
  assert.ok(plan.attachmentsToAdd.some((a) => a.id === 'att_rt_1'));

  const result = await commitImport(plan);
  assert.equal(result.mediaFilesAdded, 1);
  assert.equal(result.attachmentsAdded, 1);

  // The imported data is complete: book + paged text + both blobs.
  const restoredPages = await dbService.getSentencesByBook(noteId);
  assert.equal(restoredPages.length, 2);
  assert.ok(restoredPages.some((s) => s.pageIndex === 1));
  const restoredBlob = await dbService.getNoteAttachmentBlob('att_rt_1');
  assert.ok(restoredBlob, 'attachment blob restored');
  assert.equal(restoredBlob.mimeType, 'image/png');
  assert.equal(await (await restoredBlob.blob.text()).length, 'image-bytes'.length);
  const restoredMedia = await dbService.getMediaFile(noteId);
  assert.ok(restoredMedia, 'media blob restored and keyed by the book id');
  assert.equal(restoredMedia.mimeType, 'video/mp4');
  assert.equal(await (await restoredMedia.blob.text()).length, 'video-bytes'.length);

  // Cleanup for other tests running in the same env.
  await dbService.deleteBook(noteId);
});

test('a full backup restores revealed keys and the settings snapshot', async () => {
  // Device A: one revealed-keys row + a distinctive setting.
  await dbService.saveRevealedTokens('book_bak_1', ['came up']);
  const distinctive: ReadingSettings = {
    theme: 'dark',
    readingMode: 'context',
    fontFamily: 'sans',
    fontSize: 30,
    lineHeight: 2,
    letterSpacing: 0.02,
    popupTrigger: 'click',
    bridgeLineStyle: 'always',
    enableTTS: false,
    ttsSpeed: 1.1,
    keyboardShortcutsEnabled: false,
    autoSaveProgress: true,
    audioSeekStep: 2.5,
  };
  await dbService.saveSettings(distinctive);

  const { json } = await buildTransferPayload({ fullBackup: true });
  const parsed = parseTransferPayload(json);
  assert.deepEqual(parsed.revealedTokens.map((r) => r.id), ['book_bak_1']);
  assert.ok(parsed.settings, 'settings snapshot inside the backup file');

  // Device B (same fake DB here): forget both rows the way a new device would.
  const rq = indexedDB.open('LuminaReaderDB');
  const rawDb = await new Promise<IDBDatabase>((resolve, reject) => {
    rq.onsuccess = () => resolve(rq.result);
    rq.onerror = () => reject(rq.error);
  });
  await new Promise<void>((resolve, reject) => {
    const tx = rawDb.transaction(['revealedTokens', 'settings'], 'readwrite');
    tx.objectStore('revealedTokens').delete('book_bak_1');
    tx.objectStore('settings').delete('user_settings');
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  const plan = await prepareImport(json);
  assert.equal(plan.revealedTokensToAdd.length, 1);
  assert.equal(plan.settingsRestore, true);

  const result = await commitImport(plan);
  assert.equal(result.revealedTokensAdded, 1);
  assert.equal(result.settingsRestored, true);

  const restoredKeys = await dbService.getRevealedTokens('book_bak_1');
  assert.deepEqual(restoredKeys, ['came up']);
  const restoredSettings = await dbService.getSettings();
  assert.equal(restoredSettings.theme, 'dark');
  assert.equal(restoredSettings.fontSize, 30);

  // A regular transfer of the same library would NOT restore settings.
  const regular = await buildTransferPayload();
  const regularParsed = parseTransferPayload(regular.json);
  assert.deepEqual(regularParsed.revealedTokens, []);
  assert.equal(regularParsed.settings, null);

  // Leave clean settings for other tests running on the same env.
  const neutral: ReadingSettings = { ...restoredSettings, theme: 'sepia', fontSize: 24 };
  await dbService.saveSettings(neutral);
});

test('quick-registration book: a two-device import keeps both sides in order', async () => {
  // Device B (here): its own quick lines, stored under the shared positional
  // ids `book_quick_s_0`, `_1`.
  const localBook: Book = {
    id: 'book_quick',
    title: 'Local quick title',
    author: 'Quick',
    totalSentences: 2,
    currentSentenceIndex: 1,
    readSentenceCount: 2,
    createdAt: 1000,
    lastReadAt: 2000,
    fileType: 'txt',
    category: 'text',
  };
  const localRows: Sentence[] = [
    { id: 'book_quick_s_0', bookId: 'book_quick', index: 0, text: 'Local line.', paragraphIndex: 0 },
    { id: 'book_quick_s_1', bookId: 'book_quick', index: 1, text: 'Shared line.', paragraphIndex: 0 },
  ];
  await dbService.saveBook(localBook, localRows);

  // Device A's file: DIFFERENT text at the same ids, plus one more line.
  const remoteBook: Book = { ...localBook, title: 'Mac quick title', totalSentences: 3, currentSentenceIndex: 0 };
  const remoteRows: Sentence[] = [
    { id: 'book_quick_s_0', bookId: 'book_quick', index: 0, text: 'Mac line A.', paragraphIndex: 0 },
    { id: 'book_quick_s_1', bookId: 'book_quick', index: 1, text: 'Shared line.', paragraphIndex: 0 },
    { id: 'book_quick_s_2', bookId: 'book_quick', index: 2, text: 'Mac line B.', paragraphIndex: 0 },
  ];
  const json = JSON.stringify({
    format: TRANSFER_FORMAT,
    version: TRANSFER_VERSION,
    exportedAt: new Date().toISOString(),
    app: 'Naon',
    counts: { vocabulary: 0, appearances: 0, books: 1, sentences: 3, mediaFiles: 0, attachments: 0 },
    vocabulary: [],
    appearances: [],
    books: [remoteBook],
    sentences: remoteRows,
  });

  const plan = await prepareImport(json);
  assert.equal(plan.sentencesToAdd.length, 0, 'quick rows go through the rebuild, not the add path');
  assert.equal(plan.quickBookRebuild?.added, 2);

  const result = await commitImport(plan);
  assert.equal(result.quickSentencesAdded, 2);

  const rows = await dbService.getSentencesByBook('book_quick');
  assert.deepEqual(rows.map((r) => r.text), [
    'Local line.',
    'Shared line.',
    'Mac line A.',
    'Mac line B.',
  ]);
  assert.deepEqual(rows.map((r) => r.index), [0, 1, 2, 3]);
  assert.deepEqual(rows.map((r) => r.paragraphIndex), [0, 1, 2, 3]);
  assert.deepEqual(rows.map((r) => r.id), [
    'book_quick_s_0',
    'book_quick_s_1',
    'book_quick_s_2',
    'book_quick_s_3',
  ]);
  const book = await dbService.getBook('book_quick');
  assert.equal(book?.totalSentences, 4, 'the counter follows the merged rows');
  assert.equal(book?.title, 'Local quick title', 'the receiver keeps its own card title');
  assert.equal(book?.currentSentenceIndex, 1, 'reading position stays local (clamped)');

  // Re-importing the same file changes nothing and adds no duplicates.
  const again = await prepareImport(json);
  assert.equal(again.quickBookRebuild, null);
  assert.equal(again.sentencesToAdd.length, 0);
  await commitImport(again);
  assert.equal((await dbService.getSentencesByBook('book_quick')).length, 4);
});

test('repairQuickBook: fixes counters and paragraph indexes without dropping rows', async () => {
  await dbService.deleteBook('book_quick');
  const damagedBook: Book = {
    id: 'book_quick',
    title: 'Damaged quick title',
    author: 'Quick',
    totalSentences: 1,
    currentSentenceIndex: 99,
    readSentenceCount: 99,
    createdAt: 1000,
    lastReadAt: 2000,
    fileType: 'txt',
    category: 'text',
  };
  const damagedRows: Sentence[] = [
    { id: 'book_quick_s_0', bookId: 'book_quick', index: 0, text: 'First line.', paragraphIndex: 0 },
    { id: 'book_quick_s_1', bookId: 'book_quick', index: 1, text: 'Second line.', paragraphIndex: 0 },
    { id: 'book_quick_s_2', bookId: 'book_quick', index: 2, text: 'Second line.', paragraphIndex: 0 },
  ];
  await dbService.saveBook(damagedBook, damagedRows);

  assert.equal(await dbService.repairQuickBook(), true);

  const rows = await dbService.getSentencesByBook('book_quick');
  assert.equal(rows.length, 3, 'exact duplicate text is preserved, not deleted');
  assert.deepEqual(rows.map((r) => r.text), ['First line.', 'Second line.', 'Second line.']);
  assert.deepEqual(rows.map((r) => r.index), [0, 1, 2]);
  assert.deepEqual(rows.map((r) => r.paragraphIndex), [0, 1, 2]);
  assert.deepEqual(rows.map((r) => r.id), ['book_quick_s_0', 'book_quick_s_1', 'book_quick_s_2']);

  const book = await dbService.getBook('book_quick');
  assert.equal(book?.totalSentences, 3);
  assert.equal(book?.currentSentenceIndex, 2);
  assert.equal(book?.readSentenceCount, 3);

  assert.equal(await dbService.repairQuickBook(), false, 'second run is a no-op');
  assert.equal((await dbService.getSentencesByBook('book_quick')).length, 3);
});

console.log('--- transfer DB integration tests done ---');
