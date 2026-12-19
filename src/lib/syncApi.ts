import type { AccountSession, AccountUser, LexiScopeState } from '../types/lexiscope';

const SESSION_KEY = 'lexiscope:session';
const DEVICE_ID_KEY = 'lexiscope:device-id';
const LAST_ACCOUNT_KEY = 'lexiscope:last-account-id';

export class SyncApiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'SyncApiError';
    this.status = status;
  }
}

/** 同步服务地址：优先 VITE_SYNC_API_BASE_URL，开发环境默认本地 wrangler dev */
export function getSyncApiBaseUrl(): string | null {
  const raw = import.meta.env.VITE_SYNC_API_BASE_URL;
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (trimmed) return trimmed.replace(/\/+$/, '');
  if (import.meta.env.DEV) return 'http://localhost:8787';
  return null;
}

export function toWebSocketUrl(apiBase: string, path: string): string {
  const wsBase = apiBase
    .replace(/^https:/i, 'wss:')
    .replace(/^http:/i, 'ws:')
    .replace(/\/+$/, '');
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  return `${wsBase}${cleanPath}`;
}

function requireApiBase(): string {
  const base = getSyncApiBaseUrl();
  if (!base) {
    throw new SyncApiError(0, '同步服务未配置，请联系管理员设置 VITE_SYNC_API_BASE_URL');
  }
  return base;
}

export function loadSession(): AccountSession | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AccountSession>;
    if (
      typeof parsed.accessToken !== 'string' ||
      typeof parsed.refreshToken !== 'string' ||
      typeof parsed.accessTokenExpiresAt !== 'number' ||
      !parsed.user ||
      typeof parsed.user.id !== 'string' ||
      typeof parsed.user.username !== 'string'
    ) {
      return null;
    }
    return {
      accessToken: parsed.accessToken,
      refreshToken: parsed.refreshToken,
      accessTokenExpiresAt: parsed.accessTokenExpiresAt,
      user: {
        id: parsed.user.id,
        username: parsed.user.username,
        createdAt: typeof parsed.user.createdAt === 'number' ? parsed.user.createdAt : 0,
      },
    };
  } catch {
    return null;
  }
}

export function saveSession(session: AccountSession): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    // 忽略私密模式或配额异常
  }
}

export function clearSession(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(SESSION_KEY);
  } catch {
    // ignore
  }
}

export function getDeviceId(): string {
  if (typeof window === 'undefined') return 'server';
  try {
    const existing = window.localStorage.getItem(DEVICE_ID_KEY);
    if (existing && existing.trim()) return existing.trim();
    const next =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    window.localStorage.setItem(DEVICE_ID_KEY, next);
    return next;
  } catch {
    return 'device-fallback';
  }
}

export function loadLastAccountId(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(LAST_ACCOUNT_KEY);
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

export function saveLastAccountId(userId: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LAST_ACCOUNT_KEY, userId);
  } catch {
    // ignore
  }
}

function getDeviceName(): string {
  if (typeof navigator === 'undefined') return 'unknown';
  return (navigator.userAgent || 'unknown').slice(0, 120);
}

interface AuthResponsePayload {
  user: AccountUser;
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt: number;
  refreshTokenExpiresAt: number;
}

interface ApiRequestOptions {
  method?: string;
  body?: unknown;
  auth?: boolean;
}

async function parseErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { error?: unknown };
    if (typeof data?.error === 'string' && data.error.trim()) return data.error;
  } catch {
    // ignore
  }
  return fallback;
}

let refreshPromise: Promise<AccountSession> | null = null;

/** 用刷新令牌换取新会话；并发调用共享同一个刷新请求 */
export async function refreshSession(): Promise<AccountSession> {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    const base = requireApiBase();
    const current = loadSession();
    if (!current?.refreshToken) {
      throw new SyncApiError(401, '登录已过期，请重新登录');
    }
    let res: Response;
    try {
      res = await fetch(`${base}/api/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: current.refreshToken }),
      });
    } catch {
      throw new SyncApiError(0, '网络连接失败，请稍后重试');
    }
    if (!res.ok) {
      const message =
        res.status === 401
          ? '登录已过期，请重新登录'
          : await parseErrorMessage(res, '刷新登录状态失败');
      if (res.status === 401) clearSession();
      throw new SyncApiError(res.status, message);
    }
    const data = (await res.json()) as AuthResponsePayload;
    const next: AccountSession = {
      accessToken: data.accessToken,
      refreshToken: data.refreshToken,
      accessTokenExpiresAt: data.accessTokenExpiresAt,
      user: data.user,
    };
    saveSession(next);
    return next;
  })();
  try {
    return await refreshPromise;
  } finally {
    refreshPromise = null;
  }
}

export async function apiRequest<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const base = requireApiBase();
  const { method = 'GET', body, auth = true } = options;
  let session = auth ? loadSession() : null;

  const doFetch = async (token?: string): Promise<Response> => {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = `Bearer ${token}`;
    try {
      return await fetch(`${base}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new SyncApiError(0, '网络连接失败，请检查网络后重试');
    }
  };

  let res = await doFetch(session?.accessToken);

  if (res.status === 401 && auth) {
    try {
      session = await refreshSession();
    } catch (err) {
      if (err instanceof SyncApiError) throw err;
      throw new SyncApiError(401, '登录已过期，请重新登录');
    }
    res = await doFetch(session.accessToken);
    if (res.status === 401) {
      clearSession();
      throw new SyncApiError(401, '登录已过期，请重新登录');
    }
  }

  if (!res.ok) {
    const message = await parseErrorMessage(res, `请求失败（HTTP ${res.status}）`);
    throw new SyncApiError(res.status, message);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

function toSession(payload: AuthResponsePayload): AccountSession {
  return {
    accessToken: payload.accessToken,
    refreshToken: payload.refreshToken,
    accessTokenExpiresAt: payload.accessTokenExpiresAt,
    user: payload.user,
  };
}

export async function registerAccount(username: string, password: string): Promise<AccountSession> {
  const payload = await apiRequest<AuthResponsePayload>('/api/auth/register', {
    method: 'POST',
    auth: false,
    body: { username, password, deviceId: getDeviceId(), deviceName: getDeviceName() },
  });
  const session = toSession(payload);
  saveSession(session);
  return session;
}

export async function loginAccount(username: string, password: string): Promise<AccountSession> {
  const payload = await apiRequest<AuthResponsePayload>('/api/auth/login', {
    method: 'POST',
    auth: false,
    body: { username, password, deviceId: getDeviceId(), deviceName: getDeviceName() },
  });
  const session = toSession(payload);
  saveSession(session);
  return session;
}

/** 退出登录：清除本机会话并尽力通知服务端吊销刷新令牌 */
export async function logoutAccount(): Promise<void> {
  const current = loadSession();
  clearSession();
  if (!current?.refreshToken) return;
  const base = getSyncApiBaseUrl();
  if (!base) return;
  try {
    await fetch(`${base}/api/auth/logout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: current.refreshToken }),
    });
  } catch {
    // 本地会话已清除，服务端吊销失败不影响退出
  }
}

export interface RemoteSyncState {
  revision: number;
  updatedAt: number;
  state: LexiScopeState | null;
}

export interface PushSyncResult {
  revision: number;
  updatedAt: number;
  state: LexiScopeState;
}

export async function fetchRemoteState(): Promise<RemoteSyncState> {
  return apiRequest<RemoteSyncState>('/api/sync');
}

export async function pushRemoteState(
  state: LexiScopeState,
  deviceId: string
): Promise<PushSyncResult> {
  return apiRequest<PushSyncResult>('/api/sync', {
    method: 'PUT',
    body: { state, deviceId },
  });
}

export async function createWsTicket(): Promise<{ ticket: string; expiresAt: number }> {
  return apiRequest<{ ticket: string; expiresAt: number }>('/api/sync/ticket', {
    method: 'POST',
  });
}
