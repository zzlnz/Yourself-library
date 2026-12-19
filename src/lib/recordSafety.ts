import type { FeelingRecord, InputLog, LexiScopeState, ReadingFeeling } from '../types/lexiscope';

export interface DailyGoalStatus {
  readReached: boolean;
  listenReached: boolean;
  allReached: boolean;
  totalReached: boolean;
  totalGoal: number;
  totalMinutes: number;
  remainingRead: number;
  remainingListen: number;
  remainingTotal: number;
}

/**
 * 今日双项轻目标：
 * - 阅读与听力各自达标才算全部完成（目标为 0 视为该项已满足）
 * - 总量达标但仍有单项未满时，标记 totalReached 而非 allReached
 */
export function computeDailyGoalStatus(
  readingMinutes: number,
  listeningMinutes: number,
  readGoal: number,
  listenGoal: number
): DailyGoalStatus {
  const safeRead = Number.isFinite(readingMinutes) ? Math.max(0, readingMinutes) : 0;
  const safeListen = Number.isFinite(listeningMinutes) ? Math.max(0, listeningMinutes) : 0;
  const safeReadGoal = Number.isFinite(readGoal) ? Math.max(0, readGoal) : 0;
  const safeListenGoal = Number.isFinite(listenGoal) ? Math.max(0, listenGoal) : 0;

  const remainingRead = Math.max(0, safeReadGoal - safeRead);
  const remainingListen = Math.max(0, safeListenGoal - safeListen);
  const readReached = safeReadGoal <= 0 || safeRead >= safeReadGoal;
  const listenReached = safeListenGoal <= 0 || safeListen >= safeListenGoal;
  const totalGoal = safeReadGoal + safeListenGoal;
  const totalMinutes = safeRead + safeListen;

  return {
    readReached,
    listenReached,
    allReached: readReached && listenReached,
    totalReached: totalMinutes >= totalGoal,
    totalGoal,
    totalMinutes,
    remainingRead,
    remainingListen,
    remainingTotal: Math.max(0, totalGoal - totalMinutes),
  };
}

export interface DeletedLogSnapshot {
  log: InputLog;
  index: number;
}

export function captureDeletedLog(state: LexiScopeState, logId: string): DeletedLogSnapshot | null {
  const index = state.logs.findIndex((log) => log.id === logId);
  if (index < 0) return null;
  return { log: { ...state.logs[index] }, index };
}

/** 删除听读记录并写入同步墓碑；返回恢复快照（原日志与原索引） */
export function removeLogWithSnapshot(
  state: LexiScopeState,
  logId: string
): { state: LexiScopeState; snapshot: DeletedLogSnapshot | null } {
  const snapshot = captureDeletedLog(state, logId);
  if (!snapshot) return { state, snapshot: null };

  return {
    state: {
      ...state,
      logs: state.logs.filter((log) => log.id !== logId),
      deletedLogIds: Array.from(new Set([...state.deletedLogIds, logId])),
    },
    snapshot,
  };
}

/** 撤销日志删除：恢复原索引并移除同步墓碑 */
export function restoreLogFromSnapshot(state: LexiScopeState, snapshot: DeletedLogSnapshot): LexiScopeState {
  const exists = state.logs.some((log) => log.id === snapshot.log.id);
  let logs = state.logs;
  if (!exists) {
    const next = [...state.logs];
    const at = Math.max(0, Math.min(snapshot.index, next.length));
    next.splice(at, 0, { ...snapshot.log });
    logs = next;
  }

  return {
    ...state,
    logs,
    deletedLogIds: state.deletedLogIds.filter((id) => id !== snapshot.log.id),
  };
}

export interface FeelingSubmissionInput {
  logIds: string[];
  mediaType: 'reading' | 'listening';
  feeling: ReadingFeeling;
  factor: number;
  date: string;
  bookId: string;
  bookTitle: string;
  bookLexile: number | null;
  now: number;
  recordId: string;
}

export interface FeelingSubmissionResult {
  appliedLogIds: string[];
  logs: InputLog[];
  feelingHistory: FeelingRecord[];
}

/**
 * 体感提交：
 * - 只作用于仍存在的目标日志；没有任何有效日志时不写日志、不写历史
 * - 同一 logId 重复改选时覆盖同一条 feelingHistory，不新增重复历史
 */
export function applyFeelingSubmission(
  logs: InputLog[],
  feelingHistory: FeelingRecord[],
  input: FeelingSubmissionInput
): FeelingSubmissionResult {
  const requested = new Set((input.logIds ?? []).filter((id): id is string => Boolean(id)));
  const appliedLogIds = logs.filter((log) => requested.has(log.id)).map((log) => log.id);
  if (appliedLogIds.length === 0) {
    return { appliedLogIds: [], logs, feelingHistory };
  }

  const appliedSet = new Set(appliedLogIds);
  const nextLogs = logs.map((log) =>
    appliedSet.has(log.id) ? { ...log, feeling: input.feeling, effectiveFactor: input.factor } : log
  );

  const primaryLogId = appliedLogIds[0];
  const existingIndex = feelingHistory.findIndex(
    (rec) => rec.logId === primaryLogId && rec.mediaType === input.mediaType
  );
  const nextRecord: FeelingRecord = {
    id: existingIndex >= 0 ? feelingHistory[existingIndex].id : input.recordId,
    date: input.date,
    feeling: input.feeling,
    mediaType: input.mediaType,
    bookId: input.bookId,
    bookTitle: input.bookTitle,
    bookLexile: input.bookLexile,
    logId: primaryLogId,
    createdAt: input.now,
  };

  let nextHistory: FeelingRecord[];
  if (existingIndex >= 0) {
    nextHistory = [...feelingHistory];
    nextHistory[existingIndex] = nextRecord;
    nextHistory = nextHistory.slice(0, 60);
  } else {
    nextHistory = [nextRecord, ...feelingHistory].slice(0, 60);
  }

  return { appliedLogIds, logs: nextLogs, feelingHistory: nextHistory };
}
