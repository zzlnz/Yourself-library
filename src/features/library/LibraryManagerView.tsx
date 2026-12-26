import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Cloud,
  CloudUpload,
  Download,
  FolderArchive,
  HardDrive,
  Headphones,
  Loader2,
  PackageCheck,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { formatBookLexile, getAllTopics, STAGE_META } from '@/data/rulesAndMilestones';
import { enrichBooksInBatches, fetchAiStatus, formatAiProviderLabel, type AiStatusResponse } from '@/lib/api/aiApi';
import { extractKnownSeriesList } from '@/lib/catalog/aiBookPrompt';
import { resolveBookMediaAvailability } from '@/lib/domain/bookActions';
import { formatWordsCompact } from '@/lib/utils/dateUtils';
import { toLibraryAssetUrl, useLibraryManifest } from '@/lib/library/libraryManifest';
import { LIBRARY_CATALOG } from '@/lib/library/librarySeed';
import {
  clearRepoOfflineCache,
  deleteLocalMedia,
  getLocalMediaRecord,
  listPendingUploadMetas,
  saveLocalMedia,
  useLocalMediaIndex,
} from '@/lib/media/localPdfStore';
import {
  deleteCloudBookMedia,
  fetchCloudMediaStatus,
  fetchCloudMediaUsage,
  saveBookMediaAsset,
  type CloudMediaStatus,
  type CloudMediaUsage,
} from '@/lib/api/mediaApi';
import { fetchLibraryPdfBytes } from '@/lib/media/pdfjs';
import { RECOMMENDED_ONLY_SEED_BOOKS } from '@/lib/domain/storage';
import type {
  BookCloudAudioMeta,
  BookCloudPdfMeta,
  BookItem,
  BookStatus,
  LexiScopeState,
  Stage,
} from '@/types/lexiscope';

export type ManagerTab = 'storage' | 'shelf' | 'catalog' | 'trash';

interface LibraryManagerViewProps {
  state: LexiScopeState;
  isLoggedIn: boolean;
  onBack: () => void;
  onBatchUpdateBooks: (bookIds: string[], patch: Partial<BookItem>) => void;
  onBatchTrashBooks: (bookIds: string[]) => void;
  onRestoreBooks: (bookIds: string[]) => void;
  onRestoreSeries: (seriesName: string) => void;
  onPermanentlyDeleteTrashed: (bookIds: string[]) => void;
  onReinstallRepoBooks: (bookIds: string[]) => void;
  onUpdateBookCloudMedia: (
    bookId: string,
    patch: { cloudPdf?: BookCloudPdfMeta | null; cloudAudio?: BookCloudAudioMeta | null }
  ) => void;
  onNotify: (msg: string) => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function LibraryManagerView({
  state,
  isLoggedIn,
  onBack,
  onBatchUpdateBooks,
  onBatchTrashBooks,
  onRestoreBooks,
  onRestoreSeries,
  onPermanentlyDeleteTrashed,
  onReinstallRepoBooks,
  onUpdateBookCloudMedia,
  onNotify,
}: LibraryManagerViewProps) {
  const [tab, setTab] = useState<ManagerTab>('storage');
  const { manifest } = useLibraryManifest();
  const { items: localMediaItems } = useLocalMediaIndex();

  // 存储状态
  const [cloudStatus, setCloudStatus] = useState<CloudMediaStatus>({
    enabled: false,
    maxFileBytes: 80 * 1024 * 1024,
  });
  const [cloudLoading, setCloudLoading] = useState(true);
  const [cloudUsage, setCloudUsage] = useState<CloudMediaUsage | null>(null);
  const [storageFilter, setStorageFilter] = useState<'all' | 'has_file' | 'missing' | 'pending_upload'>('all');
  const [syncingPending, setSyncingPending] = useState(false);
  const [confirmRemoveMediaId, setConfirmRemoveMediaId] = useState<string | null>(null);

  // 在架批量管理
  const [shelfQuery, setShelfQuery] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [confirmBatchTrash, setConfirmBatchTrash] = useState(false);
  const [batchSeriesInput, setBatchSeriesInput] = useState('');
  const [batchStageInput, setBatchStageInput] = useState<string>('');
  const [expandedRepoSeries, setExpandedRepoSeries] = useState<Set<string>>(() => new Set());
  const [aiStatus, setAiStatus] = useState<AiStatusResponse>({
    enabled: false,
    provider: 'none',
    model: '',
    searchGrounding: false,
    workersAiAvailable: false,
  });
  const [aiBusy, setAiBusy] = useState(false);
  const [aiProgress, setAiProgress] = useState('');
  const aiAbortRef = useRef<AbortController | null>(null);

  // 仓库缓存进度
  const [cachingSeries, setCachingSeries] = useState<string | null>(null);
  const [cacheProgressText, setCacheProgressText] = useState('');
  const cacheAbortRef = useRef<AbortController | null>(null);

  // 回收站确认
  const [confirmClearTrash, setConfirmClearTrash] = useState(false);
  const [confirmDeleteTrashId, setConfirmDeleteTrashId] = useState<string | null>(null);

  const loadCloudStatus = useCallback(async (showFeedback = false) => {
    setCloudLoading(true);
    try {
      const st = await fetchCloudMediaStatus();
      setCloudStatus(st);
      if (st.enabled && isLoggedIn) {
        const usage = await fetchCloudMediaUsage().catch(() => null);
        setCloudUsage(usage);
      } else {
        setCloudUsage(null);
      }
      if (showFeedback) {
        onNotify(
          st.enabled
            ? isLoggedIn
              ? '已刷新云端 R2 存储状态'
              : '云端 R2 已就绪，登录后可同步'
            : '已刷新状态：当前使用本机 IndexedDB 存储'
        );
      }
    } catch {
      if (showFeedback) onNotify('刷新存储状态失败，请稍后重试');
    } finally {
      setCloudLoading(false);
    }
  }, [isLoggedIn, onNotify]);

  useEffect(() => {
    let cancelled = false;
    setCloudLoading(true);
    void fetchCloudMediaStatus()
      .then(async (st) => {
        if (cancelled) return;
        setCloudStatus(st);
        if (st.enabled && isLoggedIn) {
          const usage = await fetchCloudMediaUsage().catch(() => null);
          if (!cancelled) setCloudUsage(usage);
        } else {
          setCloudUsage(null);
        }
      })
      .finally(() => {
        if (!cancelled) setCloudLoading(false);
      });
    void fetchAiStatus().then((st) => {
      if (!cancelled) setAiStatus(st);
    });
    return () => {
      cancelled = true;
      aiAbortRef.current?.abort();
      cacheAbortRef.current?.abort();
    };
  }, [isLoggedIn]);

  useEffect(() => {
    if (selectedIds.size === 0 && confirmBatchTrash) {
      setConfirmBatchTrash(false);
    }
  }, [selectedIds.size, confirmBatchTrash]);

  const refreshUsage = async () => {
    if (!cloudStatus.enabled || !isLoggedIn) return;
    const usage = await fetchCloudMediaUsage().catch(() => null);
    if (usage) setCloudUsage(usage);
  };

  // 本机统计
  const localStats = useMemo(() => {
    let uploadBytes = 0;
    let uploadCount = 0;
    let cacheBytes = 0;
    let cacheCount = 0;
    for (const meta of Object.values(localMediaItems)) {
      if (meta.source === 'user-upload') {
        uploadBytes += meta.bytes;
        uploadCount += 1;
      } else {
        cacheBytes += meta.bytes;
        cacheCount += 1;
      }
    }
    return { uploadBytes, uploadCount, cacheBytes, cacheCount };
  }, [localMediaItems]);

  const pendingUploads = useMemo(() => listPendingUploadMetas(), [localMediaItems]);
  const shelfBookIdSet = useMemo(() => new Set(state.books.map((b) => b.id)), [state.books]);

  // 1. 存储标签筛选列表
  const storageRows = useMemo(() => {
    const pendingBookIds = new Set(pendingUploads.map((m) => m.bookId));
    return state.books.filter((b) => {
      const avail = resolveBookMediaAvailability(b, manifest, localMediaItems);
      if (storageFilter === 'has_file') return avail.localPdf;
      if (storageFilter === 'missing') return !avail.localPdf;
      if (storageFilter === 'pending_upload') return pendingBookIds.has(b.id);
      return true;
    });
  }, [state.books, manifest, localMediaItems, pendingUploads, storageFilter]);

  const handleSyncPendingToCloud = async () => {
    if (!isLoggedIn || !cloudStatus.enabled || pendingUploads.length === 0) return;
    setSyncingPending(true);
    let okCount = 0;
    let failCount = 0;
    for (const meta of pendingUploads) {
      const rec = await getLocalMediaRecord(meta.bookId, meta.kind);
      if (!rec) continue;
      try {
        const saved = await saveBookMediaAsset(meta.bookId, meta.kind, rec.blob, {
          isLoggedIn: true,
          cloudEnabled: true,
          fileName: meta.fileName,
          durationSec: meta.durationSec,
          cacheSmallLocal: true,
        });
        if (saved.storage === 'cloud') {
          if (saved.kind === 'pdf') onUpdateBookCloudMedia(meta.bookId, { cloudPdf: saved.cloudPdf });
          else onUpdateBookCloudMedia(meta.bookId, { cloudAudio: saved.cloudAudio });
          // 上云成功后移除 pending 标记（若 PDF 已缓存小文件则变为 repo-cache）
          if (meta.kind === 'audio' || rec.bytes > 15 * 1024 * 1024) {
            await deleteLocalMedia(meta.bookId, meta.kind);
          }
          okCount += 1;
        }
      } catch {
        failCount += 1;
      }
    }
    await refreshUsage();
    setSyncingPending(false);
    onNotify(
      failCount > 0
        ? `同步完成：成功 ${okCount} 个，失败 ${failCount} 个`
        : `已将 ${okCount} 个本机文件同步至私有 R2 云端`
    );
  };

  const handleUploadSingleMedia = async (bookId: string, kind: 'pdf' | 'audio', file: File) => {
    try {
      const saved = await saveBookMediaAsset(bookId, kind, file, {
        isLoggedIn,
        cloudEnabled: cloudStatus.enabled,
        fileName: file.name,
      });
      if (saved.storage === 'cloud') {
        if (saved.kind === 'pdf') onUpdateBookCloudMedia(bookId, { cloudPdf: saved.cloudPdf });
        else onUpdateBookCloudMedia(bookId, { cloudAudio: saved.cloudAudio });
        await refreshUsage();
        onNotify(`已上传至云端 R2：${file.name}`);
      } else {
        onNotify(`已保存至本机 IndexedDB：${file.name}`);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '文件保存失败');
    }
  };

  const handleRemoveSingleMedia = async (book: BookItem, kind: 'pdf' | 'audio') => {
    try {
      if (kind === 'pdf' && book.cloudPdf && isLoggedIn && cloudStatus.enabled) {
        await deleteCloudBookMedia(book.id, 'pdf');
        onUpdateBookCloudMedia(book.id, { cloudPdf: null });
      }
      if (kind === 'audio' && book.cloudAudio && isLoggedIn && cloudStatus.enabled) {
        await deleteCloudBookMedia(book.id, 'audio');
        onUpdateBookCloudMedia(book.id, { cloudAudio: null });
      }
      await deleteLocalMedia(book.id, kind);
      await refreshUsage();
      onNotify(`已移除《${book.title}》的个人${kind === 'pdf' ? ' PDF' : '音频'}副本`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '移除文件失败');
    }
  };

  // 2. 在架书单筛选与批量 AI
  const shelfFiltered = useMemo(() => {
    const q = shelfQuery.trim().toLowerCase();
    if (!q) return state.books;
    return state.books.filter((b) =>
      `${b.title} ${b.series} ${b.author ?? ''}`.toLowerCase().includes(q)
    );
  }, [state.books, shelfQuery]);

  const handleBatchAiEnrich = async () => {
    const ids = Array.from(selectedIds);
    const targets = state.books.filter((b) => ids.includes(b.id));
    if (targets.length === 0) return;

    const controller = new AbortController();
    aiAbortRef.current = controller;
    setAiBusy(true);
    setAiProgress(`正在核验 0/${targets.length}…`);
    try {
      const resp = await enrichBooksInBatches(
        targets.map((b) => ({
          clientId: b.id,
          titleHint: b.title,
          authorHint: b.author,
          wordCount: b.estimatedWords,
          localLexileHint: b.lexile,
        })),
        {
          existingSeries: extractKnownSeriesList(state.books),
          allowedTopics: getAllTopics(state.customTopics).map((t) => ({ key: t.key, label: t.label })),
        },
        {
          batchSize: 10,
          signal: controller.signal,
          onProgress: (done, total, label) => setAiProgress(`正在核验 ${done}/${total} · ${label}`),
        }
      );
      let updated = 0;
      for (const r of resp.results) {
        onBatchUpdateBooks([r.clientId], {
          title: r.title,
          author: r.author,
          series: r.series,
          stage: r.stage,
          lexile: r.lexile,
          lexilePrefix: r.lexilePrefix,
          lexileLabel: r.lexileLabel,
          lexileSource: r.lexileSource,
          highlightZh: r.highlightZh,
          userEditedMeta: true,
        });
        updated += 1;
      }
      onNotify(
        resp.warnings.length > 0
          ? `AI 核验完成 ${updated} 本（${resp.warnings[0]}）`
          : `已完成 ${updated} 本书的 AI 核验更新`
      );
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        onNotify(err instanceof Error ? err.message : '批量 AI 核验失败');
      }
    } finally {
      aiAbortRef.current = null;
      setAiBusy(false);
      setAiProgress('');
    }
  };

  // 3. 仓库 83 本系列与 61 本纯推荐目录
  const repoSeriesCatalog = useMemo(() => {
    const map = new Map<string, typeof LIBRARY_CATALOG.books>();
    for (const item of LIBRARY_CATALOG.books) {
      const arr = map.get(item.series);
      if (arr) arr.push(item);
      else map.set(item.series, [item]);
    }
    return Array.from(map.entries()).map(([series, books]) => {
      const onShelfCount = books.filter((b) => shelfBookIdSet.has(b.bookId)).length;
      const cachedCount = books.filter((b) => Boolean(localMediaItems[`pdf:${b.bookId}`])).length;
      const totalBytes = books.reduce((sum, b) => sum + (manifest.books[b.bookId]?.bytes ?? 0), 0);
      return { series, books, onShelfCount, cachedCount, totalBytes };
    });
  }, [shelfBookIdSet, localMediaItems, manifest]);

  const recommendedSeriesCatalog = useMemo(() => {
    const map = new Map<string, BookItem[]>();
    for (const book of RECOMMENDED_ONLY_SEED_BOOKS) {
      if (shelfBookIdSet.has(book.id)) continue;
      const arr = map.get(book.series);
      if (arr) arr.push(book);
      else map.set(book.series, [book]);
    }
    return Array.from(map.entries()).map(([series, books]) => ({ series, books }));
  }, [shelfBookIdSet]);

  const handleCacheRepoSeries = async (series: string, books: typeof LIBRARY_CATALOG.books) => {
    const controller = new AbortController();
    cacheAbortRef.current = controller;
    setCachingSeries(series);
    let done = 0;
    let cachedNow = 0;
    try {
      for (const b of books) {
        if (controller.signal.aborted) break;
        done += 1;
        setCacheProgressText(`正在离线缓存 ${done}/${books.length}：${b.title}`);
        if (localMediaItems[`pdf:${b.bookId}`]) continue;
        const asset = manifest.books[b.bookId];
        if (!asset) continue;
        const bytes = await fetchLibraryPdfBytes(toLibraryAssetUrl(asset.pdf), {
          signal: controller.signal,
        });
        await saveLocalMedia(b.bookId, 'pdf', bytes, {
          source: 'repo-cache',
          fileName: `${b.bookId}.pdf`,
          mimeType: 'application/pdf',
        });
        cachedNow += 1;
      }
      if (!controller.signal.aborted) {
        onNotify(`已完成「${series}」离线缓存（新增 ${cachedNow} 本）`);
      }
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        onNotify(err instanceof Error ? err.message : '离线缓存失败');
      }
    } finally {
      cacheAbortRef.current = null;
      setCachingSeries(null);
      setCacheProgressText('');
    }
  };

  const handleClearRepoCache = async () => {
    const removed = await clearRepoOfflineCache();
    onNotify(`已清理 ${removed} 个仓库离线缓存文件（用户个人上传文件完整保留）`);
  };

  // 4. 回收站分组
  const trashGroups = useMemo(() => {
    const map = new Map<string, BookItem[]>();
    for (const book of state.trashedBooks) {
      const series = book.series || '未分类书单';
      const arr = map.get(series);
      if (arr) arr.push(book);
      else map.set(series, [book]);
    }
    return Array.from(map.entries());
  }, [state.trashedBooks]);

  const r2Quota = cloudUsage?.quotaBytes ?? 10 * 1024 * 1024 * 1024;
  const r2Used = cloudUsage?.totalBytes ?? 0;
  const r2Pct = Math.min(100, Math.round((r2Used / Math.max(1, r2Quota)) * 100));

  return (
    <div className="max-w-6xl mx-auto space-y-5 pb-12">
      {/* 顶栏返回 */}
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1.5">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 text-xs font-semibold cursor-pointer hover:opacity-80"
            style={{ color: 'var(--accent-ocean)' }}
          >
            <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
            <span>返回自由书库</span>
          </button>
          <h1 className="page-title">书库管理</h1>
          <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
            低频的文件上传、云端存储、批量整理/移除、仓库重装与回收站统一收纳于此，日常选书页零误触
          </p>
        </div>
      </header>

      {/* 4 个独立标签 */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 p-1.5 rounded-2xl editorial-subtle">
        {(
          [
            { id: 'storage', label: '实际文件与云端', icon: Cloud },
            { id: 'shelf', label: `在架书单 (${state.books.length})`, icon: PackageCheck },
            { id: 'catalog', label: '仓库与推荐目录', icon: FolderArchive },
            { id: 'trash', label: `回收站 (${state.trashedBooks.length})`, icon: Trash2 },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className="py-2.5 px-3 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-[background-color,color,box-shadow] duration-150"
              style={
                active
                  ? { backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)', boxShadow: '0 1px 4px rgba(0,0,0,0.08)' }
                  : { color: 'var(--text-secondary)' }
              }
            >
              <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* 标签 1：实际文件与云端存储 */}
      {tab === 'storage' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            <div className="editorial-card p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold inline-flex items-center gap-1.5">
                  <Cloud className="w-4 h-4" style={{ color: 'var(--accent-ocean)' }} aria-hidden="true" />
                  <span>Cloudflare R2 私有素材库</span>
                </span>
                <div className="flex items-center gap-1.5">
                  {!cloudLoading && (
                    <span
                      className="px-2 py-0.5 rounded-full text-[10px] font-semibold"
                      style={{
                        backgroundColor: isLoggedIn && cloudStatus.enabled ? 'var(--accent-emerald-soft)' : 'var(--bg-subtle)',
                        color: isLoggedIn && cloudStatus.enabled ? 'var(--accent-emerald)' : 'var(--text-tertiary)',
                      }}
                    >
                      {isLoggedIn && cloudStatus.enabled ? '已连接' : !isLoggedIn ? '未登录' : '未启用 R2'}
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={cloudLoading}
                    onClick={() => void loadCloudStatus(true)}
                    aria-label="刷新云端存储状态"
                    className="px-2 py-1 rounded-full text-[11px] font-medium editorial-subtle inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    <RefreshCw
                      className={`w-3 h-3 ${cloudLoading ? 'animate-spin motion-reduce:animate-none' : ''}`}
                      aria-hidden="true"
                    />
                    <span>刷新状态</span>
                  </button>
                </div>
              </div>
              {cloudLoading ? (
                <div className="space-y-2 pt-0.5" aria-busy="true" aria-label="正在检查云端存储状态">
                  <div
                    className="h-2 w-full rounded-full animate-pulse motion-reduce:animate-none"
                    style={{ backgroundColor: 'var(--bg-subtle)' }}
                  />
                  <div className="flex items-center justify-between gap-3">
                    <div
                      className="h-3.5 w-32 rounded-md animate-pulse motion-reduce:animate-none"
                      style={{ backgroundColor: 'var(--bg-subtle)' }}
                    />
                    <div
                      className="h-3.5 w-24 rounded-md animate-pulse motion-reduce:animate-none"
                      style={{ backgroundColor: 'var(--bg-subtle)' }}
                    />
                  </div>
                </div>
              ) : isLoggedIn && cloudStatus.enabled ? (
                <>
                  <div className="h-2 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--bg-subtle)' }}>
                    <div
                      className="h-full w-full rounded-full origin-left transition-transform duration-300"
                      style={{
                        transform: `scaleX(${Math.max(r2Pct, r2Used > 0 ? 2 : 0) / 100})`,
                        backgroundColor: 'var(--accent-ocean)',
                      }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11px] tabular-nums" style={{ color: 'var(--text-tertiary)' }}>
                    <span>已用 {formatBytes(r2Used)} / 10 GB</span>
                    <span>PDF {cloudUsage?.pdfCount ?? 0} · 音频 {cloudUsage?.audioCount ?? 0}</span>
                  </div>
                </>
              ) : (
                <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  {!isLoggedIn
                    ? '当前未登录账号，新上传的 PDF 与音频自动存在本机 IndexedDB。登录后可在此一键同步上云多设备直读。'
                    : '服务端 R2 存储桶尚未启用（可正常运行 wrangler r2 bucket create lexiscope-media 开启免费 10GB 空间）。'}
                </p>
              )}
            </div>

            <div className="editorial-card p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold inline-flex items-center gap-1.5">
                  <HardDrive className="w-4 h-4" style={{ color: 'var(--accent-gold)' }} aria-hidden="true" />
                  <span>本机 IndexedDB 存储</span>
                </span>
                {localStats.cacheCount > 0 && (
                  <button
                    type="button"
                    onClick={() => void handleClearRepoCache()}
                    className="text-[11px] font-medium underline cursor-pointer"
                    style={{ color: 'var(--text-tertiary)' }}
                  >
                    清理离线缓存
                  </button>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="rounded-xl p-2.5 editorial-subtle">
                  <div className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>个人上传（待上云）</div>
                  <div className="font-mono-num font-semibold mt-0.5">
                    {localStats.uploadCount} 个 · {formatBytes(localStats.uploadBytes)}
                  </div>
                </div>
                <div className="rounded-xl p-2.5 editorial-subtle">
                  <div className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>仓库离线缓存</div>
                  <div className="font-mono-num font-semibold mt-0.5">
                    {localStats.cacheCount} 个 · {formatBytes(localStats.cacheBytes)}
                  </div>
                </div>
              </div>
              {pendingUploads.length > 0 && isLoggedIn && cloudStatus.enabled && (
                <button
                  type="button"
                  disabled={syncingPending}
                  onClick={() => void handleSyncPendingToCloud()}
                  className="w-full py-2 rounded-full text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                  style={{ backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }}
                >
                  {syncingPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CloudUpload className="w-3.5 h-3.5" />}
                  <span>一键同步 {pendingUploads.length} 个本机文件上云</span>
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all', label: `全部 (${state.books.length})` },
                { id: 'has_file', label: '已有可直读 PDF' },
                { id: 'missing', label: '缺少 PDF' },
                { id: 'pending_upload', label: `仅存本机待上云 (${pendingUploads.length})` },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setStorageFilter(f.id)}
                className="px-3 py-1.5 rounded-full text-xs font-medium cursor-pointer"
                style={
                  storageFilter === f.id
                    ? { backgroundColor: 'var(--text-primary)', color: 'var(--bg-surface)' }
                    : { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }
                }
              >
                {f.label}
              </button>
            ))}
          </div>

          <div className="space-y-2">
            {storageRows.map((book) => {
              const avail = resolveBookMediaAvailability(book, manifest, localMediaItems);
              const localPdf = localMediaItems[`pdf:${book.id}`];
              const localAudio = localMediaItems[`audio:${book.id}`];
              return (
                <div
                  key={book.id}
                  className="editorial-card px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold truncate">{book.title}</span>
                      <span
                        className="px-1.5 py-0.5 rounded-full text-[10px] font-semibold"
                        style={{
                          backgroundColor: avail.localPdf ? 'var(--accent-emerald-soft)' : 'var(--bg-subtle)',
                          color: avail.localPdf ? 'var(--accent-emerald)' : 'var(--text-tertiary)',
                        }}
                      >
                        {avail.pdfSource === 'builtin'
                          ? '内置 PDF'
                          : avail.pdfSource === 'cloud'
                            ? '云端 R2'
                            : avail.pdfSource === 'local-file'
                              ? '本机已存'
                              : '缺 PDF'}
                      </span>
                      {(book.cloudAudio || localAudio) && (
                        <span className="px-1.5 py-0.5 rounded-full text-[10px]" style={{ backgroundColor: 'var(--accent-ocean-soft)', color: 'var(--accent-ocean)' }}>
                          <Headphones className="w-2.5 h-2.5 inline mr-0.5" />
                          {book.cloudAudio ? '云端音频' : '本机音频'}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                      {book.series} · {formatBookLexile(book)}
                      {book.cloudPdf ? ` · 云端 ${formatBytes(book.cloudPdf.bytes)}` : ''}
                      {localPdf ? ` · 本机 ${formatBytes(localPdf.bytes)}` : ''}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <label className="px-2.5 py-1.5 rounded-full font-medium editorial-subtle cursor-pointer inline-flex items-center gap-1">
                      <Upload className="w-3 h-3" />
                      <span>{avail.pdfSource === 'cloud' || avail.pdfSource === 'local-file' ? '替换 PDF' : '上传 PDF'}</span>
                      <input
                        type="file"
                        accept=".pdf,application/pdf"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) void handleUploadSingleMedia(book.id, 'pdf', file);
                          e.target.value = '';
                        }}
                      />
                    </label>
                    <label className="px-2.5 py-1.5 rounded-full font-medium editorial-subtle cursor-pointer inline-flex items-center gap-1">
                      <Headphones className="w-3 h-3" />
                      <span>{book.cloudAudio || localAudio ? '换音频' : '传音频'}</span>
                      <input
                        type="file"
                        accept=".mp3,.m4a,.ogg,.wav"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) void handleUploadSingleMedia(book.id, 'audio', file);
                          e.target.value = '';
                        }}
                      />
                    </label>
                    {(book.cloudPdf || localPdf?.source === 'user-upload') && (
                      confirmRemoveMediaId === book.id ? (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmRemoveMediaId(null);
                              void handleRemoveSingleMedia(book, 'pdf');
                            }}
                            className="px-2.5 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer"
                            style={{ backgroundColor: 'var(--accent-rose)', color: 'var(--text-on-accent)' }}
                          >
                            确认删 PDF
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmRemoveMediaId(null)}
                            className="px-2 py-1.5 rounded-full text-[11px] editorial-subtle cursor-pointer"
                          >
                            取消
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmRemoveMediaId(book.id)}
                          className="px-2 py-1.5 rounded-full text-[11px] cursor-pointer"
                          style={{ backgroundColor: 'var(--accent-rose-soft)', color: 'var(--accent-rose)' }}
                        >
                          删个人 PDF
                        </button>
                      )
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 标签 2：在架书单与批量整理/移除 */}
      {tab === 'shelf' && (
        <div className="space-y-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[200px]">
              <Search
                className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                style={{ color: 'var(--text-tertiary)' }}
                aria-hidden="true"
              />
              <input
                type="text"
                name="manager-shelf-search"
                aria-label="筛选在架书名、作者或系列"
                autoComplete="off"
                value={shelfQuery}
                onChange={(e) => setShelfQuery(e.target.value)}
                placeholder="筛选在架书名、作者或系列…"
                className="w-full h-10 pl-9 pr-3 rounded-xl text-sm editorial-subtle"
              />
            </div>
            <button
              type="button"
              onClick={() => {
                if (selectedIds.size === shelfFiltered.length && shelfFiltered.length > 0) {
                  setSelectedIds(new Set());
                } else {
                  setSelectedIds(new Set(shelfFiltered.map((b) => b.id)));
                }
              }}
              className="px-3.5 h-10 rounded-xl text-xs font-semibold editorial-subtle cursor-pointer"
            >
              {selectedIds.size === shelfFiltered.length && shelfFiltered.length > 0 ? '取消全选' : '全选当前列表'}
            </button>
          </div>

          {selectedIds.size > 0 && (
            <div className="editorial-card p-3.5 flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold">已选 {selectedIds.size} 本：</span>
              {(['want', 'reading', 'done', 'dropped'] as BookStatus[]).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => {
                    onBatchUpdateBooks(Array.from(selectedIds), {
                      status: st,
                      progressPercent: st === 'done' ? 100 : undefined,
                    });
                    setSelectedIds(new Set());
                  }}
                  className="px-2.5 py-1 rounded-full editorial-subtle cursor-pointer"
                >
                  设为{st === 'want' ? '待读' : st === 'reading' ? '在读' : st === 'done' ? '读完' : '放下'}
                </button>
              ))}
              <input
                type="text"
                name="batch-series-input"
                aria-label="批量修改系列名"
                autoComplete="off"
                value={batchSeriesInput}
                onChange={(e) => setBatchSeriesInput(e.target.value)}
                placeholder="改系列名"
                className="h-7 w-28 px-2 rounded-lg text-xs editorial-subtle"
              />
              {batchSeriesInput.trim() && (
                <button
                  type="button"
                  onClick={() => {
                    onBatchUpdateBooks(Array.from(selectedIds), { series: batchSeriesInput.trim() });
                    setBatchSeriesInput('');
                    setSelectedIds(new Set());
                  }}
                  className="px-2.5 py-1 rounded-full font-semibold cursor-pointer"
                  style={{ backgroundColor: 'var(--accent-ocean-soft)', color: 'var(--accent-ocean)' }}
                >
                  应用系列
                </button>
              )}
              <select
                name="batch-stage-select"
                aria-label="批量修改阶段"
                value={String(batchStageInput)}
                onChange={(e) => {
                  const val = e.target.value;
                  setBatchStageInput(val);
                  if (val !== '') {
                    onBatchUpdateBooks(Array.from(selectedIds), { stage: Number(val) as Stage });
                    setBatchStageInput('');
                    setSelectedIds(new Set());
                  }
                }}
                className="h-7 px-2 rounded-lg text-xs editorial-subtle"
              >
                <option value="">改阶段…</option>
                {([0, 1, 2, 3] as Stage[]).map((s) => (
                  <option key={s} value={String(s)}>
                    {STAGE_META[s].badge}
                  </option>
                ))}
              </select>
              {aiStatus.enabled && (
                <button
                  type="button"
                  disabled={aiBusy}
                  onClick={() => void handleBatchAiEnrich()}
                  className="px-3 py-1 rounded-full font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                  style={{ backgroundColor: 'var(--accent-gold-soft)', color: 'var(--accent-gold)' }}
                  title={formatAiProviderLabel(aiStatus.provider)}
                >
                  {aiBusy ? <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" /> : <Sparkles className="w-3 h-3" aria-hidden="true" />}
                  <span>{aiBusy ? aiProgress : '批量 AI 核验'}</span>
                </button>
              )}
              {confirmBatchTrash ? (
                <div className="inline-flex items-center gap-1.5 ml-auto">
                  <button
                    type="button"
                    onClick={() => {
                      onBatchTrashBooks(Array.from(selectedIds));
                      setSelectedIds(new Set());
                      setConfirmBatchTrash(false);
                    }}
                    className="px-3 py-1 rounded-full font-semibold cursor-pointer"
                    style={{ backgroundColor: 'var(--accent-rose)', color: 'var(--text-on-accent)' }}
                  >
                    确认移出 {selectedIds.size} 本
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmBatchTrash(false)}
                    className="px-2.5 py-1 rounded-full editorial-subtle cursor-pointer"
                  >
                    取消
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmBatchTrash(true)}
                  className="px-3 py-1 rounded-full font-semibold inline-flex items-center gap-1 cursor-pointer ml-auto"
                  style={{ backgroundColor: 'var(--accent-rose-soft)', color: 'var(--accent-rose)' }}
                >
                  <Trash2 className="w-3 h-3" aria-hidden="true" />
                  <span>移出书架</span>
                </button>
              )}
            </div>
          )}

          <div className="space-y-1.5">
            {shelfFiltered.map((book) => {
              const checked = selectedIds.has(book.id);
              return (
                <div
                  key={book.id}
                  className="editorial-card px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs"
                >
                  <label className="flex items-center gap-3 min-w-0 flex-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        setSelectedIds((prev) => {
                          const next = new Set(prev);
                          if (e.target.checked) next.add(book.id);
                          else next.delete(book.id);
                          return next;
                        });
                      }}
                      className="w-4 h-4 rounded shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold truncate">{book.title}</div>
                      <div className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                        {book.series} · {formatBookLexile(book)} · {formatWordsCompact(book.estimatedWords)}
                      </div>
                    </div>
                  </label>
                  <button
                    type="button"
                    onClick={() => onBatchTrashBooks([book.id])}
                    className="px-2.5 py-1 rounded-full text-[11px] font-medium cursor-pointer shrink-0"
                    style={{ backgroundColor: 'var(--accent-rose-soft)', color: 'var(--accent-rose)' }}
                  >
                    移出书架
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 标签 3：仓库与推荐目录（83 本内置重装与离线缓存 + 61 本纯推荐按需加入） */}
      {tab === 'catalog' && (
        <div className="space-y-6">
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold">仓库内置可读 PDF 系列（83 本）</h2>
                <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
                  从前端移除或彻底清理都不会删除底层仓库文件，随时可在此一键重新加载回书架或离线缓存
                </p>
              </div>
              {localStats.cacheCount > 0 && (
                <button
                  type="button"
                  onClick={() => void handleClearRepoCache()}
                  className="px-3 py-1.5 rounded-full text-xs font-medium editorial-subtle cursor-pointer"
                >
                  清理全部离线缓存 ({formatBytes(localStats.cacheBytes)})
                </button>
              )}
            </div>

            {cachingSeries && (
              <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl text-xs" style={{ backgroundColor: 'var(--accent-ocean-soft)', color: 'var(--accent-ocean)' }}>
                <span className="inline-flex items-center gap-1.5">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>{cacheProgressText}</span>
                </span>
                <button
                  type="button"
                  onClick={() => cacheAbortRef.current?.abort()}
                  className="underline cursor-pointer"
                >
                  取消
                </button>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {repoSeriesCatalog.map((group) => {
                const missingIds = group.books
                  .map((b) => b.bookId)
                  .filter((id) => !shelfBookIdSet.has(id));
                return (
                  <div key={group.series} className="editorial-card p-4 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold">{group.series}</h3>
                        <p className="text-[11px] font-mono-num mt-0.5" style={{ color: 'var(--text-tertiary)' }}>
                          在架 {group.onShelfCount}/{group.books.length} · 离线缓存 {group.cachedCount}/{group.books.length} · {formatBytes(group.totalBytes)}
                        </p>
                      </div>
                      {missingIds.length === 0 && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold inline-flex items-center gap-1" style={{ backgroundColor: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald)' }}>
                          <Check className="w-3 h-3" />
                          全部在架
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {missingIds.length > 0 && (
                        <>
                          <button
                            type="button"
                            onClick={() => onReinstallRepoBooks(missingIds)}
                            className="px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer inline-flex items-center gap-1"
                            style={{ backgroundColor: 'var(--accent-gold-bright)', color: 'var(--text-on-gold)' }}
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>一键重装缺失 {missingIds.length} 本</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedRepoSeries((prev) => {
                                const next = new Set(prev);
                                if (next.has(group.series)) next.delete(group.series);
                                else next.add(group.series);
                                return next;
                              })
                            }
                            className="px-2.5 py-1.5 rounded-full text-xs font-medium editorial-subtle cursor-pointer"
                          >
                            {expandedRepoSeries.has(group.series) ? '收起单本' : '按单本重装'}
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        disabled={Boolean(cachingSeries) || group.cachedCount === group.books.length}
                        onClick={() => void handleCacheRepoSeries(group.series, group.books)}
                        className="px-3 py-1.5 rounded-full text-xs font-medium editorial-subtle cursor-pointer inline-flex items-center gap-1 disabled:opacity-50"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>{group.cachedCount === group.books.length ? '已全部离线缓存' : '一键离线缓存 PDF'}</span>
                      </button>
                    </div>
                    {missingIds.length > 0 && expandedRepoSeries.has(group.series) && (
                      <div className="pt-2 border-t space-y-1.5 max-h-48 overflow-y-auto overscroll-contain" style={{ borderColor: 'var(--border-hairline)' }}>
                        {group.books
                          .filter((b) => !shelfBookIdSet.has(b.bookId))
                          .map((b) => (
                            <div key={b.bookId} className="rounded-xl px-2.5 py-1.5 editorial-subtle flex items-center justify-between gap-2 text-xs">
                              <span className="truncate">{b.title}</span>
                              <button
                                type="button"
                                onClick={() => onReinstallRepoBooks([b.bookId])}
                                className="shrink-0 text-[11px] font-semibold cursor-pointer"
                                style={{ color: 'var(--accent-ocean)' }}
                              >
                                重装
                              </button>
                            </div>
                          ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          <section className="space-y-3">
            <div>
              <h2 className="text-base font-semibold">经典纯推荐书单目录（无内置 PDF）</h2>
              <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
                新用户默认收起于此保持书架清爽；需要读哪套书单时随时一键加入书架并上传你自己的 PDF
              </p>
            </div>
            {recommendedSeriesCatalog.length === 0 ? (
              <div className="editorial-card p-6 text-center text-xs" style={{ color: 'var(--text-tertiary)' }}>
                全部 61 本推荐书单已加入在架书库
              </div>
            ) : (
              <div className="space-y-2.5">
                {recommendedSeriesCatalog.map((group) => (
                  <div key={group.series} className="editorial-card p-4 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold">{group.series}</h3>
                        <p className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                          未在架 {group.books.length} 本
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => onReinstallRepoBooks(group.books.map((b) => b.id))}
                        className="px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
                        style={{ backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }}
                      >
                        整系列加入书架
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                      {group.books.slice(0, 6).map((book) => (
                        <div key={book.id} className="rounded-xl px-3 py-2 editorial-subtle flex items-center justify-between gap-2 text-xs">
                          <div className="min-w-0 flex-1 truncate">
                            <span className="font-medium">{book.title}</span>
                            <span className="ml-1.5 text-[10px] font-mono-num" style={{ color: 'var(--text-tertiary)' }}>
                              {formatBookLexile(book)}
                            </span>
                          </div>
                          <div className="shrink-0 flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => onReinstallRepoBooks([book.id])}
                              className="text-[11px] font-semibold cursor-pointer"
                              style={{ color: 'var(--accent-ocean)' }}
                            >
                              加入
                            </button>
                            <label
                              className="text-[11px] font-medium cursor-pointer underline"
                              style={{ color: 'var(--text-secondary)' }}
                            >
                              加入并传 PDF
                              <input
                                type="file"
                                accept=".pdf,application/pdf"
                                className="hidden"
                                onChange={(e) => {
                                  const file = e.target.files?.[0];
                                  if (file) {
                                    onReinstallRepoBooks([book.id]);
                                    void handleUploadSingleMedia(book.id, 'pdf', file);
                                  }
                                  e.target.value = '';
                                }}
                              />
                            </label>
                          </div>
                        </div>
                      ))}
                      {group.books.length > 6 && (
                        <div className="rounded-xl px-3 py-2 text-[11px] flex items-center" style={{ color: 'var(--text-tertiary)' }}>
                          …还有 {group.books.length - 6} 本，点右上角「整系列加入书架」全部加载
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* 标签 4：回收站 */}
      {tab === 'trash' && (
        <div className="space-y-4">
          <div className="rounded-2xl px-4 py-3 text-xs leading-relaxed editorial-subtle" style={{ color: 'var(--text-secondary)' }}>
            彻底清理后，个人上传的自定义书目将被永久移除；但 <strong>83 本仓库内置 PDF 书</strong>仍可随时去上方「仓库与推荐目录」一键重新加载回书架（且多端云同步不会吞掉重装书）。
          </div>

          {state.trashedBooks.length === 0 ? (
            <div className="editorial-card p-12 text-center space-y-2">
              <Trash2 className="w-8 h-8 mx-auto opacity-30" aria-hidden="true" />
              <p className="text-sm font-medium" style={{ color: 'var(--text-secondary)' }}>
                回收站是空的
              </p>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => onRestoreBooks(state.trashedBooks.map((b) => b.id))}
                  className="px-4 py-2 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  style={{ backgroundColor: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald)' }}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>全部找回 ({state.trashedBooks.length} 本)</span>
                </button>
                {confirmClearTrash ? (
                  <div className="flex items-center gap-2 text-xs">
                    <span style={{ color: 'var(--accent-rose)' }}>确认彻底清空全部？</span>
                    <button
                      type="button"
                      onClick={() => {
                        onPermanentlyDeleteTrashed(state.trashedBooks.map((b) => b.id));
                        setConfirmClearTrash(false);
                      }}
                      className="px-3 py-1 rounded-full font-semibold cursor-pointer"
                      style={{ backgroundColor: 'var(--accent-rose)', color: 'var(--text-on-accent)' }}
                    >
                      确认清空
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClearTrash(false)}
                      className="px-2.5 py-1 rounded-full editorial-subtle cursor-pointer"
                    >
                      取消
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClearTrash(true)}
                    className="px-3.5 py-1.5 rounded-full text-xs font-medium cursor-pointer"
                    style={{ backgroundColor: 'var(--accent-rose-soft)', color: 'var(--accent-rose)' }}
                  >
                    清空回收站
                  </button>
                )}
              </div>

              <div className="space-y-3">
                {trashGroups.map(([series, books]) => (
                  <div key={series} className="editorial-card p-4 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold">
                        {series} <span className="text-xs font-normal" style={{ color: 'var(--text-tertiary)' }}>({books.length} 本)</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => onRestoreSeries(series)}
                        className="px-3 py-1 rounded-full text-xs font-semibold cursor-pointer"
                        style={{ backgroundColor: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald)' }}
                      >
                        恢复整系列
                      </button>
                    </div>
                    <div className="space-y-1.5">
                      {books.map((book) => (
                        <div key={book.id} className="rounded-xl px-3 py-2 editorial-subtle flex items-center justify-between gap-2 text-xs">
                          <div className="min-w-0 flex-1">
                            <span className="font-medium truncate">{book.title}</span>
                            <span className="ml-2 text-[11px] font-mono-num" style={{ color: 'var(--text-tertiary)' }}>
                              {formatBookLexile(book)}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => onRestoreBooks([book.id])}
                              className="px-2.5 py-1 rounded-full font-medium cursor-pointer"
                              style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--accent-emerald)' }}
                            >
                              找回
                            </button>
                            {confirmDeleteTrashId === book.id ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => {
                                    onPermanentlyDeleteTrashed([book.id]);
                                    setConfirmDeleteTrashId(null);
                                  }}
                                  className="px-2.5 py-1 rounded-full font-semibold cursor-pointer"
                                  style={{ backgroundColor: 'var(--accent-rose)', color: 'var(--text-on-accent)' }}
                                >
                                  确认删
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteTrashId(null)}
                                  className="px-2 py-1 rounded-full cursor-pointer"
                                >
                                  取消
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteTrashId(book.id)}
                                className="px-2 py-1 rounded-full cursor-pointer"
                                style={{ color: 'var(--text-tertiary)' }}
                              >
                                彻底删
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
