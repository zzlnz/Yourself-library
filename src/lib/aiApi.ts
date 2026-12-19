import type { LexilePrefix, LexileSource, Stage } from '../types/lexiscope';
import { getSyncApiBaseUrl, loadSession, refreshSession, SyncApiError } from './syncApi';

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
  stage?: Stage;
  lexile: number | null;
  lexilePrefix?: LexilePrefix;
  lexileLabel: string;
  lexileSource: Extract<LexileSource, 'ai_verified' | 'estimated'>;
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

export interface EnrichBooksBatchResult {
  results: EnrichBookOutput[];
  warnings: string[];
  provider: 'gemini' | 'openai' | 'workers-ai' | 'none';
  model: string;
  searchGrounded: boolean;
}

export interface EnrichContext {
  existingSeries: string[];
  allowedTopics: Array<{ key: string; label: string }>;
}

const DEFAULT_AI_STATUS_OFF: AiStatusResponse = {
  enabled: false,
  provider: 'none',
  model: '',
  searchGrounding: false,
  workersAiAvailable: false,
};

export function formatAiProviderLabel(provider: AiStatusResponse['provider']): string {
  if (provider === 'gemini') return 'Gemini 免费 API（联网核验）';
  if (provider === 'openai') return 'OpenAI 兼容接口';
  if (provider === 'workers-ai') return 'Cloudflare Workers AI（免费兜底）';
  return '未配置内置 AI';
}

export async function fetchAiStatus(): Promise<AiStatusResponse> {
  const base = getSyncApiBaseUrl();
  if (!base) return DEFAULT_AI_STATUS_OFF;
  try {
    const res = await fetch(`${base}/api/ai/status`, { cache: 'no-cache' });
    if (!res.ok) return DEFAULT_AI_STATUS_OFF;
    const data = (await res.json()) as Partial<AiStatusResponse>;
    return {
      enabled: Boolean(data.enabled),
      provider:
        data.provider === 'gemini' || data.provider === 'openai' || data.provider === 'workers-ai'
          ? data.provider
          : 'none',
      model: typeof data.model === 'string' ? data.model : '',
      searchGrounding: Boolean(data.searchGrounding),
      workersAiAvailable: Boolean(data.workersAiAvailable),
    };
  } catch {
    return DEFAULT_AI_STATUS_OFF;
  }
}

async function postEnrichChunk(
  chunk: EnrichBookInput[],
  context: EnrichContext,
  signal?: AbortSignal
): Promise<{
  provider: 'gemini' | 'openai' | 'workers-ai';
  model: string;
  searchGrounded: boolean;
  results: EnrichBookOutput[];
  warnings?: string[];
}> {
  const base = getSyncApiBaseUrl();
  if (!base) {
    throw new SyncApiError(501, '内置 AI 服务未配置，请展开使用「Google Pro 网页版」一键复制提示词与回填 JSON');
  }

  const send = async (token?: string) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    return fetch(`${base}/api/ai/enrich-books`, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({
        books: chunk,
        existingSeries: context.existingSeries,
        allowedTopics: context.allowedTopics,
      }),
    });
  };

  let session = loadSession();
  let res = await send(session?.accessToken);
  if (res.status === 401 && session?.refreshToken) {
    session = await refreshSession().catch(() => null);
    if (session?.accessToken) res = await send(session.accessToken);
  }
  if (res.status === 429) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    res = await send(session?.accessToken);
  }

  if (!res.ok) {
    let message = `AI 核验失败（HTTP ${res.status}）`;
    try {
      const data = (await res.json()) as { error?: unknown };
      if (typeof data?.error === 'string' && data.error.trim()) message = data.error;
    } catch {
      // ignore
    }
    throw new SyncApiError(res.status, message);
  }

  return res.json();
}

/**
 * 分批调用内置三合一 AI 查书引擎（默认每批 10 本，单批失败不中断其余批次）
 */
export async function enrichBooksInBatches(
  books: EnrichBookInput[],
  context: EnrichContext,
  options: {
    batchSize?: number;
    signal?: AbortSignal;
    onProgress?: (done: number, total: number, providerLabel: string) => void;
  } = {}
): Promise<EnrichBooksBatchResult> {
  const batchSize = Math.max(1, Math.min(15, options.batchSize ?? 10));
  const total = books.length;
  const allResults: EnrichBookOutput[] = [];
  const warnings: string[] = [];
  let lastProvider: EnrichBooksBatchResult['provider'] = 'none';
  let lastModel = '';
  let anySearchGrounded = false;
  let done = 0;

  for (let i = 0; i < books.length; i += batchSize) {
    if (options.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    const chunk = books.slice(i, i + batchSize);
    try {
      const resp = await postEnrichChunk(chunk, context, options.signal);
      lastProvider = resp.provider;
      lastModel = resp.model;
      if (resp.searchGrounded) anySearchGrounded = true;
      allResults.push(...resp.results);
      if (Array.isArray(resp.warnings)) {
        for (const w of resp.warnings) {
          if (w && !warnings.includes(w)) warnings.push(w);
        }
      }
      done += chunk.length;
      options.onProgress?.(done, total, formatAiProviderLabel(resp.provider));
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      const msg = err instanceof Error ? err.message : '批次核验失败';
      warnings.push(`第 ${Math.floor(i / batchSize) + 1} 批（${chunk.length} 本）：${msg}`);
      done += chunk.length;
      options.onProgress?.(done, total, formatAiProviderLabel(lastProvider));
      // 501 表示后端未配置任何 AI，直接停止后续无意义批次
      if (err instanceof SyncApiError && err.status === 501) {
        break;
      }
    }
  }

  return {
    results: allResults,
    warnings,
    provider: lastProvider,
    model: lastModel,
    searchGrounded: anySearchGrounded,
  };
}
