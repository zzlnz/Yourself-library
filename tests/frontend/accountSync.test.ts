import { describe, expect, it } from 'vitest';
import {
  getSyncSocketRetryDelay,
  getSyncStatusText,
  reconcileRemoteBroadcast,
  resolveInitialAccountState,
  statesEqual,
} from '@/lib/api/accountSync';
import { createDefaultState, mergeSeedData } from '@/lib/domain/storage';
import type { AccountSyncSnapshot, LexiScopeState } from '@/types/lexiscope';

function withProgress(base: LexiScopeState, progress: number, updatedAt: number): LexiScopeState {
  return {
    ...base,
    books: base.books.map((book, index) =>
      index === 0 ? { ...book, status: 'reading', progressPercent: progress, updatedAt } : book
    ),
  };
}

describe('accountSync', () => {
  it('statesEqual 忽略属性顺序，能识别真实差异', () => {
    const state = createDefaultState();
    expect(statesEqual(state, state)).toBe(true);

    const reordered = Object.fromEntries(Object.entries(state).reverse()) as LexiScopeState;
    expect(statesEqual(state, reordered)).toBe(true);

    const changed = withProgress(state, 40, 5000);
    expect(statesEqual(state, changed)).toBe(false);
  });

  it('首次登录且云端为空：把本机已有进度并入账号并推送', () => {
    const local = withProgress(createDefaultState(), 60, 5000);
    const result = resolveInitialAccountState({
      localState: local,
      remoteState: null,
      lastAccountId: null,
      userId: 'user-a',
    });
    expect(result.nextState).toBe(local);
    expect(result.shouldPush).toBe(true);
  });

  it('首次登录且云端有数据：本机进度与云端智能合并', () => {
    const localBase = createDefaultState();
    const local = {
      ...withProgress(localBase, 65, 5000),
      logs: [{ id: 'log-local', date: '2026-12-18', type: 'reading' as const, durationMinutes: 20, createdAt: 5000 }],
    };
    const remoteBase = createDefaultState();
    const remote: LexiScopeState = {
      ...remoteBase,
      books: remoteBase.books.map((book, index) =>
        index === 1 ? { ...book, status: 'reading', progressPercent: 30, updatedAt: 6000 } : book
      ),
      logs: [{ id: 'log-remote', date: '2026-12-18', type: 'listening' as const, durationMinutes: 15, createdAt: 6000 }],
    };

    const result = resolveInitialAccountState({
      localState: local,
      remoteState: remote,
      lastAccountId: null,
      userId: 'user-a',
    });
    expect(result.shouldPush).toBe(true);
    expect(result.nextState.books[0].progressPercent).toBe(65);
    expect(result.nextState.books[1].progressPercent).toBe(30);
    const logIds = result.nextState.logs.map((log) => log.id);
    expect(logIds).toContain('log-local');
    expect(logIds).toContain('log-remote');
  });

  it('同账号重登且本机与云端一致：无需重复推送', () => {
    const remote = mergeSeedData(withProgress(createDefaultState(), 60, 5000));
    const local = JSON.parse(JSON.stringify(remote)) as LexiScopeState;
    const result = resolveInitialAccountState({
      localState: local,
      remoteState: remote,
      lastAccountId: 'user-a',
      userId: 'user-a',
    });
    expect(result.shouldPush).toBe(false);
    expect(result.nextState.books[0].progressPercent).toBe(60);
  });

  it('切换到其他账号：以该账号云端为准，不把上一账号本机数据并入', () => {
    const localFromUserA = withProgress(createDefaultState(), 80, 9000);
    localFromUserA.logs = [
      { id: 'log-user-a', date: '2026-12-18', type: 'reading', durationMinutes: 30, createdAt: 9000 },
    ];
    const remoteOfUserB = withProgress(createDefaultState(), 20, 3000);

    const result = resolveInitialAccountState({
      localState: localFromUserA,
      remoteState: remoteOfUserB,
      lastAccountId: 'user-a',
      userId: 'user-b',
    });
    expect(result.shouldPush).toBe(false);
    expect(result.nextState.books[0].progressPercent).toBe(20);
    expect(result.nextState.logs).toHaveLength(0);
  });

  it('切换到其他账号且对方云端为空：使用默认状态而非上一账号本机数据', () => {
    const localFromUserA = withProgress(createDefaultState(), 80, 9000);
    localFromUserA.logs = [
      { id: 'log-user-a', date: '2026-12-18', type: 'reading', durationMinutes: 30, createdAt: 9000 },
    ];
    const result = resolveInitialAccountState({
      localState: localFromUserA,
      remoteState: null,
      lastAccountId: 'user-a',
      userId: 'user-b',
    });
    expect(result.shouldPush).toBe(false);
    expect(result.nextState.logs).toHaveLength(0);
    expect(result.nextState.books[0].progressPercent).toBe(0);
  });

  it('WebSocket 重连退避上限 30 秒', () => {
    expect(getSyncSocketRetryDelay(0)).toBe(1000);
    expect(getSyncSocketRetryDelay(1)).toBe(2000);
    expect(getSyncSocketRetryDelay(2)).toBe(4000);
    expect(getSyncSocketRetryDelay(5)).toBe(30_000);
    expect(getSyncSocketRetryDelay(20)).toBe(30_000);
    expect(getSyncSocketRetryDelay(-1)).toBe(1000);
  });

  it('账号同步状态文案', () => {
    const base: AccountSyncSnapshot = {
      user: { id: 'u1', username: 'alice', createdAt: 1 },
      phase: 'synced',
      realtimeConnected: true,
    };
    expect(getSyncStatusText({ ...base, user: null, phase: 'signed-out' })).toBe('未登录');
    expect(getSyncStatusText(base)).toBe('实时同步中');
    expect(getSyncStatusText({ ...base, realtimeConnected: false })).toBe('已同步（重连中）');
    expect(getSyncStatusText({ ...base, phase: 'syncing' })).toBe('正在同步…');
    expect(getSyncStatusText({ ...base, phase: 'connecting' })).toBe('正在连接…');
    expect(getSyncStatusText({ ...base, phase: 'offline', realtimeConnected: false })).toBe('离线，重连中…');
    expect(getSyncStatusText({ ...base, phase: 'error', error: '网络连接失败' })).toBe('网络连接失败');
  });

  it('reconcileRemoteBroadcast：保留未推送的本地改动并将基线更新为远端确认态', () => {
    const baseline = mergeSeedData(withProgress(createDefaultState(), 10, 1000));
    const localChanged = {
      ...baseline,
      logs: [{ id: 'log-local-unsynced', date: '2026-12-20', type: 'reading' as const, durationMinutes: 15, createdAt: 3000 }],
    };
    const remoteChanged = {
      ...baseline,
      logs: [{ id: 'log-remote-new', date: '2026-12-20', type: 'listening' as const, durationMinutes: 10, createdAt: 2500 }],
    };

    // 无本地改动时直接采纳远端
    const clean = reconcileRemoteBroadcast({
      localState: baseline,
      lastSyncedState: baseline,
      remoteState: remoteChanged,
    });
    expect(clean.needsPush).toBe(false);
    expect(clean.nextState).toBe(remoteChanged);
    expect(clean.nextBaseline).toBe(remoteChanged);

    // 有本地未推送改动时合并双方并保持基线为远端态
    const dirty = reconcileRemoteBroadcast({
      localState: localChanged,
      lastSyncedState: baseline,
      remoteState: remoteChanged,
    });
    expect(dirty.needsPush).toBe(true);
    expect(dirty.nextBaseline).toBe(remoteChanged);
    const ids = dirty.nextState.logs.map((l) => l.id);
    expect(ids).toContain('log-local-unsynced');
    expect(ids).toContain('log-remote-new');
  });
});
