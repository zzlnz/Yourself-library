# 基于可理解输入（FVR）的阅读时长与雅思提分换算规范

## 1. 文档定位与理论来源

本文档为英语阅读打卡、备考进度追踪或语言学习类产品的核心算法规范，基于 Bilibili 视频《这个视频将会颠覆你对英语学习的认知——总述·阅读篇》（BV1aD4y127GE，UP 主 Shy Lynn）所阐述的二语习得理论与实证数据，构建一套**“有效听读时长 ↔ 雅思（IELTS）分数提升”**的双向换算模型，可直接用于前后端开发落地。

### 核心理论支柱

- **可理解输入假说（Comprehensible Input / `i+1`）**：由南加州大学教授 Dr. Stephen Krashen 提出。语言习得来源于大量略高于当前水平的输入，输入必须“可理解”，过难会沦为噪音。
- **情感过滤假说（Affective Filter）**：材料越有趣、焦虑越低，大脑吸收效率越高；当材料扣人心弦（Compelling Input）让人进入心流（Flow）状态时，习得效率达到峰值。
- **自由自愿阅读（Free Voluntary Reading, FVR）**：自主选择感兴趣的分级读物、漫画、小说进行大量阅读，无需枯燥刷题和死记硬背。
- **阅读阶梯理论（Conduit Hypothesis）**：阅读能力发展遵循三阶段路径——**阶段 1（儿童读物/分级故事/漫画）→ 阶段 2（自由消遣通俗小说/杂志）→ 阶段 3（专业与学术文献）**。

### 模型校准的实证基准

| 来源 / 案例 | 投入方式与时长 | 成绩变化 | 换算基准意义 |
| :--- | :--- | :--- | :--- |
| **田中先生（Mr. Tanaka）**（Beniko Mason & Krashen 案例） | 第 2 年读 6,456 页（217h）+ 听故事课（30h），共 **247h** | 托业 475 → 655（+180 分），效率 **0.73 托业分/小时** | 确立中低分段（A2→B1）纯听读提速基准 |
| **日本英语专业大学生**（Pendergast, 2010） | 4 学期传统教学 + 阅读，约 **500h** | 托业 265 → 400（+135 分），效率 **0.27 托业分/小时** | 确立传统课堂效率对比基线（FVR 约为传统的 **2.7 倍**） |
| **UP 主 Shy Lynn 实证**（视频自述） | 2 年自由阅读（阶梯 1→2→3，无脱产备考、不背单词） | 雅思总分 **6.5 → 8.5**（口语 7.0→8.5，写作 5.5→7.5） | 校验高分段（B2→C1/C2）长期心流阅读的上限能力 |
| **剑桥英语官方指南**（Cambridge English） | 有指导学习（Guided Learning Hours） | 每跨 1 个 CEFR 大级约 **150–200h**（远距离母语者通常 +50%） | 校准 5.5 分以上高分衰减与四科全科耗时 |

---

## 2. 总体计算架构

因为托业（TOEIC L&R）与雅思（IELTS）的量表结构和考查维度不同，产品中**不能**简单使用单一线性乘法，必须采用以下三级数据流：

1. **原始时长清洗**：将用户记录的原始阅读/听力时长，结合视频三大原则（`i+1` 可理解度、情感过滤/趣味度、输入方式），折算为**有效输入时长（Effective Hours）**。
2. **分段积分推进**：以欧标（CEFR）为桥梁，按不同雅思分数段的边际难度进行**分段积分计算**（避免托业 945–990 高分天花板导致的线性失真）。
3. **双模式输出**：同时支持**“听读单项模式（FVR 理论模型）”**与**“雅思四科总分模式（含口语/写作修正）”**，并按雅思官方规则输出展示分（0.5 分一档）与精确进度分（保留 2 位小数）。

---

## 3. 步骤一：有效输入时长模型

视频明确指出，传统课程 2,000 小时中约 90% 消耗在显性技能学习（背词、语法讲解、刷题），真正可理解输入仅约 10%；而 Karen 强啃超出能力范围的原著时查词时间超过阅读本身，输入几乎失效。因此需要引入质量加权公式：

$$\text{EffectiveHours} = \text{RawHours} \times k_{\text{comp}} \times k_{\text{flow}} \times k_{\text{mode}}$$

### 系数配置表

| 维度 | 参数值 | 适用场景（对应视频概念） | 建议系数 |
| :--- | :--- | :--- | :--- |
| **可理解性** (`k_comp`) | `perfect_i_plus_1` | 刚好略高于当前水平，偶查词即可读懂大意（推荐默认） | `1.00` |
| **可理解性** (`k_comp`) | `too_easy` | 完全无生词的舒适区材料（巩固流畅度为主） | `0.75` |
| **可理解性** (`k_comp`) | `too_hard` | 频繁查词、句子吃力（如零基础硬啃《呼啸山庄》） | `0.40` |
| **可理解性** (`k_comp`) | `unintelligible` | 基本听不懂/看不懂（沦为背景噪音） | `0.10` |
| **情感过滤** (`k_flow`) | `compelling_flow` | 扣人心弦、忘记是外语，进入心流状态（Compelling Input） | `1.15` |
| **情感过滤** (`k_flow`) | `interesting` | 自主选择的有趣读物/播客（标准 FVR 状态，推荐默认） | `1.00` |
| **情感过滤** (`k_flow`) | `boring_task` | 无趣教材、任务式打卡（情感过滤网升高） | `0.60` |
| **情感过滤** (`k_flow`) | `anxious_drill` | 枯燥刷试卷、焦虑状态下硬背（效率趋近传统应试） | `0.37` |
| **输入方式** (`k_mode`) | `fvr_reading_listening` | 自由泛读 / 听故事 / 原版播客（默认） | `1.00` |
| **输入方式** (`k_mode`) | `traditional_class` | 传统语法讲解 + 刷题混合课堂（对应 0.27 / 0.73） | `0.37` |

---

## 4. 步骤二：托业 ↔ CEFR ↔ 雅思分段换算表

### 官方 CEFR 锚点

| CEFR 级别 | ETS 托业 L&R 最低总分 | 雅思官方对应分数段 |
| :--- | :--- | :--- |
| **A2（基础）** | 225 分（L 110 + R 115） | 3.0 – 3.5 分 |
| **B1（中级）** | 550 分（L 275 + R 275） | 4.0 – 5.0 分 |
| **B2（中高级）** | 785 分（L 400 + R 385） | 5.5 – 6.5 分 |
| **C1（高级）** | 945 分（L 490 + R 455） | 7.0 – 8.0 分 |
| **C2（精通）** | 超出托业量表上限（990） | 8.5 – 9.0 分 |

### 核心业务配置表：每提升 0.5 雅思分所需有效小时数

表格将每个 0.5 分区间设为独立分段，解决跨区间提分速度非线性变化的问题：

| 雅思提分区间 | CEFR 级别 | 对应托业区间 | 模式 A：仅听读（有效小时 / 0.5 分） | 模式 B：雅思总分（有效小时 / 0.5 分） | 对应阅读阶梯（Conduit） |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **3.0 → 3.5** | A2 | 225 → 388 | `165` | `190` | 阶段 1：儿童绘本 / 1–2 年级分级读物 |
| **3.5 → 4.0** | A2 | 388 → 550 | `165` | `190` | 阶段 1：2–3 年级章节书（如 *Magic Tree House*） |
| **4.0 → 4.5** | B1 | 550 → 628 | `120` | `155` | 阶段 1→2：青少年读物 / 慢速故事听力 |
| **4.5 → 5.0** | B1 | 628 → 707 | `115` | `165` | 阶段 2：入门通俗小说 / 漫画 / ESL 播客 |
| **5.0 → 5.5** | B1 | 707 → 785 | `115` | `180` | 阶段 2：畅销小说（如 *Sidney Sheldon*） |
| **5.5 → 6.0** | B2 | 785 → 838 | `125` | `200` | 阶段 2：原版小说 + 科普非虚构读物 |
| **6.0 → 6.5** | B2 | 838 → 892 | `145` | `230` | 阶段 2→3：主流外刊 + 原版长播客 + 输出训练 |
| **6.5 → 7.0** | B2 | 892 → 945 | `180` | `280` | 阶段 3：学术/专业资料阅读 + 高频写作口语纠错 |
| **7.0 → 7.5** | C1 | 945 → 975 | `220` | `340` | 阶段 3：深度外刊、学术专著与精准表达打磨 |
| **7.5 → 8.0** | C1 | 975 → 990 | `260` | `390` | 阶段 3：跨学科深度输入 + 母语级思辨输出 |
| **8.0 → 8.5** | C1/C2 | 托业封顶 | `300` | `440` | 阶段 3：高密度沉浸式原版输入与精细输出 |
| **8.5 → 9.0** | C2 | 托业封顶 | `350` | `500` | 阶段 3：接近母语者级别的长期文化与语域浸泡 |

### 模型回测校验（确保贴合视频结论）

1. **田中先生实证回测**：起点雅思 `3.77`（对应托业 475）+ 有效听读 `247h`（模式 A）→ 预测结果 **`4.72`**（对应托业约 660），与实测托业 655（约雅思 4.67）误差仅 `0.05` 分。
2. **视频“每天 1.5 小时、两年登顶”回测**：起点雅思 `4.0` + 每日 1.5h × 730 天 = `1,095h`。模式 A 标准状态（`k_flow=1.0`）预测达 **`7.64`（展示 7.5 分）**；若处于心流状态（`k_flow=1.15`，有效 `1,259h`）预测达 **`7.96`（展示 8.0 分）**，与视频原话高度一致。
3. **UP 主 Shy Lynn 两年 6.5 → 8.5 回测**：模式 B 从 `6.5` 到 `8.5` 共需有效时长 `1,450h`。在心流阅读状态下（`k_flow=1.15`）折合原始时长约 `1,260h`，两年平均每天约 **1.73 小时**，完全符合真实高强度自由阅读者的投入量级。

---

## 5. 接口规格设计（正向预测与反向规划）

### 接口 A：正向预测（已读时长 → 预计提升的雅思分数）

用于用户在打卡页面或模拟器中输入“当前水平 + 已读/计划阅读时长”，实时查看分数增长。

| 字段名 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `currentIelts` | `number` | 是 | 当前雅思分数，范围 `3.0` – `8.5` |
| `rawHours` | `number` | 是 | 原始听读总小时数（可由 `dailyMinutes / 60 * days` 计算） |
| `mode` | `'lr_only' \| 'overall'` | 否 | 默认 `'overall'`（四科总分）；`'lr_only'` 为纯听读单项 |
| `comprehensibility` | `string` | 否 | 可理解性档位，默认 `'perfect_i_plus_1'` |
| `engagement` | `string` | 否 | 情感过滤/趣味档位，默认 `'interesting'` |
| `studyType` | `string` | 否 | 输入方式，默认 `'fvr_reading_listening'` |

**返回字段**：`effectiveHours`（有效小时数）、`predictedIeltsExact`（精确预测分，2 位小数）、`predictedIeltsBand`（按雅思 0.25 进位规则圆整后的 0.5 档位分）、`ieltsGain`（净提升分值）、`equivalentTraditionalHours`（等效传统课堂小时数，约 `effectiveHours * 2.7`）、`savedHours`（相比传统学习节省的小时数）、`conduitStage`（推荐阅读阶梯）。

### 接口 B：反向规划（目标分数 → 所需时长与周期）

用于用户设定“当前分 → 目标分”和“每日可投入分钟数”，生成学习路线图与预计达标天数。

| 字段名 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `currentIelts` | `number` | 是 | 当前雅思分数（`3.0` – `8.5`） |
| `targetIelts` | `number` | 是 | 目标雅思分数（须大于 `currentIelts`，上限 `9.0`） |
| `dailyMinutes` | `number` | 是 | 每日计划投入分钟数（例如 `90` 表示每天 1.5 小时） |
| `mode` | `'lr_only' \| 'overall'` | 否 | 默认 `'overall'` |
| `comprehensibility` | `string` | 否 | 默认 `'perfect_i_plus_1'` |
| `engagement` | `string` | 否 | 默认 `'interesting'` |

**返回字段**：`requiredEffectiveHours`（所需有效小时数）、`requiredRawHours`（折合原始投入小时数）、`estimatedDays`（预计天数）、`estimatedMonths`（预计月数）、`milestones`（每提升 0.5 分的阶段里程碑数组，含对应天数与推荐材料阶段）。

---

## 6. 核心算法参考实现（TypeScript）

以下代码零外部依赖，可直接集成至 Web 前端、Node.js 后端或微信小程序项目中：

```typescript
export type CalcMode = 'lr_only' | 'overall';

export type ComprehensibilityKey =
  | 'perfect_i_plus_1'
  | 'too_easy'
  | 'too_hard'
  | 'unintelligible';

export type EngagementKey =
  | 'compelling_flow'
  | 'interesting'
  | 'boring_task'
  | 'anxious_drill';

export type StudyTypeKey = 'fvr_reading_listening' | 'traditional_class';

export interface BandSegment {
  from: number;
  to: number;
  cefr: string;
  toeicFrom: number | null;
  toeicTo: number | null;
  lrHours: number;      // 模式 A：仅听读每 +0.5 分所需有效小时
  overallHours: number; // 模式 B：雅思四科总分每 +0.5 分所需有效小时
  conduitStage: string;
}

export const QUALITY_FACTORS = {
  comprehensibility: {
    perfect_i_plus_1: 1.0,
    too_easy: 0.75,
    too_hard: 0.4,
    unintelligible: 0.1,
  },
  engagement: {
    compelling_flow: 1.15,
    interesting: 1.0,
    boring_task: 0.6,
    anxious_drill: 0.37,
  },
  studyType: {
    fvr_reading_listening: 1.0,
    traditional_class: 0.37,
  },
} as const;

export const TRADITIONAL_EFFICIENCY_RATIO = 0.73 / 0.27; // ≈ 2.7037

export const IELTS_SEGMENTS: BandSegment[] = [
  { from: 3.0, to: 3.5, cefr: 'A2', toeicFrom: 225, toeicTo: 388, lrHours: 165, overallHours: 190, conduitStage: '阶段 1：儿童绘本 / 1–2 年级分级读物' },
  { from: 3.5, to: 4.0, cefr: 'A2', toeicFrom: 388, toeicTo: 550, lrHours: 165, overallHours: 190, conduitStage: '阶段 1：2–3 年级章节书（如 Magic Tree House）' },
  { from: 4.0, to: 4.5, cefr: 'B1', toeicFrom: 550, toeicTo: 628, lrHours: 120, overallHours: 155, conduitStage: '阶段 1→2：青少年读物 / 慢速故事听力' },
  { from: 4.5, to: 5.0, cefr: 'B1', toeicFrom: 628, toeicTo: 707, lrHours: 115, overallHours: 165, conduitStage: '阶段 2：入门通俗小说 / 漫画 / ESL 播客' },
  { from: 5.0, to: 5.5, cefr: 'B1', toeicFrom: 707, toeicTo: 785, lrHours: 115, overallHours: 180, conduitStage: '阶段 2：畅销小说（如 Sidney Sheldon）' },
  { from: 5.5, to: 6.0, cefr: 'B2', toeicFrom: 785, toeicTo: 838, lrHours: 125, overallHours: 200, conduitStage: '阶段 2：原版小说 + 科普非虚构读物' },
  { from: 6.0, to: 6.5, cefr: 'B2', toeicFrom: 838, toeicTo: 892, lrHours: 145, overallHours: 230, conduitStage: '阶段 2→3：主流外刊 + 原版播客 + 输出训练' },
  { from: 6.5, to: 7.0, cefr: 'B2', toeicFrom: 892, toeicTo: 945, lrHours: 180, overallHours: 280, conduitStage: '阶段 3：学术资料阅读 + 写作口语专项纠错' },
  { from: 7.0, to: 7.5, cefr: 'C1', toeicFrom: 945, toeicTo: 975, lrHours: 220, overallHours: 340, conduitStage: '阶段 3：深度外刊与学术专著' },
  { from: 7.5, to: 8.0, cefr: 'C1', toeicFrom: 975, toeicTo: 990, lrHours: 260, overallHours: 390, conduitStage: '阶段 3：跨学科深度输入 + 高阶思辨输出' },
  { from: 8.0, to: 8.5, cefr: 'C1/C2', toeicFrom: null, toeicTo: null, lrHours: 300, overallHours: 440, conduitStage: '阶段 3：高密度沉浸式原版输入' },
  { from: 8.5, to: 9.0, cefr: 'C2', toeicFrom: null, toeicTo: null, lrHours: 350, overallHours: 500, conduitStage: '阶段 3：母语级语域与文化沉浸' },
];

/** 按雅思官方规则将分数圆整到最接近的 0.5 档（如 6.25 -> 6.5, 6.75 -> 7.0） */
export function roundToIeltsBand(score: number): number {
  const clamped = Math.max(3.0, Math.min(9.0, score));
  return Math.round(clamped * 2) / 2;
}

/** 计算质量综合系数 */
export function getQualityMultiplier(
  comprehensibility: ComprehensibilityKey = 'perfect_i_plus_1',
  engagement: EngagementKey = 'interesting',
  studyType: StudyTypeKey = 'fvr_reading_listening'
): number {
  return (
    QUALITY_FACTORS.comprehensibility[comprehensibility] *
    QUALITY_FACTORS.engagement[engagement] *
    QUALITY_FACTORS.studyType[studyType]
  );
}

/** 正向预测：给定当前雅思分数与原始阅读时长，计算预计提升后的分数 */
export function predictIeltsFromHours(params: {
  currentIelts: number;
  rawHours: number;
  mode?: CalcMode;
  comprehensibility?: ComprehensibilityKey;
  engagement?: EngagementKey;
  studyType?: StudyTypeKey;
}) {
  const {
    currentIelts,
    rawHours,
    mode = 'overall',
    comprehensibility = 'perfect_i_plus_1',
    engagement = 'interesting',
    studyType = 'fvr_reading_listening',
  } = params;

  const startScore = Math.max(3.0, Math.min(9.0, currentIelts));
  const multiplier = getQualityMultiplier(comprehensibility, engagement, studyType);
  const effectiveHours = Math.max(0, rawHours) * multiplier;

  let remainingHours = effectiveHours;
  let score = startScore;
  let activeStage = IELTS_SEGMENTS[IELTS_SEGMENTS.length - 1].conduitStage;

  for (const seg of IELTS_SEGMENTS) {
    if (score >= seg.to) continue;
    activeStage = seg.conduitStage;
    if (remainingHours <= 0) break;

    const segHours = mode === 'lr_only' ? seg.lrHours : seg.overallHours;
    const span = seg.to - seg.from; // 0.5
    const remainingFraction = (seg.to - score) / span;
    const hoursToFinishSeg = segHours * remainingFraction;

    if (remainingHours >= hoursToFinishSeg) {
      remainingHours -= hoursToFinishSeg;
      score = seg.to;
    } else {
      score += (remainingHours / segHours) * span;
      remainingHours = 0;
      break;
    }
  }

  const equivalentTraditionalHours = effectiveHours * TRADITIONAL_EFFICIENCY_RATIO;

  return {
    effectiveHours: Number(effectiveHours.toFixed(1)),
    predictedIeltsExact: Number(score.toFixed(2)),
    predictedIeltsBand: roundToIeltsBand(score),
    ieltsGain: Number((score - startScore).toFixed(2)),
    equivalentTraditionalHours: Number(equivalentTraditionalHours.toFixed(1)),
    savedHours: Number(Math.max(0, equivalentTraditionalHours - rawHours).toFixed(1)),
    conduitStage: activeStage,
  };
}

/** 反向规划：给定起点、目标分数和每日投入分钟数，计算所需时长与阶段里程碑 */
export function planHoursForTargetIelts(params: {
  currentIelts: number;
  targetIelts: number;
  dailyMinutes: number;
  mode?: CalcMode;
  comprehensibility?: ComprehensibilityKey;
  engagement?: EngagementKey;
  studyType?: StudyTypeKey;
}) {
  const {
    currentIelts,
    targetIelts,
    dailyMinutes,
    mode = 'overall',
    comprehensibility = 'perfect_i_plus_1',
    engagement = 'interesting',
    studyType = 'fvr_reading_listening',
  } = params;

  const start = Math.max(3.0, Math.min(9.0, currentIelts));
  const target = Math.max(start, Math.min(9.0, targetIelts));
  const multiplier = Math.max(
    0.05,
    getQualityMultiplier(comprehensibility, engagement, studyType)
  );
  const dailyHours = Math.max(0.1, dailyMinutes / 60);

  let totalEffectiveHours = 0;
  const milestones: Array<{
    band: number;
    cumulativeEffectiveHours: number;
    cumulativeRawHours: number;
    estimatedDay: number;
    conduitStage: string;
  }> = [];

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
```

---

## 7. 产品设计落地与防误解提示

1. **双数值展示体验**：雅思官方成绩以 `0.5` 分一档跳变，用户在阅读前几十小时内可能看不到 `predictedIeltsBand` 变化。UI 端建议主进度条展示精确值（如 `5.50 → 5.68`），配合“距离下一档 6.0 还差 XX 小时”的倒计时，强化持续阅读的正反馈。
2. **听读与四科模式切换**：默认提供 **“雅思总分模式”** 与 **“听读单项模式”** 的切换开关，并在界面标注说明：纯听读输入可直接拉动听力与阅读，但目标 6.0 以上时需在四科模式下补充口语和写作输出训练。
3. **动态 `i+1` 引导提示**：当用户连续多次打卡选择“偏难（频繁查词）”时，产品应主动弹出类似视频中 Karen 案例的提示——建议降低 1–2 个阅读难度等级，避免情感过滤墙拉高导致弃坑。
4. **对比激励卡片**：可在统计页展示“相比传统课堂（0.27 托业分/小时），你通过自由阅读大约节省了 `savedHours` 小时”，直观呼应视频核心卖点。
