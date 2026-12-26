import { useEffect, useSyncExternalStore } from 'react';
import type { LibraryLevel } from './librarySeed';

export interface LibraryBookAsset {
  pdf: string;
  bytes: number;
}

export interface LibraryAudioTrack {
  id: string;
  title: string;
  level: LibraryLevel;
  bookId: string | null;
  file: string;
  durationSec: number | null;
  /** 可选：自定义音频来源（repo 默认仓库内置；local-idb 本机 IndexedDB；cloud-r2 云端私有 R2） */
  sourceKind?: 'repo' | 'local-idb' | 'cloud-r2';
  mimeType?: string;
}

export interface LibraryManifest {
  version: 1;
  books: Record<string, LibraryBookAsset>;
  audio: LibraryAudioTrack[];
}

export type LibraryManifestStatus = 'loading' | 'ready' | 'missing';

export interface LibraryManifestState {
  status: LibraryManifestStatus;
  manifest: LibraryManifest;
}

export const EMPTY_LIBRARY_MANIFEST: LibraryManifest = { version: 1, books: {}, audio: [] };

const VALID_LEVELS = new Set<string>(['PRE', 'L1', 'L2', 'L3']);

/**
 * 外部书库前缀（如 Cloudflare Worker 代理的 GitHub Releases 地址）。
 * 配置 VITE_LIBRARY_BASE_URL 后书库资源全部走外部地址，未配置时走同源 /<base>library/。
 */
function getExternalLibraryBase(): string | null {
  const raw = import.meta.env.VITE_LIBRARY_BASE_URL;
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return null;
  return trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
}

/** 把书库相对路径拼成可直接请求的 URL（兼容子路径部署与外部书库前缀） */
export function toLibraryAssetUrl(relativePath: string): string {
  const clean = relativePath.replace(/^\/+/, '');
  const externalBase = getExternalLibraryBase();
  if (externalBase) return `${externalBase}${clean}`;
  const base = import.meta.env.BASE_URL || '/';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  return `${normalizedBase}library/${clean}`;
}

/**
 * 运行时校验 manifest：
 * - 顶层结构错误 → 返回 null
 * - 单条损坏 → 跳过该条，不影响其余书
 */
export function parseLibraryManifest(raw: unknown): LibraryManifest | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.version !== 1) return null;

  const books: Record<string, LibraryBookAsset> = {};
  if (obj.books && typeof obj.books === 'object' && !Array.isArray(obj.books)) {
    for (const [bookId, value] of Object.entries(obj.books as Record<string, unknown>)) {
      if (!bookId || !value || typeof value !== 'object') continue;
      const asset = value as Record<string, unknown>;
      if (typeof asset.pdf !== 'string' || !asset.pdf.trim()) continue;
      const bytes = typeof asset.bytes === 'number' && Number.isFinite(asset.bytes) && asset.bytes > 0 ? asset.bytes : 0;
      books[bookId] = { pdf: asset.pdf, bytes };
    }
  } else {
    return null;
  }

  const audio: LibraryAudioTrack[] = [];
  if (Array.isArray(obj.audio)) {
    const seenIds = new Set<string>();
    for (const item of obj.audio) {
      if (!item || typeof item !== 'object') continue;
      const track = item as Record<string, unknown>;
      if (typeof track.id !== 'string' || !track.id || seenIds.has(track.id)) continue;
      if (typeof track.title !== 'string' || !track.title.trim()) continue;
      if (typeof track.level !== 'string' || !VALID_LEVELS.has(track.level)) continue;
      if (typeof track.file !== 'string' || !track.file.trim()) continue;
      const bookId = typeof track.bookId === 'string' && track.bookId.trim() ? track.bookId : null;
      const durationSec =
        typeof track.durationSec === 'number' && Number.isFinite(track.durationSec) && track.durationSec > 0
          ? Math.round(track.durationSec)
          : null;
      seenIds.add(track.id);
      audio.push({
        id: track.id,
        title: track.title,
        level: track.level as LibraryLevel,
        bookId,
        file: track.file,
        durationSec,
      });
    }
  }

  return { version: 1, books, audio };
}

const audioByBookIdCache = new WeakMap<LibraryManifest, Map<string, LibraryAudioTrack>>();

export function getBookPdfAsset(manifest: LibraryManifest | null | undefined, bookId: string): LibraryBookAsset | null {
  if (!manifest) return null;
  return manifest.books[bookId] ?? null;
}

export function getBookAudioTrack(manifest: LibraryManifest | null | undefined, bookId: string): LibraryAudioTrack | null {
  if (!manifest) return null;
  let index = audioByBookIdCache.get(manifest);
  if (!index) {
    index = new Map<string, LibraryAudioTrack>();
    for (const track of manifest.audio) {
      if (track.bookId && !index.has(track.bookId)) {
        index.set(track.bookId, track);
      }
    }
    audioByBookIdCache.set(manifest, index);
  }
  return index.get(bookId) ?? null;
}

export function getExtraAudioTracks(manifest: LibraryManifest | null | undefined): LibraryAudioTrack[] {
  if (!manifest) return [];
  return manifest.audio.filter((track) => track.bookId === null);
}

export function getLocalAudioTracks(manifest: LibraryManifest | null | undefined): LibraryAudioTrack[] {
  return manifest?.audio ?? [];
}

// ---------------------------------------------------------------------------
// 全应用共享的单例加载 store（fetch 一次 manifest，多处组件订阅）
// ---------------------------------------------------------------------------
const INITIAL_STATE: LibraryManifestState = { status: 'loading', manifest: EMPTY_LIBRARY_MANIFEST };
const MAX_AUTO_RETRIES = 3;
const AUTO_RETRY_DELAY_MS = 1500;

let currentState: LibraryManifestState = INITIAL_STATE;
let inFlight: Promise<void> | null = null;
let loadSeq = 0;
let autoRetryCount = 0;
let autoRetryTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function publish(next: LibraryManifestState): void {
  currentState = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): LibraryManifestState {
  return currentState;
}

function getServerSnapshot(): LibraryManifestState {
  return INITIAL_STATE;
}

function clearAutoRetryTimer(): void {
  if (autoRetryTimer) {
    clearTimeout(autoRetryTimer);
    autoRetryTimer = null;
  }
}

async function loadManifestOnce(seq: number): Promise<boolean> {
  if (typeof fetch !== 'function') return false;
  try {
    const res = await fetch(toLibraryAssetUrl('manifest.json'), { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const raw: unknown = await res.json();
    const parsed = parseLibraryManifest(raw);
    if (!parsed) throw new Error('manifest 结构不合法');
    if (seq !== loadSeq) return false;
    clearAutoRetryTimer();
    autoRetryCount = 0;
    publish({ status: 'ready', manifest: parsed });
    return true;
  } catch {
    return false;
  }
}

/** 偶发失败（如构建/同步重建 public/library 的瞬间）自动重试几次，避免整页会话卡在“书库不可用” */
function scheduleAutoRetry(): void {
  if (typeof setTimeout !== 'function' || autoRetryTimer || autoRetryCount >= MAX_AUTO_RETRIES) return;
  autoRetryCount += 1;
  autoRetryTimer = setTimeout(() => {
    autoRetryTimer = null;
    if (currentState.status === 'missing') void ensureLibraryManifestLoaded();
  }, AUTO_RETRY_DELAY_MS * autoRetryCount);
  (autoRetryTimer as { unref?: () => void }).unref?.();
}

async function runManifestLoad(seq: number): Promise<void> {
  const ok = await loadManifestOnce(seq);
  if (seq !== loadSeq) return;
  if (!ok) {
    publish({ status: 'missing', manifest: EMPTY_LIBRARY_MANIFEST });
    scheduleAutoRetry();
  }
}

/** 读取当前 manifest 内存状态快照 */
export function getLibraryManifestSnapshot(): LibraryManifestState {
  return currentState;
}

/** 启动 manifest 加载（幂等；失败/缺失时进入 missing 状态并自动重试，不抛出） */
export function ensureLibraryManifestLoaded(): Promise<void> {
  if (currentState.status === 'ready') return Promise.resolve();
  if (inFlight) return inFlight;
  const seq = ++loadSeq;
  const task = runManifestLoad(seq).finally(() => {
    if (inFlight === task) inFlight = null;
  });
  inFlight = task;
  return task;
}

/** 清理缓存的失败状态、挂起重试定时器与旧请求，并立即重新拉取 manifest */
export function retryLibraryManifestLoad(): Promise<void> {
  clearAutoRetryTimer();
  autoRetryCount = 0;
  inFlight = null;
  const seq = ++loadSeq;
  publish({ status: 'loading', manifest: EMPTY_LIBRARY_MANIFEST });
  const task = runManifestLoad(seq).finally(() => {
    if (inFlight === task) inFlight = null;
  });
  inFlight = task;
  return task;
}

/** 供书库/详情/今日/阅读器/有声清单共用：返回 manifest 加载状态与内容 */
export function useLibraryManifest(): LibraryManifestState {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  useEffect(() => {
    void ensureLibraryManifestLoaded();
  }, []);
  return snapshot;
}
