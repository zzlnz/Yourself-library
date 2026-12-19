import { useEffect, useMemo, useState } from 'react';
import {
  Award,
  BookOpen,
  BookOpenCheck,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  FolderCheck,
  Headphones,
  Layers,
  List,
  Plus,
  RotateCw,
  Search,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { getAllTopics, getTopicMeta } from '../data/rulesAndMilestones';
import { getBookAvailability, resolveBookPrimaryAction } from '../lib/bookActions';
import type { BookOverwriteUpdate } from '../lib/bookImporter';
import { copyTextToClipboard } from '../lib/clipboard';
import { formatWordsCompact } from '../lib/dateUtils';
import { canHandleLibraryArrowNavigation, documentHasOpenDialog } from '../lib/modalLayer';
import { assessBookReadability } from '../lib/ieltsEngine';
import {
  countActiveFilters,
  createEmptyLibraryFilters,
  filterBooks,
  isLibraryAllActive,
  resetAllFilters,
  type LibraryFilterState,
} from '../lib/libraryFilters';
import { getBookAudioTrack, getBookPdfAsset, useLibraryManifest } from '../lib/libraryManifest';
import {
  getBookCompletedCount,
  getBooksGroupedBySeries,
  getGroupedLibraryBooks,
  getLanguageAbilitySnapshot,
} from '../lib/metrics';
import type {
  BookItem,
  BookMatchLevel,
  BookStatus,
  LexiScopeState,
  LexilePrefix,
  LexileSource,
  RecommendedFormat,
  Stage,
  TopicKey,
} from '../types/lexiscope';
import { BookCover, SeriesCoverStack } from './BookCover';
import { BookDetailContent } from './BookDetailContent';
import { BookDetailDialog } from './BookDetailDialog';
import { BookImportDialog } from './BookImportDialog';
import { BookModal } from './BookModal';
import { LexileBadge } from './LexileBadge';
import { NativeDialog } from './NativeDialog';
import { TrashBinDialog } from './TrashBinDialog';

interface LibraryViewProps {
  state: LexiScopeState;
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
  onTrashSeries: (seriesName: string) => void;
  onTrashBook: (bookId: string) => void;
  onRestoreSeries: (seriesName: string) => void;
  onRestoreBooks: (bookIds: string[]) => void;
  onPermanentlyDeleteTrashed: (bookIds: string[]) => void;
  onOpenPromptConfig?: () => void;
}

type LibrarySubView = 'series' | 'books';

const MATCH_BADGE_STYLE: Record<BookMatchLevel, { bg: string; color: string }> = {
  fluent: { bg: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald)' },
  i_plus_1: { bg: 'var(--accent-gold-soft)', color: 'var(--accent-gold)' },
  easy: { bg: 'var(--bg-subtle)', color: 'var(--text-tertiary)' },
  stretch: { bg: 'var(--accent-amber-soft)', color: 'var(--accent-amber)' },
  too_hard: { bg: 'var(--accent-rose-soft)', color: 'var(--accent-rose)' },
  unrated: { bg: 'var(--bg-subtle)', color: 'var(--text-tertiary)' },
};

export function LibraryView({
  state,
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
  onTrashSeries,
  onTrashBook,
  onRestoreSeries,
  onRestoreBooks,
  onPermanentlyDeleteTrashed,
  onOpenPromptConfig,
}: LibraryViewProps) {
  const [subView, setSubView] = useState<LibrarySubView>('series');
  const [filters, setFilters] = useState<LibraryFilterState>(() => createEmptyLibraryFilters());
  const [filterDraft, setFilterDraft] = useState<LibraryFilterState | null>(null);
  const filterOpen = filterDraft !== null;
  const { manifest: libraryManifest } = useLibraryManifest();
  const [query, setQuery] = useState('');
  const [expandedSeries, setExpandedSeries] = useState<Set<string>>(() => new Set());
  const [manuallyCollapsed, setManuallyCollapsed] = useState<Set<string>>(() => new Set());

  const [importOpen, setImportOpen] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const [pendingDeleteSeries, setPendingDeleteSeries] = useState<string | null>(null);
  const [selectedBookId, setSelectedBookId] = useState<string | null>(null);
  const [mobileDetailBookId, setMobileDetailBookId] = useState<string | null>(null);
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [editingBook, setEditingBook] = useState<BookItem | null>(null);
  const [copiedSeries, setCopiedSeries] = useState<string | null>(null);

  const ability = useMemo(() => getLanguageAbilitySnapshot(state), [state]);

  const matchCounts = useMemo(() => {
    let fluent = 0;
    let iPlusOne = 0;
    for (const book of state.books) {
      if (book.status === 'done' || book.status === 'dropped') continue;
      const lv = assessBookReadability(book.lexile, ability).level;
      if (lv === 'fluent') fluent += 1;
      else if (lv === 'i_plus_1') iPlusOne += 1;
    }
    return { fluent, iPlusOne };
  }, [state.books, ability]);

  const filteredBooks = useMemo(
    () => filterBooks(state.books, filters, query, { ability, manifest: libraryManifest }),
    [state.books, filters, query, ability, libraryManifest]
  );

  const activeFilterCount = countActiveFilters(filters);
  const allQuickActive = isLibraryAllActive(filters, query);

  const allSeriesOptions = useMemo(() => {
    const set = new Set(state.books.map((b) => b.series).filter(Boolean));
    if (filters.series !== 'all') set.add(filters.series);
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }, [state.books, filters.series]);

  const grouped = useMemo(
    () => getGroupedLibraryBooks(filteredBooks, ability.fvrTargetLexile),
    [filteredBooks, ability.fvrTargetLexile]
  );

  const seriesGrouped = useMemo(
    () =>
      getBooksGroupedBySeries(filteredBooks, state.books, {
        includeDoneAndDroppedInSeries: filters.status === 'done' || filters.status === 'dropped',
        isReadable: (book) =>
          getBookAvailability(book, Boolean(getBookPdfAsset(libraryManifest, book.id))).readableNow,
      }),
    [filteredBooks, state.books, filters.status, libraryManifest]
  );

  const draftPreviewCount = useMemo(() => {
    if (!filterDraft) return 0;
    return filterBooks(state.books, filterDraft, query, { ability, manifest: libraryManifest }).length;
  }, [filterDraft, state.books, query, ability, libraryManifest]);

  const isAutoExpandSeries =
    Boolean(query.trim()) ||
    activeFilterCount > 0 ||
    seriesGrouped.seriesGroups.length <= 2;

  const isSeriesExpanded = (seriesName: string) => {
    if (isAutoExpandSeries) return !manuallyCollapsed.has(seriesName);
    return expandedSeries.has(seriesName);
  };

  const openFilterDialog = () => {
    setFilterDraft({ ...filters });
  };

  const closeFilterDialog = () => {
    // X / 背景 / Esc 均放弃草稿，不改动当前生效筛选
    setFilterDraft(null);
  };

  const updateFilterDraft = (patch: Partial<LibraryFilterState>) => {
    setFilterDraft((prev) => (prev ? { ...prev, ...patch } : prev));
  };

  const applyFilterDraft = () => {
    if (!filterDraft) return;
    setFilters(filterDraft);
    setFilterDraft(null);
  };

  // 切换筛选条件时清空手动折叠覆盖，确保搜索/筛选自动展开结果
  useEffect(() => {
    setManuallyCollapsed(new Set());
  }, [query, filters]);

  const allVisibleSeriesExpanded =
    seriesGrouped.seriesGroups.length > 0 &&
    seriesGrouped.seriesGroups.every((g) => isSeriesExpanded(g.series));

  const toggleSeriesGroup = (seriesName: string) => {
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
  };

  const toggleAllSeriesGroups = () => {
    if (allVisibleSeriesExpanded) {
      if (isAutoExpandSeries) {
        setManuallyCollapsed(new Set(seriesGrouped.seriesGroups.map((g) => g.series)));
      } else {
        setExpandedSeries(new Set());
      }
    } else {
      if (isAutoExpandSeries) {
        setManuallyCollapsed(new Set());
      } else {
        setExpandedSeries(new Set(seriesGrouped.seriesGroups.map((g) => g.series)));
      }
    }
  };

  // 键盘 ↑↓ 切书顺序（系列视图下包含已展开系列，全部折叠且无在读时用首系列首书兜底）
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

  // 桌面端默认自动选中第一本书作为右侧实时预览
  useEffect(() => {
    if (flatOrder.length === 0) {
      setSelectedBookId(null);
      return;
    }
    if (!selectedBookId || !flatOrder.some((b) => b.id === selectedBookId)) {
      setSelectedBookId(flatOrder[0].id);
    }
  }, [flatOrder, selectedBookId]);

  // 从命令面板「查看详情」等入口定位到指定书目（清空筛选并切到平铺视图确保可见）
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

  const pendingDeleteInfo = useMemo(() => {
    if (!pendingDeleteSeries) return null;
    const allInSeries = state.books.filter((b) => b.series === pendingDeleteSeries);
    const withRecords = allInSeries.filter(
      (b) => b.status === 'reading' || b.status === 'done' || Boolean(b.personalNote)
    ).length;
    return {
      series: pendingDeleteSeries,
      totalCount: allInSeries.length,
      withRecords,
    };
  }, [pendingDeleteSeries, state.books]);

  // 桌面端键盘 ↑ / ↓ 快速切书浏览
  useEffect(() => {
    if (filterOpen || editModalOpen || importOpen || trashOpen || pendingDeleteSeries || mobileDetailBookId) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        !canHandleLibraryArrowNavigation({
          hasOpenDialog: documentHasOpenDialog(),
          flatOrderLength: flatOrder.length,
          target,
        })
      ) {
        return;
      }

      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const curIdx = flatOrder.findIndex((b) => b.id === selectedBookId);
        const nextIdx =
          e.key === 'ArrowDown'
            ? (curIdx + 1) % flatOrder.length
            : (curIdx - 1 + flatOrder.length) % flatOrder.length;
        setSelectedBookId(flatOrder[nextIdx].id);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [filterOpen, editModalOpen, importOpen, mobileDetailBookId, flatOrder, selectedBookId]);

  const selectedBook = useMemo(
    () => (selectedBookId ? state.books.find((b) => b.id === selectedBookId) ?? null : null),
    [selectedBookId, state.books]
  );

  const mobileDetailBook = useMemo(
    () => (mobileDetailBookId ? state.books.find((b) => b.id === mobileDetailBookId) ?? null : null),
    [mobileDetailBookId, state.books]
  );

  const copySeriesKeyword = async (series: string, keyword: string) => {
    const ok = await copyTextToClipboard(keyword);
    if (ok) {
      setCopiedSeries(series);
      window.setTimeout(() => setCopiedSeries(null), 1800);
    } else if (typeof window !== 'undefined') {
      window.prompt('当前浏览器限制自动复制，请长按全选复制：', keyword);
    }
  };

  const handleSelectBook = (book: BookItem) => {
    setSelectedBookId(book.id);
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      setMobileDetailBookId(book.id);
    }
  };

  const renderBookRow = (book: BookItem, hideSeries = false) => {
    const match = assessBookReadability(book.lexile, ability);
    const badgeStyle = MATCH_BADGE_STYLE[match.level];
    const isSelected = selectedBookId === book.id;
    const completedCount = getBookCompletedCount(book);
    const isRereading = book.status === 'reading' && completedCount >= 1;
    const hasLocalPdf = Boolean(getBookPdfAsset(libraryManifest, book.id));
    const availability = getBookAvailability(book, hasLocalPdf);
    const hasLocalAudio = Boolean(getBookAudioTrack(libraryManifest, book.id));
    const primaryAction = resolveBookPrimaryAction(book, hasLocalPdf);
    const runPrimaryAction = () => {
      if (primaryAction.isStatic) return;
      if (primaryAction.opensReader) onOpenReader(book.id);
      else onStartReading(book.id);
    };

    return (
      <article
        key={book.id}
        className="group rounded-2xl border px-3.5 py-3 flex items-center justify-between gap-3 transition-all hover:-translate-y-[1px]"
        style={{
          backgroundColor: isSelected ? 'var(--bg-subtle)' : 'var(--bg-surface)',
          borderColor: isSelected ? 'var(--accent-ocean-ring)' : 'var(--border-hairline)',
          boxShadow: isSelected ? '0 8px 22px -14px rgba(2, 132, 199, 0.30)' : undefined,
        }}
      >
        <button
          type="button"
          onClick={() => handleSelectBook(book)}
          className="flex items-center gap-3.5 min-w-0 flex-1 text-left cursor-pointer"
        >
          <BookCover
            book={book}
            customTopics={state.customTopics}
            size="sm"
            className="w-[52px] sm:w-[58px] transition-transform duration-200 group-hover:scale-[1.03]"
          />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <h3 className="font-editorial text-[16px] sm:text-[17px] font-semibold tracking-tight leading-snug line-clamp-2">
                {book.title}
              </h3>
              {availability.localPdf ? (
                <span
                  className="shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-semibold leading-none"
                  style={{ backgroundColor: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald)' }}
                  title={hasLocalAudio ? '内置 PDF 与配套音频，可直接打开阅读' : '内置 PDF，可直接打开阅读'}
                >
                  <BookOpenCheck className="w-2.5 h-2.5" aria-hidden="true" />
                  <span>内置可读</span>
                  {hasLocalAudio && <Headphones className="w-2.5 h-2.5" aria-hidden="true" />}
                </span>
              ) : availability.owned ? (
                <span
                  className="shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-semibold leading-none"
                  style={{ backgroundColor: 'var(--accent-ocean-soft)', color: 'var(--accent-ocean)' }}
                  title="我已有电子文件（外部/纸质），不计入内置可读"
                >
                  <FolderCheck className="w-2.5 h-2.5" aria-hidden="true" />
                  <span>我已有文件</span>
                </span>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs mt-1" style={{ color: 'var(--text-tertiary)' }}>
              {!hideSeries && (
                <>
                  <span className="truncate max-w-[120px] sm:max-w-[165px]">{book.series}</span>
                  <span>·</span>
                </>
              )}
              {book.author && book.author !== book.series && (
                <>
                  <span className="truncate max-w-[110px] sm:max-w-[140px]">{book.author}</span>
                  <span>·</span>
                </>
              )}
              <LexileBadge book={book} className="font-semibold" />
              <span>·</span>
              <span className="font-mono-num">{formatWordsCompact(book.estimatedWords)}</span>
              {book.topics[0] && (() => {
                const meta = getTopicMeta(book.topics[0], state.customTopics);
                return (
                  <span className="inline-flex items-center gap-1">
                    <span
                      className="w-1.5 h-1.5 rounded-full"
                      style={{ backgroundColor: meta.color }}
                      aria-hidden="true"
                    />
                    <span>{meta.label}</span>
                  </span>
                );
              })()}
              {book.status !== 'done' && match.level !== 'unrated' && (
                <span
                  title={match.shortDesc}
                  className="px-1.5 py-0.5 rounded text-[10px] font-semibold leading-none"
                  style={{ backgroundColor: badgeStyle.bg, color: badgeStyle.color }}
                >
                  {match.badge}
                </span>
              )}
            </div>
          </div>
        </button>

        <div className="shrink-0">
          {book.status === 'done' ? (
            <div className="flex items-center gap-1">
              <span
                className="px-2 py-1 rounded-full text-[11px] font-semibold inline-flex items-center gap-1"
                style={{ backgroundColor: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald)' }}
              >
                <CheckCircle2 className="w-3 h-3" />
                <span>{completedCount > 1 ? `${completedCount}遍` : '已读'}</span>
              </span>
              <button
                type="button"
                onClick={() => onDecrementCompleted(book.id)}
                title={
                  completedCount > 1
                    ? `减少 1 次读完记录（从 ${completedCount} 遍退回 ${completedCount - 1} 遍）`
                    : '取消读完并重置为未读'
                }
                aria-label={completedCount > 1 ? `减少阅读次数至 ${completedCount - 1} 遍` : '取消读完并重置为未读'}
                className="btn-ghost-action !px-2 !py-1 font-mono-num font-semibold"
              >
                -1
              </button>
              <button
                type="button"
                onClick={runPrimaryAction}
                title={primaryAction.label}
                className="btn-ghost-action !px-2 !py-1 font-semibold"
                style={{ color: 'var(--accent-ocean)' }}
              >
                <RotateCw className="w-3 h-3" />
                <span>{primaryAction.shortLabel}</span>
              </button>
            </div>
          ) : book.status === 'reading' && primaryAction.isStatic ? (
            <span
              className="px-2.5 py-1 rounded-full text-xs font-semibold font-mono-num"
              style={{ backgroundColor: 'var(--accent-gold-soft)', color: 'var(--accent-gold)' }}
              title="当前主读"
            >
              {primaryAction.label}
            </span>
          ) : (
            <div className="flex items-center gap-1.5">
              {book.status === 'reading' && (
                <span
                  className="px-2 py-1 rounded-full text-[11px] font-semibold font-mono-num"
                  style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
                  title={book.isPinned ? '当前主读' : '在读进度'}
                >
                  {isRereading ? `第${completedCount + 1}遍 ` : ''}
                  {book.progressPercent}%
                </span>
              )}
              <button
                type="button"
                onClick={runPrimaryAction}
                title={primaryAction.label}
                className="px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer transition-transform active:scale-95"
                style={{ backgroundColor: 'var(--accent-gold-bright)', color: 'var(--text-on-gold)' }}
              >
                {primaryAction.shortLabel}
              </button>
            </div>
          )}
        </div>
      </article>
    );
  };

  return (
    <div className="space-y-4">
      {/* 第 1 层：统一编辑部顶栏（眉标 + 衬线标题 + 能力元信息 + 导入 + 添书） */}
      <header className="flex items-end justify-between gap-3">
        <div className="min-w-0">
          <div className="editorial-eyebrow">FREE READING LIBRARY · {state.books.length} VOLUMES</div>
          <h1 className="page-title mt-0.5 truncate">自由书库</h1>
          <div
            className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] font-mono-num"
            style={{ color: 'var(--text-tertiary)' }}
          >
            <span>当前能力 {ability.abilityLexile}L</span>
            <span aria-hidden="true">·</span>
            <span>由「设置 → 能力与目标」统一校准</span>
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setImportOpen(true)}
            className="h-9 px-2.5 sm:px-3 rounded-full text-xs sm:text-sm font-medium inline-flex items-center gap-1.5 cursor-pointer transition-opacity hover:opacity-85"
            style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-primary)' }}
          >
            <Upload className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">批量导入</span>
            <span className="sm:hidden">导入</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setEditingBook(null);
              setEditModalOpen(true);
            }}
            className="h-9 px-3 sm:px-3.5 rounded-full text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-transform active:scale-95"
            style={{ backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }}
          >
            <Plus className="w-4 h-4" />
            <span>添新书</span>
          </button>
        </div>
      </header>

      {/* 第 2 层：极简双行合并工具栏（搜索 + 视图图标 + 4 个快筛胶囊） */}
      <section className="space-y-2.5">
        <div className="flex items-center gap-2">
          <div className="relative flex-1 min-w-0">
            <Search
              className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{ color: 'var(--text-tertiary)' }}
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜书名、系列或亮点..."
              className="w-full h-10 pl-10 pr-3 rounded-full text-xs sm:text-sm focus:outline-none"
              style={{
                backgroundColor: 'var(--bg-surface)',
                boxShadow: 'var(--shadow-card)',
                border: '1px solid var(--border-hairline)',
              }}
            />
          </div>

          <div
            className="shrink-0 inline-flex p-1 rounded-full border"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}
            role="group"
            aria-label="视图切换"
          >
            <button
              type="button"
              onClick={() => setSubView('series')}
              title="按系列书架"
              aria-label="按系列书架"
              aria-pressed={subView === 'series'}
              className="w-8 h-8 rounded-full inline-flex items-center justify-center cursor-pointer transition-all"
              style={
                subView === 'series'
                  ? { backgroundColor: 'var(--text-primary)', color: 'var(--bg-surface)' }
                  : { color: 'var(--text-tertiary)' }
              }
            >
              <Layers className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setSubView('books')}
              title="按行动平铺"
              aria-label="按行动平铺"
              aria-pressed={subView === 'books'}
              className="w-8 h-8 rounded-full inline-flex items-center justify-center cursor-pointer transition-all"
              style={
                subView === 'books'
                  ? { backgroundColor: 'var(--text-primary)', color: 'var(--bg-surface)' }
                  : { color: 'var(--text-tertiary)' }
              }
            >
              <List className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Top 快筛只保留 4 项：全部 / 适合我 / 内置可读 / 筛选 (N)，其余条件收进草稿弹窗 */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setFilters(resetAllFilters());
              setQuery('');
            }}
            className="shrink-0 h-8 px-3 rounded-full text-xs font-semibold cursor-pointer transition-all"
            style={
              allQuickActive
                ? { backgroundColor: 'var(--text-primary)', color: 'var(--bg-surface)', border: '1px solid transparent' }
                : { backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)', border: '1px solid var(--border-hairline)' }
            }
          >
            全部
          </button>

          <button
            type="button"
            onClick={() =>
              setFilters((prev) => ({ ...prev, match: prev.match === 'sweet' ? 'all' : 'sweet' }))
            }
            className="shrink-0 h-8 px-3 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-all"
            style={
              filters.match === 'sweet'
                ? { backgroundColor: 'var(--accent-gold-bright)', color: 'var(--text-on-gold)', border: '1px solid transparent' }
                : { backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)', border: '1px solid var(--border-hairline)' }
            }
          >
            {filters.match !== 'sweet' && (
              <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: 'var(--accent-gold-bright)' }} aria-hidden="true" />
            )}
            <span>适合我</span>
            <span className="font-mono-num opacity-75">{matchCounts.fluent + matchCounts.iPlusOne}</span>
          </button>

          <button
            type="button"
            onClick={() =>
              setFilters((prev) => ({
                ...prev,
                availability: prev.availability === 'local' ? 'all' : 'local',
              }))
            }
            className="shrink-0 h-8 px-3 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-all"
            style={
              filters.availability === 'local'
                ? { backgroundColor: 'var(--accent-emerald)', color: '#ffffff', border: '1px solid transparent' }
                : { backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)', border: '1px solid var(--border-hairline)' }
            }
            title="只看已内置 PDF、可直接在应用内打开的书"
          >
            <BookOpenCheck className="w-3.5 h-3.5" aria-hidden="true" />
            <span>内置可读</span>
          </button>

          <button
            type="button"
            onClick={openFilterDialog}
            aria-haspopup="dialog"
            className="shrink-0 h-8 px-3 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-all"
            style={
              activeFilterCount > 0
                ? { backgroundColor: 'var(--accent-ocean-soft)', color: 'var(--accent-ocean)', border: '1px solid var(--accent-ocean-ring)' }
                : { backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)', border: '1px solid var(--border-hairline)' }
            }
          >
            <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
            <span>筛选</span>
            {activeFilterCount > 0 && (
              <span className="font-mono-num font-bold">({activeFilterCount})</span>
            )}
          </button>
        </div>
      </section>

      {subView === 'books' && filters.series !== 'all' && (
        <div className="flex items-center justify-between px-3.5 py-2 rounded-2xl editorial-subtle text-xs">
          <span>
            正在浏览系列：<strong style={{ color: 'var(--accent-ocean)' }}>{filters.series}</strong>
          </span>
          <button
            type="button"
            onClick={() => setFilters((prev) => ({ ...prev, series: 'all' }))}
            className="inline-flex items-center gap-1 font-medium cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
          >
            <X className="w-3.5 h-3.5" />
            <span>查看全部</span>
          </button>
        </div>
      )}

      {/* 主视图：默认按系列折叠书架 / 可切换按行动平铺 + 桌面双栏 Master-Detail */}
      {filteredBooks.length === 0 ? (
        <div className="editorial-card p-10 text-center space-y-3">
          <BookOpen className="w-7 h-7 mx-auto opacity-40" />
          <p className="text-sm font-medium">
            {state.books.length === 0 ? '书库当前为空' : '没有符合条件的书目'}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            {state.books.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setFilters(resetAllFilters());
                  setQuery('');
                }}
                className="text-xs font-medium underline cursor-pointer"
                style={{ color: 'var(--accent-ocean)' }}
              >
                重置全部筛选
              </button>
            )}
            <button
              type="button"
              onClick={() => setTrashOpen(true)}
              className="px-3.5 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              style={
                state.trashedBooks.length > 0
                  ? { backgroundColor: 'var(--accent-amber-soft)', color: 'var(--accent-amber)' }
                  : { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }
              }
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>
                {state.trashedBooks.length > 0 ? `打开垃圾箱 (${state.trashedBooks.length})` : '查看垃圾箱'}
              </span>
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* 左侧：按系列折叠书架 或 按行动平铺（7 列） */}
          <div className="lg:col-span-7 space-y-4">
            {subView === 'series' ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs px-1" style={{ color: 'var(--text-tertiary)' }}>
                  <span>
                    共 {seriesGrouped.seriesGroups.length} 个系列 · {filteredBooks.length} 本书
                    {seriesGrouped.reading.length > 0 ? `（含 ${seriesGrouped.reading.length} 本在读）` : ''}
                  </span>
                  <div className="flex items-center gap-3">
                    <span className="hidden lg:inline font-mono-num">键盘 ↑↓ 快速切书</span>
                    <button
                      type="button"
                      onClick={() => setTrashOpen(true)}
                      className="inline-flex items-center gap-1 font-medium cursor-pointer rounded-full transition-opacity hover:opacity-85"
                      style={
                        state.trashedBooks.length > 0
                          ? {
                              backgroundColor: 'var(--accent-amber-soft)',
                              color: 'var(--accent-amber)',
                              padding: '2px 8px',
                            }
                          : { color: 'var(--text-tertiary)' }
                      }
                      title="打开书单垃圾箱，找回已删除的书单或书目"
                    >
                      <Trash2 className="w-3 h-3" aria-hidden="true" />
                      <span>
                        {state.trashedBooks.length > 0 ? `垃圾箱 (${state.trashedBooks.length})` : '垃圾箱'}
                      </span>
                    </button>
                    {seriesGrouped.seriesGroups.length > 0 && (
                      <button
                        type="button"
                        onClick={toggleAllSeriesGroups}
                        className="font-medium underline underline-offset-2 cursor-pointer"
                        style={{ color: 'var(--accent-ocean)' }}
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
                    <div className="space-y-2">{seriesGrouped.reading.map((b) => renderBookRow(b, false))}</div>
                  </div>
                )}

                {seriesGrouped.seriesGroups.length > 0 && (
                  <div className="space-y-2.5">
                    {seriesGrouped.seriesGroups.map((group) => {
                      const expanded = isSeriesExpanded(group.series);
                      const pct = Math.min(100, Math.round((group.doneInSeries / Math.max(1, group.totalInSeries)) * 100));
                      const lexileText =
                        group.lexileMin !== null && group.lexileMax !== null
                          ? group.lexileMin === group.lexileMax
                            ? `${group.lexileMin}L`
                            : `${group.lexileMin}L–${group.lexileMax}L`
                          : '未评级';

                      return (
                        <section
                          key={group.series}
                          className="rounded-2xl border overflow-hidden transition-all"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: expanded ? 'var(--accent-ocean-ring)' : 'var(--border-hairline)',
                            boxShadow: expanded ? '0 10px 26px -18px rgba(2, 132, 199, 0.35)' : undefined,
                          }}
                        >
                          <div
                            className="flex items-center justify-between gap-2 px-3.5 py-3 cursor-pointer select-none transition-colors hover:opacity-95"
                            role="button"
                            tabIndex={0}
                            aria-expanded={expanded}
                            onClick={() => toggleSeriesGroup(group.series)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                toggleSeriesGroup(group.series);
                              }
                            }}
                          >
                            <div className="flex items-center gap-3 min-w-0 flex-1">
                              <SeriesCoverStack
                                primaryTopic={group.primaryTopic}
                                customTopics={state.customTopics}
                                stage={group.stage}
                              />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <ChevronRight
                                    className={`w-4 h-4 shrink-0 transition-transform duration-150 ${expanded ? 'rotate-90' : ''}`}
                                    style={{ color: 'var(--text-tertiary)' }}
                                  />
                                  <h2 className="text-sm sm:text-base font-semibold tracking-tight truncate">
                                    {group.series}
                                  </h2>
                                  {group.totalInSeries > 0 && group.doneInSeries === group.totalInSeries && (
                                    <span
                                      className="shrink-0 inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[10px] font-bold"
                                      style={{ backgroundColor: 'var(--accent-gold-soft)', color: 'var(--accent-gold)' }}
                                    >
                                      <Award className="w-3 h-3" />
                                      已集齐
                                    </span>
                                  )}
                                </div>
                                <div
                                  className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs font-mono-num mt-0.5 pl-5"
                                  style={{ color: 'var(--text-tertiary)' }}
                                >
                                  <span>{group.stage === 0 ? 'Stage 0 热身' : `Stage ${group.stage}`}</span>
                                  <span>·</span>
                                  <span>{lexileText}</span>
                                  {group.doneInSeries > 0 && (
                                    <>
                                      <span>·</span>
                                      <span style={{ color: 'var(--accent-emerald)' }}>
                                        已读 {group.doneInSeries}/{group.totalInSeries}
                                      </span>
                                    </>
                                  )}
                                  {group.acquiredInGroup > 0 && (
                                    <>
                                      <span>·</span>
                                      <span style={{ color: 'var(--accent-ocean)' }}>
                                        可读 {group.acquiredInGroup}
                                      </span>
                                    </>
                                  )}
                                </div>
                              </div>
                            </div>

                            <div className="shrink-0 flex items-center gap-2">
                              {group.searchKeyword && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void copySeriesKeyword(group.series, group.searchKeyword!);
                                  }}
                                  className="hidden sm:inline-flex px-2.5 py-1 rounded-full text-[11px] font-medium items-center gap-1 editorial-subtle cursor-pointer hover:opacity-85"
                                  style={{ color: 'var(--text-secondary)' }}
                                >
                                  {copiedSeries === group.series ? (
                                    <>
                                      <Check className="w-3 h-3" style={{ color: 'var(--accent-emerald)' }} />
                                      <span>已复制</span>
                                    </>
                                  ) : (
                                    <>
                                      <Download className="w-3 h-3" />
                                      <span>搜合集</span>
                                    </>
                                  )}
                                </button>
                              )}
                              <span
                                className="px-2.5 py-1 rounded-full text-[11px] font-mono-num font-semibold"
                                style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
                              >
                                {group.books.length} 本
                              </span>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setPendingDeleteSeries(group.series);
                                }}
                                onKeyDown={(e) => e.stopPropagation()}
                                aria-label={`删除书单「${group.series}」`}
                                title={`将「${group.series}」书单移入垃圾箱`}
                                className="w-7 h-7 rounded-full inline-flex items-center justify-center cursor-pointer transition-colors hover:opacity-85"
                                style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}
                              >
                                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                            </div>
                          </div>

                          {/* 极细系列阅读进度条 */}
                          <div className="h-[2px] w-full" style={{ backgroundColor: 'var(--bg-subtle)' }}>
                            <div
                              className="h-full transition-all duration-300"
                              style={{
                                width: `${pct}%`,
                                backgroundColor:
                                  group.doneInSeries === group.totalInSeries && group.totalInSeries > 0
                                    ? 'var(--accent-emerald)'
                                    : 'var(--accent-ocean)',
                              }}
                            />
                          </div>

                          {expanded && (
                            <div
                              className="p-3 space-y-2 border-t"
                              style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-subtle)' }}
                            >
                              {group.searchKeyword && (
                                <div className="flex sm:hidden justify-end">
                                  <button
                                    type="button"
                                    onClick={() => void copySeriesKeyword(group.series, group.searchKeyword!)}
                                    className="px-2.5 py-1 rounded-full text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                                    style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}
                                  >
                                    {copiedSeries === group.series ? (
                                      <>
                                        <Check className="w-3 h-3" style={{ color: 'var(--accent-emerald)' }} />
                                        <span>已复制合集词</span>
                                      </>
                                    ) : (
                                      <>
                                        <Download className="w-3 h-3" />
                                        <span>搜系列合集</span>
                                      </>
                                    )}
                                  </button>
                                </div>
                              )}
                              {group.books.map((b) => renderBookRow(b, true))}
                            </div>
                          )}
                        </section>
                      );
                    })}
                  </div>
                )}

                {seriesGrouped.done.length > 0 && (
                  <details className="lexi-details group rounded-2xl border overflow-hidden" style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}>
                    <summary className="px-4 py-3 flex items-center justify-between text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                      <span className="inline-flex items-center gap-1.5">
                        <ChevronDown className="w-4 h-4 transition-transform group-open:rotate-180" />
                        <span>已读完归档 ({seriesGrouped.done.length} 本)</span>
                      </span>
                      <span style={{ color: 'var(--text-tertiary)' }}>展开回味、重读或放回</span>
                    </summary>
                    <div className="px-3 pb-3 space-y-2">{seriesGrouped.done.map((b) => renderBookRow(b, false))}</div>
                  </details>
                )}

                {seriesGrouped.dropped.length > 0 && (
                  <details className="lexi-details group rounded-2xl border overflow-hidden" style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}>
                    <summary className="px-4 py-3 flex items-center justify-between text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                      <span className="inline-flex items-center gap-1.5">
                        <ChevronDown className="w-4 h-4 transition-transform group-open:rotate-180" />
                        <span>已无罪放下 ({seriesGrouped.dropped.length} 本)</span>
                      </span>
                      <span style={{ color: 'var(--text-tertiary)' }}>随时可重新捡起</span>
                    </summary>
                    <div className="px-3 pb-3 space-y-2">{seriesGrouped.dropped.map((b) => renderBookRow(b, false))}</div>
                  </details>
                )}
              </>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs px-1" style={{ color: 'var(--text-tertiary)' }}>
                  <span>共 {filteredBooks.length} 本书 · 按行动优先级自动分组</span>
                  <div className="flex items-center gap-3">
                    <span className="hidden lg:inline font-mono-num">键盘 ↑↓ 快速切书</span>
                    <button
                      type="button"
                      onClick={() => setTrashOpen(true)}
                      className="inline-flex items-center gap-1 font-medium cursor-pointer rounded-full transition-opacity hover:opacity-85"
                      style={
                        state.trashedBooks.length > 0
                          ? {
                              backgroundColor: 'var(--accent-amber-soft)',
                              color: 'var(--accent-amber)',
                              padding: '2px 8px',
                            }
                          : { color: 'var(--text-tertiary)' }
                      }
                      title="打开书单垃圾箱，找回已删除的书单或书目"
                    >
                      <Trash2 className="w-3 h-3" aria-hidden="true" />
                      <span>
                        {state.trashedBooks.length > 0 ? `垃圾箱 (${state.trashedBooks.length})` : '垃圾箱'}
                      </span>
                    </button>
                  </div>
                </div>

                {grouped.reading.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-semibold px-1" style={{ color: 'var(--accent-gold)' }}>
                      在读中 ({grouped.reading.length})
                    </div>
                    <div className="space-y-2">{grouped.reading.map((b) => renderBookRow(b, false))}</div>
                  </div>
                )}

                {grouped.readyToRead.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-semibold px-1" style={{ color: 'var(--accent-emerald)' }}>
                      我已有文件 · 待读 ({grouped.readyToRead.length})
                    </div>
                    <div className="space-y-2">{grouped.readyToRead.map((b) => renderBookRow(b, false))}</div>
                  </div>
                )}

                {grouped.explore.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-semibold px-1" style={{ color: 'var(--text-secondary)' }}>
                      待探索书单 ({grouped.explore.length})
                    </div>
                    <div className="space-y-2">{grouped.explore.map((b) => renderBookRow(b, false))}</div>
                  </div>
                )}

                {grouped.done.length > 0 && (
                  <details className="lexi-details group rounded-2xl border overflow-hidden" style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}>
                    <summary className="px-4 py-3 flex items-center justify-between text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                      <span className="inline-flex items-center gap-1.5">
                        <ChevronDown className="w-4 h-4 transition-transform group-open:rotate-180" />
                        <span>已读完归档 ({grouped.done.length} 本)</span>
                      </span>
                      <span style={{ color: 'var(--text-tertiary)' }}>展开回味、重读或放回</span>
                    </summary>
                    <div className="px-3 pb-3 space-y-2">{grouped.done.map((b) => renderBookRow(b, false))}</div>
                  </details>
                )}

                {grouped.dropped.length > 0 && (
                  <details className="lexi-details group rounded-2xl border overflow-hidden" style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}>
                    <summary className="px-4 py-3 flex items-center justify-between text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                      <span className="inline-flex items-center gap-1.5">
                        <ChevronDown className="w-4 h-4 transition-transform group-open:rotate-180" />
                        <span>已无罪放下 ({grouped.dropped.length} 本)</span>
                      </span>
                      <span style={{ color: 'var(--text-tertiary)' }}>随时可重新捡起</span>
                    </summary>
                    <div className="px-3 pb-3 space-y-2">{grouped.dropped.map((b) => renderBookRow(b, false))}</div>
                  </details>
                )}
              </>
            )}
          </div>

          {/* 右侧：桌面端常驻粘性详情预览工作区（5 列，免弹窗） */}
          <aside className="hidden lg:block lg:col-span-5 sticky top-6">
            {selectedBook ? (
              <div className="editorial-card natgeo-frame p-5">
                <BookDetailContent
                  book={selectedBook}
                  customTopics={state.customTopics}
                  ability={ability}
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
                  onOpenFullEdit={(b) => {
                    setEditingBook(b);
                    setEditModalOpen(true);
                  }}
                />
              </div>
            ) : null}
          </aside>
        </div>
      )}

      {/* 草稿式更多筛选弹窗：点“查看 N 本书”才提交，X/背景/Esc 放弃草稿 */}
      <NativeDialog
        open={filterOpen}
        onClose={closeFilterDialog}
        title="筛选书单"
        subtitle="按阶段、适配度、可用性、主题、状态或系列筛选；关闭或按 Esc 将放弃本次修改"
      >
        {filterDraft && (
          <div className="space-y-5">
            <div className="space-y-2">
              <span className="text-xs font-semibold block" style={{ color: 'var(--text-secondary)' }}>
                阅读阶段
              </span>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => updateFilterDraft({ stage: 'all' })}
                  className="px-3 py-1.5 rounded-full text-xs font-medium cursor-pointer"
                  style={
                    filterDraft.stage === 'all'
                      ? { backgroundColor: 'var(--text-primary)', color: 'var(--bg-surface)' }
                      : { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }
                  }
                >
                  全部阶段
                </button>
                {([0, 1, 2, 3] as const).map((s) => {
                  const active = filterDraft.stage === s;
                  return (
                    <button
                      key={s}
                      type="button"
                      onClick={() => updateFilterDraft({ stage: active ? 'all' : s })}
                      className="px-3 py-1.5 rounded-full text-xs font-medium cursor-pointer"
                      style={
                        active
                          ? { backgroundColor: 'var(--text-primary)', color: 'var(--bg-surface)' }
                          : { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }
                      }
                    >
                      {s === 0 ? 'Stage 0 热身' : `Stage ${s}`}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2">
              <span className="text-xs font-semibold block" style={{ color: 'var(--text-secondary)' }}>
                适配度
              </span>
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    { key: 'all', label: '全部适配度' },
                    { key: 'sweet', label: '适合我（通畅 + i+1）' },
                    { key: 'fluent', label: `通畅 ${ability.fluentRange.min}–${ability.fluentRange.max}L` },
                    { key: 'i_plus_1', label: `i+1 ${ability.iPlusOneRange.min}–${ability.iPlusOneRange.max}L` },
                  ] as const
                ).map((opt) => {
                  const active = filterDraft.match === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => updateFilterDraft({ match: opt.key })}
                      className="px-3 py-1.5 rounded-full text-xs font-medium cursor-pointer"
                      style={
                        active
                          ? { backgroundColor: 'var(--text-primary)', color: 'var(--bg-surface)' }
                          : { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }
                      }
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2">
              <span className="text-xs font-semibold block" style={{ color: 'var(--text-secondary)' }}>
                可用性
              </span>
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    { key: 'all', label: '全部' },
                    { key: 'local', label: '内置可读' },
                    { key: 'owned', label: '我已有文件' },
                    { key: 'missing', label: '待获取' },
                  ] as const
                ).map((opt) => {
                  const active = filterDraft.availability === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => updateFilterDraft({ availability: opt.key })}
                      className="px-3 py-1.5 rounded-full text-xs font-medium cursor-pointer"
                      style={
                        active
                          ? { backgroundColor: 'var(--text-primary)', color: 'var(--bg-surface)' }
                          : { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }
                      }
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2">
              <span className="text-xs font-semibold block" style={{ color: 'var(--text-secondary)' }}>
                题材与主题
              </span>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => updateFilterDraft({ topic: 'all' })}
                  className="px-3 py-1.5 rounded-full text-xs font-medium cursor-pointer"
                  style={
                    filterDraft.topic === 'all'
                      ? { backgroundColor: 'var(--text-primary)', color: 'var(--bg-surface)' }
                      : { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }
                  }
                >
                  全部主题
                </button>
                {getAllTopics(state.customTopics).map((t) => {
                  const active = filterDraft.topic === t.key;
                  return (
                    <button
                      key={t.key}
                      type="button"
                      onClick={() => updateFilterDraft({ topic: active ? 'all' : t.key })}
                      className="px-3 py-1.5 rounded-full text-xs font-medium cursor-pointer"
                      style={
                        active
                          ? { backgroundColor: t.color, color: '#ffffff' }
                          : { backgroundColor: t.softBg, color: t.color }
                      }
                    >
                      {t.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block space-y-1.5">
                <span className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                  阅读状态
                </span>
                <select
                  value={filterDraft.status}
                  onChange={(e) =>
                    updateFilterDraft({ status: e.target.value as LibraryFilterState['status'] })
                  }
                  className="w-full h-10 px-3 rounded-xl text-sm editorial-subtle focus:outline-none"
                >
                  <option value="all">全部状态</option>
                  <option value="reading">在读中</option>
                  <option value="want">待读</option>
                  <option value="done">已读完</option>
                  <option value="dropped">已无罪放下</option>
                </select>
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                  所属系列
                </span>
                <select
                  value={filterDraft.series}
                  onChange={(e) => updateFilterDraft({ series: e.target.value })}
                  className="w-full h-10 px-3 rounded-xl text-sm editorial-subtle focus:outline-none"
                >
                  <option value="all">全部系列</option>
                  {allSeriesOptions.map((series) => (
                    <option key={series} value={series}>
                      {series}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div
              className="flex items-center justify-between gap-2 pt-2 border-t"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <button
                type="button"
                onClick={() => setFilterDraft(resetAllFilters())}
                className="text-xs font-medium cursor-pointer"
                style={{ color: 'var(--text-secondary)' }}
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
          </div>
        )}
      </NativeDialog>

      {/* 移动端详情弹窗 */}
      <BookDetailDialog
        book={mobileDetailBook}
        customTopics={state.customTopics}
        ability={ability}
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
        onOpenFullEdit={(book) => {
          setEditingBook(book);
          setEditModalOpen(true);
        }}
      />

      {/* 批量导入自由书单弹窗 */}
      <BookImportDialog
        open={importOpen}
        existingBooks={state.books}
        customTopics={state.customTopics}
        abilitySnapshot={ability}
        aiPromptConfig={state.profile.aiPromptConfig}
        defaultLexile={ability.fvrTargetLexile}
        onClose={() => setImportOpen(false)}
        onOpenPromptConfig={onOpenPromptConfig}
        onImportBooks={onBatchImportBooks}
      />

      {/* 新增 / 完整编辑弹窗 */}
      <BookModal
        open={editModalOpen}
        editingBook={editingBook}
        existingBooks={state.books}
        customTopics={state.customTopics}
        abilitySnapshot={ability}
        aiPromptConfig={state.profile.aiPromptConfig}
        onClose={() => setEditModalOpen(false)}
        onSave={onSaveBook}
        onTrashBook={onTrashBook}
      />

      {/* 删除书单确认弹窗（移入垃圾箱） */}
      <NativeDialog
        open={Boolean(pendingDeleteInfo)}
        onClose={() => setPendingDeleteSeries(null)}
        title="移入书单垃圾箱"
        subtitle={pendingDeleteInfo ? `书单「${pendingDeleteInfo.series}」` : undefined}
      >
        {pendingDeleteInfo && (
          <div className="space-y-4">
            <p className="text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              将把书单「<strong>{pendingDeleteInfo.series}</strong>」中的全部{' '}
              <strong className="font-mono-num">{pendingDeleteInfo.totalCount}</strong> 本书移入垃圾箱。
              {pendingDeleteInfo.withRecords > 0 ? (
                <span>
                  {' '}其中包含 <strong className="font-mono-num">{pendingDeleteInfo.withRecords}</strong> 本已有阅读记录或笔记的书目。
                </span>
              ) : null}
              <br />
              所有进度与笔记都会完整暂存在垃圾箱中，随时可一键无损找回。
            </p>
            <div className="flex items-center justify-end gap-2 pt-2 border-t" style={{ borderColor: 'var(--border-hairline)' }}>
              <button
                type="button"
                onClick={() => setPendingDeleteSeries(null)}
                className="px-4 py-2 rounded-full text-sm font-medium editorial-subtle cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  const targetSeries = pendingDeleteInfo.series;
                  setPendingDeleteSeries(null);
                  onTrashSeries(targetSeries);
                }}
                className="px-5 py-2 rounded-full text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                style={{ backgroundColor: 'var(--accent-rose)', color: '#ffffff' }}
              >
                <Trash2 className="w-4 h-4" aria-hidden="true" />
                <span>移入垃圾箱</span>
              </button>
            </div>
          </div>
        )}
      </NativeDialog>

      {/* 书单垃圾箱弹窗 */}
      <TrashBinDialog
        open={trashOpen}
        trashedBooks={state.trashedBooks}
        onClose={() => setTrashOpen(false)}
        onRestoreSeries={onRestoreSeries}
        onRestoreBooks={onRestoreBooks}
        onPermanentlyDeleteTrashed={onPermanentlyDeleteTrashed}
      />
    </div>
  );
}
