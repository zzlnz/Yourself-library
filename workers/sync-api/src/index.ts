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
 * - GET  /api/media/status       私有 R2 素材库可用状态
 * - PUT/GET/DELETE /api/media/books/:bookId/pdf
 * - PUT/DELETE     /api/media/books/:bookId/audio
 * - POST /api/media/books/:bookId/audio-url
 * - GET  /api/media/stream?token=...
 * - GET  /api/media/usage
 * - GET  /api/ai/status
 * - POST /api/ai/enrich-books
 */
import { statesEqual } from '../../../src/lib/api/accountSync';
import { mergeLexiScopeStates } from '../../../src/lib/api/stateMerge';
import { mergeSeedData } from '../../../src/lib/domain/storage';
import type { LexiScopeState } from '../../../src/types/lexiscope';
import { handleAiStatus, handleEnrichBooks } from './aiEnrich';
import {
  REFRESH_TOKEN_TTL_MS,
  extractBearerToken,
  hashPassword,
  normalizeUsername,
  randomToken,
  sha256Hex,
  signAccessToken,
  signMediaStreamToken,
  validatePassword,
  validateUsername,
  verifyAccessToken,
  verifyMediaStreamToken,
  verifyPassword,
  type AccessTokenPayload,
} from './auth';
import type { R2BucketLike, SyncEnv } from './env';
import { ApiError, corsHeaders, isOriginAllowed, jsonResponse, readJsonBody } from './http';
import { SyncHub } from './syncHub';

export { SyncHub };

const WS_TICKET_TTL_MS = 60 * 1000;
const MAX_DEVICE_ID_LENGTH = 64;
const MAX_DEVICE_NAME_LENGTH = 120;
const SYNC_CAS_RETRIES = 3;
const MAX_AUTH_BODY_BYTES = 16 * 1024;
const MAX_SYNC_BODY_BYTES = 900 * 1024;
const MAX_STORED_STATE_BYTES = 950 * 1024;
const MAX_MEDIA_FILE_BYTES = 80 * 1024 * 1024;
const R2_FREE_QUOTA_BYTES = 10 * 1024 * 1024 * 1024;
const BOOK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const AUDIO_EXT_MIME_MAP: Record<string, string> = {
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
};
const ALLOWED_AUDIO_MIME_SET = new Set([
  'audio/mpeg',
  'audio/mp3',
  'audio/mp4',
  'audio/x-m4a',
  'audio/m4a',
  'audio/ogg',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
]);
const REVOKED_SESSION_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const DUMMY_PASSWORD_HASH =
  'pbkdf2_sha256$100000$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const textEncoder = new TextEncoder();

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
    `DELETE FROM sessions
     WHERE user_id = ? AND (expires_at <= ? OR (revoked_at IS NOT NULL AND revoked_at <= ?))`
  )
    .bind(userId, now, now - REVOKED_SESSION_RETENTION_MS)
    .run();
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
  const body = await readJsonBody<AuthBody>(request, MAX_AUTH_BODY_BYTES);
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
  return jsonResponse(tokens, 201);
}

async function handleLogin(request: Request, env: SyncEnv): Promise<Response> {
  const body = await readJsonBody<AuthBody>(request, MAX_AUTH_BODY_BYTES);
  const username = typeof body.username === 'string' ? body.username.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (!username || !password) throw new ApiError(400, '请输入用户名和密码');

  const user = await env.DB.prepare(
    'SELECT id, username, password_hash, created_at FROM users WHERE username_lower = ?'
  )
    .bind(normalizeUsername(username))
    .first<UserRow & { password_hash: string }>();
  if (!user) {
    await verifyPassword(password, DUMMY_PASSWORD_HASH);
    throw new ApiError(401, '用户名或密码错误');
  }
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
  return jsonResponse(tokens, 200);
}

async function handleRefresh(request: Request, env: SyncEnv): Promise<Response> {
  const body = await readJsonBody<{ refreshToken?: unknown }>(request, MAX_AUTH_BODY_BYTES);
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
  const revokeRes = await env.DB.prepare(
    'UPDATE sessions SET revoked_at = ?, last_used_at = ? WHERE id = ? AND revoked_at IS NULL AND expires_at > ?'
  )
    .bind(now, now, session.id, now)
    .run();
  if ((revokeRes.meta?.changes ?? 0) !== 1) {
    throw new ApiError(401, '登录已过期，请重新登录');
  }

  const nextSession = await createSession(env, user.id, session.device_id, session.device_name);
  const tokens = await issueTokens(
    env,
    { id: user.id, username: user.username, createdAt: user.created_at },
    nextSession
  );
  return jsonResponse(tokens, 200);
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
  return new Response(null, { status: 204 });
}

async function handleMe(request: Request, env: SyncEnv): Promise<Response> {
  const payload = await authenticate(request, env);
  const user = await env.DB.prepare('SELECT id, username, created_at FROM users WHERE id = ?')
    .bind(payload.sub)
    .first<UserRow>();
  if (!user) throw new ApiError(401, '未登录或登录已失效');
  return jsonResponse({ user: { id: user.id, username: user.username, createdAt: user.created_at } }, 200);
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
    return jsonResponse({ revision: 0, updatedAt: 0, state: null }, 200);
  }
  return jsonResponse(
    {
      revision: row.revision,
      updatedAt: row.updated_at,
      state: safeParseState(row.state_json),
    },
    200
  );
}

async function handlePutSync(request: Request, env: SyncEnv): Promise<Response> {
  const payload = await authenticate(request, env);
  const body = await readJsonBody<{ state?: unknown; deviceId?: unknown }>(request, MAX_SYNC_BODY_BYTES);
  if (!isValidStateShape(body.state)) throw new ApiError(400, '同步数据格式不正确');

  const incoming = mergeSeedData(body.state as Partial<LexiScopeState>);
  const deviceId = sanitizeDeviceId(body.deviceId);

  let merged: LexiScopeState | null = null;
  let revision = 0;
  let updatedAt = 0;

  for (let attempt = 0; attempt < SYNC_CAS_RETRIES; attempt += 1) {
    const row = await env.DB.prepare(
      'SELECT state_json, revision, updated_at FROM user_states WHERE user_id = ?'
    )
      .bind(payload.sub)
      .first<{ state_json: string; revision: number; updated_at: number }>();
    const now = Date.now();

    if (!row) {
      const incomingJson = JSON.stringify(incoming);
      if (textEncoder.encode(incomingJson).byteLength > MAX_STORED_STATE_BYTES) {
        throw new ApiError(413, '同步数据体积超出服务端上限');
      }
      const nextRevision = 1;
      const result = await env.DB.prepare(
        `INSERT OR IGNORE INTO user_states (user_id, state_json, revision, updated_at, updated_by_device)
         VALUES (?, ?, ?, ?, ?)`
      )
        .bind(payload.sub, incomingJson, nextRevision, now, deviceId)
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
    if (statesEqual(nextMerged, stored)) {
      return jsonResponse({ revision: row.revision, updatedAt: row.updated_at, state: stored }, 200);
    }
    const mergedJson = JSON.stringify(nextMerged);
    if (textEncoder.encode(mergedJson).byteLength > MAX_STORED_STATE_BYTES) {
      throw new ApiError(413, '同步数据体积超出服务端上限');
    }
    const nextRevision = row.revision + 1;
    const result = await env.DB.prepare(
      `UPDATE user_states
       SET state_json = ?, revision = ?, updated_at = ?, updated_by_device = ?
       WHERE user_id = ? AND revision = ?`
    )
      .bind(
        mergedJson,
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

  return jsonResponse({ revision, updatedAt, state: merged }, 200);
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
  return jsonResponse({ ticket, expiresAt }, 200);
}

async function handleWebSocket(request: Request, env: SyncEnv): Promise<Response> {
  if ((request.headers.get('Upgrade') ?? '').toLowerCase() !== 'websocket') {
    throw new ApiError(426, '需要 WebSocket 升级请求');
  }
  if (!isOriginAllowed(request, env)) {
    throw new ApiError(403, '来源域名未获授权');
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

  const delRes = await env.DB.prepare('DELETE FROM ws_tickets WHERE ticket_hash = ?')
    .bind(ticketHash)
    .run();
  if ((delRes.meta?.changes ?? 0) !== 1) throw new ApiError(401, '连接凭证无效或已过期');
  if (row.expires_at <= Date.now()) throw new ApiError(401, '连接凭证无效或已过期');

  const stub = env.SYNC_HUB.get(env.SYNC_HUB.idFromName(row.user_id));
  return stub.fetch(request);
}

/* ------------------------- R2 私有素材库处理器 ------------------------- */

function requireMediaBucket(env: SyncEnv): R2BucketLike {
  if (!env.MEDIA) {
    throw new ApiError(501, '云端 R2 素材库尚未启用，当前已自动使用本机存储');
  }
  return env.MEDIA;
}

function validateBookId(rawBookId: string): string {
  let decoded = rawBookId;
  try {
    decoded = decodeURIComponent(rawBookId);
  } catch {
    throw new ApiError(400, '无效的书籍 ID');
  }
  if (!BOOK_ID_PATTERN.test(decoded) || decoded.includes('..')) {
    throw new ApiError(400, '无效的书籍 ID');
  }
  return decoded;
}

function mediaObjectKey(userId: string, bookId: string, kind: 'pdf' | 'audio'): string {
  return `users/${userId}/books/${bookId}/${kind === 'pdf' ? 'book.pdf' : 'audio'}`;
}

function sanitizeHeaderFileName(raw: string | null, fallback: string): string {
  if (!raw) return fallback;
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    decoded = raw;
  }
  const base = decoded.replace(/\\/g, '/').split('/').pop() ?? fallback;
  const cleaned = base.replace(/[\r\n\0<>:"|?*]/g, '').trim().slice(0, 160);
  return cleaned || fallback;
}

function hasPdfMagicBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 5 &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d // -
  );
}

function resolveAudioMimeType(rawContentType: string | null, fileName: string): string | null {
  const mime = (rawContentType ?? '').split(';')[0].trim().toLowerCase();
  if (ALLOWED_AUDIO_MIME_SET.has(mime)) {
    if (mime === 'audio/mp3') return 'audio/mpeg';
    if (mime === 'audio/x-m4a' || mime === 'audio/m4a') return 'audio/mp4';
    if (mime === 'audio/x-wav' || mime === 'audio/wave') return 'audio/wav';
    return mime;
  }
  const extMatch = fileName.toLowerCase().match(/\.([a-z0-9]+)$/);
  if (extMatch && AUDIO_EXT_MIME_MAP[extMatch[1]]) {
    return AUDIO_EXT_MIME_MAP[extMatch[1]];
  }
  return null;
}

async function readBinaryBodyWithLimit(request: Request, maxBytes: number): Promise<Uint8Array> {
  const clHeader = request.headers.get('Content-Length');
  if (clHeader) {
    const contentLength = Number(clHeader);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      throw new ApiError(413, '文件超过 80MB 大小上限');
    }
  }
  const buf = await request.arrayBuffer();
  if (buf.byteLength === 0) {
    throw new ApiError(400, '上传文件为空');
  }
  if (buf.byteLength > maxBytes) {
    throw new ApiError(413, '文件超过 80MB 大小上限');
  }
  return new Uint8Array(buf);
}

interface ParsedByteRange {
  offset: number;
  length: number;
  end: number;
}

function parseSingleByteRange(rangeHeader: string | null, totalSize: number): ParsedByteRange | 'unsatisfiable' | null {
  if (!rangeHeader) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return 'unsatisfiable';
  const [, startStr, endStr] = match;
  if (!startStr && !endStr) return 'unsatisfiable';
  if (totalSize <= 0) return 'unsatisfiable';

  if (!startStr) {
    const suffix = Number(endStr);
    if (!Number.isFinite(suffix) || suffix <= 0) return 'unsatisfiable';
    const length = Math.min(suffix, totalSize);
    const offset = totalSize - length;
    return { offset, length, end: totalSize - 1 };
  }

  const start = Number(startStr);
  if (!Number.isFinite(start) || start < 0 || start >= totalSize) return 'unsatisfiable';
  const end = endStr ? Math.min(Number(endStr), totalSize - 1) : totalSize - 1;
  if (!Number.isFinite(end) || end < start) return 'unsatisfiable';
  return { offset: start, length: end - start + 1, end };
}

async function serveR2ObjectWithRange(
  bucket: R2BucketLike,
  key: string,
  request: Request,
  fallbackContentType: string,
  cacheControl: string
): Promise<Response> {
  const head = await bucket.head(key);
  if (!head) throw new ApiError(404, '未找到对应的云端文件');

  const contentType = head.httpMetadata?.contentType || fallbackContentType;
  const rangeHeader = request.headers.get('Range');
  const parsedRange = parseSingleByteRange(rangeHeader, head.size);

  if (parsedRange === 'unsatisfiable') {
    return new Response(null, {
      status: 416,
      headers: {
        'Content-Range': `bytes */${head.size}`,
        'Accept-Ranges': 'bytes',
      },
    });
  }

  const headers: Record<string, string> = {
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    'Cache-Control': cacheControl,
  };
  if (head.etag) headers.ETag = head.etag;

  if (parsedRange) {
    const obj = await bucket.get(key, {
      range: { offset: parsedRange.offset, length: parsedRange.length },
    });
    if (!obj) throw new ApiError(404, '未找到对应的云端文件');
    headers['Content-Range'] = `bytes ${parsedRange.offset}-${parsedRange.end}/${head.size}`;
    headers['Content-Length'] = String(parsedRange.length);
    return new Response(obj.body, { status: 206, headers });
  }

  const obj = await bucket.get(key);
  if (!obj) throw new ApiError(404, '未找到对应的云端文件');
  headers['Content-Length'] = String(head.size);
  return new Response(obj.body, { status: 200, headers });
}

function handleMediaStatus(env: SyncEnv): Response {
  return jsonResponse({
    enabled: Boolean(env.MEDIA),
    maxFileBytes: MAX_MEDIA_FILE_BYTES,
  });
}

async function handlePutBookPdf(request: Request, env: SyncEnv, rawBookId: string): Promise<Response> {
  const payload = await authenticate(request, env);
  const bucket = requireMediaBucket(env);
  const bookId = validateBookId(rawBookId);
  const bytes = await readBinaryBodyWithLimit(request, MAX_MEDIA_FILE_BYTES);
  if (!hasPdfMagicBytes(bytes)) {
    throw new ApiError(415, '文件内容不是有效的 PDF（缺少 %PDF- 文件头）');
  }
  const fileName = sanitizeHeaderFileName(request.headers.get('X-File-Name'), `${bookId}.pdf`);
  const updatedAt = Date.now();
  const key = mediaObjectKey(payload.sub, bookId, 'pdf');
  await bucket.put(key, bytes, {
    httpMetadata: { contentType: 'application/pdf' },
    customMetadata: { fileName, updatedAt: String(updatedAt) },
  });
  return jsonResponse({ key, bytes: bytes.byteLength, fileName, updatedAt }, 200);
}

async function handleGetBookPdf(request: Request, env: SyncEnv, rawBookId: string): Promise<Response> {
  const payload = await authenticate(request, env);
  const bucket = requireMediaBucket(env);
  const bookId = validateBookId(rawBookId);
  const key = mediaObjectKey(payload.sub, bookId, 'pdf');
  return serveR2ObjectWithRange(
    bucket,
    key,
    request,
    'application/pdf',
    'private, max-age=3600'
  );
}

async function handleDeleteBookPdf(request: Request, env: SyncEnv, rawBookId: string): Promise<Response> {
  const payload = await authenticate(request, env);
  const bucket = requireMediaBucket(env);
  const bookId = validateBookId(rawBookId);
  const key = mediaObjectKey(payload.sub, bookId, 'pdf');
  await bucket.delete(key);
  return jsonResponse({ ok: true }, 200);
}

async function handlePutBookAudio(request: Request, env: SyncEnv, rawBookId: string): Promise<Response> {
  const payload = await authenticate(request, env);
  const bucket = requireMediaBucket(env);
  const bookId = validateBookId(rawBookId);
  const fileName = sanitizeHeaderFileName(request.headers.get('X-File-Name'), `${bookId}.mp3`);
  const mimeType = resolveAudioMimeType(request.headers.get('Content-Type'), fileName);
  if (!mimeType) {
    throw new ApiError(415, '仅支持上传 MP3 / M4A / OGG / WAV 格式音频');
  }
  const bytes = await readBinaryBodyWithLimit(request, MAX_MEDIA_FILE_BYTES);
  const updatedAt = Date.now();
  const key = mediaObjectKey(payload.sub, bookId, 'audio');
  await bucket.put(key, bytes, {
    httpMetadata: { contentType: mimeType },
    customMetadata: { fileName, updatedAt: String(updatedAt) },
  });
  return jsonResponse({ key, bytes: bytes.byteLength, fileName, mimeType, updatedAt }, 200);
}

async function handleDeleteBookAudio(request: Request, env: SyncEnv, rawBookId: string): Promise<Response> {
  const payload = await authenticate(request, env);
  const bucket = requireMediaBucket(env);
  const bookId = validateBookId(rawBookId);
  const key = mediaObjectKey(payload.sub, bookId, 'audio');
  await bucket.delete(key);
  return jsonResponse({ ok: true }, 200);
}

async function handleCreateAudioUrl(request: Request, env: SyncEnv, rawBookId: string): Promise<Response> {
  const payload = await authenticate(request, env);
  const bucket = requireMediaBucket(env);
  const bookId = validateBookId(rawBookId);
  const key = mediaObjectKey(payload.sub, bookId, 'audio');
  const head = await bucket.head(key);
  if (!head) throw new ApiError(404, '未找到该书的云端音频文件');
  const { token, expiresAt } = await signMediaStreamToken(
    { sub: payload.sub, bookId, kind: 'audio' },
    requireJwtSecret(env)
  );
  return jsonResponse({ url: `/api/media/stream?token=${encodeURIComponent(token)}`, expiresAt }, 200);
}

async function handleMediaStream(request: Request, env: SyncEnv, url: URL): Promise<Response> {
  const bucket = requireMediaBucket(env);
  const token = (url.searchParams.get('token') ?? '').trim();
  if (!token) throw new ApiError(401, '缺少媒体访问凭证');
  const claims = await verifyMediaStreamToken(token, requireJwtSecret(env));
  if (!claims) throw new ApiError(401, '媒体访问凭证无效或已过期');
  const key = mediaObjectKey(claims.sub, claims.bookId, claims.kind);
  const fallbackMime = claims.kind === 'pdf' ? 'application/pdf' : 'audio/mpeg';
  return serveR2ObjectWithRange(
    bucket,
    key,
    request,
    fallbackMime,
    'private, max-age=1800'
  );
}

async function handleMediaUsage(request: Request, env: SyncEnv): Promise<Response> {
  const payload = await authenticate(request, env);
  const bucket = requireMediaBucket(env);
  const prefix = `users/${payload.sub}/books/`;
  let cursor: string | undefined;
  let totalBytes = 0;
  let pdfCount = 0;
  let audioCount = 0;
  const items: Array<{ bookId: string; kind: 'pdf' | 'audio'; bytes: number; fileName?: string; updatedAt?: number }> = [];

  for (;;) {
    const listed = await bucket.list({ prefix, cursor, limit: 1000 });
    for (const obj of listed.objects) {
      const rest = obj.key.slice(prefix.length);
      const slashIdx = rest.lastIndexOf('/');
      if (slashIdx <= 0) continue;
      const bookId = rest.slice(0, slashIdx);
      const leaf = rest.slice(slashIdx + 1);
      const kind: 'pdf' | 'audio' | null =
        leaf === 'book.pdf' ? 'pdf' : leaf === 'audio' ? 'audio' : null;
      if (!kind) continue;
      totalBytes += obj.size;
      if (kind === 'pdf') pdfCount += 1;
      else audioCount += 1;
      const updatedRaw = Number(obj.customMetadata?.updatedAt);
      items.push({
        bookId,
        kind,
        bytes: obj.size,
        fileName: obj.customMetadata?.fileName,
        updatedAt: Number.isFinite(updatedRaw) && updatedRaw > 0 ? updatedRaw : obj.uploaded?.getTime(),
      });
    }
    if (!listed.truncated || !listed.cursor) break;
    cursor = listed.cursor;
  }

  return jsonResponse(
    {
      totalBytes,
      pdfCount,
      audioCount,
      quotaBytes: R2_FREE_QUOTA_BYTES,
      items,
    },
    200
  );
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
      } else if (path === '/api/media/status' && method === 'GET') {
        response = handleMediaStatus(env);
      } else if (path === '/api/media/usage' && method === 'GET') {
        response = await handleMediaUsage(request, env);
      } else if (path === '/api/media/stream' && method === 'GET') {
        response = await handleMediaStream(request, env, url);
      } else if (path === '/api/ai/status' && method === 'GET') {
        response = handleAiStatus(env);
      } else if (path === '/api/ai/enrich-books' && method === 'POST') {
        response = await handleEnrichBooks(request, env);
      } else {
        const pdfMatch = path.match(/^\/api\/media\/books\/([^/]+)\/pdf$/);
        const audioMatch = path.match(/^\/api\/media\/books\/([^/]+)\/audio$/);
        const audioUrlMatch = path.match(/^\/api\/media\/books\/([^/]+)\/audio-url$/);
        if (pdfMatch && method === 'PUT') {
          response = await handlePutBookPdf(request, env, pdfMatch[1]);
        } else if (pdfMatch && method === 'GET') {
          response = await handleGetBookPdf(request, env, pdfMatch[1]);
        } else if (pdfMatch && method === 'DELETE') {
          response = await handleDeleteBookPdf(request, env, pdfMatch[1]);
        } else if (audioMatch && method === 'PUT') {
          response = await handlePutBookAudio(request, env, audioMatch[1]);
        } else if (audioMatch && method === 'DELETE') {
          response = await handleDeleteBookAudio(request, env, audioMatch[1]);
        } else if (audioUrlMatch && method === 'POST') {
          response = await handleCreateAudioUrl(request, env, audioUrlMatch[1]);
        } else {
          response = jsonResponse({ error: '接口不存在' }, 404);
        }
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
