import { describe, expect, it, vi } from 'vitest';
import worker from '../../../workers/sync-api/src/index';
import {
  hashPassword,
  signAccessToken,
  signMediaStreamToken,
  validatePassword,
  validateUsername,
  verifyAccessToken,
  verifyMediaStreamToken,
  verifyPassword,
} from '../../../workers/sync-api/src/auth';
import { extractJsonArrayFromAiText } from '../../../workers/sync-api/src/aiEnrich';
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
    if (sql.startsWith('DELETE FROM sessions WHERE user_id = ?')) {
      const [userId, now, revokedCutoff] = params as [string, number, number];
      let changes = 0;
      for (const [id, session] of this.sessions) {
        if (
          session.user_id === userId &&
          (session.expires_at <= now || (session.revoked_at !== null && session.revoked_at <= revokedCutoff))
        ) {
          this.sessions.delete(id);
          changes += 1;
        }
      }
      return { meta: { changes } };
    }
    if (sql.startsWith('UPDATE sessions SET revoked_at = ?, last_used_at = ? WHERE id = ? AND revoked_at IS NULL AND expires_at > ?')) {
      const [revokedAt, lastUsedAt, id, now] = params as [number, number, string, number];
      const session = this.sessions.get(id);
      if (!session || session.revoked_at !== null || session.expires_at <= now) {
        return { meta: { changes: 0 } };
      }
      session.revoked_at = revokedAt;
      session.last_used_at = lastUsedAt;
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

  it('安全加固：并发 refresh 仅一次成功、WS 非法 Origin 403、超大请求体 413、无差异推送不广播', async () => {
    const { env, broadcasts } = createTestEnv();

    const registerRes = await worker.fetch(
      await jsonRequest('https://api.test/api/auth/register', {
        method: 'POST',
        body: { username: 'sec_user', password: 'password-123', deviceId: 'dev-a' },
      }),
      env as never
    );
    const { accessToken, refreshToken } = await registerRes.json();

    // 1. 并发 refresh：只有一个成功，另一个被原子 CAS 拒绝
    const [r1, r2] = await Promise.all([
      worker.fetch(
        await jsonRequest('https://api.test/api/auth/refresh', {
          method: 'POST',
          body: { refreshToken },
        }),
        env as never
      ),
      worker.fetch(
        await jsonRequest('https://api.test/api/auth/refresh', {
          method: 'POST',
          body: { refreshToken },
        }),
        env as never
      ),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 401]);

    // 2. WebSocket 非法 Origin → 403
    const ticketRes = await worker.fetch(
      await jsonRequest('https://api.test/api/sync/ticket', { method: 'POST', token: accessToken }),
      env as never
    );
    const { ticket } = await ticketRes.json();
    const badOriginWs = await worker.fetch(
      new Request(`https://api.test/api/sync/ws?ticket=${encodeURIComponent(ticket)}`, {
        headers: { Upgrade: 'websocket', Origin: 'https://evil.example.com' },
      }),
      env as never
    );
    expect(badOriginWs.status).toBe(403);

    // 3. 超大认证请求体 → 413
    const hugeBody = { username: 'sec_user', password: 'x'.repeat(20 * 1024) };
    const tooLarge = await worker.fetch(
      await jsonRequest('https://api.test/api/auth/login', { method: 'POST', body: hugeBody }),
      env as never
    );
    expect(tooLarge.status).toBe(413);

    // 4. 无差异重复 PUT /api/sync 不递增 revision 且不重复广播
    const state = createDefaultState();
    const firstPush = await worker.fetch(
      await jsonRequest('https://api.test/api/sync', {
        method: 'PUT',
        token: accessToken,
        body: { state, deviceId: 'dev-a' },
      }),
      env as never
    );
    expect(firstPush.status).toBe(200);
    const firstData = await firstPush.json();
    expect(firstData.revision).toBe(1);
    expect(broadcasts).toHaveLength(1);

    const dupPush = await worker.fetch(
      await jsonRequest('https://api.test/api/sync', {
        method: 'PUT',
        token: accessToken,
        body: { state, deviceId: 'dev-a' },
      }),
      env as never
    );
    expect(dupPush.status).toBe(200);
    const dupData = await dupPush.json();
    expect(dupData.revision).toBe(1);
    expect(broadcasts).toHaveLength(1);
  });

  it('R2 私有素材库：未绑定降级 501、CORS 头放行、PDF 校验与 Range 206/416、音频短效流 Token 与分页配额', async () => {
    // 1. CORS 头放行 DELETE / HEAD / Range / X-File-Name 与暴露头
    const cors = corsHeaders(
      new Request('https://api.test/api/media/books/b1/pdf', {
        headers: { Origin: 'http://localhost:5180' },
      }),
      { ALLOWED_ORIGIN: 'http://localhost:5180' }
    );
    expect(cors['Access-Control-Allow-Methods']).toContain('DELETE');
    expect(cors['Access-Control-Allow-Methods']).toContain('HEAD');
    expect(cors['Access-Control-Allow-Headers']).toContain('Range');
    expect(cors['Access-Control-Allow-Headers']).toContain('X-File-Name');
    expect(cors['Access-Control-Expose-Headers']).toContain('Content-Range');
    expect(cors['Access-Control-Expose-Headers']).toContain('Accept-Ranges');

    // 2. 未绑定 MEDIA 时 status 返回 enabled:false，其余 501
    const baseEnv = createTestEnv().env;
    const statusOff = await worker.fetch(new Request('https://api.test/api/media/status'), baseEnv as never);
    expect(statusOff.status).toBe(200);
    expect(await statusOff.json()).toMatchObject({ enabled: false });

    const regA = await worker.fetch(
      await jsonRequest('https://api.test/api/auth/register', {
        method: 'POST',
        body: { username: 'media_user_a', password: 'password-123' },
      }),
      baseEnv as never
    );
    const { accessToken: tokenA, user: userA } = await regA.json();
    const regB = await worker.fetch(
      await jsonRequest('https://api.test/api/auth/register', {
        method: 'POST',
        body: { username: 'media_user_b', password: 'password-123' },
      }),
      baseEnv as never
    );
    const { accessToken: tokenB } = await regB.json();

    const pdfOff = await worker.fetch(
      new Request('https://api.test/api/media/books/book-1/pdf', {
        method: 'GET',
        headers: { Authorization: `Bearer ${tokenA}` },
      }),
      baseEnv as never
    );
    expect(pdfOff.status).toBe(501);

    // 3. 挂载内存 FakeR2Bucket
    const store = new Map<
      string,
      { data: Uint8Array; contentType?: string; customMetadata?: Record<string, string>; uploaded: Date; etag: string }
    >();
    const makeStream = (bytes: Uint8Array) =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      });
    const fakeMedia = {
      async head(key: string) {
        const entry = store.get(key);
        if (!entry) return null;
        return {
          key,
          size: entry.data.byteLength,
          etag: entry.etag,
          httpMetadata: { contentType: entry.contentType },
          customMetadata: entry.customMetadata,
          uploaded: entry.uploaded,
        };
      },
      async get(key: string, options?: { range?: { offset?: number; length?: number } }) {
        const entry = store.get(key);
        if (!entry) return null;
        const offset = options?.range?.offset ?? 0;
        const length = options?.range?.length ?? entry.data.byteLength - offset;
        const slice = entry.data.slice(offset, offset + length);
        return {
          key,
          size: entry.data.byteLength,
          etag: entry.etag,
          httpMetadata: { contentType: entry.contentType },
          customMetadata: entry.customMetadata,
          uploaded: entry.uploaded,
          range: options?.range,
          body: makeStream(slice),
          async arrayBuffer() {
            return slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength);
          },
        };
      },
      async put(
        key: string,
        value: Uint8Array,
        options?: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> }
      ) {
        const data = value instanceof Uint8Array ? new Uint8Array(value) : new Uint8Array(value as ArrayBuffer);
        const uploaded = new Date();
        const etag = `"etag-${data.byteLength}"`;
        store.set(key, {
          data,
          contentType: options?.httpMetadata?.contentType,
          customMetadata: options?.customMetadata,
          uploaded,
          etag,
        });
        return { key, size: data.byteLength, etag, uploaded, customMetadata: options?.customMetadata };
      },
      async delete(keys: string | string[]) {
        const list = Array.isArray(keys) ? keys : [keys];
        for (const k of list) store.delete(k);
      },
      async list(options?: { prefix?: string; cursor?: string; limit?: number }) {
        const prefix = options?.prefix ?? '';
        const matched = Array.from(store.entries())
          .filter(([k]) => k.startsWith(prefix))
          .sort(([a], [b]) => a.localeCompare(b));
        const start = options?.cursor ? Number(options.cursor) : 0;
        // 强制每页最多返回 1 条，验证后端循环 cursor 分页不漏项
        const pageSize = 1;
        const page = matched.slice(start, start + pageSize);
        const nextCursor = start + pageSize < matched.length ? String(start + pageSize) : undefined;
        return {
          objects: page.map(([key, v]) => ({
            key,
            size: v.data.byteLength,
            etag: v.etag,
            httpMetadata: { contentType: v.contentType },
            customMetadata: v.customMetadata,
            uploaded: v.uploaded,
          })),
          truncated: Boolean(nextCursor),
          cursor: nextCursor,
        };
      },
    };
    const mediaEnv = { ...baseEnv, MEDIA: fakeMedia };

    // status 开启
    const statusOn = await worker.fetch(new Request('https://api.test/api/media/status'), mediaEnv as never);
    expect(await statusOn.json()).toMatchObject({ enabled: true, maxFileBytes: 80 * 1024 * 1024 });

    // 非法 bookId / 路径穿越 → 400
    const badId = await worker.fetch(
      new Request('https://api.test/api/media/books/bad..id/pdf', {
        method: 'PUT',
        headers: { Authorization: `Bearer ${tokenA}` },
        body: new TextEncoder().encode('%PDF-1.4 test'),
      }),
      mediaEnv as never
    );
    expect(badId.status).toBe(400);

    // 缺少 %PDF- 魔数 → 415
    const badMagic = await worker.fetch(
      new Request('https://api.test/api/media/books/book-1/pdf', {
        method: 'PUT',
        headers: { Authorization: `Bearer ${tokenA}` },
        body: new TextEncoder().encode('<html>not a pdf</html>'),
      }),
      mediaEnv as never
    );
    expect(badMagic.status).toBe(415);

    // 正常上传 PDF
    const pdfBytes = new TextEncoder().encode('%PDF-1.4 hello lexiscope world');
    const putPdf = await worker.fetch(
      new Request('https://api.test/api/media/books/book-1/pdf', {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${tokenA}`,
          'X-File-Name': encodeURIComponent('../folder/My Sharks.pdf'),
        },
        body: pdfBytes,
      }),
      mediaEnv as never
    );
    expect(putPdf.status).toBe(200);
    const putPdfJson = await putPdf.json();
    expect(putPdfJson.fileName).toBe('My Sharks.pdf');
    expect(putPdfJson.bytes).toBe(pdfBytes.byteLength);

    // 跨账号隔离：B 读取 A 的 PDF → 404
    const getByB = await worker.fetch(
      new Request('https://api.test/api/media/books/book-1/pdf', {
        headers: { Authorization: `Bearer ${tokenB}` },
      }),
      mediaEnv as never
    );
    expect(getByB.status).toBe(404);

    // Range 206 部分读取与 416 越界
    const rangeRes = await worker.fetch(
      new Request('https://api.test/api/media/books/book-1/pdf', {
        headers: { Authorization: `Bearer ${tokenA}`, Range: 'bytes=0-7' },
      }),
      mediaEnv as never
    );
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get('Content-Range')).toBe(`bytes 0-7/${pdfBytes.byteLength}`);
    expect(await rangeRes.text()).toBe('%PDF-1.4');

    const badRange = await worker.fetch(
      new Request('https://api.test/api/media/books/book-1/pdf', {
        headers: { Authorization: `Bearer ${tokenA}`, Range: 'bytes=9999-10000' },
      }),
      mediaEnv as never
    );
    expect(badRange.status).toBe(416);

    // 上传音频（非法格式 415；合法 MP3 200）
    const badAudio = await worker.fetch(
      new Request('https://api.test/api/media/books/book-1/audio', {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${tokenA}`,
          'Content-Type': 'text/plain',
          'X-File-Name': 'notes.txt',
        },
        body: new TextEncoder().encode('hello'),
      }),
      mediaEnv as never
    );
    expect(badAudio.status).toBe(415);

    const mp3Bytes = new Uint8Array([0x49, 0x44, 0x33, 1, 2, 3, 4, 5, 6, 7]);
    const putAudio = await worker.fetch(
      new Request('https://api.test/api/media/books/book-1/audio', {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${tokenA}`,
          'Content-Type': 'audio/mpeg',
          'X-File-Name': 'sharks.mp3',
        },
        body: mp3Bytes,
      }),
      mediaEnv as never
    );
    expect(putAudio.status).toBe(200);

    // 签发短效流 URL 并支持 Range 206
    const urlRes = await worker.fetch(
      new Request('https://api.test/api/media/books/book-1/audio-url', {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokenA}` },
      }),
      mediaEnv as never
    );
    expect(urlRes.status).toBe(200);
    const { url: streamPath } = await urlRes.json();
    const streamRes = await worker.fetch(
      new Request(`https://api.test${streamPath}`, { headers: { Range: 'bytes=0-2' } }),
      mediaEnv as never
    );
    expect(streamRes.status).toBe(206);
    expect(new Uint8Array(await streamRes.arrayBuffer())).toEqual(new Uint8Array([0x49, 0x44, 0x33]));

    // 篡改或过期短效 Token → 401
    const expired = await signMediaStreamToken(
      { sub: userA.id, bookId: 'book-1', kind: 'audio' },
      'test-secret-key-for-lexiscope-sync',
      1000
    );
    expect(await verifyMediaStreamToken(expired.token, 'test-secret-key-for-lexiscope-sync', 5000)).toBeNull();
    const badStream = await worker.fetch(
      new Request('https://api.test/api/media/stream?token=invalid.token'),
      mediaEnv as never
    );
    expect(badStream.status).toBe(401);

    // usage 多页 cursor 汇总应包含 PDF + Audio 两项
    const usageRes = await worker.fetch(
      new Request('https://api.test/api/media/usage', {
        headers: { Authorization: `Bearer ${tokenA}` },
      }),
      mediaEnv as never
    );
    expect(usageRes.status).toBe(200);
    const usage = await usageRes.json();
    expect(usage.pdfCount).toBe(1);
    expect(usage.audioCount).toBe(1);
    expect(usage.totalBytes).toBe(pdfBytes.byteLength + mp3Bytes.byteLength);
    expect(usage.items).toHaveLength(2);

    // 删除 PDF 后再读 → 404
    const delPdf = await worker.fetch(
      new Request('https://api.test/api/media/books/book-1/pdf', {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${tokenA}` },
      }),
      mediaEnv as never
    );
    expect(delPdf.status).toBe(200);
    const afterDel = await worker.fetch(
      new Request('https://api.test/api/media/books/book-1/pdf', {
        headers: { Authorization: `Bearer ${tokenA}` },
      }),
      mediaEnv as never
    );
    expect(afterDel.status).toBe(404);
  });

  it('三合一 AI 查书引擎：Gemini 联网（不含 responseMimeType）+ 429 重试 + Workers AI 兜底 + 字段白名单防幻觉', async () => {
    const baseEnv = createTestEnv().env;

    // 1. 稳健 JSON 提取器测试
    expect(
      extractJsonArrayFromAiText('好的，结果如下：\n```json\n[{"clientId":"1","title":"Frogs"}]\n```')
    ).toEqual([{ clientId: '1', title: 'Frogs' }]);

    // 2. 均未配置时 status enabled:false，enrich 返回 501
    const offStatus = await worker.fetch(new Request('https://api.test/api/ai/status'), baseEnv as never);
    expect(await offStatus.json()).toMatchObject({ enabled: false, provider: 'none' });
    const offEnrich = await worker.fetch(
      await jsonRequest('https://api.test/api/ai/enrich-books', {
        method: 'POST',
        body: { books: [{ clientId: 'c1', titleHint: 'Frogs' }] },
      }),
      baseEnv as never
    );
    expect(offEnrich.status).toBe(501);

    // 3. Gemini 联网模式（断言未传 responseMimeType 且遇到 429 后退避重试成功）
    const origFetch = globalThis.fetch;
    let geminiCalls = 0;
    let capturedBody: Record<string, unknown> = {};
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      geminiCalls += 1;
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      if (geminiCalls === 1) {
        return new Response('rate limited', { status: 429, headers: { 'Retry-After': '0' } });
      }
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: '```json\n' + JSON.stringify([
                      {
                        clientId: 'c1',
                        title: 'National Geographic Kids: Frogs!',
                        author: 'Elizabeth Carney',
                        series: 'ng kids level 1',
                        lexile: 410,
                        lexilePrefix: 'NC',
                        topics: ['科学', '不存在标签', '海洋生物'],
                        estimatedWords: 99999,
                        highlightZh: '超高清青蛙生态写真科普',
                      },
                      {
                        clientId: 'c2',
                        title: 'Scanned Dino Book',
                        lexile: 9999, // 非法数值，应回退 null
                        topics: [],
                        estimatedWords: 1800,
                      },
                    ]) + '\n```',
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    try {
      const geminiEnv = { ...baseEnv, AI_API_KEY: 'fake-gemini-key', AI_ENABLE_SEARCH: 'true' };
      const res = await worker.fetch(
        await jsonRequest('https://api.test/api/ai/enrich-books', {
          method: 'POST',
          body: {
            books: [
              { clientId: 'c1', titleHint: 'frogs', wordCount: 512, isScannedPdf: false },
              { clientId: 'c2', titleHint: 'dino', isScannedPdf: true, localLexileHint: null },
            ],
            existingSeries: ['NG Kids Level 1'],
          },
        }),
        geminiEnv as never
      );
      expect(res.status).toBe(200);
      expect(geminiCalls).toBe(2);
      expect(capturedBody.tools).toEqual([{ google_search: {} }]);
      expect((capturedBody.generationConfig as Record<string, unknown> | undefined)?.responseMimeType).toBeUndefined();

      const data = await res.json();
      expect(data.provider).toBe('gemini');
      expect(data.searchGrounded).toBe(true);
      // 非扫描版强制丢弃 AI estimatedWords
      expect(data.results[0].estimatedWords).toBeUndefined();
      expect(data.results[0].series).toBe('NG Kids Level 1');
      expect(data.results[0].lexile).toBe(410);
      expect(data.results[0].lexileLabel).toBe('NC410L');
      expect(data.results[0].lexileSource).toBe('ai_verified');
      expect(data.results[0].topics).toEqual(['science', 'ocean']);
      // 扫描版允许估算词数，越界蓝思置 null
      expect(data.results[1].estimatedWords).toBe(1800);
      expect(data.results[1].lexile).toBeNull();
      expect(data.results[1].lexileLabel).toBe('未评级');
      expect(data.results[1].topics).toEqual(['science']);
    } finally {
      vi.stubGlobal('fetch', origFetch);
    }

    // 4. Workers AI 零 Key 免费兜底
    const workersAiEnv = {
      ...baseEnv,
      AI: {
        async run() {
          return {
            response: JSON.stringify([{ clientId: 'c1', title: 'Volcanoes!', lexile: 650, topics: ['disaster'] }]),
          };
        },
      },
    };
    const fallbackRes = await worker.fetch(
      await jsonRequest('https://api.test/api/ai/enrich-books', {
        method: 'POST',
        body: { books: [{ clientId: 'c1', titleHint: 'volcanoes' }] },
      }),
      workersAiEnv as never
    );
    expect(fallbackRes.status).toBe(200);
    const fallbackData = await fallbackRes.json();
    expect(fallbackData.provider).toBe('workers-ai');
    expect(fallbackData.results[0].lexileSource).toBe('estimated');
    expect(fallbackData.warnings?.[0]).toContain('Workers AI');
  });
});
