import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { BookMarked, Check, Cloud, Loader2, RefreshCw, SlidersHorizontal, Sparkles } from 'lucide-react';
import { GOLDEN_RULES } from '@/data/rulesAndMilestones';
import { useFeedback } from '@/shared/feedback/FeedbackProvider';
import {
  computeReadingBands,
  getCefrFromOfficialLexile,
  ieltsToOfficialLexile,
  MAX_FVR_BIAS,
  MIN_FVR_BIAS,
  officialLexileToIelts,
} from '@/lib/domain/ieltsEngine';
import {
  getQuickBiasTarget,
  parseDecimalDraft,
  parseIntegerDraft,
} from '@/lib/domain/formDrafts';
import { applyProfilePatch, type ProfilePatch } from '@/lib/domain/profilePatch';
import { getLanguageAbilitySnapshot } from '@/lib/domain/metrics';
import { createDefaultIeltsConfig } from '@/lib/domain/storage';
import type { SyncActionResult } from '@/hooks/useAccountSync';
import type {
  AccountSyncSnapshot,
  CustomTopicDef,
  LexiScopeState,
} from '@/types/lexiscope';
import { AiPromptConfigPanel } from './AiPromptConfigPanel';
import { NativeDialog } from '@/shared/components/NativeDialog';
import { SyncAndBackupPanel } from './SyncAndBackupPanel';

export type SettingsTab = 'sync' | 'calibration' | 'ai' | 'rules';

interface SettingsHubDialogProps {
  open: boolean;
  initialTab: SettingsTab;
  state: LexiScopeState;
  account: AccountSyncSnapshot;
  isSyncing: boolean;
  onClose: () => void;
  onUpdateProfile: (patch: ProfilePatch, now?: number) => void;
  onAddCustomTopic: (topic: Omit<CustomTopicDef, 'key' | 'createdAt'>) => void;
  onDeleteCustomTopic: (key: string) => void;
  onLogin: (username: string, password: string) => Promise<SyncActionResult>;
  onRegister: (username: string, password: string) => Promise<SyncActionResult>;
  onLogout: () => Promise<void>;
  onSyncNow: (overrideState?: LexiScopeState) => Promise<SyncActionResult>;
  onImportState: (nextState: LexiScopeState) => void;
  onOpenLibraryManager?: () => void;
}

const QUICK_BIAS_TESTS = [
  { label: '两页 0 词查词（太简单）', desc: '通畅与 i+1 区间整体上调 +30L', biasDelta: 30 },
  { label: '两页最多查 1 词（黄金 i+1）', desc: '正好落入最佳习得区，保持不变', biasDelta: 0 },
  { label: '两页查 2–3 词（略感吃力）', desc: '通畅与 i+1 区间温和下调 -30L', biasDelta: -30 },
  { label: '两页查 4 词以上（偏难卡壳）', desc: '按 00:16:27 铁律，区间下调 -60L', biasDelta: -60 },
];

const BAND_PRESETS = [3.0, 3.5, 4.0, 4.5, 5.0, 5.5, 6.0, 6.5, 7.0, 7.5, 8.0, 8.5];

interface DraftErrors {
  baselineIelts?: string;
  abilityLexile?: string;
  readGoal?: string;
  listenGoal?: string;
}

function formatBaselineDraft(value: number): string {
  return Number.isInteger(value) ? value.toFixed(1) : String(Number(value.toFixed(2)));
}

export function SettingsHubDialog({
  open,
  initialTab,
  state,
  account,
  isSyncing,
  onClose,
  onUpdateProfile,
  onAddCustomTopic,
  onDeleteCustomTopic,
  onLogin,
  onRegister,
  onLogout,
  onSyncNow,
  onImportState,
  onOpenLibraryManager,
}: SettingsHubDialogProps) {
  const { notify } = useFeedback();
  const calibrationFormId = useId();
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [sessionKey, setSessionKey] = useState(0);
  const ieltsConfig = state.profile.ieltsConfig ?? createDefaultIeltsConfig();
  const liveAbility = getLanguageAbilitySnapshot(state);

  // 能力与目标草稿（统一字符串输入，允许清空，失焦/提交再校验 clamp）
  const [baselineIeltsDraft, setBaselineIeltsDraft] = useState(() =>
    formatBaselineDraft(ieltsConfig.baselineIelts)
  );
  const [abilityLexileDraft, setAbilityLexileDraft] = useState(() => String(liveAbility.baselineAbilityLexile));
  const [readGoalDraft, setReadGoalDraft] = useState(() => String(state.profile.dailyReadGoalMin));
  const [listenGoalDraft, setListenGoalDraft] = useState(() => String(state.profile.dailyListenGoalMin));
  const [biasDraft, setBiasDraft] = useState(liveAbility.fvrBias);
  const [selectedQuickDelta, setSelectedQuickDelta] = useState<number | null>(null);
  const [anchorTimestampDraft, setAnchorTimestampDraft] = useState(ieltsConfig.anchorTimestamp);
  const [ieltsEnabled, setIeltsEnabled] = useState(ieltsConfig.enabled);

  // 预览用的有效数值：仅在草稿可解析且落在范围内时跟随输入更新
  const [baselineIelts, setBaselineIelts] = useState(ieltsConfig.baselineIelts);
  const [abilityLexile, setAbilityLexile] = useState(liveAbility.baselineAbilityLexile);

  const [errors, setErrors] = useState<DraftErrors>({});
  const [savedTip, setSavedTip] = useState('');
  const [syncPhase, setSyncPhase] = useState<'idle' | 'syncing' | 'error'>('idle');
  const [syncError, setSyncError] = useState('');
  const [aiDirty, setAiDirty] = useState(false);

  const initialBiasRef = useRef(liveAbility.fvrBias);
  const prevOpenRef = useRef(false);
  const prevAccountIdRef = useRef<string | null>(account.user?.id ?? null);
  const prevLastSyncedAtRef = useRef<number | undefined>(account.lastSyncedAt);
  const tipTimerRef = useRef<number | null>(null);
  const pendingSyncStateRef = useRef<LexiScopeState | null>(null);
  const baselineIeltsRef = useRef<HTMLInputElement>(null);
  const abilityLexileRef = useRef<HTMLInputElement>(null);
  const readGoalRef = useRef<HTMLInputElement>(null);
  const listenGoalRef = useRef<HTMLInputElement>(null);

  const resetCalibrationDrafts = useCallback(
    (targetState: LexiScopeState) => {
      const cfg = targetState.profile.ieltsConfig ?? createDefaultIeltsConfig();
      const snap = getLanguageAbilitySnapshot(targetState);
      initialBiasRef.current = snap.fvrBias;
      setBaselineIeltsDraft(formatBaselineDraft(cfg.baselineIelts));
      setAbilityLexileDraft(String(snap.baselineAbilityLexile));
      setReadGoalDraft(String(targetState.profile.dailyReadGoalMin));
      setListenGoalDraft(String(targetState.profile.dailyListenGoalMin));
      setBiasDraft(snap.fvrBias);
      setSelectedQuickDelta(null);
      setAnchorTimestampDraft(cfg.anchorTimestamp);
      setIeltsEnabled(cfg.enabled);
      setBaselineIelts(cfg.baselineIelts);
      setAbilityLexile(snap.baselineAbilityLexile);
      setErrors({});
      setSavedTip('');
      setSyncPhase('idle');
      setSyncError('');
      pendingSyncStateRef.current = null;
      clearTipTimer();
    },
    []
  );

  const clearTipTimer = () => {
    if (tipTimerRef.current !== null) {
      window.clearTimeout(tipTimerRef.current);
      tipTimerRef.current = null;
    }
  };

  // 只在 open 由 false→true 时初始化全部草稿；打开期间 state 更新不重置未保存字段。
  useEffect(() => {
    if (!open) {
      prevOpenRef.current = false;
      clearTipTimer();
      return;
    }
    if (prevOpenRef.current) {
      // 弹窗已经打开时，仅响应外部指定的标签变化，不重置任何草稿。
      setTab(initialTab);
      return;
    }
    prevOpenRef.current = true;
    prevAccountIdRef.current = account.user?.id ?? null;
    prevLastSyncedAtRef.current = account.lastSyncedAt;
    setTab(initialTab);
    setSessionKey((k) => k + 1);
    setAiDirty(false);
    resetCalibrationDrafts(state);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialTab]);

  useEffect(() => () => clearTipTimer(), []);

  const previewCefr = getCefrFromOfficialLexile(abilityLexile);
  const previewBands = computeReadingBands(abilityLexile, biasDraft);
  const anchorDateText =
    anchorTimestampDraft > 0
      ? new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'short', day: 'numeric' }).format(
          new Date(anchorTimestampDraft)
        )
      : null;

  const isConnected = Boolean(account.user);
  const isSyncBusy = syncPhase === 'syncing' || isSyncing || account.phase === 'connecting';

  const baseParsed = parseDecimalDraft(baselineIeltsDraft, {
    min: 3,
    max: 8.5,
    label: '雅思基准',
  });
  const lexileParsed = parseDecimalDraft(abilityLexileDraft, {
    min: 540,
    max: 1560,
    label: '官方能力蓝思值',
    decimals: 0,
  });
  const readGoalParsed = parseIntegerDraft(readGoalDraft, {
    min: 5,
    max: 180,
    label: '每日阅读轻目标',
  });
  const listenGoalParsed = parseIntegerDraft(listenGoalDraft, {
    min: 5,
    max: 180,
    label: '每日有声轻目标',
  });

  const calibrationDirty =
    (baseParsed.ok ? baseParsed.value !== ieltsConfig.baselineIelts : true) ||
    (lexileParsed.ok ? lexileParsed.value !== liveAbility.baselineAbilityLexile : true) ||
    (readGoalParsed.ok ? readGoalParsed.value !== state.profile.dailyReadGoalMin : true) ||
    (listenGoalParsed.ok ? listenGoalParsed.value !== state.profile.dailyListenGoalMin : true) ||
    biasDraft !== liveAbility.fvrBias ||
    anchorTimestampDraft !== ieltsConfig.anchorTimestamp ||
    ieltsEnabled !== ieltsConfig.enabled;

  // 弹窗保持打开期间若完成账号切换或首次云端对齐，且当前无未保存草稿，则刷新草稿到最新账号数据
  const currentAccountId = account.user?.id ?? null;
  useEffect(() => {
    if (!open) {
      prevAccountIdRef.current = currentAccountId;
      prevLastSyncedAtRef.current = account.lastSyncedAt;
      return;
    }
    const accountChanged = prevAccountIdRef.current !== currentAccountId;
    const initialSyncJustFinished =
      prevLastSyncedAtRef.current === undefined && account.lastSyncedAt !== undefined;
    prevAccountIdRef.current = currentAccountId;
    prevLastSyncedAtRef.current = account.lastSyncedAt;

    if (accountChanged) {
      setSessionKey((k) => k + 1);
      setAiDirty(false);
      resetCalibrationDrafts(state);
    } else if (initialSyncJustFinished && !calibrationDirty) {
      resetCalibrationDrafts(state);
    }
  }, [open, currentAccountId, account.lastSyncedAt, calibrationDirty, resetCalibrationDrafts, state]);

  const handleSelectBaselineIelts = (nextIelts: number) => {
    setBaselineIelts(nextIelts);
    setBaselineIeltsDraft(formatBaselineDraft(nextIelts));
    const nextLexile = ieltsToOfficialLexile(nextIelts);
    setAbilityLexile(nextLexile);
    setAbilityLexileDraft(String(nextLexile));
    setErrors((prev) => ({ ...prev, baselineIelts: undefined, abilityLexile: undefined }));
  };

  const handleSlideAbilityLexile = (nextLexile: number) => {
    setAbilityLexile(nextLexile);
    setAbilityLexileDraft(String(nextLexile));
    const nextIelts = officialLexileToIelts(nextLexile);
    setBaselineIelts(nextIelts);
    setBaselineIeltsDraft(formatBaselineDraft(nextIelts));
    setErrors((prev) => ({ ...prev, baselineIelts: undefined, abilityLexile: undefined }));
  };

  const handleBaselineDraftChange = (raw: string) => {
    setBaselineIeltsDraft(raw);
    setErrors((prev) => ({ ...prev, baselineIelts: undefined }));
    const trimmed = raw.trim();
    if (!/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) return;
    const num = Number(trimmed);
    if (!Number.isFinite(num) || num < 3 || num > 8.5) return;
    const nextIelts = Number(num.toFixed(2));
    setBaselineIelts(nextIelts);
    const nextLexile = ieltsToOfficialLexile(nextIelts);
    setAbilityLexile(nextLexile);
    setAbilityLexileDraft(String(nextLexile));
    setErrors((prev) => ({ ...prev, abilityLexile: undefined }));
  };

  const handleLexileDraftChange = (raw: string) => {
    setAbilityLexileDraft(raw);
    setErrors((prev) => ({ ...prev, abilityLexile: undefined }));
    const trimmed = raw.trim();
    if (!/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) return;
    const num = Number(trimmed);
    if (!Number.isFinite(num) || num < 540 || num > 1560) return;
    const nextLexile = Math.round(num);
    setAbilityLexile(nextLexile);
    const nextIelts = officialLexileToIelts(nextLexile);
    setBaselineIelts(nextIelts);
    setBaselineIeltsDraft(formatBaselineDraft(nextIelts));
    setErrors((prev) => ({ ...prev, baselineIelts: undefined }));
  };

  const commitBaselineDraft = (): number | null => {
    const res = parseDecimalDraft(baselineIeltsDraft, { min: 3, max: 8.5, label: '雅思基准' });
    if (!res.ok) {
      setErrors((prev) => ({ ...prev, baselineIelts: res.error }));
      return null;
    }
    setErrors((prev) => ({ ...prev, baselineIelts: undefined, abilityLexile: undefined }));
    setBaselineIelts(res.value);
    setBaselineIeltsDraft(formatBaselineDraft(res.value));
    const nextLexile = ieltsToOfficialLexile(res.value);
    setAbilityLexile(nextLexile);
    setAbilityLexileDraft(String(nextLexile));
    return res.value;
  };

  const commitLexileDraft = (): number | null => {
    const res = parseDecimalDraft(abilityLexileDraft, {
      min: 540,
      max: 1560,
      label: '官方能力蓝思值',
      decimals: 0,
    });
    if (!res.ok) {
      setErrors((prev) => ({ ...prev, abilityLexile: res.error }));
      return null;
    }
    setErrors((prev) => ({ ...prev, abilityLexile: undefined, baselineIelts: undefined }));
    setAbilityLexile(res.value);
    setAbilityLexileDraft(String(res.value));
    const nextIelts = officialLexileToIelts(res.value);
    setBaselineIelts(nextIelts);
    setBaselineIeltsDraft(formatBaselineDraft(nextIelts));
    return res.value;
  };

  const commitReadGoalDraft = (): number | null => {
    const res = parseIntegerDraft(readGoalDraft, { min: 5, max: 180, label: '每日阅读轻目标' });
    if (!res.ok) {
      setErrors((prev) => ({ ...prev, readGoal: res.error }));
      return null;
    }
    setErrors((prev) => ({ ...prev, readGoal: undefined }));
    setReadGoalDraft(String(res.value));
    return res.value;
  };

  const commitListenGoalDraft = (): number | null => {
    const res = parseIntegerDraft(listenGoalDraft, { min: 5, max: 180, label: '每日有声轻目标' });
    if (!res.ok) {
      setErrors((prev) => ({ ...prev, listenGoal: res.error }));
      return null;
    }
    setErrors((prev) => ({ ...prev, listenGoal: undefined }));
    setListenGoalDraft(String(res.value));
    return res.value;
  };

  // 快速校准改单选：以打开弹窗时的 initialBias 为基准，重复点击同项不累加，切换替换。
  const handleQuickBiasOption = (delta: number) => {
    const target = getQuickBiasTarget(initialBiasRef.current, delta);
    setBiasDraft(target);
    setSelectedQuickDelta(delta);
  };

  const handleSetRealScoreAnchorToday = () => {
    const res = parseDecimalDraft(baselineIeltsDraft, { min: 3, max: 8.5, label: '雅思基准' });
    if (!res.ok) {
      setErrors((prev) => ({ ...prev, baselineIelts: res.error }));
      baselineIeltsRef.current?.focus();
      return;
    }
    const base = res.value;
    const now = Date.now();
    const nextTarget = Math.max(
      ieltsConfig.targetIelts,
      Math.min(9.0, Math.ceil(base * 2) / 2 + 0.5)
    );
    setErrors((prev) => ({ ...prev, baselineIelts: undefined }));
    setBaselineIelts(base);
    setBaselineIeltsDraft(formatBaselineDraft(base));
    const lex = ieltsToOfficialLexile(base);
    setAbilityLexile(lex);
    if (!lexileParsed.ok) {
      setAbilityLexileDraft(String(lex));
      setErrors((prev) => ({ ...prev, abilityLexile: undefined }));
    }
    // 只更新已保存锚点，不写入其他未保存草稿，也不清空草稿。
    onUpdateProfile({
      ieltsConfig: {
        baselineIelts: base,
        targetIelts: nextTarget,
        anchorTimestamp: now,
      },
    });
    setAnchorTimestampDraft(now);
    clearTipTimer();
    setSavedTip(`已以 ${lex}L / 雅思 ${base.toFixed(2)} 设为今日新锚点（其余草稿保持不变）`);
    tipTimerRef.current = window.setTimeout(() => {
      setSavedTip('');
      tipTimerRef.current = null;
    }, 3200);
  };

  const finishSyncSuccess = () => {
    setSyncPhase('idle');
    setSavedTip('');
    setSyncError('');
    pendingSyncStateRef.current = null;
    notify('已保存并同步完成');
    onClose();
  };

  const handleRetrySync = async () => {
    if (isSyncBusy) return;
    setSyncPhase('syncing');
    setSyncError('');
    setSavedTip('已保存，正在同步…');
    const result = await onSyncNow(pendingSyncStateRef.current ?? state);
    if (result.ok) {
      finishSyncSuccess();
    } else {
      setSyncPhase('error');
      setSyncError(result.error || '同步失败，请稍后重试');
      setSavedTip('');
    }
  };

  const handleSaveCalibration = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSyncBusy) return;

    const baseRes = parseDecimalDraft(baselineIeltsDraft, { min: 3, max: 8.5, label: '雅思基准' });
    const lexRes = parseDecimalDraft(abilityLexileDraft, {
      min: 540,
      max: 1560,
      label: '官方能力蓝思值',
      decimals: 0,
    });
    const readRes = parseIntegerDraft(readGoalDraft, { min: 5, max: 180, label: '每日阅读轻目标' });
    const listenRes = parseIntegerDraft(listenGoalDraft, { min: 5, max: 180, label: '每日有声轻目标' });
    setErrors({
      baselineIelts: baseRes.ok ? undefined : baseRes.error,
      abilityLexile: lexRes.ok ? undefined : lexRes.error,
      readGoal: readRes.ok ? undefined : readRes.error,
      listenGoal: listenRes.ok ? undefined : listenRes.error,
    });
    if (!baseRes.ok || !lexRes.ok || !readRes.ok || !listenRes.ok) {
      if (!baseRes.ok) baselineIeltsRef.current?.focus();
      else if (!lexRes.ok) abilityLexileRef.current?.focus();
      else if (!readRes.ok) readGoalRef.current?.focus();
      else if (!listenRes.ok) listenGoalRef.current?.focus();
      return;
    }

    const base = baseRes.value;
    const lex = lexRes.value;
    const readGoal = readRes.value;
    const listenGoal = listenRes.value;
    setBaselineIelts(base);
    setBaselineIeltsDraft(formatBaselineDraft(base));
    setAbilityLexile(lex);
    setAbilityLexileDraft(String(lex));
    setReadGoalDraft(String(readGoal));
    setListenGoalDraft(String(listenGoal));

    const nextTarget = Math.max(
      ieltsConfig.targetIelts,
      Math.min(9.0, Math.ceil(base * 2) / 2 + 0.5)
    );
    const patch: ProfilePatch = {
      fvrBias: biasDraft,
      dailyReadGoalMin: readGoal,
      dailyListenGoalMin: listenGoal,
      ieltsConfig: {
        enabled: ieltsEnabled,
        baselineIelts: base,
        targetIelts: nextTarget,
        anchorTimestamp: anchorTimestampDraft,
      },
    };
    const now = Date.now();
    const nextState = applyProfilePatch(state, patch, now);
    pendingSyncStateRef.current = nextState;
    onUpdateProfile(patch, now);

    if (!isConnected) {
      notify('已保存能力与目标设置');
      onClose();
      return;
    }

    setSyncError('');
    setSyncPhase('syncing');
    setSavedTip('已保存，正在同步…');
    const result = await onSyncNow(nextState);
    if (result.ok) {
      finishSyncSuccess();
    } else {
      setSyncPhase('error');
      setSyncError(result.error || '同步失败，请稍后重试');
      setSavedTip('');
    }
  };

  return (
    <NativeDialog
      open={open}
      onClose={onClose}
      title="设置与指南"
      subtitle="低频配置、多端同步、统一语言能力校准与心流铁律收纳于此，让主界面保持安静专注"
      dirty={calibrationDirty || aiDirty}
      discardMessage="有未保存的设置修改，确定放弃并关闭吗？"
      discardConfirmLabel="放弃修改"
      footer={
        tab === 'calibration' ? (
          <div className="w-full flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 flex-1 text-xs">
              {syncPhase === 'error' ? (
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <button
                    type="button"
                    onClick={() => void handleRetrySync()}
                    className="font-semibold underline underline-offset-2 cursor-pointer"
                    style={{ color: 'var(--accent-rose)' }}
                  >
                    同步失败 · 重试
                  </button>
                  {syncError && (
                    <span className="truncate" style={{ color: 'var(--text-tertiary)' }} title={syncError}>
                      {syncError}
                    </span>
                  )}
                </div>
              ) : savedTip ? (
                <span
                  style={{ color: syncPhase === 'syncing' ? 'var(--accent-ocean)' : 'var(--accent-emerald)' }}
                >
                  {savedTip}
                </span>
              ) : (
                <span style={{ color: 'var(--text-tertiary)' }}>
                  {isConnected ? '保存后会立即同步到账号' : '仅保存到本机配置'}
                </span>
              )}
            </div>
            <button
              type="submit"
              form={calibrationFormId}
              disabled={isSyncBusy}
              className="px-5 py-2 rounded-full text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
              style={{ backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }}
            >
              {(syncPhase === 'syncing' || ((isSyncing || account.phase === 'connecting') && isConnected)) && (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              )}
              <span>
                {isConnected
                  ? syncPhase === 'syncing'
                    ? '正在同步…'
                    : account.phase === 'connecting'
                      ? '正在连接…'
                      : '保存并同步'
                  : '保存'}
              </span>
            </button>
          </div>
        ) : undefined
      }
    >
      <div className="space-y-5">
        {/* 四栏分段切换 */}
        <div
          className="grid grid-cols-2 sm:grid-cols-4 gap-1 p-1 rounded-2xl"
          style={{ backgroundColor: 'var(--bg-subtle)' }}
        >
          {(
            [
              { id: 'sync', label: '同步与备份', icon: Cloud },
              { id: 'calibration', label: '能力与目标', icon: SlidersHorizontal },
              { id: 'ai', label: 'AI 与标签', icon: Sparkles },
              { id: 'rules', label: '心流铁律', icon: BookMarked },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                onClick={() => setTab(item.id)}
                className="py-2 px-2 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                style={
                  active
                    ? {
                        backgroundColor: 'var(--bg-surface)',
                        color: 'var(--text-primary)',
                        boxShadow: '0 1px 4px rgba(0,0,0,0.08)',
                      }
                    : { color: 'var(--text-secondary)' }
                }
              >
                <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Tab 1：同步与本地 JSON 备份（保持挂载，切换标签不丢草稿） */}
        <div hidden={tab !== 'sync'} className="space-y-3">
          <SyncAndBackupPanel
            key={`sync-${sessionKey}`}
            state={state}
            account={account}
            isSyncing={isSyncing}
            compact
            onLogin={onLogin}
            onRegister={onRegister}
            onLogout={onLogout}
            onSyncNow={() => onSyncNow()}
            onImportState={onImportState}
          />
          {onOpenLibraryManager && (
            <button
              type="button"
              onClick={onOpenLibraryManager}
              className="w-full py-2.5 px-4 rounded-2xl text-xs font-semibold flex items-center justify-between cursor-pointer transition-opacity hover:opacity-85"
              style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--accent-ocean)' }}
            >
              <span>前往「书库管理」（云端文件 / 仓库重装 / 回收站）</span>
              <span aria-hidden="true">→</span>
            </button>
          )}
        </div>

        {/* Tab 2：统一语言能力档案 */}
        <div hidden={tab !== 'calibration'}>
          <form
            id={calibrationFormId}
            onSubmit={handleSaveCalibration}
            noValidate
            className="space-y-4"
          >
            {/* 三段能力光谱一览卡（扁平软底色，去除重边框套娃） */}
            <div className="p-4 rounded-2xl space-y-3.5" style={{ backgroundColor: 'var(--bg-subtle)' }}>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div className="p-2.5 rounded-xl" style={{ backgroundColor: 'var(--bg-surface)' }}>
                  <div className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                    官方精读上限（75%）
                  </div>
                  <div className="font-mono-num tabular-nums text-lg font-bold mt-0.5" style={{ color: 'var(--accent-ocean)' }}>
                    {abilityLexile}L
                  </div>
                  <div className="text-[11px] font-mono-num tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                    {previewCefr} · 雅思 {baselineIelts.toFixed(2)}
                  </div>
                </div>

                <div className="p-2.5 rounded-xl" style={{ backgroundColor: 'var(--accent-emerald-soft)' }}>
                  <div className="text-[11px] font-medium" style={{ color: 'var(--accent-emerald)' }}>
                    通畅阅读区（95%+）
                  </div>
                  <div className="font-mono-num tabular-nums text-lg font-bold mt-0.5" style={{ color: 'var(--accent-emerald)' }}>
                    {previewBands.fluentRange.min}–{previewBands.fluentRange.max}L
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                    几乎零查词 · 顺畅连刷
                  </div>
                </div>

                <div className="p-2.5 rounded-xl" style={{ backgroundColor: 'var(--accent-gold-soft)' }}>
                  <div className="text-[11px] font-medium" style={{ color: 'var(--accent-gold)' }}>
                    黄金 i+1 区（微拔高）
                  </div>
                  <div className="font-mono-num tabular-nums text-lg font-bold mt-0.5" style={{ color: 'var(--accent-gold)' }}>
                    {previewBands.iPlusOneRange.min}–{previewBands.iPlusOneRange.max}L
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                    两页 ≤ 1 词 · 吸收最快
                  </div>
                </div>
              </div>

              {/* 双向输入：官方能力蓝思滑块 + 雅思起点下拉 + 数字草稿 */}
              <div className="space-y-2.5 pt-2.5 border-t" style={{ borderColor: 'var(--border-hairline)' }}>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span style={{ color: 'var(--text-secondary)' }}>拖动官方能力或选雅思档（自适应推导三段区间）</span>
                  <select
                    name="baseline-ielts-preset"
                    aria-label="选择起点雅思档位"
                    value={Math.round(baselineIelts * 2) / 2}
                    onChange={(e) => handleSelectBaselineIelts(Number(e.target.value))}
                    className="h-7 px-2 rounded-lg text-xs font-mono-num tabular-nums"
                    style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                  >
                    {BAND_PRESETS.map((b) => (
                      <option key={b} value={b}>
                        雅思 Band {b.toFixed(1)}
                      </option>
                    ))}
                  </select>
                </div>

                <input
                  type="range"
                  min={540}
                  max={1560}
                  step={5}
                  value={abilityLexile}
                  aria-label="官方精读能力蓝思值"
                  onChange={(e) => handleSlideAbilityLexile(Number(e.target.value))}
                  className="w-full lexi-range"
                />

                <div className="grid grid-cols-2 gap-2.5">
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                      雅思基准（3.0–8.5）
                    </span>
                    <input
                      ref={baselineIeltsRef}
                      type="text"
                      name="baseline-ielts"
                      inputMode="decimal"
                      value={baselineIeltsDraft}
                      onChange={(e) => handleBaselineDraftChange(e.target.value)}
                      onBlur={() => {
                        commitBaselineDraft();
                      }}
                      aria-invalid={Boolean(errors.baselineIelts)}
                      aria-label="雅思基准分数"
                      className="w-full h-9 px-3 rounded-xl text-xs font-mono-num tabular-nums"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        color: 'var(--text-primary)',
                        border: errors.baselineIelts ? '1px solid var(--accent-rose)' : '1px solid var(--border-hairline)',
                      }}
                    />
                    {errors.baselineIelts && (
                      <span className="block text-[11px]" role="alert" style={{ color: 'var(--accent-rose)' }}>
                        {errors.baselineIelts}
                      </span>
                    )}
                  </label>

                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                      官方能力蓝线值（540–1560L）
                    </span>
                    <input
                      ref={abilityLexileRef}
                      type="text"
                      name="ability-lexile"
                      inputMode="numeric"
                      value={abilityLexileDraft}
                      onChange={(e) => handleLexileDraftChange(e.target.value)}
                      onBlur={() => {
                        commitLexileDraft();
                      }}
                      aria-invalid={Boolean(errors.abilityLexile)}
                      aria-label="官方能力蓝线值"
                      className="w-full h-9 px-3 rounded-xl text-xs font-mono-num tabular-nums"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        color: 'var(--text-primary)',
                        border: errors.abilityLexile ? '1px solid var(--accent-rose)' : '1px solid var(--border-hairline)',
                      }}
                    />
                    {errors.abilityLexile && (
                      <span className="block text-[11px]" role="alert" style={{ color: 'var(--accent-rose)' }}>
                        {errors.abilityLexile}
                      </span>
                    )}
                  </label>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <button
                    type="button"
                    onClick={handleSetRealScoreAnchorToday}
                    className="px-3 py-1 rounded-full text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                    style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--accent-ocean)' }}
                  >
                    <RefreshCw className="w-3 h-3" aria-hidden="true" />
                    <span>设为今日新实考锚点</span>
                  </button>

                  {anchorDateText ? (
                    <button
                      type="button"
                      onClick={() => setAnchorTimestampDraft(0)}
                      className="text-[11px] underline underline-offset-2 cursor-pointer"
                      style={{ color: 'var(--text-tertiary)' }}
                    >
                      当前自 {anchorDateText} 起算 · 点此恢复全历史
                    </button>
                  ) : (
                    <span className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                      累计听读有效小时会自动推高全套区间
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* 个人体感微调（基于自适应标准，不改实考能力分） */}
            <div className="space-y-2.5">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                  个人体感微调（不改实考分）
                </span>
                <div className="flex items-center gap-2 text-[11px] font-mono-num" style={{ color: 'var(--text-tertiary)' }}>
                  <span>
                    {biasDraft === 0
                      ? `标准自适应 (-${previewBands.baseAdaptiveOffset}L)`
                      : `${biasDraft > 0 ? '+' : ''}${biasDraft}L`}
                  </span>
                  {biasDraft !== 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setBiasDraft(0);
                        setSelectedQuickDelta(null);
                      }}
                      className="underline underline-offset-2 cursor-pointer"
                      style={{ color: 'var(--accent-ocean)' }}
                    >
                      恢复标准
                    </button>
                  )}
                </div>
              </div>

              <p className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                选择最接近本次阅读的观察（以打开设置时的体感为基准，重复点击不会累加）
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {QUICK_BIAS_TESTS.map((item) => {
                  const selected = selectedQuickDelta === item.biasDelta;
                  const target = getQuickBiasTarget(initialBiasRef.current, item.biasDelta);
                  return (
                    <button
                      key={item.label}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => handleQuickBiasOption(item.biasDelta)}
                      className="text-left p-2.5 rounded-xl cursor-pointer transition-colors hover:opacity-95"
                      style={
                        selected
                          ? {
                              border: '1px solid var(--accent-ocean)',
                              backgroundColor: 'var(--accent-ocean-soft)',
                            }
                          : {
                              border: '1px solid transparent',
                              backgroundColor: 'var(--bg-subtle)',
                            }
                      }
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold">{item.label}</span>
                        {selected && (
                          <Check className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-ocean)' }} aria-hidden="true" />
                        )}
                      </div>
                      <div className="text-[11px] mt-0.5 tabular-nums" style={{ color: 'var(--text-tertiary)' }}>
                        {item.desc}（{target > 0 ? '+' : ''}
                        {target}L）
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-3 px-1">
                <span className="text-[11px] shrink-0" style={{ color: 'var(--text-tertiary)' }}>
                  偏轻松 (-180L)
                </span>
                <input
                  type="range"
                  min={MIN_FVR_BIAS}
                  max={MAX_FVR_BIAS}
                  step={10}
                  value={biasDraft}
                  aria-label="个人体感区间微调"
                  onChange={(e) => {
                    setBiasDraft(Number(e.target.value));
                    setSelectedQuickDelta(null);
                  }}
                  className="flex-1 lexi-range"
                />
                <span className="text-[11px] shrink-0" style={{ color: 'var(--text-tertiary)' }}>
                  偏挑战 (+180L)
                </span>
              </div>
            </div>

            {/* 每日轻目标与雅思开关 */}
            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                  每日阅读轻目标（分钟）
                </span>
                <input
                  ref={readGoalRef}
                  type="text"
                  name="daily-read-goal"
                  inputMode="numeric"
                  value={readGoalDraft}
                  onChange={(e) => {
                    setReadGoalDraft(e.target.value);
                    setErrors((prev) => ({ ...prev, readGoal: undefined }));
                  }}
                  onBlur={() => {
                    commitReadGoalDraft();
                  }}
                  aria-invalid={Boolean(errors.readGoal)}
                  aria-label="每日阅读轻目标分钟数"
                  className="w-full h-10 px-3 rounded-xl text-sm font-mono-num tabular-nums editorial-subtle"
                  style={errors.readGoal ? { border: '1px solid var(--accent-rose)' } : undefined}
                />
                {errors.readGoal && (
                  <span className="block text-[11px]" role="alert" style={{ color: 'var(--accent-rose)' }}>
                    {errors.readGoal}
                  </span>
                )}
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                  每日有声轻目标（分钟）
                </span>
                <input
                  ref={listenGoalRef}
                  type="text"
                  name="daily-listen-goal"
                  inputMode="numeric"
                  value={listenGoalDraft}
                  onChange={(e) => {
                    setListenGoalDraft(e.target.value);
                    setErrors((prev) => ({ ...prev, listenGoal: undefined }));
                  }}
                  onBlur={() => {
                    commitListenGoalDraft();
                  }}
                  aria-invalid={Boolean(errors.listenGoal)}
                  aria-label="每日有声轻目标分钟数"
                  className="w-full h-10 px-3 rounded-xl text-sm font-mono-num tabular-nums editorial-subtle"
                  style={errors.listenGoal ? { border: '1px solid var(--accent-rose)' } : undefined}
                />
                {errors.listenGoal && (
                  <span className="block text-[11px]" role="alert" style={{ color: 'var(--accent-rose)' }}>
                    {errors.listenGoal}
                  </span>
                )}
              </label>
            </div>

            <label
              className="flex items-center justify-between gap-3 p-3.5 rounded-2xl cursor-pointer"
              style={{ backgroundColor: 'var(--bg-subtle)' }}
            >
              <div>
                <div className="text-xs font-semibold">在「复利进度」显示雅思能力映射</div>
                <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-tertiary)' }}>
                  关闭后仍由官方蓝思与通畅 / i+1 区间统一驱动全站，首页始终零考试味
                </div>
              </div>
              <input
                type="checkbox"
                checked={ieltsEnabled}
                onChange={(e) => setIeltsEnabled(e.target.checked)}
                className="w-4 h-4 rounded shrink-0"
              />
            </label>
          </form>
        </div>

        {/* Tab 3：可拓展 AI 提示词与自定义主题标签（保持挂载） */}
        <div hidden={tab !== 'ai'}>
          <AiPromptConfigPanel
            key={`ai-${sessionKey}`}
            state={state}
            onUpdatePromptConfig={(nextCfg) => onUpdateProfile({ aiPromptConfig: nextCfg })}
            onAddCustomTopic={onAddCustomTopic}
            onDeleteCustomTopic={onDeleteCustomTopic}
            onDirtyChange={setAiDirty}
          />
        </div>

        {/* Tab 4：防破戒心流铁律 */}
        <div hidden={tab !== 'rules'} className="space-y-2.5">
          {GOLDEN_RULES.map((rule) => (
            <div key={rule.id} className="p-3.5 rounded-2xl space-y-1" style={{ backgroundColor: 'var(--bg-subtle)' }}>
              <div className="flex items-center gap-2">
                <span
                  className="w-5 h-5 rounded-full text-[11px] font-mono-num tabular-nums font-bold inline-flex items-center justify-center shrink-0"
                  style={{ backgroundColor: 'var(--accent-gold-soft)', color: 'var(--accent-gold)' }}
                >
                  {rule.id}
                </span>
                <h3 className="text-sm font-semibold">{rule.title}</h3>
              </div>
              <p className="text-xs leading-relaxed pl-7" style={{ color: 'var(--text-secondary)' }}>
                {rule.body}
              </p>
              {rule.quote && (
                <p
                  className="text-xs font-medium pl-7 pt-0.5 italic"
                  style={{ color: 'var(--accent-ocean)' }}
                >
                  “{rule.quote}”{' '}
                  <span className="not-italic font-mono-num tabular-nums text-[11px]">({rule.timestamp})</span>
                </p>
              )}
            </div>
          ))}
        </div>
      </div>
    </NativeDialog>
  );
}
