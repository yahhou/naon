import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Maximize2,
  Columns,
  Copy,
  Check,
  X,
  FilePen,
  FilePlus,
} from 'lucide-react';
import { Book, NoteAttachment, Sentence, Vocabulary, ReadingSettings } from '../types';
import { InteractiveSentence, SelectedTokenRef } from './InteractiveSentence';
import { SelectionToolbar } from './SelectionToolbar';
import { NoteEditorModal } from './NoteEditorModal';
import { QUICK_BOOK_ID } from './LibraryView';
import {
  buildNotePages,
  buildNoteRows,
  NotePageDraft,
} from '../services/notePages';
import { dbService } from '../services/db';
import { TokenSpan } from '../services/textMatcher';
import { bookCategory } from '../utils/bookCategory';

interface ReaderViewProps {
  book: Book;
  sentences: Sentence[];
  vocabularyList: Vocabulary[];
  settings: ReadingSettings;
  onUpdateProgress: (bookId: string, sentenceIndex: number) => void;
  onSelectWordToRegister: (word: string, currentSentenceText: string, sentenceIndex: number) => void;
  onRegisterExpression: (
    expression: string,
    currentSentenceText: string,
    sentenceIndex: number,
    selectedTokens?: SelectedTokenRef[],
    isDiscontinuous?: boolean
  ) => void;
  onEditVocab: (vocab: Vocabulary) => void;
  onDeleteVocab: (vocabId: string) => void;
  onStatusChange: (vocab: Vocabulary, status: Vocabulary['status']) => void;
  onRecordEncounter?: (vocab: Vocabulary) => void;
  onUpdateSettings: (newSettings: ReadingSettings) => void;
  onBackToLibrary: () => void;
  /** Reloads the book + its sentences from the DB (called after a note is
   *  edited in place so the reader re-renders with the new text). */
  onBookUpdated?: (bookId: string) => Promise<void>;
}

export const ReaderView: React.FC<ReaderViewProps> = ({
  book,
  sentences,
  vocabularyList,
  settings,
  onUpdateProgress,
  onSelectWordToRegister,
  onRegisterExpression,
  onEditVocab,
  onDeleteVocab,
  onStatusChange,
  onRecordEncounter,
  onUpdateSettings,
  onBackToLibrary,
  onBookUpdated,
}) => {
  const isNote = bookCategory(book) === 'note';
  /** Quick registration's one-and-only book: it gets the in-reader edit
   *  button too (the user asked to edit the page they opened right away). */
  const isQuick = book.id === QUICK_BOOK_ID;
  const [currentIndex, setCurrentIndex] = useState(book.currentSentenceIndex || 0);
  const [stagedTokens, setStagedTokens] = useState<SelectedTokenRef[]>([]);
  const [selectionToolbarState, setSelectionToolbarState] = useState<{
    text: string;
    position: { top: number; left: number };
  } | null>(null);
  const [copied, setCopied] = useState(false);
  // ---------------- Notes: attachments & inline editing ----------------
  // Object URLs of the note's attachment blobs (images render as thumbnails,
  // audio/video as players). Reset per book + attachment list.
  const [attachmentUrls, setAttachmentUrls] = useState<Map<string, string>>(new Map());
  const [lightboxAttachment, setLightboxAttachment] = useState<NoteAttachment | null>(null);
  /** null = closed; 'edit' = full edit; 'append' = "+ page" (keep writing
   *  at the end, caret parked there). */
  const [noteEditorMode, setNoteEditorMode] = useState<null | 'edit' | 'append'>(null);

  useEffect(() => {
    let cancelled = false;
    const attachments = book.noteAttachments || [];
    if (!isNote || attachments.length === 0) {
      setAttachmentUrls(new Map());
      return;
    }
    (async () => {
      const urls = new Map<string, string>();
      for (const a of attachments) {
        const blob = await dbService.getNoteAttachmentBlob(a.id);
        if (blob && !cancelled) {
          urls.set(a.id, URL.createObjectURL(blob.blob));
        }
      }
      if (!cancelled) setAttachmentUrls(urls);
    })();
    return () => {
      cancelled = true;
      setAttachmentUrls((prev) => {
        for (const url of prev.values()) URL.revokeObjectURL(url);
        return new Map();
      });
    };
  }, [isNote, book.id, book.noteAttachments]);

  /** Rebuilds the note's pages from the sentence rows (grouped by
   *  pageIndex/paragraph) for the editor prefill. */
  const buildNotePagesForEditor = () =>
    buildNotePages(sentences, book.noteAttachments || []);

  /** Persists an edit: re-splits each page's text into sentences, swaps
   *  attachment blobs, then refreshes the reader via onBookUpdated. */
  const handleNoteSave = async (
    title: string,
    pages: NotePageDraft[],
  ) => {
    {
      const attachments = pages.flatMap((p) => p.attachments);
      for (const { metadata, file } of attachments) {
        if (file) {
          await dbService.saveNoteAttachment(
            book.id,
            metadata.id,
            file,
            metadata.fileName || metadata.id,
            metadata.mimeType || file.type,
          );
        }
      }
      const keptIds = new Set(attachments.map((a) => a.metadata.id));
      const removed = (book.noteAttachments || [])
        .map((a) => a.id)
        .filter((id) => !keptIds.has(id));
      if (removed.length > 0) await dbService.deleteNoteAttachments(removed);

      const { sentences: newSentences, noteAttachments } = buildNoteRows(
        book.id,
        pages,
      );
      if (newSentences.length === 0) {
        throw new Error('The note body contains no readable text.');
      }
      // "+ page": resume at the first NEW sentence — a brand-new final page
      // starts at that page's first sentence, otherwise this is a normal
      // top reset.
      const originalCount = sentences.length;
      let resumeIndex =
        noteEditorMode === 'append'
          ? Math.max(0, Math.min(originalCount, newSentences.length - 1))
          : 0;
      if (noteEditorMode === 'append' && pages.length > 1) {
        const lastPageIndex = pages.length - 1;
        const firstOfLastPage = newSentences.findIndex(
          (s) => s.pageIndex === lastPageIndex,
        );
        if (firstOfLastPage > originalCount - 1) {
          resumeIndex = firstOfLastPage;
        }
      }
      // Quick edit: the card title is STICKY — whatever title was decided at
      // first quick registration stays (edits/appends never rename the card).
      // The reader still STAYS at the sentence the user was on (clamped) —
      // an edit must not throw them back to line 1.
      const isQuickEdit = isQuick;
      const finalTitle = isQuickEdit ? book.title : title;
      const updatedBook: Book = {
        ...book,
        title: finalTitle,
        totalSentences: newSentences.length,
        currentSentenceIndex: isQuickEdit
          ? Math.max(0, Math.min(book.currentSentenceIndex || 0, newSentences.length - 1))
          : resumeIndex,
        lastReadAt: Date.now(),
        noteAttachments,
      };
      await dbService.saveNote(updatedBook, newSentences);
      setNoteEditorMode(null);
      await onBookUpdated?.(book.id);
    }
  };

  // Page-aware note media: the page the reader currently sits in determines
  // which attachment tops the text (one video per page).
  const currentNotePage = sentences[currentIndex]?.pageIndex || 0;
  const currentNotePageAttachments = isNote
    ? (book.noteAttachments || []).filter(
        (a) => (a.page || 0) === currentNotePage,
      )
    : [];

  const lastStagedRef = useRef<{ id: string; time: number }>({ id: '', time: 0 });
  const wheelDeltaRef = useRef(0);
  const lastWheelNavigationRef = useRef(0);
  const copyFeedbackTimeoutRef = useRef<number | null>(null);

  // Sync internal index if book changes
  useEffect(() => {
    setCurrentIndex(book.currentSentenceIndex || 0);
    setStagedTokens([]);
  }, [book.id]);

  const total = sentences.length;
  const currentSentence = sentences[currentIndex] || sentences[0];

  // Navigate functions
  const goToNext = useCallback(() => {
    if (currentIndex < total - 1) {
      const nextIdx = currentIndex + 1;
      setCurrentIndex(nextIdx);
      setStagedTokens([]);
      onUpdateProgress(book.id, nextIdx);
    }
  }, [currentIndex, total, book.id, onUpdateProgress]);

  const goToPrev = useCallback(() => {
    if (currentIndex > 0) {
      const prevIdx = currentIndex - 1;
      setCurrentIndex(prevIdx);
      setStagedTokens([]);
      onUpdateProgress(book.id, prevIdx);
    }
  }, [currentIndex, book.id, onUpdateProgress]);

  // Treat a deliberate mouse wheel/trackpad gesture as one sentence navigation.
  // Accumulating small deltas keeps trackpads from advancing on every tiny movement.
  const handleWheelNavigation = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;

    e.preventDefault();
    wheelDeltaRef.current += e.deltaY;

    const now = Date.now();
    if (Math.abs(wheelDeltaRef.current) < 60 || now - lastWheelNavigationRef.current < 280) return;

    if (wheelDeltaRef.current > 0) {
      goToNext();
    } else {
      goToPrev();
    }

    wheelDeltaRef.current = 0;
    lastWheelNavigationRef.current = now;
  }, [goToNext, goToPrev]);

  const handleCopyVisibleText = useCallback(async () => {
    const visibleSentences = settings.readingMode === 'context'
      ? sentences.slice(Math.max(0, currentIndex - 1), currentIndex + 2)
      : currentSentence
        ? [currentSentence]
        : [];
    const text = visibleSentences.map((sentence) => sentence.text).join('\n\n');

    if (!text) return;

    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      textarea.remove();
    }

    setCopied(true);
    if (copyFeedbackTimeoutRef.current) window.clearTimeout(copyFeedbackTimeoutRef.current);
    copyFeedbackTimeoutRef.current = window.setTimeout(() => setCopied(false), 1800);
  }, [currentSentence, currentIndex, sentences, settings.readingMode]);

  useEffect(() => () => {
    if (copyFeedbackTimeoutRef.current) window.clearTimeout(copyFeedbackTimeoutRef.current);
  }, []);

  // Register all currently staged tokens
  const handleRegisterFromStagedTokens = useCallback((tokensToUse?: SelectedTokenRef[]) => {
    const tokens = tokensToUse || stagedTokens;
    if (tokens.length === 0 || !currentSentence) return;

    if (tokens.length === 1) {
      onSelectWordToRegister(tokens[0].cleanWord, currentSentence.text, currentIndex);
      setStagedTokens([]);
      return;
    }

    const sortedTokens = [...tokens].sort((a, b) => a.startIndex - b.startIndex);

    let isDiscontinuous = false;
    for (let i = 0; i < sortedTokens.length - 1; i++) {
      const cur = sortedTokens[i];
      const next = sortedTokens[i + 1];
      const gapText = currentSentence.text.slice(cur.endIndex, next.startIndex).trim();
      if (gapText.length > 0) {
        isDiscontinuous = true;
        break;
      }
    }

    const expressionDisplay = isDiscontinuous
      ? sortedTokens.map((t) => t.cleanWord).join(' ... ')
      : sortedTokens.map((t) => t.cleanWord).join(' ');

    onRegisterExpression(
      expressionDisplay,
      currentSentence.text,
      currentIndex,
      sortedTokens,
      isDiscontinuous
    );

    setStagedTokens([]);
  }, [stagedTokens, currentSentence, currentIndex, onSelectWordToRegister, onRegisterExpression]);

  // Keyboard navigation
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') return;

      if (e.key === 'Escape') {
        if (stagedTokens.length > 0) {
          e.preventDefault();
          setStagedTokens([]);
          return;
        }
      }

      if (e.key === 'Enter' && stagedTokens.length > 0) {
        e.preventDefault();
        handleRegisterFromStagedTokens();
        return;
      }

      if (!settings.keyboardShortcutsEnabled) return;

      if (e.key === 'ArrowRight' || e.key === ' ') {
        e.preventDefault();
        goToNext();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goToPrev();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [goToNext, goToPrev, settings, stagedTokens, handleRegisterFromStagedTokens]);

  const handleRightClickToken = (token: TokenSpan, _e: React.MouseEvent) => {
    if (!token.isWord || !token.cleanWord) return;

    const tokenRef: SelectedTokenRef = {
      id: token.id,
      text: token.text,
      cleanWord: token.cleanWord,
      startIndex: token.startIndex,
      endIndex: token.endIndex,
    };

    const now = Date.now();
    const isAlreadyStaged = stagedTokens.some(
      (st) =>
        (st.startIndex === token.startIndex && st.endIndex === token.endIndex) ||
        st.id === token.id
    );

    if (isAlreadyStaged) {
      if (now - lastStagedRef.current.time < 300 && lastStagedRef.current.id === token.id) {
        return;
      }
      handleRegisterFromStagedTokens(stagedTokens);
    } else {
      lastStagedRef.current = { id: token.id, time: now };
      setStagedTokens((prev) => {
        const next = [...prev, tokenRef];
        next.sort((a, b) => a.startIndex - b.startIndex);
        return next;
      });
    }
  };

  const removeSingleStagedToken = (tokenId: string) => {
    setStagedTokens((prev) => prev.filter((t) => t.id !== tokenId));
  };

  const handleTextSelection = (text: string, rect: DOMRect) => {
    setSelectionToolbarState({
      text,
      position: {
        top: rect.top + window.scrollY,
        left: rect.left + rect.width / 2,
      },
    });
  };

  const progressPercent = total > 0 ? (((currentIndex + 1) / total) * 100).toFixed(1) : '0';

  const fontClass =
    settings.fontFamily === 'merriweather'
      ? 'font-merriweather-reading'
      : settings.fontFamily === 'sans'
      ? 'font-sans-reading'
      : 'font-serif-reading';

  const copyButton = (
    <button
      onClick={handleCopyVisibleText}
      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-stone-600 dark:text-stone-400 bg-stone-100/80 dark:bg-stone-800/80 hover:text-stone-900 dark:hover:text-stone-100 hover:bg-stone-200 dark:hover:bg-stone-700 transition-colors shadow-xs"
      title="Copy text currently shown"
      aria-label="Copy text currently shown"
    >
      {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
    </button>
  );

  // Tap/click the left or right half of the reading area to move between
  // sentences. Word/vendor interactions are excluded so vocabulary popups and
  // staged-word picking never cause page turns.
  const handleViewportClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement;
      if (target.closest('button, a, [data-group-id], svg, [data-popup]')) return;

      // A drag-selection ends with a click inside the area — never navigate.
      const selection = window.getSelection();
      if (selection && selection.toString().trim().length > 0) return;

      const rect = e.currentTarget.getBoundingClientRect();
      const x = e.clientX - rect.left;
      if (x < rect.width / 2) {
        goToPrev();
      } else {
        goToNext();
      }
    },
    [goToPrev, goToNext],
  );

  if (!currentSentence && total === 0) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] text-center p-8">
        <p className="text-stone-500 mb-4">This book contains no text.</p>
        <button
          onClick={onBackToLibrary}
          className="px-4 py-2 text-sm bg-stone-800 text-white rounded-lg hover:bg-stone-700 transition-colors"
        >
          Back to Library
        </button>
      </div>
    );
  }

  return (
    <div
      onContextMenu={(e) => e.preventDefault()}
      className="flex flex-col h-[calc(100vh-4rem)] max-w-5xl mx-auto px-4 sm:px-6 select-text relative"
    >
      {/* Reader Sub-Bar: Pure English, Clean, Clutter-Free */}
      <div className="flex items-center justify-between py-2 border-b border-stone-200/80 dark:border-stone-800 text-xs text-stone-500 shrink-0">
        <div className="flex items-center gap-2 truncate">
          <button
            onClick={onBackToLibrary}
            className="hover:text-stone-900 dark:hover:text-stone-100 font-medium transition-colors"
          >
            Library
          </button>
          <span>/</span>
          <span className="font-serif font-medium text-stone-800 dark:text-stone-200 truncate max-w-xs">
            {book.title}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* Notes are user-editable: title, body and attachments. The Quick
              book gets the plain Edit button (text-only editor). */}
          {isNote && (
            <>
              <button
                onClick={() => setNoteEditorMode('append')}
                className="flex items-center gap-1 px-2.5 py-1 rounded-md border border-emerald-300 dark:border-emerald-800 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-900/40 transition-colors"
                title="Add page — append at the end"
              >
                <FilePlus className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Page</span>
              </button>
            </>
          )}
          {(isNote || isQuick) && (
            <button
              onClick={() => setNoteEditorMode('edit')}
              className="flex items-center gap-1 px-2.5 py-1 rounded-md border border-stone-300 dark:border-stone-700 text-stone-600 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-stone-800 transition-colors"
              title={isQuick ? 'Edit this sentence' : 'Edit this note'}
            >
              <FilePen className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Edit</span>
            </button>
          )}
          {/* Clean Mode Switcher */}
          <div className="flex items-center gap-1 p-0.5 rounded-lg bg-stone-200/60 dark:bg-stone-800 text-stone-600 dark:text-stone-400">
            <button
              onClick={() => onUpdateSettings({ ...settings, readingMode: 'focus' })}
              className={`flex items-center gap-1 px-2.5 py-1 rounded-md font-medium transition-colors ${
                settings.readingMode === 'focus'
                  ? 'bg-white dark:bg-stone-700 text-stone-900 dark:text-white shadow-xs'
                  : 'hover:text-stone-900 dark:hover:text-stone-100'
              }`}
              title="Single-sentence focus mode"
            >
              <Maximize2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Focus</span>
            </button>

            <button
            onClick={() => onUpdateSettings({ ...settings, readingMode: 'context' })}
            className={`flex items-center gap-1 px-2.5 py-1 rounded-md font-medium transition-colors ${
              settings.readingMode === 'context'
                ? 'bg-white dark:bg-stone-700 text-stone-900 dark:text-white shadow-xs'
                : 'hover:text-stone-900 dark:hover:text-stone-100'
            }`}
            title="Show surrounding sentences"
          >
            <Columns className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Context</span>
            </button>
          </div>
        </div>
      </div>

      {/* NOTE attachments strip: the CURRENT page's media only — one video
          tops its page's text, other pages' media appears when you reach them */}
      {isNote && currentNotePageAttachments.length > 0 && (
        <div className="shrink-0 py-3 border-b border-stone-200/80 dark:border-stone-800">
          <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-stone-400 mb-2">
            Page {(sentences[currentIndex]?.pageIndex || 0) + 1}
          </div>
          <div className="flex flex-wrap gap-2 items-start">
            {currentNotePageAttachments.map((a: NoteAttachment) => {
              const url = attachmentUrls.get(a.id);
              if (!url) return null;
              if (a.type === 'image') {
                return (
                  <button
                    key={a.id}
                    onClick={() => setLightboxAttachment(a)}
                    title={a.fileName || 'Image'}
                  >
                    <img
                      src={url}
                      alt={a.fileName || 'Attachment'}
                      className="max-h-28 max-w-[140px] rounded-lg object-cover cursor-zoom-in"
                    />
                  </button>
                );
              }
              if (a.type === 'audio') {
                return <audio key={a.id} src={url} controls className="w-full max-w-xs" />;
              }
              // Note videos loop automatically: opening the page starts
              // playback on repeat. Muted, because browsers (Android WebView
              // included) block unmuted autoplay — the user unmutes via the
              // controls if the clip has sound.
              return (
                <video
                  key={a.id}
                  src={url}
                  controls
                  autoPlay
                  loop
                  muted
                  playsInline
                  className="w-full max-w-sm max-h-52 rounded-lg bg-black"
                />
              );
            })}
          </div>
        </div>
      )}

      {/* Main Reading Viewport */}
      <div
        onWheel={handleWheelNavigation}
        onClick={handleViewportClick}
        className="flex-1 flex flex-col justify-center items-center py-6 overflow-y-auto"
      >
        {/* MODE 1: FOCUS MODE */}
        {settings.readingMode === 'focus' && (
          <div className="relative w-full max-w-3xl min-w-0 my-auto text-center px-16 sm:px-20 lg:px-24">
            <div className="mb-3">{copyButton}</div>
            <div
              style={{
                fontSize: `${settings.fontSize}px`,
                lineHeight: settings.lineHeight,
                letterSpacing: `${settings.letterSpacing}em`,
              }}
              className={`${fontClass} font-normal tracking-normal break-words transition-all text-stone-900 dark:text-stone-100`}
            >
              <InteractiveSentence
                sentence={currentSentence}
                vocabularyList={vocabularyList}
                settings={settings}
                isActive={true}
                stagedTokens={stagedTokens}
                onRightClickToken={handleRightClickToken}
                onSelectWord={(word) => onSelectWordToRegister(word, currentSentence.text, currentIndex)}
                onConfirmStagedRegistration={() => handleRegisterFromStagedTokens()}
                onEditVocab={onEditVocab}
                onDeleteVocab={onDeleteVocab}
                onStatusChange={onStatusChange}
                onRecordEncounter={onRecordEncounter}
                onTextSelection={handleTextSelection}
              />
            </div>
          </div>
        )}

        {/* MODE 2: CONTEXT MODE */}
        {settings.readingMode === 'context' && (
          <div className="relative w-full max-w-3xl min-w-0 my-auto px-16 sm:px-20 lg:px-24">
            <div className="text-center mb-3">{copyButton}</div>
            <div className="space-y-6">
            {currentIndex > 0 && sentences[currentIndex - 1] && (
              <div
                onClick={(e) => {
                  e.stopPropagation();
                  goToPrev();
                }}
                className="opacity-40 hover:opacity-75 transition-opacity cursor-pointer text-center text-stone-600 dark:text-stone-400"
                style={{ fontSize: `${Math.max(16, settings.fontSize - 4)}px` }}
              >
                <InteractiveSentence
                  sentence={sentences[currentIndex - 1]}
                  vocabularyList={vocabularyList}
                    settings={settings}
                  isActive={false}
                  stagedTokens={[]}
                  onRightClickToken={() => {}}
                  onSelectWord={(word) => onSelectWordToRegister(word, sentences[currentIndex - 1].text, currentIndex - 1)}
                  onEditVocab={onEditVocab}
                  onDeleteVocab={onDeleteVocab}
                  onStatusChange={onStatusChange}
                  onRecordEncounter={onRecordEncounter}
                  onTextSelection={handleTextSelection}
                />
              </div>
            )}

            <div
              className={`p-6 rounded-2xl border text-center transition-all shadow-sm ${
                settings.theme === 'dark'
                  ? 'bg-stone-900/60 border-stone-800'
                  : 'bg-white/80 border-stone-200/80 shadow-stone-200/50'
              }`}
            >
              <div
                style={{
                  fontSize: `${settings.fontSize}px`,
                  lineHeight: settings.lineHeight,
                  letterSpacing: `${settings.letterSpacing}em`,
                }}
                className={`${fontClass} font-normal break-words text-stone-900 dark:text-stone-100`}
              >
                <InteractiveSentence
                  sentence={currentSentence}
                  vocabularyList={vocabularyList}
                    settings={settings}
                  isActive={true}
                  stagedTokens={stagedTokens}
                  onRightClickToken={handleRightClickToken}
                  onSelectWord={(word) => onSelectWordToRegister(word, currentSentence.text, currentIndex)}
                  onConfirmStagedRegistration={() => handleRegisterFromStagedTokens()}
                  onEditVocab={onEditVocab}
                  onDeleteVocab={onDeleteVocab}
                  onStatusChange={onStatusChange}
                  onRecordEncounter={onRecordEncounter}
                  onTextSelection={handleTextSelection}
                />
              </div>
            </div>

            {currentIndex < total - 1 && sentences[currentIndex + 1] && (
              <div
                onClick={(e) => {
                  e.stopPropagation();
                  goToNext();
                }}
                className="opacity-40 hover:opacity-75 transition-opacity cursor-pointer text-center text-stone-600 dark:text-stone-400"
                style={{ fontSize: `${Math.max(16, settings.fontSize - 4)}px` }}
              >
                <InteractiveSentence
                  sentence={sentences[currentIndex + 1]}
                  vocabularyList={vocabularyList}
                    settings={settings}
                  isActive={false}
                  stagedTokens={[]}
                  onRightClickToken={() => {}}
                  onSelectWord={(word) => onSelectWordToRegister(word, sentences[currentIndex + 1].text, currentIndex + 1)}
                  onEditVocab={onEditVocab}
                  onDeleteVocab={onDeleteVocab}
                  onStatusChange={onStatusChange}
                  onRecordEncounter={onRecordEncounter}
                  onTextSelection={handleTextSelection}
                />
              </div>
            )}
            </div>
          </div>
        )}
      </div>

      {/* STAGED WORDS CONFIRMATION CHIP: Minimal, Clean, English */}
      {stagedTokens.length > 0 && (
        <div className="fixed bottom-20 left-1/2 -translate-x-1/2 z-40 flex items-center gap-2.5 px-3.5 py-2 rounded-xl bg-stone-900/95 dark:bg-stone-800/95 text-stone-100 shadow-2xl backdrop-blur-md animate-in slide-in-from-bottom-2 duration-150">
          <div className="flex items-center gap-1.5 text-xs">
            <span className="text-stone-400">Selected:</span>
          </div>

          <div className="flex items-center gap-1.5 text-xs font-mono">
            {stagedTokens.map((t, i) => (
              <React.Fragment key={t.id}>
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-stone-800 dark:bg-stone-700 text-stone-200 font-medium">
                  <span>{t.cleanWord}</span>
                  <button
                    onClick={() => removeSingleStagedToken(t.id)}
                    className="hover:text-rose-400 ml-0.5 text-stone-400"
                    title="Remove this word"
                  >
                    ×
                  </button>
                </span>
                {i < stagedTokens.length - 1 && <span className="text-stone-500">...</span>}
              </React.Fragment>
            ))}
          </div>

          <button
            onClick={() => handleRegisterFromStagedTokens()}
            className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-stone-100 text-stone-900 hover:bg-white font-medium text-xs shadow-xs transition-colors ml-1"
            title="Save expression (Enter / Right-click again)"
          >
            <Check className="w-3.5 h-3.5" />
            <span>Save</span>
          </button>

          <button
            onClick={() => setStagedTokens([])}
            className="p-1 rounded-md text-stone-400 hover:text-white transition-colors"
            title="Clear all (Esc)"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Floating Drag Selection Toolbar */}
      {selectionToolbarState && (
        <SelectionToolbar
          position={selectionToolbarState.position}
          selectedText={selectionToolbarState.text}
          onRegisterExpression={(expr) => {
            onRegisterExpression(expr, currentSentence.text, currentIndex);
            setSelectionToolbarState(null);
          }}
          onLookup={(word) => {
            onSelectWordToRegister(word, currentSentence.text, currentIndex);
            setSelectionToolbarState(null);
          }}
          onClose={() => setSelectionToolbarState(null)}
        />
      )}

      {/* Footer Controls */}
      <div className="py-3 border-t border-stone-200/80 dark:border-stone-800 shrink-0">
        <div className="text-center mb-2">
          <div className="text-center font-mono text-xs text-stone-500 tabular-nums">
            <span>{currentIndex + 1} / {total}</span>
            <span className="text-[11px] text-stone-400 ml-1.5">({progressPercent}%)</span>
          </div>
        </div>

        {/* Progress Slider */}
        <div className="max-w-xl mx-auto px-2">
          <input
            type="range"
            min={0}
            max={Math.max(0, total - 1)}
            value={currentIndex}
            onChange={(e) => {
              const val = Number(e.target.value);
              setCurrentIndex(val);
              onUpdateProgress(book.id, val);
            }}
            className="w-full h-1 bg-stone-300 dark:bg-stone-700 rounded-lg appearance-none cursor-pointer accent-stone-700"
          />
        </div>
      </div>

      {/* Attachment Lightbox */}
      {lightboxAttachment && (
        <div
          className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4"
          onClick={() => setLightboxAttachment(null)}
        >
          {lightboxAttachment.type === 'image' && attachmentUrls.get(lightboxAttachment.id) && (
            <img
              src={attachmentUrls.get(lightboxAttachment.id)}
              alt={lightboxAttachment.fileName || 'Attachment'}
              className="max-h-full max-w-full object-contain"
            />
          )}
          {lightboxAttachment.type !== 'image' && attachmentUrls.get(lightboxAttachment.id) &&
            (lightboxAttachment.type === 'audio' ? (
              <audio
                src={attachmentUrls.get(lightboxAttachment.id)}
                controls
                autoPlay
                className="w-full max-w-md"
              />
            ) : (
              <video
                src={attachmentUrls.get(lightboxAttachment.id)}
                controls
                autoPlay
                loop
                playsInline
                className="max-h-full max-w-full"
              />
            ))}
          <button
            onClick={() => setLightboxAttachment(null)}
            className="absolute top-4 right-4 p-2 text-white/80 hover:text-white"
            title="Close"
          >
            <X className="w-6 h-6" />
          </button>
        </div>
      )}

      {/* Note Editor (edit / add-page) — also serves the Quick book
          (mode 'quick': no title field, no attachments). */}
      {(isNote || isQuick) && noteEditorMode !== null && (
        <NoteEditorModal
          noteId={book.id}
          initialTitle={book.title}
          initialPages={buildNotePagesForEditor().map((p, i) =>
            noteEditorMode === 'append' && i === buildNotePagesForEditor().length - 1
              ? { ...p, text: p.text + (p.text ? '\n\n' : '') }
              : p,
          )}
          appendMode={noteEditorMode === 'append'}
          onSave={handleNoteSave}
          onCancel={() => setNoteEditorMode(null)}
          mode={isQuick ? 'quick' : 'note'}
        />
      )}
    </div>
  );
};
