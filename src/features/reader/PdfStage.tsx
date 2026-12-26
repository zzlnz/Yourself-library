import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  findSpreadGroupIndex,
  getSpreadGroups,
  resolveVisiblePageRange,
  type CropRect,
  type PdfViewMode,
} from '@/lib/media/pdfReaderState';
import { PdfPageCanvas, type PageHighlight, type PageSize } from './PdfPageCanvas';

export interface PdfStageHandle {
  scrollByScreen: (dir: 'prev' | 'next') => void;
}

interface PdfStageProps {
  doc: PDFDocumentProxy;
  totalPages: number;
  pageSizes: Record<number, PageSize>;
  cropRects: Record<number, CropRect | null>;
  autoCrop: boolean;
  /** 已处理窄屏回退后的有效视图模式 */
  viewMode: PdfViewMode;
  coverAlone: boolean;
  /** 实时展示缩放（css px / pdf 单位） */
  cssScale: number;
  /** 防抖后的重绘缩放 */
  renderScale: number;
  currentPageIndex: number;
  highlightsByPage: Record<number, PageHighlight[]>;
  scrollRequest: { pageIndex: number; nonce: number } | null;
  onAvailChange: (avail: { w: number; h: number }) => void;
  onVisiblePageChange: (pageIndex0: number) => void;
  /** 当前视口可见页范围（0-indexed，含对页右页 / 滚动可见末页） */
  onVisibleRangeChange: (range: { first: number; last: number }) => void;
  onScrollActivity: () => void;
  onZoneClick: (zone: 'prev' | 'toggle' | 'next') => void;
}

const DEFAULT_PAGE_SIZE: PageSize = { width: 612, height: 792 };
const CLICK_MOVE_THRESHOLD = 6;
const SCROLL_BUFFER_PAGES = 2;

/**
 * 阅读舞台：
 * - single / spread / scroll 三种渲染编排
 * - 预渲染窗口：当前页 ±2（双页模式为当前对页组前后各 1 组），超界卸载释放 Canvas
 * - 20% / 60% / 20% 点击热区（拖拽 >6px 或存在文本选区时不触发）
 * - 放大溢出时支持鼠标拖拽平移；连续滚动模式用 IntersectionObserver 更新当前页
 */
export const PdfStage = forwardRef<PdfStageHandle, PdfStageProps>(function PdfStage(
  {
    doc,
    totalPages,
    pageSizes,
    cropRects,
    autoCrop,
    viewMode,
    coverAlone,
    cssScale,
    renderScale,
    currentPageIndex,
    highlightsByPage,
    scrollRequest,
    onAvailChange,
    onVisiblePageChange,
    onVisibleRangeChange,
    onScrollActivity,
    onZoneClick,
  },
  ref
) {
  const scrollRootRef = useRef<HTMLDivElement>(null);
  const pageElsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const pageRefCallbacksRef = useRef<Map<number, (node: HTMLDivElement | null) => void>>(new Map());
  const scrollSyncRafRef = useRef<number>(0);
  const onVisiblePageChangeRef = useRef(onVisiblePageChange);
  onVisiblePageChangeRef.current = onVisiblePageChange;
  const onVisibleRangeChangeRef = useRef(onVisibleRangeChange);
  onVisibleRangeChangeRef.current = onVisibleRangeChange;
  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;
  const pointerStateRef = useRef<{
    x: number;
    y: number;
    scrollLeft: number;
    scrollTop: number;
    moved: boolean;
    panning: boolean;
    pointerId: number;
  } | null>(null);
  const currentPageIndexRef = useRef(currentPageIndex);
  currentPageIndexRef.current = currentPageIndex;
  const [scrollVisibleSpan, setScrollVisibleSpan] = useState<{ first: number; last: number }>(() => ({
    first: currentPageIndex,
    last: currentPageIndex,
  }));

  const spreadGroups = useMemo(() => getSpreadGroups(totalPages, coverAlone), [totalPages, coverAlone]);
  const spreadGroupIndex = useMemo(
    () => findSpreadGroupIndex(spreadGroups, currentPageIndex),
    [spreadGroups, currentPageIndex]
  );

  const visiblePages = useMemo<number[]>(() => {
    if (viewMode === 'spread') {
      return spreadGroups[spreadGroupIndex] ?? [currentPageIndex];
    }
    return [currentPageIndex];
  }, [viewMode, spreadGroups, spreadGroupIndex, currentPageIndex]);

  // 分页模式：可见页范围与当前对页组同步派生并向上汇报
  useEffect(() => {
    if (viewMode === 'scroll') return;
    const range = resolveVisiblePageRange(viewMode, totalPages, coverAlone, currentPageIndex);
    onVisibleRangeChangeRef.current({ first: range.first, last: range.last });
  }, [viewMode, totalPages, coverAlone, currentPageIndex]);

  const mountPages = useMemo<number[]>(() => {
    const set = new Set<number>();
    const addRange = (start: number, end: number) => {
      const clampedStart = Math.max(0, start);
      const clampedEnd = Math.min(totalPages - 1, end);
      for (let p = clampedStart; p <= clampedEnd; p += 1) {
        set.add(p);
      }
    };
    if (viewMode === 'scroll') {
      // 覆盖所有当前视口可见页 ±2（解决宽屏/缩小/长屏同屏 4+ 页时底页白屏），同时兜底当前页 ±2
      addRange(scrollVisibleSpan.first - SCROLL_BUFFER_PAGES, scrollVisibleSpan.last + SCROLL_BUFFER_PAGES);
      addRange(currentPageIndex - SCROLL_BUFFER_PAGES, currentPageIndex + SCROLL_BUFFER_PAGES);
    } else if (viewMode === 'spread') {
      for (let g = spreadGroupIndex - 1; g <= spreadGroupIndex + 1; g += 1) {
        for (const p of spreadGroups[g] ?? []) set.add(p);
      }
    } else {
      addRange(currentPageIndex - SCROLL_BUFFER_PAGES, currentPageIndex + SCROLL_BUFFER_PAGES);
    }
    return Array.from(set).sort((a, b) => a - b);
  }, [viewMode, scrollVisibleSpan.first, scrollVisibleSpan.last, currentPageIndex, totalPages, spreadGroupIndex, spreadGroups]);

  const mountPageSet = useMemo(() => new Set(mountPages), [mountPages]);

  const visiblePageSet = useMemo(() => new Set(visiblePages), [visiblePages]);

  const preloadPages = useMemo(
    () => (viewMode === 'scroll' ? [] : mountPages.filter((p) => !visiblePageSet.has(p))),
    [viewMode, mountPages, visiblePageSet]
  );

  const getBaseSize = useCallback(
    (pageIndex0: number): PageSize => pageSizes[pageIndex0 + 1] ?? DEFAULT_PAGE_SIZE,
    [pageSizes]
  );

  // 连续滚动模式：基于真实几何矩形计算当前可见页范围与主读页（绕开 iOS Safari <dialog> 顶层 IntersectionObserver 停摆 Bug）
  const syncVisibleFromScroll = useCallback(() => {
    if (viewModeRef.current !== 'scroll') return;
    const root = scrollRootRef.current;
    if (!root) return;
    const rootRect = root.getBoundingClientRect();
    if (rootRect.height <= 0) return;

    const visible: number[] = [];
    let bestPage = -1;
    let bestVisiblePx = -1;
    let bestCenterDist = Infinity;
    const viewportCenterY = rootRect.top + rootRect.height * 0.5;

    for (let pageIndex = 0; pageIndex < totalPages; pageIndex += 1) {
      const node = pageElsRef.current.get(pageIndex);
      if (!node) continue;
      const rect = node.getBoundingClientRect();
      if (rect.height <= 0) continue;
      const overlapTop = Math.max(rootRect.top, rect.top);
      const overlapBottom = Math.min(rootRect.bottom, rect.bottom);
      const visiblePx = overlapBottom - overlapTop;
      if (visiblePx > 1) {
        visible.push(pageIndex);
        const pageCenterY = (rect.top + rect.bottom) * 0.5;
        const centerDist = Math.abs(pageCenterY - viewportCenterY);
        if (
          visiblePx > bestVisiblePx + 1 ||
          (Math.abs(visiblePx - bestVisiblePx) <= 1 && centerDist < bestCenterDist)
        ) {
          bestVisiblePx = visiblePx;
          bestCenterDist = centerDist;
          bestPage = pageIndex;
        }
      }
    }

    if (visible.length === 0) return;
    const range = resolveVisiblePageRange(
      'scroll',
      totalPages,
      coverAlone,
      bestPage >= 0 ? bestPage : currentPageIndexRef.current,
      visible
    );
    setScrollVisibleSpan((prev) =>
      prev.first === range.first && prev.last === range.last ? prev : { first: range.first, last: range.last }
    );
    onVisibleRangeChangeRef.current({ first: range.first, last: range.last });
    if (bestPage >= 0 && bestPage !== currentPageIndexRef.current) {
      onVisiblePageChangeRef.current(bestPage);
    }
  }, [totalPages, coverAlone]);

  const scheduleScrollSync = useCallback(() => {
    if (viewModeRef.current !== 'scroll') return;
    if (scrollSyncRafRef.current) return;
    scrollSyncRafRef.current = window.requestAnimationFrame(() => {
      scrollSyncRafRef.current = 0;
      syncVisibleFromScroll();
    });
  }, [syncVisibleFromScroll]);

  useEffect(() => {
    return () => {
      if (scrollSyncRafRef.current) {
        window.cancelAnimationFrame(scrollSyncRafRef.current);
        scrollSyncRafRef.current = 0;
      }
    };
  }, []);

  // 报告可用舞台尺寸（扣除内边距），供外层计算适配缩放；尺寸变动后同步刷新滚动可见范围
  useLayoutEffect(() => {
    const el = scrollRootRef.current;
    if (!el) return;
    const report = () => {
      const cs = getComputedStyle(el);
      const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
      const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
      onAvailChange({
        w: Math.max(0, el.clientWidth - padX),
        h: Math.max(0, el.clientHeight - padY),
      });
      scheduleScrollSync();
    };
    report();
    const observer = new ResizeObserver(report);
    observer.observe(el);
    window.addEventListener('resize', report);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', report);
    };
  }, [onAvailChange, viewMode, scheduleScrollSync]);

  // 翻页后回到舞台左上角（仅分页模式）
  useEffect(() => {
    if (viewMode === 'scroll') return;
    scrollRootRef.current?.scrollTo({ top: 0, left: 0 });
  }, [currentPageIndex, viewMode, spreadGroupIndex]);

  // 连续滚动模式：进入滚动模式、尺寸或缩放变化时主动扫描一次可见页；监听 touch/scrollend 捕获 iOS 惯性滚尾帧
  useEffect(() => {
    if (viewMode !== 'scroll') return;
    const root = scrollRootRef.current;
    if (!root) return;
    scheduleScrollSync();
    const onSettle = () => scheduleScrollSync();
    root.addEventListener('touchend', onSettle, { passive: true });
    root.addEventListener('scrollend', onSettle, { passive: true });
    return () => {
      root.removeEventListener('touchend', onSettle);
      root.removeEventListener('scrollend', onSettle);
    };
  }, [viewMode, totalPages, cssScale, pageSizes, autoCrop, scheduleScrollSync]);

  // 外部跳页（目录 / 搜索 / 进度条拖动 / 切换至滚动模式）时即时滚到目标页并同步挂载窗口
  useEffect(() => {
    if (!scrollRequest || viewMode !== 'scroll') return;
    const root = scrollRootRef.current;
    const node = pageElsRef.current.get(scrollRequest.pageIndex);
    if (!root || !node) return;
    const rootRect = root.getBoundingClientRect();
    const nodeRect = node.getBoundingClientRect();
    const top = root.scrollTop + (nodeRect.top - rootRect.top) - 10;
    root.scrollTo({ top: Math.max(0, top), behavior: 'auto' });
    setScrollVisibleSpan({ first: scrollRequest.pageIndex, last: scrollRequest.pageIndex });
    scheduleScrollSync();
  }, [scrollRequest, viewMode, scheduleScrollSync]);

  const getPageRef = useCallback((pageIndex: number) => {
    const cache = pageRefCallbacksRef.current;
    let cb = cache.get(pageIndex);
    if (!cb) {
      cb = (node: HTMLDivElement | null) => {
        if (node) {
          pageElsRef.current.set(pageIndex, node);
        } else {
          pageElsRef.current.delete(pageIndex);
        }
      };
      cache.set(pageIndex, cb);
    }
    return cb;
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      scrollByScreen: (dir) => {
        const el = scrollRootRef.current;
        if (!el) return;
        const delta = Math.max(140, el.clientHeight * 0.86);
        const reduced =
          typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        el.scrollBy({ top: dir === 'next' ? delta : -delta, behavior: reduced ? 'auto' : 'smooth' });
        onScrollActivity();
      },
    }),
    [onScrollActivity]
  );

  // 点击热区 / 拖拽平移 / 文本选择防误触
  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const el = scrollRootRef.current;
    if (!el) return;
    pointerStateRef.current = {
      x: e.clientX,
      y: e.clientY,
      scrollLeft: el.scrollLeft,
      scrollTop: el.scrollTop,
      moved: false,
      panning: false,
      pointerId: e.pointerId,
    };
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const state = pointerStateRef.current;
    const el = scrollRootRef.current;
    if (!state || !el || state.pointerId !== e.pointerId) return;
    const dx = e.clientX - state.x;
    const dy = e.clientY - state.y;
    if (!state.moved && Math.hypot(dx, dy) > CLICK_MOVE_THRESHOLD) state.moved = true;
    const overflow = el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1;
    if (state.moved && state.panning === false && overflow && e.pointerType === 'mouse') {
      state.panning = true;
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
    if (state.panning) {
      el.scrollLeft = state.scrollLeft - dx;
      el.scrollTop = state.scrollTop - dy;
    }
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const state = pointerStateRef.current;
    pointerStateRef.current = null;
    const el = scrollRootRef.current;
    if (state?.panning && el) {
      try {
        el.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
    if (!state || state.moved) return;
    const selection = typeof window !== 'undefined' ? window.getSelection()?.toString() ?? '' : '';
    if (selection.length > 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, input, textarea, select, [data-pdf-interactive]')) return;
    const rect = (el ?? e.currentTarget).getBoundingClientRect();
    const ratio = (e.clientX - rect.left) / Math.max(1, rect.width);
    if (ratio < 0.2) onZoneClick('prev');
    else if (ratio > 0.8) onZoneClick('next');
    else onZoneClick('toggle');
  };

  const handleScroll = () => {
    onScrollActivity();
    scheduleScrollSync();
  };

  const renderCanvas = (pageIndex0: number, visible: boolean) => {
    const pageNumber = pageIndex0 + 1;
    const base = getBaseSize(pageIndex0);
    const crop = autoCrop ? cropRects[pageNumber] ?? null : null;
    return (
      <PdfPageCanvas
        key={pageNumber}
        doc={doc}
        pageNumber={pageNumber}
        baseWidth={base.width}
        baseHeight={base.height}
        cssScale={cssScale}
        renderScale={renderScale}
        crop={crop}
        showTextLayer={visible}
        highlights={highlightsByPage[pageIndex0]}
      />
    );
  };

  const spreadGutter = useMemo(() => {
    if (viewMode !== 'spread' || visiblePages.length !== 2) return null;
    const first = visiblePages[0];
    const base = getBaseSize(first);
    const crop = autoCrop ? cropRects[first + 1] ?? null : null;
    return Math.max(1, base.width * (crop?.w ?? 1) * cssScale);
  }, [viewMode, visiblePages, getBaseSize, autoCrop, cropRects, cssScale]);

  return (
    <div
      ref={scrollRootRef}
      className={`pdf-stage-scroll no-scrollbar relative h-full w-full overflow-auto ${
        viewMode === 'scroll' ? 'px-2.5 py-4 sm:px-6 lg:px-10 lg:py-6' : 'p-2.5 sm:p-6 lg:p-10'
      }`}
      style={{ backgroundColor: 'var(--reader-stage-bg)' }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={() => {
        pointerStateRef.current = null;
      }}
      onScroll={handleScroll}
    >
      {viewMode === 'scroll' ? (
        <div className="mx-auto flex w-max min-w-full flex-col items-center gap-4">
          {Array.from({ length: totalPages }, (_, pageIndex0) => {
            const pageNumber = pageIndex0 + 1;
            const base = getBaseSize(pageIndex0);
            const crop = autoCrop ? cropRects[pageNumber] ?? null : null;
            const width = Math.max(1, base.width * (crop?.w ?? 1) * cssScale);
            const height = Math.max(1, base.height * (crop?.h ?? 1) * cssScale);
            const mounted = mountPageSet.has(pageIndex0);
            return (
              <div
                key={pageNumber}
                ref={getPageRef(pageIndex0)}
                data-page-index={pageIndex0}
                className="relative shrink-0"
                style={{ width, height }}
              >
                {mounted ? (
                  <PdfPageCanvas
                    doc={doc}
                    pageNumber={pageNumber}
                    baseWidth={base.width}
                    baseHeight={base.height}
                    cssScale={cssScale}
                    renderScale={renderScale}
                    crop={crop}
                    showTextLayer={
                      pageIndex0 === currentPageIndex || Boolean(highlightsByPage[pageIndex0]?.length)
                    }
                    highlights={highlightsByPage[pageIndex0]}
                  />
                ) : (
                  <div
                    aria-hidden="true"
                    className="absolute inset-0 rounded-[3px] bg-white"
                    style={{ boxShadow: 'var(--reader-page-shadow)' }}
                  />
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="relative flex h-max min-h-full w-max min-w-full items-center justify-center">
          {visiblePages.map((pageIndex0) => renderCanvas(pageIndex0, true))}
          {spreadGutter !== null && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 z-10"
              style={{
                left: spreadGutter,
                width: 48,
                transform: 'translateX(-50%)',
                background:
                  'linear-gradient(90deg, rgba(0,0,0,0) 0%, rgba(0,0,0,0.07) 44%, rgba(0,0,0,0.12) 50%, rgba(0,0,0,0.07) 56%, rgba(0,0,0,0) 100%)',
              }}
            />
          )}
        </div>
      )}

      {/* 预渲染窗口：隐藏图层保持已渲染 Canvas，翻页即可瞬时显示 */}
      {preloadPages.length > 0 && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed left-[-10000px] top-0 h-0 w-0 overflow-hidden opacity-0"
        >
          {preloadPages.map((pageIndex0) => renderCanvas(pageIndex0, false))}
        </div>
      )}
    </div>
  );
});
