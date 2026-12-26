import { memo, useEffect, useRef, useState, type CSSProperties } from 'react';
import type { PDFDocumentProxy, RenderTask, TextLayer } from 'pdfjs-dist';
import { configurePdfWorker } from '@/lib/media/pdfjs';
import { mapMatchToSpans, type CropRect } from '@/lib/media/pdfReaderState';

export interface PageSize {
  /** PDF 原始单位（scale=1）宽高 */
  width: number;
  height: number;
}

export interface PageHighlight {
  start: number;
  end: number;
  active: boolean;
}

interface PdfPageCanvasProps {
  doc: PDFDocumentProxy;
  /** 1-indexed 页码 */
  pageNumber: number;
  baseWidth: number;
  baseHeight: number;
  /** 实时展示缩放（css px / pdf 单位） */
  cssScale: number;
  /** 120ms 防抖后的重绘缩放（用于 canvas 物理像素与文本层） */
  renderScale: number;
  crop: CropRect | null;
  /** 是否渲染透明文本层（仅当前可见页需要，用于原生选词复制与搜索高亮定位） */
  showTextLayer: boolean;
  highlights?: PageHighlight[];
  className?: string;
  style?: CSSProperties;
}

interface HighlightRect {
  left: number;
  top: number;
  width: number;
  height: number;
  active: boolean;
}

const MAX_CANVAS_EDGE = 4096;
const MAX_PIXEL_RATIO = 3;
const MAX_MOBILE_PIXEL_RATIO = 2;
const MAX_MOBILE_CANVAS_PIXELS = 3_600_000;
const MAX_DESKTOP_CANVAS_PIXELS = 12_000_000;

/**
 * 单页 HiDPI Canvas：
 * - 物理像素 = viewport × devicePixelRatio（上限保护），CSS 尺寸保持实时缩放
 * - 自动裁边只通过渲染平移裁切视觉显示框，不修改原 PDF 像素
 * - 透明文本层仅提供原生选词/复制与书内搜索高亮，不绑定任何划词菜单
 */
export const PdfPageCanvas = memo(function PdfPageCanvas({
  doc,
  pageNumber,
  baseWidth,
  baseHeight,
  cssScale,
  renderScale,
  crop,
  showTextLayer,
  highlights,
  className,
  style,
}: PdfPageCanvasProps) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textHostRef = useRef<HTMLDivElement>(null);
  const textDivsRef = useRef<HTMLSpanElement[]>([]);
  const activeRenderRef = useRef<{ task: RenderTask; done: Promise<void> } | null>(null);
  const [textVersion, setTextVersion] = useState(0);
  const [highlightRects, setHighlightRects] = useState<HighlightRect[]>([]);
  const [renderError, setRenderError] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  const cropW = crop?.w ?? 1;
  const cropH = crop?.h ?? 1;
  const cssWidth = Math.max(1, baseWidth * cropW * cssScale);
  const cssHeight = Math.max(1, baseHeight * cropH * cssScale);

  // 卸载时显式归零 Canvas 像素尺寸，立即释放 iOS Safari / WebKit GPU 显存，避免长滚动白屏
  useEffect(() => {
    return () => {
      const canvas = canvasRef.current;
      const active = activeRenderRef.current;
      activeRenderRef.current = null;
      const releaseCanvas = () => {
        if (!canvas) return;
        canvas.width = 0;
        canvas.height = 0;
      };
      if (active) {
        try {
          active.task.cancel();
        } catch {
          // 任务已结束
        }
        void active.done.then(releaseCanvas);
      } else {
        releaseCanvas();
      }
    };
  }, []);

  // 1) Canvas 渲染（严格串行化同一 Canvas 的渲染任务，避免 pdf.js 并发占用报错导致白页）
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !(renderScale > 0)) return;
    let disposed = false;
    setRenderError(false);

    const run = async () => {
      // 先取消并等待上一次在途渲染彻底释放该 Canvas，再开启新渲染
      const prev = activeRenderRef.current;
      if (prev) {
        try {
          prev.task.cancel();
        } catch {
          // 任务已结束
        }
        await prev.done;
      }
      if (disposed) return;

      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (disposed) return;
        let task: RenderTask | null = null;
        try {
          const page = await doc.getPage(pageNumber);
          if (disposed) return;
          const rawDpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
          const isCoarse =
            typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: coarse)').matches);
          const dpr = Math.min(rawDpr, isCoarse ? MAX_MOBILE_PIXEL_RATIO : MAX_PIXEL_RATIO);
          let pixelScale = Math.max(0.05, renderScale * dpr);
          const longest = Math.max(baseWidth, baseHeight) * pixelScale;
          if (longest > MAX_CANVAS_EDGE) pixelScale *= MAX_CANVAS_EDGE / longest;
          const maxPixels = isCoarse ? MAX_MOBILE_CANVAS_PIXELS : MAX_DESKTOP_CANVAS_PIXELS;
          const projectedPixels = baseWidth * cropW * pixelScale * (baseHeight * cropH * pixelScale);
          if (projectedPixels > maxPixels) {
            pixelScale *= Math.sqrt(maxPixels / projectedPixels);
          }

          const viewport = page.getViewport({ scale: pixelScale });
          const offsetX = crop ? crop.x * viewport.width : 0;
          const offsetY = crop ? crop.y * viewport.height : 0;
          const targetW = Math.max(1, Math.floor(crop ? crop.w * viewport.width : viewport.width));
          const targetH = Math.max(1, Math.floor(crop ? crop.h * viewport.height : viewport.height));

          // 再次确认没有其他在途任务
          const pending = activeRenderRef.current;
          if (pending) {
            try {
              pending.task.cancel();
            } catch {
              // ignore
            }
            await pending.done;
          }
          if (disposed) return;

          canvas.width = targetW;
          canvas.height = targetH;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            throw new Error('无法获取 Canvas 2D 上下文');
          }
          const params: Parameters<typeof page.render>[0] = { canvas, canvasContext: ctx, viewport };
          if (crop) {
            // pdf.js 的 transform 在 viewport 变换之前（canvas 像素空间）应用：平移裁掉留白
            params.transform = [1, 0, 0, 1, -Math.round(offsetX), -Math.round(offsetY)];
          }
          task = page.render(params);
          const done = task.promise.then(
            () => undefined,
            () => undefined
          );
          activeRenderRef.current = { task, done };
          await task.promise;
          if (activeRenderRef.current?.task === task) {
            activeRenderRef.current = null;
          }
          if (!disposed) setRenderError(false);
          return;
        } catch (err) {
          if (task && activeRenderRef.current?.task === task) {
            activeRenderRef.current = null;
          }
          const name = err && typeof err === 'object' && 'name' in err ? String((err as { name?: unknown }).name) : '';
          if (name === 'RenderingCancelledException' || name === 'AbortException' || disposed) return;
          if (attempt === 0) {
            await new Promise((resolve) => window.setTimeout(resolve, 90));
            continue;
          }
          if (!disposed) {
            console.warn('PDF 页面渲染失败', err);
            setRenderError(true);
          }
        }
      }
    };
    void run();

    return () => {
      disposed = true;
      const active = activeRenderRef.current;
      if (active) {
        try {
          active.task.cancel();
        } catch {
          // 任务已结束
        }
      }
    };
  }, [doc, pageNumber, baseWidth, baseHeight, cropW, cropH, renderScale, crop, retryCount]);

  // 2) 透明文本层（仅可见页；缩放停手后按新分辨率重建）
  useEffect(() => {
    const host = textHostRef.current;
    if (!showTextLayer || !host || !(renderScale > 0)) return;
    let disposed = false;
    let layer: TextLayer | null = null;
    textDivsRef.current = [];
    host.innerHTML = '';
    host.style.setProperty('--scale-factor', String(renderScale));
    host.style.setProperty('--total-scale-factor', String(renderScale));
    host.style.setProperty('--scale-round-x', '1px');
    host.style.setProperty('--scale-round-y', '1px');

    const run = async () => {
      try {
        const pdfjs = await configurePdfWorker();
        const page = await doc.getPage(pageNumber);
        if (disposed) return;
        const viewport = page.getViewport({ scale: renderScale });
        layer = new pdfjs.TextLayer({
          textContentSource: page.streamTextContent(),
          container: host,
          viewport,
        });
        await layer.render();
        if (disposed) return;
        textDivsRef.current = layer.textDivs as HTMLSpanElement[];
        setTextVersion((v) => v + 1);
      } catch {
        // 文本层失败不影响阅读
      }
    };
    void run();

    return () => {
      disposed = true;
      try {
        layer?.cancel();
      } catch {
        // ignore
      }
      textDivsRef.current = [];
      host.innerHTML = '';
    };
  }, [doc, pageNumber, renderScale, showTextLayer]);

  // 3) 文本层位置跟随实时缩放（防抖重绘期间用 CSS transform 平滑贴合）
  useEffect(() => {
    const host = textHostRef.current;
    if (!host) return;
    const ratio = renderScale > 0 ? cssScale / renderScale : 1;
    host.style.left = `${-(crop?.x ?? 0) * baseWidth * cssScale}px`;
    host.style.top = `${-(crop?.y ?? 0) * baseHeight * cssScale}px`;
    host.style.transform = `scale(${ratio})`;
  }, [cssScale, renderScale, crop, baseWidth, baseHeight, showTextLayer]);

  // 4) 书内搜索高亮矩形（基于已渲染文本 span 的几何位置）
  useEffect(() => {
    if (!showTextLayer || !highlights || highlights.length === 0) {
      setHighlightRects((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    const wrapper = wrapperRef.current;
    if (!wrapper) return;
    const spans = textDivsRef.current.filter((span) => span.isConnected);
    if (spans.length === 0) {
      setHighlightRects([]);
      return;
    }
    const spanLengths = spans.map((span) => (span.textContent ?? '').length);
    const wrapRect = wrapper.getBoundingClientRect();
    const rects: HighlightRect[] = [];
    for (const hl of highlights) {
      const slices = mapMatchToSpans(spanLengths, hl.start, hl.end);
      for (const slice of slices) {
        const span = spans[slice.spanIndex];
        if (!span) continue;
        const r = span.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        const left = r.left - wrapRect.left + r.width * slice.ratioStart;
        const width = Math.max(2, r.width * (slice.ratioEnd - slice.ratioStart));
        rects.push({
          left,
          top: r.top - wrapRect.top,
          width,
          height: r.height,
          active: hl.active,
        });
      }
    }
    setHighlightRects(rects);
  }, [textVersion, highlights, showTextLayer, renderScale, cssScale, crop]);

  return (
    <div
      ref={wrapperRef}
      data-pdf-page={pageNumber}
      className={`relative shrink-0 overflow-hidden rounded-[3px] bg-white ${className ?? ''}`}
      style={{
        width: cssWidth,
        height: cssHeight,
        boxShadow: 'var(--reader-page-shadow)',
        ...style,
      }}
    >
      <canvas
        ref={canvasRef}
        className="block"
        style={{ width: cssWidth, height: cssHeight }}
        aria-label={`第 ${pageNumber} 页`}
      />
      {renderError && (
        <div
          className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-white/95 px-3 text-center"
          data-pdf-interactive
        >
          <span className="text-xs font-medium" style={{ color: 'var(--reader-text-secondary)' }}>
            第 {pageNumber} 页渲染受限
          </span>
          <button
            type="button"
            onClick={() => setRetryCount((v) => v + 1)}
            className="min-h-[36px] cursor-pointer rounded-full px-3.5 text-xs font-semibold text-white focus-visible:outline-2! focus-visible:outline-offset-2! focus-visible:outline-[var(--reader-accent)]!"
            style={{ backgroundColor: 'color-mix(in srgb, var(--reader-accent) 82%, #000)' }}
          >
            重新渲染
          </button>
        </div>
      )}
      {showTextLayer && <div ref={textHostRef} className="pdf-text-layer textLayer" />}
      {highlightRects.map((rect, index) => (
        <div
          key={index}
          aria-hidden="true"
          className="pointer-events-none absolute"
          style={{
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
            backgroundColor: rect.active ? 'rgba(255, 159, 10, 0.48)' : 'rgba(255, 214, 10, 0.38)',
            borderRadius: 3,
          }}
        />
      ))}
    </div>
  );
});
