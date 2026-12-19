/** 用户名/密码校验、PBKDF2 密码哈希与 JWT HS256 令牌 */

import { ApiError } from './http';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const USERNAME_PATTERN = /^[A-Za-z0-9_\u4e00-\u9fa5]{3,20}$/;
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 72;
export const ACCESS_TOKEN_TTL_SEC = 15 * 60;
export const MEDIA_STREAM_TOKEN_TTL_SEC = 30 * 60;
export const REFRESH_TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const PBKDF2_ITERATIONS = 100_000;

export interface AccessTokenPayload {
  sub: string;
  username: string;
  sid: string;
  iat: number;
  exp: number;
}

export interface MediaStreamTokenPayload {
  sub: string;
  bookId: string;
  kind: 'pdf' | 'audio';
  purpose: 'media-stream';
  iat: number;
  exp: number;
}

export function validateUsername(raw: unknown): string {
  const username = typeof raw === 'string' ? raw.trim() : '';
  if (!USERNAME_PATTERN.test(username)) {
    throw new ApiError(400, '用户名需为 3–20 位字母、数字、下划线或中文');
  }
  return username;
}

export function validatePassword(raw: unknown): string {
  if (
    typeof raw !== 'string' ||
    raw.length < PASSWORD_MIN_LENGTH ||
    raw.length > PASSWORD_MAX_LENGTH
  ) {
    throw new ApiError(400, '密码长度需为 8–72 位');
  }
  return raw;
}

export function normalizeUsername(username: string): string {
  return username.trim().toLowerCase();
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(input: string): Uint8Array {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  return base64ToBytes(padded);
}

export function randomToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(input));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function derivePasswordKey(
  password: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number
): Promise<Uint8Array> {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    keyMaterial,
    256
  );
  return new Uint8Array(bits);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const derived = await derivePasswordKey(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${bytesToBase64(salt)}$${bytesToBase64(derived)}`;
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2_sha256') return false;
  const iterations = Number(parts[1]);
  if (!Number.isFinite(iterations) || iterations <= 0) return false;
  let salt: Uint8Array<ArrayBuffer>;
  let expected: Uint8Array<ArrayBuffer>;
  try {
    salt = base64ToBytes(parts[2]);
    expected = base64ToBytes(parts[3]);
  } catch {
    return false;
  }
  const derived = await derivePasswordKey(password, salt, iterations);
  return timingSafeEqual(derived, expected);
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
}

export async function signAccessToken(
  payload: Omit<AccessTokenPayload, 'iat' | 'exp'>,
  secret: string,
  nowSec: number = Math.floor(Date.now() / 1000)
): Promise<{ token: string; expiresAt: number }> {
  const header = { alg: 'HS256', typ: 'JWT' };
  const exp = nowSec + ACCESS_TOKEN_TTL_SEC;
  const body: AccessTokenPayload = { ...payload, iat: nowSec, exp };
  const encodedHeader = bytesToBase64Url(encoder.encode(JSON.stringify(header)));
  const encodedPayload = bytesToBase64Url(encoder.encode(JSON.stringify(body)));
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const key = await importHmacKey(secret);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(signingInput));
  return {
    token: `${signingInput}.${bytesToBase64Url(new Uint8Array(signature))}`,
    expiresAt: exp * 1000,
  };
}

export async function verifyAccessToken(
  token: string,
  secret: string,
  nowSec: number = Math.floor(Date.now() / 1000)
): Promise<AccessTokenPayload | null> {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [encodedHeader, encodedPayload, encodedSignature] = parts;
  try {
    const header = JSON.parse(decoder.decode(base64UrlToBytes(encodedHeader))) as {
      alg?: string;
    };
    if (header.alg !== 'HS256') return null;
    const key = await importHmacKey(secret);
    const expectedSig = new Uint8Array(
      await crypto.subtle.sign('HMAC', key, encoder.encode(`${encodedHeader}.${encodedPayload}`))
    );
    const actualSig = base64UrlToBytes(encodedSignature);
    if (!timingSafeEqual(expectedSig, actualSig)) return null;
    const payload = JSON.parse(decoder.decode(base64UrlToBytes(encodedPayload))) as AccessTokenPayload;
    if (!payload || typeof payload.sub !== 'string' || typeof payload.exp !== 'number') return null;
    if (payload.exp <= nowSec) return null;
    return payload;
  } catch {
    return null;
  }
}

export function extractBearerToken(request: Request): string | null {
  const header = request.headers.get('Authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : null;
}

export async function signMediaStreamToken(
  payload: { sub: string; bookId: string; kind: 'pdf' | 'audio' },
  secret: string,
  nowSec: number = Math.floor(Date.now() / 1000)
): Promise<{ token: string; expiresAt: number }> {
  const exp = nowSec + MEDIA_STREAM_TOKEN_TTL_SEC;
  const body: MediaStreamTokenPayload = {
    sub: payload.sub,
    bookId: payload.bookId,
    kind: payload.kind,
    purpose: 'media-stream',
    iat: nowSec,
    exp,
  };
  const encodedPayload = bytesToBase64Url(encoder.encode(JSON.stringify(body)));
  const key = await importHmacKey(secret);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(encodedPayload));
  return {
    token: `${encodedPayload}.${bytesToBase64Url(new Uint8Array(signature))}`,
    expiresAt: exp * 1000,
  };
}

export async function verifyMediaStreamToken(
  token: string,
  secret: string,
  nowSec: number = Math.floor(Date.now() / 1000)
): Promise<{ sub: string; bookId: string; kind: 'pdf' | 'audio' } | null> {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encodedPayload, encodedSignature] = parts;
  if (!encodedPayload || !encodedSignature) return null;
  try {
    const key = await importHmacKey(secret);
    const expectedSig = new Uint8Array(
      await crypto.subtle.sign('HMAC', key, encoder.encode(encodedPayload))
    );
    const actualSig = base64UrlToBytes(encodedSignature);
    if (!timingSafeEqual(expectedSig, actualSig)) return null;
    const payload = JSON.parse(decoder.decode(base64UrlToBytes(encodedPayload))) as Partial<MediaStreamTokenPayload>;
    if (
      !payload ||
      payload.purpose !== 'media-stream' ||
      typeof payload.sub !== 'string' ||
      !payload.sub ||
      typeof payload.bookId !== 'string' ||
      !payload.bookId ||
      (payload.kind !== 'pdf' && payload.kind !== 'audio') ||
      typeof payload.exp !== 'number' ||
      payload.exp <= nowSec
    ) {
      return null;
    }
    return { sub: payload.sub, bookId: payload.bookId, kind: payload.kind };
  } catch {
    return null;
  }
}
