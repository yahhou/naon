import React from 'react';
import { Edit3, Trash2, BookOpen, Clock, Layers } from 'lucide-react';
import { Vocabulary, ReadingSettings } from '../types';
import { VocabularyGrade } from '../services/training';
import { GRADE_STYLES } from '../utils/gradeStyles';
import { getSenses } from '../utils/vocabDisplay';
import { HighlightedText } from './HighlightedText';

interface VocabularyPopupProps {
  vocabulary: Vocabulary;
  matchedForm?: string;
  isInflected?: boolean;
  settings: ReadingSettings;
  /** Test grade of the word (A-E); ungraded words use the start grade E. */
  grade?: VocabularyGrade;
  onEdit: (vocab: Vocabulary) => void;
  onDelete: (vocabId: string) => void;
}

export const VocabularyPopup: React.FC<VocabularyPopupProps> = ({
  vocabulary,
  grade,
  onEdit,
  onDelete,
}) => {
  const effectiveGrade: VocabularyGrade = grade ?? 'E';
  const displayTitle = vocabulary.displayExpression || vocabulary.term;
  const isDisc =
    vocabulary.type === 'discontinuous' ||
    (vocabulary.displayExpression && vocabulary.displayExpression.includes('...')) ||
    vocabulary.term.includes('...');
  const senses = getSenses(vocabulary);

  return (
    <div
      className={`relative w-72 p-4 rounded-2xl shadow-xl text-left z-50 transition-all border-none outline-none select-text text-white ${GRADE_STYLES[effectiveGrade].vocabCard}`}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Edit / Delete pinned to the top-right corner so the meaning starts
          right at the top of the popup. */}
      <div className="absolute top-2 right-2 flex items-center gap-0.5">
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            onClick={(e) => {
              e.stopPropagation();
              onEdit(vocabulary);
            }}
            className="flex items-center justify-center rounded-md p-1.5 text-white/80 hover:text-white hover:bg-white/15 transition-colors"
            title="Edit"
            aria-label="Edit"
          >
            <Edit3 className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={(e) => {
              e.stopPropagation();
              if (window.confirm(`Delete "${displayTitle}" from vocabulary?`)) {
                onDelete(vocabulary.id);
              }
            }}
            className="flex items-center justify-center rounded-md p-1.5 text-white/80 hover:text-white hover:bg-rose-600/40 transition-colors"
            title="Delete"
            aria-label="Delete"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {vocabulary.ipa && (
        <div className="text-xs text-white/75 font-mono mb-1 pr-12">
          {vocabulary.ipa}
        </div>
      )}

      {/* Meanings (senses). Same spelling can carry several meanings; each is
          kept with its own source sentence on the Vocabulary page. */}
      <div className="mb-2 space-y-1 whitespace-pre-wrap pr-12">
        {senses.length > 1
          ? senses.map((sense, i) => (
              <p key={sense.id} className="text-sm font-medium leading-snug flex gap-1.5 text-white">
                <span className="font-mono text-[10px] text-white/60 mt-1 shrink-0">{i + 1}</span>
                <HighlightedText text={sense.meaning} />
              </p>
            ))
          : (
            <p className="text-sm font-medium leading-snug text-white">
              <HighlightedText text={senses[0]?.meaning || vocabulary.meaning || '(No definition)'} />
            </p>
          )}
      </div>

      {/* Discontinuous Tokens Detail */}
      {isDisc && vocabulary.tokens && vocabulary.tokens.length > 0 && (
        <div className="mb-2 px-2 py-1 rounded-lg bg-white/15 text-[10px] text-white/80 flex items-center gap-1.5 font-mono">
          <Layers className="w-3 h-3 text-white/70 shrink-0" />
          <span>Parts:</span>
          <div className="flex items-center gap-1">
            {vocabulary.tokens.map((t, i) => (
              <React.Fragment key={i}>
                <span className="font-semibold text-white">
                  {t.originalWord || t.normalizedWord}
                </span>
                {i < vocabulary.tokens!.length - 1 && <span className="text-white/60">···</span>}
              </React.Fragment>
            ))}
          </div>
        </div>
      )}

      {/* Explanation — kept visually separate from the meaning (white on a
          dark panel so it stays readable in every theme). */}
      {vocabulary.explanation && (
        <div className="mb-2 rounded-lg bg-black/30 px-2.5 py-2">
          <p className="whitespace-pre-wrap text-[11px] leading-relaxed text-white">
            {vocabulary.explanation}
          </p>
        </div>
      )}

      {/* Where the expression was encountered */}
      {vocabulary.encounterPlace && (
        <div className="mb-2 text-[11px] text-white/85">
          <span className="font-semibold">Encountered:</span>{' '}
          <span className="whitespace-pre-wrap">{vocabulary.encounterPlace}</span>
        </div>
      )}

      {/* Occurrences */}
      <div className="mb-0 text-[11px] text-white/80 flex items-center justify-between">
        <span className="flex items-center gap-1">
          <BookOpen className="w-3 h-3" />
          Occurrences: <strong className="text-white font-mono">{vocabulary.appearanceCount || 1}</strong>
        </span>
        <span className="flex items-center gap-1 text-[10px]">
          <Clock className="w-3 h-3" />
          {new Date(vocabulary.createdAt).toLocaleDateString('en-US')}
        </span>
      </div>
    </div>
  );
};
