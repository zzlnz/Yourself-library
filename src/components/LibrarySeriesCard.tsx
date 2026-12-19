import { memo, type ReactNode } from 'react';
import { Check, ChevronRight, Download, Focus, Headphones } from 'lucide-react';
import { STAGE_META } from '../data/rulesAndMilestones';
import type { SeriesBookGroup } from '../lib/metrics';
import type { CustomTopicDef } from '../types/lexiscope';
import { SeriesCoverStack } from './BookCover';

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
 * 系列折叠卡片（React.memo · 严守零删除红线：绝无垃圾桶按钮）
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
  const lexRange =
    group.lexileMin !== null && group.lexileMax !== null
      ? group.lexileMin === group.lexileMax
        ? `${group.lexileMin}L`
        : `${group.lexileMin}–${group.lexileMax}L`
      : '未评级';

  return (
    <section
      className="rounded-2xl border overflow-hidden transition-colors"
      style={{
        backgroundColor: 'var(--bg-surface)',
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
        className="w-full px-4 py-3.5 flex items-center justify-between gap-3 cursor-pointer select-none"
      >
        <div className="flex items-center gap-3 min-w-0 flex-1">
          <ChevronRight
            className={`w-4 h-4 shrink-0 transition-transform duration-200 ${expanded ? 'rotate-90' : ''}`}
            style={{ color: 'var(--text-tertiary)' }}
            aria-hidden="true"
          />
          <SeriesCoverStack primaryTopic={group.primaryTopic} stage={group.stage} customTopics={customTopics} />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider shrink-0"
                style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
              >
                {STAGE_META[group.stage].badge}
              </span>
              <h2 className="font-editorial text-[16px] sm:text-[17px] font-semibold tracking-tight truncate">
                {group.series}
              </h2>
            </div>
            <div
              className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono-num"
              style={{ color: 'var(--text-tertiary)' }}
            >
              <span>{lexRange}</span>
              <span>·</span>
              <span>
                已读 {group.doneInSeries}/{group.totalInSeries}
              </span>
              {group.localPdfCount > 0 && (
                <>
                  <span>·</span>
                  <span style={{ color: 'var(--accent-emerald)' }}>可读 {group.localPdfCount}</span>
                </>
              )}
              {group.sweetSpotCount > 0 && (
                <>
                  <span>·</span>
                  <span style={{ color: 'var(--accent-gold)' }}>适合我 {group.sweetSpotCount}</span>
                </>
              )}
              {group.audioCount > 0 && (
                <>
                  <span>·</span>
                  <span className="inline-flex items-center gap-0.5" style={{ color: 'var(--accent-ocean)' }}>
                    <Headphones className="w-3 h-3" aria-hidden="true" />
                    {group.audioCount}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="shrink-0 flex items-center gap-1.5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onFocusSeries(group.series);
            }}
            title={`仅看「${group.series}」平铺列表`}
            aria-label={`仅看「${group.series}」`}
            className="hidden sm:inline-flex px-2.5 py-1 rounded-full text-[11px] font-medium items-center gap-1 editorial-subtle cursor-pointer hover:opacity-85"
            style={{ color: 'var(--text-secondary)' }}
          >
            <Focus className="w-3 h-3" aria-hidden="true" />
            <span>仅看</span>
          </button>

          {group.searchKeyword && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onCopyKeyword(group.series, group.searchKeyword!);
              }}
              className="hidden md:inline-flex px-2.5 py-1 rounded-full text-[11px] font-medium items-center gap-1 editorial-subtle cursor-pointer hover:opacity-85"
              style={{ color: 'var(--text-secondary)' }}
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

          <span
            className="px-2.5 py-1 rounded-full text-[11px] font-mono-num font-semibold"
            style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
          >
            {group.books.length} 本
          </span>
        </div>
      </div>

      {/* 极细系列进度条 */}
      <div className="h-[2px] w-full" style={{ backgroundColor: 'var(--bg-subtle)' }}>
        <div
          className="h-full transition-all duration-300"
          style={{
            width: `${pct}%`,
            backgroundColor:
              group.doneInSeries === group.totalInSeries && group.totalInSeries > 0
                ? 'var(--accent-emerald)'
                : 'var(--accent-ocean)',
          }}
        />
      </div>

      {expanded && (
        <div
          className="p-3 space-y-2 border-t"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-subtle)' }}
        >
          {children}
        </div>
      )}
    </section>
  );
});
