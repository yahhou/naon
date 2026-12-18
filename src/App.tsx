import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Book, Sentence, Vocabulary, Appearance, ReadingSettings, VocabularyStatus, TrainingLog } from './types';
import { VocabularyGrade, computeVocabularyGrades } from './services/training';
import { dbService, DEFAULT_SETTINGS } from './services/db';
import { queueCloudVocabularyDelete, queueVocabularyUpload, startAutomaticVocabularySync, uploadTrainingLog } from './services/cloudSync';
import { refreshWordReminders, startReminderTapFollowUp } from './services/wordReminders';
import { Navbar } from './components/Navbar';
import { LibraryView } from './components/LibraryView';
import { ReaderView } from './components/ReaderView';
import { VocabularyView } from './components/VocabularyView';
import TrainingView from './components/TrainingView';
import StatusView from './components/StatusView';
import { SettingsView } from './components/SettingsView';

import type { ActiveTab } from './components/Navbar';

import { VocabularyModal } from './components/VocabularyModal';

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('reader');
  const [books, setBooks] = useState<Book[]>([]);
  const [activeBook, setActiveBook] = useState<Book | null>(null);
  const [activeSentences, setActiveSentences] = useState<Sentence[]>([]);
  const [vocabularyList, setVocabularyList] = useState<Vocabulary[]>([]);
  const [appearances, setAppearances] = useState<Appearance[]>([]);
  // Test grades (A-E) per vocabulary id, derived from correct test answers.
  // Shown as a badge in the Vocabulary list; refreshed after test answers.
  const [vocabularyGrades, setVocabularyGrades] = useState<Map<string, VocabularyGrade>>(new Map());
  const [settings, setSettings] = useState<ReadingSettings>(DEFAULT_SETTINGS);
  const [isLoading, setIsLoading] = useState(true);

  const refreshTrainingStates = useCallback(async () => {
    const [logs, words] = await Promise.all([
      dbService.getAllTrainingLogs(),
      dbService.getAllVocabulary(),
    ]);
    const grades = new Map<string, VocabularyGrade>();
    computeVocabularyGrades(logs, words).forEach((info, id) => grades.set(id, info.grade));
    setVocabularyGrades(grades);
  }, []);

  // Slide-in transition for tab switches (swipe or navbar tap): the
  // entering tab's panel glides in from the direction it is coming from
  // with a short fade. The first mount renders without animation.
  const [tabSlideDir, setTabSlideDir] = useState<-1 | 1>(1);
  // Live drag-follow: while a horizontal swipe is in progress the current
  // tab's content shifts with the finger (rubber-band at the ends).
  const [tabDragX, setTabDragX] = useState<number | null>(null);
  const firstTabMountRef = useRef(true);

  // Tab order shared by the navbar and the swipe gesture.
  const SWIPE_TAB_ORDER: ActiveTab[] = [
    'library',
    'reader',
    'vocabulary',
    'training',
    'status',
    'settings',
  ];

  /** Switch tab AND orient the slide-in animation by navbar order, so the
   *  incoming panel always comes in from the correct side. Also clears any
   *  in-progress drag offset. ~All tab switches route through this. */
  const selectTab = (tab: ActiveTab) => {
    const oldIdx = SWIPE_TAB_ORDER.indexOf(activeTab);
    const newIdx = SWIPE_TAB_ORDER.indexOf(tab);
    if (oldIdx !== newIdx) {
      setTabSlideDir(newIdx > oldIdx ? 1 : -1);
      setTabDragX(null);
    }
    setActiveTab(tab);
  };

  // Search text a reminder tap should drop into the Vocabulary tab's search
  // box. `nonce` makes repeated taps of the same word re-apply the query.
  const [vocabSearchRequest, setVocabSearchRequest] = useState<{
    query: string;
    nonce: number;
  } | null>(null);

  // Vocabulary Modal state
  const [vocabModal, setVocabModal] = useState<{
    isOpen: boolean;
    initialTerm: string;
    initialVocab: Vocabulary | null;
    initialTokens?: Array<{ cleanWord: string; text: string }>;
    isInitialDiscontinuous?: boolean;
    sentenceText?: string;
    sentenceIndex?: number;
  }>({
    isOpen: false,
    initialTerm: '',
    initialVocab: null,
  });

  /** After a note is edited in the Reader, reload the book + sentences so
   *  the opened reader reflects the changes immediately. */
  const handleBookUpdated = useCallback(async (bookId: string) => {
    const [book, sents] = await Promise.all([
      dbService.getBook(bookId),
      dbService.getSentencesByBook(bookId),
    ]);
    if (book) {
      setActiveBook(book);
      setActiveSentences(sents);
    }
    setBooks(await dbService.getAllBooks());
  }, []);

  // Swipe navigation: a horizontal swipe on the main content jumps to the
  // adjacent tab (same order as Navbar), now with a live drag-follow
  // (tabDragX) while the finger moves and a slide-in animation on commit.
  // Guarded so it never fights the reader interactions:
  //  - touches that start on an interactive control (buttons, sliders,
  //    links, …) are ignored;
  //  - a gesture that ends with a text selection (drag-to-register) is ignored;
  //  - only single-finger, clearly-horizontal gestures count. The gesture's
  //    axis is LOCKED once the finger has moved ~10px: a vertical/diagonal
  //    gesture is then abandoned for good, so page content never starts
  //    wobbling sideways while the user scrolls diagonally (the Android
  //    scroll jitter bug), and vertical swipes never switch tabs.
  const swipeStartRef = useRef<{ x: number; y: number; time: number } | null>(null);
  const swipeAxisRef = useRef<'horizontal' | 'vertical' | null>(null);

  const handleMainTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length !== 1) {
      swipeStartRef.current = null;
      swipeAxisRef.current = null;
      setTabDragX(null);
      return;
    }
    const target = e.target as HTMLElement | null;
    if (
      target &&
      target.closest(
        'button, a, input, textarea, select, iframe, [contenteditable], [role="slider"]'
      )
    ) {
      swipeStartRef.current = null;
      swipeAxisRef.current = null;
      return;
    }
    const t = e.touches[0];
    swipeStartRef.current = { x: t.clientX, y: t.clientY, time: Date.now() };
    swipeAxisRef.current = null;
  };

  // Drag-follow: shift the current tab's content with the finger ONLY after
  // the gesture is locked as horizontal. Until then (~10px dead zone) the
  // finger can move freely; after a vertical lock the drag never engages,
  // however far the finger later drifts back toward horizontal.
  const handleMainTouchMove = (e: React.TouchEvent) => {
    const start = swipeStartRef.current;
    if (!start || vocabModal.isOpen) return;
    const t = e.touches[0];
    if (!t) return;
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (!swipeAxisRef.current) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return; // too early to tell
      swipeAxisRef.current = Math.abs(dx) > Math.abs(dy) ? 'horizontal' : 'vertical';
    }
    if (swipeAxisRef.current === 'vertical') return;
    const idx = SWIPE_TAB_ORDER.indexOf(activeTab);
    if (idx < 0) return;
    const atEdge =
      (idx <= 0 && dx > 0) ||
      (idx >= SWIPE_TAB_ORDER.length - 1 && dx < 0);
    // Lighter pull (rubber band) when swiping past the first/last tab.
    const pull = atEdge ? 0.12 : 0.32;
    setTabDragX(dx * pull);
  };

  const handleMainTouchCancel = () => {
    swipeStartRef.current = null;
    swipeAxisRef.current = null;
    setTabDragX(null);
  };

  const handleMainTouchEnd = (e: React.TouchEvent) => {
    const start = swipeStartRef.current;
    const axis = swipeAxisRef.current;
    swipeStartRef.current = null;
    swipeAxisRef.current = null;
    setTabDragX(null);
    if (!start || vocabModal.isOpen) return;
    // Only a gesture that was locked horizontal can commit a tab change.
    if (axis !== 'horizontal') return;
    const t = e.changedTouches[0];
    if (!t) return;
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (Date.now() - start.time > 600) return;
    if (Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 2) return;
    const selection = document.getSelection();
    if (selection && selection.toString().length > 0) return;
    const idx = SWIPE_TAB_ORDER.indexOf(activeTab);
    if (idx < 0) return;
    const nextIdx = idx + (dx < 0 ? 1 : -1); // left swipe → next tab
    if (nextIdx < 0 || nextIdx >= SWIPE_TAB_ORDER.length) return;
    selectTab(SWIPE_TAB_ORDER[nextIdx]);
  };

  // Load initial data
  const refreshAllData = useCallback(async () => {
    try {
      await dbService.removeLegacySampleData();
      // One-time repair for quick rows appended by older imports: the reader
      // and editor disagreed on their order because paragraph indexes/counters
      // were never advanced. No text is removed.
      await dbService.repairQuickBook();
      // Older versions kept vocabulary history when a book was deleted. Remove
      // entries whose only sources/citations are books that no longer exist.
      await dbService.cleanupDeletedBookData();

      const [loadedBooks, loadedVocab, loadedAppearances, loadedSettings] = await Promise.all([
        dbService.getAllBooks(),
        dbService.getAllVocabulary(),
        dbService.getAllAppearances(),
        dbService.getSettings(),
      ]);

      setBooks(loadedBooks);
      setVocabularyList(loadedVocab);
      void refreshWordReminders(loadedVocab);
      setAppearances(loadedAppearances);
      setSettings(loadedSettings);
      await refreshTrainingStates();

      // Default active book to most recently read
      if (loadedBooks.length > 0) {
        const targetBook = activeBook
          ? loadedBooks.find((b) => b.id === activeBook.id) || loadedBooks[0]
          : loadedBooks[0];
        setActiveBook(targetBook);

        const sentences = await dbService.getSentencesByBook(targetBook.id);
        setActiveSentences(sentences);
      }
    } catch (err) {
      console.error('Failed to load initial data:', err);
    } finally {
      setIsLoading(false);
    }
  }, [activeBook, refreshTrainingStates]);

  useEffect(() => {
    refreshAllData();
  }, []);

  const refreshAfterCloudSync = useCallback(async () => {
    const words = await dbService.getAllVocabulary();
    setVocabularyList(words);
    await refreshWordReminders(words);
    await refreshTrainingStates();
  }, [refreshTrainingStates]);

  useEffect(() => startAutomaticVocabularySync(refreshAfterCloudSync), [refreshAfterCloudSync]);

  // Saving a test answer uploads that single log (1 write, no reads) so ranks
  // reach other devices without downloading the whole history each time.
  const handleTrainingDataChanged = useCallback(async (log?: TrainingLog) => {
    await refreshTrainingStates();
    if (log?.mode === 'test') void uploadTrainingLog(log);
  }, [refreshTrainingStates]);

  // Tapping a word reminder jumps to the Vocabulary tab with that expression
  // typed into the search box, so the matching entries are listed. Acknowledging
  // the reminder (「わかった」 on the notification) queues the next one without
  // opening the app; opening it from the content tap re-arms the chain here.
  useEffect(
    () =>
      startReminderTapFollowUp(
        () => dbService.getAllVocabulary(),
        (vocabularyId) => {
          if (!vocabularyId) return;
          void dbService.getAllVocabulary().then((words) => {
            const word = words.find((item) => item.id === vocabularyId);
            if (!word) return;
            // An open add/edit modal would hide the list the search feeds.
            setVocabModal({ isOpen: false, initialTerm: '', initialVocab: null });
            selectTab('vocabulary');
            setVocabSearchRequest((prev) => ({
              query: word.displayExpression || word.term,
              nonce: (prev?.nonce ?? 0) + 1,
            }));
          });
        },
        // 「わかった」 on a notification is stored as a Training answer.
        refreshTrainingStates,
      ),
    [],
  );

  // The very first tab paint must not slide in — only actual switches do.
  useEffect(() => {
    firstTabMountRef.current = false;
  }, []);

  // Sync body theme (saved-word color is fixed: yellow)
  useEffect(() => {
    document.body.setAttribute('data-theme', settings.theme);
    // Also set on <html> so the theme CSS vars (keyed on :root[data-theme])
    // reach the document canvas — the outer background that shows through
    // during a swipe/overscroll must match the theme, not the default white.
    document.documentElement.setAttribute('data-theme', settings.theme);
    // Keep the browser/OS chrome in sync with the active theme when installed as an app.
    const themeColor = getComputedStyle(document.body).getPropertyValue('--bg-main').trim();
    if (themeColor) {
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', themeColor);
    }
    if (settings.theme === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }, [settings.theme]);

  // Rename a library item (book, article, note — same storage)
  const handleRenameBook = useCallback(async (bookId: string, newTitle: string) => {
    const existing = await dbService.getBook(bookId);
    if (!existing) return;
    const renamed: Book = { ...existing, title: newTitle };
    await dbService.saveBook(renamed, []); // empty sentences array: keeps stored sentences
    setBooks((prev) => prev.map((b) => (b.id === bookId ? renamed : b)));
    if (activeBook?.id === bookId) setActiveBook(renamed);
  }, [activeBook]);

  // Handle Book Selection
  const handleOpenBook = async (book: Book) => {
    setActiveBook(book);
    const sentences = await dbService.getSentencesByBook(book.id);
    setActiveSentences(sentences);
    selectTab('reader');
  };

  // Handle Book Progress
  const handleUpdateProgress = async (bookId: string, sentenceIndex: number) => {
    await dbService.updateBookProgress(bookId, sentenceIndex);

    // Update local state
    setBooks((prev) =>
      prev.map((b) =>
        b.id === bookId
          ? {
              ...b,
              currentSentenceIndex: sentenceIndex,
              readSentenceCount: Math.max(b.readSentenceCount, sentenceIndex + 1),
              lastReadAt: Date.now(),
            }
          : b
      )
    );

    if (activeBook && activeBook.id === bookId) {
      setActiveBook((prev) =>
        prev
          ? {
              ...prev,
              currentSentenceIndex: sentenceIndex,
              readSentenceCount: Math.max(prev.readSentenceCount, sentenceIndex + 1),
              lastReadAt: Date.now(),
            }
          : null
      );
    }
  };

  // Add Book
  const handleAddBook = async (book: Book, sentences: Sentence[]) => {
    await dbService.saveBook(book, sentences);
    await refreshAllData();
  };

  // Delete Book and everything derived from it: citations and words learned
  // only from this book are removed too. Stable identity keeps memoized vocab
  // cards from re-rendering on every App update.
  const handleDeleteBook = useCallback(async (bookId: string) => {
    await dbService.deleteBookData(bookId);
    if (activeBook?.id === bookId) {
      setActiveBook(null);
      setActiveSentences([]);
    }
    await refreshAllData();
  }, [activeBook, refreshAllData]);

  // Save / Update Vocabulary
  const handleSaveVocabulary = async (vocab: Vocabulary) => {
    const previous = vocabularyList.find((item) => item.id === vocab.id);
    if (previous && previous.normalizedTerm !== vocab.normalizedTerm) {
      queueCloudVocabularyDelete(previous.normalizedTerm);
    }
    await dbService.saveVocabulary(vocab);
    queueVocabularyUpload(vocab);
    void refreshWordReminders(await dbService.getAllVocabulary());

    // Source context: the active reading book.
    const sourceBook = activeBook ? { id: activeBook.id, title: activeBook.title } : null;

    // Record appearance if saved during reading.
    if (vocabModal.sentenceText && sourceBook) {
      const app: Appearance = {
        id: `app_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        vocabularyId: vocab.id,
        bookId: sourceBook.id,
        bookTitle: sourceBook.title,
        sentenceIndex: vocabModal.sentenceIndex || 0,
        sentenceText: vocabModal.sentenceText,
        timestamp: Date.now(),
      };
      await dbService.recordAppearance(app);
      setAppearances((prev) => [app, ...prev]);
    }

    const updatedList = await dbService.getAllVocabulary();
    setVocabularyList(updatedList);
  };

  // Delete Vocabulary (stable identity: VocabCard is React.memo'd, so the
  // callbacks passed down must not change on every App render)
  const handleDeleteVocabulary = useCallback(async (vocabId: string) => {
    const removed = await dbService.getVocabularyById(vocabId);
    if (removed) queueCloudVocabularyDelete(removed.normalizedTerm);
    await dbService.deleteVocabulary(vocabId);
    void refreshWordReminders(await dbService.getAllVocabulary());
    setVocabularyList((prev) => prev.filter((v) => v.id !== vocabId));
    setAppearances((prev) => prev.filter((a) => a.vocabularyId !== vocabId));
  }, []);

  // Record an encounter: bump the saved word's occurrence count when it is
  // surfaced again while reading (popup opened in the reader).
  const handleRecordEncounter = async (vocab: Vocabulary) => {
    const updated: Vocabulary = {
      ...vocab,
      appearanceCount: (vocab.appearanceCount || 1) + 1,
      updatedAt: Date.now(),
    };
    await dbService.saveVocabulary(updated);
    queueVocabularyUpload(updated);
    void refreshWordReminders(await dbService.getAllVocabulary());
    setVocabularyList((prev) => prev.map((v) => (v.id === vocab.id ? updated : v)));
  };

  // Status Change (stable identity — see handleDeleteVocabulary)
  const handleStatusChange = useCallback(
    async (vocab: Vocabulary, newStatus: VocabularyStatus) => {
      const updated: Vocabulary = {
        ...vocab,
        status: newStatus,
        updatedAt: Date.now(),
      };
      await dbService.saveVocabulary(updated);
      queueVocabularyUpload(updated);
      void refreshWordReminders(await dbService.getAllVocabulary());
      setVocabularyList((prev) => prev.map((v) => (v.id === vocab.id ? updated : v)));
    },
    []
  );

  // Vocabulary tab actions — stable so the memoized VocabCard skips
  // re-rendering on every App render.
  const handleAddNewVocab = useCallback(() => {
    setVocabModal({ isOpen: true, initialTerm: '', initialVocab: null });
  }, []);

  const handleEditVocabFromList = useCallback((vocab: Vocabulary) => {
    setVocabModal({ isOpen: true, initialTerm: vocab.term, initialVocab: vocab });
  }, []);

  // Settings update
  const handleUpdateSettings = async (newSettings: ReadingSettings) => {
    setSettings(newSettings);
    await dbService.saveSettings(newSettings);
  };

  // Theme toggle cycle: sepia -> dark -> light -> sepia
  const handleToggleTheme = () => {
    const nextTheme =
      settings.theme === 'sepia' ? 'dark' : settings.theme === 'dark' ? 'light' : 'sepia';
    handleUpdateSettings({ ...settings, theme: nextTheme });
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-[#f7f3e8] dark:bg-stone-900 text-stone-600 dark:text-stone-300">
        <div className="text-center font-serif">
          <div className="text-2xl font-bold mb-2">Naon</div>
          <div className="text-xs text-stone-400">Loading local offline database...</div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-(--bg-main) text-(--text-main) transition-colors">
      {/* Top Bar Navigation */}
      <Navbar
        activeTab={activeTab}
        currentBook={activeBook}
        settings={settings}
        onSelectTab={selectTab}
        onToggleTheme={handleToggleTheme}
      />

      {/* Main Tab Views */}
      <main
        onTouchStart={handleMainTouchStart}
        onTouchMove={handleMainTouchMove}
        onTouchEnd={handleMainTouchEnd}
        onTouchCancel={handleMainTouchCancel}
        className="flex-1"
      >
        {/* Two-layer wrapper for the glide: the outer layer carries the
            live drag offset (with a spring-back transition when released);
            the inner layer is keyed by tab so every switch remounts it and
            replays its slide-in animation. */}
        <div
          className="tab-drag-layer"
          style={{
            transform:
              tabDragX != null ? `translate3d(${tabDragX}px, 0, 0)` : undefined,
            transition: tabDragX != null ? 'none' : undefined,
          }}
        >
        <div
          key={activeTab}
          className={
            firstTabMountRef.current
              ? ''
              : `tab-slide-in ${
                  tabSlideDir === 1
                    ? 'tab-slide-from-right'
                    : 'tab-slide-from-left'
                }`
          }
        >        {activeTab === 'reader' && (
          activeBook && activeSentences.length > 0 ? (
            <ReaderView
              book={activeBook}
              sentences={activeSentences}
              vocabularyList={vocabularyList}
              settings={settings}
              onUpdateProgress={handleUpdateProgress}
              onSelectWordToRegister={(word, sentenceText, sentenceIndex) => {
                setVocabModal({
                  isOpen: true,
                  initialTerm: word,
                  initialVocab: null,
                  sentenceText,
                  sentenceIndex,
                });
              }}
              onRegisterExpression={(expr, sentenceText, sentenceIndex, selectedTokens, isDiscontinuous) => {
                setVocabModal({
                  isOpen: true,
                  initialTerm: expr,
                  initialVocab: null,
                  initialTokens: selectedTokens ? selectedTokens.map(t => ({ cleanWord: t.cleanWord, text: t.text })) : undefined,
                  isInitialDiscontinuous: isDiscontinuous ?? expr.includes('...'),
                  sentenceText,
                  sentenceIndex,
                });
              }}
              onEditVocab={(vocab) => {
                setVocabModal({
                  isOpen: true,
                  initialTerm: vocab.term,
                  initialVocab: vocab,
                });
              }}
              onDeleteVocab={handleDeleteVocabulary}
              onStatusChange={handleStatusChange}
              onRecordEncounter={handleRecordEncounter}
              onUpdateSettings={handleUpdateSettings}
              grades={vocabularyGrades}
              onBackToLibrary={() => selectTab('library')}
              onBookUpdated={handleBookUpdated}
            />
          ) : (
            <div className="max-w-xl mx-auto my-24 p-8 text-center border border-dashed border-stone-300 dark:border-stone-800 rounded-3xl">
              <h3 className="text-xl font-serif font-bold mb-2">No book selected</h3>
              <p className="text-xs text-stone-500 mb-6">
                Choose a book from your library or import a file to begin reading.
              </p>
              <button
                onClick={() => selectTab('library')}
                className="px-5 py-2.5 text-xs font-semibold bg-stone-800 text-white rounded-xl hover:bg-stone-700 transition-colors shadow-xs"
              >
                Open Library
              </button>
            </div>
          )
        )}

        {activeTab === 'library' && (
          <LibraryView
            books={books}
            settings={settings}
            vocabCount={vocabularyList.length}
            onOpenBook={handleOpenBook}
            onDeleteBook={handleDeleteBook}
            onRenameBook={handleRenameBook}
            onAddBook={handleAddBook}
            onBookUpdated={handleBookUpdated}
          />
        )}

        {activeTab === 'vocabulary' && (
          <VocabularyView
            vocabularyList={vocabularyList}
            settings={settings}
            grades={vocabularyGrades}
            searchRequest={vocabSearchRequest}
            books={books}
            onEditVocab={handleEditVocabFromList}
            onDeleteVocab={handleDeleteVocabulary}
            onAddNew={handleAddNewVocab}
            onStatusChange={handleStatusChange}
            onDeleteSourceBook={handleDeleteBook}
          />
        )}

        {activeTab === 'training' && (
          <TrainingView
            vocabularyList={vocabularyList}
            appearances={appearances}
            books={books}
            grades={vocabularyGrades}
            onTrainingDataChanged={handleTrainingDataChanged}
          />
        )}

        {activeTab === 'status' && (
          <StatusView vocabularyList={vocabularyList} />
        )}

        {activeTab === 'settings' && (
          <SettingsView
            settings={settings}
            onUpdateSettings={handleUpdateSettings}
            onDataImported={refreshAllData}
          />
        )}
        </div>
        </div>
      </main>

      {/* Global Vocabulary Add/Edit Modal */}        <VocabularyModal
        isOpen={vocabModal.isOpen}
        initialTerm={vocabModal.initialTerm}
        initialVocab={vocabModal.initialVocab}
        initialTokens={vocabModal.initialTokens}
        isInitialDiscontinuous={vocabModal.isInitialDiscontinuous}
        currentBookTitle={activeBook?.title}
        currentBookId={activeBook?.id}
        currentSentenceText={vocabModal.sentenceText}
        currentSentenceIndex={vocabModal.sentenceIndex}
        settings={settings}
        onClose={() =>
          setVocabModal({
            isOpen: false,
            initialTerm: '',
            initialVocab: null,
          })
        }
        onSave={handleSaveVocabulary}
      />
    </div>
  );
}
