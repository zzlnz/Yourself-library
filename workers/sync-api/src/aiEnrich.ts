/**
 * 0 元免费三合一 AI 查书核验后端模块
 *
 * 路由：
 * - GET  /api/ai/status        返回当前可用 AI 提供方与能力
 * - POST /api/ai/enrich-books  批量补全作者 / 官方蓝思 / 系列 / 主题 / 中文亮点
 *
 * 优先级：
 * 1. 一级主力：AI_API_KEY 已配置时使用 Gemini（默认 gemini-3.5-flash-lite，可选 google_search）或 OpenAI 兼容协议
 * 2. 二级兜底：env.AI 已绑定时自动切换 Cloudflare Workers AI（@cf/meta/llama-3.1-8b-instruct-fast）
 * 3. 均不可用：返回 501 提示使用「Google Pro 网页版」一键复制与回填 JSON
 */
import type { SyncEnv } from './env';
import { ApiError, isOriginAllowed, jsonResponse, readJsonBody } from './http';

const MAX_AI_BODY_BYTES = 512 * 1024;
const MAX_BOOKS_PER_BATCH = 15;
const MAX_EXCERPT_CHARS = 450;
const MAX_COVER_BASE64_CHARS = 90_000;
const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const WORKERS_AI_MODEL = '@cf/meta/llama-3.1-8b-instruct-fast';

const DEFAULT_TOPICS: Array<{ key: string; label: string }> = [
  { key: 'space', label: '太空宇宙' },
  { key: 'ocean', label: '海洋生物' },
  { key: 'disaster', label: '自然灾害' },
  { key: 'engineering', label: '机械工程' },
  { key: 'ancient', label: '古文明考古' },
  { key: 'science', label: '自然科学' },
  { key: 'story', label: '故事小说' },
  { key: 'comic', label: '漫画绘本' },
  { key: 'general', label: '自由泛读' },
];

const GENERIC_SERIES_SET = new Set([
  '个人自由书单',
  '自定义导入书单',
  '个人精选科普',
  '本地电子书导入',
  '独立书目',
  '无',
  'none',
  'null',
  'n/a',
]);

export interface EnrichBookInput {
  clientId: string;
  fileName?: string;
  folderName?: string;
  titleHint: string;
  authorHint?: string;
  wordCount?: number;
  localLexileHint?: number | null;
  textExcerpt?: string;
  coverImageBase64?: string;
  isScannedPdf?: boolean;
}

export interface EnrichBookOutput {
  clientId: string;
  title: string;
  author?: string;
  exactSearchTitle?: string;
  series?: string;
  stage?: 0 | 1 | 2 | 3;
  lexile: number | null;
  lexilePrefix?: 'NC' | 'IG' | 'HL';
  lexileLabel: string;
  lexileSource: 'ai_verified' | 'estimated';
  topics: string[];
  estimatedWords?: number;
  highlightZh?: string;
}

export interface AiStatusResponse {
  enabled: boolean;
  provider: 'gemini' | 'openai' | 'workers-ai' | 'none';
  model: string;
  searchGrounding: boolean;
  workersAiAvailable: boolean;
}

export interface EnrichBooksResponse {
  provider: 'gemini' | 'openai' | 'workers-ai';
  model: string;
  searchGrounded: boolean;
  results: EnrichBookOutput[];
  warnings?: string[];
}

interface AllowedTopicDef {
  key: string;
  label: string;
}

function getPrimaryConfig(env: SyncEnv): {
  provider: 'gemini' | 'openai' | null;
  apiKey: string;
  model: string;
  baseUrl: string;
  searchGrounding: boolean;
} {
  const apiKey = (env.AI_API_KEY ?? '').trim();
  const rawProvider = (env.AI_PROVIDER ?? 'gemini').trim().toLowerCase();
  const searchGrounding = (env.AI_ENABLE_SEARCH ?? 'true').trim().toLowerCase() !== 'false';
  if (!apiKey) {
    return { provider: null, apiKey: '', model: '', baseUrl: '', searchGrounding: false };
  }
  if (rawProvider === 'openai') {
    const baseUrl = (env.AI_BASE_URL ?? '').trim().replace(/\/+$/, '');
    const model = (env.AI_MODEL ?? '').trim();
    if (!baseUrl || !model) {
      return { provider: null, apiKey: '', model: '', baseUrl: '', searchGrounding: false };
    }
    return { provider: 'openai', apiKey, model, baseUrl, searchGrounding: false };
  }
  const model = (env.AI_MODEL ?? '').trim() || DEFAULT_GEMINI_MODEL;
  return { provider: 'gemini', apiKey, model, baseUrl: '', searchGrounding };
}

export function handleAiStatus(env: SyncEnv): Response {
  const primary = getPrimaryConfig(env);
  const workersAiAvailable = Boolean(env.AI);
  if (primary.provider) {
    const body: AiStatusResponse = {
      enabled: true,
      provider: primary.provider,
      model: primary.model,
      searchGrounding: primary.searchGrounding,
      workersAiAvailable,
    };
    return jsonResponse(body, 200);
  }
  if (workersAiAvailable) {
    const body: AiStatusResponse = {
      enabled: true,
      provider: 'workers-ai',
      model: WORKERS_AI_MODEL,
      searchGrounding: false,
      workersAiAvailable: true,
    };
    return jsonResponse(body, 200);
  }
  const body: AiStatusResponse = {
    enabled: false,
    provider: 'none',
    model: '',
    searchGrounding: false,
    workersAiAvailable: false,
  };
  return jsonResponse(body, 200);
}

function sanitizeInputBooks(raw: unknown): EnrichBookInput[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new ApiError(400, 'books 必须为非空数组');
  }
  if (raw.length > MAX_BOOKS_PER_BATCH) {
    throw new ApiError(400, `单次最多核验 ${MAX_BOOKS_PER_BATCH} 本书，请分批提交`);
  }
  const out: EnrichBookInput[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!item || typeof item !== 'object') {
      throw new ApiError(400, `第 ${i + 1} 本书参数格式不正确`);
    }
    const obj = item as Record<string, unknown>;
    const clientId = typeof obj.clientId === 'string' && obj.clientId.trim() ? obj.clientId.trim().slice(0, 120) : `item-${i}`;
    const titleHint = typeof obj.titleHint === 'string' && obj.titleHint.trim() ? obj.titleHint.trim().slice(0, 200) : '';
    if (!titleHint) {
      throw new ApiError(400, `第 ${i + 1} 本书缺少 titleHint`);
    }
    const wordCount =
      typeof obj.wordCount === 'number' && Number.isFinite(obj.wordCount) && obj.wordCount > 0
        ? Math.round(obj.wordCount)
        : undefined;
    const localLexileHint =
      typeof obj.localLexileHint === 'number' && Number.isFinite(obj.localLexileHint)
        ? Math.round(obj.localLexileHint)
        : null;
    const coverRaw = typeof obj.coverImageBase64 === 'string' ? obj.coverImageBase64.trim() : '';
    const coverClean = coverRaw
      ? coverRaw.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '')
      : '';
    const coverImageBase64 =
      coverClean && coverClean.length <= MAX_COVER_BASE64_CHARS ? coverClean : undefined;

    out.push({
      clientId,
      fileName: typeof obj.fileName === 'string' ? obj.fileName.trim().slice(0, 200) : undefined,
      folderName: typeof obj.folderName === 'string' ? obj.folderName.trim().slice(0, 120) : undefined,
      titleHint,
      authorHint: typeof obj.authorHint === 'string' ? obj.authorHint.trim().slice(0, 120) : undefined,
      wordCount,
      localLexileHint,
      textExcerpt:
        typeof obj.textExcerpt === 'string' && obj.textExcerpt.trim()
          ? obj.textExcerpt.trim().slice(0, MAX_EXCERPT_CHARS)
          : undefined,
      coverImageBase64,
      isScannedPdf: obj.isScannedPdf === true,
    });
  }
  return out;
}

function sanitizeAllowedTopics(raw: unknown): AllowedTopicDef[] {
  if (!Array.isArray(raw) || raw.length === 0) return DEFAULT_TOPICS;
  const seen = new Set<string>();
  const out: AllowedTopicDef[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const key = typeof obj.key === 'string' ? obj.key.trim() : '';
    const label = typeof obj.label === 'string' ? obj.label.trim() : '';
    if (!key || !label || seen.has(key)) continue;
    seen.add(key);
    out.push({ key: key.slice(0, 48), label: label.slice(0, 48) });
  }
  return out.length > 0 ? out : DEFAULT_TOPICS;
}

function sanitizeExistingSeries(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim().slice(0, 80);
    if (!trimmed || GENERIC_SERIES_SET.has(trimmed.toLowerCase()) || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out.slice(0, 60);
}

function buildEnrichPrompt(
  books: EnrichBookInput[],
  existingSeries: string[],
  allowedTopics: AllowedTopicDef[],
  wrapAsObject: boolean
): string {
  const topicGuide = allowedTopics.map((t) => `${t.key}(${t.label})`).join(', ');
  const seriesGuide = existingSeries.length > 0 ? existingSeries.join(' | ') : '无';
  const payload = books.map((b) => ({
    clientId: b.clientId,
    fileName: b.fileName,
    folderName: b.folderName,
    titleHint: b.titleHint,
    authorHint: b.authorHint,
    localWordCount: b.wordCount,
    localLexileHint: b.localLexileHint,
    isScannedPdf: b.isScannedPdf === true,
    hasCoverImage: Boolean(b.coverImageBase64),
    textExcerpt: b.textExcerpt,
  }));

  const outputShape = wrapAsObject
    ? '只输出严格合法的 JSON 对象：{ "books": [ ... ] }，不要任何 Markdown 代码块、注释或额外解释文字。'
    : '只输出严格合法的 JSON 数组：[ ... ]，不要任何 Markdown 代码块、注释或额外解释文字。';

  return [
    '你是英文原版分级读物与科普书籍编目专家。请核验以下每本书的元数据（若可联网搜索，请优先核验官方 Lexile 蓝思值及前缀）。',
    outputShape,
    '数组中每个对象必须包含以下字段：',
    '- clientId: 原样回传输入中的 clientId',
    '- title: 规范英文书名（可修正文件名中的乱码/下划线；若是扫描版请结合封面图识别）',
    '- author: 英文原版作者名，不确定填 null',
    '- exactSearchTitle: 便于检索官方蓝思的精确英文书名',
    `- series: 优先匹配已有系列 [${seriesGuide}]；确实是新丛书则填写准确简洁的系列名`,
    '- stage: 整数 0|1|2|3（0: <490L 或 Pre-Reader/L1；1: 490–670L；2: 671–840L；3: >840L）',
    '- lexile: 100–2000 的整数官方蓝思值；**不确定请返回 null，严禁瞎编**',
    '- lexilePrefix: 可选 "NC" | "IG" | "HL" | null',
    `- topics: 从允许键中选择 1–2 个：[${topicGuide}]`,
    '- estimatedWords: **仅当 isScannedPdf 为 true 时**允许根据图书常识估算整数词数，否则一律返回 null',
    '- highlightZh: 60 字以内的简体中文科普亮点介绍',
    '',
    '待核验书籍列表：',
    JSON.stringify(payload, null, 2),
  ].join('\n');
}

function stripCodeFences(text: string): string {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) return fenced[1].trim();
  return trimmed;
}

function extractBalancedJson(text: string, openChar: '[' | '{', closeChar: ']' | '}'): string | null {
  const start = text.indexOf(openChar);
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === openChar) depth += 1;
    else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

export function extractJsonArrayFromAiText(rawText: string): unknown[] {
  const cleaned = stripCodeFences(rawText);
  const candidates: string[] = [cleaned];
  const arrSlice = extractBalancedJson(cleaned, '[', ']');
  if (arrSlice && arrSlice !== cleaned) candidates.push(arrSlice);
  const objSlice = extractBalancedJson(cleaned, '{', '}');
  if (objSlice && objSlice !== cleaned) candidates.push(objSlice);

  for (const snippet of candidates) {
    try {
      const parsed = JSON.parse(snippet) as unknown;
      if (Array.isArray(parsed)) return parsed;
      if (parsed && typeof parsed === 'object') {
        const record = parsed as Record<string, unknown>;
        if (Array.isArray(record.books)) return record.books;
        if (Array.isArray(record.results)) return record.results;
      }
    } catch {
      // 尝试下一个候选片段
    }
  }
  throw new Error('AI 返回内容不是可解析的 JSON 数组');
}

function inferStageFromLexile(lexile: number | null): 0 | 1 | 2 | 3 {
  if (lexile === null) return 1;
  if (lexile < 490) return 0;
  if (lexile <= 670) return 1;
  if (lexile <= 840) return 2;
  return 3;
}

function normalizeForMatch(value: string): string {
  return value
    .toLowerCase()
    .replace(/[《》"'`’“”]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function sanitizeEnrichResults(
  rawItems: unknown[],
  inputs: EnrichBookInput[],
  options: {
    existingSeries: string[];
    allowedTopics: AllowedTopicDef[];
    searchGrounded: boolean;
  }
): EnrichBookOutput[] {
  const { existingSeries, allowedTopics, searchGrounded } = options;
  const seriesByLower = new Map<string, string>();
  for (const s of existingSeries) {
    seriesByLower.set(s.toLowerCase(), s);
  }

  const topicMap = new Map<string, string>();
  for (const t of allowedTopics) {
    topicMap.set(t.key.toLowerCase(), t.key);
    topicMap.set(t.label.toLowerCase(), t.key);
  }
  // 常见中文别名兜底映射
  const fallbackAliases: Record<string, string> = {
    太空: 'space',
    宇宙: 'space',
    海洋: 'ocean',
    灾害: 'disaster',
    工程: 'engineering',
    机械: 'engineering',
    古文明: 'ancient',
    考古: 'ancient',
    科普: 'science',
    科学: 'science',
    故事: 'story',
    小说: 'story',
    漫画: 'comic',
    绘本: 'comic',
    泛读: 'general',
  };
  for (const [alias, key] of Object.entries(fallbackAliases)) {
    if (!topicMap.has(alias) && allowedTopics.some((t) => t.key === key)) {
      topicMap.set(alias, key);
    }
  }

  const byClientId = new Map<string, Record<string, unknown>>();
  const byNormTitle = new Map<string, Record<string, unknown>>();
  for (const item of rawItems) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.clientId === 'string' && rec.clientId.trim()) {
      byClientId.set(rec.clientId.trim(), rec);
    }
    if (typeof rec.title === 'string' && rec.title.trim()) {
      byNormTitle.set(normalizeForMatch(rec.title), rec);
    }
  }

  return inputs.map((input, idx) => {
    const raw =
      byClientId.get(input.clientId) ??
      byNormTitle.get(normalizeForMatch(input.titleHint)) ??
      (rawItems.length === inputs.length && rawItems[idx] && typeof rawItems[idx] === 'object'
        ? (rawItems[idx] as Record<string, unknown>)
        : undefined);

    const title =
      typeof raw?.title === 'string' && raw.title.trim()
        ? raw.title.trim().slice(0, 200)
        : input.titleHint;

    const rawAuthor = typeof raw?.author === 'string' ? raw.author.trim() : '';
    const author =
      rawAuthor && !/^(null|none|n\/a|na|未知|无|-|—)$/i.test(rawAuthor)
        ? rawAuthor.slice(0, 120)
        : input.authorHint || undefined;

    const exactSearchTitle =
      typeof raw?.exactSearchTitle === 'string' && raw.exactSearchTitle.trim()
        ? raw.exactSearchTitle.trim().slice(0, 200)
        : title;

    let series: string | undefined;
    if (typeof raw?.series === 'string' && raw.series.trim()) {
      const cleaned = raw.series.trim().slice(0, 80);
      const matched = seriesByLower.get(cleaned.toLowerCase());
      if (matched) {
        series = matched;
      } else if (!GENERIC_SERIES_SET.has(cleaned.toLowerCase())) {
        series = cleaned;
      }
    }

    let lexile: number | null = null;
    if (typeof raw?.lexile === 'number' && Number.isFinite(raw.lexile)) {
      const rounded = Math.round(raw.lexile);
      if (rounded >= 100 && rounded <= 2000) lexile = rounded;
    } else if (typeof raw?.lexile === 'string') {
      const match = raw.lexile.trim().match(/^(?:NC|IG|HL)?\s*(\d{3,4})\s*L?$/i);
      if (match) {
        const rounded = Math.round(Number(match[1]));
        if (rounded >= 100 && rounded <= 2000) lexile = rounded;
      }
    }

    let lexilePrefix: 'NC' | 'IG' | 'HL' | undefined;
    if (lexile !== null && typeof raw?.lexilePrefix === 'string') {
      const upper = raw.lexilePrefix.trim().toUpperCase();
      if (upper === 'NC' || upper === 'IG' || upper === 'HL') lexilePrefix = upper;
    } else if (lexile !== null && typeof raw?.lexile === 'string') {
      const pm = raw.lexile.trim().toUpperCase().match(/^(NC|IG|HL)/);
      if (pm) lexilePrefix = pm[1] as 'NC' | 'IG' | 'HL';
    }

    let lexileSource: 'ai_verified' | 'estimated';
    if (lexile !== null) {
      lexileSource = searchGrounded ? 'ai_verified' : 'estimated';
    } else if (
      typeof input.localLexileHint === 'number' &&
      Number.isFinite(input.localLexileHint) &&
      input.localLexileHint >= 100 &&
      input.localLexileHint <= 2000
    ) {
      lexile = Math.round(input.localLexileHint);
      lexilePrefix = undefined;
      lexileSource = 'estimated';
    } else {
      lexileSource = 'estimated';
    }

    const lexileLabel = lexile === null ? '未评级' : `${lexilePrefix ?? ''}${lexile}L`;

    const rawStage = raw?.stage;
    const stage: 0 | 1 | 2 | 3 =
      rawStage === 0 || rawStage === 1 || rawStage === 2 || rawStage === 3
        ? rawStage
        : inferStageFromLexile(lexile);

    const topics: string[] = [];
    const rawTopics = Array.isArray(raw?.topics) ? raw.topics : [];
    for (const entry of rawTopics) {
      if (typeof entry !== 'string') continue;
      const mapped = topicMap.get(entry.trim().toLowerCase());
      if (mapped && !topics.includes(mapped)) topics.push(mapped);
      if (topics.length >= 2) break;
    }
    if (topics.length === 0) topics.push(allowedTopics.some((t) => t.key === 'science') ? 'science' : allowedTopics[0].key);

    // 铁律 9：非扫描版 PDF 强制丢弃 AI estimatedWords，保留本地精确统计值
    let estimatedWords: number | undefined;
    if (input.isScannedPdf === true && typeof raw?.estimatedWords === 'number' && Number.isFinite(raw.estimatedWords)) {
      const w = Math.round(raw.estimatedWords);
      if (w >= 100 && w <= 500_000) estimatedWords = w;
    }

    const highlightZh =
      typeof raw?.highlightZh === 'string' && raw.highlightZh.trim()
        ? raw.highlightZh.trim().slice(0, 60)
        : undefined;

    return {
      clientId: input.clientId,
      title,
      ...(author ? { author } : {}),
      exactSearchTitle,
      ...(series ? { series } : {}),
      stage,
      lexile,
      ...(lexilePrefix ? { lexilePrefix } : {}),
      lexileLabel,
      lexileSource,
      topics,
      ...(estimatedWords !== undefined ? { estimatedWords } : {}),
      ...(highlightZh ? { highlightZh } : {}),
    };
  });
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(header: string | null, fallbackMs: number): number {
  if (!header) return fallbackMs;
  const seconds = Number(header.trim());
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(8000, Math.round(seconds * 1000));
  }
  return fallbackMs;
}

async function callGeminiEnrich(
  config: { apiKey: string; model: string; searchGrounding: boolean },
  books: EnrichBookInput[],
  existingSeries: string[],
  allowedTopics: AllowedTopicDef[]
): Promise<{ text: string; searchGrounded: boolean }> {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.model)}:generateContent`;
  const parts: Array<Record<string, unknown>> = [
    { text: buildEnrichPrompt(books, existingSeries, allowedTopics, false) },
  ];
  for (const book of books) {
    if (book.isScannedPdf && book.coverImageBase64) {
      parts.push({ text: `以上列表中 clientId="${book.clientId}" 的封面缩略图如下：` });
      parts.push({
        inline_data: {
          mime_type: 'image/jpeg',
          data: book.coverImageBase64,
        },
      });
    }
  }

  // 坑点注意：开启 google_search 时严禁同时传 responseMimeType: 'application/json'
  const payload: Record<string, unknown> = {
    contents: [{ role: 'user', parts }],
    generationConfig: {
      temperature: 0.2,
      ...(config.searchGrounding ? {} : { responseMimeType: 'application/json' }),
    },
    ...(config.searchGrounding ? { tools: [{ google_search: {} }] } : {}),
  };

  const backoffDelays = [1200, 2800];
  let lastError: Error | null = null;
  for (let attempt = 0; attempt <= backoffDelays.length; attempt += 1) {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': config.apiKey,
      },
      body: JSON.stringify(payload),
    });

    if (res.status === 429 && attempt < backoffDelays.length) {
      await sleepMs(parseRetryAfterMs(res.headers.get('Retry-After'), backoffDelays[attempt]));
      continue;
    }

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      lastError = new Error(`Gemini API 返回 HTTP ${res.status}${detail ? `: ${detail.slice(0, 160)}` : ''}`);
      break;
    }

    const data = (await res.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string }> };
        groundingMetadata?: unknown;
      }>;
    };
    const candidate = data.candidates?.[0];
    const text = (candidate?.content?.parts ?? [])
      .map((p) => (typeof p.text === 'string' ? p.text : ''))
      .join('\n')
      .trim();
    if (!text) {
      lastError = new Error('Gemini API 返回内容为空');
      break;
    }
    const searchGrounded = config.searchGrounding;
    return { text, searchGrounded };
  }

  throw lastError ?? new Error('Gemini API 调用失败');
}

async function callOpenAiEnrich(
  config: { apiKey: string; model: string; baseUrl: string },
  books: EnrichBookInput[],
  existingSeries: string[],
  allowedTopics: AllowedTopicDef[]
): Promise<{ text: string }> {
  const endpoint = `${config.baseUrl}/chat/completions`;
  const userContent: Array<Record<string, unknown>> = [
    { type: 'text', text: buildEnrichPrompt(books, existingSeries, allowedTopics, true) },
  ];
  for (const book of books) {
    if (book.isScannedPdf && book.coverImageBase64) {
      userContent.push({ type: 'text', text: `clientId="${book.clientId}" 的封面缩略图：` });
      userContent.push({
        type: 'image_url',
        image_url: { url: `data:image/jpeg;base64,${book.coverImageBase64}` },
      });
    }
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify({
      model: config.model,
      temperature: 0.2,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: '你是严谨的英文原版书编目助手，只输出合法 JSON 对象。' },
        { role: 'user', content: userContent },
      ],
    }),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`OpenAI 兼容接口返回 HTTP ${res.status}${detail ? `: ${detail.slice(0, 160)}` : ''}`);
  }
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const text = (data.choices?.[0]?.message?.content ?? '').trim();
  if (!text) throw new Error('OpenAI 兼容接口返回内容为空');
  return { text };
}

async function callWorkersAiEnrich(
  env: SyncEnv,
  books: EnrichBookInput[],
  existingSeries: string[],
  allowedTopics: AllowedTopicDef[]
): Promise<{ text: string }> {
  if (!env.AI) throw new Error('Workers AI 未绑定');
  const prompt = buildEnrichPrompt(books, existingSeries, allowedTopics, false);
  const raw = await env.AI.run(WORKERS_AI_MODEL, {
    messages: [
      { role: 'system', content: '你是英文原版分级读物编目助手，请只输出严格合法的 JSON 数组。' },
      { role: 'user', content: prompt },
    ],
    max_tokens: 2048,
  });
  const text =
    typeof raw === 'string'
      ? raw
      : typeof (raw as { response?: unknown })?.response === 'string'
        ? (raw as { response: string }).response
        : JSON.stringify(raw ?? '');
  if (!text.trim()) throw new Error('Workers AI 返回内容为空');
  return { text };
}

export async function handleEnrichBooks(request: Request, env: SyncEnv): Promise<Response> {
  if (!isOriginAllowed(request, env)) {
    throw new ApiError(403, '来源域名未获授权');
  }

  const body = await readJsonBody<{
    books?: unknown;
    existingSeries?: unknown;
    allowedTopics?: unknown;
  }>(request, MAX_AI_BODY_BYTES);

  const books = sanitizeInputBooks(body.books);
  const existingSeries = sanitizeExistingSeries(body.existingSeries);
  const allowedTopics = sanitizeAllowedTopics(body.allowedTopics);

  const primary = getPrimaryConfig(env);
  const warnings: string[] = [];

  if (primary.provider) {
    try {
      if (primary.provider === 'gemini') {
        const { text, searchGrounded } = await callGeminiEnrich(
          primary,
          books,
          existingSeries,
          allowedTopics
        );
        const parsed = extractJsonArrayFromAiText(text);
        const results = sanitizeEnrichResults(parsed, books, {
          existingSeries,
          allowedTopics,
          searchGrounded,
        });
        const response: EnrichBooksResponse = {
          provider: 'gemini',
          model: primary.model,
          searchGrounded,
          results,
        };
        return jsonResponse(response, 200);
      }
      const { text } = await callOpenAiEnrich(primary, books, existingSeries, allowedTopics);
      const parsed = extractJsonArrayFromAiText(text);
      const results = sanitizeEnrichResults(parsed, books, {
        existingSeries,
        allowedTopics,
        searchGrounded: false,
      });
      const response: EnrichBooksResponse = {
        provider: 'openai',
        model: primary.model,
        searchGrounded: false,
        results,
      };
      return jsonResponse(response, 200);
    } catch (err) {
      const reason = err instanceof Error ? err.message : '主力 AI 调用失败';
      if (!env.AI) {
        throw new ApiError(502, `AI 核验失败：${reason}`);
      }
      warnings.push(`主力 AI 暂不可用（${reason.slice(0, 80)}），已自动切换至 Cloudflare Workers AI 免费兜底模型`);
    }
  }

  if (env.AI) {
    try {
      const { text } = await callWorkersAiEnrich(env, books, existingSeries, allowedTopics);
      const parsed = extractJsonArrayFromAiText(text);
      const results = sanitizeEnrichResults(parsed, books, {
        existingSeries,
        allowedTopics,
        searchGrounded: false,
      });
      if (warnings.length === 0) {
        warnings.push('已自动切换至 Cloudflare Workers AI 免费兜底模型');
      }
      const response: EnrichBooksResponse = {
        provider: 'workers-ai',
        model: WORKERS_AI_MODEL,
        searchGrounded: false,
        results,
        warnings,
      };
      return jsonResponse(response, 200);
    } catch (err) {
      const reason = err instanceof Error ? err.message : '兜底模型调用失败';
      throw new ApiError(502, `AI 核验失败：${reason}`);
    }
  }

  throw new ApiError(
    501,
    '内置 AI 服务尚未配置，可折叠使用「Google Pro 网页版」一键复制提示词与回填 JSON'
  );
}
