import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { Headphones, X } from 'lucide-react';
import type { LibraryAudioTrack } from '@/lib/library/libraryManifest';
import { detectPdfPageCropRect } from '@/lib/media/pdfPageAssets';
import {
  computeReaderFitScale,
  findSpreadGroupIndex,
  findTextMatches,
  getSpreadGroups,
  loadPersistedPdfReaderState,
  resolveInitialPageIndex,
  resolveVisiblePageRange,
  savePersistedPdfReaderState,
  SPREAD_MIN_VIEWPORT_WIDTH,
  stepZoomScale,
  type CropRect,
  type PdfFitMode,
  type PdfTextMatch,
  type PdfViewMode,
  type PersistedPdfReaderState,
} from '@/lib/media/pdfReaderState';
import { formatDurationClock, getSavedReaderPage, saveReaderPosition } from '@/lib/media/readerSession';
import type { BookItem } from '@/types/lexiscope';
import { LocalAudioPlayer } from '@/features/audio/LocalAudioPlayer';
import { BottomProgressBar } from './BottomProgressBar';
import { FloatingMenuPill } from './FloatingMenuPill';
import { FloatingTopBar } from './FloatingTopBar';
import { PdfStage, type PdfStageHandle } from './PdfStage';
import type { PageHighlight, PageSize } from './PdfPageCanvas';
import { SearchBar } from './SearchBar';
import { flattenToc, TocDrawer, type TocItem } from './TocDrawer';

export interface PdfReaderShellProps {
  doc: PDFDocumentProxy;
  book: BookItem;
  audioTrack: LibraryAudioTrack | null;
  /** 顶栏返回：交由外层决定弹出结算面板还是直接关闭 */
  onExitRequest: () => void;
  /** 当前页与当前可见范围末页变化（0-indexed） */
  onPageChange?: (pageIndex0: number, visibleEndIndex0: number) => void;
  /** 活跃阅读秒数（页面可见且 3 分钟内活跃，或音频正在播放） */
  onReadingTick?: (activeSeconds: number) => void;
  onAudioPlayingChange?: (playing: boolean) => void;
  pauseAudioSignal?: number;
}

const DEFAULT_PAGE_SIZE: PageSize = { width: 612, height: 792 };
const FALLBACK_SCALE_WIDTH = 612;
const ACTIVE_WINDOW_MS = 180_000;
const POINTER_ACTIVITY_THROTTLE_MS = 1_000;
const PAGE_LOAD_CONCURRENCY = 6;
const PAGE_SIZE_BATCH_COMMIT = 24;

type RawOutline = NonNullable<Awaited<ReturnType<PDFDocumentProxy['getOutline']>>>;

/**
 * Apple Books 风格 PDF 阅读器主壳：
 * - 默认沉浸态（仅纸页 + 静默页码）；轻点中央 60% 唤出悬浮顶栏/进度条/胶囊菜单
 * - 固定浅中性灰舞台，不做主题换色，不对 Canvas 加任何色彩滤镜
 * - 状态（页码/视图/适配/缩放/裁边/书签）防抖 300ms 持久化到 pdf_reader:${bookId}
 */
export function PdfReaderShell({
  doc,
  book,
  audioTrack,
  onExitRequest,
  onPageChange,
  onReadingTick,
  onAudioPlayingChange,
  pauseAudioSignal = 0,
}: PdfReaderShellProps) {
  const totalPages = Math.max(1, doc.numPages || 1);
  const bookId = book.id;

  // 初始状态只解析一次（进度为 0 的重读/新开忽略旧位置）
  const initialRef = useRef<{ persisted: PersistedPdfReaderState | null; pageIndex: number } | null>(null);
  if (!initialRef.current) {
    const persisted = loadPersistedPdfReaderState(bookId, totalPages);
    const legacySaved = getSavedReaderPage(bookId);
    initialRef.current = {
      persisted,
      pageIndex: resolveInitialPageIndex(persisted, legacySaved, totalPages, book.progressPercent),
    };
  }
  const initial = initialRef.current;

  const [currentPageIndex, setCurrentPageIndex] = useState(initial.pageIndex);
  const [viewMode, setViewMode] = useState<PdfViewMode>(initial.persisted?.viewMode ?? 'single');
  const [fitMode, setFitMode] = useState<PdfFitMode>(initial.persisted?.fitMode ?? 'fit-page');
  const [zoomScale, setZoomScale] = useState(initial.persisted?.zoomScale ?? 1);
  const [autoCrop, setAutoCrop] = useState(initial.persisted?.autoCrop ?? false);
  const [coverAlone, setCoverAlone] = useState(initial.persisted?.coverAlone ?? true);
  const [bookmarks, setBookmarks] = useState<number[]>(initial.persisted?.bookmarks ?? []);
  // 滚动模式下的实际可见页范围（分页模式由 resolveVisiblePageRange 同步派生）
  const [scrollVisibleRange, setScrollVisibleRange] = useState<{ first: number; last: number }>(() => ({
    first: initial.pageIndex,
    last: initial.pageIndex,
  }));
  // 计时透明：3 分钟无操作且未播放音频时显式暂停
  const [timerPaused, setTimerPaused] = useState(false);
  // 音频可见性：控件隐藏时仍显示「正在听 · mm:ss」
  const [audioPlaying, setAudioPlaying] = useState(false);
  const [listenSeconds, setListenSeconds] = useState(0);

  // 沉浸态默认：控件全部隐藏
  const [controlsVisible, setControlsVisible] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [tocOpen, setTocOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [jumpOpen, setJumpOpen] = useState(false);
  const [jumpValue, setJumpValue] = useState('');

  // 文档派生数据
  const [pageSizes, setPageSizes] = useState<Record<number, PageSize>>({});
  const [cropRects, setCropRects] = useState<Record<number, CropRect | null>>({});
  const [outline, setOutline] = useState<TocItem[]>([]);
  const [avail, setAvail] = useState({ w: 0, h: 0 });
  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1280
  );
  const [scrollRequest, setScrollRequest] = useState<{ pageIndex: number; nonce: number } | null>(null);
  const initialScrollSyncedRef = useRef(false);

  // 书内搜索
  const [searchQuery, setSearchQuery] = useState('');
  const [matches, setMatches] = useState<PdfTextMatch[]>([]);
  const [activeMatchIndex, setActiveMatchIndex] = useState(-1);
  const [searching, setSearching] = useState(false);

  const stageRef = useRef<PdfStageHandle>(null);
  const shellRootRef = useRef<HTMLDivElement>(null);
  const jumpInputRef = useRef<HTMLInputElement>(null);
  const lastInteractionRef = useRef(Date.now());
  const audioPlayingRef = useRef(false);
  const cropRequestedRef = useRef<Set<number>>(new Set());
  const pageTextsCacheRef = useRef<{ doc: PDFDocumentProxy; totalPages: number; pages: Array<string | undefined> } | null>(
    null
  );

  // 任何显式操作都刷新活跃时间并立即解除暂停提示
  const markActive = useCallback(() => {
    lastInteractionRef.current = Date.now();
    setTimerPaused((prev) => (prev ? false : prev));
  }, []);

  // 指针按下 / 移动（节流 1s）也视为活跃，覆盖长页静置与鼠标阅读
  useEffect(() => {
    const el = shellRootRef.current;
    if (!el) return;
    let lastMoveMark = 0;
    const onPointerDown = () => markActive();
    const onPointerMove = () => {
      const now = Date.now();
      if (now - lastMoveMark < POINTER_ACTIVITY_THROTTLE_MS) return;
      lastMoveMark = now;
      markActive();
    };
    el.addEventListener('pointerdown', onPointerDown, { passive: true });
    el.addEventListener('pointermove', onPointerMove, { passive: true });
    return () => {
      el.removeEventListener('pointerdown', onPointerDown);
      el.removeEventListener('pointermove', onPointerMove);
    };
  }, [markActive]);

  // 最新值 refs（供窗口级事件与异步回调读取）
  const currentPageIndexRef = useRef(currentPageIndex);
  const effectiveViewModeRef = useRef<PdfViewMode>('single');
  const coverAloneRef = useRef(coverAlone);
  const controlsVisibleRef = useRef(controlsVisible);
  const menuOpenRef = useRef(menuOpen);
  const tocOpenRef = useRef(tocOpen);
  const searchOpenRef = useRef(searchOpen);
  const jumpOpenRef = useRef(jumpOpen);
  const matchesRef = useRef(matches);
  const activeMatchIndexRef = useRef(activeMatchIndex);
  currentPageIndexRef.current = currentPageIndex;
  coverAloneRef.current = coverAlone;
  controlsVisibleRef.current = controlsVisible;
  menuOpenRef.current = menuOpen;
  tocOpenRef.current = tocOpen;
  searchOpenRef.current = searchOpen;
  jumpOpenRef.current = jumpOpen;
  matchesRef.current = matches;
  activeMatchIndexRef.current = activeMatchIndex;

  const canSpread = viewportWidth >= SPREAD_MIN_VIEWPORT_WIDTH;
  const effectiveViewMode: PdfViewMode = viewMode === 'spread' && !canSpread ? 'single' : viewMode;
  effectiveViewModeRef.current = effectiveViewMode;

  // 视口宽度监听（双页 ≥1024px 可用）
  useEffect(() => {
    let raf = 0;
    const onResize = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        setViewportWidth(window.innerWidth);
      });
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, []);

  // 持久化（防抖 300ms + 卸载兜底落盘）
  const persistedState = useMemo<PersistedPdfReaderState>(
    () => ({
      currentPage: currentPageIndex + 1,
      viewMode,
      fitMode,
      zoomScale,
      autoCrop,
      coverAlone,
      bookmarks,
      scrollOffsetRatio: 0,
    }),
    [currentPageIndex, viewMode, fitMode, zoomScale, autoCrop, coverAlone, bookmarks]
  );
  const latestPersistedRef = useRef(persistedState);
  latestPersistedRef.current = persistedState;
  useEffect(() => {
    const timer = window.setTimeout(() => savePersistedPdfReaderState(bookId, persistedState), 300);
    return () => window.clearTimeout(timer);
  }, [bookId, persistedState]);
  useEffect(() => {
    return () => {
      savePersistedPdfReaderState(bookId, latestPersistedRef.current);
    };
  }, [bookId]);

  // 两阶段并发加载所有页的原始尺寸（用于适配计算与连续滚动占位）：
  // Phase 1：优先并发读取当前页 ±2 窗口，并以首张有效视口尺寸估算未测页，首屏布局高度立即稳定
  // Phase 2：受限并发池（concurrency = 6）批量补齐剩余页面尺寸，文档切换或卸载时立即中止
  useEffect(() => {
    let cancelled = false;

    const fetchPageSize = async (pageNum: number): Promise<PageSize | null> => {
      if (cancelled) return null;
      try {
        const page = await doc.getPage(pageNum);
        if (cancelled) return null;
        const vp = page.getViewport({ scale: 1 });
        if (vp.width > 0 && vp.height > 0) {
          return { width: vp.width, height: vp.height };
        }
        return null;
      } catch {
        return null;
      }
    };

    (async () => {
      const anchorPage = Math.max(1, Math.min(totalPages, currentPageIndexRef.current + 1));
      const phase1Start = Math.max(1, anchorPage - 2);
      const phase1End = Math.min(totalPages, anchorPage + 2);
      const phase1Pages: number[] = [];
      for (let p = phase1Start; p <= phase1End; p += 1) phase1Pages.push(p);

      const phase1Entries = await Promise.all(
        phase1Pages.map(async (p) => [p, await fetchPageSize(p)] as const)
      );
      if (cancelled) return;

      let estimatedSize: PageSize | null = null;
      const anchorEntry = phase1Entries.find(([p, size]) => p === anchorPage && size !== null);
      if (anchorEntry?.[1]) {
        estimatedSize = anchorEntry[1];
      } else {
        const firstValid = phase1Entries.find(([, size]) => size !== null);
        if (firstValid?.[1]) estimatedSize = firstValid[1];
      }

      const initialSizes: Record<number, PageSize> = {};
      if (estimatedSize) {
        for (let p = 1; p <= totalPages; p += 1) {
          initialSizes[p] = estimatedSize;
        }
      }
      for (const [p, size] of phase1Entries) {
        if (size) initialSizes[p] = size;
      }
      setPageSizes(initialSizes);

      const phase1Set = new Set(phase1Pages);
      const remainingPages: number[] = [];
      for (let p = 1; p <= totalPages; p += 1) {
        if (!phase1Set.has(p)) remainingPages.push(p);
      }
      if (remainingPages.length === 0 || cancelled) return;

      let cursor = 0;
      let processedSinceFlush = 0;
      let pendingPatch: Record<number, PageSize> = {};
      let hasPendingPatch = false;

      const flushPatch = () => {
        if (cancelled || !hasPendingPatch) return;
        const patch = pendingPatch;
        pendingPatch = {};
        hasPendingPatch = false;
        processedSinceFlush = 0;
        setPageSizes((prev) => ({ ...prev, ...patch }));
      };

      const workerCount = Math.min(PAGE_LOAD_CONCURRENCY, remainingPages.length);
      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          while (!cancelled) {
            const idx = cursor;
            if (idx >= remainingPages.length) break;
            cursor += 1;
            const pageNum = remainingPages[idx];
            const size = await fetchPageSize(pageNum);
            if (cancelled) return;
            if (size) {
              const differs =
                !estimatedSize ||
                Math.abs(size.width - estimatedSize.width) > 0.5 ||
                Math.abs(size.height - estimatedSize.height) > 0.5;
              if (differs) {
                pendingPatch[pageNum] = size;
                hasPendingPatch = true;
              }
            }
            processedSinceFlush += 1;
            if (hasPendingPatch && processedSinceFlush >= PAGE_SIZE_BATCH_COMMIT) {
              flushPatch();
            }
          }
        })
      );
      flushPatch();
    })();

    return () => {
      cancelled = true;
    };
  }, [doc, totalPages]);

  // 文档切换时重置按页缓存（自动裁边与全文索引）
  useEffect(() => {
    cropRequestedRef.current.clear();
    setCropRects({});
    pageTextsCacheRef.current = null;
  }, [doc, totalPages]);

  // 解析 PDF Outline → 目录树
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const raw = await doc.getOutline();
        if (!raw || raw.length === 0) {
          if (!cancelled) setOutline([]);
          return;
        }
        const resolveDest = async (dest: unknown): Promise<number | null> => {
          try {
            let explicit = dest;
            if (typeof explicit === 'string') explicit = await doc.getDestination(explicit);
            if (!Array.isArray(explicit) || explicit.length === 0) return null;
            const first = explicit[0];
            let pageIndex: number;
            if (typeof first === 'number') {
              pageIndex = Math.floor(first);
            } else {
              pageIndex = await doc.getPageIndex(first as Parameters<PDFDocumentProxy['getPageIndex']>[0]);
            }
            if (!Number.isFinite(pageIndex)) return null;
            return Math.max(0, Math.min(totalPages - 1, pageIndex));
          } catch {
            return null;
          }
        };
        const convert = async (items: RawOutline): Promise<TocItem[]> => {
          const out: TocItem[] = [];
          for (const item of items) {
            const pageIndex = await resolveDest(item.dest);
            const children = item.items && item.items.length > 0 ? await convert(item.items) : [];
            out.push({ title: (item.title ?? '').trim() || '未命名章节', pageIndex, children });
          }
          return out;
        };
        const converted = await convert(raw);
        if (!cancelled) setOutline(converted);
      } catch {
        if (!cancelled) setOutline([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [doc, totalPages]);

  // 自动裁边：按需扫描窗口内页面的白边（每页只计算一次）
  const requestCrop = useCallback(
    (pageNumber: number) => {
      if (cropRequestedRef.current.has(pageNumber)) return;
      cropRequestedRef.current.add(pageNumber);
      void detectPdfPageCropRect(doc, pageNumber).then((rect) => {
        setCropRects((prev) => ({ ...prev, [pageNumber]: rect }));
      });
    },
    [doc]
  );
  useEffect(() => {
    if (!autoCrop) return;
    const groups = getSpreadGroups(totalPages, coverAlone);
    const gIdx = findSpreadGroupIndex(groups, currentPageIndex);
    if (effectiveViewMode === 'spread') {
      for (let g = gIdx - 1; g <= gIdx + 1; g += 1) {
        for (const p of groups[g] ?? []) requestCrop(p + 1);
      }
    } else {
      for (let p = currentPageIndex - 2; p <= currentPageIndex + 2; p += 1) {
        if (p >= 0 && p < totalPages) requestCrop(p + 1);
      }
    }
  }, [autoCrop, totalPages, coverAlone, currentPageIndex, effectiveViewMode, requestCrop]);

  // 适配与缩放
  const cropFor = useCallback(
    (pageIndex0: number): CropRect | null => (autoCrop ? cropRects[pageIndex0 + 1] ?? null : null),
    [autoCrop, cropRects]
  );
  const effectiveBase = useCallback(
    (pageIndex0: number): PageSize => {
      const base = pageSizes[pageIndex0 + 1] ?? DEFAULT_PAGE_SIZE;
      const crop = cropFor(pageIndex0);
      return { width: base.width * (crop?.w ?? 1), height: base.height * (crop?.h ?? 1) };
    },
    [pageSizes, cropFor]
  );
  const spreadGroups = useMemo(() => getSpreadGroups(totalPages, coverAlone), [totalPages, coverAlone]);
  const spreadGroupIndex = useMemo(
    () => findSpreadGroupIndex(spreadGroups, currentPageIndex),
    [spreadGroups, currentPageIndex]
  );
  const visibleSpreadPages = useMemo<number[]>(() => {
    if (effectiveViewMode !== 'spread') return [currentPageIndex];
    return spreadGroups[spreadGroupIndex] ?? [currentPageIndex];
  }, [effectiveViewMode, spreadGroups, spreadGroupIndex, currentPageIndex]);

  // 当前可见页范围（0-indexed）：分页模式同步派生，滚动模式取 PdfStage 汇报的实际可见页
  const visibleRangeNow = useMemo<{ first: number; last: number }>(() => {
    if (effectiveViewMode === 'scroll') {
      return {
        first: Math.min(currentPageIndex, scrollVisibleRange.first),
        last: Math.max(currentPageIndex, scrollVisibleRange.last),
      };
    }
    const range = resolveVisiblePageRange(effectiveViewMode, totalPages, coverAlone, currentPageIndex);
    return { first: range.first, last: range.last };
  }, [effectiveViewMode, totalPages, coverAlone, currentPageIndex, scrollVisibleRange]);

  const handleVisibleRangeChange = useCallback((range: { first: number; last: number }) => {
    // 分页模式的可见范围由当前页/对页组同步派生，只有滚动模式需要接收舞台汇报
    if (effectiveViewModeRef.current !== 'scroll') return;
    setScrollVisibleRange((prev) => (prev.first === range.first && prev.last === range.last ? prev : range));
  }, []);

  // 若直接以连续滚动模式恢复到第 2+ 页，待舞台尺寸就绪后滚到续读页
  useEffect(() => {
    if (initialScrollSyncedRef.current) return;
    if (effectiveViewMode !== 'scroll') {
      initialScrollSyncedRef.current = true;
      return;
    }
    if (avail.w <= 0 || avail.h <= 0) return;
    initialScrollSyncedRef.current = true;
    if (initial.pageIndex > 0) {
      setScrollRequest((prev) => ({ pageIndex: initial.pageIndex, nonce: (prev?.nonce ?? 0) + 1 }));
    }
  }, [effectiveViewMode, avail.w, avail.h, initial.pageIndex]);

  const { fitBaseW, fitBaseH } = useMemo(() => {
    if (effectiveViewMode === 'spread') {
      let w = 0;
      let h = 0;
      for (const p of visibleSpreadPages) {
        const s = effectiveBase(p);
        w += s.width;
        h = Math.max(h, s.height);
      }
      return { fitBaseW: w || DEFAULT_PAGE_SIZE.width, fitBaseH: h || DEFAULT_PAGE_SIZE.height };
    }
    if (effectiveViewMode === 'scroll') {
      // 连续滚动模式采用全书统一参考尺寸（取已测页最大宽与最大高），避免跨封面/跨页时缩放跳变触发全页重绘
      let maxW = 0;
      let maxH = 0;
      for (const [pageStr, raw] of Object.entries(pageSizes)) {
        const idx0 = Number(pageStr) - 1;
        const crop = cropFor(idx0);
        const w = raw.width * (crop?.w ?? 1);
        const h = raw.height * (crop?.h ?? 1);
        if (w > maxW) maxW = w;
        if (h > maxH) maxH = h;
      }
      if (maxW > 0 && maxH > 0) {
        return { fitBaseW: maxW, fitBaseH: maxH };
      }
    }
    const s = effectiveBase(currentPageIndex);
    return {
      fitBaseW: s.width || DEFAULT_PAGE_SIZE.width,
      fitBaseH: s.height || DEFAULT_PAGE_SIZE.height,
    };
  }, [effectiveViewMode, visibleSpreadPages, effectiveBase, currentPageIndex, pageSizes, cropFor]);

  const fitScale = useMemo(() => {
    if (avail.w <= 0 || avail.h <= 0) return 0;
    return computeReaderFitScale(fitBaseW, fitBaseH, avail.w, avail.h, fitMode);
  }, [avail, fitBaseW, fitBaseH, fitMode]);
  const cssScale = (fitScale > 0 ? fitScale : FALLBACK_SCALE_WIDTH / fitBaseW) * zoomScale;

  // 缩放停手 120ms 后按新分辨率重绘（首帧未测得舞台尺寸前保持 0，避免无意义的 1x 抢跑重绘与竞态）
  const [renderScale, setRenderScale] = useState(() => (fitScale > 0 ? cssScale : 0));
  const renderScaleSettledRef = useRef(false);
  useEffect(() => {
    if (fitScale <= 0) return;
    if (!renderScaleSettledRef.current) {
      renderScaleSettledRef.current = true;
      setRenderScale(cssScale);
      return;
    }
    if (Math.abs(renderScale - cssScale) < 0.0001) return;
    const timer = window.setTimeout(() => setRenderScale(cssScale), 120);
    return () => window.clearTimeout(timer);
  }, [fitScale, cssScale, renderScale]);

  const handleAvailChange = useCallback((next: { w: number; h: number }) => {
    setAvail((prev) => (Math.abs(prev.w - next.w) < 0.5 && Math.abs(prev.h - next.h) < 0.5 ? prev : next));
  }, []);

  // 页面导航
  const navigateToPage = useCallback(
    (targetIdx0: number) => {
      const clamped = Math.max(0, Math.min(totalPages - 1, Math.floor(targetIdx0)));
      markActive();
      if (effectiveViewModeRef.current === 'scroll') {
        setScrollVisibleRange({ first: clamped, last: clamped });
        setScrollRequest((prev) => ({ pageIndex: clamped, nonce: (prev?.nonce ?? 0) + 1 }));
      }
      setCurrentPageIndex((prev) => (prev === clamped ? prev : clamped));
    },
    [totalPages, markActive]
  );

  const goPrev = useCallback(() => {
    markActive();
    if (effectiveViewModeRef.current === 'scroll') {
      stageRef.current?.scrollByScreen('prev');
      return;
    }
    const cur = currentPageIndexRef.current;
    if (effectiveViewModeRef.current === 'spread') {
      const groups = getSpreadGroups(totalPages, coverAloneRef.current);
      const g = findSpreadGroupIndex(groups, cur);
      if (g > 0) navigateToPage(groups[g - 1][0]);
      return;
    }
    if (cur > 0) navigateToPage(cur - 1);
  }, [navigateToPage, totalPages, markActive]);

  const goNext = useCallback(() => {
    markActive();
    if (effectiveViewModeRef.current === 'scroll') {
      stageRef.current?.scrollByScreen('next');
      return;
    }
    const cur = currentPageIndexRef.current;
    if (effectiveViewModeRef.current === 'spread') {
      const groups = getSpreadGroups(totalPages, coverAloneRef.current);
      const g = findSpreadGroupIndex(groups, cur);
      if (g < groups.length - 1) navigateToPage(groups[g + 1][0]);
      return;
    }
    if (cur < totalPages - 1) navigateToPage(cur + 1);
  }, [navigateToPage, totalPages, markActive]);

  const handleScrollActivity = useCallback(() => {
    markActive();
  }, [markActive]);

  const handleVisiblePageChange = useCallback(
    (pageIndex0: number) => {
      if (effectiveViewModeRef.current === 'scroll' && !initialScrollSyncedRef.current) return;
      markActive();
      setCurrentPageIndex((prev) => (prev === pageIndex0 ? prev : pageIndex0));
    },
    [markActive]
  );

  // 向上汇报当前页、可见范围末页 + 兼容旧版续读位置
  const onPageChangeRef = useRef(onPageChange);
  onPageChangeRef.current = onPageChange;
  useEffect(() => {
    const lastVisible = Math.min(totalPages - 1, Math.max(currentPageIndex, visibleRangeNow.last));
    onPageChangeRef.current?.(currentPageIndex, lastVisible);
    saveReaderPosition(bookId, currentPageIndex);
    markActive();
  }, [bookId, currentPageIndex, visibleRangeNow.last, totalPages, markActive]);

  // 活跃阅读计时：页面可见且 3 分钟内有操作或音频正在播放时累计，空闲时显式暂停
  const onReadingTickRef = useRef(onReadingTick);
  onReadingTickRef.current = onReadingTick;
  useEffect(() => {
    let prev = Date.now();
    let accum = 0;
    const id = window.setInterval(() => {
      const now = Date.now();
      const delta = Math.min(2, Math.max(0, (now - prev) / 1000));
      const intervalStart = prev;
      prev = now;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      // 音频播放始终视为活跃；否则以区间起点判断是否仍在 3 分钟活跃窗口内
      const paused = !audioPlayingRef.current && intervalStart - lastInteractionRef.current >= ACTIVE_WINDOW_MS;
      setTimerPaused((prevPaused) => (prevPaused === paused ? prevPaused : paused));
      if (paused) return;
      accum += delta;
      if (accum >= 1) {
        const whole = Math.floor(accum);
        accum -= whole;
        onReadingTickRef.current?.(whole);
      }
    }, 500);
    return () => window.clearInterval(id);
  }, []);

  // 音频播放状态：转发给外层计时，并驱动隐藏控件时的「正在听」指示
  const onAudioPlayingChangeRef = useRef(onAudioPlayingChange);
  onAudioPlayingChangeRef.current = onAudioPlayingChange;
  const handleAudioPlayingChange = useCallback(
    (playing: boolean) => {
      audioPlayingRef.current = playing;
      setAudioPlaying(playing);
      if (playing) markActive();
      onAudioPlayingChangeRef.current?.(playing);
    },
    [markActive]
  );
  useEffect(() => {
    if (!audioPlaying) return;
    const id = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      setListenSeconds((sec) => sec + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [audioPlaying]);

  // 搜索：受限并发池（concurrency = 6）按页提取全文，保留页序并响应取消
  const loadAllPageTexts = useCallback(
    async (signal?: AbortSignal): Promise<string[] | null> => {
      let entry = pageTextsCacheRef.current;
      if (!entry || entry.doc !== doc || entry.totalPages !== totalPages) {
        entry = { doc, totalPages, pages: new Array<string | undefined>(totalPages) };
        pageTextsCacheRef.current = entry;
      }
      const cache = entry.pages;
      const missingIndices: number[] = [];
      for (let i = 0; i < totalPages; i += 1) {
        if (cache[i] === undefined) missingIndices.push(i);
      }
      if (missingIndices.length > 0) {
        let cursor = 0;
        const workerCount = Math.min(PAGE_LOAD_CONCURRENCY, missingIndices.length);
        await Promise.all(
          Array.from({ length: workerCount }, async () => {
            while (!signal?.aborted) {
              const idx = cursor;
              if (idx >= missingIndices.length) break;
              cursor += 1;
              const pageIndex = missingIndices[idx];
              if (cache[pageIndex] !== undefined) continue;
              try {
                const page = await doc.getPage(pageIndex + 1);
                if (signal?.aborted) return;
                const content = await page.getTextContent();
                if (signal?.aborted) return;
                cache[pageIndex] = content.items.map((item) => ('str' in item ? item.str : '')).join('');
              } catch {
                if (signal?.aborted) return;
                cache[pageIndex] = '';
              }
            }
          })
        );
      }
      if (signal?.aborted) return null;
      return cache.map((text) => text ?? '');
    },
    [doc, totalPages]
  );

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setSearchQuery('');
    setMatches([]);
    setActiveMatchIndex(-1);
    setSearching(false);
  }, []);

  const openSearch = useCallback(() => {
    setMenuOpen(false);
    setJumpOpen(false);
    setControlsVisible(true);
    setSearchOpen(true);
    markActive();
  }, [markActive]);

  // 输入只防抖搜索并高亮当前视野内命中，不自动翻页；Enter / 下一处才跳转
  useEffect(() => {
    const query = searchQuery.trim();
    if (!searchOpen || !query) {
      setMatches([]);
      setActiveMatchIndex(-1);
      setSearching(false);
      return;
    }
    const controller = new AbortController();
    setSearching(true);
    setActiveMatchIndex(-1);
    const timer = window.setTimeout(async () => {
      const texts = await loadAllPageTexts(controller.signal);
      if (controller.signal.aborted || !texts) return;
      const found = findTextMatches(texts, query, 500);
      setMatches(found);
      setSearching(false);
      setActiveMatchIndex(-1);
    }, 180);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [searchOpen, searchQuery, loadAllPageTexts]);

  const goToMatch = useCallback(
    (delta: 1 | -1) => {
      const total = matchesRef.current.length;
      if (total === 0) return;
      const current = activeMatchIndexRef.current;
      const nextIndex = current < 0 ? (delta === 1 ? 0 : total - 1) : (((current + delta) % total) + total) % total;
      setActiveMatchIndex(nextIndex);
      const match = matchesRef.current[nextIndex];
      if (match) navigateToPage(match.pageIndex);
      markActive();
    },
    [navigateToPage, markActive]
  );

  const pageHighlights = useMemo<Record<number, PageHighlight[]>>(() => {
    const map: Record<number, PageHighlight[]> = {};
    if (!searchOpen || matches.length === 0) return map;
    for (let i = 0; i < matches.length; i += 1) {
      const match = matches[i];
      if (match.pageIndex < visibleRangeNow.first || match.pageIndex > visibleRangeNow.last) continue;
      const list = map[match.pageIndex] ?? (map[match.pageIndex] = []);
      list.push({ start: match.start, end: match.end, active: i === activeMatchIndex });
    }
    return map;
  }, [searchOpen, matches, activeMatchIndex, visibleRangeNow]);

  // 书签与缩放
  const currentPage1 = currentPageIndex + 1;
  const isBookmarked = bookmarks.includes(currentPage1);
  const toggleBookmark = useCallback(() => {
    const page = currentPageIndexRef.current + 1;
    setBookmarks((prev) => {
      if (prev.includes(page)) return prev.filter((p) => p !== page);
      return [...prev, page].sort((a, b) => a - b);
    });
    markActive();
  }, [markActive]);
  const removeBookmark = useCallback((page1: number) => {
    setBookmarks((prev) => prev.filter((p) => p !== page1));
  }, []);

  const zoomIn = useCallback(() => {
    setZoomScale((z) => stepZoomScale(z, 1));
    markActive();
  }, [markActive]);
  const zoomOut = useCallback(() => {
    setZoomScale((z) => stepZoomScale(z, -1));
    markActive();
  }, [markActive]);
  const resetZoom = useCallback(() => {
    setZoomScale(1);
    markActive();
  }, [markActive]);
  const handleFitModeChange = useCallback(
    (mode: PdfFitMode) => {
      setFitMode(mode);
      setZoomScale(1);
      markActive();
    },
    [markActive]
  );

  const handleViewModeChange = useCallback(
    (mode: PdfViewMode) => {
      if (mode === 'spread' && !canSpread) return;
      setViewMode(mode);
      markActive();
      if (mode === 'scroll') {
        const current = currentPageIndexRef.current;
        setScrollVisibleRange({ first: current, last: current });
        setScrollRequest((prev) => ({
          pageIndex: current,
          nonce: (prev?.nonce ?? 0) + 1,
        }));
      }
    },
    [canSpread, markActive]
  );

  const toggleControls = useCallback(() => {
    const next = !controlsVisibleRef.current;
    setControlsVisible(next);
    if (!next) {
      setMenuOpen(false);
      setJumpOpen(false);
      if (searchOpenRef.current) closeSearch();
    }
    markActive();
  }, [closeSearch, markActive]);

  const handleZoneClick = useCallback(
    (zone: 'prev' | 'toggle' | 'next') => {
      if (zone === 'toggle') toggleControls();
      else if (zone === 'prev') goPrev();
      else goNext();
    },
    [goNext, goPrev, toggleControls]
  );

  // 关闭菜单/跳页弹层（Esc 与点击外部）
  const handleEscape = useCallback(() => {
    if (jumpOpenRef.current) {
      setJumpOpen(false);
      return;
    }
    if (menuOpenRef.current) {
      setMenuOpen(false);
      return;
    }
    if (tocOpenRef.current) {
      setTocOpen(false);
      return;
    }
    if (searchOpenRef.current) {
      closeSearch();
      return;
    }
    if (controlsVisibleRef.current) {
      setControlsVisible(false);
      setMenuOpen(false);
      setJumpOpen(false);
    }
  }, [closeSearch]);

  useEffect(() => {
    if (!menuOpen && !jumpOpen) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (menuOpenRef.current && !target.closest('[data-pdf-menu-root]')) setMenuOpen(false);
      if (jumpOpenRef.current && !target.closest('[data-pdf-jump-root]')) setJumpOpen(false);
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [menuOpen, jumpOpen]);

  // 键盘快捷键
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      markActive();
      const target = e.target as HTMLElement | null;
      const editable = Boolean(
        target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable)
      );
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        if (searchOpenRef.current) closeSearch();
        else openSearch();
        return;
      }
      if (e.key === 'Escape') {
        if (
          jumpOpenRef.current ||
          menuOpenRef.current ||
          tocOpenRef.current ||
          searchOpenRef.current ||
          controlsVisibleRef.current
        ) {
          e.preventDefault();
          handleEscape();
        }
        return;
      }
      if (editable) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (target && target.tagName === 'BUTTON' && (e.key === ' ' || e.key === 'Enter')) return;
      switch (e.key) {
        case 'ArrowLeft':
        case 'PageUp':
          e.preventDefault();
          goPrev();
          break;
        case 'ArrowRight':
        case 'PageDown':
          e.preventDefault();
          goNext();
          break;
        case ' ':
          e.preventDefault();
          if (e.shiftKey) goPrev();
          else goNext();
          break;
        case '+':
        case '=':
          e.preventDefault();
          zoomIn();
          break;
        case '-':
        case '_':
          e.preventDefault();
          zoomOut();
          break;
        case '0':
          e.preventDefault();
          resetZoom();
          break;
        default:
          break;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [closeSearch, goNext, goPrev, handleEscape, openSearch, resetZoom, zoomIn, zoomOut, markActive]);

  // 章节子标题（取当前页之前最近的目录条目）
  const flatOutline = useMemo(() => flattenToc(outline), [outline]);
  const subtitle = useMemo(() => {
    let chapter: string | null = null;
    for (const entry of flatOutline) {
      if (entry.pageIndex !== null && entry.pageIndex <= currentPageIndex) chapter = entry.title;
    }
    const parts = [chapter, book.series, book.lexileLabel].filter(Boolean);
    return parts.join(' · ');
  }, [flatOutline, currentPageIndex, book.series, book.lexileLabel]);

  const openJump = useCallback(() => {
    setMenuOpen(false);
    setJumpOpen(true);
    setJumpValue('');
    markActive();
  }, [markActive]);

  useEffect(() => {
    if (!jumpOpen) return;
    const input = jumpInputRef.current;
    if (!input) return;
    const timer = window.setTimeout(() => {
      input.focus();
      input.select();
    }, 30);
    return () => window.clearTimeout(timer);
  }, [jumpOpen]);

  const submitJump = () => {
    const parsed = parseInt(jumpValue, 10);
    if (!Number.isFinite(parsed)) return;
    const target = Math.max(1, Math.min(totalPages, parsed));
    setJumpOpen(false);
    navigateToPage(target - 1);
  };

  // 页码展示
  const spreadHasPair = effectiveViewMode === 'spread' && visibleSpreadPages.length === 2;
  const currentPage1Label = spreadHasPair
    ? `${visibleSpreadPages[0] + 1}–${visibleSpreadPages[1] + 1}`
    : String(currentPage1);
  const progressPage1 = effectiveViewMode === 'spread' ? visibleSpreadPages[0] + 1 : currentPage1;
  const rangeEndPage1 = Math.min(totalPages, Math.max(progressPage1, visibleRangeNow.last + 1));

  return (
    <div
      ref={shellRootRef}
      className="pdf-reader-root relative h-full w-full select-none overflow-hidden"
      style={{ backgroundColor: 'var(--reader-stage-bg)', color: 'var(--reader-text-primary)' }}
    >
      <PdfStage
        ref={stageRef}
        doc={doc}
        totalPages={totalPages}
        pageSizes={pageSizes}
        cropRects={cropRects}
        autoCrop={autoCrop}
        viewMode={effectiveViewMode}
        coverAlone={coverAlone}
        cssScale={cssScale}
        renderScale={renderScale}
        currentPageIndex={currentPageIndex}
        highlightsByPage={pageHighlights}
        scrollRequest={scrollRequest}
        onAvailChange={handleAvailChange}
        onVisiblePageChange={handleVisiblePageChange}
        onVisibleRangeChange={handleVisibleRangeChange}
        onScrollActivity={handleScrollActivity}
        onZoneClick={handleZoneClick}
      />

      {/* 静默页脚页码：仅沉浸态可见；计时暂停时显式提示 */}
      <div
        className="pointer-events-none absolute inset-x-0 z-30 flex flex-col items-center gap-1 transition-opacity duration-200 motion-reduce:transition-none"
        style={{
          bottom: 'max(14px, env(safe-area-inset-bottom))',
          opacity: controlsVisible ? 0 : 1,
        }}
        aria-hidden="true"
      >
        {timerPaused && (
          <span className="text-[11px] font-medium" style={{ color: 'var(--reader-text-secondary)' }}>
            计时已暂停 · 3 分钟无操作
          </span>
        )}
        <span className="text-[12px] font-mono-num tabular-nums" style={{ color: 'var(--reader-text-muted)' }}>
          {currentPage1Label} / {totalPages}
        </span>
      </div>

      {/* 控件隐藏但音频仍在播放：左下角保留非交互指示，点击回到控制层 */}
      {audioTrack && audioPlaying && !controlsVisible && (
        <button
          type="button"
          onClick={() => {
            markActive();
            setControlsVisible(true);
          }}
          className="pdf-chrome absolute left-4 z-30 inline-flex min-h-[32px] cursor-pointer items-center gap-1.5 rounded-full px-3 text-[11.5px] font-medium before:content-[''] before:absolute before:-inset-x-1 before:-inset-y-1.5 focus-visible:outline-2! focus-visible:outline-offset-2! focus-visible:outline-[var(--reader-accent)]!"
          style={{
            bottom: 'max(14px, env(safe-area-inset-bottom))',
            color: 'var(--reader-text-primary)',
          }}
          aria-label="正在播放配套音频，点击显示控制栏"
          data-pdf-interactive
        >
          <Headphones className="h-3.5 w-3.5" strokeWidth={1.9} style={{ color: 'var(--reader-accent)' }} aria-hidden="true" />
          <span className="font-mono-num tabular-nums">正在听 · {formatDurationClock(listenSeconds)}</span>
        </button>
      )}

      <FloatingTopBar
        visible={controlsVisible && !searchOpen}
        title={book.title}
        subtitle={subtitle}
        isBookmarked={isBookmarked}
        onBack={onExitRequest}
        onOpenSearch={openSearch}
        onToggleBookmark={toggleBookmark}
      />

      <BottomProgressBar
        visible={controlsVisible}
        doc={doc}
        currentPage1={progressPage1}
        totalPages={totalPages}
        pageLabel={currentPage1Label}
        rangeEndPage1={rangeEndPage1}
        onSeekPage={(page1) => navigateToPage(page1 - 1)}
        timerPaused={timerPaused}
      />

      <FloatingMenuPill
        visible={controlsVisible}
        open={menuOpen}
        onToggleOpen={() => {
          setMenuOpen((v) => !v);
          markActive();
        }}
        viewMode={effectiveViewMode}
        onViewModeChange={handleViewModeChange}
        canSpread={canSpread}
        coverAlone={coverAlone}
        onCoverAloneChange={(next) => {
          setCoverAlone(next);
          markActive();
        }}
        fitMode={fitMode}
        onFitModeChange={handleFitModeChange}
        zoomScale={zoomScale}
        onZoomIn={zoomIn}
        onZoomOut={zoomOut}
        autoCrop={autoCrop}
        onAutoCropChange={(next) => {
          setAutoCrop(next);
          markActive();
        }}
        onOpenToc={() => {
          setMenuOpen(false);
          setTocOpen(true);
          markActive();
        }}
        bookmarkCount={bookmarks.length}
        onOpenJump={openJump}
      />

      {audioTrack && (
        <div
          className="pdf-chrome pdf-chrome-layer pdf-chrome-bottom absolute left-4 z-40 w-[min(340px,calc(100vw-32px))] rounded-2xl px-2.5 py-2"
          style={{ bottom: 'max(78px, calc(env(safe-area-inset-bottom) + 68px))' }}
          data-visible={controlsVisible}
          aria-hidden={!controlsVisible}
          inert={!controlsVisible}
          data-pdf-interactive
        >
          <LocalAudioPlayer
            track={audioTrack}
            compact
            tone="light"
            onPlayingChange={handleAudioPlayingChange}
            pauseSignal={pauseAudioSignal}
          />
        </div>
      )}

      <SearchBar
        open={searchOpen}
        query={searchQuery}
        onQueryChange={setSearchQuery}
        onClose={closeSearch}
        totalMatches={matches.length}
        activeIndex={activeMatchIndex}
        searching={searching}
        onPrev={() => goToMatch(-1)}
        onNext={() => goToMatch(1)}
      />

      {jumpOpen && (
        <div
          className="pdf-chrome absolute inset-x-0 top-[66px] z-50 mx-auto w-[min(94%,360px)] rounded-2xl p-3"
          role="dialog"
          aria-label="跳至指定页"
          data-pdf-interactive
          data-pdf-jump-root
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              submitJump();
            }}
            className="flex items-center gap-2"
          >
            <label
              htmlFor="pdf-jump-input"
              className="whitespace-nowrap text-[12px] font-medium"
              style={{ color: 'var(--reader-text-secondary)' }}
            >
              跳至第
            </label>
            <input
              id="pdf-jump-input"
              ref={jumpInputRef}
              name="jump-page"
              type="number"
              inputMode="numeric"
              autoComplete="off"
              min={1}
              max={totalPages}
              value={jumpValue}
              onChange={(e) => setJumpValue(e.target.value)}
              placeholder={String(currentPage1)}
              aria-label={`跳至指定页码（1 至 ${totalPages}）`}
              className="h-9 w-16 rounded-[8px] px-2 text-center text-[13px] font-mono-num tabular-nums focus-visible:outline-2! focus-visible:outline-offset-1! focus-visible:outline-[var(--reader-accent)]! focus-visible:ring-2 focus-visible:ring-[var(--reader-accent)]/25"
              style={{ backgroundColor: 'var(--reader-fill)', color: 'var(--reader-text-primary)' }}
            />
            <span className="whitespace-nowrap text-[12px] tabular-nums" style={{ color: 'var(--reader-text-secondary)' }}>
              页 / 共 {totalPages} 页
            </span>
            <button
              type="submit"
              className="relative ml-auto min-h-[36px] shrink-0 cursor-pointer rounded-full px-3.5 text-[12px] font-semibold text-white transition-opacity hover:opacity-90 motion-reduce:transition-none before:content-[''] before:absolute before:-inset-y-1 before:inset-x-0 focus-visible:outline-2! focus-visible:outline-offset-2! focus-visible:outline-[var(--reader-accent)]!"
              style={{ backgroundColor: 'color-mix(in srgb, var(--reader-accent) 82%, #000)' }}
            >
              前往
            </button>
            <button
              type="button"
              onClick={() => setJumpOpen(false)}
              aria-label="取消跳页"
              className="pdf-chrome-btn relative inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors motion-reduce:transition-none before:content-[''] before:absolute before:-inset-1.5 focus-visible:outline-2! focus-visible:outline-offset-1! focus-visible:outline-[var(--reader-accent)]!"
            >
              <X className="h-4 w-4" strokeWidth={2} style={{ color: 'var(--reader-text-primary)' }} aria-hidden="true" />
            </button>
          </form>
        </div>
      )}

      <TocDrawer
        open={tocOpen}
        onClose={() => setTocOpen(false)}
        outline={outline}
        bookmarks={bookmarks}
        totalPages={totalPages}
        currentPageIndex={currentPageIndex}
        onJumpToPage={(pageIndex0) => {
          setTocOpen(false);
          navigateToPage(pageIndex0);
        }}
        onRemoveBookmark={removeBookmark}
      />
    </div>
  );
}
