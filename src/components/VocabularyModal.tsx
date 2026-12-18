import React, { useState, useEffect, useRef } from 'react';
import { X, Check, Plus, CircleAlert } from 'lucide-react';
import {
  Vocabulary,
  VocabularySense,
  ReadingSettings,
  ExpressionToken,
} from '../types';
import { lookupWordOffline } from '../services/dictionaryData';
import { dbService } from '../services/db';
import { getSenses } from '../utils/vocabDisplay';
import { HighlightedTextarea, HighlightedText } from './HighlightedText';
import {
  generatePhraseInflections,
  generateDiscontinuousInflections,
  getAllWordForms,
} from '../services/lemmatizer';

interface VocabularyModalProps {
  isOpen: boolean;
  initialTerm?: string;
  initialVocab?: Vocabulary | null;
  initialTokens?: Array<{ cleanWord: string; text: string }>;
  isInitialDiscontinuous?: boolean;
  currentBookTitle?: string;
  currentBookId?: string;
  currentSentenceText?: string;
  currentSentenceIndex?: number;
  settings: ReadingSettings;
  onClose: () => void;
  onSave: (vocab: Vocabulary) => void;
}

export const VocabularyModal: React.FC<VocabularyModalProps> = ({
  isOpen,
  initialTerm = '',
  initialVocab,
  initialTokens,
  isInitialDiscontinuous = false,
  currentBookTitle,
  currentBookId,
  currentSentenceText,
  currentSentenceIndex,
  settings,
  onClose,
  onSave,
}) => {
  const [term, setTerm] = useState(initialTerm);
  const [meaning, setMeaning] = useState('');
  const [explanation, setExplanation] = useState('');
  const [encounterPlace, setEncounterPlace] = useState('');
  // Already-registered card found for this spelling (add-sense mode target).
  const [existingVocab, setExistingVocab] = useState<Vocabulary | null>(null);
  // Editable meanings in the edit mode (s[0] is the primary meaning).
  const [sensesDraft, setSensesDraft] = useState<
    Array<{ id: string; meaning: string; sourceSentence: string; source?: VocabularySense }>
  >([]);

  const meaningInputRef = useRef<HTMLTextAreaElement>(null);

  // Detect a card that already exists for this exact spelling while registering
  // from the reader: same spelling + different meaning = add a sense, not a clone.
  useEffect(() => {
    if (!isOpen) return;
    if (initialVocab) return;
    const normalized = term.trim().toLowerCase();
    if (!normalized) {
      setExistingVocab(null);
      return;
    }
    let cancelled = false;
    dbService
      .getAllVocabulary()
      .then((all) => {
        if (cancelled) return;
        // Match either the base spelling or an inflected form listed on a card
        // (e.g. staging "ran" while "run" is registered -> add a sense to
        // the "run" card, not a new "ran" card).
        const hit =
          all.find(
            (v) =>
              v.normalizedTerm === normalized ||
              (Array.isArray(v.inflections) && v.inflections.some((f) => f.toLowerCase() === normalized)) ||
              (v.tokens?.some((t) => t.originalWord && t.originalWord.toLowerCase() === normalized) ?? false),
          ) ?? null;
        setExistingVocab(hit);
      })
      .catch(() => {
        if (!cancelled) setExistingVocab(null);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, initialVocab, term]);

  useEffect(() => {
    if (!isOpen) return;
    if (initialVocab) {
      const senses = getSenses(initialVocab);
      setSensesDraft(
        senses.map((s) => ({
          id: s.id,
          meaning: s.meaning,
          sourceSentence: s.sourceSentence || '',
          source: s,
        }))
      );
    }
  }, [isOpen, initialVocab]);

  const addSenseMode = !initialVocab && existingVocab !== null;
  const contextSentenceNote = currentSentenceText?.trim() || undefined;

  useEffect(() => {
    if (!isOpen) return;

    if (initialVocab) {
      setTerm(initialVocab.displayExpression || initialVocab.term);
      setMeaning(initialVocab.meaning || '');
      setExplanation(initialVocab.explanation || '');
      setEncounterPlace(initialVocab.encounterPlace || '');
    } else {
      const cleanTerm = initialTerm.trim();
      setTerm(cleanTerm);
      setEncounterPlace('');

      // Auto-lookup dictionary
      const lookupKey = cleanTerm.replace(/\s*\.\.\.\s*/g, ' ');
      const hit = lookupWordOffline(lookupKey) || lookupWordOffline(cleanTerm);
      if (hit) {
        setMeaning(hit.meaning || '');
        setExplanation(hit.explanation || '');
      } else {
        setMeaning('');
        setExplanation('');
      }

      setTimeout(() => {
        meaningInputRef.current?.focus();
      }, 50);
    }
  }, [isOpen, initialTerm, initialVocab, currentBookTitle, currentSentenceText]);

  if (!isOpen) return null;

  const handleLookupFill = () => {
    const lookupKey = term.replace(/\s*\.\.\.\s*/g, ' ');
    const hit = lookupWordOffline(lookupKey) || lookupWordOffline(term);
    if (hit) {
      setMeaning(hit.meaning);
      setExplanation(hit.explanation || '');
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!term.trim()) return;

    const trimmedTerm = term.trim();
    const hasEllipsis = trimmedTerm.includes('...');
    const words = trimmedTerm.split(/\s+/).filter(Boolean);

    // Auto-detect type
    let type: 'word' | 'continuous' | 'discontinuous' = 'word';
    let tokens: ExpressionToken[] | undefined = undefined;

    if (isInitialDiscontinuous || hasEllipsis) {
      type = 'discontinuous';
      const parts = trimmedTerm.split(/\s*\.{2,}\s*/).map((p) => p.trim()).filter(Boolean);
      tokens = initialTokens
        ? initialTokens.map((t, i) => ({
            normalizedWord: t.cleanWord.toLowerCase(),
            originalWord: t.text,
            tokenIndex: i,
          }))
        : parts.map((p, i) => ({
            normalizedWord: p.toLowerCase(),
            originalWord: p,
            tokenIndex: i,
          }));
    } else if (words.length > 1) {
      type = 'continuous';
    } else {
      type = 'word';
    }

    // Auto-generate all inflected variants
    const inflectionsSet = new Set<string>();

    if (type === 'discontinuous') {
      const parts = trimmedTerm.split(/\s*\.{2,}\s*/).map((p) => p.trim()).filter(Boolean);
      const discVariants = generateDiscontinuousInflections(parts);
      discVariants.forEach((v) => inflectionsSet.add(v));
    } else if (type === 'continuous') {
      const phraseVariants = generatePhraseInflections(trimmedTerm);
      phraseVariants.forEach((v) => inflectionsSet.add(v));
    } else {
      const wordVariants = getAllWordForms(trimmedTerm);
      wordVariants.forEach((v) => inflectionsSet.add(v));
    }

    const now = Date.now();

    const contextSentence = currentSentenceText?.trim() || undefined;

    const buildSense = (seedId: string): VocabularySense => ({
      id: seedId,
      meaning: meaning.trim(),
      sourceSentence: contextSentence,
      sourceSentenceIndex:
        contextSentence && typeof currentSentenceIndex === 'number' ? currentSentenceIndex : undefined,
      sourceBookId: currentBookId,
      sourceBookTitle: currentBookTitle,
      createdAt: now,
    });

    // --- Mode 1: same spelling already registered -> append a new sense -----
    if (addSenseMode && existingVocab) {
      const newSense = buildSense(`s_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`);
      const senses = [...getSenses(existingVocab), newSense];
      const sourceBooks = [...existingVocab.sourceBooks];
      if (
        currentBookId &&
        currentBookTitle &&
        !sourceBooks.some((s) => s.bookId === currentBookId)
      ) {
        sourceBooks.push({
          bookId: currentBookId,
          bookTitle: currentBookTitle,
          firstEncounteredAt: now,
          count: 1,
        });
      }

      onSave({
        ...existingVocab,
        // Keep primary fields from the existing card; senses carry the rest.
        senses,
        meaning: senses[0].meaning,
        sourceSentence: senses[0].sourceSentence,
        sourceSentenceIndex: senses[0].sourceSentenceIndex,
        sourceBooks,
        updatedAt: now,
      });
      onClose();
      return;
    }

    // --- Mode 2: editing an existing card -> rewrite the sense list --------
    if (initialVocab) {
      const keptSenses: VocabularySense[] = [];
      for (const row of sensesDraft) {
        const m = row.meaning.trim();
        if (!m) continue;
        // The example sentence is editable: an existing sense keeps its
        // position/book, but the stored sentence follows the edit.
        const sourceSentence = row.sourceSentence.trim() || undefined;
        keptSenses.push(
          row.source
            ? {
                ...row.source,
                meaning: m,
                sourceSentence,
              }
            : {
                id: row.id || `s_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
                meaning: m,
                sourceSentence,
                createdAt: now,
              }
        );
      }
      if (keptSenses.length === 0) keptSenses.push(buildSense(`s_initial_${Date.now()}`));

      const vocabData: Vocabulary = {
        id: initialVocab.id,
        term: trimmedTerm,
        normalizedTerm: trimmedTerm.toLowerCase(),
        type,
        displayExpression: type === 'discontinuous' ? trimmedTerm : undefined,
        tokens,
        maxGap: 6,
        meaning: keptSenses[0].meaning,
        ipa: initialVocab.ipa,
        explanation: explanation.trim() || undefined,
        encounterPlace: encounterPlace.trim() || undefined,
        status: initialVocab.status || 'learning',
        inflections: Array.from(inflectionsSet),
        createdAt: initialVocab.createdAt,
        updatedAt: now,
        sourceBooks: initialVocab.sourceBooks,
        sourceSentence: keptSenses[0].sourceSentence,
        sourceSentenceIndex: keptSenses[0].sourceSentenceIndex,
        appearanceCount: Math.max(initialVocab.appearanceCount || 1, 1),
        senses: keptSenses,
      };

      onSave(vocabData);
      onClose();
      return;
    }

    // --- Mode 3: brand-new card ------------------------------------------
    const vocabData: Vocabulary = {
      id: `vocab_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      term: trimmedTerm,
      normalizedTerm: trimmedTerm.toLowerCase(),
      type,
      displayExpression: type === 'discontinuous' ? trimmedTerm : undefined,
      tokens,
      maxGap: 6,
      meaning: meaning.trim(),
      ipa: undefined,
      explanation: explanation.trim() || undefined,
      encounterPlace: encounterPlace.trim() || undefined,
      status: 'learning',
      inflections: Array.from(inflectionsSet),
      createdAt: now,
      updatedAt: now,
      sourceBooks:
        currentBookId && currentBookTitle
          ? [
              {
                bookId: currentBookId,
                bookTitle: currentBookTitle,
                firstEncounteredAt: now,
                count: 1,
              },
            ]
          : [
              {
                bookId: 'custom_source',
                bookTitle: currentBookTitle || 'Universal Vocabulary',
                firstEncounteredAt: now,
                count: 1,
              },
            ],
      // Keep the sentence this term was extracted from (sense 1's context).
      sourceSentence: contextSentence,
      sourceSentenceIndex:
        contextSentence && typeof currentSentenceIndex === 'number' ? currentSentenceIndex : undefined,
      appearanceCount: 1,
      senses: [buildSense(`vocab_s1_${Date.now()}`)],
    };

    onSave(vocabData);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs animate-in fade-in duration-100">
      {/* Clean popup without border frame or colored rings */}
      <div
        className={`w-full max-w-sm rounded-2xl shadow-2xl p-6 transition-all border-none outline-none ${
          settings.theme === 'dark'
            ? 'bg-stone-900 text-stone-100 shadow-black/80'
            : settings.theme === 'sepia'
            ? 'bg-[#fcf8ee] text-stone-800 shadow-stone-900/15'
            : 'bg-white text-stone-900 shadow-stone-900/15'
        }`}
      >
        {/* Header without borders */}
        <div className="flex items-center justify-between pb-1 mb-4">
          <h3 className="text-base font-serif font-bold tracking-tight">
            {initialVocab
              ? 'Edit Expression'
              : addSenseMode
              ? 'Add a New Meaning'
              : 'Save Expression'}
          </h3>
          <button
            onClick={onClose}
            className="p-1 rounded-lg text-stone-400 hover:text-stone-600 dark:hover:text-stone-200 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
        {/* Action Buttons (top of the popup: Save / Cancel) */}
        <div className="flex items-center justify-end gap-2 pb-2 mb-1">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 text-xs text-stone-500 hover:text-stone-800 dark:hover:text-stone-200 transition-colors"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-stone-900 hover:bg-stone-800 dark:bg-stone-100 dark:text-stone-900 dark:hover:bg-white rounded-xl shadow-xs transition-colors"
          >
            <Check className="w-3.5 h-3.5" />              <span>
              {initialVocab ? 'Save Changes' : addSenseMode ? 'Add Meaning' : 'Save'}
            </span>
          </button>
        </div>

        {/* Already-registered notice + existing sense list */}
        {addSenseMode && existingVocab && (
          <div className="mb-4">
            <div className="flex items-start gap-2 p-2.5 rounded-xl bg-amber-500/10 text-[11px] text-amber-700 dark:text-amber-400 leading-relaxed">
              <CircleAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>
                This word is already registered. The new meaning will be saved
                as an <strong>additional sense</strong>
                (the sentence you are reading is stored as that sense's source).
              </span>
            </div>
            <div className="mt-2 px-2.5 py-2 rounded-xl bg-stone-100 dark:bg-stone-800/60 space-y-1">
              {getSenses(existingVocab).map((s, i) => (
                <div key={s.id} className="text-[11px] text-stone-600 dark:text-stone-300 flex gap-1.5 min-w-0">
                  <span className="font-mono text-stone-400 shrink-0">{i + 1}.</span>
                  <span className="min-w-0">
                    <HighlightedText className="font-medium whitespace-pre-wrap" text={s.meaning} />
                    {s.sourceSentence && (
                      <span className="text-stone-400 truncate block font-serif italic">
                        “{s.sourceSentence.length > 60 ? `${s.sourceSentence.slice(0, 60)}…` : s.sourceSentence}”
                      </span>
                    )}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

          {/* Target Term / Expression Display (clean borderless input, no colored focus rings) */}
          <div>
            <label className="block text-[11px] font-semibold text-stone-500 mb-1">
              Expression / Word
            </label>
            <input
              type="text"
              required
              value={term}
              onChange={(e) => setTerm(e.target.value)}
              className="w-full px-3.5 py-2 text-sm font-serif font-semibold rounded-xl bg-stone-100 dark:bg-stone-800 text-stone-900 dark:text-stone-100 border-none outline-none focus:outline-none focus:ring-0"
              placeholder="e.g. keep ... going"
            />
            <p className="text-[10px] text-stone-400 mt-1">
              Inflections (past, -ing, base) recognized automatically.
            </p>
          </div>

          {/* Meaning (edit mode: per-sense editor; other modes: single input) */}
          {initialVocab ? (
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-[11px] font-semibold text-stone-500">
                  Meanings (senses) *
                </label>
                <button
                  type="button"
                  onClick={() =>
                    setSensesDraft((prev) => [
                      ...prev,
          {
            id: `s_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
            meaning: '',
            sourceSentence: '',
          },
                    ])
                  }
                  className="flex items-center gap-1 text-[11px] text-stone-500 hover:text-stone-800 dark:hover:text-stone-200"
                >
                  <Plus className="w-3 h-3" />
                  Add sense
                </button>
              </div>
              <div className="space-y-1.5">
                {sensesDraft.map((row, i) => (
                  <div key={row.id} className="rounded-xl bg-stone-100 dark:bg-stone-800 px-2 py-1.5 space-y-1">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-[10px] text-stone-400 w-3 shrink-0">{i + 1}</span>
                      <HighlightedTextarea
                        rows={2}
                        value={row.meaning}
                        onChange={(value) =>
                          setSensesDraft((prev) =>
                            prev.map((r) => (r.id === row.id ? { ...r, meaning: value } : r))
                          )
                        }
                        className="flex-1 min-w-0 resize-y px-2 py-1 rounded-lg bg-white/70 dark:bg-stone-900/60 text-stone-900 dark:text-stone-100 text-xs leading-relaxed border-none outline-none focus:outline-none focus:ring-0"
                        placeholder="meaning of in this sense"
                        ariaLabel={`Meaning ${i + 1}`}
                      />
                      <button
                        type="button"
                        disabled={sensesDraft.length <= 1}
                        onClick={() => setSensesDraft((prev) => prev.filter((r) => r.id !== row.id))}
                        className="p-1 rounded-lg text-stone-400 hover:text-rose-600 disabled:opacity-30 disabled:hover:text-stone-400 transition-colors"
                        title={sensesDraft.length <= 1 ? 'At least one meaning is required' : 'Delete this meaning'}
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                    {/* Example sentence: editable here so the context shown in
                        My Vocabulary & Expressions can be corrected. */}
                    <textarea
                      rows={1}
                      value={row.sourceSentence}
                      onChange={(value) => {
                        const text = value.target.value;
                        setSensesDraft((prev) =>
                          prev.map((r) => (r.id === row.id ? { ...r, sourceSentence: text } : r))
                        );
                      }}
                      className="w-full resize-y pl-6 pr-2 py-1 rounded-lg bg-white/70 dark:bg-stone-900/60 text-stone-500 dark:text-stone-400 text-[11px] font-serif italic leading-relaxed border-none outline-none focus:outline-none focus:ring-0"
                      placeholder="Example sentence (optional)"
                      aria-label={`Example sentence ${i + 1}`}
                    />
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-[11px] font-semibold text-stone-500">
                  {addSenseMode ? 'New meaning / Definition *' : 'Meaning / Definition *'}
                </label>
                <button
                  type="button"
                  onClick={handleLookupFill}
                  className="text-[11px] text-stone-500 hover:text-stone-800 dark:hover:text-stone-200 hover:underline"
                >
                  Auto-fill
                </button>
              </div>
              <HighlightedTextarea
                inputRef={meaningInputRef}
                rows={2}
                required
                value={meaning}
                onChange={setMeaning}
                className="w-full resize-y px-3.5 py-2 rounded-xl bg-stone-100 dark:bg-stone-800 text-stone-900 dark:text-stone-100 text-sm leading-relaxed border-none outline-none focus:outline-none focus:ring-0"
                placeholder="e.g. to continue or maintain"
                ariaLabel="Meaning or definition"
              />
              {addSenseMode && contextSentenceNote && (
                <p className="text-[10px] text-stone-400 mt-1 font-serif italic truncate">
                  Source sentence: “{contextSentenceNote}”
                </p>
              )}
            </div>
          )}

          {/* Explanation — separate from the meaning. Hidden in add-sense mode:
              the card keeps its own explanation and the new context sentence
              belongs to the new sense itself. */}
          {!addSenseMode && (
          <div>
            <label className="block text-[11px] font-semibold text-stone-500 mb-1">
              Explanation (optional)
            </label>
            <textarea
              rows={3}
              value={explanation}
              onChange={(e) => setExplanation(e.target.value)}
              className="w-full resize-y px-3.5 py-2 text-xs leading-relaxed rounded-xl bg-stone-100 dark:bg-stone-800 text-stone-900 dark:text-stone-100 border-none outline-none focus:outline-none focus:ring-0"
              placeholder="e.g. usage, nuance, or background for this word"
            />
          </div>
          )}

          {/* Encounter place — where the user met this expression. Hidden in
              add-sense mode: the existing card keeps its own value. */}
          {!addSenseMode && (
          <div>
            <label className="block text-[11px] font-semibold text-stone-500 mb-1">
              Where I encountered it (optional)
            </label>
            <textarea
              rows={2}
              value={encounterPlace}
              onChange={(e) => setEncounterPlace(e.target.value)}
              className="w-full resize-y px-3.5 py-2 text-xs leading-relaxed rounded-xl bg-stone-100 dark:bg-stone-800 text-stone-900 dark:text-stone-100 border-none outline-none focus:outline-none focus:ring-0"
              placeholder="e.g. book title, film, podcast, conversation"
            />
          </div>
          )}
        </form>
      </div>
    </div>
  );
};
