import { NoteAttachment, Sentence } from '../types';
import { splitIntoSentences } from './sentenceParser';

/** An attachment staged in the editor: metadata + the picked File when NEW. */
export interface StagedNoteAttachment {
  metadata: NoteAttachment;
  file?: File;
}

/** One editable page of a note: its text and the attachments pinned to it. */
export interface NotePageData {
  text: string;
  attachments: NoteAttachment[];
}

/** Joins one page's sentences back into editable paragraphs. */
function paragraphsText(pageSentences: Sentence[]): string {
  const grouped = new Map<number, string[]>();
  for (const s of pageSentences) {
    const list = grouped.get(s.paragraphIndex) || [];
    list.push(s.text);
    grouped.set(s.paragraphIndex, list);
  }
  return Array.from(grouped.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, lines]) => lines.join(' '))
    .join('\n\n');
}

/**
 * Rebuilds a note's pages from its sentence rows so the editor (edit and
 * "add page" flows) can prefill them. Legacy rows carry no pageIndex and
 * are treated as page 0; attachments without a page number live on page 0.
 */
export function buildNotePages(
  sentences: Sentence[],
  attachments: NoteAttachment[] = [],
): NotePageData[] {
  const byPage = new Map<number, Sentence[]>();
  for (const s of sentences) {
    const page = s.pageIndex || 0;
    const list = byPage.get(page) || [];
    list.push(s);
    byPage.set(page, list);
  }
  const pages: NotePageData[] = Array.from(byPage.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([page, sents]) => ({
      text: paragraphsText(sents),
      attachments: attachments.filter((a) => (a.page || 0) === page),
    }));
  if (pages.length === 0) {
    pages.push({ text: '', attachments: [] });
  }
  return pages;
}

export interface NotePageDraft {
  text: string;
  attachments: StagedNoteAttachment[];
}

/**
 * Turns page drafts into persisted rows: sentences get global ids/indices
 * and their `pageIndex`, and each attachment is stamped with its page.
 */
export function buildNoteRows(
  noteId: string,
  pages: NotePageDraft[],
): { sentences: Sentence[]; noteAttachments: NoteAttachment[] } {
  const sentences: Sentence[] = [];
  const noteAttachments: NoteAttachment[] = [];
  let globalIndex = 0;
  pages.forEach((page, pageIndex) => {
    for (const { metadata } of page.attachments) {
      noteAttachments.push({ ...metadata, page: pageIndex });
    }
    for (const s of splitIntoSentences(page.text, noteId)) {
      sentences.push({
        ...s,
        id: `${noteId}_s_${globalIndex}`,
        index: globalIndex,
        pageIndex,
      });
      globalIndex++;
    }
  });
  return { sentences, noteAttachments };
}
