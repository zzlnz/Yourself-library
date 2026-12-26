import type { PDFDocumentProxy } from 'pdfjs-dist';
import { detectCropRectFromPixels, type CropRect } from './pdfReaderState';

const CROP_SCAN_WIDTH = 200;
const THUMB_MAX_CACHE = 48;

const cropCache = new WeakMap<PDFDocumentProxy, Map<number, Promise<CropRect | null>>>();
const thumbCache = new WeakMap<PDFDocumentProxy, Map<number, string>>();

/**
 * 低分辨率扫描页面像素，计算自动裁边矩形（结果按文档 + 页码缓存，失败回退 null 不裁切）
 */
export function detectPdfPageCropRect(doc: PDFDocumentProxy, pageNumber: number): Promise<CropRect | null> {
  let perDoc = cropCache.get(doc);
  if (!perDoc) {
    perDoc = new Map<number, Promise<CropRect | null>>();
    cropCache.set(doc, perDoc);
  }
  const cached = perDoc.get(pageNumber);
  if (cached) return cached;

  const task = (async (): Promise<CropRect | null> => {
    try {
      const page = await doc.getPage(pageNumber);
      const base = page.getViewport({ scale: 1 });
      const scale = Math.max(0.02, CROP_SCAN_WIDTH / Math.max(1, base.width));
      const viewport = page.getViewport({ scale });
      const width = Math.max(1, Math.floor(viewport.width));
      const height = Math.max(1, Math.floor(viewport.height));
      // 超高页面限制像素总量，避免扫描内存过大
      const maxPixels = 200 * 400;
      const factor = width * height > maxPixels ? Math.sqrt(maxPixels / (width * height)) : 1;
      const scanViewport = factor < 1 ? page.getViewport({ scale: scale * factor }) : viewport;
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.floor(scanViewport.width));
      canvas.height = Math.max(1, Math.floor(scanViewport.height));
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;
      await page.render({ canvas, canvasContext: ctx, viewport: scanViewport }).promise;
      if (canvas.width <= 0 || canvas.height <= 0) return null;
      const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
      canvas.width = 0;
      canvas.height = 0;
      return detectCropRectFromPixels(image.data, image.width, image.height);
    } catch {
      return null;
    }
  })();

  perDoc.set(pageNumber, task);
  return task;
}

/** 生成指定页的低分辨率缩略图（dataURL，按文档缓存） */
export async function renderPdfPageThumbnail(
  doc: PDFDocumentProxy,
  pageNumber: number,
  targetWidth = 96
): Promise<string | null> {
  let perDoc = thumbCache.get(doc);
  if (!perDoc) {
    perDoc = new Map<number, string>();
    thumbCache.set(doc, perDoc);
  }
  const cached = perDoc.get(pageNumber);
  if (cached) return cached;
  try {
    const page = await doc.getPage(pageNumber);
    const base = page.getViewport({ scale: 1 });
    const scale = Math.max(0.03, targetWidth / Math.max(1, base.width));
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    await page.render({ canvas, canvasContext: ctx, viewport }).promise;
    if (canvas.width <= 0 || canvas.height <= 0) return null;
    const url = canvas.toDataURL('image/jpeg', 0.72);
    canvas.width = 0;
    canvas.height = 0;
    perDoc.set(pageNumber, url);
    if (perDoc.size > THUMB_MAX_CACHE) {
      const first = perDoc.keys().next().value;
      if (first !== undefined) perDoc.delete(first);
    }
    return url;
  } catch {
    return null;
  }
}
