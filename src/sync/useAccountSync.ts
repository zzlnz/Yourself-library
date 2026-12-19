import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import type { FeedbackInput } from '../feedback/feedbackQueue';
import {
  getSyncSocketRetryDelay,
  resolveInitialAccountState,
  statesEqual,
} from '../lib/accountSync';
import { mergeLexiScopeStates } from '../lib/stateMerge';
import { mergeSeedData, saveState } from '../lib/storage';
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
} from '../lib/syncApi';
import type {
  AccountSession,
  AccountSyncPhase,
  AccountSyncSnapshot,
  LexiScopeState,
} from '../types/lexiscope';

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

  stateRef.current = state;
  setStateRef.current = setState;
  notifyRef.current = notify;
  sessionRef.current = session;
  phaseRef.current = phase;
  realtimeConnectedRef.current = realtimeConnected;

  /** 应用与服务端一致的状态：记录基准引用，自动推送 effect 据此跳过回环 */
  const applySyncedState = useCallback((nextState: LexiScopeState) => {
    if (statesEqual(stateRef.current, nextState)) {
      lastSyncedStateRef.current = stateRef.current;
      return;
    }
    lastSyncedStateRef.current = nextState;
    stateRef.current = nextState;
    setStateRef.current(nextState);
  }, []);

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
      clearSession();
      sessionRef.current = null;
      setSession(null);
      setPhase('signed-out');
      setError(undefined);
      notifyRef.current({ message, tone: 'error' });
    },
    [clearTimers, stopSocket]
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
        return pushInFlightRef.current;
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

          // 推送在途期间本机又有新改动：与响应合并，保留最新改动并排队补推
          if (!statesEqual(stateRef.current, targetState)) {
            const mergedWithLatest = mergeLexiScopeStates(stateRef.current, result.state);
            applySyncedState(mergedWithLatest);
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
        if (queued && sessionRef.current) {
          void doPush(queued);
        }
      });
      pushInFlightRef.current = promise;
      return promise;
    },
    [applySyncedState, handleAuthExpired]
  );

  const reconcile = useCallback(async () => {
    if (!sessionRef.current) return;
    try {
      const remote = await fetchRemoteState();
      const local = stateRef.current;
      const normalizedRemote = remote.state ? mergeSeedData(remote.state) : null;

      if (lastSyncedStateRef.current === null) {
        // 本会话尚未成功同步过（如启动时断网）：按同账号合并规则对齐
        if (normalizedRemote) {
          const merged = mergeLexiScopeStates(local, normalizedRemote);
          lastRevisionRef.current = remote.revision;
          if (remote.updatedAt) setLastSyncedAt(remote.updatedAt);
          applySyncedState(merged);
          syncReadyRef.current = true;
          if (!statesEqual(merged, normalizedRemote)) {
            await doPush(merged);
          } else if (phaseRef.current !== 'syncing') {
            setPhase('synced');
          }
        } else {
          lastRevisionRef.current = 0;
          lastSyncedStateRef.current = local;
          syncReadyRef.current = true;
          await doPush(local);
        }
        return;
      }

      if (normalizedRemote && remote.revision > lastRevisionRef.current) {
        lastRevisionRef.current = remote.revision;
        if (remote.updatedAt) setLastSyncedAt(remote.updatedAt);
        const hasLocalChanges = !statesEqual(local, lastSyncedStateRef.current);
        const next = hasLocalChanges ? mergeLexiScopeStates(local, normalizedRemote) : normalizedRemote;
        applySyncedState(next);
        if (hasLocalChanges && !statesEqual(next, normalizedRemote)) {
          await doPush(next);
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
  }, [applySyncedState, doPush, handleAuthExpired]);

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
        try {
          const msg = JSON.parse(String(event.data)) as StateBroadcastMessage;
          if (msg.type !== 'state' || typeof msg.revision !== 'number' || !msg.state) return;
          if (msg.originDeviceId && msg.originDeviceId === deviceIdRef.current) return;
          if (msg.revision <= lastRevisionRef.current) return;
          lastRevisionRef.current = msg.revision;
          if (typeof msg.updatedAt === 'number') setLastSyncedAt(msg.updatedAt);
          applySyncedState(mergeSeedData(msg.state));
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
  }, [applySyncedState, handleAuthExpired, reconcile, scheduleReconnect, stopSocket]);
  connectSocketRef.current = connectSocket;

  const runInitialSync = useCallback(
    async (userId: string) => {
      const runId = syncRunIdRef.current + 1;
      syncRunIdRef.current = runId;
      syncReadyRef.current = false;
      setPhase('connecting');
      setError(undefined);
      try {
        const remote = await fetchRemoteState();
        if (runId !== syncRunIdRef.current) return;
        const local = stateRef.current;
        const { nextState, shouldPush } = resolveInitialAccountState({
          localState: local,
          remoteState: remote.state ? mergeSeedData(remote.state) : null,
          lastAccountId: loadLastAccountId(),
          userId,
        });
        saveLastAccountId(userId);
        lastRevisionRef.current = remote.revision;
        if (remote.updatedAt) setLastSyncedAt(remote.updatedAt);
        applySyncedState(nextState);
        syncReadyRef.current = true;
        if (shouldPush) {
          await doPush(nextState);
        } else {
          setPhase('synced');
        }
        if (runId === syncRunIdRef.current && sessionRef.current) {
          void connectSocketRef.current();
        }
      } catch (err) {
        if (runId !== syncRunIdRef.current) return;
        if (err instanceof SyncApiError && err.status === 401) {
          handleAuthExpired(err.message);
          return;
        }
        const message = err instanceof Error ? err.message : '连接同步服务失败';
        setError(message);
        setPhase('offline');
        lastSyncedStateRef.current = null;
        // 网络恢复后由 WebSocket 连接触发的 reconcile 完成首次对齐与补推
        if (sessionRef.current) {
          void connectSocketRef.current();
        }
      }
    },
    [applySyncedState, doPush, handleAuthExpired]
  );

  const performAuth = useCallback(
    async (mode: 'login' | 'register', username: string, password: string): Promise<SyncActionResult> => {
      const trimmed = username.trim();
      if (!trimmed || !password) return { ok: false, error: '请输入用户名和密码' };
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
        await runInitialSync(nextSession.user.id);
        // 先落盘同步后的状态，再整页刷新，确保所有视图都以账号数据重新加载
        saveState(stateRef.current);
        notifyRef.current({
          message: mode === 'register' ? `已注册并登录：${nextSession.user.username}` : `已登录：${nextSession.user.username}`,
          tone: 'success',
        });
        if (typeof window !== 'undefined' && typeof window.location?.reload === 'function') {
          window.location.reload();
        }
        return { ok: true };
      } catch (err) {
        const message = err instanceof Error ? err.message : '登录失败，请稍后重试';
        setError(message);
        setPhase(sessionRef.current ? 'synced' : 'signed-out');
        return { ok: false, error: message };
      }
    },
    [runInitialSync]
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
    sessionRef.current = null;
    setSession(null);
    setPhase('signed-out');
    setError(undefined);
    setLastSyncedAt(undefined);
    await logoutAccount();
    notifyRef.current({ message: '已退出登录，本机数据保留', tone: 'info' });
  }, [clearTimers, stopSocket]);

  const syncNow = useCallback(
    async (overrideState?: LexiScopeState): Promise<SyncActionResult> => {
      if (!sessionRef.current) return { ok: false, error: '请先登录账号' };
      if (overrideState) stateRef.current = overrideState;
      syncReadyRef.current = true;
      return doPush(overrideState ?? stateRef.current);
    },
    [doPush]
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

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('online', onOnline);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('online', onOnline);
    };
  }, [doPush]);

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
