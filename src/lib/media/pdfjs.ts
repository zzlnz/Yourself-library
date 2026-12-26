import type { PDFDocumentProxy } from 'pdfjs-dist';
import PdfjsWorker from './pdfWorker?worker';

type PdfjsModule = typeof import('pdfjs-dist');

type UpsertProto = {
  getOrInsertComputed?: (key: unknown, callbackfn: (key: unknown) => unknown) => unknown;
  has(key: unknown): boolean;
  get(key: unknown): unknown;
  set(key: unknown, value: unknown): unknown;
};

/**
 * 兼容补丁：pdfjs-dist v6 依赖 Map/WeakMap.prototype.getOrInsertComputed（较新的 JS 提案），
 * 旧版 Safari / Chromium 未实现；在主线程与 worker 中都要先补齐，否则 PDF 渲染会抛错。
 */
export function installMapUpsertPolyfill(): void {
  const install = (proto: UpsertProto | undefined) => {
    if (!proto || typeof proto.getOrInsertComputed === 'function') return;
    Object.defineProperty(proto, 'getOrInsertComputed', {
      value: function getOrInsertComputed(key: unknown, callbackfn: (key: unknown) => unknown) {
        if (this.has(key)) return this.get(key);
        const value = callbackfn(key);
        this.set(key, value);
        return value;
      },
      writable: true,
      configurable: true,
    });
  };
  if (typeof Map !== 'undefined') install(Map.prototype as unknown as UpsertProto);
  if (typeof WeakMap !== 'undefined') install(WeakMap.prototype as unknown as UpsertProto);
}

installMapUpsertPolyfill();

let pdfjsPromise: Promise<PdfjsModule> | null = null;

/**
 * 共享 PDF.js 入口：动态导入库（全局只加载一次）。
 * 被「本地电子书导入解析」与「内置阅读器」共同复用。
 */
export function configurePdfWorker(): Promise<PdfjsModule> {
  if (!pdfjsPromise) {
    pdfjsPromise = import('pdfjs-dist');
  }
  return pdfjsPromise;
}

/** 等待 worker 入口模块执行完毕并发出 ready 消息，避免主线程过早发消息导致丢失 */
function waitForWorkerReady(worker: Worker): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
      resolve();
    };
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { action?: string } | null;
      if (data && data.action === 'ready') finish();
    };
    const onError = () => finish();
    const timer = setTimeout(finish, 1500);
    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);
  });
}

// 串行化「打开文档」阶段，避免并发调用同时改写 GlobalWorkerOptions.workerPort
let openQueue: Promise<void> = Promise.resolve();

/**
 * 从已就绪的 PDF 字节流打开文档。
 * 每次打开都通过 GlobalWorkerOptions.workerPort 挂载带 polyfill 的独立 worker，
 * 文档关闭时 loadingTask.destroy() 会一并终止对应 worker。
 */
export function openPdfDocumentFromBytes(data: Uint8Array): Promise<PDFDocumentProxy> {
  const run = async (): Promise<PDFDocumentProxy> => {
    const pdfjs = await configurePdfWorker();
    const port = new PdfjsWorker();
    await waitForWorkerReady(port);
    pdfjs.GlobalWorkerOptions.workerPort = port;
    const loadingTask = pdfjs.getDocument({ data });
    try {
      return await loadingTask.promise;
    } catch (err) {
      void loadingTask.destroy().catch(() => {});
      try {
        port.terminate();
      } catch {
        // ignore
      }
      throw err;
    }
  };
  const result = openQueue.then(run, run);
  openQueue = result.then(
    () => undefined,
    () => undefined
  );
  return result;
}

function hasPdfMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 5 &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d // -
  );
}

export interface FetchPdfOptions {
  signal?: AbortSignal;
  onProgress?: (percent: number | null) => void;
}

const MAX_CACHED_PDFS = 3;
const MAX_CACHED_BYTES = 60 * 1024 * 1024;
const pdfByteCache = new Map<string, Uint8Array>();
const inFlightPdfFetches = new Map<string, Promise<Uint8Array>>();
let cachedTotalBytes = 0;

function evictPdfCacheIfNeeded(): void {
  while (
    pdfByteCache.size > MAX_CACHED_PDFS ||
    (cachedTotalBytes > MAX_CACHED_BYTES && pdfByteCache.size > 1)
  ) {
    const oldestKey = pdfByteCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldBytes = pdfByteCache.get(oldestKey);
    pdfByteCache.delete(oldestKey);
    if (oldBytes) cachedTotalBytes = Math.max(0, cachedTotalBytes - oldBytes.byteLength);
  }
}

/** 写入内存 LRU 缓存（自动保存独立副本） */
export function putPdfInMemoryCache(key: string, bytes: Uint8Array): void {
  if (!key || bytes.byteLength === 0 || bytes.byteLength > MAX_CACHED_BYTES) return;
  const existing = pdfByteCache.get(key);
  if (existing) {
    cachedTotalBytes = Math.max(0, cachedTotalBytes - existing.byteLength);
    pdfByteCache.delete(key);
  }
  const copy = bytes.slice();
  pdfByteCache.set(key, copy);
  cachedTotalBytes += copy.byteLength;
  evictPdfCacheIfNeeded();
}

/** 从内存 LRU 读取（刷新 LRU 位置，强制返回 .slice() 独立副本防 Worker detached） */
export function getPdfFromMemoryCache(key: string): Uint8Array | null {
  const cached = pdfByteCache.get(key);
  if (!cached) return null;
  pdfByteCache.delete(key);
  pdfByteCache.set(key, cached);
  return cached.slice();
}

export function isPdfCachedInMemory(key: string): boolean {
  return pdfByteCache.has(key);
}

export function clearPdfMemoryCache(): void {
  pdfByteCache.clear();
  cachedTotalBytes = 0;
}

function shouldSkipPrefetch(): boolean {
  if (typeof navigator === 'undefined') return true;
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (!conn) return false;
  if (conn.saveData === true) return true;
  if (conn.effectiveType === 'slow-2g' || conn.effectiveType === '2g') return true;
  return false;
}

async function fetchLibraryPdfBytesRaw(url: string, options: FetchPdfOptions = {}): Promise<Uint8Array> {
  const { signal, onProgress } = options;
  let res: Response;
  try {
    res = await fetch(url, { signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new Error('无法连接本地书库资源，请确认开发服务正在运行。');
  }
  if (!res.ok) {
    if (res.status === 404) throw new Error('未找到内置 PDF 文件，请确认已运行 npm run library:sync。');
    throw new Error(`加载 PDF 失败（HTTP ${res.status}）。`);
  }
  const contentType = res.headers.get('content-type') ?? '';
  if (/text\/html/i.test(contentType)) {
    throw new Error('书库资源返回了网页而非 PDF，请确认已运行 npm run library:sync。');
  }

  const total = Number(res.headers.get('content-length')) || 0;
  let bytes: Uint8Array;
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    onProgress?.(total > 0 ? 0 : null);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        received += value.byteLength;
        if (total > 0) onProgress?.(Math.min(99, Math.round((received / total) * 100)));
      }
    }
    bytes = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
  } else {
    bytes = new Uint8Array(await res.arrayBuffer());
  }

  if (!hasPdfMagic(bytes)) {
    throw new Error('文件内容不是有效的 PDF，可能资源损坏或尚未同步。');
  }
  putPdfInMemoryCache(url, bytes);
  onProgress?.(100);
  return bytes.slice();
}

/**
 * 拉取内置 PDF 并做基础校验（HTTP 状态、HTML 回退页、%PDF- 文件头），
 * 命中内存 LRU 时零网络等待；始终返回 .slice() 独立副本防 Worker detached。
 */
export async function fetchLibraryPdfBytes(url: string, options: FetchPdfOptions = {}): Promise<Uint8Array> {
  const cached = getPdfFromMemoryCache(url);
  if (cached) {
    options.onProgress?.(100);
    return cached;
  }

  // 未传 AbortSignal 时复用 in-flight 请求实现并发去重
  if (!options.signal) {
    const existing = inFlightPdfFetches.get(url);
    if (existing) {
      const bytes = await existing;
      options.onProgress?.(100);
      return bytes.slice();
    }
    const promise = fetchLibraryPdfBytesRaw(url, options).finally(() => {
      inFlightPdfFetches.delete(url);
    });
    inFlightPdfFetches.set(url, promise);
    const bytes = await promise;
    return bytes.slice();
  }

  return fetchLibraryPdfBytesRaw(url, options);
}

/** 静默预热 PDF Worker 与字节至内存 LRU（省流/弱网自动跳过，绝不抛错） */
export function prefetchLibraryPdf(url: string): void {
  if (!url || shouldSkipPrefetch() || isPdfCachedInMemory(url)) return;
  void configurePdfWorker().catch(() => {});
  void fetchLibraryPdfBytes(url).catch(() => {});
}
