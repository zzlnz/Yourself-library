import { memo, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Award,
  BookX,
  CheckCircle2,
  Edit3,
  Headphones,
  MoreHorizontal,
  Pause,
  Play,
  RotateCw,
  Undo2,
} from 'lucide-react';
import { useLocalAudioActions } from '@/features/audio/LocalAudioProvider';
import { formatWordsCompact } from '@/lib/utils/dateUtils';
import { resolveBookAudioTrack, resolveBookMediaAvailability, resolveBookPrimaryAction } from '@/lib/domain/bookActions';
import { assessBookReadability } from '@/lib/domain/ieltsEngine';
import { getBookPdfAsset, toLibraryAssetUrl, type LibraryManifest } from '@/lib/library/libraryManifest';
import type { LocalMediaMeta } from '@/lib/media/localPdfStore';
import { getBookCompletedCount } from '@/lib/domain/metrics';
import { prefetchLibraryPdf } from '@/lib/media/pdfjs';
import { getBookReadingResumeSummary } from '@/lib/media/pdfReaderState';
import { formatDurationClock } from '@/lib/media/readerSession';
import type { BookItem, BookMatchLevel, CustomTopicDef, LanguageAbilitySnapshot } from '@/types/lexiscope';
import { BookCover } from '@/shared/components/BookCover';
import { LexileBadge } from '@/shared/components/LexileBadge';

const MATCH_BADGE_STYLE: Record<BookMatchLevel, { bg: string; color: string }> = {
  fluent: { bg: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald)' },
  i_plus_1: { bg: 'var(--accent-gold-soft)', color: 'var(--accent-gold)' },
  easy: { bg: 'var(--bg-subtle)', color: 'var(--text-tertiary)' },
  stretch: { bg: 'var(--accent-amber-soft)', color: 'var(--accent-amber)' },
  too_hard: { bg: 'var(--accent-rose-soft)', color: 'var(--accent-rose)' },
  unrated: { bg: 'var(--bg-subtle)', color: 'var(--text-tertiary)' },
};

export interface LibraryBookRowProps {
  book: BookItem;
  isSelected: boolean;
  isAudioPlaying?: boolean;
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
 * 日常「自由书库」单本书行（React.memo · Apple Fixed-Slot 列表行 · 严守零删除红线）
 * - 固定 2–3 槽位：纯书名 / 单行结构化元信息（零悬空中点）/ 可选阅读进度条
 * - 例外显性：内置直读 PDF 不重复贴徽标，仅标注云端/本机/外部已有
 * - 音频播放态由 LibraryView 单点订阅派发布尔值，避免播放切换触发全列表重渲染
 * - 移动端保留一键音频试听圆钮并扩大热区，桌面端悬停预热内置 PDF
 */
export const LibraryBookRow = memo(function LibraryBookRow({
  book,
  isSelected,
  isAudioPlaying = false,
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
  const { toggle: toggleAudio } = useLocalAudioActions();
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ top?: number; bottom?: number; right: number }>({
    top: 0,
    right: 8,
  });
  const menuId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuPanelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;

    // 菜单打开后把键盘焦点移至第一项
    const frame = window.requestAnimationFrame(() => {
      const firstItem = menuPanelRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]');
      firstItem?.focus();
    });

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
        e.preventDefault();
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
      window.cancelAnimationFrame(frame);
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('scroll', onViewportChange, true);
      window.removeEventListener('resize', onViewportChange);
    };
  }, [menuOpen]);

  const handleMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(
      menuPanelRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []
    );
    if (items.length === 0) return;

    const activeIdx = items.findIndex((el) => el === document.activeElement);

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      const next = items[(activeIdx + 1) % items.length];
      next?.focus();
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      const prev = items[(activeIdx - 1 + items.length) % items.length];
      prev?.focus();
      return;
    }
    if (e.key === 'Home') {
      e.preventDefault();
      e.stopPropagation();
      items[0]?.focus();
      return;
    }
    if (e.key === 'End') {
      e.preventDefault();
      e.stopPropagation();
      items[items.length - 1]?.focus();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setMenuOpen(false);
      triggerRef.current?.focus();
      return;
    }
    if (e.key === 'Tab') {
      setMenuOpen(false);
    }
  };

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
  const resume = getBookReadingResumeSummary(book.id, book.progressPercent);
  const isThisAudioPlaying = Boolean(audioTrack && isAudioPlaying);
  const isActiveContinue = book.status === 'reading' && primaryAction.opensReader;
  const progressScale = Math.max(4, Math.min(100, book.progressPercent)) / 100;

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

  // 单行尾部元信息统一拼接为字符串，根治 flex-wrap 产生的行尾悬空中点；
  // 移动端窄屏隐藏长系列名避免产生无意义的截断残影
  const coreTailParts: string[] = [formatWordsCompact(book.estimatedWords)];
  if (resume.bookmarkCount > 0) coreTailParts.push(`${resume.bookmarkCount}书签`);
  if (availability.pdfSource === 'cloud') coreTailParts.push('云端');
  else if (availability.pdfSource === 'local-file') coreTailParts.push('本机');
  else if (!availability.localPdf && availability.owned) coreTailParts.push('已有外部');
  const coreTailText = coreTailParts.join(' · ');
  const desktopSeriesSuffix = !hideSeries && book.series ? ` · ${book.series}` : '';
  const mobileShortLabel =
    primaryAction.shortLabel === '开始读'
      ? '阅读'
      : primaryAction.shortLabel === '继续读'
        ? '继续'
        : primaryAction.shortLabel;

  return (
    <article
      ref={(el) => onRegisterRef?.(book.id, el)}
      data-selected={isSelected ? 'true' : undefined}
      onDoubleClick={runPrimaryAction}
      className={`library-book-item group relative px-3 sm:px-4 py-3 flex items-center justify-between gap-2 sm:gap-3 transition-colors ${
        isSelected ? '' : 'hover:bg-[var(--bg-subtle)]/55'
      }`}
      style={{
        backgroundColor: isSelected
          ? 'color-mix(in oklab, var(--accent-ocean-soft) 52%, var(--bg-surface))'
          : 'transparent',
      }}
    >
      {isSelected && (
        <span
          aria-hidden="true"
          className="hidden lg:block absolute left-0 top-2.5 bottom-2.5 w-[3px] rounded-r-full pointer-events-none"
          style={{ backgroundColor: 'var(--accent-ocean-bright)' }}
        />
      )}

      <button
        type="button"
        onClick={() => onSelect(book)}
        className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer focus-visible:outline-offset-[-2px] rounded-xl"
      >
        <BookCover
          book={book}
          customTopics={customTopics}
          size="sm"
          className="w-[44px] sm:w-[48px] shrink-0 transition-transform duration-200 group-hover:scale-[1.03]"
        />
        <div className="min-w-0 flex-1 space-y-1">
          {/* 槽位 1：纯书名，严禁混插状态药丸 */}
          <h3 className="font-editorial text-[15.5px] sm:text-[16.5px] font-semibold tracking-tight leading-[1.3] truncate sm:whitespace-normal sm:line-clamp-2">
            {book.title}
          </h3>

          {/* 槽位 2：单行结构化元信息（零乱跳、零悬空中点） */}
          <div className="flex items-center gap-1.5 min-w-0 overflow-hidden text-xs leading-tight">
            <LexileBadge book={book} className="shrink-0 font-semibold tabular-nums" />
            <span
              className="shrink-0 inline-flex items-center px-1.5 py-0.5 rounded-md text-[11px] font-semibold leading-none whitespace-nowrap"
              style={{ backgroundColor: badgeStyle.bg, color: badgeStyle.color }}
            >
              {match.badge}
            </span>
            {resume.currentPage && (
              <span
                className="shrink-0 tabular-nums font-medium whitespace-nowrap"
                style={{ color: 'var(--accent-ocean)' }}
              >
                第{resume.currentPage}页
              </span>
            )}
            {coreTailText && (
              <span className="min-w-0 truncate tabular-nums" style={{ color: 'var(--text-tertiary)' }}>
                {coreTailText}
                {desktopSeriesSuffix && <span className="hidden sm:inline">{desktopSeriesSuffix}</span>}
              </span>
            )}
            {completedCount > 0 && book.status === 'done' && (
              <span
                className="shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[10.5px] font-semibold leading-none whitespace-nowrap"
                style={{ backgroundColor: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald)' }}
              >
                <Award className="w-2.5 h-2.5" aria-hidden="true" />
                {completedCount > 1 ? `已读${completedCount}遍` : '已读完'}
              </span>
            )}
          </div>

          {/* 槽位 3：细阅读进度条（GPU scaleX，仅在读中或有进度未完成） */}
          {(book.status === 'reading' || (book.progressPercent > 0 && book.status !== 'done')) && (
            <div className="flex items-center gap-2 pt-0.5">
              <div
                className="h-[3px] flex-1 max-w-[120px] sm:max-w-[148px] rounded-full overflow-hidden"
                style={{ backgroundColor: 'var(--border-hairline)' }}
              >
                <div
                  className="h-full w-full rounded-full origin-left transition-transform duration-300"
                  style={{
                    transform: `scaleX(${progressScale})`,
                    backgroundColor: 'var(--accent-gold-bright)',
                  }}
                />
              </div>
              <span className="shrink-0 text-[11px] tabular-nums font-semibold" style={{ color: 'var(--accent-gold)' }}>
                {isRereading ? `第${completedCount + 1}遍 ` : ''}
                {book.progressPercent}%
              </span>
            </div>
          )}
        </div>
      </button>

      <div className="shrink-0 flex items-center gap-1 sm:gap-1.5">
        {audioTrack && (
          <>
            {/* 移动端一键试听圆钮（伪元素扩大触控热区至 40×40px） */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                toggleAudio(audioTrack);
              }}
              aria-label={isThisAudioPlaying ? `暂停《${book.title}》配套音频` : `播放《${book.title}》配套音频`}
              title={isThisAudioPlaying ? '点击暂停配套音频' : '直接试听配套音频'}
              className="sm:hidden relative before:content-[''] before:absolute before:-inset-1.5 w-7 h-7 rounded-full inline-flex items-center justify-center cursor-pointer transition-transform active:scale-95"
              style={
                isThisAudioPlaying
                  ? { backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }
                  : { backgroundColor: 'var(--accent-ocean-soft)', color: 'var(--accent-ocean)' }
              }
            >
              {isThisAudioPlaying ? (
                <Pause className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <Headphones className="w-3.5 h-3.5" aria-hidden="true" />
              )}
            </button>

            {/* 桌面端带时长音频试听胶囊 */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                toggleAudio(audioTrack);
              }}
              aria-label={isThisAudioPlaying ? `暂停《${book.title}》配套音频` : `播放《${book.title}》配套音频`}
              title={isThisAudioPlaying ? '点击暂停配套音频' : '直接试听配套音频'}
              className="hidden sm:inline-flex items-center gap-1 min-h-[30px] px-2.5 rounded-full text-[11.5px] tabular-nums font-semibold cursor-pointer transition-[background-color,color,transform] duration-150 active:scale-95 whitespace-nowrap"
              style={
                isThisAudioPlaying
                  ? { backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }
                  : { backgroundColor: 'var(--accent-ocean-soft)', color: 'var(--accent-ocean)' }
              }
            >
              {isThisAudioPlaying ? (
                <Pause className="w-3 h-3" aria-hidden="true" />
              ) : (
                <Play className="w-3 h-3" aria-hidden="true" />
              )}
              <Headphones className="w-3 h-3" aria-hidden="true" />
              {audioTrack.durationSec ? <span>{formatDurationClock(audioTrack.durationSec)}</span> : null}
            </button>
          </>
        )}

        {primaryAction.isStatic ? (
          <span
            className="hidden sm:inline-flex min-h-[32px] items-center px-3 rounded-full text-xs font-semibold whitespace-nowrap"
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
            aria-label={`${primaryAction.shortLabel}《${book.title}》`}
            className={`min-h-[30px] sm:min-h-[32px] px-2.5 sm:px-3 rounded-full text-xs font-semibold inline-flex items-center gap-1 cursor-pointer transition-[opacity,transform] duration-150 active:scale-95 whitespace-nowrap ${
              isActiveContinue ? '' : 'hover:opacity-85'
            }`}
            style={
              isActiveContinue
                ? { backgroundColor: 'var(--accent-gold-bright)', color: 'var(--text-on-gold)' }
                : {
                    backgroundColor: 'var(--bg-subtle)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-hairline)',
                  }
            }
          >
            {primaryAction.kind === 'reread_open_reader' || primaryAction.kind === 'reread' ? (
              <RotateCw className="w-3 h-3" aria-hidden="true" />
            ) : null}
            <span className="sm:hidden">{mobileShortLabel}</span>
            <span className="hidden sm:inline">{primaryAction.shortLabel}</span>
          </button>
        )}

        {/* ⋯ 快捷菜单（Portal 渲染脱离 content-visibility 裁切；严守零删除红线：仅编辑 / 标读完 / 放回待读 / 先放下） */}
        <div className="relative">
          <button
            ref={triggerRef}
            type="button"
            aria-label={`《${book.title}》更多操作`}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-controls={menuOpen ? menuId : undefined}
            onClick={(e) => {
              e.stopPropagation();
              toggleMenu();
            }}
            className="relative before:content-[''] before:absolute before:-inset-1.5 w-7 h-7 sm:w-8 sm:h-8 rounded-full inline-flex items-center justify-center cursor-pointer hover:bg-[var(--bg-subtle)] transition-colors"
            style={{ color: 'var(--text-tertiary)' }}
          >
            <MoreHorizontal className="w-4 h-4" aria-hidden="true" />
          </button>
          {menuOpen &&
            typeof document !== 'undefined' &&
            createPortal(
              <div
                ref={menuPanelRef}
                id={menuId}
                role="menu"
                aria-label={`《${book.title}》更多操作`}
                onKeyDown={handleMenuKeyDown}
                onClick={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                className="fixed z-[60] min-w-[156px] rounded-2xl border p-1.5 shadow-xl space-y-0.5 text-[13px] overscroll-contain"
                style={{
                  ...menuPos,
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-strong)',
                }}
              >
                <button
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  onClick={() => {
                    setMenuOpen(false);
                    onEdit(book);
                  }}
                  className="w-full px-3 py-2 rounded-xl flex items-center gap-2.5 text-left cursor-pointer hover:bg-[var(--bg-subtle)] focus-visible:bg-[var(--bg-subtle)] transition-colors"
                  style={{ color: 'var(--text-primary)' }}
                >
                  <Edit3 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>编辑信息</span>
                </button>
                {book.status !== 'done' && (
                  <button
                    type="button"
                    role="menuitem"
                    tabIndex={-1}
                    onClick={() => {
                      setMenuOpen(false);
                      onMarkDone(book.id);
                    }}
                    className="w-full px-3 py-2 rounded-xl flex items-center gap-2.5 text-left cursor-pointer hover:bg-[var(--bg-subtle)] focus-visible:bg-[var(--bg-subtle)] transition-colors"
                    style={{ color: 'var(--accent-emerald)' }}
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>标为读完</span>
                  </button>
                )}
                {book.status === 'reading' && (
                  <button
                    type="button"
                    role="menuitem"
                    tabIndex={-1}
                    onClick={() => {
                      setMenuOpen(false);
                      onDropBook(book.id);
                    }}
                    className="w-full px-3 py-2 rounded-xl flex items-center gap-2.5 text-left cursor-pointer hover:bg-[var(--bg-subtle)] focus-visible:bg-[var(--bg-subtle)] transition-colors"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    <BookX className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>先放下</span>
                  </button>
                )}
                {(book.status === 'reading' || book.status === 'dropped') && (
                  <button
                    type="button"
                    role="menuitem"
                    tabIndex={-1}
                    onClick={() => {
                      setMenuOpen(false);
                      onReturnToWant(book.id);
                    }}
                    className="w-full px-3 py-2 rounded-xl flex items-center gap-2.5 text-left cursor-pointer hover:bg-[var(--bg-subtle)] focus-visible:bg-[var(--bg-subtle)] transition-colors"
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
