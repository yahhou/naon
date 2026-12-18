import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  Search,
  Plus,
  Edit3,
  Trash2,
  BookOpen,
  Layers,
  ChevronDown,
} from 'lucide-react';
import { Book, Vocabulary, ReadingSettings } from '../types';
import { VocabularyGrade } from '../services/training';
import { GRADE_STYLES } from '../utils/gradeStyles';
import { getSenses } from '../utils/vocabDisplay';
import { HighlightedText } from './HighlightedText';

/**
 * Builds a case-insensitive regex matching the registered term inside its
 * source sentence. Discontinuous terms ("part...part") match with anything
 * between the parts; everything else matches literally (regex-escaped).
 */
function buildTermRegex(item: Vocabulary): RegExp | null {
  const base = (item.displayExpression || item.term).trim();
  if (!base) return null;
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let pattern: string;
  if (base.includes('...')) {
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

/** Splits a sentence into plain / highlighted runs around regex matches. */
function splitOnMatches(
  sentence: string,
  regex: RegExp,
): Array<{ text: string; hit: boolean }> {
  const re = new RegExp(regex.source, regex.flags.includes('g') ? regex.flags : regex.flags + 'g');
  const parts: Array<{ text: string; hit: boolean }> = [];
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
  // A sentence with zero matches keeps its plain rendering downstream.
  return parts.length > 0 && parts.some((p) => p.hit) ? parts : [{ text: sentence, hit: false }];
}

/** Cards rendered up front; the next page loads as the sentinel approaches. */
const PAGE_SIZE = 30;

interface VocabCardProps {
  item: Vocabulary;
  grade?: VocabularyGrade;
  onEditVocab: (vocab: Vocabulary) => void;
  onDeleteVocab: (vocabId: string) => void;
  /** Delete the whole book and everything learned from it. */
  onDeleteSourceBook: (bookId: string) => void;
}

/**
 * One vocabulary card, wrapped in React.memo: it re-renders only when ITS
 * item (or the stable callbacks) change, so a search keystroke in the parent
 * skips every card. The per-item derived work — senses, the term regex and
 * the context split — is memoized too; previously getSenses() ran twice and
 * buildTermRegex() once per context sentence on every single render.
 */
const VocabCard = React.memo<VocabCardProps>(function VocabCard({
  item,
  grade,
  onEditVocab,
  onDeleteVocab,
  onDeleteSourceBook,
}) {
  const displayTitle = item.displayExpression || item.term;
  const isDisc =
    item.type === 'discontinuous' ||
    (item.displayExpression && item.displayExpression.includes('...')) ||
    item.term.includes('...');
  // Derived once per item instead of on every render.
  const senses = useMemo(() => getSenses(item), [item]);
  const termRegex = useMemo(() => buildTermRegex(item), [item]);
  const contexts = useMemo(() => {
    const list = senses
      .filter((s) => s.sourceSentence)
      .map((s) => ({ id: s.id, sentence: s.sourceSentence as string }));
    if (list.length === 0 && item.sourceSentence) {
      list.push({ id: 'legacy', sentence: item.sourceSentence });
    }
    return list;
  }, [senses, item.sourceSentence]);
  const numbered = senses.length > 1;

  // Registered words start at grade E.
  const effectiveGrade: VocabularyGrade = grade ?? 'E';
  const cardClass = GRADE_STYLES[effectiveGrade].vocabCard;
  const [expanded, setExpanded] = useState(false);

  return (
    <div
      onClick={() => setExpanded((v) => !v)}
      className={`p-4 rounded-xl border transition-all shadow-xs text-white cursor-pointer ${cardClass}`}
    >
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        {/* Left: Term, IPA, Meaning */}
        <div className="space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-lg font-serif font-bold font-mono text-white">
              {displayTitle}
            </h3>

            {/* Test grade: A (4+ correct) .. E (start). */}
            <span
              className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded ${GRADE_STYLES[effectiveGrade].badge}`}
              title={`Test grade ${effectiveGrade}`}
              aria-label={`Test grade ${effectiveGrade}`}
            >
              {effectiveGrade}
            </span>

            <span
              className={`text-[9px] uppercase font-mono px-2 py-0.5 rounded font-medium ${
                isDisc ? 'bg-white/25 text-white' : 'bg-white/15 text-white/85'
              }`}
            >
              {isDisc ? 'Discontinuous' : item.type === 'continuous' ? 'Phrase' : 'Word'}
            </span>
          </div>

          {/* Discontinuous Tokens breakdown (details, shown when expanded) */}
          {expanded && isDisc && item.tokens && item.tokens.length > 0 && (
            <div className="flex items-center gap-1.5 text-xs text-white/80 font-mono pt-0.5">
              <Layers className="w-3 h-3 text-white/75" />
              <span>Parts:</span>
              {item.tokens.map((t, idx) => (
                <React.Fragment key={idx}>
                  <span className="bg-white/20 px-1 rounded text-white">
                    {t.originalWord || t.normalizedWord}
                  </span>
                  {idx < item.tokens!.length - 1 && <span className="text-white/60">···</span>}
                </React.Fragment>
              ))}
            </div>
          )}

          {expanded && item.ipa && (
            <div className="text-xs font-mono text-white/70">
              {item.ipa}
            </div>
          )}

          {expanded && (
          <div className="text-sm font-medium text-white pt-0.5 whitespace-pre-wrap">
            {senses.length > 1 ? (
              <ol className="space-y-1">
                {senses.map((s, i) => (
                  <li key={s.id} className="flex gap-1.5">
                    <span className="font-mono text-[10px] text-white/60 mt-1 shrink-0">{i + 1}</span>
                    <HighlightedText text={s.meaning} />
                  </li>
                ))}
              </ol>
            ) : (
              <HighlightedText text={senses[0]?.meaning || item.meaning} />
            )}
          </div>
          )}

          {expanded && item.explanation && (
            <div className="mt-1 rounded-lg bg-black/30 px-2.5 py-2">
              <p className="whitespace-pre-wrap text-[11px] leading-relaxed text-white">
                {item.explanation}
              </p>
            </div>
          )}

          {expanded && item.encounterPlace && (
            <div className="mt-1 text-[11px] text-white/80">
              <span className="font-semibold">Encountered:</span>{' '}
              <span className="whitespace-pre-wrap">{item.encounterPlace}</span>
            </div>
          )}
        </div>

        {/* Right: Actions & Appearance Stats */}
        <div className="flex sm:flex-col items-end justify-between sm:justify-start gap-2 shrink-0">
          <div className="flex items-center gap-1.5">
            <button
              onClick={(e) => {
                e.stopPropagation();
                onEditVocab(item);
              }}
              className="p-1.5 rounded-lg text-white/75 hover:text-white hover:bg-white/15 transition-colors"
              title="Edit"
            >
              <Edit3 className="w-4 h-4" />
            </button>

            <button
              onClick={(e) => {
                e.stopPropagation();
                if (window.confirm(`Delete "${displayTitle}"?`)) {
                  onDeleteVocab(item.id);
                }
              }}
              className="p-1.5 rounded-lg text-white/75 hover:text-white hover:bg-white/15 transition-colors"
              title="Delete"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>

          <div className="flex items-center gap-1 text-[11px] text-white/75 font-mono">
            <span>
              {item.appearanceCount || 1} {(item.appearanceCount || 1) === 1 ? 'time' : 'times'}
            </span>
            <ChevronDown
              className={`w-4 h-4 transition-transform ${expanded ? 'rotate-180' : ''}`}
              aria-label={expanded ? 'Hide details' : 'Show details'}
            />
          </div>
        </div>
      </div>

      {/* Source Sentence (context) — one line per sense when several */}
      {expanded && contexts.length > 0 && (
        <div className="mt-3 flex items-start gap-2">
          <span className="text-[11px] text-white/70 shrink-0 mt-0.5">In context:</span>
          <div className="space-y-1 min-w-0">
            {contexts.map((c, i) => (
              <p
                key={c.id}
                className="text-xs text-white/85 font-serif italic leading-relaxed"
              >
                {numbered && (
                  <span className="font-mono text-[10px] not-italic text-white/60 mr-1">{i + 1}</span>
                )}
                “
                {termRegex
                  ? (() => {
                      // Registered term highlighted inside the context, in the
                      // same amber/yellow as the term title. splitOnMatches
                      // clones the regex, so one shared instance is safe.
                      const parts = splitOnMatches(c.sentence, termRegex);
                      if (parts.length === 1) return parts[0].text;
                      return parts.map((p, j) =>
                        p.hit ? (
                          <span
                            key={j}
                            className="font-semibold not-italic text-white bg-white/20 rounded px-0.5"
                          >
                            {p.text}
                          </span>
                        ) : (
                          <React.Fragment key={j}>{p.text}</React.Fragment>
                        )
                      );
                    })()
                  : c.sentence}
                ”
              </p>
            ))}
          </div>
        </div>
      )}

      {/* Source Books */}
      {expanded && item.sourceBooks && item.sourceBooks.length > 0 && (
        <div className="mt-3 pt-2 border-t border-white/20 flex items-center justify-between text-xs text-white/75">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[11px]">Encountered in:</span>
            {item.sourceBooks.map((sb) => (
              <span
                key={sb.bookId}
                className="inline-flex items-center gap-0.5 pl-2 pr-1 py-0.5 rounded-md bg-white/20 text-[11px] text-white"
              >
                📖 {sb.bookTitle} (×{sb.count})
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (window.confirm(
                      `Delete "${sb.bookTitle}" and all data learned from it?\n\n`
                      + 'This removes the book, its text, its citations, and the words saved only from this book. This cannot be undone.',
                    )) {
                      onDeleteSourceBook(sb.bookId);
                    }
                  }}
                  className="rounded p-0.5 text-white/70 hover:bg-rose-600/40 hover:text-white"
                  title={`Delete all data for "${sb.bookTitle}"`}
                  aria-label={`Delete all data for ${sb.bookTitle}`}
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
});

interface VocabularyViewProps {
  vocabularyList: Vocabulary[];
  settings: ReadingSettings;
  /** Test grade (A-E) per vocabulary id; words without a grade are omitted. */
  grades?: Map<string, VocabularyGrade>;
  /** Query to drop into the search box (word reminders tap). A new `nonce`
   *  re-applies the same query. */
  searchRequest?: { query: string; nonce: number } | null;
  books?: Book[];
  onEditVocab: (vocab: Vocabulary) => void;
  onDeleteVocab: (vocabId: string) => void;
  onAddNew: () => void;
  onStatusChange?: (vocab: Vocabulary, status: any) => void;
  /** Delete a source book and everything derived from it. */
  onDeleteSourceBook: (bookId: string) => void;
}

export const VocabularyView: React.FC<VocabularyViewProps> = ({
  vocabularyList,
  settings,
  grades,
  searchRequest,
  books = [],
  onEditVocab,
  onDeleteVocab,
  onAddNew,
  onDeleteSourceBook,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryTab, setCategoryTab] = useState<
    'all' | 'words' | 'expressions' | 'discontinuous'
  >('all');
  const [sortBy, setSortBy] = useState<
    'count' | 'recent' | 'alpha' | 'grade-high' | 'grade-low'
  >('recent');
  // Incremental rendering: only the first page is in the DOM until the
  // sentinel at the list end scrolls near, so a 1000-entry database mounts
  // 30 cards instead of 1000.
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  // A reminder tap fills the search box; the category filter is reset so the
  // tapped expression is always among the results.
  useEffect(() => {
    if (!searchRequest) return;
    setCategoryTab('all');
    setSearchQuery(searchRequest.query);
  }, [searchRequest]);

  const filteredList = useMemo(() => {
    return vocabularyList
      .filter((item) => {
        const isDisc =
          item.type === 'discontinuous' ||
          (item.displayExpression && item.displayExpression.includes('...')) ||
          item.term.includes('...');
        const isExpr = isDisc || item.type === 'continuous' || (item.type as any) === 'phrase';
        const isWord = item.type === 'word';

        if (categoryTab === 'words' && !isWord) return false;
        if (categoryTab === 'expressions' && !isExpr) return false;
        if (categoryTab === 'discontinuous' && !isDisc) return false;

        if (searchQuery.trim()) {
          const q = searchQuery.toLowerCase().trim();
          const matchTerm = item.term.toLowerCase().includes(q);
          const matchDisplay = item.displayExpression?.toLowerCase().includes(q);
          const matchMeaning = item.meaning.toLowerCase().includes(q);
          const matchExplanation = item.explanation?.toLowerCase().includes(q);
          const matchEncounter = item.encounterPlace?.toLowerCase().includes(q);
          if (!matchTerm && !matchDisplay && !matchMeaning && !matchExplanation && !matchEncounter) return false;
        }

        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'count') {
          return (b.appearanceCount || 1) - (a.appearanceCount || 1);
        }
        if (sortBy === 'alpha') {
          const termA = a.displayExpression || a.term;
          const termB = b.displayExpression || b.term;
          return termA.localeCompare(termB);
        }
        if (sortBy === 'grade-high' || sortBy === 'grade-low') {
          // Grade order: A (highest) down to E (start grade).
          const order: Record<VocabularyGrade, number> = { A: 4, B: 3, C: 2, D: 1, E: 0 };
          const rankA = order[grades?.get(a.id) ?? 'E'];
          const rankB = order[grades?.get(b.id) ?? 'E'];
          const diff = sortBy === 'grade-high' ? rankB - rankA : rankA - rankB;
          if (diff !== 0) return diff;
          const termA = a.displayExpression || a.term;
          const termB = b.displayExpression || b.term;
          return termA.localeCompare(termB);
        }
        return b.updatedAt - a.updatedAt;
      });
  }, [vocabularyList, searchQuery, categoryTab, sortBy, grades]);

  // Tab badge counts in ONE pass, recomputed only when the list changes —
  // previously these were three separate .filter() calls re-run on every
  // keystroke in the search box.
  const { wordsCount, exprCount, discCount } = useMemo(() => {
    let words = 0;
    let exprs = 0;
    let discs = 0;
    for (const v of vocabularyList) {
      if (v.type === 'word') words += 1;
      if (
        v.type === 'discontinuous' ||
        v.type === 'continuous' ||
        (v.type as any) === 'phrase' ||
        v.term.includes(' ') ||
        v.term.includes('...')
      ) {
        exprs += 1;
      }
      if (
        v.type === 'discontinuous' ||
        (v.displayExpression && v.displayExpression.includes('...')) ||
        v.term.includes('...')
      ) {
        discs += 1;
      }
    }
    return { wordsCount: words, exprCount: exprs, discCount: discs };
  }, [vocabularyList]);

  // A new search / tab / sort starts back at the first page.
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [searchQuery, categoryTab, sortBy]);

  const hasMore = visibleCount < filteredList.length;
  const visibleItems = useMemo(
    () => filteredList.slice(0, visibleCount),
    [filteredList, visibleCount]
  );

  // Load the next page when the sentinel approaches the viewport.
  useEffect(() => {
    if (!hasMore) return;
    const el = sentinelRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisibleCount((c) => c + PAGE_SIZE);
        }
      },
      { rootMargin: '600px 0px' }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, visibleCount]);

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 py-8">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-6 border-b border-stone-200/80 dark:border-stone-800 mb-6">
        <div>
          <div className="text-xs uppercase tracking-widest font-mono text-stone-500 mb-1">
            Universal Vocabulary Database
          </div>
          <h2 className="text-3xl font-serif font-bold tracking-tight text-stone-900 dark:text-stone-100">
            My Vocabulary &amp; Expressions
          </h2>
          <p className="text-xs text-stone-500 mt-1">
            Words, continuous phrases, and discontinuous expressions recognized across all books.
          </p>
        </div>

        <button
            onClick={onAddNew}
            className="flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg bg-stone-800 hover:bg-stone-700 dark:bg-stone-200 dark:text-stone-900 dark:hover:bg-white text-white transition-colors shadow-xs self-start sm:self-auto"
          >
            <Plus className="w-4 h-4" />
            Add Expression / Word
        </button>
      </div>

      {/* Category Tabs */}
      <div className="flex items-center gap-1 mb-6 p-1 bg-stone-100 dark:bg-stone-800/80 rounded-xl overflow-x-auto">
        <button
          onClick={() => setCategoryTab('all')}
          className={`px-3 py-1.5 text-xs font-medium rounded-lg whitespace-nowrap transition-colors ${
            categoryTab === 'all'
              ? 'bg-white dark:bg-stone-700 text-stone-900 dark:text-white shadow-xs'
              : 'text-stone-600 dark:text-stone-400 hover:text-stone-900'
          }`}
        >
          All ({vocabularyList.length})
        </button>

        <button
          onClick={() => setCategoryTab('words')}
          className={`px-3 py-1.5 text-xs font-medium rounded-lg whitespace-nowrap transition-colors ${
            categoryTab === 'words'
              ? 'bg-white dark:bg-stone-700 text-stone-900 dark:text-white shadow-xs'
              : 'text-stone-600 dark:text-stone-400 hover:text-stone-900'
          }`}
        >
          Words ({wordsCount})
        </button>

        <button
          onClick={() => setCategoryTab('expressions')}
          className={`px-3 py-1.5 text-xs font-medium rounded-lg whitespace-nowrap transition-colors ${
            categoryTab === 'expressions'
              ? 'bg-white dark:bg-stone-700 text-stone-900 dark:text-white shadow-xs'
              : 'text-stone-600 dark:text-stone-400 hover:text-stone-900'
          }`}
        >
          Expressions ({exprCount})
        </button>

        <button
          onClick={() => setCategoryTab('discontinuous')}
          className={`flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg whitespace-nowrap transition-colors ${
            categoryTab === 'discontinuous'
              ? 'bg-stone-800 text-white dark:bg-stone-200 dark:text-stone-900 shadow-xs font-semibold'
              : 'text-stone-700 dark:text-stone-300 hover:bg-stone-200/50'
          }`}
        >
          <Layers className="w-3.5 h-3.5" />
          <span>Discontinuous ({discCount})</span>
        </button>

      </div>

      {/* Search & Sort Filters */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-3 mb-6">
        <div className="relative md:col-span-8">
          <Search className="w-4 h-4 absolute left-3 top-2.5 text-stone-400 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search words, expressions, meanings, or explanations..."
            className="w-full pl-9 pr-3 py-2 text-xs rounded-xl border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 text-stone-900 dark:text-stone-100 focus:ring-2 focus:ring-stone-400 outline-hidden"
          />
        </div>

        {/* Sort */}
        <div className="md:col-span-4">
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as any)}
            className="w-full px-3 py-2 text-xs rounded-xl border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-900 text-stone-900 dark:text-stone-100 focus:ring-2 focus:ring-stone-400 outline-hidden"
          >
            <option value="recent">Recently updated</option>
            <option value="count">Most frequent</option>
            <option value="alpha">Alphabetical (A-Z)</option>
            <option value="grade-high">Rank: high to low (A → E)</option>
            <option value="grade-low">Rank: low to high (E → A)</option>
          </select>
        </div>
      </div>

      {/* Vocabulary List */}
      {filteredList.length === 0 ? (
        <div className="text-center py-16 border border-stone-200 dark:border-stone-800 rounded-2xl p-8 bg-stone-50/50 dark:bg-stone-900/50">
          <BookOpen className="w-10 h-10 mx-auto text-stone-400 mb-2 opacity-50" />
          <p className="text-sm font-medium text-stone-600 dark:text-stone-400 mb-1">
            No matching vocabulary found
          </p>
          <p className="text-xs text-stone-400">
            Right-click words during reading to stage and save expressions.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {visibleItems.map((item) => (
            <VocabCard
              key={item.id}
              item={item}
              grade={grades?.get(item.id)}
              onEditVocab={onEditVocab}
              onDeleteVocab={onDeleteVocab}
              onDeleteSourceBook={onDeleteSourceBook}
            />
          ))}

          {/* Sentinel: the next page mounts when this nears the viewport. */}
          {hasMore && (
            <div
              ref={sentinelRef}
              aria-hidden="true"
              className="h-px w-full"
              data-vocab-sentinel="true"
            />
          )}
        </div>
      )}
    </div>
  );
};
