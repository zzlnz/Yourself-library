import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  BookMarked,
  BookOpenCheck,
  BookX,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Download,
  Edit3,
  ExternalLink,
  FolderCheck,
  Headphones,
  Loader2,
  Minus,
  Pause,
  Pin,
  Play,
  RotateCcw,
  RotateCw,
  Sparkles,
  Undo2,
  Upload,
} from 'lucide-react';
import { useLocalAudioActions, useLocalAudioMeta } from '@/features/audio/LocalAudioProvider';
import { formatBookLexile, getAllTopics, getTopicMeta, LEXILE_PREFIX_META, STAGE_META } from '@/data/rulesAndMilestones';
import { enrichBooksInBatches, formatAiProviderLabel } from '@/lib/api/aiApi';
import {
  resolveBookAudioTrack,
  resolveBookMediaAvailability,
  resolveBookPrimaryAction,
} from '@/lib/domain/bookActions';
import { copyTextToClipboard } from '@/lib/utils/clipboard';
import { assessBookReadability } from '@/lib/domain/ieltsEngine';
import { getBookPdfAsset, useLibraryManifest } from '@/lib/library/libraryManifest';
import { useLocalMediaIndex } from '@/lib/media/localPdfStore';
import { fetchCloudMediaStatus, saveBookMediaAsset } from '@/lib/api/mediaApi';
import { getBookCompletedCount, getEffectiveBookWords } from '@/lib/domain/metrics';
import { openLexileHubWithBookTitle } from '@/lib/catalog/openLibrary';
import { getBookReadingResumeSummary } from '@/lib/media/pdfReaderState';
import { formatDurationClock } from '@/lib/media/readerSession';
import type {
  BookCloudAudioMeta,
  BookCloudPdfMeta,
  BookItem,
  BookMatchLevel,
  CustomTopicDef,
  LanguageAbilitySnapshot,
} from '@/types/lexiscope';
import { BookCover } from '@/shared/components/BookCover';
import { LexileBadge } from '@/shared/components/LexileBadge';

interface BookDetailContentProps {
  book: BookItem;
  customTopics?: CustomTopicDef[];
  ability?: LanguageAbilitySnapshot;
  /** 移动端弹窗标题已显示书名，隐藏正文重复书名行 */
  hideTitle?: boolean;
  isLoggedIn?: boolean;
  knownSeries?: string[];
  onStartReading: (bookId: string) => void;
  onOpenReader: (bookId: string) => void;
  onDecrementCompleted: (bookId: string) => void;
  onRevertDone: (bookId: string, targetStatus: 'reading' | 'want') => void;
  onReturnToWant: (bookId: string) => void;
  onCancelReread: (bookId: string) => void;
  onMarkDone: (bookId: string, note?: string) => void;
  onDropBook: (bookId: string) => void;
  onToggleAcquired: (bookId: string) => void;
  onUpdateNote: (bookId: string, note: string) => void;
  onUpdateBookCloudMedia?: (
    bookId: string,
    patch: { cloudPdf?: BookCloudPdfMeta | null; cloudAudio?: BookCloudAudioMeta | null }
  ) => void;
  onApplyAiMeta?: (bookId: string, patch: Partial<BookItem>) => void;
  onNotify?: (msg: string) => void;
  onOpenFullEdit: (book: BookItem) => void;
  onAfterAction?: () => void;
}

const MATCH_BOX_STYLE: Record<BookMatchLevel, { bg: string; color: string }> = {
  fluent: { bg: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald)' },
  i_plus_1: { bg: 'var(--accent-gold-soft)', color: 'var(--accent-gold)' },
  easy: { bg: 'var(--bg-subtle)', color: 'var(--text-secondary)' },
  stretch: { bg: 'var(--accent-amber-soft)', color: 'var(--accent-amber)' },
  too_hard: { bg: 'var(--accent-rose-soft)', color: 'var(--accent-rose)' },
  unrated: { bg: 'var(--bg-subtle)', color: 'var(--text-secondary)' },
};

type NoteSaveStatus = 'idle' | 'typing' | 'saving' | 'saved' | 'error';

function formatNoteTime(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/**
 * 书籍详情核心面板：
 * 桌面端直接嵌入右侧常驻预览栏（免弹窗），移动端装入 NativeDialog 弹窗。
 */
export function BookDetailContent({
  book,
  customTopics = [],
  ability,
  hideTitle = false,
  isLoggedIn = false,
  knownSeries = [],
  onStartReading,
  onOpenReader,
  onDecrementCompleted,
  onRevertDone,
  onReturnToWant,
  onCancelReread,
  onMarkDone,
  onDropBook,
  onToggleAcquired,
  onUpdateNote,
  onUpdateBookCloudMedia,
  onApplyAiMeta,
  onNotify,
  onOpenFullEdit,
  onAfterAction,
}: BookDetailContentProps) {
  const readability = ability ? assessBookReadability(book.lexile, ability) : null;
  const completedCount = getBookCompletedCount(book);
  const isRereading = book.status === 'reading' && completedCount >= 1;
  const noteTextareaId = useId();
  const [noteDraft, setNoteDraft] = useState(book.personalNote ?? '');
  const [noteStatus, setNoteStatus] = useState<NoteSaveStatus>('idle');
  const [noteSavedAt, setNoteSavedAt] = useState('');
  const [copiedKey, setCopiedKey] = useState<'book' | 'book_pdf' | 'series' | 'lexile' | null>(null);
  const [mediaBusy, setMediaBusy] = useState<'pdf' | 'audio' | 'ai' | null>(null);
  const { manifest } = useLibraryManifest();
  const { items: localMediaItems } = useLocalMediaIndex();
  const { currentTrack, isPlaying } = useLocalAudioMeta();
  const { toggle: toggleAudio } = useLocalAudioActions();
  const pdfAsset = getBookPdfAsset(manifest, book.id);
  const availability = resolveBookMediaAvailability(book, manifest, localMediaItems);
  const audioTrack = resolveBookAudioTrack(book, manifest, localMediaItems);
  const hasPdf = availability.localPdf;
  const primaryAction = resolveBookPrimaryAction(book, hasPdf);
  const resume = getBookReadingResumeSummary(book.id, book.progressPercent);
  const pdfBytes = pdfAsset?.bytes ?? book.cloudPdf?.bytes ?? localMediaItems[`pdf:${book.id}`]?.bytes ?? 0;
  const isThisAudioPlaying = Boolean(audioTrack && currentTrack?.id === audioTrack.id && isPlaying);
  const defaultFindOpen = !hasPdf && (book.status === 'want' || book.status === 'dropped');
  const [findBookOpen, setFindBookOpen] = useState(defaultFindOpen);

  const handleUploadAsset = async (kind: 'pdf' | 'audio', file: File) => {
    setMediaBusy(kind);
    try {
      const cloudStatus = await fetchCloudMediaStatus();
      const saved = await saveBookMediaAsset(book.id, kind, file, {
        isLoggedIn,
        cloudEnabled: cloudStatus.enabled,
        fileName: file.name,
      });
      if (saved.storage === 'cloud') {
        if (saved.kind === 'pdf') onUpdateBookCloudMedia?.(book.id, { cloudPdf: saved.cloudPdf });
        else onUpdateBookCloudMedia?.(book.id, { cloudAudio: saved.cloudAudio });
        onNotify?.(`已上传至私有 R2 云端：${file.name}`);
      } else {
        onNotify?.(`已保存在本机 IndexedDB：${file.name}`);
      }
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : '保存文件失败');
    } finally {
      setMediaBusy(null);
    }
  };

  const handleAiVerifyBook = async () => {
    setMediaBusy('ai');
    try {
      const resp = await enrichBooksInBatches(
        [
          {
            clientId: book.id,
            titleHint: book.title,
            authorHint: book.author,
            wordCount: book.estimatedWords,
            localLexileHint: book.lexile,
          },
        ],
        {
          existingSeries: knownSeries,
          allowedTopics: getAllTopics(customTopics).map((t) => ({ key: t.key, label: t.label })),
        },
        { batchSize: 1 }
      );
      const hit = resp.results[0];
      if (!hit) {
        onNotify?.(resp.warnings[0] || '内置 AI 暂不可用，可点下方「编辑完整字段」使用 Google Pro 网页版核验');
        return;
      }
      onApplyAiMeta?.(book.id, {
        title: hit.title,
        author: hit.author,
        series: hit.series,
        stage: hit.stage,
        lexile: hit.lexile,
        lexilePrefix: hit.lexilePrefix,
        lexileLabel: hit.lexileLabel,
        lexileSource: hit.lexileSource,
        highlightZh: hit.highlightZh,
        userEditedMeta: true,
      });
      onNotify?.(`已通过 ${formatAiProviderLabel(resp.provider)} 完成本书核验补全`);
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'AI 核验失败');
    } finally {
      setMediaBusy(null);
    }
  };

  const noteDraftRef = useRef(noteDraft);
  const notePersistedRef = useRef(book.personalNote ?? '');
  const noteBookIdRef = useRef(book.id);
  const noteTimerRef = useRef<number | null>(null);
  const onUpdateNoteRef = useRef(onUpdateNote);
  onUpdateNoteRef.current = onUpdateNote;

  useEffect(() => {
    setCopiedKey(null);
  }, [book.id]);

  useEffect(() => {
    setFindBookOpen(!hasPdf && (book.status === 'want' || book.status === 'dropped'));
  }, [book.id, hasPdf, book.status]);

  const commitNote = useCallback((raw: string, options?: { silent?: boolean }) => {
    if (noteTimerRef.current !== null) {
      window.clearTimeout(noteTimerRef.current);
      noteTimerRef.current = null;
    }
    const cleaned = raw.trim();
    if (cleaned === notePersistedRef.current) {
      if (!options?.silent) {
        if (cleaned) {
          setNoteSavedAt(formatNoteTime(new Date()));
          setNoteStatus('saved');
        } else {
          setNoteStatus('idle');
        }
      }
      return;
    }
    if (!options?.silent) setNoteStatus('saving');
    try {
      onUpdateNoteRef.current(noteBookIdRef.current, cleaned);
      notePersistedRef.current = cleaned;
      if (!options?.silent) {
        setNoteSavedAt(formatNoteTime(new Date()));
        setNoteStatus('saved');
      }
    } catch {
      if (!options?.silent) setNoteStatus('error');
    }
  }, []);

  // 切换书籍 / 卸载前刷新未落盘草稿，并重置当前书的笔记状态
  useEffect(() => {
    noteBookIdRef.current = book.id;
    const persisted = book.personalNote ?? '';
    notePersistedRef.current = persisted;
    noteDraftRef.current = persisted;
    setNoteDraft(persisted);
    setNoteStatus('idle');
    setNoteSavedAt('');
    if (noteTimerRef.current !== null) {
      window.clearTimeout(noteTimerRef.current);
      noteTimerRef.current = null;
    }
    return () => {
      if (noteTimerRef.current !== null) {
        window.clearTimeout(noteTimerRef.current);
        noteTimerRef.current = null;
      }
      const raw = noteDraftRef.current;
      if (raw.trim() !== notePersistedRef.current) {
        try {
          onUpdateNoteRef.current(noteBookIdRef.current, raw.trim());
        } catch {
          // 关闭时保存失败不阻塞退出
        }
      }
    };
  }, [book.id]);

  // 外部同步（如云同步/恢复备份）更新笔记时刷新草稿
  useEffect(() => {
    if (noteBookIdRef.current !== book.id) return;
    const persisted = book.personalNote ?? '';
    if (persisted === notePersistedRef.current) return;
    notePersistedRef.current = persisted;
    if (noteStatus === 'idle' || noteStatus === 'saved' || noteStatus === 'error') {
      noteDraftRef.current = persisted;
      setNoteDraft(persisted);
    }
  }, [book.personalNote, book.id, noteStatus]);

  const handleNoteChange = (value: string) => {
    noteDraftRef.current = value;
    setNoteDraft(value);
    setNoteStatus('typing');
    if (noteTimerRef.current !== null) {
      window.clearTimeout(noteTimerRef.current);
    }
    noteTimerRef.current = window.setTimeout(() => {
      noteTimerRef.current = null;
      commitNote(noteDraftRef.current);
    }, 600);
  };

  const handleNoteBlur = () => {
    if (noteTimerRef.current !== null) {
      window.clearTimeout(noteTimerRef.current);
      noteTimerRef.current = null;
    }
    if (noteDraftRef.current.trim() !== notePersistedRef.current) {
      commitNote(noteDraftRef.current);
    } else if (noteStatus === 'typing') {
      if (notePersistedRef.current) {
        setNoteSavedAt(formatNoteTime(new Date()));
        setNoteStatus('saved');
      } else {
        setNoteStatus('idle');
      }
    }
  };

  const copyText = async (key: 'book' | 'book_pdf' | 'series', text: string) => {
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1800);
    } else if (typeof window !== 'undefined') {
      window.prompt('当前浏览器限制自动复制，请长按全选复制：', text);
    }
  };

  const getPdfSearchQuery = () => {
    const baseTitle = (book.exactSearchTitle ?? book.title).trim();
    return /\bpdf$/i.test(baseTitle) ? baseTitle : `${baseTitle} PDF`;
  };

  const stageLabel = STAGE_META[book.stage].badge.replace(/^STAGE\s+/i, 'Stage ');
  const readingProgressScale = Math.max(3, Math.min(100, book.progressPercent)) / 100;
  const fileInfoParts: string[] = [];
  if (resume.currentPage) fileInfoParts.push(`第 ${resume.currentPage} 页`);
  if (resume.bookmarkCount > 0) fileInfoParts.push(`${resume.bookmarkCount} 书签`);
  if (pdfBytes > 0) {
    fileInfoParts.push(
      `PDF ${(pdfBytes / (1024 * 1024)).toFixed(pdfBytes >= 10 * 1024 * 1024 ? 0 : 1)} MB`
    );
  }
  const fileInfoSummary = fileInfoParts.join(' · ');

  return (
    <div className="space-y-4">
      {/* Section 1：书封、标题、紧凑元信息与 3 格无衬线数据条 */}
      <section className="space-y-3.5">
        <div className="flex items-start gap-3.5">
          <BookCover book={book} customTopics={customTopics} size="md" className="w-[82px] sm:w-[90px] shrink-0" />
          <div className="min-w-0 flex-1 space-y-1.5 pt-0.5">
            <div className="flex items-center gap-2 min-w-0 text-xs">
              <span
                className="shrink-0 px-2 py-0.5 rounded-md text-[11px] font-semibold"
                style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
              >
                {stageLabel}
              </span>
              <span className="min-w-0 truncate font-medium" style={{ color: 'var(--accent-ocean)' }}>
                {book.series}
              </span>
            </div>
            {!hideTitle && (
              <h2 className="font-editorial text-xl sm:text-[21px] font-semibold tracking-tight leading-snug">
                {book.title}
              </h2>
            )}
            {book.author && (
              <div className="text-xs truncate" style={{ color: 'var(--text-tertiary)' }}>
                作者：{book.author}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {book.topics.map((t, idx) => {
                const meta = getTopicMeta(t, customTopics);
                return (
                  <span
                    key={t}
                    className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${idx === 0 ? 'border' : ''}`}
                    style={{
                      backgroundColor: meta.softBg,
                      color: meta.color,
                      borderColor: idx === 0 ? meta.color : 'transparent',
                    }}
                    title={idx === 0 ? '主标签' : `副标签 ${idx}`}
                  >
                    {meta.label}
                  </span>
                );
              })}
              {availability.localPdf ? (
                <span
                  className="px-2 py-0.5 rounded-full text-[11px] font-semibold inline-flex items-center gap-1"
                  style={{ backgroundColor: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald)' }}
                >
                  <BookOpenCheck className="w-3 h-3" aria-hidden="true" />
                  {availability.pdfSource === 'cloud'
                    ? '云端 R2 直读'
                    : availability.pdfSource === 'local-file'
                      ? '本机已存直读'
                      : '内置可读'}
                </span>
              ) : availability.owned ? (
                <span
                  className="px-2 py-0.5 rounded-full text-[11px] font-semibold inline-flex items-center gap-1"
                  style={{ backgroundColor: 'var(--accent-ocean-soft)', color: 'var(--accent-ocean)' }}
                >
                  <FolderCheck className="w-3 h-3" aria-hidden="true" />
                  我已有文件
                </span>
              ) : book.recommendedFormat ? (
                <span
                  className="px-2 py-0.5 rounded-full text-[11px] tabular-nums"
                  style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}
                >
                  {book.recommendedFormat}
                </span>
              ) : null}
            </div>
          </div>
        </div>

        {book.highlightZh && (
          <p className="text-[13px] sm:text-[13.5px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            {book.highlightZh}
          </p>
        )}

        {/* 3 格均分核心指标条（系统无衬线 + tabular-nums） */}
        <div
          className="grid grid-cols-3 divide-x rounded-xl border py-2.5 text-center"
          style={{
            backgroundColor: 'color-mix(in oklab, var(--bg-subtle) 65%, transparent)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          <div className="px-1.5">
            <div className="text-[14px] sm:text-[15px] font-semibold tabular-nums leading-none">
              <LexileBadge book={book} />
            </div>
            <div className="mt-1 text-[11px] font-medium" style={{ color: 'var(--text-tertiary)' }}>
              蓝思值
            </div>
          </div>
          <div className="px-1.5" style={{ borderColor: 'var(--border-hairline)' }}>
            <div className="text-[14px] sm:text-[15px] font-semibold tabular-nums leading-none">
              {book.estimatedWords.toLocaleString('en-US')}
            </div>
            <div className="mt-1 text-[11px] font-medium" style={{ color: 'var(--text-tertiary)' }}>
              预估词数
            </div>
          </div>
          <div className="px-1.5" style={{ borderColor: 'var(--border-hairline)' }}>
            <div className="text-[14px] sm:text-[15px] font-semibold tabular-nums leading-none truncate">
              {book.status === 'reading'
                ? `在读 ${book.progressPercent}%`
                : book.status === 'done'
                  ? completedCount > 1
                    ? `已读 ${completedCount} 遍`
                    : '已读完'
                  : book.status === 'dropped'
                    ? '已放下'
                    : '待读'}
            </div>
            <div className="mt-1 text-[11px] font-medium" style={{ color: 'var(--text-tertiary)' }}>
              阅读状态
            </div>
          </div>
        </div>

        {/* 克制的可读性预期与蓝思说明（无堆叠色块） */}
        {(readability || book.lexilePrefix || (book.lexile !== null && book.lexileSource === 'estimated')) && (
          <div className="space-y-1.5 text-xs leading-relaxed">
            {readability && (
              <div className="flex items-start gap-2">
                <span
                  className="shrink-0 mt-0.5 px-1.5 py-0.5 rounded-md text-[11px] font-semibold leading-none"
                  style={{
                    backgroundColor: MATCH_BOX_STYLE[readability.level].bg,
                    color: MATCH_BOX_STYLE[readability.level].color,
                  }}
                >
                  {readability.badge}
                </span>
                <p className="min-w-0 flex-1" style={{ color: 'var(--text-secondary)' }}>
                  <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                    {readability.shortDesc}
                  </span>
                  <span> — {readability.detailDesc}</span>
                </p>
              </div>
            )}
            {book.lexilePrefix && (
              <p className="text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                <span className="font-semibold tabular-nums" style={{ color: 'var(--accent-ocean)' }}>
                  {LEXILE_PREFIX_META[book.lexilePrefix].code}：
                </span>
                {LEXILE_PREFIX_META[book.lexilePrefix].shortExplain}
              </p>
            )}
            {book.lexile !== null && book.lexileSource === 'estimated' && (
              <p className="text-[11.5px]" style={{ color: 'var(--text-tertiary)' }}>
                <span className="font-semibold tabular-nums" style={{ color: 'var(--accent-amber)' }}>
                  本地估算 {formatBookLexile(book)}：
                </span>
                由文本可读性测算，可在下方「查官方蓝思」核验后修订。
              </p>
            )}
          </div>
        )}

        {/* 阅读进度条（GPU scaleX）/ 完读或放下简述 */}
        {book.status === 'reading' && (
          <div className="space-y-1.5">
            <div className="h-1.5 w-full rounded-full overflow-hidden" style={{ backgroundColor: 'var(--bg-subtle)' }}>
              <div
                className="h-full w-full rounded-full origin-left transition-transform duration-300"
                style={{
                  transform: `scaleX(${readingProgressScale})`,
                  backgroundColor: 'var(--accent-gold-bright)',
                }}
              />
            </div>
            <div className="flex items-center justify-between gap-2 text-xs tabular-nums" style={{ color: 'var(--text-tertiary)' }}>
              <span>
                {isRereading ? `第 ${completedCount + 1} 遍 · ` : ''}
                {book.progressPercent}% · 已计 {getEffectiveBookWords(book).toLocaleString('en-US')} 词
              </span>
              {resume.currentPage && (
                <span style={{ color: 'var(--accent-ocean)' }}>第 {resume.currentPage} 页</span>
              )}
            </div>
          </div>
        )}
        {book.status === 'done' && (
          <div className="text-xs font-medium tabular-nums" style={{ color: 'var(--accent-emerald)' }}>
            {completedCount > 1 ? `已读 ${completedCount} 遍` : '已读完'}
            {book.finishedAt ? ` · ${book.finishedAt}` : ''}
            {fileInfoSummary ? ` · ${fileInfoSummary}` : ''}
          </div>
        )}
        {book.status === 'dropped' && (
          <div className="text-xs tabular-nums" style={{ color: 'var(--text-tertiary)' }}>
            已无罪放下{book.progressPercent > 0 ? ` · 已记入 ${book.progressPercent}% 词量` : ''}
          </div>
        )}
        {book.status !== 'done' && fileInfoSummary && (
          <div className="text-[11.5px] tabular-nums" style={{ color: 'var(--text-tertiary)' }}>
            {fileInfoSummary}
          </div>
        )}
      </section>

      {/* Section 2：音频试听条 + 单一高饱和主行动按钮 + 克制次级操作 */}
      <section className="pt-4 border-t space-y-3" style={{ borderColor: 'var(--border-hairline)' }}>
        {audioTrack && (
          <button
            type="button"
            onClick={() => toggleAudio(audioTrack)}
            className="w-full min-h-[40px] px-3.5 rounded-xl text-xs sm:text-[13px] font-semibold flex items-center justify-between gap-2 cursor-pointer transition-[background-color,color,transform] duration-150 active:scale-[0.99]"
            style={
              isThisAudioPlaying
                ? { backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }
                : {
                    backgroundColor: 'var(--accent-ocean-soft)',
                    color: 'var(--accent-ocean)',
                  }
            }
            title={isThisAudioPlaying ? '点击暂停配套音频' : '点击直接试听配套音频'}
          >
            <span className="inline-flex items-center gap-2">
              {isThisAudioPlaying ? (
                <Pause className="w-4 h-4 shrink-0" aria-hidden="true" />
              ) : (
                <Play className="w-4 h-4 shrink-0" aria-hidden="true" />
              )}
              <Headphones className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{isThisAudioPlaying ? '暂停配套音频' : '试听配套音频'}</span>
            </span>
            {audioTrack.durationSec ? (
              <span className="tabular-nums text-xs opacity-85">
                {formatDurationClock(audioTrack.durationSec)}
              </span>
            ) : null}
          </button>
        )}

        <div className="space-y-2">
          {book.status === 'done' ? (
            <>
              <button
                type="button"
                onClick={() => {
                  if (primaryAction.opensReader) onOpenReader(book.id);
                  else onStartReading(book.id);
                  onAfterAction?.();
                }}
                title={
                  primaryAction.opensReader
                    ? '进度归零并打开阅读器，保留历史完读遍数与词量'
                    : `开启第 ${primaryAction.nextRunNumber} 遍，保留历史词量与完读遍数`
                }
                className="w-full min-h-[42px] px-4 rounded-full text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-transform active:scale-[0.98]"
                style={{ backgroundColor: 'var(--accent-gold-bright)', color: 'var(--text-on-gold)' }}
              >
                <RotateCw className="w-4 h-4" aria-hidden="true" />
                <span>{primaryAction.label}</span>
              </button>

              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <button
                  type="button"
                  onClick={() => {
                    const willResetToUnread = completedCount <= 1;
                    onDecrementCompleted(book.id);
                    if (willResetToUnread) {
                      onAfterAction?.();
                    }
                  }}
                  title={
                    completedCount >= 2
                      ? `减少 1 次读完记录（从 ${completedCount} 遍退回 ${completedCount - 1} 遍）`
                      : '取消已读完记录，重置为未读（进度归 0%）'
                  }
                  className="btn-ghost-action"
                >
                  <Minus className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>
                    {completedCount >= 2
                      ? `次数 -1（退回 ${completedCount - 1} 遍）`
                      : '取消读完（重置未读）'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onRevertDone(book.id, 'reading');
                    onAfterAction?.();
                  }}
                  title="手滑点成读完但其实还在读？放回正在读并还原先前进度"
                  className="btn-ghost-action"
                >
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>放回在读</span>
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                {primaryAction.isStatic ? (
                  <span
                    className="flex-1 min-h-[42px] px-4 rounded-full text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-1.5"
                    style={{ backgroundColor: 'var(--accent-gold-soft)', color: 'var(--accent-gold)' }}
                    title="首页当前主读"
                  >
                    <Pin className="w-4 h-4" aria-hidden="true" />
                    <span>当前主读</span>
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      if (primaryAction.opensReader) onOpenReader(book.id);
                      else onStartReading(book.id);
                      onAfterAction?.();
                    }}
                    className="flex-1 min-h-[42px] px-4 rounded-full text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-transform active:scale-[0.98]"
                    style={{ backgroundColor: 'var(--accent-gold-bright)', color: 'var(--text-on-gold)' }}
                  >
                    {primaryAction.opensReader ? (
                      <BookOpenCheck className="w-4 h-4" aria-hidden="true" />
                    ) : primaryAction.kind === 'pin_reading' ? (
                      <Pin className="w-4 h-4" aria-hidden="true" />
                    ) : (
                      <BookMarked className="w-4 h-4" aria-hidden="true" />
                    )}
                    <span>{primaryAction.label}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    onMarkDone(book.id, noteDraft.trim() || undefined);
                    onAfterAction?.();
                  }}
                  className="min-h-[42px] px-4 rounded-full text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-[background-color,transform] duration-150 active:scale-[0.98]"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-hairline)',
                  }}
                >
                  <CheckCircle2 className="w-4 h-4" style={{ color: 'var(--accent-emerald)' }} aria-hidden="true" />
                  <span>标为读完</span>
                </button>
              </div>

              {book.status === 'reading' && (
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  {isRereading ? (
                    <button
                      type="button"
                      onClick={() => {
                        onCancelReread(book.id);
                        onAfterAction?.();
                      }}
                      title="结束本次重读并恢复为已读完状态，完整保留之前已读完记录"
                      className="btn-ghost-action"
                    >
                      <Undo2 className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>退出重读（保留 {completedCount} 遍）</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        onReturnToWant(book.id);
                        onAfterAction?.();
                      }}
                      title="误点了开始读或想重头再来？清空当前进度并放回未读"
                      className="btn-ghost-action"
                    >
                      <Undo2 className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>重置进度</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      onDropBook(book.id);
                      onAfterAction?.();
                    }}
                    title="不合胃口或太难就果断先放下，毫无压力"
                    className="btn-ghost-action"
                  >
                    <BookX className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>先放下</span>
                  </button>
                </div>
              )}

              {book.status === 'dropped' && (
                <div className="flex items-center">
                  <button
                    type="button"
                    onClick={() => {
                      onReturnToWant(book.id);
                      onAfterAction?.();
                    }}
                    className="btn-ghost-action"
                  >
                    <Undo2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>放回待读</span>
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </section>

      {/* Section 3：折叠「找书与入库」+ 笔记 + 轻工具栏 */}
      <section className="pt-4 border-t space-y-3.5" style={{ borderColor: 'var(--border-hairline)' }}>
        <div
          className="rounded-xl border overflow-hidden"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'color-mix(in oklab, var(--bg-subtle) 55%, transparent)' }}
        >
          <button
            type="button"
            onClick={() => setFindBookOpen((v) => !v)}
            aria-expanded={findBookOpen}
            className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left cursor-pointer focus-visible:outline-offset-[-2px]"
          >
            <span className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
              找书与入库（拒选双语版）
            </span>
            <span
              className="shrink-0 inline-flex items-center gap-1 text-[11px] font-medium"
              style={{ color: 'var(--text-tertiary)' }}
            >
              <span>{findBookOpen ? '收起' : hasPdf ? '展开备用' : '展开找书'}</span>
              <ChevronDown
                className={`w-3.5 h-3.5 transition-transform ${findBookOpen ? 'rotate-180' : ''}`}
                aria-hidden="true"
              />
            </span>
          </button>

          {findBookOpen && (
            <div
              className="px-3.5 pb-3.5 pt-2.5 border-t space-y-2.5"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              {hasPdf ? (
                <p className="text-[11.5px] leading-relaxed" style={{ color: 'var(--text-tertiary)' }}>
                  已具备应用内原版 PDF{audioTrack ? '与配套音频' : ''}，以下外部找书按钮保留备用。
                </p>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11.5px] leading-relaxed" style={{ color: 'var(--text-tertiary)' }}>
                    没有内置 PDF？可复制书名外部检索，或标记已有文件。
                  </span>
                  <button
                    type="button"
                    onClick={() => onToggleAcquired(book.id)}
                    aria-pressed={availability.owned}
                    title="仅用于无内置 PDF 的外部/纸质文件，不计入内置可读"
                    className="px-3 py-1 rounded-full text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors"
                    style={
                      availability.owned
                        ? { backgroundColor: 'var(--accent-ocean-soft)', color: 'var(--accent-ocean)' }
                        : { backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }
                    }
                  >
                    <FolderCheck className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>我已有这份文件（不含内置）</span>
                  </button>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => copyText('book', book.exactSearchTitle ?? book.title)}
                  className="px-3 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-transform active:scale-95"
                  style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                >
                  {copiedKey === 'book' ? (
                    <>
                      <Check className="w-3.5 h-3.5" style={{ color: 'var(--accent-emerald)' }} aria-hidden="true" />
                      <span>已复制书名</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>复制精确书名</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => copyText('book_pdf', getPdfSearchQuery())}
                  title={`复制「${getPdfSearchQuery()}」方便搜书`}
                  className="px-3 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-transform active:scale-95"
                  style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                >
                  {copiedKey === 'book_pdf' ? (
                    <>
                      <Check className="w-3.5 h-3.5" style={{ color: 'var(--accent-emerald)' }} aria-hidden="true" />
                      <span>已复制 PDF 词</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>复制精确书名 PDF</span>
                    </>
                  )}
                </button>

                {book.seriesSearchKeyword && (
                  <button
                    type="button"
                    onClick={() => copyText('series', book.seriesSearchKeyword!)}
                    className="px-3 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-transform active:scale-95"
                    style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}
                  >
                    {copiedKey === 'series' ? (
                      <>
                        <Check className="w-3.5 h-3.5" style={{ color: 'var(--accent-emerald)' }} aria-hidden="true" />
                        <span>已复制合集词</span>
                      </>
                    ) : (
                      <>
                        <Download className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>搜系列合集</span>
                      </>
                    )}
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    openLexileHubWithBookTitle(book.exactSearchTitle ?? book.title);
                    setCopiedKey('lexile');
                    window.setTimeout(() => setCopiedKey(null), 2200);
                  }}
                  title="自动复制书名并前往 Lexile Hub，打开后直接粘贴搜索"
                  className="px-3 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-transform active:scale-95"
                  style={{ backgroundColor: 'var(--accent-ocean-soft)', color: 'var(--accent-ocean)' }}
                >
                  {copiedKey === 'lexile' ? (
                    <>
                      <Check className="w-3.5 h-3.5" style={{ color: 'var(--accent-emerald)' }} aria-hidden="true" />
                      <span>已复制书名并跳转</span>
                    </>
                  ) : (
                    <>
                      <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>查官方蓝思</span>
                    </>
                  )}
                </button>
              </div>

              {book.formatNote && (
                <p className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                  阅读建议：{book.formatNote}
                </p>
              )}
            </div>
          )}
        </div>

        {/* 科普冷知识笔记：显式 label + 可见焦点环 + 自动保存 */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor={noteTextareaId} className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
              我的科普冷知识 / 读后一句感受
            </label>
            {noteStatus === 'error' ? (
              <span className="inline-flex items-center gap-1.5 text-xs" style={{ color: 'var(--accent-rose)' }}>
                <span>保存失败</span>
                <button
                  type="button"
                  onClick={() => commitNote(noteDraftRef.current)}
                  className="underline cursor-pointer"
                >
                  重试
                </button>
              </span>
            ) : noteStatus !== 'idle' ? (
              <span
                className="text-xs tabular-nums"
                style={{
                  color: noteStatus === 'saved' ? 'var(--accent-emerald)' : 'var(--text-tertiary)',
                }}
              >
                {noteStatus === 'typing'
                  ? '输入中…'
                  : noteStatus === 'saving'
                    ? '保存中…'
                    : `已保存 ${noteSavedAt}`}
              </span>
            ) : null}
          </div>
          <textarea
            id={noteTextareaId}
            name="book-personal-note"
            rows={3}
            value={noteDraft}
            onChange={(e) => handleNoteChange(e.target.value)}
            onBlur={handleNoteBlur}
            placeholder="随手写一句用英文看懂的科普趣闻（停顿或失焦自动保存）…"
            className="w-full rounded-xl border p-3 text-[13px] sm:text-sm editorial-prose transition-colors"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--text-primary)',
            }}
          />
        </div>

        {/* 底部无框轻工具条：PDF / 音频绑定 · AI 核验 · 编辑完整字段 */}
        <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
          <div className="flex flex-wrap items-center gap-1">
            <label className="btn-ghost-action">
              {mediaBusy === 'pdf' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Upload className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span>
                {availability.pdfSource === 'cloud' || availability.pdfSource === 'local-file' ? '替换 PDF' : '上传 PDF'}
              </span>
              <input
                type="file"
                accept=".pdf,application/pdf"
                className="hidden"
                disabled={mediaBusy !== null}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleUploadAsset('pdf', file);
                  e.target.value = '';
                }}
              />
            </label>
            <label className="btn-ghost-action">
              {mediaBusy === 'audio' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Headphones className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span>{audioTrack ? '替换音频' : '绑定音频'}</span>
              <input
                type="file"
                accept=".mp3,.m4a,.ogg,.wav"
                className="hidden"
                disabled={mediaBusy !== null}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleUploadAsset('audio', file);
                  e.target.value = '';
                }}
              />
            </label>
            {onApplyAiMeta && (
              <button
                type="button"
                disabled={mediaBusy !== null}
                onClick={() => void handleAiVerifyBook()}
                className="btn-ghost-action"
                style={{ color: 'var(--accent-gold)' }}
              >
                {mediaBusy === 'ai' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>AI 核验</span>
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => onOpenFullEdit(book)}
            className="btn-ghost-action"
          >
            <Edit3 className="w-3.5 h-3.5" aria-hidden="true" />
            <span>编辑完整字段</span>
          </button>
        </div>
      </section>
    </div>
  );
}
