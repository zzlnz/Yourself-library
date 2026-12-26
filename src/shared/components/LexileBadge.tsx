import { useId } from 'react';
import { formatBookLexile, getBookLexileTooltip } from '@/data/rulesAndMilestones';
import type { BookItem } from '@/types/lexiscope';

interface LexileBadgeProps {
  book: Pick<BookItem, 'lexile' | 'lexilePrefix' | 'lexileLabel' | 'lexileSource'>;
  className?: string;
  tone?: 'default' | 'hero';
}

/**
 * 统一蓝思值标签：
 * - 正确渲染标准数值（520L）、官方前缀（IG870L / HL680L / NC600L）、本地估算（~640L）与未评级（L1 未评级 / 未评级）
 * - 对 NC / IG / HL、估算来源与未评级提供悬停及键盘聚焦解释（不嵌套 <button>，兼容按钮行内使用）
 */
export function LexileBadge({ book, className = '', tone = 'default' }: LexileBadgeProps) {
  const tooltipId = useId();
  const label = formatBookLexile(book);
  const tooltip = getBookLexileTooltip(book);
  const isUnrated = book.lexile === null;
  const isEstimated = book.lexile !== null && book.lexileSource === 'estimated';
  const hasPrefix = Boolean(book.lexilePrefix);

  const color =
    tone === 'hero'
      ? isUnrated
        ? '#cbd5e1'
        : '#facc15'
      : isUnrated
        ? 'var(--text-tertiary)'
        : isEstimated
          ? 'var(--accent-amber)'
          : hasPrefix
            ? 'var(--accent-ocean)'
            : 'var(--text-secondary)';

  if (!tooltip) {
    return (
      <span className={`font-mono-num ${className}`} style={{ color }}>
        {label}
      </span>
    );
  }

  return (
    <span
      tabIndex={0}
      aria-describedby={tooltipId}
      title={tooltip}
      className={`relative inline-flex items-center group/lexile cursor-help font-mono-num rounded-sm ${className}`}
      style={{ color }}
    >
      <span className="underline decoration-dotted underline-offset-2">{label}</span>
      <span
        id={tooltipId}
        role="tooltip"
        className="pointer-events-none invisible opacity-0 group-hover/lexile:visible group-hover/lexile:opacity-100 group-focus-within/lexile:visible group-focus-within/lexile:opacity-100 transition-opacity duration-150 absolute left-0 sm:left-1/2 sm:-translate-x-1/2 bottom-full mb-1.5 z-50 w-max max-w-[min(240px,calc(100vw-2rem))] px-2.5 py-2 rounded-xl text-[11px] font-sans font-normal leading-relaxed shadow-lg whitespace-normal text-left"
        style={{
          backgroundColor: 'var(--text-primary)',
          color: 'var(--bg-surface)',
        }}
      >
        {tooltip}
      </span>
    </span>
  );
}
