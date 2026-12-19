import { getAllTopics } from '../data/rulesAndMilestones';
import type {
  AiPromptConfig,
  BookItem,
  CustomTopicDef,
  LanguageAbilitySnapshot,
} from '../types/lexiscope';
import {
  buildAiExcelTemplateRows,
  DEFAULT_AI_BOOK_PROMPT_TEMPLATE,
  formatAbilityContextLine,
  getPromptExcelHeaders,
  renderPromptTemplate,
} from './promptSchema';

export const GENERIC_SERIES_PLACEHOLDERS = new Set([
  '个人自由书单',
  '自定义导入书单',
  '个人精选科普',
  '本地电子书导入',
  '独立书目',
]);

// 默认极简 7 列表头与模板（保持与历史导入契约完全兼容）
export const AI_EXCEL_HEADERS = getPromptExcelHeaders();
export const AI_EXCEL_TEMPLATE_ROWS: string[][] = buildAiExcelTemplateRows();

/**
 * 提取书库中真实存在的书单系列名（自动过滤「个人自由书单」等泛化占位名）
 * 按各系列最小 stage 升序排列，保留首次出现顺序
 */
export function extractKnownSeriesList(books: Pick<BookItem, 'series' | 'stage'>[]): string[] {
  const minStageBySeries = new Map<string, { stage: number; order: number }>();
  let order = 0;

  for (const book of books) {
    const clean = book.series?.trim();
    if (!clean || GENERIC_SERIES_PLACEHOLDERS.has(clean)) continue;
    const existing = minStageBySeries.get(clean);
    if (!existing) {
      minStageBySeries.set(clean, { stage: book.stage, order });
      order += 1;
    } else if (book.stage < existing.stage) {
      existing.stage = book.stage;
    }
  }

  return Array.from(minStageBySeries.entries())
    .sort((a, b) => a[1].stage - b[1].stage || a[1].order - b[1].order)
    .map(([series]) => series);
}

export interface BuildAiBookPromptOptions {
  singleBookTitle?: string;
  existingSeries?: string[];
  customTopics?: CustomTopicDef[];
  abilitySnapshot?: LanguageAbilitySnapshot;
  config?: AiPromptConfig;
}

/**
 * 构造发送给外部 AI 的精炼自适应提示词：
 * - 默认配置下保持极简 7 字段（书名 / 作者 / 词数 / 主标签 / 副标签 / 蓝思值 / 系列）
 * - 自动同步自定义主题标签、书库真实系列、可选扩展字段与自定义模板变量
 */
export function buildAiBookLookupPrompt(options?: BuildAiBookPromptOptions): string {
  const cleanSeries = Array.from(
    new Set(
      (options?.existingSeries ?? [])
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && !GENERIC_SERIES_PLACEHOLDERS.has(s))
    )
  );
  const allTopics = getAllTopics(options?.customTopics);
  const config = options?.config;
  const rawTemplate = config?.customTemplate?.trim()
    ? config.customTemplate
    : DEFAULT_AI_BOOK_PROMPT_TEMPLATE;

  const rendered = renderPromptTemplate(
    rawTemplate,
    {
      topics: allTopics,
      existingSeries: cleanSeries,
      abilitySnapshot: options?.abilitySnapshot,
      singleBookTitle: options?.singleBookTitle,
    },
    config
  );

  const tailParts: string[] = [];

  if (
    config?.includeAbilityContext &&
    options?.abilitySnapshot &&
    !rawTemplate.includes('{{当前蓝思区间}}')
  ) {
    const abilityLine = formatAbilityContextLine(options.abilitySnapshot);
    if (abilityLine) tailParts.push(abilityLine);
  }

  const extra = config?.extraInstruction?.trim();
  if (extra) {
    tailParts.push(`补充要求：${extra}`);
  }

  const trimmedTitle = options?.singleBookTitle?.trim();
  if (trimmedTitle) {
    tailParts.push(`本次查询书名：${trimmedTitle}`);
  }

  if (tailParts.length === 0) {
    return rendered;
  }
  return `${rendered}\n\n${tailParts.join('\n')}`;
}
