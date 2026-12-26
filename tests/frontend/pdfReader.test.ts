import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clampZoomScale,
  clearBookPageSnapshots,
  clearPdfReaderStateCache,
  computeReaderFitScale,
  detectCropRectFromPixels,
  findSpreadGroupIndex,
  findTextMatches,
  getBookReadingResumeSummary,
  getSpreadGroups,
  loadPersistedPdfReaderState,
  mapMatchToSpans,
  readerStateStorageKey,
  resolveInitialPageIndex,
  resolveVisiblePageRange,
  restoreBookPageSnapshots,
  sanitizePersistedPdfReaderState,
  savePersistedPdfReaderState,
  stepZoomScale,
  type PersistedPdfReaderState,
} from '@/lib/media/pdfReaderState';
import { computePageProgress, resolveResumePage } from '@/lib/media/readerSession';

describe('pdfReaderState · 持久化状态校验', () => {
  it('非对象输入返回 null', () => {
    expect(sanitizePersistedPdfReaderState(null, 10)).toBeNull();
    expect(sanitizePersistedPdfReaderState('x', 10)).toBeNull();
    expect(sanitizePersistedPdfReaderState([], 10)).toBeNull();
  });

  it('缺失或非法字段回退到安全默认值并做范围收敛', () => {
    const state = sanitizePersistedPdfReaderState(
      {
        currentPage: 999,
        viewMode: 'unknown',
        fitMode: 'weird',
        zoomScale: 99,
        autoCrop: 'yes',
        coverAlone: false,
        bookmarks: [-1, 2, 2, 99, 3.7, 'x', NaN],
        scrollOffsetRatio: 5,
      },
      16
    );
    expect(state).not.toBeNull();
    expect(state!.currentPage).toBe(16);
    expect(state!.viewMode).toBe('single');
    expect(state!.fitMode).toBe('fit-page');
    expect(state!.zoomScale).toBe(3);
    expect(state!.autoCrop).toBe(false);
    expect(state!.coverAlone).toBe(false);
    expect(state!.bookmarks).toEqual([2, 3]);
    expect(state!.scrollOffsetRatio).toBe(1);
  });

  it('缺省对象使用默认值（封面独立展示默认开启）', () => {
    const state = sanitizePersistedPdfReaderState({}, 20);
    expect(state).toEqual({
      currentPage: 1,
      viewMode: 'single',
      fitMode: 'fit-page',
      zoomScale: 1,
      autoCrop: false,
      coverAlone: true,
      bookmarks: [],
      scrollOffsetRatio: 0,
    });
  });
});

describe('pdfReaderState · 初始页与旧续读机制兼容', () => {
  it('进度为 0（新开/重读）时忽略旧位置从首页开始', () => {
    expect(resolveInitialPageIndex({ currentPage: 7 }, 5, 16, 0)).toBe(0);
  });

  it('优先使用新版阅读器持久化页，其次回退旧续读逻辑', () => {
    expect(resolveInitialPageIndex({ currentPage: 6 }, 2, 16, 40)).toBe(5);
    // 持久化页非法时回退旧续读逻辑；旧保存页与当前进度偏差过大则按进度自愈
    expect(resolveInitialPageIndex({ currentPage: 0 }, 2, 16, 40)).toBe(6);
    // 都没有时按进度反推
    const page = resolveInitialPageIndex(null, undefined, 11, 50);
    expect(page).toBeGreaterThanOrEqual(4);
    expect(page).toBeLessThanOrEqual(6);
  });

  it('持久化页与当前进度偏差超过 10 个百分点时以进度反推自愈', () => {
    // 旧快照停在第 16 页（100%），但进度被他处改为 40% → 回到约 40% 的页
    expect(resolveInitialPageIndex({ currentPage: 16 }, 15, 16, 40)).toBe(6);
    // 偏差在阈值内仍沿用快照
    expect(resolveInitialPageIndex({ currentPage: 7 }, undefined, 16, 37)).toBe(6);
  });

  it('单页文档恒为第 0 页', () => {
    expect(resolveInitialPageIndex({ currentPage: 1 }, 0, 1, 100)).toBe(0);
  });
});

describe('pdfReaderState · 双页分组与缩放', () => {
  it('coverAlone 时第 1 页单独成组，其后两页一组', () => {
    expect(getSpreadGroups(5, true)).toEqual([[0], [1, 2], [3, 4]]);
    expect(getSpreadGroups(6, true)).toEqual([[0], [1, 2], [3, 4], [5]]);
  });

  it('关闭封面独立后直接两页一组', () => {
    expect(getSpreadGroups(5, false)).toEqual([[0, 1], [2, 3], [4]]);
    expect(getSpreadGroups(1, true)).toEqual([[0]]);
    expect(getSpreadGroups(0, true)).toEqual([]);
  });

  it('可定位任意页所属对页组', () => {
    const groups = getSpreadGroups(6, true);
    expect(findSpreadGroupIndex(groups, 0)).toBe(0);
    expect(findSpreadGroupIndex(groups, 2)).toBe(1);
    expect(findSpreadGroupIndex(groups, 5)).toBe(3);
  });

  it('可见页范围：双页偶数页 + 封面单页时末页为组右页，进度可达 100%', () => {
    // 15 页 + 封面单页：最后一组为 [13, 14]，当前页停在组起点 13
    const range = resolveVisiblePageRange('spread', 15, true, 13);
    expect(range).toEqual({ first: 13, last: 14, pages: [13, 14] });
    expect(computePageProgress(range.last, 15)).toBe(100);

    // 16 页 + 封面单页：16 为偶数，最后一页单独成组
    const evenRange = resolveVisiblePageRange('spread', 16, true, 15);
    expect(evenRange).toEqual({ first: 15, last: 15, pages: [15] });
    expect(computePageProgress(evenRange.last, 16)).toBe(100);

    // 16 页 + 封面不单页：[14, 15] 对页，当前页 14 也能按可见末页 15 得到 100%
    const noCoverRange = resolveVisiblePageRange('spread', 16, false, 14);
    expect(noCoverRange).toEqual({ first: 14, last: 15, pages: [14, 15] });
    expect(computePageProgress(noCoverRange.last, 16)).toBe(100);
  });

  it('可见页范围：单页书打开即 100%；滚动模式按实际可见页取末页', () => {
    const single = resolveVisiblePageRange('single', 1, true, 0);
    expect(single).toEqual({ first: 0, last: 0, pages: [0] });
    expect(computePageProgress(single.last, 1)).toBe(100);

    const singleNormal = resolveVisiblePageRange('single', 16, true, 3);
    expect(singleNormal).toEqual({ first: 3, last: 3, pages: [3] });

    const scroll = resolveVisiblePageRange('scroll', 16, true, 2, [4, 2, 3, 3, 99]);
    expect(scroll).toEqual({ first: 2, last: 4, pages: [2, 3, 4] });
    // 滚动模式没有可见页集合时回退到当前页
    expect(resolveVisiblePageRange('scroll', 16, true, 5)).toEqual({ first: 5, last: 5, pages: [5] });
  });

  it('适配缩放：fit-width 只看宽度，fit-page 同时受高度约束', () => {
    expect(computeReaderFitScale(600, 800, 300, 600, 'fit-width')).toBeCloseTo(0.5);
    expect(computeReaderFitScale(600, 800, 300, 600, 'fit-page')).toBeCloseTo(0.5);
    expect(computeReaderFitScale(600, 800, 900, 400, 'fit-width')).toBeCloseTo(1.5);
    expect(computeReaderFitScale(600, 800, 900, 400, 'fit-page')).toBeCloseTo(0.5);
    expect(computeReaderFitScale(0, 800, 900, 400, 'fit-page')).toBe(1);
  });

  it('缩放步进 15%，范围限制在 50%–300%', () => {
    expect(stepZoomScale(1, 1)).toBe(1.15);
    expect(stepZoomScale(1, -1)).toBe(0.85);
    expect(stepZoomScale(0.5, -1)).toBe(0.5);
    expect(stepZoomScale(2.95, 1)).toBe(3);
    expect(clampZoomScale(0.1)).toBe(0.5);
    expect(clampZoomScale(Number.NaN)).toBe(1);
  });
});

function makeWhitePixels(width: number, height: number): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 255;
    data[i + 1] = 255;
    data[i + 2] = 255;
    data[i + 3] = 255;
  }
  return data;
}

describe('pdfReaderState · 自动裁边像素检测', () => {
  it('识别四周纯白留白并保留约 2% 安全缓冲', () => {
    const w = 100;
    const h = 120;
    const data = makeWhitePixels(w, h);
    for (let y = 30; y <= 99; y += 1) {
      for (let x = 20; x <= 79; x += 1) {
        const i = (y * w + x) * 4;
        data[i] = 30;
        data[i + 1] = 60;
        data[i + 2] = 90;
      }
    }
    const rect = detectCropRectFromPixels(data, w, h);
    expect(rect).not.toBeNull();
    expect(rect!.x).toBeCloseTo(0.18, 3);
    expect(rect!.y).toBeCloseTo(0.23, 2);
    expect(rect!.w).toBeCloseTo(0.64, 2);
    expect(rect!.h).toBeCloseTo(0.623, 2);
  });

  it('整页纯白或满版铺满时不裁切', () => {
    const white = makeWhitePixels(50, 50);
    expect(detectCropRectFromPixels(white, 50, 50)).toBeNull();

    const full = makeWhitePixels(50, 50);
    for (let i = 0; i < full.length; i += 4) {
      full[i] = 10;
      full[i + 1] = 20;
      full[i + 2] = 30;
    }
    expect(detectCropRectFromPixels(full, 50, 50)).toBeNull();
  });
});

describe('readerSession · 续读页快照自愈', () => {
  it('保存页与当前进度偏差超过 10 个百分点时按进度反推', () => {
    // 保存页 12（80%）但当前进度 40% → 回到第 6 页（40%）
    expect(resolveResumePage(12, 16, 40)).toBe(6);
    // 第 9 页 = 60%：当前进度 50% 偏差恰为 10 个百分点仍沿用；49% 偏差 11 则按进度反推
    expect(resolveResumePage(9, 16, 50)).toBe(9);
    expect(resolveResumePage(9, 16, 49)).toBe(7);
  });

  it('进度 0 仍优先从首页开始，忽略旧快照', () => {
    expect(resolveResumePage(12, 16, 0)).toBe(0);
  });
});

describe('pdfReaderState · 书内搜索与高亮分段', () => {
  it('跨页大小写不敏感查找并返回原始区间', () => {
    const pages = ['Hello World hello', 'nothing here', 'HELLO again'];
    const matches = findTextMatches(pages, 'hello');
    expect(matches).toEqual([
      { pageIndex: 0, start: 0, end: 5 },
      { pageIndex: 0, start: 12, end: 17 },
      { pageIndex: 2, start: 0, end: 5 },
    ]);
  });

  it('空查询返回空数组，命中数受上限保护', () => {
    expect(findTextMatches(['a a a'], '   ')).toEqual([]);
    const many = findTextMatches(['aaaaaa'], 'a', 3);
    expect(many).toHaveLength(3);
  });

  it('跨 span 命中按比例拆片', () => {
    const slices = mapMatchToSpans([5, 6], 3, 8);
    expect(slices).toHaveLength(2);
    expect(slices[0]).toEqual({ spanIndex: 0, ratioStart: 0.6, ratioEnd: 1 });
    expect(slices[1]).toEqual({ spanIndex: 1, ratioStart: 0, ratioEnd: 0.5 });
  });
});

function createMockWindowWithStorage(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  const listeners = new Map<string, Set<(event: StorageEvent) => void>>();

  const storage: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };

  const mockWindow = {
    localStorage: storage,
    addEventListener(type: string, fn: (event: StorageEvent) => void) {
      const set = listeners.get(type) ?? new Set();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener(type: string, fn: (event: StorageEvent) => void) {
      listeners.get(type)?.delete(fn);
    },
    dispatchStorageEvent(init: { key: string | null; newValue?: string | null; storageArea?: Storage | null }) {
      const event = {
        key: init.key,
        newValue: init.newValue ?? null,
        storageArea: init.storageArea === undefined ? storage : init.storageArea,
      } as StorageEvent;
      for (const fn of listeners.get('storage') ?? []) {
        fn(event);
      }
    },
  };

  return { store, storage, mockWindow };
}

describe('pdfReaderState · 内存写穿透缓存与跨标签页失效', () => {
  afterEach(() => {
    clearPdfReaderStateCache();
    vi.unstubAllGlobals();
  });

  it('重复读取同一书籍命中内存缓存，避免重复同步读 localStorage', () => {
    const key = readerStateStorageKey('book-cache-1');
    const { storage, mockWindow } = createMockWindowWithStorage({
      [key]: JSON.stringify({ currentPage: 8, bookmarks: [2, 5] }),
    });
    const getItemSpy = vi.spyOn(storage, 'getItem');
    vi.stubGlobal('window', mockWindow);

    expect(getBookReadingResumeSummary('book-cache-1', 50)).toEqual({ currentPage: 8, bookmarkCount: 2 });
    expect(getBookReadingResumeSummary('book-cache-1', 50)).toEqual({ currentPage: 8, bookmarkCount: 2 });
    expect(getBookReadingResumeSummary('book-cache-1', 0)).toEqual({ currentPage: null, bookmarkCount: 2 });
    expect(loadPersistedPdfReaderState('book-cache-1', 20)?.currentPage).toBe(8);
    expect(getItemSpy).toHaveBeenCalledTimes(1);

    // 未保存过的书也命中负缓存，避免 83 行空读 localStorage
    expect(getBookReadingResumeSummary('book-empty', 30)).toEqual({ currentPage: null, bookmarkCount: 0 });
    expect(getBookReadingResumeSummary('book-empty', 30)).toEqual({ currentPage: null, bookmarkCount: 0 });
    expect(getItemSpy).toHaveBeenCalledTimes(2);
  });

  it('save / clear / restore 写穿透同步更新缓存，无需二次读盘', () => {
    const { storage, mockWindow } = createMockWindowWithStorage();
    const getItemSpy = vi.spyOn(storage, 'getItem');
    vi.stubGlobal('window', mockWindow);

    const sample: PersistedPdfReaderState = {
      currentPage: 11,
      viewMode: 'spread',
      fitMode: 'fit-width',
      zoomScale: 1.25,
      autoCrop: true,
      coverAlone: true,
      bookmarks: [3, 7, 11],
      scrollOffsetRatio: 0.4,
    };

    savePersistedPdfReaderState('book-wt', sample);
    expect(getBookReadingResumeSummary('book-wt', 65)).toEqual({ currentPage: 11, bookmarkCount: 3 });
    expect(loadPersistedPdfReaderState('book-wt', 20)).toEqual(sample);
    expect(getItemSpy).toHaveBeenCalledTimes(0);

    const backup = clearBookPageSnapshots('book-wt');
    expect(getBookReadingResumeSummary('book-wt', 65)).toEqual({ currentPage: null, bookmarkCount: 0 });
    expect(loadPersistedPdfReaderState('book-wt', 20)).toBeNull();

    restoreBookPageSnapshots('book-wt', backup);
    expect(getBookReadingResumeSummary('book-wt', 65)).toEqual({ currentPage: 11, bookmarkCount: 3 });
  });

  it('跨标签页 storage 事件按 key 与全量 clear 精确失效缓存', () => {
    const keyA = readerStateStorageKey('book-a');
    const keyB = readerStateStorageKey('book-b');
    const { store, mockWindow } = createMockWindowWithStorage({
      [keyA]: JSON.stringify({ currentPage: 3, bookmarks: [1] }),
      [keyB]: JSON.stringify({ currentPage: 9, bookmarks: [4, 6] }),
    });
    vi.stubGlobal('window', mockWindow);

    expect(getBookReadingResumeSummary('book-a', 20)).toEqual({ currentPage: 3, bookmarkCount: 1 });
    expect(getBookReadingResumeSummary('book-b', 60)).toEqual({ currentPage: 9, bookmarkCount: 2 });

    // 另一标签页更新 book-a
    const updatedA = JSON.stringify({ currentPage: 14, bookmarks: [1, 8, 12] });
    store.set(keyA, updatedA);
    mockWindow.dispatchStorageEvent({ key: keyA, newValue: updatedA });

    expect(getBookReadingResumeSummary('book-a', 80)).toEqual({ currentPage: 14, bookmarkCount: 3 });
    expect(getBookReadingResumeSummary('book-b', 60)).toEqual({ currentPage: 9, bookmarkCount: 2 });

    // 另一标签页执行 localStorage.clear()（event.key === null）
    store.clear();
    mockWindow.dispatchStorageEvent({ key: null, newValue: null });

    expect(getBookReadingResumeSummary('book-a', 80)).toEqual({ currentPage: null, bookmarkCount: 0 });
    expect(getBookReadingResumeSummary('book-b', 60)).toEqual({ currentPage: null, bookmarkCount: 0 });
  });
});
