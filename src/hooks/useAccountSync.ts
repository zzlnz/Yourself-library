import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import type { FeedbackInput } from '@/shared/feedback/feedbackQueue';
import {
  getSyncSocketRetryDelay,
  reconcileRemoteBroadcast,
  resolveInitialAccountState,
  statesEqual,
} from '@/lib/api/accountSync';
import { mergeLexiScopeStates } from '@/lib/api/stateMerge';
import { mergeSeedData, saveState } from '@/lib/domain/storage';
import {
  SyncApiError,
  clearSession,
  createWsTicket,
  fetchRemoteState,
  getDeviceId,
  getSyncApiBaseUrl,
  loadLastAccountId,
  loadSession,
  loginAccount,
  logoutAccount,
  pushRemoteState,
  registerAccount,
  saveLastAccountId,
  toWebSocketUrl,
} from '@/lib/api/syncApi';
import type {
  AccountSession,
  AccountSyncPhase,
  AccountSyncSnapshot,
  LexiScopeState,
} from '@/types/lexiscope';

const AUTO_PUSH_DEBOUNCE_MS = 1000;
const HEARTBEAT_INTERVAL_MS = 25_000;

export interface SyncActionResult {
  ok: boolean;
  error?: string;
}

interface UseAccountSyncOptions {
  state: LexiScopeState;
  setState: Dispatch<SetStateAction<LexiScopeState>>;
  notify: (input: FeedbackInput | string) => unknown;
}

export interface UseAccountSyncResult {
  snapshot: AccountSyncSnapshot;
  isSyncing: boolean;
  login: (username: string, password: string) => Promise<SyncActionResult>;
  register: (username: string, password: string) => Promise<SyncActionResult>;
  logout: () => Promise<void>;
  syncNow: (overrideState?: LexiScopeState) => Promise<SyncActionResult>;
}

interface StateBroadcastMessage {
  type?: string;
  revision?: number;
  updatedAt?: number;
  state?: LexiScopeState;
  originDeviceId?: string | null;
}

/**
 * 账号登录与实时同步编排：
 * - 登录后拉取云端并按「首登迁移 / 切换账号隔离」规则对齐本机状态
 * - 本地改动防抖 1 秒自动推送；服务端合并结果通过 WebSocket 实时推送给其他设备
 * - 断线指数退避重连，重连后 reconcile 拉取合并并补推离线改动
 */
export function useAccountSync({
  state,
  setState,
  notify,
}: UseAccountSyncOptions): UseAccountSyncResult {
  const [session, setSession] = useState<AccountSession | null>(() => loadSession());
  const [phase, setPhase] = useState<AccountSyncPhase>(() =>
    loadSession() ? 'connecting' : 'signed-out'
  );
  const [realtimeConnected, setRealtimeConnected] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);

  const stateRef = useRef(state);
  const setStateRef = useRef(setState);
  const notifyRef = useRef(notify);
  const sessionRef = useRef(session);
  const phaseRef = useRef(phase);
  const realtimeConnectedRef = useRef(realtimeConnected);
  const lastSyncedStateRef = useRef<LexiScopeState | null>(null);
  const lastRevisionRef = useRef(0);
  const syncReadyRef = useRef(false);
  const syncRunIdRef = useRef(0);
  const deviceIdRef = useRef<string>('');
  const wsRef = useRef<WebSocket | null>(null);
  const wsGenerationRef = useRef(0);
  const connectSocketRef = useRef<() => Promise<void>>(async () => {});
  const reconnectAttemptRef = useRef(0);
  const reconnectTimerRef = useRef<number | null>(null);
  const heartbeatTimerRef = useRef<number | null>(null);
  const pushTimerRef = useRef<number | null>(null);
  const pushInFlightRef = useRef<Promise<SyncActionResult> | null>(null);
  const queuedPushStateRef = useRef<LexiScopeState | null>(null);
  const queuedPushResolversRef = useRef<Array<(result: SyncActionResult) => void>>([]);

  stateRef.current = state;
  setStateRef.current = setState;
  notifyRef.current = notify;
  sessionRef.current = session;
  phaseRef.current = phase;
  realtimeConnectedRef.current = realtimeConnected;

  const flushQueuedResolvers = useCallback((result: SyncActionResult) => {
    const resolvers = queuedPushResolversRef.current;
    if (resolvers.length === 0) return;
    queuedPushResolversRef.current = [];
    for (const resolve of resolvers) resolve(result);
  }, []);

  /**
   * 应用页面状态并显式记录服务端已确认基线：
   * - baselineState 必须为服务端确认态（而不是未推送的本地合并态），以便自动推送正确识别脏数据
   */
  const applyStateWithBaseline = useCallback(
    (nextState: LexiScopeState, baselineState: LexiScopeState) => {
      if (statesEqual(stateRef.current, nextState)) {
        lastSyncedStateRef.current = statesEqual(stateRef.current, baselineState)
          ? stateRef.current
          : baselineState;
        return;
      }
      lastSyncedStateRef.current = baselineState;
      stateRef.current = nextState;
      setStateRef.current(nextState);
    },
    []
  );

  /** 应用与服务端一致的状态：记录基准引用，自动推送 effect 据此跳过回环 */
  const applySyncedState = useCallback(
    (nextState: LexiScopeState) => {
      applyStateWithBaseline(nextState, nextState);
    },
    [applyStateWithBaseline]
  );

  const clearTimers = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (heartbeatTimerRef.current !== null) {
      window.clearInterval(heartbeatTimerRef.current);
      heartbeatTimerRef.current = null;
    }
    if (pushTimerRef.current !== null) {
      window.clearTimeout(pushTimerRef.current);
      pushTimerRef.current = null;
    }
  }, []);

  const stopSocket = useCallback(() => {
    wsGenerationRef.current += 1;
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (heartbeatTimerRef.current !== null) {
      window.clearInterval(heartbeatTimerRef.current);
      heartbeatTimerRef.current = null;
    }
    const ws = wsRef.current;
    wsRef.current = null;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
    setRealtimeConnected(false);
  }, []);

  const handleAuthExpired = useCallback(
    (message = '登录已过期，请重新登录') => {
      syncRunIdRef.current += 1;
      stopSocket();
      clearTimers();
      syncReadyRef.current = false;
      lastSyncedStateRef.current = null;
      lastRevisionRef.current = 0;
      queuedPushStateRef.current = null;
      flushQueuedResolvers({ ok: false, error: message });
      clearSession();
      sessionRef.current = null;
      setSession(null);
      setPhase('signed-out');
      setError(undefined);
      notifyRef.current({ message, tone: 'error' });
    },
    [clearTimers, flushQueuedResolvers, stopSocket]
  );

  const scheduleReconnect = useCallback(() => {
    if (!sessionRef.current) return;
    if (reconnectTimerRef.current !== null) return;
    const delay = getSyncSocketRetryDelay(reconnectAttemptRef.current);
    reconnectAttemptRef.current += 1;
    reconnectTimerRef.current = window.setTimeout(() => {
      reconnectTimerRef.current = null;
      void connectSocketRef.current();
    }, delay);
  }, []);

  const doPush = useCallback(
    async (targetState: LexiScopeState): Promise<SyncActionResult> => {
      const activeSession = sessionRef.current;
      if (!activeSession) return { ok: false, error: '请先登录账号' };
      if (pushInFlightRef.current) {
        queuedPushStateRef.current = targetState;
        return new Promise<SyncActionResult>((resolve) => {
          queuedPushResolversRef.current.push(resolve);
        });
      }

      const run = async (): Promise<SyncActionResult> => {
        setPhase('syncing');
        try {
          const result = await pushRemoteState(targetState, deviceIdRef.current);
          if (sessionRef.current?.user.id !== activeSession.user.id) {
            return { ok: false, error: '登录状态已变更' };
          }
          lastRevisionRef.current = Math.max(lastRevisionRef.current, result.revision);
          setLastSyncedAt(result.updatedAt || Date.now());
          setError(undefined);
          setPhase('synced');

          // 推送在途期间本机又有新改动：基线保持为服务端已确认态，并合并最新改动排队补推
          if (!statesEqual(stateRef.current, targetState)) {
            const mergedWithLatest = mergeLexiScopeStates(stateRef.current, result.state);
            applyStateWithBaseline(mergedWithLatest, result.state);
            queuedPushStateRef.current = mergedWithLatest;
          } else {
            applySyncedState(result.state);
          }
          return { ok: true };
        } catch (err) {
          if (err instanceof SyncApiError && err.status === 401) {
            handleAuthExpired(err.message);
            return { ok: false, error: err.message };
          }
          const message = err instanceof Error ? err.message : '同步失败，请稍后重试';
          setError(message);
          setPhase(realtimeConnectedRef.current ? 'error' : 'offline');
          return { ok: false, error: message };
        }
      };

      const promise = run().finally(() => {
        pushInFlightRef.current = null;
        const queued = queuedPushStateRef.current;
        queuedPushStateRef.current = null;
        const waitingResolvers = queuedPushResolversRef.current;
        queuedPushResolversRef.current = [];

        if (queued && sessionRef.current) {
          void doPush(queued).then((nextResult) => {
            for (const resolve of waitingResolvers) resolve(nextResult);
          });
        } else if (waitingResolvers.length > 0) {
          const fallback: SyncActionResult = { ok: false, error: '已退出登录' };
          for (const resolve of waitingResolvers) resolve(fallback);
        }
      });
      pushInFlightRef.current = promise;
      return promise;
    },
    [applyStateWithBaseline, applySyncedState, handleAuthExpired]
  );

  const reconcile = useCallback(async () => {
    const activeSession = sessionRef.current;
    if (!activeSession) return;
    try {
      const remote = await fetchRemoteState();
      if (sessionRef.current?.user.id !== activeSession.user.id) return;
      const local = stateRef.current;
      const normalizedRemote = remote.state ? mergeSeedData(remote.state) : null;

      if (lastSyncedStateRef.current === null) {
        // 本会话尚未成功同步过（如启动时断网）：严格遵循首登迁移 / 切换账号隔离规则
        const { nextState, shouldPush } = resolveInitialAccountState({
          localState: local,
          remoteState: normalizedRemote,
          lastAccountId: loadLastAccountId(),
          userId: activeSession.user.id,
        });
        saveLastAccountId(activeSession.user.id);
        lastRevisionRef.current = remote.revision;
        if (remote.updatedAt) setLastSyncedAt(remote.updatedAt);
        if (normalizedRemote) {
          applyStateWithBaseline(nextState, normalizedRemote);
        } else {
          applySyncedState(nextState);
        }
        syncReadyRef.current = true;
        if (shouldPush) {
          await doPush(nextState);
        } else if (phaseRef.current !== 'syncing') {
          setPhase('synced');
        }
        return;
      }

      if (normalizedRemote && remote.revision > lastRevisionRef.current) {
        lastRevisionRef.current = remote.revision;
        if (remote.updatedAt) setLastSyncedAt(remote.updatedAt);
        const aligned = reconcileRemoteBroadcast({
          localState: local,
          lastSyncedState: lastSyncedStateRef.current,
          remoteState: normalizedRemote,
        });
        applyStateWithBaseline(aligned.nextState, aligned.nextBaseline);
        if (aligned.needsPush) {
          await doPush(aligned.nextState);
        }
      } else if (!statesEqual(local, lastSyncedStateRef.current)) {
        // 本机离线期间有改动，补推
        await doPush(local);
      }
      if (phaseRef.current === 'offline') setPhase('synced');
    } catch (err) {
      if (err instanceof SyncApiError && err.status === 401) {
        handleAuthExpired(err.message);
      }
    }
  }, [applyStateWithBaseline, applySyncedState, doPush, handleAuthExpired]);

  const connectSocket = useCallback(async () => {
    if (!sessionRef.current) return;
    const apiBase = getSyncApiBaseUrl();
    if (!apiBase) return;
    stopSocket();
    const generation = wsGenerationRef.current;
    try {
      const { ticket } = await createWsTicket();
      if (generation !== wsGenerationRef.current || !sessionRef.current) return;
      const ws = new WebSocket(
        toWebSocketUrl(apiBase, `/api/sync/ws?ticket=${encodeURIComponent(ticket)}`)
      );
      wsRef.current = ws;
      ws.onopen = () => {
        if (generation !== wsGenerationRef.current) return;
        reconnectAttemptRef.current = 0;
        setRealtimeConnected(true);
        setPhase((prev) => (prev === 'offline' || prev === 'connecting' ? 'synced' : prev));
        heartbeatTimerRef.current = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            try {
              ws.send(JSON.stringify({ type: 'ping' }));
            } catch {
              // ignore
            }
          }
        }, HEARTBEAT_INTERVAL_MS);
        void reconcile();
      };
      ws.onmessage = (event) => {
        if (generation !== wsGenerationRef.current) return;
        if (!syncReadyRef.current) return;
        try {
          const msg = JSON.parse(String(event.data)) as StateBroadcastMessage;
          if (msg.type !== 'state' || typeof msg.revision !== 'number' || !msg.state) return;
          if (msg.originDeviceId && msg.originDeviceId === deviceIdRef.current) return;
          if (msg.revision <= lastRevisionRef.current) return;
          lastRevisionRef.current = msg.revision;
          if (typeof msg.updatedAt === 'number') setLastSyncedAt(msg.updatedAt);
          const normalizedRemote = mergeSeedData(msg.state);
          const aligned = reconcileRemoteBroadcast({
            localState: stateRef.current,
            lastSyncedState: lastSyncedStateRef.current,
            remoteState: normalizedRemote,
          });
          applyStateWithBaseline(aligned.nextState, aligned.nextBaseline);
          setError(undefined);
          setPhase('synced');
        } catch {
          // 忽略无法解析的消息
        }
      };
      ws.onclose = () => {
        if (generation !== wsGenerationRef.current) return;
        wsRef.current = null;
        setRealtimeConnected(false);
        if (heartbeatTimerRef.current !== null) {
          window.clearInterval(heartbeatTimerRef.current);
          heartbeatTimerRef.current = null;
        }
        if (!sessionRef.current) return;
        setPhase((prev) => (prev === 'synced' || prev === 'connecting' ? 'offline' : prev));
        scheduleReconnect();
      };
      ws.onerror = () => {
        try {
          ws.close();
        } catch {
          // ignore
        }
      };
    } catch (err) {
      if (generation !== wsGenerationRef.current) return;
      if (err instanceof SyncApiError && err.status === 401) {
        handleAuthExpired(err.message);
        return;
      }
      setRealtimeConnected(false);
      scheduleReconnect();
    }
  }, [applyStateWithBaseline, handleAuthExpired, reconcile, scheduleReconnect, stopSocket]);
  connectSocketRef.current = connectSocket;

  const runInitialSync = useCallback(
    async (userId: string): Promise<SyncActionResult> => {
      const runId = syncRunIdRef.current + 1;
      syncRunIdRef.current = runId;
      syncReadyRef.current = false;
      setPhase('connecting');
      setError(undefined);
      try {
        const remote = await fetchRemoteState();
        if (runId !== syncRunIdRef.current) return { ok: false, error: '同步已取消' };
        const local = stateRef.current;
        const normalizedRemote = remote.state ? mergeSeedData(remote.state) : null;
        const { nextState, shouldPush } = resolveInitialAccountState({
          localState: local,
          remoteState: normalizedRemote,
          lastAccountId: loadLastAccountId(),
          userId,
        });
        saveLastAccountId(userId);
        lastRevisionRef.current = remote.revision;
        if (remote.updatedAt) setLastSyncedAt(remote.updatedAt);
        if (normalizedRemote) {
          applyStateWithBaseline(nextState, normalizedRemote);
        } else {
          applySyncedState(nextState);
        }
        syncReadyRef.current = true;
        if (shouldPush) {
          const pushResult = await doPush(nextState);
          if (runId === syncRunIdRef.current && sessionRef.current) {
            void connectSocketRef.current();
          }
          return pushResult;
        }
        setPhase('synced');
        if (runId === syncRunIdRef.current && sessionRef.current) {
          void connectSocketRef.current();
        }
        return { ok: true };
      } catch (err) {
        if (runId !== syncRunIdRef.current) return { ok: false, error: '同步已取消' };
        if (err instanceof SyncApiError && err.status === 401) {
          handleAuthExpired(err.message);
          return { ok: false, error: err.message };
        }
        const message = err instanceof Error ? err.message : '连接同步服务失败';
        setError(message);
        setPhase('offline');
        lastSyncedStateRef.current = null;
        // 网络恢复后由 WebSocket 连接触发的 reconcile 完成首次对齐与补推
        if (sessionRef.current) {
          void connectSocketRef.current();
        }
        return { ok: false, error: message };
      }
    },
    [applyStateWithBaseline, applySyncedState, doPush, handleAuthExpired]
  );

  const performAuth = useCallback(
    async (mode: 'login' | 'register', username: string, password: string): Promise<SyncActionResult> => {
      const trimmed = username.trim();
      if (!trimmed || !password) return { ok: false, error: '请输入用户名和密码' };
      stopSocket();
      clearTimers();
      setPhase('connecting');
      setError(undefined);
      try {
        const nextSession =
          mode === 'register'
            ? await registerAccount(trimmed, password)
            : await loginAccount(trimmed, password);
        sessionRef.current = nextSession;
        setSession(nextSession);
        lastSyncedStateRef.current = null;
        lastRevisionRef.current = 0;
        const syncResult = await runInitialSync(nextSession.user.id);
        if (syncResult.ok) {
          saveState(stateRef.current);
          notifyRef.current({
            message:
              mode === 'register'
                ? `已注册并登录：${nextSession.user.username}`
                : `已登录：${nextSession.user.username}`,
            tone: 'success',
          });
        } else {
          notifyRef.current({
            message: `已登录 ${nextSession.user.username}，当前离线，网络恢复后将自动同步`,
            tone: 'info',
          });
        }
        return { ok: true };
      } catch (err) {
        const message = err instanceof Error ? err.message : '登录失败，请稍后重试';
        setError(message);
        setPhase(sessionRef.current ? 'synced' : 'signed-out');
        return { ok: false, error: message };
      }
    },
    [clearTimers, runInitialSync, stopSocket]
  );

  const login = useCallback(
    (username: string, password: string) => performAuth('login', username, password),
    [performAuth]
  );

  const register = useCallback(
    (username: string, password: string) => performAuth('register', username, password),
    [performAuth]
  );

  const logout = useCallback(async () => {
    syncRunIdRef.current += 1;
    stopSocket();
    clearTimers();
    syncReadyRef.current = false;
    lastSyncedStateRef.current = null;
    lastRevisionRef.current = 0;
    queuedPushStateRef.current = null;
    flushQueuedResolvers({ ok: false, error: '已退出登录' });
    sessionRef.current = null;
    setSession(null);
    setPhase('signed-out');
    setError(undefined);
    setLastSyncedAt(undefined);
    await logoutAccount();
    notifyRef.current({ message: '已退出登录，本机数据保留', tone: 'info' });
  }, [clearTimers, flushQueuedResolvers, stopSocket]);

  const syncNow = useCallback(
    async (overrideState?: LexiScopeState): Promise<SyncActionResult> => {
      const activeSession = sessionRef.current;
      if (!activeSession) return { ok: false, error: '请先登录账号' };
      if (!syncReadyRef.current) {
        if (!overrideState) {
          return runInitialSync(activeSession.user.id);
        }
        if (loadLastAccountId() !== activeSession.user.id) {
          const initialResult = await runInitialSync(activeSession.user.id);
          if (!initialResult.ok) return initialResult;
          const merged = mergeLexiScopeStates(overrideState, stateRef.current);
          stateRef.current = merged;
          setStateRef.current(merged);
          return doPush(merged);
        }
        stateRef.current = overrideState;
        syncReadyRef.current = true;
        return doPush(overrideState);
      }
      if (overrideState) stateRef.current = overrideState;
      return doPush(overrideState ?? stateRef.current);
    },
    [doPush, runInitialSync]
  );

  // 本地改动防抖自动推送
  useEffect(() => {
    if (!session || !syncReadyRef.current) return;
    if (state === lastSyncedStateRef.current) return;
    if (lastSyncedStateRef.current !== null && statesEqual(state, lastSyncedStateRef.current)) {
      lastSyncedStateRef.current = state;
      return;
    }
    const timer = window.setTimeout(() => {
      if (pushTimerRef.current === timer) pushTimerRef.current = null;
      if (!sessionRef.current || !syncReadyRef.current) return;
      void doPush(stateRef.current);
    }, AUTO_PUSH_DEBOUNCE_MS);
    pushTimerRef.current = timer;
    return () => {
      window.clearTimeout(timer);
      if (pushTimerRef.current === timer) pushTimerRef.current = null;
    };
  }, [state, session, doPush]);

  // 启动恢复会话
  useEffect(() => {
    deviceIdRef.current = getDeviceId();
    const initialSession = loadSession();
    if (initialSession) {
      sessionRef.current = initialSession;
      setSession(initialSession);
      void runInitialSync(initialSession.user.id);
    } else {
      setPhase('signed-out');
    }
    return () => {
      syncRunIdRef.current += 1;
      stopSocket();
      clearTimers();
    };
    // 仅挂载时执行一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 页面隐藏时立即补推；回到前台/网络恢复时重连
  useEffect(() => {
    const flushPendingPush = () => {
      if (pushTimerRef.current === null) return;
      window.clearTimeout(pushTimerRef.current);
      pushTimerRef.current = null;
      if (
        sessionRef.current &&
        syncReadyRef.current &&
        lastSyncedStateRef.current !== null &&
        !statesEqual(stateRef.current, lastSyncedStateRef.current)
      ) {
        void doPush(stateRef.current);
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushPendingPush();
        return;
      }
      if (!sessionRef.current) return;
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) return;
      reconnectAttemptRef.current = 0;
      void connectSocketRef.current();
    };

    const onOnline = () => {
      if (!sessionRef.current) return;
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) return;
      reconnectAttemptRef.current = 0;
      void connectSocketRef.current();
    };

    const onStorage = (e: StorageEvent) => {
      if (e.key !== 'lexiscope:session') return;
      const next = loadSession();
      const prevUserId = sessionRef.current?.user.id ?? null;
      if (!next) {
        if (!prevUserId) return;
        syncRunIdRef.current += 1;
        stopSocket();
        clearTimers();
        syncReadyRef.current = false;
        lastSyncedStateRef.current = null;
        lastRevisionRef.current = 0;
        queuedPushStateRef.current = null;
        flushQueuedResolvers({ ok: false, error: '已退出登录' });
        sessionRef.current = null;
        setSession(null);
        setPhase('signed-out');
        setError(undefined);
        setLastSyncedAt(undefined);
        return;
      }
      sessionRef.current = next;
      setSession(next);
      if (next.user.id !== prevUserId) {
        stopSocket();
        clearTimers();
        lastSyncedStateRef.current = null;
        lastRevisionRef.current = 0;
        queuedPushStateRef.current = null;
        flushQueuedResolvers({ ok: false, error: '登录状态已变更' });
        void runInitialSync(next.user.id);
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('online', onOnline);
    window.addEventListener('storage', onStorage);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('storage', onStorage);
    };
  }, [clearTimers, doPush, flushQueuedResolvers, runInitialSync, stopSocket]);

  const snapshot = useMemo<AccountSyncSnapshot>(
    () => ({
      user: session?.user ?? null,
      phase: session ? phase : 'signed-out',
      realtimeConnected: Boolean(session) && realtimeConnected,
      lastSyncedAt,
      error: session ? error : undefined,
    }),
    [session, phase, realtimeConnected, lastSyncedAt, error]
  );

  return {
    snapshot,
    isSyncing: phase === 'syncing',
    login,
    register,
    logout,
    syncNow,
  };
}
