import { VocabularyGrade } from '../services/training';

/**
 * Visual style per test grade. Higher grades look stronger:
 *   A = gold with a soft glow, B = red, C = blue, D = green, E = violet.
 * Classes are static strings so Tailwind picks them up from this file.
 */
export interface GradeStyle {
  /** Small badge pill (vocabulary cards, filter buttons). */
  badge: string;
  /** Status card wrapper (border + tinted background). */
  card: string;
  /** Large grade letter on the Status card. */
  letter: string;
  /** Term heading text in the Vocabulary list. */
  term: string;
  /** Whole vocabulary card surface (background matches the grade). */
  vocabCard: string;
}

/** Card surface for words that have no test grade yet (black card). */
export const UNGRADED_VOCAB_CARD = 'vocab-card-none';

export const GRADE_STYLES: Record<VocabularyGrade, GradeStyle> = {
  A: {
    badge: 'grade-badge-a text-stone-900 border border-yellow-200',
    card: 'grade-card-a border-yellow-400/80',
    letter: 'text-amber-500 dark:text-yellow-300 grade-letter-glow',
    term: 'text-amber-500 dark:text-yellow-300 grade-letter-glow',
    vocabCard: 'vocab-card-a',
  },
  B: {
    badge: 'bg-red-500 text-white border border-red-600 shadow-sm',
    card: 'border-red-400/70 bg-red-500/10',
    letter: 'text-red-600 dark:text-red-400',
    term: 'text-red-600 dark:text-red-400',
    vocabCard: 'vocab-card-b',
  },
  C: {
    badge: 'bg-sky-500/20 text-sky-700 dark:text-sky-300 border border-sky-400/70',
    card: 'border-sky-400/60 bg-sky-500/10',
    letter: 'text-sky-600 dark:text-sky-400',
    term: 'text-sky-600 dark:text-sky-400',
    vocabCard: 'vocab-card-c',
  },
  D: {
    badge: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-400/60',
    card: 'border-emerald-400/60 bg-emerald-500/10',
    letter: 'text-emerald-600 dark:text-emerald-400',
    term: 'text-emerald-600 dark:text-emerald-400',
    vocabCard: 'vocab-card-d',
  },
  E: {
    badge: 'bg-violet-500 text-white border border-violet-400',
    card: 'border-violet-400/60 bg-violet-500/10',
    letter: 'text-violet-600 dark:text-violet-400',
    term: 'text-violet-600 dark:text-violet-400',
    vocabCard: 'vocab-card-e',
  },
};
