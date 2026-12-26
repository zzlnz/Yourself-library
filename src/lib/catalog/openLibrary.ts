import type { LexilePrefix, TopicKey } from '@/types/lexiscope';
import { copyTextSync, copyTextToClipboard } from '@/lib/utils/clipboard';
import { inferSeriesFromContext, inferTopicsFromTitle } from './readabilityEstimator';

export const LEXILE_HUB_FIND_A_BOOK_URL = 'https://hub.lexile.com/find-a-book';

export interface OpenLibraryBookMatch {
  key: string;
  title: string;
  authors: string[];
  publishYear?: number;
  isbn?: string;
  pages?: number;
  estimatedWords: number;
  lexile: number | null;
  lexilePrefix?: LexilePrefix;
  lexileLabel?: string;
  topics: TopicKey[];
  seriesHint?: string;
}

interface RawOpenLibraryDoc {
  key?: unknown;
  title?: unknown;
  author_name?: unknown;
  isbn?: unknown;
  number_of_pages_median?: unknown;
  lexile?: unknown;
  subject?: unknown;
  first_publish_year?: unknown;
}

const SUPPORTED_LEXILE_PREFIXES = new Set<LexilePrefix>(['NC', 'IG', 'HL']);

function parseOpenLibraryLexile(
  raw: unknown
): { lexile: number | null; lexilePrefix?: LexilePrefix; lexileLabel?: string } {
  const values = Array.isArray(raw) ? raw : raw !== undefined && raw !== null ? [raw] : [];
  for (const item of values) {
    const str = String(item).trim();
    if (!str) continue;
    // 支持官方标准形式（如 "HL680L"、"IG870L"、"NC600L"、"AD540L"、"520L"）
    const match = str.match(/^([A-Z]{2})?\s*(\d{2,4})\s*L$/i);
    if (match) {
      const maybePrefix = match[1]?.toUpperCase() as LexilePrefix | undefined;
      const num = Math.round(Number(match[2]));
      if (Number.isFinite(num) && num >= 100 && num <= 1800) {
        const clamped = Math.max(200, Math.min(1600, num));
        const prefix = maybePrefix && SUPPORTED_LEXILE_PREFIXES.has(maybePrefix) ? maybePrefix : undefined;
        return {
          lexile: clamped,
          lexilePrefix: prefix,
          lexileLabel: `${prefix ?? ''}${clamped}L`,
        };
      }
    }
  }
  return { lexile: null, lexileLabel: undefined };
}

function estimateWordsFromPages(pages: number | undefined, lexile: number | null): number {
  if (typeof pages === 'number' && Number.isFinite(pages) && pages > 0) {
    // 科普图鉴 / 低龄薄册每页字数明显少于纯文字章节书
    if (pages <= 40 && (lexile === null || lexile < 620)) {
      return Math.max(300, Math.round(pages * 45));
    }
    if (pages <= 64 && lexile !== null && lexile < 760) {
      return Math.max(600, Math.round(pages * 80));
    }
    return Math.max(800, Math.min(450000, Math.round(pages * 220)));
  }
  if (lexile === null) return 4500;
  if (lexile < 490) return 700;
  if (lexile < 650) return 4500;
  if (lexile < 820) return 15000;
  return 45000;
}

/**
 * 纯函数解析 Open Library `/search.json` 返回的 `docs` 数组
 */
export function parseOpenLibraryDocs(docs: unknown[]): OpenLibraryBookMatch[] {
  if (!Array.isArray(docs)) return [];
  const results: OpenLibraryBookMatch[] = [];

  for (let i = 0; i < docs.length; i += 1) {
    const raw = docs[i] as RawOpenLibraryDoc | null;
    if (!raw || typeof raw !== 'object') continue;
    const title = typeof raw.title === 'string' ? raw.title.trim() : '';
    if (!title) continue;

    const authors = Array.isArray(raw.author_name)
      ? raw.author_name.filter((a): a is string => typeof a === 'string' && a.trim().length > 0).slice(0, 2)
      : [];
    const isbn = Array.isArray(raw.isbn)
      ? raw.isbn.find((v): v is string => typeof v === 'string' && /^\d{10,13}X?$/i.test(v))
      : undefined;
    const pages =
      typeof raw.number_of_pages_median === 'number' &&
      Number.isFinite(raw.number_of_pages_median) &&
      raw.number_of_pages_median > 0
        ? Math.round(raw.number_of_pages_median)
        : undefined;
    const publishYear =
      typeof raw.first_publish_year === 'number' && Number.isFinite(raw.first_publish_year)
        ? Math.round(raw.first_publish_year)
        : undefined;

    const lexInfo = parseOpenLibraryLexile(raw.lexile);
    const subjectText = Array.isArray(raw.subject)
      ? raw.subject.slice(0, 12).map(String).join(' ')
      : '';
    const topics = inferTopicsFromTitle(`${title} ${subjectText}`, 'science');
    const inferredSeries = inferSeriesFromContext(title, undefined, '');

    results.push({
      key: typeof raw.key === 'string' ? raw.key : `ol-${i}-${title}`,
      title,
      authors,
      publishYear,
      isbn,
      pages,
      estimatedWords: estimateWordsFromPages(pages, lexInfo.lexile),
      lexile: lexInfo.lexile,
      lexilePrefix: lexInfo.lexilePrefix,
      lexileLabel: lexInfo.lexileLabel,
      topics,
      seriesHint: inferredSeries || undefined,
    });
  }

  return results;
}

/**
 * 实时查询 Open Library 免费公开 API（免 Key、支持 CORS、自动识别书名与 ISBN）
 */
export async function searchOpenLibraryBooks(
  rawQuery: string,
  externalSignal?: AbortSignal
): Promise<OpenLibraryBookMatch[]> {
  const trimmed = rawQuery.trim();
  if (!trimmed) return [];

  const compactIsbn = trimmed.replace(/[-\s]/g, '');
  const isIsbn = /^(?:\d{9}[\dXx]|\d{13})$/.test(compactIsbn);

  const params = new URLSearchParams();
  if (isIsbn) params.set('isbn', compactIsbn);
  else params.set('q', trimmed);
  params.set(
    'fields',
    'key,title,author_name,isbn,number_of_pages_median,lexile,subject,first_publish_year'
  );
  params.set('limit', '6');

  const controller = new AbortController();
  const timeoutId = globalThis.setTimeout(() => controller.abort(), 8000);
  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

  try {
    const resp = await fetch(`https://openlibrary.org/search.json?${params.toString()}`, {
      signal: controller.signal,
    });
    if (!resp.ok) {
      throw new Error(`Open Library 返回异常（HTTP ${resp.status}）`);
    }
    const json = (await resp.json()) as { docs?: unknown[] };
    return parseOpenLibraryDocs(json.docs ?? []);
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('联网查询超时，可直接手动填写或点击「去 Lexile Hub 查官方值 ↗」');
    }
    throw new Error('暂时无法连接 Open Library，请检查网络或手动填写');
  } finally {
    globalThis.clearTimeout(timeoutId);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

/**
 * 同步复制书名并立即打开 Lexile Hub Find a Book 免费官方查书页：
 * - 在触发跳转前同步写入剪贴板（兼容局域网 HTTP 与原生 <dialog> Top Layer），保留用户点击手势防止移动端拦截弹窗
 * - 若 window.open 被拦截，自动降级为临时 <a target="_blank"> 点击打开
 */
export function openLexileHubWithBookTitle(title: string): boolean {
  const cleanTitle = title.trim();
  let copied = false;
  if (cleanTitle) {
    copied = copyTextSync(cleanTitle);
    if (!copied) {
      void copyTextToClipboard(cleanTitle);
    }
  }
  if (typeof window !== 'undefined') {
    const opened = window.open(LEXILE_HUB_FIND_A_BOOK_URL, '_blank', 'noopener,noreferrer');
    if (!opened && typeof document !== 'undefined') {
      const link = document.createElement('a');
      link.href = LEXILE_HUB_FIND_A_BOOK_URL;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.style.display = 'none';
      const openDialogs = document.querySelectorAll<HTMLDialogElement>('dialog[open]');
      const container = openDialogs.length > 0 ? openDialogs[openDialogs.length - 1] : document.body;
      container.appendChild(link);
      link.click();
      link.remove();
    }
  }
  return copied;
}
