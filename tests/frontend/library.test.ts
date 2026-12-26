import { describe, expect, it, vi } from 'vitest';
import { SEED_BOOKS } from '@/data/seedBooks';
import {
  ensureLibraryManifestLoaded,
  getBookAudioTrack,
  getBookPdfAsset,
  getExtraAudioTracks,
  getLibraryManifestSnapshot,
  parseLibraryManifest,
  retryLibraryManifestLoad,
  toLibraryAssetUrl,
  type LibraryManifest,
} from '@/lib/library/libraryManifest';
import {
  buildLibrarySeedBooks,
  LIBRARY_CATALOG,
  LIBRARY_BOOK_IDS,
  resolveLibraryStage,
} from '@/lib/library/librarySeed';
import {
  computePageProgress,
  formatDurationClock,
  resolveResumePage,
  secondsToSessionMinutes,
} from '@/lib/media/readerSession';
import { createDefaultState, mergeSeedData } from '@/lib/domain/storage';

const VALID_LEVELS = new Set(['PRE', 'L1', 'L2', 'L3']);
const VALID_TOPICS = new Set(['space', 'ocean', 'disaster', 'engineering', 'ancient', 'science', 'story', 'comic', 'general']);

function makeManifestFixture(): LibraryManifest {
  return {
    version: 1,
    books: {
      'ng-l1-frogs': { pdf: 'books/ng-l1-frogs.pdf', bytes: 11656286 },
      'ng-pr-go-cub': { pdf: 'books/ng-pr-go-cub.pdf', bytes: 26953468 },
    },
    audio: [
      {
        id: 'ng-l1-frogs',
        title: 'Frogs!',
        level: 'L1',
        bookId: 'ng-l1-frogs',
        file: 'audio/ng-l1-frogs.mp3',
        durationSec: 480,
      },
      {
        id: 'extra-bats',
        title: 'Bats',
        level: 'L2',
        bookId: null,
        file: 'audio/_extras/extra-bats.mp3',
        durationSec: 687,
      },
      {
        id: 'ng-l1-ants',
        title: 'Ants',
        level: 'L1',
        bookId: 'ng-l1-ants',
        file: 'audio/ng-l1-ants.mp3',
        durationSec: 541,
      },
    ],
  };
}

describe('内置书库清单（libraryCatalog）与种子接入', () => {
  it('清单包含 83 本唯一书目（30 本复用已有种子 + 53 本新增）与 75 条音频映射', () => {
    expect(LIBRARY_CATALOG.version).toBe(1);
    expect(LIBRARY_CATALOG.books).toHaveLength(83);
    expect(new Set(LIBRARY_BOOK_IDS).size).toBe(83);

    const existing = LIBRARY_CATALOG.books.filter((b) => b.seed === 'existing');
    const added = LIBRARY_CATALOG.books.filter((b) => b.seed === 'new');
    expect(existing).toHaveLength(30);
    expect(added).toHaveLength(53);

    // 30 本复用 ID 必须存在于现有内置种子中
    const staticIds = new Set(SEED_BOOKS.map((b) => b.id));
    for (const entry of existing) {
      expect(staticIds.has(entry.bookId), `existing 映射不存在：${entry.bookId}`).toBe(true);
    }

    // 53 本新增种子全部进入 SEED_BOOKS，且不重复
    const seedIds = SEED_BOOKS.map((b) => b.id);
    expect(new Set(seedIds).size).toBe(SEED_BOOKS.length);
    expect(SEED_BOOKS).toHaveLength(144);
    for (const entry of added) {
      expect(seedIds.filter((id) => id === entry.bookId)).toHaveLength(1);
    }
  });

  it('清单字段合法：主题、级别、蓝思标签、PDF 路径互不重复，音频数量吻合', () => {
    const pdfPaths = new Set<string>();
    for (const entry of LIBRARY_CATALOG.books) {
      expect(entry.pdf).toBe(`books/${entry.bookId}.pdf`);
      expect(pdfPaths.has(entry.pdf)).toBe(false);
      pdfPaths.add(entry.pdf);
      expect(VALID_LEVELS.has(entry.level)).toBe(true);
      expect(entry.topics.length).toBeGreaterThan(0);
      for (const topic of entry.topics) expect(VALID_TOPICS.has(topic)).toBe(true);
      if (entry.lexilePrefix) expect(['NC', 'IG', 'HL']).toContain(entry.lexilePrefix);
      if (entry.lexile !== null) expect(entry.lexile).toBeGreaterThanOrEqual(160);
      if (entry.audio) {
        expect(entry.audio.file).toBe(`audio/${entry.bookId}.mp3`);
        expect(VALID_LEVELS.has(entry.audio.level)).toBe(true);
      }
    }

    expect(LIBRARY_CATALOG.books.filter((b) => b.audio)).toHaveLength(64);
    expect(LIBRARY_CATALOG.seedOnlyAudio).toHaveLength(6);
    expect(LIBRARY_CATALOG.extraAudio).toHaveLength(5);
    expect(LIBRARY_CATALOG.extraAudio.every((a) => a.id.startsWith('extra-') && a.file.startsWith('audio/_extras/'))).toBe(true);
  });

  it('抽查关键映射：Frogs! → ng-l1-frogs、Volcanoes! → ng-l3-volcanoes、Go, Cub! 为新增种子', () => {
    const byId = new Map(LIBRARY_CATALOG.books.map((b) => [b.bookId, b]));
    expect(byId.get('ng-l1-frogs')?.seed).toBe('existing');
    expect(byId.get('ng-l1-frogs')?.title).toBe('Frogs!');
    expect(byId.get('ng-l1-frogs')?.series).toBe('NG Kids Level 1');
    expect(byId.get('ng-l3-volcanoes')?.seed).toBe('existing');
    expect(byId.get('ng-l3-robots')?.seed).toBe('existing');

    const goCub = byId.get('ng-pr-go-cub')!;
    expect(goCub.seed).toBe('new');
    expect(goCub.level).toBe('PRE');
    expect(goCub.series).toBe('NG Kids Pre-Reader');
    expect(goCub.lexile).toBe(160);
    expect(goCub.wordCount).toBe(49);
    expect(goCub.audio?.file).toBe('audio/ng-pr-go-cub.mp3');
  });

  it('新增种子构建正确：Stage 规则、字段完整、无内容简介虚构', () => {
    expect(resolveLibraryStage('PRE', 160)).toBe(0);
    expect(resolveLibraryStage('L1', 590)).toBe(0);
    expect(resolveLibraryStage('L2', 460)).toBe(1);
    expect(resolveLibraryStage('L3', 630)).toBe(1);
    expect(resolveLibraryStage('L3', 840)).toBe(2);
    expect(resolveLibraryStage('L3', 900)).toBe(3);

    const seedBooks = buildLibrarySeedBooks();
    expect(seedBooks).toHaveLength(53);

    const goCub = seedBooks.find((b) => b.id === 'ng-pr-go-cub')!;
    expect(goCub.stage).toBe(0);
    expect(goCub.exactSearchTitle).toBe('National Geographic Kids Readers: Go, Cub!');
    expect(goCub.estimatedWords).toBe(49);
    expect(goCub.recommendedFormat).toBe('PDF');
    expect(goCub.formatNote).toBe('内置 PDF 阅读器可直接阅读');
    expect(goCub.status).toBe('want');
    expect(goCub.progressPercent).toBe(0);
    expect(goCub.highlightZh).toBeUndefined();

    const bears = seedBooks.find((b) => b.id === 'ng-l3-bears')!;
    expect(bears.stage).toBe(2);
    expect(bears.lexile).toBe(740);

    const meteors = seedBooks.find((b) => b.id === 'ng-l3-meteors')!;
    expect(meteors.stage).toBe(3);
    expect(meteors.lexilePrefix).toBe('NC');
    expect(meteors.lexileLabel).toBe('NC880L');

    const pandas = seedBooks.find((b) => b.id === 'ng-l2-pandas')!;
    expect(pandas.lexilePrefix).toBe('NC');
    expect(pandas.lexile).toBe(600);
  });

  it('老用户数据合并：本地化已有种子书保留原进度/笔记，新增 53 本自动出现', () => {
    const state = createDefaultState();
    const oldFrogs = state.books.find((b) => b.id === 'ng-l1-frogs')!;
    oldFrogs.status = 'reading';
    oldFrogs.progressPercent = 45;
    oldFrogs.isPinned = true;
    oldFrogs.personalNote = '青蛙用皮肤呼吸';

    const merged = mergeSeedData({
      ...state,
      books: state.books.map((b) =>
        b.id === 'ng-l1-frogs' ? { ...b, status: 'reading', progressPercent: 45, isPinned: true, personalNote: '青蛙用皮肤呼吸' } : b
      ),
    });

    const frogs = merged.books.find((b) => b.id === 'ng-l1-frogs')!;
    expect(frogs.status).toBe('reading');
    expect(frogs.progressPercent).toBe(45);
    expect(frogs.personalNote).toBe('青蛙用皮肤呼吸');
    expect(merged.books.find((b) => b.id === 'ng-pr-go-cub')?.status).toBe('want');
    expect(merged.books.find((b) => b.id === 'ng-l3-bears')?.series).toBe('DK Readers L3–L4 & NG L3 高阶');
  });
});

describe('运行期 manifest 解析与资源选择器', () => {
  it('解析合法 manifest，并按 bookId 查询 PDF / 音频 / 独立音频', () => {
    const parsed = parseLibraryManifest(makeManifestFixture());
    expect(parsed).not.toBeNull();
    expect(getBookPdfAsset(parsed, 'ng-l1-frogs')?.bytes).toBe(11656286);
    expect(getBookPdfAsset(parsed, 'ng-l1-sharks')).toBeNull();
    expect(getBookPdfAsset(null, 'ng-l1-frogs')).toBeNull();

    expect(getBookAudioTrack(parsed, 'ng-l1-frogs')?.file).toBe('audio/ng-l1-frogs.mp3');
    expect(getBookAudioTrack(parsed, 'ng-l1-ants')?.bookId).toBe('ng-l1-ants');
    expect(getBookAudioTrack(parsed, 'ng-pr-go-cub')).toBeNull();

    const extras = getExtraAudioTracks(parsed);
    expect(extras.map((t) => t.id)).toEqual(['extra-bats']);
  });

  it('损坏的条目被跳过，顶层结构错误或版本不符返回 null', () => {
    const parsed = parseLibraryManifest({
      version: 1,
      books: {
        ok: { pdf: 'books/ok.pdf', bytes: 10 },
        badNoPdf: { bytes: 20 },
        badBytes: { pdf: 'books/bad.pdf', bytes: -1 },
      },
      audio: [
        { id: 'a', title: 'A', level: 'L1', bookId: 'ok', file: 'audio/a.mp3', durationSec: 60 },
        { id: 'a', title: '重复 ID', level: 'L1', bookId: null, file: 'audio/a2.mp3', durationSec: 60 },
        { id: 'b', title: '非法级别', level: 'L9', bookId: null, file: 'audio/b.mp3', durationSec: 60 },
        { id: 'c', title: '缺文件', level: 'L2', bookId: null, file: '', durationSec: 60 },
      ],
    });
    expect(parsed).not.toBeNull();
    expect(Object.keys(parsed!.books)).toEqual(['ok', 'badBytes']);
    expect(parsed!.books.badBytes.bytes).toBe(0);
    expect(parsed!.audio.map((t) => t.id)).toEqual(['a']);
    expect(parsed!.audio[0].durationSec).toBe(60);

    expect(parseLibraryManifest(null)).toBeNull();
    expect(parseLibraryManifest({ version: 2, books: {}, audio: [] })).toBeNull();
    expect(parseLibraryManifest({ version: 1, books: [] })).toBeNull();
  });

  it('资源 URL 始终指向 library/ 目录（兼容子路径前缀）', () => {
    expect(toLibraryAssetUrl('books/ng-l1-frogs.pdf')).toMatch(/\/library\/books\/ng-l1-frogs\.pdf$/);
    expect(toLibraryAssetUrl('/audio/_extras/extra-bats.mp3')).toMatch(/\/library\/audio\/_extras\/extra-bats\.mp3$/);
  });

  it('配置外部书库前缀（VITE_LIBRARY_BASE_URL）时改走外部地址，并自动补齐末尾斜杠', () => {
    vi.stubEnv('VITE_LIBRARY_BASE_URL', 'https://lexiscope-library.example.workers.dev/');
    try {
      expect(toLibraryAssetUrl('books/ng-l1-frogs.pdf')).toBe(
        'https://lexiscope-library.example.workers.dev/books/ng-l1-frogs.pdf'
      );
      expect(toLibraryAssetUrl('/audio/_extras/extra-bats.mp3')).toBe(
        'https://lexiscope-library.example.workers.dev/audio/_extras/extra-bats.mp3'
      );
      expect(toLibraryAssetUrl('manifest.json')).toBe(
        'https://lexiscope-library.example.workers.dev/manifest.json'
      );

      vi.stubEnv('VITE_LIBRARY_BASE_URL', 'https://lexiscope-library.example.workers.dev');
      expect(toLibraryAssetUrl('manifest.json')).toBe(
        'https://lexiscope-library.example.workers.dev/manifest.json'
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('manifest 首次加载失败后调用 retryLibraryManifestLoad 可清除失败缓存并成功恢复', async () => {
    const fixture = makeManifestFixture();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('network offline'))
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => fixture,
      } as Response);

    vi.stubGlobal('fetch', fetchMock);
    try {
      await ensureLibraryManifestLoaded();
      expect(getLibraryManifestSnapshot().status).toBe('missing');
      expect(getLibraryManifestSnapshot().manifest.audio).toHaveLength(0);

      await retryLibraryManifestLoad();
      const afterRetry = getLibraryManifestSnapshot();
      expect(afterRetry.status).toBe('ready');
      expect(afterRetry.manifest.books['ng-l1-frogs']?.bytes).toBe(11656286);
      expect(afterRetry.manifest.audio).toHaveLength(3);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('阅读器进度、续读与时长工具', () => {
  it('页式进度：首页 0%、末页 100%、中间线性，单页书直接 100%', () => {
    expect(computePageProgress(0, 16)).toBe(0);
    expect(computePageProgress(15, 16)).toBe(100);
    expect(computePageProgress(8, 17)).toBe(50);
    expect(computePageProgress(3, 13)).toBe(25);
    expect(computePageProgress(0, 1)).toBe(100);
    expect(computePageProgress(99, 16)).toBe(100);
    expect(computePageProgress(-3, 16)).toBe(0);
  });

  it('续读页：进度 0 从首页开始；有保存页沿用；无保存页按百分比反推；越界回退', () => {
    // 重读/新开：忽略旧的保存页
    expect(resolveResumePage(10, 16, 0)).toBe(0);
    // 有保存页且进度 > 0
    expect(resolveResumePage(6, 16, 40)).toBe(6);
    // 换设备无保存页：按百分比反推
    expect(resolveResumePage(undefined, 16, 53)).toBe(8);
    // 保存页越界回退反推
    expect(resolveResumePage(99, 16, 50)).toBe(8);
    expect(resolveResumePage(-1, 16, 100)).toBe(15);
    // 单页书
    expect(resolveResumePage(3, 1, 50)).toBe(0);
  });

  it('会话秒数换算分钟：不足 1 分钟不记，满 1 分钟后四舍五入且至少 1 分钟', () => {
    expect(secondsToSessionMinutes(0)).toBe(0);
    expect(secondsToSessionMinutes(59)).toBe(0);
    expect(secondsToSessionMinutes(60)).toBe(1);
    expect(secondsToSessionMinutes(89)).toBe(1);
    expect(secondsToSessionMinutes(90)).toBe(2);
    expect(secondsToSessionMinutes(740)).toBe(12);
    expect(secondsToSessionMinutes(Number.NaN)).toBe(0);
  });

  it('音频时钟格式：mm:ss 与 h:mm:ss', () => {
    expect(formatDurationClock(0)).toBe('00:00');
    expect(formatDurationClock(65)).toBe('01:05');
    expect(formatDurationClock(600)).toBe('10:00');
    expect(formatDurationClock(3661)).toBe('1:01:01');
    expect(formatDurationClock(-5)).toBe('00:00');
  });
});
