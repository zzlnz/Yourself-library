import catalogRaw from '../../data/libraryCatalog.json';
import type { BookItem, LexilePrefix, Stage, TopicKey } from '../../types/lexiscope';

export type LibraryLevel = 'PRE' | 'L1' | 'L2' | 'L3';

export interface LibraryCatalogAudio {
  file: string;
  durationSec: number | null;
  level: LibraryLevel;
}

export interface LibraryCatalogBook {
  bookId: string;
  seed: 'existing' | 'new';
  title: string;
  author: string;
  wordCount: number;
  topics: string[];
  lexile: number | null;
  lexilePrefix: LexilePrefix | null;
  lexileLabel: string;
  level: LibraryLevel;
  series: string;
  pdf: string;
  audio: LibraryCatalogAudio | null;
}

export interface LibraryCatalogAudioEntry {
  id: string;
  title: string;
  level: LibraryLevel;
  file: string;
  durationSec: number | null;
}

export interface LibraryCatalog {
  version: number;
  books: LibraryCatalogBook[];
  extraAudio: LibraryCatalogAudioEntry[];
  seedOnlyAudio: LibraryCatalogAudioEntry[];
}

/** 唯一权威书库清单（由 scripts/library-organize.mjs 生成，scripts/library-sync.mjs 读取） */
export const LIBRARY_CATALOG = catalogRaw as unknown as LibraryCatalog;

/**
 * 本地书库新增书的 Stage 归属：
 * - Pre-Reader / Level 1 → Stage 0（无痛热身）
 * - Level 2 → Stage 1（图鉴点火）
 * - Level 3 → 按蓝思走通用阈值（≤670 归 1，≤840 归 2，更高归 3）
 */
export function resolveLibraryStage(level: LibraryLevel, lexile: number | null): Stage {
  if (level === 'PRE' || level === 'L1') return 0;
  if (level === 'L2') return 1;
  if (lexile === null) return 2;
  if (lexile <= 670) return 1;
  if (lexile <= 840) return 2;
  return 3;
}

function seriesSearchKeywordFor(level: LibraryLevel): string {
  if (level === 'PRE') return 'National Geographic Kids Readers Pre-Reader pdf';
  if (level === 'L1') return 'National Geographic Kids Readers Level 1 pdf';
  if (level === 'L2') return 'National Geographic Kids Readers Level 2 pdf';
  return 'National Geographic Kids Readers Level 3 pdf';
}

function toTopicKeys(topics: string[]): TopicKey[] {
  const clean = topics.filter((t): t is string => typeof t === 'string' && t.trim().length > 0);
  return clean.length > 0 ? (clean as TopicKey[]) : ['science'];
}

/**
 * 把清单中 seed === 'new' 的 53 本书转成内置种子书；
 * seed === 'existing' 的 30 本直接复用已有静态种子 ID，不在这里重复生成。
 */
export function buildLibrarySeedBooks(): BookItem[] {
  return LIBRARY_CATALOG.books
    .filter((entry) => entry.seed === 'new')
    .map((entry) => ({
      id: entry.bookId,
      title: entry.title,
      author: entry.author || undefined,
      exactSearchTitle: `National Geographic Kids Readers: ${entry.title}`,
      series: entry.series,
      seriesSearchKeyword: seriesSearchKeywordFor(entry.level),
      stage: resolveLibraryStage(entry.level, entry.lexile),
      lexile: entry.lexile,
      lexilePrefix: entry.lexilePrefix ?? undefined,
      lexileLabel: entry.lexileLabel,
      topics: toTopicKeys(entry.topics),
      estimatedWords: entry.wordCount,
      recommendedFormat: 'PDF',
      highlightZh: undefined,
      status: 'want',
      progressPercent: 0,
      formatNote: '内置 PDF 阅读器可直接阅读',
      updatedAt: 1,
    }));
}

/** 全部 83 本本地化书目 ID（30 本已有 + 53 本新增） */
export const LIBRARY_BOOK_IDS: string[] = LIBRARY_CATALOG.books.map((entry) => entry.bookId);
