import { MAX_BOOK_TOPICS, VALID_TOPIC_KEYS } from '@/data/rulesAndMilestones';
import type {
  BookItem,
  CustomTopicDef,
  LexilePrefix,
  LexileSource,
  RecommendedFormat,
  Stage,
  TopicKey,
} from '@/types/lexiscope';
import { extractKnownSeriesList } from './aiBookPrompt';
import { createId } from '@/lib/utils/dateUtils';
import {
  getFieldAliases,
  PRIMARY_TOPIC_HEADER_ALIASES,
  SECONDARY_TOPIC_HEADER_ALIASES,
} from './promptSchema';
import { inferSeriesFromContext, inferTopicsFromTitle } from './readabilityEstimator';
import { parseXlsxToRows } from './xlsxCodec';

export interface ImportedBookCandidate {
  title: string;
  author?: string;
  exactSearchTitle?: string;
  series: string;
  stage: Stage;
  lexile: number | null;
  lexilePrefix?: LexilePrefix;
  lexileLabel?: string;
  lexileSource?: LexileSource;
  topics: TopicKey[];
  estimatedWords: number;
  recommendedFormat: RecommendedFormat;
  highlightZh?: string;
  formatNote?: string;
  isAcquired: boolean;
}

export interface DuplicateBookConflict {
  existingBook: BookItem;
  incoming: ImportedBookCandidate;
}

export interface BookOverwriteUpdate {
  existingId: string;
  candidate: ImportedBookCandidate;
}

export interface BookImportParseResult {
  candidates: ImportedBookCandidate[];
  duplicateTitles: string[];
  conflicts: DuplicateBookConflict[];
  warnings: string[];
}

const TOPIC_ALIAS_MAP: Record<string, TopicKey> = {
  space: 'space',
  太空: 'space',
  太空宇宙: 'space',
  宇宙: 'space',
  ocean: 'ocean',
  海洋: 'ocean',
  海洋生物: 'ocean',
  disaster: 'disaster',
  灾害: 'disaster',
  自然灾害: 'disaster',
  engineering: 'engineering',
  工程: 'engineering',
  机械: 'engineering',
  机械工程: 'engineering',
  ancient: 'ancient',
  古文明: 'ancient',
  考古: 'ancient',
  古文明考古: 'ancient',
  science: 'science',
  科普: 'science',
  科学: 'science',
  自然科学: 'science',
  story: 'story',
  小说: 'story',
  故事: 'story',
  故事小说: 'story',
  fiction: 'story',
  comic: 'comic',
  漫画: 'comic',
  绘本: 'comic',
  漫画绘本: 'comic',
  general: 'general',
  泛读: 'general',
  自由泛读: 'general',
  闲书: 'general',
};

export function normalizeBookTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[《》"'`’“”]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeSeriesKey(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[–—−]/g, '-')
    .replace(/[!！:：'"`’“”()（）[\]]/g, '')
    .replace(/\s*-\s*/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

const SERIES_ALIAS_RULES: Array<{ regex: RegExp; target: string }> = [
  { regex: /^(?:national geographic kids|ng kids)(?:\s+readers)?\s*(?:level\s*1|l1)$/i, target: 'NG Kids Level 1' },
  { regex: /^(?:national geographic kids|ng kids)(?:\s+readers)?\s*(?:level\s*2|l2)$/i, target: 'NG Kids Level 2' },
  { regex: /^(?:national geographic kids|ng kids)(?:\s+readers)?\s*(?:level\s*2\s*[-–—]\s*3|l2\s*[-–—]\s*3)$/i, target: 'NG Kids Level 2–3' },
  { regex: /^(?:national geographic kids|ng kids)(?:\s+readers)?\s*(?:level\s*3|l3)$/i, target: 'DK Readers L3–L4 & NG L3 高阶' },
  { regex: /^dk\s+readers?\s*(?:level\s*1|l1)$/i, target: 'DK Readers Level 1' },
  { regex: /^dk\s+readers?\s*(?:level\s*2\s*[-–—]\s*3|l2\s*[-–—]\s*3|level\s*2|l2)$/i, target: 'DK Readers Level 2–3' },
  { regex: /^dk\s+readers?\s*(?:l3\s*[-–—]\s*l4|level\s*3\s*[-–—]\s*4|level\s*3|level\s*4|l3|l4)/i, target: 'DK Readers L3–L4 & NG L3 高阶' },
  { regex: /^dk\s*find\s*out!?$/i, target: 'DK findout!' },
  { regex: /^dk\s+eyewitness(?:\s+books)?$/i, target: 'DK Eyewitness' },
  { regex: /^(?:the\s+)?magic\s+school\s+bus(?:\s+chapter\s+books)?$/i, target: 'Magic School Bus Chapter Books' },
  { regex: /^(?:magic\s+tree\s+house\s+)?fact\s+tracker$/i, target: 'Fact Tracker' },
  { regex: /^i\s+survived$/i, target: 'I Survived' },
  { regex: /^(?:who\s+was|who\s+hq|who\s+is|who\s+were)$/i, target: 'Who Was' },
  { regex: /^(?:硬核科普|硬核成人科普|成人科普与科幻)$/i, target: '硬核成人科普与科幻' },
];

function buildExistingBookIndex(existingBooks: BookItem[]): Map<string, BookItem> {
  const map = new Map<string, BookItem>();
  for (const book of existingBooks) {
    const titleKey = normalizeBookTitle(book.title);
    if (titleKey && !map.has(titleKey)) {
      map.set(titleKey, book);
    }
    if (book.exactSearchTitle) {
      const exactKey = normalizeBookTitle(book.exactSearchTitle);
      if (exactKey && !map.has(exactKey)) {
        map.set(exactKey, book);
      }
    }
  }
  return map;
}

/**
 * 智能解析并对齐目标书单系列：
 * 1. AI/表格填了系列名：先归一化/别名吸附到已有系列；若是新丛书则原样保留
 * 2. 未填系列名：按书名与分级自动推断对应已有系列，其次尝试书名包含已有系列名，最后才回退 defaultSeries
 */
export function resolveTargetSeries(
  rawSeries: string | undefined,
  title: string,
  lexile: number | null,
  stage: Stage,
  existingBooks: BookItem[],
  defaultSeries: string
): string {
  const knownSeries = extractKnownSeriesList(existingBooks);
  const knownByNorm = new Map<string, string>();
  for (const s of knownSeries) {
    const key = normalizeSeriesKey(s);
    if (key && !knownByNorm.has(key)) knownByNorm.set(key, s);
  }

  const alignToKnown = (candidateSeries: string): string | null => {
    const norm = normalizeSeriesKey(candidateSeries);
    if (!norm) return null;
    const direct = knownByNorm.get(norm);
    if (direct) return direct;

    for (const rule of SERIES_ALIAS_RULES) {
      if (rule.regex.test(candidateSeries.trim()) || rule.regex.test(norm)) {
        const targetHit = knownByNorm.get(normalizeSeriesKey(rule.target));
        if (targetHit) return targetHit;
      }
    }
    return null;
  };

  const cleanedRaw = (rawSeries ?? '').trim();
  const hasExplicitSeries =
    cleanedRaw.length > 0 && !/^(无|空|暂无|独立|none|null|n\/a|na|-|—)$/i.test(cleanedRaw);

  if (hasExplicitSeries) {
    return alignToKnown(cleanedRaw) ?? cleanedRaw;
  }

  // 无显式系列时，根据书名与分级智能推断
  const inferred = inferSeriesFromContext(title, undefined, '__NO_SERIES__');
  if (inferred !== '__NO_SERIES__') {
    if (inferred === 'NG Kids Readers') {
      const levelCandidate =
        /\b(?:level\s*1|l1)\b/i.test(title) || stage === 0 || (lexile !== null && lexile < 490)
          ? 'NG Kids Level 1'
          : /\b(?:level\s*3|l3)\b/i.test(title) || stage === 3 || (lexile !== null && lexile > 800)
            ? 'DK Readers L3–L4 & NG L3 高阶'
            : /\b(?:level\s*2\s*[-–—]\s*3|l2\s*[-–—]\s*3)\b/i.test(title)
              ? 'NG Kids Level 2–3'
              : 'NG Kids Level 2';
      return alignToKnown(levelCandidate) ?? levelCandidate;
    }
    if (inferred === 'DK Readers') {
      const levelCandidate =
        /\b(?:level\s*1|l1)\b/i.test(title) || stage === 0 || (lexile !== null && lexile < 490)
          ? 'DK Readers Level 1'
          : /\b(?:level\s*3|level\s*4|l3|l4)\b/i.test(title) || stage === 3 || (lexile !== null && lexile > 800)
            ? 'DK Readers L3–L4 & NG L3 高阶'
            : 'DK Readers Level 2–3';
      return alignToKnown(levelCandidate) ?? levelCandidate;
    }
    return alignToKnown(inferred) ?? inferred;
  }

  // 兜底检查书名是否直接包含已有真实系列名
  const normTitle = normalizeSeriesKey(title);
  for (const s of knownSeries) {
    const normS = normalizeSeriesKey(s);
    if (normS.length >= 4 && normTitle.includes(normS)) {
      return s;
    }
  }

  return defaultSeries;
}

function parseTopicList(
  raw: unknown,
  fallback: TopicKey = 'general',
  customTopics: CustomTopicDef[] = []
): TopicKey[] {
  if (Array.isArray(raw)) {
    const valid = raw
      .map((item) => mapTopicToken(String(item), customTopics))
      .filter((t): t is TopicKey => Boolean(t));
    return valid.length > 0 ? Array.from(new Set(valid)) : [fallback];
  }
  if (typeof raw === 'string' && raw.trim()) {
    const tokens = raw
      .split(/[,，;/；、\s]+/)
      .map((tok) => mapTopicToken(tok, customTopics))
      .filter((t): t is TopicKey => Boolean(t));
    return tokens.length > 0 ? Array.from(new Set(tokens)) : [fallback];
  }
  return [fallback];
}

function mapTopicToken(token: string, customTopics: CustomTopicDef[] = []): TopicKey | null {
  const clean = token.trim().toLowerCase();
  if (!clean) return null;
  if (VALID_TOPIC_KEYS.has(clean)) return clean;
  if (TOPIC_ALIAS_MAP[clean]) return TOPIC_ALIAS_MAP[clean];
  for (const ct of customTopics) {
    if (ct.key.toLowerCase() === clean) return ct.key;
    if (ct.label.trim().toLowerCase() === clean) return ct.key;
    if (ct.enLabel && ct.enLabel.trim().toLowerCase() === clean) return ct.key;
    if (ct.aliases?.some((a) => a.trim().toLowerCase() === clean)) return ct.key;
  }
  return null;
}

function inferStageFromLexile(lexile: number | null): Stage {
  if (lexile === null) return 1;
  if (lexile < 490) return 0;
  if (lexile <= 670) return 1;
  if (lexile <= 840) return 2;
  return 3;
}

function parseLexileSpec(
  raw: unknown,
  fallback: number,
  options?: { emptyAsNull?: boolean }
): { lexile: number | null; lexilePrefix?: LexilePrefix; lexileLabel?: string; isEstimated?: boolean } {
  if (raw === null) {
    return { lexile: null, lexileLabel: '未评级' };
  }
  if (typeof raw === 'string') {
    const trimmed = raw
      .replace(/^\*{1,2}|\*{1,2}$/g, '')
      .trim();
    if (!trimmed) {
      if (options?.emptyAsNull) {
        return { lexile: null, lexileLabel: '未评级' };
      }
      return { lexile: fallback, lexileLabel: `${fallback}L` };
    }
    if (/^(null|none|n\/a|na|-|—|–|未评级|无|暂无|无官方记录|无公开.*|unrated)$/i.test(trimmed)) {
      return { lexile: null, lexileLabel: '未评级' };
    }

    const isEstimated = /^[~≈约]/.test(trimmed);
    const cleaned = trimmed.replace(/^[~≈约]\s*/, '').trim();

    // BR（Beginning Reader）格式：如 BR100L / BR
    const brMatch = cleaned.match(/^BR\s*(\d*)\s*L?$/i);
    if (brMatch) {
      const label = brMatch[1] ? `BR${brMatch[1]}L` : 'BR';
      return { lexile: 200, lexileLabel: isEstimated ? `~${label}` : label, isEstimated };
    }

    // 标准 NC / IG / HL 前缀
    const prefixMatch = cleaned.match(/^(NC|IG|HL)\s*(\d{2,4})\s*L?$/i);
    if (prefixMatch) {
      const prefix = prefixMatch[1].toUpperCase() as LexilePrefix;
      const val = Math.max(200, Math.min(1600, Math.round(Number(prefixMatch[2]))));
      const label = `${prefix}${val}L`;
      return { lexile: val, lexilePrefix: prefix, lexileLabel: isEstimated ? `~${label}` : label, isEstimated };
    }

    // 其他常见官方前缀（AD / GN / NP 等），提取数值并保留原标签
    const otherPrefixMatch = cleaned.match(/^(AD|GN|NP)\s*(\d{2,4})\s*L?$/i);
    if (otherPrefixMatch) {
      const rawPrefix = otherPrefixMatch[1].toUpperCase();
      const val = Math.max(200, Math.min(1600, Math.round(Number(otherPrefixMatch[2]))));
      const label = `${rawPrefix}${val}L`;
      return { lexile: val, lexileLabel: isEstimated ? `~${label}` : label, isEstimated };
    }

    // 剥离括号注释（例如 `520L (Scholastic 540L)`）后匹配纯数值
    const bare = cleaned.replace(/[（(][^）)]*[）)]/g, ' ').trim();
    const numInPrefix = bare.match(/(NC|IG|HL)?\s*(\d{3,4})\s*L\b/i);
    if (numInPrefix) {
      const prefix = numInPrefix[1]?.toUpperCase() as LexilePrefix | undefined;
      const val = Math.max(200, Math.min(1600, Math.round(Number(numInPrefix[2]))));
      const label = `${prefix ?? ''}${val}L`;
      return { lexile: val, lexilePrefix: prefix, lexileLabel: isEstimated ? `~${label}` : label, isEstimated };
    }

    const numMatch = bare.replace(/l$/i, '').trim();
    const num = Number(numMatch);
    if (Number.isFinite(num) && num > 0) {
      const val = Math.max(200, Math.min(1600, Math.round(num)));
      const label = `${val}L`;
      return { lexile: val, lexileLabel: isEstimated ? `~${label}` : label, isEstimated };
    }
    if (options?.emptyAsNull) {
      return { lexile: null, lexileLabel: '未评级' };
    }
    return { lexile: fallback, lexileLabel: `${fallback}L` };
  }
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    const val = Math.max(200, Math.min(1600, Math.round(raw)));
    return { lexile: val, lexileLabel: `${val}L` };
  }
  if (options?.emptyAsNull) {
    return { lexile: null, lexileLabel: '未评级' };
  }
  return { lexile: fallback, lexileLabel: `${fallback}L` };
}

function sanitizeWords(raw: unknown, fallback: number): number {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return fallback;
    return Math.max(100, Math.min(500000, Math.round(raw)));
  }
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw
    .replace(/[,_\s]/g, '')
    .replace(/^(约|~|≈|大约|approx\.?)/i, '')
    .replace(/(words?|词|字|左右)$/i, '');
  if (!cleaned) return fallback;

  const wanMatch = cleaned.match(/^(\d+(?:\.\d+)?)[万萬]$/);
  if (wanMatch) {
    const val = Math.round(Number(wanMatch[1]) * 10000);
    if (Number.isFinite(val) && val > 0) return Math.max(100, Math.min(500000, val));
  }
  const kMatch = cleaned.match(/^(\d+(?:\.\d+)?)k$/i);
  if (kMatch) {
    const val = Math.round(Number(kMatch[1]) * 1000);
    if (Number.isFinite(val) && val > 0) return Math.max(100, Math.min(500000, val));
  }
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return Math.max(100, Math.min(500000, Math.round(num)));
}

function extractTopicTokens(raw: unknown, customTopics: CustomTopicDef[] = []): TopicKey[] {
  if (Array.isArray(raw)) {
    return raw
      .map((item) => mapTopicToken(String(item), customTopics))
      .filter((t): t is TopicKey => Boolean(t));
  }
  if (typeof raw === 'string' && raw.trim()) {
    if (/^(无|空|暂无|none|null|n\/a|na|-|—)$/i.test(raw.trim())) return [];
    return raw
      .split(/[,，;/；、|\s]+/)
      .map((tok) => mapTopicToken(tok, customTopics))
      .filter((t): t is TopicKey => Boolean(t));
  }
  return [];
}

/**
 * 合并主标签与副标签，并严格限制最多 MAX_BOOK_TOPICS（1 个主标签 + 最多 2 个副标签）
 */
function mergeBookTopics(
  primaryRaw: unknown,
  secondaryRaws: unknown[],
  combinedRaw: unknown,
  title: string,
  fallbackTopic: TopicKey,
  customTopics: CustomTopicDef[] = []
): { topics: TopicKey[]; truncatedCount: number } {
  const ordered: TopicKey[] = [];
  const pushUnique = (list: TopicKey[]) => {
    for (const key of list) {
      if (!ordered.includes(key)) ordered.push(key);
    }
  };

  pushUnique(extractTopicTokens(primaryRaw, customTopics));
  for (const sec of secondaryRaws) {
    pushUnique(extractTopicTokens(sec, customTopics));
  }
  if (ordered.length === 0) {
    pushUnique(extractTopicTokens(combinedRaw, customTopics));
  }
  if (ordered.length === 0) {
    const inferred = inferTopicsFromTitle(title, fallbackTopic);
    return { topics: inferred.slice(0, MAX_BOOK_TOPICS), truncatedCount: 0 };
  }
  if (ordered.length > MAX_BOOK_TOPICS) {
    return {
      topics: ordered.slice(0, MAX_BOOK_TOPICS),
      truncatedCount: ordered.length - MAX_BOOK_TOPICS,
    };
  }
  return { topics: ordered, truncatedCount: 0 };
}

function sanitizeStage(raw: unknown, lexile: number | null): Stage {
  if (raw === undefined || raw === null || raw === '') {
    return inferStageFromLexile(lexile);
  }
  const num = Number(raw);
  if (num === 0 || num === 1 || num === 2 || num === 3) return num;
  return inferStageFromLexile(lexile);
}

function sanitizeFormat(raw: unknown): RecommendedFormat {
  const str = String(raw ?? '').trim().toUpperCase();
  if (str === 'PDF') return 'PDF';
  if (str === 'EPUB') return 'EPUB';
  return 'EPUB / PDF';
}

function parseMarkdownHeadingContext(
  headingText: string
): { series?: string; topic?: TopicKey; isLevel1?: boolean } {
  const isLevel1 = /\b(?:level\s*1|l1|热身)\b/i.test(headingText);
  let series: string | undefined;
  if (/national geographic kids/i.test(headingText) || /ng\s*kids/i.test(headingText)) {
    series = isLevel1 ? 'NG Kids Level 1' : 'NG Kids Readers';
  } else if (/dk\s+readers/i.test(headingText)) {
    series = isLevel1 ? 'DK Readers Level 1' : 'DK Readers';
  } else if (/dk\s*find\s*out/i.test(headingText)) {
    series = 'DK findout!';
  } else if (/dk\s+eyewitness/i.test(headingText)) {
    series = 'DK Eyewitness';
  } else if (/i\s+survived/i.test(headingText)) {
    series = 'I Survived';
  } else if (/magic\s+tree\s+house/i.test(headingText)) {
    series = 'Magic Tree House';
  } else if (/who\s+was/i.test(headingText)) {
    series = 'Who Was';
  }

  let topic: TopicKey | undefined;
  if (/太空|宇宙|天文|space/i.test(headingText)) topic = 'space';
  else if (/海洋|ocean|sea|shark/i.test(headingText)) topic = 'ocean';
  else if (/灾害|风暴|火山|weather|disaster/i.test(headingText)) topic = 'disaster';
  else if (/交通工具|机械|工程|machine|train|plane|truck/i.test(headingText)) topic = 'engineering';
  else if (/恐龙|古文明|考古|ancient|dinosaur/i.test(headingText)) topic = 'ancient';
  else if (/漫画|绘本|comic/i.test(headingText)) topic = 'comic';
  else if (/动物|自然|科学|science/i.test(headingText)) topic = 'science';

  return { series, topic, isLevel1 };
}

function defaultWordsForStage(stage: Stage, lexile: number | null): number {
  if (stage === 0) return 650;
  const ref = lexile ?? 560;
  if (ref < 600) return 4500;
  if (ref < 820) return 12000;
  return 35000;
}

function parseMarkdownChecklistLine(
  rawLine: string,
  context: { series?: string; topic?: TopicKey; isLevel1: boolean },
  defaults: { defaultSeries: string; defaultLexile: number; defaultTopic: TopicKey; markAcquired: boolean }
): ImportedBookCandidate | null {
  // 去掉复选框或无序/有序列表前缀
  const stripped = rawLine.replace(/^([-*•]|\d+[.)、])\s+(?:\[[ xX]\]\s*)?/, '').trim();
  if (!stripped) return null;

  // 跳过 Markdown 说明类条目（例如 `- **版本与算法差异**：...`）
  if (!stripped.startsWith('`') && !stripped.includes('|') && !stripped.includes('｜') && /^\*\*[^*]*[\u4e00-\u9fa5][^*]*\*\*\s*[：:]/.test(stripped)) {
    return null;
  }

  // 仅当包含反引号书名，或破折号右侧明确含蓝思/未评级/全角竖线时按 Markdown 书单格式解析
  const backtickMatch = stripped.match(/^`([^`]+)`(?:\s*(?:—|–|--|-)\s*(.*))?$/);
  const dashMatch = !backtickMatch
    ? stripped.match(/^(.+?)\s+(?:—|–|--)\s+(.+)$/)
    : null;

  const matchedTitle = (backtickMatch?.[1] ?? dashMatch?.[1])?.replace(/^\*{1,2}|\*{1,2}$/g, '').trim();
  const rest = (backtickMatch?.[2] ?? dashMatch?.[2] ?? '').trim();

  if (!backtickMatch && (!dashMatch || (!/\d{3,4}\s*L\b|无公开|未评级/i.test(rest) && !rest.includes('｜')))) {
    return null;
  }
  if (!matchedTitle) return null;

  const segments = rest ? rest.split(/[｜|]/).map((s) => s.trim()).filter(Boolean) : [];
  let lexile: number | null = null;
  let lexilePrefix: LexilePrefix | undefined;
  let lexileLabel = '未评级';
  let lexileSource: LexileSource | undefined;
  let isLevel1Line = context.isLevel1 || /\b(?:level\s*1|l1)\b/i.test(matchedTitle);

  if (segments.length > 0) {
    // 剥离括号中的旧值注释，如 `*(Scholastic 版标 470L)*` 或 `（旧记录 440L）`
    const firstClean = segments[0]
      .replace(/\*?\([^)]*\)\*?/g, ' ')
      .replace(/（[^）]*）/g, (m) => {
        if (/l1/i.test(m)) isLevel1Line = true;
        return ' ';
      })
      .replace(/\*/g, '')
      .trim();

    if (/无公开|未评级|暂无/i.test(firstClean)) {
      if (/\bl1\b|level\s*1/i.test(segments[0])) isLevel1Line = true;
      lexile = null;
      lexileLabel = isLevel1Line ? 'L1 未评级' : '未评级';
    } else {
      const lexMatch = firstClean.match(/(NC|IG|HL)?\s*(\d{3,4})\s*L\b/i);
      if (lexMatch) {
        const prefix = lexMatch[1]?.toUpperCase() as LexilePrefix | undefined;
        const val = Math.max(200, Math.min(1600, Math.round(Number(lexMatch[2]))));
        lexile = val;
        lexilePrefix = prefix;
        lexileLabel = `${prefix ?? ''}${val}L`;
        lexileSource = 'official';
      } else {
        const parsedFallback = parseLexileSpec(firstClean, defaults.defaultLexile);
        lexile = parsedFallback.lexile;
        lexilePrefix = parsedFallback.lexilePrefix;
        lexileLabel = parsedFallback.lexileLabel ?? '未评级';
        lexileSource = lexile !== null ? 'official' : undefined;
      }
    }
  } else {
    lexile = defaults.defaultLexile;
    lexileLabel = `${defaults.defaultLexile}L`;
  }

  // 过滤纯 GRL / AR 标记段，保留中文简介
  const descSegments = segments
    .slice(1)
    .filter((s) => !/^(?:GRL|AR|DRA|F&P)\s*[:：]/i.test(s));
  const highlightZh = descSegments.length > 0 ? descSegments.join(' · ') : undefined;

  let series = context.series || inferSeriesFromContext(matchedTitle, undefined, defaults.defaultSeries);
  if (/^National Geographic Kids Readers\s*:/i.test(matchedTitle) && isLevel1Line) {
    series = 'NG Kids Level 1';
  } else if (/^DK Readers L1\s*:/i.test(matchedTitle)) {
    series = 'DK Readers Level 1';
  } else if (/^DKfindout!/i.test(matchedTitle)) {
    series = 'DK findout!';
  }

  const stage: Stage = isLevel1Line || (lexile !== null && lexile < 490)
    ? 0
    : inferStageFromLexile(lexile);
  const topics = inferTopicsFromTitle(matchedTitle, context.topic ?? defaults.defaultTopic);

  return {
    title: matchedTitle,
    exactSearchTitle: matchedTitle,
    series,
    stage,
    lexile,
    lexilePrefix,
    lexileLabel,
    lexileSource,
    topics,
    estimatedWords: defaultWordsForStage(stage, lexile),
    recommendedFormat: isLevel1Line || lexilePrefix === 'IG' ? 'PDF' : 'EPUB / PDF',
    highlightZh,
    isAcquired: defaults.markAcquired,
  };
}

export interface TabularImportDefaults {
  defaultSeries?: string;
  defaultLexile?: number;
  defaultTopic?: TopicKey;
  markAcquired?: boolean;
  defaultLexileSource?: LexileSource;
  customTopics?: CustomTopicDef[];
}

// 表头别名统一源自 promptSchema.ts 注册表（单一事实源）
const TITLE_HEADER_ALIASES = getFieldAliases('title');
const AUTHOR_HEADER_ALIASES = getFieldAliases('author');
const SERIES_HEADER_ALIASES = getFieldAliases('series');
const LEXILE_HEADER_ALIASES = getFieldAliases('lexile');
const WORDS_HEADER_ALIASES = getFieldAliases('words');
const STAGE_HEADER_ALIASES = getFieldAliases('stage');
const PRIMARY_TOPIC_ALIASES = PRIMARY_TOPIC_HEADER_ALIASES;
const SECONDARY_TOPIC_ALIASES = SECONDARY_TOPIC_HEADER_ALIASES;
const COMBINED_TOPIC_ALIASES = getFieldAliases('topics');
const FORMAT_HEADER_ALIASES = getFieldAliases('recommendedFormat');
const HIGHLIGHT_HEADER_ALIASES = getFieldAliases('highlightZh');

function normalizeHeaderCell(raw: string): string {
  return raw
    .replace(/^\uFEFF/, '')
    .replace(/[`*_]/g, '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/\s+/g, '')
    .toLowerCase();
}

function isLikelyTabularHeaderRow(cells: string[]): boolean {
  const normalized = cells.map(normalizeHeaderCell);
  const hasTitle = normalized.some((h) => TITLE_HEADER_ALIASES.includes(h));
  if (!hasTitle) return false;
  let matchCount = 0;
  const allGroups = [
    AUTHOR_HEADER_ALIASES,
    SERIES_HEADER_ALIASES,
    LEXILE_HEADER_ALIASES,
    WORDS_HEADER_ALIASES,
    PRIMARY_TOPIC_ALIASES,
    SECONDARY_TOPIC_ALIASES,
    COMBINED_TOPIC_ALIASES,
    STAGE_HEADER_ALIASES,
    FORMAT_HEADER_ALIASES,
    HIGHLIGHT_HEADER_ALIASES,
  ];
  for (const group of allGroups) {
    if (normalized.some((h) => group.includes(h))) {
      matchCount += 1;
    }
  }
  return matchCount >= 1;
}

/**
 * 统一表格书单解析内核：
 * 同时服务 .xlsx 工作簿、CSV 文件、Markdown 表格与 Excel 直接复制粘贴的 TSV
 */
export function parseTabularBookRows(
  rows: string[][],
  existingBooks: BookItem[],
  defaults: TabularImportDefaults = {}
): BookImportParseResult {
  const nonEmptyRows = rows.filter((row) => row.some((cell) => String(cell ?? '').trim().length > 0));
  if (nonEmptyRows.length === 0) {
    return { candidates: [], duplicateTitles: [], conflicts: [], warnings: ['表格内容为空'] };
  }

  const headerCells = nonEmptyRows[0].map((h) => normalizeHeaderCell(String(h ?? '')));
  const findCol = (aliases: string[]) => headerCells.findIndex((h) => aliases.includes(h));
  const findCols = (aliases: string[]) =>
    headerCells.reduce<number[]>((acc, h, idx) => {
      if (aliases.includes(h)) acc.push(idx);
      return acc;
    }, []);

  const titleIdx = findCol(TITLE_HEADER_ALIASES);
  const authorIdx = findCol(AUTHOR_HEADER_ALIASES);
  const seriesIdx = findCol(SERIES_HEADER_ALIASES);
  const lexileIdx = findCol(LEXILE_HEADER_ALIASES);
  const wordsIdx = findCol(WORDS_HEADER_ALIASES);
  const stageIdx = findCol(STAGE_HEADER_ALIASES);
  const primaryTopicIdx = findCol(PRIMARY_TOPIC_ALIASES);
  const secondaryTopicIdxs = findCols(SECONDARY_TOPIC_ALIASES);
  const combinedTopicIdx = findCol(COMBINED_TOPIC_ALIASES);
  const formatIdx = findCol(FORMAT_HEADER_ALIASES);
  const highlightIdx = findCol(HIGHLIGHT_HEADER_ALIASES);

  const hasHeader = titleIdx >= 0;
  const startRow = hasHeader ? 1 : 0;

  const existingByNorm = buildExistingBookIndex(existingBooks);
  const seenInBatch = new Set<string>();
  const candidates: ImportedBookCandidate[] = [];
  const duplicateTitles: string[] = [];
  const conflicts: DuplicateBookConflict[] = [];
  const warnings: string[] = [];

  const defaultSeries = defaults.defaultSeries?.trim() || '自定义导入书单';
  const defaultLexile = defaults.defaultLexile ?? 560;
  const defaultTopic = defaults.defaultTopic ?? 'general';
  const markAcquired = Boolean(defaults.markAcquired);
  const defaultLexileSource: LexileSource = defaults.defaultLexileSource ?? 'ai_verified';

  for (let r = startRow; r < nonEmptyRows.length; r += 1) {
    const row = nonEmptyRows[r];
    const getCell = (idx: number) => (idx >= 0 ? String(row[idx] ?? '').trim() : '');

    const rawTitle = hasHeader ? getCell(titleIdx) : String(row[0] ?? '').trim();
    const title = rawTitle.replace(/^`([^`]+)`$/, '$1').replace(/^\*{1,2}|\*{1,2}$/g, '').trim();
    if (!title) {
      warnings.push(`第 ${r + 1} 行缺少书名，已跳过`);
      continue;
    }

    const norm = normalizeBookTitle(title);
    if (seenInBatch.has(norm)) {
      duplicateTitles.push(title);
      continue;
    }
    seenInBatch.add(norm);

    const rawAuthor = hasHeader ? getCell(authorIdx) : '';
    const author = rawAuthor && !/^(无|未知|-|—|n\/a|na)$/i.test(rawAuthor) ? rawAuthor : undefined;

    const rawLexile = hasHeader ? (lexileIdx >= 0 ? row[lexileIdx] : '') : row[2];
    const lexSpec = parseLexileSpec(rawLexile, defaultLexile, {
      emptyAsNull: hasHeader,
    });
    const lexileSource: LexileSource | undefined =
      lexSpec.lexile === null ? undefined : lexSpec.isEstimated ? 'estimated' : defaultLexileSource;

    const estRef = lexSpec.lexile ?? defaultLexile;
    const rawWords = hasHeader ? (wordsIdx >= 0 ? row[wordsIdx] : undefined) : row[3];
    const estimatedWords = sanitizeWords(rawWords, estRef < 600 ? 4500 : estRef < 820 ? 12000 : 35000);

    const stage = sanitizeStage(hasHeader ? getCell(stageIdx) : undefined, lexSpec.lexile);

    const rawSeries = hasHeader ? getCell(seriesIdx) : String(row[1] ?? '').trim();
    const series = resolveTargetSeries(rawSeries, title, lexSpec.lexile, stage, existingBooks, defaultSeries);

    const customTopics = defaults.customTopics ?? [];
    const { topics, truncatedCount } = hasHeader
      ? mergeBookTopics(
          primaryTopicIdx >= 0 ? row[primaryTopicIdx] : '',
          secondaryTopicIdxs.map((idx) => row[idx] ?? ''),
          combinedTopicIdx >= 0 ? row[combinedTopicIdx] : '',
          title,
          defaultTopic,
          customTopics
        )
      : mergeBookTopics('', [], row[4] ?? '', title, defaultTopic, customTopics);

    if (truncatedCount > 0) {
      warnings.push(`《${title}》标签超过 3 个，已按「1 主 + 最多 2 副」自动保留前 3 个`);
    }

    const recommendedFormat = sanitizeFormat(hasHeader ? getCell(formatIdx) : undefined);
    const highlightZh = (hasHeader ? getCell(highlightIdx) : String(row[5] ?? '').trim()) || undefined;

    const candidate: ImportedBookCandidate = {
      title,
      author,
      exactSearchTitle: title,
      series,
      stage,
      lexile: lexSpec.lexile,
      lexilePrefix: lexSpec.lexilePrefix,
      lexileLabel: lexSpec.lexileLabel,
      lexileSource,
      topics,
      estimatedWords,
      recommendedFormat,
      highlightZh,
      isAcquired: markAcquired,
    };

    const existingBook = existingByNorm.get(norm);
    if (existingBook) {
      duplicateTitles.push(title);
      conflicts.push({ existingBook, incoming: candidate });
    } else {
      candidates.push(candidate);
    }
  }

  return { candidates, duplicateTitles, conflicts, warnings };
}

/** 识别并解析文本中的 Markdown 表格或 Excel 直接复制的 TSV 表格 */
function tryParseEmbeddedTable(rawText: string): string[][] | null {
  const lines = rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) return null;

  // 1. 优先识别 Markdown 表格（表头含 `|` 且紧跟 `|---|---|` 分隔行）
  for (let i = 0; i < lines.length - 1; i += 1) {
    const headerLine = lines[i];
    const sepLine = lines[i + 1];
    if (
      headerLine.includes('|') &&
      /^\|?\s*:?-{2,}:?(?:\s*\|\s*:?-{2,}:?)+\s*\|?$/.test(sepLine)
    ) {
      const splitMdRow = (line: string) => {
        const inner = line.replace(/^\|/, '').replace(/\|$/, '');
        return inner.split('|').map((c) => c.trim());
      };
      const headerCells = splitMdRow(headerLine);
      if (isLikelyTabularHeaderRow(headerCells)) {
        const tableRows: string[][] = [headerCells];
        for (let j = i + 2; j < lines.length; j += 1) {
          if (!lines[j].includes('|')) break;
          tableRows.push(splitMdRow(lines[j]));
        }
        return tableRows;
      }
    }
  }

  // 2. 识别从 Excel / Numbers 直接复制粘贴的带表头 TSV
  if (lines[0].includes('\t')) {
    const headerCells = lines[0].split('\t').map((c) => c.trim());
    if (isLikelyTabularHeaderRow(headerCells)) {
      return lines
        .filter((l) => l.includes('\t'))
        .map((l) => l.split('\t').map((c) => c.trim()));
    }
  }

  return null;
}

/**
 * 解析纯文本书单与 Markdown 勾选清单：
 * 1. 支持外部 AI 输出的 Markdown 表格与 Excel 直接复制粘贴的带表头 TSV
 * 2. 支持 `- [ ] \`Book Title\` — **520L**｜GRL: I｜简介`、`IG870L`、括号旧值与 `无公开官方蓝思值（L1）`
 * 3. 自动感知 Markdown 二/三级标题中的系列与主题上下文，跳过引用、分割线与纯说明文字
 * 4. 100% 向下兼容原有 `书名 | 系列 | 蓝思 | 词数 | 题材 | 简介` 及纯书名格式
 */
export function parsePlainTextBookList(
  rawText: string,
  existingBooks: BookItem[],
  defaults: TabularImportDefaults = {}
): BookImportParseResult {
  // 优先识别 Markdown 表格或 Excel TSV 粘贴
  const embeddedTable = tryParseEmbeddedTable(rawText);
  if (embeddedTable) {
    return parseTabularBookRows(embeddedTable, existingBooks, defaults);
  }

  const existingByNorm = buildExistingBookIndex(existingBooks);
  const seenInBatch = new Set<string>();
  const candidates: ImportedBookCandidate[] = [];
  const duplicateTitles: string[] = [];
  const conflicts: DuplicateBookConflict[] = [];
  const warnings: string[] = [];

  const defaultSeries = defaults.defaultSeries?.trim() || '自定义导入书单';
  const defaultLexile = defaults.defaultLexile ?? 560;
  const defaultTopic = defaults.defaultTopic ?? 'general';
  const markAcquired = Boolean(defaults.markAcquired);

  const mdContext: { series?: string; topic?: TopicKey; isLevel1: boolean } = {
    isLevel1: false,
  };
  let skipAttachmentSection = false;

  const lines = rawText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const rawTrimmed = lines[i].trim();
    if (!rawTrimmed || rawTrimmed.startsWith('//') || rawTrimmed.startsWith('>')) continue;
    if (/^[-*_]{3,}$/.test(rawTrimmed)) continue;

    // Markdown 标题上下文更新
    if (rawTrimmed.startsWith('#')) {
      const headingMatch = rawTrimmed.match(/^(#{1,6})\s+(.*)$/);
      if (headingMatch) {
        const level = headingMatch[1].length;
        const headingText = headingMatch[2].trim();
        if (level <= 2 && /附[:：]|说明|差异说明|升级信号/.test(headingText)) {
          skipAttachmentSection = true;
          continue;
        }
        if (level <= 2) {
          skipAttachmentSection = false;
          const parsedCtx = parseMarkdownHeadingContext(headingText);
          mdContext.series = parsedCtx.series;
          mdContext.isLevel1 = Boolean(parsedCtx.isLevel1);
          mdContext.topic = parsedCtx.topic;
        } else {
          const parsedCtx = parseMarkdownHeadingContext(headingText);
          if (parsedCtx.topic) mdContext.topic = parsedCtx.topic;
          if (parsedCtx.series) mdContext.series = parsedCtx.series;
          if (parsedCtx.isLevel1) mdContext.isLevel1 = true;
        }
      }
      continue;
    }

    if (skipAttachmentSection) continue;

    // 优先尝试解析 Markdown 勾选/反引号/破折号书单行
    const mdCandidate = parseMarkdownChecklistLine(rawTrimmed, mdContext, {
      defaultSeries,
      defaultLexile,
      defaultTopic,
      markAcquired,
    });
    if (mdCandidate) {
      const norm = normalizeBookTitle(mdCandidate.title);
      if (seenInBatch.has(norm)) {
        duplicateTitles.push(mdCandidate.title);
        continue;
      }
      seenInBatch.add(norm);
      mdCandidate.series = resolveTargetSeries(
        mdCandidate.series === defaultSeries ? '' : mdCandidate.series,
        mdCandidate.title,
        mdCandidate.lexile,
        mdCandidate.stage,
        existingBooks,
        defaultSeries
      );
      const existingBook = existingByNorm.get(norm);
      if (existingBook) {
        duplicateTitles.push(mdCandidate.title);
        conflicts.push({ existingBook, incoming: mdCandidate });
      } else {
        candidates.push(mdCandidate);
      }
      continue;
    }

    // 若是明显的 Markdown 中文说明列表项，跳过以免误导入
    if (/^([-*•]|\d+[.)、])\s+\*\*[^*]*[\u4e00-\u9fa5][^*]*\*\*\s*[：:]/.test(rawTrimmed)) {
      continue;
    }

    // 向下兼容原有 `|` / `｜` / `\t` 分隔格式与仅书名格式
    const line = rawTrimmed.replace(/^([-*•]|\d+[.)、])\s+(?:\[[ xX]\]\s*)?/, '').trim();
    if (!line) continue;

    const separator = line.includes('|') ? '|' : line.includes('｜') ? '｜' : line.includes('\t') ? '\t' : null;
    const cols = separator ? line.split(separator).map((c) => c.trim()) : [line];

    const title = (cols[0]?.trim() ?? '').replace(/^`([^`]+)`$/, '$1').trim();
    if (!title) {
      warnings.push(`第 ${i + 1} 行缺少书名，已跳过`);
      continue;
    }

    const norm = normalizeBookTitle(title);
    if (seenInBatch.has(norm)) {
      duplicateTitles.push(title);
      continue;
    }
    seenInBatch.add(norm);

    const lexSpec = parseLexileSpec(cols[2], defaultLexile);
    const stage = inferStageFromLexile(lexSpec.lexile);
    const series = resolveTargetSeries(cols[1], title, lexSpec.lexile, stage, existingBooks, defaultSeries);
    const estRef = lexSpec.lexile ?? defaultLexile;
    const estimatedWords = sanitizeWords(cols[3], estRef < 600 ? 4500 : estRef < 820 ? 12000 : 35000);
    const topics = cols[4] ? parseTopicList(cols[4], defaultTopic, defaults.customTopics ?? []) : [defaultTopic];
    const highlightZh = cols[5] || undefined;

    const candidate: ImportedBookCandidate = {
      title,
      exactSearchTitle: title,
      series,
      stage,
      lexile: lexSpec.lexile,
      lexilePrefix: lexSpec.lexilePrefix,
      lexileLabel: lexSpec.lexileLabel,
      topics,
      estimatedWords,
      recommendedFormat: 'EPUB / PDF',
      highlightZh,
      isAcquired: markAcquired,
    };

    const existingBook = existingByNorm.get(norm);
    if (existingBook) {
      duplicateTitles.push(title);
      conflicts.push({ existingBook, incoming: candidate });
    } else {
      candidates.push(candidate);
    }
  }

  return { candidates, duplicateTitles, conflicts, warnings };
}

/** 轻量 RFC 4180 CSV 行解析器（支持双引号包裹逗号与转义引号） */
function parseCsvRow(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

/** 解析 Excel (.xlsx) 书单工作簿 */
export async function parseXlsxBookList(
  buffer: ArrayBuffer,
  existingBooks: BookItem[],
  defaults: TabularImportDefaults = {}
): Promise<BookImportParseResult> {
  try {
    const { rows } = await parseXlsxToRows(buffer);
    return parseTabularBookRows(rows, existingBooks, {
      defaultLexileSource: 'ai_verified',
      ...defaults,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Excel 文件解析失败';
    return { candidates: [], duplicateTitles: [], conflicts: [], warnings: [message] };
  }
}

/** 解析 CSV 书单文件（复用统一表格解析内核） */
export function parseCsvBookList(
  rawCsv: string,
  existingBooks: BookItem[],
  defaults: TabularImportDefaults = {}
): BookImportParseResult {
  const cleaned = rawCsv.replace(/^\uFEFF/, '').trim();
  const lines = cleaned.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) {
    return { candidates: [], duplicateTitles: [], conflicts: [], warnings: ['CSV 文件为空'] };
  }
  const rows = lines.map(parseCsvRow);
  return parseTabularBookRows(rows, existingBooks, defaults);
}

/** 解析外部 AI 返回的单本回复，供「添新书」弹窗一键回填（含可选扩展字段与自定义标签） */
export interface ParsedSingleAiBookDraft {
  title?: string;
  author?: string;
  series?: string;
  estimatedWords?: number;
  topics?: TopicKey[];
  lexile?: number | null;
  lexilePrefix?: LexilePrefix;
  lexileLabel?: string;
  lexileSource?: LexileSource;
  stage?: Stage;
  recommendedFormat?: RecommendedFormat;
  highlightZh?: string;
  truncatedTopicsCount?: number;
}

export function parseSingleAiBookText(
  rawText: string,
  fallbackTopic: TopicKey = 'science',
  existingBooks: BookItem[] = [],
  customTopics: CustomTopicDef[] = []
): ParsedSingleAiBookDraft | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  let title: string | undefined;
  let author: string | undefined;
  let series: string | undefined;
  let rawWords: string | undefined;
  let primaryTopicRaw = '';
  const secondaryTopicRaws: string[] = [];
  let combinedTopicRaw = '';
  let rawLexile: string | undefined;
  let rawStage: string | undefined;
  let rawFormat: string | undefined;
  let highlightZh: string | undefined;
  let matchedAnyField = false;

  const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    // 跳过 Markdown 分隔线或围栏
    if (/^```|^\|?\s*:?-{2,}/.test(line)) continue;
    const stripped = line
      .replace(/^(?:[-*•]|\d+[.)、])\s+/, '')
      .replace(/\*\*/g, '')
      .replace(/`/g, '')
      .trim();
    const kvMatch = stripped.match(/^([^：:|]+?)\s*[：:]\s*(.+)$/);
    if (!kvMatch) continue;

    const key = normalizeHeaderCell(kvMatch[1]);
    const val = kvMatch[2].trim();
    if (!val) continue;

    if (TITLE_HEADER_ALIASES.includes(key)) {
      title = val.replace(/^《|》$/g, '').trim();
      matchedAnyField = true;
    } else if (AUTHOR_HEADER_ALIASES.includes(key)) {
      author = /^(无|未知|-|—|n\/a|na)$/i.test(val) ? undefined : val;
      matchedAnyField = true;
    } else if (SERIES_HEADER_ALIASES.includes(key)) {
      series = val;
      matchedAnyField = true;
    } else if (WORDS_HEADER_ALIASES.includes(key)) {
      rawWords = val;
      matchedAnyField = true;
    } else if (PRIMARY_TOPIC_ALIASES.includes(key)) {
      primaryTopicRaw = val;
      matchedAnyField = true;
    } else if (SECONDARY_TOPIC_ALIASES.includes(key)) {
      secondaryTopicRaws.push(val);
      matchedAnyField = true;
    } else if (COMBINED_TOPIC_ALIASES.includes(key)) {
      combinedTopicRaw = val;
      matchedAnyField = true;
    } else if (LEXILE_HEADER_ALIASES.includes(key)) {
      rawLexile = val;
      matchedAnyField = true;
    } else if (STAGE_HEADER_ALIASES.includes(key)) {
      rawStage = val;
      matchedAnyField = true;
    } else if (FORMAT_HEADER_ALIASES.includes(key)) {
      rawFormat = val;
      matchedAnyField = true;
    } else if (HIGHLIGHT_HEADER_ALIASES.includes(key)) {
      highlightZh = val;
      matchedAnyField = true;
    }
  }

  // 若未命中键值行，尝试回退解析内嵌表格或管道单行
  if (!matchedAnyField) {
    const table = tryParseEmbeddedTable(trimmed);
    if (table && table.length >= 2) {
      const res = parseTabularBookRows(table, existingBooks, { defaultTopic: fallbackTopic, customTopics });
      const first = res.candidates[0] ?? res.conflicts[0]?.incoming;
      if (first) {
        return {
          title: first.title,
          author: first.author,
          series: first.series,
          estimatedWords: first.estimatedWords,
          topics: first.topics,
          lexile: first.lexile,
          lexilePrefix: first.lexilePrefix,
          lexileLabel: first.lexileLabel,
          lexileSource: first.lexileSource,
          stage: first.stage,
          recommendedFormat: first.recommendedFormat,
          highlightZh: first.highlightZh,
        };
      }
    }
    return null;
  }

  const draft: ParsedSingleAiBookDraft = {};
  if (rawLexile !== undefined) {
    const lexSpec = parseLexileSpec(rawLexile, 560, { emptyAsNull: true });
    draft.lexile = lexSpec.lexile;
    draft.lexilePrefix = lexSpec.lexilePrefix;
    draft.lexileLabel = lexSpec.lexileLabel;
    draft.lexileSource = lexSpec.lexile === null ? undefined : lexSpec.isEstimated ? 'estimated' : 'ai_verified';
    draft.stage = inferStageFromLexile(lexSpec.lexile);
  }
  if (rawStage !== undefined) {
    const sNum = Number(rawStage.replace(/stage\s*/i, '').trim());
    if (sNum === 0 || sNum === 1 || sNum === 2 || sNum === 3) {
      draft.stage = sNum;
    }
  }
  if (rawFormat !== undefined) {
    draft.recommendedFormat = sanitizeFormat(rawFormat);
  }
  if (highlightZh !== undefined && !/^(无|空|-|—)$/.test(highlightZh)) {
    draft.highlightZh = highlightZh;
  }
  if (title) {
    draft.title = title;
    const resolved = resolveTargetSeries(
      series,
      title,
      draft.lexile ?? null,
      draft.stage ?? 1,
      existingBooks,
      '__NO_SERIES__'
    );
    if (resolved !== '__NO_SERIES__') {
      draft.series = resolved;
    }
  } else if (series) {
    const resolved = resolveTargetSeries(series, '', null, 1, existingBooks, '__NO_SERIES__');
    if (resolved !== '__NO_SERIES__') {
      draft.series = resolved;
    }
  }
  if (author !== undefined) draft.author = author;
  if (rawWords !== undefined) {
    const words = sanitizeWords(rawWords, -1);
    if (words > 0) draft.estimatedWords = words;
  }
  if (primaryTopicRaw || secondaryTopicRaws.length > 0 || combinedTopicRaw) {
    const { topics, truncatedCount } = mergeBookTopics(
      primaryTopicRaw,
      secondaryTopicRaws,
      combinedTopicRaw,
      title ?? '',
      fallbackTopic,
      customTopics
    );
    draft.topics = topics;
    if (truncatedCount > 0) draft.truncatedTopicsCount = truncatedCount;
  }
  return draft;
}

/** 解析 JSON 书单（支持直接数组 `[...]` 或 `{ books: [...] }`） */
export function parseJsonBookList(
  rawJson: string,
  existingBooks: BookItem[],
  defaults: {
    defaultSeries?: string;
    defaultLexile?: number;
    defaultTopic?: TopicKey;
    markAcquired?: boolean;
    customTopics?: CustomTopicDef[];
  } = {}
): BookImportParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { candidates: [], duplicateTitles: [], conflicts: [], warnings: ['JSON 格式解析失败，请检查引号或逗号'] };
  }

  const rawArray = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { books?: unknown[] }).books)
      ? (parsed as { books: unknown[] }).books
      : null;

  if (!rawArray) {
    return { candidates: [], duplicateTitles: [], conflicts: [], warnings: ['JSON 需为书目数组 [...] 或包含 books 数组的对象'] };
  }

  const existingByNorm = buildExistingBookIndex(existingBooks);
  const seenInBatch = new Set<string>();
  const candidates: ImportedBookCandidate[] = [];
  const duplicateTitles: string[] = [];
  const conflicts: DuplicateBookConflict[] = [];
  const warnings: string[] = [];

  const defaultSeries = defaults.defaultSeries?.trim() || '自定义导入书单';
  const defaultLexile = defaults.defaultLexile ?? 560;
  const defaultTopic = defaults.defaultTopic ?? 'general';
  const markAcquired = Boolean(defaults.markAcquired);

  rawArray.forEach((item, idx) => {
    if (!item || typeof item !== 'object') {
      warnings.push(`第 ${idx + 1} 项不是合法对象，已跳过`);
      return;
    }
    const rec = item as Record<string, unknown>;
    const title = String(rec.title ?? rec.name ?? '').trim();
    if (!title) {
      warnings.push(`第 ${idx + 1} 项缺少 title 字段，已跳过`);
      return;
    }

    const norm = normalizeBookTitle(title);
    if (seenInBatch.has(norm)) {
      duplicateTitles.push(title);
      return;
    }
    seenInBatch.add(norm);

    const lexSpec = parseLexileSpec(rec.lexile, defaultLexile);
    const estRef = lexSpec.lexile ?? defaultLexile;
    const estimatedWords = sanitizeWords(
      rec.estimatedWords ?? rec.words,
      estRef < 600 ? 4500 : estRef < 820 ? 12000 : 35000
    );
    const rawAuthor = rec.author ?? rec.authors;
    const author =
      typeof rawAuthor === 'string' && rawAuthor.trim()
        ? rawAuthor.trim()
        : Array.isArray(rawAuthor)
          ? rawAuthor.map(String).filter(Boolean).join(', ') || undefined
          : undefined;

    const rawTopicList = parseTopicList(rec.topics ?? rec.topic, defaultTopic, defaults.customTopics ?? []).slice(0, MAX_BOOK_TOPICS);
    const stage = sanitizeStage(rec.stage, lexSpec.lexile);
    const rawSeries = typeof rec.series === 'string' ? rec.series : '';
    const series = resolveTargetSeries(rawSeries, title, lexSpec.lexile, stage, existingBooks, defaultSeries);

    const candidate: ImportedBookCandidate = {
      title,
      author,
      exactSearchTitle: typeof rec.exactSearchTitle === 'string' && rec.exactSearchTitle.trim()
        ? rec.exactSearchTitle.trim()
        : title,
      series,
      stage,
      lexile: lexSpec.lexile,
      lexilePrefix:
        rec.lexilePrefix === 'NC' || rec.lexilePrefix === 'IG' || rec.lexilePrefix === 'HL'
          ? rec.lexilePrefix
          : lexSpec.lexilePrefix,
      lexileLabel:
        typeof rec.lexileLabel === 'string' && rec.lexileLabel.trim()
          ? rec.lexileLabel.trim()
          : lexSpec.lexileLabel,
      topics: rawTopicList,
      estimatedWords,
      recommendedFormat: sanitizeFormat(rec.recommendedFormat ?? rec.format),
      highlightZh: typeof rec.highlightZh === 'string' && rec.highlightZh.trim()
        ? rec.highlightZh.trim()
        : typeof rec.highlight === 'string' && rec.highlight.trim()
          ? rec.highlight.trim()
          : undefined,
      isAcquired: typeof rec.isAcquired === 'boolean' ? rec.isAcquired : markAcquired,
    };

    const existingBook = existingByNorm.get(norm);
    if (existingBook) {
      duplicateTitles.push(title);
      conflicts.push({ existingBook, incoming: candidate });
    } else {
      candidates.push(candidate);
    }
  });

  return { candidates, duplicateTitles, conflicts, warnings };
}

/**
 * 覆盖已有书目的元数据字段，100% 保留原有阅读状态、进度、已读遍数、笔记与置顶
 */
export function applyBookOverwrite(
  existing: BookItem,
  candidate: ImportedBookCandidate,
  now = Date.now()
): BookItem {
  return {
    ...existing,
    title: candidate.title,
    author: candidate.author ?? existing.author,
    exactSearchTitle: candidate.exactSearchTitle ?? existing.exactSearchTitle ?? candidate.title,
    series: candidate.series,
    stage: candidate.stage,
    lexile: candidate.lexile,
    lexilePrefix: candidate.lexilePrefix,
    lexileLabel: candidate.lexileLabel,
    lexileSource: candidate.lexileSource,
    topics: [...candidate.topics],
    estimatedWords: candidate.estimatedWords,
    recommendedFormat: candidate.recommendedFormat,
    highlightZh: candidate.highlightZh ?? existing.highlightZh,
    isAcquired: Boolean(existing.isAcquired || candidate.isAcquired),
    userEditedMeta: true,
    updatedAt: now,
  };
}

/** 将导入候选项转换为标准 BookItem 数组 */
export function materializeImportedBooks(candidates: ImportedBookCandidate[]): BookItem[] {
  const now = Date.now();
  return candidates.map((c, idx) => ({
    id: createId(`imp${idx}`),
    title: c.title,
    author: c.author?.trim() || undefined,
    exactSearchTitle: c.exactSearchTitle ?? c.title,
    series: c.series,
    stage: c.stage,
    lexile: c.lexile,
    lexilePrefix: c.lexilePrefix,
    lexileLabel: c.lexileLabel,
    lexileSource: c.lexileSource,
    topics: c.topics,
    estimatedWords: c.estimatedWords,
    recommendedFormat: c.recommendedFormat,
    highlightZh: c.highlightZh,
    formatNote: c.formatNote,
    status: 'want',
    progressPercent: 0,
    isAcquired: c.isAcquired,
    isCustom: true,
    updatedAt: now + idx,
  }));
}

export const SAMPLE_MARKDOWN_PASTE_TEXT = [
  '## National Geographic Kids Readers · Level 1',
  '- [ ] `NG Kids L1: Sample Desert Foxes` — **380L**｜GRL: I｜耳廓狐沙漠生存图解',
  '- [ ] `DKfindout! Sample Robotics` — **IG870L**｜机器人与传感工程图鉴',
  '- [ ] `DK Readers L1: Sample Space Walk` — 无公开官方蓝思值（L1）｜宇航员太空行走入门',
  'Magic Tree House #1: Dinosaurs Before Dark | Magic Tree House | 510 | 4800 | story | 罗肖尼启蒙同款二年级冒险故事',
].join('\n');

export const SAMPLE_CSV_TEMPLATE = [
  'title,series,lexile,words,topic,highlight',
  'Magic Tree House #1: Dinosaurs Before Dark,Magic Tree House,510,4800,story,罗肖尼启蒙同款二年级冒险故事',
  'Dog Man,Dog Man,420,2600,comic,爆笑英文全彩漫画，零压力建立心流',
  'If Tomorrow Comes,Sidney Sheldon,760,115000,story,高能反转悬疑通俗小说，连刷上头',
].join('\n');

export const SAMPLE_JSON_TEMPLATE = JSON.stringify(
  [
    {
      title: 'Magic Tree House #1: Dinosaurs Before Dark',
      series: 'Magic Tree House',
      lexile: 510,
      estimatedWords: 4800,
      topics: ['story'],
      highlightZh: '罗肖尼启蒙同款二年级冒险故事',
    },
    {
      title: 'Dog Man',
      series: 'Dog Man',
      lexile: 420,
      estimatedWords: 2600,
      topics: ['comic'],
      highlightZh: '爆笑英文全彩漫画，零压力建立心流',
    },
  ],
  null,
  2
);
