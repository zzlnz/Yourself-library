import { memo, type ReactNode } from 'react';
import { Check, ChevronRight, Download, Focus, Headphones } from 'lucide-react';
import { STAGE_META } from '@/data/rulesAndMilestones';
import type { SeriesBookGroup } from '@/lib/domain/metrics';
import type { CustomTopicDef } from '@/types/lexiscope';
import { SeriesCoverStack } from '@/shared/components/BookCover';

export interface LibrarySeriesCardProps {
  group: SeriesBookGroup;
  expanded: boolean;
  copied: boolean;
  customTopics: CustomTopicDef[];
  onToggleExpand: (series: string) => void;
  onFocusSeries: (series: string) => void;
  onCopyKeyword: (series: string, keyword: string) => void;
  children?: ReactNode;
}

/**
 * 系列折叠卡片（React.memo · Apple Inset Grouped 严格 2 行头部 · 严守零删除红线）
 */
export const LibrarySeriesCard = memo(function LibrarySeriesCard({
  group,
  expanded,
  copied,
  customTopics,
  onToggleExpand,
  onFocusSeries,
  onCopyKeyword,
  children,
}: LibrarySeriesCardProps) {
  const pct = group.totalInSeries > 0 ? Math.round((group.doneInSeries / group.totalInSeries) * 100) : 0;
  const pctScale = Math.max(0, Math.min(100, pct)) / 100;
  const lexRange =
    group.lexileMin !== null && group.lexileMax !== null
      ? group.lexileMin === group.lexileMax
        ? `${group.lexileMin}L`
        : `${group.lexileMin}–${group.lexileMax}L`
      : '未评级';
  const shortStage = STAGE_META[group.stage].badge.replace(/^STAGE\s+/i, 'S');
  const toolbarStats: string[] = [];
  if (group.localPdfCount > 0) toolbarStats.push(`可读 ${group.localPdfCount}`);
  if (group.sweetSpotCount > 0) toolbarStats.push(`适合我 ${group.sweetSpotCount}`);
  if (group.audioCount > 0) toolbarStats.push(`音频 ${group.audioCount}`);
  const showSearchBundle = Boolean(group.searchKeyword && group.localPdfCount < group.totalInSeries);

  return (
    <section
      className="apple-grouped-card transition-colors"
      style={{
        borderColor: expanded ? 'var(--border-strong)' : 'var(--border-hairline)',
      }}
    >
      <div
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        onClick={() => onToggleExpand(group.series)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onToggleExpand(group.series);
          }
        }}
        className="w-full px-4 py-3.5 flex items-center justify-between gap-3 cursor-pointer select-none hover:bg-[var(--bg-subtle)]/40 focus-visible:outline-offset-[-2px] transition-colors"
      >
        <div className="flex items-center gap-3 min-w-0 flex-1">
          <SeriesCoverStack primaryTopic={group.primaryTopic} stage={group.stage} customTopics={customTopics} />
          {/* 严格 2 行：第 1 行系列名 / 第 2 行阶段 + 单行指标 */}
          <div className="min-w-0 flex-1">
            <h2 className="text-[15.5px] sm:text-[16.5px] font-semibold tracking-tight leading-snug truncate">
              {group.series}
            </h2>
            <div className="flex items-center gap-2 mt-1 min-w-0 text-xs">
              <span
                className="shrink-0 px-1.5 py-0.5 rounded-md text-[10.5px] font-semibold leading-none whitespace-nowrap"
                style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
              >
                {shortStage}
              </span>
              <span className="min-w-0 truncate tabular-nums" style={{ color: 'var(--text-tertiary)' }}>
                {`${lexRange} · 已读 ${group.doneInSeries}/${group.totalInSeries}`}
              </span>
              <span className="hidden sm:inline-flex shrink-0 items-center gap-2 tabular-nums whitespace-nowrap">
                {group.sweetSpotCount > 0 && (
                  <span style={{ color: 'var(--accent-gold)' }}>适合我 {group.sweetSpotCount}</span>
                )}
                {group.audioCount > 0 && (
                  <span className="inline-flex items-center gap-0.5" style={{ color: 'var(--accent-ocean)' }}>
                    <Headphones className="w-3 h-3" aria-hidden="true" />
                    {group.audioCount}
                  </span>
                )}
              </span>
            </div>
          </div>
        </div>

        <div className="shrink-0 flex items-center gap-1.5">
          <span
            className="text-xs tabular-nums font-medium whitespace-nowrap"
            style={{ color: 'var(--text-tertiary)' }}
          >
            {group.books.length} 本
          </span>
          <ChevronRight
            className={`w-4 h-4 shrink-0 transition-transform duration-200 ${expanded ? 'rotate-90' : ''}`}
            style={{ color: 'var(--text-tertiary)' }}
            aria-hidden="true"
          />
        </div>
      </div>

      {/* 极细系列进度条（GPU scaleX） */}
      <div className="h-[2px] w-full overflow-hidden" style={{ backgroundColor: 'var(--bg-subtle)' }}>
        <div
          className="h-full w-full origin-left transition-transform duration-300"
          style={{
            transform: `scaleX(${pctScale})`,
            backgroundColor:
              group.doneInSeries === group.totalInSeries && group.totalInSeries > 0
                ? 'var(--accent-emerald)'
                : 'var(--accent-ocean)',
          }}
        />
      </div>

      {expanded && (
        <div className="border-t" style={{ borderColor: 'var(--border-hairline)' }}>
          {/* 展开后顶部轻工具条：收纳次要统计与系列操作，折叠态保持零拥挤 */}
          <div
            className="px-4 py-2 flex items-center justify-between gap-2 text-xs border-b"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-hairline)',
            }}
          >
            <span className="min-w-0 truncate tabular-nums" style={{ color: 'var(--text-tertiary)' }}>
              {toolbarStats.join(' · ')}
            </span>
            <div className="shrink-0 flex items-center gap-1">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onFocusSeries(group.series);
                }}
                title={`仅看「${group.series}」平铺列表`}
                aria-label={`仅看「${group.series}」`}
                className="btn-ghost-action !py-1 !px-2 !text-[11.5px] whitespace-nowrap"
              >
                <Focus className="w-3 h-3" aria-hidden="true" />
                <span>仅看此系列</span>
              </button>

              {showSearchBundle && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCopyKeyword(group.series, group.searchKeyword!);
                  }}
                  className="btn-ghost-action !py-1 !px-2 !text-[11.5px] whitespace-nowrap"
                >
                  {copied ? (
                    <>
                      <Check className="w-3 h-3" style={{ color: 'var(--accent-emerald)' }} aria-hidden="true" />
                      <span>已复制</span>
                    </>
                  ) : (
                    <>
                      <Download className="w-3 h-3" aria-hidden="true" />
                      <span>搜合集</span>
                    </>
                  )}
                </button>
              )}
            </div>
          </div>

          <div className="apple-grouped-list">{children}</div>
        </div>
      )}
    </section>
  );
});
