import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { useLocalAudioActions, useLocalAudioMeta } from '../audio/LocalAudioProvider';
import { getAllTopics, getTopicMeta, STAGE_META } from '../data/rulesAndMilestones';
import { extractKnownSeriesList } from '../lib/aiBookPrompt';
import {
  resolveBookAudioTrack,
  resolveBookMediaAvailability,
  resolveBookPrimaryAction,
} from '../lib/bookActions';
import type { BookOverwriteUpdate } from '../lib/bookImporter';
import { copyTextToClipboard } from '../lib/clipboard';
import { assessBookReadability } from '../lib/ieltsEngine';
import {
  LIBRARY_SORT_OPTIONS,
  countActiveFilters,
  countQuickFilterMatches,
  filterBooks,
  isLibraryAllActive,
  resetAllFilters,
  type LibraryFilterState,
  type LibrarySortKey,
} from '../lib/libraryFilters';
import { getBookPdfAsset, toLibraryAssetUrl, useLibraryManifest } from '../lib/libraryManifest';
import {
  loadLibraryViewState,
  saveLibraryViewState,
  type LibrarySubView,
} from '../lib/libraryViewState';
import { useLocalMediaIndex } from '../lib/localPdfStore';
import {
  getBooksGroupedBySeries,
  getGroupedLibraryBooks,
  getLanguageAbilitySnapshot,
} from '../lib/metrics';
import { canHandleLibraryArrowNavigation, documentHasOpenDialog, isEditableElement } from '../lib/modalLayer';
import { prefetchLibraryPdf } from '../lib/pdfjs';
import { getBookReadingResumeSummary } from '../lib/pdfReaderState';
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
} from '../types/lexiscope';
import { AddBooksDialog } from './AddBooksDialog';
import { BookCover } from './BookCover';
import { BookDetailContent } from './BookDetailContent';
import { BookDetailDialog } from './BookDetailDialog';
import { BookModal } from './BookModal';
import { LibraryBookRow } from './LibraryBookRow';
import { LibrarySeriesCard } from './LibrarySeriesCard';
import { NativeDialog } from './NativeDialog';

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
  const rowRefs = useRef<Map<string, HTMLElement>>(new Map());
  const registerRowRef = useCallback((bookId: string, el: HTMLElement | null) => {
    if (el) rowRefs.current.set(bookId, el);
    else rowRefs.current.delete(bookId);
  }, []);

  const { manifest: libraryManifest } = useLibraryManifest();
  const { items: localMediaItems } = useLocalMediaIndex();
  const { currentTrack, isPlaying } = useLocalAudioMeta();
  const { toggle: toggleAudio } = useLocalAudioActions();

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
    () => filterBooks(state.books, filters, query, filterContext),
    [state.books, filters, query, filterContext]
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
    return filterBooks(state.books, filterDraft, query, filterContext).length;
  }, [filterDraft, state.books, query, filterContext]);

  const isAutoExpandSeries =
    Boolean(query.trim()) || activeFilterCount > 0 || seriesGrouped.seriesGroups.length <= 2;

  const isSeriesExpanded = (seriesName: string) => {
    if (isAutoExpandSeries) return !manuallyCollapsed.has(seriesName);
    return expandedSeries.has(seriesName);
  };

  // 切换筛选条件时清空手动折叠覆盖，确保搜索/筛选自动展开结果
  const prevFilterSigRef = useRef(JSON.stringify({ query, filters }));
  useEffect(() => {
    const sig = JSON.stringify({ query, filters });
    if (prevFilterSigRef.current !== sig) {
      prevFilterSigRef.current = sig;
      setManuallyCollapsed(new Set());
    }
  }, [query, filters]);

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
    if (flatOrder.length === 0) {
      setSelectedBookId(null);
      return;
    }
    if (!selectedBookId || !flatOrder.some((b) => b.id === selectedBookId)) {
      setSelectedBookId(flatOrder[0].id);
    }
  }, [flatOrder, selectedBookId]);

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

  const renderRow = (book: BookItem, hideSeries = false) => (
    <LibraryBookRow
      key={book.id}
      book={book}
      isSelected={selectedBookId === book.id}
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
    <div ref={containerRef} tabIndex={-1} className="max-w-7xl mx-auto space-y-5 pb-12 outline-none">
      <p role="status" className="visually-hidden">
        {statusAnnouncement}
      </p>

      {/* 顶栏：零删除按钮 · 低调书库管理图标 + 唯一主按钮「+ 添加书本」 */}
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <p className="editorial-eyebrow">
            FREE READING LIBRARY · {state.books.length} VOLUMES
          </p>
          <h1 className="page-title">
            自由书库
            <span className="ml-2.5 text-sm font-mono-num font-medium" style={{ color: 'var(--text-tertiary)' }}>
              当前能力 {ability.abilityLexile}L
            </span>
          </h1>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onOpenManager}
            aria-label="打开书库管理"
            title="书库管理：云端文件 / 批量整理 / 仓库重装 / 回收站"
            className="h-9 px-3 rounded-full text-xs font-medium inline-flex items-center gap-1.5 editorial-subtle cursor-pointer hover:opacity-85"
            style={{ color: 'var(--text-secondary)' }}
          >
            <Settings2 className="w-3.5 h-3.5" aria-hidden="true" />
            <span>书库管理</span>
          </button>
          <button
            type="button"
            onClick={() => setAddOpen(true)}
            className="h-9 px-4 rounded-full text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-transform active:scale-[0.98]"
            style={{ backgroundColor: 'var(--accent-gold-bright)', color: 'var(--text-on-gold)' }}
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>添加书本</span>
          </button>
        </div>
      </header>

      {/* 顶部紧凑「继续阅读」条 */}
      {continueBook && continueAction && (
        <section
          className="editorial-card px-4 py-3 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3"
          aria-label="继续阅读"
        >
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <BookCover book={continueBook} customTopics={state.customTopics} size="sm" className="w-9 shrink-0" />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex items-center gap-2">
                <span className="text-[10px] font-bold uppercase tracking-wider shrink-0" style={{ color: 'var(--accent-gold)' }}>
                  继续阅读
                </span>
                <span className="font-editorial text-sm sm:text-[15px] font-semibold truncate">
                  {continueBook.title}
                </span>
              </div>
              <div className="flex items-center gap-2 text-[11px] font-mono-num" style={{ color: 'var(--text-tertiary)' }}>
                <div className="h-1.5 flex-1 max-w-[160px] rounded-full overflow-hidden" style={{ backgroundColor: 'var(--bg-subtle)' }}>
                  <div
                    className="h-full rounded-full"
                    style={{ width: `${Math.max(4, continueBook.progressPercent)}%`, backgroundColor: 'var(--accent-gold-bright)' }}
                  />
                </div>
                <span>
                  {continueResume?.currentPage ? `第 ${continueResume.currentPage} 页 · ` : ''}
                  {continueBook.progressPercent}%
                </span>
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {continueAudio && (
              <button
                type="button"
                onClick={() => toggleAudio(continueAudio)}
                aria-label={isContinueAudioPlaying ? '暂停配套音频' : '播放配套音频'}
                className="w-8 h-8 rounded-full inline-flex items-center justify-center cursor-pointer"
                style={
                  isContinueAudioPlaying
                    ? { backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }
                    : { backgroundColor: 'var(--accent-ocean-soft)', color: 'var(--accent-ocean)' }
                }
              >
                {isContinueAudioPlaying ? <Pause className="w-3.5 h-3.5" /> : <Headphones className="w-3.5 h-3.5" />}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                if (continueAction.opensReader) onOpenReader(continueBook.id);
                else handleSelectBook(continueBook);
              }}
              className="px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer inline-flex items-center gap-1"
              style={{ backgroundColor: 'var(--accent-gold-bright)', color: 'var(--text-on-gold)' }}
            >
              <Play className="w-3 h-3" aria-hidden="true" />
              <span>{continueAction.shortLabel}</span>
            </button>
          </div>
        </section>
      )}

      {/* 搜索、排序与视图切换工具栏 */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[200px]">
            <Search
              className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{ color: 'var(--text-tertiary)' }}
              aria-hidden="true"
            />
            <input
              ref={searchInputRef}
              type="text"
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
              placeholder="搜书名、作者、系列或中文主题（空格多词 AND）..."
              className="w-full h-10 pl-10 pr-14 rounded-2xl text-sm editorial-subtle focus:outline-none"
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

          <label className="relative inline-flex items-center shrink-0">
            <ArrowUpDown
              className="w-3.5 h-3.5 absolute left-3 pointer-events-none"
              style={{ color: 'var(--text-tertiary)' }}
              aria-hidden="true"
            />
            <select
              aria-label="排序方式"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as LibrarySortKey)}
              className="h-10 pl-8 pr-3 rounded-2xl text-xs font-medium editorial-subtle focus:outline-none cursor-pointer"
            >
              {LIBRARY_SORT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          <div className="inline-flex items-center p-1 rounded-2xl editorial-subtle shrink-0">
            <button
              type="button"
              onClick={() => setSubView('series')}
              aria-pressed={subView === 'series'}
              title="按系列折叠视图"
              className="h-8 px-2.5 rounded-xl text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
              style={
                subView === 'series'
                  ? { backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }
                  : { color: 'var(--text-tertiary)' }
              }
            >
              <Layers className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">系列</span>
            </button>
            <button
              type="button"
              onClick={() => setSubView('books')}
              aria-pressed={subView === 'books'}
              title="按行动平铺视图"
              className="h-8 px-2.5 rounded-xl text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
              style={
                subView === 'books'
                  ? { backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }
                  : { color: 'var(--text-tertiary)' }
              }
            >
              <List className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">平铺</span>
            </button>
          </div>
        </div>

        {/* 快筛胶囊栏（数字与点击结果 100% 一致） */}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
          <button
            type="button"
            onClick={() => {
              setFilters(resetAllFilters());
              setQuery('');
            }}
            className="shrink-0 px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
            style={
              allQuickActive
                ? { backgroundColor: 'var(--text-primary)', color: 'var(--bg-surface)' }
                : { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }
            }
          >
            全部 {state.books.length}
          </button>

          <button
            type="button"
            onClick={() =>
              setFilters((p) => ({ ...p, status: p.status === 'reading' ? 'all' : 'reading' }))
            }
            className="shrink-0 px-3 py-1.5 rounded-full text-xs font-medium cursor-pointer"
            style={
              filters.status === 'reading'
                ? { backgroundColor: 'var(--accent-gold-soft)', color: 'var(--accent-gold)' }
                : { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }
            }
          >
            在读 {quickCounts.reading}
          </button>

          <button
            type="button"
            onClick={() =>
              setFilters((p) => ({ ...p, match: p.match === 'sweet' ? 'all' : 'sweet' }))
            }
            className="shrink-0 px-3 py-1.5 rounded-full text-xs font-medium cursor-pointer"
            style={
              filters.match === 'sweet'
                ? { backgroundColor: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald)' }
                : { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }
            }
          >
            适合我 {quickCounts.sweet}
          </button>

          <button
            type="button"
            onClick={() =>
              setFilters((p) => ({ ...p, availability: p.availability === 'local' ? 'all' : 'local' }))
            }
            className="shrink-0 px-3 py-1.5 rounded-full text-xs font-medium cursor-pointer"
            style={
              filters.availability === 'local'
                ? { backgroundColor: 'var(--accent-ocean-soft)', color: 'var(--accent-ocean)' }
                : { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }
            }
          >
            可直读 PDF {quickCounts.readablePdf}
          </button>

          <button
            type="button"
            onClick={() => setFilters((p) => ({ ...p, hasAudio: !p.hasAudio }))}
            className="shrink-0 px-3 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
            style={
              filters.hasAudio
                ? { backgroundColor: 'var(--accent-ocean-soft)', color: 'var(--accent-ocean)' }
                : { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }
            }
          >
            <Headphones className="w-3 h-3" aria-hidden="true" />
            <span>含音频 {quickCounts.hasAudio}</span>
          </button>

          <button
            type="button"
            onClick={openFilterDialog}
            className="shrink-0 px-3 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1 cursor-pointer editorial-subtle"
            style={{ color: activeFilterCount > 0 ? 'var(--accent-ocean)' : 'var(--text-secondary)' }}
          >
            <SlidersHorizontal className="w-3 h-3" aria-hidden="true" />
            <span>筛选{activeFilterCount > 0 ? ` ${activeFilterCount}` : ''}</span>
          </button>
        </div>

        {/* 已选条件 Chips（可单项取消或一键清空） */}
        {activeChips.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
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

      {/* 主体两栏工作区 */}
      {filteredBooks.length === 0 ? (
        <div className="editorial-card p-12 text-center space-y-3">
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
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* 左侧：系列 / 平铺列表 */}
          <div className="lg:col-span-7 space-y-3">
            {subView === 'series' ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs px-1" style={{ color: 'var(--text-tertiary)' }}>
                  <span>
                    共 {filteredBooks.length} 本 · {seriesGrouped.seriesGroups.length} 个系列
                  </span>
                  <div className="flex items-center gap-3">
                    <span className="hidden lg:inline font-mono-num">键盘 / 搜 · ↑↓ 切 · Enter 读 · e 编</span>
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
                </div>

                {seriesGrouped.reading.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-semibold px-1" style={{ color: 'var(--accent-gold)' }}>
                      在读中 ({seriesGrouped.reading.length})
                    </div>
                    <div className="space-y-2">{seriesGrouped.reading.map((b) => renderRow(b, false))}</div>
                  </div>
                )}

                {seriesGrouped.seriesGroups.length > 0 && (
                  <div className="space-y-2.5">
                    {seriesGrouped.seriesGroups.map((group) => (
                      <LibrarySeriesCard
                        key={group.series}
                        group={group}
                        expanded={isSeriesExpanded(group.series)}
                        copied={copiedSeries === group.series}
                        customTopics={state.customTopics}
                        onToggleExpand={toggleSeriesGroup}
                        onFocusSeries={handleFocusSeries}
                        onCopyKeyword={copySeriesKeyword}
                      >
                        {group.books.map((b) => renderRow(b, true))}
                      </LibrarySeriesCard>
                    ))}
                  </div>
                )}

                {seriesGrouped.done.length > 0 && (
                  <details
                    open={filters.status === 'done'}
                    className="lexi-details group rounded-2xl border overflow-hidden"
                    style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}
                  >
                    <summary className="px-4 py-3 flex items-center justify-between text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                      <span className="inline-flex items-center gap-1.5">
                        <ChevronDown className="w-4 h-4 transition-transform group-open:rotate-180" />
                        <span>已读完归档 ({seriesGrouped.done.length} 本)</span>
                      </span>
                      <span style={{ color: 'var(--text-tertiary)' }}>展开回味、重读或放回</span>
                    </summary>
                    <div className="px-3 pb-3 space-y-2">{seriesGrouped.done.map((b) => renderRow(b, false))}</div>
                  </details>
                )}

                {seriesGrouped.dropped.length > 0 && (
                  <details
                    open={filters.status === 'dropped'}
                    className="lexi-details group rounded-2xl border overflow-hidden"
                    style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}
                  >
                    <summary className="px-4 py-3 flex items-center justify-between text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                      <span className="inline-flex items-center gap-1.5">
                        <ChevronDown className="w-4 h-4 transition-transform group-open:rotate-180" />
                        <span>已无罪放下 ({seriesGrouped.dropped.length} 本)</span>
                      </span>
                      <span style={{ color: 'var(--text-tertiary)' }}>随时可重新捡起</span>
                    </summary>
                    <div className="px-3 pb-3 space-y-2">{seriesGrouped.dropped.map((b) => renderRow(b, false))}</div>
                  </details>
                )}
              </>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs px-1" style={{ color: 'var(--text-tertiary)' }}>
                  <span>共 {filteredBooks.length} 本书 · 按行动优先级分组</span>
                  <span className="hidden lg:inline font-mono-num">键盘 / 搜 · ↑↓/jk 切 · Enter 读 · e 编</span>
                </div>

                {grouped.reading.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-semibold px-1" style={{ color: 'var(--accent-gold)' }}>
                      在读中 ({grouped.reading.length})
                    </div>
                    <div className="space-y-2">{grouped.reading.map((b) => renderRow(b, false))}</div>
                  </div>
                )}

                {grouped.readyToRead.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-semibold px-1" style={{ color: 'var(--accent-emerald)' }}>
                      随时可读 · 待读 ({grouped.readyToRead.length})
                    </div>
                    <div className="space-y-2">{grouped.readyToRead.map((b) => renderRow(b, false))}</div>
                  </div>
                )}

                {grouped.explore.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-semibold px-1" style={{ color: 'var(--text-secondary)' }}>
                      待补充文件书单 ({grouped.explore.length})
                    </div>
                    <div className="space-y-2">{grouped.explore.map((b) => renderRow(b, false))}</div>
                  </div>
                )}

                {grouped.done.length > 0 && (
                  <details
                    open={filters.status === 'done'}
                    className="lexi-details group rounded-2xl border overflow-hidden"
                    style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}
                  >
                    <summary className="px-4 py-3 flex items-center justify-between text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                      <span className="inline-flex items-center gap-1.5">
                        <ChevronDown className="w-4 h-4 transition-transform group-open:rotate-180" />
                        <span>已读完归档 ({grouped.done.length} 本)</span>
                      </span>
                      <span style={{ color: 'var(--text-tertiary)' }}>展开回味、重读或放回</span>
                    </summary>
                    <div className="px-3 pb-3 space-y-2">{grouped.done.map((b) => renderRow(b, false))}</div>
                  </details>
                )}

                {grouped.dropped.length > 0 && (
                  <details
                    open={filters.status === 'dropped'}
                    className="lexi-details group rounded-2xl border overflow-hidden"
                    style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}
                  >
                    <summary className="px-4 py-3 flex items-center justify-between text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                      <span className="inline-flex items-center gap-1.5">
                        <ChevronDown className="w-4 h-4 transition-transform group-open:rotate-180" />
                        <span>已无罪放下 ({grouped.dropped.length} 本)</span>
                      </span>
                      <span style={{ color: 'var(--text-tertiary)' }}>随时可重新捡起</span>
                    </summary>
                    <div className="px-3 pb-3 space-y-2">{grouped.dropped.map((b) => renderRow(b, false))}</div>
                  </details>
                )}
              </>
            )}
          </div>

          {/* 右侧：桌面端常驻粘性详情预览工作区 */}
          <aside className="hidden lg:block lg:col-span-5 sticky top-6">
            {selectedBook && (
              <div className="editorial-card natgeo-frame p-5">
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
                  value={filterDraft.topic}
                  onChange={(e) => updateFilterDraft({ topic: e.target.value })}
                  className="w-full h-9 px-3 rounded-xl editorial-subtle focus:outline-none"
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
                  value={filterDraft.series}
                  onChange={(e) => updateFilterDraft({ series: e.target.value })}
                  className="w-full h-9 px-3 rounded-xl editorial-subtle focus:outline-none"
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

      {/* 统一「+ 添加书本」弹窗 */}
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

      {/* 完整编辑弹窗（严守铁律 1：日常书库不传任何移除或删除回调） */}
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
    </div>
  );
}
