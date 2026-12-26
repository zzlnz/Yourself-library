import { useEffect, useRef } from 'react';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';

interface SearchBarProps {
  open: boolean;
  query: string;
  onQueryChange: (query: string) => void;
  onClose: () => void;
  totalMatches: number;
  /** 0-based 当前命中序号；无结果时为 -1 */
  activeIndex: number;
  searching: boolean;
  onPrev: () => void;
  onNext: () => void;
}

const iconBtnClass =
  "pdf-chrome-btn relative inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors motion-reduce:transition-none before:content-[''] before:absolute before:-inset-y-1 before:-inset-x-0.5 disabled:cursor-not-allowed disabled:opacity-30 focus-visible:outline-2! focus-visible:outline-offset-1! focus-visible:outline-[var(--reader-accent)]!";

/** 轻量书内搜索浮条（z-50，替代顶栏显示） */
export function SearchBar({
  open,
  query,
  onQueryChange,
  onClose,
  totalMatches,
  activeIndex,
  searching,
  onPrev,
  onNext,
}: SearchBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const input = inputRef.current;
    if (!input) return;
    const timer = window.setTimeout(() => {
      input.focus();
      input.select();
    }, 30);
    return () => window.clearTimeout(timer);
  }, [open]);

  const hasQuery = query.trim().length > 0;
  const countLabel = searching
    ? '搜索中…'
    : !hasQuery
      ? ''
      : totalMatches === 0
        ? '无结果'
        : activeIndex >= 0
          ? `${activeIndex + 1} / ${totalMatches}`
          : `共 ${totalMatches} 处`;

  return (
    <div
      role="search"
      className="pdf-chrome pdf-chrome-layer pdf-chrome-top absolute inset-x-0 top-3 z-50 mx-auto flex h-11 w-[min(92%,560px)] items-center gap-1.5 rounded-[22px] pl-3.5 pr-1.5 focus-within:ring-2 focus-within:ring-[var(--reader-accent)] focus-within:ring-offset-1"
      data-visible={open}
      aria-hidden={!open}
      inert={!open}
      data-pdf-interactive
    >
      <Search className="h-4 w-4 shrink-0" strokeWidth={2} style={{ color: 'var(--reader-text-muted)' }} aria-hidden="true" />
      <input
        ref={inputRef}
        name="pdf-search"
        type="text"
        inputMode="search"
        enterKeyHint="search"
        autoComplete="off"
        spellCheck={false}
        value={query}
        onChange={(e) => onQueryChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            if (e.shiftKey) onPrev();
            else onNext();
          }
        }}
        placeholder="在书中搜索…"
        aria-label="书内搜索关键词"
        className="min-w-0 flex-1 bg-transparent text-[13.5px] placeholder:text-[var(--reader-text-muted)] focus-visible:outline-transparent!"
        style={{ color: 'var(--reader-text-primary)' }}
      />
      {countLabel && (
        <span
          className="shrink-0 whitespace-nowrap px-1 text-[11.5px] font-mono-num tabular-nums"
          style={{ color: 'var(--reader-text-muted)' }}
          aria-live="polite"
        >
          {countLabel}
        </span>
      )}
      <button
        type="button"
        onClick={onPrev}
        disabled={totalMatches === 0}
        aria-label="上一个结果"
        title="上一个结果 (Shift+Enter)"
        className={iconBtnClass}
      >
        <ChevronUp className="h-4 w-4" strokeWidth={2} style={{ color: 'var(--reader-text-primary)' }} aria-hidden="true" />
      </button>
      <button
        type="button"
        onClick={onNext}
        disabled={totalMatches === 0}
        aria-label="下一个结果"
        title="下一个结果 (Enter)"
        className={iconBtnClass}
      >
        <ChevronDown className="h-4 w-4" strokeWidth={2} style={{ color: 'var(--reader-text-primary)' }} aria-hidden="true" />
      </button>
      <button type="button" onClick={onClose} aria-label="关闭书内搜索" title="关闭搜索 (Esc)" className={iconBtnClass}>
        <X className="h-4 w-4" strokeWidth={2} style={{ color: 'var(--reader-text-primary)' }} aria-hidden="true" />
      </button>
    </div>
  );
}
