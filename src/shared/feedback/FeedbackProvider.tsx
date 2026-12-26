import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type ReactNode,
} from 'react';
import { createId } from '@/lib/utils/dateUtils';
import {
  advanceFeedback,
  createFeedbackItem,
  createFeedbackQueue,
  enqueueFeedback,
  getActiveFeedbackHost,
  removeFeedback,
  ROOT_FEEDBACK_HOST,
  type FeedbackInput,
  type FeedbackItem,
  type FeedbackQueueState,
} from './feedbackQueue';

export interface FeedbackActionsContextValue {
  notify: (input: FeedbackInput | string) => string;
  toast: (input: FeedbackInput | string) => string;
  dismiss: (id: string) => void;
  clear: () => void;
  executeAction: (id: string) => void;
  pause: () => void;
  resume: () => void;
  registerHost: (hostId: string) => () => void;
}

export interface FeedbackStateContextValue {
  active: FeedbackItem | null;
  activeHost: string;
  items: FeedbackItem[];
}

export interface FeedbackContextValue extends FeedbackStateContextValue, FeedbackActionsContextValue {}

export const FeedbackActionsContext = createContext<FeedbackActionsContextValue | null>(null);
export const FeedbackStateContext = createContext<FeedbackStateContextValue | null>(null);

export function useFeedbackActions(): FeedbackActionsContextValue {
  const context = useContext(FeedbackActionsContext);
  if (!context) throw new Error('useFeedbackActions 必须在 FeedbackProvider 内使用');
  return context;
}

export function useFeedbackState(): FeedbackStateContextValue {
  const context = useContext(FeedbackStateContext);
  if (!context) throw new Error('useFeedbackState 必须在 FeedbackProvider 内使用');
  return context;
}

export function useFeedback(): FeedbackContextValue {
  const state = useContext(FeedbackStateContext);
  const actions = useContext(FeedbackActionsContext);
  if (!state || !actions) throw new Error('useFeedback 必须在 FeedbackProvider 内使用');
  return useMemo<FeedbackContextValue>(
    () => ({
      ...state,
      ...actions,
    }),
    [state, actions]
  );
}

/** 弹窗/阅读器打开时注册为反馈宿主；后注册者在栈顶，反馈只在其内部显示。 */
export function useFeedbackHost(hostId: string, active = true): void {
  const { registerHost } = useFeedbackActions();
  useEffect(() => {
    if (!active) return;
    return registerHost(hostId);
  }, [active, hostId, registerHost]);
}

export function getFeedbackViewportClassName(isRootHost: boolean): string {
  return isRootHost
    ? 'feedback-viewport-root pointer-events-none fixed right-4 z-[90] flex max-w-[calc(100vw-2rem)] justify-end sm:right-6'
    : 'pointer-events-none absolute inset-x-0 top-[max(0.75rem,env(safe-area-inset-top))] z-[90] flex justify-center px-4';
}

export function FeedbackViewport({ hostId = ROOT_FEEDBACK_HOST }: { hostId?: string }) {
  const { active, activeHost } = useFeedbackState();
  const { executeAction, pause, resume } = useFeedbackActions();
  const containerRef = useRef<HTMLDivElement>(null);
  const hoveredRef = useRef(false);
  const focusedRef = useRef(false);

  const claimedActive = active && activeHost === hostId ? active : null;
  const claimedId = claimedActive?.id ?? null;

  useEffect(() => {
    if (!claimedId) {
      hoveredRef.current = false;
      focusedRef.current = false;
      return;
    }
    const raf = window.requestAnimationFrame(() => {
      const el = containerRef.current;
      if (!el) return;
      hoveredRef.current = el.matches(':hover');
      focusedRef.current = el.contains(document.activeElement);
      if (hoveredRef.current || focusedRef.current) pause();
      else resume();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [claimedId, pause, resume]);

  const handleBlur = (event: FocusEvent<HTMLDivElement>) => {
    const related = event.relatedTarget;
    if (related instanceof Node && event.currentTarget.contains(related)) return;
    focusedRef.current = false;
    if (!hoveredRef.current) resume();
  };

  const isRootHost = hostId === ROOT_FEEDBACK_HOST;

  return (
    <div
      ref={containerRef}
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className={getFeedbackViewportClassName(isRootHost)}
      onMouseEnter={() => {
        hoveredRef.current = true;
        if (claimedId) pause();
      }}
      onMouseLeave={() => {
        hoveredRef.current = false;
        if (!focusedRef.current) resume();
      }}
      onFocusCapture={() => {
        focusedRef.current = true;
        if (claimedId) pause();
      }}
      onBlurCapture={handleBlur}
    >
      {claimedActive && (
        <div
          key={claimedActive.id}
          data-tone={claimedActive.tone}
          className="lexi-toast pointer-events-auto flex max-w-full items-center gap-3 rounded-full px-4 py-2.5 text-xs font-medium sm:text-sm"
        >
          <span className="truncate">{claimedActive.message}</span>
          {claimedActive.action && (
            <button
              type="button"
              onClick={() => executeAction(claimedActive.id)}
              className="shrink-0 cursor-pointer font-semibold underline underline-offset-2"
              style={{ color: 'var(--toast-accent)' }}
            >
              {claimedActive.action.label}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function FeedbackProvider({ children }: { children: ReactNode }) {
  const [queue, setQueue] = useState<FeedbackQueueState>(() => createFeedbackQueue());
  const [hostStack, setHostStack] = useState<string[]>([]);
  const queueRef = useRef(queue);
  const hostStackRef = useRef(hostStack);
  const pausedRef = useRef(false);
  const remainingRef = useRef(0);
  const startedAtRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const executedActionsRef = useRef<Set<string>>(new Set());
  queueRef.current = queue;
  hostStackRef.current = hostStack;

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const registerHost = useCallback((hostId: string) => {
    if (!hostStackRef.current.includes(hostId)) {
      const next = [...hostStackRef.current, hostId];
      hostStackRef.current = next;
      setHostStack(next);
    }
    return () => {
      if (!hostStackRef.current.includes(hostId)) return;
      const next = hostStackRef.current.filter((id) => id !== hostId);
      hostStackRef.current = next;
      setHostStack(next);
    };
  }, []);

  const notify = useCallback((input: FeedbackInput | string) => {
    const item = createFeedbackItem(input, createId('feedback'));
    setQueue((prev) => enqueueFeedback(prev, item));
    return item.id;
  }, []);

  const dismiss = useCallback((id: string) => {
    setQueue((prev) => removeFeedback(prev, id));
  }, []);

  const clear = useCallback(() => {
    clearTimer();
    pausedRef.current = false;
    remainingRef.current = 0;
    executedActionsRef.current.clear();
    setQueue(createFeedbackQueue());
  }, [clearTimer]);

  const executeAction = useCallback((id: string) => {
    if (executedActionsRef.current.has(id)) return;
    const current = queueRef.current;
    const target =
      current.active?.id === id ? current.active : current.pending.find((item) => item.id === id);
    if (!target?.action) return;
    executedActionsRef.current.add(id);
    const action = target.action;
    setQueue((prev) => removeFeedback(prev, id));
    action.onAction();
  }, []);

  const pause = useCallback(() => {
    if (pausedRef.current || !queueRef.current.active) return;
    pausedRef.current = true;
    const elapsed = Math.max(0, Date.now() - startedAtRef.current);
    remainingRef.current = Math.max(0, remainingRef.current - elapsed);
    clearTimer();
  }, [clearTimer]);

  const resume = useCallback(() => {
    if (!pausedRef.current) return;
    pausedRef.current = false;
    const active = queueRef.current.active;
    if (!active) return;
    const activeId = active.id;
    const remaining = remainingRef.current;
    if (remaining <= 0) {
      setQueue((prev) => (prev.active?.id === activeId ? advanceFeedback(prev) : prev));
      return;
    }
    startedAtRef.current = Date.now();
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setQueue((prev) => (prev.active?.id === activeId ? advanceFeedback(prev) : prev));
    }, remaining);
  }, []);

  // 当前提示变化时重置自动消失计时；暂停状态随新提示重新评估。
  useEffect(() => {
    clearTimer();
    pausedRef.current = false;
    const active = queue.active;
    if (!active) return;
    const activeId = active.id;
    remainingRef.current = active.durationMs;
    startedAtRef.current = Date.now();
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setQueue((prev) => (prev.active?.id === activeId ? advanceFeedback(prev) : prev));
    }, active.durationMs);
    return clearTimer;
  }, [queue.active?.id, clearTimer]);

  const activeHost = getActiveFeedbackHost(hostStack);
  const items = useMemo<FeedbackItem[]>(
    () => (queue.active ? [queue.active, ...queue.pending] : [...queue.pending]),
    [queue.active, queue.pending]
  );

  const actionsValue = useMemo<FeedbackActionsContextValue>(
    () => ({
      notify,
      toast: notify,
      dismiss,
      clear,
      executeAction,
      pause,
      resume,
      registerHost,
    }),
    [notify, dismiss, clear, executeAction, pause, resume, registerHost]
  );

  const stateValue = useMemo<FeedbackStateContextValue>(
    () => ({
      active: queue.active,
      activeHost,
      items,
    }),
    [queue.active, activeHost, items]
  );

  return (
    <FeedbackActionsContext.Provider value={actionsValue}>
      <FeedbackStateContext.Provider value={stateValue}>
        {children}
        <FeedbackViewport hostId={ROOT_FEEDBACK_HOST} />
      </FeedbackStateContext.Provider>
    </FeedbackActionsContext.Provider>
  );
}
