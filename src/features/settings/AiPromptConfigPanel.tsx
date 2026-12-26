import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Plus, RotateCcw, Sparkles, Trash2 } from 'lucide-react';
import { CUSTOM_TOPIC_PALETTE, TOPICS } from '@/data/rulesAndMilestones';
import { useFeedback } from '@/shared/feedback/FeedbackProvider';
import { buildAiBookLookupPrompt, extractKnownSeriesList } from '@/lib/catalog/aiBookPrompt';
import { copyTextToClipboard } from '@/lib/utils/clipboard';
import {
  countCustomTopicUsage,
  isAiPromptConfigEqual,
  normalizeAiPromptConfig,
} from '@/lib/domain/configSafety';
import { getLanguageAbilitySnapshot } from '@/lib/domain/metrics';
import {
  BOOK_PROMPT_FIELDS,
  DEFAULT_AI_BOOK_PROMPT_TEMPLATE,
  getPromptExcelHeaders,
  PROMPT_TEMPLATE_VARIABLES,
} from '@/lib/catalog/promptSchema';
import { createDefaultAiPromptConfig } from '@/lib/domain/storage';
import type {
  AiPromptConfig,
  CustomTopicDef,
  LexiScopeState,
  OptionalBookPromptFieldId,
} from '@/types/lexiscope';

interface AiPromptConfigPanelProps {
  state: LexiScopeState;
  onUpdatePromptConfig: (next: AiPromptConfig) => void;
  onAddCustomTopic: (topic: Omit<CustomTopicDef, 'key' | 'createdAt'>) => void;
  onDeleteCustomTopic: (key: string) => void;
  /** 向设置弹窗汇报 AI 配置草稿是否有未保存修改，用于关闭守卫。 */
  onDirtyChange?: (dirty: boolean) => void;
}

const OPTIONAL_FIELDS = BOOK_PROMPT_FIELDS.filter((f) => !f.core);

function isCoarsePointer(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(pointer: coarse)').matches
    : false;
}

export function AiPromptConfigPanel({
  state,
  onUpdatePromptConfig,
  onAddCustomTopic,
  onDeleteCustomTopic,
  onDirtyChange,
}: AiPromptConfigPanelProps) {
  const { notify } = useFeedback();
  const savedConfig = useMemo(
    () => normalizeAiPromptConfig(state.profile.aiPromptConfig ?? createDefaultAiPromptConfig()),
    [state.profile.aiPromptConfig]
  );
  const [draft, setDraft] = useState<AiPromptConfig>(() => savedConfig);
  const knownSeries = useMemo(() => extractKnownSeriesList(state.books), [state.books]);
  const ability = useMemo(() => getLanguageAbilitySnapshot(state), [state]);

  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [statusText, setStatusText] = useState('');
  const copyTimerRef = useRef<number | null>(null);
  const lastStatusRef = useRef('');
  const templateRef = useRef<HTMLTextAreaElement>(null);
  const newLabelInputRef = useRef<HTMLInputElement>(null);

  // 新增自定义标签表单
  const [newLabel, setNewLabel] = useState('');
  const [newEnLabel, setNewEnLabel] = useState('');
  const [selectedColorIdx, setSelectedColorIdx] = useState(0);
  const [topicError, setTopicError] = useState('');
  const [pendingDeleteKey, setPendingDeleteKey] = useState<string | null>(null);

  // 已保存配置由外部（保存、云同步）更新时重置草稿；其他状态变化不影响正在编辑的草稿。
  useEffect(() => {
    setDraft(savedConfig);
  }, [savedConfig]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const isDraftDirty = useMemo(() => !isAiPromptConfigEqual(draft, savedConfig), [draft, savedConfig]);
  const normalizedDraft = useMemo(() => normalizeAiPromptConfig(draft), [draft]);

  useEffect(() => {
    onDirtyChange?.(isDraftDirty);
  }, [isDraftDirty, onDirtyChange]);

  useEffect(() => {
    return () => {
      onDirtyChange?.(false);
    };
  }, [onDirtyChange]);

  const previewPrompt = useMemo(
    () =>
      buildAiBookLookupPrompt({
        existingSeries: knownSeries,
        customTopics: state.customTopics,
        abilitySnapshot: ability,
        config: normalizedDraft,
      }),
    [knownSeries, state.customTopics, ability, normalizedDraft]
  );

  const activeHeaders = useMemo(() => getPromptExcelHeaders(normalizedDraft), [normalizedDraft]);

  const pendingDeleteTopic = pendingDeleteKey
    ? state.customTopics.find((t) => t.key === pendingDeleteKey) ?? null
    : null;
  const pendingDeleteUsage = pendingDeleteTopic ? countCustomTopicUsage(state, pendingDeleteTopic.key) : null;

  const toggleOptionalField = (id: OptionalBookPromptFieldId) => {
    setDraft((prev) => {
      const set = new Set(prev.enabledOptionalFields);
      if (set.has(id)) set.delete(id);
      else set.add(id);
      return {
        ...prev,
        enabledOptionalFields: Array.from(set),
      };
    });
  };

  const handleInsertVariable = (token: string) => {
    const current = draft.customTemplate?.trim()
      ? draft.customTemplate
      : DEFAULT_AI_BOOK_PROMPT_TEMPLATE;
    const applyTemplate = (next: string) => setDraft((prev) => ({ ...prev, customTemplate: next }));
    const el = templateRef.current;
    if (el && typeof el.selectionStart === 'number') {
      const start = el.selectionStart;
      const end = el.selectionEnd ?? start;
      const next = `${current.slice(0, start)}${token}${current.slice(end)}`;
      applyTemplate(next);
      window.requestAnimationFrame(() => {
        el.focus();
        const pos = start + token.length;
        el.setSelectionRange(pos, pos);
      });
      return;
    }
    applyTemplate(`${current}\n${token}`);
  };

  const handleCopyPreview = async () => {
    const ok = await copyTextToClipboard(previewPrompt);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    let msg = ok ? '已复制当前草稿配置的 AI 提示词' : '复制失败，请重试';
    if (msg === lastStatusRef.current) msg += '\u00A0';
    lastStatusRef.current = msg;
    setCopyState(ok ? 'copied' : 'failed');
    setStatusText('');
    window.requestAnimationFrame(() => setStatusText(msg));
    if (!ok && typeof window !== 'undefined') {
      window.prompt('当前浏览器限制自动复制，请长按全选复制：', previewPrompt);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopyState('idle');
      setStatusText('');
      copyTimerRef.current = null;
    }, 2000);
  };

  const handleResetConfig = () => {
    setDraft(normalizeAiPromptConfig(createDefaultAiPromptConfig()));
  };

  const handleSaveDraft = () => {
    const next = normalizeAiPromptConfig(draft);
    onUpdatePromptConfig(next);
    setDraft(next);
    notify('已保存 AI 提示词配置');
  };

  const handleCancelDraft = () => {
    setDraft(savedConfig);
    notify({ message: '已放弃未保存的 AI 配置修改', durationMs: 2000 });
  };

  const handleCreateTopic = (e: React.FormEvent) => {
    e.preventDefault();
    setTopicError('');
    const cleanLabel = newLabel.trim();
    if (!cleanLabel) {
      setTopicError('请输入中文标签名');
      newLabelInputRef.current?.focus();
      return;
    }
    const allExistingLabels = [
      ...TOPICS.map((t) => t.label.toLowerCase()),
      ...state.customTopics.map((t) => t.label.toLowerCase()),
    ];
    if (allExistingLabels.includes(cleanLabel.toLowerCase())) {
      setTopicError(`已存在标签「${cleanLabel}」`);
      newLabelInputRef.current?.focus();
      return;
    }
    const palette = CUSTOM_TOPIC_PALETTE[selectedColorIdx] ?? CUSTOM_TOPIC_PALETTE[0];
    const cleanAlias = newEnLabel.trim();
    onAddCustomTopic({
      label: cleanLabel,
      enLabel: cleanAlias || undefined,
      color: palette.color,
      softBg: palette.softBg,
      aliases: cleanAlias ? [cleanAlias] : undefined,
    });
    setNewLabel('');
    setNewEnLabel('');
    setSelectedColorIdx((prev) => (prev + 1) % CUSTOM_TOPIC_PALETTE.length);
  };

  const customTemplateActive = Boolean(draft.customTemplate?.trim());
  const templateDisplayValue = customTemplateActive
    ? draft.customTemplate ?? ''
    : DEFAULT_AI_BOOK_PROMPT_TEMPLATE;

  return (
    <div className="space-y-5">
      {/* 区块 1：可选扩展字段与实时上下文 */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold">1. 按需开启扩展字段</h3>
            <p className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
              默认保持极简 7 字段（当前 {activeHeaders.length} 列）；勾选后提示词与下载的 Excel 模板自动同步增加列。
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {OPTIONAL_FIELDS.map((field) => {
            const id = field.id as OptionalBookPromptFieldId;
            const checked = draft.enabledOptionalFields.includes(id);
            return (
              <label
                key={field.id}
                className="flex items-start gap-2.5 p-3 rounded-2xl border cursor-pointer transition-colors"
                style={{
                  backgroundColor: checked ? 'var(--accent-ocean-soft)' : 'var(--bg-subtle)',
                  borderColor: checked ? 'var(--accent-ocean-ring)' : 'transparent',
                }}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleOptionalField(id)}
                  className="w-4 h-4 mt-0.5 rounded shrink-0"
                />
                <div className="min-w-0">
                  <div className="text-xs font-semibold">{field.uiLabel}</div>
                  <div className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                    {field.uiHint}
                  </div>
                </div>
              </label>
            );
          })}

          <label
            className="flex items-start gap-2.5 p-3 rounded-2xl border cursor-pointer transition-colors"
            style={{
              backgroundColor: draft.includeAbilityContext ? 'var(--accent-emerald-soft)' : 'var(--bg-subtle)',
              borderColor: draft.includeAbilityContext ? 'var(--accent-emerald)' : 'transparent',
            }}
          >
            <input
              type="checkbox"
              checked={draft.includeAbilityContext}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  includeAbilityContext: e.target.checked,
                }))
              }
              className="w-4 h-4 mt-0.5 rounded shrink-0"
            />
            <div className="min-w-0">
              <div className="text-xs font-semibold">附带当前蓝思能力区间</div>
              <div className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                通畅 {ability.fluentRange.min}–{ability.fluentRange.max}L · i+1 {ability.iPlusOneRange.min}–{ability.iPlusOneRange.max}L
              </div>
            </div>
          </label>
        </div>
      </section>

      {/* 区块 2：附加要求、高级模板变量与实时预览 */}
      <section className="space-y-2.5 pt-3 border-t" style={{ borderColor: 'var(--border-hairline)' }}>
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">2. 提示词扩展与实时预览</h3>
          <button
            type="button"
            onClick={handleResetConfig}
            className="text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer hover:opacity-80"
            style={{ color: 'var(--text-tertiary)' }}
            title="只重置为默认草稿，点击底部保存后才会生效"
          >
            <RotateCcw className="w-3 h-3" aria-hidden="true" />
            <span>恢复默认</span>
          </button>
        </div>

        <label className="block space-y-1">
          <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
            补充个人要求（可选，追加到提示词末尾）
          </span>
          <input
            type="text"
            name="extra-instruction"
            value={draft.extraInstruction ?? ''}
            onChange={(e) => setDraft((prev) => ({ ...prev, extraInstruction: e.target.value }))}
            placeholder="例如：优先推荐非虚构科普版本，若有多版注明美版 ISBN"
            className="w-full h-9 px-3 rounded-xl text-xs editorial-subtle"
          />
        </label>

        <details
          className="rounded-2xl p-3 space-y-2.5"
          style={{ backgroundColor: 'var(--bg-subtle)' }}
        >
          <summary className="cursor-pointer text-xs font-semibold select-none" style={{ color: 'var(--accent-ocean)' }}>
            高级：自定义完整模板与变量 {customTemplateActive ? '（当前：自定义模板）' : '（当前：默认模板）'}
          </summary>
          <div className="space-y-2 pt-2">
            <div className="flex flex-wrap gap-1.5">
              {PROMPT_TEMPLATE_VARIABLES.map((v) => (
                <button
                  key={v.token}
                  type="button"
                  title={v.desc}
                  onClick={() => handleInsertVariable(v.token)}
                  className="px-2 py-0.5 rounded-full text-[11px] font-mono-num font-medium cursor-pointer transition-opacity hover:opacity-85"
                  style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--accent-ocean)' }}
                >
                  + {v.token}
                </button>
              ))}
            </div>
            <textarea
              ref={templateRef}
              name="custom-template"
              rows={7}
              value={templateDisplayValue}
              onChange={(e) => setDraft((prev) => ({ ...prev, customTemplate: e.target.value }))}
              className="w-full rounded-xl p-2.5 text-xs font-mono-num leading-relaxed"
              style={{
                backgroundColor: 'var(--bg-surface)',
                color: 'var(--text-primary)',
                border: '1px solid var(--border-hairline)',
              }}
            />
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                {customTemplateActive ? '当前使用自定义模板；清空后将回到默认模板。' : '当前使用默认模板；直接编辑即可切换为自定义。'}
              </span>
              {customTemplateActive && (
                <button
                  type="button"
                  onClick={() => setDraft((prev) => ({ ...prev, customTemplate: undefined }))}
                  className="text-[11px] font-medium cursor-pointer underline underline-offset-2 shrink-0"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  改回系统默认模板
                </button>
              )}
            </div>
          </div>
        </details>

        <div className="p-3 rounded-2xl space-y-2" style={{ backgroundColor: 'var(--bg-subtle)' }}>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium inline-flex items-center gap-1" style={{ color: 'var(--text-secondary)' }}>
              <Sparkles className="w-3 h-3" style={{ color: 'var(--accent-gold)' }} aria-hidden="true" />
              <span className="tabular-nums">最终提示词预览（{previewPrompt.length} 字 · {activeHeaders.length} 列）</span>
            </span>
            <span className="relative inline-flex items-center">
              <button
                type="button"
                onClick={() => void handleCopyPreview()}
                className="px-3 py-1 rounded-full text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-opacity hover:opacity-85"
                style={
                  copyState === 'copied'
                    ? { backgroundColor: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald)' }
                    : { backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }
                }
              >
                {copyState === 'copied' ? (
                  <Check className="w-3 h-3" aria-hidden="true" />
                ) : (
                  <Copy className="w-3 h-3" aria-hidden="true" />
                )}
                <span>{copyState === 'copied' ? '已复制' : '一键复制测试'}</span>
              </button>
              <span className="sr-only" role="status">
                {statusText}
              </span>
            </span>
          </div>
          <pre
            className="p-2.5 rounded-xl text-[11px] leading-relaxed whitespace-pre-wrap font-sans max-h-44 overflow-y-auto overscroll-contain"
            style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}
          >
            {previewPrompt}
          </pre>
        </div>
      </section>

      {/* 区块 3：自定义主题标签管理 */}
      <section className="space-y-3 pt-3 border-t" style={{ borderColor: 'var(--border-hairline)' }}>
        <div>
          <h3 className="text-sm font-semibold">3. 自定义主题标签</h3>
          <p className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
            新增后自动同步至 AI 提示词、Excel 解析别名、添新书表单、书库筛选与复利统计。
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {TOPICS.map((t) => (
            <span
              key={t.key}
              className="px-2.5 py-1 rounded-full text-[11px] font-medium"
              style={{ backgroundColor: t.softBg, color: t.color }}
              title="内置核心标签"
            >
              {t.label}
            </span>
          ))}
          {state.customTopics.map((t) => (
            <span
              key={t.key}
              className="inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-full text-[11px] font-medium border"
              style={{
                backgroundColor: t.softBg,
                color: t.color,
                borderColor: pendingDeleteKey === t.key ? 'var(--accent-rose)' : t.color,
              }}
            >
              <span>{t.label}</span>
              <button
                type="button"
                onClick={() => setPendingDeleteKey((prev) => (prev === t.key ? null : t.key))}
                aria-label={`删除自定义标签「${t.label}」`}
                aria-expanded={pendingDeleteKey === t.key}
                title="删除该自定义标签"
                className="relative before:content-[''] before:absolute before:-inset-1.5 w-4 h-4 rounded-full inline-flex items-center justify-center cursor-pointer transition-opacity hover:opacity-75"
              >
                <Trash2 className="w-3 h-3" aria-hidden="true" />
              </button>
            </span>
          ))}
        </div>

        {pendingDeleteTopic && pendingDeleteUsage && (
          <div
            role="alert"
            className="p-3 rounded-2xl space-y-2"
            style={{ backgroundColor: 'var(--accent-rose-soft)' }}
          >
            <p className="text-xs leading-relaxed" style={{ color: 'var(--text-primary)' }}>
              {pendingDeleteUsage.total > 0 ? (
                <>
                  将影响 {pendingDeleteUsage.books + pendingDeleteUsage.trashedBooks} 本书
                  {pendingDeleteUsage.trashedBooks > 0
                    ? `（含垃圾箱 ${pendingDeleteUsage.trashedBooks} 本）`
                    : ''}
                  、{pendingDeleteUsage.audioResources} 个音频，主题回退为通用；可撤销。
                </>
              ) : (
                <>当前没有书目或音频使用「{pendingDeleteTopic.label}」，主题回退为通用；可撤销。</>
              )}
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                autoFocus={!isCoarsePointer()}
                onClick={() => setPendingDeleteKey(null)}
                className="px-3 py-1.5 rounded-full text-xs font-medium editorial-subtle cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  const key = pendingDeleteTopic.key;
                  setPendingDeleteKey(null);
                  onDeleteCustomTopic(key);
                }}
                className="px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
                style={{ backgroundColor: 'var(--accent-rose)', color: 'var(--text-on-accent)' }}
              >
                确认删除
              </button>
            </div>
          </div>
        )}

        <form
          onSubmit={handleCreateTopic}
          className="p-3 rounded-2xl space-y-2.5"
          style={{ backgroundColor: 'var(--bg-subtle)' }}
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input
              ref={newLabelInputRef}
              type="text"
              name="custom-topic-label"
              value={newLabel}
              onChange={(e) => {
                setNewLabel(e.target.value);
                if (topicError) setTopicError('');
              }}
              aria-invalid={Boolean(topicError)}
              aria-label="新标签中文名"
              placeholder="新标签中文名，如：人物传记"
              className="w-full h-9 px-3 rounded-xl text-xs"
              style={{
                backgroundColor: 'var(--bg-surface)',
                color: 'var(--text-primary)',
                border: topicError ? '1px solid var(--accent-rose)' : '1px solid var(--border-hairline)',
              }}
            />
            <input
              type="text"
              name="custom-topic-en"
              value={newEnLabel}
              onChange={(e) => setNewEnLabel(e.target.value)}
              aria-label="英文名或导入别名"
              placeholder="英文名或导入别名（可选），如：biography"
              className="w-full h-9 px-3 rounded-xl text-xs"
              style={{
                backgroundColor: 'var(--bg-surface)',
                color: 'var(--text-primary)',
                border: '1px solid var(--border-hairline)',
              }}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {CUSTOM_TOPIC_PALETTE.map((p, idx) => (
                <button
                  key={p.name}
                  type="button"
                  aria-pressed={selectedColorIdx === idx}
                  onClick={() => setSelectedColorIdx(idx)}
                  aria-label={`选择颜色${p.name}`}
                  title={p.name}
                  className="relative before:content-[''] before:absolute before:-inset-1 w-5 h-5 rounded-full cursor-pointer transition-transform"
                  style={{
                    backgroundColor: p.color,
                    boxShadow:
                      selectedColorIdx === idx
                        ? `0 0 0 2px var(--bg-subtle), 0 0 0 4px ${p.color}`
                        : undefined,
                    transform: selectedColorIdx === idx ? 'scale(1.1)' : undefined,
                  }}
                />
              ))}
            </div>
            <button
              type="submit"
              className="px-3.5 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
              style={{ backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }}
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>添加标签</span>
            </button>
          </div>
          {topicError && (
            <div
              role="alert"
              className="px-2.5 py-2 rounded-xl text-[11px] font-medium"
              style={{ backgroundColor: 'var(--accent-rose-soft)', color: 'var(--accent-rose)' }}
            >
              {topicError}
            </div>
          )}
        </form>
      </section>

      {/* 草稿保存条：只保存 AI 配置草稿，不影响自定义标签 */}
      <div
        className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-2 rounded-2xl px-3 py-2.5"
        style={{
          backgroundColor: 'var(--bg-surface)',
          border: '1px solid var(--border-hairline)',
          boxShadow: 'var(--shadow-floating)',
        }}
      >
        <span
          className="text-[11px]"
          style={{ color: isDraftDirty ? 'var(--accent-gold)' : 'var(--text-tertiary)' }}
        >
          {isDraftDirty ? '有未保存的 AI 配置修改' : 'AI 配置已保存'}
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={!isDraftDirty}
            onClick={handleCancelDraft}
            className="px-3 py-1.5 rounded-full text-xs font-medium editorial-subtle cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            取消未保存修改
          </button>
          <button
            type="button"
            disabled={!isDraftDirty}
            onClick={handleSaveDraft}
            className="px-4 py-1.5 rounded-full text-xs font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            style={{ backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }}
          >
            保存 AI 配置
          </button>
        </div>
      </div>
    </div>
  );
}
