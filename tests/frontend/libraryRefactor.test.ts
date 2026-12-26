import { beforeEach, describe, expect, it } from 'vitest';
import { SEED_BOOKS } from '@/data/seedBooks';
import {
  clearRepoOfflineCache,
  getLocalPdfBytes,
  listPendingUploadMetas,
  resetLocalMediaStoreForTest,
  saveLocalMedia,
} from '@/lib/media/localPdfStore';
import { pairEbookWithAudio, type CollectedAudioFile, type CollectedEbookFile } from '@/lib/catalog/ebookFileParser';
import {
  clearPdfMemoryCache,
  getPdfFromMemoryCache,
  isPdfCachedInMemory,
  putPdfInMemoryCache,
} from '@/lib/media/pdfjs';
import {
  createDefaultLibraryViewState,
  loadLibraryViewState,
  sanitizeLibraryViewState,
} from '@/lib/library/libraryViewState';
import { getBookAudioTrack, type LibraryManifest } from '@/lib/library/libraryManifest';
import {
  createDefaultState,
  DEFAULT_SHELF_BOOK_IDS,
  mergeSeedData,
  RECOMMENDED_ONLY_SEED_BOOKS,
  shouldKeepRecommendedSeedOnShelf,
} from '@/lib/domain/storage';
import { mergeLexiScopeStates } from '@/lib/api/stateMerge';
import { getGroupedLibraryBooks } from '@/lib/domain/metrics';

describe('书库重构底座单测（里程碑 2）', () => {
  beforeEach(() => {
    resetLocalMediaStoreForTest();
    clearPdfMemoryCache();
  });

  it('83/61 拆分与老用户 7 种痕迹无损保留', () => {
    expect(DEFAULT_SHELF_BOOK_IDS.size).toBe(83);
    expect(RECOMMENDED_ONLY_SEED_BOOKS.length).toBe(61);
    expect(createDefaultState().books.length).toBe(83);

    const rec = RECOMMENDED_ONLY_SEED_BOOKS[0];
    expect(shouldKeepRecommendedSeedOnShelf(rec)).toBe(false);
    expect(shouldKeepRecommendedSeedOnShelf({ ...rec, status: 'reading' })).toBe(true);
    expect(shouldKeepRecommendedSeedOnShelf({ ...rec, progressPercent: 10 })).toBe(true);
    expect(shouldKeepRecommendedSeedOnShelf({ ...rec, completedCount: 1 })).toBe(true);
    expect(shouldKeepRecommendedSeedOnShelf({ ...rec, personalNote: '笔记' })).toBe(true);
    expect(shouldKeepRecommendedSeedOnShelf({ ...rec, isAcquired: true })).toBe(true);
    expect(shouldKeepRecommendedSeedOnShelf({ ...rec, userEditedMeta: true })).toBe(true);
    expect(
      shouldKeepRecommendedSeedOnShelf({
        ...rec,
        cloudPdf: { bytes: 1024, fileName: 'a.pdf', updatedAt: 100 },
      })
    ).toBe(true);

    // mergeSeedData 自动保留有云端 PDF 的推荐书并清洗合法字段
    const merged = mergeSeedData({
      books: [
        {
          ...rec,
          cloudPdf: { bytes: 2048, fileName: 'rec.pdf', updatedAt: 200 },
          cloudAudio: { bytes: 4096, fileName: 'rec.mp3', mimeType: 'audio/mpeg', updatedAt: 200 },
        },
      ],
    });
    const kept = merged.books.find((b) => b.id === rec.id);
    expect(kept?.cloudPdf?.bytes).toBe(2048);
    expect(kept?.cloudAudio?.fileName).toBe('rec.mp3');
  });

  it('防墓碑吞没：仓库书彻底删除后重装（updatedAt > tombstoneTs）多端合并解除旧墓碑', () => {
    const repoBook = SEED_BOOKS.find((b) => DEFAULT_SHELF_BOOK_IDS.has(b.id))!;

    // 1. 远端有旧墓碑 (ts = 5000)，本地重装 (updatedAt = 8000) -> 解除墓碑并保留书
    const localReinstalled = createDefaultState();
    const target = localReinstalled.books.find((b) => b.id === repoBook.id)!;
    target.updatedAt = 8000;

    const remoteTombstoned = createDefaultState();
    remoteTombstoned.books = remoteTombstoned.books.filter((b) => b.id !== repoBook.id);
    remoteTombstoned.permanentlyDeletedBookIds = [repoBook.id];
    remoteTombstoned.bookTombstoneTimestamps = { [repoBook.id]: 5000 };

    const merged = mergeLexiScopeStates(localReinstalled, remoteTombstoned);
    expect(merged.books.some((b) => b.id === repoBook.id)).toBe(true);
    expect(merged.permanentlyDeletedBookIds).not.toContain(repoBook.id);
    expect(merged.bookTombstoneTimestamps?.[repoBook.id]).toBeUndefined();

    // 2. 老数据无时间戳墓碑（ts === 0）-> 保守维持删除语义
    const remoteLegacyTombstone = createDefaultState();
    remoteLegacyTombstone.books = remoteLegacyTombstone.books.filter((b) => b.id !== repoBook.id);
    remoteLegacyTombstone.permanentlyDeletedBookIds = [repoBook.id];
    remoteLegacyTombstone.bookTombstoneTimestamps = {};

    const mergedLegacy = mergeLexiScopeStates(localReinstalled, remoteLegacyTombstone);
    expect(mergedLegacy.books.some((b) => b.id === repoBook.id)).toBe(false);
    expect(mergedLegacy.permanentlyDeletedBookIds).toContain(repoBook.id);
  });

  it('localPdfStore 内存降级：clearRepoOfflineCache 严格只删 repo-cache 不误删 user-upload', async () => {
    await saveLocalMedia('b-upload', 'pdf', new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]), {
      source: 'user-upload',
      fileName: 'mine.pdf',
    });
    await saveLocalMedia('b-cache', 'pdf', new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]), {
      source: 'repo-cache',
      fileName: 'repo.pdf',
    });
    expect(listPendingUploadMetas().map((m) => m.bookId)).toEqual(['b-upload']);

    const removed = await clearRepoOfflineCache();
    expect(removed).toBe(1);
    expect(await getLocalPdfBytes('b-cache')).toBeNull();
    expect((await getLocalPdfBytes('b-upload'))?.byteLength).toBe(5);
  });

  it('pairEbookWithAudio 同目录优先配对并避免一对多冲突', () => {
    const mkEbook = (name: string, folderName?: string): CollectedEbookFile => ({
      file: new File(['x'], name),
      folderName,
      relativePath: folderName ? `${folderName}/${name}` : name,
      format: 'PDF',
    });
    const mkAudio = (name: string, folderName?: string): CollectedAudioFile => ({
      file: new File(['a'], name),
      folderName,
      relativePath: folderName ? `${folderName}/${name}` : name,
      ext: 'mp3',
    });

    const ebooks = [mkEbook('Frogs!.pdf', 'L1'), mkEbook('Sharks.pdf', 'L2')];
    const audios = [mkAudio('Frogs Audio Track.mp3', 'L1'), mkAudio('Sharks_read_aloud.mp3', 'Extra'), mkAudio('Orphan.mp3', 'Extra')];
    const { pairs, unmatchedAudios } = pairEbookWithAudio(ebooks, audios);
    expect(pairs.get(0)?.file.name).toBe('Frogs Audio Track.mp3');
    expect(pairs.get(1)?.file.name).toBe('Sharks_read_aloud.mp3');
    expect(unmatchedAudios.map((a) => a.file.name)).toEqual(['Orphan.mp3']);
  });

  it('pdfjs 内存 LRU：最多缓存 3 本且返回独立 .slice() 副本防 detached', () => {
    const mkBytes = (tag: number) => new Uint8Array([tag, 2, 3, 4]);
    putPdfInMemoryCache('u1', mkBytes(1));
    putPdfInMemoryCache('u2', mkBytes(2));
    putPdfInMemoryCache('u3', mkBytes(3));
    // 访问 u1 刷新 LRU 热度，随后写入 u4 应淘汰最旧的 u2
    const copy1 = getPdfFromMemoryCache('u1')!;
    copy1[0] = 99;
    expect(getPdfFromMemoryCache('u1')?.[0]).toBe(1); // 证明返回的是独立副本
    putPdfInMemoryCache('u4', mkBytes(4));
    expect(isPdfCachedInMemory('u2')).toBe(false);
    expect(isPdfCachedInMemory('u1')).toBe(true);
    expect(isPdfCachedInMemory('u3')).toBe(true);
    expect(isPdfCachedInMemory('u4')).toBe(true);
  });

  it('libraryViewState 损坏回退 & getGroupedLibraryBooks 可读 PDF 归入 readyToRead & O(1) 音频索引', () => {
    expect(sanitizeLibraryViewState({ v: 999 })).toEqual(createDefaultLibraryViewState());
    expect(loadLibraryViewState('guest')).toEqual(createDefaultLibraryViewState());

    const state = createDefaultState();
    const b1 = state.books[0];
    const b2 = state.books[1];
    const grouped = getGroupedLibraryBooks([b1, b2], 500, {
      isReadablePdf: (b) => b.id === b1.id,
    });
    expect(grouped.readyToRead.map((b) => b.id)).toEqual([b1.id]);
    expect(grouped.explore.map((b) => b.id)).toEqual([b2.id]);

    const manifest: LibraryManifest = {
      version: 1,
      books: {},
      audio: [
        { id: 't1', title: 'T1', level: 'L1', bookId: 'b1', file: 'audio/t1.mp3', durationSec: 120 },
      ],
    };
    expect(getBookAudioTrack(manifest, 'b1')?.id).toBe('t1');
    expect(getBookAudioTrack(manifest, 'b1')?.durationSec).toBe(120);
    expect(getBookAudioTrack(manifest, 'missing')).toBeNull();
  });
});
