import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { AlertTriangle, Loader2, X } from 'lucide-react';
import { useLocalAudioActions } from '@/features/audio/LocalAudioProvider';
import { FeedbackViewport, useFeedbackHost } from '@/shared/feedback/FeedbackProvider';
import { resolveBookAudioTrack } from '@/lib/domain/bookActions';
import {
  getBookPdfAsset,
  toLibraryAssetUrl,
  useLibraryManifest,
  type LibraryAudioTrack,
} from '@/lib/library/libraryManifest';
import { getLocalPdfBytes, useLocalMediaIndex } from '@/lib/media/localPdfStore';
import { fetchCloudPdfBytes } from '@/lib/api/mediaApi';
import {
  fetchLibraryPdfBytes,
  getPdfFromMemoryCache,
  openPdfDocumentFromBytes,
  putPdfInMemoryCache,
} from '@/lib/media/pdfjs';
import { computePageProgress, secondsToSessionMinutes } from '@/lib/media/readerSession';
import type { BookItem, ReadingFeeling } from '@/types/lexiscope';
import { FeelingChoiceGrid } from '@/shared/components/FeelingFeedbackBar';
import { PdfReaderShell } from './PdfReaderShell';

interface BookReaderProps {
  book: BookItem;
  onClose: () => void;
  onUpdateProgress: (bookId: string, progress: number) => void;
  onLogReading: (book: BookItem, minutes: number) => string;
  onLogListening: (resourceId: string | undefined, title: string, minutes: number) => string;
  onSubmitFeeling: (book: BookItem, feeling: ReadingFeeling, logIds?: string[]) => void;
  onSubmitListeningFeeling: (
    resourceId: string | undefined,
    sourceName: string,
    feeling: ReadingFeeling,
    logIds?: string[]
  ) => void;
  onMarkDone: (bookId: string, note?: string) => (() => void) | undefined;
  onNotify: (msg: string) => void;
}

interface SettleState {
  readMin: number;
  listenMin: number;
  pagesTurned: number;
  reachedEnd: boolean;
  feeling?: ReadingFeeling;
}

function SettleStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl py-2.5 px-1" style={{ backgroundColor: 'var(--bg-subtle)' }}>
      <div className="font-editorial text-lg font-semibold tabular-nums leading-none">{value}</div>
      <div className="mt-1 text-[10.5px]" style={{ color: 'var(--text-tertiary)' }}>
        {label}
      </div>
    </div>
  );
}

/**
 * 内置 PDF 阅读器接入壳（原生 <dialog> 顶层层）：
 * - 负责加载原版 PDF、书库清单与配套音频
 * - 新阅读器 UI 完全由 PdfReaderShell 渲染（Apple Books 风格浅色沉浸阅读）
 * - 保留系统集成：单调进度写回、活跃阅读计时（onReadingTick）、读后结算/体感/归档
 */
export function BookReader({
  book,
  onClose,
  onUpdateProgress,
  onLogReading,
  onLogListening,
  onSubmitFeeling,
  onSubmitListeningFeeling,
  onMarkDone,
  onNotify,
}: BookReaderProps) {
  const { status: manifestStatus, manifest } = useLibraryManifest();
  const { ready: localMediaReady, items: localMediaItems } = useLocalMediaIndex();
  const bookId = book.id;
  const pdfAsset = getBookPdfAsset(manifest, bookId);
  const audioTrack = resolveBookAudioTrack(book, manifest, localMediaItems);
  const pdfPath = pdfAsset?.pdf ?? null;
  const pdfUrl = pdfPath ? toLibraryAssetUrl(pdfPath) : null;
  const hasCloudPdf = Boolean(book.cloudPdf);
  const localPdfMeta = localMediaItems[`pdf:${bookId}`];
  const hasLocalPdf = Boolean(localPdfMeta);

  const dialogRef = useRef<HTMLDialogElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const feedbackHostId = useId();
  useFeedbackHost(feedbackHostId);
  const { pause: pauseLocalAudio, resetSession: resetLocalAudioSession } = useLocalAudioActions();

  // 最新 props 穿线（计时/结算回调中读取，避免闭包陈旧）
  const bookRef = useRef(book);
  const audioTrackRef = useRef<LibraryAudioTrack | null>(audioTrack);
  const progressRef = useRef(book.progressPercent);
  const pageIndexRef = useRef(0);
  const totalPagesRef = useRef(0);
  const docTokenRef = useRef(0);
  bookRef.current = book;
  audioTrackRef.current = audioTrack;

  const [reloadToken, setReloadToken] = useState(0);
  const [loadState, setLoadState] = useState<'waiting' | 'loading' | 'ready' | 'error'>(
    manifestStatus === 'loading' ? 'waiting' : 'loading'
  );
  const [loadProgress, setLoadProgress] = useState<number | null>(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [totalPages, setTotalPages] = useState(0);
  const [settle, setSettle] = useState<SettleState | null>(null);
  const [pauseAudioSignal, setPauseAudioSignal] = useState(0);

  // 会话计时 refs（活跃秒数由 PdfReaderShell 的 onReadingTick 提供）
  const readSecRef = useRef(0);
  const listenSecRef = useRef(0);
  const pagesTurnedRef = useRef(0);
  const hasPageReportRef = useRef(false);
  const visibleEndRef = useRef(0);
  const audioPlayingRef = useRef(false);
  const settleOpenRef = useRef(false);
  const closingRef = useRef(false);
  const hasUnsavedMarkRef = useRef(false);
  const [hasUnsavedSession, setHasUnsavedSession] = useState(false);
  settleOpenRef.current = Boolean(settle);

  // 进度只增不减（重读场景组件会重新挂载，ref 从新值起步）
  useEffect(() => {
    progressRef.current = Math.max(progressRef.current, book.progressPercent);
  }, [book.progressPercent]);

  // 打开原生 dialog，锁背景滚动，卸载时完整清理
  useEffect(() => {
    const dialog = dialogRef.current;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    // 进入阅读器时暂停有声清单里可能仍在播放的本地音频，并重置全局会话计数（阅读器内由退出结算计时）
    pauseLocalAudio();
    resetLocalAudioSession();
    if (dialog && !dialog.open) {
      try {
        dialog.showModal();
      } catch {
        dialog.setAttribute('open', '');
      }
    }
    return () => {
      document.body.style.overflow = prevOverflow;
      resetLocalAudioSession();
      if (dialog?.open) {
        try {
          dialog.close();
        } catch {
          // ignore
        }
      }
    };
  }, [pauseLocalAudio, resetLocalAudioSession]);

  // 三层 PDF 加载状态机：1) 内存 LRU → 2) 本机 IndexedDB → 3a) 云端 R2 / 3b) 仓库内置
  useEffect(() => {
    const canWaitForSources = !localMediaReady && !hasCloudPdf && !pdfPath && manifestStatus === 'loading';
    if (canWaitForSources || (!hasLocalPdf && !hasCloudPdf && manifestStatus === 'loading')) {
      setLoadState('waiting');
      return;
    }

    const controller = new AbortController();
    let disposed = false;
    let loadedDoc: PDFDocumentProxy | null = null;
    const token = docTokenRef.current + 1;
    docTokenRef.current = token;

    setLoadState('loading');
    setLoadProgress(null);
    setErrorMessage('');
    setPdfDoc(null);
    setTotalPages(0);

    (async () => {
      try {
        let bytes: Uint8Array | null = null;
        const bookCacheKey = `book:${bookId}`;

        // 1. 内存 LRU 缓存（含 .slice() 独立副本）
        bytes = getPdfFromMemoryCache(bookCacheKey);
        if (!bytes && pdfUrl) {
          bytes = getPdfFromMemoryCache(pdfUrl);
        }
        if (bytes) {
          if (!disposed) setLoadProgress(100);
        }

        // 2. 本机 IndexedDB（user-upload / repo-cache 离线秒开）
        if (!bytes) {
          const localBytes = await getLocalPdfBytes(bookId);
          if (disposed) return;
          if (localBytes && localBytes.byteLength > 0) {
            putPdfInMemoryCache(bookCacheKey, localBytes);
            bytes = localBytes.slice();
            setLoadProgress(100);
          }
        }

        // 3a. 云端 R2 私有 PDF
        if (!bytes && hasCloudPdf) {
          bytes = await fetchCloudPdfBytes(bookId, {
            signal: controller.signal,
            onProgress: (percent) => {
              if (!disposed) setLoadProgress(percent);
            },
          });
          if (disposed) return;
          putPdfInMemoryCache(bookCacheKey, bytes);
        }

        // 3b. 仓库内置 PDF
        if (!bytes && pdfPath) {
          const url = toLibraryAssetUrl(pdfPath);
          bytes = await fetchLibraryPdfBytes(url, {
            signal: controller.signal,
            onProgress: (percent) => {
              if (!disposed) setLoadProgress(percent);
            },
          });
          if (disposed) return;
        }

        if (!bytes) {
          if (!localMediaReady || manifestStatus === 'loading') {
            if (!disposed) setLoadState('waiting');
            return;
          }
          throw new Error('未找到这本书的 PDF 文件，请前往「书库管理 → 实际文件与云端存储」上传或重新加载。');
        }

        const doc = await openPdfDocumentFromBytes(bytes);
        if (disposed) {
          void doc.loadingTask.destroy().catch(() => {});
          return;
        }
        loadedDoc = doc;
        const pages = doc.numPages || 1;
        totalPagesRef.current = pages;
        hasPageReportRef.current = false;
        setTotalPages(pages);
        setPdfDoc(doc);
        setLoadProgress(100);
        setLoadState('ready');
      } catch (err) {
        if (disposed) return;
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setLoadState('error');
        setErrorMessage(err instanceof Error ? err.message : 'PDF 加载失败，请重试。');
      }
    })();

    return () => {
      disposed = true;
      controller.abort();
      if (docTokenRef.current === token) docTokenRef.current += 1;
      if (loadedDoc) void loadedDoc.loadingTask.destroy().catch(() => {});
    };
  }, [manifestStatus, localMediaReady, hasLocalPdf, hasCloudPdf, pdfPath, pdfUrl, bookId, reloadToken]);

  const finishAndClose = () => {
    if (closingRef.current) return;
    closingRef.current = true;
    onClose();
  };

  // 会话保护：有 ≥1 分钟未保存时长且未打开结算时，刷新/关闭标签前触发浏览器确认
  useEffect(() => {
    if (!hasUnsavedSession) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (closingRef.current || settleOpenRef.current) return;
      if (readSecRef.current + listenSecRef.current < 60) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [hasUnsavedSession]);

  // 当前页 / 可见范围末页变化：累计翻页数 + 按可见末页单调写回进度（首次上报仅同步初始位置，不写进度）
  const handlePageChange = useCallback(
    (nextIndex: number, visibleEndIndex?: number) => {
      const total = totalPagesRef.current;
      const rawEnd =
        typeof visibleEndIndex === 'number' && Number.isFinite(visibleEndIndex) ? Math.floor(visibleEndIndex) : nextIndex;
      const endIndex =
        total > 0 ? Math.max(nextIndex, Math.min(total - 1, rawEnd)) : Math.max(nextIndex, rawEnd);
      if (!hasPageReportRef.current) {
        hasPageReportRef.current = true;
        pageIndexRef.current = nextIndex;
        visibleEndRef.current = endIndex;
        return;
      }
      const prevIndex = pageIndexRef.current;
      if (nextIndex !== prevIndex && total > 0) pagesTurnedRef.current += 1;
      pageIndexRef.current = nextIndex;
      visibleEndRef.current = endIndex;
      if (total <= 0) return;
      const pct = computePageProgress(endIndex, total);
      const nextProgress = Math.max(progressRef.current, pct);
      if (bookRef.current.status !== 'done' && nextProgress !== progressRef.current) {
        progressRef.current = nextProgress;
        onUpdateProgress(bookRef.current.id, nextProgress);
      }
    },
    [onUpdateProgress]
  );

  // 活跃阅读秒数：音频播放时计入听力，否则计入阅读（互斥不重叠）
  const handleReadingTick = useCallback((activeSeconds: number) => {
    if (settleOpenRef.current) return;
    if (audioPlayingRef.current) listenSecRef.current += activeSeconds;
    else readSecRef.current += activeSeconds;
    if (!hasUnsavedMarkRef.current && readSecRef.current + listenSecRef.current >= 60) {
      hasUnsavedMarkRef.current = true;
      setHasUnsavedSession(true);
    }
  }, []);

  const handleAudioPlayingChange = useCallback((playing: boolean) => {
    audioPlayingRef.current = playing;
  }, []);

  const openSettle = () => {
    if (closingRef.current || settleOpenRef.current) return;
    const currentBook = bookRef.current;
    if (loadState !== 'ready' || currentBook.status === 'done') {
      finishAndClose();
      return;
    }
    const readMin = secondsToSessionMinutes(readSecRef.current);
    const listenMin = secondsToSessionMinutes(listenSecRef.current);
    const visibleEnd = Math.max(pageIndexRef.current, visibleEndRef.current);
    const reachedEnd =
      progressRef.current >= 100 || computePageProgress(visibleEnd, totalPagesRef.current) >= 100;
    if (readMin === 0 && listenMin === 0 && !reachedEnd) {
      finishAndClose();
      return;
    }
    // 打开结算面板时暂停音频与计时（避免继续累积）
    setPauseAudioSignal((v) => v + 1);
    setSettle({
      readMin,
      listenMin,
      pagesTurned: pagesTurnedRef.current,
      reachedEnd,
      feeling: undefined,
    });
  };

  const continueReading = () => setSettle(null);

  const saveSettle = (archive: boolean) => {
    if (!settle) return;
    const currentBook = bookRef.current;
    if (currentBook.status === 'done') {
      finishAndClose();
      return;
    }
    const audioId = audioTrackRef.current?.id ?? currentBook.id;
    const listenResourceId = `local-audio:${audioId}`;
    const listenTitle = `${currentBook.title} · 配套音频`;

    let readLogId: string | undefined;
    let listenLogId: string | undefined;
    if (settle.readMin > 0) readLogId = onLogReading(currentBook, settle.readMin);
    if (settle.listenMin > 0) listenLogId = onLogListening(listenResourceId, listenTitle, settle.listenMin);

    if (settle.feeling) {
      // 同时存在阅读与听力日志时，所选体感同时作用于两条日志
      if (readLogId) onSubmitFeeling(currentBook, settle.feeling, [readLogId]);
      if (listenLogId) onSubmitListeningFeeling(listenResourceId, listenTitle, settle.feeling, [listenLogId]);
    }

    if (archive) {
      onMarkDone(currentBook.id);
    } else if (settle.readMin > 0 || settle.listenMin > 0) {
      const parts: string[] = [];
      if (settle.readMin > 0) parts.push(`阅读 ${settle.readMin} 分钟`);
      if (settle.listenMin > 0) parts.push(`听读 ${settle.listenMin} 分钟`);
      onNotify(`已记录本次${parts.join(' + ')}`);
    }
    finishAndClose();
  };

  const canTrack = book.status !== 'done';

  return (
    <dialog
      ref={dialogRef}
      className="pdf-reader-dialog"
      aria-label={`阅读《${book.title}》`}
      onCancel={(e) => {
        e.preventDefault();
        if (settleOpenRef.current) continueReading();
        else openSettle();
      }}
    >
      <div
        ref={rootRef}
        className="pdf-reader-root relative h-full w-full overflow-hidden"
        style={{ backgroundColor: 'var(--reader-stage-bg)', color: 'var(--reader-text-primary)' }}
      >
        {loadState === 'ready' && pdfDoc && (
          <PdfReaderShell
            doc={pdfDoc}
            book={book}
            audioTrack={audioTrack}
            onExitRequest={openSettle}
            onPageChange={handlePageChange}
            onReadingTick={handleReadingTick}
            onAudioPlayingChange={handleAudioPlayingChange}
            pauseAudioSignal={pauseAudioSignal}
          />
        )}

        {/* 加载中 */}
        {(loadState === 'waiting' || loadState === 'loading') && (
          <div
            className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 px-6 text-center"
            style={{ backgroundColor: 'var(--reader-stage-bg)' }}
          >
            <Loader2
              className="h-7 w-7 animate-spin motion-reduce:animate-none"
              style={{ color: 'var(--reader-accent)' }}
              aria-hidden="true"
            />
            <div className="font-editorial text-lg font-semibold" style={{ color: 'var(--reader-text-primary)' }}>
              {loadState === 'waiting' ? '正在准备内置书库…' : `正在打开《${book.title}》`}
            </div>
            <p className="max-w-sm text-xs leading-relaxed tabular-nums" style={{ color: 'var(--reader-text-secondary)' }}>
              {loadState === 'waiting'
                ? '正在读取本地书库清单'
                : loadProgress !== null
                  ? `正在加载原版 PDF ${loadProgress}%…`
                  : '请稍候，正在读取原版 PDF'}
            </p>
            {loadState === 'loading' && loadProgress !== null && (
              <div
                role="progressbar"
                aria-label="PDF 加载进度"
                aria-valuenow={Math.round(Math.max(0, Math.min(100, loadProgress)))}
                aria-valuemin={0}
                aria-valuemax={100}
                className="h-1 w-48 overflow-hidden rounded-full"
                style={{ backgroundColor: 'rgba(0,0,0,0.08)' }}
              >
                <div
                  className="h-full w-full origin-left rounded-full transition-transform duration-150 ease-out motion-reduce:transition-none"
                  style={{
                    transform: `scaleX(${Math.max(0, Math.min(1, loadProgress / 100))})`,
                    backgroundColor: 'var(--reader-accent)',
                  }}
                />
              </div>
            )}
            <button
              type="button"
              onClick={finishAndClose}
              className="mt-1 min-h-[40px] cursor-pointer rounded-full px-4 text-xs font-medium underline underline-offset-2 focus-visible:outline-2! focus-visible:outline-offset-2! focus-visible:outline-[var(--reader-accent)]!"
              style={{ color: 'var(--reader-text-secondary)' }}
            >
              取消并返回
            </button>
          </div>
        )}

        {/* 加载失败 */}
        {loadState === 'error' && (
          <div
            className="absolute inset-0 z-30 flex items-center justify-center p-5"
            style={{ backgroundColor: 'var(--reader-stage-bg)' }}
          >
            <div className="pdf-chrome w-full max-w-sm space-y-3.5 rounded-3xl p-5 text-center sm:p-6">
              <AlertTriangle className="mx-auto h-8 w-8" style={{ color: '#D97706' }} aria-hidden="true" />
              <div className="font-editorial text-xl font-semibold" style={{ color: 'var(--reader-text-primary)' }}>
                暂时打不开这本书
              </div>
              <p className="text-xs leading-relaxed sm:text-[13px]" style={{ color: 'var(--reader-text-secondary)' }}>
                {errorMessage}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setReloadToken((v) => v + 1)}
                  className="min-h-[40px] cursor-pointer rounded-full px-4 text-xs font-semibold text-white transition-opacity hover:opacity-90 motion-reduce:transition-none focus-visible:outline-2! focus-visible:outline-offset-2! focus-visible:outline-[var(--reader-accent)]! sm:text-sm"
                  style={{ backgroundColor: 'color-mix(in srgb, var(--reader-accent) 82%, #000)' }}
                >
                  重试
                </button>
                {pdfUrl && (
                  <a
                    href={pdfUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex min-h-[40px] items-center rounded-full px-4 text-xs font-semibold transition-colors hover:opacity-90 motion-reduce:transition-none focus-visible:outline-2! focus-visible:outline-offset-2! focus-visible:outline-[var(--reader-accent)]! sm:text-sm"
                    style={{ backgroundColor: 'var(--reader-fill)', color: 'var(--reader-text-primary)' }}
                  >
                    在新标签打开原文件
                  </a>
                )}
                <button
                  type="button"
                  onClick={finishAndClose}
                  className="min-h-[40px] cursor-pointer rounded-full px-4 text-xs font-medium transition-colors hover:bg-black/[0.04] motion-reduce:transition-none focus-visible:outline-2! focus-visible:outline-offset-2! focus-visible:outline-[var(--reader-accent)]! sm:text-sm"
                  style={{ color: 'var(--reader-text-secondary)' }}
                >
                  关闭
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 读后结算面板 */}
        {settle && (
          <div className="absolute inset-0 z-[60] flex items-end justify-center bg-black/55 p-3 sm:items-center sm:p-6">
            <div
              role="dialog"
              aria-modal="true"
              aria-label="本次阅读结算"
              className="max-h-[88dvh] w-full max-w-md space-y-4 overflow-y-auto overscroll-contain rounded-3xl p-5 shadow-2xl sm:p-6"
              style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="editorial-eyebrow">SESSION SUMMARY</div>
                  <h2 className="mt-0.5 font-editorial text-xl font-semibold tracking-tight sm:text-2xl">
                    {settle.reachedEnd ? '读到最后啦，记一笔' : '本次阅读结算'}
                  </h2>
                  <p className="mt-1 truncate text-xs tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                    《{book.title}》· 第 {Math.min(totalPages, Math.max(pageIndexRef.current, visibleEndRef.current) + 1)} / {totalPages} 页
                  </p>
                </div>
                <button
                  type="button"
                  onClick={continueReading}
                  aria-label="继续阅读"
                  className="relative inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors motion-reduce:transition-none before:content-[''] before:absolute before:-inset-1.5 focus-visible:outline-2! focus-visible:outline-offset-2! focus-visible:outline-[var(--accent-ocean)]!"
                  style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>

              <div className="grid grid-cols-3 gap-2 text-center">
                <SettleStat label="本次阅读" value={settle.readMin > 0 ? `${settle.readMin}m` : '—'} />
                <SettleStat label="配套音频" value={settle.listenMin > 0 ? `${settle.listenMin}m` : '—'} />
                <SettleStat label="翻页" value={`${settle.pagesTurned}`} />
              </div>
              <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-tertiary)' }}>
                只计入页面可见时的活跃阅读与音频播放时长；3 分钟无操作、切到后台或音频暂停期间不计入。
              </p>

              {settle.reachedEnd && (
                <div
                  className="rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed"
                  style={{ backgroundColor: 'var(--accent-emerald-soft)', color: 'var(--text-secondary)' }}
                >
                  已翻到最后一页，可以顺手标为读完归档；已读遍数与历史词量会保留，误触可在提示里一键撤销。
                </div>
              )}

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                    3 秒心流体感（可选）
                  </span>
                  <span className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                    点选后自动加权本次有效时长
                  </span>
                </div>
                <FeelingChoiceGrid
                  selectedFeeling={settle.feeling}
                  onSelectFeeling={(feeling) =>
                    setSettle((prev) =>
                      prev ? { ...prev, feeling: prev.feeling === feeling ? undefined : feeling } : prev
                    )
                  }
                  variant={settle.readMin > 0 ? 'reading' : 'listening'}
                />
              </div>

              <div className="space-y-2 pt-1">
                <button
                  type="button"
                  onClick={() => saveSettle(settle.reachedEnd)}
                  className="min-h-[44px] w-full cursor-pointer rounded-full px-4 text-sm font-bold transition-transform active:scale-[0.98] motion-reduce:transition-none focus-visible:outline-2! focus-visible:outline-offset-2! focus-visible:outline-[var(--accent-ocean)]!"
                  style={{ backgroundColor: 'var(--accent-gold-bright)', color: 'var(--text-on-gold)' }}
                >
                  {settle.reachedEnd
                    ? settle.readMin > 0 || settle.listenMin > 0
                      ? '保存记录并标为读完'
                      : '标为读完并退出'
                    : '保存记录并退出'}
                </button>
                {settle.reachedEnd && (
                  <button
                    type="button"
                    onClick={() => saveSettle(false)}
                    className="min-h-[40px] w-full cursor-pointer rounded-full border px-4 text-xs font-semibold transition-colors motion-reduce:transition-none focus-visible:outline-2! focus-visible:outline-offset-2! focus-visible:outline-[var(--accent-ocean)]! sm:text-sm"
                    style={{
                      borderColor: 'var(--border-strong)',
                      color: 'var(--text-primary)',
                      backgroundColor: 'var(--bg-surface)',
                    }}
                  >
                    {settle.readMin > 0 || settle.listenMin > 0 ? '仅保存记录，暂不归档' : '暂不归档，退出'}
                  </button>
                )}
                <div className="flex items-center justify-between gap-2 px-1 pt-1">
                  {!(settle.reachedEnd && settle.readMin === 0 && settle.listenMin === 0) && (
                    <button
                      type="button"
                      onClick={finishAndClose}
                      className="relative min-h-[36px] cursor-pointer rounded-lg px-1 text-xs underline underline-offset-2 before:content-[''] before:absolute before:-inset-1 focus-visible:outline-2! focus-visible:outline-offset-2! focus-visible:outline-[var(--accent-ocean)]!"
                      style={{ color: 'var(--text-tertiary)' }}
                    >
                      不保存直接退出
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={continueReading}
                    className="relative ml-auto min-h-[36px] cursor-pointer rounded-lg px-1 text-xs font-semibold underline underline-offset-2 before:content-[''] before:absolute before:-inset-1 focus-visible:outline-2! focus-visible:outline-offset-2! focus-visible:outline-[var(--accent-ocean)]!"
                    style={{ color: 'var(--accent-ocean)' }}
                  >
                    继续阅读
                  </button>
                </div>
              </div>

              {!canTrack && (
                <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-tertiary)' }}>
                  当前为已读完状态，本次浏览不会写入进度或日志。
                </p>
              )}
            </div>
          </div>
        )}

        <FeedbackViewport hostId={feedbackHostId} />
      </div>
    </dialog>
  );
}
