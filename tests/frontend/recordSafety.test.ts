import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultState, mergeSeedData } from '@/lib/domain/storage';
import {
  applyFeelingSubmission,
  computeDailyGoalStatus,
  removeLogWithSnapshot,
  restoreLogFromSnapshot,
} from '@/lib/domain/recordSafety';
import { clearBookPageSnapshots, restoreBookPageSnapshots } from '@/lib/media/pdfReaderState';
import type { InputLog, LexiScopeState } from '@/types/lexiscope';

function makeLog(id: string, overrides: Partial<InputLog> = {}): InputLog {
  return {
    id,
    date: '2026-12-19',
    type: 'reading',
    durationMinutes: 20,
    titleSnapshot: `日志 ${id}`,
    createdAt: 1,
    ...overrides,
  };
}

function makeStateWithLogs(logs: InputLog[]): LexiScopeState {
  return { ...createDefaultState(), logs };
}

function createMemoryStorage(initial: Record<string, string>) {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    dump: () => Object.fromEntries(store.entries()),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('S3 记录、感受、目标与撤销闭环', () => {
  it('双项达标：阅读与听力各自达标才算全部完成，目标为 0 视为满足', () => {
    const partial = computeDailyGoalStatus(10, 0, 20, 10);
    expect(partial.readReached).toBe(false);
    expect(partial.listenReached).toBe(false);
    expect(partial.allReached).toBe(false);
    expect(partial.totalReached).toBe(false);
    expect(partial.remainingRead).toBe(10);
    expect(partial.remainingListen).toBe(10);
    expect(partial.remainingTotal).toBe(20);

    const totalOnly = computeDailyGoalStatus(40, 0, 20, 10);
    expect(totalOnly.totalReached).toBe(true);
    expect(totalOnly.allReached).toBe(false);
    expect(totalOnly.remainingRead).toBe(0);
    expect(totalOnly.remainingListen).toBe(10);

    const both = computeDailyGoalStatus(20, 10, 20, 10);
    expect(both.allReached).toBe(true);
    expect(both.totalReached).toBe(true);

    const zeroGoals = computeDailyGoalStatus(0, 0, 0, 0);
    expect(zeroGoals.readReached).toBe(true);
    expect(zeroGoals.listenReached).toBe(true);
    expect(zeroGoals.allReached).toBe(true);

    const zeroReadGoal = computeDailyGoalStatus(0, 5, 0, 10);
    expect(zeroReadGoal.readReached).toBe(true);
    expect(zeroReadGoal.listenReached).toBe(false);
    expect(zeroReadGoal.allReached).toBe(false);
    expect(zeroReadGoal.remainingListen).toBe(5);
  });

  it('删除日志写入墓碑，撤销恢复原索引并移除墓碑，不影响其他日志', () => {
    const base = makeStateWithLogs([makeLog('l1'), makeLog('l2'), makeLog('l3')]);
    const first = removeLogWithSnapshot(base, 'l2');
    expect(first.snapshot).not.toBeNull();
    expect(first.state.logs.map((l) => l.id)).toEqual(['l1', 'l3']);
    expect(first.state.deletedLogIds).toEqual(['l2']);

    const restored = restoreLogFromSnapshot(first.state, first.snapshot!);
    expect(restored.logs.map((l) => l.id)).toEqual(['l1', 'l2', 'l3']);
    expect(restored.deletedLogIds).toEqual([]);

    const missing = removeLogWithSnapshot(base, 'not-exist');
    expect(missing.snapshot).toBeNull();
    expect(missing.state).toBe(base);
  });

  it('连续快速记录两笔：撤销第一笔只恢复/删除对应那一笔', () => {
    const base = makeStateWithLogs([makeLog('l1'), makeLog('l2')]);
    const first = removeLogWithSnapshot(base, 'l1');
    expect(first.state.logs.map((l) => l.id)).toEqual(['l2']);
    // 撤销第一笔删除后，第二笔仍在
    const restored = restoreLogFromSnapshot(first.state, first.snapshot!);
    expect(restored.logs.map((l) => l.id)).toEqual(['l1', 'l2']);
  });

  it('体感提交按 logIds 更新：无有效日志不写入，重复改选覆盖同一条 feelingHistory', () => {
    const l1 = makeLog('l1');
    const l2 = makeLog('l2');
    const baseInput = {
      logIds: ['l1'],
      mediaType: 'reading' as const,
      feeling: 'flow' as const,
      factor: 1.15,
      date: '2026-12-19',
      bookId: 'book-1',
      bookTitle: 'Test Book',
      bookLexile: 600,
      now: 1000,
      recordId: 'feel-1',
    };

    const noLog = applyFeelingSubmission([], [], baseInput);
    expect(noLog.appliedLogIds).toEqual([]);
    expect(noLog.logs).toEqual([]);
    expect(noLog.feelingHistory).toEqual([]);

    const missingLog = applyFeelingSubmission([l1], [], { ...baseInput, logIds: ['missing'] });
    expect(missingLog.appliedLogIds).toEqual([]);
    expect(missingLog.feelingHistory).toEqual([]);

    const first = applyFeelingSubmission([l1, l2], [], baseInput);
    expect(first.appliedLogIds).toEqual(['l1']);
    expect(first.logs[0].feeling).toBe('flow');
    expect(first.logs[0].effectiveFactor).toBe(1.15);
    expect(first.logs[1].feeling).toBeUndefined();
    expect(first.feelingHistory).toHaveLength(1);
    expect(first.feelingHistory[0].logId).toBe('l1');
    expect(first.feelingHistory[0].mediaType).toBe('reading');

    const changed = applyFeelingSubmission(first.logs, first.feelingHistory, {
      ...baseInput,
      feeling: 'just_right',
      factor: 1,
      now: 2000,
      recordId: 'feel-new-id',
    });
    expect(changed.feelingHistory).toHaveLength(1);
    expect(changed.feelingHistory[0].id).toBe('feel-1');
    expect(changed.feelingHistory[0].feeling).toBe('just_right');
    expect(changed.logs[0].effectiveFactor).toBe(1);
    expect(changed.logs.find((l) => l.id === 'l2')?.feeling).toBeUndefined();

    const multiLogs = applyFeelingSubmission(first.logs, first.feelingHistory, {
      ...baseInput,
      logIds: ['l1', 'l2'],
      mediaType: 'listening',
      feeling: 'hard',
      factor: 0.4,
      now: 3000,
      recordId: 'feel-listen-1',
      bookId: 'audio-1',
      bookTitle: 'Audio',
    });
    expect(multiLogs.appliedLogIds).toEqual(['l1', 'l2']);
    expect(multiLogs.logs.every((l) => l.feeling === 'hard' && l.effectiveFactor === 0.4)).toBe(true);
    // l1 的阅读历史覆盖更新，新增一条听力历史
    expect(multiLogs.feelingHistory).toHaveLength(2);
    expect(multiLogs.feelingHistory.filter((r) => r.logId === 'l1')).toHaveLength(2);
    expect(multiLogs.feelingHistory[0].id).toBe('feel-listen-1');
  });

  it('存储清洗保留 feelingHistory 的可选 logId', () => {
    const base = createDefaultState();
    base.feelingHistory = [
      {
        id: 'feel-1',
        date: '2026-12-19',
        feeling: 'flow',
        mediaType: 'reading',
        bookId: 'book-1',
        bookTitle: 'Test Book',
        bookLexile: 600,
        logId: 'log-1',
        createdAt: 100,
      },
    ];
    const merged = mergeSeedData(base);
    expect(merged.feelingHistory[0].logId).toBe('log-1');
  });

  it('手动改进度清理页码快照并可撤销恢复，且不影响其他书的快照', () => {
    const persisted = JSON.stringify({ currentPage: 7, bookmarks: [3] });
    const legacy = JSON.stringify({
      'book-1': { page: 5, updatedAt: 123 },
      'book-2': { page: 2, updatedAt: 456 },
    });
    const storage = createMemoryStorage({
      'pdf_reader:book-1': persisted,
      'lexiscope:reader-positions:v1': legacy,
    });
    vi.stubGlobal('window', { localStorage: storage });

    const backup = clearBookPageSnapshots('book-1');
    expect(backup.persistedRaw).toBe(persisted);
    expect(backup.legacyPage).toBe(5);
    expect(storage.getItem('pdf_reader:book-1')).toBeNull();
    const afterClear = JSON.parse(storage.getItem('lexiscope:reader-positions:v1') ?? '{}');
    expect(afterClear['book-1']).toBeUndefined();
    expect(afterClear['book-2']).toEqual({ page: 2, updatedAt: 456 });

    restoreBookPageSnapshots('book-1', backup);
    expect(storage.getItem('pdf_reader:book-1')).toBe(persisted);
    const afterRestore = JSON.parse(storage.getItem('lexiscope:reader-positions:v1') ?? '{}');
    expect(afterRestore['book-1'].page).toBe(5);
    expect(afterRestore['book-2']).toEqual({ page: 2, updatedAt: 456 });
  });
});
