import { memo, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Award,
  BookOpenCheck,
  BookX,
  CheckCircle2,
  Edit3,
  FolderCheck,
  Headphones,
  MoreHorizontal,
  Pause,
  Play,
  RotateCw,
  Undo2,
} from 'lucide-react';
import { useLocalAudioActions, useLocalAudioMeta } from '../audio/LocalAudioProvider';
import { formatWordsCompact } from '../lib/dateUtils';
import { resolveBookAudioTrack, resolveBookMediaAvailability, resolveBookPrimaryAction } from '../lib/bookActions';
import { assessBookReadability } from '../lib/ieltsEngine';
import { getBookPdfAsset, toLibraryAssetUrl, type LibraryManifest } from '../lib/libraryManifest';
import type { LocalMediaMeta } from '../lib/localPdfStore';
import { getBookCompletedCount } from '../lib/metrics';
import { prefetchLibraryPdf } from '../lib/pdfjs';
import { getBookReadingResumeSummary } from '../lib/pdfReaderState';
import { formatDurationClock } from '../lib/readerSession';
import type { BookItem, BookMatchLevel, CustomTopicDef, LanguageAbilitySnapshot } from '../types/lexiscope';
import { BookCover } from './BookCover';
import { LexileBadge } from './LexileBadge';

const MATCH_BADGE_STYLE: Record<BookMatchLevel, { bg: string; color: string }> = {
  fluent: { bg: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald)' },
  i_plus_1: { bg: 'var(--accent-gold-soft)', color: 'var(--accent-gold)' },
  easy: { bg: 'var(--bg-subtle)', color: 'var(--text-tertiary)' },
  stretch: { bg: 'var(--accent-amber-soft)', color: 'var(--accent-amber)' },
  too_hard: { bg: 'var(--accent-rose-soft)', color: 'var(--accent-rose)' },
  unrated: { bg: 'var(--bg-subtle)', color: 'var(--text-tertiary)' },
};

function formatFileSizeCompact(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1)}MB`;
}

export interface LibraryBookRowProps {
  book: BookItem;
  isSelected: boolean;
  hideSeries?: boolean;
  customTopics: CustomTopicDef[];
  ability: LanguageAbilitySnapshot;
  manifest: LibraryManifest;
  localMediaItems: Record<string, LocalMediaMeta>;
  onRegisterRef?: (bookId: string, el: HTMLElement | null) => void;
  onSelect: (book: BookItem) => void;
  onStartReading: (bookId: string) => void;
  onOpenReader: (bookId: string) => void;
  onMarkDone: (bookId: string) => void;
  onDropBook: (bookId: string) => void;
  onReturnToWant: (bookId: string) => void;
  onEdit: (book: BookItem) => void;
}

/**
 * 日常「自由书库」单本书行（React.memo · 严守零删除红线）
 * - 细进度条、续读页码/书签、PDF 来源与体积直显
 * - 订阅低频 useLocalAudioMeta() 的可点击配套音频试听胶囊
 * - 双击整行触发主动作，悬停主按钮预热内置 PDF
 */
export const LibraryBookRow = memo(function LibraryBookRow({
  book,
  isSelected,
  hideSeries = false,
  customTopics,
  ability,
  manifest,
  localMediaItems,
  onRegisterRef,
  onSelect,
  onStartReading,
  onOpenReader,
  onMarkDone,
  onDropBook,
  onReturnToWant,
  onEdit,
}: LibraryBookRowProps) {
  const { currentTrack, isPlaying } = useLocalAudioMeta();
  const { toggle: toggleAudio } = useLocalAudioActions();
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ top?: number; bottom?: number; right: number }>({
    top: 0,
    right: 8,
  });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuPanelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        !triggerRef.current?.contains(target) &&
        !menuPanelRef.current?.contains(target)
      ) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setMenuOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onViewportChange = () => setMenuOpen(false);

    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('scroll', onViewportChange, true);
    window.addEventListener('resize', onViewportChange);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('scroll', onViewportChange, true);
      window.removeEventListener('resize', onViewportChange);
    };
  }, [menuOpen]);

  const toggleMenu = () => {
    if (menuOpen) {
      setMenuOpen(false);
      return;
    }
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) {
      const right = Math.max(8, window.innerWidth - rect.right);
      const spaceBelow = window.innerHeight - rect.bottom;
      if (spaceBelow < 190 && rect.top > spaceBelow) {
        setMenuPos({ bottom: window.innerHeight - rect.top + 6, right });
      } else {
        setMenuPos({ top: rect.bottom + 6, right });
      }
    }
    setMenuOpen(true);
  };

  const match = assessBookReadability(book.lexile, ability);
  const badgeStyle = MATCH_BADGE_STYLE[match.level];
  const completedCount = getBookCompletedCount(book);
  const isRereading = book.status === 'reading' && completedCount >= 1;
  const availability = resolveBookMediaAvailability(book, manifest, localMediaItems);
  const audioTrack = resolveBookAudioTrack(book, manifest, localMediaItems);
  const primaryAction = resolveBookPrimaryAction(book, availability.localPdf);
  const pdfAsset = getBookPdfAsset(manifest, book.id);
  const pdfBytes = pdfAsset?.bytes ?? book.cloudPdf?.bytes ?? localMediaItems[`pdf:${book.id}`]?.bytes ?? 0;
  const resume = getBookReadingResumeSummary(book.id, book.progressPercent);
  const isThisAudioPlaying = Boolean(audioTrack && currentTrack?.id === audioTrack.id && isPlaying);

  const runPrimaryAction = () => {
    if (primaryAction.isStatic) return;
    if (primaryAction.opensReader) onOpenReader(book.id);
    else onStartReading(book.id);
  };

  const handlePrefetch = () => {
    if (pdfAsset?.pdf) {
      prefetchLibraryPdf(toLibraryAssetUrl(pdfAsset.pdf));
    }
  };

  const sourceLabel =
    availability.pdfSource === 'builtin'
      ? '内置'
      : availability.pdfSource === 'cloud'
        ? '云端'
        : availability.pdfSource === 'local-file'
          ? '本机'
          : null;

  return (
    <article
      ref={(el) => onRegisterRef?.(book.id, el)}
      onDoubleClick={runPrimaryAction}
      className="library-book-item group relative rounded-2xl border px-3.5 py-2.5 flex items-center justify-between gap-2.5 transition-all hover:-translate-y-[1px]"
      style={{
        backgroundColor: isSelected ? 'var(--bg-subtle)' : 'var(--bg-surface)',
        borderColor: isSelected ? 'var(--accent-ocean-ring)' : 'var(--border-hairline)',
        boxShadow: isSelected ? '0 8px 22px -14px rgba(2, 132, 199, 0.30)' : undefined,
      }}
    >
      <button
        type="button"
        onClick={() => onSelect(book)}
        className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer"
      >
        <BookCover
          book={book}
          customTopics={customTopics}
          size="sm"
          className="w-[46px] sm:w-[52px] shrink-0 transition-transform duration-200 group-hover:scale-[1.03]"
        />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <h3 className="font-editorial text-[15px] sm:text-[16px] font-semibold tracking-tight leading-snug line-clamp-1">
              {book.title}
            </h3>
            {sourceLabel ? (
              <span
                className="shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-semibold leading-none"
                style={{ backgroundColor: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald)' }}
              >
                <BookOpenCheck className="w-2.5 h-2.5" aria-hidden="true" />
                <span>{sourceLabel}</span>
              </span>
            ) : availability.owned ? (
              <span
                className="shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-semibold leading-none"
                style={{ backgroundColor: 'var(--accent-ocean-soft)', color: 'var(--accent-ocean)' }}
              >
                <FolderCheck className="w-2.5 h-2.5" aria-hidden="true" />
                <span>已有</span>
              </span>
            ) : null}
          </div>

          <div
            className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px]"
            style={{ color: 'var(--text-tertiary)' }}
          >
            {!hideSeries && (
              <>
                <span className="truncate max-w-[130px]">{book.series}</span>
                <span>·</span>
              </>
            )}
            <LexileBadge book={book} className="font-mono-num" />
            <span
              className="px-1.5 py-0.5 rounded-full text-[10px] font-medium leading-none"
              style={{ backgroundColor: badgeStyle.bg, color: badgeStyle.color }}
            >
              {match.badge}
            </span>
            <span>·</span>
            <span className="font-mono-num">{formatWordsCompact(book.estimatedWords)}</span>
            {pdfBytes > 0 && (
              <>
                <span className="hidden sm:inline">·</span>
                <span className="hidden sm:inline font-mono-num">{formatFileSizeCompact(pdfBytes)}</span>
              </>
            )}
            {resume.currentPage && (
              <>
                <span>·</span>
                <span className="font-mono-num" style={{ color: 'var(--accent-ocean)' }}>
                  第 {resume.currentPage} 页
                </span>
              </>
            )}
            {resume.bookmarkCount > 0 && (
              <>
                <span>·</span>
                <span className="font-mono-num">{resume.bookmarkCount} 书签</span>
              </>
            )}
            {completedCount > 0 && book.status === 'done' && (
              <span
                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-semibold"
                style={{ backgroundColor: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald)' }}
              >
                <Award className="w-2.5 h-2.5" aria-hidden="true" />
                {completedCount > 1 ? `已读 ${completedCount} 遍` : '已读完'}
              </span>
            )}
          </div>

          {/* 细阅读进度条 */}
          {(book.status === 'reading' || (book.progressPercent > 0 && book.status !== 'done')) && (
            <div className="flex items-center gap-2 pt-0.5">
              <div className="h-[3px] flex-1 max-w-[140px] rounded-full overflow-hidden" style={{ backgroundColor: 'var(--border-hairline)' }}>
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{
                    width: `${Math.max(4, book.progressPercent)}%`,
                    backgroundColor: 'var(--accent-gold-bright)',
                  }}
                />
              </div>
              <span className="text-[10px] font-mono-num" style={{ color: 'var(--accent-gold)' }}>
                {isRereading ? `第 ${completedCount + 1} 遍 ` : ''}
                {book.progressPercent}%
              </span>
            </div>
          )}
        </div>
      </button>

      <div className="shrink-0 flex items-center gap-1.5">
        {audioTrack && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              toggleAudio(audioTrack);
            }}
            aria-label={isThisAudioPlaying ? `暂停《${book.title}》配套音频` : `播放《${book.title}》配套音频`}
            title={isThisAudioPlaying ? '点击暂停配套音频' : '直接试听配套音频'}
            className="hidden sm:inline-flex items-center gap-1 px-2 py-1 rounded-full text-[10.5px] font-mono-num font-semibold cursor-pointer transition-transform active:scale-95"
            style={
              isThisAudioPlaying
                ? { backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }
                : { backgroundColor: 'var(--accent-ocean-soft)', color: 'var(--accent-ocean)' }
            }
          >
            {isThisAudioPlaying ? (
              <Pause className="w-2.5 h-2.5" aria-hidden="true" />
            ) : (
              <Play className="w-2.5 h-2.5" aria-hidden="true" />
            )}
            <Headphones className="w-2.5 h-2.5" aria-hidden="true" />
            {audioTrack.durationSec ? <span>{formatDurationClock(audioTrack.durationSec)}</span> : null}
          </button>
        )}

        {primaryAction.isStatic ? (
          <span
            className="hidden sm:inline-flex px-2.5 py-1.5 rounded-full text-[11px] font-semibold"
            style={{ backgroundColor: 'var(--accent-gold-soft)', color: 'var(--accent-gold)' }}
          >
            {primaryAction.shortLabel}
          </span>
        ) : (
          <button
            type="button"
            onMouseEnter={handlePrefetch}
            onClick={(e) => {
              e.stopPropagation();
              runPrimaryAction();
            }}
            className="px-3 py-1.5 rounded-full text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-transform active:scale-95"
            style={
              primaryAction.opensReader
                ? { backgroundColor: 'var(--accent-gold-bright)', color: 'var(--text-on-gold)' }
                : { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-primary)' }
            }
          >
            {primaryAction.kind === 'reread_open_reader' || primaryAction.kind === 'reread' ? (
              <RotateCw className="w-3 h-3" aria-hidden="true" />
            ) : null}
            <span>{primaryAction.shortLabel}</span>
          </button>
        )}

        {/* ⋯ 快捷菜单（Portal 渲染脱离 content-visibility 裁切；严守零删除红线：仅编辑 / 标读完 / 放回待读 / 先放下） */}
        <div className="relative">
          <button
            ref={triggerRef}
            type="button"
            aria-label={`《${book.title}》更多操作`}
            aria-expanded={menuOpen}
            onClick={(e) => {
              e.stopPropagation();
              toggleMenu();
            }}
            className="w-7 h-7 rounded-full inline-flex items-center justify-center cursor-pointer hover:opacity-80"
            style={{ color: 'var(--text-tertiary)' }}
          >
            <MoreHorizontal className="w-4 h-4" aria-hidden="true" />
          </button>
          {menuOpen &&
            typeof document !== 'undefined' &&
            createPortal(
              <div
                ref={menuPanelRef}
                onClick={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                className="fixed z-[60] min-w-[152px] rounded-2xl border p-1.5 shadow-xl space-y-0.5 text-xs"
                style={{
                  ...menuPos,
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-strong)',
                }}
              >
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onEdit(book);
                  }}
                  className="w-full px-2.5 py-1.5 rounded-xl flex items-center gap-2 text-left cursor-pointer hover:bg-[var(--bg-subtle)] transition-colors"
                  style={{ color: 'var(--text-primary)' }}
                >
                  <Edit3 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>编辑信息</span>
                </button>
                {book.status !== 'done' && (
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onMarkDone(book.id);
                    }}
                    className="w-full px-2.5 py-1.5 rounded-xl flex items-center gap-2 text-left cursor-pointer hover:bg-[var(--bg-subtle)] transition-colors"
                    style={{ color: 'var(--accent-emerald)' }}
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>标为读完</span>
                  </button>
                )}
                {book.status === 'reading' && (
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onDropBook(book.id);
                    }}
                    className="w-full px-2.5 py-1.5 rounded-xl flex items-center gap-2 text-left cursor-pointer hover:bg-[var(--bg-subtle)] transition-colors"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    <BookX className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>先放下</span>
                  </button>
                )}
                {(book.status === 'reading' || book.status === 'dropped') && (
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onReturnToWant(book.id);
                    }}
                    className="w-full px-2.5 py-1.5 rounded-xl flex items-center gap-2 text-left cursor-pointer hover:bg-[var(--bg-subtle)] transition-colors"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    <Undo2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>放回待读</span>
                  </button>
                )}
              </div>,
              document.body
            )}
        </div>
      </div>
    </article>
  );
});
