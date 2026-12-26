import {
  READER_POSITIONS_KEY,
  isResumePageConsistent,
  pageIndexFromProgress,
  resolveResumePage,
} from './readerSession';

export type PdfViewMode = 'single' | 'spread' | 'scroll';
export type PdfFitMode = 'fit-width' | 'fit-page';

/** 归一化裁边矩形（0~1 相对原始页面） */
export interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 阅读器持久化子集（key: pdf_reader:${bookId}） */
export interface PersistedPdfReaderState {
  /** 1-indexed 当前页 */
  currentPage: number;
  viewMode: PdfViewMode;
  fitMode: PdfFitMode;
  zoomScale: number;
  autoCrop: boolean;
  coverAlone: boolean;
  /** 1-indexed 书签页码（升序去重） */
  bookmarks: number[];
  scrollOffsetRatio: number;
}

export const READER_STATE_KEY_PREFIX = 'pdf_reader:';
export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 3;
export const ZOOM_STEP = 0.15;
/** 双页对开所需的最小视口宽度 */
export const SPREAD_MIN_VIEWPORT_WIDTH = 1024;

const VIEW_MODES: readonly PdfViewMode[] = ['single', 'spread', 'scroll'];
const FIT_MODES: readonly PdfFitMode[] = ['fit-width', 'fit-page'];

export function readerStateStorageKey(bookId: string): string {
  return `${READER_STATE_KEY_PREFIX}${bookId}`;
}

export function clampZoomScale(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.round(Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, value)) * 100) / 100;
}

export function stepZoomScale(current: number, direction: 1 | -1): number {
  return clampZoomScale(Number((current + direction * ZOOM_STEP).toFixed(2)));
}

/** 校验并修补持久化状态；非对象返回 null，其余字段一律回退到安全默认值 */
export function sanitizePersistedPdfReaderState(raw: unknown, totalPages: number): PersistedPdfReaderState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const maxPage = Math.max(1, Math.floor(Number.isFinite(totalPages) ? totalPages : 1));

  const pageRaw =
    typeof obj.currentPage === 'number' && Number.isFinite(obj.currentPage) ? Math.floor(obj.currentPage) : 1;
  const currentPage = Math.max(1, Math.min(maxPage, pageRaw));

  const viewMode = VIEW_MODES.includes(obj.viewMode as PdfViewMode) ? (obj.viewMode as PdfViewMode) : 'single';
  const fitMode = FIT_MODES.includes(obj.fitMode as PdfFitMode) ? (obj.fitMode as PdfFitMode) : 'fit-page';
  const zoomScale = clampZoomScale(typeof obj.zoomScale === 'number' ? obj.zoomScale : 1);
  const autoCrop = obj.autoCrop === true;
  const coverAlone = obj.coverAlone !== false;

  const bookmarks: number[] = [];
  if (Array.isArray(obj.bookmarks)) {
    for (const item of obj.bookmarks) {
      if (typeof item !== 'number' || !Number.isFinite(item)) continue;
      const page = Math.floor(item);
      if (page >= 1 && page <= maxPage && !bookmarks.includes(page)) bookmarks.push(page);
    }
    bookmarks.sort((a, b) => a - b);
  }

  const ratioRaw = obj.scrollOffsetRatio;
  const scrollOffsetRatio =
    typeof ratioRaw === 'number' && Number.isFinite(ratioRaw) ? Math.max(0, Math.min(1, ratioRaw)) : 0;

  return { currentPage, viewMode, fitMode, zoomScale, autoCrop, coverAlone, bookmarks, scrollOffsetRatio };
}

function getStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

interface CachedReaderEntry {
  raw: string | null;
  parsed: Record<string, unknown> | null;
  rawPage: number | null;
  bookmarkCount: number;
}

const EMPTY_CACHED_ENTRY: CachedReaderEntry = {
  raw: null,
  parsed: null,
  rawPage: null,
  bookmarkCount: 0,
};

const readerEntryCache = new Map<string, CachedReaderEntry>();
let nonEmptyCacheCount = 0;
let cachedStorageRef: Storage | null = null;
let listenerWindowRef: Window | null = null;

function parseRawReaderEntry(raw: string | null): CachedReaderEntry {
  if (!raw) return EMPTY_CACHED_ENTRY;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { raw, parsed: null, rawPage: null, bookmarkCount: 0 };
    }
    const bookmarkCount = Array.isArray(parsed.bookmarks)
      ? parsed.bookmarks.filter((n) => typeof n === 'number' && Number.isFinite(n) && n >= 1).length
      : 0;
    const rawPage =
      typeof parsed.currentPage === 'number' && Number.isFinite(parsed.currentPage)
        ? Math.floor(parsed.currentPage)
        : null;
    return { raw, parsed, rawPage, bookmarkCount };
  } catch {
    return { raw, parsed: null, rawPage: null, bookmarkCount: 0 };
  }
}

function setCachedReaderEntry(bookId: string, entry: CachedReaderEntry): void {
  const prev = readerEntryCache.get(bookId);
  const prevNonEmpty = Boolean(prev && prev.raw !== null);
  const nextNonEmpty = entry.raw !== null;
  if (!prevNonEmpty && nextNonEmpty) nonEmptyCacheCount += 1;
  else if (prevNonEmpty && !nextNonEmpty) nonEmptyCacheCount = Math.max(0, nonEmptyCacheCount - 1);
  readerEntryCache.set(bookId, entry);
}

function deleteCachedReaderEntry(bookId: string): void {
  const prev = readerEntryCache.get(bookId);
  if (prev && prev.raw !== null) {
    nonEmptyCacheCount = Math.max(0, nonEmptyCacheCount - 1);
  }
  readerEntryCache.delete(bookId);
}

/** 显式清空阅读器持久化内存缓存（供测试或外部全量重置调用） */
export function clearPdfReaderStateCache(): void {
  readerEntryCache.clear();
  nonEmptyCacheCount = 0;
}

function handleCrossTabStorageEvent(event: StorageEvent): void {
  if (
    event.storageArea !== null &&
    event.storageArea !== undefined &&
    cachedStorageRef !== null &&
    event.storageArea !== cachedStorageRef
  ) {
    return;
  }
  if (event.key === null || event.key === undefined) {
    clearPdfReaderStateCache();
    return;
  }
  if (event.key.startsWith(READER_STATE_KEY_PREFIX)) {
    const bookId = event.key.slice(READER_STATE_KEY_PREFIX.length);
    deleteCachedReaderEntry(bookId);
  }
}

function syncStorageCacheBinding(storage: Storage): void {
  if (storage !== cachedStorageRef) {
    clearPdfReaderStateCache();
    cachedStorageRef = storage;
  } else if (nonEmptyCacheCount > 0) {
    try {
      if (typeof storage.length === 'number' && storage.length === 0) {
        clearPdfReaderStateCache();
      }
    } catch {
      // ignore
    }
  }

  if (
    typeof window !== 'undefined' &&
    window !== listenerWindowRef &&
    typeof window.addEventListener === 'function'
  ) {
    if (listenerWindowRef && typeof listenerWindowRef.removeEventListener === 'function') {
      try {
        listenerWindowRef.removeEventListener('storage', handleCrossTabStorageEvent);
      } catch {
        // ignore
      }
    }
    try {
      window.addEventListener('storage', handleCrossTabStorageEvent);
      listenerWindowRef = window;
    } catch {
      // ignore
    }
  }
}

function readCachedReaderEntry(bookId: string): CachedReaderEntry {
  const storage = getStorage();
  if (!storage) return EMPTY_CACHED_ENTRY;
  syncStorageCacheBinding(storage);

  const cached = readerEntryCache.get(bookId);
  if (cached) return cached;

  try {
    const raw = storage.getItem(readerStateStorageKey(bookId));
    const entry = parseRawReaderEntry(raw);
    setCachedReaderEntry(bookId, entry);
    return entry;
  } catch {
    return EMPTY_CACHED_ENTRY;
  }
}

export function loadPersistedPdfReaderState(bookId: string, totalPages: number): PersistedPdfReaderState | null {
  const entry = readCachedReaderEntry(bookId);
  if (!entry.parsed) return null;
  return sanitizePersistedPdfReaderState(entry.parsed, totalPages);
}

export function savePersistedPdfReaderState(bookId: string, state: PersistedPdfReaderState): void {
  const storage = getStorage();
  if (!storage) return;
  syncStorageCacheBinding(storage);
  try {
    const raw = JSON.stringify(state);
    storage.setItem(readerStateStorageKey(bookId), raw);
    const bookmarkCount = Array.isArray(state.bookmarks)
      ? state.bookmarks.filter((n) => typeof n === 'number' && Number.isFinite(n) && n >= 1).length
      : 0;
    const rawPage =
      typeof state.currentPage === 'number' && Number.isFinite(state.currentPage)
        ? Math.floor(state.currentPage)
        : null;
    setCachedReaderEntry(bookId, {
      raw,
      parsed: { ...state, bookmarks: [...state.bookmarks] },
      rawPage,
      bookmarkCount,
    });
  } catch {
    // 私密模式或配额不足时静默忽略
  }
}

/** 轻量读取续读页码与书签数，供书库行与详情面板直显（带内存写穿透缓存，避免 83+ 行重复同步 I/O） */
export function getBookReadingResumeSummary(
  bookId: string,
  progressPercent: number
): { currentPage: number | null; bookmarkCount: number } {
  const entry = readCachedReaderEntry(bookId);
  if (!entry.parsed) return { currentPage: null, bookmarkCount: 0 };
  const currentPage =
    progressPercent > 0 && entry.rawPage !== null && entry.rawPage >= 1 ? entry.rawPage : null;
  return { currentPage, bookmarkCount: entry.bookmarkCount };
}

export interface BookPageSnapshotBackup {
  persistedRaw: string | null;
  legacyPage: number | null;
  legacyUpdatedAt: number | null;
}

/** 手动调整阅读进度后清除该书页码快照（含旧版位置记录），返回可供撤销恢复的备份 */
export function clearBookPageSnapshots(bookId: string): BookPageSnapshotBackup {
  const backup: BookPageSnapshotBackup = { persistedRaw: null, legacyPage: null, legacyUpdatedAt: null };
  const storage = getStorage();
  if (!storage) return backup;
  syncStorageCacheBinding(storage);

  try {
    const persistedRaw = storage.getItem(readerStateStorageKey(bookId));
    backup.persistedRaw = persistedRaw;
    if (persistedRaw !== null) storage.removeItem(readerStateStorageKey(bookId));
    setCachedReaderEntry(bookId, EMPTY_CACHED_ENTRY);
  } catch {
    // ignore
  }

  try {
    const raw = storage.getItem(READER_POSITIONS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, { page?: unknown; updatedAt?: unknown }> | null;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const entry = parsed[bookId];
        if (entry && typeof entry === 'object') {
          backup.legacyPage = typeof entry.page === 'number' && Number.isFinite(entry.page) ? Math.floor(entry.page) : null;
          backup.legacyUpdatedAt =
            typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt) ? entry.updatedAt : null;
        }
        if (bookId in parsed) {
          delete parsed[bookId];
          storage.setItem(READER_POSITIONS_KEY, JSON.stringify(parsed));
        }
      }
    }
  } catch {
    // ignore
  }

  return backup;
}

/** 撤销手动进度修改时恢复页码快照 */
export function restoreBookPageSnapshots(bookId: string, backup: BookPageSnapshotBackup): void {
  const storage = getStorage();
  if (!storage) return;
  syncStorageCacheBinding(storage);

  try {
    if (backup.persistedRaw !== null) {
      storage.setItem(readerStateStorageKey(bookId), backup.persistedRaw);
      setCachedReaderEntry(bookId, parseRawReaderEntry(backup.persistedRaw));
    }
  } catch {
    // ignore
  }

  if (backup.legacyPage !== null) {
    try {
      const raw = storage.getItem(READER_POSITIONS_KEY);
      let parsed: Record<string, unknown> = {};
      if (raw) {
        const candidate = JSON.parse(raw);
        if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
          parsed = candidate as Record<string, unknown>;
        }
      }
      parsed[bookId] = { page: backup.legacyPage, updatedAt: backup.legacyUpdatedAt ?? Date.now() };
      storage.setItem(READER_POSITIONS_KEY, JSON.stringify(parsed));
    } catch {
      // ignore
    }
  }
}

/**
 * 打开时的初始页（0-indexed）：
 * - 进度为 0（新开/重读）→ 从首页开始，忽略旧位置
 * - 新版阅读器持久化页有效且与当前进度一致 → 优先使用
 * - 持久化页与进度偏差超过 10 个百分点 → 以进度反推自愈旧快照
 * - 否则沿用旧续读逻辑（lexiscope:reader-positions 或按进度反推）
 */
export function resolveInitialPageIndex(
  persisted: Pick<PersistedPdfReaderState, 'currentPage'> | null | undefined,
  legacySavedPage0: number | undefined,
  totalPages: number,
  progressPercent: number
): number {
  if (!Number.isFinite(totalPages) || totalPages <= 1) return 0;
  if (!Number.isFinite(progressPercent) || progressPercent <= 0) return 0;
  if (persisted && Number.isFinite(persisted.currentPage)) {
    const page0 = Math.floor(persisted.currentPage) - 1;
    if (page0 >= 0 && page0 <= totalPages - 1) {
      if (isResumePageConsistent(page0, totalPages, progressPercent)) return page0;
      return pageIndexFromProgress(totalPages, progressPercent);
    }
  }
  return resolveResumePage(legacySavedPage0, totalPages, progressPercent);
}

/** 双页对开分组：coverAlone 时第 1 页（索引 0）单独居中，随后每两页一组 */
export function getSpreadGroups(totalPages: number, coverAlone: boolean): number[][] {
  const total = Math.max(0, Math.floor(Number.isFinite(totalPages) ? totalPages : 0));
  const groups: number[][] = [];
  let i = 0;
  if (coverAlone && total > 0) {
    groups.push([0]);
    i = 1;
  }
  while (i < total) {
    if (i + 1 < total) {
      groups.push([i, i + 1]);
      i += 2;
    } else {
      groups.push([i]);
      i += 1;
    }
  }
  return groups;
}

export function findSpreadGroupIndex(groups: number[][], pageIndex0: number): number {
  if (groups.length === 0) return 0;
  for (let i = 0; i < groups.length; i += 1) {
    if (groups[i].includes(pageIndex0)) return i;
  }
  return 0;
}

export interface VisiblePageRange {
  /** 0-indexed 首个可见页 */
  first: number;
  /** 0-indexed 末个可见页（双页模式为对页组右页，滚动模式为视野内最大页） */
  last: number;
  /** 可见页索引（升序去重） */
  pages: number[];
}

/**
 * 解析当前视口可见页范围（0-indexed）：
 * - single：仅当前页
 * - spread：对页组（coverAlone 时封面单独一组）
 * - scroll：传入实际可见页集合，缺省回退到当前页
 */
export function resolveVisiblePageRange(
  viewMode: PdfViewMode,
  totalPages: number,
  coverAlone: boolean,
  currentPageIndex: number,
  scrollVisiblePages?: number[]
): VisiblePageRange {
  const total = Math.max(0, Math.floor(Number.isFinite(totalPages) ? totalPages : 0));
  if (total <= 0) return { first: 0, last: 0, pages: [] };
  const clamp = (index: number) =>
    Math.max(0, Math.min(total - 1, Math.floor(Number.isFinite(index) ? index : 0)));
  const current = clamp(currentPageIndex);
  if (viewMode === 'scroll') {
    const pages = Array.from(
      new Set(
        (scrollVisiblePages ?? [])
          .filter((n) => Number.isFinite(n))
          .map((n) => Math.floor(n))
          .filter((n) => n >= 0 && n <= total - 1)
      )
    ).sort((a, b) => a - b);
    if (pages.length === 0) pages.push(current);
    return { first: pages[0], last: pages[pages.length - 1], pages };
  }
  if (viewMode === 'spread') {
    const groups = getSpreadGroups(total, coverAlone);
    const group = groups[findSpreadGroupIndex(groups, current)] ?? [current];
    return { first: group[0], last: group[group.length - 1], pages: group };
  }
  return { first: current, last: current, pages: [current] };
}

/** 适配缩放：fit-width 用宽度比例；fit-page 同时受宽高约束 */
export function computeReaderFitScale(
  baseWidth: number,
  baseHeight: number,
  availWidth: number,
  availHeight: number,
  fitMode: PdfFitMode
): number {
  if (!(baseWidth > 0) || !(baseHeight > 0) || !(availWidth > 0) || !(availHeight > 0)) return 1;
  const widthScale = availWidth / baseWidth;
  if (fitMode === 'fit-width') return widthScale;
  return Math.min(widthScale, availHeight / baseHeight);
}

const WHITE_LEVEL = 245;

/**
 * 从 RGBA 像素中检测需要裁掉的纯白留白边距（四周各保留 2% 安全缓冲）。
 * 返回归一化矩形；若整页几乎纯白或已满版铺满，则返回 null（不裁切）。
 */
export function detectCropRectFromPixels(
  data: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number
): CropRect | null {
  const w = Math.floor(width);
  const h = Math.floor(height);
  if (w <= 0 || h <= 0 || data.length < w * h * 4) return null;

  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < h; y += 1) {
    const row = y * w * 4;
    for (let x = 0; x < w; x += 1) {
      const i = row + x * 4;
      const alpha = data[i + 3];
      if (alpha <= 16) continue;
      if (data[i] < WHITE_LEVEL || data[i + 1] < WHITE_LEVEL || data[i + 2] < WHITE_LEVEL) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0 || maxY < 0) return null;
  // 满版图（内容已贴近四边）：不裁切，避免误裁原版版式
  if (minX <= 1 && minY <= 1 && maxX >= w - 2 && maxY >= h - 2) return null;

  const padX = w * 0.02;
  const padY = h * 0.02;
  const x0 = Math.max(0, minX - padX) / w;
  const y0 = Math.max(0, minY - padY) / h;
  const x1 = Math.min(w, maxX + 1 + padX) / w;
  const y1 = Math.min(h, maxY + 1 + padY) / h;
  const rect: CropRect = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  if (!(rect.w > 0.05) || !(rect.h > 0.05)) return null;
  if (rect.w >= 0.985 && rect.h >= 0.985) return null;
  return rect;
}

export interface PdfTextMatch {
  pageIndex: number;
  /** 相对该页拼接全文的字符区间 [start, end) */
  start: number;
  end: number;
}

/** 跨页大小写不敏感文本查找（返回按页、按出现顺序排列的命中区间） */
export function findTextMatches(pageTexts: string[], rawQuery: string, maxMatches = 500): PdfTextMatch[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [];
  const matches: PdfTextMatch[] = [];
  for (let pageIndex = 0; pageIndex < pageTexts.length; pageIndex += 1) {
    const lower = (pageTexts[pageIndex] ?? '').toLowerCase();
    let from = 0;
    while (from <= lower.length - query.length) {
      const idx = lower.indexOf(query, from);
      if (idx < 0) break;
      matches.push({ pageIndex, start: idx, end: idx + query.length });
      if (matches.length >= maxMatches) return matches;
      from = idx + Math.max(1, query.length);
    }
  }
  return matches;
}

export interface MatchSpanSlice {
  spanIndex: number;
  /** 命中区间在该 span 内的相对位置（0~1），用于按比例换算高亮矩形 */
  ratioStart: number;
  ratioEnd: number;
}

/** 把跨 span 的命中区间拆成每个 span 内的比例切片 */
export function mapMatchToSpans(spanLengths: number[], matchStart: number, matchEnd: number): MatchSpanSlice[] {
  const slices: MatchSpanSlice[] = [];
  let offset = 0;
  for (let i = 0; i < spanLengths.length; i += 1) {
    const len = spanLengths[i];
    const spanStart = offset;
    const spanEnd = offset + len;
    offset = spanEnd;
    if (len <= 0) continue;
    const start = Math.max(matchStart, spanStart);
    const end = Math.min(matchEnd, spanEnd);
    if (end <= start) continue;
    slices.push({
      spanIndex: i,
      ratioStart: (start - spanStart) / len,
      ratioEnd: (end - spanStart) / len,
    });
  }
  return slices;
}
