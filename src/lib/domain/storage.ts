import { VALID_TOPIC_KEYS } from '../../data/rulesAndMilestones';
import { SEED_AUDIO } from '../../data/seedAudio';
import { SEED_BOOKS } from '../../data/seedBooks';
import type {
  AiPromptConfig,
  AudioResource,
  BookCloudAudioMeta,
  BookCloudPdfMeta,
  BookItem,
  BookStatus,
  CustomTopicDef,
  FeelingRecord,
  IeltsProfileConfig,
  InputLog,
  LexiScopeState,
  LexilePrefix,
  LexileSource,
  OptionalBookPromptFieldId,
  ReadingFeeling,
  Stage,
  ThemePreference,
  TopicKey,
  UserProfile,
} from '../../types/lexiscope';
import {
  computeReadingBands,
  DEFAULT_FVR_BIAS,
  ieltsToOfficialLexile,
  MAX_FVR_BIAS,
  MIN_FVR_BIAS,
} from './ieltsEngine';
import { LIBRARY_BOOK_IDS } from '../library/librarySeed';

export const STORAGE_KEY = 'lexiscope:v3';
export const COLOR_SCHEME_KEY = 'lexiscope:color-scheme';
export const CURRENT_SCHEMA_VERSION = 3;

/** 默认进入日常书架的 83 本仓库内置可读 PDF 书 ID */
export const DEFAULT_SHELF_BOOK_IDS = new Set<string>(LIBRARY_BOOK_IDS);

/** 移出默认日常书架、收进「书库管理 → 仓库与推荐目录」的 61 本经典纯推荐书单 */
export const RECOMMENDED_ONLY_SEED_BOOKS: BookItem[] = SEED_BOOKS.filter(
  (b) => !DEFAULT_SHELF_BOOK_IDS.has(b.id)
);

/** 61 本无内置 PDF 纯推荐书单中，老用户只要碰过任一痕迹就自动保留在架 */
export function shouldKeepRecommendedSeedOnShelf(existing: BookItem | undefined): boolean {
  if (!existing) return false;
  if (existing.status !== 'want') return true;
  if (existing.progressPercent > 0) return true;
  if ((existing.completedCount ?? 0) > 0) return true;
  if (Boolean(existing.personalNote && existing.personalNote.trim())) return true;
  if (existing.isAcquired === true) return true;
  if (existing.userEditedMeta === true) return true;
  if (existing.cloudPdf) return true;
  return false;
}

function sanitizeCloudPdfMeta(raw: unknown): BookCloudPdfMeta | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const bytes = typeof obj.bytes === 'number' && Number.isFinite(obj.bytes) && obj.bytes > 0 ? Math.round(obj.bytes) : 0;
  const fileName = typeof obj.fileName === 'string' && obj.fileName.trim() ? obj.fileName.trim().slice(0, 160) : '';
  const updatedAt = typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? obj.updatedAt : Date.now();
  if (!bytes || !fileName) return undefined;
  return { bytes, fileName, updatedAt };
}

function sanitizeCloudAudioMeta(raw: unknown): BookCloudAudioMeta | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const bytes = typeof obj.bytes === 'number' && Number.isFinite(obj.bytes) && obj.bytes > 0 ? Math.round(obj.bytes) : 0;
  const fileName = typeof obj.fileName === 'string' && obj.fileName.trim() ? obj.fileName.trim().slice(0, 160) : '';
  const updatedAt = typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? obj.updatedAt : Date.now();
  if (!bytes || !fileName) return undefined;
  const mimeType = typeof obj.mimeType === 'string' && obj.mimeType.trim() ? obj.mimeType.trim().slice(0, 64) : undefined;
  const durationSec =
    typeof obj.durationSec === 'number' && Number.isFinite(obj.durationSec) && obj.durationSec > 0
      ? Math.round(obj.durationSec)
      : undefined;
  return {
    bytes,
    fileName,
    ...(mimeType ? { mimeType } : {}),
    ...(durationSec !== undefined ? { durationSec } : {}),
    updatedAt,
  };
}

export function createDefaultIeltsConfig(): IeltsProfileConfig {
  return {
    enabled: true,
    baselineIelts: 5.0,
    targetIelts: 7.0,
    mode: 'overall',
    anchorTimestamp: 0,
    countObservedFactor: true,
  };
}

export function createDefaultProfile(): UserProfile {
  const bands = computeReadingBands(ieltsToOfficialLexile(5.0), DEFAULT_FVR_BIAS);
  return {
    estimatedLexile: bands.fvrTargetLexile,
    fvrLexileOffset: bands.effectiveOffset,
    fvrBias: DEFAULT_FVR_BIAS,
    dailyReadGoalMin: 20,
    dailyListenGoalMin: 10,
    theme: 'system',
    manualWords: 0,
    ieltsConfig: createDefaultIeltsConfig(),
    updatedAt: 1,
  };
}

export function createDefaultAiPromptConfig(): AiPromptConfig {
  return {
    enabledOptionalFields: [],
    includeAbilityContext: false,
  };
}

export function createDefaultState(): LexiScopeState {
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    profile: createDefaultProfile(),
    books: SEED_BOOKS.filter((book) => DEFAULT_SHELF_BOOK_IDS.has(book.id)).map((book) => ({
      ...book,
      topics: [...book.topics],
    })),
    trashedBooks: [],
    permanentlyDeletedBookIds: [],
    bookTombstoneTimestamps: {},
    customTopics: [],
    audioResources: SEED_AUDIO.map((item) => ({
      ...item,
      topics: [...item.topics],
      pairedSeries: item.pairedSeries ? [...item.pairedSeries] : undefined,
    })),
    logs: [],
    deletedLogIds: [],
    feelingHistory: [],
  };
}

/**
 * 非破坏性种子合并（Non-destructive seed merge · v3.1 官方蓝思核验同步）
 * - 100% 保留已有内置书目的用户进度、状态、已读遍数、入库标记、笔记与体感
 * - 自动刷新内置书目的最新官方核验蓝思值、前缀/标签、书名与阶段
 * - 自动追加新增内置书目（含 Stage 0 Level 1 热身书单）
 * - 自动清理已替换/移除的旧内置书目，绝不影响用户自定义（isCustom）书目
 */
export function mergeSeedData(raw: Partial<LexiScopeState> | null | undefined): LexiScopeState {
  const defaults = createDefaultState();
  if (!raw || typeof raw !== 'object') {
    return defaults;
  }

  const seedBookMap = new Map<string, BookItem>(SEED_BOOKS.map((b) => [b.id, b]));
  const rawPermDeletedIds = Array.isArray(raw.permanentlyDeletedBookIds)
    ? Array.from(new Set(raw.permanentlyDeletedBookIds.filter((id): id is string => typeof id === 'string')))
    : [];
  const rawTombstoneTs =
    raw.bookTombstoneTimestamps && typeof raw.bookTombstoneTimestamps === 'object' && !Array.isArray(raw.bookTombstoneTimestamps)
      ? raw.bookTombstoneTimestamps
      : {};
  const bookTombstoneTimestamps: Record<string, number> = {};
  for (const id of rawPermDeletedIds) {
    const ts = rawTombstoneTs[id];
    if (typeof ts === 'number' && Number.isFinite(ts) && ts > 0) {
      bookTombstoneTimestamps[id] = ts;
    }
  }
  const permDeletedBookSet = new Set(rawPermDeletedIds);

  // 先清洗自定义主题标签，构建全量允许标签集（防止刷新时误删书目上的自定义标签）
  const seenCustomTopicKeys = new Set<string>();
  const customTopics: CustomTopicDef[] = [];
  if (Array.isArray(raw.customTopics)) {
    for (const item of raw.customTopics) {
      if (!item || typeof item !== 'object') continue;
      const key = typeof item.key === 'string' ? item.key.trim() : '';
      const label = typeof item.label === 'string' ? item.label.trim() : '';
      if (!key || !label || VALID_TOPIC_KEYS.has(key) || seenCustomTopicKeys.has(key)) continue;
      seenCustomTopicKeys.add(key);
      customTopics.push({
        key,
        label,
        enLabel: typeof item.enLabel === 'string' && item.enLabel.trim() ? item.enLabel.trim() : undefined,
        color: typeof item.color === 'string' && item.color.trim() ? item.color.trim() : '#0369A1',
        softBg:
          typeof item.softBg === 'string' && item.softBg.trim()
            ? item.softBg.trim()
            : 'rgba(3, 105, 161, 0.12)',
        aliases: Array.isArray(item.aliases)
          ? Array.from(new Set(item.aliases.filter((a): a is string => typeof a === 'string' && a.trim().length > 0).map((a) => a.trim())))
          : undefined,
        createdAt: typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : Date.now(),
      });
    }
  }
  const allowedTopicKeys = new Set<string>([...VALID_TOPIC_KEYS, ...customTopics.map((t) => t.key)]);

  const sanitizeCustomBook = (item: BookItem, trashed: boolean): BookItem => {
    const validStatus: BookStatus = isBookStatus(item.status) ? item.status : 'want';
    const validTopics = sanitizeTopics(item.topics, ['science'], allowedTopicKeys);
    const cleanLexile = sanitizeNullableLexile(item.lexile);
    const cleanPrefix = isLexilePrefix(item.lexilePrefix) ? item.lexilePrefix : undefined;
    const cloudPdf = sanitizeCloudPdfMeta(item.cloudPdf);
    const cloudAudio = sanitizeCloudAudioMeta(item.cloudAudio);
    return {
      ...item,
      author: typeof item.author === 'string' && item.author.trim() ? item.author.trim() : undefined,
      stage: sanitizeStage(item.stage, cleanLexile),
      lexile: cleanLexile,
      lexilePrefix: cleanLexile === null ? undefined : cleanPrefix,
      lexileLabel:
        typeof item.lexileLabel === 'string' && item.lexileLabel.trim()
          ? item.lexileLabel.trim()
          : cleanLexile === null
            ? '未评级'
            : `${cleanPrefix ?? ''}${cleanLexile}L`,
      lexileSource: isLexileSource(item.lexileSource) ? item.lexileSource : undefined,
      status: validStatus,
      topics: validTopics,
      lastFeeling: isReadingFeeling(item.lastFeeling) ? item.lastFeeling : undefined,
      progressPercent: clampPercent(item.progressPercent),
      completedCount: sanitizeCompletedCount(item.completedCount, validStatus),
      previousProgressBeforeDone:
        typeof item.previousProgressBeforeDone === 'number'
          ? clampPercent(item.previousProgressBeforeDone)
          : undefined,
      isPinned: trashed ? false : Boolean(item.isPinned) && validStatus === 'reading',
      isCustom: true,
      cloudPdf,
      cloudAudio,
      trashedAt: trashed
        ? typeof item.trashedAt === 'number' && Number.isFinite(item.trashedAt)
          ? item.trashedAt
          : Date.now()
        : undefined,
      updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : Date.now(),
    };
  };

  const mergeSeedEntry = (seed: BookItem, existing: BookItem, trashed: boolean): BookItem => {
    const validStatus: BookStatus = isBookStatus(existing.status) ? existing.status : seed.status;
    const preserveEditedMeta = existing.userEditedMeta === true;
    const editedLexile = preserveEditedMeta ? sanitizeNullableLexile(existing.lexile) : seed.lexile;
    const editedPrefix = preserveEditedMeta && isLexilePrefix(existing.lexilePrefix) ? existing.lexilePrefix : undefined;
    const editedTopics = preserveEditedMeta
      ? sanitizeTopics(existing.topics, seed.topics, allowedTopicKeys)
      : [...seed.topics];

    return {
      ...seed,
      ...(preserveEditedMeta
        ? {
            title: typeof existing.title === 'string' && existing.title.trim() ? existing.title.trim() : seed.title,
            author:
              typeof existing.author === 'string' && existing.author.trim()
                ? existing.author.trim()
                : seed.author,
            exactSearchTitle:
              typeof existing.exactSearchTitle === 'string' && existing.exactSearchTitle.trim()
                ? existing.exactSearchTitle.trim()
                : seed.exactSearchTitle,
            series:
              typeof existing.series === 'string' && existing.series.trim() ? existing.series.trim() : seed.series,
            stage: sanitizeStage(existing.stage, editedLexile),
            lexile: editedLexile,
            lexilePrefix: editedLexile === null ? undefined : editedPrefix,
            lexileLabel:
              typeof existing.lexileLabel === 'string' && existing.lexileLabel.trim()
                ? existing.lexileLabel.trim()
                : editedLexile === null
                  ? '未评级'
                  : `${editedPrefix ?? ''}${editedLexile}L`,
            lexileSource: isLexileSource(existing.lexileSource) ? existing.lexileSource : seed.lexileSource,
            estimatedWords:
              typeof existing.estimatedWords === 'number' && Number.isFinite(existing.estimatedWords) && existing.estimatedWords > 0
                ? Math.max(100, Math.min(500000, Math.round(existing.estimatedWords)))
                : seed.estimatedWords,
            recommendedFormat: existing.recommendedFormat ?? seed.recommendedFormat,
            highlightZh: typeof existing.highlightZh === 'string' ? existing.highlightZh : seed.highlightZh,
            userEditedMeta: true,
          }
        : {}),
      topics: editedTopics,
      status: validStatus,
      progressPercent: clampPercent(existing.progressPercent),
      completedCount: sanitizeCompletedCount(existing.completedCount, validStatus),
      previousProgressBeforeDone:
        typeof existing.previousProgressBeforeDone === 'number'
          ? clampPercent(existing.previousProgressBeforeDone)
          : undefined,
      isPinned: trashed ? false : Boolean(existing.isPinned) && validStatus === 'reading',
      isAcquired: Boolean(existing.isAcquired),
      formatNote:
        typeof existing.formatNote === 'string' && existing.formatNote.trim()
          ? existing.formatNote
          : seed.formatNote,
      personalNote: typeof existing.personalNote === 'string' ? existing.personalNote : undefined,
      lastFeeling: isReadingFeeling(existing.lastFeeling) ? existing.lastFeeling : undefined,
      finishedAt: typeof existing.finishedAt === 'string' ? existing.finishedAt : undefined,
      cloudPdf: sanitizeCloudPdfMeta(existing.cloudPdf),
      cloudAudio: sanitizeCloudAudioMeta(existing.cloudAudio),
      trashedAt: trashed
        ? typeof existing.trashedAt === 'number' && Number.isFinite(existing.trashedAt)
          ? existing.trashedAt
          : Date.now()
        : undefined,
      updatedAt: typeof existing.updatedAt === 'number' ? existing.updatedAt : seed.updatedAt,
    };
  };

  // 按 updatedAt 对活跃 books 与 trashedBooks 统一去重归位，并支持重装书解除旧墓碑
  const resolvedById = new Map<string, { item: BookItem; trashed: boolean }>();
  const registerEntry = (item: unknown, trashed: boolean) => {
    if (!item || typeof item !== 'object' || typeof (item as BookItem).id !== 'string') return;
    const book = item as BookItem;
    const prev = resolvedById.get(book.id);
    const incomingTime = typeof book.updatedAt === 'number' ? book.updatedAt : 0;
    const prevTime = prev && typeof prev.item.updatedAt === 'number' ? prev.item.updatedAt : -1;
    if (!prev || incomingTime > prevTime) {
      resolvedById.set(book.id, { item: book, trashed });
    }
  };

  if (Array.isArray(raw.books)) {
    for (const item of raw.books) registerEntry(item, false);
  }
  if (Array.isArray(raw.trashedBooks)) {
    for (const item of raw.trashedBooks) registerEntry(item, true);
  }

  for (const [id, { item }] of resolvedById.entries()) {
    if (!permDeletedBookSet.has(id)) continue;
    const tombstoneTs = bookTombstoneTimestamps[id] ?? 0;
    const updatedAt = typeof item.updatedAt === 'number' ? item.updatedAt : 0;
    if (tombstoneTs > 0 && updatedAt > tombstoneTs) {
      permDeletedBookSet.delete(id);
      delete bookTombstoneTimestamps[id];
    } else {
      resolvedById.delete(id);
    }
  }
  const permanentlyDeletedBookIds = Array.from(permDeletedBookSet);

  const existingSeedById = new Map<string, BookItem>();
  const customBooks: BookItem[] = [];
  const trashedBooks: BookItem[] = [];
  const trashedIdSet = new Set<string>();

  for (const { item, trashed } of resolvedById.values()) {
    const seed = seedBookMap.get(item.id);
    if (trashed) {
      if (seed) {
        trashedBooks.push(mergeSeedEntry(seed, item, true));
        trashedIdSet.add(item.id);
      } else if (item.isCustom) {
        trashedBooks.push(sanitizeCustomBook(item, true));
        trashedIdSet.add(item.id);
      }
      continue;
    }

    if (seed) {
      existingSeedById.set(item.id, item);
    } else if (item.isCustom) {
      customBooks.push(sanitizeCustomBook(item, false));
    }
    // 非自定义且已不在最新 SEED_BOOKS 中的旧内置书目自动清理
  }

  trashedBooks.sort((a, b) => (b.trashedAt ?? 0) - (a.trashedAt ?? 0));

  // 83 本内置 PDF 书默认进书架；61 本无内置 PDF 纯推荐书仅在老用户有任一使用痕迹时自动保留
  const mergedSeedBooks: BookItem[] = [];
  for (const seed of SEED_BOOKS) {
    if (permDeletedBookSet.has(seed.id) || trashedIdSet.has(seed.id)) continue;
    const existing = existingSeedById.get(seed.id);
    const isDefaultShelf = DEFAULT_SHELF_BOOK_IDS.has(seed.id);
    if (!isDefaultShelf && !shouldKeepRecommendedSeedOnShelf(existing)) {
      continue;
    }
    if (!existing) {
      mergedSeedBooks.push({ ...seed, topics: [...seed.topics] });
    } else {
      mergedSeedBooks.push(mergeSeedEntry(seed, existing, false));
    }
  }

  const mergedBooks: BookItem[] = [...customBooks, ...mergedSeedBooks];

  // 有声资源无损种子合并
  const seedAudioMap = new Map<string, AudioResource>(SEED_AUDIO.map((a) => [a.id, a]));
  const existingAudio = Array.isArray(raw.audioResources) ? raw.audioResources : [];
  const seenAudioIds = new Set<string>();
  const mergedAudio: AudioResource[] = [];

  for (const item of existingAudio) {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string') continue;
    if (seenAudioIds.has(item.id)) continue;
    seenAudioIds.add(item.id);

    const seed = seedAudioMap.get(item.id);
    if (seed) {
      mergedAudio.push({
        ...seed,
        ...item,
        topics: sanitizeTopics(item.topics, seed.topics, allowedTopicKeys),
        pairedSeries: item.pairedSeries ?? (seed.pairedSeries ? [...seed.pairedSeries] : undefined),
        updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : seed.updatedAt,
      });
    } else {
      mergedAudio.push({
        ...item,
        topics: sanitizeTopics(item.topics, ['science'], allowedTopicKeys),
        updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : Date.now(),
      });
    }
  }

  for (const seed of SEED_AUDIO) {
    if (!seenAudioIds.has(seed.id)) {
      mergedAudio.push({
        ...seed,
        topics: [...seed.topics],
        pairedSeries: seed.pairedSeries ? [...seed.pairedSeries] : undefined,
      });
    }
  }

  const rawProfile = raw.profile && typeof raw.profile === 'object' ? raw.profile : undefined;
  const rawIelts =
    rawProfile?.ieltsConfig && typeof rawProfile.ieltsConfig === 'object' ? rawProfile.ieltsConfig : undefined;
  const baselineIelts = sanitizeFloat(rawIelts?.baselineIelts, 5.0, 3.0, 8.5);
  const targetIelts = Math.max(
    Math.min(9.0, baselineIelts + 0.5),
    sanitizeFloat(rawIelts?.targetIelts, Math.max(7.0, Math.min(9.0, baselineIelts + 1.0)), 3.5, 9.0)
  );
  const ieltsConfig: IeltsProfileConfig = {
    enabled: typeof rawIelts?.enabled === 'boolean' ? rawIelts.enabled : true,
    baselineIelts,
    targetIelts,
    mode: rawIelts?.mode === 'lr_only' ? 'lr_only' : 'overall',
    anchorTimestamp:
      typeof rawIelts?.anchorTimestamp === 'number' && Number.isFinite(rawIelts.anchorTimestamp) && rawIelts.anchorTimestamp >= 0
        ? rawIelts.anchorTimestamp
        : 0,
    countObservedFactor: typeof rawIelts?.countObservedFactor === 'boolean' ? rawIelts.countObservedFactor : true,
  };

  const baselineAbilityLexile = ieltsToOfficialLexile(baselineIelts);
  const fvrBias = sanitizeNumber(rawProfile?.fvrBias, DEFAULT_FVR_BIAS, MIN_FVR_BIAS, MAX_FVR_BIAS);
  const bands = computeReadingBands(baselineAbilityLexile, fvrBias);

  const aiPromptConfig = sanitizeAiPromptConfig(rawProfile?.aiPromptConfig);

  const profile: UserProfile = {
    estimatedLexile: bands.fvrTargetLexile,
    fvrLexileOffset: bands.effectiveOffset,
    fvrBias: bands.fvrBias,
    dailyReadGoalMin: sanitizeNumber(rawProfile?.dailyReadGoalMin, 20, 5, 180),
    dailyListenGoalMin: sanitizeNumber(rawProfile?.dailyListenGoalMin, 10, 5, 180),
    theme: isThemePreference(rawProfile?.theme) ? rawProfile.theme : 'system',
    manualWords: sanitizeNumber(rawProfile?.manualWords, 0, 0, 50_000_000),
    ieltsConfig,
    ...(aiPromptConfig ? { aiPromptConfig } : {}),
    updatedAt: typeof rawProfile?.updatedAt === 'number' ? rawProfile.updatedAt : 1,
  };

  const deletedLogIds = Array.isArray(raw.deletedLogIds)
    ? Array.from(new Set(raw.deletedLogIds.filter((id): id is string => typeof id === 'string')))
    : [];
  const deletedSet = new Set(deletedLogIds);

  const logs: InputLog[] = Array.isArray(raw.logs)
    ? raw.logs
        .filter(
          (log): log is InputLog =>
            Boolean(log) &&
            typeof log === 'object' &&
            typeof log.id === 'string' &&
            !deletedSet.has(log.id) &&
            typeof log.date === 'string' &&
            (log.type === 'reading' || log.type === 'listening') &&
            typeof log.durationMinutes === 'number' &&
            log.durationMinutes > 0
        )
        .map((log) => ({
          ...log,
          effectiveFactor:
            typeof log.effectiveFactor === 'number' &&
            Number.isFinite(log.effectiveFactor) &&
            log.effectiveFactor > 0 &&
            log.effectiveFactor <= 2
              ? Number(log.effectiveFactor.toFixed(2))
              : undefined,
          feeling: isReadingFeeling(log.feeling) ? log.feeling : undefined,
          createdAt: typeof log.createdAt === 'number' ? log.createdAt : Date.parse(log.date) || Date.now(),
        }))
    : [];

  const feelingHistory: FeelingRecord[] = Array.isArray(raw.feelingHistory)
    ? raw.feelingHistory
        .filter(
          (rec): rec is FeelingRecord =>
            Boolean(rec) &&
            typeof rec === 'object' &&
            typeof rec.id === 'string' &&
            typeof rec.bookId === 'string' &&
            isReadingFeeling(rec.feeling)
        )
        .map((rec) => ({
          ...rec,
          bookLexile: sanitizeNullableLexile(rec.bookLexile),
          logId: typeof rec.logId === 'string' && rec.logId ? rec.logId : undefined,
        }))
        .slice(0, 60)
    : [];

  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    profile,
    books: mergedBooks,
    trashedBooks,
    permanentlyDeletedBookIds,
    bookTombstoneTimestamps,
    customTopics,
    audioResources: mergedAudio,
    logs,
    deletedLogIds,
    feelingHistory,
  };
}

export function loadState(): LexiScopeState {
  if (typeof window === 'undefined') {
    return createDefaultState();
  }
  try {
    const rawStr = window.localStorage.getItem(STORAGE_KEY);
    if (!rawStr) {
      return createDefaultState();
    }
    const parsed = JSON.parse(rawStr) as Partial<LexiScopeState>;
    return mergeSeedData(parsed);
  } catch {
    return createDefaultState();
  }
}

export function saveState(state: LexiScopeState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // 忽略私密模式或配额异常
  }
}

export function applyThemePreference(theme: ThemePreference): void {
  if (typeof document === 'undefined') return;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  const resolved: 'light' | 'dark' =
    theme === 'light' || theme === 'dark'
      ? theme
      : typeof window !== 'undefined' &&
          typeof window.matchMedia === 'function' &&
          window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light';

  if (theme === 'light' || theme === 'dark') {
    if (meta) meta.content = theme;
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem(COLOR_SCHEME_KEY, theme);
    } catch {
      // ignore
    }
  } else {
    if (meta) meta.content = 'light dark';
    delete document.documentElement.dataset.theme;
    try {
      window.localStorage.removeItem(COLOR_SCHEME_KEY);
    } catch {
      // ignore
    }
  }

  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', resolved === 'dark' ? '#111214' : '#f7f5f0');
}

export function exportStateJson(state: LexiScopeState): string {
  return JSON.stringify(
    {
      ...state,
      exportedAt: new Date().toISOString(),
      app: 'LexiScope',
    },
    null,
    2
  );
}

export function parseAndValidateImportJson(rawText: string): {
  ok: true;
  state: LexiScopeState;
} | {
  ok: false;
  error: string;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: '文件不是合法的 JSON 格式，原有数据未被修改。' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'JSON 根节点必须是对象，原有数据未被修改。' };
  }

  const candidate = parsed as Partial<LexiScopeState>;
  const hasBooks = Array.isArray(candidate.books);
  const hasLogs = Array.isArray(candidate.logs);
  const hasProfile = Boolean(candidate.profile && typeof candidate.profile === 'object');

  if (!hasBooks && !hasLogs && !hasProfile) {
    return { ok: false, error: '未识别到 LexiScope 备份字段（profile / books / logs），已取消导入。' };
  }

  const merged = mergeSeedData(candidate);
  return { ok: true, state: merged };
}

function clampPercent(value: unknown): number {
  if (typeof value !== 'number' || Number.isNaN(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function sanitizeCompletedCount(value: unknown, status: BookStatus): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    const clean = Math.min(99, Math.round(value));
    return status === 'done' ? Math.max(1, clean) : clean;
  }
  return status === 'done' ? 1 : undefined;
}

function sanitizeNumber(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || Number.isNaN(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function sanitizeFloat(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Number(value.toFixed(2))));
}

function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark';
}

function isBookStatus(value: unknown): value is BookStatus {
  return value === 'want' || value === 'reading' || value === 'done' || value === 'dropped';
}

function isReadingFeeling(value: unknown): value is ReadingFeeling {
  return value === 'flow' || value === 'just_right' || value === 'easy' || value === 'hard';
}

function isLexilePrefix(value: unknown): value is LexilePrefix {
  return value === 'NC' || value === 'IG' || value === 'HL';
}

function isLexileSource(value: unknown): value is LexileSource {
  return (
    value === 'official' ||
    value === 'ai_verified' ||
    value === 'open_library' ||
    value === 'estimated' ||
    value === 'manual'
  );
}

function sanitizeNullableLexile(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.max(200, Math.min(1600, Math.round(value)));
  }
  return null;
}

function sanitizeStage(value: unknown, lexile: number | null): Stage {
  if (value === 0 || value === 1 || value === 2 || value === 3) return value;
  if (lexile === null) return 1;
  if (lexile < 490) return 0;
  if (lexile <= 670) return 1;
  if (lexile <= 840) return 2;
  return 3;
}

const VALID_OPTIONAL_PROMPT_FIELDS = new Set<OptionalBookPromptFieldId>([
  'highlightZh',
  'recommendedFormat',
  'stage',
]);

function sanitizeAiPromptConfig(raw: unknown): AiPromptConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const enabledOptionalFields = Array.isArray(obj.enabledOptionalFields)
    ? Array.from(
        new Set(
          obj.enabledOptionalFields.filter(
            (id): id is OptionalBookPromptFieldId =>
              typeof id === 'string' && VALID_OPTIONAL_PROMPT_FIELDS.has(id as OptionalBookPromptFieldId)
          )
        )
      )
    : [];
  const includeAbilityContext = Boolean(obj.includeAbilityContext);
  const extraInstruction =
    typeof obj.extraInstruction === 'string' && obj.extraInstruction.trim()
      ? obj.extraInstruction.trim()
      : undefined;
  const customTemplate =
    typeof obj.customTemplate === 'string' && obj.customTemplate.trim()
      ? obj.customTemplate
      : undefined;

  if (
    enabledOptionalFields.length === 0 &&
    !includeAbilityContext &&
    !extraInstruction &&
    !customTemplate
  ) {
    return undefined;
  }

  return {
    enabledOptionalFields,
    includeAbilityContext,
    ...(extraInstruction ? { extraInstruction } : {}),
    ...(customTemplate ? { customTemplate } : {}),
  };
}

function sanitizeTopics(
  raw: unknown,
  fallback: TopicKey[],
  allowedKeys: Set<string> = VALID_TOPIC_KEYS
): TopicKey[] {
  if (!Array.isArray(raw)) return [...fallback];
  const valid = raw.filter((t): t is TopicKey => typeof t === 'string' && allowedKeys.has(t));
  return valid.length > 0 ? Array.from(new Set(valid)) : [...fallback];
}
