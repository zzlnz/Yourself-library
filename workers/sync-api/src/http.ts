/** 统一 JSON 响应、CORS 与请求体解析 */

export class ApiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export function jsonResponse(
  data: unknown,
  status = 200,
  headers: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...headers,
    },
  });
}

const encoder = new TextEncoder();

export function isOriginAllowed(
  request: Request,
  env: { ALLOWED_ORIGIN?: string }
): boolean {
  const configured = (env.ALLOWED_ORIGIN ?? '*').trim();
  if (!configured || configured === '*') return true;
  const origin = request.headers.get('Origin');
  if (!origin) return true;
  const list = configured
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return list.includes(origin);
}

/** 解析允许来源：支持 "*" 或逗号分隔白名单，命中则回显 Origin */
export function resolveAllowedOrigin(
  request: Request,
  env: { ALLOWED_ORIGIN?: string }
): string {
  const configured = (env.ALLOWED_ORIGIN ?? '*').trim();
  if (!configured || configured === '*') return '*';
  const origin = request.headers.get('Origin') ?? '';
  const list = configured
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  if (origin && list.includes(origin)) return origin;
  return list[0] ?? '*';
}

export function corsHeaders(
  request: Request,
  env: { ALLOWED_ORIGIN?: string }
): Record<string, string> {
  const allowed = resolveAllowedOrigin(request, env);
  const headers: Record<string, string> = {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, Range, If-Range, X-File-Name',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges, Content-Type, ETag',
    'Access-Control-Max-Age': '86400',
  };
  if (allowed !== '*') headers.Vary = 'Origin';
  return headers;
}

export async function readJsonBody<T = Record<string, unknown>>(
  request: Request,
  maxBytes = 64 * 1024
): Promise<T> {
  const contentLengthHeader = request.headers.get('Content-Length');
  if (contentLengthHeader) {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      throw new ApiError(413, '请求数据过大，请精简后重试');
    }
  }
  let text: string;
  try {
    text = await request.text();
  } catch {
    throw new ApiError(400, '请求体不是合法的 JSON');
  }
  if (encoder.encode(text).byteLength > maxBytes) {
    throw new ApiError(413, '请求数据过大，请精简后重试');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ApiError(400, '请求体不是合法的 JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ApiError(400, '请求体必须是 JSON 对象');
  }
  return parsed as T;
}
