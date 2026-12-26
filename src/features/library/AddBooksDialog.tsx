import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  Copy,
  FileText,
  FolderOpen,
  Headphones,
  Loader2,
  Plus,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { formatBookLexile, getAllTopics } from '@/data/rulesAndMilestones';
import {
  enrichBooksInBatches,
  fetchAiStatus,
  formatAiProviderLabel,
  type AiStatusResponse,
  type EnrichBookInput,
  type EnrichBookOutput,
} from '@/lib/api/aiApi';
import { extractKnownSeriesList } from '@/lib/catalog/aiBookPrompt';
import { normalizeBookTitle, resolveTargetSeries, type BookOverwriteUpdate } from '@/lib/catalog/bookImporter';
import { copyTextToClipboard } from '@/lib/utils/clipboard';
import { createId, formatWordsCompact } from '@/lib/utils/dateUtils';
import {
  collectDroppedMediaFiles,
  collectSelectedMediaFiles,
  pairEbookWithAudio,
  parseEbookFile,
  type CollectedAudioFile,
} from '@/lib/catalog/ebookFileParser';
import { fetchCloudMediaStatus, saveBookMediaAsset, type CloudMediaStatus } from '@/lib/api/mediaApi';
import { inferStageFromBookInfo } from '@/lib/catalog/readabilityEstimator';
import type {
  AiPromptConfig,
  BookCloudAudioMeta,
  BookCloudPdfMeta,
  BookItem,
  CustomTopicDef,
  LanguageAbilitySnapshot,
  LexilePrefix,
  LexileSource,
  Stage,
  TopicKey,
} from '@/types/lexiscope';
import { NativeDialog } from '@/shared/components/NativeDialog';

const BookImportDialog = lazy(() =>
  import('./BookImportDialog').then((m) => ({ default: m.BookImportDialog }))
);

type AddBooksTab = 'files' | 'manual' | 'text';

interface PendingMediaRow {
  clientId: string;
  file: File;
  folderName?: string;
  format: 'PDF' | 'EPUB';
  audioFile: File | null;
  selected: boolean;
  parsing: boolean;
  isScannedPdf: boolean;
  pageCount?: number;
  textExcerpt?: string;
  coverImageBase64?: string;
  parseNote?: string;
  error?: string;
  // 元数据（本地解析 + AI 回填 + 用户微调）
  title: string;
  author: string;
  exactSearchTitle: string;
  series: string;
  stage: Stage;
  lexile: number | null;
  lexilePrefix?: LexilePrefix;
  lexileLabel: string;
  lexileSource?: LexileSource;
  topics: TopicKey[];
  estimatedWords: number;
  highlightZh: string;
  aiVerified: boolean;
  existingMatch?: BookItem;
  uploadError?: string;
}

interface AddBooksDialogProps {
  open: boolean;
  existingBooks: BookItem[];
  customTopics?: CustomTopicDef[];
  abilitySnapshot?: LanguageAbilitySnapshot;
  aiPromptConfig?: AiPromptConfig;
  defaultLexile: number;
  isLoggedIn: boolean;
  onClose: () => void;
  onOpenPromptConfig?: () => void;
  onBatchImportBooks: (newBooks: BookItem[], overwriteUpdates?: BookOverwriteUpdate[]) => void;
  onUpdateBookCloudMedia?: (
    bookId: string,
    patch: { cloudPdf?: BookCloudPdfMeta | null; cloudAudio?: BookCloudAudioMeta | null }
  ) => void;
  onNotify: (msg: string) => void;
}

function buildProWebJsonPrompt(
  rows: PendingMediaRow[],
  existingSeries: string[],
  allowedTopics: Array<{ key: string; label: string }>
): string {
  const payload = rows.map((r) => ({
    clientId: r.clientId,
    fileName: r.file.name,
    folderName: r.folderName,
    titleHint: r.title,
    wordCount: r.estimatedWords,
    isScannedPdf: r.isScannedPdf,
    textExcerpt: r.textExcerpt,
  }));
  return [
    '你是英文原版分级读物与科普书籍编目专家。请核验以下每本书的官方元数据（作者、官方蓝思值及前缀、系列、主题与中文亮点）。',
    '只输出严格合法的 JSON 数组（不要解释文字），每个对象必须包含：',
    `- clientId（原样回传）, title, author, exactSearchTitle, series（优先匹配：${existingSeries.join(' | ') || '无'}）, stage(0|1|2|3), lexile(100-2000整数或null), lexilePrefix("NC"|"IG"|"HL"|null), topics(1-2个，仅限：${allowedTopics.map((t) => `${t.key}(${t.label})`).join(', ')}), estimatedWords(仅isScannedPdf为true时填，否则null), highlightZh(≤60字中文亮点)`,
    '',
    '待核验书籍列表：',
    JSON.stringify(payload, null, 2),
  ].join('\n');
}

function parsePastedAiJson(raw: string): Record<string, unknown>[] {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const clean = (fenced?.[1] ?? trimmed).trim();
  const parsed = JSON.parse(clean) as unknown;
  if (Array.isArray(parsed)) return parsed.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
  if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.books)) return obj.books.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
    if (Array.isArray(obj.results)) return obj.results.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
  }
  throw new Error('未识别到 JSON 数组');
}

export function AddBooksDialog({
  open,
  existingBooks,
  customTopics = [],
  abilitySnapshot,
  aiPromptConfig,
  defaultLexile,
  isLoggedIn,
  onClose,
  onOpenPromptConfig,
  onBatchImportBooks,
  onUpdateBookCloudMedia,
  onNotify,
}: AddBooksDialogProps) {
  const [tab, setTab] = useState<AddBooksTab>('files');
  const [legacyImportOpen, setLegacyImportOpen] = useState(false);

  const [aiStatus, setAiStatus] = useState<AiStatusResponse>({
    enabled: false,
    provider: 'none',
    model: '',
    searchGrounding: false,
    workersAiAvailable: false,
  });
  const [cloudMediaStatus, setCloudMediaStatus] = useState<CloudMediaStatus>({
    enabled: false,
    maxFileBytes: 80 * 1024 * 1024,
  });

  // Tab 1 状态
  const [rows, setRows] = useState<PendingMediaRow[]>([]);
  const [unmatchedAudios, setUnmatchedAudios] = useState<CollectedAudioFile[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [autoAiEnabled, setAutoAiEnabled] = useState(true);
  const [isParsing, setIsParsing] = useState(false);
  const [isEnriching, setIsEnriching] = useState(false);
  const [enrichProgress, setEnrichProgress] = useState<{ done: number; total: number; label: string } | null>(null);
  const [enrichWarnings, setEnrichWarnings] = useState<string[]>([]);
  const [proPanelOpen, setProPanelOpen] = useState(false);
  const [proPasteText, setProPasteText] = useState('');
  const [proPasteError, setProPasteError] = useState('');
  const [proCopied, setProCopied] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitProgress, setSubmitProgress] = useState<{ done: number; total: number; text: string } | null>(null);
  const aiAbortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const proPasteRef = useRef<HTMLTextAreaElement>(null);
  const mTitleInputRef = useRef<HTMLInputElement>(null);
  const mLexileInputRef = useRef<HTMLInputElement>(null);
  const mWordsInputRef = useRef<HTMLInputElement>(null);

  // Tab 2 手动添加单本
  const [mTitle, setMTitle] = useState('');
  const [mAuthor, setMAuthor] = useState('');
  const [mSeries, setMSeries] = useState('个人精选科普');
  const [mStage, setMStage] = useState<Stage>(1);
  const [mLexile, setMLexile] = useState('');
  const [mLexilePrefix, setMLexilePrefix] = useState<'' | LexilePrefix>('');
  const [mWords, setMWords] = useState('2500');
  const [mTopic, setMTopic] = useState<TopicKey>('science');
  const [mHighlight, setMHighlight] = useState('');
  const [mPdfFile, setMPdfFile] = useState<File | null>(null);
  const [mAudioFile, setMAudioFile] = useState<File | null>(null);
  const [mAiBusy, setMAiBusy] = useState(false);
  const [mSubmitting, setMSubmitting] = useState(false);
  const [mError, setMError] = useState('');

  const allTopics = useMemo(() => getAllTopics(customTopics), [customTopics]);
  const allowedTopicsPayload = useMemo(
    () => allTopics.map((t) => ({ key: t.key, label: t.label })),
    [allTopics]
  );
  const knownSeries = useMemo(() => extractKnownSeriesList(existingBooks), [existingBooks]);

  const existingByNormTitle = useMemo(() => {
    const map = new Map<string, BookItem>();
    for (const b of existingBooks) {
      map.set(normalizeBookTitle(b.title), b);
      if (b.exactSearchTitle) map.set(normalizeBookTitle(b.exactSearchTitle), b);
    }
    return map;
  }, [existingBooks]);

  useEffect(() => {
    if (!open) {
      aiAbortRef.current?.abort();
      aiAbortRef.current = null;
      return;
    }
    void fetchAiStatus().then(setAiStatus);
    void fetchCloudMediaStatus().then(setCloudMediaStatus);
  }, [open]);

  const applyEnrichOutputToRow = (row: PendingMediaRow, output: EnrichBookOutput): PendingMediaRow => {
    const nextLexile = output.lexile ?? row.lexile;
    const nextPrefix = nextLexile === null ? undefined : output.lexilePrefix ?? row.lexilePrefix;
    const nextTopics = (output.topics.length > 0 ? output.topics : row.topics) as TopicKey[];
    const nextWords =
      row.isScannedPdf && typeof output.estimatedWords === 'number' && output.estimatedWords > 0
        ? output.estimatedWords
        : row.estimatedWords; // 铁律 9：非扫描版强制保留本地精确词数
    return {
      ...row,
      title: output.title || row.title,
      author: output.author ?? row.author,
      exactSearchTitle: output.exactSearchTitle || output.title || row.exactSearchTitle,
      series: output.series
        ? resolveTargetSeries(output.series, output.title || row.title, nextLexile, output.stage ?? row.stage, existingBooks, row.series)
        : row.series,
      stage: output.stage ?? row.stage,
      lexile: nextLexile,
      lexilePrefix: nextPrefix,
      lexileLabel: output.lexileLabel || (nextLexile === null ? '未评级' : `${nextPrefix ?? ''}${nextLexile}L`),
      lexileSource: output.lexileSource,
      topics: nextTopics,
      estimatedWords: nextWords,
      highlightZh: output.highlightZh ?? row.highlightZh,
      aiVerified: true,
    };
  };

  const runAiEnrichForRows = async (targetRows: PendingMediaRow[]) => {
    const valid = targetRows.filter((r) => !r.error && r.title.trim());
    if (valid.length === 0) return;

    aiAbortRef.current?.abort();
    const controller = new AbortController();
    aiAbortRef.current = controller;
    setIsEnriching(true);
    setEnrichWarnings([]);
    setEnrichProgress({ done: 0, total: valid.length, label: formatAiProviderLabel(aiStatus.provider) });

    try {
      const inputs: EnrichBookInput[] = valid.map((r) => ({
        clientId: r.clientId,
        fileName: r.file.name,
        folderName: r.folderName,
        titleHint: r.title,
        authorHint: r.author || undefined,
        wordCount: r.isScannedPdf ? undefined : r.estimatedWords,
        localLexileHint: r.lexile,
        textExcerpt: r.textExcerpt,
        coverImageBase64: r.isScannedPdf ? r.coverImageBase64 : undefined,
        isScannedPdf: r.isScannedPdf,
      }));
      const resp = await enrichBooksInBatches(
        inputs,
        { existingSeries: knownSeries, allowedTopics: allowedTopicsPayload },
        {
          batchSize: 10,
          signal: controller.signal,
          onProgress: (done, total, label) => setEnrichProgress({ done, total, label }),
        }
      );
      const outMap = new Map(resp.results.map((r) => [r.clientId, r]));
      setRows((prev) =>
        prev.map((row) => {
          const hit = outMap.get(row.clientId);
          return hit ? applyEnrichOutputToRow(row, hit) : row;
        })
      );
      setEnrichWarnings(resp.warnings);
      if (resp.results.length > 0) {
        onNotify(`已完成 ${resp.results.length} 本书的 AI 核验补全`);
      }
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        setEnrichWarnings([err instanceof Error ? err.message : 'AI 核验失败']);
      }
    } finally {
      if (aiAbortRef.current === controller) aiAbortRef.current = null;
      setIsEnriching(false);
    }
  };

  const ingestCollectedMedia = async (
    ebooks: Awaited<ReturnType<typeof collectDroppedMediaFiles>>['ebooks'],
    audios: CollectedAudioFile[],
    skippedCount: number
  ) => {
    if (ebooks.length === 0) {
      if (audios.length > 0) {
        setUnmatchedAudios((prev) => [...prev, ...audios]);
        onNotify(`已暂存 ${audios.length} 条音频，可再拖入对应 PDF 自动配对`);
      } else {
        onNotify('未检测到 PDF 或 EPUB 文件');
      }
      return;
    }

    const { pairs, unmatchedAudios: unmatched } = pairEbookWithAudio(ebooks, audios);
    setUnmatchedAudios(unmatched);

    const placeholders: PendingMediaRow[] = ebooks.map((item, idx) => ({
      clientId: createId('imp'),
      file: item.file,
      folderName: item.folderName,
      format: item.format,
      audioFile: pairs.get(idx)?.file ?? null,
      selected: true,
      parsing: true,
      isScannedPdf: false,
      title: item.file.name.replace(/\.(pdf|epub)$/i, ''),
      author: '',
      exactSearchTitle: '',
      series: item.folderName || '本地电子书导入',
      stage: 1,
      lexile: null,
      lexileLabel: '未评级',
      topics: ['science'],
      estimatedWords: 1500,
      highlightZh: '',
      aiVerified: false,
    }));

    setRows((prev) => [...prev, ...placeholders]);
    setIsParsing(true);
    const parsedRows: PendingMediaRow[] = [];

    for (let i = 0; i < ebooks.length; i += 1) {
      const item = ebooks[i];
      const clientId = placeholders[i].clientId;
      const parsed = await parseEbookFile(item, {
        defaultSeries: item.folderName || '本地电子书导入',
        defaultTopic: 'science',
        markAcquired: true,
      });

      const cand = parsed.candidate;
      const title = cand?.title || placeholders[i].title;
      const existingMatch = existingByNormTitle.get(normalizeBookTitle(title));
      const updatedRow: PendingMediaRow = {
        ...placeholders[i],
        parsing: false,
        isScannedPdf: Boolean(parsed.isScannedPdf),
        pageCount: parsed.pageCount,
        textExcerpt: parsed.textExcerpt,
        coverImageBase64: parsed.coverImageBase64,
        parseNote: parsed.note,
        error: parsed.error,
        selected: !parsed.error,
        title,
        author: cand?.author ?? '',
        exactSearchTitle: cand?.exactSearchTitle ?? title,
        series: cand?.series ?? placeholders[i].series,
        stage: cand?.stage ?? 1,
        lexile: cand?.lexile ?? null,
        lexilePrefix: cand?.lexilePrefix,
        lexileLabel: cand?.lexileLabel ?? '未评级',
        lexileSource: cand?.lexileSource,
        topics: cand?.topics ?? ['science'],
        estimatedWords: cand?.estimatedWords ?? 1500,
        highlightZh: cand?.highlightZh ?? '',
        existingMatch,
      };
      parsedRows.push(updatedRow);
      setRows((prev) => prev.map((r) => (r.clientId === clientId ? updatedRow : r)));
    }
    setIsParsing(false);

    if (skippedCount > 0) {
      setEnrichWarnings((prev) => [...prev, `已跳过 ${skippedCount} 个非电子书/非音频文件`]);
    }

    if (autoAiEnabled && aiStatus.enabled) {
      await runAiEnrichForRows(parsedRows);
    }
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const { ebooks, audios, skippedCount } = await collectDroppedMediaFiles(e.dataTransfer);
    await ingestCollectedMedia(ebooks, audios, skippedCount);
  };

  const handlePickFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files || e.target.files.length === 0) return;
    const { ebooks, audios, skippedCount } = collectSelectedMediaFiles(e.target.files);
    e.target.value = '';
    await ingestCollectedMedia(ebooks, audios, skippedCount);
  };

  const handleCopyProPrompt = async () => {
    const selectedRows = rows.filter((r) => r.selected && !r.error);
    if (selectedRows.length === 0) return;
    const prompt = buildProWebJsonPrompt(selectedRows, knownSeries, allowedTopicsPayload);
    const ok = await copyTextToClipboard(prompt);
    if (ok) {
      setProCopied(true);
      window.setTimeout(() => setProCopied(false), 1800);
      onNotify('已复制本批档案提示词，粘贴给 Gemini Pro 网页版后将返回的 JSON 粘回下方即可');
    }
  };

  const handleApplyProJson = () => {
    setProPasteError('');
    try {
      const items = parsePastedAiJson(proPasteText);
      const byClientId = new Map<string, Record<string, unknown>>();
      const byNormTitle = new Map<string, Record<string, unknown>>();
      for (const item of items) {
        if (typeof item.clientId === 'string') byClientId.set(item.clientId.trim(), item);
        if (typeof item.title === 'string') byNormTitle.set(normalizeBookTitle(item.title), item);
      }

      let hitCount = 0;
      setRows((prev) =>
        prev.map((row) => {
          const hit = byClientId.get(row.clientId) ?? byNormTitle.get(normalizeBookTitle(row.title));
          if (!hit) return row;
          hitCount += 1;
          const lex =
            typeof hit.lexile === 'number' && Number.isFinite(hit.lexile) && hit.lexile >= 100 && hit.lexile <= 2000
              ? Math.round(hit.lexile)
              : row.lexile;
          const prefix =
            hit.lexilePrefix === 'NC' || hit.lexilePrefix === 'IG' || hit.lexilePrefix === 'HL'
              ? hit.lexilePrefix
              : row.lexilePrefix;
          const topicsRaw = Array.isArray(hit.topics)
            ? hit.topics.map((t) => String(t).trim()).filter(Boolean)
            : [];
          const validTopics = topicsRaw
            .map((tok) => {
              const found = allTopics.find(
                (t) => t.key.toLowerCase() === tok.toLowerCase() || t.label.toLowerCase() === tok.toLowerCase()
              );
              return found?.key;
            })
            .filter((k): k is TopicKey => Boolean(k))
            .slice(0, 2);

          return {
            ...row,
            title: typeof hit.title === 'string' && hit.title.trim() ? hit.title.trim() : row.title,
            author: typeof hit.author === 'string' && hit.author.trim() ? hit.author.trim() : row.author,
            exactSearchTitle:
              typeof hit.exactSearchTitle === 'string' && hit.exactSearchTitle.trim()
                ? hit.exactSearchTitle.trim()
                : row.exactSearchTitle,
            series:
              typeof hit.series === 'string' && hit.series.trim()
                ? resolveTargetSeries(hit.series.trim(), row.title, lex, row.stage, existingBooks, row.series)
                : row.series,
            stage: hit.stage === 0 || hit.stage === 1 || hit.stage === 2 || hit.stage === 3 ? hit.stage : row.stage,
            lexile: lex,
            lexilePrefix: lex === null ? undefined : prefix,
            lexileLabel: lex === null ? '未评级' : `${prefix ?? ''}${lex}L`,
            lexileSource: lex !== null ? 'ai_verified' : row.lexileSource,
            topics: validTopics.length > 0 ? validTopics : row.topics,
            estimatedWords:
              row.isScannedPdf && typeof hit.estimatedWords === 'number' && hit.estimatedWords >= 100
                ? Math.round(hit.estimatedWords)
                : row.estimatedWords,
            highlightZh:
              typeof hit.highlightZh === 'string' && hit.highlightZh.trim()
                ? hit.highlightZh.trim().slice(0, 60)
                : row.highlightZh,
            aiVerified: true,
          };
        })
      );
      if (hitCount === 0) {
        setProPasteError('JSON 解析成功，但未匹配到当前预览表中的任何书籍（请保留 clientId 字段）');
        proPasteRef.current?.focus();
      } else {
        setProPasteText('');
        onNotify(`已成功回填 ${hitCount} 本书的元数据，原 PDF 与音频绑定均已完整保留`);
      }
    } catch (err) {
      setProPasteError(err instanceof Error ? `JSON 解析失败：${err.message}` : 'JSON 格式不正确');
      proPasteRef.current?.focus();
    }
  };

  const handleConfirmBatchUpload = async () => {
    const selected = rows.filter((r) => r.selected && !r.error);
    if (selected.length === 0) return;

    setIsSubmitting(true);
    setSubmitProgress({ done: 0, total: selected.length, text: '正在保存书目与文件…' });
    const useCloud = isLoggedIn && cloudMediaStatus.enabled;
    const now = Date.now();
    const newBooks: BookItem[] = [];
    const overwriteUpdates: BookOverwriteUpdate[] = [];
    let cloudCount = 0;
    let localCount = 0;
    let failedCount = 0;

    for (let i = 0; i < selected.length; i += 1) {
      const row = selected[i];
      const bookId = row.existingMatch?.id ?? createId('book');
      setSubmitProgress({ done: i, total: selected.length, text: `正在保存《${row.title}》…` });

      let cloudPdf: BookCloudPdfMeta | undefined;
      let cloudAudio: BookCloudAudioMeta | undefined;
      let rowFailed = false;

      try {
        if (row.format === 'PDF') {
          const pdfSaved = await saveBookMediaAsset(bookId, 'pdf', row.file, {
            isLoggedIn,
            cloudEnabled: cloudMediaStatus.enabled,
            fileName: row.file.name,
          });
          if (pdfSaved.storage === 'cloud' && pdfSaved.kind === 'pdf') {
            cloudPdf = pdfSaved.cloudPdf;
            cloudCount += 1;
          } else {
            localCount += 1;
          }
        }
        if (row.audioFile) {
          const audioSaved = await saveBookMediaAsset(bookId, 'audio', row.audioFile, {
            isLoggedIn,
            cloudEnabled: cloudMediaStatus.enabled,
            fileName: row.audioFile.name,
          });
          if (audioSaved.storage === 'cloud' && audioSaved.kind === 'audio') {
            cloudAudio = audioSaved.cloudAudio;
          }
        }
      } catch (err) {
        rowFailed = true;
        failedCount += 1;
        const msg = err instanceof Error ? err.message : '文件保存失败';
        setRows((prev) => prev.map((r) => (r.clientId === row.clientId ? { ...r, uploadError: msg } : r)));
      }

      if (rowFailed) continue;

      if (row.existingMatch) {
        overwriteUpdates.push({
          existingId: row.existingMatch.id,
          candidate: {
            title: row.title,
            author: row.author || undefined,
            exactSearchTitle: row.exactSearchTitle || row.title,
            series: row.series,
            stage: row.stage,
            lexile: row.lexile,
            lexilePrefix: row.lexilePrefix,
            lexileLabel: row.lexileLabel,
            lexileSource: row.lexileSource,
            topics: row.topics,
            estimatedWords: row.estimatedWords,
            recommendedFormat: row.format,
            highlightZh: row.highlightZh || undefined,
            isAcquired: true,
          },
        });
        // 不可变更新已存在书目的云端媒体元数据
        if (cloudPdf || cloudAudio) {
          onUpdateBookCloudMedia?.(row.existingMatch.id, {
            ...(cloudPdf ? { cloudPdf } : {}),
            ...(cloudAudio ? { cloudAudio } : {}),
          });
        }
      } else {
        newBooks.push({
          id: bookId,
          title: row.title,
          author: row.author || undefined,
          exactSearchTitle: row.exactSearchTitle || row.title,
          series: row.series,
          stage: row.stage,
          lexile: row.lexile,
          lexilePrefix: row.lexilePrefix,
          lexileLabel: row.lexileLabel,
          lexileSource: row.lexileSource,
          topics: row.topics,
          estimatedWords: row.estimatedWords,
          recommendedFormat: row.format,
          highlightZh: row.highlightZh || undefined,
          status: 'want',
          progressPercent: 0,
          isAcquired: true,
          isCustom: true,
          formatNote: useCloud ? '云端私有 R2 直读' : '本机 IndexedDB 离线直读',
          ...(cloudPdf ? { cloudPdf } : {}),
          ...(cloudAudio ? { cloudAudio } : {}),
          updatedAt: now + i,
        });
      }
    }

    setSubmitProgress(null);
    setIsSubmitting(false);

    if (newBooks.length > 0 || overwriteUpdates.length > 0) {
      onBatchImportBooks(newBooks, overwriteUpdates);
      const storageNote =
        cloudCount > 0 && localCount === 0
          ? '已同步至云端 R2 私有素材库'
          : localCount > 0 && !useCloud
            ? '已存本机 IndexedDB，登录后可去「书库管理」一键上云'
            : '';
      if (storageNote) onNotify(storageNote);
    }

    if (failedCount === 0) {
      setRows([]);
      setUnmatchedAudios([]);
      onClose();
    } else {
      setRows((prev) => prev.filter((r) => Boolean(r.uploadError)));
      onNotify(`${failedCount} 本文件上传失败，已保留在列表中可重试`);
    }
  };

  const handleManualAiLookup = async () => {
    if (!mTitle.trim()) {
      setMError('请先填写英文书名再调用 AI 查询');
      mTitleInputRef.current?.focus();
      return;
    }
    setMError('');
    setMAiBusy(true);
    try {
      const resp = await enrichBooksInBatches(
        [{ clientId: 'manual-1', titleHint: mTitle.trim(), authorHint: mAuthor.trim() || undefined }],
        { existingSeries: knownSeries, allowedTopics: allowedTopicsPayload },
        { batchSize: 1 }
      );
      const hit = resp.results[0];
      if (!hit) {
        setMError(resp.warnings[0] || '未能获取到 AI 结果，可手动填写');
        return;
      }
      setMTitle(hit.title);
      if (hit.author) setMAuthor(hit.author);
      if (hit.series) setMSeries(hit.series);
      if (hit.stage !== undefined) setMStage(hit.stage);
      if (hit.lexile !== null) setMLexile(String(hit.lexile));
      setMLexilePrefix(hit.lexilePrefix ?? '');
      if (hit.topics[0]) setMTopic(hit.topics[0] as TopicKey);
      if (hit.highlightZh) setMHighlight(hit.highlightZh);
      onNotify(`已通过 ${formatAiProviderLabel(resp.provider)} 补全本书信息`);
    } catch (err) {
      setMError(err instanceof Error ? err.message : 'AI 查询失败');
    } finally {
      setMAiBusy(false);
    }
  };

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = mTitle.trim();
    if (!title) {
      setMError('请输入英文书名');
      mTitleInputRef.current?.focus();
      return;
    }
    const lexRaw = mLexile.trim();
    if (lexRaw) {
      const n = Number(lexRaw);
      if (!Number.isFinite(n) || n < 100 || n > 2000) {
        setMError('蓝思值需在 100–2000 之间，或留空表示未评级');
        mLexileInputRef.current?.focus();
        return;
      }
    }
    const wordsRaw = mWords.trim();
    if (wordsRaw) {
      const n = Number(wordsRaw);
      if (!Number.isFinite(n) || n < 100 || n > 500_000) {
        setMError('预估词数需在 100–500000 之间');
        mWordsInputRef.current?.focus();
        return;
      }
    }
    setMError('');
    setMSubmitting(true);
    const bookId = createId('book');
    const lexNum = lexRaw ? Number(lexRaw) : null;
    const validLex = lexNum !== null && Number.isFinite(lexNum) && lexNum >= 100 && lexNum <= 2000 ? Math.round(lexNum) : null;
    const words = Math.max(100, Math.min(500_000, Math.round(Number(wordsRaw) || 2500)));

    let cloudPdf: BookCloudPdfMeta | undefined;
    let cloudAudio: BookCloudAudioMeta | undefined;
    try {
      if (mPdfFile) {
        const res = await saveBookMediaAsset(bookId, 'pdf', mPdfFile, {
          isLoggedIn,
          cloudEnabled: cloudMediaStatus.enabled,
          fileName: mPdfFile.name,
        });
        if (res.storage === 'cloud' && res.kind === 'pdf') cloudPdf = res.cloudPdf;
      }
      if (mAudioFile) {
        const res = await saveBookMediaAsset(bookId, 'audio', mAudioFile, {
          isLoggedIn,
          cloudEnabled: cloudMediaStatus.enabled,
          fileName: mAudioFile.name,
        });
        if (res.storage === 'cloud' && res.kind === 'audio') cloudAudio = res.cloudAudio;
      }
    } catch (err) {
      setMSubmitting(false);
      setMError(err instanceof Error ? err.message : '附带文件保存失败');
      return;
    }

    const newBook: BookItem = {
      id: bookId,
      title,
      author: mAuthor.trim() || undefined,
      exactSearchTitle: title,
      series: mSeries.trim() || '个人精选科普',
      stage: mStage ?? inferStageFromBookInfo(validLex, title),
      lexile: validLex,
      lexilePrefix: validLex !== null && mLexilePrefix ? mLexilePrefix : undefined,
      lexileLabel: validLex === null ? '未评级' : `${mLexilePrefix}${validLex}L`,
      lexileSource: validLex !== null ? 'manual' : undefined,
      topics: [mTopic],
      estimatedWords: words,
      recommendedFormat: 'PDF',
      highlightZh: mHighlight.trim() || undefined,
      status: 'want',
      progressPercent: 0,
      isAcquired: Boolean(mPdfFile),
      isCustom: true,
      ...(cloudPdf ? { cloudPdf } : {}),
      ...(cloudAudio ? { cloudAudio } : {}),
      updatedAt: Date.now(),
    };

    onBatchImportBooks([newBook]);
    setMTitle('');
    setMAuthor('');
    setMLexile('');
    setMLexilePrefix('');
    setMHighlight('');
    setMPdfFile(null);
    setMAudioFile(null);
    setMSubmitting(false);
    onClose();
  };

  const selectedCount = rows.filter((r) => r.selected && !r.error).length;

  return (
    <>
      <NativeDialog
        open={open && !legacyImportOpen}
        onClose={onClose}
        title="添加书本"
        subtitle={
          cloudMediaStatus.enabled && isLoggedIn
            ? '新文件将自动上传至私有 R2 云端素材库并多设备直读'
            : '未登录或未启用 R2 时自动保存在本机 IndexedDB，登录后可一键上云'
        }
      >
        <div className="space-y-4">
          {/* 3 标签导航 */}
          <div className="grid grid-cols-3 gap-1 p-1 rounded-2xl editorial-subtle">
            {(
              [
                { id: 'files', label: '拖入 PDF / 音频', icon: FolderOpen },
                { id: 'manual', label: '手动添加单本', icon: Plus },
                { id: 'text', label: '纯书单 / Excel', icon: FileText },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className="py-2 px-2 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-[background-color,color,box-shadow] duration-150"
                  style={
                    active
                      ? { backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)', boxShadow: '0 1px 4px rgba(0,0,0,0.08)' }
                      : { color: 'var(--text-secondary)' }
                  }
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </div>

          {/* Tab 1：拖入文件夹 / PDF 与同名音频自动配对 */}
          {tab === 'files' && (
            <div className="space-y-3.5">
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={(e) => void handleDrop(e)}
                className="rounded-2xl border-2 border-dashed p-6 text-center space-y-2.5 transition-colors"
                style={{
                  borderColor: isDragging ? 'var(--accent-ocean)' : 'var(--border-strong)',
                  backgroundColor: isDragging ? 'var(--accent-ocean-soft)' : 'var(--bg-subtle)',
                }}
              >
                <Upload className="w-7 h-7 mx-auto" style={{ color: 'var(--accent-ocean)' }} aria-hidden="true" />
                <div className="space-y-1">
                  <p className="text-sm font-semibold">拖入单本 PDF / EPUB 或整个文件夹</p>
                  <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
                    自动识别同名 MP3 / M4A / OGG / WAV 配套音频；本地精确算词数，扫描版自动截封面图
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
                    style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                  >
                    选择文件
                  </button>
                  <button
                    type="button"
                    onClick={() => folderInputRef.current?.click()}
                    className="px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
                    style={{ backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }}
                  >
                    选择整个文件夹
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept=".pdf,.epub,.mp3,.m4a,.ogg,.wav"
                    className="hidden"
                    onChange={(e) => void handlePickFiles(e)}
                  />
                  <input
                    ref={folderInputRef}
                    type="file"
                    multiple
                    {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
                    className="hidden"
                    onChange={(e) => void handlePickFiles(e)}
                  />
                </div>
              </div>

              {/* AI 补全开关与状态栏 */}
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl editorial-subtle text-xs">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoAiEnabled}
                    onChange={(e) => setAutoAiEnabled(e.target.checked)}
                    className="w-4 h-4 rounded"
                  />
                  <span>解析完成后自动用内置 AI 补全作者/蓝思/主题/亮点</span>
                </label>
                <span className="text-[11px]" style={{ color: aiStatus.enabled ? 'var(--accent-emerald)' : 'var(--text-tertiary)' }}>
                  {aiStatus.enabled ? `当前：${formatAiProviderLabel(aiStatus.provider)}` : '未配内置 AI · 可用下方 Google Pro 联动'}
                </span>
              </div>

              {enrichProgress && isEnriching && (
                <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs" style={{ backgroundColor: 'var(--accent-ocean-soft)', color: 'var(--accent-ocean)' }}>
                  <span className="inline-flex items-center gap-1.5">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    <span>
                      AI 核验中 ({enrichProgress.done}/{enrichProgress.total}) · {enrichProgress.label}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => aiAbortRef.current?.abort()}
                    className="underline cursor-pointer"
                  >
                    取消
                  </button>
                </div>
              )}

              {enrichWarnings.length > 0 && (
                <div className="rounded-xl px-3 py-2 text-[11px] space-y-0.5" style={{ backgroundColor: 'var(--accent-amber-soft)', color: 'var(--accent-amber)' }}>
                  {enrichWarnings.map((w, i) => (
                    <div key={i} className="flex items-start gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* 待入库预览表 */}
              {rows.length > 0 && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold">
                      待入库预览（已选 {selectedCount} / {rows.length} 本）
                    </span>
                    <div className="flex items-center gap-2">
                      {aiStatus.enabled && !isEnriching && (
                        <button
                          type="button"
                          onClick={() => void runAiEnrichForRows(rows.filter((r) => r.selected))}
                          className="px-2.5 py-1 rounded-full text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                          style={{ backgroundColor: 'var(--accent-ocean-soft)', color: 'var(--accent-ocean)' }}
                        >
                          <Sparkles className="w-3 h-3" aria-hidden="true" />
                          <span>AI 重新补全</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setRows([]);
                          setUnmatchedAudios([]);
                          setEnrichWarnings([]);
                        }}
                        className="text-[11px] cursor-pointer hover:underline"
                        style={{ color: 'var(--text-tertiary)' }}
                      >
                        清空列表
                      </button>
                    </div>
                  </div>

                  <div className="max-h-[34dvh] overflow-y-auto overscroll-contain space-y-2 pr-1">
                    {rows.map((row) => (
                      <div
                        key={row.clientId}
                        className="rounded-xl border p-2.5 space-y-1.5 text-xs"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: row.uploadError || row.error ? 'var(--accent-rose)' : 'var(--border-hairline)',
                        }}
                      >
                        <div className="flex items-start gap-2">
                          <input
                            type="checkbox"
                            checked={row.selected}
                            disabled={Boolean(row.error) || row.parsing}
                            onChange={(e) =>
                              setRows((prev) =>
                                prev.map((r) => (r.clientId === row.clientId ? { ...r, selected: e.target.checked } : r))
                              )
                            }
                            className="w-4 h-4 mt-0.5 rounded shrink-0"
                          />
                          {row.coverImageBase64 && (
                            <img
                              src={`data:image/jpeg;base64,${row.coverImageBase64}`}
                              alt=""
                              width={36}
                              height={48}
                              className="w-9 h-12 rounded object-cover shrink-0 border"
                              style={{ borderColor: 'var(--border-hairline)' }}
                            />
                          )}
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <input
                                type="text"
                                name={`pending-title-${row.clientId}`}
                                aria-label="书名"
                                autoComplete="off"
                                value={row.title}
                                onChange={(e) =>
                                  setRows((prev) =>
                                    prev.map((r) => (r.clientId === row.clientId ? { ...r, title: e.target.value } : r))
                                  )
                                }
                                className="font-semibold bg-transparent min-w-0 flex-1 rounded px-1 border-b border-transparent focus:border-[var(--accent-ocean)]"
                              />
                              <button
                                type="button"
                                onClick={() => setRows((prev) => prev.filter((r) => r.clientId !== row.clientId))}
                                aria-label={`移除 ${row.title}`}
                                className="p-0.5 cursor-pointer"
                                style={{ color: 'var(--text-tertiary)' }}
                              >
                                <X className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                            </div>
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                              {row.parsing ? (
                                <span className="inline-flex items-center gap-1">
                                  <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                                  解析中…
                                </span>
                              ) : row.error ? (
                                <span style={{ color: 'var(--accent-rose)' }}>{row.error}</span>
                              ) : (
                                <>
                                  <span className="tabular-nums">
                                    {[row.format, row.series, row.lexileLabel, formatWordsCompact(row.estimatedWords)].join(' · ')}
                                  </span>
                                  {row.isScannedPdf && (
                                    <span className="px-1.5 py-0.5 rounded-full text-[10px]" style={{ backgroundColor: 'var(--accent-amber-soft)', color: 'var(--accent-amber)' }}>
                                      扫描版
                                    </span>
                                  )}
                                  {row.aiVerified && (
                                    <span className="px-1.5 py-0.5 rounded-full text-[10px]" style={{ backgroundColor: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald)' }}>
                                      AI 已核验
                                    </span>
                                  )}
                                  {row.existingMatch && (
                                    <span className="px-1.5 py-0.5 rounded-full text-[10px]" style={{ backgroundColor: 'var(--accent-ocean-soft)', color: 'var(--accent-ocean)' }}>
                                      覆盖已有：{formatBookLexile(row.existingMatch)}
                                    </span>
                                  )}
                                </>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-2 text-[11px]">
                              <span
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full"
                                style={{
                                  backgroundColor: row.audioFile ? 'var(--accent-ocean-soft)' : 'var(--bg-subtle)',
                                  color: row.audioFile ? 'var(--accent-ocean)' : 'var(--text-tertiary)',
                                }}
                              >
                                <Headphones className="w-3 h-3" aria-hidden="true" />
                                <span className="truncate max-w-[160px]">
                                  {row.audioFile ? row.audioFile.name : '未配对音频'}
                                </span>
                                {row.audioFile && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setRows((prev) =>
                                        prev.map((r) => (r.clientId === row.clientId ? { ...r, audioFile: null } : r))
                                      )
                                    }
                                    className="cursor-pointer"
                                    aria-label="解除音频配对"
                                  >
                                    <X className="w-2.5 h-2.5" aria-hidden="true" />
                                  </button>
                                )}
                              </span>
                              <label className="cursor-pointer underline" style={{ color: 'var(--text-secondary)' }}>
                                {row.audioFile ? '更换音频' : '补选音频'}
                                <input
                                  type="file"
                                  accept=".mp3,.m4a,.ogg,.wav"
                                  className="hidden"
                                  onChange={(e) => {
                                    const file = e.target.files?.[0] ?? null;
                                    if (file) {
                                      setRows((prev) =>
                                        prev.map((r) => (r.clientId === row.clientId ? { ...r, audioFile: file } : r))
                                      );
                                    }
                                    e.target.value = '';
                                  }}
                                />
                              </label>
                            </div>
                            {row.uploadError && (
                              <div className="text-[11px]" style={{ color: 'var(--accent-rose)' }}>
                                上传失败：{row.uploadError}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {unmatchedAudios.length > 0 && (
                <div className="text-[11px] px-3 py-2 rounded-xl editorial-subtle" style={{ color: 'var(--text-secondary)' }}>
                  还有 {unmatchedAudios.length} 条音频未自动匹配到 PDF：{unmatchedAudios.map((a) => a.file.name).slice(0, 3).join('、')}
                  {unmatchedAudios.length > 3 ? '…' : ''}（可在上方书目行点击「补选音频」手动绑定）
                </div>
              )}

              {/* 折叠区：用我的 Google Pro 网页版核验 */}
              {rows.length > 0 && (
                <div className="rounded-2xl overflow-hidden editorial-subtle">
                  <button
                    type="button"
                    onClick={() => setProPanelOpen((v) => !v)}
                    className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs font-semibold cursor-pointer"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5" style={{ color: 'var(--accent-gold)' }} aria-hidden="true" />
                      <span>用我的 Google Pro 网页版核验（$0 极速联动）</span>
                    </span>
                    <ChevronDown
                      className={`w-4 h-4 transition-transform ${proPanelOpen ? 'rotate-180' : ''}`}
                      aria-hidden="true"
                    />
                  </button>
                  {proPanelOpen && (
                    <div className="px-3.5 pb-3.5 space-y-2.5 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleCopyProPrompt()}
                          className="px-3 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                          style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                        >
                          {proCopied ? <Check className="w-3.5 h-3.5" style={{ color: 'var(--accent-emerald)' }} /> : <Copy className="w-3.5 h-3.5" />}
                          <span>{proCopied ? '已复制提示词' : '1. 复制本批档案提示词'}</span>
                        </button>
                        <span className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                          发给 Gemini Pro 网页版后，把返回的 JSON 粘贴到下方
                        </span>
                      </div>
                      <textarea
                        ref={proPasteRef}
                        name="pro-ai-json"
                        aria-label="粘贴 AI 返回的 JSON 数组"
                        rows={3}
                        value={proPasteText}
                        onChange={(e) => {
                          setProPasteText(e.target.value);
                          if (proPasteError) setProPasteError('');
                        }}
                        aria-invalid={Boolean(proPasteError)}
                        placeholder='2. 在此粘贴返回的 JSON 数组（包含 clientId 字段）…'
                        className="w-full rounded-xl p-2.5 text-xs font-mono-num"
                        style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                      />
                      {proPasteError && (
                        <p role="alert" className="text-[11px]" style={{ color: 'var(--accent-rose)' }}>
                          {proPasteError}
                        </p>
                      )}
                      <div className="flex justify-end">
                        <button
                          type="button"
                          disabled={!proPasteText.trim()}
                          onClick={handleApplyProJson}
                          className="px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer disabled:opacity-50"
                          style={{ backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }}
                        >
                          一键回填预览表
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="flex items-center justify-between gap-2 pt-2 border-t" style={{ borderColor: 'var(--border-hairline)' }}>
                <span className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                  {submitProgress
                    ? `${submitProgress.text} (${submitProgress.done}/${submitProgress.total})`
                    : isLoggedIn && cloudMediaStatus.enabled
                      ? '入库时同步上传到云端 R2'
                      : '入库时自动存本机 IndexedDB'}
                </span>
                <button
                  type="button"
                  disabled={selectedCount === 0 || isParsing || isSubmitting}
                  onClick={() => void handleConfirmBatchUpload()}
                  className="px-5 py-2 rounded-full text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  style={{ backgroundColor: 'var(--accent-gold-bright)', color: 'var(--text-on-gold)' }}
                >
                  {isSubmitting && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
                  <span>{isSubmitting ? '正在保存…' : `确认入库${selectedCount > 0 ? `（${selectedCount} 本）` : ''}`}</span>
                </button>
              </div>
            </div>
          )}

          {/* Tab 2：手动添加单本 */}
          {tab === 'manual' && (
            <form noValidate onSubmit={(e) => void handleManualSubmit(e)} className="space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <label className="block space-y-1 sm:col-span-2">
                  <span className="font-medium" style={{ color: 'var(--text-secondary)' }}>英文书名 *</span>
                  <div className="flex items-center gap-2">
                    <input
                      ref={mTitleInputRef}
                      type="text"
                      name="manual-book-title"
                      autoComplete="off"
                      aria-invalid={Boolean(mError && !mTitle.trim())}
                      value={mTitle}
                      onChange={(e) => {
                        setMTitle(e.target.value);
                        if (mError) setMError('');
                      }}
                      placeholder="例如：National Geographic Kids: Volcanoes!"
                      className="flex-1 h-9 px-3 rounded-xl text-sm editorial-subtle"
                    />
                    <button
                      type="button"
                      disabled={mAiBusy || !mTitle.trim()}
                      onClick={() => void handleManualAiLookup()}
                      className="h-9 px-3 rounded-xl text-xs font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 shrink-0"
                      style={{ backgroundColor: 'var(--accent-ocean-soft)', color: 'var(--accent-ocean)' }}
                    >
                      {mAiBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />}
                      <span>AI 查书</span>
                    </button>
                  </div>
                </label>

                <label className="block space-y-1">
                  <span className="font-medium" style={{ color: 'var(--text-secondary)' }}>作者</span>
                  <input
                    type="text"
                    name="manual-book-author"
                    autoComplete="off"
                    value={mAuthor}
                    onChange={(e) => setMAuthor(e.target.value)}
                    className="w-full h-9 px-3 rounded-xl text-sm editorial-subtle"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="font-medium" style={{ color: 'var(--text-secondary)' }}>所属系列</span>
                  <input
                    type="text"
                    name="manual-book-series"
                    autoComplete="off"
                    value={mSeries}
                    onChange={(e) => setMSeries(e.target.value)}
                    className="w-full h-9 px-3 rounded-xl text-sm editorial-subtle"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="font-medium" style={{ color: 'var(--text-secondary)' }}>蓝思值（可留空）</span>
                  <div className="flex gap-1.5">
                    <select
                      name="manual-book-lexile-prefix"
                      aria-label="蓝思前缀"
                      value={mLexilePrefix}
                      onChange={(e) => setMLexilePrefix(e.target.value as '' | LexilePrefix)}
                      className="h-9 px-2 rounded-xl text-xs editorial-subtle"
                    >
                      <option value="">无前缀</option>
                      <option value="NC">NC</option>
                      <option value="IG">IG</option>
                      <option value="HL">HL</option>
                    </select>
                    <input
                      ref={mLexileInputRef}
                      type="number"
                      name="manual-book-lexile"
                      autoComplete="off"
                      min={100}
                      max={2000}
                      value={mLexile}
                      onChange={(e) => {
                        setMLexile(e.target.value);
                        if (mError) setMError('');
                      }}
                      placeholder="如 540"
                      className="flex-1 h-9 px-3 rounded-xl text-sm tabular-nums editorial-subtle"
                    />
                  </div>
                </label>

                <label className="block space-y-1">
                  <span className="font-medium" style={{ color: 'var(--text-secondary)' }}>预估词数</span>
                  <input
                    ref={mWordsInputRef}
                    type="number"
                    name="manual-book-words"
                    autoComplete="off"
                    min={100}
                    max={500000}
                    value={mWords}
                    onChange={(e) => {
                      setMWords(e.target.value);
                      if (mError) setMError('');
                    }}
                    className="w-full h-9 px-3 rounded-xl text-sm tabular-nums editorial-subtle"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="font-medium" style={{ color: 'var(--text-secondary)' }}>阶段</span>
                  <select
                    name="manual-book-stage"
                    value={mStage}
                    onChange={(e) => setMStage(Number(e.target.value) as Stage)}
                    className="w-full h-9 px-3 rounded-xl text-sm editorial-subtle"
                  >
                    <option value={0}>Stage 0 · 无痛热身</option>
                    <option value={1}>Stage 1 · 图鉴点火</option>
                    <option value={2}>Stage 2 · 章节过渡</option>
                    <option value={3}>Stage 3 · 自由翱翔</option>
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="font-medium" style={{ color: 'var(--text-secondary)' }}>主主题</span>
                  <select
                    name="manual-book-topic"
                    value={mTopic}
                    onChange={(e) => setMTopic(e.target.value as TopicKey)}
                    className="w-full h-9 px-3 rounded-xl text-sm editorial-subtle"
                  >
                    {allTopics.map((t) => (
                      <option key={t.key} value={t.key}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1 sm:col-span-2">
                  <span className="font-medium" style={{ color: 'var(--text-secondary)' }}>中文一句话亮点</span>
                  <input
                    type="text"
                    name="manual-book-highlight"
                    autoComplete="off"
                    value={mHighlight}
                    onChange={(e) => setMHighlight(e.target.value)}
                    placeholder="选填：这本书最吸引你的地方"
                    className="w-full h-9 px-3 rounded-xl text-sm editorial-subtle"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <label className="rounded-xl p-3 editorial-subtle flex items-center justify-between gap-2 cursor-pointer">
                  <span className="truncate">
                    {mPdfFile ? `PDF：${mPdfFile.name}` : '附带 PDF 文件（选填）'}
                  </span>
                  <span className="px-2.5 py-1 rounded-full font-semibold shrink-0" style={{ backgroundColor: 'var(--bg-surface)' }}>
                    选择
                  </span>
                  <input
                    type="file"
                    accept=".pdf,application/pdf"
                    className="hidden"
                    onChange={(e) => setMPdfFile(e.target.files?.[0] ?? null)}
                  />
                </label>

                <label className="rounded-xl p-3 editorial-subtle flex items-center justify-between gap-2 cursor-pointer">
                  <span className="truncate">
                    {mAudioFile ? `音频：${mAudioFile.name}` : '附带配套音频（选填）'}
                  </span>
                  <span className="px-2.5 py-1 rounded-full font-semibold shrink-0" style={{ backgroundColor: 'var(--bg-surface)' }}>
                    选择
                  </span>
                  <input
                    type="file"
                    accept=".mp3,.m4a,.ogg,.wav"
                    className="hidden"
                    onChange={(e) => setMAudioFile(e.target.files?.[0] ?? null)}
                  />
                </label>
              </div>

              {mError && (
                <p role="alert" className="text-[11px]" style={{ color: 'var(--accent-rose)' }}>
                  {mError}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-2 border-t" style={{ borderColor: 'var(--border-hairline)' }}>
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-full text-sm font-medium editorial-subtle cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={mSubmitting}
                  className="px-5 py-2 rounded-full text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  style={{ backgroundColor: 'var(--accent-gold-bright)', color: 'var(--text-on-gold)' }}
                >
                  {mSubmitting && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>添加入库</span>
                </button>
              </div>
            </form>
          )}

          {/* Tab 3：纯书单文本 / Excel / 复制提示词（完整复用 BookImportDialog） */}
          {tab === 'text' && (
            <div className="rounded-2xl p-6 text-center space-y-3 editorial-subtle">
              <FileText className="w-8 h-8 mx-auto" style={{ color: 'var(--accent-ocean)' }} aria-hidden="true" />
              <div className="space-y-1">
                <h3 className="text-sm font-semibold">纯书单文本 / Excel / Markdown / 复制提示词</h3>
                <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  适合一次性导入几十本纯书单记录（支持 .xlsx / .csv / .json / Markdown 表格），自动检测重复并支持保留进度覆盖更新。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setLegacyImportOpen(true)}
                className="px-5 py-2 rounded-full text-sm font-semibold cursor-pointer"
                style={{ backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }}
              >
                打开表格 / 文本批量导入器
              </button>
            </div>
          )}
        </div>
      </NativeDialog>

      {open && legacyImportOpen && (
        <Suspense fallback={null}>
          <BookImportDialog
            open={open && legacyImportOpen}
            existingBooks={existingBooks}
            customTopics={customTopics}
            abilitySnapshot={abilitySnapshot}
            aiPromptConfig={aiPromptConfig}
            defaultLexile={defaultLexile}
            onClose={() => setLegacyImportOpen(false)}
            onOpenPromptConfig={onOpenPromptConfig}
            onImportBooks={(newBooks, overwriteUpdates) => {
              onBatchImportBooks(newBooks, overwriteUpdates);
              setLegacyImportOpen(false);
              onClose();
            }}
          />
        </Suspense>
      )}
    </>
  );
}
