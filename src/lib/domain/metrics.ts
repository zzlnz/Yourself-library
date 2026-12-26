import { getAllTopics, getTopicMeta } from '@/data/rulesAndMilestones';
import type {
  AudioResource,
  BookItem,
  CustomTopicDef,
  FeelingAdvice,
  InputLog,
  LanguageAbilitySnapshot,
  LexiScopeState,
  PairedAudioRecommendation,
  Stage,
  TopicKey,
} from '@/types/lexiscope';
import { getLastNDays, getLocalDateKey } from '@/lib/utils/dateUtils';
import {
  computeReadingBands,
  DEFAULT_FVR_BIAS,
  getEffectiveHoursFromLogs,
  ieltsToOfficialLexile,
  MAX_FVR_BIAS,
  MIN_FVR_BIAS,
  predictIeltsFromEffectiveHours,
} from './ieltsEngine';

/**
 * 全站唯一语言能力真相源（Single Source of Truth）：
 * 1. 基于锚点雅思分 + 锚点后逐条加权有效听读小时 -> 实时推进精确雅思分
 * 2. 严格按 MetaMetrics 官方表映射为「官方精读能力蓝思（Ability Lexile）」与 CEFR
 * 3. 按能力自适应计算基础偏移 + 个人体感修正 fvrBias -> 明确拆分出「通畅阅读区」与「黄金 i+1 区」
 */
export function getLanguageAbilitySnapshot(state: LexiScopeState): LanguageAbilitySnapshot {
  const baselineIelts = state.profile.ieltsConfig?.baselineIelts ?? 5.0;
  const mode = state.profile.ieltsConfig?.mode ?? 'overall';
  const anchorTimestamp = state.profile.ieltsConfig?.anchorTimestamp ?? 0;
  const fvrBias = Math.max(
    MIN_FVR_BIAS,
    Math.min(MAX_FVR_BIAS, Math.round(state.profile.fvrBias ?? DEFAULT_FVR_BIAS))
  );

  const hourStats = getEffectiveHoursFromLogs(state.logs, anchorTimestamp);
  const prediction = predictIeltsFromEffectiveHours({
    currentIelts: baselineIelts,
    effectiveHours: hourStats.effectiveHours,
    rawHours: hourStats.rawHours,
    mode,
  });

  const baselineAbilityLexile = ieltsToOfficialLexile(baselineIelts);
  const abilityLexile = ieltsToOfficialLexile(prediction.predictedIeltsExact);
  const bands = computeReadingBands(abilityLexile, fvrBias);

  return {
    currentIeltsExact: prediction.predictedIeltsExact,
    currentIeltsBand: prediction.predictedIeltsBand,
    cefr: prediction.cefr,
    abilityLexile,
    baselineAbilityLexile,
    baseAdaptiveOffset: bands.baseAdaptiveOffset,
    fvrBias: bands.fvrBias,
    fvrLexileOffset: bands.effectiveOffset,
    fluentRange: bands.fluentRange,
    iPlusOneRange: bands.iPlusOneRange,
    fvrTargetLexile: bands.fvrTargetLexile,
    fvrWindow: bands.fvrWindow,
  };
}

/**
 * 获取单本书累计完整读完遍数（向后兼容老数据：未记录 completedCount 且 status === 'done' 视作 1 遍）
 */
export function getBookCompletedCount(book: BookItem): number {
  if (typeof book.completedCount === 'number' && Number.isFinite(book.completedCount) && book.completedCount >= 0) {
    return book.status === 'done' ? Math.max(1, Math.round(book.completedCount)) : Math.round(book.completedCount);
  }
  return book.status === 'done' ? 1 : 0;
}

/**
 * 是否至少完整读完过 1 遍（二刷/重读期间仍保持已通关，不倒扣本数成果）
 */
export function isBookCompletedAtLeastOnce(book: BookItem): boolean {
  return getBookCompletedCount(book) > 0;
}

/**
 * 按进度与重读遍数实时折算单本书已读词数：
 * - done: 已完成遍数 × 全书词数（读 1 遍 = 1×，二刷读完 = 2×）
 * - reading / dropped: 历史已完成遍数 × 全书词数 + 当前遍进度折算（重读绝不倒扣历史成果，放下前读过的也算数）
 * - want: 若曾完整读完过则保留历史已完成词数，否则 0
 */
export function getEffectiveBookWords(book: BookItem): number {
  const completedRuns = getBookCompletedCount(book);
  if (book.status === 'done') {
    return Math.max(1, completedRuns) * book.estimatedWords;
  }
  const historicalWords = completedRuns * book.estimatedWords;
  if (book.status === 'reading' || book.status === 'dropped') {
    const currentRunWords = Math.round(
      (book.estimatedWords * Math.max(0, Math.min(100, book.progressPercent))) / 100
    );
    return historicalWords + currentRunWords;
  }
  return historicalWords;
}

export function getTotalWords(books: BookItem[], manualWords: number): number {
  const bookWords = books.reduce((sum, b) => sum + getEffectiveBookWords(b), 0);
  return bookWords + Math.max(0, manualWords);
}

export function getCompletedBooksCount(books: BookItem[]): number {
  return books.filter(isBookCompletedAtLeastOnce).length;
}

export function getActiveReadingBooks(books: BookItem[]): BookItem[] {
  return books
    .filter((b) => b.status === 'reading')
    .sort((a, b) => {
      if (Boolean(a.isPinned) !== Boolean(b.isPinned)) {
        return a.isPinned ? -1 : 1;
      }
      return b.updatedAt - a.updatedAt;
    });
}

export function getLexileWindow(fvrTargetLexile: number): { min: number; max: number } {
  return {
    min: Math.max(150, fvrTargetLexile - 150),
    max: fvrTargetLexile + 100,
  };
}

/**
 * 按 i+1 蓝思区间 + 狭窄阅读连刷 + 已入库优先自动推选 1 本最契合的下一本书
 */
export function recommendNextBook(books: BookItem[], estimatedLexile: number): BookItem | null {
  const candidates = books.filter((b) => b.status === 'want');
  if (candidates.length === 0) return null;

  const { min, max } = getLexileWindow(estimatedLexile);

  // 找出最近已读或正在读的系列，鼓励狭窄阅读同系列连刷
  const activeOrRecentSeries = new Set(
    books
      .filter((b) => b.status === 'done' || b.status === 'reading')
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 3)
      .map((b) => b.series)
  );

  const scored = candidates.map((book, index) => {
    let score = 0;
    if (book.lexile === null) {
      // 未评级书目不触发越界/NaN，给予温和基础分，仍享受同系列与已入库加成
      score += 25;
    } else {
      const inSweetSpot = book.lexile >= min && book.lexile <= max;
      if (inSweetSpot) {
        score += 100;
        // 越贴近当前预估蓝思值（略低一点更丝滑）分数越高
        score += Math.max(0, 40 - Math.abs(book.lexile - estimatedLexile) * 0.25);
      } else {
        const dist = book.lexile < min ? min - book.lexile : book.lexile - max;
        score += Math.max(0, 40 - dist * 0.2);
      }
    }

    if (activeOrRecentSeries.has(book.series)) {
      score += 28;
    }
    if (book.isAcquired) {
      score += 18;
    }
    // 同分时保持书单爬坡先后顺序
    score -= index * 0.05;

    return { book, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored[0]?.book ?? null;
}

/**
 * 3 秒体感校准雷达：根据近期阅读体感判断是否温和建议调整 FVR 心流选书甜区（绝不乱改实考雅思分）
 */
export function getFeelingAdvice(state: LexiScopeState, activeBook: BookItem | null): FeelingAdvice {
  const history = state.feelingHistory.filter((rec) => rec.mediaType !== 'listening');
  if (history.length === 0) {
    return { kind: 'none', title: '', message: '' };
  }

  const latest = history[0];
  const ability = getLanguageAbilitySnapshot(state);
  const currentFvrLexile = ability.fvrTargetLexile;

  // 若最近一次体感偏难或无聊（尤其是当前正在读的这本书），立刻触发 00:16:27 降级/无罪弃书护航
  if (latest.feeling === 'hard' && (!activeBook || latest.bookId === activeBook.id)) {
    const targetMaxLexile =
      latest.bookLexile !== null
        ? Math.min(latest.bookLexile - 10, currentFvrLexile + 10)
        : currentFvrLexile + 10;
    const refTopics = activeBook?.topics ?? [];
    const alternatives = state.books
      .filter(
        (b): b is BookItem & { lexile: number } =>
          b.status !== 'done' &&
          b.status !== 'dropped' &&
          b.id !== latest.bookId &&
          b.lexile !== null &&
          b.lexile <= targetMaxLexile
      )
      .sort((a, b) => {
        const aSameTopic = a.topics.some((t) => refTopics.includes(t)) ? 1 : 0;
        const bSameTopic = b.topics.some((t) => refTopics.includes(t)) ? 1 : 0;
        if (aSameTopic !== bSameTopic) return bSameTopic - aSameTopic;
        return Math.abs(currentFvrLexile - 40 - a.lexile) - Math.abs(currentFvrLexile - 40 - b.lexile);
      })
      .slice(0, 2);

    return {
      kind: 'step_down',
      title: '触发 FVR 护航：卡壳或无聊就果断换书 / 先放下',
      message:
        '遵循视频铁律（00:16:27）：读不懂或提不起兴趣不是毅力不够，而是情感过滤墙拉高了。本次按 0.4× 计权，可直接无罪放下、换更丝滑的书，或下调 FVR 心流选书甜区（不影响实考能力值）：',
      suggestedLexile: Math.max(350, Math.round((currentFvrLexile - 30) / 10) * 10),
      alternativeBooks: alternatives,
    };
  }

  // 若最近连续 2 次都是“太简单了”且所读书蓝思接近或高于当前通畅上限，温和建议上调个人体感修正
  if (history.length >= 2 && history[0].feeling === 'easy' && history[1].feeling === 'easy') {
    const ratedLexiles = [history[0].bookLexile, history[1].bookLexile].filter(
      (v): v is number => typeof v === 'number' && Number.isFinite(v)
    );
    if (ratedLexiles.length > 0) {
      const avgBookLexile = ratedLexiles.reduce((sum, v) => sum + v, 0) / ratedLexiles.length;
      if (avgBookLexile >= currentFvrLexile - 50) {
        const maxAllowed = Math.min(ability.abilityLexile - 110, ability.fvrTargetLexile + (MAX_FVR_BIAS - ability.fvrBias));
        const nextFvrLexile = Math.min(
          maxAllowed,
          Math.round((Math.max(currentFvrLexile, avgBookLexile) + 30) / 10) * 10
        );
        if (nextFvrLexile > currentFvrLexile) {
          return {
            kind: 'level_up',
            title: '连续轻松无压力！可以小幅提高通畅与 i+1 区间',
            message: `你最近两次都觉得太简单了，说明当前 ${ability.fluentRange.min}–${ability.fluentRange.max}L 通畅区已被稳稳消化。建议将通畅上限微调至 ${nextFvrLexile}L（仅调个人体感修正，不改实考锚点）。`,
            suggestedLexile: nextFvrLexile,
          };
        }
      }
    }
  }

  if (latest.feeling === 'flow') {
    return {
      kind: 'flow',
      title: '进入 Compelling Input 心流峰值（×1.15 加成）',
      message: '忘掉它在学英语、纯粹被内容吸引的时刻，就是大脑潜意识习得效率最高的瞬间！',
    };
  }

  if (latest.feeling === 'just_right') {
    return {
      kind: 'flow',
      title: '稳稳落入 i+1 黄金心流区（×1.0 标准有效）',
      message: '“两页最多查 1 词、靠画面和语境就能推进”就是最稳健的复利节奏，继续享受阅读！',
    };
  }

  return { kind: 'none', title: '', message: '' };
}

/**
 * 听读同主题 / 同系列配对（Narrow Listening Loop）
 */
export function getPairedAudioRecommendation(
  activeBook: BookItem | null,
  audioResources: AudioResource[],
  estimatedLexile: number,
  customTopics: CustomTopicDef[] = []
): PairedAudioRecommendation | null {
  if (audioResources.length === 0) return null;

  const targetStage: Stage = activeBook
    ? activeBook.stage === 0
      ? 1
      : activeBook.stage
    : estimatedLexile < 680
      ? 1
      : estimatedLexile < 850
        ? 2
        : 3;

  if (!activeBook) {
    const stageMatch = audioResources.find((a) => a.stage === targetStage) ?? audioResources[0];
    return {
      resource: stageMatch,
      reason: `Stage ${stageMatch.stage} 推荐日常有声输入`,
      isExactSeriesMatch: false,
    };
  }

  // 1. 优先精确命中同系列（例如 I Survived 书系 -> I Survived 原版有声书）
  const exactSeries = audioResources.find(
    (a) => a.pairedSeries && a.pairedSeries.some((s) => s.toLowerCase() === activeBook.series.toLowerCase())
  );
  if (exactSeries) {
    return {
      resource: exactSeries,
      reason: `同系列听读闭环 · 搭配《${activeBook.series}》复现高频词`,
      isExactSeriesMatch: true,
    };
  }

  // 2. 其次按主题重合 + 阶段贴近度评分
  let best: AudioResource = audioResources[0];
  let bestScore = -1;
  let matchedTopic: TopicKey | null = null;

  for (const res of audioResources) {
    let score = 0;
    const sharedTopics = res.topics.filter((t) => activeBook.topics.includes(t));
    score += sharedTopics.length * 30;
    if (res.stage === targetStage) score += 22;
    else if (Math.abs(res.stage - targetStage) === 1) score += 8;

    if (score > bestScore) {
      bestScore = score;
      best = res;
      matchedTopic = sharedTopics[0] ?? null;
    }
  }

  const reason = matchedTopic
    ? `与当前书同主题配对 ·「${getTopicMeta(matchedTopic, customTopics).label}」窄听复现`
    : `Stage ${best.stage} 节奏同步有声推荐`;

  return {
    resource: best,
    reason,
    isExactSeriesMatch: false,
  };
}

export interface SeriesProgressItem {
  series: string;
  stage: Stage;
  totalBooks: number;
  doneBooks: number;
  readingBooks: number;
  acquiredBooks: number;
  effectiveWords: number;
  totalWords: number;
  searchKeyword?: string;
  lexileMin: number | null;
  lexileMax: number | null;
}

export function getSeriesStats(books: BookItem[]): SeriesProgressItem[] {
  const map = new Map<string, SeriesProgressItem>();
  for (const book of books) {
    const existing = map.get(book.series);
    const effWords = getEffectiveBookWords(book);
    if (!existing) {
      map.set(book.series, {
        series: book.series,
        stage: book.stage,
        totalBooks: 1,
        doneBooks: isBookCompletedAtLeastOnce(book) ? 1 : 0,
        readingBooks: book.status === 'reading' ? 1 : 0,
        acquiredBooks: book.isAcquired ? 1 : 0,
        effectiveWords: effWords,
        totalWords: book.estimatedWords,
        searchKeyword: book.seriesSearchKeyword,
        lexileMin: book.lexile,
        lexileMax: book.lexile,
      });
    } else {
      existing.totalBooks += 1;
      existing.stage = Math.min(existing.stage, book.stage) as Stage;
      if (isBookCompletedAtLeastOnce(book)) existing.doneBooks += 1;
      if (book.status === 'reading') existing.readingBooks += 1;
      if (book.isAcquired) existing.acquiredBooks += 1;
      existing.effectiveWords += effWords;
      existing.totalWords += book.estimatedWords;
      if (book.lexile !== null) {
        existing.lexileMin = existing.lexileMin === null ? book.lexile : Math.min(existing.lexileMin, book.lexile);
        existing.lexileMax = existing.lexileMax === null ? book.lexile : Math.max(existing.lexileMax, book.lexile);
      }
      if (!existing.searchKeyword && book.seriesSearchKeyword) {
        existing.searchKeyword = book.seriesSearchKeyword;
      }
    }
  }
  return Array.from(map.values());
}

export interface DailyChartDatum {
  date: string;
  readingMinutes: number;
  listeningMinutes: number;
  totalMinutes: number;
}

export function getLast14DaysChartData(logs: InputLog[], fromDate: Date = new Date()): DailyChartDatum[] {
  const dates = getLastNDays(14, fromDate);
  const buckets = new Map<string, DailyChartDatum>(
    dates.map((date) => [date, { date, readingMinutes: 0, listeningMinutes: 0, totalMinutes: 0 }])
  );

  for (const log of logs) {
    const bucket = buckets.get(log.date);
    if (!bucket) continue;
    if (log.type === 'reading') {
      bucket.readingMinutes += log.durationMinutes;
    } else {
      bucket.listeningMinutes += log.durationMinutes;
    }
    bucket.totalMinutes = bucket.readingMinutes + bucket.listeningMinutes;
  }

  return dates.map((d) => buckets.get(d)!);
}

export function getTodayMinutes(logs: InputLog[], todayKey: string = getLocalDateKey()): {
  reading: number;
  listening: number;
  total: number;
} {
  let reading = 0;
  let listening = 0;
  for (const log of logs) {
    if (log.date !== todayKey) continue;
    if (log.type === 'reading') reading += log.durationMinutes;
    else listening += log.durationMinutes;
  }
  return { reading, listening, total: reading + listening };
}

export function getTotalMinutes(logs: InputLog[]): {
  reading: number;
  listening: number;
  total: number;
  effectiveTotal: number;
  averageFactor: number;
} {
  let reading = 0;
  let listening = 0;
  let effectiveTotal = 0;
  for (const log of logs) {
    const factor =
      typeof log.effectiveFactor === 'number' && Number.isFinite(log.effectiveFactor) && log.effectiveFactor > 0
        ? log.effectiveFactor
        : 1.0;
    if (log.type === 'reading') reading += log.durationMinutes;
    else listening += log.durationMinutes;
    effectiveTotal += log.durationMinutes * factor;
  }
  const total = reading + listening;
  return {
    reading,
    listening,
    total,
    effectiveTotal,
    averageFactor: total > 0 ? effectiveTotal / total : 1.0,
  };
}

export interface TopicDistributionItem {
  key: TopicKey;
  label: string;
  color: string;
  softBg: string;
  totalBooks: number;
  doneBooks: number;
  readingBooks: number;
  effectiveWords: number;
}

export function getTopicDistribution(
  books: BookItem[],
  customTopics: CustomTopicDef[] = []
): TopicDistributionItem[] {
  const allTopics = getAllTopics(customTopics);
  const stats = new Map<TopicKey, TopicDistributionItem>(
    allTopics.map((t) => [
      t.key,
      {
        key: t.key,
        label: t.label,
        color: t.color,
        softBg: t.softBg,
        totalBooks: 0,
        doneBooks: 0,
        readingBooks: 0,
        effectiveWords: 0,
      },
    ])
  );

  for (const book of books) {
    // 以主主题 topics[0] 归类词数，避免多主题书重复虚增总量
    const primaryTopic = book.topics[0] ?? 'science';
    let item = stats.get(primaryTopic);
    if (!item) {
      const meta = getTopicMeta(primaryTopic, customTopics);
      item = {
        key: primaryTopic,
        label: meta.label,
        color: meta.color,
        softBg: meta.softBg,
        totalBooks: 0,
        doneBooks: 0,
        readingBooks: 0,
        effectiveWords: 0,
      };
      stats.set(primaryTopic, item);
    }
    item.totalBooks += 1;
    if (isBookCompletedAtLeastOnce(book)) item.doneBooks += 1;
    if (book.status === 'reading') item.readingBooks += 1;
    item.effectiveWords += getEffectiveBookWords(book);
  }

  return Array.from(stats.values()).filter(
    (item) =>
      item.totalBooks > 0 ||
      item.key === 'space' ||
      item.key === 'ocean' ||
      item.key === 'disaster' ||
      item.key === 'engineering' ||
      item.key === 'ancient' ||
      item.key === 'science'
  );
}

/**
 * 书单智能行动分组：
 * - reading: 正在读（置顶书优先）
 * - readyToRead: 已下载入库且待读（落入 i+1 舒适区优先）
 * - explore: 未入库的待读书（保持原书单爬坡顺序）
 * - done: 已读完（默认折叠沉底）
 * - dropped: 已无罪放下（默认折叠沉底，随时可重新捡起）
 */
export function getGroupedLibraryBooks(
  books: BookItem[],
  estimatedLexile: number,
  options?: {
    isReadablePdf?: (book: BookItem) => boolean;
    sortBy?: 'recommended' | 'lexile_asc' | 'lexile_desc' | 'words_asc' | 'recent';
  }
): {
  reading: BookItem[];
  readyToRead: BookItem[];
  explore: BookItem[];
  done: BookItem[];
  dropped: BookItem[];
} {
  const { min, max } = getLexileWindow(estimatedLexile);
  const isReadablePdf = options?.isReadablePdf ?? (() => false);
  const sortBy = options?.sortBy ?? 'recommended';
  const reading: BookItem[] = [];
  const readyToRead: BookItem[] = [];
  const explore: BookItem[] = [];
  const done: BookItem[] = [];
  const dropped: BookItem[] = [];

  for (const book of books) {
    if (book.status === 'reading') {
      reading.push(book);
    } else if (book.status === 'done') {
      done.push(book);
    } else if (book.status === 'dropped') {
      dropped.push(book);
    } else if (isReadablePdf(book) || book.isAcquired) {
      readyToRead.push(book);
    } else {
      explore.push(book);
    }
  }

  const compareBySortKey = (a: BookItem, b: BookItem): number => {
    if (sortBy === 'lexile_asc') {
      if (a.lexile === null && b.lexile === null) return a.title.localeCompare(b.title);
      if (a.lexile === null) return 1;
      if (b.lexile === null) return -1;
      return a.lexile - b.lexile || a.title.localeCompare(b.title);
    }
    if (sortBy === 'lexile_desc') {
      if (a.lexile === null && b.lexile === null) return a.title.localeCompare(b.title);
      if (a.lexile === null) return 1;
      if (b.lexile === null) return -1;
      return b.lexile - a.lexile || a.title.localeCompare(b.title);
    }
    if (sortBy === 'words_asc') {
      return a.estimatedWords - b.estimatedWords || a.title.localeCompare(b.title);
    }
    if (sortBy === 'recent') {
      return b.updatedAt - a.updatedAt || a.title.localeCompare(b.title);
    }
    return 0;
  };

  reading.sort((a, b) => {
    if (Boolean(a.isPinned) !== Boolean(b.isPinned)) return a.isPinned ? -1 : 1;
    if (sortBy !== 'recommended') return compareBySortKey(a, b);
    return b.updatedAt - a.updatedAt;
  });

  if (sortBy !== 'recommended') {
    readyToRead.sort(compareBySortKey);
    explore.sort(compareBySortKey);
    done.sort(compareBySortKey);
    dropped.sort(compareBySortKey);
  } else {
    readyToRead.sort((a, b) => {
      const aPdf = isReadablePdf(a) ? 1 : 0;
      const bPdf = isReadablePdf(b) ? 1 : 0;
      if (aPdf !== bPdf) return bPdf - aPdf;
      const aSweet = a.lexile !== null && a.lexile >= min && a.lexile <= max ? 1 : 0;
      const bSweet = b.lexile !== null && b.lexile >= min && b.lexile <= max ? 1 : 0;
      if (aSweet !== bSweet) return bSweet - aSweet;
      const aDist = a.lexile !== null ? Math.abs(a.lexile - estimatedLexile) : Number.MAX_SAFE_INTEGER;
      const bDist = b.lexile !== null ? Math.abs(b.lexile - estimatedLexile) : Number.MAX_SAFE_INTEGER;
      return aDist - bDist;
    });
    done.sort((a, b) => b.updatedAt - a.updatedAt);
    dropped.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  return { reading, readyToRead, explore, done, dropped };
}

/**
 * 读完连刷飞轮：优先返回同系列下一本待读书，若该系列已刷完则衔接最契合的 i+1 待读书
 */
export function getNextChainBook(
  completedBook: BookItem,
  books: BookItem[],
  estimatedLexile: number
): { book: BookItem; sameSeries: boolean; seriesDoneCount: number; seriesTotalCount: number } | null {
  const seriesBooks = books.filter((b) => b.series === completedBook.series);
  const seriesTotalCount = seriesBooks.length;
  const seriesDoneCount = seriesBooks.filter((b) => isBookCompletedAtLeastOnce(b) || b.id === completedBook.id).length;

  const refLexile = completedBook.lexile ?? estimatedLexile;
  const sameSeriesNext = seriesBooks
    .filter((b) => b.id !== completedBook.id && b.status === 'want')
    .sort((a, b) => {
      if (Boolean(a.isAcquired) !== Boolean(b.isAcquired)) return a.isAcquired ? -1 : 1;
      const aDist = a.lexile !== null ? Math.abs(a.lexile - refLexile) : Number.MAX_SAFE_INTEGER;
      const bDist = b.lexile !== null ? Math.abs(b.lexile - refLexile) : Number.MAX_SAFE_INTEGER;
      return aDist - bDist;
    })[0];

  if (sameSeriesNext) {
    return {
      book: sameSeriesNext,
      sameSeries: true,
      seriesDoneCount,
      seriesTotalCount,
    };
  }

  const fallback = recommendNextBook(
    books.filter((b) => b.id !== completedBook.id),
    estimatedLexile
  );
  if (!fallback) return null;

  return {
    book: fallback,
    sameSeries: false,
    seriesDoneCount,
    seriesTotalCount,
  };
}

export interface HeatmapDayDatum {
  date: string;
  readingMinutes: number;
  listeningMinutes: number;
  totalMinutes: number;
  level: 0 | 1 | 2 | 3 | 4;
}

/**
 * 近 91 天（13 周完整日历矩阵）柔和热力图数据，无断签惩罚，只记录每一个发光的日子
 */
export function getLast91DaysHeatmapData(
  logs: InputLog[],
  fromDate: Date = new Date()
): { days: HeatmapDayDatum[]; activeDaysCount: number; totalMinutes91d: number } {
  const dates = getLastNDays(91, fromDate);
  const map = new Map<string, { reading: number; listening: number }>(
    dates.map((d) => [d, { reading: 0, listening: 0 }])
  );

  for (const log of logs) {
    const bucket = map.get(log.date);
    if (!bucket) continue;
    if (log.type === 'reading') bucket.reading += log.durationMinutes;
    else bucket.listening += log.durationMinutes;
  }

  let activeDaysCount = 0;
  let totalMinutes91d = 0;

  const days: HeatmapDayDatum[] = dates.map((date) => {
    const b = map.get(date)!;
    const total = b.reading + b.listening;
    if (total > 0) activeDaysCount += 1;
    totalMinutes91d += total;

    const level: HeatmapDayDatum['level'] =
      total === 0 ? 0 : total < 15 ? 1 : total < 30 ? 2 : total < 50 ? 3 : 4;

    return {
      date,
      readingMinutes: b.reading,
      listeningMinutes: b.listening,
      totalMinutes: total,
      level,
    };
  });

  return { days, activeDaysCount, totalMinutes91d };
}

export interface SeriesBookGroup {
  series: string;
  stage: Stage;
  books: BookItem[];
  totalInSeries: number;
  doneInSeries: number;
  readingInSeries: number;
  acquiredInGroup: number;
  localPdfCount: number;
  audioCount: number;
  sweetSpotCount: number;
  lexileMin: number | null;
  lexileMax: number | null;
  searchKeyword?: string;
  primaryTopic: TopicKey;
}

export interface SeriesGroupedLibrary {
  reading: BookItem[];
  seriesGroups: SeriesBookGroup[];
  done: BookItem[];
  dropped: BookItem[];
}

/**
 * 按书籍系列归组（默认书架视图使用）：
 * - 基于 allBooks 计算每个系列的整体进度（doneInSeries / totalInSeries），确保筛选或归档后系列进度依然准确
 * - 默认浏览态置顶 reading、归档 done/dropped，其余 want 书按 series 折叠收纳，不再散落满屏
 * - 若用户主动筛选 done 或 dropped，则直接把 filteredBooks 按系列归组展示
 */
export function getBooksGroupedBySeries(
  filteredBooks: BookItem[],
  allBooks: BookItem[],
  options?: {
    includeDoneAndDroppedInSeries?: boolean;
    /** 可读性判定（默认沿用 isAcquired 以保持兼容；书库传入 readableNow） */
    isReadable?: (book: BookItem) => boolean;
    isLocalPdf?: (book: BookItem) => boolean;
    hasAudio?: (book: BookItem) => boolean;
    isSweetSpot?: (book: BookItem) => boolean;
    sortBy?: 'recommended' | 'lexile_asc' | 'lexile_desc' | 'words_asc' | 'recent';
  }
): SeriesGroupedLibrary {
  const includeAllStatuses = Boolean(options?.includeDoneAndDroppedInSeries);
  const isReadable = options?.isReadable ?? ((book: BookItem) => Boolean(book.isAcquired));
  const isLocalPdf = options?.isLocalPdf ?? (() => false);
  const hasAudio = options?.hasAudio ?? (() => false);
  const isSweetSpot = options?.isSweetSpot ?? (() => false);
  const sortBy = options?.sortBy ?? 'recommended';

  // 1. 全量系列统计映射
  const allSeriesMeta = new Map<
    string,
    {
      totalInSeries: number;
      doneInSeries: number;
      readingInSeries: number;
      stage: Stage;
      searchKeyword?: string;
      topicCounts: Map<TopicKey, number>;
    }
  >();

  for (const book of allBooks) {
    const key = book.series.trim() || '未分类书目';
    let meta = allSeriesMeta.get(key);
    if (!meta) {
      meta = {
        totalInSeries: 0,
        doneInSeries: 0,
        readingInSeries: 0,
        stage: book.stage,
        searchKeyword: book.seriesSearchKeyword,
        topicCounts: new Map<TopicKey, number>(),
      };
      allSeriesMeta.set(key, meta);
    }
    meta.totalInSeries += 1;
    meta.stage = Math.min(meta.stage, book.stage) as Stage;
    if (isBookCompletedAtLeastOnce(book)) meta.doneInSeries += 1;
    if (book.status === 'reading') meta.readingInSeries += 1;
    if (!meta.searchKeyword && book.seriesSearchKeyword) {
      meta.searchKeyword = book.seriesSearchKeyword;
    }
    const primary = book.topics[0] ?? 'science';
    meta.topicCounts.set(primary, (meta.topicCounts.get(primary) ?? 0) + 1);
  }

  // 2. 分流书籍
  const reading: BookItem[] = [];
  const done: BookItem[] = [];
  const dropped: BookItem[] = [];
  const bucketMap = new Map<string, BookItem[]>();

  for (const book of filteredBooks) {
    if (!includeAllStatuses) {
      if (book.status === 'reading') {
        reading.push(book);
        continue;
      }
      if (book.status === 'done') {
        done.push(book);
        continue;
      }
      if (book.status === 'dropped') {
        dropped.push(book);
        continue;
      }
    }
    const key = book.series.trim() || '未分类书目';
    const arr = bucketMap.get(key);
    if (arr) arr.push(book);
    else bucketMap.set(key, [book]);
  }

  reading.sort((a, b) => {
    if (Boolean(a.isPinned) !== Boolean(b.isPinned)) return a.isPinned ? -1 : 1;
    return b.updatedAt - a.updatedAt;
  });

  // 3. 构建系列分组并完成组内 / 组间排序
  const seriesGroups: SeriesBookGroup[] = [];

  for (const [series, books] of bucketMap.entries()) {
    books.sort((a, b) => {
      if (sortBy === 'lexile_asc') {
        const aLex = a.lexile ?? Number.POSITIVE_INFINITY;
        const bLex = b.lexile ?? Number.POSITIVE_INFINITY;
        return aLex - bLex || a.title.localeCompare(b.title);
      }
      if (sortBy === 'lexile_desc') {
        if (a.lexile === null && b.lexile === null) return a.title.localeCompare(b.title);
        if (a.lexile === null) return 1;
        if (b.lexile === null) return -1;
        return b.lexile - a.lexile || a.title.localeCompare(b.title);
      }
      if (sortBy === 'words_asc') {
        return a.estimatedWords - b.estimatedWords || a.title.localeCompare(b.title);
      }
      if (sortBy === 'recent') {
        return b.updatedAt - a.updatedAt || a.title.localeCompare(b.title);
      }
      const readableA = isReadable(a);
      const readableB = isReadable(b);
      if (readableA !== readableB) return readableA ? -1 : 1;
      const aLex = a.lexile ?? Number.POSITIVE_INFINITY;
      const bLex = b.lexile ?? Number.POSITIVE_INFINITY;
      if (aLex !== bLex) return aLex - bLex;
      return a.title.localeCompare(b.title);
    });

    const meta = allSeriesMeta.get(series);
    let stage: Stage = meta ? meta.stage : books[0].stage;
    let lexileMin: number | null = null;
    let lexileMax: number | null = null;
    let acquiredInGroup = 0;
    let localPdfCount = 0;
    let audioCount = 0;
    let sweetSpotCount = 0;

    for (const b of books) {
      stage = Math.min(stage, b.stage) as Stage;
      if (isReadable(b)) acquiredInGroup += 1;
      if (isLocalPdf(b)) localPdfCount += 1;
      if (hasAudio(b)) audioCount += 1;
      if (isSweetSpot(b)) sweetSpotCount += 1;
      if (b.lexile !== null) {
        lexileMin = lexileMin === null ? b.lexile : Math.min(lexileMin, b.lexile);
        lexileMax = lexileMax === null ? b.lexile : Math.max(lexileMax, b.lexile);
      }
    }

    let primaryTopic: TopicKey = books[0].topics[0] ?? 'science';
    if (meta && meta.topicCounts.size > 0) {
      let bestCount = -1;
      for (const [topic, count] of meta.topicCounts.entries()) {
        if (count > bestCount) {
          bestCount = count;
          primaryTopic = topic;
        }
      }
    }

    seriesGroups.push({
      series,
      stage,
      books,
      totalInSeries: meta?.totalInSeries ?? books.length,
      doneInSeries: meta?.doneInSeries ?? books.filter((b) => isBookCompletedAtLeastOnce(b)).length,
      readingInSeries: meta?.readingInSeries ?? books.filter((b) => b.status === 'reading').length,
      acquiredInGroup,
      localPdfCount,
      audioCount,
      sweetSpotCount,
      lexileMin,
      lexileMax,
      searchKeyword: meta?.searchKeyword,
      primaryTopic,
    });
  }

  seriesGroups.sort((a, b) => {
    if (a.stage !== b.stage) return a.stage - b.stage;
    const aMin = a.lexileMin ?? Number.POSITIVE_INFINITY;
    const bMin = b.lexileMin ?? Number.POSITIVE_INFINITY;
    if (aMin !== bMin) return aMin - bMin;
    return a.series.localeCompare(b.series, 'zh-CN');
  });

  done.sort((a, b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? ''));
  dropped.sort((a, b) => b.updatedAt - a.updatedAt);

  return { reading, seriesGroups, done, dropped };
}


