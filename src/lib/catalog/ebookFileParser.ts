import type { TopicKey } from '@/types/lexiscope';
import type { ImportedBookCandidate } from './bookImporter';
import { openPdfDocumentFromBytes } from '@/lib/media/pdfjs';
import {
  cleanTitleFromFilename,
  countEnglishWords,
  estimateLexileFromText,
  inferSeriesFromContext,
  inferStageFromBookInfo,
  inferTopicsFromTitle,
} from './readabilityEstimator';

export interface CollectedEbookFile {
  file: File;
  folderName?: string;
  relativePath: string;
  format: 'EPUB' | 'PDF';
}

export interface CollectedAudioFile {
  file: File;
  folderName?: string;
  relativePath: string;
  ext: 'mp3' | 'm4a' | 'ogg' | 'wav';
}

export interface ParsedEbookResult {
  fileName: string;
  format: 'EPUB' | 'PDF';
  candidate?: ImportedBookCandidate;
  isScannedPdf?: boolean;
  pageCount?: number;
  textExcerpt?: string;
  coverImageBase64?: string;
  note?: string;
  error?: string;
}

export interface EbookParseDefaults {
  defaultSeries?: string;
  defaultTopic?: TopicKey;
  markAcquired?: boolean;
}

const EBOOK_EXT_REGEX = /\.(epub|pdf)$/i;
export const AUDIO_EXT_REGEX = /\.(mp3|m4a|ogg|wav)$/i;
const MAX_EXCERPT_CHARS = 450;
const MAX_COVER_BASE64_CHARS = 90_000;

interface WebKitFileSystemEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath: string;
  file?: (success: (file: File) => void, error?: (err: unknown) => void) => void;
  createReader?: () => {
    readEntries: (success: (entries: WebKitFileSystemEntry[]) => void, error?: (err: unknown) => void) => void;
  };
}

function shouldIgnoreSystemPath(path: string, name: string): boolean {
  if (!name) return true;
  if (name === '.DS_Store' || name.startsWith('._') || name.startsWith('.')) return true;
  if (path.includes('__MACOSX')) return true;
  return false;
}

function extractParentFolder(relativePath: string): string | undefined {
  const parts = relativePath.split('/').filter(Boolean);
  if (parts.length < 2) return undefined;
  return parts[parts.length - 2];
}

function getFormatFromName(name: string): 'EPUB' | 'PDF' | null {
  const match = name.match(EBOOK_EXT_REGEX);
  if (!match) return null;
  return match[1].toLowerCase() === 'epub' ? 'EPUB' : 'PDF';
}

async function readAllDirectoryEntries(entry: WebKitFileSystemEntry): Promise<WebKitFileSystemEntry[]> {
  if (!entry.createReader) return [];
  const reader = entry.createReader();
  const collected: WebKitFileSystemEntry[] = [];
  // Chromium / WebKit 的 readEntries 每次最多返回 100 条，需循环直至返回空数组
  while (true) {
    const batch = await new Promise<WebKitFileSystemEntry[]>((resolve, reject) => {
      reader.readEntries(resolve, reject);
    });
    if (!batch || batch.length === 0) break;
    collected.push(...batch);
  }
  return collected;
}

async function readFileFromEntry(entry: WebKitFileSystemEntry): Promise<File> {
  return new Promise<File>((resolve, reject) => {
    if (!entry.file) {
      reject(new Error('无法读取文件条目'));
      return;
    }
    entry.file(resolve, reject);
  });
}

function getAudioExtFromName(name: string): CollectedAudioFile['ext'] | null {
  const match = name.match(AUDIO_EXT_REGEX);
  if (!match) return null;
  return match[1].toLowerCase() as CollectedAudioFile['ext'];
}

export function normalizeMediaMatchKey(fileName: string): string {
  return fileName
    .replace(/\.[a-z0-9]+$/i, '')
    .toLowerCase()
    .replace(/[\[\]()（）{}·_—–-]+/g, ' ')
    .replace(/\b(?:read\s+aloud|audio\s+book|audiobook|audio|track|mp3|cd\s*\d+)\b/gi, ' ')
    .replace(/[^a-z0-9\u4e00-\u9fa5\s]/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 将电子书与同名配套音频自动配对：
 * 1. 同文件夹且归一化键相等优先配对（避免跨目录重名误配）
 * 2. 跨文件夹仅在归一化键唯一命中时配对
 */
export function pairEbookWithAudio(
  ebooks: CollectedEbookFile[],
  audios: CollectedAudioFile[]
): {
  pairs: Map<number, CollectedAudioFile>;
  unmatchedAudios: CollectedAudioFile[];
} {
  const pairs = new Map<number, CollectedAudioFile>();
  const usedAudioIdx = new Set<number>();

  // 第一轮：同文件夹精确归一化匹配
  const ebookKeyed = ebooks.map((e, idx) => ({
    idx,
    folder: (e.folderName ?? '').toLowerCase(),
    key: normalizeMediaMatchKey(e.file.name),
  }));
  const audioKeyed = audios.map((a, idx) => ({
    idx,
    folder: (a.folderName ?? '').toLowerCase(),
    key: normalizeMediaMatchKey(a.file.name),
  }));

  for (const eb of ebookKeyed) {
    if (!eb.key) continue;
    const sameFolderMatches = audioKeyed.filter(
      (au) => !usedAudioIdx.has(au.idx) && au.folder === eb.folder && au.key === eb.key
    );
    if (sameFolderMatches.length === 1) {
      const hit = sameFolderMatches[0];
      pairs.set(eb.idx, audios[hit.idx]);
      usedAudioIdx.add(hit.idx);
    }
  }

  // 第二轮：跨文件夹唯一归一化匹配
  for (const eb of ebookKeyed) {
    if (pairs.has(eb.idx) || !eb.key) continue;
    const globalMatches = audioKeyed.filter((au) => !usedAudioIdx.has(au.idx) && au.key === eb.key);
    if (globalMatches.length === 1) {
      const hit = globalMatches[0];
      pairs.set(eb.idx, audios[hit.idx]);
      usedAudioIdx.add(hit.idx);
    }
  }

  const unmatchedAudios = audios.filter((_, idx) => !usedAudioIdx.has(idx));
  return { pairs, unmatchedAudios };
}

async function traverseMediaEntry(
  entry: WebKitFileSystemEntry,
  ebooks: CollectedEbookFile[],
  audios: CollectedAudioFile[],
  skipped: { count: number }
): Promise<void> {
  if (shouldIgnoreSystemPath(entry.fullPath, entry.name)) {
    return;
  }
  if (entry.isFile) {
    const format = getFormatFromName(entry.name);
    const audioExt = format ? null : getAudioExtFromName(entry.name);
    if (!format && !audioExt) {
      skipped.count += 1;
      return;
    }
    try {
      const file = await readFileFromEntry(entry);
      const rel = entry.fullPath.replace(/^\/+/, '') || file.name;
      const folderName = extractParentFolder(rel);
      if (format) {
        ebooks.push({ file, folderName, relativePath: rel, format });
      } else if (audioExt) {
        audios.push({ file, folderName, relativePath: rel, ext: audioExt });
      }
    } catch {
      skipped.count += 1;
    }
    return;
  }
  if (entry.isDirectory) {
    try {
      const children = await readAllDirectoryEntries(entry);
      for (const child of children) {
        await traverseMediaEntry(child, ebooks, audios, skipped);
      }
    } catch {
      // 忽略单个无权限子目录
    }
  }
}

/**
 * 收集拖拽入内的电子书（.epub / .pdf）与配套音频（.mp3 / .m4a / .ogg / .wav）
 */
export async function collectDroppedMediaFiles(
  dataTransfer: DataTransfer
): Promise<{ ebooks: CollectedEbookFile[]; audios: CollectedAudioFile[]; skippedCount: number }> {
  const ebooks: CollectedEbookFile[] = [];
  const audios: CollectedAudioFile[] = [];
  const skipped = { count: 0 };

  const items = dataTransfer.items;
  if (items && items.length > 0 && typeof (items[0] as DataTransferItem & { webkitGetAsEntry?: () => unknown }).webkitGetAsEntry === 'function') {
    const entries: WebKitFileSystemEntry[] = [];
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i] as DataTransferItem & { webkitGetAsEntry?: () => WebKitFileSystemEntry | null };
      if (item.kind !== 'file') continue;
      const entry = item.webkitGetAsEntry?.();
      if (entry) entries.push(entry);
    }
    for (const entry of entries) {
      await traverseMediaEntry(entry, ebooks, audios, skipped);
    }
    return { ebooks, audios, skippedCount: skipped.count };
  }

  return collectSelectedMediaFiles(dataTransfer.files);
}

/**
 * 收集通过 `<input type="file">` 或 `webkitdirectory` 选择的电子书与配套音频
 */
export function collectSelectedMediaFiles(
  fileList: FileList | File[]
): { ebooks: CollectedEbookFile[]; audios: CollectedAudioFile[]; skippedCount: number } {
  const ebooks: CollectedEbookFile[] = [];
  const audios: CollectedAudioFile[] = [];
  let skippedCount = 0;
  const arr = Array.from(fileList);

  for (const file of arr) {
    const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
    if (shouldIgnoreSystemPath(rel, file.name)) {
      continue;
    }
    const format = getFormatFromName(file.name);
    if (format) {
      ebooks.push({ file, folderName: extractParentFolder(rel), relativePath: rel, format });
      continue;
    }
    const audioExt = getAudioExtFromName(file.name);
    if (audioExt) {
      audios.push({ file, folderName: extractParentFolder(rel), relativePath: rel, ext: audioExt });
      continue;
    }
    skippedCount += 1;
  }

  return { ebooks, audios, skippedCount };
}

/**
 * 收集拖拽入内的 `.epub` / `.pdf` 文件（向后兼容旧调用）
 */
export async function collectDroppedEbookFiles(
  dataTransfer: DataTransfer
): Promise<{ files: CollectedEbookFile[]; skippedCount: number }> {
  const res = await collectDroppedMediaFiles(dataTransfer);
  return { files: res.ebooks, skippedCount: res.skippedCount + res.audios.length };
}

/**
 * 收集通过 `<input type="file">` 或 `webkitdirectory` 选择的 `.epub` / `.pdf` 文件（向后兼容旧调用）
 */
export function collectSelectedEbookFiles(
  fileList: FileList | File[]
): { files: CollectedEbookFile[]; skippedCount: number } {
  const res = collectSelectedMediaFiles(fileList);
  return { files: res.ebooks, skippedCount: res.skippedCount + res.audios.length };
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&rsquo;|&lsquo;/gi, "'")
    .replace(/&rdquo;|&ldquo;/gi, '"')
    .replace(/&mdash;|&ndash;/gi, ' — ')
    .replace(/&hellip;/gi, '...')
    .replace(/&#(\d+);/g, (_, num) => {
      const code = Number(num);
      return Number.isFinite(code) ? String.fromCharCode(code) : ' ';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCharCode(code) : ' ';
    });
}

function stripMarkupToPlainText(markup: string): string {
  const withoutScripts = markup
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
  const withBreaks = withoutScripts.replace(/<\/(?:p|div|h[1-6]|li|br|tr|section|article)\s*>/gi, '. ');
  const stripped = withBreaks.replace(/<[^>]+>/g, ' ');
  return decodeHtmlEntities(stripped).replace(/\s{2,}/g, ' ').trim();
}

function resolveZipRelativePath(baseDir: string, href: string): string {
  const cleanHref = decodeURIComponent(href.split('#')[0]).replace(/^\/+/, '');
  if (!baseDir) return cleanHref;
  const parts = `${baseDir}/${cleanHref}`.split('/');
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') resolved.pop();
    else resolved.push(part);
  }
  return resolved.join('/');
}

function parseXmlAttr(tag: string, attrName: string): string | undefined {
  const regex = new RegExp(`\\b${attrName}\\s*=\\s*["']([^"']+)["']`, 'i');
  return tag.match(regex)?.[1]?.trim();
}

/**
 * 纯函数式解析 EPUB ArrayBuffer（动态导入 JSZip，兼容 Node Vitest 与浏览器）
 */
export async function parseEpubArrayBuffer(
  buffer: ArrayBuffer,
  fileName: string,
  options: EbookParseDefaults & { folderName?: string } = {}
): Promise<ParsedEbookResult> {
  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(buffer);

  // 1. 定位 OPF 文件
  let opfPath: string | undefined;
  const containerFile = zip.file(/^META-INF\/container\.xml$/i)[0];
  if (containerFile) {
    const containerXml = await containerFile.async('string');
    const rootfileMatch = containerXml.match(/<[^>]*rootfile\b[^>]*full-path\s*=\s*["']([^"']+)["']/i);
    if (rootfileMatch?.[1]) {
      opfPath = decodeURIComponent(rootfileMatch[1]).replace(/^\/+/, '');
    }
  }
  if (!opfPath || !zip.file(opfPath)) {
    const firstOpf = Object.keys(zip.files).find((k) => k.toLowerCase().endsWith('.opf'));
    opfPath = firstOpf;
  }

  let metaTitle: string | undefined;
  let metaAuthor: string | undefined;
  const chapterPaths: string[] = [];

  if (opfPath && zip.file(opfPath)) {
    const opfXml = await zip.file(opfPath)!.async('string');
    const baseDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/')) : '';

    const titleMatch = opfXml.match(/<(?:[a-z0-9_-]+:)?title\b[^>]*>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?title>/i);
    if (titleMatch?.[1]) {
      const cleaned = stripMarkupToPlainText(titleMatch[1]);
      if (cleaned && cleaned.length >= 2) metaTitle = cleaned;
    }

    const creatorMatch = opfXml.match(/<(?:[a-z0-9_-]+:)?creator\b[^>]*>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?creator>/i);
    if (creatorMatch?.[1]) {
      const cleaned = stripMarkupToPlainText(creatorMatch[1]);
      if (cleaned) metaAuthor = cleaned;
    }

    const manifest = new Map<string, { href: string; mediaType: string }>();
    const itemTags = opfXml.match(/<(?:[a-z0-9_-]+:)?item\b[^>]*\/?>/gi) ?? [];
    for (const tag of itemTags) {
      const id = parseXmlAttr(tag, 'id');
      const href = parseXmlAttr(tag, 'href');
      const mediaType = parseXmlAttr(tag, 'media-type') ?? '';
      if (id && href) {
        manifest.set(id, { href, mediaType });
      }
    }

    const spineTags = opfXml.match(/<(?:[a-z0-9_-]+:)?itemref\b[^>]*\/?>/gi) ?? [];
    for (const tag of spineTags) {
      const idref = parseXmlAttr(tag, 'idref');
      if (!idref) continue;
      const entry = manifest.get(idref);
      if (!entry) continue;
      if (
        entry.mediaType.includes('html') ||
        entry.mediaType.includes('xml') ||
        /\.(?:x?html?|xml)$/i.test(entry.href)
      ) {
        chapterPaths.push(resolveZipRelativePath(baseDir, entry.href));
      }
    }
  }

  // 若 spine 为空，回退扫描 zip 内所有 HTML / XHTML 文件
  if (chapterPaths.length === 0) {
    const fallbackPaths = Object.keys(zip.files)
      .filter((p) => !zip.files[p].dir && /\.(?:x?html?)$/i.test(p) && !/nav\./i.test(p))
      .sort();
    chapterPaths.push(...fallbackPaths);
  }

  const textChunks: string[] = [];
  for (const path of chapterPaths) {
    const entry = zip.file(path) ?? zip.file(new RegExp(`${escapeRegex(path)}$`, 'i'))[0];
    if (!entry) continue;
    try {
      const content = await entry.async('string');
      const plain = stripMarkupToPlainText(content);
      if (plain) textChunks.push(plain);
    } catch {
      // 忽略损坏单章
    }
  }

  const fullText = textChunks.join('. ');
  const estimate = estimateLexileFromText(fullText);
  const title = metaTitle || cleanTitleFromFilename(fileName);
  const series = inferSeriesFromContext(title, options.folderName, options.defaultSeries || '本地电子书导入');
  const stage = inferStageFromBookInfo(estimate.lexile, title);
  const topics = inferTopicsFromTitle(title, options.defaultTopic ?? 'science');
  const wordCount = estimate.wordCount > 0 ? estimate.wordCount : 2500;

  const textExcerpt = fullText.replace(/\s+/g, ' ').trim().slice(0, MAX_EXCERPT_CHARS) || undefined;

  return {
    fileName,
    format: 'EPUB',
    textExcerpt,
    candidate: {
      title,
      author: metaAuthor || undefined,
      exactSearchTitle: title,
      series,
      stage,
      lexile: estimate.lexile,
      lexileLabel: estimate.isTextSufficient ? estimate.lexileLabel : '未评级',
      lexileSource: estimate.isTextSufficient ? 'estimated' : undefined,
      topics,
      estimatedWords: Math.max(100, Math.min(500000, wordCount)),
      recommendedFormat: 'EPUB',
      highlightZh: metaAuthor ? `作者：${metaAuthor}（本地 EPUB 自动解析）` : '本地 EPUB 自动解析入库',
      formatNote: '本地 EPUB 解析入库 · Apple Books',
      isAcquired: options.markAcquired !== false,
    },
    note: estimate.isTextSufficient
      ? `精确词数 ${estimate.wordCount.toLocaleString('en-US')} · 估算 ${estimate.lexileLabel} (FK ${estimate.fkGrade})`
      : '提取到的英文正文较少，已暂标未评级',
  };
}

function isMeaninglessPdfTitle(raw: string): boolean {
  const t = raw.trim();
  if (t.length < 3) return true;
  if (/^(untitled|document\d*|microsoft word|powerpoint|adobe|\.indd)/i.test(t)) return true;
  if (/\.(pdf|indd|docx?|pptx?)$/i.test(t)) return true;
  return false;
}

/** 仅扫描版 PDF 在浏览器环境截取第 1 页封面缩略图（宽 ≤ 480px，JPEG base64 ≤ 90KB） */
async function renderPdfCoverBase64(pdfDoc: Awaited<ReturnType<typeof openPdfDocumentFromBytes>>): Promise<string | undefined> {
  if (typeof document === 'undefined') return undefined;
  try {
    const page = await pdfDoc.getPage(1);
    const baseViewport = page.getViewport({ scale: 1 });
    const scale = Math.min(1, 480 / Math.max(1, baseViewport.width));
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      page.cleanup();
      return undefined;
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvas, canvasContext: ctx, viewport }).promise;
    page.cleanup();

    const toBase64 = (quality: number) =>
      canvas.toDataURL('image/jpeg', quality).replace(/^data:image\/jpeg;base64,/, '');

    let b64 = toBase64(0.72);
    if (b64.length > MAX_COVER_BASE64_CHARS) {
      b64 = toBase64(0.52);
    }
    return b64.length > 0 && b64.length <= MAX_COVER_BASE64_CHARS ? b64 : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 纯本地离线解析 PDF 文件（动态导入 pdfjs-dist 与本地 worker）
 */
export async function parsePdfFile(
  file: File,
  options: EbookParseDefaults & { folderName?: string } = {}
): Promise<ParsedEbookResult> {
  const buffer = await file.arrayBuffer();
  const pdfDoc = await openPdfDocumentFromBytes(new Uint8Array(buffer));
  const loadingTask = pdfDoc.loadingTask;

  try {
    const numPages = pdfDoc.numPages || 1;
    let metaTitle: string | undefined;
    let metaAuthor: string | undefined;
    try {
      const meta = await pdfDoc.getMetadata();
      const info = meta?.info as { Title?: unknown; Author?: unknown } | undefined;
      if (typeof info?.Title === 'string' && !isMeaninglessPdfTitle(info.Title)) {
        metaTitle = info.Title.trim();
      }
      if (typeof info?.Author === 'string' && info.Author.trim()) {
        metaAuthor = info.Author.trim();
      }
    } catch {
      // 忽略异常 PDF 元数据
    }

    // 常规 ≤80 页全量精确提取词数；超长 PDF 均匀抽样约 45 页计算可读性并推算总词数
    const isSampled = numPages > 80;
    const pageIndices: number[] = [];
    if (!isSampled) {
      for (let p = 1; p <= numPages; p += 1) pageIndices.push(p);
    } else {
      const sampleCount = 45;
      const start = Math.min(3, numPages);
      const end = Math.max(start, numPages - 2);
      const seen = new Set<number>();
      for (let i = 0; i < sampleCount; i += 1) {
        const idx = Math.round(start + ((end - start) * i) / Math.max(1, sampleCount - 1));
        if (!seen.has(idx)) {
          seen.add(idx);
          pageIndices.push(idx);
        }
      }
    }

    const pageTexts: string[] = [];
    let sampledWordCount = 0;
    for (const pageNo of pageIndices) {
      const page = await pdfDoc.getPage(pageNo);
      const content = await page.getTextContent();
      const text = content.items
        .map((item) => ('str' in item ? item.str : ''))
        .join(' ');
      if (text.trim()) {
        pageTexts.push(text);
        sampledWordCount += countEnglishWords(text);
      }
      page.cleanup();
    }

    const combinedText = pageTexts.join('. ');
    const title = metaTitle || cleanTitleFromFilename(file.name);
    const series = inferSeriesFromContext(title, options.folderName, options.defaultSeries || '本地电子书导入');
    const topics = inferTopicsFromTitle(title, options.defaultTopic ?? 'science');

    // 扫描版 / 纯图鉴 PDF 优雅降级（截取第 1 页封面供多模态 AI 识别）
    if (sampledWordCount < 40) {
      const fallbackWords = Math.max(400, Math.min(45000, numPages * 120));
      const stage = inferStageFromBookInfo(null, title);
      const coverImageBase64 = await renderPdfCoverBase64(pdfDoc);
      return {
        fileName: file.name,
        format: 'PDF',
        isScannedPdf: true,
        pageCount: numPages,
        ...(coverImageBase64 ? { coverImageBase64 } : {}),
        candidate: {
          title,
          exactSearchTitle: title,
          series,
          stage,
          lexile: null,
          lexileLabel: '未评级',
          topics,
          estimatedWords: fallbackWords,
          recommendedFormat: 'PDF',
          highlightZh: `扫描/纯图版 PDF（${numPages} 页），已按页数估算词数并标记未评级`,
          formatNote: '本地 PDF 扫描版入库 · Mac 预览',
          isAcquired: options.markAcquired !== false,
        },
        note: `扫描/纯图版 PDF（${numPages} 页），暂无内嵌文字层，已标未评级`,
      };
    }

    const estimate = estimateLexileFromText(combinedText);
    const totalWords = isSampled
      ? Math.max(estimate.wordCount, Math.round((sampledWordCount / pageIndices.length) * numPages))
      : estimate.wordCount;
    const stage = inferStageFromBookInfo(estimate.lexile, title);

    const textExcerpt = pageTexts.slice(0, 3).join(' ').replace(/\s+/g, ' ').trim().slice(0, MAX_EXCERPT_CHARS) || undefined;

    return {
      fileName: file.name,
      format: 'PDF',
      pageCount: numPages,
      ...(textExcerpt ? { textExcerpt } : {}),
      candidate: {
        title,
        author: metaAuthor || undefined,
        exactSearchTitle: title,
        series,
        stage,
        lexile: estimate.lexile,
        lexileLabel: estimate.isTextSufficient ? estimate.lexileLabel : '未评级',
        lexileSource: estimate.isTextSufficient ? 'estimated' : undefined,
        topics,
        estimatedWords: Math.max(100, Math.min(500000, totalWords)),
        recommendedFormat: 'PDF',
        highlightZh: metaAuthor
          ? `作者：${metaAuthor}（${numPages} 页 · 本地 PDF 解析）`
          : `${numPages} 页 · 本地 PDF 自动解析入库`,
        formatNote: '本地 PDF 解析入库 · Mac 预览',
        isAcquired: options.markAcquired !== false,
      },
      note: isSampled
        ? `共 ${numPages} 页（抽样推算约 ${totalWords.toLocaleString('en-US')} 词）· 估算 ${estimate.lexileLabel}`
        : `共 ${numPages} 页 · 精确词数 ${totalWords.toLocaleString('en-US')} · 估算 ${estimate.lexileLabel}`,
    };
  } finally {
    await pdfDoc.cleanup().catch(() => undefined);
    await loadingTask.destroy().catch(() => undefined);
  }
}

/**
 * 统一入口：根据文件格式路由解析（捕获单文件异常，避免中断整批）
 */
export async function parseEbookFile(
  item: CollectedEbookFile,
  defaults: EbookParseDefaults = {}
): Promise<ParsedEbookResult> {
  try {
    if (item.format === 'EPUB') {
      const buffer = await item.file.arrayBuffer();
      return await parseEpubArrayBuffer(buffer, item.file.name, {
        ...defaults,
        folderName: item.folderName,
      });
    }
    return await parsePdfFile(item.file, {
      ...defaults,
      folderName: item.folderName,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : '文件解析失败';
    return {
      fileName: item.file.name,
      format: item.format,
      error: /password/i.test(message) ? '加密 PDF 暂无法本地解析文本' : `解析失败：${message}`,
    };
  }
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
