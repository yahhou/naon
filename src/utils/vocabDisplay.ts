import { Vocabulary, VocabularySense } from '../types';

/** First known source book title, if any. */
export function getSourceBookTitle(vocab: Vocabulary): string | undefined {
  return vocab.sourceBooks?.[0]?.bookTitle || undefined;
}

/**
 * All meanings of a term. Legacy records (a single `meaning` field) are
 * migrated on the fly to at least one sense, so callers never need a special
 * code path for pre-senses data. The migration is view-level: it becomes
 * persistent when the record is next saved.
 */
export function getSenses(vocab: Vocabulary): VocabularySense[] {
  if (vocab.senses && vocab.senses.length > 0) {
    // Guard against empty/meaning-less senses written by earlier versions.
    const valid = vocab.senses.filter((s) => s && typeof s.meaning === 'string');
    if (valid.length > 0) return valid;
  }
  const meaning = (vocab.meaning || '').trim();
  if (!meaning) return [];
  return [
    {
      id: `${vocab.id}_s1`,
      meaning,
      sourceSentence: vocab.sourceSentence,
      sourceSentenceIndex: vocab.sourceSentenceIndex,
      sourceBookId: vocab.sourceBooks?.[0]?.bookId,
      sourceBookTitle: vocab.sourceBooks?.[0]?.bookTitle,
      createdAt: vocab.createdAt,
    },
  ];
}

/** Primary (first-listed) meaning of a term. */
export function getPrimaryMeaning(vocab: Vocabulary): string {
  const senses = getSenses(vocab);
  return senses[0]?.meaning ?? vocab.meaning ?? '';
}
