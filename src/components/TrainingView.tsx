import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, ChevronDown, Check, Play, RefreshCcw, Target, X } from 'lucide-react';
import { Appearance, Book, TrainingLog, TrainingResult, Vocabulary } from '../types';
import { dbService } from '../services/db';
import {
  TestChoice,
  TestQuestion,
  TrainingCard,
  VocabularyGrade,
  buildTestQuestion,
  buildTestQueue,
  countDistinctMeanings,
  isSpellCorrect,
} from '../services/training';
import { getPrimaryMeaning } from '../utils/vocabDisplay';
import { GRADE_STYLES } from '../utils/gradeStyles';
import { HighlightedText } from './HighlightedText';

/**
 * The Training tab: a 4-choice test of the saved words and expressions.
 *
 * Test answers are recorded in the training history with mode 'test' and
 * never change the review schedule, streak or mastery state.
 */

interface TrainingViewProps {
  vocabularyList: Vocabulary[];
  appearances: Appearance[];
  /** Library items (「my expression」等の保存データ) — the checkbox list
   *  the user picks the question source from. */
  books: Book[];
  /** Test grade (A-E) per vocabulary id (undefined = no grade yet). */
  grades?: Map<string, VocabularyGrade>;
  /** Called after a test answer is saved (refreshes grade badges and queues upload). */
  onTrainingDataChanged?: (log?: TrainingLog) => void;
}

/** How long the answer flash stays visible before the next question. */
const TEST_FEEDBACK_MS = 1600;

/** localStorage key: which library items are checked into the question
 *  scope. Missing key = ALL library items; a stored (possibly empty) array
 *  is honoured as-is so an explicitly unchecked everything leads to an
 *  in-scope empty state, never a silent reset. */
const TRAINING_SCOPE_KEY = 'naon.training-selected-books';

function loadSelectedBookIds(): string[] | null {
  try {
    const raw = localStorage.getItem(TRAINING_SCOPE_KEY);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed.filter((x): x is string => typeof x === 'string');
  } catch {
    return null;
  }
}

function saveSelectedBookIds(ids: string[] | null): void {
  try {
    if (ids === null) localStorage.removeItem(TRAINING_SCOPE_KEY);
    else localStorage.setItem(TRAINING_SCOPE_KEY, JSON.stringify(ids));
  } catch {
    // Storage full / unavailable: the selection just stays session-only.
  }
}

interface RoundResult {
  remembered: number;
  forgotten: number;
}

type GradeFilter = 'all' | VocabularyGrade;

/** Registered words start at grade E before their first correct test answer. */
function gradeOf(
  grades: Map<string, VocabularyGrade> | undefined,
  vocabId: string,
): VocabularyGrade {
  return grades?.get(vocabId) ?? 'E';
}

function filterByGrade(
  vocabulary: Vocabulary[],
  grades: Map<string, VocabularyGrade> | undefined,
  filter: GradeFilter,
): Vocabulary[] {
  if (filter === 'all') return vocabulary;
  return vocabulary.filter((vocab) => gradeOf(grades, vocab.id) === filter);
}

const TrainingView: React.FC<TrainingViewProps> = ({
  vocabularyList,
  appearances,
  books,
  grades,
  onTrainingDataChanged,
}) => {
  const [queue, setQueue] = useState<TrainingCard[]>([]);
  const [queueIndex, setQueueIndex] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [feedback, setFeedback] = useState<{ result: TrainingResult } | null>(null);
  const [roundResult, setRoundResult] = useState<RoundResult | null>(null);

  // Test state. Default: test every E word (new words start at E).
  const [gradeFilter, setGradeFilter] = useState<GradeFilter>('E');
  const [pickedChoice, setPickedChoice] = useState<TestChoice | null>(null);
  // Order question: indices of tapped word tiles, in the chosen order.
  const [orderPicked, setOrderPicked] = useState<number[]>([]);
  // Spelling question: typed answer.
  const [spellInput, setSpellInput] = useState('');
  const [testWrong, setTestWrong] = useState<Array<{ term: string; meaning: string }>>([]);
  // Keep the latest grades in a ref: a grade change mid-test must not rebuild
  // the current queue (the filter is applied when a test starts).
  const gradesRef = useRef(grades);
  gradesRef.current = grades;

  // Question scope: which library items feed the test queue.
  // null = everything (default); otherwise the checked item ids — an empty
  // array is honoured as "nothing scoped".
  const [selectedBookIds, setSelectedBookIds] = useState<string[] | null>(() => loadSelectedBookIds());
  const [scopeOpen, setScopeOpen] = useState(false);

  // --- question scope (library checkbox filter) ----------------------------
  // vocabularyId → the set of library items the word exists in. A word is in
  // scope when ANY of its items is checked.
  const bookIdsByVocab = useMemo(() => {
    const map = new Map<string, Set<string>>();
    const add = (vocabId: string, bookId: string | undefined): void => {
      if (!bookId) return;
      const set = map.get(vocabId);
      if (set) set.add(bookId);
      else map.set(vocabId, new Set([bookId]));
    };
    for (const vocab of vocabularyList) {
      for (const ref of vocab.sourceBooks || []) add(vocab.id, ref.bookId);
    }
    for (const appearance of appearances) add(appearance.vocabularyId, appearance.bookId);
    return map;
  }, [vocabularyList, appearances]);

  const selectableBooks = books;

  const vocabCountByBook = useMemo(() => {
    const counts = new Map<string, number>();
    for (const vocab of vocabularyList) {
      const refs = bookIdsByVocab.get(vocab.id);
      if (!refs) continue;
      for (const bookId of refs) counts.set(bookId, (counts.get(bookId) || 0) + 1);
    }
    return counts;
  }, [vocabularyList, bookIdsByVocab]);

  // Every selectable library item is checked (or no explicit list is stored) =
  // "All". Words with NO linked library item (e.g. cloud-synced words) belong
  // to "All" too and must never be dropped by the source filter.
  const allBooksSelected =
    selectedBookIds === null ||
    (selectableBooks.length > 0 &&
      selectableBooks.every((book) => selectedBookIds.includes(book.id)));

  const effectiveVocabulary = useMemo(() => {
    if (selectedBookIds === null) return vocabularyList;
    const selected = new Set(selectedBookIds);
    return vocabularyList.filter((vocab) => {
      const ids = bookIdsByVocab.get(vocab.id);
      // No source link (cloud/imported words): included only when all sources
      // are selected, never silently hidden in the default "All" scope.
      if (!ids || ids.size === 0) return allBooksSelected;
      for (const bookId of ids) {
        if (selected.has(bookId)) return true;
      }
      return false;
    });
  }, [vocabularyList, selectedBookIds, bookIdsByVocab, allBooksSelected]);

  const toggleBook = useCallback(
    (bookId: string) => {
      setSelectedBookIds((prev) => {
        const base = new Set(prev === null ? selectableBooks.map((b) => b.id) : prev);
        if (base.has(bookId)) base.delete(bookId);
        else base.add(bookId);
        // All selectable items checked again -> back to "All" (null), which
        // also covers words that have no source link.
        const allChecked =
          selectableBooks.length > 0 && selectableBooks.every((b) => base.has(b.id));
        const next = allChecked ? null : Array.from(base);
        saveSelectedBookIds(next);
        return next;
      });
    },
    [selectableBooks],
  );

  const setAllBooks = useCallback(
    (selected: boolean) => {
      const next = selected ? null : [];
      setSelectedBookIds(next);
      saveSelectedBookIds(next);
    },
    [selectableBooks],
  );

  const scopeSummary = allBooksSelected
    ? `All (${effectiveVocabulary.length})`
    : `${selectedBookIds!.filter((id) => selectableBooks.some((b) => b.id === id)).length} / ${selectableBooks.length} selected`;

  const startTest = useCallback(() => {
    const pool = filterByGrade(effectiveVocabulary, gradesRef.current, gradeFilter);
    // size 0 = every word in the selected grade, always shuffled randomly.
    setQueue(buildTestQueue(pool, 0));
    setQueueIndex(0);
    setRoundResult(null);
    setPickedChoice(null);
    setOrderPicked([]);
    setSpellInput('');
    setTestWrong([]);
    setFeedback(null);
  }, [effectiveVocabulary, gradeFilter]);

  // Build a fresh test when the source scope, grade filter or word list changes.
  // (Grades are read from the ref so new grades earned during a test do not
  // restart it.)
  useEffect(() => {
    const pool = filterByGrade(effectiveVocabulary, gradesRef.current, gradeFilter);
    setQueue(buildTestQueue(pool, 0));
    setQueueIndex(0);
    setRoundResult(null);
    setPickedChoice(null);
    setOrderPicked([]);
    setSpellInput('');
    setTestWrong([]);
    setFeedback(null);
    setLoaded(true);
  }, [effectiveVocabulary, gradeFilter]);

  // Live count for the empty-grade message (display only).
  const gradePoolForRender = useMemo(
    () => filterByGrade(effectiveVocabulary, grades, gradeFilter),
    [effectiveVocabulary, grades, gradeFilter],
  );

  const distinctMeanings = useMemo(
    () => countDistinctMeanings(effectiveVocabulary),
    [effectiveVocabulary],
  );
  const testAvailable = distinctMeanings >= 2;

  const card = queue[queueIndex] ?? null;

  // Question for the current card, built from the word's grade (read once via
  // ref so a grade change during feedback never swaps the question).
  // Deterministic per card (seed) so it never reshuffles on screen.
  const { testQuestion, cardGrade } = useMemo<{
    testQuestion: TestQuestion | null;
    cardGrade: VocabularyGrade | undefined;
  }>(() => {
    if (!card) return { testQuestion: null, cardGrade: undefined };
    let seed = (card.seed || 0.5) * 1e9;
    const rng = () => {
      seed = (seed * 9301 + 49297) % 233280;
      return seed / 233280;
    };
    const grade = gradeOf(gradesRef.current, card.vocab.id);
    return {
      testQuestion: buildTestQuestion(card.vocab, grade, effectiveVocabulary, appearances, rng),
      cardGrade: grade,
    };
  }, [card, effectiveVocabulary, appearances]);

  const testChoices: TestChoice[] =
    testQuestion?.kind === 'choice' || testQuestion?.kind === 'fill' ? testQuestion.choices : [];

  const queueRef = useRef(queue);
  queueRef.current = queue;
  const feedbackTimerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (feedbackTimerRef.current) window.clearTimeout(feedbackTimerRef.current);
  }, []);

  const submitAnswer = useCallback(
    async (correct: boolean, pickedVocabularyId?: string) => {
      if (!card || feedback) return;
      const format = testQuestion?.kind ?? 'choice';
      const result: TrainingResult = correct ? 'remembered' : 'forgotten';
      const now = Date.now();
      setFeedback({ result });
      setRoundResult((r) => ({
        remembered: (r?.remembered || 0) + (correct ? 1 : 0),
        forgotten: (r?.forgotten || 0) + (correct ? 0 : 1),
      }));
      if (!correct) {
        setTestWrong((prev) => [
          ...prev,
          {
            term: card.vocab.displayExpression || card.vocab.term,
            meaning: getPrimaryMeaning(card.vocab).trim(),
          },
        ]);
      }
      const log: TrainingLog = {
        id: `tr_${now}_${card.vocab.id}_${Math.random().toString(36).substring(2, 8)}`,
        vocabularyId: card.vocab.id,
        result,
        reviewedAt: now,
        mode: 'test',
        format,
        normalizedTerm: card.vocab.normalizedTerm,
        ...(pickedVocabularyId ? { pickedVocabularyId } : {}),
      };
      try {
        // Test answers are recorded only: state, streak and schedule stay as they are.
        await dbService.saveTrainingLog(log);
        onTrainingDataChanged?.(log);
      } catch (err) {
        console.error('Failed to save test answer:', err);
      }
      const advance = () => {
        setFeedback(null);
        setPickedChoice(null);
        setOrderPicked([]);
        setSpellInput('');
        setQueueIndex((idx) => {
          const nextIdx = idx + 1;
          if (nextIdx >= queueRef.current.length) {
            setQueue([]);
            return 0;
          }
          return nextIdx;
        });
      };
      feedbackTimerRef.current = window.setTimeout(advance, TEST_FEEDBACK_MS);
    },
    [card, feedback, testQuestion, onTrainingDataChanged],
  );

  const handleTestChoice = useCallback(
    (choice: TestChoice) => {
      if (pickedChoice) return;
      setPickedChoice(choice);
      void submitAnswer(choice.correct, choice.vocabularyId);
    },
    [pickedChoice, submitAnswer],
  );

  const submitOrder = useCallback(() => {
    if (testQuestion?.kind !== 'order' || feedback) return;
    if (orderPicked.length !== testQuestion.tokens.length) return;
    const picked = orderPicked.map((i) => testQuestion.tokens[i]);
    const correct = picked.every((token, i) => token === testQuestion.answer[i]);
    void submitAnswer(correct);
  }, [testQuestion, feedback, orderPicked, submitAnswer]);

  const submitSpell = useCallback(() => {
    if (testQuestion?.kind !== 'spell' || feedback) return;
    void submitAnswer(isSpellCorrect(spellInput, testQuestion.answer));
  }, [testQuestion, feedback, spellInput, submitAnswer]);

  // Keyboard: 1-4 picks a choice.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!card || testChoices.length === 0) return;
      const idx = Number(e.key) - 1;
      if (Number.isInteger(idx) && idx >= 0 && idx < testChoices.length) {
        e.preventDefault();
        handleTestChoice(testChoices[idx]);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [card, testChoices, handleTestChoice]);

  const totalCards = queue.length;
  const position = Math.min(queueIndex + 1, totalCards || 0);

  const gradeOptions: Array<{ value: GradeFilter; label: string }> = [
    { value: 'all', label: 'All' },
    { value: 'A', label: 'A' },
    { value: 'B', label: 'B' },
    { value: 'C', label: 'C' },
    { value: 'D', label: 'D' },
    { value: 'E', label: 'E' },
  ];
  const gradePanel = (
    <div className="flex items-center gap-1 flex-wrap text-[11px] font-mono text-stone-400">
      <span>Grade</span>
      {gradeOptions.map((opt) => {
        const active = gradeFilter === opt.value;
        const gradeKey = opt.value !== 'all' ? opt.value : null;
        const activeClass =
          active && gradeKey
            ? `${GRADE_STYLES[gradeKey].badge} font-semibold`
            : active
              ? 'bg-amber-500 text-white border-amber-500 font-semibold'
              : 'border-stone-200 dark:border-stone-800 hover:bg-stone-100 dark:hover:bg-stone-800';
        return (
          <button
            key={opt.value}
            onClick={() => setGradeFilter(opt.value)}
            className={`px-2 py-0.5 rounded-md border transition-colors ${activeClass}`}
            title="Changing this restarts the test"
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );

  // --- 出題データチェックボックス (ライブラリの保存データを選択) ---------
  const scopePanel = selectableBooks.length > 0 ? (
    <div className="rounded-lg border border-stone-200 dark:border-stone-800 overflow-hidden">
      <button
        onClick={() => setScopeOpen((v) => !v)}
        className="w-full flex items-center gap-2 px-3 py-2 text-xs font-mono text-stone-500 dark:text-stone-400 hover:bg-stone-100 dark:hover:bg-stone-800 transition-colors"
        title="Choose which saved texts to test"
      >
        <BookOpen className="w-3.5 h-3.5" />
        <span>Sources</span>
        <span className="text-stone-400">{scopeSummary}</span>
        <ChevronDown
          className={`w-3.5 h-3.5 ml-auto transition-transform ${scopeOpen ? 'rotate-180' : ''}`}
        />
      </button>
      {scopeOpen && (
        <div className="px-3 pb-3 pt-2 border-t border-stone-100 dark:border-stone-800">
          <p className="text-[10px] font-mono text-stone-400 mb-2">
            Only expressions from the checked sources appear in the test.
          </p>
          <div className="space-y-0.5">
            {selectableBooks.map((book) => {
              // null = 全選択 (既定)。
              const checked = allBooksSelected || selectedBookIds === null || selectedBookIds.includes(book.id);
              return (
                <label
                  key={book.id}
                  className="flex items-center gap-2.5 px-2 py-1.5 rounded-md cursor-pointer hover:bg-stone-50 dark:hover:bg-stone-800/60 text-sm text-stone-700 dark:text-stone-300"
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleBook(book.id)}
                    className="w-4 h-4 accent-amber-500 shrink-0"
                  />
                  <span className="flex-1 min-w-0 truncate">{book.title || '(Untitled)'}</span>
                  <span className="text-[10px] font-mono text-stone-400 tabular-nums">
                    {vocabCountByBook.get(book.id) || 0}
                  </span>
                </label>
              );
            })}
          </div>
          <div className="flex gap-2 mt-2">
            <button
              onClick={() => setAllBooks(true)}
              className="px-3 py-1 text-[11px] font-mono rounded-md border border-stone-300 dark:border-stone-700 text-stone-600 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-stone-800 transition-colors"
            >
              Check all
            </button>
            <button
              onClick={() => setAllBooks(false)}
              className="px-3 py-1 text-[11px] font-mono rounded-md border border-stone-300 dark:border-stone-700 text-stone-600 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-stone-800 transition-colors"
            >
              Uncheck all
            </button>
          </div>
        </div>
      )}
    </div>
  ) : null;

  // 選択された保存データに1つも単語が無い (すべて解除した場合など)。
  const scopeEmpty = vocabularyList.length > 0 && effectiveVocabulary.length === 0;

  // --- specialised empty / summary states ---------------------------------
  if (vocabularyList.length === 0) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-16 text-center">
        <div className="text-5xl mb-4">📚</div>
        <h2 className="text-xl font-serif font-bold mb-2">No vocabulary to review yet</h2>
        <p className="text-sm text-stone-500 dark:text-stone-400">
          Save words while reading, and they will show up here for review.
        </p>
      </div>
    );
  }

  if (!loaded) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-16 text-center text-sm text-stone-400">
        Loading…
      </div>
    );
  }

  if (scopeEmpty) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-16 text-center">
        <div className="text-5xl mb-4">☑️</div>
        <h2 className="text-xl font-serif font-bold mb-2">No expressions to practise</h2>
        <p className="text-sm text-stone-500 dark:text-stone-400 mb-5">
          {selectableBooks.length > 0
            ? 'Check one or more sources below to practise the expressions they contain.'
            : 'No saved words are linked to a source yet.'}
        </p>
        {scopePanel && (
          <div className="max-w-md mx-auto text-left">
            {scopePanel}
          </div>
        )}
      </div>
    );
  }

  if (!testAvailable) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-16 text-center">
        <div className="text-5xl mb-4">📝</div>
        <h2 className="text-xl font-serif font-bold mb-2">Not enough words for a test</h2>
        <p className="text-sm text-stone-500 dark:text-stone-400">
          A 4-choice test needs at least 2 saved words with different meanings.
          Add more words first, or check more sources below.
        </p>
        {scopePanel && (
          <div className="max-w-md mx-auto text-left mt-8">{scopePanel}</div>
        )}
      </div>
    );
  }

  if (!card) {
    const answered = (roundResult?.remembered || 0) + (roundResult?.forgotten || 0);
    const remembered = roundResult?.remembered || 0;
    const pct = answered > 0 ? Math.round((remembered / answered) * 100) : 0;
    if (answered === 0 && gradeFilter !== 'all' && gradePoolForRender.length === 0) {
      const gradeLabel = gradeFilter;
      return (
        <div className="max-w-2xl mx-auto px-4 py-12 text-center">
          <div className="text-5xl mb-4">🏷️</div>
          <h2 className="text-xl font-serif font-bold mb-2">
            No words with grade {gradeLabel}
          </h2>
          <p className="text-sm text-stone-500 dark:text-stone-400">
            Choose another grade, or test all words.
          </p>
          <div className="max-w-md mx-auto mt-5 flex justify-center">{gradePanel}</div>
          {scopePanel && (
            <div className="max-w-md mx-auto text-left mt-6">{scopePanel}</div>
          )}
        </div>
      );
    }
    return (
      <div className="max-w-2xl mx-auto px-4 py-12 text-center">
        <div className="text-5xl mb-4">📝</div>
        <h2 className="text-xl font-serif font-bold mb-1">
          {answered > 0 ? 'Test complete!' : 'No questions right now'}
        </h2>
        {answered > 0 && (
          <p className="text-sm text-stone-500 dark:text-stone-400 mb-2">
            {remembered} / {answered} correct ({pct}%)
          </p>
        )}
        {answered > 0 && testWrong.length === 0 && (
          <p className="text-sm text-emerald-600 dark:text-emerald-400">All correct!</p>
        )}
        {testWrong.length > 0 && (
          <div className="mt-5 mx-auto max-w-md text-left rounded-xl border border-stone-200 dark:border-stone-800 bg-white/80 dark:bg-stone-900/80 p-4">
            <div className="text-[11px] uppercase tracking-wide font-mono text-stone-400 mb-2">
              Review these
            </div>
            <ul className="space-y-2">
              {testWrong.map((item, i) => (
                <li key={`${item.term}_${i}`} className="text-sm leading-relaxed">
                  <span className="font-semibold text-stone-800 dark:text-stone-100">{item.term}</span>
                  <span className="text-stone-400"> — </span>
                  <span className="text-stone-600 dark:text-stone-300 whitespace-pre-wrap">{item.meaning}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <button
          onClick={startTest}
          className="mt-5 inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-medium text-sm transition-colors shadow-sm"
        >
          {answered > 0 ? <RefreshCcw className="w-4 h-4" /> : <Play className="w-4 h-4" />}
          {answered > 0 ? 'Another test' : 'Start test'}
        </button>
        <div className="max-w-md mx-auto mt-6 flex justify-center">{gradePanel}</div>
        {scopePanel && (
          <div className="max-w-md mx-auto text-left mt-6">{scopePanel}</div>
        )}
      </div>
    );
  }

  const displayTitle = card.vocab.displayExpression || card.vocab.term;
  const cardSurfaceClass = cardGrade
    ? `${GRADE_STYLES[cardGrade].vocabCard} text-white`
    : 'border-stone-200/80 dark:border-stone-800 bg-white/80 dark:bg-stone-900/80';
  const questionLabel =
    testQuestion?.kind === 'fill'
      ? 'Test · Fill the blank'
      : testQuestion?.kind === 'order'
        ? 'Test · Put the words in order'
        : testQuestion?.kind === 'spell'
          ? cardGrade === 'B'
            ? 'Test · Spell the word (hint)'
            : 'Test · Spell the word'
          : 'Test · Choose the meaning';
  const orderedTokens =
    testQuestion?.kind === 'order' ? orderPicked.map((i) => testQuestion.tokens[i]) : [];
  const remainingTokenIndices =
    testQuestion?.kind === 'order'
      ? testQuestion.tokens.map((_, i) => i).filter((i) => !orderPicked.includes(i))
      : [];
  const titleClass = cardGrade ? 'text-white' : 'text-amber-600 dark:text-yellow-400';
  const bodyClass = cardGrade ? 'text-white' : 'text-stone-800 dark:text-stone-100';

  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 py-6 select-none">
      {/* Session header: progress */}
      <div className="flex items-center justify-between gap-3 mb-4">
        <div className="flex items-center gap-2 text-xs font-mono text-stone-400">
          <Target className="w-3.5 h-3.5" />
          <span>
            {position} / {totalCards || position}
          </span>
        </div>
      </div>

      {/* ランク別テスト (A〜E / 未評価) */}
      <div className="mt-2">{gradePanel}</div>

      {/* 出題データ選択 (ライブラリの保存データチェックボックス) */}
      {scopePanel && <div className="mt-2">{scopePanel}</div>}

      {/* Question card */}
      <div className="mt-4">
        <div className={`rounded-2xl border shadow-sm p-6 sm:p-8 ${cardSurfaceClass}`}>
          <div
            className={`text-[11px] uppercase tracking-wide font-mono mb-4 ${
              cardGrade ? 'text-white/75' : 'text-stone-400'
            }`}
          >
            {questionLabel}
          </div>
          {testQuestion?.kind === 'fill' ? (
            <>
              <div className={`text-sm sm:text-base font-medium break-words whitespace-pre-wrap ${titleClass}`}>
                {testQuestion.meaning}
              </div>
              <p className={`mt-2 text-lg sm:text-xl leading-relaxed font-serif break-words ${bodyClass}`}>
                {testQuestion.before}
                {feedback ? (
                  <span className="font-bold underline decoration-2">{testQuestion.answer}</span>
                ) : (
                  <span className="inline-block min-w-[4rem] border-b-2 border-current align-baseline mx-1">&nbsp;</span>
                )}
                {testQuestion.after}
              </p>
            </>
          ) : testQuestion?.kind === 'spell' ? (
            <>
              <div className={`text-sm sm:text-base font-medium break-words whitespace-pre-wrap ${titleClass}`}>
                {testQuestion.meaning}
              </div>
              {testQuestion.before !== undefined && testQuestion.after !== undefined && (
                <p className={`mt-2 text-lg sm:text-xl leading-relaxed font-serif break-words ${bodyClass}`}>
                  {testQuestion.before}
                  {feedback ? (
                    <span className="font-bold underline decoration-2">{testQuestion.answer}</span>
                  ) : (
                    <span className="font-bold">＿＿＿</span>
                  )}
                  {testQuestion.after}
                </p>
              )}
            </>
          ) : testQuestion?.kind === 'order' ? (
            <div className={`text-sm sm:text-base font-medium break-words whitespace-pre-wrap ${titleClass}`}>
              {testQuestion.meaning}
            </div>
          ) : (
            <h2 className={`text-xl sm:text-2xl font-serif font-bold font-mono break-words ${titleClass}`}>
              {displayTitle}
            </h2>
          )}
          {testQuestion?.kind === 'spell' && testQuestion.hint && (
            <div className={`mt-3 font-mono text-base sm:text-lg tracking-widest ${cardGrade ? 'text-white/85' : 'text-stone-500'}`}>
              {testQuestion.hint}
            </div>
          )}
        </div>

        {testChoices.length > 0 && (
          <div className="mt-4 grid grid-cols-1 gap-2.5">
            {testChoices.map((choice, index) => {
              const isPicked = pickedChoice === choice;
              const isCorrectChoice = choice.correct;
              const showState = !!feedback;
              let stateClass =
                'border-stone-300 dark:border-stone-700 text-stone-700 dark:text-stone-200 hover:bg-stone-100 dark:hover:bg-stone-800';
              if (showState && isCorrectChoice) {
                stateClass = 'border-emerald-500 bg-emerald-600/10 text-emerald-700 dark:text-emerald-300';
              } else if (showState && isPicked && !isCorrectChoice) {
                stateClass = 'border-rose-400 bg-rose-500/10 text-rose-700 dark:text-rose-300';
              } else if (showState) {
                stateClass = 'border-stone-200 dark:border-stone-800 text-stone-400 dark:text-stone-500';
              }
              return (
                <button
                  key={`${choice.vocabularyId ?? 'correct'}_${index}`}
                  onClick={() => handleTestChoice(choice)}
                  disabled={!!feedback}
                  className={`flex items-start gap-3 w-full text-left px-4 py-3 rounded-xl border transition-colors ${stateClass}`}
                >
                  <span className="text-xs font-mono text-stone-400 mt-0.5 shrink-0">{index + 1}</span>
                  <span className="text-sm leading-relaxed whitespace-pre-wrap min-w-0">
                    <HighlightedText text={choice.meaning} />
                  </span>
                  {showState && isCorrectChoice && (
                    <Check className="w-4 h-4 ml-auto shrink-0 text-emerald-600 dark:text-emerald-400" />
                  )}
                  {showState && isPicked && !isCorrectChoice && (
                    <X className="w-4 h-4 ml-auto shrink-0 text-rose-500" />
                  )}
                </button>
              );
            })}
          </div>
        )}

        {testQuestion?.kind === 'order' && (
          <div className="mt-4">
            <div className="min-h-[3.5rem] flex flex-wrap items-center gap-2 p-3 rounded-xl border border-dashed border-stone-300 dark:border-stone-700 bg-stone-50/60 dark:bg-stone-900/40">
              {orderedTokens.length === 0 && (
                <span className="text-xs font-mono text-stone-400">
                  Tap the words in the correct order
                </span>
              )}
              {orderedTokens.map((token, pos) => (
                <button
                  key={`picked_${pos}_${token}`}
                  type="button"
                  disabled={!!feedback}
                  onClick={() => setOrderPicked((prev) => prev.filter((_, i) => i !== pos))}
                  className="px-3 py-1.5 rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-800 text-sm text-stone-800 dark:text-stone-100 disabled:opacity-60"
                >
                  {token}
                </button>
              ))}
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              {remainingTokenIndices.map((tokenIdx) => (
                <button
                  key={`tile_${tokenIdx}`}
                  type="button"
                  disabled={!!feedback}
                  onClick={() => setOrderPicked((prev) => [...prev, tokenIdx])}
                  className="px-3 py-1.5 rounded-lg border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-800 text-sm text-stone-800 dark:text-stone-100 hover:bg-stone-100 dark:hover:bg-stone-700 disabled:opacity-60"
                >
                  {testQuestion.tokens[tokenIdx]}
                </button>
              ))}
            </div>
            <div className="mt-3 flex items-center justify-between gap-3">
              <span className="text-xs font-mono text-stone-400">
                {orderPicked.length} / {testQuestion.tokens.length}
              </span>
              <button
                type="button"
                onClick={submitOrder}
                disabled={!!feedback || orderPicked.length !== testQuestion.tokens.length}
                className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 disabled:opacity-50 text-white text-sm font-medium transition-colors"
              >
                Check
              </button>
            </div>
            {feedback && feedback.result === 'forgotten' && (
              <p className="mt-2 text-sm text-stone-600 dark:text-stone-300">
                Correct: <span className="font-semibold">{testQuestion.answer.join(' ')}</span>
              </p>
            )}
          </div>
        )}

        {testQuestion?.kind === 'spell' && (
          <form
            className="mt-4"
            onSubmit={(e) => {
              e.preventDefault();
              submitSpell();
            }}
          >
            <div className="flex gap-2">
              <input
                type="text"
                value={spellInput}
                onChange={(e) => setSpellInput(e.target.value)}
                disabled={!!feedback}
                autoFocus
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                placeholder="Type the word..."
                className="flex-1 min-w-0 px-4 py-3 rounded-xl border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 text-stone-900 dark:text-stone-100 text-sm focus:outline-none focus:ring-2 focus:ring-amber-400 disabled:opacity-60"
              />
              <button
                type="submit"
                disabled={!!feedback || !spellInput.trim()}
                className="px-5 py-3 rounded-xl bg-amber-500 hover:bg-amber-600 disabled:opacity-50 text-white text-sm font-medium transition-colors"
              >
                Check
              </button>
            </div>
            {feedback && feedback.result === 'forgotten' && (
              <p className="mt-2 text-sm text-stone-600 dark:text-stone-300">
                Correct: <span className="font-semibold">{testQuestion.answer}</span>
              </p>
            )}
          </form>
        )}
      </div>

      {/* Result flash */}
      {feedback && (
        <div
          className={`fixed left-1/2 bottom-8 z-50 px-5 py-3 rounded-xl shadow-lg border text-sm flex items-center gap-3 training-feedback ${
            feedback.result === 'remembered'
              ? 'bg-emerald-600 border-emerald-600 text-white'
              : 'bg-stone-800 border-stone-700 text-white'
          }`}
          role="status"
        >
          {feedback.result === 'remembered' ? (
            <Check className="w-4 h-4 shrink-0" />
          ) : (
            <X className="w-4 h-4 shrink-0" />
          )}
          <span className="font-semibold">
            {feedback.result === 'remembered' ? 'Correct!' : 'Wrong'}
          </span>
        </div>
      )}
    </div>
  );
};

export default TrainingView;
