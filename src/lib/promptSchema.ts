import type { TopicMeta } from '../data/rulesAndMilestones';
import type {
  AiPromptConfig,
  LanguageAbilitySnapshot,
  OptionalBookPromptFieldId,
} from '../types/lexiscope';

export type BookPromptFieldId =
  | 'title'
  | 'author'
  | 'words'
  | 'topics'
  | 'lexile'
  | 'series'
  | OptionalBookPromptFieldId;

export interface PromptSystemContext {
  topics: TopicMeta[];
  existingSeries: string[];
  abilitySnapshot?: LanguageAbilitySnapshot;
  singleBookTitle?: string;
}

export interface BookPromptFieldDef {
  id: BookPromptFieldId;
  core: boolean;
  uiLabel: string;
  uiHint: string;
  excelHeaders: readonly string[];
  headerAliases: readonly string[];
  exampleValues: readonly [string, string];
  buildRule: (ctx: PromptSystemContext) => string;
}

/**
 * 书目 AI 提示词与导入解析单一事实源（Schema Registry）
 * 后续新增书目字段时，只需在此处注册 1 项，提示词规则、Excel 模板表头与导入表头别名自动同步。
 */
export const BOOK_PROMPT_FIELDS: readonly BookPromptFieldDef[] = [
  {
    id: 'title',
    core: true,
    uiLabel: '书名',
    uiHint: '英文原版书名',
    excelHeaders: ['书名'],
    headerAliases: ['title', '书名', '书本名字', '书本名称', '英文书名', '原版书名', 'name', 'book', 'booktitle'],
    exampleValues: ['The Martian', 'DKfindout! Volcanoes'],
    buildRule: () => '书名：准确英文原版书名',
  },
  {
    id: 'author',
    core: true,
    uiLabel: '作者',
    uiHint: '英文原版作者名',
    excelHeaders: ['作者'],
    headerAliases: ['author', 'authors', '作者', '英文作者', '作者名'],
    exampleValues: ['Andy Weir', 'DK'],
    buildRule: () => '作者：英文原版作者名',
  },
  {
    id: 'words',
    core: true,
    uiLabel: '词数',
    uiHint: '英文总词数（整数）',
    excelHeaders: ['词数'],
    headerAliases: ['words', 'estimatedwords', 'wordcount', '词数', '总词数', '预估词数', '英文词数'],
    exampleValues: ['95000', '4500'],
    buildRule: () => '词数：英文总词数（纯整数；优先查 AR BookFinder / 出版社数据，无则按页数与体裁估算）',
  },
  {
    id: 'topics',
    core: true,
    uiLabel: '主标签 / 副标签',
    uiHint: '1 个主标签 + 最多 2 个副标签',
    excelHeaders: ['主标签', '副标签'],
    headerAliases: ['topic', 'topics', '标签', '主题', '题材', '分类', '题材标签'],
    exampleValues: ['太空宇宙', '自然灾害'],
    buildRule: (ctx) => {
      const labels = ctx.topics.map((t) => t.label).join('、');
      return `标签：1 个主标签 + 最多 2 个副标签（副标签可空，多个用英文逗号分隔），仅限以下 ${ctx.topics.length} 选：${labels}`;
    },
  },
  {
    id: 'lexile',
    core: true,
    uiLabel: '蓝思值',
    uiHint: '多平台交叉校验官方蓝思值',
    excelHeaders: ['蓝思值'],
    headerAliases: ['lexile', '蓝思', '蓝思值', 'lexile值', '官方蓝思值', '蓝思等级'],
    exampleValues: ['HL680L', 'IG870L'],
    buildRule: () =>
      '蓝思值：务必在 Lexile Hub、Scholastic Book Wizard、Open Library 等多平台交叉校验，以 Lexile 官方值为准，保留 NC/IG/HL 前缀（如 520L、IG870L）；确实无官方记录填「未评级」，禁止编造',
  },
  {
    id: 'series',
    core: true,
    uiLabel: '系列',
    uiHint: '自动注入书库已有系列清单',
    excelHeaders: ['系列'],
    headerAliases: ['series', '系列', '所属系列', 'collection'],
    exampleValues: ['硬核成人科普与科幻', 'DK findout!'],
    buildRule: (ctx) =>
      ctx.existingSeries.length > 0
        ? `系列：优先原样归入我现有书单系列之一；若属其他明确英文丛书请填规范系列名，独立单行本可按题材归入合适书单或留空。现有系列：\n   ${ctx.existingSeries.join('、')}`
        : '系列：优先填规范英文丛书系列名（如 NG Kids Level 1、DK findout!）；独立单行本可按题材归入合适书单或留空',
  },
  // --- 以下为默认关闭、按需勾选的可选扩展字段 ---
  {
    id: 'highlightZh',
    core: false,
    uiLabel: '中文简介',
    uiHint: '一句话科普/内容看点（≤25字）',
    excelHeaders: ['中文简介'],
    headerAliases: ['highlight', 'highlightzh', '中文简介', '简介', '亮点', '备注', 'note'],
    exampleValues: ['硬核火星求生与幽默科学日记', '全彩火山喷发与板块结构图鉴'],
    buildRule: () => '中文简介：一句话中文科普/内容看点（≤25字，简明有趣）',
  },
  {
    id: 'recommendedFormat',
    core: false,
    uiLabel: '推荐格式',
    uiHint: 'PDF / EPUB / EPUB / PDF',
    excelHeaders: ['推荐格式'],
    headerAliases: ['format', 'recommendedformat', '格式', '推荐格式'],
    exampleValues: ['EPUB', 'PDF'],
    buildRule: () => '推荐格式：仅填 PDF、EPUB 或 EPUB / PDF（图鉴绘本填 PDF，章节小说填 EPUB）',
  },
  {
    id: 'stage',
    core: false,
    uiLabel: '所属阶段',
    uiHint: '0~3 阶梯分级整数',
    excelHeaders: ['所属阶段'],
    headerAliases: ['stage', '阶段', '所属阶段'],
    exampleValues: ['2', '3'],
    buildRule: () => '所属阶段：填 0~3 整数（0=<490L热身 / 1=490-670L / 2=671-840L / 3=>840L）',
  },
];

const SECONDARY_EXAMPLE_VALUES: Partial<Record<BookPromptFieldId, readonly [string, string]>> = {
  topics: ['故事小说, 自然科学', '自然科学'],
};

const FIELD_MAP = new Map<BookPromptFieldId, BookPromptFieldDef>(
  BOOK_PROMPT_FIELDS.map((f) => [f.id, f])
);

export const PRIMARY_TOPIC_HEADER_ALIASES = ['主标签', '主分类', '主题标签', 'primarytopic', 'maintopic'];
export const SECONDARY_TOPIC_HEADER_ALIASES = [
  '副标签',
  '副标签1',
  '副标签2',
  '副标签一',
  '副标签二',
  'subtopic',
  'subtopics',
  'subtopic1',
  'subtopic2',
  'secondarytopic',
  'secondarytopics',
];

export function getFieldAliases(id: BookPromptFieldId): string[] {
  const field = FIELD_MAP.get(id);
  return field ? [...field.headerAliases] : [];
}

export function getActivePromptFields(config?: AiPromptConfig): BookPromptFieldDef[] {
  const enabled = new Set<OptionalBookPromptFieldId>(config?.enabledOptionalFields ?? []);
  return BOOK_PROMPT_FIELDS.filter((field) => field.core || enabled.has(field.id as OptionalBookPromptFieldId));
}

export function getPromptExcelHeaders(config?: AiPromptConfig): string[] {
  return getActivePromptFields(config).flatMap((field) => [...field.excelHeaders]);
}

export function buildAiExcelTemplateRows(config?: AiPromptConfig): string[][] {
  const active = getActivePromptFields(config);
  const headers = active.flatMap((field) => [...field.excelHeaders]);
  const makeSampleRow = (rowIndex: 0 | 1): string[] =>
    active.flatMap((field) => {
      if (field.excelHeaders.length === 2) {
        const secondary = SECONDARY_EXAMPLE_VALUES[field.id] ?? ['', ''];
        return [field.exampleValues[rowIndex], secondary[rowIndex]];
      }
      return [field.exampleValues[rowIndex]];
    });
  return [headers, makeSampleRow(0), makeSampleRow(1)];
}

export const PROMPT_TEMPLATE_VARIABLES: ReadonlyArray<{ token: string; desc: string }> = [
  { token: '{{字段规则}}', desc: '自动展开当前启用的编号字段规则' },
  { token: '{{单本输出项}}', desc: '单本逐行输出字段名列表' },
  { token: '{{表头}}', desc: '批量 Excel 固定表头（以 | 分隔）' },
  { token: '{{标签}}', desc: '全部可用主题标签（含自定义标签）' },
  { token: '{{标签数}}', desc: '可用主题标签总数' },
  { token: '{{现有系列}}', desc: '书库真实系列清单' },
  { token: '{{当前蓝思区间}}', desc: '当前通畅区与黄金 i+1 区间参考' },
];

export const DEFAULT_AI_BOOK_PROMPT_TEMPLATE = [
  '你是英文原版书目核验助手。我只提供英文书名（单本发书名，批量发 Excel 表格），请联网核验后补全以下字段：',
  '',
  '{{字段规则}}',
  '',
  '输出要求：',
  '- 单本：按「{{单本输出项}}」逐行简洁输出，方便我手动录入。',
  '- 批量（收到 Excel 或多本书）：按固定表头 `{{表头}}` 补全全部书目，直接导出为 `.xlsx` Excel 文件（若无法导出文件则输出标准 CSV 代码块）。',
].join('\n');

export function formatAbilityContextLine(snapshot?: LanguageAbilitySnapshot): string {
  if (!snapshot) return '';
  return `当前阅读能力参考：通畅区 ${snapshot.fluentRange.min}–${snapshot.fluentRange.max}L，黄金 i+1 区 ${snapshot.iPlusOneRange.min}–${snapshot.iPlusOneRange.max}L（CEFR ${snapshot.cefr}）`;
}

export function renderPromptTemplate(
  template: string,
  ctx: PromptSystemContext,
  config?: AiPromptConfig
): string {
  const activeFields = getActivePromptFields(config);
  const rulesText = activeFields
    .map((field, idx) => `${idx + 1}. ${field.buildRule(ctx)}`)
    .join('\n');
  const headers = activeFields.flatMap((field) => [...field.excelHeaders]);
  const singleOutputItems = headers.join(' / ');
  const tableHeaderLine = headers.join(' | ');
  const topicLabels = ctx.topics.map((t) => t.label).join('、');
  const seriesText = ctx.existingSeries.length > 0 ? ctx.existingSeries.join('、') : '暂无预设系列';
  const abilityText = formatAbilityContextLine(ctx.abilitySnapshot);

  const replacements: Record<string, string> = {
    '{{字段规则}}': rulesText,
    '{{单本输出项}}': singleOutputItems,
    '{{表头}}': tableHeaderLine,
    '{{标签}}': topicLabels,
    '{{标签数}}': String(ctx.topics.length),
    '{{现有系列}}': seriesText,
    '{{当前蓝思区间}}': abilityText,
  };

  let output = template;
  for (const [token, value] of Object.entries(replacements)) {
    output = output.split(token).join(value);
  }
  return output.trim();
}
