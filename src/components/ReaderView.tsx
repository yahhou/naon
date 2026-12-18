import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Maximize2,
  Columns,
  Copy,
  Check,
  X,
  FilePen,
  FilePlus,
  Play,
  Pause,
  RotateCcw,
  RotateCw,
  Eye,
  EyeOff,
} from 'lucide-react';
import { Book, NoteAttachment, Sentence, Vocabulary, ReadingSettings } from '../types';
import { VocabularyGrade } from '../services/training';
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

/** mm:ss label for the audio bar. */
function formatAudioTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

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
  grades?: Map<string, VocabularyGrade>;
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
  grades,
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

  // ---------------- Book audio (listen while reading) ----------------
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioPlaying, setAudioPlaying] = useState(false);
  const [audioTime, setAudioTime] = useState(0);
  const [audioDuration, setAudioDuration] = useState(0);
  /** Seconds marked with Shift as "I did not catch this". */
  const [audioMarks, setAudioMarks] = useState<number[]>(book.audioMarks || []);
  const [audioError, setAudioError] = useState<string | null>(null);
  /** Mime type of the loaded file: MP4 / MOV files need a video element. */
  const [audioMimeType, setAudioMimeType] = useState('');
  /** MP4 / MOV files carry a picture: show it above the audio bar. */
  const [videoVisible, setVideoVisible] = useState(true);
  const audioRef = useRef<HTMLMediaElement | null>(null);
  /** Playback position to restore once the file's metadata is loaded. */
  const resumeAudioAtRef = useRef(book.mediaPosition || 0);
  /** Throttle for position saves while the audio plays. */
  const audioSavedAtRef = useRef(0);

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

  // Load the book's listening track from the local DB as an object URL.
  useEffect(() => {
    let cancelled = false;
    setAudioError(null);
    setAudioPlaying(false);
    setAudioDuration(0);
    setAudioTime(0);
    resumeAudioAtRef.current = book.mediaPosition || 0;
    setAudioMimeType(book.audioMimeType || '');
    if (!book.audioFileName) {
      setAudioUrl(null);
      return;
    }
    void (async () => {
      const stored = await dbService.getBookAudio(book.id);
      if (cancelled) return;
      if (!stored) {
        setAudioUrl(null);
        setAudioError('The audio file could not be found.');
        return;
      }
      setAudioMimeType(stored.mimeType || stored.blob.type || book.audioMimeType || '');
      setAudioUrl(URL.createObjectURL(stored.blob));
    })();
    return () => {
      cancelled = true;
    };
  }, [book.id, book.audioFileName]);

  // Free the object URL when it is replaced or the reader closes.
  useEffect(() => {
    const url = audioUrl;
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [audioUrl]);

  /** Saves the current playback second so the next open resumes there. */
  const saveAudioPosition = useCallback(() => {
    const el = audioRef.current;
    if (!el || !book.audioFileName) return;
    if (!Number.isFinite(el.currentTime)) return;
    void dbService.updateMediaPosition(book.id, el.currentTime);
  }, [book.id, book.audioFileName]);

  useEffect(() => saveAudioPosition, [saveAudioPosition]);

  const toggleAudio = useCallback(() => {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      void el.play().catch(() => {
        setAudioError('This audio file cannot play on this device.');
      });
    } else {
      el.pause();
    }
  }, []);

  /** Shows the video picture full screen (MP4 / MOV files only). */
  const requestVideoFullscreen = useCallback(() => {
    const el = audioRef.current as HTMLVideoElement | null;
    if (!el || !el.requestFullscreen) return;
    const promise = el.requestFullscreen();
    if (promise) void promise.catch(() => {});
  }, []);

  const seekAudioBy = useCallback((delta: number) => {
    const el = audioRef.current;
    if (!el) return;
    const limit = Number.isFinite(el.duration) ? el.duration : el.currentTime + Math.max(0, delta);
    el.currentTime = Math.max(0, Math.min(limit, el.currentTime + delta));
    setAudioTime(el.currentTime);
  }, []);

  const handleRemoveAudio = async () => {
    if (!window.confirm('Remove the audio file from this book?')) return;
    audioRef.current?.pause();
    await dbService.removeBookAudio(book.id);
    await onBookUpdated?.(book.id);
  };

  /** True once the audio file is ready — Space / Z / X then control it. */
  const hasAudio = Boolean(audioUrl);
  /** Seconds the Z / X keys move (Settings → Audio Seek Step). */
  const audioStep = settings.audioSeekStep || 1;
  /** Some files (MP4 / MOV) are video containers — play them in a video
   *  element, which still gives the sound track. */
  const audioIsVideo = audioMimeType.startsWith('video/');

  /** Current marks, readable inside key handlers without stale closures. */
  const marksRef = useRef<number[]>(book.audioMarks || []);
  /** Shift hold timer: a long hold removes a mark instead of adding one. */
  const shiftTimerRef = useRef<number | null>(null);
  const shiftLongFiredRef = useRef(false);

  /** Marks belong to one audio file: reload them when the file changes. */
  useEffect(() => {
    const marks = book.audioMarks || [];
    marksRef.current = marks;
    setAudioMarks(marks);
  }, [book.id, book.audioFileName]);

  /** Saves marks to the book and refreshes the library card. */
  const persistMarks = useCallback(
    (next: number[]) => {
      marksRef.current = next;
      setAudioMarks(next);
      void dbService
        .saveBookAudioMarks(book.id, next)
        .then(() => onBookUpdated?.(book.id))
        .catch((err) => {
          console.error('Failed to save audio marks:', err);
        });
    },
    [book.id, onBookUpdated],
  );

  /** Shift: mark the current second so Z can return to it. */
  const addAudioMark = useCallback(() => {
    const el = audioRef.current;
    if (!el || !Number.isFinite(el.currentTime)) return;
    const t = Math.round(el.currentTime * 10) / 10;
    if (marksRef.current.some((m) => Math.abs(m - t) < 0.3)) return;
    persistMarks([...marksRef.current, t].sort((a, b) => a - b));
  }, [persistMarks]);

  /** Long Shift: remove the mark closest to the current playhead. */
  const removeNearestAudioMark = useCallback(() => {
    const el = audioRef.current;
    const marks = marksRef.current;
    if (!el || marks.length === 0) return;
    const t = el.currentTime;
    let nearest = marks[0];
    for (const m of marks) {
      if (Math.abs(m - t) < Math.abs(nearest - t)) nearest = m;
    }
    persistMarks(marks.filter((m) => m !== nearest));
  }, [persistMarks]);

  /** Z: jump to the last mark at or before the playhead and keep playing.
   *  Returns false when there is no mark behind — the caller steps back
   *  by the ordinary number of seconds. */
  const jumpToLastAudioMark = useCallback((): boolean => {
    const el = audioRef.current;
    const marks = marksRef.current;
    if (!el || marks.length === 0) return false;
    const behind = marks.filter((m) => m <= el.currentTime + 0.25);
    if (behind.length === 0) return false;
    const target = behind[behind.length - 1];
    el.currentTime = target;
    setAudioTime(target);
    void el.play().catch(() => {
      setAudioError('This audio file cannot play on this device.');
    });
    return true;
  }, []);

  /** Shared handlers for the audio / video element that carries the sound. */
  const audioMediaEvents = {
    onLoadedMetadata: (e: React.SyntheticEvent<HTMLMediaElement>) => {
      const el = e.currentTarget;
      const resume = Math.max(0, Math.min(el.duration || 0, resumeAudioAtRef.current));
      if (resume > 0) {
        el.currentTime = resume;
        setAudioTime(resume);
      }
      setAudioDuration(el.duration || 0);
    },
    onTimeUpdate: (e: React.SyntheticEvent<HTMLMediaElement>) => {
      const t = e.currentTarget.currentTime;
      setAudioTime(t);
      // Persist every ~5s so closing the tab mid-play still resumes.
      if (Date.now() - audioSavedAtRef.current > 5000) {
        audioSavedAtRef.current = Date.now();
        saveAudioPosition();
      }
    },
    onDurationChange: (e: React.SyntheticEvent<HTMLMediaElement>) =>
      setAudioDuration(e.currentTarget.duration || 0),
    onPlay: () => setAudioPlaying(true),
    onPause: () => {
      setAudioPlaying(false);
      saveAudioPosition();
    },
    onEnded: () => {
      setAudioPlaying(false);
      saveAudioPosition();
    },
    onError: () => setAudioError('This audio file cannot play on this device.'),
  };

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

      // With an audio file loaded, the listening controls own these keys.
      if (hasAudio) {
        if (e.key === ' ') {
          e.preventDefault();
          toggleAudio();
          return;
        }
        if (e.key === 'Shift' && !e.repeat) {
          // Mark on release; a long hold removes the nearest mark instead.
          shiftLongFiredRef.current = false;
          if (shiftTimerRef.current) window.clearTimeout(shiftTimerRef.current);
          shiftTimerRef.current = window.setTimeout(() => {
            shiftTimerRef.current = null;
            shiftLongFiredRef.current = true;
            removeNearestAudioMark();
          }, 500);
          return;
        }
        if (e.key === 'z' || e.key === 'Z') {
          e.preventDefault();
          if (!jumpToLastAudioMark()) seekAudioBy(-audioStep);
          return;
        }
        if (e.key === 'x' || e.key === 'X') {
          e.preventDefault();
          seekAudioBy(audioStep);
          return;
        }
      }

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
  }, [
    goToNext,
    goToPrev,
    settings,
    audioStep,
    stagedTokens,
    handleRegisterFromStagedTokens,
    hasAudio,
    toggleAudio,
    seekAudioBy,
    jumpToLastAudioMark,
    removeNearestAudioMark,
  ]);

  // Shift release turns a short press into a mark; a long hold already
  // removed the nearest mark while the key was down.
  useEffect(() => {
    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.key !== 'Shift') return;
      if (shiftTimerRef.current) {
        window.clearTimeout(shiftTimerRef.current);
        shiftTimerRef.current = null;
      }
      if (shiftLongFiredRef.current) {
        shiftLongFiredRef.current = false;
        return;
      }
      if (!hasAudio) return;
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      addAudioMark();
    };
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('keyup', handleKeyUp);
      if (shiftTimerRef.current) {
        window.clearTimeout(shiftTimerRef.current);
        shiftTimerRef.current = null;
      }
    };
  }, [hasAudio, addAudioMark]);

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

      {/* Book audio bar: listen to the file while reading the sentences.
          Space plays / stops, Z goes back 1s, X goes forward 1s. */}
      {book.audioFileName && (
        <div className="shrink-0 py-2 border-b border-stone-200/80 dark:border-stone-800">
          {/* MP4 / MOV: the picture sits above the controls. Hiding it keeps
              the sound playing (the element stays mounted, only clipped). */}
          {audioIsVideo && (
            <div className={videoVisible ? 'flex justify-center mb-2' : 'sr-only'}>
              <video
                ref={(el) => {
                  audioRef.current = el;
                }}
                src={audioUrl || undefined}
                preload="metadata"
                playsInline
                onClick={toggleAudio}
                className={
                  videoVisible
                    ? 'w-full max-h-[70vh] rounded-lg bg-black object-contain cursor-pointer'
                    : undefined
                }
                {...audioMediaEvents}
              />
            </div>
          )}
          <div className="flex items-center gap-1.5 text-xs text-stone-600 dark:text-stone-300">
            {!audioIsVideo && (
              <audio
                ref={(el) => {
                  audioRef.current = el;
                }}
                src={audioUrl || undefined}
                preload="metadata"
                className="hidden"
                {...audioMediaEvents}
              />
            )}
            <button
              onClick={toggleAudio}
              disabled={!hasAudio}
              className="shrink-0 p-1.5 rounded-lg bg-stone-800 text-white hover:bg-stone-700 disabled:opacity-40 transition-colors"
              title={audioPlaying ? 'Stop (Space)' : 'Play (Space)'}
            >
              {audioPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            </button>
            <button
              onClick={() => {
                if (!jumpToLastAudioMark()) seekAudioBy(-audioStep);
              }}
              disabled={!hasAudio}
              className="shrink-0 p-1.5 rounded-lg text-stone-600 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-stone-800 disabled:opacity-40 transition-colors"
              title={
                audioMarks.length > 0 ? 'Back to the last mark (Z)' : `Back ${audioStep}s (Z)`
              }
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => seekAudioBy(audioStep)}
              disabled={!hasAudio}
              className="shrink-0 p-1.5 rounded-lg text-stone-600 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-stone-800 disabled:opacity-40 transition-colors"
              title={`Forward ${audioStep}s (X)`}
            >
              <RotateCw className="w-3.5 h-3.5" />
            </button>
            {audioIsVideo && hasAudio && (
              <>
                <button
                  onClick={() => setVideoVisible((v) => !v)}
                  className="shrink-0 p-1.5 rounded-lg text-stone-600 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-stone-800 transition-colors"
                  title={videoVisible ? 'Hide the video picture' : 'Show the video picture'}
                >
                  {videoVisible ? (
                    <EyeOff className="w-3.5 h-3.5" />
                  ) : (
                    <Eye className="w-3.5 h-3.5" />
                  )}
                </button>
                {videoVisible && (
                  <button
                    onClick={requestVideoFullscreen}
                    className="shrink-0 p-1.5 rounded-lg text-stone-600 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-stone-800 transition-colors"
                    title="Full screen"
                  >
                    <Maximize2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </>
            )}
            <span className="shrink-0 font-mono text-[11px] tabular-nums text-stone-500">
              {formatAudioTime(audioTime)} / {formatAudioTime(audioDuration)}
            </span>
            <input
              type="range"
              min={0}
              max={Number.isFinite(audioDuration) && audioDuration > 0 ? audioDuration : 0}
              step={0.1}
              value={Math.min(audioTime, Number.isFinite(audioDuration) ? audioDuration : 0)}
              onChange={(e) => {
                const el = audioRef.current;
                if (!el) return;
                const next = Number(e.target.value);
                el.currentTime = next;
                setAudioTime(next);
              }}
              disabled={!hasAudio}
              className="flex-1 min-w-16 h-1 bg-stone-300 dark:bg-stone-700 rounded-lg appearance-none cursor-pointer accent-stone-700"
              title="Seek"
            />
            <span
              className="hidden sm:inline truncate max-w-40 text-[10px] text-stone-400"
              title={book.audioFileName}
            >
              {book.audioFileName}
            </span>
            {audioMarks.length > 0 && (
              <span
                className="shrink-0 font-mono text-[10px] text-amber-600 dark:text-amber-400"
                title={`Marks: ${audioMarks
                  .map((m) => formatAudioTime(m))
                  .join(', ')} · hold Shift to remove the nearest one`}
              >
                ● {audioMarks.length}
              </span>
            )}
            <button
              onClick={handleRemoveAudio}
              className="shrink-0 p-1 rounded-md text-stone-400 hover:text-rose-600 transition-colors"
              title="Remove the audio file from this book"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          {audioError && (
            <div className="mt-1 text-[11px] text-rose-600 dark:text-rose-400">{audioError}</div>
          )}
          <div className="mt-1 text-[10px] text-stone-400">
            {audioIsVideo ? 'Tap the picture: play / stop · ' : ''}
            Space: play / stop · Shift: mark this spot · hold Shift: remove the nearest mark
            · Z: last mark / back {audioStep}s · X: forward {audioStep}s
          </div>
        </div>
      )}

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
                grades={grades}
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
                  grades={grades}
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
                  grades={grades}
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
                  grades={grades}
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
