import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, ChevronDown, Check, Play, RefreshCcw, Star, X } from 'lucide-react';
import { Appearance, Book, TrainingResult, TrainingState, Vocabulary } from '../types';
import { dbService } from '../services/db';
import {
  TrainingCard,
  applyAnswerToState,
  buildQueue,
  demoteMasteredState,
  isMasteredState,
  markMasteredPracticed,
  pickExample,
} from '../services/training';
import { HighlightedSentence } from './HighlightedSentence';
import { HighlightedText } from './HighlightedText';

/**
 * The Training tab with two independent modes:
 *
 *  - Regular: the scheduler queue of NON-mastered words; answers persist
 *    (state + log atomically) and feed streaks and the ⭐ logic.
 *  - Master Mode: only mastered words, random order. Remembered answers earn
 *    no log and never touch the streak, mastery or review schedule —
 *    only a "practised today" stamp, so a word answered correctly rests for
 *    the rest of the local day (same rule as Regular Training). A FORGOTTEN
 *    answer demotes the word back to the regular pool (mistake rule):
 *    streak cleared, due immediately.
 *
 *  - Regular mode shows ONLY non-mastered words: once a word is mastered
 *    it never appears in the regular queue again.
 *
 * The Japanese meaning is hidden by default — tap the card to reveal it; the
 * meaning stays until the next card. After a Forgot the card comes back once
 * at the end of the current round (both modes).
 */

interface TrainingViewProps {
  vocabularyList: Vocabulary[];
  appearances: Appearance[];
  /** Library items (「my expression」等の保存データ) — the checkbox list
   *  the user picks the question source from. */
  books: Book[];
  onTrainingDataChanged?: () => void;
}

type Mode = 'regular' | 'mastered';

/** How long the result flash stays visible. */
const FEEDBACK_MS = 1100;

/** localStorage key: which library items are checked into the question
 *  scope. Missing key = ALL library items (previous behaviour); a stored
 *  (possibly empty) array is honoured as-is so an explicitly unchecked
 *  everything leads to an in-scope empty state, never a silent reset. */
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

function saveSelectedBookIds(ids: string[]): void {
  try {
    localStorage.setItem(TRAINING_SCOPE_KEY, JSON.stringify(ids));
  } catch {
    // Storage full / unavailable: the selection just stays session-only.
  }
}

interface RoundResult {
  remembered: number;
  forgotten: number;
}

/* --- 途中のラウンドの保存 --------------------------------------------------
 * タブを切り替えると TrainingView はアンマウントされ、アプリを閉じると
 * メモリ上の状態は消える。どちらでも「答えた問題の続き」から再開できる
 * よう、ラウンドの並び・現在位置・ラウンド成績を localStorage に残す。
 * 保存するのは単語 id と表示例だけ (単語本体は語彙リストから引き直す)。 */
const TRAINING_SESSION_KEY = 'naon.training-session';

interface StoredCard {
  id: string;
  example: TrainingCard['example'];
  bonus: boolean;
  seed: number;
}

interface StoredSession {
  v: 1;
  mode: Mode;
  cards: StoredCard[];
  index: number;
  /** 一度だけ出し直した (Forgot) 単語の id — 再開後に二重に積まない。 */
  requeued: string[];
  round: RoundResult | null;
}

function isStoredExample(value: unknown): value is NonNullable<TrainingCard['example']> {
  if (!value || typeof value !== 'object') return false;
  const example = value as { sentenceId?: unknown; text?: unknown; bookTitle?: unknown };
  return typeof example.sentenceId === 'string' && typeof example.text === 'string'
    && (example.bookTitle === undefined || typeof example.bookTitle === 'string');
}

function loadTrainingSession(): StoredSession | null {
  try {
    const raw = localStorage.getItem(TRAINING_SESSION_KEY);
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object') return null;
    const record = value as { [key: string]: unknown };
    if (record.v !== 1) return null;
    if (!Array.isArray(record.cards) || !Array.isArray(record.requeued)) return null;
    const cards: StoredCard[] = [];
    for (const entry of record.cards) {
      if (!entry || typeof entry !== 'object') return null;
      const card = entry as { [key: string]: unknown };
      if (typeof card.id !== 'string') return null;
      cards.push({
        id: card.id,
        example: isStoredExample(card.example) ? card.example : null,
        bonus: card.bonus === true,
        seed: typeof card.seed === 'number' && Number.isFinite(card.seed) ? card.seed : 0,
      });
    }
    if (cards.length === 0) return null;
    const index = typeof record.index === 'number' && Number.isFinite(record.index)
      ? Math.max(0, Math.floor(record.index))
      : 0;
    const requeued = record.requeued.filter((id): id is string => typeof id === 'string');
    const rawRound = record.round;
    let round: RoundResult | null = null;
    if (rawRound && typeof rawRound === 'object') {
      const entry = rawRound as { [key: string]: unknown };
      const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
      round = {
        remembered: count(entry.remembered),
        forgotten: count(entry.forgotten),
      };
    }
    const mode: Mode = record.mode === 'mastered' ? 'mastered' : 'regular';
    return { v: 1, mode, cards, index, requeued, round };
  } catch {
    return null;
  }
}

function saveTrainingSession(session: StoredSession): void {
  try {
    localStorage.setItem(TRAINING_SESSION_KEY, JSON.stringify(session));
  } catch {
    // ストレージ不可/容量超過: 続きの再開はできないが、トレーニング自体は続く。
  }
}

function clearTrainingSession(): void {
  try {
    localStorage.removeItem(TRAINING_SESSION_KEY);
  } catch {
    // ignore
  }
}

const TrainingView: React.FC<TrainingViewProps> = ({ vocabularyList, appearances, books, onTrainingDataChanged }) => {
  // 保存されたラウンドがあれば、そのモードで開き直す (下の復元処理と揃える)。
  const [mode, setMode] = useState<Mode>(() => loadTrainingSession()?.mode ?? 'regular');
  const [states, setStates] = useState<Map<string, TrainingState>>(new Map());
  const [queue, setQueue] = useState<TrainingCard[]>([]);
  const [queueIndex, setQueueIndex] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [feedback, setFeedback] = useState<{ result: TrainingResult } | null>(null);
  const [roundResult, setRoundResult] = useState<RoundResult | null>(null);
  const [revealed, setRevealed] = useState(false);

  // Question scope: which library items feed the training queue.
  // null = everything (default, pre-feature behaviour); otherwise the
  // checked item ids — an empty array is honoured as "nothing scoped".
  const [selectedBookIds, setSelectedBookIds] = useState<string[] | null>(() => loadSelectedBookIds());
  // 既定は閉じた状態 (一行ヘッダ)。
  const [scopeOpen, setScopeOpen] = useState(false);

  const exampleFor = useCallback(
    (vocab: Vocabulary) => pickExample(vocab, appearances),
    [appearances],
  );

  // --- question scope (library checkbox filter) ----------------------------
  // vocabularyId → the set of library items the word exists in. A word is in
  // scope when ANY of its items is checked (a word saved from two sources is
  // asked for as long as one of them is checked).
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

  /** Selectable items: every library item, in the Library's own order. Items
   *  with zero linked words are still listed (count 0) so the scope list
   *  mirrors the Library — unchecked-by-default items just never add any
   *  questions. */
  const selectableBooks = books;

  /** Number of saved words each item contributes (shown next to the name). */
  const vocabCountByBook = useMemo(() => {
    const counts = new Map<string, number>();
    for (const vocab of vocabularyList) {
      const refs = bookIdsByVocab.get(vocab.id);
      if (!refs) continue;
      for (const bookId of refs) counts.set(bookId, (counts.get(bookId) || 0) + 1);
    }
    return counts;
  }, [vocabularyList, bookIdsByVocab]);

  const effectiveVocabulary = useMemo(() => {
    if (selectedBookIds === null) return vocabularyList;
    const selected = new Set(selectedBookIds);
    return vocabularyList.filter((vocab) => {
      const ids = bookIdsByVocab.get(vocab.id);
      if (!ids) return false;
      for (const bookId of ids) {
        if (selected.has(bookId)) return true;
      }
      return false;
    });
  }, [vocabularyList, selectedBookIds, bookIdsByVocab]);

  const toggleBook = useCallback(
    (bookId: string) => {
      setSelectedBookIds((prev) => {
        // Unchecking from the implicit "all": start from every selectable id.
        const base = new Set(
          prev === null ? selectableBooks.map((b) => b.id) : prev,
        );
        if (base.has(bookId)) base.delete(bookId);
        else base.add(bookId);
        const next = Array.from(base);
        saveSelectedBookIds(next);
        return next;
      });
    },
    [selectableBooks],
  );

  const setAllBooks = useCallback(
    (selected: boolean) => {
      const next = selected ? selectableBooks.map((b) => b.id) : [];
      setSelectedBookIds(next);
      saveSelectedBookIds(next);
    },
    [selectableBooks],
  );

  const scopeSummary =
    selectedBookIds === null
      ? `All (${effectiveVocabulary.length})`
      : `${selectedBookIds.filter((id) => selectableBooks.some((b) => b.id === id)).length} / ${selectableBooks.length} selected`;

  const refreshStates = useCallback(async () => {
    const rows = await dbService.getAllTrainingStates();
    const map = new Map(rows.map((s) => [s.vocabularyId, s]));
    setStates(map);
    return map;
  }, []);

  const masteredCount = useMemo(() => {
    let n = 0;
    states.forEach((st) => {
      if (isMasteredState(st)) n++;
    });
    return n;
  }, [states]);

  const startRound = useCallback(
    async (nextMode: Mode) => {
      const map = statesMapRef.current.size > 0 ? statesMapRef.current : await refreshStates();
      const nextQueue = buildQueue(
        effectiveVocabulary,
        Array.from(map.values()),
        Date.now(),
        undefined,
        exampleFor,
        nextMode,
      );
      setQueue(nextQueue);
      setQueueIndex(0);
      setRoundResult(null);
      setRevealed(false);
    },
    [effectiveVocabulary, exampleFor, refreshStates],
  );

  const statesMapRef = useRef(states);
  statesMapRef.current = states;

  const [modeSwitching, setModeSwitching] = useState(false);
  /** このマウントで保存ラウンドの復元を試したか (モード切替・範囲変更は
   *  新しいラウンドなので、以降は保存を無視して組み直す)。 */
  const sessionRestoredRef = useRef(false);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const map = await refreshStates();
      if (cancelled) return;
      if (!sessionRestoredRef.current) {
        sessionRestoredRef.current = true;
        const saved = loadTrainingSession();
        if (saved && saved.mode === mode) {
          const vocabById = new Map(effectiveVocabulary.map((vocab) => [vocab.id, vocab]));
          const restoredCards: TrainingCard[] = [];
          for (const entry of saved.cards) {
            const vocab = vocabById.get(entry.id);
            if (!vocab) continue;
            restoredCards.push({
              vocab,
              state: map.get(vocab.id) ?? null,
              example: entry.example,
              bonus: entry.bonus,
              seed: entry.seed,
            });
          }
          // 最後まで答えていない = 途中なので、位置ごと復元する。
          if (restoredCards.length > 0 && saved.index < restoredCards.length) {
            requeuedRef.current = new Set(saved.requeued);
            setQueue(restoredCards);
            setQueueIndex(saved.index);
            setRoundResult(saved.round);
            setLoaded(true);
            return;
          }
          // 単語データがまだ読み込まれていないだけかもしれない → 待つ。
          if (vocabularyList.length === 0) {
            sessionRestoredRef.current = false;
            return;
          }
          // 単語が消えた etc. 復元できない保存は捨てて新しく組む。
          clearTrainingSession();
        }
      }
      const nextQueue = buildQueue(
        effectiveVocabulary,
        Array.from(map.values()),
        Date.now(),
        undefined,
        exampleFor,
        mode,
      );
      setQueue(nextQueue);
      setQueueIndex(0);
      setRoundResult(null);
      setLoaded(true);
    })();
    return () => {
      cancelled = true;
    };
    // Re-building per mode switches and list updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveVocabulary, exampleFor, mode]);

  // ラウンドが進むたびに現在位置を保存 (タブ移動・アプリ再起動で続きから)。
  // ラウンドを最後まで答えたら (queue が空) 保存を消して次のラウンドへ。
  useEffect(() => {
    if (!loaded || vocabularyList.length === 0) return;
    if (queue.length === 0) {
      clearTrainingSession();
      return;
    }
    saveTrainingSession({
      v: 1,
      mode,
      cards: queue.map((entry) => ({
        id: entry.vocab.id,
        example: entry.example,
        bonus: entry.bonus,
        seed: entry.seed,
      })),
      index: queueIndex,
      requeued: Array.from(requeuedRef.current),
      round: roundResult,
    });
  }, [loaded, vocabularyList.length, mode, queue, queueIndex, roundResult]);

  const card = queue[queueIndex] ?? null;
  const isDiscontinuous = card
    ? card.vocab.type === 'discontinuous' ||
      (card.vocab.displayExpression?.includes('...') ?? false) ||
      card.vocab.term.includes('...')
    : false;

  // ヒント(日本語訳)は、カードが切り替わったら必ず閉じる。
  // (queueIndex も含めて key に: 同じ単語のリトライが後ろに来たときも
  //  開きっぱなしを防ぐため)
  useEffect(() => {
    setRevealed(false);
  }, [queueIndex, card?.vocab.id]);

  const handleAnswer = useCallback(
    async (result: TrainingResult) => {
      if (!card || feedback) return;
      const vocab = card.vocab;
      const now = Date.now();

      setRoundResult((r) => ({
        remembered: (r?.remembered || 0) + (result === 'remembered' ? 1 : 0),
        forgotten: (r?.forgotten || 0) + (result === 'forgotten' ? 1 : 0),
      }));

      // Forgot cards re-enter the round once (end of queue) in BOTH modes.
      setQueue((q) => {
        if (result !== 'forgotten') return q;
        if (requeuedRef.current.has(vocab.id)) return q;
        requeuedRef.current.add(vocab.id);
        const retry: TrainingCard = {
          ...card,
          example: pickExample(vocab, appearances),
          seed: Math.random(),
        };
        return [...q, retry];
      });

      if (mode === 'mastered') {
        // Master Mode: no schedule, no log — EXCEPT the mistake rule
        // (Forgotten demotes the word back to the regular pool) and the
        // "practised today" stamp (a correct answer rests until tomorrow).
        setFeedback({ result });
        if (result === 'forgotten') {
          const demoted = demoteMasteredState(vocab.id, statesMapRef.current.get(vocab.id) ?? null, Date.now());
          if (demoted) {
            await dbService.saveTrainingState(demoted);
            setStates((prev) => {
              const next = new Map(prev);
              next.set(vocab.id, demoted);
              return next;
            });
            onTrainingDataChanged?.();
          }
        } else {
          const rested = markMasteredPracticed(statesMapRef.current.get(vocab.id) ?? null, Date.now());
          if (rested) {
            await dbService.saveTrainingState(rested);
            setStates((prev) => {
              const next = new Map(prev);
              next.set(vocab.id, rested);
              return next;
            });
          }
        }
        const advance = () => {
          setFeedback(null);
          setQueueIndex((idx) => {
            const nextIdx = idx + 1;
            if (nextIdx >= queueRef.current.length) {
              setQueue([]); // round complete -> summary
              return 0;
            }
            return nextIdx;
          });
        };
        feedbackTimerRef.current = window.setTimeout(advance, FEEDBACK_MS);
        return;
      }

      // Regular mode: persist state + log atomically.
      const existing = statesMapRef.current.get(vocab.id) || null;
      const { state, log } = applyAnswerToState(vocab.id, existing, result, now);
      await dbService.applyTrainingAnswer(state, log);
      onTrainingDataChanged?.();

      setStates((prev) => {
        const next = new Map(prev);
        next.set(vocab.id, state);
        return next;
      });
      setFeedback({ result });

      const advance = () => {
        setFeedback(null);
        setQueueIndex((idx) => {
          const nextIdx = idx + 1;
          if (nextIdx >= queueRef.current.length) {
            setQueue([]);
            return 0;
          }
          return nextIdx;
        });
      };
      feedbackTimerRef.current = window.setTimeout(advance, FEEDBACK_MS);
    },
    [card, feedback, appearances, mode, onTrainingDataChanged],
  );

  const requeuedRef = useRef<Set<string>>(new Set());
  const queueRef = useRef(queue);
  queueRef.current = queue;
  const feedbackTimerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (feedbackTimerRef.current) window.clearTimeout(feedbackTimerRef.current);
  }, []);



  useEffect(() => {
    if (queueIndex === 0) requeuedRef.current = new Set();
  }, [queueIndex, queue]);

  // Keyboard: → Remembered, ← Forgot; Space toggles the meaning.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'm' || e.key === 'r') {
        setMode((m) => (m === 'regular' ? 'mastered' : 'regular'));
        return;
      }
      if (!card) return;
      if (e.key === 'ArrowRight' || e.key === '1') {
        e.preventDefault();
        handleAnswer('remembered');
      } else if (e.key === 'ArrowLeft' || e.key === '2') {
        e.preventDefault();
        handleAnswer('forgotten');
      } else if (e.key === ' ') {
        e.preventDefault();
        setRevealed((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleAnswer, card]);

  const totalCards = queue.length;
  const position = Math.min(queueIndex + 1, totalCards || 0);

  // --- 出題データチェックボックス (ライブラリの保存データを選択) ---------
  const scopePanel = selectableBooks.length > 0 ? (
    <div className="rounded-lg border border-stone-200 dark:border-stone-800 overflow-hidden">
      <button
        onClick={() => setScopeOpen((v) => !v)}
        className="w-full flex items-center gap-2 px-3 py-2 text-xs font-mono text-stone-500 dark:text-stone-400 hover:bg-stone-100 dark:hover:bg-stone-800 transition-colors"
        title="Choose which saved texts to practise"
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
            Only expressions from the checked sources appear in Training.
          </p>
          <div className="space-y-0.5">
            {selectableBooks.map((book) => {
              // null = 全選択 (既定)。
              const checked = selectedBookIds === null || selectedBookIds.includes(book.id);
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

  // 出題スコープに1つもデータが入っていない (チェックを全解除した、
  // 選んだ保存データに単語が無い等) — チェックボックスをその場で開ける。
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

  if (mode === 'mastered' && masteredCount === 0) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-16 text-center">
        <div className="text-5xl mb-4">⭐</div>
        <h2 className="text-xl font-serif font-bold mb-2">No mastered words yet</h2>
        <p className="text-sm text-stone-500 dark:text-stone-400">
          Get 3 Remembered answers in a row (across different days) in the regular
          Training, and mastered words will appear here.
        </p>
        <button
          onClick={() => setMode('regular')}
          className="mt-5 inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-medium text-sm transition-colors shadow-sm"
        >
          <Play className="w-4 h-4" />
          Go to regular Training
        </button>
      </div>
    );
  }

  if (!card) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-12 text-center">
        <div className="text-5xl mb-4">{roundResult ? '🎉' : mode === 'mastered' ? '⭐' : '☕'}</div>
        <h2 className="text-xl font-serif font-bold mb-1">
          {roundResult ? 'Round complete!' : mode === 'mastered' ? 'Nothing to practise right now' : 'No cards scheduled today'}
        </h2>
        {roundResult && (
          <p className="text-sm text-stone-500 dark:text-stone-400 mb-2">
            Remembered {roundResult.remembered} · Forgot {roundResult.forgotten}
          </p>
        )}
        {!roundResult && (
          <p className="text-sm text-stone-500 dark:text-stone-400">
            {mode === 'mastered'
              ? 'Words you answered correctly today rest until tomorrow.'
              : 'Wait for the next review date, or run an extra round for continuous practice.'}
          </p>
        )}
        <button
          onClick={() => startRound(mode)}
          className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-medium text-sm transition-colors shadow-sm"
        >
          {roundResult ? <RefreshCcw className="w-4 h-4" /> : <Play className="w-4 h-4" />}
          {roundResult ? 'Another round' : mode === 'mastered' ? 'Practise mastered words' : 'Start extra review'}
        </button>
        {scopePanel && (
          <div className="max-w-md mx-auto text-left mt-8">
            <p className="text-[11px] font-mono text-stone-400 mb-1.5">
              Checking other sources continues the round with them. If you answered every expression in the current sources, re-checking a different set also works.
            </p>
            {scopePanel}
          </div>
        )}
      </div>
    );
  }

  const displayTitle = card.vocab.displayExpression || card.vocab.term;
  const cardMastered = isMasteredState(statesMapRef.current.get(card.vocab.id));

  // Answer rate for THIS word (regular Training answers only). A word that
  // has never been answered shows 0% on both buttons.
  const cardState = states.get(card.vocab.id);
  const rememberedAnswers = cardState?.rememberedCount ?? 0;
  const forgottenAnswers = cardState?.forgottenCount ?? 0;
  const totalAnswers = rememberedAnswers + forgottenAnswers;
  const rememberedPct = totalAnswers > 0 ? Math.round((rememberedAnswers / totalAnswers) * 100) : 0;
  const forgottenPct = totalAnswers > 0 ? Math.round((forgottenAnswers / totalAnswers) * 100) : 0;

  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 py-6 select-none">
      {/* Session header: progress */}
      <div className="flex items-center justify-between gap-3 mb-4">
        <div className="text-xs font-mono text-stone-400">
          {position} / {totalCards || position}
        </div>
      </div>

      {/* Mode switcher */}
      <div
        className={`flex rounded-lg border border-stone-200 dark:border-stone-800 overflow-hidden text-xs font-mono ${modeSwitching ? 'opacity-60' : ''}`}
        role="group"
        aria-label="Training mode"
        onMouseDown={() => setModeSwitching(true)}
        onMouseUp={() => setModeSwitching(false)}
      >
        <button
          onClick={() => setMode('regular')}
          className={`flex-1 px-3 py-1.5 transition-colors ${
            mode === 'regular'
              ? 'bg-amber-500 text-white font-semibold'
              : 'text-stone-500 hover:bg-stone-100 dark:hover:bg-stone-800'
          }`}
        >
          Regular
        </button>
        <button
          onClick={() => setMode('mastered')}
          className={`flex-1 px-3 py-1.5 transition-colors flex items-center justify-center gap-1 ${
            mode === 'mastered'
              ? 'bg-amber-500 text-white font-semibold'
              : 'text-stone-500 hover:bg-stone-100 dark:hover:bg-stone-800'
          }`}
          title={`${masteredCount} mastered words`}
        >
          <Star className="w-3 h-3" />
          Mastered
        </button>
      </div>

      {/* 出題データ選択 (ライブラリの保存データチェックボックス) */}
      {scopePanel && <div className="mt-2">{scopePanel}</div>}


      {/* Card */}
      <div className="mt-4 rounded-2xl border border-stone-200/80 dark:border-stone-800 bg-white/80 dark:bg-stone-900/80 shadow-sm p-6 sm:p-8">
        {card.bonus && mode === 'regular' && (
          <div className="text-[11px] uppercase tracking-wide font-mono text-stone-400 mb-4">
            Extra review
          </div>
        )}

        <div
          onClick={() => setRevealed((v) => !v)}
          className="cursor-pointer"
          role="button"
          aria-label="Reveal meaning"
        >
          {card.example ? (
            <div>
              <HighlightedSentence
                sentence={card.example.text}
                term={displayTitle}
                isDiscontinuous={isDiscontinuous}
                className="text-xl sm:text-2xl leading-relaxed text-stone-700 dark:text-stone-300"
              />
              {card.example.bookTitle && (
                <div className="text-[11px] text-stone-400 mt-2 font-mono">
                  — {card.example.bookTitle}
                </div>
              )}
            </div>
          ) : (
            <h2 className="text-3xl sm:text-4xl font-serif font-bold text-amber-600 dark:text-yellow-400 font-mono break-words">
              {displayTitle}
            </h2>
          )}

          {cardMastered && (
            <div className="inline-flex items-center gap-1 mt-3 px-2 py-0.5 rounded-md bg-amber-500/10 text-amber-600 dark:text-amber-400 text-[10px] font-mono uppercase tracking-wide">
              <Star className="w-3 h-3 fill-amber-400 stroke-amber-500" />
              Mastered
            </div>
          )}

          {revealed && (
            <div className="mt-5 rounded-xl border border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-800/60 px-4 py-3">
              <div className="text-[10px] uppercase tracking-wide font-mono text-stone-400 mb-1">
                Meaning
              </div>
              <p className="text-base text-stone-800 dark:text-stone-100 leading-relaxed whitespace-pre-wrap">
                <HighlightedText text={card.vocab.meaning} />
              </p>
            </div>
          )}
        </div>

        <div className="mt-8 grid grid-cols-2 gap-3">
          <button
            onClick={() => handleAnswer('forgotten')}
            disabled={!!feedback}
            className="flex flex-col items-center gap-1 py-4 rounded-xl border border-stone-300 dark:border-stone-700 text-stone-600 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-stone-800 active:scale-95 transition-all"
          >
            <span className="text-sm font-semibold">Forgot</span>
            <span className="rounded-full bg-stone-200/80 px-2 py-0.5 text-xs font-semibold font-mono tabular-nums text-stone-700 dark:bg-stone-700 dark:text-stone-100">
              {forgottenPct}%
            </span>
          </button>
          <button
            onClick={() => handleAnswer('remembered')}
            disabled={!!feedback}
            className="flex flex-col items-center gap-1 py-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white active:scale-95 transition-all shadow-sm"
          >
            <span className="text-sm font-semibold">Remembered</span>
            <span className="rounded-full bg-white/20 px-2 py-0.5 text-xs font-semibold font-mono tabular-nums text-white">
              {rememberedPct}%
            </span>
          </button>
        </div>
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
            {feedback.result === 'remembered' ? 'Remembered!' : 'Forgot it'}
          </span>
        </div>
      )}

    </div>
  );
};

export default TrainingView;
