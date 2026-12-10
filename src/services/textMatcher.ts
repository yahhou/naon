import { Vocabulary } from '../types';
import {
  lemmatizeWord,
  areWordsInflectionallyRelated,
  getAllWordForms,
} from './lemmatizer';

export interface TokenSpan {
  id: string;
  text: string;
  isRegistered: boolean;
  vocabulary?: Vocabulary;
  isWord: boolean;
  cleanWord?: string;
  startIndex: number;
  endIndex: number;
  groupId?: string;           // Identifies all words belonging to the same expression instance
  isDiscontinuous?: boolean;  // True if this token is part of a discontinuous expression
  partIndex?: number;         // 0, 1, ...
  totalParts?: number;        // Total number of separated parts
  isFirstPart?: boolean;
  isLastPart?: boolean;
  matchedForm?: string;       // Text as it appeared in the sentence
  isInflectedMatch?: boolean; // True if sentence form differs from canonical lemma/form
}

interface RawWord {
  text: string;
  clean: string;
  lemma: string;
  start: number;
  end: number;
  wordIndex: number;
}

interface DiscontinuousPart {
  normalizedWords: string[]; // e.g. ["keep"] or ["for", "granted"]
}

/**
 * Extracts normalized parts from a discontinuous expression.
 * E.g., "keep ... going" -> [["keep"], ["going"]]
 * E.g., "take ... for granted" -> [["take"], ["for", "granted"]]
 */
function parseDiscontinuousParts(vocab: Vocabulary): DiscontinuousPart[] {
  let rawParts: string[] = [];

  if (vocab.tokens && vocab.tokens.length > 0) {
    rawParts = vocab.tokens.map((t) => t.normalizedWord);
  } else if (vocab.displayExpression && vocab.displayExpression.includes('...')) {
    rawParts = vocab.displayExpression.split(/\s*\.{2,}\s*/);
  } else if (vocab.term.includes('...')) {
    rawParts = vocab.term.split(/\s*\.{2,}\s*/);
  } else {
    rawParts = vocab.normalizedTerm.split(/\s+/);
  }

  return rawParts
    .map((p) => p.trim())
    .filter(Boolean)
    .map((partStr) => {
      const words = partStr.toLowerCase().split(/\s+/).filter(Boolean);
      return {
        normalizedWords: words,
      };
    });
}

/**
 * Parses a sentence string into token spans, identifying both continuous
 * and discontinuous registered expressions (including all inflections: past, -ing, 3rd singular),
 * as well as individual words.
 */
export function matchSentenceTokens(
  sentenceText: string,
  vocabularyList: Vocabulary[]
): TokenSpan[] {
  if (!sentenceText) return [];

  // Extract all words with positions
  const wordRegex = /[a-zA-Z0-9'’-]+/g;
  const rawWords: RawWord[] = [];
  let wMatch: RegExpExecArray | null;
  let wIdx = 0;

  while ((wMatch = wordRegex.exec(sentenceText)) !== null) {
    const text = wMatch[0];
    const clean = text.toLowerCase().replace(/^['’]+|['’]+$/g, '');
    const lemma = lemmatizeWord(clean);
    rawWords.push({
      text,
      clean,
      lemma,
      start: wMatch.index,
      end: wMatch.index + text.length,
      wordIndex: wIdx++,
    });
  }

  // Intermediate spans that have been matched
  interface MatchedSpan {
    start: number;
    end: number;
    vocab?: Vocabulary;
    isPhrase?: boolean;
    groupId?: string;
    isDiscontinuous?: boolean;
    partIndex?: number;
    totalParts?: number;
    isFirstPart?: boolean;
    isLastPart?: boolean;
    matchedForm?: string;
    isInflectedMatch?: boolean;
  }

  const matchedSpans: MatchedSpan[] = [];
  let groupCounter = 0;

  // 1. Process DISCONTINUOUS expressions first (with full inflection recognition!)
  const discontinuousVocabs = vocabularyList.filter(
    (v) =>
      v.type === 'discontinuous' ||
      (v.displayExpression && v.displayExpression.includes('...')) ||
      v.term.includes('...')
  );

  for (const vocab of discontinuousVocabs) {
    const parts = parseDiscontinuousParts(vocab);
    if (parts.length < 2) continue;

    const maxGap = vocab.maxGap ?? 6; // Allow up to 6 intervening words by default

    // Scan rawWords to find matches for sequence of parts
    for (let i = 0; i < rawWords.length; i++) {
      if (!partMatchesWords(parts[0], rawWords, i)) continue;

      const part0WordCount = parts[0].normalizedWords.length;
      const part0EndWordIdx = i + part0WordCount - 1;

      const matchedPartWordIndices: Array<{ startIdx: number; wordCount: number }> = [
        { startIdx: i, wordCount: part0WordCount },
      ];

      let lastEndIdx = part0EndWordIdx;
      let matchedAllParts = true;

      for (let pIdx = 1; pIdx < parts.length; pIdx++) {
        const targetPart = parts[pIdx];
        let foundNextPart = false;

        const searchLimit = Math.min(
          rawWords.length,
          lastEndIdx + 1 + maxGap + targetPart.normalizedWords.length
        );

        for (let j = lastEndIdx + 1; j < searchLimit; j++) {
          if (partMatchesWords(targetPart, rawWords, j)) {
            matchedPartWordIndices.push({
              startIdx: j,
              wordCount: targetPart.normalizedWords.length,
            });
            lastEndIdx = j + targetPart.normalizedWords.length - 1;
            foundNextPart = true;
            break;
          }
        }

        if (!foundNextPart) {
          matchedAllParts = false;
          break;
        }
      }

      if (matchedAllParts && matchedPartWordIndices.length === parts.length) {
        // Verify no overlap with existing matched spans
        let hasConflict = false;
        for (const item of matchedPartWordIndices) {
          const s = rawWords[item.startIdx].start;
          const e = rawWords[item.startIdx + item.wordCount - 1].end;
          if (matchedSpans.some((ms) => Math.max(ms.start, s) < Math.min(ms.end, e))) {
            hasConflict = true;
            break;
          }
        }

        if (!hasConflict) {
          const groupId = `${vocab.id}_disc_${groupCounter++}`;
          const matchedWordsList = matchedPartWordIndices.map((item) => {
            const startWord = rawWords[item.startIdx];
            const endWord = rawWords[item.startIdx + item.wordCount - 1];
            return sentenceText.slice(startWord.start, endWord.end);
          });
          const matchedFormStr = matchedWordsList.join(' ... ');
          const isInflected =
            matchedFormStr.toLowerCase() !==
            (vocab.displayExpression || vocab.term).toLowerCase();

          matchedPartWordIndices.forEach((item, pIdx) => {
            const startWord = rawWords[item.startIdx];
            const endWord = rawWords[item.startIdx + item.wordCount - 1];
            matchedSpans.push({
              start: startWord.start,
              end: endWord.end,
              vocab,
              groupId,
              isDiscontinuous: true,
              partIndex: pIdx,
              totalParts: parts.length,
              isFirstPart: pIdx === 0,
              isLastPart: pIdx === parts.length - 1,
              matchedForm: matchedFormStr,
              isInflectedMatch: isInflected,
            });
          });
        }
      }
    }
  }

  // 2. Process CONTINUOUS phrases (with full inflection recognition!)
  const continuousVocabs = vocabularyList.filter(
    (v) =>
      v.type === 'continuous' ||
      (v.type as string) === 'phrase' ||
      (v.normalizedTerm.includes(' ') && !v.normalizedTerm.includes('...'))
  );

  // Sort continuous vocabularies by length (longest match first)
  const sortedContinuousVocabs = [...continuousVocabs].sort(
    (a, b) => b.normalizedTerm.length - a.normalizedTerm.length
  );

  for (const vocab of sortedContinuousVocabs) {
    const targetWords = vocab.normalizedTerm.split(/\s+/).filter(Boolean);
    if (targetWords.length < 2) continue;

    // Scan rawWords for matching sequence of words with inflection tolerance
    for (let i = 0; i <= rawWords.length - targetWords.length; i++) {
      let sequenceMatches = true;

      for (let k = 0; k < targetWords.length; k++) {
        const sentenceWord = rawWords[i + k];
        const targetWord = targetWords[k];

        // Check exact match, lemma match, or inflectional relation
        if (
          sentenceWord.clean !== targetWord &&
          sentenceWord.lemma !== targetWord &&
          !areWordsInflectionallyRelated(sentenceWord.clean, targetWord)
        ) {
          sequenceMatches = false;
          break;
        }
      }

      if (sequenceMatches) {
        const start = rawWords[i].start;
        const end = rawWords[i + targetWords.length - 1].end;

        const overlaps = matchedSpans.some(
          (s) => Math.max(s.start, start) < Math.min(s.end, end)
        );

        if (!overlaps) {
          const matchedText = sentenceText.slice(start, end);
          const isInflected = matchedText.toLowerCase() !== vocab.normalizedTerm;

          matchedSpans.push({
            start,
            end,
            vocab,
            isPhrase: true,
            groupId: `${vocab.id}_cont_${groupCounter++}`,
            isDiscontinuous: false,
            matchedForm: matchedText,
            isInflectedMatch: isInflected,
          });
        }
      }
    }
  }

  // 3. Process SINGLE WORDS (with full inflection recognition: past, -ing, -s, -ed, base)
  const singleWordVocabs = vocabularyList.filter(
    (v) =>
      v.type === 'word' ||
      (!v.normalizedTerm.includes(' ') && !v.normalizedTerm.includes('...'))
  );

  // Build a lookup map of all forms and lemmas pointing to their vocabulary
  const wordLookup = new Map<string, Vocabulary>();

  for (const vocab of singleWordVocabs) {
    const cleanTerm = vocab.normalizedTerm.toLowerCase();
    wordLookup.set(cleanTerm, vocab);

    // Add lemma
    const lemma = lemmatizeWord(cleanTerm);
    if (!wordLookup.has(lemma)) wordLookup.set(lemma, vocab);

    // Add all derived forms (e.g. walk -> walks, walked, walking; take -> took, taken, etc.)
    const allForms = getAllWordForms(cleanTerm);
    for (const f of allForms) {
      if (!wordLookup.has(f)) {
        wordLookup.set(f, vocab);
      }
    }

    // Add user-defined inflections if present
    if (vocab.inflections) {
      for (const inf of vocab.inflections) {
        const cInf = inf.trim().toLowerCase();
        if (cInf && !wordLookup.has(cInf)) {
          wordLookup.set(cInf, vocab);
        }
      }
    }
  }

  for (const rw of rawWords) {
    const overlaps = matchedSpans.some((s) => s.start <= rw.start && rw.end <= s.end);
    if (!overlaps) {
      // Check direct form, then lemma, then inflectional match
      const matched =
        wordLookup.get(rw.clean) ||
        wordLookup.get(rw.lemma);

      if (matched) {
        const isInflected = rw.clean !== matched.normalizedTerm.toLowerCase();
        matchedSpans.push({
          start: rw.start,
          end: rw.end,
          vocab: matched,
          groupId: `${matched.id}_w_${groupCounter++}`,
          isDiscontinuous: false,
          matchedForm: rw.text,
          isInflectedMatch: isInflected,
        });
      }
    }
  }

  // Sort all matched spans by start position
  matchedSpans.sort((a, b) => a.start - b.start);

  // 4. Assemble final token list with text gaps
  const result: TokenSpan[] = [];
  let currentIndex = 0;

  for (const span of matchedSpans) {
    if (span.start > currentIndex) {
      const gapText = sentenceText.slice(currentIndex, span.start);
      appendRawTokens(result, gapText, currentIndex);
    }

    const spanText = sentenceText.slice(span.start, span.end);
    result.push({
      id: `token_${span.start}_${span.end}`,
      text: spanText,
      isRegistered: true,
      vocabulary: span.vocab,
      isWord: true,
      cleanWord: spanText.toLowerCase().replace(/^[^a-z0-9]+|[^a-z0-9]+$/gi, ''),
      startIndex: span.start,
      endIndex: span.end,
      groupId: span.groupId,
      isDiscontinuous: span.isDiscontinuous,
      partIndex: span.partIndex,
      totalParts: span.totalParts,
      isFirstPart: span.isFirstPart,
      isLastPart: span.isLastPart,
      matchedForm: span.matchedForm,
      isInflectedMatch: span.isInflectedMatch,
    });

    currentIndex = span.end;
  }

  if (currentIndex < sentenceText.length) {
    const trailingText = sentenceText.slice(currentIndex);
    appendRawTokens(result, trailingText, currentIndex);
  }

  return result;
}

/**
 * Checks if a target discontinuous part matches words starting at startWordIdx in rawWords.
 * Handles verb inflection relations (e.g. "keep" matches "kept", "keeping", "keeps").
 */
function partMatchesWords(
  part: DiscontinuousPart,
  rawWords: RawWord[],
  startWordIdx: number
): boolean {
  if (startWordIdx + part.normalizedWords.length > rawWords.length) return false;

  for (let k = 0; k < part.normalizedWords.length; k++) {
    const targetWord = part.normalizedWords[k];
    const sentenceWord = rawWords[startWordIdx + k];

    const matchDirect = sentenceWord.clean === targetWord;
    const matchLemma = sentenceWord.lemma === targetWord;
    const matchInflection = areWordsInflectionallyRelated(sentenceWord.clean, targetWord);

    if (!matchDirect && !matchLemma && !matchInflection) {
      return false;
    }
  }

  return true;
}

function appendRawTokens(
  result: TokenSpan[],
  textChunk: string,
  baseOffset: number
) {
  const regex = /([a-zA-Z0-9'’-]+|[^a-zA-Z0-9'’-]+)/g;
  let m: RegExpExecArray | null;

  while ((m = regex.exec(textChunk)) !== null) {
    const token = m[0];
    const isWord = /^[a-zA-Z0-9'’-]+$/.test(token);
    const start = baseOffset + m.index;
    const end = start + token.length;

    result.push({
      id: `token_${start}_${end}`,
      text: token,
      isRegistered: false,
      isWord,
      cleanWord: isWord ? token.toLowerCase().replace(/^['’]+|['’]+$/g, '') : undefined,
      startIndex: start,
      endIndex: end,
    });
  }
}
