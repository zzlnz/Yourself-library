import { useMemo, useState } from 'react';
import { BookCheck, ChevronDown, Clock, Compass, Eye, Plus, Trash2, Type } from 'lucide-react';
import { HOUR_MILESTONES, KAREN_BOOK_BENCHMARK } from '../data/rulesAndMilestones';
import { useFeedback } from '../feedback/FeedbackProvider';
import { formatHoursOneDecimal, formatShortMonthDay, formatWordsCompact } from '../lib/dateUtils';
import { parseManualWordsDraft } from '../lib/formDrafts';
import {
  getCompletedBooksCount,
  getLanguageAbilitySnapshot,
  getLast14DaysChartData,
  getLast91DaysHeatmapData,
  getTopicDistribution,
  getTotalMinutes,
  getTotalWords,
  type HeatmapDayDatum,
} from '../lib/metrics';
import { createDefaultIeltsConfig } from '../lib/storage';
import type { IeltsProfileConfig, LexiScopeState } from '../types/lexiscope';
import { IeltsMappingCard } from './IeltsMappingCard';
import { TopicEmblem } from './TopicEmblem';

interface ProgressViewProps {
  state: LexiScopeState;
  onOpenCalibration: () => void;
  onAddManualWords: (deltaWords: number) => void;
  onDeleteLog: (logId: string) => void;
  onUpdateIeltsConfig: (patch: Partial<IeltsProfileConfig>) => void;
  onSyncDailyGoal: (dailyTotalMin: number) => void;
}

const HEATMAP_LEVEL_COLORS: Record<HeatmapDayDatum['level'], string> = {
  0: 'var(--heat-0)',
  1: 'var(--heat-1)',
  2: 'var(--heat-2)',
  3: 'var(--heat-3)',
  4: 'var(--heat-4)',
};

export function ProgressView({
  state,
  onOpenCalibration,
  onAddManualWords,
  onDeleteLog,
  onUpdateIeltsConfig,
  onSyncDailyGoal,
}: ProgressViewProps) {
  const { notify } = useFeedback();
  const [manualWordsInput, setManualWordsInput] = useState('');
  const [manualStep, setManualStep] = useState<'idle' | 'input' | 'confirm'>('idle');
  const [manualWordsError, setManualWordsError] = useState('');
  const [logTypeFilter, setLogTypeFilter] = useState<'all' | 'reading' | 'listening'>('all');
  const [logsExpanded, setLogsExpanded] = useState(false);
  const [chartMode, setChartMode] = useState<'14d' | '90d'>('14d');
  const [selectedBarIndex, setSelectedBarIndex] = useState<number>(13);
  const [selectedHeatIdx, setSelectedHeatIdx] = useState<number>(90);

  const ieltsConfig = state.profile.ieltsConfig ?? createDefaultIeltsConfig();
  const ability = useMemo(() => getLanguageAbilitySnapshot(state), [state]);
  const completedBooks = getCompletedBooksCount(state.books);
  const karenPct = Math.min(100, Math.round((completedBooks / KAREN_BOOK_BENCHMARK) * 100));

  const totals = getTotalMinutes(state.logs);
  const effectiveHours = totals.effectiveTotal / 60;
  const maxMilestone = HOUR_MILESTONES[HOUR_MILESTONES.length - 1].hours;
  const nextMilestone = HOUR_MILESTONES.find((m) => effectiveHours < m.hours) ?? null;

  const totalWords = getTotalWords(state.books, state.profile.manualWords);
  const chartData = useMemo(() => getLast14DaysChartData(state.logs), [state.logs]);
  const heatmap = useMemo(() => getLast91DaysHeatmapData(state.logs), [state.logs]);

  const maxDailyMins = Math.max(40, ...chartData.map((d) => d.totalMinutes));
  const selectedDay = chartData[selectedBarIndex] ?? chartData[chartData.length - 1];
  const selectedHeatDay = heatmap.days[selectedHeatIdx] ?? heatmap.days[heatmap.days.length - 1];

  // 将 91 天切成 13 列（每周一列 7 天）
  const heatColumns = useMemo(() => {
    const cols: { index: number; day: HeatmapDayDatum }[][] = [];
    for (let c = 0; c < 13; c += 1) {
      const col: { index: number; day: HeatmapDayDatum }[] = [];
      for (let r = 0; r < 7; r += 1) {
        const idx = c * 7 + r;
        if (heatmap.days[idx]) {
          col.push({ index: idx, day: heatmap.days[idx] });
        }
      }
      cols.push(col);
    }
    return cols;
  }, [heatmap.days]);

  const topicDist = getTopicDistribution(state.books, state.customTopics);
  const maxTopicWords = Math.max(1000, ...topicDist.map((t) => t.effectiveWords));

  const manualWordsParsed = parseManualWordsDraft(manualWordsInput);

  const resetManualWordsFlow = () => {
    setManualWordsInput('');
    setManualWordsError('');
    setManualStep('idle');
  };

  const handleManualWordsNext = (e: React.FormEvent) => {
    e.preventDefault();
    const res = parseManualWordsDraft(manualWordsInput);
    if (!res.ok) {
      setManualWordsError(res.error);
      return;
    }
    setManualWordsError('');
    setManualStep('confirm');
  };

  const handleManualWordsConfirm = () => {
    const res = parseManualWordsDraft(manualWordsInput);
    if (!res.ok) {
      setManualWordsError(res.error);
      setManualStep('input');
      return;
    }
    const delta = res.value;
    onAddManualWords(delta);
    resetManualWordsFlow();
    notify({
      message: `已增加 ${delta} 词`,
      action: {
        label: '撤销',
        onAction: () => {
          onAddManualWords(-delta);
          notify({ message: `已撤销，词数已恢复（-${delta} 词）`, durationMs: 2400 });
        },
      },
    });
  };

  const filteredLogs = useMemo(
    () => (logTypeFilter === 'all' ? state.logs : state.logs.filter((log) => log.type === logTypeFilter)),
    [state.logs, logTypeFilter]
  );
  const visibleLogs = logsExpanded ? filteredLogs : filteredLogs.slice(0, 10);

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="editorial-eyebrow">COMPOUND PROGRESS</div>
          <h1 className="page-title mt-0.5">复利进度</h1>
        </div>
        {!ieltsConfig.enabled && (
          <button
            type="button"
            onClick={() => onUpdateIeltsConfig({ enabled: true })}
            className="h-8 px-3 rounded-full text-xs font-medium inline-flex items-center gap-1.5 editorial-subtle cursor-pointer hover:opacity-85"
            style={{ color: 'var(--accent-ocean)' }}
          >
            <Eye className="w-3.5 h-3.5" />
            <span>显示雅思能力映射</span>
          </button>
        )}
      </header>

      {/* 4 张编辑部大衬线核心 KPI 卡片 */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <button
          type="button"
          onClick={onOpenCalibration}
          className="editorial-card p-5 text-left flex flex-col justify-between gap-3 cursor-pointer hover:-translate-y-[1px]"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              官方能力蓝思
            </span>
            <span
              className="w-7 h-7 rounded-xl inline-flex items-center justify-center shrink-0"
              style={{ backgroundColor: 'var(--accent-ocean-soft)', color: 'var(--accent-ocean)' }}
            >
              <Compass className="w-3.5 h-3.5" />
            </span>
          </div>
          <div>
            <div className="flex items-baseline gap-1.5">
              <span className="font-editorial tabular-nums text-[28px] sm:text-[32px] font-semibold leading-none tracking-tight">
                {ability.abilityLexile}L
              </span>
              <span className="text-xs font-mono-num font-bold" style={{ color: 'var(--accent-ocean)' }}>
                {ability.cefr}
              </span>
            </div>
            <div className="text-[11px] mt-1.5 font-mono-num" style={{ color: 'var(--text-tertiary)' }}>
              通畅 {ability.fluentRange.min}–{ability.fluentRange.max}L
            </div>
          </div>
        </button>

        <div className="editorial-card p-5 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              读完原版书
            </span>
            <span
              className="w-7 h-7 rounded-xl inline-flex items-center justify-center shrink-0"
              style={{ backgroundColor: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald)' }}
            >
              <BookCheck className="w-3.5 h-3.5" />
            </span>
          </div>
          <div>
            <div className="flex items-baseline gap-1">
              <span className="font-editorial tabular-nums text-[28px] sm:text-[32px] font-semibold leading-none tracking-tight">
                {completedBooks}
              </span>
              <span className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
                本
              </span>
            </div>
            <div className="text-[11px] mt-1.5" style={{ color: 'var(--text-tertiary)' }}>
              Karen 参考 {completedBooks}/{KAREN_BOOK_BENCHMARK} ({karenPct}%)
            </div>
          </div>
        </div>

        <div className="editorial-card p-5 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              有效听读时长
            </span>
            <span
              className="w-7 h-7 rounded-xl inline-flex items-center justify-center shrink-0"
              style={{ backgroundColor: 'var(--accent-gold-soft)', color: 'var(--accent-gold)' }}
            >
              <Clock className="w-3.5 h-3.5" />
            </span>
          </div>
          <div>
            <div className="flex items-baseline gap-1">
              <span className="font-editorial tabular-nums text-[28px] sm:text-[32px] font-semibold leading-none tracking-tight">
                {formatHoursOneDecimal(totals.effectiveTotal)}
              </span>
              <span className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
                有效h
              </span>
            </div>
            <div className="text-[11px] mt-1.5 font-mono-num" style={{ color: 'var(--text-tertiary)' }}>
              读 {formatHoursOneDecimal(totals.reading)}h · 听 {formatHoursOneDecimal(totals.listening)}h
            </div>
          </div>
        </div>

        <div className="editorial-card p-5 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              累计阅读词数
            </span>
            <span
              className="w-7 h-7 rounded-xl inline-flex items-center justify-center shrink-0"
              style={{ backgroundColor: 'var(--accent-ocean-soft)', color: 'var(--accent-ocean)' }}
            >
              <Type className="w-3.5 h-3.5" />
            </span>
          </div>
          <div>
            <div className="font-editorial tabular-nums text-[28px] sm:text-[32px] font-semibold leading-none tracking-tight">
              {formatWordsCompact(totalWords)}
            </div>
            {manualStep === 'input' && (
              <form onSubmit={handleManualWordsNext} className="space-y-1.5 mt-2" noValidate>
                <div className="flex items-center gap-1">
                  <input
                    type="text"
                    inputMode="numeric"
                    value={manualWordsInput}
                    onChange={(e) => {
                      setManualWordsInput(e.target.value);
                      if (manualWordsError) setManualWordsError('');
                    }}
                    placeholder="输入词数，如 1200"
                    aria-label="补录词数"
                    aria-invalid={Boolean(manualWordsError)}
                    className="flex-1 min-w-0 h-7 px-2 rounded-full text-xs font-mono-num editorial-subtle focus:outline-none"
                    style={manualWordsError ? { border: '1px solid var(--accent-rose)' } : undefined}
                    autoFocus
                  />
                  <button
                    type="submit"
                    className="h-7 px-2.5 rounded-full text-[11px] font-semibold cursor-pointer shrink-0"
                    style={{ backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }}
                  >
                    下一步
                  </button>
                  <button
                    type="button"
                    onClick={resetManualWordsFlow}
                    className="h-7 px-2 rounded-full text-[11px] font-medium editorial-subtle cursor-pointer shrink-0"
                  >
                    取消
                  </button>
                </div>
                {manualWordsError && (
                  <div className="text-[11px]" role="alert" style={{ color: 'var(--accent-rose)' }}>
                    {manualWordsError}
                  </div>
                )}
              </form>
            )}

            {manualStep === 'confirm' && manualWordsParsed.ok && (
              <div className="mt-2 space-y-1.5">
                <div className="text-[11px] font-mono-num" style={{ color: 'var(--text-secondary)' }}>
                  当前 {formatWordsCompact(totalWords)} → 新增后{' '}
                  <strong style={{ color: 'var(--text-primary)' }}>
                    {formatWordsCompact(totalWords + manualWordsParsed.value)}
                  </strong>
                  （+{manualWordsParsed.value} 词）
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    onClick={handleManualWordsConfirm}
                    className="h-7 px-2.5 rounded-full text-[11px] font-semibold cursor-pointer"
                    style={{ backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }}
                  >
                    确认增加
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setManualStep('input');
                      setManualWordsError('');
                    }}
                    className="h-7 px-2 rounded-full text-[11px] font-medium editorial-subtle cursor-pointer"
                  >
                    返回修改
                  </button>
                  <button
                    type="button"
                    onClick={resetManualWordsFlow}
                    className="h-7 px-2 rounded-full text-[11px] font-medium editorial-subtle cursor-pointer"
                  >
                    取消
                  </button>
                </div>
              </div>
            )}

            {manualStep === 'idle' && (
              <button
                type="button"
                onClick={() => {
                  setManualWordsError('');
                  setManualStep('input');
                }}
                className="text-[11px] mt-1.5 inline-flex items-center gap-0.5 cursor-pointer hover:underline"
                style={{ color: 'var(--accent-ocean)' }}
              >
                <Plus className="w-3 h-3" />
                <span>补录网站科普词数</span>
              </button>
            )}
          </div>
        </div>
      </section>

      {/* 实证复利有效小时里程碑轨道 */}
      <section className="editorial-card p-5 space-y-3.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="text-sm sm:text-base font-semibold tracking-tight">可理解输入实证里程碑</h2>
            <p className="text-xs mt-0.5" style={{ color: 'var(--text-tertiary)' }}>
              {nextMilestone
                ? `下一站「${nextMilestone.label}」· 还差 ${Math.max(0.1, nextMilestone.hours - effectiveHours).toFixed(1)} 有效小时`
                : '已超越 247h Mr. Tanaka 托业跃升线！'}
            </p>
          </div>
          <span className="font-mono-num text-xs font-semibold" style={{ color: 'var(--accent-gold)' }}>
            {formatHoursOneDecimal(totals.effectiveTotal)} / {maxMilestone} 有效h
          </span>
        </div>

        <div className="h-2.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--bg-subtle)' }}>
          <div
            className="h-full rounded-full transition-all duration-500"
            style={{
              width: `${Math.min(100, (effectiveHours / maxMilestone) * 100)}%`,
              background: 'linear-gradient(90deg, var(--accent-gold-bright), var(--accent-ocean))',
            }}
          />
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          {HOUR_MILESTONES.map((m) => {
            const reached = effectiveHours >= m.hours;
            const isNext = !reached && nextMilestone?.hours === m.hours;
            return (
              <div
                key={m.hours}
                className="p-3 rounded-2xl editorial-subtle transition-colors"
                style={
                  reached
                    ? {
                        backgroundColor: 'var(--accent-emerald-soft)',
                        borderColor: 'color-mix(in srgb, var(--accent-emerald) 26%, transparent)',
                      }
                    : isNext
                      ? {
                          borderColor: 'color-mix(in srgb, var(--accent-gold-bright) 48%, transparent)',
                        }
                      : undefined
                }
              >
                <div className="flex items-center justify-between gap-1">
                  <span
                    className="text-xs font-mono-num font-bold"
                    style={{
                      color: reached
                        ? 'var(--accent-emerald)'
                        : isNext
                          ? 'var(--accent-gold)'
                          : 'var(--text-primary)',
                    }}
                  >
                    {m.label}
                  </span>
                  <span
                    className="text-[10px] font-mono-num font-semibold"
                    style={{
                      color: reached
                        ? 'var(--accent-emerald)'
                        : isNext
                          ? 'var(--accent-gold)'
                          : 'var(--text-tertiary)',
                    }}
                  >
                    {reached ? '已达成' : isNext ? '冲刺中' : `${Math.min(100, Math.round((effectiveHours / m.hours) * 100))}%`}
                  </span>
                </div>
                <p className="text-[11px] mt-1 leading-snug" style={{ color: 'var(--text-secondary)' }}>
                  {m.detail}
                </p>
              </div>
            );
          })}
        </div>
      </section>

      {/* 可隐藏的「自由阅读 → 雅思与蓝思联动映射」专属卡片 */}
      {ieltsConfig.enabled && (
        <IeltsMappingCard
          logs={state.logs}
          ability={ability}
          dailyGoalTotalMin={state.profile.dailyReadGoalMin + state.profile.dailyListenGoalMin}
          config={ieltsConfig}
          onUpdateConfig={onUpdateIeltsConfig}
          onSyncDailyGoal={onSyncDailyGoal}
        />
      )}

      {/* 双可视化图表：支持 14 天柱状图 | 90 天无压热力图切换 + 主题窄读分布 */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-7 editorial-card p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-sm sm:text-base font-semibold tracking-tight">
                {chartMode === '14d' ? '近 14 天听读趋势' : '近 90 天无压足迹'}
              </h2>
              <p className="text-xs mt-0.5 font-mono-num" style={{ color: 'var(--text-secondary)' }}>
                {chartMode === '14d'
                  ? `${selectedDay.date}：读 ${selectedDay.readingMinutes}m · 听 ${selectedDay.listeningMinutes}m`
                  : `${selectedHeatDay.date}：共 ${selectedHeatDay.totalMinutes}m（读 ${selectedHeatDay.readingMinutes}m · 听 ${selectedHeatDay.listeningMinutes}m）`}
              </p>
            </div>

            <div className="inline-flex p-0.5 rounded-full editorial-subtle text-[11px]">
              <button
                type="button"
                onClick={() => setChartMode('14d')}
                className="px-2.5 py-1 rounded-full font-semibold cursor-pointer transition-all"
                style={
                  chartMode === '14d'
                    ? { backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }
                    : { color: 'var(--text-secondary)' }
                }
              >
                近 14 天
              </button>
              <button
                type="button"
                onClick={() => setChartMode('90d')}
                className="px-2.5 py-1 rounded-full font-semibold cursor-pointer transition-all"
                style={
                  chartMode === '90d'
                    ? { backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }
                    : { color: 'var(--text-secondary)' }
                }
              >
                90 天足迹
              </button>
            </div>
          </div>

          {chartMode === '14d' ? (
            <div className="relative pt-4">
              <div
                className="absolute inset-x-0 border-t border-dashed pointer-events-none flex justify-end"
                style={{
                  bottom: `${Math.min(92, (30 / maxDailyMins) * 136) + 28}px`,
                  borderColor: 'var(--border-hairline)',
                }}
              >
                <span
                  className="text-[10px] font-mono-num px-1 -mt-2.5"
                  style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-tertiary)' }}
                >
                  30m
                </span>
              </div>

              <div className="grid grid-cols-14 gap-1.5 items-end h-[182px]">
                {chartData.map((d, idx) => {
                  const readH = Math.round((d.readingMinutes / maxDailyMins) * 136);
                  const listenH = Math.round((d.listeningMinutes / maxDailyMins) * 136);
                  const isSelected = idx === selectedBarIndex;

                  return (
                    <button
                      key={d.date}
                      type="button"
                      onClick={() => setSelectedBarIndex(idx)}
                      onMouseEnter={() => setSelectedBarIndex(idx)}
                      className="flex flex-col items-center justify-end h-full gap-1.5 cursor-pointer group"
                      aria-label={`${d.date} 阅读 ${d.readingMinutes} 分钟，听力 ${d.listeningMinutes} 分钟`}
                    >
                      <span
                        className="text-[9.5px] font-mono-num font-semibold leading-none transition-opacity"
                        style={{
                          color: 'var(--text-primary)',
                          opacity: isSelected && d.totalMinutes > 0 ? 1 : 0,
                        }}
                      >
                        {d.totalMinutes > 0 ? `${d.totalMinutes}m` : '·'}
                      </span>
                      <div
                        className="w-full max-w-[18px] rounded-t-full flex flex-col justify-end overflow-hidden transition-all duration-200 group-hover:opacity-95"
                        style={{
                          height: `${Math.max(4, readH + listenH)}px`,
                          backgroundColor: d.totalMinutes === 0 ? 'var(--bg-subtle)' : 'transparent',
                          opacity: isSelected ? 1 : 0.62,
                        }}
                      >
                        {listenH > 0 && (
                          <div style={{ height: `${listenH}px`, backgroundColor: 'var(--accent-ocean)' }} />
                        )}
                        {readH > 0 && (
                          <div style={{ height: `${readH}px`, backgroundColor: 'var(--accent-gold-bright)' }} />
                        )}
                      </div>
                      <span
                        className="text-[10px] font-mono-num leading-none transition-colors"
                        style={{
                          color: isSelected ? 'var(--text-primary)' : 'var(--text-tertiary)',
                          fontWeight: isSelected ? 700 : 400,
                        }}
                      >
                        {idx % 2 === 1 || idx === 13 ? formatShortMonthDay(d.date) : ''}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="space-y-3 pt-1">
              {/* 13 列 x 7 行 纯净暖金琥珀单色热力图 */}
              <div className="grid grid-cols-13 gap-1.5">
                {heatColumns.map((col, cIdx) => (
                  <div key={cIdx} className="grid grid-rows-7 gap-1.5">
                    {col.map(({ index, day }) => {
                      const isSelected = index === selectedHeatIdx;
                      return (
                        <button
                          key={day.date}
                          type="button"
                          onClick={() => setSelectedHeatIdx(index)}
                          onMouseEnter={() => setSelectedHeatIdx(index)}
                          aria-label={`${day.date} 共 ${day.totalMinutes} 分钟`}
                          className="aspect-square w-full rounded-[5px] cursor-pointer transition-transform hover:scale-110"
                          style={{
                            backgroundColor: HEATMAP_LEVEL_COLORS[day.level],
                            boxShadow: isSelected
                              ? '0 0 0 2px var(--bg-surface), 0 0 0 3.5px var(--accent-gold)'
                              : 'none',
                            transform: isSelected ? 'scale(1.08)' : undefined,
                          }}
                        />
                      );
                    })}
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                <span>
                  近 90 天累计发光 <strong className="font-mono-num" style={{ color: 'var(--text-primary)' }}>{heatmap.activeDaysCount}</strong> 天 · 共{' '}
                  <strong className="font-mono-num" style={{ color: 'var(--text-primary)' }}>
                    {formatHoursOneDecimal(heatmap.totalMinutes91d)}h
                  </strong>
                </span>
                <div className="flex items-center gap-1">
                  <span>浅</span>
                  {([0, 1, 2, 3, 4] as const).map((lv) => (
                    <span
                      key={lv}
                      className="w-2.5 h-2.5 rounded-[3px] inline-block"
                      style={{ backgroundColor: HEATMAP_LEVEL_COLORS[lv] }}
                    />
                  ))}
                  <span>浓</span>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="lg:col-span-5 editorial-card p-5 space-y-3.5">
          <h2 className="text-sm sm:text-base font-semibold tracking-tight">科普主题窄读分布</h2>
          <div className="space-y-3">
            {topicDist.map((item) => {
              const barPct =
                item.effectiveWords > 0
                  ? Math.max(6, Math.round((item.effectiveWords / maxTopicWords) * 100))
                  : 0;
              return (
                <div key={item.key} className="flex items-center gap-3">
                  <TopicEmblem topic={item.key} size="sm" />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium">
                        {item.label}{' '}
                        <span className="font-mono-num" style={{ color: 'var(--text-tertiary)' }}>
                          ({item.doneBooks}/{item.totalBooks})
                        </span>
                      </span>
                      <span className="font-mono-num font-semibold" style={{ color: item.color }}>
                        {formatWordsCompact(item.effectiveWords)}
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--bg-subtle)' }}>
                      <div
                        className="h-full rounded-full transition-all duration-500"
                        style={{ width: `${barPct}%`, backgroundColor: item.color }}
                      />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* 历史流水明细默认折叠收起 */}
      {state.logs.length > 0 && (
        <section className="editorial-card overflow-hidden">
          <details className="lexi-details group">
            <summary className="px-5 py-3.5 flex items-center justify-between gap-2 text-xs sm:text-sm font-medium">
              <span className="inline-flex items-center gap-2">
                <ChevronDown
                  className="w-4 h-4 transition-transform group-open:rotate-180"
                  style={{ color: 'var(--text-tertiary)' }}
                />
                <span>查看历史听读明细</span>
              </span>
              <span className="font-mono-num text-xs" style={{ color: 'var(--text-tertiary)' }}>
                共 {state.logs.length} 条
              </span>
            </summary>
            <div className="px-5 pt-3 pb-4 border-t space-y-3" style={{ borderColor: 'var(--border-hairline)' }}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex p-0.5 rounded-full editorial-subtle text-[11px]">
                  {(
                    [
                      { id: 'all', label: '全部' },
                      { id: 'reading', label: '阅读' },
                      { id: 'listening', label: '听力' },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setLogTypeFilter(item.id);
                        setLogsExpanded(false);
                      }}
                      className="px-2.5 py-1 rounded-full font-semibold cursor-pointer transition-all"
                      style={
                        logTypeFilter === item.id
                          ? { backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }
                          : { color: 'var(--text-secondary)' }
                      }
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
                <span className="text-[11px] font-mono-num" style={{ color: 'var(--text-tertiary)' }}>
                  {logTypeFilter === 'all' ? `共 ${state.logs.length} 条` : `筛选 ${filteredLogs.length} / ${state.logs.length} 条`}
                </span>
              </div>

              {visibleLogs.length === 0 ? (
                <div className="py-4 text-center text-xs" style={{ color: 'var(--text-tertiary)' }}>
                  该类型暂无听读记录
                </div>
              ) : (
                <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                  {visibleLogs.map((log) => (
                    <div
                      key={log.id}
                      className="py-2.5 flex items-center justify-between gap-3 text-xs"
                      style={{ borderColor: 'var(--border-hairline)' }}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{
                            backgroundColor:
                              log.type === 'reading' ? 'var(--accent-gold-bright)' : 'var(--accent-ocean)',
                          }}
                        />
                        <span className="font-mono-num shrink-0" style={{ color: 'var(--text-tertiary)' }}>
                          {log.date}
                        </span>
                        <span className="truncate font-medium">
                          {log.titleSnapshot ?? (log.type === 'reading' ? '英文阅读' : '有声输入')}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {log.effectiveFactor !== undefined && log.effectiveFactor !== 1 && (
                          <span
                            className="px-1.5 py-0.5 rounded-full text-[10px] font-mono-num font-semibold"
                            style={{
                              backgroundColor:
                                log.effectiveFactor > 1
                                  ? 'var(--accent-gold-soft)'
                                  : log.effectiveFactor < 0.6
                                    ? 'var(--accent-amber-soft)'
                                    : 'var(--bg-subtle)',
                              color:
                                log.effectiveFactor > 1
                                  ? 'var(--accent-gold)'
                                  : log.effectiveFactor < 0.6
                                    ? 'var(--accent-amber)'
                                    : 'var(--text-tertiary)',
                            }}
                          >
                            ×{log.effectiveFactor}
                          </span>
                        )}
                        <span className="font-mono-num font-semibold">
                          +{log.durationMinutes}m {log.type === 'reading' ? '阅读' : '听力'}
                        </span>
                        <button
                          type="button"
                          onClick={() => onDeleteLog(log.id)}
                          className="p-1 rounded-full cursor-pointer opacity-60 hover:opacity-100"
                          style={{ color: 'var(--accent-rose)' }}
                          aria-label="删除此条记录"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {filteredLogs.length > 10 && (
                <div className="pt-1 text-center">
                  <button
                    type="button"
                    onClick={() => setLogsExpanded((v) => !v)}
                    className="text-xs font-semibold cursor-pointer hover:underline"
                    style={{ color: 'var(--accent-ocean)' }}
                  >
                    {logsExpanded ? '收起至最近 10 条' : `展开全部（共 ${filteredLogs.length} 条）`}
                  </button>
                </div>
              )}
            </div>
          </details>
        </section>
      )}
    </div>
  );
}
