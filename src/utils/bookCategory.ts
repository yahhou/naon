import { Book, BookCategory, MediaCategory } from '../types';

export const BOOK_CATEGORIES: BookCategory[] = ['book', 'article', 'text', 'note'];

/** Media-learning categories, shown in their own Media tab / filters. */
export const MEDIA_CATEGORIES: MediaCategory[] = ['video', 'audio'];

export const BOOK_CATEGORY_LABELS: Record<BookCategory, string> = {
  book: 'Book',
  article: 'Article',
  text: 'Text',
  note: 'Note',
  video: 'Videos',
  audio: 'Audio',
};

export function isMediaCategory(
  category: BookCategory | undefined,
): category is MediaCategory {
  return category === 'video' || category === 'audio';
}

/** True for media-learning items (video/audio library entries). */
export function isMediaBook(
  book: Pick<Book, 'category' | 'fileType'>,
): boolean {
  return isMediaCategory(book.category) || book.fileType === 'video' || book.fileType === 'audio';
}

/** Sensible default for legacy rows / imports that have no category saved. */
export function fallbackBookCategory(
  fileType: Book['fileType'] | undefined,
): BookCategory {
  return fileType === 'pdf' ? 'book' : 'text';
}

/** Resolves the effective category of any Book, tolerating legacy rows. */
export function bookCategory(
  book: Pick<Book, 'category' | 'fileType'>,
): BookCategory {
  const declared = book.category as BookCategory;
  if (
    BOOK_CATEGORIES.includes(declared) ||
    MEDIA_CATEGORIES.includes(declared as MediaCategory)
  ) {
    return declared;
  }
  if (book.fileType === 'video') return 'video';
  if (book.fileType === 'audio') return 'audio';
  return fallbackBookCategory(book.fileType);
}
