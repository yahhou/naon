import React from 'react';
import { Edit3, Trash2, BookOpen, Clock, Layers } from 'lucide-react';
import { Vocabulary, ReadingSettings } from '../types';
import { getSenses } from '../utils/vocabDisplay';
import { HighlightedText } from './HighlightedText';

interface VocabularyPopupProps {
  vocabulary: Vocabulary;
  matchedForm?: string;
  isInflected?: boolean;
  settings: ReadingSettings;
  onEdit: (vocab: Vocabulary) => void;
  onDelete: (vocabId: string) => void;
}

export const VocabularyPopup: React.FC<VocabularyPopupProps> = ({
  vocabulary,
  matchedForm,
  isInflected = false,
  settings,
  onEdit,
  onDelete,
}) => {
  const isDark = settings.theme === 'dark';
  const displayTitle = vocabulary.displayExpression || vocabulary.term;
  const isDisc =
    vocabulary.type === 'discontinuous' ||
    (vocabulary.displayExpression && vocabulary.displayExpression.includes('...')) ||
    vocabulary.term.includes('...');
  const senses = getSenses(vocabulary);

  return (
    <div
      className={`w-72 p-4 rounded-2xl shadow-xl text-left z-50 transition-all border-none outline-none select-text ${
        isDark
          ? 'bg-stone-900 text-stone-100 shadow-black/80'
          : settings.theme === 'sepia'
          ? 'bg-[#fcf8ee] text-stone-800 shadow-stone-900/15'
          : 'bg-white text-stone-900 shadow-stone-900/15'
      }`}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Header: Term, plus Edit / Delete in the top-right corner. */}
      <div className="flex items-start justify-between gap-2 mb-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 flex-wrap mb-0.5">
            <h4 className="text-base font-serif font-bold tracking-tight truncate max-w-[150px]">
              {displayTitle}
            </h4>
            <span className="text-[9px] uppercase font-mono px-1.5 py-0.5 rounded font-medium bg-stone-100 dark:bg-stone-800 text-stone-500">
              {isDisc ? 'Discontinuous' : vocabulary.type === 'continuous' ? 'Phrase' : 'Word'}
            </span>
          </div>

          {/* Inflection Match Notification */}
          {matchedForm && isInflected && (
            <div className="text-[11px] font-mono text-stone-500 dark:text-stone-400 my-1">
              In text: <strong>{matchedForm}</strong> (inflected)
            </div>
          )}

          {vocabulary.ipa && (
            <div className="text-xs text-stone-400 font-mono">
              {vocabulary.ipa}
            </div>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            onClick={(e) => {
              e.stopPropagation();
              onEdit(vocabulary);
            }}
            className="flex items-center gap-0.5 rounded-md px-1.5 py-1 text-[11px] font-medium text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-100 hover:bg-stone-100 dark:hover:bg-stone-800 transition-colors"
            title="Edit"
          >
            <Edit3 className="w-3 h-3" />
            Edit
          </button>
          <button
            onClick={(e) => {
              e.stopPropagation();
              if (window.confirm(`Delete "${displayTitle}" from vocabulary?`)) {
                onDelete(vocabulary.id);
              }
            }}
            className="flex items-center gap-0.5 rounded-md px-1.5 py-1 text-[11px] font-medium text-rose-500 hover:text-rose-700 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors"
            title="Delete"
          >
            <Trash2 className="w-3 h-3" />
            Delete
          </button>
        </div>
      </div>

      {/* Meanings (senses). Same spelling can carry several meanings; each is
          kept with its own source sentence on the Vocabulary page. */}
      <div className="mb-2 space-y-1 whitespace-pre-wrap">
        {senses.length > 1
          ? senses.map((sense, i) => (
              <p key={sense.id} className="text-sm font-medium leading-snug flex gap-1.5 text-orange-500 dark:text-orange-400">
                <span className="font-mono text-[10px] text-stone-400 mt-1 shrink-0">{i + 1}</span>
                <HighlightedText text={sense.meaning} />
              </p>
            ))
          : (
            <p className="text-sm font-medium leading-snug text-orange-500 dark:text-orange-400">
              <HighlightedText text={senses[0]?.meaning || vocabulary.meaning || '(No definition)'} />
            </p>
          )}
      </div>

      {/* Discontinuous Tokens Detail */}
      {isDisc && vocabulary.tokens && vocabulary.tokens.length > 0 && (
        <div className="mb-2 px-2 py-1 rounded-lg bg-stone-100/80 dark:bg-stone-800/60 text-[10px] text-stone-600 dark:text-stone-300 flex items-center gap-1.5 font-mono">
          <Layers className="w-3 h-3 text-stone-400 shrink-0" />
          <span>Parts:</span>
          <div className="flex items-center gap-1">
            {vocabulary.tokens.map((t, i) => (
              <React.Fragment key={i}>
                <span className="font-semibold text-stone-800 dark:text-stone-200">
                  {t.originalWord || t.normalizedWord}
                </span>
                {i < vocabulary.tokens!.length - 1 && <span className="text-stone-400">···</span>}
              </React.Fragment>
            ))}
          </div>
        </div>
      )}

      {/* Explanation — kept visually separate from the meaning (white on a
          dark panel so it stays readable in every theme). */}
      {vocabulary.explanation && (
        <div className="mb-2 rounded-lg bg-stone-900 px-2.5 py-2 dark:bg-stone-800">
          <p className="whitespace-pre-wrap text-[11px] leading-relaxed text-white">
            {vocabulary.explanation}
          </p>
        </div>
      )}

      {/* Occurrences */}
      <div className="mb-0 text-[11px] text-stone-400 flex items-center justify-between">
        <span className="flex items-center gap-1">
          <BookOpen className="w-3 h-3" />
          Occurrences: <strong className="text-stone-700 dark:text-stone-300 font-mono">{vocabulary.appearanceCount || 1}</strong>
        </span>
        <span className="flex items-center gap-1 text-[10px]">
          <Clock className="w-3 h-3" />
          {new Date(vocabulary.createdAt).toLocaleDateString('en-US')}
        </span>
      </div>
    </div>
  );
};
