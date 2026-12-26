import { useMemo, useRef, useState } from 'react';
import { BookCheck, ChevronDown, Clock, Compass, Eye, Plus, Trash2, Type } from 'lucide-react';
import { HOUR_MILESTONES, KAREN_BOOK_BENCHMARK } from '@/data/rulesAndMilestones';
import { useFeedback } from '@/shared/feedback/FeedbackProvider';
import { formatHoursOneDecimal, formatShortMonthDay, formatWordsCompact } from '@/lib/utils/dateUtils';
import { parseManualWordsDraft } from '@/lib/domain/formDrafts';
import {
  getCompletedBooksCount,
  getLanguageAbilitySnapshot,
  getLast14DaysChartData,
  getLast91DaysHeatmapData,
  getTopicDistribution,
  getTotalMinutes,
  getTotalWords,
  type HeatmapDayDatum,
} from '@/lib/domain/metrics';
import { createDefaultIeltsConfig } from '@/lib/domain/storage';
import type { IeltsProfileConfig, LexiScopeState } from '@/types/lexiscope';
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

function isCoarsePointer(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(pointer: coarse)').matches
    : false;
}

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
  const manualWordsInputRef = useRef<HTMLInputElement>(null);

  const ieltsConfig = state.profile.ieltsConfig ?? createDefaultIeltsConfig();
  const ability = useMemo(() => getLanguageAbilitySnapshot(state), [state]);
  const completedBooks = useMemo(() => getCompletedBooksCount(state.books), [state.books]);
  const karenPct = Math.min(100, Math.round((completedBooks / KAREN_BOOK_BENCHMARK) * 100));

  const totals = useMemo(() => getTotalMinutes(state.logs), [state.logs]);
  const effectiveHours = totals.effectiveTotal / 60;
  const maxMilestone = HOUR_MILESTONES[HOUR_MILESTONES.length - 1].hours;
  const nextMilestone = useMemo(
    () => HOUR_MILESTONES.find((m) => effectiveHours < m.hours) ?? null,
    [effectiveHours]
  );

  const totalWords = useMemo(
    () => getTotalWords(state.books, state.profile.manualWords),
    [state.books, state.profile.manualWords]
  );
  const chartData = useMemo(() => getLast14DaysChartData(state.logs), [state.logs]);
  const heatmap = useMemo(() => getLast91DaysHeatmapData(state.logs), [state.logs]);

  const maxDailyMins = useMemo(
    () => Math.max(40, ...chartData.map((d) => d.totalMinutes)),
    [chartData]
  );
  const selectedDay = chartData[selectedBarIndex] ?? chartData[chartData.length - 1];
  const selectedHeatDay = heatmap.days[selectedHeatIdx] ?? heatmap.days[heatmap.days.length - 1];

  // 稀疏 X 轴刻度索引，避免 390px 移动端日期拥挤重叠
  const chartAxisTicks = useMemo(() => {
    const indices = [0, 4, 9, chartData.length - 1];
    return indices
      .filter((i) => i >= 0 && i < chartData.length)
      .map((i) => ({ index: i, label: formatShortMonthDay(chartData[i].date) }));
  }, [chartData]);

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

  const topicDist = useMemo(
    () => getTopicDistribution(state.books, state.customTopics),
    [state.books, state.customTopics]
  );
  const maxTopicWords = useMemo(
    () => Math.max(1000, ...topicDist.map((t) => t.effectiveWords)),
    [topicDist]
  );

  const manualWordsParsed = useMemo(
    () => parseManualWordsDraft(manualWordsInput),
    [manualWordsInput]
  );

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
      manualWordsInputRef.current?.focus();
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
      window.requestAnimationFrame(() => manualWordsInputRef.current?.focus());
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

  const milestoneRatio = Math.max(0, Math.min(1, effectiveHours / maxMilestone));
  const coarsePointer = isCoarsePointer();

  return (
    <div className="space-y-5 sm:space-y-6">
      {/* 统一单行紧凑页头（零全大写英文 kicker） */}
      <header className="flex items-center justify-between gap-3">
        <div className="flex items-baseline gap-2.5 min-w-0">
          <h1 className="page-title shrink-0">复利进度</h1>
          <span
            className="text-xs sm:text-sm font-mono-num tabular-nums font-medium truncate"
            style={{ color: 'var(--text-tertiary)' }}
          >
            有效 {formatHoursOneDecimal(totals.effectiveTotal)}h · {completedBooks} 本
          </span>
        </div>
        {!ieltsConfig.enabled && (
          <button
            type="button"
            onClick={() => onUpdateIeltsConfig({ enabled: true })}
            className="h-8 px-3 rounded-full text-xs font-medium inline-flex items-center gap-1.5 editorial-subtle cursor-pointer hover:opacity-85 shrink-0 transition-opacity"
            style={{ color: 'var(--accent-ocean)' }}
          >
            <Eye className="w-3.5 h-3.5" aria-hidden="true" />
            <span>显示雅思映射</span>
          </button>
        )}
      </header>

      {/* 4 张清晰系统无衬线 tabular-nums 核心 KPI 卡片 */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <button
          type="button"
          onClick={onOpenCalibration}
          className="editorial-card p-4 sm:p-5 text-left flex flex-col justify-between gap-3 cursor-pointer hover:-translate-y-[1px]"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              官方能力蓝思
            </span>
            <span
              className="w-7 h-7 rounded-xl inline-flex items-center justify-center shrink-0"
              style={{ backgroundColor: 'var(--accent-ocean-soft)', color: 'var(--accent-ocean)' }}
              aria-hidden="true"
            >
              <Compass className="w-3.5 h-3.5" />
            </span>
          </div>
          <div>
            <div className="flex items-baseline gap-1.5">
              <span className="tabular-nums text-[26px] sm:text-[30px] font-bold leading-none tracking-tight">
                {ability.abilityLexile}L
              </span>
              <span className="text-xs font-mono-num font-bold" style={{ color: 'var(--accent-ocean)' }}>
                {ability.cefr}
              </span>
            </div>
            <div className="text-[11px] mt-1.5 font-mono-num tabular-nums" style={{ color: 'var(--text-tertiary)' }}>
              通畅 {ability.fluentRange.min}–{ability.fluentRange.max}L
            </div>
          </div>
        </button>

        <div className="editorial-card p-4 sm:p-5 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              读完原版书
            </span>
            <span
              className="w-7 h-7 rounded-xl inline-flex items-center justify-center shrink-0"
              style={{ backgroundColor: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald)' }}
              aria-hidden="true"
            >
              <BookCheck className="w-3.5 h-3.5" />
            </span>
          </div>
          <div>
            <div className="flex items-baseline gap-1">
              <span className="tabular-nums text-[26px] sm:text-[30px] font-bold leading-none tracking-tight">
                {completedBooks}
              </span>
              <span className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
                本
              </span>
            </div>
            <div className="text-[11px] mt-1.5 tabular-nums" style={{ color: 'var(--text-tertiary)' }}>
              Karen 参考 {completedBooks}/{KAREN_BOOK_BENCHMARK} ({karenPct}%)
            </div>
          </div>
        </div>

        <div className="editorial-card p-4 sm:p-5 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              有效听读时长
            </span>
            <span
              className="w-7 h-7 rounded-xl inline-flex items-center justify-center shrink-0"
              style={{ backgroundColor: 'var(--accent-gold-soft)', color: 'var(--accent-gold)' }}
              aria-hidden="true"
            >
              <Clock className="w-3.5 h-3.5" />
            </span>
          </div>
          <div>
            <div className="flex items-baseline gap-1">
              <span className="tabular-nums text-[26px] sm:text-[30px] font-bold leading-none tracking-tight">
                {formatHoursOneDecimal(totals.effectiveTotal)}
              </span>
              <span className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
                有效h
              </span>
            </div>
            <div className="text-[11px] mt-1.5 font-mono-num tabular-nums" style={{ color: 'var(--text-tertiary)' }}>
              读 {formatHoursOneDecimal(totals.reading)}h · 听 {formatHoursOneDecimal(totals.listening)}h
            </div>
          </div>
        </div>

        <div className="editorial-card p-4 sm:p-5 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              累计阅读词数
            </span>
            <span
              className="w-7 h-7 rounded-xl inline-flex items-center justify-center shrink-0"
              style={{ backgroundColor: 'var(--accent-ocean-soft)', color: 'var(--accent-ocean)' }}
              aria-hidden="true"
            >
              <Type className="w-3.5 h-3.5" />
            </span>
          </div>
          <div>
            <div className="tabular-nums text-[26px] sm:text-[30px] font-bold leading-none tracking-tight">
              {formatWordsCompact(totalWords)}
            </div>
            {manualStep === 'input' && (
              <form onSubmit={handleManualWordsNext} className="space-y-1.5 mt-2" noValidate>
                <div className="flex items-center gap-1">
                  <input
                    ref={manualWordsInputRef}
                    type="text"
                    name="manual-words"
                    inputMode="numeric"
                    value={manualWordsInput}
                    onChange={(e) => {
                      setManualWordsInput(e.target.value);
                      if (manualWordsError) setManualWordsError('');
                    }}
                    placeholder="如 1200"
                    aria-label="补录词数"
                    aria-invalid={Boolean(manualWordsError)}
                    className="flex-1 min-w-0 h-7 px-2 rounded-full text-xs font-mono-num tabular-nums editorial-subtle"
                    style={manualWordsError ? { border: '1px solid var(--accent-rose)' } : undefined}
                    autoFocus={!coarsePointer}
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
                <div className="text-[11px] font-mono-num tabular-nums" style={{ color: 'var(--text-secondary)' }}>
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
                <Plus className="w-3 h-3" aria-hidden="true" />
                <span>补录网站科普词数</span>
              </button>
            )}
          </div>
        </div>
      </section>

      {/* 实证复利有效小时里程碑轨道（无边框软底色扁平四宫格） */}
      <section className="editorial-card p-5 space-y-3.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="text-sm sm:text-base font-semibold tracking-tight">可理解输入实证里程碑</h2>
            <p className="text-xs mt-0.5 tabular-nums" style={{ color: 'var(--text-tertiary)' }}>
              {nextMilestone
                ? `下一站「${nextMilestone.label}」· 还差 ${Math.max(0.1, nextMilestone.hours - effectiveHours).toFixed(1)} 有效小时`
                : '已超越 247h Mr. Tanaka 托业跃升线！'}
            </p>
          </div>
          <span className="font-mono-num tabular-nums text-xs font-semibold" style={{ color: 'var(--accent-gold)' }}>
            {formatHoursOneDecimal(totals.effectiveTotal)} / {maxMilestone} 有效h
          </span>
        </div>

        <div className="h-2 w-full rounded-full overflow-hidden" style={{ backgroundColor: 'var(--bg-subtle)' }} aria-hidden="true">
          <div
            className="h-full w-full rounded-full origin-left transition-transform duration-500"
            style={{
              transform: `scaleX(${milestoneRatio})`,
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
                className="p-3 rounded-2xl transition-colors"
                style={{
                  backgroundColor: reached
                    ? 'var(--accent-emerald-soft)'
                    : isNext
                      ? 'var(--accent-gold-soft)'
                      : 'var(--bg-subtle)',
                }}
              >
                <div className="flex items-center justify-between gap-1">
                  <span
                    className="text-xs font-mono-num tabular-nums font-bold"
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
                    className="text-[10px] font-mono-num tabular-nums font-semibold"
                    style={{
                      color: reached
                        ? 'var(--accent-emerald)'
                        : isNext
                          ? 'var(--accent-gold)'
                          : 'var(--text-tertiary)',
                    }}
                  >
                    {reached
                      ? '已达成'
                      : isNext
                        ? '冲刺中'
                        : `${Math.min(100, Math.round((effectiveHours / m.hours) * 100))}%`}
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
          onOpenCalibration={onOpenCalibration}
        />
      )}

      {/* 双可视化图表：14 天柱状图 | 90 天热力图 + 主题窄读分布 */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-7 editorial-card p-5 space-y-4 min-w-0">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-semibold tracking-tight">
                {chartMode === '14d' ? '近 14 天听读趋势' : '近 90 天无压足迹'}
              </h2>
              <p className="text-xs mt-0.5 font-mono-num tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                {chartMode === '14d'
                  ? `${selectedDay.date}：读 ${selectedDay.readingMinutes}m · 听 ${selectedDay.listeningMinutes}m`
                  : `${selectedHeatDay.date}：共 ${selectedHeatDay.totalMinutes}m（读 ${selectedHeatDay.readingMinutes}m · 听 ${selectedHeatDay.listeningMinutes}m）`}
              </p>
            </div>

            <div className="inline-flex p-0.5 rounded-full editorial-subtle text-[11px] shrink-0">
              <button
                type="button"
                aria-pressed={chartMode === '14d'}
                onClick={() => setChartMode('14d')}
                className="px-2.5 py-1 rounded-full font-semibold cursor-pointer transition-colors"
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
                aria-pressed={chartMode === '90d'}
                onClick={() => setChartMode('90d')}
                className="px-2.5 py-1 rounded-full font-semibold cursor-pointer transition-colors"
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
            <div className="space-y-2 pt-3 min-w-0">
              <div className="relative">
                <div
                  className="absolute inset-x-0 border-t border-dashed pointer-events-none flex justify-end"
                  style={{
                    bottom: `${Math.min(108, Math.round((30 / maxDailyMins) * 136))}px`,
                    borderColor: 'var(--border-hairline)',
                  }}
                >
                  <span
                    className="text-[10px] font-mono-num tabular-nums px-1 -mt-2.5"
                    style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-tertiary)' }}
                  >
                    30m
                  </span>
                </div>

                <div className="grid grid-cols-14 gap-1 sm:gap-1.5 items-end h-[160px]">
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
                        className="flex flex-col items-center justify-end h-full gap-1 cursor-pointer group min-w-0"
                        aria-label={`${d.date} 阅读 ${d.readingMinutes} 分钟，听力 ${d.listeningMinutes} 分钟`}
                      >
                        <span
                          className="text-[9.5px] font-mono-num tabular-nums font-semibold leading-none whitespace-nowrap transition-opacity"
                          style={{
                            color: 'var(--text-primary)',
                            opacity: isSelected && d.totalMinutes > 0 ? 1 : 0,
                          }}
                        >
                          {d.totalMinutes > 0 ? `${d.totalMinutes}m` : ''}
                        </span>
                        <div
                          className="w-full max-w-[16px] sm:max-w-[18px] rounded-t-full flex flex-col justify-end overflow-hidden transition-opacity duration-200 group-hover:opacity-95"
                          style={{
                            height: `${Math.max(4, readH + listenH)}px`,
                            backgroundColor: d.totalMinutes === 0 ? 'var(--bg-subtle)' : 'transparent',
                            opacity: isSelected ? 1 : 0.65,
                          }}
                        >
                          {listenH > 0 && (
                            <div style={{ height: `${listenH}px`, backgroundColor: 'var(--accent-ocean)' }} />
                          )}
                          {readH > 0 && (
                            <div style={{ height: `${readH}px`, backgroundColor: 'var(--accent-gold-bright)' }} />
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 稀疏 X 轴刻度：390px 下永不拥挤或溢出 */}
              <div
                className="flex items-center justify-between text-[10px] font-mono-num tabular-nums px-0.5"
                style={{ color: 'var(--text-tertiary)' }}
              >
                {chartAxisTicks.map((tick) => (
                  <span
                    key={tick.index}
                    className="whitespace-nowrap"
                    style={{
                      color:
                        selectedBarIndex === tick.index
                          ? 'var(--text-primary)'
                          : 'var(--text-tertiary)',
                      fontWeight: selectedBarIndex === tick.index ? 600 : 400,
                    }}
                  >
                    {tick.label}
                  </span>
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-3 pt-1 min-w-0">
              {/* 13 列 x 7 行 纯净暖金琥珀单色热力图 */}
              <div className="grid grid-cols-13 gap-1 sm:gap-1.5">
                {heatColumns.map((col, cIdx) => (
                  <div key={cIdx} className="grid grid-rows-7 gap-1 sm:gap-1.5">
                    {col.map(({ index, day }) => {
                      const isSelected = index === selectedHeatIdx;
                      return (
                        <button
                          key={day.date}
                          type="button"
                          onClick={() => setSelectedHeatIdx(index)}
                          onMouseEnter={() => setSelectedHeatIdx(index)}
                          aria-label={`${day.date} 共 ${day.totalMinutes} 分钟`}
                          className="aspect-square w-full rounded-[4px] sm:rounded-[5px] cursor-pointer transition-transform hover:scale-110"
                          style={{
                            backgroundColor: HEATMAP_LEVEL_COLORS[day.level],
                            boxShadow: isSelected
                              ? '0 0 0 1.5px var(--bg-surface), 0 0 0 3px var(--accent-gold)'
                              : 'none',
                            transform: isSelected ? 'scale(1.06)' : undefined,
                          }}
                        />
                      );
                    })}
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                <span className="tabular-nums">
                  近 90 天累计发光{' '}
                  <strong className="font-mono-num" style={{ color: 'var(--text-primary)' }}>
                    {heatmap.activeDaysCount}
                  </strong>{' '}
                  天 · 共{' '}
                  <strong className="font-mono-num" style={{ color: 'var(--text-primary)' }}>
                    {formatHoursOneDecimal(heatmap.totalMinutes91d)}h
                  </strong>
                </span>
                <div className="flex items-center gap-1 shrink-0">
                  <span>浅</span>
                  {([0, 1, 2, 3, 4] as const).map((lv) => (
                    <span
                      key={lv}
                      className="w-2.5 h-2.5 rounded-[3px] inline-block"
                      style={{ backgroundColor: HEATMAP_LEVEL_COLORS[lv] }}
                      aria-hidden="true"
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
              const barRatio =
                item.effectiveWords > 0
                  ? Math.max(0.06, Math.min(1, item.effectiveWords / maxTopicWords))
                  : 0;
              return (
                <div key={item.key} className="flex items-center gap-3">
                  <TopicEmblem topic={item.key} size="sm" />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center justify-between text-xs gap-2">
                      <span className="font-medium truncate">
                        {item.label}{' '}
                        <span className="font-mono-num tabular-nums" style={{ color: 'var(--text-tertiary)' }}>
                          ({item.doneBooks}/{item.totalBooks})
                        </span>
                      </span>
                      <span className="font-mono-num tabular-nums font-semibold shrink-0" style={{ color: item.color }}>
                        {formatWordsCompact(item.effectiveWords)}
                      </span>
                    </div>
                    <div
                      className="h-1.5 w-full rounded-full overflow-hidden"
                      style={{ backgroundColor: 'var(--bg-subtle)' }}
                      aria-hidden="true"
                    >
                      <div
                        className="h-full w-full rounded-full origin-left transition-transform duration-500"
                        style={{
                          transform: `scaleX(${barRatio})`,
                          backgroundColor: item.color,
                        }}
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
                  aria-hidden="true"
                />
                <span>查看历史听读明细</span>
              </span>
              <span className="font-mono-num tabular-nums text-xs" style={{ color: 'var(--text-tertiary)' }}>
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
                      aria-pressed={logTypeFilter === item.id}
                      onClick={() => {
                        setLogTypeFilter(item.id);
                        setLogsExpanded(false);
                      }}
                      className="px-2.5 py-1 rounded-full font-semibold cursor-pointer transition-colors"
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
                <span className="text-[11px] font-mono-num tabular-nums" style={{ color: 'var(--text-tertiary)' }}>
                  {logTypeFilter === 'all'
                    ? `共 ${state.logs.length} 条`
                    : `筛选 ${filteredLogs.length} / ${state.logs.length} 条`}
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
                          aria-hidden="true"
                        />
                        <span className="font-mono-num tabular-nums shrink-0" style={{ color: 'var(--text-tertiary)' }}>
                          {log.date}
                        </span>
                        <span className="truncate font-medium">
                          {log.titleSnapshot ?? (log.type === 'reading' ? '英文阅读' : '有声输入')}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {log.effectiveFactor !== undefined && log.effectiveFactor !== 1 && (
                          <span
                            className="px-1.5 py-0.5 rounded-full text-[10px] font-mono-num tabular-nums font-semibold"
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
                                    : 'var(--text-secondary)',
                            }}
                          >
                            ×{log.effectiveFactor}
                          </span>
                        )}
                        <span className="font-mono-num tabular-nums font-semibold">
                          +{log.durationMinutes}m {log.type === 'reading' ? '阅读' : '听力'}
                        </span>
                        <button
                          type="button"
                          onClick={() => onDeleteLog(log.id)}
                          className="relative before:content-[''] before:absolute before:-inset-1.5 p-1 rounded-full cursor-pointer transition-colors hover:bg-[var(--accent-rose-soft)]"
                          style={{ color: 'var(--accent-rose)' }}
                          aria-label="删除此条记录"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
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
