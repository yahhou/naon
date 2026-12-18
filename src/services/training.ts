// Training scheduler and Status aggregation.
//
// Rule-based by design (v1): every tunable sits in one of the constants
// below, so the algorithm can be adjusted (or swapped for an SRS like
// SM-2) without touching storage, UI or tests. The state and history are
// fully derivable from the append-only `trainingLogs`, which is what makes
// the mastery trend chart possible.

import { TrainingLog, TrainingResult, TrainingState, Vocabulary } from '../types';
import { getPrimaryMeaning, getSenses } from '../utils/vocabDisplay';

/**
 * Interval (days) between reviews, indexed by the current streak
 * (consecutive "remembered" answers). streak 1 → 1 day, 2 → 3 days, …
 * A streak beyond the table uses the last (largest) interval.
 */
export const REVIEW_INTERVAL_DAYS = [1, 3, 7, 14, 30, 60, 120, 240];

/** A vocabulary with this many consecutive "remembered" answers is mastered
 *  (marked with a star) — provided the streak spans multiple days
 *  (see isMasteredState). 3 in a row means the card already passed the 7-day
 *  interval (1→3→7 days) — fast enough to feel rewarding, strict enough to
 *  mean something. */
export const MASTERED_STREAK = 3;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Width (in score points) of the priority buckets used to scramble the
 *  queue order while keeping due-first priority. ~1 overdue-day is ≈1 point,
 *  so cards within about one week of each other's due date can swap freely
 *  between sessions — the deck never plays identically twice. */
const BUCKET = 8;

/** Local day bucket (midnight epoch ms) of a timestamp. */
function dayBucket(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * Does a state satisfy mastery? The check needs BOTH:
 *  - streak >= MASTERED_STREAK, and
 *  - the streak spans multiple calendar days (streakDays >= 2).
 *
 * Legacy rows (written before streakDays existed) have no day information;
 * they keep the old behaviour of "streak alone wins" so previously earned
 * stars never disappear after an update.
 */
export function isMasteredState(state: TrainingState | null | undefined): boolean {
  if (!state || state.streak == null || state.streak < MASTERED_STREAK) return false;
  return state.streakDays === undefined || state.streakDays >= 2;
}

/**
 * Master Mode correct answer: the schedule, streak and mastery must not
 * change, but the card still has to rest for the rest of the local day.
 * Only the "last answer" stamp is touched, so buildQueue hides the word in
 * BOTH modes until tomorrow. No-op for a word that is not mastered (returns
 * null) — nothing to persist. Never called from Regular Training.
 */
export function markMasteredPracticed(
  state: TrainingState | null,
  now: number,
): TrainingState | null {
  if (!state || !isMasteredState(state)) return null;
  return {
    ...state,
    lastResult: 'remembered',
    lastReviewedAt: now,
    updatedAt: now,
  };
}

/**
 * Demotes a mastered vocabulary back to the regular pool (Master Mode
 * mistake rule): streak + mastery vanish and the card becomes due
 * immediately, so the regular queue picks it up again in the very next
 * round. No-op for a word that is not mastered (returns null) — nothing
 * to persist. Never called from Regular Training.
 */
export function demoteMasteredState(
  _vocabularyId: string,
  state: TrainingState | null,
  now: number,
): TrainingState | null {
  if (!state || !isMasteredState(state)) return null;
  return {
    ...state,
    streak: 0,
    streakDays: 0,
    lastResult: 'forgotten',
    lastReviewedAt: now,
    nextReviewAt: 0, // due right away → appears in the next regular round
    updatedAt: now,
  };
}

// ---------------------------------------------------------------------------
// State mutations (pure)

/** Fresh state for a vocabulary that has never been trained. */
export function createTrainingState(vocabularyId: string, now: number): TrainingState {
  return {
    id: vocabularyId,
    vocabularyId,
    rememberedCount: 0,
    forgottenCount: 0,
    streak: 0,
    nextReviewAt: 0, // 0 = due immediately
    createdAt: now,
    updatedAt: now,
  };
}

/** Interval in ms for a remembered answer at the given (new) streak. */
function intervalMsForStreak(streak: number): number {
  const idx = Math.min(Math.max(streak - 1, 0), REVIEW_INTERVAL_DAYS.length - 1);
  return REVIEW_INTERVAL_DAYS[idx] * DAY_MS;
}

/**
 * Applies one answer to a state (REGULAR Training only — Master Mode never
 * calls this, so master status and the review schedule stay untouched).
 *
 * Pure: returns the updated state; the caller persists it together with the
 * log row (atomically via dbService).
 */
export function applyAnswerToState(
  vocabularyId: string,
  state: TrainingState | null,
  result: TrainingResult,
  now: number,
): { state: TrainingState; log: TrainingLog; becameMastered: boolean } {
  const base = state ?? createTrainingState(vocabularyId, now);
  const wasMastered = isMasteredState(base);

  const updated: TrainingState = {
    ...base,
    createdAt: base.createdAt || now,
  };

  let becameMastered = false;

  if (result === 'remembered') {
    updated.rememberedCount = base.rememberedCount + 1;
    updated.streak = base.streak + 1;
    // Track how many DISTINCT days the current streak spans (multi-day
    // requirement for mastery). Legacy rows without streakDays start the
    // counter from this answer; continue a streak only when the previous
    // remembered answer was on a different day.
    if (base.streak > 0 && base.lastResult === 'remembered' && base.lastReviewedAt) {
      const startDays = base.streakDays ?? 1;
      updated.streakDays = dayBucket(base.lastReviewedAt) === dayBucket(now) ? startDays : startDays + 1;
    } else {
      updated.streakDays = 1; // first remembered answer of a fresh streak
    }
    updated.nextReviewAt = now + intervalMsForStreak(updated.streak);

    if (!wasMastered && isMasteredState(updated)) {
      becameMastered = true;
    }
  } else {
    updated.forgottenCount = base.forgottenCount + 1;
    updated.streak = 0;
    updated.streakDays = 0;
    // Due again right away: the upcoming session (or the requeue at the end
    // of the current one) gives the highest priority to forgotten cards.
    updated.nextReviewAt = now;
  }

  updated.lastReviewedAt = now;
  updated.lastResult = result;
  updated.updatedAt = now;

  const log: TrainingLog = {
    id: `tr_${now}_${vocabularyId}_${Math.random().toString(36).substring(2, 8)}`,
    vocabularyId,
    result,
    reviewedAt: now,
  };

  return { state: updated, log, becameMastered };
}

// ---------------------------------------------------------------------------
// Session queue (pure)

export interface TrainingCard {
  vocab: Vocabulary;
  state: TrainingState | null;
  /** Example sentence chosen to display (from saved appearances). */
  example: { sentenceId: string; text: string; bookTitle?: string } | null;
  /** True when the card is a fill-in (extra review) rather than truly due. */
  bonus: boolean;
  /** Random pick updated per session run. */
  seed: number;
}

/**
 * Builds the review queue.
 *
 * Priority rules (highest first):
 *  1. Due now — never-trained (nextReviewAt 0) or overdue; the longer
 *     overdue, the higher.
 *  2. Recently "forgotten" — a boost on top of being due immediately.
 *  3. Under-trained — few remembered answers but already overdue.
 *  4. Longest unseen — non-due cards fill the leftover queue as bonus
 *     review (oldest `lastReviewedAt` first) so a fully-scheduled
 *     dictionary still allows continuous practice.
 *
 * VARIETY (出題は毎回違う順番): the raw score alone sorts near-deterministically
 * (overdue days = review history order), so the deck would play the same way
 * every session. Two scrambles fix that while KEEPING the priority above:
 *  - due cards sort by a PRIORITY BUCKET (~8 score points wide) with a
 *    random offset inside the bucket — a higher bucket always beats a lower
 *    one, but the order within one bucket is a fresh shuffle every run;
 *  - bonus (not-due) cards are FULLY shuffled — they are optional fill, so
 *    no schedule pressure needs preserving.
 * Result: the schedule still opens every round with its due cards, but the
 * sequence differs run-to-run — the deck never plays identically twice.
 */
export function buildQueue(
  vocabulary: Vocabulary[],
  states: TrainingState[],
  now: number,
  size: number = vocabulary.length,
  exampleFor: (vocab: Vocabulary) => TrainingCard['example'],
  mode: 'regular' | 'mastered' = 'regular',
): TrainingCard[] {
  const stateByVocab = new Map(states.map((s) => [s.vocabularyId, s]));
  // Mode filtering happens FIRST:
  //  - regular: mastered words are excluded from the daily queue entirely;
  //  - mastered: only mastered words practise here (random order — Master
  //    Mode is maintenance practice free of scheduling pressure).
  const pool = vocabulary.filter((vocab) => {
    const st = stateByVocab.get(vocab.id);
    const mastered = isMasteredState(st);
    // A correct answer retires this card for the rest of the user's local
    // calendar day, including optional bonus fills and newly started rounds.
    // The rule is the same in Master Mode: markMasteredPracticed stamps the
    // answer, so a mastered word answered correctly today rests until
    // tomorrow instead of coming back in every round.
    const rememberedToday = st?.lastResult === 'remembered'
      && Boolean(st.lastReviewedAt)
      && dayBucket(st.lastReviewedAt!) === dayBucket(now);
    if (mode === 'regular') return !mastered && !rememberedToday;
    return mastered && !rememberedToday;
  });
  const scored = pool.map((vocab): { card: TrainingCard; score: number; key: number } => {
    const state = stateByVocab.get(vocab.id) || null;
    const jitter = Math.random() * 5;

    let score: number;
    let bonus = false;
    if (!state || state.nextReviewAt <= now) {
      // Due (new cards count as overdue-with-zero-delay).
      const overdueDays = state ? Math.min((now - state.nextReviewAt) / DAY_MS, 30) : 0;
      score = 40 + overdueDays + jitter;
      if (state?.lastResult === 'forgotten') score += 25;
      if (state) score += state.forgottenCount;
    } else {
      // Not due: possible bonus fill at the end of the queue. Bonus cards
      // rank below every due card (-1000 base) so the round always starts
      // with scheduled reviews.
      const unseenDays = state.lastReviewedAt
        ? (now - state.lastReviewedAt) / DAY_MS
        : (now - vocab.createdAt) / DAY_MS;
      score = -1000 + Math.min(unseenDays, 365) + jitter;
      bonus = true;
    }

    return {
      score,
      /** Sort key with the built-in scramble (see the VARIETY note above):
       *  due → priority bucket + random within-bucket offset,
       *  bonus → pure random bucket (they only need to rank below due). */
      key: bonus
        ? Math.floor(-1000 / BUCKET) + Math.random()
        : Math.floor(score / BUCKET) + Math.random(),
      card: {
        vocab,
        state,
        example: exampleFor(vocab),
        bonus,
        seed: Math.random(),
      },
    };
  });

  scored.sort((a, b) => b.key - a.key);
  const picked = scored.slice(0, Math.min(size, vocabulary.length)).map((s) => s.card);
  // Always shuffle the round (Fisher–Yates): no quiz should present its
  // cards in deterministic rank order in any mode.
  for (let i = picked.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [picked[i], picked[j]] = [picked[j], picked[i]];
  }
  return picked;
}

// ---------------------------------------------------------------------------
// Test mode (4-choice quiz, pure)

/** Legacy rows have no mode field and belong to Regular Training. */
export function isTestLog(log: TrainingLog): boolean {
  return log.mode === 'test';
}

// ---------------------------------------------------------------------------
// Test grades (pure)
//
// Every word starts at E. The grade rises with CORRECT test answers:
//   0 correct -> E, 1 -> D, 2 -> C, 3 -> B, 4 or more -> A.
// A wrong answer gives no grade (it never raises or lowers the grade).

export type VocabularyGrade = 'A' | 'B' | 'C' | 'D' | 'E';

/** Grades from highest to lowest (A = 4 or more correct). */
export const GRADE_ORDER: VocabularyGrade[] = ['A', 'B', 'C', 'D', 'E'];

/** Correct test answers needed for each grade (A needs 4 or more). */
export const CORRECT_COUNT_FOR_GRADE: Record<VocabularyGrade, number> = {
  A: 4,
  B: 3,
  C: 2,
  D: 1,
  E: 0,
};

const GRADE_BY_CORRECT_COUNT: VocabularyGrade[] = ['E', 'D', 'C', 'B', 'A'];

/** Grade for a number of correct test answers (0 = start grade E). */
export function gradeForCorrectCount(correctCount: number): VocabularyGrade {
  if (!Number.isFinite(correctCount) || correctCount <= 0) return 'E';
  return GRADE_BY_CORRECT_COUNT[Math.min(Math.floor(correctCount), GRADE_BY_CORRECT_COUNT.length - 1)];
}

/**
 * Counts correct TEST answers per vocabulary and derives its grade. Wrong
 * answers are ignored (no grade change). Only words with at least one correct
 * test answer appear in the returned map.
 */
export function computeVocabularyGrades(
  logs: TrainingLog[],
  vocabulary?: Vocabulary[],
): Map<string, { correctCount: number; grade: VocabularyGrade }> {
  const counts = new Map<string, number>();
  for (const log of logs) {
    if (!isTestLog(log) || log.result !== 'remembered') continue;
    counts.set(log.vocabularyId, (counts.get(log.vocabularyId) || 0) + 1);
  }
  // Words also carry the synced score from other devices (max-merged), so a
  // grade arrives with the word even when its test history has not synced yet.
  for (const word of vocabulary || []) {
    const synced = typeof word.testCorrectCount === 'number' && word.testCorrectCount > 0
      ? Math.floor(word.testCorrectCount)
      : 0;
    if (synced > (counts.get(word.id) || 0)) counts.set(word.id, synced);
  }
  const result = new Map<string, { correctCount: number; grade: VocabularyGrade }>();
  counts.forEach((correctCount, id) => {
    result.set(id, { correctCount, grade: gradeForCorrectCount(correctCount) });
  });
  return result;
}

export interface TestChoice {
  /** Id of the vocabulary whose meaning this choice is (absent = correct). */
  vocabularyId?: string;
  meaning: string;
  correct: boolean;
}

export type TestQuestionFormat = 'choice' | 'fill' | 'order' | 'spell';

export interface ChoiceQuestion {
  kind: 'choice';
  choices: TestChoice[];
}

export interface FillQuestion {
  kind: 'fill';
  before: string;
  after: string;
  answer: string;
  meaning: string;
  choices: TestChoice[];
}

export interface OrderQuestion {
  kind: 'order';
  /** Shuffled word tiles to tap. */
  tokens: string[];
  /** Correct word order. */
  answer: string[];
  meaning: string;
}

export interface SpellQuestion {
  kind: 'spell';
  meaning: string;
  answer: string;
  /** First letter + underscores (grade B) or null (grade A). */
  hint: string | null;
  /** Grade A: example sentence around the blanked word (if available). */
  before?: string;
  after?: string;
}

export type TestQuestion = ChoiceQuestion | FillQuestion | OrderQuestion | SpellQuestion;

/** Question format for a word's current grade. Ungraded / E = 4-choice. */
export function questionFormatForGrade(grade: VocabularyGrade | undefined): TestQuestionFormat {
  switch (grade) {
    case 'D':
      return 'fill';
    case 'C':
      return 'order';
    case 'B':
    case 'A':
      return 'spell';
    default:
      return 'choice';
  }
}

/** The English spelling expected for a word (no "..." in discontinuous forms). */
export function spellingAnswer(vocab: Vocabulary): string {
  const display = (vocab.displayExpression || '').trim();
  const base = display && !/\.{3,}/.test(display)
    ? display
    : (vocab.term || '').replace(/\s*\.{3,}\s*/g, ' ').trim();
  return base.replace(/\s+/g, ' ');
}

/** Case-insensitive, whitespace-trimmed comparison for spelling answers. */
export function isSpellCorrect(input: string, answer: string): boolean {
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
  return norm(input) === norm(answer);
}

/** Hint for grade B: first letter of each word + one underscore per letter. */
export function spellHint(answer: string): string {
  return answer
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => (word.length <= 1 ? word : `${word[0]} ${'_ '.repeat(word.length - 1).trim()}`))
    .join('   ');
}

/** Example sentences for a word, best match first: tested sense → main
 *  sentence → saved appearances. */
export function getTestSentenceCandidates(
  vocab: Vocabulary,
  appearances: Array<{ sentenceText?: string; vocabularyId: string }>,
): string[] {
  const out: string[] = [];
  const push = (s?: string) => {
    const t = (s || '').trim();
    if (t && !out.includes(t)) out.push(t);
  };
  push(getSenses(vocab)[0]?.sourceSentence);
  push(vocab.sourceSentence);
  for (const a of appearances) {
    if (a.vocabularyId === vocab.id) push(a.sentenceText);
  }
  return out;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function termFormRegex(form: string): RegExp | null {
  const base = form.trim();
  if (!base) return null;
  let pattern: string;
  if (/\.{3,}/.test(base)) {
    const parts = base.split(/\.{3,}/).map((p) => p.trim()).filter(Boolean);
    if (parts.length === 0) return null;
    pattern = parts.map(escapeRegExp).join('\\s+(?:\\S+\\s+){0,5}?');
  } else {
    pattern = escapeRegExp(base);
  }
  const head = /^[A-Za-z0-9]/.test(base) ? '\\b' : '';
  const tail = /[A-Za-z0-9]$/.test(base) ? '\\b' : '';
  try {
    return new RegExp(`${head}${pattern}${tail}`, 'i');
  } catch {
    return null;
  }
}

/** Finds the word (or an inflected form) inside a sentence. */
export function findTermInSentence(
  sentence: string,
  vocab: Vocabulary,
): { start: number; end: number; text: string } | null {
  const forms = [vocab.displayExpression, vocab.term, ...(vocab.inflections || [])]
    .filter((f): f is string => typeof f === 'string' && f.trim().length > 0);
  for (const form of forms) {
    const re = termFormRegex(form);
    if (!re) continue;
    const m = re.exec(sentence);
    if (m && m[0].length > 0) return { start: m.index, end: m.index + m[0].length, text: m[0] };
  }
  return null;
}

function shuffleInPlace<T>(items: T[], rng: () => number): void {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
}

/** D: the saved example sentence with the word blanked out and 4 word choices. */
export function buildFillQuestion(
  vocab: Vocabulary,
  vocabulary: Vocabulary[],
  appearances: Array<{ sentenceText?: string; vocabularyId: string }>,
  rng: () => number = Math.random,
): FillQuestion | null {
  for (const sentence of getTestSentenceCandidates(vocab, appearances)) {
    const match = findTermInSentence(sentence, vocab);
    if (!match) continue;
    const answer = match.text.trim();
    if (!answer) continue;
    const used = new Set<string>([answer.toLowerCase().replace(/\s+/g, ' ')]);
    const distractors: TestChoice[] = [];
    const others = vocabulary.filter((v) => v.id !== vocab.id);
    const ordered = [
      ...others.filter((v) => v.type === vocab.type),
      ...others.filter((v) => v.type !== vocab.type),
    ];
    for (const cand of ordered) {
      if (distractors.length >= 3) break;
      const display = (cand.displayExpression || '').trim();
      const word = (display && !/\.{3,}/.test(display) ? display : cand.term || '').trim();
      if (!word) continue;
      const key = word.toLowerCase().replace(/\s+/g, ' ');
      if (used.has(key)) continue;
      used.add(key);
      distractors.push({ vocabularyId: cand.id, meaning: word, correct: false });
    }
    if (distractors.length === 0) return null;
    const choices: TestChoice[] = [{ meaning: answer, correct: true }, ...distractors];
    shuffleInPlace(choices, rng);
    return {
      kind: 'fill',
      before: sentence.slice(0, match.start),
      after: sentence.slice(match.end),
      answer,
      meaning: getPrimaryMeaning(vocab).trim(),
      choices,
    };
  }
  return null;
}

/** C: the saved example sentence split into shuffled word tiles. */
export function buildOrderQuestion(
  vocab: Vocabulary,
  appearances: Array<{ sentenceText?: string; vocabularyId: string }>,
  rng: () => number = Math.random,
): OrderQuestion | null {
  const candidates = getTestSentenceCandidates(vocab, appearances);
  let chosen: string[] | null = null;
  let fallback: string[] | null = null;
  for (const sentence of candidates) {
    const words = sentence.trim().split(/\s+/).filter(Boolean);
    if (words.length < 2) continue;
    if (!fallback) fallback = words;
    if (words.length <= 12) {
      chosen = words;
      break;
    }
  }
  const answer = chosen ?? fallback;
  if (!answer || answer.length < 2) return null;
  const tokens = [...answer];
  shuffleInPlace(tokens, rng);
  if (tokens.every((t, i) => t === answer[i])) {
    tokens.push(tokens.shift()!);
  }
  return {
    kind: 'order',
    tokens,
    answer,
    meaning: getPrimaryMeaning(vocab).trim(),
  };
}

/** B / A: type the spelling from the meaning. B shows a letter hint;
 *  A shows the example sentence with the target word blanked out. */
export function buildSpellQuestion(
  vocab: Vocabulary,
  withHint: boolean,
  appearances: Array<{ sentenceText?: string; vocabularyId: string }> = [],
): SpellQuestion | null {
  const answer = spellingAnswer(vocab);
  const meaning = getPrimaryMeaning(vocab).trim();
  if (!answer || !meaning) return null;
  const question: SpellQuestion = {
    kind: 'spell',
    meaning,
    answer,
    hint: withHint ? spellHint(answer) : null,
  };
  if (!withHint) {
    for (const sentence of getTestSentenceCandidates(vocab, appearances)) {
      const match = findTermInSentence(sentence, vocab);
      if (!match) continue;
      question.before = sentence.slice(0, match.start);
      question.after = sentence.slice(match.end);
      break;
    }
  }
  return question;
}

/** Builds the question for a word's grade; falls back to 4-choice when the
 *  example sentence (fill / order) is missing or unusable. */
export function buildTestQuestion(
  vocab: Vocabulary,
  grade: VocabularyGrade | undefined,
  vocabulary: Vocabulary[],
  appearances: Array<{ sentenceText?: string; vocabularyId: string }>,
  rng: () => number = Math.random,
): TestQuestion | null {
  const format = questionFormatForGrade(grade);
  if (format === 'fill') {
    const q = buildFillQuestion(vocab, vocabulary, appearances, rng);
    if (q) return q;
  } else if (format === 'order') {
    const q = buildOrderQuestion(vocab, appearances, rng);
    if (q) return q;
  } else if (format === 'spell') {
    const q = buildSpellQuestion(vocab, grade === 'B', appearances);
    if (q) return q;
  }
  const choices = buildTestChoices(vocab, vocabulary, rng);
  if (choices.length === 0) return null;
  return { kind: 'choice', choices };
}

/** Normalised meaning used to compare two meanings. */
function meaningKey(meaning: string): string {
  return meaning.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Builds a test round: every scoped word with a meaning, shuffled, optionally
 * capped to `size` questions (0 = all). Test answers never touch the review
 * schedule, so no due / mastery filtering happens here.
 */
export function buildTestQueue(vocabulary: Vocabulary[], size: number = 0): TrainingCard[] {
  const eligible = vocabulary.filter((vocab) => getPrimaryMeaning(vocab).trim().length > 0);
  const cards: TrainingCard[] = eligible.map((vocab) => ({
    vocab,
    state: null,
    example: null,
    bonus: false,
    seed: Math.random(),
  }));
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return size > 0 ? cards.slice(0, size) : cards;
}

/** Distinct meaning count in the pool (a choice test needs at least 2). */
export function countDistinctMeanings(vocabulary: Vocabulary[]): number {
  const meanings = new Set<string>();
  for (const vocab of vocabulary) {
    const key = meaningKey(getPrimaryMeaning(vocab));
    if (key) meanings.add(key);
  }
  return meanings.size;
}

/**
 * Builds the answer choices for one 4-choice question: the correct meaning +
 * up to 3 meanings from other words. Distractors never repeat the correct
 * meaning (same meaning = same answer). Returns [] when there is no other
 * word to use as a distractor.
 */
export function buildTestChoices(
  vocab: Vocabulary,
  vocabulary: Vocabulary[],
  rng: () => number = Math.random,
): TestChoice[] {
  const correctMeaning = getPrimaryMeaning(vocab).trim();
  if (!correctMeaning) return [];
  const used = new Set<string>([meaningKey(correctMeaning)]);
  const sameType: Vocabulary[] = [];
  const others: Vocabulary[] = [];
  for (const candidate of vocabulary) {
    if (candidate.id === vocab.id) continue;
    const meaning = getPrimaryMeaning(candidate).trim();
    if (!meaning) continue;
    const key = meaningKey(meaning);
    if (used.has(key)) continue;
    used.add(key);
    if (candidate.type === vocab.type) sameType.push(candidate);
    else others.push(candidate);
  }
  const pool = [...sameType, ...others];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const distractors = pool.slice(0, 3);
  if (distractors.length === 0) return [];
  const choices: TestChoice[] = [
    { meaning: correctMeaning, correct: true },
    ...distractors.map((d) => ({
      vocabularyId: d.id,
      meaning: getPrimaryMeaning(d).trim(),
      correct: false,
    })),
  ];
  for (let i = choices.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [choices[i], choices[j]] = [choices[j], choices[i]];
  }
  return choices;
}

/**
 * Picks one example sentence for a card: prefers the word's own saved source
 * sentence, then the newest appearance snapshot. Deterministic per call so
 * refreshing the card does not churn the sentence mid-review.
 */
export function pickExample(
  vocab: Vocabulary,
  appearances: Array<{ sentenceText?: string; bookTitle?: string; id?: string; vocabularyId: string }>,
  seed: number = Math.random(),
): TrainingCard['example'] {
  const saved = (vocab.sourceSentence || '').trim();
  if (saved) {
    return {
      sentenceId: 'sourceSentence',
      text: saved,
      bookTitle: vocab.sourceBooks?.[0]?.bookTitle,
    };
  }
  const fromVocab = appearances.filter(
    (a) => a.vocabularyId === vocab.id && (a.sentenceText || '').trim().length > 0,
  );
  if (fromVocab.length === 0) return null;
  const pick = fromVocab.length === 1 ? fromVocab[0] : fromVocab[Math.floor(seed * fromVocab.length) % fromVocab.length];
  return {
    sentenceId: pick.id ?? 'appearance',
    text: (pick.sentenceText || '').trim(),
    bookTitle: pick.bookTitle,
  };
}

// ---------------------------------------------------------------------------
// Status aggregation (pure)

export interface DailyReviewCount {
  /** Local calendar day as yyyy-mm-dd. */
  day: string;
  remembered: number;
  forgotten: number;
  total: number;
}

export interface TrainingStats {
  /** Registered vocabulary in total. */
  totalVocabulary: number;
  /** Of those, trained at least once. */
  trainedVocabulary: number;
  /** Current streak threshold reached. */
  masteredVocabulary: number;
  /** Due now (never trained, overdue, or just forgotten). */
  needsReviewVocabulary: number;
  /** Aggregate counters. */
  totalRemembered: number;
  totalForgotten: number;
  totalAnswers: number;
  /** remembered / total answers; null when nothing has been answered. */
  accuracy: number | null;
  /** Per-day answers for the chart window (oldest first). */
  dailyCounts: DailyReviewCount[];
  /** Mastered count as of the END of each day (mastery trend, oldest first). */
  dailyMastered: Array<{ day: string; mastered: number }>;
}

/** Local yyyy-mm-dd of an epoch-millis timestamp. */
function dayKey(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Habitual helper for the Status toolbar toggle. */
export function statWindowDays(preset: 7 | 30): number {
  return preset;
}

// ---------------------------------------------------------------------------
// Status radar chart (pure)

export interface RadarAxis {
  /** English (same label language as the rest of the Status UI). */
  label: string;
  /** 0..1 normalised value; percentages are rendered by the view. */
  value: number;
}

/**
 * Five ratio-based axes (all 0..1, no arbitrary units) for the Status radar:
 *
 *  - Mastery   : mastered words / registered words
 *  - Coverage  : trained-at-least-once / registered words
 *  - Accuracy  : remembered answers / all answers (0 with no answers)
 *  - Practice  : review-active days / days in the window
 *  - Readiness : 1 - needs-review share (words not overdue / not new)
 */
export function computeRadarAxes(
  vocabulary: Vocabulary[],
  states: TrainingState[],
  logs: TrainingLog[],
  now: number,
  windowDays: number,
): RadarAxis[] {
  const trainingLogs = logs.filter((log) => !isTestLog(log));
  const total = vocabulary.length;
  const trained = states.filter((s) => (s.lastReviewedAt || 0) > 0);
  const mastered = states.filter((s) => isMasteredState(s)).length;
  // Same rule as computeTrainingStats: due/overdue states plus never-trained
  // registered words count as needing review.
  const notDue = states.filter((s) => s.lastReviewedAt && s.nextReviewAt > now).length;
  const needsReview = Math.max(0, total - notDue);
  const totalRemembered = states.reduce((sum, s) => sum + (s.rememberedCount || 0), 0);
  const totalAnswers =
    totalRemembered + states.reduce((sum, s) => sum + (s.forgottenCount || 0), 0);

  // Days in the window that saw at least one review.
  const startMs = now - (windowDays - 1) * DAY_MS;
  const startDayTs = new Date(startMs);
  startDayTs.setHours(0, 0, 0, 0);
  const active = new Set<string>();
  for (const log of trainingLogs) {
    const d = new Date(log.reviewedAt);
    d.setHours(0, 0, 0, 0);
    if (d.getTime() >= startDayTs.getTime() && log.reviewedAt <= now) active.add(dayKeyLocal(d.getTime()));
  }

  const ratio = (n: number, d: number) => (d > 0 ? Math.min(1, Math.max(0, n / d)) : 0);

  return [
    { label: 'Mastery', value: ratio(mastered, total) },
    { label: 'Coverage', value: ratio(trained.length, total) },
    { label: 'Accuracy', value: totalAnswers > 0 ? ratio(totalRemembered, totalAnswers) : 0 },
    { label: 'Practice', value: ratio(active.size, windowDays) },
    { label: 'Readiness', value: ratio(total - needsReview, total) },
  ];
}

/** Local yyyy-mm-dd from an already-truncated day timestamp. */
function dayKeyLocal(truncatedDayMs: number): string {
  const d = new Date(truncatedDayMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// ---------------------------------------------------------------------------
// Status insights (pure) — Recent Accuracy / Retention / Consistency / Recovery

export type InsightValue = { kind: 'value'; value: number } | { kind: 'notEnough' };

export interface StatusInsights {
  /** Correct share of answers in the last WINDOW days. Min 5 answers. */
  recentAccuracy: InsightValue;
  /** 1 − forgotten share of ALL answers. Min 10 answers. */
  retention: InsightValue;
  /** Days with at least one review / days in window. Min 1 answer. */
  consistency: InsightValue;
  /** After a Forgot, the share of words whose NEXT answer was Remembered.
   *  Min 3 recovery opportunities. */
  recovery: InsightValue;
}

/**
 * Real-data insights for the Status tab. Every metric carries an explicit
 * minimum-sample requirement: with too little history the value is reported
 * as `notEnough` ("Not enough data") instead of a misleading 0%.
 */
export function computeStatusInsights(
  logs: TrainingLog[],
  now: number,
  windowDays: number,
): StatusInsights {
  // Test answers are recorded separately and never feed the training metrics.
  const trainingLogs = logs.filter((log) => !isTestLog(log));
  const startMs = now - (windowDays - 1) * DAY_MS;
  const recent = trainingLogs.filter((l) => l.reviewedAt >= startMs && l.reviewedAt <= now);

  // Recent accuracy (window)
  const recentRemembered = recent.filter((l) => l.result === 'remembered').length;
  const recentAccuracy: InsightValue =
    recent.length >= 5
      ? { kind: 'value', value: recentRemembered / recent.length }
      : { kind: 'notEnough' };

  // Retention (all time): keep-rate = remembered / answers (>= 10 answers)
  const rememberedAll = trainingLogs.filter((l) => l.result === 'remembered').length;
  const retention: InsightValue =
    trainingLogs.length >= 10
      ? { kind: 'value', value: rememberedAll / trainingLogs.length }
      : { kind: 'notEnough' };

  // Consistency: distinct active days in the window
  const activeDays = new Set(recent.map((l) => dayKey(l.reviewedAt))).size;
  const consistency: InsightValue =
    recent.length >= 1
      ? { kind: 'value', value: Math.min(1, activeDays / Math.max(2, Math.min(windowDays, (now - startMs) / DAY_MS + 1))) }
      : { kind: 'notEnough' };

  // Recovery: group per vocabulary (chronological); for every Forgot find
  // that vocabulary's next answer and see whether it was Remembered.
  const byVocab = new Map<string, TrainingLog[]>();
  for (const log of [...trainingLogs].sort((a, b) => a.reviewedAt - b.reviewedAt)) {
    const arr = byVocab.get(log.vocabularyId) || [];
    arr.push(log);
    byVocab.set(log.vocabularyId, arr);
  }
  let opportunities = 0;
  let recovered = 0;
  byVocab.forEach((arr) => {
    for (let i = 0; i < arr.length - 1; i++) {
      if (arr[i].result === 'forgotten') {
        opportunities++;
        if (arr[i + 1].result === 'remembered') recovered++;
      }
    }
  });
  const recovery: InsightValue =
    opportunities >= 3
      ? { kind: 'value', value: recovered / opportunities }
      : { kind: 'notEnough' };

  return { recentAccuracy, retention, consistency, recovery };
}

/**
 * Aggregates everything the Status tab shows. Pure — the view simply passes
 * the loaded records; a wrong DB row cannot crash the screen.
 */
export function computeTrainingStats(
  vocabulary: Vocabulary[],
  states: TrainingState[],
  logs: TrainingLog[],
  now: number,
  windowDays: number,
): TrainingStats {
  const trainingLogs = logs.filter((log) => !isTestLog(log));
  const trained = states.filter((s) => (s.lastReviewedAt || 0) > 0);
  const totalRemembered = states.reduce((sum, s) => sum + (s.rememberedCount || 0), 0);
  const totalForgotten = states.reduce((sum, s) => sum + (s.forgottenCount || 0), 0);
  const totalAnswers = totalRemembered + totalForgotten;
  const masteredVocabulary = states.filter((s) => isMasteredState(s)).length;
  // Words needing review: due/overdue states plus every registered word that
  // has never been trained (no state row yet).
  const notDue = states.filter((s) => s.lastReviewedAt && s.nextReviewAt > now).length;
  const needsReviewVocabulary = Math.max(0, vocabulary.length - notDue);

  // Chart window: `windowDays` days ending today (local time).
  const startMs = now - (windowDays - 1) * DAY_MS;
  const startDayTs = new Date(startMs);
  startDayTs.setHours(0, 0, 0, 0);
  const days: string[] = [];
  for (let i = 0; i < windowDays; i++) {
    days.push(dayKey(startDayTs.getTime() + i * DAY_MS));
  }
  const byDay = new Map(days.map((d) => [d, { remembered: 0, forgotten: 0, total: 0 }]));
  for (const log of trainingLogs) {
    const key = dayKey(log.reviewedAt);
    const bucket = byDay.get(key);
    if (!bucket) continue;
    if (log.result === 'remembered') bucket.remembered++;
    else bucket.forgotten++;
    bucket.total++;
  }

  // Mastery trend: replay the logs cumulatively so each day shows the true
  // mastered count as of that day's end (streaks decay just like the live
  // scheduler does).
  const sortedLogs = [...trainingLogs].sort((a, b) => a.reviewedAt - b.reviewedAt);
  const dailyMastered = days.map((day) => {
    const cutoff = new Date(`${day}T23:59:59.999`).getTime();
    // Streak per vocabulary, replayed only from this vocabulary's logs.
    const streakByVocab = new Map<string, number>();
    for (const log of sortedLogs) {
      if (log.reviewedAt > cutoff) break;
      streakByVocab.set(
        log.vocabularyId,
        log.result === 'remembered'
          ? (streakByVocab.get(log.vocabularyId) || 0) + 1
          : 0,
      );
    }
    let mastered = 0;
    streakByVocab.forEach((streak) => {
      if (streak >= MASTERED_STREAK) mastered++;
    });
    return { day, mastered };
  });

  return {
    totalVocabulary: vocabulary.length,
    trainedVocabulary: trained.length,
    masteredVocabulary,
    needsReviewVocabulary,
    totalRemembered,
    totalForgotten,
    totalAnswers,
    accuracy: totalAnswers > 0 ? totalRemembered / totalAnswers : null,
    dailyCounts: days.map((day) => ({
      day,
      remembered: byDay.get(day)!.remembered,
      forgotten: byDay.get(day)!.forgotten,
      total: byDay.get(day)!.total,
    })),
    dailyMastered,
  };
}
