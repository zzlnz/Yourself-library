import { useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  Compass,
  EyeOff,
  Flag,
  GraduationCap,
  Sparkles,
} from 'lucide-react';
import {
  getEffectiveHoursFromLogs,
  planHoursForTargetIelts,
  predictIeltsFromEffectiveHours,
} from '@/lib/domain/ieltsEngine';
import { parsePlanDailyMinutesDraft, splitDailyGoalMinutes } from '@/lib/domain/formDrafts';
import type { IeltsCalcMode, IeltsProfileConfig, InputLog, LanguageAbilitySnapshot } from '@/types/lexiscope';

interface IeltsMappingCardProps {
  logs: InputLog[];
  ability: LanguageAbilitySnapshot;
  dailyGoalTotalMin: number;
  config: IeltsProfileConfig;
  onUpdateConfig: (patch: Partial<IeltsProfileConfig>) => void;
  onSyncDailyGoal: (dailyTotalMin: number) => void;
  onOpenCalibration?: () => void;
}

const TARGET_OPTIONS = [3.5, 4.0, 4.5, 5.0, 5.5, 6.0, 6.5, 7.0, 7.5, 8.0, 8.5, 9.0];

export function IeltsMappingCard({
  logs,
  ability,
  dailyGoalTotalMin,
  config,
  onUpdateConfig,
  onSyncDailyGoal,
  onOpenCalibration,
}: IeltsMappingCardProps) {
  const initialPlanMin = splitDailyGoalMinutes(Math.max(30, dailyGoalTotalMin)).totalMin;
  const [planDailyDraft, setPlanDailyDraft] = useState(String(initialPlanMin));
  const [planDailyMin, setPlanDailyMin] = useState(initialPlanMin);
  const [planError, setPlanError] = useState('');
  const [syncTip, setSyncTip] = useState(false);
  const planInputRef = useRef<HTMLInputElement>(null);
  const useObservedFactor = config.countObservedFactor ?? true;
  const dailyGoalSplit = splitDailyGoalMinutes(planDailyMin);

  const hourStats = useMemo(
    () => getEffectiveHoursFromLogs(logs, config.anchorTimestamp),
    [logs, config.anchorTimestamp]
  );

  const prediction = useMemo(
    () =>
      predictIeltsFromEffectiveHours({
        currentIelts: config.baselineIelts,
        effectiveHours: hourStats.effectiveHours,
        rawHours: hourStats.rawHours,
        mode: config.mode,
      }),
    [config.baselineIelts, config.mode, hourStats.effectiveHours, hourStats.rawHours]
  );

  const safeTarget = Math.max(Math.min(9.0, prediction.predictedIeltsBand + 0.5), config.targetIelts);
  const effectiveMultiplier =
    useObservedFactor && hourStats.countedLogs > 0 ? hourStats.averageFactor : 1.0;

  const plan = useMemo(
    () =>
      planHoursForTargetIelts({
        currentIelts: prediction.predictedIeltsExact,
        targetIelts: safeTarget,
        dailyMinutes: planDailyMin,
        mode: config.mode,
        qualityMultiplier: effectiveMultiplier,
      }),
    [prediction.predictedIeltsExact, safeTarget, planDailyMin, config.mode, effectiveMultiplier]
  );

  const anchorDateLabel =
    config.anchorTimestamp > 0
      ? new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'short', day: 'numeric' }).format(
          new Date(config.anchorTimestamp)
        )
      : null;

  const handleModeChange = (mode: IeltsCalcMode) => {
    onUpdateConfig({ mode });
  };

  const commitPlanDraft = (): number | null => {
    const res = parsePlanDailyMinutesDraft(planDailyDraft);
    if (!res.ok) {
      setPlanError(res.error);
      return null;
    }
    setPlanError('');
    setPlanDailyDraft(String(res.value));
    setPlanDailyMin(res.value);
    return res.value;
  };

  const handlePlanDraftChange = (raw: string) => {
    setPlanDailyDraft(raw);
    setSyncTip(false);
    if (planError) setPlanError('');
    const res = parsePlanDailyMinutesDraft(raw);
    if (res.ok) {
      setPlanDailyMin(res.value);
    }
  };

  const handlePlanShortcut = (minutes: number) => {
    setPlanDailyDraft(String(minutes));
    setPlanDailyMin(minutes);
    setPlanError('');
    setSyncTip(false);
  };

  const handleSyncGoal = () => {
    const value = commitPlanDraft();
    if (value === null) {
      planInputRef.current?.focus();
      return;
    }
    onSyncDailyGoal(value);
    setSyncTip(true);
    window.setTimeout(() => setSyncTip(false), 2000);
  };

  const bandProgressRatio = Math.max(0, Math.min(1, prediction.currentBandProgressPct / 100));

  return (
    <section className="editorial-card p-5 sm:p-6 space-y-5">
      {/* 顶栏：标题 + 双模式切换 + 可点击校准入口 + 隐藏按钮 */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-0.5 min-w-0">
          <div className="flex items-center gap-2">
            <GraduationCap className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-ocean)' }} aria-hidden="true" />
            <h2 className="text-sm sm:text-base font-semibold tracking-tight">
              自由阅读 → 雅思与蓝思联动映射
            </h2>
          </div>
          <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
            以有效听读小时估算复利产出，自动推高选书甜区
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex p-0.5 rounded-full editorial-subtle text-[11px]">
            <button
              type="button"
              aria-pressed={config.mode === 'overall'}
              onClick={() => handleModeChange('overall')}
              className="px-2.5 py-1 rounded-full font-semibold cursor-pointer transition-colors"
              style={
                config.mode === 'overall'
                  ? { backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }
                  : { color: 'var(--text-secondary)' }
              }
            >
              雅思四科总分
            </button>
            <button
              type="button"
              aria-pressed={config.mode === 'lr_only'}
              onClick={() => handleModeChange('lr_only')}
              className="px-2.5 py-1 rounded-full font-semibold cursor-pointer transition-colors"
              style={
                config.mode === 'lr_only'
                  ? { backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }
                  : { color: 'var(--text-secondary)' }
              }
            >
              仅听读单项
            </button>
          </div>

          {onOpenCalibration && (
            <button
              type="button"
              onClick={onOpenCalibration}
              className="btn-ghost-action"
              style={{ color: 'var(--accent-ocean)' }}
            >
              <span>校准能力 →</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => onUpdateConfig({ enabled: false })}
            title="隐藏雅思映射卡片（隐藏后仍以官方蓝思与 FVR 甜区统一驱动全站）"
            aria-label="隐藏雅思映射卡片"
            className="relative before:content-[''] before:absolute before:-inset-1 w-8 h-8 rounded-full inline-flex items-center justify-center cursor-pointer transition-opacity hover:opacity-85"
            style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
          >
            <EyeOff className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* 核心双栏仪表：无内层边框软底色扁平布局 */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        <div
          className="lg:col-span-7 p-4 rounded-2xl space-y-3.5"
          style={{ backgroundColor: 'var(--bg-subtle)' }}
        >
          <div>
            <div className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
              {config.mode === 'lr_only' ? '听读单项估算（FVR 理论模型）' : '雅思四科总分估算'}
              {anchorDateLabel ? ` · 自 ${anchorDateLabel} 起算` : ''}
            </div>
            <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1.5 mt-1.5">
              <span className="tabular-nums text-[34px] sm:text-[40px] font-bold tracking-tight leading-none">
                {prediction.predictedIeltsExact.toFixed(2)}
              </span>
              <span
                className="px-2.5 py-0.5 rounded-full text-[11px] font-mono-num tabular-nums font-semibold"
                style={{ backgroundColor: 'var(--accent-gold-soft)', color: 'var(--accent-gold)' }}
              >
                Band {prediction.predictedIeltsBand.toFixed(1)}
              </span>
              {prediction.ieltsGain > 0 && (
                <span
                  className="text-xs font-mono-num tabular-nums font-semibold"
                  style={{ color: 'var(--accent-emerald)' }}
                >
                  +{prediction.ieltsGain.toFixed(2)}
                </span>
              )}
            </div>
          </div>

          {/* 距离下一 0.5 档进度条（GPU scaleX） */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span style={{ color: 'var(--text-secondary)' }}>
                {prediction.nextBandTarget
                  ? `迈向 ${prediction.nextBandTarget.toFixed(1)} 档`
                  : '已触达 9.0 满档！'}
              </span>
              <span className="font-mono-num tabular-nums font-semibold shrink-0" style={{ color: 'var(--accent-ocean)' }}>
                {prediction.nextBandTarget
                  ? `还差 ${prediction.hoursToNextBand} 有效小时 (${prediction.currentBandProgressPct}%)`
                  : '100%'}
              </span>
            </div>
            <div
              className="h-2 w-full rounded-full overflow-hidden"
              style={{ backgroundColor: 'var(--bg-surface)' }}
              aria-hidden="true"
            >
              <div
                className="h-full w-full rounded-full origin-left transition-transform duration-500"
                style={{
                  transform: `scaleX(${bandProgressRatio})`,
                  background: 'linear-gradient(90deg, var(--accent-gold-bright), var(--accent-ocean))',
                }}
              />
            </div>
          </div>

          <div className="space-y-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="inline-flex items-center gap-1.5">
                <Compass className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-ocean)' }} aria-hidden="true" />
                <span>
                  通畅阅读：
                  <strong className="font-mono-num tabular-nums" style={{ color: 'var(--accent-emerald)' }}>
                    {ability.fluentRange.min}–{ability.fluentRange.max}L
                  </strong>
                </span>
              </span>
              <span>
                黄金 i+1：
                <strong className="font-mono-num tabular-nums" style={{ color: 'var(--accent-gold)' }}>
                  {ability.iPlusOneRange.min}–{ability.iPlusOneRange.max}L
                </strong>
              </span>
            </div>
            <div className="pl-5 text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
              推荐阅读阶梯：{prediction.conduitStage}
            </div>
          </div>
        </div>

        {/* 右 5 列：2.7× 效率省时对比（无边框柔色块） */}
        <div
          className="lg:col-span-5 p-4 rounded-2xl flex flex-col justify-between gap-3"
          style={{ backgroundColor: 'var(--accent-emerald-soft)' }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold inline-flex items-center gap-1.5" style={{ color: 'var(--accent-emerald)' }}>
              <Sparkles className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>自由阅读 2.7× 复利红利</span>
            </span>
            <span className="text-[11px] font-mono-num tabular-nums" style={{ color: 'var(--text-secondary)' }}>
              均效 ×{hourStats.averageFactor.toFixed(2)}
            </span>
          </div>

          <div className="space-y-1">
            <div className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              相比传统课堂（0.27 vs 0.73 托业分/h），大约省下了
            </div>
            <div className="flex items-baseline gap-1.5" style={{ color: 'var(--accent-emerald)' }}>
              <span className="tabular-nums text-[30px] sm:text-[34px] font-bold tracking-tight leading-none">
                {prediction.savedHours.toFixed(1)}
              </span>
              <span className="text-xs font-medium">小时苦学</span>
            </div>
          </div>

          <div className="text-[11px] font-mono-num tabular-nums" style={{ color: 'var(--text-secondary)' }}>
            已累计有效 {prediction.effectiveHours.toFixed(1)}h ≈ 传统课堂{' '}
            <strong>{prediction.equivalentTraditionalHours.toFixed(1)}h</strong>
          </div>
        </div>
      </div>

      {/* 可展开的反向路线规划模拟器（发丝分隔线扁平展开，无套娃边框） */}
      <details
        className="lexi-details group border-t pt-3.5"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <summary className="py-1 flex flex-wrap items-center justify-between gap-2 text-xs sm:text-sm font-medium">
          <span className="inline-flex items-center gap-2">
            <ChevronDown
              className="w-4 h-4 transition-transform group-open:rotate-180"
              style={{ color: 'var(--text-tertiary)' }}
              aria-hidden="true"
            />
            <Flag className="w-3.5 h-3.5" style={{ color: 'var(--accent-gold)' }} aria-hidden="true" />
            <span>反向路线规划器：到目标 Band {safeTarget.toFixed(1)} 需要多久？</span>
          </span>
          <span className="font-mono-num tabular-nums text-xs" style={{ color: 'var(--text-tertiary)' }}>
            每天 {planDailyMin}m · 约 {plan.estimatedMonths} 个月（{plan.requiredEffectiveHours} 有效小时）
          </span>
        </summary>

        <div className="pt-3.5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="block space-y-1">
              <span className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                目标雅思分
              </span>
              <select
                name="target-ielts"
                value={safeTarget}
                onChange={(e) => onUpdateConfig({ targetIelts: Number(e.target.value) })}
                className="w-full h-9 px-3 rounded-xl text-xs font-mono-num tabular-nums editorial-subtle"
              >
                {TARGET_OPTIONS.filter((b) => b > prediction.predictedIeltsExact).map((b) => (
                  <option key={b} value={b}>
                    Band {b.toFixed(1)}
                  </option>
                ))}
              </select>
            </label>

            <div className="block space-y-1">
              <label className="block space-y-1">
                <span className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  每日计划投入（15–240 分钟）
                </span>
                <div className="flex items-center gap-1.5">
                  <input
                    ref={planInputRef}
                    type="text"
                    name="plan-daily-minutes"
                    inputMode="numeric"
                    value={planDailyDraft}
                    onChange={(e) => handlePlanDraftChange(e.target.value)}
                    onBlur={() => {
                      commitPlanDraft();
                    }}
                    aria-label="每日计划投入分钟数"
                    aria-invalid={Boolean(planError)}
                    className="w-20 h-9 px-2.5 rounded-xl text-xs font-mono-num tabular-nums editorial-subtle"
                    style={planError ? { border: '1px solid var(--accent-rose)' } : undefined}
                  />
                  <div className="flex items-center gap-1">
                    {[30, 60, 90].map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => handlePlanShortcut(m)}
                        className="h-8 px-2 rounded-lg text-[11px] font-mono-num tabular-nums cursor-pointer transition-colors"
                        style={
                          planDailyMin === m
                            ? { backgroundColor: 'var(--text-primary)', color: 'var(--bg-surface)' }
                            : { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }
                        }
                      >
                        {m}m
                      </button>
                    ))}
                  </div>
                </div>
              </label>
              {planError && (
                <div className="text-[11px]" role="alert" style={{ color: 'var(--accent-rose)' }}>
                  {planError}
                </div>
              )}
            </div>

            <div className="flex flex-col justify-end gap-1.5">
              <div className="text-[11px] font-mono-num tabular-nums" style={{ color: 'var(--text-tertiary)' }}>
                同步后：阅读 {dailyGoalSplit.readMin}m + 听力 {dailyGoalSplit.listenMin}m
              </div>
              <button
                type="button"
                onClick={handleSyncGoal}
                className="h-9 px-3 rounded-xl text-xs font-semibold cursor-pointer transition-opacity hover:opacity-90"
                style={{ backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }}
              >
                {syncTip ? '已同步为今日轻目标 ✓' : `将 ${planDailyMin}m 同步为每日轻目标`}
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="font-mono-num tabular-nums" style={{ color: 'var(--text-secondary)' }}>
              总需有效 <strong>{plan.requiredEffectiveHours}h</strong>（折合原始{' '}
              <strong>{plan.requiredRawHours}h</strong> · 约{' '}
              <strong>
                {plan.estimatedDays} 天 / {plan.estimatedMonths} 个月
              </strong>
              ）
            </div>
            <label
              className="inline-flex items-center gap-1.5 text-[11px] cursor-pointer"
              style={{ color: 'var(--text-tertiary)' }}
            >
              <input
                type="checkbox"
                checked={useObservedFactor}
                onChange={(e) => onUpdateConfig({ countObservedFactor: e.target.checked })}
                className="w-3.5 h-3.5 rounded"
              />
              <span>计入实测均值（按我的实际均效 ×{hourStats.averageFactor.toFixed(2)} 推算）</span>
            </label>
          </div>

          {plan.milestones.length > 0 && (
            <div className="space-y-1.5">
              {plan.milestones.map((ms) => (
                <div
                  key={ms.band}
                  className="px-3 py-2 rounded-xl flex flex-wrap items-center justify-between gap-2 text-xs"
                  style={{ backgroundColor: 'var(--bg-subtle)' }}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="font-mono-num tabular-nums font-bold px-2 py-0.5 rounded-full shrink-0"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--accent-ocean)' }}
                    >
                      Band {ms.band.toFixed(1)} · {ms.cefr}
                    </span>
                    <span className="truncate" style={{ color: 'var(--text-secondary)' }}>
                      {ms.conduitStage}
                    </span>
                  </div>
                  <span className="font-mono-num tabular-nums text-[11px] shrink-0" style={{ color: 'var(--text-tertiary)' }}>
                    第 {ms.estimatedDay} 天 · 累计 {ms.cumulativeEffectiveHours}h
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </details>

      {/* 默认折叠的理论依据与说明 */}
      <details
        className="lexi-details group border-t pt-3"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <summary
          className="flex items-center gap-1.5 text-xs font-medium"
          style={{ color: 'var(--text-tertiary)' }}
        >
          <ChevronDown
            className="w-3.5 h-3.5 transition-transform group-open:rotate-180"
            aria-hidden="true"
          />
          <span>理论依据与说明</span>
        </summary>
        <p className="mt-2 pl-5 text-xs leading-relaxed" style={{ color: 'var(--text-tertiary)' }}>
          理论依据：MetaMetrics 官方 Lexile ↔ CEFR 对照、Dr. Stephen Krashen 可理解输入假说、Beniko Mason 实证与罗肖尼 Shawney 分享。
          {config.mode === 'overall' && (prediction.predictedIeltsExact >= 5.8 || safeTarget >= 6.0)
            ? ' 提示：纯听读输入直接拉动听力与阅读；目标 6.0+ 四科总分时，在足量输入后水到渠成补充口语与写作输出效果最佳。'
            : ' 提示：分数为基于输入复利的个人能力估算，享受内容本身才是最快的捷径。'}
        </p>
      </details>
    </section>
  );
}
