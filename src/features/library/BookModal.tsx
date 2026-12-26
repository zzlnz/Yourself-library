import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  Loader2,
  Minus,
  Plus,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { formatBookLexile, getAllTopics, MAX_BOOK_TOPICS } from '@/data/rulesAndMilestones';
import { enrichBooksInBatches, formatAiProviderLabel } from '@/lib/api/aiApi';
import { buildAiBookLookupPrompt, extractKnownSeriesList } from '@/lib/catalog/aiBookPrompt';
import { normalizeBookTitle, parseSingleAiBookText, resolveTargetSeries } from '@/lib/catalog/bookImporter';
import { copyTextToClipboard } from '@/lib/utils/clipboard';
import { formatWordsCompact } from '@/lib/utils/dateUtils';
import { getBookCompletedCount } from '@/lib/domain/metrics';
import {
  type OpenLibraryBookMatch,
  openLexileHubWithBookTitle,
  searchOpenLibraryBooks,
} from '@/lib/catalog/openLibrary';
import { inferStageFromBookInfo } from '@/lib/catalog/readabilityEstimator';
import type {
  AiPromptConfig,
  BookItem,
  BookStatus,
  CustomTopicDef,
  LanguageAbilitySnapshot,
  LexilePrefix,
  LexileSource,
  RecommendedFormat,
  Stage,
  TopicKey,
} from '@/types/lexiscope';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { NativeDialog } from '@/shared/components/NativeDialog';

interface BookModalProps {
  open: boolean;
  editingBook: BookItem | null;
  existingBooks?: BookItem[];
  customTopics?: CustomTopicDef[];
  abilitySnapshot?: LanguageAbilitySnapshot;
  aiPromptConfig?: AiPromptConfig;
  onClose: () => void;
  onSave: (payload: {
    id?: string;
    title: string;
    author?: string;
    exactSearchTitle?: string;
    series: string;
    stage: Stage;
    lexile: number | null;
    lexilePrefix?: LexilePrefix;
    lexileLabel?: string;
    lexileSource?: LexileSource;
    topics: TopicKey[];
    estimatedWords: number;
    recommendedFormat?: RecommendedFormat;
    highlightZh?: string;
    status: BookStatus;
    progressPercent: number;
    completedCount?: number;
    isAcquired: boolean;
    formatNote?: string;
    personalNote?: string;
  }) => void;
  onTrashBook?: (bookId: string) => void;
  onDeleteCustom?: (bookId: string) => void;
}

interface BookFormSnapshot {
  title: string;
  author: string;
  exactSearchTitle: string;
  series: string;
  stage: Stage;
  lexile: string;
  lexilePrefix: '' | LexilePrefix;
  lexileSource: LexileSource | undefined;
  topics: string;
  estimatedWords: string;
  recommendedFormat: RecommendedFormat;
  highlightZh: string;
  status: BookStatus;
  progressPercent: number;
  completedCount: number;
  isAcquired: boolean;
  formatNote: string;
  personalNote: string;
  duplicateAction: 'overwrite' | 'create';
}

function serializeBookForm(snapshot: BookFormSnapshot): string {
  return JSON.stringify(snapshot);
}

const NEW_BOOK_FORM_VALUES = {
  title: '',
  author: '',
  exactSearchTitle: '',
  series: '个人精选科普',
  stage: 1 as Stage,
  lexile: '560',
  lexilePrefix: '' as '' | LexilePrefix,
  lexileSource: 'manual' as LexileSource | undefined,
  topics: ['science'] as TopicKey[],
  estimatedWords: '2500',
  recommendedFormat: 'PDF' as RecommendedFormat,
  highlightZh: '',
  status: 'want' as BookStatus,
  progressPercent: 0,
  completedCount: 0,
  isAcquired: true,
  formatNote: 'Mac 预览 PDF / Apple Books',
  personalNote: '',
};

export function BookModal({
  open,
  editingBook,
  existingBooks = [],
  customTopics = [],
  abilitySnapshot,
  aiPromptConfig,
  onClose,
  onSave,
  onTrashBook,
  onDeleteCustom,
}: BookModalProps) {
  const seriesListId = useId();
  const formId = useId();
  const coarsePointer = useMediaQuery('(pointer: coarse)');
  const baselineSnapshotRef = useRef('');
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [exactSearchTitle, setExactSearchTitle] = useState('');
  const [series, setSeries] = useState('');
  const [stage, setStage] = useState<Stage>(1);
  const [lexile, setLexile] = useState('560');
  const [lexilePrefix, setLexilePrefix] = useState<'' | LexilePrefix>('');
  const [lexileSource, setLexileSource] = useState<LexileSource | undefined>(undefined);
  const [topics, setTopics] = useState<TopicKey[]>(['science']);
  const [estimatedWords, setEstimatedWords] = useState('1500');
  const [recommendedFormat, setRecommendedFormat] = useState<RecommendedFormat>('PDF');
  const [highlightZh, setHighlightZh] = useState('');
  const [status, setStatus] = useState<BookStatus>('want');
  const [progressPercent, setProgressPercent] = useState(0);
  const [completedCount, setCompletedCount] = useState(0);
  const [isAcquired, setIsAcquired] = useState(false);
  const [formatNote, setFormatNote] = useState('Mac 预览 PDF');
  const [personalNote, setPersonalNote] = useState('');

  // 顶部折叠自动填充（Open Library / AI 核验）与更多信息折叠区
  const [autoFillOpen, setAutoFillOpen] = useState(false);
  const [autoFillTab, setAutoFillTab] = useState<'openlibrary' | 'ai'>('openlibrary');
  const [moreOpen, setMoreOpen] = useState(false);

  // Open Library 实时查书状态
  const [olQuery, setOlQuery] = useState('');
  const [olLoading, setOlLoading] = useState(false);
  const [olError, setOlError] = useState<string | null>(null);
  const [olResults, setOlResults] = useState<OpenLibraryBookMatch[]>([]);
  const [olSearched, setOlSearched] = useState(false);
  const [filledNotice, setFilledNotice] = useState<string | null>(null);

  // Lexile Hub 跳转轻反馈
  const [lexileHubFeedback, setLexileHubFeedback] = useState(false);

  // 外部 AI 单本查书闭环状态
  const [aiCopyState, setAiCopyState] = useState<'idle' | 'copied_base' | 'copied_with_title'>('idle');
  const [aiStatusText, setAiStatusText] = useState('');
  const [aiPasteExpanded, setAiPasteExpanded] = useState(false);
  const [aiPasteText, setAiPasteText] = useState('');
  const [aiPasteError, setAiPasteError] = useState<string | null>(null);
  const [builtinAiBusy, setBuiltinAiBusy] = useState(false);
  const [duplicateAction, setDuplicateAction] = useState<'overwrite' | 'create'>('overwrite');
  const [validationError, setValidationError] = useState<{
    field: 'title' | 'lexile' | 'words';
    message: string;
  } | null>(null);
  const aiCopyTimerRef = useRef<number | null>(null);
  const lastAiStatusRef = useRef('');
  const titleInputRef = useRef<HTMLInputElement>(null);
  const lexileInputRef = useRef<HTMLInputElement>(null);
  const wordsInputRef = useRef<HTMLInputElement>(null);
  const aiPasteRef = useRef<HTMLTextAreaElement>(null);

  const knownSeries = useMemo(() => extractKnownSeriesList(existingBooks), [existingBooks]);

  // 新增模式实时检测是否与书库已有书重叠
  const matchedExistingBook = useMemo(() => {
    if (editingBook) return null;
    const norm = normalizeBookTitle(title);
    if (!norm) return null;
    return (
      existingBooks.find(
        (b) =>
          normalizeBookTitle(b.title) === norm ||
          (b.exactSearchTitle ? normalizeBookTitle(b.exactSearchTitle) === norm : false)
      ) ?? null
    );
  }, [editingBook, title, existingBooks]);

  useEffect(() => {
    return () => {
      if (aiCopyTimerRef.current !== null) {
        window.clearTimeout(aiCopyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    setOlLoading(false);
    setOlError(null);
    setOlResults([]);
    setOlSearched(false);
    setFilledNotice(null);
    setLexileHubFeedback(false);
    setAiCopyState('idle');
    setAiStatusText('');
    setAiPasteExpanded(false);
    setAiPasteText('');
    setAiPasteError(null);
    setDuplicateAction('overwrite');
    setValidationError(null);
    setAutoFillOpen(false);
    setAutoFillTab('openlibrary');
    setMoreOpen(false);

    if (editingBook) {
      const nextTopics = editingBook.topics.length > 0 ? editingBook.topics.slice(0, MAX_BOOK_TOPICS) : ['science'];
      const nextLexile = editingBook.lexile !== null ? String(editingBook.lexile) : '';
      const nextLexilePrefix = editingBook.lexilePrefix ?? '';
      const nextCount = getBookCompletedCount(editingBook);
      const nextAcquired = Boolean(editingBook.isAcquired);
      setTitle(editingBook.title);
      setAuthor(editingBook.author ?? '');
      setExactSearchTitle(editingBook.exactSearchTitle ?? '');
      setSeries(editingBook.series);
      setStage(editingBook.stage);
      setLexile(nextLexile);
      setLexilePrefix(nextLexilePrefix);
      setLexileSource(editingBook.lexileSource);
      setTopics(nextTopics);
      setEstimatedWords(String(editingBook.estimatedWords));
      setRecommendedFormat(editingBook.recommendedFormat ?? 'PDF');
      setHighlightZh(editingBook.highlightZh ?? '');
      setStatus(editingBook.status);
      setProgressPercent(editingBook.progressPercent);
      setCompletedCount(nextCount);
      setIsAcquired(nextAcquired);
      setFormatNote(editingBook.formatNote ?? '');
      setPersonalNote(editingBook.personalNote ?? '');
      setOlQuery(editingBook.exactSearchTitle ?? editingBook.title);
      baselineSnapshotRef.current = serializeBookForm({
        title: editingBook.title,
        author: editingBook.author ?? '',
        exactSearchTitle: editingBook.exactSearchTitle ?? '',
        series: editingBook.series,
        stage: editingBook.stage,
        lexile: nextLexile,
        lexilePrefix: nextLexilePrefix,
        lexileSource: editingBook.lexileSource,
        topics: nextTopics.join(','),
        estimatedWords: String(editingBook.estimatedWords),
        recommendedFormat: editingBook.recommendedFormat ?? 'PDF',
        highlightZh: editingBook.highlightZh ?? '',
        status: editingBook.status,
        progressPercent: editingBook.progressPercent,
        completedCount: nextCount,
        isAcquired: nextAcquired,
        formatNote: editingBook.formatNote ?? '',
        personalNote: editingBook.personalNote ?? '',
        duplicateAction: 'overwrite',
      });
    } else {
      const d = NEW_BOOK_FORM_VALUES;
      setTitle(d.title);
      setAuthor(d.author);
      setExactSearchTitle(d.exactSearchTitle);
      setSeries(d.series);
      setStage(d.stage);
      setLexile(d.lexile);
      setLexilePrefix(d.lexilePrefix);
      setLexileSource(d.lexileSource);
      setTopics(d.topics);
      setEstimatedWords(d.estimatedWords);
      setRecommendedFormat(d.recommendedFormat);
      setHighlightZh(d.highlightZh);
      setStatus(d.status);
      setProgressPercent(d.progressPercent);
      setCompletedCount(d.completedCount);
      setIsAcquired(d.isAcquired);
      setFormatNote(d.formatNote);
      setPersonalNote(d.personalNote);
      setOlQuery('');
      baselineSnapshotRef.current = serializeBookForm({
        ...d,
        topics: d.topics.join(','),
        duplicateAction: 'overwrite',
      });
    }
  }, [open, editingBook]);

  const handleSearchOpenLibrary = async () => {
    const q = (olQuery.trim() || title.trim());
    if (!q || olLoading) return;
    setOlQuery(q);
    setOlLoading(true);
    setOlError(null);
    setOlSearched(true);
    setFilledNotice(null);

    try {
      const matches = await searchOpenLibraryBooks(q);
      setOlResults(matches);
    } catch (err) {
      setOlResults([]);
      setOlError(err instanceof Error ? err.message : '联网查书失败，请稍后重试');
    } finally {
      setOlLoading(false);
    }
  };

  const handleApplyOpenLibraryMatch = (match: OpenLibraryBookMatch) => {
    setTitle(match.title);
    setExactSearchTitle(match.title);
    if (match.authors.length > 0) {
      setAuthor(match.authors.join(', '));
    }
    if (match.seriesHint) {
      setSeries(match.seriesHint);
    }
    if (match.lexile !== null) {
      setLexile(String(match.lexile));
      setLexilePrefix(match.lexilePrefix ?? '');
      setLexileSource('open_library');
      setStage(inferStageFromBookInfo(match.lexile, match.title));
    } else {
      setLexile('');
      setLexilePrefix('');
      setLexileSource(undefined);
    }
    setEstimatedWords(String(match.estimatedWords));
    setTopics(match.topics.slice(0, MAX_BOOK_TOPICS));
    if (!highlightZh.trim() && match.authors.length > 0) {
      const yearPart = match.publishYear ? ` · ${match.publishYear}` : '';
      const pagePart = match.pages ? ` · 约 ${match.pages} 页` : '';
      setHighlightZh(`作者：${match.authors.join(', ')}${yearPart}${pagePart}`);
    }
    setFilledNotice(
      match.lexile !== null
        ? `已填充《${match.title}》及 Open Library 蓝思值 ${match.lexileLabel}，可继续微调`
        : `已填充《${match.title}》书目信息；此条目暂无蓝思值，可点击右侧去 Lexile Hub 查询`
    );
    setOlResults([]);
    setAutoFillOpen(false);
  };

  const handleCopyAiPrompt = async (includeTitle: boolean) => {
    const queryTitle = includeTitle ? title.trim() || exactSearchTitle.trim() || olQuery.trim() : '';
    const prompt = buildAiBookLookupPrompt({
      singleBookTitle: queryTitle || undefined,
      existingSeries: knownSeries,
      customTopics,
      abilitySnapshot,
      config: aiPromptConfig,
    });
    const ok = await copyTextToClipboard(prompt);
    if (aiCopyTimerRef.current !== null) {
      window.clearTimeout(aiCopyTimerRef.current);
    }
    let msg = ok
      ? queryTitle
        ? '已复制提示词与当前书名'
        : '已复制 AI 查书提示词'
      : '复制失败，请重试';
    if (msg === lastAiStatusRef.current) msg += '\u00A0';
    lastAiStatusRef.current = msg;
    setAiStatusText('');
    window.requestAnimationFrame(() => setAiStatusText(msg));
    if (ok) {
      setAiCopyState(queryTitle ? 'copied_with_title' : 'copied_base');
    } else if (typeof window !== 'undefined') {
      window.prompt('当前浏览器限制自动复制，请长按全选复制：', prompt);
    }
    aiCopyTimerRef.current = window.setTimeout(() => {
      setAiCopyState('idle');
      setAiStatusText('');
      aiCopyTimerRef.current = null;
    }, 2000);
  };

  const handleApplyAiPaste = () => {
    setAiPasteError(null);
    const draft = parseSingleAiBookText(
      aiPasteText,
      topics[0] ?? 'science',
      existingBooks,
      customTopics
    );
    if (!draft) {
      setAiPasteError('未识别出有效字段，请粘贴外部 AI 按「书名 / 作者 / 词数 / 主标签 / 副标签 / 蓝思值 / 系列」回复的内容');
      aiPasteRef.current?.focus();
      return;
    }
    if (draft.title) {
      setTitle(draft.title);
      setExactSearchTitle(draft.title);
    }
    if (draft.author !== undefined) setAuthor(draft.author);
    if (draft.series) setSeries(draft.series);
    if (draft.estimatedWords !== undefined) setEstimatedWords(String(draft.estimatedWords));
    if (draft.topics && draft.topics.length > 0) setTopics(draft.topics.slice(0, MAX_BOOK_TOPICS));
    if (draft.recommendedFormat) setRecommendedFormat(draft.recommendedFormat);
    if (draft.highlightZh) setHighlightZh(draft.highlightZh);
    if (draft.lexile !== undefined) {
      setLexile(draft.lexile !== null ? String(draft.lexile) : '');
      setLexilePrefix(draft.lexilePrefix ?? '');
      setLexileSource(draft.lexileSource);
      if (draft.stage !== undefined) setStage(draft.stage);
    } else if (draft.stage !== undefined) {
      setStage(draft.stage);
    }
    setFilledNotice(
      draft.truncatedTopicsCount
        ? `已从 AI 回复回填表单（标签超出 3 个，已自动保留前 3 个主/副标签），请核对后保存`
        : '已从 AI 回复一键回填表单，请核对后点击保存'
    );
    setAiPasteText('');
    setAiPasteExpanded(false);
    setAutoFillOpen(false);
  };

  const handleOpenLexileHub = () => {
    const queryTitle = exactSearchTitle.trim() || title.trim() || olQuery.trim();
    openLexileHubWithBookTitle(queryTitle);
    setLexileHubFeedback(true);
    window.setTimeout(() => setLexileHubFeedback(false), 2200);
  };

  const toggleTopic = (key: TopicKey) => {
    setTopics((prev) => {
      if (prev.includes(key)) {
        return prev.length > 1 ? prev.filter((t) => t !== key) : prev;
      }
      if (prev.length >= MAX_BOOK_TOPICS) {
        return prev;
      }
      return [...prev, key];
    });
  };

  const currentSnapshot = serializeBookForm({
    title,
    author,
    exactSearchTitle,
    series,
    stage,
    lexile,
    lexilePrefix,
    lexileSource,
    topics: topics.join(','),
    estimatedWords,
    recommendedFormat,
    highlightZh,
    status,
    progressPercent,
    completedCount,
    isAcquired,
    formatNote,
    personalNote,
    duplicateAction,
  });
  const isDirty = currentSnapshot !== baselineSnapshotRef.current;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setValidationError({ field: 'title', message: '请输入英文原版书名' });
      titleInputRef.current?.focus();
      return;
    }

    const trimmedLexile = lexile.trim();
    if (trimmedLexile !== '') {
      const n = Number(trimmedLexile);
      if (!Number.isFinite(n) || n < 200 || n > 1600) {
        setValidationError({ field: 'lexile', message: '蓝思值需在 200–1600 之间，或留空表示未评级' });
        lexileInputRef.current?.focus();
        return;
      }
    }

    const trimmedWords = estimatedWords.trim();
    if (trimmedWords !== '') {
      const n = Number(trimmedWords);
      if (!Number.isFinite(n) || n < 100 || n > 500000) {
        setValidationError({ field: 'words', message: '预估词数需在 100–500000 之间' });
        wordsInputRef.current?.focus();
        return;
      }
    }

    setValidationError(null);
    const parsedLexile =
      trimmedLexile === ''
        ? null
        : Math.max(200, Math.min(1600, Math.round(Number(trimmedLexile) || 550)));
    const finalPrefix: LexilePrefix | undefined =
      parsedLexile !== null && lexilePrefix ? lexilePrefix : undefined;
    const finalSource: LexileSource | undefined =
      parsedLexile === null ? undefined : lexileSource ?? 'manual';
    const finalLexileLabel =
      parsedLexile === null
        ? stage === 0
          ? 'L1 未评级'
          : '未评级'
        : finalSource === 'estimated'
          ? `~${finalPrefix ?? ''}${parsedLexile}L`
          : `${finalPrefix ?? ''}${parsedLexile}L`;
    const cleanWords = Math.max(100, Math.min(500000, Math.round(Number(estimatedWords) || 1500)));
    const finalProgress = status === 'done' ? 100 : status === 'want' ? 0 : progressPercent;

    const shouldOverwrite = Boolean(matchedExistingBook && duplicateAction === 'overwrite');
    const resolvedSeries = resolveTargetSeries(
      series.trim() === '个人精选科普' ? '' : series,
      cleanTitle,
      parsedLexile,
      stage,
      existingBooks,
      series.trim() || '个人精选科普'
    );

    if (shouldOverwrite && matchedExistingBook) {
      onSave({
        id: matchedExistingBook.id,
        title: cleanTitle,
        author: author.trim() || matchedExistingBook.author,
        exactSearchTitle: exactSearchTitle.trim() || matchedExistingBook.exactSearchTitle || undefined,
        series: resolvedSeries,
        stage,
        lexile: parsedLexile,
        lexilePrefix: finalPrefix,
        lexileLabel: finalLexileLabel,
        lexileSource: finalSource,
        topics,
        estimatedWords: cleanWords,
        recommendedFormat,
        highlightZh: highlightZh.trim() || matchedExistingBook.highlightZh || undefined,
        status: matchedExistingBook.status,
        progressPercent: matchedExistingBook.progressPercent,
        completedCount: getBookCompletedCount(matchedExistingBook),
        isAcquired: Boolean(matchedExistingBook.isAcquired || isAcquired),
        formatNote: formatNote.trim() || matchedExistingBook.formatNote || undefined,
        personalNote: personalNote.trim() || matchedExistingBook.personalNote || undefined,
      });
      onClose();
      return;
    }

    onSave({
      id: editingBook?.id,
      title: cleanTitle,
      author: author.trim() || undefined,
      exactSearchTitle: exactSearchTitle.trim() || undefined,
      series: resolvedSeries,
      stage,
      lexile: parsedLexile,
      lexilePrefix: finalPrefix,
      lexileLabel: finalLexileLabel,
      lexileSource: finalSource,
      topics,
      estimatedWords: cleanWords,
      recommendedFormat,
      highlightZh: highlightZh.trim() || undefined,
      status,
      progressPercent: finalProgress,
      completedCount: status === 'done' ? Math.max(1, completedCount) : completedCount,
      isAcquired,
      formatNote: formatNote.trim() || undefined,
      personalNote: personalNote.trim() || undefined,
    });
    onClose();
  };

  return (
    <NativeDialog
      open={open}
      onClose={onClose}
      title={editingBook ? `编辑书目与阅读笔记` : '添加自定义英文书目'}
      subtitle={editingBook ? editingBook.title : '常驻核心字段直接填写；自动填充与更多信息按需展开'}
      dirty={isDirty}
      discardMessage="有未保存的书目修改，确定放弃并关闭吗？"
      discardConfirmLabel="放弃修改"
      footer={(requestClose) => (
        <div className="w-full flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 flex-1 text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
            {matchedExistingBook && duplicateAction === 'overwrite'
              ? `将覆盖已有《${matchedExistingBook.title}》（保留进度与笔记）`
              : isDirty
                ? '有未保存的修改'
                : ''}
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
              type="submit"
              form={formId}
              className="px-5 py-2 rounded-full text-sm font-semibold cursor-pointer"
              style={{
                backgroundColor:
                  matchedExistingBook && duplicateAction === 'overwrite'
                    ? 'var(--accent-amber)'
                    : 'var(--accent-ocean)',
                color: 'var(--text-on-accent)',
              }}
            >
              {matchedExistingBook
                ? duplicateAction === 'overwrite'
                  ? '覆盖已有书目'
                  : '仍作为新书保存'
                : '保存'}
            </button>
          </div>
        </div>
      )}
    >
      <form id={formId} noValidate onSubmit={handleSubmit} className="space-y-4">
        {/* 顶部只保留一个折叠的自动填充区：Open Library 查书 / AI 核验两个页签 */}
        <div className="rounded-2xl editorial-subtle">
          <button
            type="button"
            onClick={() => setAutoFillOpen((v) => !v)}
            aria-expanded={autoFillOpen}
            className="w-full px-3.5 py-3 flex items-start justify-between gap-2 text-left cursor-pointer"
          >
            <span className="min-w-0 space-y-0.5">
              <span
                className="text-xs font-semibold inline-flex items-center gap-1.5"
                style={{ color: 'var(--accent-ocean)' }}
              >
                <Sparkles className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>自动填充（Open Library / AI 核验）</span>
              </span>
              <span
                className="block text-[11px] truncate"
                style={{ color: filledNotice ? 'var(--accent-emerald)' : 'var(--text-tertiary)' }}
              >
                {filledNotice ?? '点击展开联网查书或粘贴外部 AI 核验结果，自动回填下方字段'}
              </span>
            </span>
            <ChevronDown
              className={`w-4 h-4 shrink-0 mt-0.5 transition-transform ${autoFillOpen ? 'rotate-180' : ''}`}
              style={{ color: 'var(--text-tertiary)' }}
              aria-hidden="true"
            />
          </button>

          {autoFillOpen && (
            <div
              className="px-3.5 pb-3.5 pt-3 border-t space-y-3"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <div className="inline-flex p-0.5 rounded-full editorial-subtle text-[11px]" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={autoFillTab === 'openlibrary'}
                  onClick={() => setAutoFillTab('openlibrary')}
                  className="px-3 py-1.5 rounded-full font-semibold cursor-pointer transition-[background-color,color] duration-150"
                  style={
                    autoFillTab === 'openlibrary'
                      ? { backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }
                      : { color: 'var(--text-secondary)' }
                  }
                >
                  Open Library 查书
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={autoFillTab === 'ai'}
                  onClick={() => setAutoFillTab('ai')}
                  className="px-3 py-1.5 rounded-full font-semibold cursor-pointer transition-[background-color,color] duration-150"
                  style={
                    autoFillTab === 'ai'
                      ? { backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }
                      : { color: 'var(--text-secondary)' }
                  }
                >
                  外部 AI 核验
                </button>
              </div>

              {autoFillTab === 'openlibrary' && (
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <div className="relative flex-1 min-w-0">
                      <Search
                        className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                        style={{ color: 'var(--text-tertiary)' }}
                        aria-hidden="true"
                      />
                      <input
                        type="search"
                        name="openlibrary-query"
                        aria-label="在 Open Library 搜索英文书名或 ISBN"
                        autoComplete="off"
                        value={olQuery}
                        onChange={(e) => setOlQuery(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleSearchOpenLibrary();
                          }
                        }}
                        placeholder="输入英文书名或 ISBN，如 The Martian / Sharks"
                        className="w-full h-9 pl-8 pr-3 rounded-xl text-xs"
                        style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                      />
                    </div>
                    <button
                      type="button"
                      disabled={olLoading || !(olQuery.trim() || title.trim())}
                      onClick={() => void handleSearchOpenLibrary()}
                      className="shrink-0 h-9 px-3.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
                      style={{ backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }}
                    >
                      {olLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                      <span>查书</span>
                    </button>
                  </div>

                  {olError && (
                    <div className="text-[11px]" style={{ color: 'var(--accent-amber)' }}>
                      {olError}
                    </div>
                  )}

                  {filledNotice && (
                    <div className="text-[11px] flex items-start gap-1.5" style={{ color: 'var(--accent-emerald)' }}>
                      <Check className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>{filledNotice}</span>
                    </div>
                  )}

                  {!olLoading && olSearched && !olError && olResults.length === 0 && !filledNotice && (
                    <div className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                      未搜到匹配候选，可换更短的英文书名/ISBN，或直接手动填写下方表单。
                    </div>
                  )}

                  {olResults.length > 0 && (
                    <div className="max-h-48 overflow-y-auto overscroll-contain space-y-1.5 pr-0.5">
                      {olResults.map((match) => (
                        <button
                          key={match.key}
                          type="button"
                          onClick={() => handleApplyOpenLibraryMatch(match)}
                          className="w-full text-left px-3 py-2 rounded-xl flex items-center justify-between gap-2 cursor-pointer transition-opacity hover:opacity-85"
                          style={{ backgroundColor: 'var(--bg-surface)' }}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-semibold truncate">{match.title}</div>
                            <div className="text-[11px] truncate" style={{ color: 'var(--text-tertiary)' }}>
                              {match.authors.length > 0 ? match.authors.join(', ') : '未知作者'}
                              {match.publishYear ? ` · ${match.publishYear}` : ''}
                              {match.pages ? ` · ${match.pages} 页` : ''}
                            </div>
                          </div>
                          <span
                            className="shrink-0 px-2 py-0.5 rounded-full text-[10px] font-mono-num font-semibold"
                            style={
                              match.lexile !== null
                                ? { backgroundColor: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald)' }
                                : { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }
                            }
                          >
                            {match.lexile !== null ? `${match.lexileLabel} · OL` : '无蓝思'}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {autoFillTab === 'ai' && (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(title.trim() || exactSearchTitle.trim() || olQuery.trim()) && (
                      <button
                        type="button"
                        disabled={builtinAiBusy}
                        onClick={async () => {
                          const targetTitle = (title.trim() || exactSearchTitle.trim() || olQuery.trim());
                          setBuiltinAiBusy(true);
                          setAiPasteError(null);
                          try {
                            const resp = await enrichBooksInBatches(
                              [
                                {
                                  clientId: editingBook?.id ?? 'modal-book',
                                  titleHint: targetTitle,
                                  authorHint: author.trim() || undefined,
                                  wordCount: Number(estimatedWords) || undefined,
                                  localLexileHint: lexile.trim() ? Number(lexile.trim()) : null,
                                },
                              ],
                              {
                                existingSeries: extractKnownSeriesList(existingBooks),
                                allowedTopics: getAllTopics(customTopics).map((t) => ({ key: t.key, label: t.label })),
                              },
                              { batchSize: 1 }
                            );
                            const hit = resp.results[0];
                            if (!hit) {
                              setAiPasteError(resp.warnings[0] || '内置 AI 暂不可用，可复制下方提示词使用 Google Pro 网页版核验');
                              return;
                            }
                            setTitle(hit.title);
                            if (hit.author) setAuthor(hit.author);
                            if (hit.exactSearchTitle) setExactSearchTitle(hit.exactSearchTitle);
                            if (hit.series) {
                              setSeries(resolveTargetSeries(hit.series, hit.title, hit.lexile, hit.stage ?? stage, existingBooks, series));
                            }
                            if (hit.stage !== undefined) setStage(hit.stage);
                            setLexile(hit.lexile !== null ? String(hit.lexile) : '');
                            setLexilePrefix(hit.lexilePrefix ?? '');
                            setLexileSource(hit.lexileSource);
                            if (hit.topics.length > 0) setTopics(hit.topics.slice(0, MAX_BOOK_TOPICS) as TopicKey[]);
                            if (hit.highlightZh) setHighlightZh(hit.highlightZh);
                            setFilledNotice(`已通过 ${formatAiProviderLabel(resp.provider)} 核验并回填字段`);
                          } catch (err) {
                            setAiPasteError(err instanceof Error ? err.message : '内置 AI 查询失败');
                          } finally {
                            setBuiltinAiBusy(false);
                          }
                        }}
                        className="px-2.5 py-1 rounded-full text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        style={{ backgroundColor: 'var(--accent-gold-bright)', color: 'var(--text-on-gold)' }}
                      >
                        {builtinAiBusy ? <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" /> : <Sparkles className="w-3 h-3" aria-hidden="true" />}
                        <span>{builtinAiBusy ? '核验中…' : 'AI 一键核验补全'}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleCopyAiPrompt(false)}
                      className="px-2.5 py-1 rounded-full text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition-opacity hover:opacity-85"
                      style={
                        aiCopyState === 'copied_base'
                          ? { backgroundColor: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald)' }
                          : { backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }
                      }
                    >
                      {aiCopyState === 'copied_base' ? (
                        <Check className="w-3 h-3" aria-hidden="true" />
                      ) : (
                        <Copy className="w-3 h-3" aria-hidden="true" />
                      )}
                      <span>{aiCopyState === 'copied_base' ? '已复制' : '复制 AI 提示词'}</span>
                    </button>
                    {(title.trim() || exactSearchTitle.trim() || olQuery.trim()) && (
                      <button
                        type="button"
                        onClick={() => void handleCopyAiPrompt(true)}
                        className="px-2.5 py-1 rounded-full text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition-opacity hover:opacity-85"
                        style={
                          aiCopyState === 'copied_with_title'
                            ? { backgroundColor: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald)' }
                            : { backgroundColor: 'var(--accent-ocean-soft)', color: 'var(--accent-ocean)' }
                        }
                      >
                        {aiCopyState === 'copied_with_title' ? (
                          <Check className="w-3 h-3" aria-hidden="true" />
                        ) : (
                          <Copy className="w-3 h-3" aria-hidden="true" />
                        )}
                        <span>{aiCopyState === 'copied_with_title' ? '已复制书名+提示词' : '提示词 + 当前书名'}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setAiPasteExpanded((v) => !v);
                        setAiPasteError(null);
                      }}
                      className="px-2.5 py-1 rounded-full text-[11px] font-medium cursor-pointer"
                      style={{ color: 'var(--accent-ocean)' }}
                    >
                      {aiPasteExpanded ? '收起回填框' : '粘贴 AI 回复'}
                    </button>
                    <span className="sr-only" role="status">
                      {aiStatusText}
                    </span>
                  </div>

                  {aiPasteExpanded && (
                    <div className="space-y-2">
                      <textarea
                        ref={aiPasteRef}
                        name="ai-paste-reply"
                        aria-label="粘贴外部 AI 查书回复"
                        aria-invalid={Boolean(aiPasteError)}
                        rows={5}
                        value={aiPasteText}
                        onChange={(e) => {
                          setAiPasteText(e.target.value);
                          if (aiPasteError) setAiPasteError(null);
                        }}
                        placeholder={'粘贴外部 AI 返回的 7 行结果：\n书名：The Martian\n作者：Andy Weir\n词数：95000\n主标签：太空宇宙\n副标签：故事小说, 自然科学\n蓝思值：HL680L\n系列：硬核成人科普与科幻'}
                        className="w-full rounded-xl p-2.5 text-xs font-mono-num leading-relaxed"
                        style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                      />
                      {aiPasteError && (
                        <div className="text-[11px]" role="alert" style={{ color: 'var(--accent-rose)' }}>
                          {aiPasteError}
                        </div>
                      )}
                      <div className="flex justify-end">
                        <button
                          type="button"
                          disabled={!aiPasteText.trim()}
                          onClick={handleApplyAiPaste}
                          className="px-3.5 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer disabled:opacity-40"
                          style={{ backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }}
                        >
                          识别并填入表单
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* 常驻字段：书名、系列、阶段、蓝思、预估词量（主题标签紧随其后） */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="block space-y-1 sm:col-span-2">
            <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              书名（英文原版书名）*
            </span>
            <input
              ref={titleInputRef}
              type="text"
              name="book-title"
              autoComplete="off"
              required
              aria-invalid={validationError?.field === 'title'}
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                if (validationError?.field === 'title') setValidationError(null);
              }}
              placeholder="例如：DKfindout! Volcanoes"
              className="w-full h-10 px-3 rounded-xl text-sm editorial-subtle"
              autoFocus={!coarsePointer}
            />
            {validationError?.field === 'title' && (
              <span role="alert" className="block text-[11px]" style={{ color: 'var(--accent-rose)' }}>
                {validationError.message}
              </span>
            )}
          </label>

          {matchedExistingBook && (
            <div
              className="sm:col-span-2 p-3 rounded-2xl border space-y-2 text-xs"
              style={{
                backgroundColor: 'var(--accent-amber-soft)',
                borderColor: 'var(--accent-amber)',
              }}
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--accent-amber)' }} />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                    检测到书库已有同名书：《{matchedExistingBook.title}》
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                    当前在「{matchedExistingBook.series}」· {formatBookLexile(matchedExistingBook)} · 约{' '}
                    {formatWordsCompact(matchedExistingBook.estimatedWords)}
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap gap-2 pl-6">
                <label className="inline-flex items-center gap-1.5 cursor-pointer font-medium">
                  <input
                    type="radio"
                    name="duplicateAction"
                    checked={duplicateAction === 'overwrite'}
                    onChange={() => setDuplicateAction('overwrite')}
                    className="w-3.5 h-3.5"
                  />
                  <span>覆盖已有书目（保留阅读进度与笔记）</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer font-medium">
                  <input
                    type="radio"
                    name="duplicateAction"
                    checked={duplicateAction === 'create'}
                    onChange={() => setDuplicateAction('create')}
                    className="w-3.5 h-3.5"
                  />
                  <span>仍作为新书另存</span>
                </label>
              </div>
            </div>
          )}

          <label className="block space-y-1">
            <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              所属系列（可从已有系列选择）
            </span>
            <input
              type="text"
              name="book-series"
              autoComplete="off"
              list={seriesListId}
              value={series}
              onChange={(e) => setSeries(e.target.value)}
              placeholder="例如：NG Kids Level 1"
              className="w-full h-10 px-3 rounded-xl text-sm editorial-subtle"
            />
            <datalist id={seriesListId}>
              {knownSeries.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              所属阶段
            </span>
            <select
              name="book-stage"
              value={stage}
              onChange={(e) => setStage(Number(e.target.value) as Stage)}
              className="w-full h-10 px-3 rounded-xl text-sm editorial-subtle"
            >
              <option value={0}>Stage 0 · Level 1 无痛热身</option>
              <option value={1}>Stage 1 · 筑基心流与章节书起飞</option>
              <option value={2}>Stage 2 · 进阶纯科普与科学家传记</option>
              <option value={3}>Stage 3 · 高阶图鉴与《DK 透视眼》圆梦</option>
            </select>
          </label>

          <div className="block space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                蓝思值（留空即未评级）
              </span>
              <button
                type="button"
                onClick={handleOpenLexileHub}
                className="text-[11px] font-medium inline-flex items-center gap-0.5 cursor-pointer hover:underline"
                style={{ color: 'var(--accent-ocean)' }}
                title="自动复制当前书名并打开 Lexile Hub，到了直接粘贴搜索"
              >
                <span>{lexileHubFeedback ? '已复制书名 · 已跳转' : '去 Lexile Hub 查官方值'}</span>
                <ExternalLink className="w-3 h-3" aria-hidden="true" />
              </button>
            </div>
            <div className="flex gap-1.5">
              <select
                name="book-lexile-prefix"
                value={lexilePrefix}
                onChange={(e) => {
                  setLexilePrefix(e.target.value as '' | LexilePrefix);
                  if (lexile.trim()) setLexileSource('manual');
                }}
                aria-label="蓝思前缀"
                className="w-20 h-10 px-2 rounded-xl text-xs tabular-nums editorial-subtle shrink-0"
              >
                <option value="">无前缀</option>
                <option value="NC">NC</option>
                <option value="IG">IG</option>
                <option value="HL">HL</option>
              </select>
              <input
                ref={lexileInputRef}
                type="number"
                name="book-lexile"
                autoComplete="off"
                aria-label="蓝思数值"
                aria-invalid={validationError?.field === 'lexile'}
                min={200}
                max={1600}
                step={10}
                value={lexile}
                onChange={(e) => {
                  setLexile(e.target.value);
                  setLexileSource(e.target.value.trim() ? 'manual' : undefined);
                  if (validationError?.field === 'lexile') setValidationError(null);
                }}
                placeholder="未评级"
                className="w-full h-10 px-3 rounded-xl text-sm tabular-nums editorial-subtle"
              />
            </div>
            {validationError?.field === 'lexile' && (
              <span role="alert" className="block text-[11px]" style={{ color: 'var(--accent-rose)' }}>
                {validationError.message}
              </span>
            )}
          </div>

          <label className="block space-y-1">
            <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              预估词数
            </span>
            <input
              ref={wordsInputRef}
              type="number"
              name="book-estimated-words"
              autoComplete="off"
              aria-invalid={validationError?.field === 'words'}
              min={100}
              max={500000}
              step={100}
              value={estimatedWords}
              onChange={(e) => {
                setEstimatedWords(e.target.value);
                if (validationError?.field === 'words') setValidationError(null);
              }}
              className="w-full h-10 px-3 rounded-xl text-sm tabular-nums editorial-subtle"
            />
            {validationError?.field === 'words' && (
              <span role="alert" className="block text-[11px]" style={{ color: 'var(--accent-rose)' }}>
                {validationError.message}
              </span>
            )}
          </label>
        </div>

        {/* 主题多选：1 主 + 最多 2 副 */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              题材与主题标签（1 个主标签 + 最多 2 个副标签）
            </span>
            <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-tertiary)' }}>
              已选 {topics.length}/{MAX_BOOK_TOPICS}
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {getAllTopics(customTopics).map((t) => {
              const idx = topics.indexOf(t.key);
              const active = idx >= 0;
              const locked = !active && topics.length >= MAX_BOOK_TOPICS;
              const badgeLabel = idx === 0 ? '主' : idx === 1 ? '副1' : idx === 2 ? '副2' : null;
              return (
                <button
                  key={t.key}
                  type="button"
                  disabled={locked}
                  onClick={() => toggleTopic(t.key)}
                  title={locked ? '最多选择 1 个主标签 + 2 个副标签，先取消已选标签即可更换' : undefined}
                  className="px-3 py-1.5 rounded-full text-xs font-medium border inline-flex items-center gap-1 cursor-pointer transition-[background-color,color,border-color,opacity] duration-150 disabled:opacity-40 disabled:cursor-not-allowed"
                  style={
                    active
                      ? {
                          backgroundColor: t.softBg,
                          color: t.color,
                          borderColor: t.color,
                        }
                      : {
                          backgroundColor: 'var(--bg-subtle)',
                          color: 'var(--text-secondary)',
                          borderColor: 'transparent',
                        }
                  }
                >
                  <span>{t.label}</span>
                  {badgeLabel && (
                    <span
                      className="px-1 py-0.5 rounded text-[9px] font-bold leading-none"
                      style={{ backgroundColor: t.color, color: '#ffffff' }}
                    >
                      {badgeLabel}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* 更多信息与阅读状态折叠区 */}
        <div className="rounded-2xl editorial-subtle">
          <button
            type="button"
            onClick={() => setMoreOpen((v) => !v)}
            aria-expanded={moreOpen}
            className="w-full px-3.5 py-3 flex items-center justify-between gap-2 text-left cursor-pointer"
          >
            <span className="min-w-0">
              <span className="text-xs font-semibold block">更多信息与阅读状态</span>
              <span className="block text-[11px] mt-0.5" style={{ color: 'var(--text-tertiary)' }}>
                作者、检索名、格式、亮点、状态与进度、笔记与更多操作（
                {status === 'want' ? '待读' : status === 'reading' ? `在读 ${progressPercent}%` : status === 'done' ? '已读完' : '已放下'}
                {' · '}读完 {completedCount} 遍）
              </span>
            </span>
            <ChevronDown
              className={`w-4 h-4 shrink-0 transition-transform ${moreOpen ? 'rotate-180' : ''}`}
              style={{ color: 'var(--text-tertiary)' }}
              aria-hidden="true"
            />
          </button>

          {moreOpen && (
            <div
              className="px-3.5 pb-3.5 pt-3 border-t space-y-3.5"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                    作者（英文原版作者，可选）
                  </span>
                  <input
                    type="text"
                    name="book-author"
                    autoComplete="off"
                    value={author}
                    onChange={(e) => setAuthor(e.target.value)}
                    placeholder="例如：Andy Weir"
                    className="w-full h-10 px-3 rounded-xl text-sm editorial-subtle"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                    精确搜索书名（可选，一键复制用）
                  </span>
                  <input
                    type="text"
                    name="book-exact-search-title"
                    autoComplete="off"
                    value={exactSearchTitle}
                    onChange={(e) => setExactSearchTitle(e.target.value)}
                    placeholder="留空默认使用书名"
                    className="w-full h-10 px-3 rounded-xl text-sm editorial-subtle"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                    推荐阅读格式
                  </span>
                  <select
                    name="book-recommended-format"
                    value={recommendedFormat}
                    onChange={(e) => setRecommendedFormat(e.target.value as RecommendedFormat)}
                    className="w-full h-10 px-3 rounded-xl text-sm editorial-subtle"
                  >
                    <option value="PDF">PDF（Mac 预览双页图鉴）</option>
                    <option value="EPUB">EPUB（Apple Books 章节书）</option>
                    <option value="EPUB / PDF">EPUB / PDF 皆可</option>
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                    来源与阅读软件备注
                  </span>
                  <input
                    type="text"
                    name="book-format-note"
                    autoComplete="off"
                    value={formatNote}
                    onChange={(e) => setFormatNote(e.target.value)}
                    placeholder="如 Mac 预览 PDF / Apple Books"
                    className="w-full h-10 px-3 rounded-xl text-sm editorial-subtle"
                  />
                </label>
              </div>

              <label className="block space-y-1">
                <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                  中文科普亮点简介（可选）
                </span>
                <input
                  type="text"
                  name="book-highlight"
                  autoComplete="off"
                  value={highlightZh}
                  onChange={(e) => setHighlightZh(e.target.value)}
                  placeholder="一句话说明这本书最有趣的科普看点"
                  className="w-full h-10 px-3 rounded-xl text-sm editorial-subtle"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                  阅读状态
                </span>
                <select
                  name="book-status"
                  value={status}
                  onChange={(e) => {
                    const next = e.target.value as BookStatus;
                    setStatus(next);
                    if (next === 'done') {
                      setProgressPercent(100);
                      setCompletedCount((c) => Math.max(1, c));
                    }
                    if (next === 'want') {
                      setProgressPercent(0);
                      setCompletedCount(0);
                    }
                  }}
                  className="w-full h-10 px-3 rounded-xl text-sm editorial-subtle"
                >
                  <option value="want">待读</option>
                  <option value="reading">在读</option>
                  <option value="done">已读完</option>
                  <option value="dropped">已无罪放下</option>
                </select>
              </label>

              {status === 'reading' && (
                <label className="block space-y-1">
                  <div className="flex justify-between text-xs">
                    <span style={{ color: 'var(--text-secondary)' }}>当前阅读进度</span>
                    <span className="font-mono-num font-semibold">{progressPercent}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={progressPercent}
                    onChange={(e) => setProgressPercent(Number(e.target.value))}
                    className="w-full lexi-range"
                  />
                </label>
              )}

              <div className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl editorial-subtle">
                <div>
                  <div className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                    累计已读完次数
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                    减至 0 次会自动重置为未读待读
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={completedCount <= 0}
                    onClick={() => {
                      const next = Math.max(0, completedCount - 1);
                      setCompletedCount(next);
                      if (next === 0 && status === 'done') {
                        setStatus('want');
                        setProgressPercent(0);
                      }
                    }}
                    aria-label="减少已读完次数"
                    className="w-8 h-8 rounded-full inline-flex items-center justify-center cursor-pointer disabled:opacity-35"
                    style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <span className="font-mono-num text-sm font-semibold min-w-[3rem] text-center">
                    {completedCount} 遍
                  </span>
                  <button
                    type="button"
                    disabled={completedCount >= 99}
                    onClick={() => {
                      const next = Math.min(99, completedCount + 1);
                      setCompletedCount(next);
                      if (status === 'want') {
                        setStatus('done');
                        setProgressPercent(100);
                      }
                    }}
                    aria-label="增加已读完次数"
                    className="w-8 h-8 rounded-full inline-flex items-center justify-center cursor-pointer disabled:opacity-35"
                    style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs sm:text-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={isAcquired}
                  onChange={(e) => setIsAcquired(e.target.checked)}
                  className="w-4 h-4 rounded"
                />
                <span>我已有电子文件（外部/纸质），不计入内置可读</span>
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                  我的趣味科普冷知识 / 读后感受
                </span>
                <textarea
                  name="book-personal-note"
                  rows={3}
                  value={personalNote}
                  onChange={(e) => setPersonalNote(e.target.value)}
                  placeholder="写一句让你眼前一亮的英文科普知识点，或读完后的畅快体验…"
                  className="w-full rounded-xl p-3 text-sm editorial-subtle"
                />
              </label>

              {/* 更多操作：删除移入折叠区，避免误触 */}
              {editingBook && (onTrashBook || (editingBook.isCustom && onDeleteCustom)) && (
                <div
                  className="pt-3 border-t space-y-2"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  <div className="text-[11px] font-semibold" style={{ color: 'var(--text-tertiary)' }}>
                    更多操作
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      if (onTrashBook) onTrashBook(editingBook.id);
                      else onDeleteCustom?.(editingBook.id);
                      onClose();
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-full text-xs font-medium cursor-pointer"
                    style={{ backgroundColor: 'var(--accent-rose-soft)', color: 'var(--accent-rose)' }}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>移入垃圾箱</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </form>
    </NativeDialog>
  );
}
