import {
  createEmptyLibraryFilters,
  type LibraryFilterState,
  type LibrarySortKey,
} from './libraryFilters';

export type LibrarySubView = 'series' | 'books';

export interface LibraryViewSessionState {
  v: 1;
  subView: LibrarySubView;
  sortBy: LibrarySortKey;
  filters: LibraryFilterState;
  query: string;
  expandedSeries: string[];
  selectedBookId: string | null;
}

const VALID_SORT_KEYS = new Set<LibrarySortKey>([
  'recommended',
  'lexile_asc',
  'lexile_desc',
  'words_asc',
  'recent',
]);

export function libraryViewStorageKey(accountId: string | null | undefined): string {
  return `lexiscope:library-view:${accountId && accountId.trim() ? accountId.trim() : 'guest'}`;
}

export function createDefaultLibraryViewState(): LibraryViewSessionState {
  return {
    v: 1,
    subView: 'series',
    sortBy: 'recommended',
    filters: createEmptyLibraryFilters(),
    query: '',
    expandedSeries: [],
    selectedBookId: null,
  };
}

export function sanitizeLibraryViewState(raw: unknown): LibraryViewSessionState {
  const defaults = createDefaultLibraryViewState();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaults;
  const obj = raw as Record<string, unknown>;
  if (obj.v !== 1) return defaults;

  const subView: LibrarySubView = obj.subView === 'books' ? 'books' : 'series';
  const sortBy: LibrarySortKey =
    typeof obj.sortBy === 'string' && VALID_SORT_KEYS.has(obj.sortBy as LibrarySortKey)
      ? (obj.sortBy as LibrarySortKey)
      : 'recommended';
  const rawFilters =
    obj.filters && typeof obj.filters === 'object' && !Array.isArray(obj.filters)
      ? (obj.filters as Record<string, unknown>)
      : {};

  const filters: LibraryFilterState = {
    stage:
      rawFilters.stage === 0 || rawFilters.stage === 1 || rawFilters.stage === 2 || rawFilters.stage === 3
        ? rawFilters.stage
        : 'all',
    match:
      rawFilters.match === 'fluent' || rawFilters.match === 'i_plus_1' || rawFilters.match === 'sweet'
        ? rawFilters.match
        : 'all',
    series: typeof rawFilters.series === 'string' && rawFilters.series ? rawFilters.series : 'all',
    topic: typeof rawFilters.topic === 'string' && rawFilters.topic ? rawFilters.topic : 'all',
    status:
      rawFilters.status === 'want' ||
      rawFilters.status === 'reading' ||
      rawFilters.status === 'done' ||
      rawFilters.status === 'dropped'
        ? rawFilters.status
        : 'all',
    availability:
      rawFilters.availability === 'local' ||
      rawFilters.availability === 'owned' ||
      rawFilters.availability === 'missing'
        ? rawFilters.availability
        : 'all',
    hasAudio: rawFilters.hasAudio === true,
  };

  const query = typeof obj.query === 'string' ? obj.query : '';
  const expandedSeries = Array.isArray(obj.expandedSeries)
    ? Array.from(new Set(obj.expandedSeries.filter((s): s is string => typeof s === 'string' && s.length > 0)))
    : [];
  const selectedBookId =
    typeof obj.selectedBookId === 'string' && obj.selectedBookId.trim()
      ? obj.selectedBookId.trim()
      : null;

  return { v: 1, subView, sortBy, filters, query, expandedSeries, selectedBookId };
}

export function loadLibraryViewState(accountId: string | null | undefined): LibraryViewSessionState {
  if (typeof window === 'undefined') return createDefaultLibraryViewState();
  try {
    const raw = window.sessionStorage.getItem(libraryViewStorageKey(accountId));
    if (!raw) return createDefaultLibraryViewState();
    return sanitizeLibraryViewState(JSON.parse(raw));
  } catch {
    return createDefaultLibraryViewState();
  }
}

export function saveLibraryViewState(
  accountId: string | null | undefined,
  state: Omit<LibraryViewSessionState, 'v'>
): void {
  if (typeof window === 'undefined') return;
  try {
    const payload: LibraryViewSessionState = { v: 1, ...state };
    window.sessionStorage.setItem(libraryViewStorageKey(accountId), JSON.stringify(payload));
  } catch {
    // 忽略无痕模式或配额限制
  }
}
