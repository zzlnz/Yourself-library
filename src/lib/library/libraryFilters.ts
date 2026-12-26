import { formatBookLexile, getTopicMeta } from '@/data/rulesAndMilestones';
import type {
  BookItem,
  BookStatus,
  CustomTopicDef,
  LanguageAbilitySnapshot,
  Stage,
  TopicKey,
} from '@/types/lexiscope';
import { resolveBookAudioTrack, resolveBookMediaAvailability } from '@/lib/domain/bookActions';
import { assessBookReadability } from '@/lib/domain/ieltsEngine';
import type { LibraryManifest } from './libraryManifest';
import type { LocalMediaMeta } from '@/lib/media/localPdfStore';

export type LibraryMatchFilter = 'all' | 'fluent' | 'i_plus_1' | 'sweet';
export type LibraryAvailabilityFilter = 'all' | 'local' | 'owned' | 'missing';
export type LibrarySortKey = 'recommended' | 'lexile_asc' | 'lexile_desc' | 'words_asc' | 'recent';

export const LIBRARY_SORT_OPTIONS: Array<{ value: LibrarySortKey; label: string }> = [
  { value: 'recommended', label: '智能推荐' },
  { value: 'lexile_asc', label: '蓝思从低到高' },
  { value: 'lexile_desc', label: '蓝思从高到低' },
  { value: 'words_asc', label: '词数由少到多' },
  { value: 'recent', label: '最近更新' },
];

export interface LibraryFilterState {
  stage: 'all' | Stage;
  match: LibraryMatchFilter;
  series: string;
  topic: 'all' | TopicKey;
  status: 'all' | BookStatus;
  availability: LibraryAvailabilityFilter;
  hasAudio: boolean;
}

export function createEmptyLibraryFilters(): LibraryFilterState {
  return {
    stage: 'all',
    match: 'all',
    series: 'all',
    topic: 'all',
    status: 'all',
    availability: 'all',
    hasAudio: false,
  };
}

export function resetAllFilters(): LibraryFilterState {
  return createEmptyLibraryFilters();
}

/** 统计全部筛选维度（阶段、适配度、系列、主题、状态、可用性、含音频） */
export function countActiveFilters(filters: LibraryFilterState): number {
  return (
    (filters.stage !== 'all' ? 1 : 0) +
    (filters.match !== 'all' ? 1 : 0) +
    (filters.series !== 'all' ? 1 : 0) +
    (filters.topic !== 'all' ? 1 : 0) +
    (filters.status !== 'all' ? 1 : 0) +
    (filters.availability !== 'all' ? 1 : 0) +
    (filters.hasAudio ? 1 : 0)
  );
}

/** “全部”快筛高亮条件：所有筛选维度清空且搜索词为空 */
export function isLibraryAllActive(filters: LibraryFilterState, query: string): boolean {
  return countActiveFilters(filters) === 0 && query.trim() === '';
}

export interface LibraryFilterContext {
  ability: LanguageAbilitySnapshot;
  manifest?: LibraryManifest | null;
  localMediaItems?: Record<string, LocalMediaMeta>;
  customTopics?: CustomTopicDef[];
}

export function sortLibraryBooks(
  books: BookItem[],
  sortBy: LibrarySortKey,
  context?: Pick<LibraryFilterContext, 'ability'>
): BookItem[] {
  const list = [...books];
  if (sortBy === 'lexile_asc') {
    list.sort((a, b) => {
      if (a.lexile === null && b.lexile === null) return a.title.localeCompare(b.title);
      if (a.lexile === null) return 1;
      if (b.lexile === null) return -1;
      return a.lexile - b.lexile || a.title.localeCompare(b.title);
    });
    return list;
  }
  if (sortBy === 'lexile_desc') {
    list.sort((a, b) => {
      if (a.lexile === null && b.lexile === null) return a.title.localeCompare(b.title);
      if (a.lexile === null) return 1;
      if (b.lexile === null) return -1;
      return b.lexile - a.lexile || a.title.localeCompare(b.title);
    });
    return list;
  }
  if (sortBy === 'words_asc') {
    list.sort((a, b) => a.estimatedWords - b.estimatedWords || a.title.localeCompare(b.title));
    return list;
  }
  if (sortBy === 'recent') {
    list.sort((a, b) => b.updatedAt - a.updatedAt || a.title.localeCompare(b.title));
    return list;
  }
  // recommended：舒适区优先，其次按距目标蓝思距离
  if (context?.ability) {
    const target = context.ability.fvrTargetLexile;
    list.sort((a, b) => {
      const la = assessBookReadability(a.lexile, context.ability).level;
      const lb = assessBookReadability(b.lexile, context.ability).level;
      const rank = (lv: string) =>
        lv === 'fluent' ? 0 : lv === 'i_plus_1' ? 1 : lv === 'easy' ? 2 : lv === 'stretch' ? 3 : lv === 'unrated' ? 4 : 5;
      const diff = rank(la) - rank(lb);
      if (diff !== 0) return diff;
      const da = a.lexile !== null ? Math.abs(a.lexile - target) : Number.MAX_SAFE_INTEGER;
      const db = b.lexile !== null ? Math.abs(b.lexile - target) : Number.MAX_SAFE_INTEGER;
      return da - db || a.title.localeCompare(b.title);
    });
  }
  return list;
}

export function filterBooks(
  books: BookItem[],
  filters: LibraryFilterState,
  query: string,
  context: LibraryFilterContext
): BookItem[] {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const customTopics = context.customTopics ?? [];

  return books.filter((book) => {
    if (filters.stage !== 'all' && book.stage !== filters.stage) return false;

    if (filters.match !== 'all') {
      // 显式筛选 status === 'done' | 'dropped' 时尊重用户选择，否则默认排除归档书目，与快筛计数 100% 一致
      if (filters.status === 'all' && (book.status === 'done' || book.status === 'dropped')) {
        return false;
      }
      const level = assessBookReadability(book.lexile, context.ability).level;
      if (filters.match === 'fluent' && level !== 'fluent') return false;
      if (filters.match === 'i_plus_1' && level !== 'i_plus_1') return false;
      if (filters.match === 'sweet' && level !== 'fluent' && level !== 'i_plus_1') return false;
    }

    if (filters.topic !== 'all' && !book.topics.includes(filters.topic)) return false;
    if (filters.status !== 'all' && book.status !== filters.status) return false;
    if (filters.series !== 'all' && book.series !== filters.series) return false;

    if (filters.availability !== 'all') {
      const availability = resolveBookMediaAvailability(book, context.manifest, context.localMediaItems);
      if (filters.availability === 'local' && !availability.localPdf) return false;
      if (filters.availability === 'owned' && !availability.owned) return false;
      if (filters.availability === 'missing' && !availability.missing) return false;
    }

    if (filters.hasAudio) {
      if (!resolveBookAudioTrack(book, context.manifest, context.localMediaItems)) return false;
    }

    if (tokens.length > 0) {
      const topicLabels = book.topics
        .map((t) => {
          const meta = getTopicMeta(t, customTopics);
          return `${t} ${meta.label}`;
        })
        .join(' ');
      const hay = [
        book.title,
        book.author ?? '',
        book.exactSearchTitle ?? '',
        book.series,
        formatBookLexile(book),
        topicLabels,
        book.highlightZh ?? '',
        book.personalNote ?? '',
      ]
        .join(' ')
        .toLowerCase();
      if (!tokens.every((tok) => hay.includes(tok))) return false;
    }
    return true;
  });
}

/** 统一快筛胶囊计数（单次 O(N) 遍历，与点击快筛后 filterBooks 结果 100% 一致） */
export function countQuickFilterMatches(
  books: BookItem[],
  context: LibraryFilterContext
): { reading: number; sweet: number; readablePdf: number; hasAudio: number } {
  let reading = 0;
  let sweet = 0;
  let readablePdf = 0;
  let hasAudio = 0;

  for (let i = 0; i < books.length; i += 1) {
    const book = books[i];
    if (book.status === 'reading') {
      reading += 1;
    }
    if (book.status !== 'done' && book.status !== 'dropped') {
      const level = assessBookReadability(book.lexile, context.ability).level;
      if (level === 'fluent' || level === 'i_plus_1') {
        sweet += 1;
      }
    }
    if (resolveBookMediaAvailability(book, context.manifest, context.localMediaItems).localPdf) {
      readablePdf += 1;
    }
    if (resolveBookAudioTrack(book, context.manifest, context.localMediaItems)) {
      hasAudio += 1;
    }
  }

  return { reading, sweet, readablePdf, hasAudio };
}
