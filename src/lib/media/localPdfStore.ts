import { useEffect, useSyncExternalStore } from 'react';

export const LOCAL_MEDIA_DB_NAME = 'lexiscope-local-media';
export const LOCAL_MEDIA_DB_VERSION = 1;
export const LOCAL_MEDIA_STORE_NAME = 'media';

export type LocalMediaKind = 'pdf' | 'audio';
export type LocalMediaSource = 'user-upload' | 'repo-cache';

export interface LocalMediaMeta {
  id: string; // 主键：`${kind}:${bookId}`
  bookId: string;
  kind: LocalMediaKind;
  source: LocalMediaSource;
  fileName: string;
  mimeType: string;
  bytes: number;
  durationSec?: number;
  updatedAt: number;
}

export interface LocalMediaRecord extends LocalMediaMeta {
  blob: Blob;
}

export interface LocalMediaIndexSnapshot {
  ready: boolean;
  items: Record<string, LocalMediaMeta>;
}

export function localMediaKey(bookId: string, kind: LocalMediaKind): string {
  return `${kind}:${bookId}`;
}

function toMeta(record: LocalMediaRecord): LocalMediaMeta {
  const { blob: _blob, ...meta } = record;
  return meta;
}

// ---------------------------------------------------------------------------
// 内存降级存储（用于 Node Vitest、无痕模式或 IndexedDB 不可用环境）
// ---------------------------------------------------------------------------
let useMemoryFallback = false;
const memoryStore = new Map<string, LocalMediaRecord>();
let dbPromise: Promise<IDBDatabase | null> | null = null;

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

function openMediaDb(): Promise<IDBDatabase | null> {
  if (useMemoryFallback || !hasIndexedDb()) {
    useMemoryFallback = true;
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(LOCAL_MEDIA_DB_NAME, LOCAL_MEDIA_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(LOCAL_MEDIA_STORE_NAME)) {
          const store = db.createObjectStore(LOCAL_MEDIA_STORE_NAME, { keyPath: 'id' });
          store.createIndex('by_bookId', 'bookId', { unique: false });
          store.createIndex('by_source', 'source', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        useMemoryFallback = true;
        resolve(null);
      };
    } catch {
      useMemoryFallback = true;
      resolve(null);
    }
  });
  return dbPromise;
}

// ---------------------------------------------------------------------------
// 全站单例订阅索引（useSyncExternalStore）
// ---------------------------------------------------------------------------
let snapshot: LocalMediaIndexSnapshot = { ready: false, items: {} };
let initPromise: Promise<void> | null = null;
const listeners = new Set<() => void>();

function publish(next: LocalMediaIndexSnapshot): void {
  snapshot = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): LocalMediaIndexSnapshot {
  return snapshot;
}

const SERVER_SNAPSHOT: LocalMediaIndexSnapshot = { ready: false, items: {} };
function getServerSnapshot(): LocalMediaIndexSnapshot {
  return SERVER_SNAPSHOT;
}

function setMetaInSnapshot(meta: LocalMediaMeta): void {
  publish({
    ready: true,
    items: {
      ...snapshot.items,
      [meta.id]: meta,
    },
  });
}

function removeMetasFromSnapshot(keys: string[]): void {
  if (keys.length === 0) return;
  const nextItems = { ...snapshot.items };
  let changed = false;
  for (const key of keys) {
    if (key in nextItems) {
      delete nextItems[key];
      changed = true;
    }
  }
  if (changed) {
    publish({ ready: true, items: nextItems });
  }
}

export async function refreshLocalMediaIndex(): Promise<void> {
  const db = await openMediaDb();
  if (!db) {
    const items: Record<string, LocalMediaMeta> = {};
    for (const [id, rec] of memoryStore.entries()) {
      items[id] = toMeta(rec);
    }
    publish({ ready: true, items });
    return;
  }

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(LOCAL_MEDIA_STORE_NAME, 'readonly');
      const store = tx.objectStore(LOCAL_MEDIA_STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const rows = (req.result ?? []) as LocalMediaRecord[];
        const items: Record<string, LocalMediaMeta> = {};
        for (const rec of rows) {
          if (rec && typeof rec.id === 'string') {
            items[rec.id] = toMeta(rec);
          }
        }
        publish({ ready: true, items });
        resolve();
      };
      req.onerror = () => {
        publish({ ready: true, items: snapshot.items });
        resolve();
      };
    } catch {
      publish({ ready: true, items: snapshot.items });
      resolve();
    }
  });
}

function ensureLocalMediaIndexInitialized(): Promise<void> {
  if (snapshot.ready) return Promise.resolve();
  if (!initPromise) {
    initPromise = refreshLocalMediaIndex().finally(() => {
      initPromise = null;
    });
  }
  return initPromise;
}

export function useLocalMediaIndex(): LocalMediaIndexSnapshot {
  const current = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  useEffect(() => {
    void ensureLocalMediaIndexInitialized();
  }, []);
  return current;
}

function toBlob(data: Blob | File | Uint8Array, mimeType: string): Blob {
  if (data instanceof Blob) return data;
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  return new Blob([copy], { type: mimeType });
}

export async function saveLocalMedia(
  bookId: string,
  kind: LocalMediaKind,
  data: Blob | File | Uint8Array,
  options: {
    source: LocalMediaSource;
    fileName: string;
    mimeType?: string;
    durationSec?: number;
  }
): Promise<LocalMediaMeta> {
  const fallbackMime = kind === 'pdf' ? 'application/pdf' : 'audio/mpeg';
  const mimeType =
    options.mimeType ||
    (data instanceof Blob && data.type ? data.type : '') ||
    fallbackMime;
  const blob = toBlob(data, mimeType);
  const id = localMediaKey(bookId, kind);
  const record: LocalMediaRecord = {
    id,
    bookId,
    kind,
    source: options.source,
    fileName: options.fileName,
    mimeType,
    bytes: blob.size,
    ...(typeof options.durationSec === 'number' && Number.isFinite(options.durationSec) && options.durationSec > 0
      ? { durationSec: Math.round(options.durationSec) }
      : {}),
    updatedAt: Date.now(),
    blob,
  };

  const db = await openMediaDb();
  if (!db) {
    memoryStore.set(id, record);
    const meta = toMeta(record);
    setMetaInSnapshot(meta);
    return meta;
  }

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(LOCAL_MEDIA_STORE_NAME, 'readwrite');
    tx.objectStore(LOCAL_MEDIA_STORE_NAME).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('本机存储写入失败'));
  });
  const meta = toMeta(record);
  setMetaInSnapshot(meta);
  return meta;
}

export async function getLocalMediaRecord(
  bookId: string,
  kind: LocalMediaKind
): Promise<LocalMediaRecord | null> {
  const id = localMediaKey(bookId, kind);
  const db = await openMediaDb();
  if (!db) {
    return memoryStore.get(id) ?? null;
  }

  return new Promise<LocalMediaRecord | null>((resolve) => {
    try {
      const tx = db.transaction(LOCAL_MEDIA_STORE_NAME, 'readonly');
      const req = tx.objectStore(LOCAL_MEDIA_STORE_NAME).get(id);
      req.onsuccess = () => resolve((req.result as LocalMediaRecord | undefined) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function getLocalPdfBytes(bookId: string): Promise<Uint8Array | null> {
  const record = await getLocalMediaRecord(bookId, 'pdf');
  if (!record) return null;
  try {
    const buf = await record.blob.arrayBuffer();
    return new Uint8Array(buf);
  } catch {
    return null;
  }
}

export async function deleteLocalMedia(bookId: string, kind: LocalMediaKind): Promise<void> {
  const id = localMediaKey(bookId, kind);
  const db = await openMediaDb();
  if (!db) {
    memoryStore.delete(id);
    removeMetasFromSnapshot([id]);
    return;
  }

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(LOCAL_MEDIA_STORE_NAME, 'readwrite');
    tx.objectStore(LOCAL_MEDIA_STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('本机存储删除失败'));
  });
  removeMetasFromSnapshot([id]);
}

export async function deleteLocalMediaBatch(
  entries: Array<{ bookId: string; kind: LocalMediaKind }>
): Promise<void> {
  if (entries.length === 0) return;
  const ids = entries.map((e) => localMediaKey(e.bookId, e.kind));
  const db = await openMediaDb();
  if (!db) {
    for (const id of ids) memoryStore.delete(id);
    removeMetasFromSnapshot(ids);
    return;
  }

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(LOCAL_MEDIA_STORE_NAME, 'readwrite');
    const store = tx.objectStore(LOCAL_MEDIA_STORE_NAME);
    for (const id of ids) store.delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('本机存储批量删除失败'));
  });
  removeMetasFromSnapshot(ids);
}

/** 严格只删除 source === 'repo-cache' 的离线缓存，绝不误删用户自己上传的 user-upload 文件 */
export async function clearRepoOfflineCache(): Promise<number> {
  const db = await openMediaDb();
  if (!db) {
    const toDelete: string[] = [];
    for (const [id, rec] of memoryStore.entries()) {
      if (rec.source === 'repo-cache') toDelete.push(id);
    }
    for (const id of toDelete) memoryStore.delete(id);
    removeMetasFromSnapshot(toDelete);
    return toDelete.length;
  }

  const deletedIds: string[] = [];
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(LOCAL_MEDIA_STORE_NAME, 'readwrite');
    const store = tx.objectStore(LOCAL_MEDIA_STORE_NAME);
    const index = store.index('by_source');
    const req = index.getAllKeys('repo-cache');
    req.onsuccess = () => {
      const keys = (req.result ?? []) as IDBValidKey[];
      for (const key of keys) {
        if (typeof key === 'string') {
          deletedIds.push(key);
          store.delete(key);
        }
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('清理离线缓存失败'));
  });
  removeMetasFromSnapshot(deletedIds);
  return deletedIds.length;
}

/** 返回所有 user-upload 类型的本机文件元信息，供管理页筛选与「一键同步上云」 */
export function listPendingUploadMetas(): LocalMediaMeta[] {
  return Object.values(snapshot.items).filter((item) => item.source === 'user-upload');
}

/** 仅供单元测试重置内存存储状态 */
export function resetLocalMediaStoreForTest(): void {
  memoryStore.clear();
  dbPromise = null;
  initPromise = null;
  useMemoryFallback = !hasIndexedDb();
  publish({ ready: false, items: {} });
}
