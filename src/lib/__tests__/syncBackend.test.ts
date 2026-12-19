import { describe, expect, it } from 'vitest';
import worker from '../../../workers/sync-api/src/index';
import {
  hashPassword,
  signAccessToken,
  validatePassword,
  validateUsername,
  verifyAccessToken,
  verifyPassword,
} from '../../../workers/sync-api/src/auth';
import { ApiError, corsHeaders, resolveAllowedOrigin } from '../../../workers/sync-api/src/http';
import { createDefaultState } from '../storage';
import type { LexiScopeState } from '../../types/lexiscope';

/* ------------------------- 内存版 D1 假实现 ------------------------- */

interface FakeUserRow {
  id: string;
  username: string;
  username_lower: string;
  password_hash: string;
  created_at: number;
}

interface FakeSessionRow {
  id: string;
  user_id: string;
  refresh_token_hash: string;
  device_id: string | null;
  device_name: string | null;
  created_at: number;
  last_used_at: number;
  expires_at: number;
  revoked_at: number | null;
}

interface FakeStateRow {
  user_id: string;
  state_json: string;
  revision: number;
  updated_at: number;
  updated_by_device: string | null;
}

class FakeDb {
  users = new Map<string, FakeUserRow>();
  sessions = new Map<string, FakeSessionRow>();
  states = new Map<string, FakeStateRow>();
  tickets = new Map<string, { user_id: string; expires_at: number }>();

  prepare(rawSql: string) {
    const sql = rawSql.replace(/\s+/g, ' ').trim();
    return new FakeStatement(this, sql);
  }

  first(sql: string, params: unknown[]): unknown {
    if (sql.startsWith('SELECT id FROM users WHERE username_lower = ?')) {
      for (const user of this.users.values()) {
        if (user.username_lower === params[0]) return { id: user.id };
      }
      return null;
    }
    if (sql.startsWith('SELECT id, username, password_hash, created_at FROM users WHERE username_lower = ?')) {
      for (const user of this.users.values()) {
        if (user.username_lower === params[0]) return { ...user };
      }
      return null;
    }
    if (sql.startsWith('SELECT id, username, created_at FROM users WHERE id = ?')) {
      const user = this.users.get(String(params[0]));
      return user ? { id: user.id, username: user.username, created_at: user.created_at } : null;
    }
    if (sql.startsWith('SELECT id, user_id, device_id, device_name, expires_at, revoked_at FROM sessions WHERE refresh_token_hash = ?')) {
      for (const session of this.sessions.values()) {
        if (session.refresh_token_hash === params[0]) return { ...session };
      }
      return null;
    }
    if (sql.startsWith('SELECT state_json, revision, updated_at FROM user_states WHERE user_id = ?')) {
      const row = this.states.get(String(params[0]));
      return row ? { ...row } : null;
    }
    if (sql.startsWith('SELECT state_json, revision FROM user_states WHERE user_id = ?')) {
      const row = this.states.get(String(params[0]));
      return row ? { state_json: row.state_json, revision: row.revision } : null;
    }
    if (sql.startsWith('SELECT user_id, expires_at FROM ws_tickets WHERE ticket_hash = ?')) {
      const row = this.tickets.get(String(params[0]));
      return row ? { ...row } : null;
    }
    throw new Error(`FakeDb 未实现的查询：${sql}`);
  }

  run(sql: string, params: unknown[]): { meta: { changes: number } } {
    if (sql.startsWith('INSERT INTO users')) {
      const [id, username, usernameLower, passwordHash, createdAt] = params as [
        string,
        string,
        string,
        string,
        number,
      ];
      for (const user of this.users.values()) {
        if (user.username_lower === usernameLower) {
          throw new Error('UNIQUE constraint failed: users.username_lower');
        }
      }
      this.users.set(id, {
        id,
        username,
        username_lower: usernameLower,
        password_hash: passwordHash,
        created_at: createdAt,
      });
      return { meta: { changes: 1 } };
    }
    if (sql.startsWith('INSERT INTO sessions')) {
      const [id, userId, refreshHash, deviceId, deviceName, createdAt, lastUsedAt, expiresAt] = params as [
        string,
        string,
        string,
        string | null,
        string | null,
        number,
        number,
        number,
      ];
      this.sessions.set(id, {
        id,
        user_id: userId,
        refresh_token_hash: refreshHash,
        device_id: deviceId,
        device_name: deviceName,
        created_at: createdAt,
        last_used_at: lastUsedAt,
        expires_at: expiresAt,
        revoked_at: null,
      });
      return { meta: { changes: 1 } };
    }
    if (sql.startsWith('UPDATE sessions SET revoked_at = ?, last_used_at = ? WHERE id = ?')) {
      const [revokedAt, lastUsedAt, id] = params as [number, number, string];
      const session = this.sessions.get(id);
      if (!session) return { meta: { changes: 0 } };
      session.revoked_at = revokedAt;
      session.last_used_at = lastUsedAt;
      return { meta: { changes: 1 } };
    }
    if (sql.startsWith('UPDATE sessions SET revoked_at = ?, last_used_at = ? WHERE refresh_token_hash = ? AND revoked_at IS NULL')) {
      const [revokedAt, lastUsedAt, hash] = params as [number, number, string];
      let changes = 0;
      for (const session of this.sessions.values()) {
        if (session.refresh_token_hash === hash && session.revoked_at === null) {
          session.revoked_at = revokedAt;
          session.last_used_at = lastUsedAt;
          changes += 1;
        }
      }
      return { meta: { changes } };
    }
    if (sql.startsWith('INSERT OR IGNORE INTO user_states')) {
      const [userId, stateJson, revision, updatedAt, deviceId] = params as [
        string,
        string,
        number,
        number,
        string | null,
      ];
      if (this.states.has(userId)) return { meta: { changes: 0 } };
      this.states.set(userId, {
        user_id: userId,
        state_json: stateJson,
        revision,
        updated_at: updatedAt,
        updated_by_device: deviceId,
      });
      return { meta: { changes: 1 } };
    }
    if (sql.startsWith('UPDATE user_states SET state_json = ?, revision = ?, updated_at = ?, updated_by_device = ? WHERE user_id = ? AND revision = ?')) {
      const [stateJson, revision, updatedAt, deviceId, userId, expectedRevision] = params as [
        string,
        number,
        number,
        string | null,
        string,
        number,
      ];
      const row = this.states.get(userId);
      if (!row || row.revision !== expectedRevision) return { meta: { changes: 0 } };
      row.state_json = stateJson;
      row.revision = revision;
      row.updated_at = updatedAt;
      row.updated_by_device = deviceId;
      return { meta: { changes: 1 } };
    }
    if (sql.startsWith('DELETE FROM ws_tickets WHERE expires_at <= ?')) {
      let changes = 0;
      for (const [hash, row] of this.tickets) {
        if (row.expires_at <= Number(params[0])) {
          this.tickets.delete(hash);
          changes += 1;
        }
      }
      return { meta: { changes } };
    }
    if (sql.startsWith('INSERT INTO ws_tickets')) {
      const [hash, userId, expiresAt] = params as [string, string, number];
      this.tickets.set(hash, { user_id: userId, expires_at: expiresAt });
      return { meta: { changes: 1 } };
    }
    if (sql.startsWith('DELETE FROM ws_tickets WHERE ticket_hash = ?')) {
      const existed = this.tickets.delete(String(params[0]));
      return { meta: { changes: existed ? 1 : 0 } };
    }
    throw new Error(`FakeDb 未实现的写入：${sql}`);
  }
}

class FakeStatement {
  constructor(
    private readonly db: FakeDb,
    private readonly sql: string,
    private readonly params: unknown[] = []
  ) {}

  bind(...values: unknown[]) {
    return new FakeStatement(this.db, this.sql, values);
  }

  async first<T = unknown>(): Promise<T | null> {
    return this.db.first(this.sql, this.params) as T | null;
  }

  async run() {
    return this.db.run(this.sql, this.params);
  }

  async all<T = unknown>() {
    return { results: [] as T[] };
  }
}

function createTestEnv(overrides: { ALLOWED_ORIGIN?: string; JWT_SECRET?: string } = {}) {
  const db = new FakeDb();
  const broadcasts: Array<{ userId: string; body: Record<string, unknown> }> = [];
  const forwarded: Array<{ userId: string; url: string }> = [];
  const env = {
    DB: db as unknown as never,
    SYNC_HUB: {
      idFromName: (name: string) => name,
      get: (id: unknown) => ({
        fetch: async (input: string | Request, init?: RequestInit) => {
          const url = typeof input === 'string' ? input : input.url;
          if (url.includes('/broadcast')) {
            broadcasts.push({ userId: String(id), body: JSON.parse(String(init?.body ?? '{}')) });
            return new Response(JSON.stringify({ delivered: 1 }), { status: 200 });
          }
          forwarded.push({ userId: String(id), url });
          return new Response(JSON.stringify({ forwarded: true }), { status: 200 });
        },
      }),
    },
    JWT_SECRET: 'test-secret',
    ALLOWED_ORIGIN: 'http://localhost:5180,https://zzlnz.github.io',
    ...overrides,
  };
  return { env, db, broadcasts, forwarded };
}

async function jsonRequest(
  url: string,
  options: { method?: string; body?: unknown; token?: string; origin?: string } = {}
): Promise<Request> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.origin) headers.Origin = options.origin;
  return new Request(url, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
}

/* ------------------------------ 测试 ------------------------------ */

describe('账号同步后端 · 鉴权与加密工具', () => {
  it('用户名与密码校验规则', () => {
    expect(validateUsername('  Alice_01 ')).toBe('Alice_01');
    expect(validateUsername('小书虫')).toBe('小书虫');
    expect(() => validateUsername('ab')).toThrowError('用户名需为 3–20 位字母、数字、下划线或中文');
    expect(() => validateUsername('bad name')).toThrow(ApiError);
    expect(() => validateUsername('a'.repeat(21))).toThrow(ApiError);

    expect(validatePassword('12345678')).toBe('12345678');
    expect(() => validatePassword('1234567')).toThrowError('密码长度需为 8–72 位');
    expect(() => validatePassword('a'.repeat(73))).toThrow(ApiError);
    expect(() => validatePassword(12345678)).toThrow(ApiError);
  });

  it('PBKDF2 密码哈希：同密码不同盐、正确校验与错误拒绝', async () => {
    const hashA = await hashPassword('correct-horse');
    const hashB = await hashPassword('correct-horse');
    expect(hashA).toMatch(/^pbkdf2_sha256\$100000\$/);
    expect(hashA).not.toBe(hashB);
    expect(await verifyPassword('correct-horse', hashA)).toBe(true);
    expect(await verifyPassword('wrong-horse', hashA)).toBe(false);
    expect(await verifyPassword('correct-horse', 'not-a-valid-hash')).toBe(false);
  });

  it('JWT 签发、验签、篡改拒绝与过期拒绝', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const { token, expiresAt } = await signAccessToken(
      { sub: 'user-1', username: 'alice', sid: 'sid-1' },
      'test-secret',
      nowSec
    );
    expect(expiresAt).toBe((nowSec + 15 * 60) * 1000);

    const payload = await verifyAccessToken(token, 'test-secret', nowSec);
    expect(payload?.sub).toBe('user-1');
    expect(payload?.username).toBe('alice');
    expect(payload?.sid).toBe('sid-1');

    // 篡改 payload 后签名失效
    const [header, , signature] = token.split('.');
    const forgedPayload = Buffer.from(
      JSON.stringify({ sub: 'user-2', username: 'mallory', sid: 'sid-1', iat: nowSec, exp: nowSec + 900 })
    ).toString('base64url');
    expect(await verifyAccessToken(`${header}.${forgedPayload}.${signature}`, 'test-secret', nowSec)).toBeNull();

    // 错误密钥拒绝
    expect(await verifyAccessToken(token, 'other-secret', nowSec)).toBeNull();

    // 过期拒绝
    expect(await verifyAccessToken(token, 'test-secret', nowSec + 15 * 60 + 1)).toBeNull();
  });
});

describe('账号同步后端 · CORS 与路由', () => {
  it('按白名单回显 Origin，OPTIONS 预检返回 204', async () => {
    const { env } = createTestEnv();
    const request = new Request('https://api.test/api/sync', {
      method: 'OPTIONS',
      headers: { Origin: 'https://zzlnz.github.io' },
    });
    expect(resolveAllowedOrigin(request, env)).toBe('https://zzlnz.github.io');
    expect(corsHeaders(request, env).Vary).toBe('Origin');

    const res = await worker.fetch(request, env as never);
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe('https://zzlnz.github.io');
    expect(res.headers.get('access-control-allow-methods')).toContain('PUT');
    expect(res.headers.get('access-control-allow-headers')).toContain('Authorization');
  });

  it('健康检查、未登录拒绝与非法请求体校验', async () => {
    const { env } = createTestEnv();
    const health = await worker.fetch(new Request('https://api.test/api/health'), env as never);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true });

    const unauth = await worker.fetch(new Request('https://api.test/api/sync'), env as never);
    expect(unauth.status).toBe(401);
    expect((await unauth.json()).error).toBe('未登录或登录已失效');

    const { token } = await signAccessToken({ sub: 'u1', username: 'alice', sid: 's1' }, 'test-secret');
    const badJson = await worker.fetch(
      new Request('https://api.test/api/sync', {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: '{broken',
      }),
      env as never
    );
    expect(badJson.status).toBe(400);
    expect((await badJson.json()).error).toBe('请求体不是合法的 JSON');

    const badShape = await worker.fetch(
      await jsonRequest('https://api.test/api/sync', {
        method: 'PUT',
        token,
        body: { state: { hello: 'world' }, deviceId: 'dev-a' },
      }),
      env as never
    );
    expect(badShape.status).toBe(400);
    expect((await badShape.json()).error).toBe('同步数据格式不正确');
  });
});

describe('账号同步后端 · 注册登录与实时同步全流程', () => {
  it('注册、大小写不敏感重名拒绝、登录与刷新令牌轮换、登出吊销', async () => {
    const { env } = createTestEnv();

    const registerRes = await worker.fetch(
      await jsonRequest('https://api.test/api/auth/register', {
        method: 'POST',
        body: { username: 'Alice_01', password: 'password-123', deviceId: 'dev-a' },
      }),
      env as never
    );
    expect(registerRes.status).toBe(201);
    const registered = await registerRes.json();
    expect(registered.user.username).toBe('Alice_01');
    expect(typeof registered.accessToken).toBe('string');
    expect(typeof registered.refreshToken).toBe('string');
    expect(registered.accessTokenExpiresAt).toBeGreaterThan(Date.now());

    const duplicateRes = await worker.fetch(
      await jsonRequest('https://api.test/api/auth/register', {
        method: 'POST',
        body: { username: 'alice_01', password: 'another-password' },
      }),
      env as never
    );
    expect(duplicateRes.status).toBe(409);
    expect((await duplicateRes.json()).error).toBe('该用户名已被注册');

    const wrongLogin = await worker.fetch(
      await jsonRequest('https://api.test/api/auth/login', {
        method: 'POST',
        body: { username: 'alice_01', password: 'wrong-password' },
      }),
      env as never
    );
    expect(wrongLogin.status).toBe(401);
    expect((await wrongLogin.json()).error).toBe('用户名或密码错误');

    const loginRes = await worker.fetch(
      await jsonRequest('https://api.test/api/auth/login', {
        method: 'POST',
        body: { username: 'alice_01', password: 'password-123', deviceId: 'dev-b' },
      }),
      env as never
    );
    expect(loginRes.status).toBe(200);
    const loggedIn = await loginRes.json();

    const refreshRes = await worker.fetch(
      await jsonRequest('https://api.test/api/auth/refresh', {
        method: 'POST',
        body: { refreshToken: loggedIn.refreshToken },
      }),
      env as never
    );
    expect(refreshRes.status).toBe(200);
    const refreshed = await refreshRes.json();
    expect(refreshed.refreshToken).not.toBe(loggedIn.refreshToken);

    // 旧刷新令牌已轮换吊销
    const reuseRes = await worker.fetch(
      await jsonRequest('https://api.test/api/auth/refresh', {
        method: 'POST',
        body: { refreshToken: loggedIn.refreshToken },
      }),
      env as never
    );
    expect(reuseRes.status).toBe(401);

    const meRes = await worker.fetch(
      await jsonRequest('https://api.test/api/auth/me', { token: refreshed.accessToken }),
      env as never
    );
    expect(meRes.status).toBe(200);
    expect((await meRes.json()).user.username).toBe('Alice_01');

    const logoutRes = await worker.fetch(
      await jsonRequest('https://api.test/api/auth/logout', {
        method: 'POST',
        body: { refreshToken: refreshed.refreshToken },
      }),
      env as never
    );
    expect(logoutRes.status).toBe(204);

    const afterLogout = await worker.fetch(
      await jsonRequest('https://api.test/api/auth/refresh', {
        method: 'POST',
        body: { refreshToken: refreshed.refreshToken },
      }),
      env as never
    );
    expect(afterLogout.status).toBe(401);
  });

  it('多设备状态推送：服务端智能合并、修订号递增并广播给 SyncHub', async () => {
    const { env, broadcasts } = createTestEnv();

    const registerRes = await worker.fetch(
      await jsonRequest('https://api.test/api/auth/register', {
        method: 'POST',
        body: { username: 'reader', password: 'password-123', deviceId: 'dev-a' },
      }),
      env as never
    );
    const { accessToken } = await registerRes.json();

    // 初始云端为空
    const emptyRes = await worker.fetch(
      await jsonRequest('https://api.test/api/sync', { token: accessToken }),
      env as never
    );
    expect(await emptyRes.json()).toEqual({ revision: 0, updatedAt: 0, state: null });

    // 设备 A 推送：推进 Snakes! 进度 + 一条阅读日志
    const stateA: LexiScopeState = createDefaultState();
    const snakesA = stateA.books.find((b) => b.id === 'ng-l2-snakes')!;
    snakesA.status = 'reading';
    snakesA.progressPercent = 70;
    snakesA.updatedAt = 5000;
    stateA.logs = [
      { id: 'log-a', date: '2026-12-18', type: 'reading', durationMinutes: 20, createdAt: 5000 },
    ];

    const pushA = await worker.fetch(
      await jsonRequest('https://api.test/api/sync', {
        method: 'PUT',
        token: accessToken,
        body: { state: stateA, deviceId: 'dev-a' },
      }),
      env as never
    );
    expect(pushA.status).toBe(200);
    const resultA = await pushA.json();
    expect(resultA.revision).toBe(1);
    expect(resultA.state.logs.map((l: { id: string }) => l.id)).toContain('log-a');
    expect(broadcasts).toHaveLength(1);
    expect(broadcasts[0].body.originDeviceId).toBe('dev-a');
    expect(broadcasts[0].body.revision).toBe(1);

    // 设备 B 推送：旧进度 + 一条听力日志，服务端合并保留双方改动
    const stateB: LexiScopeState = createDefaultState();
    stateB.logs = [
      { id: 'log-b', date: '2026-12-18', type: 'listening', durationMinutes: 15, createdAt: 6000 },
    ];

    const pushB = await worker.fetch(
      await jsonRequest('https://api.test/api/sync', {
        method: 'PUT',
        token: accessToken,
        body: { state: stateB, deviceId: 'dev-b' },
      }),
      env as never
    );
    expect(pushB.status).toBe(200);
    const resultB = await pushB.json();
    expect(resultB.revision).toBe(2);
    const mergedIds = resultB.state.logs.map((l: { id: string }) => l.id);
    expect(mergedIds).toContain('log-a');
    expect(mergedIds).toContain('log-b');
    expect(resultB.state.books.find((b: { id: string }) => b.id === 'ng-l2-snakes').progressPercent).toBe(70);
    expect(broadcasts).toHaveLength(2);
    expect(broadcasts[1].body.originDeviceId).toBe('dev-b');

    // 再次拉取得到最新合并态
    const getRes = await worker.fetch(
      await jsonRequest('https://api.test/api/sync', { token: accessToken }),
      env as never
    );
    const remote = await getRes.json();
    expect(remote.revision).toBe(2);
    expect(remote.state.logs).toHaveLength(2);
  });

  it('WebSocket 一次性 ticket：签发、转发到该用户的 SyncHub、重复使用被拒绝', async () => {
    const { env, forwarded } = createTestEnv();
    const registerRes = await worker.fetch(
      await jsonRequest('https://api.test/api/auth/register', {
        method: 'POST',
        body: { username: 'ws_user', password: 'password-123' },
      }),
      env as never
    );
    const { accessToken, user } = await registerRes.json();

    const ticketRes = await worker.fetch(
      await jsonRequest('https://api.test/api/sync/ticket', { method: 'POST', token: accessToken }),
      env as never
    );
    expect(ticketRes.status).toBe(200);
    const { ticket, expiresAt } = await ticketRes.json();
    expect(typeof ticket).toBe('string');
    expect(expiresAt).toBeGreaterThan(Date.now());

    const wsUrl = `https://api.test/api/sync/ws?ticket=${encodeURIComponent(ticket)}`;

    // 未带 Upgrade 头 → 426
    const noUpgrade = await worker.fetch(new Request(wsUrl), env as never);
    expect(noUpgrade.status).toBe(426);

    // 带 Upgrade 头 → 转发到用户对应的 SyncHub
    const upgradeRequest = new Request(wsUrl, { headers: { Upgrade: 'websocket' } });
    const wsRes = await worker.fetch(upgradeRequest, env as never);
    expect(wsRes.status).toBe(200);
    expect(forwarded).toHaveLength(1);
    expect(forwarded[0].userId).toBe(user.id);

    // ticket 一次性消费，重复使用 → 401
    const reused = await worker.fetch(
      new Request(wsUrl, { headers: { Upgrade: 'websocket' } }),
      env as never
    );
    expect(reused.status).toBe(401);
  });
});
