import { describe, expect, it } from 'vitest';
import { createDefaultState } from '../storage';
import type { BookItem } from '../../types/lexiscope';
import {
  countActiveFilters,
  createEmptyLibraryFilters,
  filterBooks,
  isLibraryAllActive,
  resetAllFilters,
} from '../libraryFilters';
import { getBooksGroupedBySeries, getLanguageAbilitySnapshot } from '../metrics';
import type { LibraryManifest } from '../libraryManifest';

function makeBook(overrides: Partial<BookItem> = {}): BookItem {
  return {
    id: 'b1',
    title: 'Test Book',
    author: 'Tester',
    series: 'Test Series',
    stage: 1,
    lexile: 700,
    topics: ['science'],
    estimatedWords: 1000,
    status: 'want',
    progressPercent: 0,
    updatedAt: 1,
    ...overrides,
  };
}

const manifestFixture: LibraryManifest = {
  version: 1,
  books: {
    local: { pdf: 'books/local.pdf', bytes: 100 },
  },
  audio: [],
};

const ability = getLanguageAbilitySnapshot(createDefaultState());

describe('S5 书库统一筛选状态', () => {
  it('countActiveFilters 统计全部维度，resetAllFilters 恢复空状态', () => {
    const empty = createEmptyLibraryFilters();
    expect(countActiveFilters(empty)).toBe(0);

    const active = {
      ...empty,
      stage: 1 as const,
      match: 'fluent' as const,
      series: 'Test Series',
      topic: 'ocean',
      status: 'reading' as const,
      availability: 'local' as const,
    };
    expect(countActiveFilters(active)).toBe(6);
    expect(countActiveFilters(resetAllFilters())).toBe(0);
  });

  it('“全部”高亮只在无筛选且无搜索词时成立', () => {
    const empty = createEmptyLibraryFilters();
    expect(isLibraryAllActive(empty, '')).toBe(true);
    expect(isLibraryAllActive(empty, '   ')).toBe(true);
    expect(isLibraryAllActive(empty, 'snake')).toBe(false);
    expect(isLibraryAllActive({ ...empty, series: 'NG Kids Level 1' }, '')).toBe(false);
    expect(isLibraryAllActive({ ...empty, availability: 'local' }, '')).toBe(false);
  });

  it('可用性筛选互斥：内置 PDF 只落入内置可读，不落入我已有文件或待获取', () => {
    const books = [
      makeBook({ id: 'local', isAcquired: true }),
      makeBook({ id: 'owned', isAcquired: true }),
      makeBook({ id: 'missing', isAcquired: false }),
    ];
    const empty = createEmptyLibraryFilters();
    const ctx = { ability, manifest: manifestFixture };

    expect(filterBooks(books, { ...empty, availability: 'local' }, '', ctx).map((b) => b.id)).toEqual(['local']);
    expect(filterBooks(books, { ...empty, availability: 'owned' }, '', ctx).map((b) => b.id)).toEqual(['owned']);
    expect(filterBooks(books, { ...empty, availability: 'missing' }, '', ctx).map((b) => b.id)).toEqual(['missing']);
  });

  it('系列分组可读计数按 isReadable 判定（内置 PDF 与外部已有文件均计入）', () => {
    const books = [
      makeBook({ id: 'local', series: 'S', status: 'want' }),
      makeBook({ id: 'owned', series: 'S', status: 'want', isAcquired: true }),
      makeBook({ id: 'missing', series: 'S', status: 'want' }),
    ];
    const grouped = getBooksGroupedBySeries(books, books, {
      isReadable: (b) => b.id === 'local' || Boolean(b.isAcquired),
    });
    expect(grouped.seriesGroups[0].acquiredInGroup).toBe(2);
  });

  it('组合筛选：阶段、系列、状态、主题与搜索词共同生效', () => {
    const books = [
      makeBook({ id: 'a', title: 'Snakes!', stage: 1, series: 'NG L2', status: 'want', topics: ['ocean'] }),
      makeBook({ id: 'b', title: 'Sharks!', stage: 2, series: 'NG L2', status: 'reading', topics: ['ocean'] }),
      makeBook({ id: 'c', title: 'Snakes 2', stage: 1, series: 'Other', status: 'want', topics: ['ocean'] }),
    ];
    const empty = createEmptyLibraryFilters();
    const ctx = { ability, manifest: manifestFixture };

    expect(
      filterBooks(books, { ...empty, stage: 1, series: 'NG L2', status: 'want', topic: 'ocean' }, 'snake', ctx).map(
        (b) => b.id
      )
    ).toEqual(['a']);
  });
});
