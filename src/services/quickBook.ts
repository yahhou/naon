import type { Sentence } from '../types';

// Quick registration keeps EVERY quick sentence in one book with a fixed id,
// so the Library never grows a card per registration.
//
// The id lives in its own module (not in the Library component) because the
// transfer/merge logic must recognise that book without importing React:
// `book_quick`'s sentence ids/indexes are POSITIONS shared by every device,
// not identities, and only the merge layer knows how to combine two devices'
// copies safely.

/** Fixed id of THE one book every Quick registration appends to. */
export const QUICK_BOOK_ID = 'book_quick';

/**
 * Rewrites the quick book's positional metadata to match its stored order.
 *
 * The reader lists sentences by `index`, while the quick editor groups them by
 * `paragraphIndex`. Older imports appended rows without advancing either value,
 * so the same rows looked reordered in the editor. Quick registrations are one
 * line per paragraph, so both values follow the row's position. Texts, ids of
 * other books and every other field are left untouched.
 */
export function normalizeQuickRows(rows: Sentence[]): Sentence[] {
  return rows.map((row, index) => ({
    ...row,
    id: `${QUICK_BOOK_ID}_s_${index}`,
    index,
    paragraphIndex: index,
  }));
}

/** True when ids, indexes and paragraph indexes all match the stored order. */
export function areQuickRowsCanonical(rows: Sentence[]): boolean {
  return rows.every(
    (row, index) =>
      row.index === index &&
      row.id === `${QUICK_BOOK_ID}_s_${index}` &&
      row.paragraphIndex === index,
  );
}
