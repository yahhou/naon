import React, { useState, useEffect, useRef } from 'react';
import {
  BookOpen,
  Plus,
  Upload,
  Trash2,
  Pencil,
  Clock,
  ClipboardPaste,
  AlertCircle,
  FileText,
  StickyNote,
  FilePen,
  FilePlus,
  ChevronDown,
  ListFilter,
  Zap,
  Music,
} from 'lucide-react';
import { Book, BookCategory, NoteAttachment, Sentence, ReadingSettings } from '../types';
import {
  NoteEditorModal,
} from './NoteEditorModal';
import {
  buildNotePages,
  buildNoteRows,
  NotePageDraft,
} from '../services/notePages';
import { splitIntoSentences } from '../services/sentenceParser';
import { extractTextFromPdf } from '../services/pdfParser';
import { readTextFlexible } from '../services/textEncoding';
import { dbService } from '../services/db';
import { QUICK_BOOK_ID } from '../services/quickBook';
import {
  BOOK_CATEGORIES,
  BOOK_CATEGORY_LABELS,
  bookCategory,
  fallbackBookCategory,
  isMediaBook,
} from '../utils/bookCategory';

interface LibraryViewProps {
  books: Book[];
  settings: ReadingSettings;
  vocabCount: number;
  onOpenBook: (book: Book) => void;
  onDeleteBook: (bookId: string) => void;
  onRenameBook: (bookId: string, newTitle: string) => Promise<void>;
  onAddBook: (book: Book, sentences: Sentence[]) => Promise<void>;
  /** Reloads the book + sentence + list state after a note is edited in
   *  place (so the Library card reflects the new title/line count at once). */
  onBookUpdated?: (bookId: string) => Promise<void>;
}

/** Fixed id of THE one book every Quick registration appends to.
 *  Exported: the reader needs it to enable the in-reader sentence editor. */
export { QUICK_BOOK_ID };

// ---------------------------------------------------------------------------
// Single "Import" trigger: opens a dropdown with Text / Note / Book
// (replaces the row of separate import buttons).
// ---------------------------------------------------------------------------
type ImportTarget = 'text' | 'note' | 'book' | 'quick';

// Quick registration keeps its OWN button next to "Import", so it stays one
// click away; the dropdown lists the heavier flows only.
const IMPORT_MENU_ITEMS: Array<{
  target: ImportTarget;
  label: string;
  hint: string;
}> = [
  { target: 'text', label: 'Text', hint: 'Paste English text' },
  { target: 'note', label: 'Note', hint: 'Write pages + attachments' },
  { target: 'book', label: 'Book', hint: 'TXT / PDF file' },
];

function importIconForItem(target: ImportTarget, size: 'sm' | 'md') {
  const cls = size === 'sm' ? 'w-3.5 h-3.5' : 'w-4 h-4';
  switch (target) {
    case 'quick':
      return <Zap className={cls} />;
    case 'text':
      return <ClipboardPaste className={cls} />;
    case 'note':
      return <StickyNote className={cls} />;
    default:
      return <BookOpen className={cls} />;
  }
}

/** Stand-alone trigger for Quick registration (sits next to the Import menu). */
const QuickRegisterButton: React.FC<{ onClick: () => void }> = ({ onClick }) => (
  <button
    onClick={onClick}
    className="flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg border border-stone-300 dark:border-stone-700 text-stone-700 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-stone-800 transition-colors"
    title="Quick registration: one sentence, no title (immediately opens the reader)"
  >
    <Zap className="w-4 h-4" />
    Quick
  </button>
);

const ImportMenu: React.FC<{
  onPick: (t: ImportTarget) => void;
  align?: 'right' | 'center';
  className?: string;
}> = ({ onPick, align = 'right', className = '' }) => {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [open]);
  return (
    <span className={`relative inline-block ${className}`}>
      {open && (
        <div
          className="fixed inset-0 z-40"
          onClick={() => setOpen(false)}
          aria-hidden="true"
        />
      )}
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-stone-800 hover:bg-stone-700 dark:bg-stone-200 dark:text-stone-900 dark:hover:bg-white text-white transition-colors shadow-xs"
        title="Import text, note, or book"
      >
        <Plus className="w-4 h-4" />
        Import
        <ChevronDown className={`w-3.5 h-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div
          className={`absolute ${
            align === 'right'
              ? // Narrow screens (e.g. Android portrait): the header stacks and
                // the Import button sits at the screen's LEFT edge, so anchoring
                // right would push the 15rem menu off-screen to the left.
                // Anchor to the button's left edge there; md+ keeps right-align.
                'left-0 md:left-auto md:right-0'
              : 'left-1/2 -translate-x-1/2'
          } top-full mt-1.5 w-60 max-w-[calc(100vw-2rem)] z-50 rounded-xl border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 shadow-xl overflow-hidden`}
        >
          {IMPORT_MENU_ITEMS.map(({ target, label, hint }) => (
            <button
              key={target}
              onClick={() => {
                setOpen(false);
                onPick(target);
              }}
              className="w-full flex items-center gap-2.5 px-3 py-2.5 text-left text-xs text-stone-800 dark:text-stone-200 hover:bg-stone-100 dark:hover:bg-stone-800 transition-colors"
            >
              <span className="text-stone-500 dark:text-stone-400">
                {importIconForItem(target, 'sm')}
              </span>
              <span className="flex-1 min-w-0">
                <span className="block font-medium">{label}</span>
                <span className="block text-[10px] text-stone-400">{hint}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </span>
  );
};

// ---------------------------------------------------------------------------
// Category filter dropdown: keeps the filter row to ONE line on Android —
// the "All" chip stays visible and every other category lives in a menu.
// ---------------------------------------------------------------------------
const CategoryFilterMenu: React.FC<{
  entries: Array<{ key: 'all' | BookCategory; label: string; count: number }>;
  value: 'all' | BookCategory;
  onChange: (key: 'all' | BookCategory) => void;
}> = ({ entries, value, onChange }) => {
  const [open, setOpen] = useState(false);
  const current = entries.find((e) => e.key === value);
  useEffect(() => {
    if (!open) return;
    const close = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [open]);
  return (
    <span className="relative inline-block">
      {open && (
        <div
          className="fixed inset-0 z-40"
          onClick={() => setOpen(false)}
          aria-hidden="true"
        />
      )}
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-stone-300 dark:border-stone-700 hover:bg-stone-100 dark:hover:bg-stone-800 text-stone-700 dark:text-stone-200 transition-colors"
        title="Filter by category"
      >
        <ListFilter className="w-3.5 h-3.5 text-stone-500 dark:text-stone-400" />
        <span>{current?.label ?? 'All'}</span>
        <ChevronDown className={`w-3.5 h-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="absolute left-0 top-full mt-1.5 w-48 max-w-[calc(100vw-2rem)] z-50 rounded-xl border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 shadow-xl overflow-hidden">
          {entries.map(({ key, label, count }) => (
            <button
              key={key}
              onClick={() => {
                setOpen(false);
                onChange(key);
              }}
              className={`w-full flex items-center gap-2 px-3 py-2 text-left text-xs transition-colors ${
                key === value
                  ? 'bg-stone-100 dark:bg-stone-800 font-semibold text-stone-900 dark:text-stone-100'
                  : 'text-stone-700 dark:text-stone-200 hover:bg-stone-100 dark:hover:bg-stone-800'
              }`}
            >
              <span className="flex-1">{label}</span>
              <span className="font-mono text-[10px] text-stone-400 tabular-nums">{count}</span>
            </button>
          ))}
        </div>
      )}
    </span>
  );
};

// ---------------------------------------------------------------------------
// Library cards: compact icon-first tiles. The icon tile shows the item's
// file type at a glance (Book / Article-Text / Note).
// ---------------------------------------------------------------------------
function typeIconFor(book: Book): { icon: React.ReactNode; cls: string } {
  switch (bookCategory(book)) {
    case 'note':
      return { icon: <StickyNote className="w-5 h-5" />, cls: 'bg-amber-400 text-amber-900' };
    case 'book':
      return { icon: <BookOpen className="w-5 h-5" />, cls: 'bg-emerald-600 text-white' };
    default: // article / text
      return { icon: <FileText className="w-5 h-5" />, cls: 'bg-stone-500 text-white' };
  }
}

export const LibraryView: React.FC<LibraryViewProps> = ({
  books,
  vocabCount,
  onOpenBook,
  onDeleteBook,
  onRenameBook,
  onAddBook,
  onBookUpdated,
}) => {
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [isPasteModalOpen, setIsPasteModalOpen] = useState(false);
  /** Quick registration: one sentence, no title — the text itself becomes
   *  the card title, and the reader opens right away (click-to-register
   *  unknown words in place). */
  const [isQuickModalOpen, setIsQuickModalOpen] = useState(false);
  const [quickText, setQuickText] = useState('');
  const [isLoadingFile, setIsLoadingFile] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // Note editor: null = closed. `noteId` null = creating a new note.
  const [noteModalState, setNoteModalState] = useState<{
    noteId: string | null;
    title: string;
    pages: Array<{ text: string; attachments: NoteAttachment[] }>;
    /** “Add page” flow: last page ends with a blank line, caret parked
     *  there — user just keeps writing. */
    appendMode: boolean;
  } | null>(null);

  // Book audio: the file input is shared, `audioTargetId` remembers which
  // card the user pressed the music button on.
  const [audioTargetId, setAudioTargetId] = useState<string | null>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);

  /** Mime type of a picked listening file. MP4 / MOV files hold the sound in
   *  a video container, so they must keep their video type. */
  function audioMimeFor(file: File): string {
    if (file.type) return file.type;
    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    const byExt: Record<string, string> = {
      mp3: 'audio/mpeg',
      m4a: 'audio/mp4',
      m4b: 'audio/mp4',
      aac: 'audio/aac',
      wav: 'audio/wav',
      ogg: 'audio/ogg',
      oga: 'audio/ogg',
      opus: 'audio/ogg',
      flac: 'audio/flac',
      webm: 'audio/webm',
      mp4: 'video/mp4',
      m4v: 'video/mp4',
      mov: 'video/quicktime',
    };
    return byExt[ext] || 'audio/mpeg';
  }

  /** Stores the picked audio file on the card's book. The Reader then shows
   *  a play bar for it. A replace keeps the metadata in sync. */
  const handleAudioSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const bookId = audioTargetId;
    e.target.value = '';
    setAudioTargetId(null);
    if (!file || !bookId) return;
    const looksAudio =
      (file.type || '').startsWith('audio/') ||
      (file.type || '').startsWith('video/') ||
      /\.(mp3|m4a|m4b|aac|wav|ogg|oga|opus|flac|webm|mp4|m4v|mov)$/i.test(file.name);
    if (!looksAudio) {
      window.alert(`"${file.name}" is not an audio or video file.`);
      return;
    }
    try {
      await dbService.saveBookAudio(bookId, file, file.name, audioMimeFor(file));
      await onBookUpdated?.(bookId);
    } catch (err) {
      console.error('Failed to attach audio:', err);
      window.alert('The audio file could not be saved.');
    }
  };

  /** Rebuilds the note's pages from its sentence rows so the editor can
   *  prefill them. `append` leaves a fresh blank line at the end of the
   *  last page. */
  const openNoteEditor = async (book: Book, append = false) => {
    const sentences = await dbService.getSentencesByBook(book.id);
    const pages = buildNotePages(sentences, book.noteAttachments);
    if (append && pages.length > 0 && pages[pages.length - 1].text.length > 0) {
      pages[pages.length - 1] = {
        ...pages[pages.length - 1],
        text: pages[pages.length - 1].text + '\n\n',
      };
    }
    setNoteModalState({
      noteId: book.id,
      title: book.title,
      pages,
      appendMode: append,
    });
  };

  // Library category filter (All / Book / Article / Text / Note)
  const [categoryFilter, setCategoryFilter] = useState<'all' | BookCategory>('all');

  // Import-time category pickers (editable before adding)
  const [fileImportCategory, setFileImportCategory] = useState<BookCategory>('book');
  const [fileCategoryTouched, setFileCategoryTouched] = useState(false);
  const [pasteCategory, setPasteCategory] = useState<BookCategory>('text');

  // Paste modal form state
  const [pasteTitle, setPasteTitle] = useState('');
  const [pasteAuthor, setPasteAuthor] = useState('');
  const [pasteContent, setPasteContent] = useState('');

  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsLoadingFile(true);
    setErrorMessage(null);

    try {
      let rawText = '';
      const isPdf = file.name.toLowerCase().endsWith('.pdf');
      const isTxt = file.name.toLowerCase().endsWith('.txt');

      // Sensible category from the file type unless the user picked one.
      if (!fileCategoryTouched) {
        setFileImportCategory(fallbackBookCategory(isPdf ? 'pdf' : 'txt'));
      }

      if (isPdf) {
        rawText = await extractTextFromPdf(file);
      } else if (isTxt) {
        rawText = await readTextFlexible(file);
      } else {
        rawText = await readTextFlexible(file);
      }

      if (!rawText.trim()) {
        throw new Error('Could not extract text. The file might be empty.');
      }

      const bookId = `book_${Date.now()}`;
      const title = file.name.replace(/\.[^/.]+$/, '');
      const sentences = splitIntoSentences(rawText, bookId);

      if (sentences.length === 0) {
        throw new Error('No sentences could be detected in the document.');
      }

      const newBook: Book = {
        id: bookId,
        title,
        author: 'Unknown',
        totalSentences: sentences.length,
        currentSentenceIndex: 0,
        readSentenceCount: 0,
        createdAt: Date.now(),
        lastReadAt: Date.now(),
        fileType: isPdf ? 'pdf' : 'txt',
        category: fileImportCategory,
        fileSize: file.size,
        coverAccent: isPdf ? 'from-rose-800 to-stone-900' : 'from-indigo-800 to-stone-900',
      };

      await onAddBook(newBook, sentences);
      setIsImportModalOpen(false);
      setFileCategoryTouched(false);
      await onOpenBook(newBook);
    } catch (err: any) {
      console.error('File parsing error:', err);
      setErrorMessage(err.message || 'Failed to read the file.');
    } finally {
      setIsLoadingFile(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handlePasteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pasteContent.trim()) return;

    const bookId = `book_pasted_${Date.now()}`;
    const title = pasteTitle.trim() || 'Untitled Text';
    const author = pasteAuthor.trim() || 'Unknown';
    const sentences = splitIntoSentences(pasteContent, bookId);

    if (sentences.length === 0) {
      setErrorMessage('No valid English sentences found in input.');
      return;
    }
    const newBook: Book = {
      id: bookId,
      title,
      author,
      totalSentences: sentences.length,
      currentSentenceIndex: 0,
      readSentenceCount: 0,
      createdAt: Date.now(),
      lastReadAt: Date.now(),
      fileType: 'txt',
      category: pasteCategory,
      coverAccent: 'from-amber-800 to-stone-900',
    };

    await onAddBook(newBook, sentences);
    setIsPasteModalOpen(false);
    setPasteTitle('');
    setPasteAuthor('');
    setPasteContent('');
    await onOpenBook(newBook);
  };

  /** クイック登録: 題名なしで一文を登録し、リーダーを即座に開く。
   *  カードの題名はテキストの頭 ~40字 (長いなら…)。意味はリーダーで
   *  クリック単語からその場で登録できる (既存の単語登録ポップアップ)。
   *  追記は常に同じ1冊 (FIXED id) に積まれる: クイック登録のたびに
   *  ライブラリのカードが増えない。初回だけ新規作成、以降は sentence を
   *  末尾に追記し、リーダーも登録した文から開く。 */
  const handleQuickSubmit = async () => {
    const text = quickText.trim();
    if (!text) return;

    const bookId = QUICK_BOOK_ID;
    const existing = books.find((b) => b.id === bookId);
    // Where the append starts comes from the STORED rows, not from the book's
    // totalSentences: after a two-device sync the counter can lag behind the
    // rows, and appending at a stale offset would overwrite a stored sentence
    // (the sentences store is unique on bookId+index).
    const storedRows = existing ? await dbService.getSentencesByBook(bookId) : [];
    const offset = storedRows.reduce((max, s) => Math.max(max, s.index + 1), 0);
    const parsed = splitIntoSentences(text, bookId);
    if (parsed.length === 0) {
      setErrorMessage('No valid sentences found in input.');
      return;
    }
    // Parser indexes (and ids) from 0 per call: shift both so appended rows
    // continue the existing numbering instead of overwriting stored rows.
    const sentences = parsed.map((s) => ({
      ...s,
      id: `${bookId}_s_${s.index + offset}`,
      index: s.index + offset,
    }));
    if (existing) {
      const updatedBook: Book = {
        ...existing,
        totalSentences: offset + parsed.length,
        // Open the reader on the first newly added sentence.
        currentSentenceIndex: offset,
        lastReadAt: Date.now(),
      };
      await onAddBook(updatedBook, sentences);
      setIsQuickModalOpen(false);
      setQuickText('');
      await onOpenBook(updatedBook);
      return;
    }
    const flat = sentences.map((s) => s.text).join(' ');
    const newBook: Book = {
      id: bookId,
      title: flat.length > 40 ? `${flat.slice(0, 40)}…` : flat || 'Quick Sentence',
      author: 'Quick',
      totalSentences: sentences.length,
      currentSentenceIndex: 0,
      readSentenceCount: 0,
      createdAt: Date.now(),
      lastReadAt: Date.now(),
      fileType: 'txt',
      category: 'text',
      coverAccent: 'from-sky-800 to-stone-900',
    };

    await onAddBook(newBook, sentences);
    setIsQuickModalOpen(false);
    setQuickText('');
    await onOpenBook(newBook);
  };

  // ------------------------------------------------------------------
  // Notes: editable text + image/audio/video attachments. Notes are real
  // Books (category 'note') split into sentences like anything else, so
  // word & expression registration works unchanged.
  // ------------------------------------------------------------------
  const handleNoteSave = async (
    title: string,
    pages: NotePageDraft[],
  ) => {
    const isEdit = noteModalState?.noteId != null;
    const noteId = isEdit ? (noteModalState.noteId as string) : `note_${Date.now()}`;
    const attachments = pages.flatMap((p) => p.attachments);

    // 1. Write NEW attachment Blobs to the attachments store.
    for (const { metadata, file } of attachments) {
      if (file) {
        await dbService.saveNoteAttachment(
          noteId,
          metadata.id,
          file,
          metadata.fileName || metadata.id,
          metadata.mimeType || file.type,
        );
      }
    }

    // 2. Remove Blobs of attachments the edit dropped.
    const editingBook = isEdit ? books.find((b) => b.id === noteId) : null;
    if (editingBook?.noteAttachments) {
      const keptIds = new Set(attachments.map((a) => a.metadata.id));
      const removed = editingBook.noteAttachments
        .map((a) => a.id)
        .filter((id) => !keptIds.has(id));
      if (removed.length > 0) await dbService.deleteNoteAttachments(removed);
    }

    // 3. Build sentence rows (per-page pageIndex, one video per page is
    //    enforced by the editor) — page 0 for a fresh note.
    const { sentences, noteAttachments } = buildNoteRows(noteId, pages);
    if (sentences.length === 0) {
      throw new Error('The note body contains no readable text.');
    }

    // Quick book keeps its own look (note edits hard-code the note look):
    // category/cover/author come from the ORIGINAL book so an edit never
    // re-skins a Quick item. The title is also STICKY: whatever was decided
    // at first quick registration stays — editing the sentences never
    // re-derives the title from the new text.
    const isQuickEdit = isEdit && editingBook?.id === QUICK_BOOK_ID;
    let finalTitle = title;
    if (isQuickEdit && (editingBook?.title || '').trim() !== '') {
      finalTitle = editingBook!.title;
    }

    const noteBook: Book = {
      id: noteId,
      title: finalTitle,
      author: isEdit && editingBook ? editingBook.author : 'Myself',
      totalSentences: sentences.length,
      currentSentenceIndex: isEdit && editingBook ? Math.min(editingBook.currentSentenceIndex, sentences.length - 1) : 0,
      readSentenceCount: editingBook?.readSentenceCount || 0,
      createdAt: editingBook?.createdAt || Date.now(),
      lastReadAt: Date.now(),
      fileType: editingBook?.fileType ?? 'txt',
      category: editingBook?.category ?? 'note',
      coverAccent: editingBook?.coverAccent ?? 'from-emerald-800 to-stone-900',
      noteAttachments,
      // Keep the listening track attached across text edits.
      audioFileName: editingBook?.audioFileName,
      audioMimeType: editingBook?.audioMimeType,
    };

    if (isEdit) {
      await dbService.saveNote(noteBook, sentences);
      await onBookUpdated?.(noteId);
      await onOpenBook(noteBook);
    } else {
      await onAddBook(noteBook, sentences);
      await onOpenBook(noteBook);
    }

    setNoteModalState(null);
  };

  const formatLastRead = (timestamp: number) => {
    const diffHours = (Date.now() - timestamp) / (1000 * 60 * 60);
    if (diffHours < 1) return 'Just now';
    if (diffHours < 24) return `${Math.floor(diffHours)}h ago`;
    const diffDays = Math.floor(diffHours / 24);
    if (diffDays === 1) return 'Yesterday';
    if (diffDays < 30) return `${diffDays}d ago`;
    return new Date(timestamp).toLocaleDateString('en-US');
  };

  /** Opens the right flow for the pick from the Import dropdown. */
  const openImportTarget = (target: ImportTarget) => {
    switch (target) {
      case 'quick':
        setQuickText('');
        setErrorMessage(null);
        setIsQuickModalOpen(true);
        break;
      case 'text':
        setIsPasteModalOpen(true);
        break;
      case 'note':
        setNoteModalState({
          noteId: null,
          title: '',
          pages: [{ text: '', attachments: [] }],
          appendMode: false,
        });
        break;
      case 'book':
        setFileImportCategory('book');
        setFileCategoryTouched(false);
        setIsImportModalOpen(true);
        break;
    }
  };

  // Media items from older versions are no longer part of the app.
  // The shared Quick book keeps its sentences (words are saved from the
  // reader right after registration) but never shows a Library card.
  const libraryBooks = books.filter(
    (book) => !isMediaBook(book) && book.id !== QUICK_BOOK_ID,
  );

  // Category counts across the text / note library.
  const allCategoryCounts = BOOK_CATEGORIES.reduce(
    (acc, cat) => {
      acc[cat] = libraryBooks.filter((b) => bookCategory(b) === cat).length;
      return acc;
    },
    {} as Record<BookCategory, number>,
  );

  const filterEntries: Array<{ key: 'all' | BookCategory; label: string; count: number }> = [
    { key: 'all', label: 'All', count: libraryBooks.length },
    ...BOOK_CATEGORIES.filter((cat) => cat !== 'note' || allCategoryCounts[cat] > 0).map((cat) => ({
      key: cat,
      label: BOOK_CATEGORY_LABELS[cat],
      count: allCategoryCounts[cat],
    })),
  ];

  const filteredBooks =
    categoryFilter === 'all'
      ? libraryBooks
      : libraryBooks.filter((b) => bookCategory(b) === categoryFilter);

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8">
      {/* Editorial Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-6 border-b border-stone-200/80 dark:border-stone-800 mb-8">
        <div>
          <div className="text-xs uppercase tracking-widest font-mono text-stone-500 mb-1">
            Offline Library · Stored Locally
          </div>
          <h2 className="text-3xl font-serif font-bold tracking-tight text-stone-900 dark:text-stone-100">
            My Library
          </h2>
          <div className="flex items-center gap-3 mt-2 text-xs text-stone-500">
            <span>{libraryBooks.length} {libraryBooks.length === 1 ? 'item' : 'items'}</span>
            <span aria-hidden="true">·</span>
            <span>{vocabCount} expressions saved</span>
            <span aria-hidden="true">·</span>
            <span className="text-emerald-600 dark:text-emerald-400 font-medium">100% Offline</span>
          </div>
        </div>

        {/* Quick registration (stand-alone) + the Import dropdown */}
        <div className="flex items-center gap-2">
          <QuickRegisterButton onClick={() => openImportTarget('quick')} />
          <ImportMenu onPick={openImportTarget} align="right" />
        </div>
      </div>

      {/* Category filter: "All" chip + a dropdown for the rest — always
          one row, never wrapping to two lines on narrow (Android) screens. */}
      {libraryBooks.length > 0 && (
        <div className="flex items-center gap-2 mb-6">
          <button
            onClick={() => setCategoryFilter('all')}
            className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${
              categoryFilter === 'all'
                ? 'bg-stone-800 text-white dark:bg-stone-200 dark:text-stone-900 shadow-xs'
                : 'text-stone-500 hover:text-stone-900 dark:hover:text-stone-100 hover:bg-stone-100 dark:hover:bg-stone-800'
            }`}
          >
            All ({libraryBooks.length})
          </button>
          <CategoryFilterMenu
            entries={filterEntries.filter((e) => e.key !== 'all')}
            value={categoryFilter}
            onChange={setCategoryFilter}
          />
        </div>
      )}

      {/* Item Grid (filtered by category) */}
      {libraryBooks.length === 0 ? (
        <div className="text-center py-16 border-2 border-dashed border-stone-300 dark:border-stone-800 rounded-2xl p-8">
          <BookOpen className="w-12 h-12 mx-auto text-stone-400 mb-3 opacity-60" />
          <h3 className="text-lg font-serif font-medium text-stone-700 dark:text-stone-300 mb-1">
            Your library is empty
          </h3>
          <p className="text-xs text-stone-500 max-w-md mx-auto mb-6">
            Import a TXT or PDF file, or paste English text to begin.
          </p>
          <div className="flex items-center justify-center">
            <QuickRegisterButton onClick={() => openImportTarget('quick')} />
            <ImportMenu onPick={openImportTarget} align="center" className="ml-2" />
          </div>
        </div>
      ) : filteredBooks.length === 0 ? (
        <div className="text-center py-12 rounded-2xl p-8 text-sm text-stone-500">
          No {BOOK_CATEGORY_LABELS[categoryFilter as BookCategory].toLowerCase()} items in the library yet.
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {filteredBooks.map((book) => {
            const isNote = bookCategory(book) === 'note';
            /** Quick registration's one-and-only book: gets the edit button
             *  (opens the sentence editor; no title/attachments UI). */
            const isQuickBook = book.id === QUICK_BOOK_ID;
            const percent =
              book.totalSentences > 0
                ? Math.min(100, Math.round(((book.currentSentenceIndex + 1) / book.totalSentences) * 100))
                : 0;
            const isFinished = percent >= 100;
            const openItem = () => onOpenBook(book);
            const { icon: typeIcon, cls: typeIconCls } = typeIconFor(book);
            const attachCount = book.noteAttachments?.length || 0;

            return (
              <div
                key={book.id}
                onClick={openItem}
                className="group relative flex flex-col justify-between p-3 rounded-xl border border-stone-200/80 dark:border-stone-800 bg-white/70 dark:bg-stone-900/70 hover:shadow-md transition-all duration-150 cursor-pointer"
              >
                <div>
                  {/* Icon tile (file type at a glance) + title + one-line meta */}
                  <div className="flex items-start gap-2.5 mb-2">
                    <div
                      className={`shrink-0 w-9 h-9 rounded-lg flex items-center justify-center ${typeIconCls}`}
                      title={`Source format: ${book.fileType}`}
                    >
                      {typeIcon}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1 text-[10px] font-mono uppercase tracking-wider text-stone-500 leading-none mb-1">
                        <span>{BOOK_CATEGORY_LABELS[bookCategory(book)]}</span>
                        {isNote && attachCount > 0 && (
                          <span className="opacity-70">· {attachCount}</span>
                        )}
                      </div>
                      <h3
                        className="text-sm font-serif font-bold text-stone-900 dark:text-stone-100 leading-snug line-clamp-1"
                        title={book.title}
                      >
                        {book.title}
                      </h3>
                      <div className="text-[10px] text-stone-500 truncate mt-0.5 flex items-center gap-1">
                        <span className="truncate">
                          {isNote
                            ? `${book.totalSentences} lines · ${attachCount} attachment${attachCount === 1 ? '' : 's'}`
                            : book.author || 'Author Unknown'}
                        </span>
                        {book.audioFileName && (
                          <span title={`Audio: ${book.audioFileName}`} className="shrink-0">
                            <Music className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Progress Stats (compact) */}
                  <div className="flex items-center justify-between text-[10px] font-mono text-stone-500 mb-1 tabular-nums">
                    <span>
                      Sent {book.currentSentenceIndex + 1} / {book.totalSentences}
                    </span>
                    <span className="font-semibold text-stone-700 dark:text-stone-300">
                      {percent}%
                    </span>
                  </div>

                  {/* Progress Bar */}
                  <div className="w-full h-1 bg-stone-200 dark:bg-stone-800 rounded-full overflow-hidden">
                    <div
                      className={`h-full transition-all duration-300 ${
                        isFinished
                          ? 'bg-emerald-600'
                          : 'bg-stone-800 dark:bg-stone-300'
                      }`}
                      style={{ width: `${percent}%` }}
                    />
                  </div>
                </div>

                {/* Bottom row: last-read + compact actions (card opens on click) */}
                <div className="flex items-center justify-between pt-2 mt-2 border-t border-stone-100 dark:border-stone-800/80">
                  <div className="flex items-center gap-1 text-[10px] text-stone-400">
                    <Clock className="w-3 h-3" />
                    <span>{formatLastRead(book.lastReadAt)}</span>
                  </div>
                  <span className="flex items-center gap-0.5">
                      {(isNote || isQuickBook) && (
                        <>
                          {isNote && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              void openNoteEditor(book, true);
                            }}
                            className="p-1 text-stone-400 dark:text-stone-500 hover:text-emerald-700 dark:hover:text-emerald-400 transition-opacity"
                            title="Add page (append at the end)"
                          >
                            <FilePlus className="w-3.5 h-3.5" />
                          </button>
                          )}
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              void openNoteEditor(book, false);
                            }}
                            className="p-1 text-stone-400 dark:text-stone-500 hover:text-stone-700 dark:hover:text-stone-200 transition-opacity"
                            title={isQuickBook ? 'Edit Registered Sentences' : 'Edit note text & attachments'}
                          >
                            <FilePen className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setAudioTargetId(book.id);
                          audioInputRef.current?.click();
                        }}
                        className={`p-1 transition-opacity ${
                          book.audioFileName
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-stone-400 dark:text-stone-500 hover:text-stone-700 dark:hover:text-stone-200'
                        }`}
                        title={
                          book.audioFileName
                            ? `Audio: ${book.audioFileName} (click to replace)`
                            : 'Attach an audio or video file (plays in the Reader)'
                        }
                      >
                        <Music className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          const next = window.prompt(
                            `Rename "${book.title}":`,
                            book.title
                          );
                          const trimmed = next?.trim();
                          if (trimmed && trimmed !== book.title) {
                            void onRenameBook(book.id, trimmed);
                          }
                        }}
                        className="p-1 text-stone-400 hover:text-stone-700 dark:hover:text-stone-200 dark:text-stone-500 transition-opacity"
                        title="Rename"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          if (window.confirm(
                            `Delete "${book.title}" and all data learned from it?\n\n`
                            + 'This removes the book, its text, its citations, and the words saved only from this book. This cannot be undone.',
                          )) {
                            onDeleteBook(book.id);
                          }
                        }}
                        className="p-1 text-stone-400 dark:text-stone-500 hover:text-rose-600 transition-opacity"
                        title="Delete item and all data learned from it"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Shared audio picker: the music button on a card opens this file
          dialog, then the picked file is stored on that card's book. */}
      <input
        ref={audioInputRef}
        type="file"
        accept="audio/*,video/mp4,video/quicktime,.mp3,.m4a,.m4b,.aac,.wav,.ogg,.oga,.opus,.flac,.mp4,.m4v,.mov"
        onChange={handleAudioSelected}
        className="hidden"
      />

      {/* Import File Modal */}
      {isImportModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-2xl shadow-2xl border p-6 bg-white dark:bg-stone-900 border-stone-200 dark:border-stone-800">
            <h3 className="text-lg font-serif font-bold text-stone-900 dark:text-stone-100 mb-2">
              Import Book / Document
            </h3>
            <p className="text-xs text-stone-500 mb-5 leading-relaxed">
              Select a TXT or PDF file. Processed locally in your browser, never transmitted to external servers.
            </p>

            {errorMessage && (
              <div className="mb-4 p-3 rounded-lg bg-rose-500/10 border border-rose-500/20 text-xs text-rose-600 dark:text-rose-400 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{errorMessage}</span>
              </div>
            )}

            <div className="mb-5">
              <div className="text-xs font-semibold text-stone-500 mb-2">
                Category (where it shows in the Library)
              </div>
              <div className="flex items-center gap-1 p-0.5 rounded-lg bg-stone-200/60 dark:bg-stone-800">
                {BOOK_CATEGORIES.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => {
                      setFileImportCategory(cat);
                      setFileCategoryTouched(true);
                    }}
                    className={`flex-1 px-2 py-1.5 text-xs font-medium rounded-md transition-colors ${
                      fileImportCategory === cat
                        ? 'bg-white dark:bg-stone-700 text-stone-900 dark:text-white shadow-xs'
                        : 'text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-100'
                    }`}
                  >
                    {BOOK_CATEGORY_LABELS[cat]}
                  </button>
                ))}
              </div>
            </div>

            <div
              onClick={() => fileInputRef.current?.click()}
              className="border-2 border-dashed border-stone-300 dark:border-stone-700 hover:border-stone-400 rounded-xl p-8 text-center cursor-pointer transition-colors mb-5"
            >
              <Upload className="w-8 h-8 mx-auto text-stone-400 mb-2" />
              <div className="text-sm font-medium text-stone-700 dark:text-stone-300">
                Click to choose a file
              </div>
              <div className="text-[11px] text-stone-400 mt-1">
                Supported formats: .txt, .pdf
              </div>
              <input
                ref={fileInputRef}
                type="file"
                accept=".txt,.pdf"
                onChange={handleFileSelected}
                className="hidden"
              />
            </div>

            {isLoadingFile && (
              <div className="text-center text-xs text-stone-600 dark:text-stone-400 mb-4 animate-pulse">
                Parsing text into sentences...
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button
                onClick={() => {
                  setIsImportModalOpen(false);
                  setFileImportCategory('book');
                  setFileCategoryTouched(false);
                  setErrorMessage(null);
                }}
                className="px-4 py-2 text-xs font-medium text-stone-600 dark:text-stone-400 hover:bg-stone-100 dark:hover:bg-stone-800 rounded-lg"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Quick Registration Modal: センテンス一文, 題名なし → 即リーダー */}
      {isQuickModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="w-full max-w-lg rounded-2xl shadow-2xl border p-5 bg-white dark:bg-stone-900 border-stone-200 dark:border-stone-800">
            <h3 className="text-base font-serif font-bold text-stone-900 dark:text-stone-100 mb-1">
              Quick registration
            </h3>
            <p className="text-xs text-stone-500 mb-4">
              No title needed. Enter a sentence and it opens in the reader right away —
              click any word you do not know to save its meaning on the spot.
            </p>

            {errorMessage && (
              <div className="mb-3 p-2 rounded-lg bg-rose-500/10 border border-rose-500/20 text-xs text-rose-600 dark:text-rose-400 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{errorMessage}</span>
              </div>
            )}

            <textarea
              autoFocus
              rows={4}
              value={quickText}
              onChange={(e) => setQuickText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void handleQuickSubmit();
                }
              }}
              placeholder="Paste or type a sentence here…"
              className="w-full px-3 py-2 text-sm font-serif leading-relaxed rounded-lg border border-stone-300 dark:border-stone-700 bg-transparent focus:ring-2 focus:ring-stone-400 outline-hidden resize-none"
            />

            <div className="flex justify-end gap-2 pt-3">
              <button
                type="button"
                onClick={() => setIsQuickModalOpen(false)}
                className="px-3 py-2 text-xs font-medium text-stone-600 dark:text-stone-400 hover:bg-stone-100 dark:hover:bg-stone-800 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleQuickSubmit()}
                disabled={!quickText.trim()}
                className="flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-stone-800 hover:bg-stone-700 disabled:opacity-40 disabled:pointer-events-none text-white rounded-lg shadow-xs transition-colors"
              >
                <Zap className="w-3.5 h-3.5" />
                Save & Read
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Paste English Text Modal */}
      {isPasteModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="w-full max-w-xl rounded-2xl shadow-2xl border p-6 bg-white dark:bg-stone-900 border-stone-200 dark:border-stone-800">
            <h3 className="text-lg font-serif font-bold text-stone-900 dark:text-stone-100 mb-2">
              Paste English Text
            </h3>
            <p className="text-xs text-stone-500 mb-4">
              Paste any article, excerpt, or story you want to read sentence-by-sentence.
            </p>

            <form onSubmit={handlePasteSubmit} className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-stone-500 mb-1">
                    Title
                  </label>
                  <input
                    type="text"
                    required
                    value={pasteTitle}
                    onChange={(e) => setPasteTitle(e.target.value)}
                    placeholder="e.g. Daily Essay"
                    className="w-full px-3 py-2 text-xs rounded-lg border border-stone-300 dark:border-stone-700 bg-transparent focus:ring-2 focus:ring-stone-400 outline-hidden"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-stone-500 mb-1">
                    Author / Source
                  </label>
                  <input
                    type="text"
                    value={pasteAuthor}
                    onChange={(e) => setPasteAuthor(e.target.value)}
                    placeholder="e.g. Orwell"
                    className="w-full px-3 py-2 text-xs rounded-lg border border-stone-300 dark:border-stone-700 bg-transparent focus:ring-2 focus:ring-stone-400 outline-hidden"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="col-span-2">
                  <label className="block text-xs font-semibold text-stone-500 mb-1">
                    Category (where it shows in the Library)
                  </label>
                  <div className="flex items-center gap-1 p-0.5 rounded-lg bg-stone-200/60 dark:bg-stone-800">
                    {BOOK_CATEGORIES.map((cat) => (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setPasteCategory(cat)}
                        className={`flex-1 px-2 py-1.5 text-xs font-medium rounded-md transition-colors ${
                          pasteCategory === cat
                            ? 'bg-white dark:bg-stone-700 text-stone-900 dark:text-white shadow-xs'
                            : 'text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-100'
                        }`}
                      >
                        {BOOK_CATEGORY_LABELS[cat]}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-stone-500 mb-1">
                  Text *
                </label>
                <textarea
                  required
                  rows={8}
                  value={pasteContent}
                  onChange={(e) => setPasteContent(e.target.value)}
                  placeholder="Paste English paragraphs here..."
                  className="w-full px-3 py-2 text-xs font-serif leading-relaxed rounded-lg border border-stone-300 dark:border-stone-700 bg-transparent focus:ring-2 focus:ring-stone-400 outline-hidden"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsPasteModalOpen(false)}
                  className="px-4 py-2 text-xs font-medium text-stone-600 dark:text-stone-400 hover:bg-stone-100 dark:hover:bg-stone-800 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-medium bg-stone-800 hover:bg-stone-700 text-white rounded-lg shadow-xs"
                >
                  Add to Library & Read
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Note Editor Modal (create + edit) */}
      {noteModalState && (
        <NoteEditorModal
          noteId={noteModalState.noteId}
          initialTitle={noteModalState.title}
          initialPages={noteModalState.pages}
          onSave={handleNoteSave}
          onCancel={() => setNoteModalState(null)}
          appendMode={noteModalState.appendMode}
          mode={noteModalState.noteId === QUICK_BOOK_ID ? 'quick' : 'note'}
        />
      )}
    </div>
  );
};
