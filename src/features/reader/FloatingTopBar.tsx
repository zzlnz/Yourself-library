import { ArrowLeft, Bookmark, Search } from 'lucide-react';

interface FloatingTopBarProps {
  visible: boolean;
  title: string;
  subtitle?: string;
  isBookmarked: boolean;
  onBack: () => void;
  onOpenSearch: () => void;
  onToggleBookmark: () => void;
}

const iconBtnClass =
  "pdf-chrome-btn relative inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors motion-reduce:transition-none before:content-[''] before:absolute before:-inset-0.5 focus-visible:outline-2! focus-visible:outline-offset-1! focus-visible:outline-[var(--reader-accent)]!";

/** 悬浮磨砂顶栏：返回书架 · 书名/章节 · 书内搜索 · 书签 */
export function FloatingTopBar({
  visible,
  title,
  subtitle,
  isBookmarked,
  onBack,
  onOpenSearch,
  onToggleBookmark,
}: FloatingTopBarProps) {
  return (
    <header
      className="pdf-chrome pdf-chrome-layer pdf-chrome-top pointer-events-auto absolute inset-x-0 top-3 z-40 mx-auto flex h-12 w-[min(92%,720px)] items-center gap-1 rounded-[24px] px-1.5"
      data-visible={visible}
      aria-hidden={!visible}
      inert={!visible}
      data-pdf-interactive
    >
      <button type="button" onClick={onBack} aria-label="返回书架" title="退出阅读" className={iconBtnClass}>
        <ArrowLeft
          className="h-[18px] w-[18px]"
          strokeWidth={1.9}
          style={{ color: 'var(--reader-text-primary)' }}
          aria-hidden="true"
        />
      </button>

      <div className="min-w-0 flex-1 px-1 text-center leading-tight">
        <div
          className="truncate text-[13.5px] font-semibold tracking-[-0.01em] sm:text-sm"
          style={{ color: 'var(--reader-text-primary)' }}
        >
          {title}
        </div>
        {subtitle && (
          <div className="truncate text-[11px] leading-tight" style={{ color: 'var(--reader-text-secondary)' }}>
            {subtitle}
          </div>
        )}
      </div>

      <button type="button" onClick={onOpenSearch} aria-label="书内搜索" title="书内搜索 (⌘F)" className={iconBtnClass}>
        <Search
          className="h-[18px] w-[18px]"
          strokeWidth={1.9}
          style={{ color: 'var(--reader-text-primary)' }}
          aria-hidden="true"
        />
      </button>
      <button
        type="button"
        onClick={onToggleBookmark}
        aria-label={isBookmarked ? '移除当前页书签' : '添加当前页书签'}
        aria-pressed={isBookmarked}
        title={isBookmarked ? '移除当前页书签' : '为当前页添加书签'}
        className={iconBtnClass}
      >
        <Bookmark
          className="h-[18px] w-[18px]"
          strokeWidth={1.9}
          aria-hidden="true"
          style={{
            color: isBookmarked ? 'var(--reader-accent)' : 'var(--reader-text-primary)',
            fill: isBookmarked ? 'var(--reader-accent)' : 'transparent',
          }}
        />
      </button>
    </header>
  );
}
