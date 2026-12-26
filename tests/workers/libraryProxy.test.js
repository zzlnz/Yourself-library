import { afterEach, describe, expect, it, vi } from 'vitest';
import worker, { contentTypeFor, resolveAssetName } from '../../workers/library-proxy/src/index.js';

const env = {
  GITHUB_OWNER: 'octo',
  GITHUB_REPO: 'reader',
  LIBRARY_TAG: 'library-v1',
  ALLOWED_ORIGIN: 'https://octo.github.io',
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('书库代理 Worker（GitHub Releases 转发）', () => {
  it('从任意层级路径提取扁平附件名，并拒绝非法文件名', () => {
    expect(resolveAssetName('/manifest.json')).toBe('manifest.json');
    expect(resolveAssetName('/books/ng-l1-frogs.pdf')).toBe('ng-l1-frogs.pdf');
    expect(resolveAssetName('/audio/_extras/extra-bats.mp3')).toBe('extra-bats.mp3');
    expect(resolveAssetName('/')).toBeNull();
    expect(resolveAssetName('/books/bad%20name.pdf')).toBeNull();
    expect(resolveAssetName('/books/%2e%2e')).toBeNull();
  });

  it('按扩展名返回正确 Content-Type', () => {
    expect(contentTypeFor('a.pdf')).toBe('application/pdf');
    expect(contentTypeFor('a.mp3')).toBe('audio/mpeg');
    expect(contentTypeFor('manifest.json')).toBe('application/json; charset=utf-8');
    expect(contentTypeFor('other.bin')).toBe('application/octet-stream');
  });

  it('OPTIONS 预检返回 204 与 CORS 头', async () => {
    const res = await worker.fetch(new Request('https://proxy.test/books/a.pdf', { method: 'OPTIONS' }), env);
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe('https://octo.github.io');
    expect(res.headers.get('access-control-allow-methods')).toContain('GET');
    expect(res.headers.get('access-control-allow-headers')).toContain('Range');
  });

  it('映射到 Release 附件地址、手动跟随 302 并透传 Range 206 与 CORS/MIME', async () => {
    const calls = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init) => {
        calls.push({ url: String(url), headers: new Headers(init.headers), redirect: init.redirect });
        if (calls.length === 1) {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://release-assets.example/signed?sig=1' },
          });
        }
        return new Response(new Uint8Array([37, 80, 68, 70]), {
          status: 206,
          headers: {
            'content-type': 'application/octet-stream',
            'content-range': 'bytes 0-3/1000',
            'content-length': '4',
            'accept-ranges': 'bytes',
          },
        });
      })
    );

    const request = new Request('https://proxy.test/books/ng-l1-frogs.pdf', {
      headers: { Range: 'bytes=0-3', Origin: 'https://octo.github.io' },
    });
    const res = await worker.fetch(request, env);

    expect(calls[0].url).toBe('https://github.com/octo/reader/releases/download/library-v1/ng-l1-frogs.pdf');
    expect(calls[0].redirect).toBe('manual');
    expect(calls[0].headers.get('range')).toBe('bytes=0-3');
    expect(calls[1].url).toBe('https://release-assets.example/signed?sig=1');
    expect(calls[1].headers.get('range')).toBe('bytes=0-3');

    expect(res.status).toBe(206);
    expect(res.headers.get('access-control-allow-origin')).toBe('https://octo.github.io');
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('content-range')).toBe('bytes 0-3/1000');
    expect(res.headers.get('cache-control')).toBe('public, max-age=86400');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([37, 80, 68, 70]));
  });

  it('音频与 manifest 的 MIME 正确，manifest 不缓存', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    const manifestRes = await worker.fetch(new Request('https://proxy.test/manifest.json'), env);
    expect(manifestRes.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(manifestRes.headers.get('cache-control')).toBe('no-cache');

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }))
    );
    const audioRes = await worker.fetch(new Request('https://proxy.test/audio/_extras/extra-bats.mp3'), env);
    expect(audioRes.headers.get('content-type')).toBe('audio/mpeg');
  });

  it('上游 404 与非法请求返回带 CORS 头的错误响应', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('nope', { status: 404 }))
    );
    const missing = await worker.fetch(new Request('https://proxy.test/books/none.pdf'), env);
    expect(missing.status).toBe(404);
    expect(missing.headers.get('access-control-allow-origin')).toBe('https://octo.github.io');

    const post = await worker.fetch(new Request('https://proxy.test/books/a.pdf', { method: 'POST' }), env);
    expect(post.status).toBe(405);
    expect(post.headers.get('access-control-allow-origin')).toBe('https://octo.github.io');

    const bad = await worker.fetch(new Request('https://proxy.test/'), env);
    expect(bad.status).toBe(404);
  });
});
