import type {
  AudioResource,
  BookItem,
  CustomTopicDef,
  FeelingRecord,
  InputLog,
  LexiScopeState,
} from '../../types/lexiscope';
import { CURRENT_SCHEMA_VERSION, mergeSeedData } from '../domain/storage';

/**
 * 多端双向智能合并（Smart Merge）
 * - logs: 按 id 取并集去重，排除双端墓碑 deletedLogIds
 * - books / audioResources: 按 id 合并，同 id 取 updatedAt 较新态
 * - feelingHistory: 按 id 取并集，保留最近 60 条
 * - profile: 按 updatedAt 取较新态
 *
 * 前端本地合并与后端服务端合并共用此函数，保证两端合并语义一致。
 */
export function mergeLexiScopeStates(local: LexiScopeState, remote: LexiScopeState): LexiScopeState {
  const deletedSet = new Set<string>([...local.deletedLogIds, ...remote.deletedLogIds]);

  // 1. 合并 logs（同一 id 本地优先保留最新体感；若仅远端有体感则保留远端体感）
  const logMap = new Map<string, InputLog>();
  for (const log of remote.logs) {
    if (deletedSet.has(log.id)) continue;
    logMap.set(log.id, log);
  }
  for (const log of local.logs) {
    if (deletedSet.has(log.id)) continue;
    const existing = logMap.get(log.id);
    if (!existing) {
      logMap.set(log.id, log);
      continue;
    }
    const localHasFeeling = log.feeling !== undefined || log.effectiveFactor !== undefined;
    const remoteHasFeeling = existing.feeling !== undefined || existing.effectiveFactor !== undefined;
    if (localHasFeeling || !remoteHasFeeling) {
      logMap.set(log.id, log);
    }
  }
  const mergedLogs = Array.from(logMap.values()).sort((a, b) => b.createdAt - a.createdAt);

  // 2. 合并 books 与 trashedBooks（LWW 按 updatedAt 较新态决定活跃或垃圾箱，并配合墓碑时间戳支持仓库书重装解除旧墓碑）
  const mergedTombstoneTs: Record<string, number> = {};
  const registerTombstone = (id: string, ts?: number) => {
    const normalized = typeof ts === 'number' && Number.isFinite(ts) ? ts : 0;
    if (!(id in mergedTombstoneTs) || normalized > mergedTombstoneTs[id]) {
      mergedTombstoneTs[id] = normalized;
    }
  };
  for (const id of remote.permanentlyDeletedBookIds ?? []) {
    registerTombstone(id, remote.bookTombstoneTimestamps?.[id]);
  }
  for (const id of local.permanentlyDeletedBookIds ?? []) {
    registerTombstone(id, local.bookTombstoneTimestamps?.[id]);
  }

  const bookEntryMap = new Map<string, { book: BookItem; trashed: boolean }>();
  const registerBook = (book: BookItem, trashed: boolean, isLocal: boolean) => {
    const existing = bookEntryMap.get(book.id);
    if (!existing) {
      bookEntryMap.set(book.id, { book, trashed });
      return;
    }
    if (
      book.updatedAt > existing.book.updatedAt ||
      (isLocal && book.updatedAt === existing.book.updatedAt)
    ) {
      bookEntryMap.set(book.id, { book, trashed });
    }
  };
  for (const b of remote.books) registerBook(b, false, false);
  for (const b of remote.trashedBooks ?? []) registerBook(b, true, false);
  for (const b of local.books) registerBook(b, false, true);
  for (const b of local.trashedBooks ?? []) registerBook(b, true, true);

  const mergedActiveBooks: BookItem[] = [];
  const mergedTrashedBooks: BookItem[] = [];
  const activeTombstoneIds = new Set<string>(Object.keys(mergedTombstoneTs));

  for (const [id, { book, trashed }] of bookEntryMap.entries()) {
    if (activeTombstoneIds.has(id)) {
      const ts = mergedTombstoneTs[id];
      const reinstalled = ts > 0 && book.updatedAt > ts;
      if (reinstalled) {
        activeTombstoneIds.delete(id);
        delete mergedTombstoneTs[id];
      } else {
        continue;
      }
    }
    if (trashed) mergedTrashedBooks.push(book);
    else mergedActiveBooks.push(book);
  }

  // 3. 合并 audioResources
  const audioMap = new Map<string, AudioResource>();
  for (const a of remote.audioResources) {
    audioMap.set(a.id, a);
  }
  for (const a of local.audioResources) {
    const existing = audioMap.get(a.id);
    if (!existing || a.updatedAt >= existing.updatedAt) {
      audioMap.set(a.id, a);
    }
  }

  // 4. 合并 feelingHistory（同 id 以 createdAt 较新态为准，相等时本机优先）
  const feelingMap = new Map<string, FeelingRecord>();
  for (const rec of remote.feelingHistory) {
    feelingMap.set(rec.id, rec);
  }
  for (const rec of local.feelingHistory) {
    const existing = feelingMap.get(rec.id);
    if (!existing || rec.createdAt >= existing.createdAt) {
      feelingMap.set(rec.id, rec);
    }
  }
  const mergedFeelings = Array.from(feelingMap.values())
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 60);

  // 4.5 合并 customTopics（按 key 取双端并集，同 key 以 local 优先）
  const customTopicMap = new Map<string, CustomTopicDef>();
  for (const t of remote.customTopics ?? []) {
    if (t?.key) customTopicMap.set(t.key, t);
  }
  for (const t of local.customTopics ?? []) {
    if (t?.key) customTopicMap.set(t.key, t);
  }

  // 5. 合并 profile（取较新）
  const profile =
    local.profile.updatedAt >= remote.profile.updatedAt ? { ...local.profile } : { ...remote.profile };

  return mergeSeedData({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    profile,
    books: mergedActiveBooks,
    trashedBooks: mergedTrashedBooks,
    permanentlyDeletedBookIds: Array.from(activeTombstoneIds),
    bookTombstoneTimestamps: mergedTombstoneTs,
    customTopics: Array.from(customTopicMap.values()),
    audioResources: Array.from(audioMap.values()),
    logs: mergedLogs,
    deletedLogIds: Array.from(deletedSet),
    feelingHistory: mergedFeelings,
  });
}
