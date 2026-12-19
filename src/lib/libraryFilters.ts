import { formatBookLexile } from '../data/rulesAndMilestones';
import type {
  BookItem,
  BookStatus,
  LanguageAbilitySnapshot,
  Stage,
  TopicKey,
} from '../types/lexiscope';
import { getBookAvailability } from './bookActions';
import { assessBookReadability } from './ieltsEngine';
import { getBookPdfAsset, type LibraryManifest } from './libraryManifest';

export type LibraryMatchFilter = 'all' | 'fluent' | 'i_plus_1' | 'sweet';
export type LibraryAvailabilityFilter = 'all' | 'local' | 'owned' | 'missing';

export interface LibraryFilterState {
  stage: 'all' | Stage;
  match: LibraryMatchFilter;
  series: string;
  topic: 'all' | TopicKey;
  status: 'all' | BookStatus;
  availability: LibraryAvailabilityFilter;
}

export function createEmptyLibraryFilters(): LibraryFilterState {
  return {
    stage: 'all',
    match: 'all',
    series: 'all',
    topic: 'all',
    status: 'all',
    availability: 'all',
  };
}

export function resetAllFilters(): LibraryFilterState {
  return createEmptyLibraryFilters();
}

/** 统计全部筛选维度（阶段、适配度、系列、主题、状态、可用性） */
export function countActiveFilters(filters: LibraryFilterState): number {
  return (
    (filters.stage !== 'all' ? 1 : 0) +
    (filters.match !== 'all' ? 1 : 0) +
    (filters.series !== 'all' ? 1 : 0) +
    (filters.topic !== 'all' ? 1 : 0) +
    (filters.status !== 'all' ? 1 : 0) +
    (filters.availability !== 'all' ? 1 : 0)
  );
}

/** “全部”快筛高亮条件：所有筛选维度清空且搜索词为空 */
export function isLibraryAllActive(filters: LibraryFilterState, query: string): boolean {
  return countActiveFilters(filters) === 0 && query.trim() === '';
}

export interface LibraryFilterContext {
  ability: LanguageAbilitySnapshot;
  manifest?: LibraryManifest | null;
}

export function filterBooks(
  books: BookItem[],
  filters: LibraryFilterState,
  query: string,
  context: LibraryFilterContext
): BookItem[] {
  const q = query.trim().toLowerCase();
  return books.filter((book) => {
    if (filters.stage !== 'all' && book.stage !== filters.stage) return false;

    if (filters.match !== 'all') {
      const level = assessBookReadability(book.lexile, context.ability).level;
      if (filters.match === 'fluent' && level !== 'fluent') return false;
      if (filters.match === 'i_plus_1' && level !== 'i_plus_1') return false;
      if (filters.match === 'sweet' && level !== 'fluent' && level !== 'i_plus_1') return false;
    }

    if (filters.topic !== 'all' && !book.topics.includes(filters.topic)) return false;
    if (filters.status !== 'all' && book.status !== filters.status) return false;
    if (filters.series !== 'all' && book.series !== filters.series) return false;

    if (filters.availability !== 'all') {
      const hasPdf = Boolean(getBookPdfAsset(context.manifest, book.id));
      const availability = getBookAvailability(book, hasPdf);
      if (filters.availability === 'local' && !availability.localPdf) return false;
      if (filters.availability === 'owned' && !availability.owned) return false;
      if (filters.availability === 'missing' && !availability.missing) return false;
    }

    if (q) {
      const hay = [
        book.title,
        book.author ?? '',
        book.exactSearchTitle ?? '',
        book.series,
        formatBookLexile(book),
        book.highlightZh ?? '',
        book.personalNote ?? '',
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}
