import { Suspense, lazy, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpDown,
  BookOpen,
  ChevronDown,
  Headphones,
  Layers,
  List,
  Pause,
  Play,
  Plus,
  Search,
  Settings2,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { useLocalAudioActions, useLocalAudioMeta } from '@/features/audio/LocalAudioProvider';
import { getAllTopics, getTopicMeta, STAGE_META } from '@/data/rulesAndMilestones';
import { extractKnownSeriesList } from '@/lib/catalog/aiBookPrompt';
import {
  resolveBookAudioTrack,
  resolveBookMediaAvailability,
  resolveBookPrimaryAction,
} from '@/lib/domain/bookActions';
import type { BookOverwriteUpdate } from '@/lib/catalog/bookImporter';
import { copyTextToClipboard } from '@/lib/utils/clipboard';
import { assessBookReadability } from '@/lib/domain/ieltsEngine';
import {
  LIBRARY_SORT_OPTIONS,
  countActiveFilters,
  countQuickFilterMatches,
  filterBooks,
  isLibraryAllActive,
  resetAllFilters,
  type LibraryFilterState,
  type LibrarySortKey,
} from '@/lib/library/libraryFilters';
import { getBookPdfAsset, toLibraryAssetUrl, useLibraryManifest } from '@/lib/library/libraryManifest';
import {
  loadLibraryViewState,
  saveLibraryViewState,
  type LibrarySubView,
} from '@/lib/library/libraryViewState';
import { useLocalMediaIndex } from '@/lib/media/localPdfStore';
import {
  getBooksGroupedBySeries,
  getGroupedLibraryBooks,
  getLanguageAbilitySnapshot,
} from '@/lib/domain/metrics';
import { canHandleLibraryArrowNavigation, documentHasOpenDialog, isEditableElement } from '@/lib/utils/modalLayer';
import { prefetchLibraryPdf } from '@/lib/media/pdfjs';
import { getBookReadingResumeSummary } from '@/lib/media/pdfReaderState';
import type {
  BookCloudAudioMeta,
  BookCloudPdfMeta,
  BookItem,
  BookStatus,
  LexiScopeState,
  LexilePrefix,
  LexileSource,
  RecommendedFormat,
  Stage,
  TopicKey,
} from '@/types/lexiscope';
import { BookCover } from '@/shared/components/BookCover';
import { BookDetailContent } from './BookDetailContent';
import { BookDetailDialog } from './BookDetailDialog';
import { LibraryBookRow } from './LibraryBookRow';
import { LibrarySeriesCard } from './LibrarySeriesCard';
import { NativeDialog } from '@/shared/components/NativeDialog';

const AddBooksDialog = lazy(() =>
  import('./AddBooksDialog').then((m) => ({ default: m.AddBooksDialog }))
);
const BookModal = lazy(() =>
  import('./BookModal').then((m) => ({ default: m.BookModal }))
);

interface LibraryViewProps {
  state: LexiScopeState;
  accountId?: string | null;
  isLoggedIn?: boolean;
  onStartReading: (bookId: string) => void;
  onOpenReader: (bookId: string) => void;
  focusBookId?: string | null;
  onFocusBookHandled?: () => void;
  onDecrementCompleted: (bookId: string) => void;
  onRevertDone: (bookId: string, targetStatus: 'reading' | 'want') => void;
  onReturnToWant: (bookId: string) => void;
  onCancelReread: (bookId: string) => void;
  onToggleAcquired: (bookId: string) => void;
  onMarkDone: (bookId: string, note?: string) => void;
  onDropBook: (bookId: string) => void;
  onUpdateNote: (bookId: string, note: string) => void;
  onSaveBook: (payload: {
    id?: string;
    title: string;
    author?: string;
    exactSearchTitle?: string;
    series: string;
    stage: Stage;
    lexile: number | null;
    lexilePrefix?: LexilePrefix;
    lexileLabel?: string;
    lexileSource?: LexileSource;
    topics: TopicKey[];
    estimatedWords: number;
    recommendedFormat?: RecommendedFormat;
    highlightZh?: string;
    status: BookStatus;
    progressPercent: number;
    completedCount?: number;
    isAcquired: boolean;
    formatNote?: string;
    personalNote?: string;
  }) => void;
  onBatchImportBooks: (books: BookItem[], overwriteUpdates?: BookOverwriteUpdate[]) => void;
  onUpdateBookCloudMedia?: (
    bookId: string,
    patch: { cloudPdf?: BookCloudPdfMeta | null; cloudAudio?: BookCloudAudioMeta | null }
  ) => void;
  onOpenManager: () => void;
  onOpenPromptConfig?: () => void;
  onNotify: (msg: string) => void;
}

const STATUS_LABEL_MAP: Record<BookStatus, string> = {
  want: '待读',
  reading: '在读',
  done: '已读完',
  dropped: '已放下',
};

const MATCH_LABEL_MAP = {
  fluent: '通畅阅读区',
  i_plus_1: '黄金 i+1 区',
  sweet: '适合我',
} as const;

const AVAIL_LABEL_MAP = {
  local: '可直读 PDF',
  owned: '已有外部文件',
  missing: '待获取',
} as const;

export function LibraryView({
  state,
  accountId = null,
  isLoggedIn = false,
  onStartReading,
  onOpenReader,
  focusBookId,
  onFocusBookHandled,
  onDecrementCompleted,
  onRevertDone,
  onReturnToWant,
  onCancelReread,
  onToggleAcquired,
  onMarkDone,
  onDropBook,
  onUpdateNote,
  onSaveBook,
  onBatchImportBooks,
  onUpdateBookCloudMedia,
  onOpenManager,
  onOpenPromptConfig,
  onNotify,
}: LibraryViewProps) {
  const initialSession = useMemo(() => loadLibraryViewState(accountId), [accountId]);

  const [subView, setSubView] = useState<LibrarySubView>(initialSession.subView);
  const [sortBy, setSortBy] = useState<LibrarySortKey>(initialSession.sortBy);
  const [filters, setFilters] = useState<LibraryFilterState>(initialSession.filters);
  const [filterDraft, setFilterDraft] = useState<LibraryFilterState | null>(null);
  const filterOpen = filterDraft !== null;
  const [query, setQuery] = useState(initialSession.query);
  const deferredQuery = useDeferredValue(query);
  const [expandedSeries, setExpandedSeries] = useState<Set<string>>(() => new Set(initialSession.expandedSeries));
  const [manuallyCollapsed, setManuallyCollapsed] = useState<Set<string>>(() => new Set());
  const [selectedBookId, setSelectedBookId] = useState<string | null>(initialSession.selectedBookId);

  const [addOpen, setAddOpen] = useState(false);
  const [mobileDetailBookId, setMobileDetailBookId] = useState<string | null>(null);
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [editingBook, setEditingBook] = useState<BookItem | null>(null);
  const [copiedSeries, setCopiedSeries] = useState<string | null>(null);
  const [statusAnnouncement, setStatusAnnouncement] = useState('');

  const containerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const suppressSlashUntilRef = useRef(0);
  const prevSubViewRef = useRef<LibrarySubView>(initialSession.subView);
  const preserveSelectionRef = useRef(false);
  const userClickedSelectionRef = useRef(false);
  const rowRefs = useRef<Map<string, HTMLElement>>(new Map());
  const registerRowRef = useCallback((bookId: string, el: HTMLElement | null) => {
    if (el) rowRefs.current.set(bookId, el);
    else rowRefs.current.delete(bookId);
  }, []);

  const { manifest: libraryManifest } = useLibraryManifest();
  const { items: localMediaItems } = useLocalMediaIndex();
  const { currentTrack, isPlaying } = useLocalAudioMeta();
  const { toggle: toggleAudio } = useLocalAudioActions();
  const playingTrackId = isPlaying ? (currentTrack?.id ?? null) : null;

  const ability = useMemo(() => getLanguageAbilitySnapshot(state), [state]);
  const knownSeries = useMemo(() => extractKnownSeriesList(state.books), [state.books]);

  const filterContext = useMemo(
    () => ({
      ability,
      manifest: libraryManifest,
      localMediaItems,
      customTopics: state.customTopics,
    }),
    [ability, libraryManifest, localMediaItems, state.customTopics]
  );

  // 快筛数字与实际筛选结果 100% 一致
  const quickCounts = useMemo(
    () => countQuickFilterMatches(state.books, filterContext),
    [state.books, filterContext]
  );

  const filteredBooks = useMemo(
    () => filterBooks(state.books, filters, deferredQuery, filterContext),
    [state.books, filters, deferredQuery, filterContext]
  );

  const activeFilterCount = countActiveFilters(filters);
  const allQuickActive = isLibraryAllActive(filters, query);

  const allSeriesOptions = useMemo(() => {
    const set = new Set(state.books.map((b) => b.series).filter(Boolean));
    if (filters.series !== 'all') set.add(filters.series);
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }, [state.books, filters.series]);

  const grouped = useMemo(
    () =>
      getGroupedLibraryBooks(filteredBooks, ability.fvrTargetLexile, {
        isReadablePdf: (book) => resolveBookMediaAvailability(book, libraryManifest, localMediaItems).localPdf,
        sortBy,
      }),
    [filteredBooks, ability.fvrTargetLexile, libraryManifest, localMediaItems, sortBy]
  );

  const seriesGrouped = useMemo(
    () =>
      getBooksGroupedBySeries(filteredBooks, state.books, {
        includeDoneAndDroppedInSeries: filters.status === 'done' || filters.status === 'dropped',
        isReadable: (book) => resolveBookMediaAvailability(book, libraryManifest, localMediaItems).readableNow,
        isLocalPdf: (book) => resolveBookMediaAvailability(book, libraryManifest, localMediaItems).localPdf,
        hasAudio: (book) => Boolean(resolveBookAudioTrack(book, libraryManifest, localMediaItems)),
        isSweetSpot: (book) => {
          if (book.status === 'done' || book.status === 'dropped') return false;
          const lv = assessBookReadability(book.lexile, ability).level;
          return lv === 'fluent' || lv === 'i_plus_1';
        },
        sortBy,
      }),
    [filteredBooks, state.books, filters.status, libraryManifest, localMediaItems, ability, sortBy]
  );

  // 会话持久化（切去今日/有声/进度再切回书库完整保留）
  useEffect(() => {
    saveLibraryViewState(accountId, {
      subView,
      sortBy,
      filters,
      query,
      expandedSeries: Array.from(expandedSeries),
      selectedBookId,
    });
  }, [accountId, subView, sortBy, filters, query, expandedSeries, selectedBookId]);

  const draftPreviewCount = useMemo(() => {
    if (!filterDraft) return 0;
    return filterBooks(state.books, filterDraft, deferredQuery, filterContext).length;
  }, [filterDraft, state.books, deferredQuery, filterContext]);

  const isAutoExpandSeries =
    Boolean(deferredQuery.trim()) || activeFilterCount > 0 || seriesGrouped.seriesGroups.length <= 2;

  const isSeriesExpanded = useCallback(
    (seriesName: string) => {
      if (isAutoExpandSeries) return !manuallyCollapsed.has(seriesName);
      return expandedSeries.has(seriesName);
    },
    [isAutoExpandSeries, manuallyCollapsed, expandedSeries]
  );

  // 切换筛选条件时清空手动折叠覆盖，确保搜索/筛选自动展开结果
  const prevFilterSigRef = useRef(JSON.stringify({ query: deferredQuery, filters, sortBy }));
  const filterOrSortChangedRef = useRef(false);
  useEffect(() => {
    const sig = JSON.stringify({ query: deferredQuery, filters, sortBy });
    if (prevFilterSigRef.current !== sig) {
      prevFilterSigRef.current = sig;
      filterOrSortChangedRef.current = true;
      setManuallyCollapsed(new Set());
    }
  }, [deferredQuery, filters, sortBy]);

  // 排序/筛选变更后单次播报结果（遵守 role="status" 无障碍最佳实践）
  useEffect(() => {
    const sortLabel = LIBRARY_SORT_OPTIONS.find((o) => o.value === sortBy)?.label ?? '智能推荐';
    setStatusAnnouncement(`已按${sortLabel}显示，共 ${filteredBooks.length} 本书`);
  }, [sortBy, filteredBooks.length]);

  const toggleSeriesGroup = useCallback(
    (seriesName: string) => {
      if (isAutoExpandSeries) {
        setManuallyCollapsed((prev) => {
          const next = new Set(prev);
          if (next.has(seriesName)) next.delete(seriesName);
          else next.add(seriesName);
          return next;
        });
      } else {
        setExpandedSeries((prev) => {
          const next = new Set(prev);
          if (next.has(seriesName)) next.delete(seriesName);
          else next.add(seriesName);
          return next;
        });
      }
    },
    [isAutoExpandSeries]
  );

  const handleFocusSeries = useCallback((seriesName: string) => {
    setFilters((prev) => ({ ...prev, series: seriesName }));
    setSubView('books');
  }, []);

  const allVisibleSeriesExpanded =
    seriesGrouped.seriesGroups.length > 0 &&
    seriesGrouped.seriesGroups.every((g) => isSeriesExpanded(g.series));

  const toggleAllSeriesGroups = () => {
    if (allVisibleSeriesExpanded) {
      if (isAutoExpandSeries) {
        setManuallyCollapsed(new Set(seriesGrouped.seriesGroups.map((g) => g.series)));
      } else {
        setExpandedSeries(new Set());
      }
    } else if (isAutoExpandSeries) {
      setManuallyCollapsed(new Set());
    } else {
      setExpandedSeries(new Set(seriesGrouped.seriesGroups.map((g) => g.series)));
    }
  };

  // 键盘切书顺序
  const flatOrder = useMemo(() => {
    if (subView === 'books') {
      return [...grouped.reading, ...grouped.readyToRead, ...grouped.explore, ...grouped.done, ...grouped.dropped];
    }
    const visibleFromSeries: BookItem[] = [];
    for (const g of seriesGrouped.seriesGroups) {
      const expanded = isAutoExpandSeries ? !manuallyCollapsed.has(g.series) : expandedSeries.has(g.series);
      if (expanded) visibleFromSeries.push(...g.books);
    }
    if (
      seriesGrouped.reading.length === 0 &&
      visibleFromSeries.length === 0 &&
      seriesGrouped.seriesGroups.length > 0 &&
      seriesGrouped.seriesGroups[0].books.length > 0
    ) {
      visibleFromSeries.push(seriesGrouped.seriesGroups[0].books[0]);
    }
    return [...seriesGrouped.reading, ...visibleFromSeries, ...seriesGrouped.done, ...seriesGrouped.dropped];
  }, [subView, grouped, seriesGrouped, isAutoExpandSeries, manuallyCollapsed, expandedSeries]);

  useEffect(() => {
    const subViewChanged = prevSubViewRef.current !== subView;
    prevSubViewRef.current = subView;
    const filterOrSortChanged = filterOrSortChangedRef.current;
    filterOrSortChangedRef.current = false;

    if (flatOrder.length === 0) {
      userClickedSelectionRef.current = false;
      preserveSelectionRef.current = false;
      setSelectedBookId(null);
      return;
    }

    if (preserveSelectionRef.current) {
      preserveSelectionRef.current = false;
      if (selectedBookId && flatOrder.some((b) => b.id === selectedBookId)) {
        return;
      }
    }

    if (!selectedBookId || !flatOrder.some((b) => b.id === selectedBookId)) {
      userClickedSelectionRef.current = false;
      setSelectedBookId(flatOrder[0].id);
      return;
    }

    if (subViewChanged) {
      if (subView === 'books') {
        const isAtTopOfFlat =
          selectedBookId === flatOrder[0].id ||
          grouped.reading.some((b) => b.id === selectedBookId);
        if (!isAtTopOfFlat) {
          userClickedSelectionRef.current = false;
          setSelectedBookId(flatOrder[0].id);
        }
      } else {
        const isVisibleInSeries =
          seriesGrouped.reading.some((b) => b.id === selectedBookId) ||
          seriesGrouped.seriesGroups.some(
            (g) => isSeriesExpanded(g.series) && g.books.some((b) => b.id === selectedBookId)
          ) ||
          (filters.status === 'done' && seriesGrouped.done.some((b) => b.id === selectedBookId)) ||
          (filters.status === 'dropped' && seriesGrouped.dropped.some((b) => b.id === selectedBookId));
        if (!isVisibleInSeries) {
          userClickedSelectionRef.current = false;
          setSelectedBookId(flatOrder[0].id);
        }
      }
      return;
    }

    if (filterOrSortChanged && !userClickedSelectionRef.current && selectedBookId !== flatOrder[0].id) {
      setSelectedBookId(flatOrder[0].id);
    }
  }, [flatOrder, selectedBookId, subView, grouped.reading, seriesGrouped, isSeriesExpanded, filters.status]);

  // 桌面端选中内置 PDF 后 400ms 静默预热至内存 LRU
  useEffect(() => {
    if (!selectedBookId || typeof window === 'undefined' || window.innerWidth < 1024) return;
    const asset = getBookPdfAsset(libraryManifest, selectedBookId);
    if (!asset?.pdf) return;
    const timer = window.setTimeout(() => {
      prefetchLibraryPdf(toLibraryAssetUrl(asset.pdf));
    }, 400);
    return () => window.clearTimeout(timer);
  }, [selectedBookId, libraryManifest]);

  // 命令面板定位某本书
  useEffect(() => {
    if (!focusBookId) return;
    const target = state.books.find((b) => b.id === focusBookId);
    if (target) {
      preserveSelectionRef.current = true;
      userClickedSelectionRef.current = true;
      setSubView('books');
      setFilters(resetAllFilters());
      setQuery('');
      setSelectedBookId(target.id);
      if (typeof window !== 'undefined' && window.innerWidth < 1024) {
        setMobileDetailBookId(target.id);
      }
    }
    onFocusBookHandled?.();
  }, [focusBookId, state.books, onFocusBookHandled]);

  const selectedBook = useMemo(
    () => (selectedBookId ? state.books.find((b) => b.id === selectedBookId) ?? null : null),
    [selectedBookId, state.books]
  );

  const mobileDetailBook = useMemo(
    () => (mobileDetailBookId ? state.books.find((b) => b.id === mobileDetailBookId) ?? null : null),
    [mobileDetailBookId, state.books]
  );

  // 顶部「继续阅读」条：取主读/最新在读书
  const continueBook = useMemo(() => {
    const reading = state.books.filter((b) => b.status === 'reading');
    if (reading.length === 0) return null;
    reading.sort((a, b) => {
      if (Boolean(a.isPinned) !== Boolean(b.isPinned)) return a.isPinned ? -1 : 1;
      return b.updatedAt - a.updatedAt;
    });
    return reading[0];
  }, [state.books]);

  const continueResume = continueBook
    ? getBookReadingResumeSummary(continueBook.id, continueBook.progressPercent)
    : null;
  const continueAudio = continueBook
    ? resolveBookAudioTrack(continueBook, libraryManifest, localMediaItems)
    : null;
  const continueAvail = continueBook
    ? resolveBookMediaAvailability(continueBook, libraryManifest, localMediaItems)
    : null;
  const continueAction =
    continueBook && continueAvail ? resolveBookPrimaryAction(continueBook, continueAvail.localPdf) : null;
  const isContinueAudioPlaying = Boolean(continueAudio && currentTrack?.id === continueAudio.id && isPlaying);

  // 全键盘闭环：/ 聚焦搜索、↑↓/kj 切书滚入视野、Enter 直开、e 编辑
  useEffect(() => {
    if (filterOpen || editModalOpen || addOpen || mobileDetailBookId) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (documentHasOpenDialog()) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest?.('[role="menu"]')) return;

      // 搜索框内 Esc：立即清空并把焦点移回容器（彻底脱焦）
      if (e.key === 'Escape' && target === searchInputRef.current) {
        e.preventDefault();
        e.stopPropagation();
        setQuery('');
        const input = searchInputRef.current;
        if (input) {
          input.blur();
        }
        containerRef.current?.focus({ preventScroll: true });
        return;
      }

      if (e.key === '/' && !isEditableElement(target)) {
        e.preventDefault();
        e.stopPropagation();
        suppressSlashUntilRef.current = Date.now() + 250;
        const input = searchInputRef.current;
        if (input) {
          input.focus();
          input.select();
        }
        return;
      }

      if (
        !canHandleLibraryArrowNavigation({
          hasOpenDialog: false,
          flatOrderLength: flatOrder.length,
          target,
        })
      ) {
        return;
      }

      if (e.key === 'ArrowDown' || e.key === 'j' || e.key === 'ArrowUp' || e.key === 'k') {
        e.preventDefault();
        e.stopPropagation();
        const isDown = e.key === 'ArrowDown' || e.key === 'j';
        const curIdx = flatOrder.findIndex((b) => b.id === selectedBookId);
        const nextIdx = isDown
          ? (curIdx + 1) % flatOrder.length
          : (curIdx - 1 + flatOrder.length) % flatOrder.length;
        const nextId = flatOrder[nextIdx].id;
        userClickedSelectionRef.current = true;
        setSelectedBookId(nextId);
        const el = rowRefs.current.get(nextId);
        if (el && typeof el.scrollIntoView === 'function') {
          el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
        return;
      }

      if (e.key === 'Enter' && selectedBook) {
        const isButton = target?.tagName === 'BUTTON' || target?.tagName === 'A' || target?.tagName === 'SUMMARY';
        if (isButton) return;
        const avail = resolveBookMediaAvailability(selectedBook, libraryManifest, localMediaItems);
        const action = resolveBookPrimaryAction(selectedBook, avail.localPdf);
        if (action.isStatic) return;
        e.preventDefault();
        e.stopPropagation();
        const targetBookId = selectedBook.id;
        // 延迟一拍打开阅读器，避免同一次 Enter 触发刚挂载 dialog 内按钮的误点击
        window.setTimeout(() => {
          if (action.opensReader) onOpenReader(targetBookId);
          else onStartReading(targetBookId);
        }, 0);
        return;
      }

      if (e.key.toLowerCase() === 'e' && !e.metaKey && !e.ctrlKey && !e.altKey && selectedBook) {
        e.preventDefault();
        e.stopPropagation();
        setEditingBook(selectedBook);
        setEditModalOpen(true);
      }
    };

    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', handleKeyDown, { capture: true });
  }, [
    filterOpen,
    editModalOpen,
    addOpen,
    mobileDetailBookId,
    flatOrder,
    selectedBookId,
    selectedBook,
    libraryManifest,
    localMediaItems,
    onOpenReader,
    onStartReading,
  ]);

  const copySeriesKeyword = useCallback(
    async (series: string, keyword: string) => {
      const ok = await copyTextToClipboard(keyword);
      if (ok) {
        setCopiedSeries(series);
        window.setTimeout(() => setCopiedSeries(null), 1800);
      } else if (typeof window !== 'undefined') {
        window.prompt('当前浏览器限制自动复制，请长按全选复制：', keyword);
      }
    },
    []
  );

  const handleSelectBook = useCallback((book: BookItem) => {
    userClickedSelectionRef.current = true;
    setSelectedBookId(book.id);
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      setMobileDetailBookId(book.id);
    }
  }, []);

  const handleEditBook = useCallback((book: BookItem) => {
    setEditingBook(book);
    setEditModalOpen(true);
  }, []);

  const handleApplyAiMeta = useCallback(
    (bookId: string, patch: Partial<BookItem>) => {
      const target = state.books.find((b) => b.id === bookId);
      if (!target) return;
      onSaveBook({
        id: target.id,
        title: patch.title ?? target.title,
        author: patch.author ?? target.author,
        exactSearchTitle: patch.exactSearchTitle ?? target.exactSearchTitle,
        series: patch.series ?? target.series,
        stage: patch.stage ?? target.stage,
        lexile: patch.lexile !== undefined ? patch.lexile : target.lexile,
        lexilePrefix: patch.lexilePrefix ?? target.lexilePrefix,
        lexileLabel: patch.lexileLabel ?? target.lexileLabel,
        lexileSource: patch.lexileSource ?? target.lexileSource,
        topics: patch.topics ?? target.topics,
        estimatedWords: patch.estimatedWords ?? target.estimatedWords,
        recommendedFormat: patch.recommendedFormat ?? target.recommendedFormat,
        highlightZh: patch.highlightZh ?? target.highlightZh,
        status: target.status,
        progressPercent: target.progressPercent,
        completedCount: target.completedCount,
        isAcquired: Boolean(target.isAcquired),
        formatNote: target.formatNote,
        personalNote: target.personalNote,
      });
    },
    [state.books, onSaveBook]
  );

  const activeChips = useMemo(() => {
    const chips: Array<{ key: string; label: string; clear: () => void }> = [];
    if (filters.stage !== 'all') {
      chips.push({
        key: 'stage',
        label: `阶段：${STAGE_META[filters.stage].badge}`,
        clear: () => setFilters((p) => ({ ...p, stage: 'all' })),
      });
    }
    if (filters.match !== 'all') {
      chips.push({
        key: 'match',
        label: `适配：${MATCH_LABEL_MAP[filters.match]}`,
        clear: () => setFilters((p) => ({ ...p, match: 'all' })),
      });
    }
    if (filters.availability !== 'all') {
      chips.push({
        key: 'availability',
        label: `来源：${AVAIL_LABEL_MAP[filters.availability]}`,
        clear: () => setFilters((p) => ({ ...p, availability: 'all' })),
      });
    }
    if (filters.hasAudio) {
      chips.push({
        key: 'hasAudio',
        label: '含配套音频',
        clear: () => setFilters((p) => ({ ...p, hasAudio: false })),
      });
    }
    if (filters.status !== 'all') {
      chips.push({
        key: 'status',
        label: `状态：${STATUS_LABEL_MAP[filters.status]}`,
        clear: () => setFilters((p) => ({ ...p, status: 'all' })),
      });
    }
    if (filters.topic !== 'all') {
      chips.push({
        key: 'topic',
        label: `主题：${getTopicMeta(filters.topic, state.customTopics).label}`,
        clear: () => setFilters((p) => ({ ...p, topic: 'all' })),
      });
    }
    if (filters.series !== 'all') {
      chips.push({
        key: 'series',
        label: `系列：${filters.series}`,
        clear: () => setFilters((p) => ({ ...p, series: 'all' })),
      });
    }
    if (query.trim()) {
      chips.push({
        key: 'query',
        label: `关键词：${query.trim()}`,
        clear: () => setQuery(''),
      });
    }
    return chips;
  }, [filters, query, state.customTopics]);

  const renderRow = (book: BookItem, hideSeries = false) => {
    const isRowAudioPlaying = Boolean(
      playingTrackId &&
        resolveBookAudioTrack(book, libraryManifest, localMediaItems)?.id === playingTrackId
    );
    return (
      <LibraryBookRow
        key={book.id}
        book={book}
        isSelected={selectedBookId === book.id}
        isAudioPlaying={isRowAudioPlaying}
        hideSeries={hideSeries}
        customTopics={state.customTopics}
        ability={ability}
        manifest={libraryManifest}
        localMediaItems={localMediaItems}
        onRegisterRef={registerRowRef}
        onSelect={handleSelectBook}
        onStartReading={onStartReading}
        onOpenReader={onOpenReader}
        onMarkDone={onMarkDone}
        onDropBook={onDropBook}
        onReturnToWant={onReturnToWant}
        onEdit={handleEditBook}
      />
    );
  };

  const openFilterDialog = () => setFilterDraft({ ...filters });
  const closeFilterDialog = () => setFilterDraft(null);
  const updateFilterDraft = (patch: Partial<LibraryFilterState>) =>
    setFilterDraft((prev) => (prev ? { ...prev, ...patch } : prev));
  const applyFilterDraft = () => {
    if (!filterDraft) return;
    setFilters(filterDraft);
    setFilterDraft(null);
  };

  return (
    <div ref={containerRef} tabIndex={-1} className="space-y-3.5 sm:space-y-4 pb-12 outline-none">
      <p role="status" className="visually-hidden">
        {statusAnnouncement}
      </p>

      {/* 顶栏：紧凑 1 行 · 零删除按钮 · 移动端圆形图标钮 */}
      <header className="flex items-center justify-between gap-3">
        <div className="flex items-baseline gap-2.5 min-w-0">
          <h1 className="page-title shrink-0">自由书库</h1>
          <span
            className="text-xs sm:text-sm tabular-nums font-medium truncate"
            style={{ color: 'var(--text-tertiary)' }}
          >
            {state.books.length} 本 · {ability.abilityLexile}L
          </span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenManager}
            aria-label="打开书库管理"
            title="书库管理：云端文件 / 批量整理 / 仓库重装 / 回收站"
            className="w-9 h-9 sm:w-auto sm:h-9 sm:px-3.5 rounded-full text-xs font-medium inline-flex items-center justify-center gap-1.5 editorial-subtle cursor-pointer hover:opacity-85 transition-opacity"
            style={{ color: 'var(--text-secondary)' }}
          >
            <Settings2 className="w-4 h-4 sm:w-3.5 sm:h-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">书库管理</span>
          </button>
          <button
            type="button"
            onClick={() => setAddOpen(true)}
            aria-label="添加书本"
            className="w-9 h-9 sm:w-auto sm:h-9 sm:px-4 rounded-full text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-transform active:scale-[0.98]"
            style={{ backgroundColor: 'var(--accent-gold-bright)', color: 'var(--text-on-gold)' }}
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span className="hidden sm:inline">添加书本</span>
          </button>
        </div>
      </header>

      {/* 搜索、排序与视图切换工具栏 */}
      <div className="space-y-2.5">
        <div className="flex flex-col sm:flex-row sm:items-center gap-2">
          <div className="relative flex-1 min-w-0">
            <Search
              className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{ color: 'var(--text-tertiary)' }}
              aria-hidden="true"
            />
            <input
              ref={searchInputRef}
              type="text"
              name="library-search"
              aria-label="搜索书名、作者、系列或主题"
              autoComplete="off"
              value={query}
              onChange={(e) => {
                let nextVal = e.target.value;
                if (Date.now() < suppressSlashUntilRef.current && nextVal.startsWith('/')) {
                  nextVal = nextVal.slice(1);
                }
                setQuery(nextVal);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setQuery('');
                  e.currentTarget.blur();
                  containerRef.current?.focus({ preventScroll: true });
                }
              }}
              placeholder="搜书名、作者、系列或主题…"
              className="w-full min-h-[40px] pl-10 pr-10 rounded-xl text-[13.5px] sm:text-sm editorial-subtle transition-colors"
            />
            <div className="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center gap-1">
              {query ? (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label="清空搜索词"
                  className="p-1 rounded-full cursor-pointer"
                  style={{ color: 'var(--text-tertiary)' }}
                >
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              ) : (
                <kbd
                  className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono-num"
                  style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-tertiary)' }}
                >
                  /
                </kbd>
              )}
            </div>
          </div>

          <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0">
            {/* 跨平台 pixel-perfect 居中排序控件：视觉层绝对居中，透明原生 select 保留完整无障碍与系统滚轮 */}
            <div className="relative inline-flex items-center shrink-0 rounded-xl focus-within:ring-2 focus-within:ring-[var(--accent-ocean)] focus-within:ring-offset-1">
              <div
                aria-hidden="true"
                className="min-h-[38px] sm:min-h-[40px] px-3 rounded-xl text-xs font-medium editorial-subtle inline-flex items-center gap-1.5 whitespace-nowrap pointer-events-none"
                style={{ color: 'var(--text-primary)' }}
              >
                <ArrowUpDown className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-tertiary)' }} />
                <span>{LIBRARY_SORT_OPTIONS.find((opt) => opt.value === sortBy)?.label ?? '智能推荐'}</span>
                <ChevronDown className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-tertiary)' }} />
              </div>
              <select
                name="library-sort"
                aria-label="排序方式"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as LibrarySortKey)}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
              >
                {LIBRARY_SORT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="inline-flex items-center p-1 rounded-xl editorial-subtle shrink-0">
              <button
                type="button"
                onClick={() => setSubView('series')}
                aria-pressed={subView === 'series'}
                title="按系列折叠视图"
                className="min-h-[30px] sm:min-h-[32px] px-2.5 rounded-lg text-xs font-medium inline-flex items-center gap-1 cursor-pointer transition-[background-color,color,box-shadow] duration-150"
                style={
                  subView === 'series'
                    ? {
                        backgroundColor: 'var(--bg-surface)',
                        color: 'var(--text-primary)',
                        boxShadow: '0 1px 2px rgba(0, 0, 0, 0.08)',
                      }
                    : { color: 'var(--text-tertiary)' }
                }
              >
                <Layers className="w-3.5 h-3.5" aria-hidden="true" />
                <span>系列</span>
              </button>
              <button
                type="button"
                onClick={() => setSubView('books')}
                aria-pressed={subView === 'books'}
                title="按行动平铺视图"
                className="min-h-[30px] sm:min-h-[32px] px-2.5 rounded-lg text-xs font-medium inline-flex items-center gap-1 cursor-pointer transition-[background-color,color,box-shadow] duration-150"
                style={
                  subView === 'books'
                    ? {
                        backgroundColor: 'var(--bg-surface)',
                        color: 'var(--text-primary)',
                        boxShadow: '0 1px 2px rgba(0, 0, 0, 0.08)',
                      }
                    : { color: 'var(--text-tertiary)' }
                }
              >
                <List className="w-3.5 h-3.5" aria-hidden="true" />
                <span>平铺</span>
              </button>
            </div>
          </div>
        </div>

        {/* 快筛胶囊栏（精选高频 5 项，390px 手机一屏全览不截断；「可直读 PDF」保留于筛选弹窗） */}
        <div className="flex items-center gap-1 sm:gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
          <button
            type="button"
            onClick={() => {
              setFilters(resetAllFilters());
              setQuery('');
            }}
            className="shrink-0 min-h-[32px] px-2.5 sm:px-3 rounded-full text-xs font-semibold cursor-pointer inline-flex items-center gap-1 transition-[background-color,color,box-shadow] duration-150"
            style={
              allQuickActive
                ? { backgroundColor: 'var(--text-primary)', color: 'var(--bg-surface)' }
                : { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }
            }
          >
            <span>全部</span>
            <span className="tabular-nums opacity-75 text-[11px]">{state.books.length}</span>
          </button>

          <button
            type="button"
            onClick={() =>
              setFilters((p) => ({ ...p, status: p.status === 'reading' ? 'all' : 'reading' }))
            }
            className="shrink-0 min-h-[32px] px-2.5 sm:px-3 rounded-full text-xs font-medium cursor-pointer inline-flex items-center gap-1 transition-[background-color,color,box-shadow] duration-150"
            style={
              filters.status === 'reading'
                ? {
                    backgroundColor: 'var(--accent-gold-soft)',
                    color: 'var(--accent-gold)',
                    boxShadow: 'inset 0 0 0 1px var(--accent-gold)',
                  }
                : { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }
            }
          >
            <span>在读</span>
            <span className="tabular-nums opacity-75 text-[11px]">{quickCounts.reading}</span>
          </button>

          <button
            type="button"
            onClick={() =>
              setFilters((p) => ({ ...p, match: p.match === 'sweet' ? 'all' : 'sweet' }))
            }
            className="shrink-0 min-h-[32px] px-2.5 sm:px-3 rounded-full text-xs font-medium cursor-pointer inline-flex items-center gap-1 transition-[background-color,color,box-shadow] duration-150"
            style={
              filters.match === 'sweet'
                ? {
                    backgroundColor: 'var(--accent-emerald-soft)',
                    color: 'var(--accent-emerald)',
                    boxShadow: 'inset 0 0 0 1px var(--accent-emerald)',
                  }
                : { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }
            }
          >
            <span>适合我</span>
            <span className="tabular-nums opacity-75 text-[11px]">{quickCounts.sweet}</span>
          </button>

          <button
            type="button"
            onClick={() => setFilters((p) => ({ ...p, hasAudio: !p.hasAudio }))}
            className="shrink-0 min-h-[32px] px-2.5 sm:px-3 rounded-full text-xs font-medium inline-flex items-center gap-1 cursor-pointer transition-[background-color,color,box-shadow] duration-150"
            style={
              filters.hasAudio
                ? {
                    backgroundColor: 'var(--accent-ocean-soft)',
                    color: 'var(--accent-ocean)',
                    boxShadow: 'inset 0 0 0 1px var(--accent-ocean)',
                  }
                : { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }
            }
          >
            <Headphones className="w-3 h-3 shrink-0" aria-hidden="true" />
            <span>
              <span className="hidden sm:inline">含</span>音频
            </span>
            <span className="tabular-nums opacity-75 text-[11px]">{quickCounts.hasAudio}</span>
          </button>

          <button
            type="button"
            onClick={openFilterDialog}
            className="shrink-0 min-h-[32px] px-2.5 sm:px-3 rounded-full text-xs font-medium inline-flex items-center gap-1 cursor-pointer editorial-subtle transition-[color,border-color] duration-150"
            style={
              activeFilterCount > 0
                ? { color: 'var(--accent-ocean)', borderColor: 'var(--accent-ocean-ring)' }
                : { color: 'var(--text-secondary)' }
            }
          >
            <SlidersHorizontal className="w-3 h-3 shrink-0" aria-hidden="true" />
            <span>筛选</span>
            {activeFilterCount > 0 && (
              <span className="tabular-nums text-[11px] font-semibold">{activeFilterCount}</span>
            )}
          </button>
        </div>

        {/* 仅在搜索或筛选激活时按需显示紧凑续读条，避免默认首屏重复展示正在读书 */}
        {continueBook && continueAction && (query.trim() || activeFilterCount > 0) && (
          <section
            className="rounded-2xl border px-3.5 py-2 flex items-center justify-between gap-2.5"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-hairline)',
            }}
            aria-label="继续阅读"
          >
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              <BookCover book={continueBook} customTopics={state.customTopics} size="sm" className="w-7 shrink-0" />
              <div className="min-w-0 flex-1 flex items-center gap-2">
                <span className="text-[11px] font-semibold shrink-0" style={{ color: 'var(--accent-gold)' }}>
                  续读
                </span>
                <span className="font-editorial text-[13.5px] font-semibold truncate">
                  {continueBook.title}
                </span>
                <span
                  className="hidden sm:inline shrink-0 text-[11px] tabular-nums"
                  style={{ color: 'var(--text-tertiary)' }}
                >
                  {continueResume?.currentPage ? `第${continueResume.currentPage}页 · ` : ''}
                  {continueBook.progressPercent}%
                </span>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {continueAudio && (
                <button
                  type="button"
                  onClick={() => toggleAudio(continueAudio)}
                  aria-label={isContinueAudioPlaying ? '暂停配套音频' : '播放配套音频'}
                  className="relative before:content-[''] before:absolute before:-inset-1.5 w-7 h-7 rounded-full inline-flex items-center justify-center cursor-pointer"
                  style={
                    isContinueAudioPlaying
                      ? { backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }
                      : { backgroundColor: 'var(--accent-ocean-soft)', color: 'var(--accent-ocean)' }
                  }
                >
                  {isContinueAudioPlaying ? (
                    <Pause className="w-3 h-3" aria-hidden="true" />
                  ) : (
                    <Headphones className="w-3 h-3" aria-hidden="true" />
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  if (continueAction.opensReader) onOpenReader(continueBook.id);
                  else handleSelectBook(continueBook);
                }}
                className="min-h-[28px] px-3 rounded-full text-xs font-semibold cursor-pointer inline-flex items-center gap-1 whitespace-nowrap"
                style={{ backgroundColor: 'var(--accent-gold-bright)', color: 'var(--text-on-gold)' }}
              >
                <Play className="w-3 h-3" aria-hidden="true" />
                <span>{continueAction.shortLabel}</span>
              </button>
            </div>
          </section>
        )}

        {/* 已选条件 Chips（可单项取消或一键清空） */}
        {activeChips.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span style={{ color: 'var(--text-tertiary)' }}>已选：</span>
            {activeChips.map((chip) => (
              <button
                key={chip.key}
                type="button"
                onClick={chip.clear}
                className="px-2.5 py-0.5 rounded-full inline-flex items-center gap-1 cursor-pointer hover:opacity-80"
                style={{ backgroundColor: 'var(--accent-ocean-soft)', color: 'var(--accent-ocean)' }}
              >
                <span>{chip.label}</span>
                <X className="w-3 h-3" aria-hidden="true" />
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                setFilters(resetAllFilters());
                setQuery('');
              }}
              className="px-2 py-0.5 underline cursor-pointer"
              style={{ color: 'var(--text-tertiary)' }}
            >
              清空全部
            </button>
          </div>
        )}
      </div>

      {/* 主体两栏工作区：宽列表 + 固定舒适详情栏 */}
      {filteredBooks.length === 0 ? (
        <div className="apple-grouped-card p-12 text-center space-y-3">
          <BookOpen className="w-9 h-9 mx-auto opacity-30" aria-hidden="true" />
          <p className="text-sm font-semibold">没有找到符合当前条件的书籍</p>
          <button
            type="button"
            onClick={() => {
              setFilters(resetAllFilters());
              setQuery('');
            }}
            className="px-4 py-2 rounded-full text-xs font-semibold cursor-pointer editorial-subtle"
          >
            重置全部筛选
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_360px] xl:grid-cols-[minmax(0,1fr)_390px] gap-6 items-start">
          {/* 左侧：Apple Inset Grouped 系列 / 平铺列表 */}
          <div className="library-list-container min-w-0 space-y-4">
            {subView === 'series' ? (
              <>
                <div className="flex items-center justify-between gap-2 text-xs px-1" style={{ color: 'var(--text-tertiary)' }}>
                  <span className="tabular-nums">
                    共 {filteredBooks.length} 本 · {seriesGrouped.seriesGroups.length} 个系列
                  </span>
                  {seriesGrouped.seriesGroups.length > 0 && (
                    <button
                      type="button"
                      onClick={toggleAllSeriesGroups}
                      className="font-medium cursor-pointer hover:underline"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      {allVisibleSeriesExpanded ? '全部收起' : '全部展开'}
                    </button>
                  )}
                </div>

                {seriesGrouped.reading.length > 0 && (
                  <section className="space-y-2">
                    <h2 className="text-xs font-semibold tabular-nums px-1" style={{ color: 'var(--accent-gold)' }}>
                      正在阅读 · {seriesGrouped.reading.length}
                    </h2>
                    <div className="apple-grouped-card apple-grouped-list">
                      {seriesGrouped.reading.map((b) => renderRow(b, false))}
                    </div>
                  </section>
                )}

                {seriesGrouped.seriesGroups.length > 0 && (
                  <div className="space-y-3">
                    {seriesGrouped.seriesGroups.map((group) => {
                      const expanded = isSeriesExpanded(group.series);
                      return (
                        <LibrarySeriesCard
                          key={group.series}
                          group={group}
                          expanded={expanded}
                          copied={copiedSeries === group.series}
                          customTopics={state.customTopics}
                          onToggleExpand={toggleSeriesGroup}
                          onFocusSeries={handleFocusSeries}
                          onCopyKeyword={copySeriesKeyword}
                        >
                          {expanded ? group.books.map((b) => renderRow(b, true)) : null}
                        </LibrarySeriesCard>
                      );
                    })}
                  </div>
                )}

                {seriesGrouped.done.length > 0 && (
                  <details
                    open={filters.status === 'done'}
                    className="lexi-details group apple-grouped-card"
                  >
                    <summary className="px-4 py-3.5 flex items-center justify-between text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                      <span className="inline-flex items-center gap-1.5">
                        <ChevronDown className="w-4 h-4 transition-transform group-open:rotate-180" />
                        <span>已读完归档 · {seriesGrouped.done.length} 本</span>
                      </span>
                      <span style={{ color: 'var(--text-tertiary)' }}>展开回味或重读</span>
                    </summary>
                    <div className="border-t apple-grouped-list" style={{ borderColor: 'var(--border-hairline)' }}>
                      {seriesGrouped.done.map((b) => renderRow(b, false))}
                    </div>
                  </details>
                )}

                {seriesGrouped.dropped.length > 0 && (
                  <details
                    open={filters.status === 'dropped'}
                    className="lexi-details group apple-grouped-card"
                  >
                    <summary className="px-4 py-3.5 flex items-center justify-between text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                      <span className="inline-flex items-center gap-1.5">
                        <ChevronDown className="w-4 h-4 transition-transform group-open:rotate-180" />
                        <span>已无罪放下 · {seriesGrouped.dropped.length} 本</span>
                      </span>
                      <span style={{ color: 'var(--text-tertiary)' }}>随时可重新捡起</span>
                    </summary>
                    <div className="border-t apple-grouped-list" style={{ borderColor: 'var(--border-hairline)' }}>
                      {seriesGrouped.dropped.map((b) => renderRow(b, false))}
                    </div>
                  </details>
                )}
              </>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2 text-xs px-1" style={{ color: 'var(--text-tertiary)' }}>
                  <span className="tabular-nums">共 {filteredBooks.length} 本书 · 按行动优先级分组</span>
                </div>

                {grouped.reading.length > 0 && (
                  <section className="space-y-2">
                    <h2 className="text-xs font-semibold px-1" style={{ color: 'var(--accent-gold)' }}>
                      正在阅读 · {grouped.reading.length}
                    </h2>
                    <div className="apple-grouped-card apple-grouped-list">
                      {grouped.reading.map((b) => renderRow(b, false))}
                    </div>
                  </section>
                )}

                {grouped.readyToRead.length > 0 && (
                  <section className="space-y-2">
                    <h2 className="text-xs font-semibold px-1" style={{ color: 'var(--accent-emerald)' }}>
                      随时可读 · 待读 {grouped.readyToRead.length}
                    </h2>
                    <div className="apple-grouped-card apple-grouped-list">
                      {grouped.readyToRead.map((b) => renderRow(b, false))}
                    </div>
                  </section>
                )}

                {grouped.explore.length > 0 && (
                  <section className="space-y-2">
                    <h2 className="text-xs font-semibold px-1" style={{ color: 'var(--text-secondary)' }}>
                      待补充文件书单 · {grouped.explore.length}
                    </h2>
                    <div className="apple-grouped-card apple-grouped-list">
                      {grouped.explore.map((b) => renderRow(b, false))}
                    </div>
                  </section>
                )}

                {grouped.done.length > 0 && (
                  <details
                    open={filters.status === 'done'}
                    className="lexi-details group apple-grouped-card"
                  >
                    <summary className="px-4 py-3.5 flex items-center justify-between text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                      <span className="inline-flex items-center gap-1.5">
                        <ChevronDown className="w-4 h-4 transition-transform group-open:rotate-180" />
                        <span>已读完归档 · {grouped.done.length} 本</span>
                      </span>
                      <span style={{ color: 'var(--text-tertiary)' }}>展开回味或重读</span>
                    </summary>
                    <div className="border-t apple-grouped-list" style={{ borderColor: 'var(--border-hairline)' }}>
                      {grouped.done.map((b) => renderRow(b, false))}
                    </div>
                  </details>
                )}

                {grouped.dropped.length > 0 && (
                  <details
                    open={filters.status === 'dropped'}
                    className="lexi-details group apple-grouped-card"
                  >
                    <summary className="px-4 py-3.5 flex items-center justify-between text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                      <span className="inline-flex items-center gap-1.5">
                        <ChevronDown className="w-4 h-4 transition-transform group-open:rotate-180" />
                        <span>已无罪放下 · {grouped.dropped.length} 本</span>
                      </span>
                      <span style={{ color: 'var(--text-tertiary)' }}>随时可重新捡起</span>
                    </summary>
                    <div className="border-t apple-grouped-list" style={{ borderColor: 'var(--border-hairline)' }}>
                      {grouped.dropped.map((b) => renderRow(b, false))}
                    </div>
                  </details>
                )}
              </>
            )}

            {/* 桌面端底部安静快捷键提示条 */}
            <div
              className="hidden lg:flex items-center justify-center gap-4 pt-2 text-[11px]"
              style={{ color: 'var(--text-tertiary)' }}
            >
              <span className="inline-flex items-center gap-1">
                <kbd className="px-1.5 py-0.5 rounded font-mono-num editorial-subtle">/</kbd>
                <span>搜索</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <kbd className="px-1.5 py-0.5 rounded font-mono-num editorial-subtle">↑↓</kbd>
                <span>切换</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <kbd className="px-1.5 py-0.5 rounded font-mono-num editorial-subtle">Enter</kbd>
                <span>打开阅读</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <kbd className="px-1.5 py-0.5 rounded font-mono-num editorial-subtle">e</kbd>
                <span>编辑信息</span>
              </span>
            </div>
          </div>

          {/* 右侧：桌面端常驻粘性详情预览工作区（独立内部滚动） */}
          <aside className="hidden lg:block sticky top-6">
            {selectedBook && (
              <div className="editorial-card max-h-[calc(100dvh-3rem)] overflow-y-auto overscroll-contain detail-scroll-pane p-5">
                <BookDetailContent
                  book={selectedBook}
                  customTopics={state.customTopics}
                  ability={ability}
                  isLoggedIn={isLoggedIn}
                  knownSeries={knownSeries}
                  onStartReading={onStartReading}
                  onOpenReader={onOpenReader}
                  onDecrementCompleted={onDecrementCompleted}
                  onRevertDone={onRevertDone}
                  onReturnToWant={onReturnToWant}
                  onCancelReread={onCancelReread}
                  onMarkDone={onMarkDone}
                  onDropBook={onDropBook}
                  onToggleAcquired={onToggleAcquired}
                  onUpdateNote={onUpdateNote}
                  onUpdateBookCloudMedia={onUpdateBookCloudMedia}
                  onApplyAiMeta={handleApplyAiMeta}
                  onNotify={onNotify}
                  onOpenFullEdit={handleEditBook}
                />
              </div>
            )}
          </aside>
        </div>
      )}

      {/* 草稿式更多筛选弹窗 */}
      <NativeDialog
        open={filterOpen}
        onClose={closeFilterDialog}
        title="筛选书单"
        subtitle="按阶段、适配度、来源、音频、主题、状态或系列筛选"
        footer={
          <div className="w-full flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setFilterDraft(resetAllFilters())}
              className="px-3.5 py-2 rounded-full text-xs font-medium editorial-subtle cursor-pointer"
            >
              清空筛选
            </button>
            <button
              type="button"
              onClick={applyFilterDraft}
              className="px-5 py-2 rounded-full text-sm font-semibold cursor-pointer"
              style={{ backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }}
            >
              查看 {draftPreviewCount} 本书
            </button>
          </div>
        }
      >
        {filterDraft && (
          <div className="space-y-4 text-xs">
            <div className="space-y-1.5">
              <div className="font-semibold" style={{ color: 'var(--text-secondary)' }}>阶段</div>
              <div className="flex flex-wrap gap-1.5">
                {(['all', 0, 1, 2, 3] as const).map((st) => (
                  <button
                    key={String(st)}
                    type="button"
                    onClick={() => updateFilterDraft({ stage: st })}
                    className="px-3 py-1.5 rounded-full cursor-pointer"
                    style={
                      filterDraft.stage === st
                        ? { backgroundColor: 'var(--text-primary)', color: 'var(--bg-surface)' }
                        : { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }
                    }
                  >
                    {st === 'all' ? '全部阶段' : STAGE_META[st].badge}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="font-semibold" style={{ color: 'var(--text-secondary)' }}>适配度</div>
              <div className="flex flex-wrap gap-1.5">
                {(['all', 'sweet', 'fluent', 'i_plus_1'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => updateFilterDraft({ match: m })}
                    className="px-3 py-1.5 rounded-full cursor-pointer"
                    style={
                      filterDraft.match === m
                        ? { backgroundColor: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald)' }
                        : { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }
                    }
                  >
                    {m === 'all' ? '全部适配度' : MATCH_LABEL_MAP[m]}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="font-semibold" style={{ color: 'var(--text-secondary)' }}>阅读状态</div>
              <div className="flex flex-wrap gap-1.5">
                {(['all', 'want', 'reading', 'done', 'dropped'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => updateFilterDraft({ status: st })}
                    className="px-3 py-1.5 rounded-full cursor-pointer"
                    style={
                      filterDraft.status === st
                        ? { backgroundColor: 'var(--accent-gold-soft)', color: 'var(--accent-gold)' }
                        : { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }
                    }
                  >
                    {st === 'all' ? '全部状态' : STATUS_LABEL_MAP[st]}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="font-semibold" style={{ color: 'var(--text-secondary)' }}>文件来源与音频</div>
              <div className="flex flex-wrap gap-1.5">
                {(['all', 'local', 'owned', 'missing'] as const).map((av) => (
                  <button
                    key={av}
                    type="button"
                    onClick={() => updateFilterDraft({ availability: av })}
                    className="px-3 py-1.5 rounded-full cursor-pointer"
                    style={
                      filterDraft.availability === av
                        ? { backgroundColor: 'var(--accent-ocean-soft)', color: 'var(--accent-ocean)' }
                        : { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }
                    }
                  >
                    {av === 'all' ? '全部来源' : AVAIL_LABEL_MAP[av]}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => updateFilterDraft({ hasAudio: !filterDraft.hasAudio })}
                  className="px-3 py-1.5 rounded-full cursor-pointer"
                  style={
                    filterDraft.hasAudio
                      ? { backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }
                      : { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }
                  }
                >
                  仅含配套音频
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="space-y-1 block">
                <span className="font-semibold" style={{ color: 'var(--text-secondary)' }}>主题</span>
                <select
                  name="filter-topic"
                  value={filterDraft.topic}
                  onChange={(e) => updateFilterDraft({ topic: e.target.value })}
                  className="w-full h-9 px-3 rounded-xl editorial-subtle"
                >
                  <option value="all">全部主题</option>
                  {getAllTopics(state.customTopics).map((t) => (
                    <option key={t.key} value={t.key}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1 block">
                <span className="font-semibold" style={{ color: 'var(--text-secondary)' }}>系列</span>
                <select
                  name="filter-series"
                  value={filterDraft.series}
                  onChange={(e) => updateFilterDraft({ series: e.target.value })}
                  className="w-full h-9 px-3 rounded-xl editorial-subtle"
                >
                  <option value="all">全部系列</option>
                  {allSeriesOptions.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>
        )}
      </NativeDialog>

      {/* 移动端详情弹窗 */}
      <BookDetailDialog
        book={mobileDetailBook}
        customTopics={state.customTopics}
        ability={ability}
        isLoggedIn={isLoggedIn}
        knownSeries={knownSeries}
        onClose={() => setMobileDetailBookId(null)}
        onStartReading={onStartReading}
        onOpenReader={onOpenReader}
        onDecrementCompleted={onDecrementCompleted}
        onRevertDone={onRevertDone}
        onReturnToWant={onReturnToWant}
        onCancelReread={onCancelReread}
        onMarkDone={onMarkDone}
        onDropBook={onDropBook}
        onToggleAcquired={onToggleAcquired}
        onUpdateNote={onUpdateNote}
        onUpdateBookCloudMedia={onUpdateBookCloudMedia}
        onApplyAiMeta={handleApplyAiMeta}
        onNotify={onNotify}
        onOpenFullEdit={handleEditBook}
      />

      {/* 统一「+ 添加书本」弹窗（按需懒加载，不拖慢书库首屏 chunk） */}
      {addOpen && (
        <Suspense fallback={null}>
          <AddBooksDialog
            open={addOpen}
            existingBooks={state.books}
            customTopics={state.customTopics}
            abilitySnapshot={ability}
            aiPromptConfig={state.profile.aiPromptConfig}
            defaultLexile={ability.fvrTargetLexile}
            isLoggedIn={isLoggedIn}
            onClose={() => setAddOpen(false)}
            onOpenPromptConfig={onOpenPromptConfig}
            onBatchImportBooks={onBatchImportBooks}
            onUpdateBookCloudMedia={onUpdateBookCloudMedia}
            onNotify={onNotify}
          />
        </Suspense>
      )}

      {/* 完整编辑弹窗（按需懒加载；严守铁律 1：日常书库不传任何移除或删除回调） */}
      {editModalOpen && (
        <Suspense fallback={null}>
          <BookModal
            open={editModalOpen}
            editingBook={editingBook}
            existingBooks={state.books}
            customTopics={state.customTopics}
            abilitySnapshot={ability}
            aiPromptConfig={state.profile.aiPromptConfig}
            onClose={() => {
              setEditModalOpen(false);
              setEditingBook(null);
            }}
            onSave={onSaveBook}
          />
        </Suspense>
      )}
    </div>
  );
}
