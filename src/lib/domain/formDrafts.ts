import { MAX_FVR_BIAS, MIN_FVR_BIAS } from './ieltsEngine';

export type NumberDraftResult =
  | { ok: true; value: number; clamped: boolean }
  | { ok: false; error: string };

function describeRange(min: number, max: number): string {
  return `${min}–${max}`;
}

/** 快速校准固定选项：以打开弹窗时的 initialBias 为基准加减，绝不累加。 */
export function getQuickBiasTarget(initialBias: number, delta: number): number {
  const raw = initialBias + delta;
  return Math.max(MIN_FVR_BIAS, Math.min(MAX_FVR_BIAS, Math.round(raw / 10) * 10));
}

/** 整数草稿校验：允许清空，失焦/提交时再 clamp 到边界；空值或非数字返回字段级错误。 */
export function parseIntegerDraft(
  raw: string,
  opts: { min: number; max: number; label?: string }
): NumberDraftResult {
  const trimmed = raw.trim();
  const name = opts.label ?? '数值';
  if (!trimmed) {
    return { ok: false, error: `请输入${name}（${describeRange(opts.min, opts.max)}）` };
  }
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) {
    return { ok: false, error: `${name}需为整数（${describeRange(opts.min, opts.max)}）` };
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num)) {
    return { ok: false, error: `${name}需为有效数字（${describeRange(opts.min, opts.max)}）` };
  }
  const rounded = Math.round(num);
  const clampedValue = Math.max(opts.min, Math.min(opts.max, rounded));
  return { ok: true, value: clampedValue, clamped: clampedValue !== rounded };
}

/** 小数草稿校验（雅思基准等）：允许清空，返回 clamp 后的值。 */
export function parseDecimalDraft(
  raw: string,
  opts: { min: number; max: number; label?: string; decimals?: number }
): NumberDraftResult {
  const trimmed = raw.trim();
  const name = opts.label ?? '数值';
  if (!trimmed) {
    return { ok: false, error: `请输入${name}（${describeRange(opts.min, opts.max)}）` };
  }
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) {
    return { ok: false, error: `${name}需为数字（${describeRange(opts.min, opts.max)}）` };
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num)) {
    return { ok: false, error: `${name}需为有效数字（${describeRange(opts.min, opts.max)}）` };
  }
  const decimals = opts.decimals ?? 2;
  const factor = 10 ** decimals;
  const rounded = Math.round(num * factor) / factor;
  const clampedValue = Math.max(opts.min, Math.min(opts.max, rounded));
  return { ok: true, value: clampedValue, clamped: clampedValue !== rounded };
}

/** 手动补录词数：严格范围校验（不静默截断，避免用户误以为已按输入值增加）。 */
export function parseManualWordsDraft(
  raw: string,
  opts: { min?: number; max?: number } = {}
): { ok: true; value: number } | { ok: false; error: string } {
  const min = opts.min ?? 1;
  const max = opts.max ?? 500000;
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: '请输入要补录的词数' };
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, error: `请输入 ${min}–${max} 之间的正整数` };
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < min || num > max) {
    return { ok: false, error: `词数需在 ${min}–${max} 之间` };
  }
  return { ok: true, value: Math.round(num) };
}

/** 雅思计划器每日分钟数：15–240 整数；数值越界时 clamp，空值/非数字报错。 */
export function parsePlanDailyMinutesDraft(raw: string): NumberDraftResult {
  return parseIntegerDraft(raw, { min: 15, max: 240, label: '每日计划（分钟）' });
}

/** 与 App 写入每日轻目标保持一致的拆分：阅读约 2/3，听力补足余量。 */
export function splitDailyGoalMinutes(dailyTotalMin: number): { readMin: number; listenMin: number; totalMin: number } {
  const clamped = Math.max(15, Math.min(240, Math.round(dailyTotalMin)));
  const readMin = Math.max(10, Math.round((clamped * 2) / 3 / 5) * 5);
  const listenMin = Math.max(5, clamped - readMin);
  return { readMin, listenMin, totalMin: clamped };
}
