/**
 * PDF.js 自定义 Worker 入口（兼容旧版浏览器内核）
 *
 * pdfjs-dist v6 大量使用 Map / WeakMap.prototype.getOrInsertComputed（较新的 JS 提案）。
 * Safari 与较旧 Chromium 尚未实现该方法，会导致 PDF 渲染报错：
 *   TypeError: ...getOrInsertComputed is not a function
 * 因此先在 worker 线程补上 polyfill，再加载 pdf.worker 模块。
 */
type UpsertProto = {
  getOrInsertComputed?: (key: unknown, callbackfn: (key: unknown) => unknown) => unknown;
  has(key: unknown): boolean;
  get(key: unknown): unknown;
  set(key: unknown, value: unknown): unknown;
};

function installUpsertPolyfill(proto: UpsertProto | undefined): void {
  if (!proto || typeof proto.getOrInsertComputed === 'function') return;
  Object.defineProperty(proto, 'getOrInsertComputed', {
    value: function getOrInsertComputed(key: unknown, callbackfn: (key: unknown) => unknown) {
      if (this.has(key)) return this.get(key);
      const value = callbackfn(key);
      this.set(key, value);
      return value;
    },
    writable: true,
    configurable: true,
  });
}

installUpsertPolyfill(Map.prototype as unknown as UpsertProto);
installUpsertPolyfill(WeakMap.prototype as unknown as UpsertProto);

// 必须用顶层 await 等 pdf.worker 完成初始化（挂上 onmessage）后再结束入口模块执行，
// 否则主线程立即发来的握手消息会在 worker 尚未就绪时丢失，导致打开 PDF 永远挂起。
await import('pdfjs-dist/build/pdf.worker.mjs');

export {};
