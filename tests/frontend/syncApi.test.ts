import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SyncApiError,
  apiRequest,
  clearSession,
  getDeviceId,
  getSyncApiBaseUrl,
  loadLastAccountId,
  loadSession,
  loginAccount,
  registerAccount,
  saveLastAccountId,
  saveSession,
  toWebSocketUrl,
} from '@/lib/api/syncApi';
import type { AccountSession } from '@/types/lexiscope';

function installFakeWindow(): void {
  const store = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => store.clear(),
  };
  (globalThis as unknown as { window: unknown }).window = { localStorage };
}

function makeSession(overrides: Partial<AccountSession> = {}): AccountSession {
  return {
    accessToken: 'old-access',
    refreshToken: 'old-refresh',
    accessTokenExpiresAt: 1000,
    user: { id: 'u1', username: 'alice', createdAt: 1 },
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => {
  installFakeWindow();
  vi.stubEnv('VITE_SYNC_API_BASE_URL', 'https://api.test/');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  delete (globalThis as unknown as { window?: unknown }).window;
  clearSession();
});

describe('syncApi', () => {
  it('解析服务地址与 WebSocket 地址', () => {
    expect(getSyncApiBaseUrl()).toBe('https://api.test');
    expect(toWebSocketUrl('https://api.test', '/api/sync/ws?ticket=abc')).toBe(
      'wss://api.test/api/sync/ws?ticket=abc'
    );
    expect(toWebSocketUrl('http://localhost:8787/', 'api/sync/ws')).toBe(
      'ws://localhost:8787/api/sync/ws'
    );
  });

  it('本地会话、设备 ID 与最近账号读写', () => {
    expect(loadSession()).toBeNull();
    const session = makeSession();
    saveSession(session);
    expect(loadSession()).toEqual(session);

    const deviceId = getDeviceId();
    expect(deviceId.length).toBeGreaterThan(0);
    expect(getDeviceId()).toBe(deviceId);

    expect(loadLastAccountId()).toBeNull();
    saveLastAccountId('u1');
    expect(loadLastAccountId()).toBe('u1');
  });

  it('访问令牌过期（401）时自动刷新并重试原请求', async () => {
    saveSession(makeSession());
    const calls: Array<{ url: string; auth: string | null; body?: string }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      calls.push({ url, auth: headers.get('Authorization'), body: init?.body ? String(init.body) : undefined });

      if (url.endsWith('/api/sync') && headers.get('Authorization') === 'Bearer old-access') {
        return jsonResponse({ error: '未登录或登录已失效' }, 401);
      }
      if (url.endsWith('/api/auth/refresh')) {
        return jsonResponse({
          user: { id: 'u1', username: 'alice', createdAt: 1 },
          accessToken: 'new-access',
          refreshToken: 'new-refresh',
          accessTokenExpiresAt: Date.now() + 900_000,
          refreshTokenExpiresAt: Date.now() + 86_400_000,
        });
      }
      if (url.endsWith('/api/sync') && headers.get('Authorization') === 'Bearer new-access') {
        return jsonResponse({ revision: 3, updatedAt: 1234, state: null });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await apiRequest<{ revision: number }>('/api/sync');
    expect(result.revision).toBe(3);
    expect(calls.map((c) => c.url)).toEqual([
      'https://api.test/api/sync',
      'https://api.test/api/auth/refresh',
      'https://api.test/api/sync',
    ]);
    expect(calls[1].body).toContain('old-refresh');
    const updated = loadSession();
    expect(updated?.accessToken).toBe('new-access');
    expect(updated?.refreshToken).toBe('new-refresh');
  });

  it('并发请求同时遇到 401 时只刷新一次令牌（单飞）', async () => {
    saveSession(makeSession());
    let refreshCount = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      if (url.endsWith('/api/auth/refresh')) {
        refreshCount += 1;
        return jsonResponse({
          user: { id: 'u1', username: 'alice', createdAt: 1 },
          accessToken: 'new-access',
          refreshToken: 'new-refresh',
          accessTokenExpiresAt: Date.now() + 900_000,
          refreshTokenExpiresAt: Date.now() + 86_400_000,
        });
      }
      if (headers.get('Authorization') === 'Bearer old-access') {
        return jsonResponse({ error: '未登录或登录已失效' }, 401);
      }
      if (headers.get('Authorization') === 'Bearer new-access') {
        return jsonResponse({ revision: 1, updatedAt: 1, state: null });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const [a, b] = await Promise.all([apiRequest('/api/sync'), apiRequest('/api/sync')]);
    expect(a).toEqual({ revision: 1, updatedAt: 1, state: null });
    expect(b).toEqual({ revision: 1, updatedAt: 1, state: null });
    expect(refreshCount).toBe(1);
  });

  it('刷新失败时清除本地会话并抛出 401', async () => {
    saveSession(makeSession());
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/api/auth/refresh')) {
          return jsonResponse({ error: '登录已过期，请重新登录' }, 401);
        }
        return jsonResponse({ error: '未登录或登录已失效' }, 401);
      })
    );

    await expect(apiRequest('/api/sync')).rejects.toMatchObject({
      status: 401,
      message: '登录已过期，请重新登录',
    });
    expect(loadSession()).toBeNull();
  });

  it('网络异常映射为友好错误', async () => {
    saveSession(makeSession());
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      })
    );
    await expect(apiRequest('/api/sync')).rejects.toMatchObject({
      status: 0,
      message: '网络连接失败，请检查网络后重试',
    });
  });

  it('注册/登录成功会保存会话，失败抛出服务端中文错误', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/auth/register')) {
        const body = JSON.parse(String(init?.body)) as { username: string; password: string };
        if (body.username === 'taken') {
          return jsonResponse({ error: '该用户名已被注册' }, 409);
        }
        return jsonResponse(
          {
            user: { id: 'u9', username: body.username, createdAt: 10 },
            accessToken: 'a9',
            refreshToken: 'r9',
            accessTokenExpiresAt: 99,
            refreshTokenExpiresAt: 199,
          },
          201
        );
      }
      if (url.endsWith('/api/auth/login')) {
        return jsonResponse({ error: '用户名或密码错误' }, 401);
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const session = await registerAccount('bob', 'password-123');
    expect(session.user.username).toBe('bob');
    expect(loadSession()?.accessToken).toBe('a9');

    await expect(registerAccount('taken', 'password-123')).rejects.toMatchObject({
      status: 409,
      message: '该用户名已被注册',
    });
    await expect(loginAccount('bob', 'wrong-password')).rejects.toBeInstanceOf(SyncApiError);
  });
});
