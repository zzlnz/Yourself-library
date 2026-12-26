import type { BookMatchLevel, IeltsCalcMode, InputLog, LanguageAbilitySnapshot } from '../../types/lexiscope';

export interface BandSegment {
  from: number;
  to: number;
  cefr: string;
  toeicFrom: number | null;
  toeicTo: number | null;
  lrHours: number; // 模式 A：仅听读每 +0.5 分所需有效小时
  overallHours: number; // 模式 B：雅思四科总分每 +0.5 分所需有效小时
  conduitStage: string;
}

/**
 * MetaMetrics 官方 Lexile ↔ CEFR ↔ IELTS 精读能力锚点表：
 * - A2 (540L–800L)  ↔ IELTS 3.0–3.5
 * - B1 (805L–1090L) ↔ IELTS 4.0–5.0
 * - B2 (1095L–1320L) ↔ IELTS 5.5–6.5
 * - C1 (1325L–1460L) ↔ IELTS 7.0–8.0
 * - C2 (1465L+)      ↔ IELTS 8.5–9.0
 */
export const OFFICIAL_IELTS_LEXILE_ANCHORS: ReadonlyArray<{
  ielts: number;
  lexile: number;
  cefr: string;
}> = [
  { ielts: 3.0, lexile: 540, cefr: 'A2' },
  { ielts: 3.5, lexile: 720, cefr: 'A2' },
  { ielts: 4.0, lexile: 805, cefr: 'B1' },
  { ielts: 4.5, lexile: 950, cefr: 'B1' },
  { ielts: 5.0, lexile: 1090, cefr: 'B1' },
  { ielts: 5.5, lexile: 1150, cefr: 'B2' },
  { ielts: 6.0, lexile: 1235, cefr: 'B2' },
  { ielts: 6.5, lexile: 1320, cefr: 'B2' },
  { ielts: 7.0, lexile: 1355, cefr: 'C1' },
  { ielts: 7.5, lexile: 1410, cefr: 'C1' },
  { ielts: 8.0, lexile: 1460, cefr: 'C1' },
  { ielts: 8.5, lexile: 1510, cefr: 'C2' },
  { ielts: 9.0, lexile: 1560, cefr: 'C2' },
];

/** 个人体感修正范围（0 表示标准自适应模型，负值更偏轻松，正值更偏挑战） */
export const DEFAULT_FVR_BIAS = 0;
export const MIN_FVR_BIAS = -180;
export const MAX_FVR_BIAS = 180;

/** 向下兼容常量导出 */
export const DEFAULT_FVR_LEXILE_OFFSET = 420;
export const MIN_FVR_LEXILE_OFFSET = 120;
export const MAX_FVR_LEXILE_OFFSET = 650;

/**
 * 按 MetaMetrics 官方精读能力自适应计算「精读上限 → 通畅阅读上限」基础偏移：
 * - A2 (540L)  -> 偏移 ~190L（通畅上限 350L，i+1 350–450L，避免低分段归零崩坏）
 * - B1 (805L)  -> 偏移 ~300L（通畅上限 505L，i+1 505–605L）
 * - B1 (1090L) -> 偏移 ~420L（通畅上限 670L，i+1 670–770L）
 * - B2 (1235L) -> 偏移 ~480L（通畅上限 755L，i+1 755–855L）
 * - C1 (1355L+) -> 封顶偏移 500L（通畅上限 855L+，i+1 855–955L+）
 */
export function getAdaptiveBaseOffset(abilityLexile: number): number {
  const raw = 0.42 * abilityLexile - 40;
  return Math.round(Math.max(180, Math.min(500, raw)) / 10) * 10;
}

/**
 * 由官方精读能力蓝思 + 个人体感修正（fvrBias），清晰拆分为：
 * - fluentRange（通畅阅读区：几乎零查词，95%+ 顺畅理解）
 * - iPlusOneRange（黄金 i+1 区：略微拔高，两页最多查 1 词，习得最快）
 */
export function computeReadingBands(
  abilityLexile: number,
  fvrBias: number = DEFAULT_FVR_BIAS
): {
  baseAdaptiveOffset: number;
  fvrBias: number;
  effectiveOffset: number;
  fluentRange: { min: number; max: number };
  iPlusOneRange: { min: number; max: number };
  fvrTargetLexile: number;
  fvrWindow: { min: number; max: number };
} {
  const baseAdaptiveOffset = getAdaptiveBaseOffset(abilityLexile);
  const safeBias = Math.max(MIN_FVR_BIAS, Math.min(MAX_FVR_BIAS, Math.round(fvrBias / 10) * 10));

  // 通畅阅读上限：不得低于 260L，且至少比官方精读能力低 110L（给 i+1 留出阶梯空间）
  const rawFluentMax = Math.round((abilityLexile - baseAdaptiveOffset + safeBias) / 10) * 10;
  const fluentMax = Math.max(260, Math.min(abilityLexile - 110, rawFluentMax));
  const fluentSpan = abilityLexile < 750 ? 130 : 150;
  const fluentMin = Math.max(150, fluentMax - fluentSpan);

  // 黄金 i+1 紧接在通畅上限之上（宽度 100L，且不超过官方精读能力上限）
  const iPlusOneMin = fluentMax;
  const iPlusOneMax = Math.min(abilityLexile, fluentMax + 100);

  const effectiveOffset = Math.max(80, Math.round(abilityLexile - fluentMax));

  return {
    baseAdaptiveOffset,
    fvrBias: safeBias,
    effectiveOffset,
    fluentRange: { min: fluentMin, max: fluentMax },
    iPlusOneRange: { min: iPlusOneMin, max: iPlusOneMax },
    fvrTargetLexile: fluentMax,
    fvrWindow: { min: fluentMin, max: iPlusOneMax },
  };
}

/** 向下兼容：兼容旧函数名 */
export function computeFvrReadingRange(
  abilityLexile: number,
  fvrLexileOffset?: number
): { fvrTargetLexile: number; fvrWindow: { min: number; max: number } } {
  const base = getAdaptiveBaseOffset(abilityLexile);
  const bias = fvrLexileOffset !== undefined ? base - fvrLexileOffset : 0;
  const bands = computeReadingBands(abilityLexile, bias);
  return {
    fvrTargetLexile: bands.fvrTargetLexile,
    fvrWindow: bands.fvrWindow,
  };
}

export interface BookReadabilityAssessment {
  level: BookMatchLevel;
  badge: string;
  shortDesc: string;
  detailDesc: string;
}

/**
 * 精准判定一本书对当前读者的可读性分层：
 * - unrated:  null（无公开单本官方蓝思值，按阶段自由试读）
 * - easy:     < fluentRange.min（极轻松，适合零负担休闲）
 * - fluent:   [fluentRange.min, fluentRange.max]（通畅阅读：几乎不查词，95%+ 顺畅连刷）
 * - i_plus_1: (fluentRange.max, iPlusOneRange.max]（黄金 i+1：微微拔高，两页 ≤ 1 词，吸收最快）
 * - stretch:  (iPlusOneRange.max, abilityLexile]（略吃力 / 精读：能看懂但常需查词）
 * - too_hard: > abilityLexile（偏难劝退：超出当前精读上限，易拉高情感过滤墙）
 */
export function assessBookReadability(
  bookLexile: number | null,
  ability: Pick<LanguageAbilitySnapshot, 'fluentRange' | 'iPlusOneRange' | 'abilityLexile'>
): BookReadabilityAssessment {
  if (bookLexile === null || !Number.isFinite(bookLexile)) {
    return {
      level: 'unrated',
      badge: '未评级',
      shortDesc: '无官方蓝思数值 · 按阶段自由试读',
      detailDesc: '该书目暂无公开的单本官方蓝思值，建议结合所属阶段与「两页最多查 1 词」体感先试翻几页。',
    };
  }
  if (bookLexile < ability.fluentRange.min) {
    return {
      level: 'easy',
      badge: '极轻松',
      shortDesc: '零生词舒适区',
      detailDesc: '低于你的通畅阅读区，翻开秒懂，适合疲惫时放松或纯提升阅读流畅度。',
    };
  }
  if (bookLexile <= ability.fluentRange.max) {
    return {
      level: 'fluent',
      badge: '通畅',
      shortDesc: '几乎零查词 · 顺畅心流',
      detailDesc: '精准落入你的「通畅阅读区」（预计 95%+ 顺畅理解），不用查词典就能沉浸连刷。',
    };
  }
  if (bookLexile <= ability.iPlusOneRange.max) {
    return {
      level: 'i_plus_1',
      badge: 'i+1',
      shortDesc: '微拔高 · 两页 ≤ 1 词',
      detailDesc: '精准落入你的「黄金 i+1 区」，比通畅区略高一阶，靠上下文能自然吸收新词汇与句型。',
    };
  }
  if (bookLexile <= ability.abilityLexile) {
    return {
      level: 'stretch',
      badge: '偏精读',
      shortDesc: '需较常查词 · 易打断心流',
      detailDesc: '接近你的官方精读上限（约 75%–88% 理解率），硬读容易频繁停顿，建议先刷「通畅」或「i+1」书。',
    };
  }
  return {
    level: 'too_hard',
    badge: '偏难',
    shortDesc: '超出当前精读上限',
    detailDesc: '高于当前官方精读上限，按 Karen 原则建议等通畅区爬坡上来后再解锁，避免查词劝退。',
  };
}
/** 按 MetaMetrics 官方分段线性插值：雅思分 → 官方精读能力蓝思值 */
export function ieltsToOfficialLexile(ielts: number): number {
  const clamped = Math.max(3.0, Math.min(9.0, ielts));
  for (let i = 0; i < OFFICIAL_IELTS_LEXILE_ANCHORS.length - 1; i += 1) {
    const a = OFFICIAL_IELTS_LEXILE_ANCHORS[i];
    const b = OFFICIAL_IELTS_LEXILE_ANCHORS[i + 1];
    if (clamped >= a.ielts && clamped <= b.ielts) {
      const t = (clamped - a.ielts) / (b.ielts - a.ielts);
      return Math.round((a.lexile + t * (b.lexile - a.lexile)) / 5) * 5;
    }
  }
  return OFFICIAL_IELTS_LEXILE_ANCHORS[OFFICIAL_IELTS_LEXILE_ANCHORS.length - 1].lexile;
}

/** 按 MetaMetrics 官方分段线性反推：官方精读能力蓝思值 → 精确雅思分（保留 2 位小数） */
export function officialLexileToIelts(lexile: number): number {
  const first = OFFICIAL_IELTS_LEXILE_ANCHORS[0];
  const last = OFFICIAL_IELTS_LEXILE_ANCHORS[OFFICIAL_IELTS_LEXILE_ANCHORS.length - 1];
  const clamped = Math.max(first.lexile, Math.min(last.lexile, lexile));
  for (let i = 0; i < OFFICIAL_IELTS_LEXILE_ANCHORS.length - 1; i += 1) {
    const a = OFFICIAL_IELTS_LEXILE_ANCHORS[i];
    const b = OFFICIAL_IELTS_LEXILE_ANCHORS[i + 1];
    if (clamped >= a.lexile && clamped <= b.lexile) {
      const t = (clamped - a.lexile) / (b.lexile - a.lexile);
      return Number((a.ielts + t * (b.ielts - a.ielts)).toFixed(2));
    }
  }
  return last.ielts;
}

/** 按官方能力蓝思值获取 CEFR 等级 */
export function getCefrFromOfficialLexile(lexile: number): string {
  if (lexile < 535) return 'A1';
  if (lexile <= 800) return 'A2';
  if (lexile <= 1090) return 'B1';
  if (lexile <= 1320) return 'B2';
  if (lexile <= 1460) return 'C1';
  return 'C2';
}

/** 自由阅读（0.73 托业分/h）相对传统课堂（0.27 托业分/h）的实证效率倍比（Beniko Mason & Pendergast） */
export const TRADITIONAL_EFFICIENCY_RATIO = 0.73 / 0.27; // ≈ 2.7037

/** 12 段 CEFR 桥接雅思分段积分配置表（避免高分天花板线性失真） */
export const IELTS_SEGMENTS: BandSegment[] = [
  {
    from: 3.0,
    to: 3.5,
    cefr: 'A2',
    toeicFrom: 225,
    toeicTo: 388,
    lrHours: 165,
    overallHours: 190,
    conduitStage: '阶段 1：儿童绘本 / 1–2 年级分级读物',
  },
  {
    from: 3.5,
    to: 4.0,
    cefr: 'A2',
    toeicFrom: 388,
    toeicTo: 550,
    lrHours: 165,
    overallHours: 190,
    conduitStage: '阶段 1：2–3 年级章节书（如 Magic Tree House / NG Kids）',
  },
  {
    from: 4.0,
    to: 4.5,
    cefr: 'B1',
    toeicFrom: 550,
    toeicTo: 628,
    lrHours: 120,
    overallHours: 155,
    conduitStage: '阶段 1→2：青少年读物 / 慢速故事与科普音频',
  },
  {
    from: 4.5,
    to: 5.0,
    cefr: 'B1',
    toeicFrom: 628,
    toeicTo: 707,
    lrHours: 115,
    overallHours: 165,
    conduitStage: '阶段 2：入门通俗小说 / 漫画 / 科普播客',
  },
  {
    from: 5.0,
    to: 5.5,
    cefr: 'B1',
    toeicFrom: 707,
    toeicTo: 785,
    lrHours: 115,
    overallHours: 180,
    conduitStage: '阶段 2：畅销小说（如 Sidney Sheldon / I Survived）',
  },
  {
    from: 5.5,
    to: 6.0,
    cefr: 'B2',
    toeicFrom: 785,
    toeicTo: 838,
    lrHours: 125,
    overallHours: 200,
    conduitStage: '阶段 2：原版小说 + 科普非虚构读物',
  },
  {
    from: 6.0,
    to: 6.5,
    cefr: 'B2',
    toeicFrom: 838,
    toeicTo: 892,
    lrHours: 145,
    overallHours: 230,
    conduitStage: '阶段 2→3：主流外刊 + 原版长播客 + 逐步加入输出',
  },
  {
    from: 6.5,
    to: 7.0,
    cefr: 'B2',
    toeicFrom: 892,
    toeicTo: 945,
    lrHours: 180,
    overallHours: 280,
    conduitStage: '阶段 3：学术/专业资料阅读 + 口语写作水到渠成打磨',
  },
  {
    from: 7.0,
    to: 7.5,
    cefr: 'C1',
    toeicFrom: 945,
    toeicTo: 975,
    lrHours: 220,
    overallHours: 340,
    conduitStage: '阶段 3：深度外刊、原版科普专著与精准表达',
  },
  {
    from: 7.5,
    to: 8.0,
    cefr: 'C1',
    toeicFrom: 975,
    toeicTo: 990,
    lrHours: 260,
    overallHours: 390,
    conduitStage: '阶段 3：跨学科深度输入 + 高阶思辨输出',
  },
  {
    from: 8.0,
    to: 8.5,
    cefr: 'C1/C2',
    toeicFrom: null,
    toeicTo: null,
    lrHours: 300,
    overallHours: 440,
    conduitStage: '阶段 3：高密度沉浸式原版输入与精细输出',
  },
  {
    from: 8.5,
    to: 9.0,
    cefr: 'C2',
    toeicFrom: null,
    toeicTo: null,
    lrHours: 350,
    overallHours: 500,
    conduitStage: '阶段 3：接近母语者级别的长期文化与语域浸泡',
  },
];

/** 按雅思官方 0.25 进位规则圆整到最接近的 0.5 档（如 6.25 -> 6.5, 6.75 -> 7.0） */
export function roundToIeltsBand(score: number): number {
  const clamped = Math.max(3.0, Math.min(9.0, score));
  return Math.round(clamped * 2) / 2;
}

/** 根据历史单轨蓝思值反推参考起步雅思分（兼容老数据参考） */
export function estimateBaselineIeltsFromLexile(lexile: number): number {
  return roundToIeltsBand(officialLexileToIelts(lexile + DEFAULT_FVR_LEXILE_OFFSET));
}

/**
 * 逐条统计指定锚点时间戳之后的原始小时数与质量加权有效小时数。
 * 历史旧日志无 effectiveFactor 时默认按 1.0（标准 FVR）计入。
 */
export function getEffectiveHoursFromLogs(
  logs: InputLog[],
  sinceTimestamp: number = 0
): {
  rawHours: number;
  effectiveHours: number;
  averageFactor: number;
  countedLogs: number;
} {
  let rawMinutes = 0;
  let effectiveMinutes = 0;
  let countedLogs = 0;

  for (const log of logs) {
    if (sinceTimestamp > 0 && log.createdAt < sinceTimestamp) continue;
    const factor =
      typeof log.effectiveFactor === 'number' && Number.isFinite(log.effectiveFactor) && log.effectiveFactor > 0
        ? log.effectiveFactor
        : 1.0;
    rawMinutes += log.durationMinutes;
    effectiveMinutes += log.durationMinutes * factor;
    countedLogs += 1;
  }

  const rawHours = rawMinutes / 60;
  const effectiveHours = effectiveMinutes / 60;
  const averageFactor = rawMinutes > 0 ? effectiveMinutes / rawMinutes : 1.0;

  return {
    rawHours,
    effectiveHours,
    averageFactor,
    countedLogs,
  };
}

export interface IeltsPredictionResult {
  startIelts: number;
  rawHours: number;
  effectiveHours: number;
  predictedIeltsExact: number;
  predictedIeltsBand: number;
  ieltsGain: number;
  cefr: string;
  conduitStage: string;
  nextBandTarget: number | null;
  hoursToNextBand: number;
  currentBandProgressPct: number;
  equivalentTraditionalHours: number;
  savedHours: number;
}

/**
 * 正向预测：基于已逐条加权累加的 effectiveHours（及原始 rawHours），
 * 按 CEFR 分段积分推进雅思估算分，同时计算距离下一 0.5 档还差的有效小时数与传统课堂省时。
 */
export function predictIeltsFromEffectiveHours(params: {
  currentIelts: number;
  effectiveHours: number;
  rawHours?: number;
  mode?: IeltsCalcMode;
}): IeltsPredictionResult {
  const { currentIelts, mode = 'overall' } = params;
  const startScore = Math.max(3.0, Math.min(9.0, currentIelts));
  const safeEffective = Math.max(0, params.effectiveHours);
  const safeRaw = Math.max(0, params.rawHours ?? safeEffective);

  let remainingHours = safeEffective;
  let score = startScore;
  let activeSeg = IELTS_SEGMENTS[IELTS_SEGMENTS.length - 1];

  for (const seg of IELTS_SEGMENTS) {
    if (score >= seg.to) continue;
    activeSeg = seg;
    if (remainingHours <= 0) break;

    const segHours = mode === 'lr_only' ? seg.lrHours : seg.overallHours;
    const span = seg.to - seg.from; // 0.5
    const remainingFraction = (seg.to - score) / span;
    const hoursToFinishSeg = segHours * remainingFraction;

    if (remainingHours >= hoursToFinishSeg) {
      remainingHours -= hoursToFinishSeg;
      score = seg.to;
      // 如果刚好踩到分段边界，推进到下一个分段作为当前活跃提示
      const nextIdx = IELTS_SEGMENTS.indexOf(seg) + 1;
      if (nextIdx < IELTS_SEGMENTS.length) {
        activeSeg = IELTS_SEGMENTS[nextIdx];
      }
    } else {
      score += (remainingHours / segHours) * span;
      remainingHours = 0;
      break;
    }
  }

  // 计算下一 0.5 档目标及剩余有效小时数
  let nextBandTarget: number | null = null;
  let hoursToNextBand = 0;
  let currentBandProgressPct = 100;

  if (score < 9.0) {
    const currentSeg =
      IELTS_SEGMENTS.find((seg) => score >= seg.from && score < seg.to) ??
      IELTS_SEGMENTS[IELTS_SEGMENTS.length - 1];
    nextBandTarget = currentSeg.to;
    const segHours = mode === 'lr_only' ? currentSeg.lrHours : currentSeg.overallHours;
    const fractionDone = (score - currentSeg.from) / (currentSeg.to - currentSeg.from);
    currentBandProgressPct = Math.max(0, Math.min(100, Math.round(fractionDone * 100)));
    hoursToNextBand = Number((segHours * (1 - fractionDone)).toFixed(1));
  }

  const equivalentTraditionalHours = safeEffective * TRADITIONAL_EFFICIENCY_RATIO;

  return {
    startIelts: Number(startScore.toFixed(2)),
    rawHours: Number(safeRaw.toFixed(1)),
    effectiveHours: Number(safeEffective.toFixed(1)),
    predictedIeltsExact: Number(score.toFixed(2)),
    predictedIeltsBand: roundToIeltsBand(score),
    ieltsGain: Number((score - startScore).toFixed(2)),
    cefr: activeSeg.cefr,
    conduitStage: activeSeg.conduitStage,
    nextBandTarget,
    hoursToNextBand,
    currentBandProgressPct,
    equivalentTraditionalHours: Number(equivalentTraditionalHours.toFixed(1)),
    savedHours: Number(Math.max(0, equivalentTraditionalHours - safeRaw).toFixed(1)),
  };
}

export interface IeltsMilestonePlan {
  band: number;
  cefr: string;
  cumulativeEffectiveHours: number;
  cumulativeRawHours: number;
  estimatedDay: number;
  conduitStage: string;
}

export interface IeltsPlanResult {
  requiredEffectiveHours: number;
  requiredRawHours: number;
  estimatedDays: number;
  estimatedMonths: number;
  milestones: IeltsMilestonePlan[];
}

/**
 * 反向规划：给定当前分、目标分、每日计划投入分钟数与有效质量系数，
 * 输出所需总有效/原始时长、预计周期与每 +0.5 分的 Conduit 里程碑。
 */
export function planHoursForTargetIelts(params: {
  currentIelts: number;
  targetIelts: number;
  dailyMinutes: number;
  mode?: IeltsCalcMode;
  qualityMultiplier?: number;
}): IeltsPlanResult {
  const { currentIelts, targetIelts, dailyMinutes, mode = 'overall', qualityMultiplier = 1.0 } = params;

  const start = Math.max(3.0, Math.min(9.0, currentIelts));
  const target = Math.max(start, Math.min(9.0, targetIelts));
  const multiplier = Math.max(0.2, Math.min(1.5, qualityMultiplier));
  const dailyHours = Math.max(0.1, dailyMinutes / 60);

  let totalEffectiveHours = 0;
  const milestones: IeltsMilestonePlan[] = [];

  for (const seg of IELTS_SEGMENTS) {
    if (target <= seg.from || start >= seg.to) continue;

    const overlapStart = Math.max(start, seg.from);
    const overlapEnd = Math.min(target, seg.to);
    const ratio = (overlapEnd - overlapStart) / (seg.to - seg.from);
    const segHours = (mode === 'lr_only' ? seg.lrHours : seg.overallHours) * ratio;

    totalEffectiveHours += segHours;
    const cumRaw = totalEffectiveHours / multiplier;

    milestones.push({
      band: Number(overlapEnd.toFixed(2)),
      cefr: seg.cefr,
      cumulativeEffectiveHours: Number(totalEffectiveHours.toFixed(1)),
      cumulativeRawHours: Number(cumRaw.toFixed(1)),
      estimatedDay: Math.ceil(cumRaw / dailyHours),
      conduitStage: seg.conduitStage,
    });
  }

  const requiredRawHours = totalEffectiveHours / multiplier;
  const estimatedDays = Math.ceil(requiredRawHours / dailyHours);

  return {
    requiredEffectiveHours: Number(totalEffectiveHours.toFixed(1)),
    requiredRawHours: Number(requiredRawHours.toFixed(1)),
    estimatedDays,
    estimatedMonths: Number((estimatedDays / 30).toFixed(1)),
    milestones,
  };
}
