import React, { useMemo } from 'react';

/**
 * Highlights the registered term inside an example sentence with the app's
 * saved-word colour (yellow, matching the vocabulary cards / reader). The
 * matching rules mirror VocabularyView's card rendering: discontinuous
 * expressions ("bring ... up") match anything between the parts; everything
 * else matches literally (regex-escaped), case-insensitive.
 */

interface HighlightMatch {
  text: string;
  hit: boolean;
}

function buildTermRegex(displayTitle: string, isDiscontinuous: boolean): RegExp | null {
  const base = displayTitle.trim();
  if (!base) return null;
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let pattern: string;
  if (isDiscontinuous) {
    const parts = base
      .split(/\.{3,}/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length === 0) return null;
    pattern = parts.map(esc).join('.*?');
  } else {
    pattern = esc(base);
  }
  try {
    return new RegExp(pattern, 'gi');
  } catch {
    return null;
  }
}

function splitOnMatches(
  sentence: string,
  regex: RegExp,
): Array<HighlightMatch> {
  const re = new RegExp(regex.source, regex.flags.includes('g') ? regex.flags : regex.flags + 'g');
  const parts: Array<HighlightMatch> = [];
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sentence)) !== null) {
    if (m[0].length === 0) {
      re.lastIndex += 1;
      continue;
    }
    if (m.index > last) parts.push({ text: sentence.slice(last, m.index), hit: false });
    parts.push({ text: m[0], hit: true });
    last = m.index + m[0].length;
    if (parts.length > 30) break; // pathological input guard
  }
  if (last < sentence.length) parts.push({ text: sentence.slice(last), hit: false });
  return parts.length > 0 && parts.some((p) => p.hit) ? parts : [{ text: sentence, hit: false }];
}

interface HighlightedSentenceProps {
  sentence: string;
  /** The card's canonical term (displayExpression or term). */
  term: string;
  /** Same test VocabularyView uses to decide discontinuous matching. */
  isDiscontinuous: boolean;
  className?: string;
}

export const HighlightedSentence: React.FC<HighlightedSentenceProps> = ({
  sentence,
  term,
  isDiscontinuous,
  className = '',
}) => {
  const parts = useMemo(() => {
    const regex = buildTermRegex(term, isDiscontinuous);
    return regex ? splitOnMatches(sentence, regex) : [{ text: sentence, hit: false }];
  }, [sentence, term, isDiscontinuous]);

  return (
    <p className={className}>
      {parts.map((part, i) =>
        part.hit ? (
          // Text colour only (same amber/yellow as saved words elsewhere in
          // the app) — no background fill, per design.
          <mark
            key={i}
            className="bg-transparent text-amber-600 dark:text-yellow-400 font-semibold"
          >
            {part.text}
          </mark>
        ) : (
          <React.Fragment key={i}>{part.text}</React.Fragment>
        ),
      )}
    </p>
  );
};
