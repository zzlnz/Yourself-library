import type { AccountSyncSnapshot, LexiScopeState } from '../types/lexiscope';
import { mergeLexiScopeStates } from './stateMerge';
import { createDefaultState } from './storage';

/** 按键排序的稳定序列化，避免对象属性顺序不同导致误判 */
function stableStringify(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`;
}

export function statesEqual(a: LexiScopeState, b: LexiScopeState): boolean {
  return stableStringify(a) === stableStringify(b);
}

export interface ResolveInitialAccountStateInput {
  localState: LexiScopeState;
  remoteState: LexiScopeState | null;
  lastAccountId: string | null;
  userId: string;
}

export interface ResolveInitialAccountStateResult {
  nextState: LexiScopeState;
  shouldPush: boolean;
}

/**
 * 登录/注册后决定本机状态与账号云端状态如何对齐：
 * - 切换账号（本机上次登录的是其他账号）：以该账号云端为准，绝不把上一账号的本机数据并入新账号
 * - 同账号或本机从未登录过：本机进度与云端智能合并（首次登录即迁移本机进度）
 */
export function resolveInitialAccountState({
  localState,
  remoteState,
  lastAccountId,
  userId,
}: ResolveInitialAccountStateInput): ResolveInitialAccountStateResult {
  const isDifferentAccount = Boolean(lastAccountId && lastAccountId !== userId);

  if (!remoteState) {
    if (isDifferentAccount) {
      return { nextState: createDefaultState(), shouldPush: false };
    }
    return { nextState: localState, shouldPush: true };
  }

  if (isDifferentAccount) {
    return { nextState: remoteState, shouldPush: false };
  }

  const merged = mergeLexiScopeStates(localState, remoteState);
  return { nextState: merged, shouldPush: !statesEqual(merged, remoteState) };
}

/** WebSocket 断线重连退避：1s、2s、4s…最高 30s */
export function getSyncSocketRetryDelay(attempt: number): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  return Math.min(30_000, 1000 * 2 ** safeAttempt);
}

export function getSyncStatusText(snapshot: AccountSyncSnapshot): string {
  if (!snapshot.user) return '未登录';
  switch (snapshot.phase) {
    case 'connecting':
      return '正在连接…';
    case 'syncing':
      return '正在同步…';
    case 'error':
      return snapshot.error || '同步失败';
    case 'offline':
      return '离线，重连中…';
    case 'synced':
      return snapshot.realtimeConnected ? '实时同步中' : '已同步（重连中）';
    default:
      return '未登录';
  }
}
