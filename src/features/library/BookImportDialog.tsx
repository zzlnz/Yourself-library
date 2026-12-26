import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  HardDriveUpload,
  Loader2,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { formatBookLexile, getAllTopics, getTopicMeta } from '@/data/rulesAndMilestones';
import { buildAiBookLookupPrompt, extractKnownSeriesList } from '@/lib/catalog/aiBookPrompt';
import { buildAiExcelTemplateRows } from '@/lib/catalog/promptSchema';
import {
  type BookOverwriteUpdate,
  type DuplicateBookConflict,
  type ImportedBookCandidate,
  materializeImportedBooks,
  normalizeBookTitle,
  parseCsvBookList,
  parseJsonBookList,
  parsePlainTextBookList,
  parseXlsxBookList,
  resolveTargetSeries,
  SAMPLE_CSV_TEMPLATE,
  SAMPLE_JSON_TEMPLATE,
  SAMPLE_MARKDOWN_PASTE_TEXT,
} from '@/lib/catalog/bookImporter';
import { copyTextToClipboard } from '@/lib/utils/clipboard';
import { formatWordsCompact } from '@/lib/utils/dateUtils';
import {
  type CollectedEbookFile,
  collectDroppedEbookFiles,
  collectSelectedEbookFiles,
  parseEbookFile,
  type ParsedEbookResult,
} from '@/lib/catalog/ebookFileParser';
import {
  backfillEbookRowsDefaults,
  formatImportSubmitLabel,
  isLegacyXlsFile,
  LEGACY_XLS_MESSAGE,
} from '@/lib/catalog/importDraft';
import { buildSimpleXlsxBuffer } from '@/lib/catalog/xlsxCodec';
import type {
  AiPromptConfig,
  BookItem,
  CustomTopicDef,
  LanguageAbilitySnapshot,
  TopicKey,
} from '@/types/lexiscope';
import { LexileBadge } from '@/shared/components/LexileBadge';
import { NativeDialog } from '@/shared/components/NativeDialog';

interface BookImportDialogProps {
  open: boolean;
  existingBooks: BookItem[];
  customTopics?: CustomTopicDef[];
  abilitySnapshot?: LanguageAbilitySnapshot;
  aiPromptConfig?: AiPromptConfig;
  defaultLexile: number;
  onClose: () => void;
  onOpenPromptConfig?: () => void;
  onImportBooks: (newBooks: BookItem[], overwriteUpdates?: BookOverwriteUpdate[]) => void;
}

type ImportMode = 'ebook' | 'paste' | 'file';

interface EbookRowItem {
  id: string;
  fileName: string;
  format: 'EPUB' | 'PDF';
  selected: boolean;
  isDuplicate: boolean;
  existingBook?: BookItem;
  isScannedPdf?: boolean;
  note?: string;
  error?: string;
  candidate?: ImportedBookCandidate;
  /** 用户手动改过系列/主题后，修改默认值不再回溯该行 */
  seriesEdited?: boolean;
  topicEdited?: boolean;
}

function getConflictDiffs(
  existing: BookItem,
  incoming: ImportedBookCandidate,
  customTopics: CustomTopicDef[] = []
): string[] {
  const diffs: string[] = [];
  if (existing.series !== incoming.series) {
    diffs.push(`系列：${existing.series} → ${incoming.series}`);
  }
  const oldLex = formatBookLexile(existing);
  const newLex = formatBookLexile(incoming);
  if (oldLex !== newLex) {
    diffs.push(`蓝思：${oldLex} → ${newLex}`);
  }
  if ((existing.author ?? '') !== (incoming.author ?? '') && incoming.author) {
    diffs.push(`作者：${existing.author || '无'} → ${incoming.author}`);
  }
  if (existing.estimatedWords !== incoming.estimatedWords) {
    diffs.push(`词数：${formatWordsCompact(existing.estimatedWords)} → ${formatWordsCompact(incoming.estimatedWords)}`);
  }
  const oldTopics = existing.topics.map((t) => getTopicMeta(t, customTopics).label).join(' / ');
  const newTopics = incoming.topics.map((t) => getTopicMeta(t, customTopics).label).join(' / ');
  if (oldTopics !== newTopics) {
    diffs.push(`标签：${oldTopics} → ${newTopics}`);
  }
  return diffs;
}

export function BookImportDialog({
  open,
  existingBooks,
  customTopics = [],
  abilitySnapshot,
  aiPromptConfig,
  defaultLexile,
  onClose,
  onOpenPromptConfig,
  onImportBooks,
}: BookImportDialogProps) {
  const [mode, setMode] = useState<ImportMode>('ebook');

  // 粘贴书单 / Markdown
  const [pasteText, setPasteText] = useState('');
  const [pasteMarkAcquired, setPasteMarkAcquired] = useState(false);

  // Excel / CSV / JSON
  const [fileText, setFileText] = useState('');
  const [fileBuffer, setFileBuffer] = useState<ArrayBuffer | null>(null);
  const [fileKind, setFileKind] = useState<'xlsx' | 'csv' | 'json' | null>(null);
  const [fileName, setFileName] = useState('');
  const [isParsingTableFile, setIsParsingTableFile] = useState(false);
  const [isTableDragging, setIsTableDragging] = useState(false);
  const [xlsxParseResult, setXlsxParseResult] = useState<{
    candidates: ImportedBookCandidate[];
    duplicateTitles: string[];
    conflicts: DuplicateBookConflict[];
    warnings: string[];
  }>({ candidates: [], duplicateTitles: [], conflicts: [], warnings: [] });

  // 文本 / 表格通道的逐行取消勾选与重叠覆盖选择集合
  const [uncheckedTitles, setUncheckedTitles] = useState<Set<string>>(() => new Set());
  const [overwriteIds, setOverwriteIds] = useState<Set<string>>(() => new Set());

  // AI 提示词复制反馈
  const [aiCopyState, setAiCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [aiStatusText, setAiStatusText] = useState('');
  const aiCopyTimerRef = useRef<number | null>(null);
  const lastAiStatusRef = useRef('');
  const knownSeries = useMemo(() => extractKnownSeriesList(existingBooks), [existingBooks]);
  const aiPromptPreview = useMemo(
    () =>
      buildAiBookLookupPrompt({
        existingSeries: knownSeries,
        customTopics,
        abilitySnapshot,
        config: aiPromptConfig,
      }),
    [knownSeries, customTopics, abilitySnapshot, aiPromptConfig]
  );

  useEffect(() => {
    return () => {
      if (aiCopyTimerRef.current !== null) {
        window.clearTimeout(aiCopyTimerRef.current);
      }
    };
  }, []);

  // 本地 EPUB / PDF 批量拖拽解析
  const [ebookRows, setEbookRows] = useState<EbookRowItem[]>([]);
  const [ebookMarkAcquired, setEbookMarkAcquired] = useState(true);
  const [isDragging, setIsDragging] = useState(false);
  const [isParsingEbooks, setIsParsingEbooks] = useState(false);
  const [parseProgress, setParseProgress] = useState<{ current: number; total: number; fileName: string } | null>(null);
  const [skippedFilesCount, setSkippedFilesCount] = useState(0);

  // 通用默认字段
  const [defaultSeries, setDefaultSeries] = useState('个人自由书单');
  const [defaultTopic, setDefaultTopic] = useState<TopicKey>('science');
  const [tableFileError, setTableFileError] = useState('');
  const [backfillNotice, setBackfillNotice] = useState('');

  const fileInputRef = useRef<HTMLInputElement>(null);
  const ebookFileInputRef = useRef<HTMLInputElement>(null);
  const ebookFolderInputRef = useRef<HTMLInputElement>(null);

  // 为文件夹选择按钮安全设置非标准 webkitdirectory 属性，避免 TS 全局模块冲突
  useEffect(() => {
    const el = ebookFolderInputRef.current;
    if (!el) return;
    el.setAttribute('webkitdirectory', '');
    el.setAttribute('directory', '');
  }, [open, mode]);

  const existingBookByNorm = useMemo(() => {
    const map = new Map<string, BookItem>();
    for (const book of existingBooks) {
      const k1 = normalizeBookTitle(book.title);
      if (k1 && !map.has(k1)) map.set(k1, book);
      if (book.exactSearchTitle) {
        const k2 = normalizeBookTitle(book.exactSearchTitle);
        if (k2 && !map.has(k2)) map.set(k2, book);
      }
    }
    return map;
  }, [existingBooks]);

  // 切换通道或重新打开弹窗时重置临时覆盖与取消勾选状态
  useEffect(() => {
    if (!open) return;
    setOverwriteIds(new Set());
    setUncheckedTitles(new Set());
  }, [open, mode, pasteText]);

  // 异步解析 .xlsx Buffer
  useEffect(() => {
    if (mode !== 'file' || fileKind !== 'xlsx' || !fileBuffer) return;
    let cancelled = false;
    setIsParsingTableFile(true);
    void parseXlsxBookList(fileBuffer, existingBooks, {
      defaultSeries,
      defaultLexile,
      defaultTopic,
      markAcquired: pasteMarkAcquired,
      defaultLexileSource: 'ai_verified',
      customTopics,
    }).then((res) => {
      if (cancelled) return;
      setXlsxParseResult(res);
      setIsParsingTableFile(false);
    });
    return () => {
      cancelled = true;
    };
  }, [mode, fileKind, fileBuffer, existingBooks, defaultSeries, defaultLexile, defaultTopic, pasteMarkAcquired, customTopics]);

  // 粘贴 / CSV / JSON / Excel 的实时解析结果
  const textParseResult = useMemo(() => {
    const defaults = {
      defaultSeries,
      defaultLexile,
      defaultTopic,
      markAcquired: pasteMarkAcquired,
      customTopics,
    };
    if (mode === 'paste') {
      if (!pasteText.trim()) return { candidates: [], duplicateTitles: [], conflicts: [], warnings: [] };
      return parsePlainTextBookList(pasteText, existingBooks, defaults);
    }
    if (mode === 'file') {
      if (fileKind === 'xlsx') {
        return xlsxParseResult;
      }
      if (!fileText.trim() || !fileKind) {
        return { candidates: [], duplicateTitles: [], conflicts: [], warnings: [] };
      }
      return fileKind === 'json'
        ? parseJsonBookList(fileText, existingBooks, defaults)
        : parseCsvBookList(fileText, existingBooks, defaults);
    }
    return { candidates: [], duplicateTitles: [], conflicts: [], warnings: [] };
  }, [
    mode,
    pasteText,
    fileText,
    fileKind,
    xlsxParseResult,
    existingBooks,
    defaultSeries,
    defaultLexile,
    defaultTopic,
    pasteMarkAcquired,
    customTopics,
  ]);

  const selectedTextCandidates = useMemo(
    () => textParseResult.candidates.filter((c) => !uncheckedTitles.has(normalizeBookTitle(c.title))),
    [textParseResult.candidates, uncheckedTitles]
  );

  const selectedTextOverwrites = useMemo<BookOverwriteUpdate[]>(
    () =>
      textParseResult.conflicts
        .filter((cf) => overwriteIds.has(cf.existingBook.id))
        .map((cf) => ({ existingId: cf.existingBook.id, candidate: cf.incoming })),
    [textParseResult.conflicts, overwriteIds]
  );

  // 当前模式下可实际新增 / 覆盖的候选项
  const selectedEbookCandidates = useMemo(() => {
    return ebookRows
      .filter((row) => row.selected && !row.error && !row.isDuplicate && row.candidate)
      .map((row) => ({
        ...row.candidate!,
        isAcquired: ebookMarkAcquired,
      }));
  }, [ebookRows, ebookMarkAcquired]);

  const selectedEbookOverwrites = useMemo<BookOverwriteUpdate[]>(() => {
    return ebookRows
      .filter((row) => row.selected && !row.error && row.isDuplicate && row.existingBook && row.candidate)
      .map((row) => ({
        existingId: row.existingBook!.id,
        candidate: {
          ...row.candidate!,
          isAcquired: ebookMarkAcquired,
        },
      }));
  }, [ebookRows, ebookMarkAcquired]);

  const selectedNewCount =
    mode === 'ebook' ? selectedEbookCandidates.length : selectedTextCandidates.length;
  const selectedOverwriteCount =
    mode === 'ebook' ? selectedEbookOverwrites.length : selectedTextOverwrites.length;
  const activeImportCount = selectedNewCount + selectedOverwriteCount;

  const processCollectedEbooks = async (collected: CollectedEbookFile[], skipped: number) => {
    if (skipped > 0) {
      setSkippedFilesCount((prev) => prev + skipped);
    }
    if (collected.length === 0) return;

    setIsParsingEbooks(true);
    const seenBatchTitles = new Set(
      ebookRows
        .filter((r) => r.candidate)
        .map((r) => normalizeBookTitle(r.candidate!.title))
    );

    const newRows: EbookRowItem[] = [];
    for (let i = 0; i < collected.length; i += 1) {
      const item = collected[i];
      setParseProgress({ current: i + 1, total: collected.length, fileName: item.file.name });
      const res: ParsedEbookResult = await parseEbookFile(item, {
        defaultSeries,
        defaultTopic,
        markAcquired: ebookMarkAcquired,
      });

      const candidate = res.candidate
        ? {
            ...res.candidate,
            series: resolveTargetSeries(
              res.candidate.series === defaultSeries ? '' : res.candidate.series,
              res.candidate.title,
              res.candidate.lexile,
              res.candidate.stage,
              existingBooks,
              defaultSeries
            ),
          }
        : undefined;

      const normTitle = candidate ? normalizeBookTitle(candidate.title) : '';
      const existingBook = normTitle ? existingBookByNorm.get(normTitle) : undefined;
      const isBatchDup = Boolean(normTitle && !existingBook && seenBatchTitles.has(normTitle));
      const isDuplicate = Boolean(existingBook || isBatchDup);
      if (normTitle && !seenBatchTitles.has(normTitle)) {
        seenBatchTitles.add(normTitle);
      }

      newRows.push({
        id: `${Date.now()}-${i}-${Math.random().toString(36).slice(2, 7)}`,
        fileName: res.fileName,
        format: res.format,
        selected: Boolean(candidate && !isDuplicate && !res.error),
        isDuplicate,
        existingBook,
        isScannedPdf: res.isScannedPdf,
        note: res.note,
        error: res.error,
        candidate,
      });
    }

    setEbookRows((prev) => [...prev, ...newRows]);
    setIsParsingEbooks(false);
    setParseProgress(null);
  };

  const handleEbookDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    if (isParsingEbooks) return;

    const { files, skippedCount } = await collectDroppedEbookFiles(e.dataTransfer);
    await processCollectedEbooks(files, skippedCount);
  };

  const handleEbookInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const list = e.target.files;
    if (!list || list.length === 0) return;
    const { files, skippedCount } = collectSelectedEbookFiles(list);
    e.target.value = '';
    await processCollectedEbooks(files, skippedCount);
  };

  const handleUpdateEbookRow = (id: string, patch: Partial<EbookRowItem>) => {
    setEbookRows((prev) => prev.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  };

  const handleUpdateEbookCandidate = (id: string, patch: Partial<ImportedBookCandidate>) => {
    setEbookRows((prev) =>
      prev.map((row) => {
        if (row.id !== id || !row.candidate) return row;
        const nextCandidate = { ...row.candidate, ...patch };
        if (patch.title !== undefined) {
          nextCandidate.exactSearchTitle = patch.title;
        }
        const matchedExisting =
          patch.title !== undefined
            ? existingBookByNorm.get(normalizeBookTitle(patch.title))
            : row.existingBook;
        return {
          ...row,
          candidate: nextCandidate,
          existingBook: matchedExisting,
          isDuplicate:
            patch.title !== undefined ? Boolean(matchedExisting) : row.isDuplicate,
          ...(patch.series !== undefined ? { seriesEdited: true } : {}),
          ...(patch.topics !== undefined ? { topicEdited: true } : {}),
        };
      })
    );
  };

  const handleDefaultSeriesChange = (next: string) => {
    const oldValue = defaultSeries;
    setDefaultSeries(next);
    const result = backfillEbookRowsDefaults(ebookRows, { kind: 'series', oldValue, newValue: next });
    if (result.updated > 0) {
      setEbookRows(result.rows);
      setBackfillNotice(`已同步 ${result.updated} 行候选书的默认系列（仅更新未手动修改的行）`);
    } else {
      setBackfillNotice('');
    }
  };

  const handleDefaultTopicChange = (next: TopicKey) => {
    const oldValue = defaultTopic;
    setDefaultTopic(next);
    const result = backfillEbookRowsDefaults(ebookRows, { kind: 'topic', oldValue, newValue: next });
    if (result.updated > 0) {
      setEbookRows(result.rows);
      setBackfillNotice(`已同步 ${result.updated} 行候选书的默认主题（仅更新未手动修改的行）`);
    } else {
      setBackfillNotice('');
    }
  };

  const loadTableFile = async (file: File) => {
    const lowerName = file.name.toLowerCase();
    setUncheckedTitles(new Set());
    setOverwriteIds(new Set());
    setTableFileError('');

    if (isLegacyXlsFile(file.name)) {
      setFileName('');
      setFileKind(null);
      setFileText('');
      setFileBuffer(null);
      setIsParsingTableFile(false);
      setXlsxParseResult({ candidates: [], duplicateTitles: [], conflicts: [], warnings: [] });
      setTableFileError(LEGACY_XLS_MESSAGE);
      return;
    }

    setFileName(file.name);

    if (lowerName.endsWith('.xlsx')) {
      setFileKind('xlsx');
      setFileText('');
      setXlsxParseResult({ candidates: [], duplicateTitles: [], conflicts: [], warnings: [] });
      setIsParsingTableFile(true);
      try {
        const buffer = await file.arrayBuffer();
        setFileBuffer(buffer);
      } catch {
        setFileBuffer(null);
        setIsParsingTableFile(false);
        setXlsxParseResult({ candidates: [], duplicateTitles: [], conflicts: [], warnings: ['读取 Excel 文件失败，请重试'] });
      }
      return;
    }

    const isJson = lowerName.endsWith('.json') || file.type.includes('json');
    setFileKind(isJson ? 'json' : 'csv');
    setFileBuffer(null);
    setIsParsingTableFile(false);
    setXlsxParseResult({ candidates: [], duplicateTitles: [], conflicts: [], warnings: [] });

    const reader = new FileReader();
    reader.onload = () => {
      setFileText(typeof reader.result === 'string' ? reader.result : '');
    };
    reader.readAsText(file);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    void loadTableFile(file);
    e.target.value = '';
  };

  const handleTableDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsTableDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    void loadTableFile(file);
  };

  const handleCopyAiPrompt = async () => {
    const ok = await copyTextToClipboard(aiPromptPreview);
    if (aiCopyTimerRef.current !== null) {
      window.clearTimeout(aiCopyTimerRef.current);
    }
    let msg = ok ? '已复制 AI 查书提示词' : '复制失败，请重试';
    if (msg === lastAiStatusRef.current) msg += '\u00A0';
    lastAiStatusRef.current = msg;
    setAiCopyState(ok ? 'copied' : 'failed');
    setAiStatusText('');
    window.requestAnimationFrame(() => setAiStatusText(msg));
    if (!ok && typeof window !== 'undefined') {
      window.prompt('当前浏览器限制自动复制，请长按全选复制：', aiPromptPreview);
    }
    aiCopyTimerRef.current = window.setTimeout(() => {
      setAiCopyState('idle');
      setAiStatusText('');
      aiCopyTimerRef.current = null;
    }, 2000);
  };

  const toggleTextCandidate = (title: string, checked: boolean) => {
    const norm = normalizeBookTitle(title);
    setUncheckedTitles((prev) => {
      const next = new Set(prev);
      if (checked) next.delete(norm);
      else next.add(norm);
      return next;
    });
  };

  const downloadTemplate = async (kind: 'xlsx' | 'csv' | 'json') => {
    let blob: Blob;
    let downloadName: string;
    if (kind === 'xlsx') {
      const templateRows = buildAiExcelTemplateRows(aiPromptConfig);
      const buffer = await buildSimpleXlsxBuffer('书单', templateRows);
      blob = new Blob([buffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      downloadName = 'lexiscope-booklist-template.xlsx';
    } else if (kind === 'csv') {
      blob = new Blob([`\uFEFF${SAMPLE_CSV_TEMPLATE}`], {
        type: 'text/csv;charset=utf-8',
      });
      downloadName = 'lexiscope-booklist-template.csv';
    } else {
      blob = new Blob([SAMPLE_JSON_TEMPLATE], {
        type: 'application/json;charset=utf-8',
      });
      downloadName = 'lexiscope-booklist-template.json';
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = downloadName;
    a.click();
    URL.revokeObjectURL(url);
  };

  const toggleOverwriteId = (existingId: string, checked: boolean) => {
    setOverwriteIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(existingId);
      else next.delete(existingId);
      return next;
    });
  };

  const resetImportDraft = () => {
    setPasteText('');
    setFileText('');
    setFileBuffer(null);
    setFileName('');
    setFileKind(null);
    setXlsxParseResult({ candidates: [], duplicateTitles: [], conflicts: [], warnings: [] });
    setUncheckedTitles(new Set());
    setOverwriteIds(new Set());
    setEbookRows([]);
    setSkippedFilesCount(0);
    setTableFileError('');
    setBackfillNotice('');
  };

  const handleDialogClose = () => {
    resetImportDraft();
    onClose();
  };

  const handleConfirmImport = () => {
    const toImport = mode === 'ebook' ? selectedEbookCandidates : selectedTextCandidates;
    const toOverwrite = mode === 'ebook' ? selectedEbookOverwrites : selectedTextOverwrites;
    if (toImport.length === 0 && toOverwrite.length === 0) return;

    const materialized = materializeImportedBooks(toImport);
    onImportBooks(materialized, toOverwrite);
    resetImportDraft();
    onClose();
  };

  const hasImportDraft =
    ebookRows.length > 0 ||
    xlsxParseResult.candidates.length > 0 ||
    Boolean(pasteText.trim()) ||
    Boolean(fileText.trim()) ||
    Boolean(fileName) ||
    uncheckedTitles.size > 0 ||
    overwriteIds.size > 0;

  const activeMarkAcquired = mode === 'ebook' ? ebookMarkAcquired : pasteMarkAcquired;
  const setActiveMarkAcquired = (checked: boolean) => {
    if (mode === 'ebook') setEbookMarkAcquired(checked);
    else setPasteMarkAcquired(checked);
  };

  return (
    <NativeDialog
      open={open}
      onClose={handleDialogClose}
      title="批量导入自由书单"
      subtitle="拖入本地 EPUB/PDF、上传 AI 整理好的 Excel (.xlsx) / CSV / JSON，或粘贴书单表格，自动去重入库"
      dirty={hasImportDraft}
      discardMessage="放弃本次导入内容？当前有尚未导入的书单草稿，关闭后不会保留。"
      discardConfirmLabel="放弃本次导入内容"
      footer={(requestClose) => (
        <div className="w-full flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 flex-1 text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
            {activeImportCount > 0
              ? `待导入：新增 ${selectedNewCount} 本${selectedOverwriteCount > 0 ? ` · 覆盖 ${selectedOverwriteCount} 本` : ''}`
              : '尚未选择可导入的候选书目'}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={requestClose}
              className="px-4 py-2 rounded-full text-sm font-medium editorial-subtle cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              disabled={activeImportCount === 0 || isParsingEbooks || isParsingTableFile}
              onClick={handleConfirmImport}
              className="px-5 py-2 rounded-full text-sm font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              style={{ backgroundColor: 'var(--accent-gold-bright)', color: 'var(--text-on-gold)' }}
            >
              {formatImportSubmitLabel(selectedNewCount, selectedOverwriteCount)}
            </button>
          </div>
        </div>
      )}
    >
      <div className="space-y-4">
        {/* 三通道切换 */}
        <div className="grid grid-cols-3 gap-1 p-1 rounded-2xl editorial-subtle">
          <button
            type="button"
            onClick={() => setMode('ebook')}
            className="py-2 px-2 rounded-xl text-[11px] sm:text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-[background-color,color,box-shadow] duration-150 cursor-pointer"
            style={
              mode === 'ebook'
                ? { backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)', boxShadow: '0 1px 4px rgba(0,0,0,0.08)' }
                : { color: 'var(--text-secondary)' }
            }
          >
            <HardDriveUpload className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">拖入 EPUB / PDF</span>
          </button>
          <button
            type="button"
            onClick={() => setMode('paste')}
            className="py-2 px-2 rounded-xl text-[11px] sm:text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-[background-color,color,box-shadow] duration-150 cursor-pointer"
            style={
              mode === 'paste'
                ? { backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)', boxShadow: '0 1px 4px rgba(0,0,0,0.08)' }
                : { color: 'var(--text-secondary)' }
            }
          >
            <FileText className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">粘贴书单 / MD</span>
          </button>
          <button
            type="button"
            onClick={() => setMode('file')}
            className="py-2 px-2 rounded-xl text-[11px] sm:text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-[background-color,color,box-shadow] duration-150 cursor-pointer"
            style={
              mode === 'file'
                ? { backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)', boxShadow: '0 1px 4px rgba(0,0,0,0.08)' }
                : { color: 'var(--text-secondary)' }
            }
          >
            <FileSpreadsheet className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">Excel / CSV</span>
          </button>
        </div>

        {/* 缺省字段设置 */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <label className="block space-y-1">
            <span className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
              默认所属系列（未识别时使用）
            </span>
            <input
              type="text"
              name="import-default-series"
              autoComplete="off"
              value={defaultSeries}
              onChange={(e) => handleDefaultSeriesChange(e.target.value)}
              className="w-full h-9 px-3 rounded-xl text-xs editorial-subtle"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
              默认题材分类（未识别时使用）
            </span>
            <select
              name="import-default-topic"
              value={defaultTopic}
              onChange={(e) => handleDefaultTopicChange(e.target.value as TopicKey)}
              className="w-full h-9 px-3 rounded-xl text-xs editorial-subtle"
            >
              {getAllTopics(customTopics).map((t) => (
                <option key={t.key} value={t.key}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        {backfillNotice && (
          <div
            role="status"
            className="px-3 py-2 rounded-xl text-[11px]"
            style={{ backgroundColor: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald)' }}
          >
            {backfillNotice}
          </div>
        )}

        {/* 通道一：拖入本地 EPUB / PDF 或整个文件夹 */}
        {mode === 'ebook' && (
          <div className="space-y-3">
            <input
              ref={ebookFileInputRef}
              type="file"
              accept=".epub,.pdf,application/epub+zip,application/pdf"
              multiple
              onChange={handleEbookInputChange}
              className="hidden"
            />
            <input
              ref={ebookFolderInputRef}
              type="file"
              multiple
              onChange={handleEbookInputChange}
              className="hidden"
            />

            <div
              onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (!isDragging) setIsDragging(true);
              }}
              onDragLeave={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setIsDragging(false);
              }}
              onDrop={handleEbookDrop}
              className="p-5 rounded-2xl border-2 border-dashed text-center space-y-2.5 transition-colors"
              style={{
                borderColor: isDragging ? 'var(--accent-ocean)' : 'var(--border-strong)',
                backgroundColor: isDragging ? 'var(--accent-ocean-soft)' : 'var(--bg-subtle)',
              }}
            >
              {isParsingEbooks && parseProgress ? (
                <div className="space-y-2.5 py-1">
                  <Loader2 className="w-6 h-6 mx-auto animate-spin" style={{ color: 'var(--accent-ocean)' }} aria-hidden="true" />
                  <div className="text-xs font-semibold tabular-nums">
                    正在本地解析 {parseProgress.current} / {parseProgress.total}：{parseProgress.fileName}
                  </div>
                  <div className="h-1.5 max-w-xs mx-auto rounded-full overflow-hidden" style={{ backgroundColor: 'var(--bg-surface)' }}>
                    <div
                      className="h-full w-full rounded-full origin-left transition-transform duration-200"
                      style={{
                        transform: `scaleX(${Math.max(0, Math.min(1, parseProgress.current / Math.max(1, parseProgress.total)))})`,
                        backgroundColor: 'var(--accent-ocean)',
                      }}
                    />
                  </div>
                </div>
              ) : (
                <>
                  <HardDriveUpload className="w-6 h-6 mx-auto" style={{ color: 'var(--accent-ocean)' }} />
                  <div className="text-xs sm:text-sm font-medium">
                    将 Mac 本地的 <code className="font-mono-num">.epub</code> / <code className="font-mono-num">.pdf</code> 文件或整个文件夹拖到此处
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                    纯浏览器本地离线解析书名、精确词数与估算蓝思，绝不上传或保存电子书本体
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => ebookFileInputRef.current?.click()}
                      className="px-4 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                      style={{ backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }}
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>选择 EPUB / PDF 文件</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => ebookFolderInputRef.current?.click()}
                      className="px-3.5 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      <span>选择整个文件夹</span>
                    </button>
                  </div>
                </>
              )}
            </div>

            {/* 本地解析预览列表 */}
            {(ebookRows.length > 0 || skippedFilesCount > 0) && (
              <div className="p-3.5 rounded-2xl editorial-subtle space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold inline-flex items-center gap-1.5" style={{ color: 'var(--accent-emerald)' }}>
                    <CheckCircle2 className="w-4 h-4" />
                    <span>已勾选 {selectedEbookCandidates.length} 本待导入（共解析 {ebookRows.length} 个文件）</span>
                  </span>
                  <div className="flex items-center gap-2">
                    {skippedFilesCount > 0 && (
                      <span className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                        已忽略 {skippedFilesCount} 个非电子书文件
                      </span>
                    )}
                    {ebookRows.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setEbookRows([]);
                          setSkippedFilesCount(0);
                        }}
                        className="text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer hover:opacity-80"
                        style={{ color: 'var(--text-tertiary)' }}
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>清空</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="max-h-56 overflow-y-auto overscroll-contain space-y-2 pr-1">
                  {ebookRows.map((row) => (
                    <div
                      key={row.id}
                      className="p-2.5 rounded-xl flex items-start gap-2.5 text-xs"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        opacity: row.error || (row.isDuplicate && !row.selected) ? 0.72 : 1,
                      }}
                    >
                      <input
                        type="checkbox"
                        disabled={Boolean(row.error || (row.isDuplicate && !row.existingBook))}
                        checked={row.selected && !row.error && (!row.isDuplicate || Boolean(row.existingBook))}
                        onChange={(e) => handleUpdateEbookRow(row.id, { selected: e.target.checked })}
                        className="w-4 h-4 mt-1 rounded shrink-0"
                      />
                      <div className="min-w-0 flex-1 space-y-1">
                        {row.error || !row.candidate ? (
                          <div className="flex items-start gap-1.5" style={{ color: 'var(--accent-rose)' }}>
                            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                            <div className="min-w-0">
                              <div className="font-semibold truncate">{row.fileName}</div>
                              <div className="text-[11px]">{row.error}</div>
                            </div>
                          </div>
                        ) : (
                          <>
                            <div className="flex items-center gap-1.5">
                              <span
                                className="px-1.5 py-0.5 rounded text-[10px] font-mono-num font-semibold shrink-0"
                                style={{ backgroundColor: 'var(--accent-ocean-soft)', color: 'var(--accent-ocean)' }}
                              >
                                {row.format}
                              </span>
                              <input
                                type="text"
                                name={`import-ebook-title-${row.id}`}
                                aria-label="书名"
                                autoComplete="off"
                                value={row.candidate.title}
                                onChange={(e) => handleUpdateEbookCandidate(row.id, { title: e.target.value })}
                                className="w-full min-w-0 px-1.5 py-0.5 rounded text-xs font-semibold bg-transparent"
                                style={{ color: 'var(--text-primary)' }}
                              />
                            </div>
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                              <input
                                type="text"
                                name={`import-ebook-series-${row.id}`}
                                autoComplete="off"
                                value={row.candidate.series}
                                onChange={(e) => handleUpdateEbookCandidate(row.id, { series: e.target.value })}
                                aria-label="所属系列"
                                className="w-32 px-1 py-0.5 rounded bg-transparent border border-transparent hover:border-current/20 focus:border-current/40 truncate"
                              />
                              <LexileBadge book={row.candidate} className="font-semibold" />
                              <span className="tabular-nums">{formatWordsCompact(row.candidate.estimatedWords)}</span>
                              {row.isDuplicate && (
                                <span
                                  className="px-1.5 py-0.5 rounded text-[10px]"
                                  style={
                                    row.existingBook && row.selected
                                      ? { backgroundColor: 'var(--accent-amber-soft)', color: 'var(--accent-amber)' }
                                      : { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }
                                  }
                                >
                                  {row.existingBook
                                    ? row.selected
                                      ? '与书库重叠 · 将覆盖更新'
                                      : '与书库重叠 · 勾选则覆盖'
                                    : '批次内重复 · 已跳过'}
                                </span>
                              )}
                              {row.isScannedPdf && (
                                <span className="px-1.5 py-0.5 rounded text-[10px]" style={{ backgroundColor: 'var(--accent-amber-soft)', color: 'var(--accent-amber)' }}>
                                  扫描版 · 仅按页估词
                                </span>
                              )}
                            </div>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* 通道二：粘贴书单文本 / Markdown */}
        {mode === 'paste' && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                兼容 AI Markdown 表格、Excel 复制粘贴（TSV）、Markdown 清单与 <code className="font-mono-num">|</code> 分隔格式
              </span>
              <button
                type="button"
                onClick={() => setPasteText(SAMPLE_MARKDOWN_PASTE_TEXT)}
                className="shrink-0 text-xs font-medium underline underline-offset-2 cursor-pointer"
                style={{ color: 'var(--accent-ocean)' }}
              >
                填入示例
              </button>
            </div>
            <textarea
              name="import-paste-text"
              aria-label="粘贴书单文本或 Markdown"
              rows={6}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder={
                '可直接粘贴整段 AI 或笔记整理的 Markdown 书单：\n- [ ] `National Geographic Kids Readers: Meerkats` — **320L**｜GRL: I｜猫鼬\n- [ ] `DKfindout! Science` — **IG870L**｜高清百科图鉴\n\n或传统格式：\nDog Man | Dog Man | 420 | 2600 | comic | 全彩英文漫画'
              }
              className="w-full rounded-2xl p-3 text-xs font-mono-num leading-relaxed editorial-subtle"
            />
          </div>
        )}

        {/* 通道三：上传 Excel (.xlsx) / CSV / JSON */}
        {mode === 'file' && (
          <div className="space-y-3">
            {/* AI 批量查书闭环条 */}
            <div className="p-3 rounded-2xl editorial-subtle space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold inline-flex items-center gap-1.5" style={{ color: 'var(--accent-gold)' }}>
                  <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>外部 AI 批量核验闭环</span>
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="relative inline-flex items-center">
                    <button
                      type="button"
                      onClick={() => void handleCopyAiPrompt()}
                      className="px-3 py-1 rounded-full text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-opacity hover:opacity-85"
                      style={
                        aiCopyState === 'copied'
                          ? { backgroundColor: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald)' }
                          : { backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }
                      }
                    >
                      {aiCopyState === 'copied' ? (
                        <Check className="w-3 h-3" aria-hidden="true" />
                      ) : (
                        <Copy className="w-3 h-3" aria-hidden="true" />
                      )}
                      <span>{aiCopyState === 'copied' ? '已复制提示词' : '复制 AI 提示词'}</span>
                    </button>
                    <span className="sr-only" role="status">
                      {aiStatusText}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => void downloadTemplate('xlsx')}
                    className="px-3 py-1 rounded-full text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition-opacity hover:opacity-85"
                    style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                  >
                    <Download className="w-3 h-3" />
                    <span>下载 Excel 模板 (.xlsx)</span>
                  </button>
                  {onOpenPromptConfig && (
                    <button
                      type="button"
                      onClick={() => {
                        handleDialogClose();
                        onOpenPromptConfig();
                      }}
                      className="px-2.5 py-1 rounded-full text-[11px] font-medium cursor-pointer hover:underline"
                      style={{ color: 'var(--accent-ocean)' }}
                    >
                      配置扩展
                    </button>
                  )}
                </div>
              </div>
              <div className="text-[11px] leading-relaxed" style={{ color: 'var(--text-tertiary)' }}>
                流程：提示词已自动带上现有 <strong className="font-mono-num">{knownSeries.length}</strong> 个书单系列。填好只含「书名」的 Excel → 发给外部 AI → 将补全后的 <code className="font-mono-num">.xlsx</code> 拖入下方导入（重叠书目可自主决定是否覆盖）。
              </div>
              <details className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                <summary className="cursor-pointer font-medium select-none" style={{ color: 'var(--accent-ocean)' }}>
                  查看提示词原文
                </summary>
                <pre
                  className="mt-1.5 p-2.5 rounded-xl text-[11px] leading-relaxed whitespace-pre-wrap font-sans max-h-36 overflow-y-auto"
                  style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}
                >
                  {aiPromptPreview}
                </pre>
              </details>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,.csv,.json,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv,application/json"
              onChange={handleFileChange}
              className="hidden"
            />
            <div
              onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (!isTableDragging) setIsTableDragging(true);
              }}
              onDragLeave={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setIsTableDragging(false);
              }}
              onDrop={handleTableDrop}
              className="p-4 rounded-2xl border-2 border-dashed text-center space-y-2.5 transition-colors"
              style={{
                borderColor: isTableDragging ? 'var(--accent-ocean)' : 'var(--border-strong)',
                backgroundColor: isTableDragging ? 'var(--accent-ocean-soft)' : 'var(--bg-subtle)',
              }}
            >
              {isParsingTableFile ? (
                <div className="space-y-1.5 py-2">
                  <Loader2 className="w-6 h-6 mx-auto animate-spin" style={{ color: 'var(--accent-ocean)' }} />
                  <div className="text-xs font-medium">正在本地解析 {fileName}…</div>
                </div>
              ) : (
                <>
                  <Upload className="w-6 h-6 mx-auto" style={{ color: 'var(--accent-ocean)' }} />
                  <div className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                    {fileName
                      ? `已读取文件：${fileName}`
                      : '将 Excel (.xlsx)、UTF-8 CSV（中英文表头均可）或 JSON 拖到此处'}
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="px-4 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
                      style={{ backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }}
                    >
                      选择 Excel / CSV / JSON
                    </button>
                    <button
                      type="button"
                      onClick={() => void downloadTemplate('csv')}
                      className="px-3 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>CSV 模板</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void downloadTemplate('json')}
                      className="px-3 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                      style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>JSON 模板</span>
                    </button>
                  </div>
                </>
              )}
            </div>
            {tableFileError && (
              <div
                role="alert"
                className="px-3.5 py-2.5 rounded-xl text-xs flex items-start gap-2"
                style={{ backgroundColor: 'var(--accent-rose-soft)', color: 'var(--accent-rose)' }}
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{tableFileError}</span>
              </div>
            )}
          </div>
        )}

        <label className="flex items-center gap-2 text-xs cursor-pointer" style={{ color: 'var(--text-secondary)' }}>
          <input
            type="checkbox"
            checked={activeMarkAcquired}
            onChange={(e) => setActiveMarkAcquired(e.target.checked)}
            className="w-4 h-4 rounded"
          />
          <span>将导入的书标为「我已有电子文件（外部/纸质）」，不计入内置可读</span>
        </label>

        {/* 粘贴 / Excel / CSV / JSON 实时解析预览（新书 + 重叠冲突自主选择覆盖） */}
        {mode !== 'ebook' &&
          (textParseResult.candidates.length > 0 ||
            textParseResult.conflicts.length > 0 ||
            textParseResult.duplicateTitles.length > 0 ||
            textParseResult.warnings.length > 0) && (
            <div className="space-y-3">
              {/* 重叠书目冲突提示与自主覆盖区 */}
              {textParseResult.conflicts.length > 0 && (
                <div
                  className="p-3.5 rounded-2xl border space-y-2.5"
                  style={{
                    backgroundColor: 'var(--accent-amber-soft)',
                    borderColor: 'var(--accent-amber)',
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold inline-flex items-center gap-1.5" style={{ color: 'var(--accent-amber)' }}>
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>
                        发现 {textParseResult.conflicts.length} 本书与现有书库重叠（已选覆盖 {selectedTextOverwrites.length} 本）
                      </span>
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          setOverwriteIds(new Set(textParseResult.conflicts.map((cf) => cf.existingBook.id)))
                        }
                        className="text-[11px] font-semibold cursor-pointer underline underline-offset-2"
                        style={{ color: 'var(--accent-amber)' }}
                      >
                        全部覆盖
                      </button>
                      <button
                        type="button"
                        onClick={() => setOverwriteIds(new Set())}
                        className="text-[11px] font-medium cursor-pointer underline underline-offset-2"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        全部跳过
                      </button>
                    </div>
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                    默认跳过以保护现有数据；勾选「覆盖」仅更新书目信息（系列/作者/词数/蓝思/标签），<strong>完整保留阅读进度、已读遍数与笔记</strong>。
                  </div>
                  <div className="max-h-48 overflow-y-auto overscroll-contain space-y-1.5 pr-1">
                    {textParseResult.conflicts.map((cf) => {
                      const isOverwrite = overwriteIds.has(cf.existingBook.id);
                      const diffs = getConflictDiffs(cf.existingBook, cf.incoming, customTopics);
                      return (
                        <label
                          key={cf.existingBook.id}
                          className="px-3 py-2 rounded-xl flex items-start gap-2.5 text-xs cursor-pointer transition-opacity"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            opacity: isOverwrite ? 1 : 0.78,
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={isOverwrite}
                            onChange={(e) => toggleOverwriteId(cf.existingBook.id, e.target.checked)}
                            className="w-4 h-4 mt-0.5 rounded shrink-0"
                          />
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex flex-wrap items-center justify-between gap-1.5">
                              <span className="font-semibold truncate">{cf.existingBook.title}</span>
                              <span
                                className="px-1.5 py-0.5 rounded text-[10px] font-semibold shrink-0"
                                style={
                                  isOverwrite
                                    ? { backgroundColor: 'var(--accent-amber-soft)', color: 'var(--accent-amber)' }
                                    : { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }
                                }
                              >
                                {isOverwrite ? '将覆盖更新' : '跳过不覆盖'}
                              </span>
                            </div>
                            {diffs.length > 0 ? (
                              <div className="text-[11px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                                {diffs.join(' · ')}
                              </div>
                            ) : (
                              <div className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                                信息与当前书库一致（系列：{cf.existingBook.series} · {formatBookLexile(cf.existingBook)}）
                              </div>
                            )}
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              {(textParseResult.candidates.length > 0 || textParseResult.warnings.length > 0) && (
                <div className="p-3.5 rounded-2xl editorial-subtle space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold inline-flex items-center gap-1.5" style={{ color: 'var(--accent-emerald)' }}>
                      <CheckCircle2 className="w-4 h-4" />
                      <span>
                        已勾选 {selectedTextCandidates.length} / {textParseResult.candidates.length} 本新书
                      </span>
                    </span>
                    <div className="flex items-center gap-2">
                      {textParseResult.candidates.length > 1 && (
                        <button
                          type="button"
                          onClick={() => {
                            if (selectedTextCandidates.length === textParseResult.candidates.length) {
                              setUncheckedTitles(new Set(textParseResult.candidates.map((c) => normalizeBookTitle(c.title))));
                            } else {
                              setUncheckedTitles(new Set());
                            }
                          }}
                          className="text-[11px] font-medium cursor-pointer underline underline-offset-2"
                          style={{ color: 'var(--accent-ocean)' }}
                        >
                          {selectedTextCandidates.length === textParseResult.candidates.length ? '取消全选' : '全选'}
                        </button>
                      )}
                      {textParseResult.duplicateTitles.length > textParseResult.conflicts.length && (
                        <span style={{ color: 'var(--text-tertiary)' }}>
                          已去重 {textParseResult.duplicateTitles.length - textParseResult.conflicts.length} 本批次内重复
                        </span>
                      )}
                    </div>
                  </div>

                  {textParseResult.warnings.length > 0 && (
                    <div className="text-[11px] space-y-0.5" style={{ color: 'var(--accent-amber)' }}>
                      {textParseResult.warnings.slice(0, 5).map((w, idx) => (
                        <div key={idx}>• {w}</div>
                      ))}
                      {textParseResult.warnings.length > 5 && (
                        <div>• …另有 {textParseResult.warnings.length - 5} 条提示</div>
                      )}
                    </div>
                  )}

                  {textParseResult.candidates.length > 0 && (
                    <div className="max-h-60 overflow-y-auto overscroll-contain space-y-1.5 pr-1">
                      {textParseResult.candidates.map((c, idx) => {
                        const checked = !uncheckedTitles.has(normalizeBookTitle(c.title));
                        const metaSummary = [
                          c.author,
                          c.series,
                          c.stage === 0 ? 'Stage 0' : `Stage ${c.stage}`,
                          `约 ${formatWordsCompact(c.estimatedWords)}`,
                        ]
                          .filter(Boolean)
                          .join(' · ');
                        return (
                          <label
                            key={`${c.title}-${idx}`}
                            className="px-3 py-2 rounded-xl flex items-start gap-2.5 text-xs cursor-pointer transition-opacity"
                            style={{
                              backgroundColor: 'var(--bg-surface)',
                              opacity: checked ? 1 : 0.6,
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => toggleTextCandidate(c.title, e.target.checked)}
                              className="w-4 h-4 mt-0.5 rounded shrink-0"
                            />
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center justify-between gap-1.5">
                                <span className="font-semibold truncate">{c.title}</span>
                                <LexileBadge book={c} className="text-[11px] font-semibold shrink-0" />
                              </div>
                              <div
                                className="text-[11px] truncate tabular-nums"
                                style={{ color: 'var(--text-tertiary)' }}
                              >
                                {metaSummary}
                                <span className="sr-only">{formatBookLexile(c)}</span>
                              </div>
                              <div className="flex flex-wrap items-center gap-1">
                                {c.topics.map((t, tIdx) => {
                                  const meta = getTopicMeta(t, customTopics);
                                  return (
                                    <span
                                      key={t}
                                      className={`px-1.5 py-0.5 rounded-full text-[10px] font-medium leading-none ${tIdx === 0 ? 'border' : ''}`}
                                      style={{
                                        backgroundColor: meta.softBg,
                                        color: meta.color,
                                        borderColor: tIdx === 0 ? meta.color : 'transparent',
                                      }}
                                    >
                                      {tIdx === 0 ? `主 · ${meta.label}` : meta.label}
                                    </span>
                                  );
                                })}
                                {c.highlightZh && (
                                  <span className="text-[10px] truncate max-w-[200px]" style={{ color: 'var(--text-tertiary)' }}>
                                    {c.highlightZh}
                                  </span>
                                )}
                              </div>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

      </div>
    </NativeDialog>
  );
}
