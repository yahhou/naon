import React, { useEffect, useRef, useState } from 'react';
import {
  StickyNote,
  Paperclip,
  Film,
  Music,
  Image as ImageIcon,
  Trash2,
  AlertCircle,
  FilePlus,
  Plus,
  Search,
  X,
} from 'lucide-react';
import { NoteAttachment } from '../types';
import type { NotePageDraft, StagedNoteAttachment } from '../services/notePages';
import { splitIntoSentences } from '../services/sentenceParser';

export type { StagedNoteAttachment } from '../services/notePages';

interface NoteEditorModalProps {
  /** Notes being edited pass their book id; null creates a new note. */
  noteId: string | null;
  initialTitle: string;
  /** Prefilled pages (edit / append). Defaults to one empty page. */
  initialPages?: Array<{ text: string; attachments: NoteAttachment[] }>;
  onSave: (
    title: string,
    pages: NotePageDraft[],
  ) => Promise<void>;
  onCancel: () => void;
  /** “Add page” flow: the LAST page gets a fresh blank line, the caret is
   *  parked after it, so the user simply keeps writing below. */
  appendMode?: boolean;
  /** 'quick' = editing the Quick registration book (no title field, no
   *  attachments — the sentence text IS the item). Default 'note'. */
  mode?: 'note' | 'quick';
}

function attachmentTypeOf(mimeType: string): NoteAttachment['type'] | null {
  if (mimeType.startsWith('image/')) return 'image';
  if (mimeType.startsWith('audio/')) return 'audio';
  if (mimeType.startsWith('video/')) return 'video';
  return null;
}

function typeIcon(type: NoteAttachment['type']) {
  if (type === 'image') return ImageIcon;
  if (type === 'audio') return Music;
  return Film;
}

/** A page being edited: its text + staged attachments. */
interface EditorPage {
  text: string;
  attachments: StagedNoteAttachment[];
}

/**
 * Create / edit a NOTE made of PAGES. Each page holds its own text and its
 * own attachments (at most ONE video per page — a page shows one video at
 * the top of its text in the Reader). The body is saved sentence-by-sentence
 * (`pageIndex` per sentence), so word & expression registration keeps
 * working exactly as in books.
 */
export const NoteEditorModal: React.FC<NoteEditorModalProps> = ({
  noteId,
  initialTitle,
  initialPages,
  onSave,
  onCancel,
  appendMode = false,
  mode = 'note',
}) => {
  const isEdit = noteId !== null;
  const isQuick = mode === 'quick';
  // State is initialized from props: the parent renders this modal
  // conditionally (it unmounts on close), so every open starts fresh.
  const [title, setTitle] = useState(initialTitle);
  const [pages, setPages] = useState<EditorPage[]>(
    initialPages && initialPages.length > 0
      ? initialPages.map((p) => ({
          text: p.text,
          attachments: p.attachments.map((metadata) => ({ metadata })),
        }))
      : [{ text: '', attachments: [] }],
  );
  const [activePage, setActivePage] = useState(
    Math.max(0, (initialPages?.length || 1) - 1),
  );
  /** Quick mode: the file shown as a NUMBERED sentence list (each row = one
   *  sentence, editable individually). Initialized once from the prefill;
   *  saved back as paragraphs ('\n\n' joins) which re-split 1:1. */
  const [quickRows, setQuickRows] = useState<string[]>(() => {
    const text = initialPages?.[0]?.text ?? '';
    const rows = splitIntoSentences(text, 'quick-edit-prefill').map((s) => s.text);
    return rows.length > 0 ? rows : [''];
  });
  /** Quick mode: filter the numbered list without changing its order. */
  const [quickQuery, setQuickQuery] = useState('');
  const normalizedQuickQuery = quickQuery.trim().toLowerCase();
  const visibleQuickRows = normalizedQuickQuery === ''
    ? quickRows.map((row, index) => ({ row, index }))
    : quickRows
      .map((row, index) => ({ row, index }))
      .filter((entry) => entry.row.toLowerCase().includes(normalizedQuickQuery));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Append flow: focus + park the caret after the fresh blank line of the
  // LAST page so the next keystroke starts the new content.
  useEffect(() => {
    if (!appendMode) return;
    const el = textareaRef.current;
    if (el) {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
      el.scrollTop = el.scrollHeight;
    }
  }, [appendMode]);

  const updateActive = (patch: Partial<EditorPage>) =>
    setPages((prev) =>
      prev.map((p, i) => (i === activePage ? { ...p, ...patch } : p)),
    );

  const addPage = () => {
    setPages((prev) => [...prev, { text: '', attachments: [] }]);
    setError(null);
  };

  const removePage = (index: number) => {
    setPages((prev) => {
      const target = prev[index];
      if (!target) return prev;
      const hasContent =
        target.text.trim().length > 0 || target.attachments.length > 0;
      if (hasContent) {
        setError(
          'Only empty pages can be removed — delete its text and attachments first.',
        );
        return prev;
      }
      if (prev.length === 1) return prev; // a note has at least one page
      const next = prev.filter((_, i) => i !== index);
      setActivePage(Math.min(index, next.length - 1));
      return next;
    });
  };

  const pickFiles = (list: FileList | null) => {
    if (!list) return;
    setError(null);
    const next: StagedNoteAttachment[] = [];
    for (const file of Array.from(list)) {
      const type = attachmentTypeOf(file.type || '');
      if (!type) {
        setError(`"${file.name}" is not an image, audio, or video file.`);
        continue;
      }
      next.push({
        metadata: {
          id: `att_${noteId || 'note'}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          type,
          fileName: file.name,
          mimeType: file.type,
          size: file.size,
          createdAt: Date.now(),
        },
        file,
      });
    }
    if (next.length > 0) {
      setPages((prev) =>
        prev.map((p, i) =>
          i === activePage
            ? { ...p, attachments: [...p.attachments, ...next] }
            : p,
        ),
      );
    }
  };

  const handleSave = async () => {
    if (isQuick) {
      // Quick saves as ONE page of paragraphs = one sentence per numbered row.
      const cleaned = quickRows.map((r) => r.trim()).filter((r) => r.length > 0);
      if (cleaned.length === 0) {
        setError('No sentences — write at least one line.');
        return;
      }
      setSaving(true);
      try {
        await onSave(title.trim(), [
          { text: cleaned.join('\n\n'), attachments: [] },
        ]);
      } catch (err) {
        console.error('Failed to save note:', err);
        setError(err instanceof Error ? err.message : String(err));
        setSaving(false);
      }
      return;
    }
    if (!title.trim()) {
      setError('Please give the note a title.');
      return;
    }
    const nonEmpty = pages.filter(
      (p) => p.text.trim().length > 0 || p.attachments.length > 0,
    );
    if (nonEmpty.length === 0) {
      setError('The note body is empty.');
      return;
    }
    const multiVideoPage = pages.some(
      (p) => p.attachments.filter((a) => a.metadata.type === 'video').length > 1,
    );
    if (multiVideoPage) {
      setError('One video per page max — split it into two pages.');
      return;
    }
    setSaving(true);
    try {
      await onSave(
        title.trim(),
        pages.map((p) => ({ text: p.text, attachments: p.attachments })),
      );
    } catch (err) {
      console.error('Failed to save note:', err);
      setError(err instanceof Error ? err.message : String(err));
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
      <div className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl shadow-2xl border p-6 bg-white dark:bg-stone-900 border-stone-200 dark:border-stone-800">
        <div className="flex items-center gap-2 mb-2">
          {appendMode ? (
            <FilePlus className="w-4 h-4 text-stone-500" />
          ) : (
            <StickyNote className="w-4 h-4 text-stone-500" />
          )}
          <h3 className="text-lg font-serif font-bold text-stone-900 dark:text-stone-100">
            {appendMode
              ? 'Add Page'
              : isQuick
                ? 'Edit Quick Sentence'
                : isEdit
                  ? 'Edit Note'
                  : 'New Note'}
          </h3>
        </div>
        <p className="text-xs text-stone-500 mb-5 leading-relaxed">
          {appendMode ? (
            <>
              Keep writing in the last page — the caret is already at the end
              after a fresh blank line. The reader opens at the first new
              sentence. One video per page.
            </>
          ) : (
            <>
              {isQuick ? (
                <>
                  The registered sentences as a NUMBERED list — edit, delete,
                  or add lines. The card title was decided once at first
                  registration and never changes afterwards; the reader opens
                  at the sentence you were on.
                </>
              ) : (
                <>
                  Pages carry their own text and at most one video each — the video
                  shows at the top of that page in the Reader. The body is saved
                  sentence-by-sentence, so word & expression registration works
                  here exactly as in books.
                </>
              )}
            </>
          )}
        </p>

        {error && (
          <div className="mb-4 p-3 rounded-lg bg-rose-500/10 border border-rose-500/20 text-xs text-rose-600 dark:text-rose-400 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {/* Page tabs (quick mode edits ONE numbered sentence list — no pages). */}
        <div className="flex items-center gap-1 mb-3 flex-wrap"
          style={isQuick ? { display: 'none' } : undefined}
        >
          {pages.map((_, i) => (
            <button
              key={i}
              type="button"
              onClick={() => setActivePage(i)}
              className={`px-2.5 py-1 text-xs font-medium rounded-lg transition-colors ${
                i === activePage
                  ? 'bg-stone-800 text-white dark:bg-stone-200 dark:text-stone-900'
                  : 'text-stone-500 hover:text-stone-900 dark:hover:text-stone-100 hover:bg-stone-100 dark:hover:bg-stone-800'
              }`}
            >
              Page {i + 1}
            </button>
          ))}
          <button
            type="button"
            onClick={addPage}
            className="p-1.5 rounded-lg text-stone-500 hover:text-stone-900 dark:hover:text-stone-100 hover:bg-stone-100 dark:hover:bg-stone-800 transition-colors"
            title="Add page (one video per page)"
          >
            <Plus className="w-4 h-4" />
          </button>
          {pages.length > 1 && (
            <button
              type="button"
              onClick={() => removePage(activePage)}
              className="p-1.5 rounded-lg text-stone-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/20 transition-colors"
              title="Remove this page (empty pages only)"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="space-y-4">
          {!isQuick && (
            <div>
              <label className="block text-xs font-semibold text-stone-500 mb-1">
                Title *
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Study notes — Unit 4"
                className="w-full px-3 py-2 text-xs rounded-lg border border-stone-300 dark:border-stone-700 bg-transparent focus:ring-2 focus:ring-stone-400 outline-hidden"
              />
            </div>
          )}

          {/* Active page (text + attachments together) — quick mode renders
              its NUMBERED sentence list instead (see the quickRows block). */}
          <div
            key={activePage}
            className="p-3 rounded-xl border border-stone-200 dark:border-stone-800 bg-stone-50/60 dark:bg-stone-900/40"
          >
            {isQuick ? (
              <>
                <div className="mb-3">
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-stone-400" />
                    <input
                      type="text"
                      value={quickQuery}
                      onChange={(e) => setQuickQuery(e.target.value)}
                      placeholder="Search registered sentences…"
                      aria-label="Search registered sentences"
                      className="w-full rounded-lg border border-stone-300 bg-transparent py-1.5 pl-8 pr-8 text-xs focus:ring-2 focus:ring-stone-400 outline-hidden dark:border-stone-700"
                    />
                    {quickQuery !== '' && (
                      <button
                        type="button"
                        onClick={() => setQuickQuery('')}
                        aria-label="Clear search"
                        title="Clear search"
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-stone-400 transition-colors hover:text-stone-700 dark:hover:text-stone-200"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  {normalizedQuickQuery !== '' && (
                    <p className="mt-1 font-mono text-[10px] text-stone-400">
                      {visibleQuickRows.length} / {quickRows.length} sentences
                    </p>
                  )}
                </div>
                <ol className="space-y-2">
                  {visibleQuickRows.map(({ row, index: i }) => (
                    <li key={i} className="flex items-start gap-2">
                      <span className="flex-shrink-0 select-none pt-1.5 font-mono text-[11px] font-medium text-stone-400 tabular-nums">
                        {i + 1}.
                      </span>
                      <textarea
                        rows={Math.max(1, Math.ceil(row.length / 80))}
                        value={row}
                        onChange={(e) =>
                          setQuickRows((prev) =>
                            prev.map((r, j) => (j === i ? e.target.value : r)),
                          )
                        }
                        placeholder="Write a sentence in English."
                        className="min-w-0 flex-1 resize-y px-2 py-1 text-xs font-serif leading-relaxed rounded-lg border border-stone-300 dark:border-stone-700 bg-transparent focus:ring-2 focus:ring-stone-400 outline-hidden"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setQuickRows((prev) =>
                            prev.length <= 1 ? [] : prev.filter((_, j) => j !== i),
                          )
                        }
                        disabled={quickRows.length <= 1}
                        className="p-1 rounded text-stone-400 hover:text-rose-600 transition-colors disabled:opacity-30 disabled:pointer-events-none"
                        title="Delete this sentence"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </li>
                  ))}
                </ol>
                {visibleQuickRows.length === 0 && (
                  <p className="rounded-lg border border-dashed border-stone-300 px-3 py-4 text-center text-xs text-stone-400 dark:border-stone-700">
                    {quickRows.length === 0
                      ? 'No sentences yet. Add one below.'
                      : `No sentences match "${quickQuery.trim()}".`}
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setQuickQuery('');
                    setQuickRows((prev) => [...prev, '']);
                  }}
                  className="mt-2 flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium text-stone-600 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-stone-800 transition-colors"
                  title="Add a sentence row at the end"
                >
                  <Plus className="w-3.5 h-3.5" /> Add Sentence
                </button>
              </>
            ) : (
              <>
            <label className="block text-xs font-semibold text-stone-500 mb-1">
              Attachments of page {activePage + 1} (images / audio · ONE video)
            </label>
            {/* Concession: one wrapper for a compact conditional — quick mode
                never shows attachments (the sentence text IS the item). */}
            {/* Quick mode: attachments never apply (Quick = text only). */}
            {!isQuick && (
            <div
              onClick={() => fileInputRef.current?.click()}
              className="border-2 border-dashed border-stone-300 dark:border-stone-700 hover:border-stone-400 rounded-xl p-3 text-center cursor-pointer transition-colors"
            >
              <Paperclip className="w-5 h-5 mx-auto text-stone-400 mb-1" />
              <div className="text-xs font-medium text-stone-700 dark:text-stone-300">
                Add files to page {activePage + 1}
              </div>
              <div className="text-[10px] text-stone-400 mt-0.5">
                jpg / png / gif · mp3 / wav · mp4 / mov (1 video max)
              </div>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept="image/*,audio/*,video/*"
                onChange={(e) => {
                  pickFiles(e.target.files);
                  e.target.value = '';
                }}
                className="hidden"
              />
            </div>
            )}

            {pages[activePage].attachments.length > 0 && (
              <ul className="mt-3 space-y-1.5">
                {pages[activePage].attachments.map(({ metadata: a }) => {
                  const Icon = typeIcon(a.type);
                  return (
                    <li
                      key={a.id}
                      className="flex items-center gap-2 px-2.5 py-2 rounded-lg border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 text-xs"
                    >
                      <Icon className="w-3.5 h-3.5 text-stone-400 shrink-0" />
                      <span className="flex-1 min-w-0 truncate text-stone-700 dark:text-stone-300">
                        {a.fileName || a.id}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          if (!window.confirm(`Remove "${a.fileName || a.id}" from this page?`)) return;
                          updateActive({
                            attachments: pages[activePage].attachments.filter(
                              (s) => s.metadata.id !== a.id,
                            ),
                          });
                        }}
                        className="p-1 rounded text-stone-400 hover:text-rose-600 transition-colors"
                        title="Remove attachment"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}

            <div className="mt-4">
              <label className="block text-xs font-semibold text-stone-500 mb-1">
                Text of page {activePage + 1} *
              </label>
              <textarea
                ref={textareaRef}
                rows={8}
                value={pages[activePage].text}
                onChange={(e) => updateActive({ text: e.target.value })}
                placeholder="Write in English here. Tap words to register vocabulary as usual."
                className="w-full px-3 py-2 text-xs font-serif leading-relaxed rounded-lg border border-stone-300 dark:border-stone-700 bg-transparent focus:ring-2 focus:ring-stone-400 outline-hidden"
              />
            </div>
              </>
            )}
          </div>
        </div>

        <div className="flex justify-end gap-2 mt-5">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 text-xs font-medium text-stone-600 dark:text-stone-400 hover:bg-stone-100 dark:hover:bg-stone-800 rounded-lg"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="px-4 py-2 text-xs font-semibold bg-stone-800 hover:bg-stone-700 text-white rounded-lg transition-colors shadow-xs disabled:opacity-50"
          >
            {saving ? 'Saving…' : isQuick ? 'Save & Read' : appendMode ? 'Save' : isEdit ? 'Save Changes' : 'Create Note'}
          </button>
        </div>
      </div>
    </div>
  );
};
