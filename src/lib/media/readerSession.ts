export const READER_POSITIONS_KEY = 'lexiscope:reader-positions:v1';

export interface ReaderPosition {
  page: number;
  updatedAt: number;
}

export type ReaderPositionMap = Record<string, ReaderPosition>;

/** 保存页对应进度与当前进度允许的最大偏差（百分点），超过则视为快照过期 */
export const RESUME_DRIFT_THRESHOLD = 10;

/** 页式阅读进度：首页 0%，最后一页 100%，中间线性四舍五入；单页书直接 100% */
export function computePageProgress(pageIndex: number, totalPages: number): number {
  if (!Number.isFinite(totalPages) || totalPages <= 1) return 100;
  const last = Math.floor(totalPages) - 1;
  const clamped = Math.max(0, Math.min(last, Math.floor(Number.isFinite(pageIndex) ? pageIndex : 0)));
  return Math.round((clamped / last) * 100);
}

/** 按当前进度百分比反推 0 基页码 */
export function pageIndexFromProgress(totalPages: number, progressPercent: number): number {
  if (!Number.isFinite(totalPages) || totalPages <= 1) return 0;
  const last = Math.floor(totalPages) - 1;
  const pct = Number.isFinite(progressPercent) ? Math.max(0, Math.min(100, progressPercent)) : 0;
  return Math.max(0, Math.min(last, Math.round((pct / 100) * last)));
}

/** 保存页对应进度与当前进度是否一致（偏差不超过阈值） */
export function isResumePageConsistent(pageIndex0: number, totalPages: number, progressPercent: number): boolean {
  if (!Number.isFinite(pageIndex0) || !Number.isFinite(totalPages) || totalPages <= 1) return false;
  const pct = Number.isFinite(progressPercent) ? Math.max(0, Math.min(100, progressPercent)) : 0;
  return Math.abs(computePageProgress(pageIndex0, totalPages) - pct) <= RESUME_DRIFT_THRESHOLD;
}

/**
 * 续读页解析（返回 0 基页码）：
 * - 进度为 0（新开或重读）→ 从第 1 页开始，忽略旧保存位置
 * - 有有效保存页且与当前进度偏差 ≤ 10 个百分点 → 用保存页
 * - 保存页缺失、越界或与进度偏差过大（他处手动改进度后）→ 按进度百分比反推页码
 */
export function resolveResumePage(
  savedPage: number | null | undefined,
  totalPages: number,
  progressPercent: number
): number {
  if (!Number.isFinite(totalPages) || totalPages <= 1) return 0;
  const last = Math.floor(totalPages) - 1;
  if (!Number.isFinite(progressPercent) || progressPercent <= 0) return 0;
  if (typeof savedPage === 'number' && Number.isFinite(savedPage)) {
    const page = Math.floor(savedPage);
    if (page >= 0 && page <= last && isResumePageConsistent(page, totalPages, progressPercent)) return page;
  }
  return pageIndexFromProgress(totalPages, progressPercent);
}

/** 本次会话有效秒数 → 记录分钟（不足 1 分钟不记；满 1 分钟后四舍五入且至少 1 分钟） */
export function secondsToSessionMinutes(seconds: number): number {
  if (!Number.isFinite(seconds) || seconds < 60) return 0;
  return Math.max(1, Math.round(seconds / 60));
}

/** 音频时钟格式：mm:ss 或 h:mm:ss */
export function formatDurationClock(totalSeconds: number): string {
  const safe = Number.isFinite(totalSeconds) && totalSeconds > 0 ? Math.floor(totalSeconds) : 0;
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

function getStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

function sanitizePositions(raw: unknown): ReaderPositionMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const clean: ReaderPositionMap = {};
  for (const [bookId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!bookId || !value || typeof value !== 'object') continue;
    const pos = value as Record<string, unknown>;
    if (typeof pos.page !== 'number' || !Number.isFinite(pos.page) || pos.page < 0) continue;
    clean[bookId] = {
      page: Math.floor(pos.page),
      updatedAt: typeof pos.updatedAt === 'number' && Number.isFinite(pos.updatedAt) ? pos.updatedAt : 0,
    };
  }
  return clean;
}

export function loadReaderPositions(): ReaderPositionMap {
  const storage = getStorage();
  if (!storage) return {};
  try {
    const raw = storage.getItem(READER_POSITIONS_KEY);
    return raw ? sanitizePositions(JSON.parse(raw)) : {};
  } catch {
    return {};
  }
}

export function getSavedReaderPage(bookId: string): number | undefined {
  const positions = loadReaderPositions();
  return positions[bookId]?.page;
}

export function saveReaderPosition(bookId: string, page: number): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    const positions = loadReaderPositions();
    positions[bookId] = { page: Math.max(0, Math.floor(page)), updatedAt: Date.now() };
    // 仅保留最近 400 条，防止长期使用无限增长
    const entries = Object.entries(positions);
    if (entries.length > 400) {
      entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
      for (const [key] of entries.slice(400)) delete positions[key];
    }
    storage.setItem(READER_POSITIONS_KEY, JSON.stringify(positions));
  } catch {
    // 私密模式或配额不足时静默忽略
  }
}
