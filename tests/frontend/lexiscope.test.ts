import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import {
  formatBookLexile,
  getBookLexileTooltip,
  getTopicMeta,
  MAX_BOOK_TOPICS,
  TOPICS,
} from '@/data/rulesAndMilestones';
import { SEED_AUDIO } from '@/data/seedAudio';
import { SEED_BOOKS } from '@/data/seedBooks';
import {
  AI_EXCEL_HEADERS,
  AI_EXCEL_TEMPLATE_ROWS,
  buildAiBookLookupPrompt,
  extractKnownSeriesList,
} from '@/lib/catalog/aiBookPrompt';
import {
  applyBookOverwrite,
  materializeImportedBooks,
  parseCsvBookList,
  parseJsonBookList,
  parsePlainTextBookList,
  parseSingleAiBookText,
  parseXlsxBookList,
  resolveTargetSeries,
} from '@/lib/catalog/bookImporter';
import { buildAiExcelTemplateRows, getPromptExcelHeaders } from '@/lib/catalog/promptSchema';
import { buildSimpleXlsxBuffer, colLettersToIndex, indexToColLetters, parseXlsxToRows } from '@/lib/catalog/xlsxCodec';
import { parseEpubArrayBuffer } from '@/lib/catalog/ebookFileParser';
import { mergeLexiScopeStates } from '@/lib/api/stateMerge';
import { parseOpenLibraryDocs } from '@/lib/catalog/openLibrary';
import {
  cleanTitleFromFilename,
  countEnglishWords,
  estimateLexileFromText,
} from '@/lib/catalog/readabilityEstimator';
import {
  assessBookReadability,
  computeReadingBands,
  getEffectiveHoursFromLogs,
  ieltsToOfficialLexile,
  officialLexileToIelts,
  planHoursForTargetIelts,
  predictIeltsFromEffectiveHours,
  roundToIeltsBand,
} from '@/lib/domain/ieltsEngine';
import {
  getBookCompletedCount,
  getBooksGroupedBySeries,
  getCompletedBooksCount,
  getEffectiveBookWords,
  getFeelingAdvice,
  getGroupedLibraryBooks,
  getLanguageAbilitySnapshot,
  getLast91DaysHeatmapData,
  getNextChainBook,
  getPairedAudioRecommendation,
  getSeriesStats,
  getTopicDistribution,
  getTotalMinutes,
  getTotalWords,
} from '@/lib/domain/metrics';
import {
  createDefaultState,
  exportStateJson,
  mergeSeedData,
  parseAndValidateImportJson,
} from '@/lib/domain/storage';

describe('LexiScope 核心数据层与算法验收', () => {
  it('内置完整 144 本（91 本官方核验 + 53 本本地书库新增），ID 唯一且 Stage 1 词量超过 12 万词', () => {
    expect(SEED_BOOKS.length).toBe(144);
    const ids = new Set(SEED_BOOKS.map((b) => b.id));
    expect(ids.size).toBe(SEED_BOOKS.length);

    const stage0 = SEED_BOOKS.filter((b) => b.stage === 0);
    expect(stage0.length).toBe(58);
    expect(stage0.filter((b) => b.series === 'NG Kids Level 1').length).toBe(34);
    expect(stage0.filter((b) => b.series === 'DK Readers Level 1').length).toBe(7);
    expect(stage0.filter((b) => b.series === 'NG Kids Pre-Reader').length).toBe(17);

    const dkUnrated = stage0.filter((b) => b.lexile === null);
    expect(dkUnrated.length).toBe(3);
    expect(dkUnrated.every((b) => b.lexileLabel === 'L1 未评级')).toBe(true);

    const whatIf = SEED_BOOKS.find((b) => b.id === 'adult-what-if')!;
    expect(whatIf.lexile).toBeNull();
    expect(whatIf.lexileLabel).toBe('未评级');

    const martian = SEED_BOOKS.find((b) => b.id === 'adult-martian')!;
    expect(martian.stage).toBe(2);
    expect(martian.lexile).toBe(680);
    expect(martian.lexilePrefix).toBe('HL');
    expect(formatBookLexile(martian)).toBe('HL680L');
    expect(getBookLexileTooltip(martian)).toContain('High-Low');

    const dkfScience = SEED_BOOKS.find((b) => b.id === 'dkf-science')!;
    expect(dkfScience.stage).toBe(3);
    expect(formatBookLexile(dkfScience)).toBe('IG870L');

    const dolphins = SEED_BOOKS.find((b) => b.id === 'ng-l2-dolphins')!;
    expect(formatBookLexile(dolphins)).toBe('NC600L');

    const stage1Words = SEED_BOOKS.filter((b) => b.stage === 1).reduce((sum, b) => sum + b.estimatedWords, 0);
    expect(stage1Words).toBeGreaterThan(120000);
  });

  it('非破坏性种子合并：保留用户进度/笔记/自定义书，刷新最新官方蓝思与阶段，并清理已替换旧内置书', () => {
    const legacyState = {
      schemaVersion: 3,
      profile: {
        estimatedLexile: 590,
        dailyReadGoalMin: 20,
        dailyListenGoalMin: 10,
        theme: 'dark' as const,
        manualWords: 3200,
        updatedAt: 1000,
      },
      books: [
        {
          id: 'ng-l2-sharks',
          title: 'Sharks!',
          series: 'NG Kids Level 2',
          stage: 1 as const,
          lexile: 520,
          topics: ['ocean' as const],
          estimatedWords: 1100,
          status: 'reading' as const,
          progressPercent: 60,
          isAcquired: true,
          personalNote: '鲨鱼能感知微弱生物电！',
          updatedAt: 2000,
        },
        {
          // 旧版缓存里的 The Martian（旧蓝思 1020L / Stage 3），合并后应保留进度但刷新为 HL680L / Stage 2
          id: 'adult-martian',
          title: 'The Martian',
          series: '硬核成人科普与科幻',
          stage: 3 as const,
          lexile: 1020,
          topics: ['space' as const],
          estimatedWords: 100000,
          status: 'reading' as const,
          progressPercent: 25,
          personalNote: '在火星种土豆太硬核了',
          updatedAt: 2200,
        },
        {
          // 已被 v3.1 替换清理的旧内置书目（非自定义）
          id: 'dk-l2-submarines',
          title: 'Submarines and Submersibles',
          series: 'DK Readers Level 2',
          stage: 1 as const,
          lexile: 600,
          topics: ['ocean' as const],
          estimatedWords: 1550,
          status: 'want' as const,
          progressPercent: 0,
          updatedAt: 1,
        },
        {
          id: 'custom-book-1',
          title: 'My Custom Dino Atlas',
          series: '自定义科普',
          stage: 1 as const,
          lexile: 540,
          topics: ['ancient' as const],
          estimatedWords: 3000,
          status: 'done' as const,
          progressPercent: 100,
          isCustom: true,
          updatedAt: 2500,
        },
      ],
      audioResources: [],
      logs: [
        {
          id: 'log-1',
          date: '2026-12-18',
          type: 'reading' as const,
          durationMinutes: 20,
          bookOrResourceId: 'ng-l2-sharks',
          titleSnapshot: 'Sharks!',
          createdAt: 2000,
        },
      ],
      deletedLogIds: [],
      feelingHistory: [],
    };

    const merged = mergeSeedData(legacyState);
    // 83 本默认内置 PDF 书 + 2 本老用户已有进度的推荐书（ng-l2-sharks + adult-martian）+ 1 本自定义 = 86 本（旧内置书 dk-l2-submarines 已被清理）
    expect(merged.books.length).toBe(83 + 2 + 1);
    expect(merged.books.find((b) => b.id === 'dk-l2-submarines')).toBeUndefined();

    const sharks = merged.books.find((b) => b.id === 'ng-l2-sharks')!;
    expect(sharks.status).toBe('reading');
    expect(sharks.progressPercent).toBe(60);
    expect(sharks.personalNote).toBe('鲨鱼能感知微弱生物电！');
    expect(sharks.exactSearchTitle).toBe('National Geographic Kids Readers: Sharks!');

    const martian = merged.books.find((b) => b.id === 'adult-martian')!;
    expect(martian.status).toBe('reading');
    expect(martian.progressPercent).toBe(25);
    expect(martian.personalNote).toBe('在火星种土豆太硬核了');
    expect(martian.stage).toBe(2);
    expect(martian.lexile).toBe(680);
    expect(martian.lexilePrefix).toBe('HL');
    expect(martian.lexileLabel).toBe('HL680L');

    expect(merged.books.find((b) => b.id === 'custom-book-1')?.status).toBe('done');
    // 默认 83 本内置 PDF 书中 Stage 0 = PRE(17) + L1(21) = 38 本
    expect(merged.books.filter((b) => b.stage === 0).length).toBe(38);
    expect(merged.audioResources.length).toBe(SEED_AUDIO.length);
  });

  it('实时折算词数按进度百分比滚动，Karen 本数严格统计已读完', () => {
    const state = createDefaultState();
    const titanic = { ...SEED_BOOKS.find((b) => b.id === 'is-titanic')! };
    state.books.push(titanic);
    const snakes = state.books.find((b) => b.id === 'ng-l2-snakes')!;

    titanic.status = 'reading';
    titanic.progressPercent = 50; // 16500 * 0.5 = 8250
    snakes.status = 'done';
    snakes.progressPercent = 100; // 1100

    expect(getTotalWords(state.books, 500)).toBe(8250 + 1100 + 500);
    expect(getCompletedBooksCount(state.books)).toBe(1);
  });

  it('3 秒体感校准雷达：连续太简单建议微调提高通畅区，偏难触发降级护航并给出替代书', () => {
    const state = createDefaultState();
    state.profile.fvrBias = -150; // 1090 - 420 - 150 = 520L 通畅上限
    const book = state.books.find((b) => b.id === 'ng-l2-planets')!; // 600L space

    state.feelingHistory = [
      { id: 'f2', date: '2026-12-18', feeling: 'easy', bookId: book.id, bookTitle: book.title, bookLexile: 600, createdAt: 2 },
      { id: 'f1', date: '2026-12-17', feeling: 'easy', bookId: book.id, bookTitle: book.title, bookLexile: 580, createdAt: 1 },
    ];
    const upAdvice = getFeelingAdvice(state, book);
    expect(upAdvice.kind).toBe('level_up');
    expect(upAdvice.suggestedLexile).toBeGreaterThan(520);

    state.feelingHistory = [
      { id: 'f3', date: '2026-12-18', feeling: 'hard', bookId: book.id, bookTitle: book.title, bookLexile: 600, createdAt: 3 },
    ];
    const downAdvice = getFeelingAdvice(state, book);
    expect(downAdvice.kind).toBe('step_down');
    expect(downAdvice.alternativeBooks?.length).toBeGreaterThan(0);
    expect(downAdvice.alternativeBooks![0].lexile).toBeLessThan(600);
  });

  it('听读同主题/同系列配对：阅读 I Survived 自动精准配对 I Survived 原版有声书', () => {
    const state = createDefaultState();
    const titanic = SEED_BOOKS.find((b) => b.id === 'is-titanic')!;
    const paired = getPairedAudioRecommendation(titanic, state.audioResources, 590);
    expect(paired?.resource.id).toBe('audio-isurvived-audiobook');
    expect(paired?.isExactSeriesMatch).toBe(true);
  });

  it('多端双向智能合并：手机记听力 + Mac 改书进度 + 删除墓碑互不冲突', () => {
    const macState = createDefaultState();
    const phoneState = createDefaultState();

    // Mac 端推进了 Snakes! 进度，且有一条旧日志 log-old
    const macSnakes = macState.books.find((b) => b.id === 'ng-l2-snakes')!;
    macSnakes.status = 'reading';
    macSnakes.progressPercent = 70;
    macSnakes.updatedAt = 5000;
    macState.logs = [
      { id: 'log-old', date: '2026-12-18', type: 'reading', durationMinutes: 10, createdAt: 1000 },
      { id: 'log-mac', date: '2026-12-18', type: 'reading', durationMinutes: 20, createdAt: 5000 },
    ];

    // 手机端通勤记了 15m 听力，并删除了误记的 log-old
    phoneState.logs = [
      { id: 'log-phone', date: '2026-12-18', type: 'listening', durationMinutes: 15, createdAt: 6000 },
    ];
    phoneState.deletedLogIds = ['log-old'];

    const merged = mergeLexiScopeStates(macState, phoneState);
    expect(merged.books.find((b) => b.id === 'ng-l2-snakes')?.progressPercent).toBe(70);
    const logIds = merged.logs.map((l) => l.id);
    expect(logIds).toContain('log-mac');
    expect(logIds).toContain('log-phone');
    expect(logIds).not.toContain('log-old');
  });

  it('JSON 备份导出/校验恢复正常', () => {
    const state = createDefaultState();
    state.profile.manualWords = 4500;
    const json = exportStateJson(state);
    const imported = parseAndValidateImportJson(json);
    expect(imported.ok).toBe(true);
    if (imported.ok) {
      expect(imported.state.profile.manualWords).toBe(4500);
    }

    const bad = parseAndValidateImportJson('{"hello": "world"}');
    expect(bad.ok).toBe(false);
    const broken = parseAndValidateImportJson('{not valid json');
    expect(broken.ok).toBe(false);
  });

  it('v4.0 智能行动分组、读完同系列连刷衔接与 91 天无压热力图准确工作', () => {
    const state = createDefaultState();
    const snakes = state.books.find((b) => b.id === 'ng-l2-snakes')!;
    const sharks = { ...SEED_BOOKS.find((b) => b.id === 'ng-l2-sharks')! };
    state.books.push(sharks);
    const turtles = state.books.find((b) => b.id === 'ng-l2-sea-turtles')!;

    snakes.status = 'done';
    sharks.status = 'reading';
    turtles.isAcquired = true;

    const grouped = getGroupedLibraryBooks(state.books, 520);
    expect(grouped.reading.map((b) => b.id)).toEqual(['ng-l2-sharks']);
    expect(grouped.readyToRead.map((b) => b.id)).toEqual(['ng-l2-sea-turtles']);
    expect(grouped.done.map((b) => b.id)).toEqual(['ng-l2-snakes']);
    expect(grouped.explore.length).toBe(state.books.length - 3);

    const chain = getNextChainBook(sharks, state.books, 520);
    expect(chain).not.toBeNull();
    expect(chain?.sameSeries).toBe(true);
    expect(chain?.book.id).toBe('ng-l2-sea-turtles'); // 已入库同系列优先衔接

    const heatmap = getLast91DaysHeatmapData(
      [
        { id: 'l1', date: '2026-12-19', type: 'reading', durationMinutes: 20, createdAt: 1 },
        { id: 'l2', date: '2026-12-19', type: 'listening', durationMinutes: 15, createdAt: 2 },
        { id: 'l3', date: '2026-12-10', type: 'reading', durationMinutes: 10, createdAt: 3 },
      ],
      new Date(2026, 11, 19)
    );
    expect(heatmap.days.length).toBe(91);
    expect(heatmap.activeDaysCount).toBe(2);
    expect(heatmap.totalMinutes91d).toBe(45);
    expect(heatmap.days[90].level).toBe(3); // 35 分钟 -> level 3
  });

  it('v5.0 雅思分段换算模型精准通过三大实证案例回测', () => {
    // 1. 田中先生实证：起点 3.77 + 247h 听读 -> 预测 4.72（误差仅 0.05）
    const tanaka = predictIeltsFromEffectiveHours({
      currentIelts: 3.77,
      effectiveHours: 247,
      rawHours: 247,
      mode: 'lr_only',
    });
    expect(tanaka.predictedIeltsExact).toBeCloseTo(4.72, 1);
    expect(tanaka.predictedIeltsBand).toBe(4.5);
    expect(tanaka.savedHours).toBeGreaterThan(400);

    // 2. 每天 1.5h 两年（1095h）：标准 1.0 达 7.64（7.5 档），心流 1.15 达 7.96（8.0 档）
    const twoYearStd = predictIeltsFromEffectiveHours({
      currentIelts: 4.0,
      effectiveHours: 1095,
      rawHours: 1095,
      mode: 'lr_only',
    });
    expect(twoYearStd.predictedIeltsExact).toBeCloseTo(7.64, 1);
    expect(twoYearStd.predictedIeltsBand).toBe(7.5);

    const twoYearFlow = predictIeltsFromEffectiveHours({
      currentIelts: 4.0,
      effectiveHours: 1095 * 1.15,
      rawHours: 1095,
      mode: 'lr_only',
    });
    expect(twoYearFlow.predictedIeltsExact).toBeCloseTo(7.96, 1);
    expect(twoYearFlow.predictedIeltsBand).toBe(8.0);

    // 3. 罗肖尼 6.5 -> 8.5 四科总分反向规划：共需 1450 有效小时
    const shawneyPlan = planHoursForTargetIelts({
      currentIelts: 6.5,
      targetIelts: 8.5,
      dailyMinutes: 104,
      mode: 'overall',
      qualityMultiplier: 1.15,
    });
    expect(shawneyPlan.requiredEffectiveHours).toBe(1450);
    expect(shawneyPlan.milestones.length).toBe(4);
    expect(roundToIeltsBand(6.25)).toBe(6.5);
    expect(roundToIeltsBand(6.74)).toBe(6.5);
    expect(roundToIeltsBand(6.75)).toBe(7.0);
  });

  it('v5.0 逐条日志有效系数计权、实考锚点隔离与多端体感合并无损', () => {
    const logs = [
      { id: 'l1', date: '2026-12-01', type: 'reading' as const, durationMinutes: 60, effectiveFactor: 1.15, createdAt: 1000 },
      { id: 'l2', date: '2026-12-10', type: 'listening' as const, durationMinutes: 60, createdAt: 2000 }, // 老日志默认 1.0
      { id: 'l3', date: '2026-12-18', type: 'reading' as const, durationMinutes: 60, effectiveFactor: 0.4, createdAt: 3000 },
    ];

    const allStats = getEffectiveHoursFromLogs(logs, 0);
    expect(allStats.rawHours).toBe(3);
    expect(allStats.effectiveHours).toBeCloseTo(2.55, 2);

    const totalMins = getTotalMinutes(logs);
    expect(totalMins.effectiveTotal).toBeCloseTo(153, 1);

    // 设新锚点在 timestamp = 2500，仅累计 l3（0.4h）
    const anchored = getEffectiveHoursFromLogs(logs, 2500);
    expect(anchored.countedLogs).toBe(1);
    expect(anchored.effectiveHours).toBeCloseTo(0.4, 2);

    // 多端合并：一端补填了体感与 effectiveFactor，另一端未填，合并后保留带体感的记录
    const a = createDefaultState();
    const b = createDefaultState();
    a.logs = [{ id: 'same-log', date: '2026-12-18', type: 'reading', durationMinutes: 20, createdAt: 5000 }];
    b.logs = [
      {
        id: 'same-log',
        date: '2026-12-18',
        type: 'reading',
        durationMinutes: 20,
        feeling: 'flow',
        effectiveFactor: 1.15,
        createdAt: 5000,
      },
    ];
    const merged = mergeLexiScopeStates(a, b);
    expect(merged.logs[0].effectiveFactor).toBe(1.15);
    expect(merged.logs[0].feeling).toBe('flow');
  });

  it('v5.0 双通道批量书单导入（纯文本 / CSV / JSON）与自动去重', () => {
    const state = createDefaultState();

    // 1. 纯文本粘贴（包含与内置书目重复的 "Sharks!"）
    const txtRes = parsePlainTextBookList(
      [
        '- Sharks!',
        'Magic Tree House #1: Dinosaurs Before Dark | Magic Tree House | 510 | 4800 | story | 启蒙冒险',
        'Dog Man | Dog Man | 420 | 2600 | comic',
      ].join('\n'),
      SEED_BOOKS
    );
    expect(txtRes.duplicateTitles).toEqual(['Sharks!']);
    expect(txtRes.candidates.length).toBe(2);
    expect(txtRes.candidates[0].topics).toEqual(['story']);
    expect(txtRes.candidates[1].topics).toEqual(['comic']);

    // 2. CSV 含双引号逗号
    const csvRes = parseCsvBookList(
      'title,series,lexile,words,topic,highlight\n"The Martian, Classroom Edition",Andy Weir,890,95000,science,"硬核火星求生, 幽默上头"',
      state.books
    );
    expect(csvRes.candidates.length).toBe(1);
    expect(csvRes.candidates[0].title).toBe('The Martian, Classroom Edition');
    expect(csvRes.candidates[0].stage).toBe(3);

    // 3. JSON 数组导入并实例化
    const jsonRes = parseJsonBookList(
      JSON.stringify([{ title: 'If Tomorrow Comes', series: 'Sidney Sheldon', lexile: 760, words: 115000, topic: '小说' }]),
      state.books
    );
    expect(jsonRes.candidates.length).toBe(1);
    expect(jsonRes.candidates[0].topics).toEqual(['story']);
    const materialized = materializeImportedBooks(jsonRes.candidates);
    expect(materialized[0].isCustom).toBe(true);
    expect(materialized[0].status).toBe('want');
  });

  it('v5.0 无罪弃书（dropped）独立折叠分组、保留已读词数并跳过降级推荐', () => {
    const state = createDefaultState();
    const book = { ...SEED_BOOKS.find((b) => b.id === 'ng-l2-sharks')! };
    state.books.push(book);
    book.status = 'dropped';
    book.progressPercent = 40; // 1100 * 0.4 = 440 词仍计入已读复利

    const grouped = getGroupedLibraryBooks(state.books, 520);
    expect(grouped.dropped.map((b) => b.id)).toEqual(['ng-l2-sharks']);
    expect(getTotalWords(state.books, 0)).toBe(440);

    // 老数据无 ieltsConfig 自动补齐默认值
    const migrated = mergeSeedData({ schemaVersion: 3, profile: { ...state.profile, ieltsConfig: undefined } });
    expect(migrated.profile.ieltsConfig?.enabled).toBe(true);
    expect(migrated.profile.ieltsConfig?.baselineIelts).toBe(5.0);
  });

  it('v5.1+ 自适应三段光谱：全分段（含低分段 3.0）清晰区分通畅阅读区与黄金 i+1 区，且支持五级可读性判定', () => {
    // 1. MetaMetrics 官方双向往返核验
    expect(ieltsToOfficialLexile(5.0)).toBe(1090);
    expect(ieltsToOfficialLexile(6.5)).toBe(1320);
    expect(ieltsToOfficialLexile(8.0)).toBe(1460);
    expect(officialLexileToIelts(1090)).toBe(5.0);
    expect(officialLexileToIelts(1320)).toBe(6.5);
    expect(officialLexileToIelts(1460)).toBe(8.0);

    // 2. 低分段雅思 3.0 (540L) 自适应不崩坏：通畅 220–350L，i+1 350–450L
    const lowBands = computeReadingBands(540, 0);
    expect(lowBands.baseAdaptiveOffset).toBe(190);
    expect(lowBands.fluentRange).toEqual({ min: 220, max: 350 });
    expect(lowBands.iPlusOneRange).toEqual({ min: 350, max: 450 });

    // 3. 雅思 5.0 (1090L) 默认自适应分带 + 五级可读性判定
    const state = createDefaultState();
    const initial = getLanguageAbilitySnapshot(state);
    expect(initial.abilityLexile).toBe(1090);
    expect(initial.cefr).toBe('B1');
    expect(initial.fluentRange).toEqual({ min: 520, max: 670 });
    expect(initial.iPlusOneRange).toEqual({ min: 670, max: 770 });

    expect(assessBookReadability(490, initial).level).toBe('easy');
    expect(assessBookReadability(600, initial).level).toBe('fluent');
    expect(assessBookReadability(720, initial).level).toBe('i_plus_1');
    expect(assessBookReadability(950, initial).level).toBe('stretch');
    expect(assessBookReadability(1150, initial).level).toBe('too_hard');

    // 4. 有效听读小时推进雅思分 (5.0 -> 5.5) -> 通畅与 i+1 区间自动同步上移
    state.logs = [
      { id: 'big-1', date: '2026-12-18', type: 'reading', durationMinutes: 180 * 60, effectiveFactor: 1.0, createdAt: 5000 },
    ];
    const progressed = getLanguageAbilitySnapshot(state);
    expect(progressed.currentIeltsExact).toBe(5.5);
    expect(progressed.cefr).toBe('B2');
    expect(progressed.abilityLexile).toBe(1150);
    expect(progressed.fluentRange).toEqual({ min: 560, max: 710 });
    expect(progressed.iPlusOneRange).toEqual({ min: 710, max: 810 });

    // 5. 调整个人体感修正 fvrBias (+60L)：只改变通畅与 i+1 区间，绝不改变雅思分与官方能力蓝思
    state.profile.fvrBias = 60;
    const tuned = getLanguageAbilitySnapshot(state);
    expect(tuned.currentIeltsExact).toBe(5.5);
    expect(tuned.abilityLexile).toBe(1150);
    expect(tuned.fluentRange).toEqual({ min: 620, max: 770 });
    expect(tuned.iPlusOneRange).toEqual({ min: 770, max: 870 });
  });

  it('v5.2 重读闭环与老数据兼容：二刷保留已读完本数与历史词量，二刷读完叠加第二遍词量', () => {
    const state = createDefaultState();
    const sharks = { ...SEED_BOOKS.find((b) => b.id === 'ng-l2-sharks')! }; // 1100 词
    state.books.push(sharks);

    // 1. 老数据 status==='done' 且无 completedCount，自动视为已读 1 遍
    sharks.status = 'done';
    sharks.progressPercent = 100;
    delete sharks.completedCount;
    expect(getBookCompletedCount(sharks)).toBe(1);
    expect(getEffectiveBookWords(sharks)).toBe(1100);
    expect(getCompletedBooksCount(state.books)).toBe(1);

    // 2. 开启二刷（status -> reading, completedCount = 1, progress = 40%）：本数不倒扣，词量 = 1100 + 440
    sharks.status = 'reading';
    sharks.completedCount = 1;
    sharks.progressPercent = 40;
    expect(getCompletedBooksCount(state.books)).toBe(1);
    expect(getEffectiveBookWords(sharks)).toBe(1540);
    const seriesDuringReread = getSeriesStats(state.books).find((s) => s.series === sharks.series)!;
    expect(seriesDuringReread.doneBooks).toBe(1);
    expect(seriesDuringReread.readingBooks).toBe(1);

    // 3. 二刷读完（status -> done, completedCount = 2）：词量 = 2200，独立完结书本数仍为 1
    sharks.status = 'done';
    sharks.completedCount = 2;
    sharks.progressPercent = 100;
    expect(getEffectiveBookWords(sharks)).toBe(2200);
    expect(getCompletedBooksCount(state.books)).toBe(1);

    // 4. 种子合并无损保留 completedCount 与 previousProgressBeforeDone
    sharks.previousProgressBeforeDone = 75;
    const merged = mergeSeedData(state);
    const mergedSharks = merged.books.find((b) => b.id === 'ng-l2-sharks')!;
    expect(mergedSharks.completedCount).toBe(2);
    expect(mergedSharks.previousProgressBeforeDone).toBe(75);
  });

  it('v3.1 空蓝思（lexile: null）与带前缀导入全面兼容，不产生 NaN 或 Infinity', () => {
    const state = createDefaultState();
    const ability = getLanguageAbilitySnapshot(state);

    // 1. 未评级书目可读性判定
    const unrated = assessBookReadability(null, ability);
    expect(unrated.level).toBe('unrated');
    expect(unrated.badge).toBe('未评级');

    // 2. 含未评级书目的系列统计安全计算（使用全量种子验证推荐书统计）
    const dkL1Series = getSeriesStats(SEED_BOOKS).find((s) => s.series === 'DK Readers Level 1')!;
    expect(dkL1Series.stage).toBe(0);
    expect(dkL1Series.lexileMin).toBe(380);
    expect(dkL1Series.lexileMax).toBe(510);

    const onlyUnratedSeries = getSeriesStats([SEED_BOOKS.find((b) => b.id === 'adult-what-if')!])[0];
    expect(onlyUnratedSeries.lexileMin).toBeNull();
    expect(onlyUnratedSeries.lexileMax).toBeNull();

    // 3. Stage 0 热身书自动配对 Stage 1 科普有声源
    const meerkats = state.books.find((b) => b.id === 'ng-l1-meerkats')!;
    const paired = getPairedAudioRecommendation(meerkats, state.audioResources, 520);
    expect(paired?.isExactSeriesMatch).toBe(true);
    expect(paired?.resource.stage).toBe(1);

    // 4. 批量导入支持 IG / HL / NC 前缀与「未评级」
    const parsed = parsePlainTextBookList(
      [
        'DKfindout! Coding | DK findout! | IG860L | 5000 | engineering',
        'Randall Munroe: How To | 硬核科普 | 未评级 | 40000 | science',
      ].join('\n'),
      state.books
    );
    expect(parsed.candidates.length).toBe(2);
    expect(parsed.candidates[0].lexile).toBe(860);
    expect(parsed.candidates[0].lexilePrefix).toBe('IG');
    expect(parsed.candidates[0].lexileLabel).toBe('IG860L');
    expect(parsed.candidates[1].lexile).toBeNull();
    expect(parsed.candidates[1].lexileLabel).toBe('未评级');
  });

  it('readabilityEstimator：精确统计英文词数、简单与复杂文本蓝思单调递增、短文本优雅降级并清洗文件名', () => {
    const simpleText = [
      'A dog ran to the big park. The sun was hot.',
      'The cat sat on a red mat. A boy had a blue ball.',
      'Birds fly in the clear sky. Fish swim in the cool pond.',
      'We like to read fun books each day. It is easy to see the moon at night.',
      'The frog can hop fast. It lives near the green tree by the small lake.',
    ].join(' ');

    const complexText = [
      'Astrophysicists investigating gravitational perturbations across interstellar nebulae routinely deploy interferometric instrumentation to resolve subtle electromagnetic signatures.',
      'Consequently, reconstructing the thermodynamic evolution of protoplanetary accretion disks requires synthesizing computational hydrodynamics with spectroscopic observations obtained from orbital observatories.',
      'Furthermore, interdisciplinary collaborations among planetary geologists and atmospheric chemists illuminate how magnetospheric shielding preserves volatile organic molecules against relentless solar radiation.',
    ].join(' ');

    expect(countEnglishWords("Hello, world! 2025 don't test-case.")).toBe(4);
    const simpleEst = estimateLexileFromText(simpleText);
    const complexEst = estimateLexileFromText(complexText);
    expect(simpleEst.isTextSufficient).toBe(true);
    expect(complexEst.isTextSufficient).toBe(true);
    expect(simpleEst.lexile).not.toBeNull();
    expect(complexEst.lexile).not.toBeNull();
    expect(complexEst.lexile!).toBeGreaterThan(simpleEst.lexile! + 350);
    expect(simpleEst.lexileLabel).toMatch(/^~\d+L$/);

    const tinyEst = estimateLexileFromText('Too short to estimate Lexile properly.');
    expect(tinyEst.isTextSufficient).toBe(false);
    expect(tinyEst.lexile).toBeNull();
    expect(tinyEst.lexileLabel).toBe('未评级');

    expect(cleanTitleFromFilename('National_Geographic_Kids_Sharks_(z-lib.org).epub')).toBe(
      'National Geographic Kids Sharks'
    );
    expect(cleanTitleFromFilename('DKfindout!_Volcanoes_[PDF].pdf')).toBe('DKfindout! Volcanoes');
  });

  it('ebookFileParser：现场构建最小合法 EPUB 并准确解析书名、精确词数与估算蓝思', async () => {
    const zip = new JSZip();
    zip.file(
      'META-INF/container.xml',
      `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`
    );
    zip.file(
      'OEBPS/content.opf',
      `<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Deep Sea Volcano Wonders</dc:title><dc:creator>Ada Ocean</dc:creator></metadata><manifest><item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="ch1"/></spine></package>`
    );
    const chapterBody =
      'Deep under the dark ocean, hot magma pushes through cracks in the sea floor. Scientists use strong submarines to explore these amazing underwater vents. Strange crabs and glowing worms live near the warm water without any sunlight at all. '.repeat(
        4
      );
    zip.file(
      'OEBPS/chapter1.xhtml',
      `<?xml version="1.0" encoding="utf-8"?><html><body><h1>Chapter One</h1><p>${chapterBody}</p></body></html>`
    );
    const buf = await zip.generateAsync({ type: 'arraybuffer' });

    const parsed = await parseEpubArrayBuffer(buf, 'deep_sea_sample.epub', {
      folderName: 'Ocean Collection',
      markAcquired: true,
    });
    expect(parsed.error).toBeUndefined();
    expect(parsed.candidate).toBeDefined();
    expect(parsed.candidate!.title).toBe('Deep Sea Volcano Wonders');
    expect(parsed.candidate!.series).toBe('Ocean Collection');
    expect(parsed.candidate!.estimatedWords).toBeGreaterThan(140);
    expect(parsed.candidate!.lexile).not.toBeNull();
    expect(parsed.candidate!.lexileSource).toBe('estimated');
    expect(parsed.candidate!.lexileLabel).toMatch(/^~\d+L$/);
    expect(parsed.candidate!.isAcquired).toBe(true);
    expect(parsed.candidate!.topics).toContain('ocean');
  });

  it('Markdown 书单粘贴解析：完整兼容勾选框、反引号书名、前缀蓝思、括号旧值与无公开蓝思值说明', () => {
    const md = [
      '# 英文科普原版书单测试',
      '> 这是一段引用说明，应自动忽略。',
      '## 一、 National Geographic Kids Readers · Level 1',
      '### 1. 动物世界',
      '- [ ] `National Geographic Kids Readers: Sample Meerkats` — **320L**｜GRL: I｜猫鼬（Penguin Random House）',
      '- [ ] `National Geographic Kids Readers: Sample Butterfly` — **400L** *(Scholastic 版标 470L)*｜GRL: I / K｜毛毛虫变蝴蝶',
      '- [x] `DKfindout! Sample Weather` — **IG870L**｜GRL: N｜气象高清图鉴',
      '- [ ] `DK Readers L1: Sample Train Travel` — 无公开官方蓝思值（L1）｜火车结构与轨道交通',
      '---',
      '## 三、 附：蓝思值差异说明与升级信号',
      '- **版本与算法差异**：这条说明不应被误解析为书目。',
    ].join('\n');

    const res = parsePlainTextBookList(md, []);
    expect(res.candidates.length).toBe(4);

    const [meerkats, butterfly, weather, train] = res.candidates;
    expect(meerkats.title).toBe('National Geographic Kids Readers: Sample Meerkats');
    expect(meerkats.lexile).toBe(320);
    expect(meerkats.stage).toBe(0);
    expect(meerkats.series).toBe('NG Kids Level 1');
    expect(meerkats.lexileSource).toBe('official');
    expect(meerkats.highlightZh).toContain('猫鼬');

    expect(butterfly.lexile).toBe(400);
    expect(butterfly.lexileLabel).toBe('400L');

    expect(weather.lexile).toBe(870);
    expect(weather.lexilePrefix).toBe('IG');
    expect(weather.lexileLabel).toBe('IG870L');

    expect(train.lexile).toBeNull();
    expect(train.lexileLabel).toBe('L1 未评级');
    expect(train.stage).toBe(0);
    expect(train.series).toBe('DK Readers Level 1');
    expect(train.highlightZh).toBe('火车结构与轨道交通');

    const materialized = materializeImportedBooks(res.candidates);
    expect(materialized[0].lexileSource).toBe('official');
    expect(materialized[2].lexilePrefix).toBe('IG');
  });

  it('openLibrary 响应解析：支持 HL/IG 蓝思前缀提取、无蓝思兜底与按页数估词数', () => {
    const parsed = parseOpenLibraryDocs([
      {
        key: '/works/OL1W',
        title: 'The Martian',
        author_name: ['Andy Weir'],
        first_publish_year: 2011,
        isbn: ['9780804139021'],
        number_of_pages_median: 384,
        lexile: ['HL680L'],
        subject: ['Mars', 'Science fiction'],
      },
      {
        key: '/works/OL2W',
        title: 'DKfindout! Sharks',
        author_name: ['Sarah Fowler'],
        number_of_pages_median: 64,
        lexile: ['IG870L'],
      },
      {
        key: '/works/OL3W',
        title: 'Little Mystery Handbook',
        author_name: ['Jane Doe'],
        number_of_pages_median: 32,
      },
    ]);

    expect(parsed.length).toBe(3);
    expect(parsed[0].lexile).toBe(680);
    expect(parsed[0].lexilePrefix).toBe('HL');
    expect(parsed[0].lexileLabel).toBe('HL680L');
    expect(parsed[0].estimatedWords).toBe(384 * 220);
    expect(parsed[0].topics).toContain('space');

    expect(parsed[1].lexile).toBe(870);
    expect(parsed[1].lexilePrefix).toBe('IG');
    expect(parsed[1].topics).toContain('ocean');

    expect(parsed[2].lexile).toBeNull();
    expect(parsed[2].estimatedWords).toBe(32 * 45);
  });

  it('getBooksGroupedBySeries：144 本书按系列整洁归组、Stage 0 排前、组内已入库优先且蓝思升序、统计全量系列进度', () => {
    const fullBooks = SEED_BOOKS.map((b) => ({ ...b, topics: [...b.topics] }));
    const meerkats = fullBooks.find((b) => b.id === 'ng-l1-meerkats')!;
    const frogs = fullBooks.find((b) => b.id === 'ng-l1-frogs')!;
    const lions = fullBooks.find((b) => b.id === 'ng-l1-lions')!;

    meerkats.status = 'done';
    meerkats.completedCount = 1;
    frogs.status = 'reading';
    frogs.isPinned = true;
    lions.isAcquired = true;

    const grouped = getBooksGroupedBySeries(fullBooks, fullBooks);
    expect(grouped.reading.map((b) => b.id)).toEqual(['ng-l1-frogs']);
    expect(grouped.done.map((b) => b.id)).toEqual(['ng-l1-meerkats']);

    // Stage 0 的系列（原 NG L1 / DK L1 + 新增 Pre-Reader）全部排在最前
    const stage0SeriesCount = grouped.seriesGroups.filter((g) => g.stage === 0).length;
    expect(stage0SeriesCount).toBe(3);
    expect(grouped.seriesGroups.slice(0, 3).every((g) => g.stage === 0)).toBe(true);

    const ngL1 = grouped.seriesGroups.find((g) => g.series === 'NG Kids Level 1')!;
    expect(ngL1.totalInSeries).toBe(34);
    expect(ngL1.doneInSeries).toBe(1);
    expect(ngL1.readingInSeries).toBe(1);
    expect(ngL1.books.length).toBe(32); // 34 - 1 done - 1 reading
    // 已入库的 lions 排在第一
    expect(ngL1.books[0].id).toBe('ng-l1-lions');
    expect(ngL1.acquiredInGroup).toBe(1);
    // 其余未入库书按蓝思由低到高
    expect((ngL1.books[1].lexile ?? 0) <= (ngL1.books[2].lexile ?? 0)).toBe(true);

    // DK Readers Level 1 共 7 本，null 蓝思排在数值之后
    const dkL1 = grouped.seriesGroups.find((g) => g.series === 'DK Readers Level 1')!;
    expect(dkL1.books.length).toBe(7);
    expect(dkL1.books[0].lexile).toBe(380);
    expect(dkL1.books[dkL1.books.length - 1].lexile).toBeNull();
  });

  it('AI 提示词契约：精炼包含 6 大字段、动态 9 大标签、动态注入已有系列与 7 列模板', () => {
    const knownSeries = extractKnownSeriesList([
      ...SEED_BOOKS,
      { series: '个人自由书单', stage: 0 },
      { series: '自定义导入书单', stage: 1 },
      { series: 'Magic Tree House', stage: 1 },
    ]);
    expect(knownSeries).toContain('NG Kids Level 1');
    expect(knownSeries).toContain('DK findout!');
    expect(knownSeries).toContain('Magic Tree House');
    expect(knownSeries).not.toContain('个人自由书单');
    expect(knownSeries).not.toContain('自定义导入书单');

    const prompt = buildAiBookLookupPrompt({ existingSeries: knownSeries });
    expect(prompt.length).toBeLessThan(900);
    expect(prompt).toContain('书名');
    expect(prompt).toContain('作者');
    expect(prompt).toContain('词数');
    expect(prompt).toContain('主标签');
    expect(prompt).toContain('副标签');
    expect(prompt).toContain('蓝思值');
    expect(prompt).toContain('系列');
    expect(prompt).toContain('NG Kids Level 1');
    expect(prompt).toContain('Magic Tree House');
    expect(prompt).not.toContain('个人自由书单');
    expect(prompt).toContain('Lexile Hub');
    expect(prompt).toContain('Scholastic Book Wizard');
    expect(prompt).toContain('Open Library');
    expect(prompt).toContain('.xlsx');
    for (const topic of TOPICS) {
      expect(prompt).toContain(topic.label);
    }

    const withTitle = buildAiBookLookupPrompt({
      singleBookTitle: 'The Martian',
      existingSeries: knownSeries,
    });
    expect(withTitle).toContain('本次查询书名：The Martian');
    expect(AI_EXCEL_HEADERS).toEqual(['书名', '作者', '词数', '主标签', '副标签', '蓝思值', '系列']);
  });

  it('xlsxCodec：标准 .xlsx 生成与解析往返（含中文、稀疏空列、XML 特殊字符）与旧 .xls 魔数拦截', async () => {
    expect(colLettersToIndex('A')).toBe(0);
    expect(colLettersToIndex('F')).toBe(5);
    expect(colLettersToIndex('AA')).toBe(26);
    expect(indexToColLetters(0)).toBe('A');
    expect(indexToColLetters(5)).toBe('F');
    expect(indexToColLetters(26)).toBe('AA');

    // 1. 模板往返
    const tplBuf = await buildSimpleXlsxBuffer('书单', AI_EXCEL_TEMPLATE_ROWS);
    const tplParsed = await parseXlsxToRows(tplBuf);
    expect(tplParsed.sheetName).toBe('书单');
    expect(tplParsed.rows[0]).toEqual([...AI_EXCEL_HEADERS]);
    expect(tplParsed.rows[1][0]).toBe('The Martian');
    expect(tplParsed.rows[1][5]).toBe('HL680L');

    // 2. 含 sharedStrings、富文本、稀疏空列（跳过 C/D 列直接写 E/F）和 XML 实体
    const zip = new JSZip();
    zip.file(
      'xl/workbook.xml',
      `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="AI书单" sheetId="1" r:id="rId1"/></sheets></workbook>`
    );
    zip.file(
      'xl/_rels/workbook.xml.rels',
      `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`
    );
    zip.file(
      'xl/sharedStrings.xml',
      `<?xml version="1.0"?><sst><si><t>书名</t></si><si><t>作者</t></si><si><t>词数</t></si><si><t>主标签</t></si><si><t>副标签</t></si><si><t>蓝思值</t></si><si><r><t>Rocks &amp; </t></r><r><t>&lt;Volcanoes&gt;</t></r></si><si><t>Jane Smith</t></si><si><t>自然科学</t></si><si><t>IG850L</t></si></sst>`
    );
    zip.file(
      'xl/worksheets/sheet1.xml',
      `<?xml version="1.0"?><worksheet><sheetData>
        <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c><c r="E1" t="s"><v>4</v></c><c r="F1" t="s"><v>5</v></c></row>
        <row r="2"><c r="A2" t="s"><v>6</v></c><c r="B2" t="s"><v>7</v></c><c r="C2"/><c r="D2" t="s"><v>8</v></c><c r="F2" t="s"><v>9</v></c></row>
      </sheetData></worksheet>`
    );
    const sparseBuf = await zip.generateAsync({ type: 'arraybuffer' });
    const sparseParsed = await parseXlsxToRows(sparseBuf);
    expect(sparseParsed.sheetName).toBe('AI书单');
    expect(sparseParsed.rows[1][0]).toBe('Rocks & <Volcanoes>');
    expect(sparseParsed.rows[1][1]).toBe('Jane Smith');
    expect(sparseParsed.rows[1][2]).toBe('');
    expect(sparseParsed.rows[1][3]).toBe('自然科学');
    expect(sparseParsed.rows[1][4]).toBe('');
    expect(sparseParsed.rows[1][5]).toBe('IG850L');

    // 3. 旧版二进制 .xls 魔数拦截
    const legacyXlsBytes = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    await expect(parseXlsxToRows(legacyXlsBytes.buffer)).rejects.toThrow(/\.xls/);
  });

  it('Excel / Markdown 表格 / TSV 批量接收：作者、词数单位、主副标签截断、蓝思前缀与留空未评级、ai_verified 同步兼容', async () => {
    const state = createDefaultState();

    // 1. Excel 导入含重复书、超 3 个标签、单位词数、留空蓝思与前缀蓝思
    const rows = [
      ['书名', '作者', '词数', '主标签', '副标签', '蓝思值'],
      ['Sharks!', 'Anne Schreiber', '1,100', '海洋生物', '自然科学', '520L'], // 与内置重复
      ['Deep Orbit Odyssey', 'Sam Vega', '4.8k', '太空宇宙', '故事小说, 自然科学, 机械工程', 'HL680L'], // 4 个标签 -> 截断至 3 个
      ['Ancient Bridges Atlas', 'Mina Chen', '1.2万', '古文明考古', '机械工程', ''], // 留空 -> 未评级
      ['Volcano Sketchbook', 'Leo Park', '约 3,200 词', '自然灾害', '', '未评级'],
    ];
    const buf = await buildSimpleXlsxBuffer('书单', rows);
    const xlsxRes = await parseXlsxBookList(buf, SEED_BOOKS);

    expect(xlsxRes.duplicateTitles).toEqual(['Sharks!']);
    expect(xlsxRes.candidates.length).toBe(3);
    expect(xlsxRes.warnings.some((w) => w.includes('超过 3 个'))).toBe(true);

    const [orbit, bridges, volcano] = xlsxRes.candidates;
    expect(orbit.author).toBe('Sam Vega');
    expect(orbit.estimatedWords).toBe(4800);
    expect(orbit.topics).toEqual(['space', 'story', 'science']);
    expect(orbit.topics.length).toBe(MAX_BOOK_TOPICS);
    expect(orbit.lexile).toBe(680);
    expect(orbit.lexilePrefix).toBe('HL');
    expect(orbit.lexileSource).toBe('ai_verified');

    expect(bridges.author).toBe('Mina Chen');
    expect(bridges.estimatedWords).toBe(12000);
    expect(bridges.topics).toEqual(['ancient', 'engineering']);
    expect(bridges.lexile).toBeNull();
    expect(bridges.lexileLabel).toBe('未评级');

    expect(volcano.estimatedWords).toBe(3200);
    expect(volcano.lexile).toBeNull();

    // 2. 实例化 + mergeSeedData 无损保留 author 与 ai_verified
    const materialized = materializeImportedBooks(xlsxRes.candidates);
    const merged = mergeSeedData({ ...state, books: [...materialized, ...state.books] });
    const savedOrbit = merged.books.find((b) => b.title === 'Deep Orbit Odyssey')!;
    expect(savedOrbit.author).toBe('Sam Vega');
    expect(savedOrbit.lexileSource).toBe('ai_verified');

    // 3. Markdown 表格粘贴
    const mdTable = [
      '| 书名 | 作者 | 词数 | 主标签 | 副标签 | 蓝思值 |',
      '| --- | --- | --- | --- | --- | --- |',
      '| `Skyscrapers Guide` | Elena Roy | 6,400 | 机械工程 | 自然科学 | IG860L |',
    ].join('\n');
    const mdTableRes = parsePlainTextBookList(mdTable, state.books);
    expect(mdTableRes.candidates.length).toBe(1);
    expect(mdTableRes.candidates[0].author).toBe('Elena Roy');
    expect(mdTableRes.candidates[0].topics).toEqual(['engineering', 'science']);
    expect(mdTableRes.candidates[0].lexilePrefix).toBe('IG');
    expect(mdTableRes.candidates[0].lexileSource).toBe('ai_verified');

    // 4. Excel 直接复制粘贴 TSV
    const tsv = [
      '书名\t作者\t词数\t主标签\t副标签\t蓝思值',
      'Coral Reef Tales\tNora Lin\t5200\t海洋生物\t故事小说\t590L',
    ].join('\n');
    const tsvRes = parsePlainTextBookList(tsv, state.books);
    expect(tsvRes.candidates.length).toBe(1);
    expect(tsvRes.candidates[0].author).toBe('Nora Lin');
    expect(tsvRes.candidates[0].estimatedWords).toBe(5200);
    expect(tsvRes.candidates[0].lexile).toBe(590);
  });

  it('parseSingleAiBookText：准确解析外部 AI 返回的单本 6 行文本与超额标签截断', () => {
    const aiReply = [
      '- **书名**：The Martian',
      '- **作者**：Andy Weir',
      '- **词数**：95,000',
      '- **主标签**：太空宇宙',
      '- **副标签**：故事小说, 自然科学, 机械工程',
      '- **蓝思值**：HL680L',
    ].join('\n');

    const draft = parseSingleAiBookText(aiReply);
    expect(draft).not.toBeNull();
    expect(draft!.title).toBe('The Martian');
    expect(draft!.author).toBe('Andy Weir');
    expect(draft!.estimatedWords).toBe(95000);
    expect(draft!.topics).toEqual(['space', 'story', 'science']);
    expect(draft!.truncatedTopicsCount).toBe(1);
    expect(draft!.lexile).toBe(680);
    expect(draft!.lexilePrefix).toBe('HL');
    expect(draft!.lexileSource).toBe('ai_verified');
  });

  it('系列智能对齐、冲突检出与覆盖更新：别名吸附、保留新丛书、保护原阅读进度且刷新不被重置', async () => {
    const state = createDefaultState();
    const fullBooks = SEED_BOOKS.map((b) => ({ ...b, topics: [...b.topics] }));

    // 1. 系列对齐规则
    expect(resolveTargetSeries('NG Kids L1', 'Test Book', 400, 0, fullBooks, '个人自由书单')).toBe('NG Kids Level 1');
    expect(resolveTargetSeries('DK Readers Level 2-3', 'Test Book', 600, 1, fullBooks, '个人自由书单')).toBe('DK Readers Level 2–3');
    expect(resolveTargetSeries('Magic School Bus', 'Test Book', 560, 1, fullBooks, '个人自由书单')).toBe('Magic School Bus Chapter Books');
    expect(resolveTargetSeries('DK find out', 'Test Book', 870, 3, fullBooks, '个人自由书单')).toBe('DK findout!');
    expect(resolveTargetSeries('Magic Tree House', 'Dinosaurs Before Dark', 510, 1, fullBooks, '个人自由书单')).toBe('Magic Tree House');
    // 旧版无系列列但书名包含 NG Kids 与 L1 -> 自动吸附到已有系列
    expect(resolveTargetSeries('', 'National Geographic Kids Readers L1: Ants', 390, 0, fullBooks, '个人自由书单')).toBe('NG Kids Level 1');

    // 2. 7 列 Excel 导入：含与内置书重叠 + 新书别名吸附 + 新丛书保留
    const rows = [
      ['书名', '作者', '词数', '主标签', '副标签', '蓝思值', '系列'],
      ['Sharks!', 'Anne Schreiber', '1,350', '海洋生物', '自然科学', '540L', 'NG Kids L2'],
      ['National Geographic Kids Readers: Sample Bats', 'Elizabeth Carney', '680', '自然科学', '', '360L', 'NG Kids L1'],
      ['Magic Tree House #1: Dinosaurs Before Dark', 'Mary Pope Osborne', '4800', '故事小说', '古文明考古', '510L', 'Magic Tree House'],
    ];
    const buf = await buildSimpleXlsxBuffer('书单', rows);
    const res = await parseXlsxBookList(buf, fullBooks, { defaultSeries: '个人自由书单' });

    expect(res.candidates.length).toBe(2);
    expect(res.candidates[0].series).toBe('NG Kids Level 1');
    expect(res.candidates[1].series).toBe('Magic Tree House');
    expect(res.duplicateTitles).toEqual(['Sharks!']);
    expect(res.conflicts.length).toBe(1);
    expect(res.conflicts[0].existingBook.id).toBe('ng-l2-sharks');
    expect(res.conflicts[0].incoming.estimatedWords).toBe(1350);
    expect(res.conflicts[0].incoming.author).toBe('Anne Schreiber');

    // 3. 覆盖已有内置书：100% 保留阅读进度、已读遍数与笔记，刷新 mergeSeedData 后不被种子数据冲回
    const sharks = fullBooks.find((b) => b.id === 'ng-l2-sharks')!;
    sharks.status = 'reading';
    sharks.progressPercent = 65;
    sharks.completedCount = 1;
    sharks.personalNote = '大白鲨的牙齿可以无限更换';

    const overwritten = applyBookOverwrite(sharks, res.conflicts[0].incoming, 99999);
    expect(overwritten.id).toBe('ng-l2-sharks');
    expect(overwritten.status).toBe('reading');
    expect(overwritten.progressPercent).toBe(65);
    expect(overwritten.completedCount).toBe(1);
    expect(overwritten.personalNote).toBe('大白鲨的牙齿可以无限更换');
    expect(overwritten.author).toBe('Anne Schreiber');
    expect(overwritten.estimatedWords).toBe(1350);
    expect(overwritten.lexile).toBe(540);
    expect(overwritten.userEditedMeta).toBe(true);

    const afterRefresh = mergeSeedData({
      ...state,
      books: [overwritten, ...state.books.filter((b) => b.id !== sharks.id)],
    });
    const persistedSharks = afterRefresh.books.find((b) => b.id === 'ng-l2-sharks')!;
    expect(persistedSharks.author).toBe('Anne Schreiber');
    expect(persistedSharks.estimatedWords).toBe(1350);
    expect(persistedSharks.lexile).toBe(540);
    expect(persistedSharks.progressPercent).toBe(65);
    expect(persistedSharks.personalNote).toBe('大白鲨的牙齿可以无限更换');
    expect(persistedSharks.userEditedMeta).toBe(true);

    // 4. 单本 7 行 AI 回复解析自动对齐已有系列
    const single7 = parseSingleAiBookText(
      [
        '书名：DK Readers L1: Penguins',
        '作者：DK',
        '词数：520',
        '主标签：海洋生物',
        '副标签：自然科学',
        '蓝思值：420L',
        '系列：DK Readers L1',
      ].join('\n'),
      'science',
      fullBooks
    );
    expect(single7?.series).toBe('DK Readers Level 1');
  });

  it('书单垃圾箱与找回闭环：软删除保留进度与笔记、种子合并与云端同步不复活、彻底删除墓碑生效', () => {
    const baseState = createDefaultState();
    const dkL1Books = SEED_BOOKS.filter((b) => b.series === 'DK Readers Level 1').map((b) => ({
      ...b,
      topics: [...b.topics],
    }));
    const state = { ...baseState, books: [...baseState.books, ...dkL1Books] };
    expect(dkL1Books.length).toBe(7);

    // 给其中一本书记录进度和笔记，再整组移入垃圾箱
    const targetBook = dkL1Books[0];
    targetBook.status = 'reading';
    targetBook.progressPercent = 45;
    targetBook.personalNote = '垃圾箱也要完整保留笔记';

    const customBook = {
      ...state.books[0],
      id: 'custom-trash-1',
      title: 'My Trashed Custom Book',
      series: '个人自由书单',
      isCustom: true,
      progressPercent: 30,
      trashedAt: 5000,
      updatedAt: 5000,
    };

    const trashedAt = 6000;
    const trashedDkL1 = dkL1Books.map((b, idx) => ({
      ...b,
      isPinned: false,
      trashedAt,
      updatedAt: trashedAt + idx,
    }));

    const afterTrash = {
      ...state,
      books: state.books.filter((b) => b.series !== 'DK Readers Level 1'),
      trashedBooks: [...trashedDkL1, customBook],
    };

    // 1. 刷新经 mergeSeedData 合并后：内置书与自定义书均安稳留在垃圾箱，不重回 books
    const reloaded = mergeSeedData(afterTrash);
    expect(reloaded.books.filter((b) => b.series === 'DK Readers Level 1').length).toBe(0);
    expect(reloaded.trashedBooks.length).toBe(8);
    const reloadedTarget = reloaded.trashedBooks.find((b) => b.id === targetBook.id)!;
    expect(reloadedTarget.progressPercent).toBe(45);
    expect(reloadedTarget.personalNote).toBe('垃圾箱也要完整保留笔记');
    expect(reloadedTarget.trashedAt).toBe(trashedAt);

    // 2. 多端双向合并：Mac 删除书单 vs 手机旧状态仍在 books -> 较新时间戳胜出（留在垃圾箱）
    const mobileStale = createDefaultState();
    const syncedAfterTrash = mergeLexiScopeStates(reloaded, mobileStale);
    expect(syncedAfterTrash.books.filter((b) => b.series === 'DK Readers Level 1').length).toBe(0);
    expect(syncedAfterTrash.trashedBooks.some((b) => b.id === targetBook.id)).toBe(true);

    // 3. 手机端后来恢复了 targetBook（updatedAt 更大）-> 合并后回到 books 且保留笔记
    const mobileRestored = {
      ...reloaded,
      books: [
        { ...reloadedTarget, trashedAt: undefined, updatedAt: 99999 },
        ...reloaded.books,
      ],
      trashedBooks: reloaded.trashedBooks.filter((b) => b.id !== targetBook.id),
    };
    const syncedAfterRestore = mergeLexiScopeStates(reloaded, mobileRestored);
    const backInBooks = syncedAfterRestore.books.find((b) => b.id === targetBook.id)!;
    expect(backInBooks).toBeDefined();
    expect(backInBooks.personalNote).toBe('垃圾箱也要完整保留笔记');
    expect(syncedAfterRestore.trashedBooks.some((b) => b.id === targetBook.id)).toBe(false);

    // 4. 彻底删除内置书加入 permanentlyDeletedBookIds -> 刷新与云同步均不再复活
    const permDeletedIds = dkL1Books.slice(1).map((b) => b.id);
    const afterPurge = {
      ...syncedAfterRestore,
      trashedBooks: syncedAfterRestore.trashedBooks.filter((b) => !permDeletedIds.includes(b.id)),
      permanentlyDeletedBookIds: permDeletedIds,
    };
    const reloadedAfterPurge = mergeSeedData(afterPurge);
    for (const id of permDeletedIds) {
      expect(reloadedAfterPurge.books.find((b) => b.id === id)).toBeUndefined();
      expect(reloadedAfterPurge.trashedBooks.find((b) => b.id === id)).toBeUndefined();
    }
    const syncedAfterPurge = mergeLexiScopeStates(reloadedAfterPurge, createDefaultState());
    for (const id of permDeletedIds) {
      expect(syncedAfterPurge.books.find((b) => b.id === id)).toBeUndefined();
    }
  });

  it('可拓展提示词与自定义标签：字段注册表联动 Excel 模板、模板变量替换、自定义标签全链路保留与统计', async () => {
    const state = createDefaultState();
    const ability = getLanguageAbilitySnapshot(state);
    const customBio = {
      key: 'topic_bio',
      label: '人物传记',
      enLabel: 'BIOGRAPHY',
      color: '#0369A1',
      softBg: 'rgba(3, 105, 161, 0.12)',
      aliases: ['biography', '传记'],
      createdAt: 1000,
    };

    // 1. 默认配置保持极简 7 列且不包含可选字段
    const defaultHeaders = getPromptExcelHeaders();
    expect(defaultHeaders).toEqual(['书名', '作者', '词数', '主标签', '副标签', '蓝思值', '系列']);
    const defaultPrompt = buildAiBookLookupPrompt({
      existingSeries: extractKnownSeriesList(state.books),
    });
    expect(defaultPrompt).not.toContain('中文简介');
    expect(defaultPrompt).not.toContain('推荐格式');

    // 2. 开启可选字段（中文简介 + 推荐格式）与能力上下文 + 自定义标签 + 补充要求
    const extConfig = {
      enabledOptionalFields: ['highlightZh' as const, 'recommendedFormat' as const],
      includeAbilityContext: true,
      extraInstruction: '优先非虚构版本',
    };
    const extHeaders = getPromptExcelHeaders(extConfig);
    expect(extHeaders).toEqual(['书名', '作者', '词数', '主标签', '副标签', '蓝思值', '系列', '中文简介', '推荐格式']);
    const extTemplateRows = buildAiExcelTemplateRows(extConfig);
    expect(extTemplateRows[0]).toEqual(extHeaders);
    expect(extTemplateRows[1].length).toBe(extHeaders.length);

    const extPrompt = buildAiBookLookupPrompt({
      existingSeries: extractKnownSeriesList(state.books),
      customTopics: [customBio],
      abilitySnapshot: ability,
      config: extConfig,
    });
    expect(extPrompt).toContain('人物传记');
    expect(extPrompt).toContain('10 选');
    expect(extPrompt).toContain('中文简介');
    expect(extPrompt).toContain('推荐格式');
    expect(extPrompt).toContain('当前阅读能力参考');
    expect(extPrompt).toContain('补充要求：优先非虚构版本');

    // 3. 自定义完整模板变量渲染
    const customTplPrompt = buildAiBookLookupPrompt({
      existingSeries: ['NG Kids Level 1'],
      customTopics: [customBio],
      abilitySnapshot: ability,
      config: {
        enabledOptionalFields: ['highlightZh'],
        includeAbilityContext: false,
        customTemplate: '标签({{标签数}})：{{标签}}\n系列：{{现有系列}}\n区间：{{当前蓝思区间}}\n表头：{{表头}}\n{{字段规则}}',
      },
    });
    expect(customTplPrompt).toContain('标签(10)：');
    expect(customTplPrompt).toContain('人物传记');
    expect(customTplPrompt).toContain('系列：NG Kids Level 1');
    expect(customTplPrompt).toContain(`区间：当前阅读能力参考：通畅区 ${ability.fluentRange.min}–${ability.fluentRange.max}L`);
    expect(customTplPrompt).toContain('表头：书名 | 作者 | 词数 | 主标签 | 副标签 | 蓝思值 | 系列 | 中文简介');

    // 4. .xlsx / Markdown 表格 / 单本 AI 回复识别自定义标签与扩展字段
    const buf = await buildSimpleXlsxBuffer('书单', [
      extHeaders,
      ['Ada Lovelace Story', 'Laura Wall', '3200', '人物传记', 'biography, 自然科学', '610L', 'Who Was', '计算机先驱少女成长故事', 'EPUB'],
    ]);
    const xlsxRes = await parseXlsxBookList(buf, state.books, { customTopics: [customBio] });
    expect(xlsxRes.candidates.length).toBe(1);
    const imported = xlsxRes.candidates[0];
    expect(imported.topics).toEqual(['topic_bio', 'science']); // biography 别名自动去重
    expect(imported.highlightZh).toBe('计算机先驱少女成长故事');
    expect(imported.recommendedFormat).toBe('EPUB');
    expect(imported.series).toBe('Who Was');

    const singleDraft = parseSingleAiBookText(
      [
        '书名：Alan Turing Biography',
        '作者：Chris Smith',
        '词数：12000',
        '主标签：传记',
        '副标签：机械工程',
        '蓝思值：790L',
        '系列：Who Was',
        '中文简介：破译恩尼格玛密码的天才',
        '推荐格式：EPUB',
        '所属阶段：2',
      ].join('\n'),
      'science',
      state.books,
      [customBio]
    );
    expect(singleDraft?.topics).toEqual(['topic_bio', 'engineering']);
    expect(singleDraft?.highlightZh).toBe('破译恩尼格玛密码的天才');
    expect(singleDraft?.recommendedFormat).toBe('EPUB');
    expect(singleDraft?.stage).toBe(2);

    // 5. 持久化 mergeSeedData 与云端 mergeLexiScopeStates 无损保留 customTopics 与 aiPromptConfig
    const materialized = materializeImportedBooks(xlsxRes.candidates);
    const richState = {
      ...state,
      profile: { ...state.profile, aiPromptConfig: extConfig, updatedAt: 5000 },
      customTopics: [customBio],
      books: [...materialized, ...state.books],
    };
    const reloaded = mergeSeedData(richState);
    expect(reloaded.customTopics.map((t) => t.key)).toEqual(['topic_bio']);
    expect(reloaded.profile.aiPromptConfig?.enabledOptionalFields).toEqual(['highlightZh', 'recommendedFormat']);
    const reloadedBook = reloaded.books.find((b) => b.title === 'Ada Lovelace Story')!;
    expect(reloadedBook.topics).toEqual(['topic_bio', 'science']);

    const synced = mergeLexiScopeStates(reloaded, createDefaultState());
    expect(synced.customTopics.map((t) => t.key)).toEqual(['topic_bio']);

    // 6. getTopicMeta 与 getTopicDistribution 安全统计自定义标签
    expect(getTopicMeta('topic_bio', synced.customTopics).label).toBe('人物传记');
    expect(getTopicMeta('unknown_legacy_topic', synced.customTopics).label).toBe('unknown_legacy_topic');
    const dist = getTopicDistribution(synced.books, synced.customTopics);
    expect(dist.find((d) => d.key === 'topic_bio')?.totalBooks).toBe(1);
  });

  it('mergeLexiScopeStates：本地改选已有日志体感时覆盖远端旧体感，但保留仅远端有的体感', () => {
    const base = createDefaultState();
    const remote = {
      ...base,
      logs: [
        {
          id: 'log-changed',
          date: '2026-12-20',
          type: 'reading' as const,
          durationMinutes: 20,
          feeling: 'just_right' as const,
          effectiveFactor: 1.0,
          createdAt: 1000,
        },
        {
          id: 'log-remote-feeling',
          date: '2026-12-20',
          type: 'listening' as const,
          durationMinutes: 15,
          feeling: 'flow' as const,
          effectiveFactor: 1.15,
          createdAt: 2000,
        },
      ],
      feelingHistory: [
        {
          id: 'feel-1',
          date: '2026-12-20',
          feeling: 'just_right' as const,
          mediaType: 'reading' as const,
          bookId: 'b1',
          bookTitle: 'Book 1',
          bookLexile: 700,
          logId: 'log-changed',
          createdAt: 1000,
        },
      ],
    };
    const local = {
      ...base,
      logs: [
        {
          id: 'log-changed',
          date: '2026-12-20',
          type: 'reading' as const,
          durationMinutes: 20,
          feeling: 'hard' as const,
          effectiveFactor: 0.4,
          createdAt: 1000,
        },
        {
          id: 'log-remote-feeling',
          date: '2026-12-20',
          type: 'listening' as const,
          durationMinutes: 15,
          createdAt: 2000,
        },
      ],
      feelingHistory: [
        {
          id: 'feel-1',
          date: '2026-12-20',
          feeling: 'hard' as const,
          mediaType: 'reading' as const,
          bookId: 'b1',
          bookTitle: 'Book 1',
          bookLexile: 700,
          logId: 'log-changed',
          createdAt: 5000,
        },
      ],
    };

    const merged = mergeLexiScopeStates(local, remote);
    const changed = merged.logs.find((l) => l.id === 'log-changed');
    const remoteOnly = merged.logs.find((l) => l.id === 'log-remote-feeling');
    const hist = merged.feelingHistory.find((f) => f.id === 'feel-1');

    expect(changed?.feeling).toBe('hard');
    expect(changed?.effectiveFactor).toBe(0.4);
    expect(remoteOnly?.feeling).toBe('flow');
    expect(remoteOnly?.effectiveFactor).toBe(1.15);
    expect(hist?.feeling).toBe('hard');
    expect(hist?.createdAt).toBe(5000);
  });
});
