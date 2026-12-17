// Integration test: Training scheduling, persistence, transfer merge, and
// Status aggregation.
// Run with: npx tsx scripts/test-training.ts
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { dbService } from '../src/services/db';
import {
  MASTERED_STREAK,
  REVIEW_INTERVAL_DAYS,
  applyAnswerToState,
  buildQueue,
  buildTestChoices,
  buildTestQueue,
  computeRadarAxes,
  computeVocabularyGrades,
  countDistinctMeanings,
  gradeForCorrectCount,
  computeStatusInsights,
  computeTrainingStats,
  isMasteredState,
  markMasteredPracticed,
  pickExample,
} from '../src/services/training';
import { planTransfer, sanitizeTrainingLog, sanitizeTrainingState } from '../src/services/transfer';
import { TrainingState, Vocabulary } from '../src/types';

const DAY = 24 * 60 * 60 * 1000;

function makeVocab(id: string, term: string = id, createdAt = Date.now()): Vocabulary {
  return {
    id,
    term,
    normalizedTerm: term.toLowerCase(),
    type: 'word',
    meaning: '意味 ' + term,
    status: 'new',
    createdAt,
    updatedAt: createdAt,
    sourceBooks: [],
    appearanceCount: 0,
  };
}

// ---------------------------------------------------------------------------
// Pure scheduler logic

test('applyAnswerToState: remembered extends the interval by streak', () => {
  const now = 1_700_000_000_000;
  let state: TrainingState | null = null;
  const nows: number[] = [];
  for (let i = 0; i < 4; i++) {
    const t = now + i;
    nows.push(t);
    const r = applyAnswerToState('v1', state, 'remembered', t);
    state = r.state;
  }
  assert.equal(state!.rememberedCount, 4);
  assert.equal(state!.streak, 4);
  assert.equal(state!.nextReviewAt, nows[3] + REVIEW_INTERVAL_DAYS[3] * DAY);
  assert.equal(state!.lastResult, 'remembered');
  assert.equal(state!.streakDays, 1); // same-day hammering stays 1 day
});

test('forgot resets streak and schedules the card immediately', () => {
  const now = Date.now();
  let state: TrainingState | null = null;
  for (let i = 0; i < 2; i++) {
    state = applyAnswerToState('v1', state, 'remembered', now + i).state;
  }
  const f = applyAnswerToState('v1', state, 'forgotten', now + 1000);
  assert.equal(f.state.streak, 0);
  assert.equal(f.state.streakDays, 0); // streak reset wipes the day count
  assert.equal(f.state.nextReviewAt, now + 1000);
  assert.equal(f.state.forgottenCount, 1);
});

test('mastery: 3 Remembered across multiple days, same-day never masters', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const base = Date.now();
  let state: TrainingState | null = null;
  // Day 1: first two Remembered (+10, +15).
  state = applyAnswerToState('v1', state, 'remembered', base).state;
  state = applyAnswerToState('v1', state, 'remembered', base + 1000).state;
  // Day 2: third Remembered -> streak 3 spanning 2 days => MASTERY.
  const r = applyAnswerToState('v1', state, 'remembered', base + DAY);
  state = r.state;

  assert.equal(r.state.streak, 3);
  assert.equal(r.state.streakDays, 2);
  assert.equal(r.becameMastered, true);

  // Answering a mastered word again does not re-trigger mastery.
  const again = applyAnswerToState('v1', state, 'remembered', base + DAY + 1000);
  assert.equal(again.becameMastered, false);

  // A Forgot drops the mastery condition (streakDays reset, streak 0),
  // so with the legacy-free new world the star disappears next session.
  const f = applyAnswerToState('v1', state, 'forgotten', base + DAY + 2000);
  assert.equal(f.state.streak, 0);
  assert.equal(f.state.streakDays, 0);
});

test('buildQueue: overdue cards rank above never-trained, forgotten get priority', () => {
  const now = Date.now();
  const vocabList = [makeVocab('a'), makeVocab('b'), makeVocab('c'), makeVocab('d')];
  const states: TrainingState[] = [
    // 'a': overdue by 20 days, previously forgotten
    { id: 'a', vocabularyId: 'a', rememberedCount: 2, forgottenCount: 3, streak: 0, lastReviewedAt: now - 25 * DAY, lastResult: 'forgotten', nextReviewAt: now - 20 * DAY, createdAt: 0, updatedAt: 0 },
    // 'b': overdue by 1 day
    { id: 'b', vocabularyId: 'b', rememberedCount: 1, forgottenCount: 0, streak: 1, lastReviewedAt: now - 2 * DAY, lastResult: 'remembered', nextReviewAt: now - 1 * DAY, createdAt: 0, updatedAt: 0 },
    // 'c': not due for 7 days
    { id: 'c', vocabularyId: 'c', rememberedCount: 1, forgottenCount: 0, streak: 1, lastReviewedAt: now - 24 * DAY, lastResult: 'remembered', nextReviewAt: now + 7 * DAY, createdAt: 0, updatedAt: 0 },
    // 'd': never trained (no state)
  ];

  // buildQueue shuffles the final order on purpose (the deck must never play
  // identically twice), so pin Math.random to keep that shuffle an identity
  // and observe the PRIORITY ranking itself. Without the pin this test is
  // order-flaky ~50% of the time.
  const realRandom = Math.random;
  Math.random = () => 0.9999;
  let queue: ReturnType<typeof buildQueue>;
  try {
    queue = buildQueue(vocabList, states, now, 10, () => null);
  } finally {
    Math.random = realRandom;
  }
  // Only 3 cards are due; 'c' may appear as bonus fill.
  const ids = queue.map((c) => c.vocab.id);
  const aIdx = ids.indexOf('a');
  const bIdx = ids.indexOf('b');
  assert.ok(aIdx >= 0 && bIdx >= 0, 'due cards included');
  assert.ok(aIdx < bIdx, 'long-overdue forgotten card comes first');
  assert.equal(ids[0], 'a');
  assert.equal(queue[0].bonus, false);
});

test('buildQueue: not-due cards fill as bonus review with LOW priority', () => {
  const now = Date.now();
  const vocabList = [makeVocab('x'), makeVocab('y')];
  // Streak 2 (not yet mastered incl. no streakDays) so they stay in the
  // REGULAR queue as bonus fills.
  const states: TrainingState[] = [
    { id: 'x', vocabularyId: 'x', rememberedCount: 2, forgottenCount: 0, streak: 2, lastReviewedAt: now - DAY, lastResult: 'remembered', nextReviewAt: now + 6 * DAY, createdAt: 0, updatedAt: 0 },
    { id: 'y', vocabularyId: 'y', rememberedCount: 2, forgottenCount: 0, streak: 2, lastReviewedAt: now - 30 * DAY, lastResult: 'remembered', nextReviewAt: now + 2 * DAY, createdAt: 0, updatedAt: 0 },
  ];
  const queue = buildQueue(vocabList, states, now, 10, () => null);
  // Both non-due -> both bonus, least-recently-reviewed first.
  assert.equal(queue.length, 2);
  assert.equal(queue.every((c) => c.bonus), true);
});

test('buildQueue regular mode EXCLUDES mastered words; mastered mode has only them', () => {
  const now = Date.now();
  const vocabList = [makeVocab('m1', 'mastered one'), makeVocab('m2', 'fresh')];
  // m1: legacy-mastered (streak 3, no streakDays -> old rows keep mastery).
  const states: TrainingState[] = [
    { id: 'm1', vocabularyId: 'm1', rememberedCount: 5, forgottenCount: 0, streak: 5, lastReviewedAt: now - DAY, lastResult: 'remembered', nextReviewAt: now + 9 * DAY, createdAt: 0, updatedAt: 0 },
  ];
  const regular = buildQueue(vocabList, states, now, 10, () => null, 'regular');
  assert.equal(regular.length, 1);
  assert.equal(regular[0].vocab.id, 'm2');

  const masteredQ = buildQueue(vocabList, states, now, 10, () => null, 'mastered');
  assert.equal(masteredQ.length, 1);
  assert.equal(masteredQ[0].vocab.id, 'm1');

  // Fresh profile: mastered mode has no words at all.
  const emptyMastered = buildQueue(vocabList, [], now, 10, () => null, 'mastered');
  assert.equal(emptyMastered.length, 0);
});

test('buildQueue mastered mode hides words answered correctly today', () => {
  const now = Date.now();
  const vocabList = [makeVocab('m1', 'mastered one'), makeVocab('m2', 'mastered two')];
  const base = { rememberedCount: 5, forgottenCount: 0, streak: 5, nextReviewAt: now + 9 * DAY, createdAt: 0, updatedAt: 0 };
  // m1 was answered correctly earlier today, m2 yesterday.
  const states: TrainingState[] = [
    { id: 'm1', vocabularyId: 'm1', ...base, lastReviewedAt: now - 1000, lastResult: 'remembered' },
    { id: 'm2', vocabularyId: 'm2', ...base, lastReviewedAt: now - DAY, lastResult: 'remembered' },
  ];
  const today = buildQueue(vocabList, states, now, 10, () => null, 'mastered');
  assert.deepEqual(today.map((c) => c.vocab.id), ['m2']);

  // Tomorrow the rested word comes back.
  const tomorrow = buildQueue(vocabList, states, now + DAY, 10, () => null, 'mastered');
  assert.equal(tomorrow.length, 2);

  // Regular Training keeps excluding mastered words either way.
  const regular = buildQueue(vocabList, states, now, 10, () => null, 'regular');
  assert.equal(regular.length, 0);
});

test('markMasteredPracticed: stamps the answer without touching streak/schedule', () => {
  const now = Date.now();
  const mastered: TrainingState = {
    id: 'm1', vocabularyId: 'm1', rememberedCount: 5, forgottenCount: 1, streak: 5,
    streakDays: 4, lastReviewedAt: now - DAY, lastResult: 'forgotten',
    nextReviewAt: now + 9 * DAY, createdAt: 0, updatedAt: 0,
  };
  const stamped = markMasteredPracticed(mastered, now);
  assert.ok(stamped);
  assert.equal(stamped!.lastReviewedAt, now);
  assert.equal(stamped!.lastResult, 'remembered');
  assert.equal(stamped!.updatedAt, now);
  // Mastery survives; schedule and streak are untouched.
  assert.equal(isMasteredState(stamped), true);
  assert.equal(stamped!.nextReviewAt, mastered.nextReviewAt);
  assert.equal(stamped!.streak, mastered.streak);
  assert.equal(stamped!.streakDays, mastered.streakDays);

  // Not mastered → nothing to persist.
  assert.equal(markMasteredPracticed({ ...mastered, streak: 0, streakDays: 0 }, now), null);
  assert.equal(markMasteredPracticed(null, now), null);
});

test('pickExample: prefers the saved source sentence, uses appearances as fallback', () => {
  const vocab = makeVocab('v1', 'haggard');
  assert.equal(pickExample(vocab, [], 0.5), null);

  vocab.sourceSentence = 'The haggard old man smiled.';
  vocab.sourceBooks = [{ bookId: 'b1', bookTitle: 'Test Book', firstEncounteredAt: 0, count: 1 }];
  const ex = pickExample(vocab, [], 0.5);
  assert.equal(ex?.text, 'The haggard old man smiled.');
  assert.equal(ex?.bookTitle, 'Test Book');

  vocab.sourceSentence = undefined;
  const ex2 = pickExample(
    vocab,
    [{ id: 'app1', vocabularyId: 'v1', sentenceText: 'A haggard face appeared.', bookTitle: 'Book B' }],
  );
  assert.equal(ex2?.text, 'A haggard face appeared.');
});

test('computeTrainingStats: counts, accuracy vs mastery separation', () => {
  const now = Date.now();
  const vocabList = [makeVocab('a'), makeVocab('b'), makeVocab('c'), makeVocab('d')];
  const states: TrainingState[] = [
    { id: 'a', vocabularyId: 'a', rememberedCount: 8, forgottenCount: 2, streak: MASTERED_STREAK, lastReviewedAt: now, lastResult: 'remembered', nextReviewAt: now + 9 * DAY, createdAt: 0, updatedAt: 0 },
    { id: 'b', vocabularyId: 'b', rememberedCount: 1, forgottenCount: 1, streak: 0, lastReviewedAt: now, lastResult: 'forgotten', nextReviewAt: now, createdAt: 0, updatedAt: 0 },
    { id: 'c', vocabularyId: 'c', rememberedCount: 0, forgottenCount: 0, streak: 0, nextReviewAt: 0, createdAt: 0, updatedAt: 0 },
  ];
  const logs: any = [];
  for (let i = 0; i < 11; i++) {
    logs.push({ id: `l${i}`, vocabularyId: i < 9 ? 'a' : 'b', result: i < 9 ? 'remembered' : 'forgotten', reviewedAt: now - 2 * DAY });
  }
  const stats = computeTrainingStats(vocabList, states, logs as any, now, 7);
  assert.equal(stats.totalVocabulary, 4);
  assert.equal(stats.trainedVocabulary, 2); // c has only a zero-state
  assert.equal(stats.totalRemembered, 9);
  assert.equal(stats.totalForgotten, 3);
  assert.equal(stats.totalAnswers, 12);
  assert.ok(Math.abs(stats.accuracy! - 9 / 12) < 1e-9);
  assert.equal(stats.masteredVocabulary, 1);
  // b is due, c has only a zero-state, d was never trained -> 3 need review.
  assert.equal(stats.needsReviewVocabulary, 3); // b due + c untrained + d new
  // dailyCounts window covers today; both old days outside a 7-day window
  // ending today fall away — just check the window length here.
  assert.equal(stats.dailyCounts.length, 7);
  assert.equal(stats.dailyMastered.length, 7);
});

test('computeTrainingStats: empty data produces a safe zero state', () => {
  const stats = computeTrainingStats([], [], [], Date.now(), 7);
  assert.equal(stats.accuracy, null);
  assert.equal(stats.totalAnswers, 0);
  assert.equal(stats.dailyCounts.length, 7);
  assert.equal(stats.dailyCounts.every((d) => d.total === 0), true);
});

test('computeRadarAxes: five ratio-based axes in [0,1]', () => {
  const now = Date.now();
  const DAY = 24 * 60 * 60 * 1000;
  const vocabList = [
    makeVocab('r1', 'a'),
    makeVocab('r2', 'b'),
    makeVocab('r3', 'c'),
    makeVocab('r4', 'd'),
  ];
  const states: any = [
    // mastered + not due
    { id: 'r1', vocabularyId: 'r1', rememberedCount: 5, forgottenCount: 0, streak: 5, lastReviewedAt: now, lastResult: 'remembered', nextReviewAt: now + 9 * DAY, createdAt: 0, updatedAt: 0 },
    // trained but forgotten just now (needs review)
    { id: 'r2', vocabularyId: 'r2', rememberedCount: 1, forgottenCount: 1, streak: 0, lastReviewedAt: now, lastResult: 'forgotten', nextReviewAt: now, createdAt: 0, updatedAt: 0 },
  ];
  // 3 active review days within the 7-day window
  const logs: any = [];
  for (let d = 0; d < 3; d++) {
    logs.push({ id: `l${d}`, vocabularyId: 'r1', result: 'remembered', reviewedAt: now - d * DAY });
  }
  const axes = computeRadarAxes(vocabList, states, logs as any, now, 7);
  assert.equal(axes.length, 5);
  assert.deepEqual(axes.map((a) => a.label), ['Mastery', 'Coverage', 'Accuracy', 'Practice', 'Readiness']);
  const [mastery, coverage, accuracy, practice, readiness] = axes.map((a) => a.value);
  assert.equal(mastery, 1 / 4); // 1 of 4 words mastered
  assert.equal(coverage, 2 / 4); // 2 of 4 trained
  assert.ok(Math.abs(accuracy - 6 / 7) < 1e-9); // 5+1 remembered vs 6+1 forgotten? no: 5R+1R=6R, 1F → 6/7
  assert.equal(practice, 3 / 7); // 3 active days of 7
  assert.equal(readiness, 1 / 4); // only r1 is scheduled -> r2/r3/r4 need review
  // all within [0,1]
  assert.ok(axes.every((a) => a.value >= 0 && a.value <= 1));
});

test('computeRadarAxes: empty data gives zero axes without crashing', () => {
  const axes = computeRadarAxes([], [], [], Date.now(), 7);
  assert.equal(axes.length, 5);
  assert.ok(axes.every((a) => a.value === 0));
});

test('computeStatusInsights: minimum samples and Not enough data', () => {
  const now = Date.now();
  const DAY = 24 * 60 * 60 * 1000;

  // Empty history: everything reports notEnough (never a fake 0%).
  const empty = computeStatusInsights([], now, 7);
  for (const key of ['recentAccuracy', 'retention', 'consistency', 'recovery']) {
    assert.equal((empty as any)[key].kind, 'notEnough', key);
  }

  // Too few answers in the 7d window (3 < 5) -> notEnough even with data.
  const few: any = [];
  for (let i = 0; i < 3; i++) {
    few.push({ id: `f${i}`, vocabularyId: 'a', result: 'remembered', reviewedAt: now - i * DAY });
  }
  const barely = computeStatusInsights(few, now, 7);
  assert.equal(barely.recentAccuracy.kind, 'notEnough');
  assert.equal(barely.retention.kind, 'notEnough');
  // But consistency is computable with 3 active days of 7.
  assert.equal(barely.consistency.kind, 'value');
  assert.ok(Math.abs((barely.consistency as any).value - 3 / 7) < 1e-9);

  // 10 all-time answers (7 remembered / 3 forgotten, today) -> retention 70%.
  const ten: any = [];
  for (let i = 0; i < 7; i++) ten.push({ id: `r${i}`, vocabularyId: 'a', result: 'remembered', reviewedAt: now - i * 1000 });
  for (let i = 0; i < 3; i++) ten.push({ id: `g${i}`, vocabularyId: 'b', result: 'forgotten', reviewedAt: now - 2000 - i * 1000 });
  const enough = computeStatusInsights(ten, now, 7);
  assert.equal(enough.recentAccuracy.kind, 'value');
  assert.equal((enough.recentAccuracy as any).value, 7 / 10);
  assert.equal((enough.retention as any).value, 7 / 10);
  assert.equal(enough.consistency.kind, 'value');
  // Recovery notEnough: no forgot survived pairs (b's forgotten are last).
  assert.equal(enough.recovery.kind, 'notEnough');
});

test('computeStatusInsights: recovery = remembered-after-forgot share (min 3 chances)', () => {
  const now = Date.now();
  // v1: F,R,F,R,F,R -> 3 opportunities, all recovered = 100%
  // v2: F,F,F       -> 2 opportunities, 0 recovered
  const logs: any = [
    { id: 'a1', vocabularyId: 'v1', result: 'forgotten', reviewedAt: now - 6000 },
    { id: 'a2', vocabularyId: 'v1', result: 'remembered', reviewedAt: now - 5000 },
    { id: 'a3', vocabularyId: 'v1', result: 'forgotten', reviewedAt: now - 4000 },
    { id: 'a4', vocabularyId: 'v1', result: 'remembered', reviewedAt: now - 3000 },
    { id: 'a5', vocabularyId: 'v1', result: 'forgotten', reviewedAt: now - 2000 },
    { id: 'a6', vocabularyId: 'v1', result: 'remembered', reviewedAt: now - 1000 },
    { id: 'b1', vocabularyId: 'v2', result: 'forgotten', reviewedAt: now - 3000 },
    { id: 'b2', vocabularyId: 'v2', result: 'forgotten', reviewedAt: now - 2000 },
    { id: 'b3', vocabularyId: 'v2', result: 'forgotten', reviewedAt: now - 1000 },
  ];
  const ins = computeStatusInsights(logs, now, 7);
  assert.equal(ins.recovery.kind, 'value');
  assert.equal((ins.recovery as any).value, 3 / 5); // 3 remembered of 5 opportunities

  // Below the 3-chance minimum -> Not enough data instead of 0%.
  const two = computeStatusInsights(logs.slice(0, 5), now, 7);
  assert.equal(two.recovery.kind, 'notEnough');
});

test('test mode: 4 choices, unique meanings, correct meaning always present', () => {
  const vocabList = [
    makeVocab('t1', 'alpha'),
    makeVocab('t2', 'beta'),
    makeVocab('t3', 'gamma'),
    makeVocab('t4', 'delta'),
    makeVocab('t5', 'epsilon'),
  ];
  const choices = buildTestChoices(vocabList[0], vocabList);
  assert.equal(choices.length, 4);
  assert.equal(choices.filter((c) => c.correct).length, 1);
  assert.equal(choices.find((c) => c.correct)!.meaning, '意味 alpha');
  assert.equal(new Set(choices.map((c) => c.meaning)).size, 4);
  // Wrong choices name their vocabulary id (for later analysis).
  assert.ok(choices.filter((c) => !c.correct).every((c) => !!c.vocabularyId));
  assert.equal(choices.find((c) => c.correct)!.vocabularyId, undefined);

  // Same meaning on another word never becomes a distractor.
  const duplicate = { ...makeVocab('t6', 'alpha2'), meaning: '意味 alpha' };
  const withDup = buildTestChoices(vocabList[0], [vocabList[0], duplicate, vocabList[1]]);
  assert.equal(withDup.length, 2);
  assert.equal(withDup.filter((c) => c.meaning === '意味 alpha').length, 1);

  // No other word → no question.
  assert.equal(buildTestChoices(vocabList[0], [vocabList[0]]).length, 0);
  assert.equal(countDistinctMeanings(vocabList), 5);
});

test('test mode: queue shuffles eligible words and respects the size cap', () => {
  const withEmpty = { ...makeVocab('empty', 'blank'), meaning: '' };
  const vocabList = [makeVocab('q1'), makeVocab('q2'), makeVocab('q3', 'three'), withEmpty];
  const all = buildTestQueue(vocabList, 0);
  assert.equal(all.length, 3); // blank meaning is skipped
  const capped = buildTestQueue(vocabList, 2);
  assert.equal(capped.length, 2);
  assert.equal(new Set(capped.map((c) => c.vocab.id)).size, 2);
});

test('grades: start E, 1st correct D, 2nd C, 3rd B, 4th+ A; wrong answers add nothing', () => {
  assert.equal(gradeForCorrectCount(0), 'E');
  assert.equal(gradeForCorrectCount(1), 'D');
  assert.equal(gradeForCorrectCount(2), 'C');
  assert.equal(gradeForCorrectCount(3), 'B');
  assert.equal(gradeForCorrectCount(4), 'A');
  assert.equal(gradeForCorrectCount(5), 'A');
  assert.equal(gradeForCorrectCount(9), 'A');

  const logs: any = [
    { id: '1', vocabularyId: 'w1', result: 'remembered', reviewedAt: 1, mode: 'test' },
    { id: '2', vocabularyId: 'w1', result: 'forgotten', reviewedAt: 2, mode: 'test' },
    { id: '3', vocabularyId: 'w1', result: 'remembered', reviewedAt: 3, mode: 'test' },
    { id: '4', vocabularyId: 'w2', result: 'remembered', reviewedAt: 4, mode: 'test' },
    // Regular-training logs do not count toward test grades.
    { id: '5', vocabularyId: 'w3', result: 'remembered', reviewedAt: 5 },
  ];
  const grades = computeVocabularyGrades(logs);
  assert.equal(grades.get('w1')?.correctCount, 2);
  assert.equal(grades.get('w1')?.grade, 'C');
  assert.equal(grades.get('w2')?.grade, 'D');
  assert.equal(grades.has('w3'), false);
});

test('Status aggregation ignores test logs', () => {
  const now = Date.now();
  const vocabList = [makeVocab('a'), makeVocab('b')];
  const logs: any = [
    { id: 'r1', vocabularyId: 'a', result: 'remembered', reviewedAt: now - 1000, mode: 'regular' },
    { id: 't1', vocabularyId: 'b', result: 'forgotten', reviewedAt: now - 500, mode: 'test', format: 'choice' },
    { id: 't2', vocabularyId: 'b', result: 'forgotten', reviewedAt: now - 400, mode: 'test', format: 'choice' },
  ];
  const stats = computeTrainingStats(vocabList, [], logs, now, 7);
  const today = stats.dailyCounts[stats.dailyCounts.length - 1];
  assert.equal(today.total, 1);
  assert.equal(today.remembered, 1);

  const ins = computeStatusInsights(logs, now, 7);
  // Only 1 training answer: below the 5-answer minimum → notEnough (test logs do not count).
  assert.equal(ins.recentAccuracy.kind, 'notEnough');

  const axes = computeRadarAxes(vocabList, [], logs, now, 7);
  const practice = axes.find((a) => a.label === 'Practice')!.value;
  assert.ok(Math.abs(practice - 1 / 7) < 1e-9);
});

test('sanitizeTrainingLog keeps test metadata', () => {
  const log = sanitizeTrainingLog({
    id: 'tl1',
    vocabularyId: 'a',
    result: 'forgotten',
    reviewedAt: 123,
    mode: 'test',
    format: 'choice',
    pickedVocabularyId: 'b',
  });
  assert.ok(log);
  assert.equal(log!.mode, 'test');
  assert.equal(log!.format, 'choice');
  assert.equal(log!.pickedVocabularyId, 'b');
});

// ---------------------------------------------------------------------------
// DB persistence (fake-indexeddb)

async function seedVocab(list: Vocabulary[]) {
  for (const v of list) await dbService.saveVocabulary(v);
}

test('training answer roundtrip: state + log persist atomically', async () => {
  const vocab = makeVocab('v_db_1', 'quirk');
  await seedVocab([vocab]);

  const now = Date.now();
  const { state, log } = applyAnswerToState('v_db_1', null, 'remembered', now);
  await dbService.applyTrainingAnswer(state, log);

  const loadedState = await dbService.getTrainingState('v_db_1');
  assert.ok(loadedState);
  assert.equal(loadedState!.rememberedCount, 1);
  assert.equal(loadedState!.streak, 1);

  const logs = await dbService.getAllTrainingLogs();
  assert.equal(logs.length, 1);
  assert.equal(logs[0].result, 'remembered');
  assert.equal(logs[0].vocabularyId, 'v_db_1');

  // Second answer updates in place (same row id = vocabularyId).
  const second = applyAnswerToState('v_db_1', loadedState, 'remembered', now + 100);
  await dbService.applyTrainingAnswer(second.state, second.log);
  const states = await dbService.getAllTrainingStates();
  assert.equal(states.length, 1);
  assert.equal(await dbService.getAllTrainingLogs().then((l) => l.length), 2);
});

test('deleteVocabulary cleans up training state and logs', async () => {
  const vocab = makeVocab('v_db_2', 'obsolete');
  await seedVocab([vocab]);
  const now = Date.now();
  const { state, log } = applyAnswerToState('v_db_2', null, 'forgotten', now);
  await dbService.applyTrainingAnswer(state, log);

  await dbService.deleteVocabulary('v_db_2');
  assert.equal(await dbService.getTrainingState('v_db_2'), null);
  const logs = await dbService.getAllTrainingLogs();
  assert.equal(logs.some((l) => l.vocabularyId === 'v_db_2'), false);
});

// ---------------------------------------------------------------------------
// Transfer / backup merge

test('sanitize training rows drop broken records', () => {
  assert.equal(sanitizeTrainingState({ id: 'x', vocabularyId: 'v', rememberedCount: 'no' })!.rememberedCount, 0);
  assert.equal(sanitizeTrainingState({ id: '', vocabularyId: 'v' }), null);
  assert.equal(sanitizeTrainingLog({ id: 'l', vocabularyId: 'v', result: 'maybe', reviewedAt: 1 }), null);
});

test('planTransfer: training rows follow remapped vocab ids and never overwrite local', () => {
  const incoming = {
    vocabulary: [makeVocab('remote_v1', 'shared'), makeVocab('remote_v2', 'new word')],
    appearances: [],
    invalidEntries: 0,
    trainingStates: [
      sanitizeTrainingState({ id: 'remote_v1', vocabularyId: 'remote_v1', rememberedCount: 3, forgottenCount: 0, streak: 3, nextReviewAt: 100, createdAt: 1, updatedAt: 2 })!,
      sanitizeTrainingState({ id: 'remote_v2', vocabularyId: 'remote_v2', rememberedCount: 1, streak: 1, nextReviewAt: 100, createdAt: 1, updatedAt: 2 })!,
    ],
    trainingLogs: [
      sanitizeTrainingLog({ id: 'log1', vocabularyId: 'remote_v1', result: 'remembered', reviewedAt: 10 })!,
      sanitizeTrainingLog({ id: 'log2', vocabularyId: 'ghost_vocab', result: 'remembered', reviewedAt: 11 })!,
    ],
  };

  // Local 'shared' has a different id (term-matched) and its own progress.
  const local = {
    vocabulary: [{ ...makeVocab('local_v1', 'shared'), rememberedCountDummy: undefined } as Vocabulary],
    appearances: [],
    trainingStateIds: ['local_v1'],
    trainingLogIds: ['local_log'],
  };

  const plan = planTransfer(incoming as any, local as any);
  // remote_v1 merges onto local_v1; its state is remapped BUT local state
  // already exists (trainingStateIds) -> skipped, local wins. remote_v2 is
  // a genuinely NEW word (toAdd), so its state rides along.
  assert.equal(plan.trainingStatesToAdd.length, 1);
  assert.equal(plan.trainingStatesToAdd[0].vocabularyId, 'remote_v2');
  assert.equal(plan.trainingStatesDuplicate, 1);
  // The orphaned log (ghost_vocab) is dropped; remote_v1 log follows local id.
  assert.equal(plan.trainingLogsToAdd.length, 1);
  assert.equal(plan.trainingLogsToAdd[0].vocabularyId, 'local_v1');

  // Now a fresh device: local has v2? no — v2 is new (toAdd) so its state adds.
  const planFresh = planTransfer(
    {
      ...incoming,
      trainingStates: [incoming.trainingStates[1]],
      trainingLogs: [],
    } as any,
    { vocabulary: [], appearances: [] } as any,
  );
  assert.equal(planFresh.toAdd.length, 2);
  assert.equal(planFresh.trainingStatesToAdd.length, 1);
  assert.equal(planFresh.trainingStatesToAdd[0].vocabularyId, 'remote_v2');
});

// Runs after the strict-count DB tests above so its extra log row stays harmless.
test('saveTrainingLog writes only the log (no training state)', async () => {
  const log = sanitizeTrainingLog({
    id: 'tl_only',
    vocabularyId: 'no_state_vocab',
    result: 'forgotten',
    reviewedAt: 123,
    mode: 'test',
    format: 'choice',
    pickedVocabularyId: 'b',
  });
  assert.ok(log);
  await dbService.saveTrainingLog(log!);
  assert.equal(await dbService.getTrainingState('no_state_vocab'), null);
  assert.equal((await dbService.getAllTrainingLogs()).some((l) => l.id === 'tl_only'), true);
});
