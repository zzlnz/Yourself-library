import { memo, useEffect, useRef, useState, type CSSProperties } from 'react';
import type { PDFDocumentProxy, RenderTask, TextLayer } from 'pdfjs-dist';
import { configurePdfWorker } from '../../lib/pdfjs';
import { mapMatchToSpans, type CropRect } from '../../lib/pdfReaderState';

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
  const [textVersion, setTextVersion] = useState(0);
  const [highlightRects, setHighlightRects] = useState<HighlightRect[]>([]);

  const cropW = crop?.w ?? 1;
  const cropH = crop?.h ?? 1;
  const cssWidth = Math.max(1, baseWidth * cropW * cssScale);
  const cssHeight = Math.max(1, baseHeight * cropH * cssScale);

  // 1) Canvas 渲染（仅在防抖后的 renderScale / 裁边变化时重绘）
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let disposed = false;
    let task: RenderTask | null = null;

    const run = async () => {
      try {
        const page = await doc.getPage(pageNumber);
        if (disposed) return;
        const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, MAX_PIXEL_RATIO);
        let pixelScale = renderScale * dpr;
        const longest = Math.max(baseWidth, baseHeight) * pixelScale;
        if (longest > MAX_CANVAS_EDGE) pixelScale *= MAX_CANVAS_EDGE / longest;
        const viewport = page.getViewport({ scale: pixelScale });
        const offsetX = crop ? crop.x * viewport.width : 0;
        const offsetY = crop ? crop.y * viewport.height : 0;
        const targetW = Math.max(1, Math.floor(crop ? crop.w * viewport.width : viewport.width));
        const targetH = Math.max(1, Math.floor(crop ? crop.h * viewport.height : viewport.height));
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const params: Parameters<typeof page.render>[0] = { canvas, canvasContext: ctx, viewport };
        if (crop) {
          // pdf.js 的 transform 在 viewport 变换之前（canvas 像素空间）应用：平移裁掉留白
          params.transform = [1, 0, 0, 1, -Math.round(offsetX), -Math.round(offsetY)];
        }
        task = page.render(params);
        await task.promise;
      } catch (err) {
        const name = err && typeof err === 'object' && 'name' in err ? String((err as { name?: unknown }).name) : '';
        if (name === 'RenderingCancelledException' || name === 'AbortException') return;
        if (!disposed) console.warn('PDF 页面渲染失败', err);
      }
    };
    void run();

    return () => {
      disposed = true;
      if (task) {
        try {
          task.cancel();
        } catch {
          // 任务已结束
        }
      }
    };
  }, [doc, pageNumber, baseWidth, baseHeight, renderScale, crop]);

  // 2) 透明文本层（仅可见页；缩放停手后按新分辨率重建）
  useEffect(() => {
    const host = textHostRef.current;
    if (!showTextLayer || !host) return;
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
