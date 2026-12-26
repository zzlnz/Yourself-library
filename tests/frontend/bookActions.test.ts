import { describe, expect, it } from 'vitest';
import {
  getBookAvailability,
  getCommandPaletteBookActionLabel,
  resolveBookPrimaryAction,
  resolveListeningTarget,
} from '@/lib/domain/bookActions';
import type { AudioResource, BookItem } from '@/types/lexiscope';
import type { LibraryAudioTrack } from '@/lib/library/libraryManifest';

function makeBook(overrides: Partial<BookItem> = {}): BookItem {
  return {
    id: 'b1',
    title: 'Test Book',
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

describe('S4 阅读意图解析器', () => {
  it('可用性：内置 PDF 优先，兼容云端/本机 PDF 与离线缓存标记', () => {
    expect(getBookAvailability(makeBook({ isAcquired: true }), true)).toEqual({
      localPdf: true,
      pdfSource: 'builtin',
      isOfflineCached: false,
      owned: false,
      missing: false,
      readableNow: true,
    });
    expect(getBookAvailability(makeBook({ isAcquired: true }), false)).toEqual({
      localPdf: false,
      pdfSource: null,
      isOfflineCached: false,
      owned: true,
      missing: false,
      readableNow: true,
    });
    expect(getBookAvailability(makeBook({ isAcquired: false }), false)).toEqual({
      localPdf: false,
      pdfSource: null,
      isOfflineCached: false,
      owned: false,
      missing: true,
      readableNow: false,
    });
    expect(
      getBookAvailability(makeBook({ isAcquired: false }), false, {
        hasCloudPdf: true,
        isOfflineCached: true,
      })
    ).toEqual({
      localPdf: true,
      pdfSource: 'cloud',
      isOfflineCached: true,
      owned: false,
      missing: false,
      readableNow: true,
    });
    expect(
      getBookAvailability(makeBook({ isAcquired: false }), false, {
        hasLocalUploadedPdf: true,
      })
    ).toEqual({
      localPdf: true,
      pdfSource: 'local-file',
      isOfflineCached: true,
      owned: false,
      missing: false,
      readableNow: true,
    });
  });

  it('有 PDF：待读/在读/已放下都打开阅读器，已放下文案统一为继续读且保留进度', () => {
    const want = resolveBookPrimaryAction(makeBook({ status: 'want' }), true);
    expect(want.kind).toBe('open_reader');
    expect(want.label).toBe('开始读');
    expect(want.opensReader).toBe(true);
    expect(want.resetsProgress).toBe(false);

    const reading = resolveBookPrimaryAction(makeBook({ status: 'reading', progressPercent: 35 }), true);
    expect(reading.kind).toBe('open_reader');
    expect(reading.label).toBe('继续读');
    expect(reading.opensReader).toBe(true);

    const dropped = resolveBookPrimaryAction(
      makeBook({ status: 'dropped', progressPercent: 42 }),
      true
    );
    expect(dropped.kind).toBe('open_reader');
    expect(dropped.label).toBe('继续读');
    expect(dropped.shortLabel).toBe('继续读');
    expect(dropped.opensReader).toBe(true);
    expect(dropped.resetsProgress).toBe(false);
    expect(dropped.progressPercent).toBe(42);
  });

  it('有 PDF 且已读完：再读一遍（第 N+1 遍），进度归 0 并打开阅读器', () => {
    const action = resolveBookPrimaryAction(
      makeBook({ status: 'done', progressPercent: 100, completedCount: 2 }),
      true
    );
    expect(action.kind).toBe('reread_open_reader');
    expect(action.label).toBe('再读一遍（第 3 遍）');
    expect(action.shortLabel).toBe('再读一遍');
    expect(action.opensReader).toBe(true);
    expect(action.resetsProgress).toBe(true);
    expect(action.nextRunNumber).toBe(3);
    expect(getCommandPaletteBookActionLabel(action)).toBe('再读一遍并打开');
  });

  it('无 PDF：待读/已放下设为当前读；在读区分置顶静态标签与设为当前读', () => {
    const want = resolveBookPrimaryAction(makeBook({ status: 'want' }), false);
    expect(want.kind).toBe('start_reading');
    expect(want.label).toBe('开始读');
    expect(want.opensReader).toBe(false);
    expect(want.setsCurrentReading).toBe(true);

    const dropped = resolveBookPrimaryAction(
      makeBook({ status: 'dropped', progressPercent: 30 }),
      false
    );
    expect(dropped.kind).toBe('start_reading');
    expect(dropped.label).toBe('继续读');
    expect(dropped.resetsProgress).toBe(false);
    expect(dropped.progressPercent).toBe(30);

    const readingUnpinned = resolveBookPrimaryAction(
      makeBook({ status: 'reading', progressPercent: 30, isPinned: false }),
      false
    );
    expect(readingUnpinned.kind).toBe('pin_reading');
    expect(readingUnpinned.label).toBe('设为当前读');
    expect(readingUnpinned.isStatic).toBe(false);
    expect(readingUnpinned.setsCurrentReading).toBe(true);
    expect(getCommandPaletteBookActionLabel(readingUnpinned)).toBe('设为当前读');

    const readingPinned = resolveBookPrimaryAction(
      makeBook({ status: 'reading', progressPercent: 30, isPinned: true }),
      false
    );
    expect(readingPinned.kind).toBe('current_static');
    expect(readingPinned.label).toBe('当前读 30%');
    expect(readingPinned.isStatic).toBe(true);
    expect(readingPinned.opensReader).toBe(false);
    expect(readingPinned.setsCurrentReading).toBe(false);
    expect(getCommandPaletteBookActionLabel(readingPinned)).toBe('查看详情');
  });

  it('无 PDF 且已读完：再读一遍，不打开阅读器', () => {
    const action = resolveBookPrimaryAction(
      makeBook({ status: 'done', progressPercent: 100, completedCount: 1 }),
      false
    );
    expect(action.kind).toBe('reread');
    expect(action.label).toBe('再读一遍（第 2 遍）');
    expect(action.shortLabel).toBe('再读一遍');
    expect(action.opensReader).toBe(false);
    expect(action.resetsProgress).toBe(true);
    expect(action.setsCurrentReading).toBe(true);
    expect(getCommandPaletteBookActionLabel(action)).toBe('再读一遍');
  });

  it('命令面板文案：内置 PDF 未读完统一显示打开阅读器', () => {
    const dropped = resolveBookPrimaryAction(makeBook({ status: 'dropped', progressPercent: 20 }), true);
    expect(getCommandPaletteBookActionLabel(dropped)).toBe('打开阅读器');
  });

  it('听力目标：当前书有内置配套音频时优先返回本地曲目', () => {
    const book = makeBook({ id: 'b-local', title: 'Snakes!' });
    const external: AudioResource[] = [
      {
        id: 'ext-1',
        name: '外部播客',
        stage: 1,
        type: 'podcast',
        topics: ['science'],
        description: '外部推荐',
        updatedAt: 1,
      },
    ];
    const localTracks: LibraryAudioTrack[] = [
      {
        id: 'ng-l2-snakes',
        title: 'Snakes!',
        level: 'L2',
        bookId: 'b-local',
        file: 'audio/ng-l2-snakes.mp3',
        durationSec: 120,
      },
    ];
    const target = resolveListeningTarget(book, external, localTracks, { estimatedLexile: 700 });
    expect(target?.tab).toBe('local');
    expect(target?.id).toBe('ng-l2-snakes');
    expect(target?.resourceId).toBe('local-audio:ng-l2-snakes');
    expect(target?.name).toBe('Snakes! · 配套音频');
  });

  it('听力目标：无本地配套时回退外部推荐；无任何推荐时返回 null', () => {
    const book = makeBook({ id: 'b-ext', title: 'No Local', topics: ['ocean'], stage: 2 });
    const external: AudioResource[] = [
      {
        id: 'ext-ocean',
        name: 'Ocean Podcast',
        stage: 2,
        type: 'podcast',
        topics: ['ocean'],
        description: 'ocean',
        updatedAt: 1,
      },
    ];
    const target = resolveListeningTarget(book, external, []);
    expect(target?.tab).toBe('external');
    expect(target?.id).toBe('ext-ocean');
    expect(target?.resourceId).toBe('ext-ocean');
    expect(target?.name).toBe('Ocean Podcast');

    expect(resolveListeningTarget(book, [], [])).toBeNull();
  });
});
