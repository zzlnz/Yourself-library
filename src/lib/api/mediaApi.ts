import type { BookCloudAudioMeta, BookCloudPdfMeta } from '@/types/lexiscope';
import {
  saveLocalMedia,
  type LocalMediaKind,
  type LocalMediaMeta,
} from '@/lib/media/localPdfStore';
import {
  SyncApiError,
  getSyncApiBaseUrl,
  loadSession,
  refreshSession,
} from './syncApi';

export interface CloudMediaStatus {
  enabled: boolean;
  maxFileBytes: number;
}

export interface CloudMediaUsageItem {
  bookId: string;
  kind: LocalMediaKind;
  bytes: number;
  fileName?: string;
  updatedAt?: number;
}

export interface CloudMediaUsage {
  totalBytes: number;
  pdfCount: number;
  audioCount: number;
  quotaBytes: number;
  items: CloudMediaUsageItem[];
}

function requireBaseUrl(): string {
  const base = getSyncApiBaseUrl();
  if (!base) {
    throw new SyncApiError(0, '同步服务未配置，当前已自动使用本机存储');
  }
  return base;
}

async function parseError(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { error?: unknown };
    if (typeof data?.error === 'string' && data.error.trim()) return data.error;
  } catch {
    // ignore
  }
  return fallback;
}

/** 复用 syncApi session 读取与刷新逻辑，401 自动续期并重试一次 */
export async function authorizedFetch(
  path: string,
  init: RequestInit & { requireAuth?: boolean } = {}
): Promise<Response> {
  const base = requireBaseUrl();
  const { requireAuth = true, headers: rawHeaders, ...rest } = init;
  let session = requireAuth ? loadSession() : null;
  if (requireAuth && !session?.accessToken) {
    throw new SyncApiError(401, '尚未登录账号');
  }

  const doFetch = async (token?: string) => {
    const headers = new Headers(rawHeaders);
    if (token) headers.set('Authorization', `Bearer ${token}`);
    try {
      return await fetch(`${base}${path}`, { ...rest, headers });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      throw new SyncApiError(0, '网络连接失败，请检查网络后重试');
    }
  };

  let res = await doFetch(session?.accessToken);
  if (res.status === 401 && requireAuth) {
    session = await refreshSession();
    res = await doFetch(session.accessToken);
  }
  return res;
}

export async function fetchCloudMediaStatus(): Promise<CloudMediaStatus> {
  const base = getSyncApiBaseUrl();
  if (!base) return { enabled: false, maxFileBytes: 80 * 1024 * 1024 };
  try {
    const res = await fetch(`${base}/api/media/status`, { cache: 'no-cache' });
    if (!res.ok) return { enabled: false, maxFileBytes: 80 * 1024 * 1024 };
    const data = (await res.json()) as Partial<CloudMediaStatus>;
    return {
      enabled: Boolean(data.enabled),
      maxFileBytes:
        typeof data.maxFileBytes === 'number' && Number.isFinite(data.maxFileBytes)
          ? data.maxFileBytes
          : 80 * 1024 * 1024,
    };
  } catch {
    return { enabled: false, maxFileBytes: 80 * 1024 * 1024 };
  }
}

export async function uploadBookPdfToCloud(
  bookId: string,
  file: Blob | File,
  fileName?: string
): Promise<BookCloudPdfMeta> {
  const name = fileName || (file instanceof File ? file.name : `${bookId}.pdf`);
  const res = await authorizedFetch(`/api/media/books/${encodeURIComponent(bookId)}/pdf`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/pdf',
      'X-File-Name': encodeURIComponent(name),
    },
    body: file,
  });
  if (!res.ok) {
    throw new SyncApiError(res.status, await parseError(res, `上传 PDF 失败（HTTP ${res.status}）`));
  }
  const data = (await res.json()) as { bytes: number; fileName: string; updatedAt: number };
  return {
    bytes: data.bytes,
    fileName: data.fileName || name,
    updatedAt: data.updatedAt || Date.now(),
  };
}

export async function uploadBookAudioToCloud(
  bookId: string,
  file: Blob | File,
  fileName?: string,
  durationSec?: number
): Promise<BookCloudAudioMeta> {
  const name = fileName || (file instanceof File ? file.name : `${bookId}.mp3`);
  const mimeType = file.type || (name.toLowerCase().endsWith('.m4a') ? 'audio/mp4' : 'audio/mpeg');
  const res = await authorizedFetch(`/api/media/books/${encodeURIComponent(bookId)}/audio`, {
    method: 'PUT',
    headers: {
      'Content-Type': mimeType,
      'X-File-Name': encodeURIComponent(name),
    },
    body: file,
  });
  if (!res.ok) {
    throw new SyncApiError(res.status, await parseError(res, `上传音频失败（HTTP ${res.status}）`));
  }
  const data = (await res.json()) as {
    bytes: number;
    fileName: string;
    mimeType?: string;
    updatedAt: number;
  };
  return {
    bytes: data.bytes,
    fileName: data.fileName || name,
    mimeType: data.mimeType || mimeType,
    ...(typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 0
      ? { durationSec: Math.round(durationSec) }
      : {}),
    updatedAt: data.updatedAt || Date.now(),
  };
}

export async function fetchCloudPdfBytes(
  bookId: string,
  options: { signal?: AbortSignal; onProgress?: (percent: number | null) => void } = {}
): Promise<Uint8Array> {
  const { signal, onProgress } = options;
  const res = await authorizedFetch(`/api/media/books/${encodeURIComponent(bookId)}/pdf`, {
    method: 'GET',
    signal,
  });
  if (!res.ok) {
    throw new SyncApiError(res.status, await parseError(res, `加载云端 PDF 失败（HTTP ${res.status}）`));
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
  if (
    bytes.length < 5 ||
    bytes[0] !== 0x25 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x44 ||
    bytes[3] !== 0x46 ||
    bytes[4] !== 0x2d
  ) {
    throw new Error('云端返回的文件不是有效的 PDF');
  }
  onProgress?.(100);
  return bytes;
}

export async function requestCloudAudioStreamUrl(bookId: string): Promise<string> {
  const base = requireBaseUrl();
  const res = await authorizedFetch(`/api/media/books/${encodeURIComponent(bookId)}/audio-url`, {
    method: 'POST',
  });
  if (!res.ok) {
    throw new SyncApiError(res.status, await parseError(res, `获取云端音频播放链接失败（HTTP ${res.status}）`));
  }
  const data = (await res.json()) as { url?: string };
  if (!data.url) throw new Error('服务端未返回音频流地址');
  return data.url.startsWith('http') ? data.url : `${base}${data.url}`;
}

export async function deleteCloudBookMedia(bookId: string, kind: LocalMediaKind): Promise<void> {
  const res = await authorizedFetch(`/api/media/books/${encodeURIComponent(bookId)}/${kind}`, {
    method: 'DELETE',
  });
  if (!res.ok && res.status !== 404) {
    throw new SyncApiError(res.status, await parseError(res, `删除云端文件失败（HTTP ${res.status}）`));
  }
}

export async function fetchCloudMediaUsage(): Promise<CloudMediaUsage> {
  const res = await authorizedFetch('/api/media/usage', { method: 'GET' });
  if (!res.ok) {
    throw new SyncApiError(res.status, await parseError(res, `读取云端空间占用失败（HTTP ${res.status}）`));
  }
  return (await res.json()) as CloudMediaUsage;
}

export type SavedMediaAssetResult =
  | { storage: 'cloud'; kind: 'pdf'; cloudPdf: BookCloudPdfMeta; localMeta?: LocalMediaMeta }
  | { storage: 'cloud'; kind: 'audio'; cloudAudio: BookCloudAudioMeta; localMeta?: LocalMediaMeta }
  | { storage: 'local'; kind: LocalMediaKind; localMeta: LocalMediaMeta };

/**
 * 统一素材保存入口：
 * - 已登录且 R2 启用时：上传到 Cloudflare R2（失败时可抛错让 UI 展示重试，或可选降级）
 * - 未登录或 R2 未启用时：自动写入本机 IndexedDB（source = 'user-upload'）
 */
export async function saveBookMediaAsset(
  bookId: string,
  kind: LocalMediaKind,
  file: Blob | File,
  options: {
    isLoggedIn: boolean;
    cloudEnabled: boolean;
    fileName?: string;
    durationSec?: number;
    cacheSmallLocal?: boolean;
  }
): Promise<SavedMediaAssetResult> {
  const fileName = options.fileName || (file instanceof File ? file.name : `${bookId}.${kind === 'pdf' ? 'pdf' : 'mp3'}`);
  if (options.isLoggedIn && options.cloudEnabled) {
    if (kind === 'pdf') {
      const cloudPdf = await uploadBookPdfToCloud(bookId, file, fileName);
      let localMeta: LocalMediaMeta | undefined;
      if (options.cacheSmallLocal !== false && file.size <= 15 * 1024 * 1024) {
        localMeta = await saveLocalMedia(bookId, 'pdf', file, {
          source: 'repo-cache',
          fileName: cloudPdf.fileName,
          mimeType: 'application/pdf',
        }).catch(() => undefined);
      }
      return { storage: 'cloud', kind: 'pdf', cloudPdf, localMeta };
    }
    const cloudAudio = await uploadBookAudioToCloud(bookId, file, fileName, options.durationSec);
    return { storage: 'cloud', kind: 'audio', cloudAudio };
  }

  const localMeta = await saveLocalMedia(bookId, kind, file, {
    source: 'user-upload',
    fileName,
    mimeType: file.type || (kind === 'pdf' ? 'application/pdf' : 'audio/mpeg'),
    durationSec: options.durationSec,
  });
  return { storage: 'local', kind, localMeta };
}
