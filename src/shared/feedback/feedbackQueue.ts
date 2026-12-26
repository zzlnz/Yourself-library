export type FeedbackTone = 'info' | 'success' | 'warning' | 'error';

export interface FeedbackAction {
  label: string;
  onAction: () => void;
}

export interface FeedbackInput {
  message: string;
  tone?: FeedbackTone;
  action?: FeedbackAction;
  durationMs?: number;
}

export interface FeedbackItem {
  id: string;
  message: string;
  tone: FeedbackTone;
  action?: FeedbackAction;
  durationMs: number;
}

export interface FeedbackQueueState {
  active: FeedbackItem | null;
  pending: FeedbackItem[];
}

export const MAX_FEEDBACK_ITEMS = 3;
export const DEFAULT_INFO_DURATION_MS = 2800;
export const DEFAULT_ACTION_DURATION_MS = 6000;
export const ROOT_FEEDBACK_HOST = 'root';

export function createFeedbackQueue(): FeedbackQueueState {
  return { active: null, pending: [] };
}

export function getFeedbackDuration(input: Pick<FeedbackInput, 'action' | 'durationMs'>): number {
  const fallback = input.action ? DEFAULT_ACTION_DURATION_MS : DEFAULT_INFO_DURATION_MS;
  const value = input.durationMs;
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(500, Math.round(value));
}

export function createFeedbackItem(input: FeedbackInput | string, id: string): FeedbackItem {
  const normalized: FeedbackInput = typeof input === 'string' ? { message: input } : input;
  return {
    id,
    message: normalized.message,
    tone: normalized.tone ?? 'info',
    action: normalized.action,
    durationMs: getFeedbackDuration(normalized),
  };
}

export function advanceFeedback(state: FeedbackQueueState): FeedbackQueueState {
  if (!state.active) return state;
  const [next, ...rest] = state.pending;
  return { active: next ?? null, pending: rest };
}

export function removeFeedback(state: FeedbackQueueState, id: string): FeedbackQueueState {
  if (state.active?.id === id) return advanceFeedback(state);
  if (!state.pending.some((item) => item.id === id)) return state;
  return { ...state, pending: state.pending.filter((item) => item.id !== id) };
}

/**
 * 短队列入队规则（active + pending 总数上限 maxItems）：
 * - 带操作的提示（如撤销）优先于普通信息：普通信息正在显示时可被抢占，但原信息保留在后排队列。
 * - 正在显示的带操作提示不会被新提示静默覆盖；新提示进入等待队列。
 * - 队列满时优先挤掉等待中最旧的普通信息，新提示按 FIFO 追加在队尾。
 * - 等待项全是带操作提示时：新带操作提示挤掉等待中最旧的一条，保留最新撤销能力；普通信息直接丢弃。
 * - 容量不足时不挤掉正在显示的带操作提示。
 */
export function enqueueFeedback(
  state: FeedbackQueueState,
  item: FeedbackItem,
  maxItems: number = MAX_FEEDBACK_ITEMS
): FeedbackQueueState {
  const limit = Math.max(1, Math.floor(maxItems));
  const pendingCapacity = limit - 1;

  if (!state.active) {
    if (state.pending.length === 0) return { active: item, pending: [] };
    const combined = [...state.pending, item].slice(0, limit);
    return { active: combined[0], pending: combined.slice(1) };
  }

  const incomingActionable = Boolean(item.action);
  const activeActionable = Boolean(state.active.action);

  if (incomingActionable) {
    if (!activeActionable) {
      const preserved = [state.active, ...state.pending];
      return {
        active: item,
        pending: preserved.slice(0, Math.max(0, pendingCapacity)),
      };
    }

    if (pendingCapacity <= 0) return state;

    const pending = [...state.pending];
    if (pending.length < pendingCapacity) {
      pending.push(item);
      return { active: state.active, pending };
    }

    const nonActionIndex = pending.findIndex((pendingItem) => !pendingItem.action);
    if (nonActionIndex >= 0) {
      pending.splice(nonActionIndex, 1);
    } else {
      pending.shift();
    }
    pending.push(item);
    return { active: state.active, pending };
  }

  if (pendingCapacity <= 0) return state;
  if (state.pending.length < pendingCapacity) {
    return { active: state.active, pending: [...state.pending, item] };
  }

  const nonActionIndex = state.pending.findIndex((pendingItem) => !pendingItem.action);
  if (nonActionIndex < 0) return state;

  const pending = [...state.pending];
  pending.splice(nonActionIndex, 1);
  pending.push(item);
  return { active: state.active, pending };
}

export function getActiveFeedbackHost(
  hostStack: ReadonlyArray<string>,
  rootHostId: string = ROOT_FEEDBACK_HOST
): string {
  return hostStack.length > 0 ? hostStack[hostStack.length - 1] : rootHostId;
}
