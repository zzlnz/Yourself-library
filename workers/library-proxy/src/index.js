/**
 * LexiScope 书库代理 Worker（Cloudflare Workers）
 *
 * 作用：把浏览器的书库请求转发到 GitHub Release 附件，并补齐 GitHub 直链缺失的能力：
 * - Access-Control-Allow-Origin（Release 附件无 CORS 头，浏览器 fetch 会被拦截）
 * - 正确的 Content-Type（Release 附件统一为 application/octet-stream + nosniff，音频会被拒播）
 * - 透传 Range / 206 与条件请求头（PDF 分页加载、音频拖动进度需要）
 *
 * 路径映射：/<任意层级>/<文件名> → https://github.com/<owner>/<repo>/releases/download/<tag>/<文件名>
 * （Release 附件不支持目录，故统一拍平为文件名，与 scripts/library-release.mjs 的暂存规则一致）
 *
 * 可配置环境变量（Cloudflare Worker Settings → Variables）：
 * - GITHUB_OWNER / GITHUB_REPO / LIBRARY_TAG：Release 所在仓库与 tag，默认见下方常量
 * - ALLOWED_ORIGIN：允许的前端来源，默认 "*"（可改为 https://<owner>.github.io）
 */
const DEFAULT_OWNER = 'zzlnz';
const DEFAULT_REPO = 'Yourself-library';
const DEFAULT_TAG = 'library-v1';

const MIME_BY_EXT = {
  pdf: 'application/pdf',
  mp3: 'audio/mpeg',
  json: 'application/json; charset=utf-8',
};

const PASS_REQUEST_HEADERS = ['range', 'if-range', 'if-none-match', 'if-modified-since'];
const PASS_RESPONSE_HEADERS = ['content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified'];

export function resolveAssetName(pathname) {
  const segments = pathname.split('/').filter(Boolean);
  if (segments.length === 0) return null;
  let name;
  try {
    name = decodeURIComponent(segments[segments.length - 1]);
  } catch {
    return null;
  }
  if (name.includes('..') || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) return null;
  return name;
}

export function contentTypeFor(name) {
  const dot = name.lastIndexOf('.');
  const ext = dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}

function corsHeaders(env) {
  return {
    'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Range, If-Range, If-None-Match, If-Modified-Since',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges, Content-Type, ETag',
  };
}

/** 手动跟随 302（GitHub → 签名附件地址），确保 Range 等请求头不会在跳转中丢失 */
async function fetchFollowingRedirects(url, headers) {
  let currentUrl = url;
  for (let hop = 0; hop < 3; hop += 1) {
    const res = await fetch(currentUrl, { method: 'GET', headers, redirect: 'manual' });
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }
    return res;
  }
  throw new Error('Too many redirects');
}

export default {
  async fetch(request, env = {}) {
    const cors = corsHeaders(env);
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405, headers: { ...cors, Allow: 'GET, HEAD, OPTIONS' } });
    }

    const url = new URL(request.url);
    const name = resolveAssetName(url.pathname);
    if (!name) {
      return new Response('Not Found', { status: 404, headers: cors });
    }

    const owner = env.GITHUB_OWNER || DEFAULT_OWNER;
    const repo = env.GITHUB_REPO || DEFAULT_REPO;
    const tag = env.LIBRARY_TAG || DEFAULT_TAG;
    const upstreamUrl = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(name)}`;

    const upstreamHeaders = new Headers();
    for (const key of PASS_REQUEST_HEADERS) {
      const value = request.headers.get(key);
      if (value) upstreamHeaders.set(key, value);
    }

    let upstream;
    try {
      upstream = await fetchFollowingRedirects(upstreamUrl, upstreamHeaders);
    } catch {
      return new Response('Upstream fetch failed', { status: 502, headers: cors });
    }

    if (upstream.status === 404) {
      return new Response('Asset Not Found', { status: 404, headers: cors });
    }
    if (upstream.status === 416) {
      const headers = new Headers(cors);
      const contentRange = upstream.headers.get('content-range');
      if (contentRange) headers.set('Content-Range', contentRange);
      return new Response(null, { status: 416, headers });
    }
    if (!upstream.ok && upstream.status !== 304) {
      return new Response('Upstream Error', { status: 502, headers: cors });
    }

    const headers = new Headers(cors);
    headers.set('Content-Type', contentTypeFor(name));
    headers.set('Cache-Control', name === 'manifest.json' ? 'no-cache' : 'public, max-age=86400');
    for (const key of PASS_RESPONSE_HEADERS) {
      const value = upstream.headers.get(key);
      if (value) headers.set(key, value);
    }
    if (upstream.status === 304) {
      return new Response(null, { status: 304, headers });
    }
    if (!headers.has('Accept-Ranges')) headers.set('Accept-Ranges', 'bytes');
    if (request.method === 'HEAD') {
      return new Response(null, { status: upstream.status, headers });
    }
    return new Response(upstream.body, { status: upstream.status, headers });
  },
};
