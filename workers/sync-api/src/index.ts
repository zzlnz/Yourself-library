/**
 * LexiScope 账号与实时同步后端（Cloudflare Workers + D1 + Durable Objects）
 *
 * 路由：
 * - GET  /api/health
 * - POST /api/auth/register | login | refresh | logout
 * - GET  /api/auth/me
 * - GET  /api/sync               拉取账号云端状态
 * - PUT  /api/sync               推送本机状态，服务端智能合并后广播
 * - POST /api/sync/ticket        申请一次性 WebSocket 连接凭证
 * - GET  /api/sync/ws?ticket=... WebSocket 升级，转发给该用户的 SyncHub
 */
import { mergeLexiScopeStates } from '../../../src/lib/stateMerge';
import { mergeSeedData } from '../../../src/lib/storage';
import type { LexiScopeState } from '../../../src/types/lexiscope';
import {
  REFRESH_TOKEN_TTL_MS,
  extractBearerToken,
  hashPassword,
  normalizeUsername,
  randomToken,
  sha256Hex,
  signAccessToken,
  validatePassword,
  validateUsername,
  verifyAccessToken,
  verifyPassword,
  type AccessTokenPayload,
} from './auth';
import type { SyncEnv } from './env';
import { ApiError, corsHeaders, jsonResponse, readJsonBody } from './http';
import { SyncHub } from './syncHub';

export { SyncHub };

const WS_TICKET_TTL_MS = 60 * 1000;
const MAX_DEVICE_ID_LENGTH = 64;
const MAX_DEVICE_NAME_LENGTH = 120;
const SYNC_CAS_RETRIES = 3;

interface UserRow {
  id: string;
  username: string;
  created_at: number;
}

interface SessionRow {
  id: string;
  user_id: string;
  device_id: string | null;
  device_name: string | null;
  expires_at: number;
  revoked_at: number | null;
}

interface AuthBody {
  username?: unknown;
  password?: unknown;
  deviceId?: unknown;
  deviceName?: unknown;
}

interface IssuedTokens {
  user: { id: string; username: string; createdAt: number };
  accessToken: string;
  accessTokenExpiresAt: number;
  refreshToken: string;
  refreshTokenExpiresAt: number;
}

function requireJwtSecret(env: SyncEnv): string {
  const secret = (env.JWT_SECRET ?? '').trim();
  if (!secret) throw new ApiError(500, '服务端未配置 JWT_SECRET');
  return secret;
}

function sanitizeDeviceId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().slice(0, MAX_DEVICE_ID_LENGTH);
  return trimmed || null;
}

function sanitizeDeviceName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().slice(0, MAX_DEVICE_NAME_LENGTH);
  return trimmed || null;
}

async function authenticate(request: Request, env: SyncEnv): Promise<AccessTokenPayload> {
  const token = extractBearerToken(request);
  if (!token) throw new ApiError(401, '未登录或登录已失效');
  const payload = await verifyAccessToken(token, requireJwtSecret(env));
  if (!payload) throw new ApiError(401, '未登录或登录已失效');
  return payload;
}

async function createSession(
  env: SyncEnv,
  userId: string,
  deviceId: string | null,
  deviceName: string | null
): Promise<{ sessionId: string; refreshToken: string; refreshTokenExpiresAt: number }> {
  const sessionId = randomToken(16);
  const refreshToken = randomToken(32);
  const refreshTokenHash = await sha256Hex(refreshToken);
  const now = Date.now();
  const expiresAt = now + REFRESH_TOKEN_TTL_MS;
  await env.DB.prepare(
    `INSERT INTO sessions (id, user_id, refresh_token_hash, device_id, device_name, created_at, last_used_at, expires_at, revoked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`
  )
    .bind(sessionId, userId, refreshTokenHash, deviceId, deviceName, now, now, expiresAt)
    .run();
  return { sessionId, refreshToken, refreshTokenExpiresAt: expiresAt };
}

async function issueTokens(
  env: SyncEnv,
  user: { id: string; username: string; createdAt: number },
  session: { sessionId: string; refreshToken: string; refreshTokenExpiresAt: number }
): Promise<IssuedTokens> {
  const secret = requireJwtSecret(env);
  const { token: accessToken, expiresAt: accessTokenExpiresAt } = await signAccessToken(
    { sub: user.id, username: user.username, sid: session.sessionId },
    secret
  );
  return {
    user,
    accessToken,
    accessTokenExpiresAt,
    refreshToken: session.refreshToken,
    refreshTokenExpiresAt: session.refreshTokenExpiresAt,
  };
}

async function handleRegister(request: Request, env: SyncEnv): Promise<Response> {
  const body = await readJsonBody<AuthBody>(request);
  const username = validateUsername(body.username);
  const password = validatePassword(body.password);
  const usernameLower = normalizeUsername(username);

  const existing = await env.DB.prepare('SELECT id FROM users WHERE username_lower = ?')
    .bind(usernameLower)
    .first<{ id: string }>();
  if (existing) throw new ApiError(409, '该用户名已被注册');

  const userId = randomToken(16);
  const passwordHash = await hashPassword(password);
  const now = Date.now();
  try {
    await env.DB.prepare(
      'INSERT INTO users (id, username, username_lower, password_hash, created_at) VALUES (?, ?, ?, ?, ?)'
    )
      .bind(userId, username, usernameLower, passwordHash, now)
      .run();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/unique/i.test(message)) throw new ApiError(409, '该用户名已被注册');
    throw err;
  }

  const session = await createSession(
    env,
    userId,
    sanitizeDeviceId(body.deviceId),
    sanitizeDeviceName(body.deviceName)
  );
  const tokens = await issueTokens(env, { id: userId, username, createdAt: now }, session);
  return jsonResponse(tokens, 201, corsHeaders(request, env));
}

async function handleLogin(request: Request, env: SyncEnv): Promise<Response> {
  const body = await readJsonBody<AuthBody>(request);
  const username = typeof body.username === 'string' ? body.username.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (!username || !password) throw new ApiError(400, '请输入用户名和密码');

  const user = await env.DB.prepare(
    'SELECT id, username, password_hash, created_at FROM users WHERE username_lower = ?'
  )
    .bind(normalizeUsername(username))
    .first<UserRow & { password_hash: string }>();
  if (!user) throw new ApiError(401, '用户名或密码错误');
  const passwordOk = await verifyPassword(password, user.password_hash);
  if (!passwordOk) throw new ApiError(401, '用户名或密码错误');

  const session = await createSession(
    env,
    user.id,
    sanitizeDeviceId(body.deviceId),
    sanitizeDeviceName(body.deviceName)
  );
  const tokens = await issueTokens(
    env,
    { id: user.id, username: user.username, createdAt: user.created_at },
    session
  );
  return jsonResponse(tokens, 200, corsHeaders(request, env));
}

async function handleRefresh(request: Request, env: SyncEnv): Promise<Response> {
  const body = await readJsonBody<{ refreshToken?: unknown }>(request);
  const refreshToken = typeof body.refreshToken === 'string' ? body.refreshToken.trim() : '';
  if (!refreshToken) throw new ApiError(401, '登录已过期，请重新登录');

  const tokenHash = await sha256Hex(refreshToken);
  const session = await env.DB.prepare(
    `SELECT id, user_id, device_id, device_name, expires_at, revoked_at
     FROM sessions WHERE refresh_token_hash = ?`
  )
    .bind(tokenHash)
    .first<SessionRow>();
  if (!session || session.revoked_at || session.expires_at <= Date.now()) {
    throw new ApiError(401, '登录已过期，请重新登录');
  }

  const user = await env.DB.prepare('SELECT id, username, created_at FROM users WHERE id = ?')
    .bind(session.user_id)
    .first<UserRow>();
  if (!user) throw new ApiError(401, '登录已过期，请重新登录');

  const now = Date.now();
  await env.DB.prepare('UPDATE sessions SET revoked_at = ?, last_used_at = ? WHERE id = ?')
    .bind(now, now, session.id)
    .run();

  const nextSession = await createSession(env, user.id, session.device_id, session.device_name);
  const tokens = await issueTokens(
    env,
    { id: user.id, username: user.username, createdAt: user.created_at },
    nextSession
  );
  return jsonResponse(tokens, 200, corsHeaders(request, env));
}

async function handleLogout(request: Request, env: SyncEnv): Promise<Response> {
  let body: { refreshToken?: unknown } = {};
  try {
    const parsed = (await request.json()) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      body = parsed as { refreshToken?: unknown };
    }
  } catch {
    // 允许空请求体
  }
  const refreshToken = typeof body.refreshToken === 'string' ? body.refreshToken.trim() : '';
  if (refreshToken) {
    const tokenHash = await sha256Hex(refreshToken);
    const now = Date.now();
    await env.DB.prepare(
      'UPDATE sessions SET revoked_at = ?, last_used_at = ? WHERE refresh_token_hash = ? AND revoked_at IS NULL'
    )
      .bind(now, now, tokenHash)
      .run();
  }
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}

async function handleMe(request: Request, env: SyncEnv): Promise<Response> {
  const payload = await authenticate(request, env);
  const user = await env.DB.prepare('SELECT id, username, created_at FROM users WHERE id = ?')
    .bind(payload.sub)
    .first<UserRow>();
  if (!user) throw new ApiError(401, '未登录或登录已失效');
  return jsonResponse(
    { user: { id: user.id, username: user.username, createdAt: user.created_at } },
    200,
    corsHeaders(request, env)
  );
}

function isValidStateShape(state: unknown): boolean {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return false;
  const candidate = state as Partial<LexiScopeState>;
  return (
    Boolean(candidate.profile && typeof candidate.profile === 'object') &&
    Array.isArray(candidate.books) &&
    Array.isArray(candidate.logs)
  );
}

function safeParseState(raw: string): Partial<LexiScopeState> | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Partial<LexiScopeState>;
    }
    return null;
  } catch {
    return null;
  }
}

async function handleGetSync(request: Request, env: SyncEnv): Promise<Response> {
  const payload = await authenticate(request, env);
  const row = await env.DB.prepare(
    'SELECT state_json, revision, updated_at FROM user_states WHERE user_id = ?'
  )
    .bind(payload.sub)
    .first<{ state_json: string; revision: number; updated_at: number }>();
  if (!row) {
    return jsonResponse({ revision: 0, updatedAt: 0, state: null }, 200, corsHeaders(request, env));
  }
  return jsonResponse(
    {
      revision: row.revision,
      updatedAt: row.updated_at,
      state: safeParseState(row.state_json),
    },
    200,
    corsHeaders(request, env)
  );
}

async function handlePutSync(request: Request, env: SyncEnv): Promise<Response> {
  const payload = await authenticate(request, env);
  const body = await readJsonBody<{ state?: unknown; deviceId?: unknown }>(request);
  if (!isValidStateShape(body.state)) throw new ApiError(400, '同步数据格式不正确');

  const incoming = mergeSeedData(body.state as Partial<LexiScopeState>);
  const deviceId = sanitizeDeviceId(body.deviceId);

  let merged: LexiScopeState | null = null;
  let revision = 0;
  let updatedAt = 0;

  for (let attempt = 0; attempt < SYNC_CAS_RETRIES; attempt += 1) {
    const row = await env.DB.prepare('SELECT state_json, revision FROM user_states WHERE user_id = ?')
      .bind(payload.sub)
      .first<{ state_json: string; revision: number }>();
    const now = Date.now();

    if (!row) {
      const nextRevision = 1;
      const result = await env.DB.prepare(
        `INSERT OR IGNORE INTO user_states (user_id, state_json, revision, updated_at, updated_by_device)
         VALUES (?, ?, ?, ?, ?)`
      )
        .bind(payload.sub, JSON.stringify(incoming), nextRevision, now, deviceId)
        .run();
      if ((result.meta?.changes ?? 0) > 0) {
        merged = incoming;
        revision = nextRevision;
        updatedAt = now;
        break;
      }
      continue;
    }

    const stored = mergeSeedData(safeParseState(row.state_json));
    const nextMerged = mergeLexiScopeStates(incoming, stored);
    const nextRevision = row.revision + 1;
    const result = await env.DB.prepare(
      `UPDATE user_states
       SET state_json = ?, revision = ?, updated_at = ?, updated_by_device = ?
       WHERE user_id = ? AND revision = ?`
    )
      .bind(
        JSON.stringify(nextMerged),
        nextRevision,
        now,
        deviceId,
        payload.sub,
        row.revision
      )
      .run();
    if ((result.meta?.changes ?? 0) > 0) {
      merged = nextMerged;
      revision = nextRevision;
      updatedAt = now;
      break;
    }
  }

  if (!merged) throw new ApiError(409, '同步冲突，请稍后重试');

  try {
    const stub = env.SYNC_HUB.get(env.SYNC_HUB.idFromName(payload.sub));
    await stub.fetch('https://sync-hub/broadcast', {
      method: 'POST',
      body: JSON.stringify({
        type: 'state',
        revision,
        updatedAt,
        state: merged,
        originDeviceId: deviceId,
      }),
    });
  } catch {
    // 广播失败不影响写入结果，其他设备会在下次重连或同步时补齐
  }

  return jsonResponse({ revision, updatedAt, state: merged }, 200, corsHeaders(request, env));
}

async function handleCreateTicket(request: Request, env: SyncEnv): Promise<Response> {
  const payload = await authenticate(request, env);
  const now = Date.now();
  await env.DB.prepare('DELETE FROM ws_tickets WHERE expires_at <= ?').bind(now).run();
  const ticket = randomToken(32);
  const expiresAt = now + WS_TICKET_TTL_MS;
  await env.DB.prepare('INSERT INTO ws_tickets (ticket_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .bind(await sha256Hex(ticket), payload.sub, expiresAt)
    .run();
  return jsonResponse({ ticket, expiresAt }, 200, corsHeaders(request, env));
}

async function handleWebSocket(request: Request, env: SyncEnv): Promise<Response> {
  if ((request.headers.get('Upgrade') ?? '').toLowerCase() !== 'websocket') {
    throw new ApiError(426, '需要 WebSocket 升级请求');
  }
  const url = new URL(request.url);
  const ticket = (url.searchParams.get('ticket') ?? '').trim();
  if (!ticket) throw new ApiError(401, '缺少连接凭证');

  const ticketHash = await sha256Hex(ticket);
  const row = await env.DB.prepare(
    'SELECT user_id, expires_at FROM ws_tickets WHERE ticket_hash = ?'
  )
    .bind(ticketHash)
    .first<{ user_id: string; expires_at: number }>();
  if (!row) throw new ApiError(401, '连接凭证无效或已过期');

  await env.DB.prepare('DELETE FROM ws_tickets WHERE ticket_hash = ?').bind(ticketHash).run();
  if (row.expires_at <= Date.now()) throw new ApiError(401, '连接凭证无效或已过期');

  const stub = env.SYNC_HUB.get(env.SYNC_HUB.idFromName(row.user_id));
  return stub.fetch(request);
}

export default {
  async fetch(request: Request, env: SyncEnv): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const method = request.method.toUpperCase();

    if (method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }

    try {
      if (path === '/api/sync/ws' && method === 'GET') {
        return await handleWebSocket(request, env);
      }

      let response: Response;
      if (path === '/api/health' && method === 'GET') {
        response = jsonResponse({ ok: true });
      } else if (path === '/api/auth/register' && method === 'POST') {
        response = await handleRegister(request, env);
      } else if (path === '/api/auth/login' && method === 'POST') {
        response = await handleLogin(request, env);
      } else if (path === '/api/auth/refresh' && method === 'POST') {
        response = await handleRefresh(request, env);
      } else if (path === '/api/auth/logout' && method === 'POST') {
        response = await handleLogout(request, env);
      } else if (path === '/api/auth/me' && method === 'GET') {
        response = await handleMe(request, env);
      } else if (path === '/api/sync' && method === 'GET') {
        response = await handleGetSync(request, env);
      } else if (path === '/api/sync' && method === 'PUT') {
        response = await handlePutSync(request, env);
      } else if (path === '/api/sync/ticket' && method === 'POST') {
        response = await handleCreateTicket(request, env);
      } else {
        response = jsonResponse({ error: '接口不存在' }, 404);
      }

      const headers = new Headers(response.headers);
      for (const [key, value] of Object.entries(corsHeaders(request, env))) {
        headers.set(key, value);
      }
      return new Response(response.body, { status: response.status, headers });
    } catch (err) {
      if (err instanceof ApiError) {
        return jsonResponse({ error: err.message }, err.status, corsHeaders(request, env));
      }
      return jsonResponse({ error: '服务器内部错误，请稍后重试' }, 500, corsHeaders(request, env));
    }
  },
};
