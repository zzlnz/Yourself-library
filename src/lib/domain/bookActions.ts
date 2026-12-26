import type { AudioResource, BookItem, CustomTopicDef } from '@/types/lexiscope';
import {
  getBookAudioTrack,
  getBookPdfAsset,
  type LibraryAudioTrack,
  type LibraryManifest,
} from '@/lib/library/libraryManifest';
import { localMediaKey, type LocalMediaMeta } from '@/lib/media/localPdfStore';
import { getBookCompletedCount, getPairedAudioRecommendation } from './metrics';

export type BookPdfSource = 'builtin' | 'cloud' | 'local-file' | null;

export interface BookAvailability {
  /** 应用内可直读 PDF（内置 / 云端 R2 / 本机上传） */
  localPdf: boolean;
  /** PDF 具体来源 */
  pdfSource: BookPdfSource;
  /** 是否已在 IndexedDB 中离线缓存（含 user-upload 或 repo-cache） */
  isOfflineCached: boolean;
  /** 仅外部/纸质已拥有文件（不含应用内直读） */
  owned: boolean;
  /** 既无应用内直读 PDF 也未标记已拥有 */
  missing: boolean;
  /** 当前是否已经可以开始阅读 */
  readableNow: boolean;
}

export interface BookAvailabilityOptions {
  hasCloudPdf?: boolean;
  hasLocalUploadedPdf?: boolean;
  isOfflineCached?: boolean;
}

/** 统一可用性解析：应用内直读（内置/云端/本机）优先于外部文件标记；保留 2 参数向后兼容 */
export function getBookAvailability(
  book: BookItem,
  hasBuiltInPdf: boolean,
  options?: BookAvailabilityOptions
): BookAvailability {
  const hasCloudPdf = Boolean(options?.hasCloudPdf ?? book.cloudPdf);
  const hasLocalUploadedPdf = Boolean(options?.hasLocalUploadedPdf);
  const pdfSource: BookPdfSource = hasBuiltInPdf
    ? 'builtin'
    : hasCloudPdf
      ? 'cloud'
      : hasLocalUploadedPdf
        ? 'local-file'
        : null;
  const localPdf = pdfSource !== null;
  const isOfflineCached = Boolean(options?.isOfflineCached || hasLocalUploadedPdf);
  const owned = Boolean(book.isAcquired) && !localPdf;
  const missing = !localPdf && !book.isAcquired;
  return {
    localPdf,
    pdfSource,
    isOfflineCached,
    owned,
    missing,
    readableNow: localPdf || Boolean(book.isAcquired),
  };
}

/** 全站统一可读 PDF 判定（内置 + R2 云端 + 本机 IndexedDB） */
export function resolveBookMediaAvailability(
  book: BookItem,
  manifest: LibraryManifest | null | undefined,
  localMediaItems?: Record<string, LocalMediaMeta>
): BookAvailability {
  const hasBuiltInPdf = Boolean(getBookPdfAsset(manifest, book.id));
  const localPdfMeta = localMediaItems?.[localMediaKey(book.id, 'pdf')];
  const hasLocalUploadedPdf = localPdfMeta?.source === 'user-upload';
  const isOfflineCached = Boolean(localPdfMeta);
  return getBookAvailability(book, hasBuiltInPdf, {
    hasCloudPdf: Boolean(book.cloudPdf),
    hasLocalUploadedPdf,
    isOfflineCached,
  });
}

/** 全站统一配套音频解析优先级：仓库内置 → 本机 IndexedDB → 云端 R2 */
export function resolveBookAudioTrack(
  book: BookItem,
  manifest: LibraryManifest | null | undefined,
  localMediaItems?: Record<string, LocalMediaMeta>
): LibraryAudioTrack | null {
  const builtIn = getBookAudioTrack(manifest, book.id);
  if (builtIn) return builtIn;

  const localAudio = localMediaItems?.[localMediaKey(book.id, 'audio')];
  if (localAudio) {
    return {
      id: `local-idb:${book.id}`,
      title: book.title,
      level: book.stage === 0 ? 'L1' : book.stage === 1 ? 'L2' : 'L3',
      bookId: book.id,
      file: '',
      durationSec: localAudio.durationSec ?? null,
      sourceKind: 'local-idb',
      mimeType: localAudio.mimeType,
    };
  }

  if (book.cloudAudio) {
    return {
      id: `cloud-r2:${book.id}`,
      title: book.title,
      level: book.stage === 0 ? 'L1' : book.stage === 1 ? 'L2' : 'L3',
      bookId: book.id,
      file: '',
      durationSec: book.cloudAudio.durationSec ?? null,
      sourceKind: 'cloud-r2',
      mimeType: book.cloudAudio.mimeType,
    };
  }

  return null;
}

export type BookPrimaryActionKind =
  | 'open_reader'
  | 'reread_open_reader'
  | 'start_reading'
  | 'pin_reading'
  | 'current_static'
  | 'reread';

export interface BookPrimaryAction {
  kind: BookPrimaryActionKind;
  /** 完整动作文案（详情主按钮等空间充足的入口） */
  label: string;
  /** 紧凑入口文案（书库行尾、音频页等） */
  shortLabel: string;
  /** 是否为不可点击的静态状态标签 */
  isStatic: boolean;
  /** 是否打开内置 PDF 阅读器 */
  opensReader: boolean;
  /** 是否需要把该书设为当前在读并置顶 */
  setsCurrentReading: boolean;
  /** 开始前是否把进度归零（已读完重读） */
  resetsProgress: boolean;
  /** 已完整读完遍数（兼容老数据） */
  completedCount: number;
  /** 本次开始对应的遍数（第 N+1 遍） */
  nextRunNumber: number;
  /** 当前阅读进度（静态标签与提示用） */
  progressPercent: number;
}

/**
 * 全站唯一“这本书下一步该做什么”解析器：
 * - 有内置 PDF：待读/在读/已放下 -> 开始读/继续读并打开阅读器；已读完 -> 再读一遍（进度归 0）并打开阅读器
 * - 无内置 PDF：待读/已放下 -> 开始读/继续读（设为当前读）；在读未置顶 -> 设为当前读；
 *   在读且已置顶 -> 静态标签“当前读 X%”；已读完 -> 再读一遍（进度归 0）
 */
export function resolveBookPrimaryAction(book: BookItem, hasPdf: boolean): BookPrimaryAction {
  const completedCount = getBookCompletedCount(book);
  const nextRunNumber = Math.max(1, completedCount) + 1;
  const isDone = book.status === 'done';
  const progressPercent = Math.max(0, Math.min(100, Math.round(book.progressPercent)));

  if (hasPdf) {
    if (isDone) {
      return {
        kind: 'reread_open_reader',
        label: `再读一遍（第 ${nextRunNumber} 遍）`,
        shortLabel: '再读一遍',
        isStatic: false,
        opensReader: true,
        setsCurrentReading: true,
        resetsProgress: true,
        completedCount,
        nextRunNumber,
        progressPercent,
      };
    }
    const isDropped = book.status === 'dropped';
    return {
      kind: 'open_reader',
      label: isDropped || book.status === 'reading' ? '继续读' : '开始读',
      shortLabel: isDropped || book.status === 'reading' ? '继续读' : '开始读',
      isStatic: false,
      opensReader: true,
      setsCurrentReading: true,
      resetsProgress: false,
      completedCount,
      nextRunNumber,
      progressPercent,
    };
  }

  if (isDone) {
    return {
      kind: 'reread',
      label: `再读一遍（第 ${nextRunNumber} 遍）`,
      shortLabel: '再读一遍',
      isStatic: false,
      opensReader: false,
      setsCurrentReading: true,
      resetsProgress: true,
      completedCount,
      nextRunNumber,
      progressPercent,
    };
  }

  if (book.status === 'reading') {
    if (book.isPinned) {
      return {
        kind: 'current_static',
        label: `当前读 ${progressPercent}%`,
        shortLabel: `当前读 ${progressPercent}%`,
        isStatic: true,
        opensReader: false,
        setsCurrentReading: false,
        resetsProgress: false,
        completedCount,
        nextRunNumber,
        progressPercent,
      };
    }
    return {
      kind: 'pin_reading',
      label: '设为当前读',
      shortLabel: '设为当前读',
      isStatic: false,
      opensReader: false,
      setsCurrentReading: true,
      resetsProgress: false,
      completedCount,
      nextRunNumber,
      progressPercent,
    };
  }

  const isDropped = book.status === 'dropped';
  return {
    kind: 'start_reading',
    label: isDropped ? '继续读' : '开始读',
    shortLabel: isDropped ? '继续读' : '开始读',
    isStatic: false,
    opensReader: false,
    setsCurrentReading: true,
    resetsProgress: false,
    completedCount,
    nextRunNumber,
    progressPercent,
  };
}

/** 命令面板书结果动作文案：与解析器动作一一对应 */
export function getCommandPaletteBookActionLabel(action: BookPrimaryAction): string {
  if (action.opensReader) {
    return action.kind === 'reread_open_reader' ? '再读一遍并打开' : '打开阅读器';
  }
  if (action.isStatic) return '查看详情';
  if (action.kind === 'pin_reading' || action.kind === 'start_reading') return '设为当前读';
  return '再读一遍';
}

export function toLocalAudioResourceId(trackId: string): string {
  return `local-audio:${trackId}`;
}

export function toLocalAudioDisplayName(track: LibraryAudioTrack): string {
  return track.bookId ? `${track.title} · 配套音频` : track.title;
}

/** AudioView 聚焦目标：从 Today / 命令面板直达对应分段、选中并滚动到卡片 */
export interface ListeningFocusTarget {
  tab: 'local' | 'external';
  id: string;
}

export interface ListeningTarget {
  tab: 'local' | 'external';
  /** 本地为 track.id，外部为 resource.id */
  id: string;
  /** 写入听力日志的 bookOrResourceId（本地为 local-audio:<id>） */
  resourceId: string;
  name: string;
  description: string;
  url?: string;
  reason: string;
  isExactSeriesMatch: boolean;
  track?: LibraryAudioTrack;
  resource?: AudioResource;
}

/**
 * 全站唯一首选听力目标解析器：
 * 当前书有内置配套音频时优先返回本地音频；否则回退到外部频道推荐。
 */
export function resolveListeningTarget(
  book: BookItem | null,
  audioResources: AudioResource[],
  localTracks: LibraryAudioTrack[],
  options?: { estimatedLexile?: number; customTopics?: CustomTopicDef[] }
): ListeningTarget | null {
  if (book) {
    const localTrack = localTracks.find((track) => track.bookId === book.id) ?? null;
    if (localTrack) {
      return {
        tab: 'local',
        id: localTrack.id,
        resourceId: toLocalAudioResourceId(localTrack.id),
        name: toLocalAudioDisplayName(localTrack),
        description: `《${book.title}》内置配套原声，可边听边看，并按实际播放时长入账。`,
        reason: '本书内置配套音频 · 听读同步复现',
        isExactSeriesMatch: true,
        track: localTrack,
      };
    }
  }

  const recommendation = getPairedAudioRecommendation(
    book,
    audioResources,
    options?.estimatedLexile ?? 0,
    options?.customTopics ?? []
  );
  if (!recommendation) return null;
  return {
    tab: 'external',
    id: recommendation.resource.id,
    resourceId: recommendation.resource.id,
    name: recommendation.resource.name,
    description: recommendation.resource.description,
    url: recommendation.resource.url,
    reason: recommendation.reason,
    isExactSeriesMatch: recommendation.isExactSeriesMatch,
    resource: recommendation.resource,
  };
}
