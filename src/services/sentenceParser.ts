import { Sentence } from '../types';

// Common English honorifics and abbreviations that don't end a sentence
const ABBREVIATIONS = [
  'mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st',
  'vs', 'etc', 'eg', 'ie', 'al', 'vol', 'dept', 'jan',
  'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept',
  'oct', 'nov', 'dec', 'approx', 'app', 'fig', 'inc', 'ltd',
  'co', 'corp', 'no', 'nos', 'ft', 'yd', 'mm', 'cm', 'in',
  'gen', 'col', 'capt', 'lt', 'sgt', 'rev', 'sen', 'rep',
];

/**
 * Splits plain text into sentences.
 * Protects abbreviations, decimals, initials, and quotation boundaries.
 */
export function splitIntoSentences(rawText: string, bookId: string = ''): Sentence[] {
  if (!rawText || !rawText.trim()) return [];

  // 1. Normalize line endings
  const text = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');

  // 2. Split into paragraphs
  const rawParagraphs = text.split(/\n{2,}/);
  const sentences: Sentence[] = [];
  let globalIndex = 0;

  rawParagraphs.forEach((paragraph, paragraphIndex) => {
    const cleanedParagraph = paragraph
      .replace(/\n+/g, ' ')
      .trim();

    if (!cleanedParagraph) return;

    // Tokenize paragraph into sentences using abbreviation-safe regex
    const paraSentences = parseParagraphSentences(cleanedParagraph);

    paraSentences.forEach((s) => {
      const trimmed = s.trim();
      if (trimmed.length > 0) {
        sentences.push({
          id: `${bookId}_s_${globalIndex}`,
          bookId,
          index: globalIndex,
          text: trimmed,
          paragraphIndex,
        });
        globalIndex++;
      }
    });
  });

  return sentences;
}

function parseParagraphSentences(paragraph: string): string[] {
  // Replace periods in known abbreviations with temporary placeholders
  const placeholder = '__DOT__';
  let protectedText = paragraph;

  // Protect initials like "J. K. Rowling" or "H. G. Wells"
  protectedText = protectedText.replace(/\b([A-Z])\.\s/g, (_match, letter) => `${letter}${placeholder} `);

  // Protect numbers like "3.14" or "$12.50"
  protectedText = protectedText.replace(/(\d)\.(\d)/g, `$1${placeholder}$2`);

  // Protect ellipsis "..."
  protectedText = protectedText.replace(/\.{3}/g, `___ELLIPSIS___`);

  // Protect known abbreviations
  for (const abbr of ABBREVIATIONS) {
    const regex = new RegExp(`\\b(${abbr})\\.\\s`, 'gi');
    protectedText = protectedText.replace(regex, `$1${placeholder} `);
  }

  // Also protect "e.g." and "i.e."
  protectedText = protectedText.replace(/\be\.g\./gi, `e${placeholder}g${placeholder}`);
  protectedText = protectedText.replace(/\bi\.e\./gi, `i${placeholder}e${placeholder}`);
  protectedText = protectedText.replace(/\bU\.S\./gi, `U${placeholder}S${placeholder}`);
  protectedText = protectedText.replace(/\bU\.K\./gi, `U${placeholder}K${placeholder}`);

  // Now split on sentence terminators: [.!?] followed by whitespace and quote/capital letter or end of string
  // Also account for closing quotation marks e.g. "Hello." or 'Wait!'
  const rawSplit = protectedText.split(/(?<=[.!?]["'”’]?)\s+(?=[A-Z0-9"'“‘]|$)/);

  return rawSplit.map((piece) => {
    // Restore placeholders
    return piece
      .replace(new RegExp(placeholder, 'g'), '.')
      .replace(/___ELLIPSIS___/g, '...')
      .trim();
  }).filter(Boolean);
}
