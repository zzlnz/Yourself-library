import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  BookX,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Headphones,
  Info,
  Layers,
  Pause,
  Pin,
  Play,
  Sparkles,
  Undo2,
} from 'lucide-react';
import { useLocalAudioActions, useLocalAudioMeta } from '@/features/audio/LocalAudioProvider';
import { FEELING_FACTOR_MAP, getTopicMeta, STAGE_META } from '@/data/rulesAndMilestones';
import { useFeedback } from '@/shared/feedback/FeedbackProvider';
import {
  resolveBookMediaAvailability,
  resolveBookPrimaryAction,
  resolveListeningTarget,
  type ListeningFocusTarget,
} from '@/lib/domain/bookActions';
import { copyTextToClipboard } from '@/lib/utils/clipboard';
import { getLocalDateKey } from '@/lib/utils/dateUtils';
import { getLocalAudioTracks, useLibraryManifest } from '@/lib/library/libraryManifest';
import { useLocalMediaIndex } from '@/lib/media/localPdfStore';
import { clearBookPageSnapshots, restoreBookPageSnapshots } from '@/lib/media/pdfReaderState';
import { computeDailyGoalStatus } from '@/lib/domain/recordSafety';
import {
  getActiveReadingBooks,
  getBookCompletedCount,
  getEffectiveBookWords,
  getFeelingAdvice,
  getLanguageAbilitySnapshot,
  getNextChainBook,
  getTodayMinutes,
  recommendNextBook,
} from '@/lib/domain/metrics';
import { openLexileHubWithBookTitle } from '@/lib/catalog/openLibrary';
import type { BookItem, LexiScopeState, NavTab, ReadingFeeling } from '@/types/lexiscope';
import { BookCover } from '@/shared/components/BookCover';
import { FeelingFeedbackBar, ListeningFeelingBar } from '@/shared/components/FeelingFeedbackBar';
import { LexileBadge } from '@/shared/components/LexileBadge';
import { NativeDialog } from '@/shared/components/NativeDialog';

interface TodayViewProps {
  state: LexiScopeState;
  onStartReading: (bookId: string) => void;
  onOpenReader: (bookId: string) => void;
  onPinBook: (bookId: string) => void;
  onUpdateProgress: (bookId: string, progress: number) => void;
  onLogReading: (book: BookItem, minutes: number) => string;
  onLogListening: (resourceId: string | undefined, title: string, minutes: number) => string;
  onDeleteLog: (logId: string, options?: { silent?: boolean }) => void;
  onMarkDone: (bookId: string, note?: string, options?: { silent?: boolean }) => (() => void) | undefined;
  onDropBook: (bookId: string) => void;
  onReturnToWant: (bookId: string) => void;
  onCancelReread: (bookId: string) => void;
  onSubmitFeeling: (book: BookItem, feeling: ReadingFeeling, logIds?: string[]) => void;
  onSubmitListeningFeeling: (
    resourceId: string | undefined,
    sourceName: string,
    feeling: ReadingFeeling,
    logIds?: string[]
  ) => void;
  onUpdateLexile: (nextLexile: number) => void;
  onNavigate: (tab: NavTab) => void;
  onOpenListeningTarget: (target: ListeningFocusTarget) => void;
}

interface FinishFlowState {
  book: BookItem;
  step: 'note' | 'chained';
  chainInfo?: ReturnType<typeof getNextChainBook>;
  archiveNoticeId?: string;
}

type PendingFeedbackState =
  | { type: 'reading'; targetId: string; logIds: string[] }
  | { type: 'listening'; targetId: string; logIds: string[] };

const QUICK_LOG_DEBOUNCE_MS = 350;

function isCoarsePointer(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(pointer: coarse)').matches
    : false;
}

/**
 * 极简一屏直觉闭环「今日专注」：
 * - 单行清爽页头（零全大写英文 kicker）
 * - 统一 editorial-card 主角阅读卡（单一高饱和 NatGeo 金主按钮 + 两层精简操作）
 * - 紧凑双轨轻目标卡片（sans-serif tabular-nums + GPU scaleX 进度条）
 * - 下方独立轻卡片直达配对听力，一键读 + 听双闭环
 */
export function TodayView({
  state,
  onStartReading,
  onOpenReader,
  onPinBook,
  onUpdateProgress,
  onLogReading,
  onLogListening,
  onDeleteLog,
  onMarkDone,
  onDropBook,
  onReturnToWant,
  onCancelReread,
  onSubmitFeeling,
  onSubmitListeningFeeling,
  onUpdateLexile,
  onNavigate,
  onOpenListeningTarget,
}: TodayViewProps) {
  const { notify, dismiss } = useFeedback();
  const [pendingFeedback, setPendingFeedback] = useState<PendingFeedbackState | null>(null);
  const [progressEditing, setProgressEditing] = useState(false);
  const [progressDraft, setProgressDraft] = useState('');
  const [finishFlow, setFinishFlow] = useState<FinishFlowState | null>(null);
  const [finishNote, setFinishNote] = useState('');
  const [quickDetailOpen, setQuickDetailOpen] = useState(false);
  const [quickCopiedKey, setQuickCopiedKey] = useState<'book' | 'book_pdf' | 'lexile' | null>(null);
  const lastQuickLogAtRef = useRef<number>(0);

  const todayKey = getLocalDateKey();
  const ability = useMemo(() => getLanguageAbilitySnapshot(state), [state]);
  const { manifest: libraryManifest } = useLibraryManifest();
  const { items: localMediaItems } = useLocalMediaIndex();
  const { toggle: toggleLocalAudio } = useLocalAudioActions();
  const { currentTrack: playingLocalTrack, isPlaying: isLocalAudioPlaying } = useLocalAudioMeta();

  const activeReadingBooks = useMemo(() => getActiveReadingBooks(state.books), [state.books]);
  const currentBook = activeReadingBooks[0] ?? null;
  const currentCompletedCount = currentBook ? getBookCompletedCount(currentBook) : 0;
  const isCurrentRereading = Boolean(currentBook && currentCompletedCount >= 1);

  const recommendedBook = useMemo(
    () => (currentBook ? null : recommendNextBook(state.books, ability.fvrTargetLexile)),
    [currentBook, state.books, ability.fvrTargetLexile]
  );
  const displayBook = currentBook ?? recommendedBook;

  const displayHasPdf = useMemo(
    () =>
      Boolean(
        displayBook && resolveBookMediaAvailability(displayBook, libraryManifest, localMediaItems).localPdf
      ),
    [displayBook, libraryManifest, localMediaItems]
  );
  const displayAction = useMemo(
    () => (displayBook ? resolveBookPrimaryAction(displayBook, displayHasPdf) : null),
    [displayBook, displayHasPdf]
  );

  /** 全站统一阅读意图：有可读 PDF（内置/云端/本机）直接打开阅读器，否则设为当前读 */
  const runBookPrimaryAction = (bookId: string) => {
    const target = state.books.find((b) => b.id === bookId);
    if (!target) return;
    const hasPdf = resolveBookMediaAvailability(target, libraryManifest, localMediaItems).localPdf;
    const action = resolveBookPrimaryAction(target, hasPdf);
    if (action.isStatic) return;
    if (action.opensReader) onOpenReader(target.id);
    else onStartReading(target.id);
  };

  const localAudioTracks = useMemo(() => getLocalAudioTracks(libraryManifest), [libraryManifest]);
  const listeningTarget = useMemo(
    () =>
      resolveListeningTarget(displayBook, state.audioResources, localAudioTracks, {
        estimatedLexile: ability.fvrTargetLexile,
        customTopics: state.customTopics,
      }),
    [displayBook, state.audioResources, localAudioTracks, ability.fvrTargetLexile, state.customTopics]
  );
  const pairedLocalTrack = listeningTarget?.tab === 'local' ? listeningTarget.track ?? null : null;
  const isPairedLocalPlaying = Boolean(
    pairedLocalTrack && playingLocalTrack?.id === pairedLocalTrack.id && isLocalAudioPlaying
  );

  const todayMinutes = useMemo(() => getTodayMinutes(state.logs, todayKey), [state.logs, todayKey]);
  const goalStatus = useMemo(
    () =>
      computeDailyGoalStatus(
        todayMinutes.reading,
        todayMinutes.listening,
        state.profile.dailyReadGoalMin,
        state.profile.dailyListenGoalMin
      ),
    [
      todayMinutes.reading,
      todayMinutes.listening,
      state.profile.dailyReadGoalMin,
      state.profile.dailyListenGoalMin,
    ]
  );
  const goalReached = goalStatus.allReached;
  const totalGoal = goalStatus.totalGoal;

  const advice = useMemo(() => getFeelingAdvice(state, currentBook), [state, currentBook]);
  const nextChainPreview = useMemo(
    () => (currentBook ? getNextChainBook(currentBook, state.books, ability.fvrTargetLexile) : null),
    [currentBook, state.books, ability.fvrTargetLexile]
  );

  const existingLogIds = (ids: string[]) => ids.filter((id) => state.logs.some((log) => log.id === id));
  const pendingReadLogIds =
    pendingFeedback?.type === 'reading' && pendingFeedback.targetId === currentBook?.id
      ? existingLogIds(pendingFeedback.logIds)
      : [];
  const pendingListenLogIds =
    pendingFeedback?.type === 'listening' && pendingFeedback.targetId === listeningTarget?.resourceId
      ? existingLogIds(pendingFeedback.logIds)
      : [];
  const readingFeedbackActive = Boolean(currentBook && pendingReadLogIds.length > 0);
  const listeningFeedbackActive = Boolean(listeningTarget && pendingListenLogIds.length > 0);
  const selectedReadFeeling = pendingReadLogIds.length
    ? state.logs.find((log) => log.id === pendingReadLogIds[0])?.feeling
    : undefined;
  const selectedListenFeeling = pendingListenLogIds.length
    ? state.logs.find((log) => log.id === pendingListenLogIds[0])?.feeling
    : undefined;

  // 切换主读/配对音频后旧会话立即失效，切回也不重新浮现
  useEffect(() => {
    setPendingFeedback((prev) => {
      if (!prev) return prev;
      if (prev.type === 'reading') return currentBook?.id === prev.targetId ? prev : null;
      return listeningTarget?.resourceId === prev.targetId ? prev : null;
    });
  }, [currentBook?.id, listeningTarget?.resourceId]);

  // 切换主书时退出进度编辑态
  useEffect(() => {
    setProgressEditing(false);
    setProgressDraft('');
  }, [currentBook?.id]);

  const guardQuickLog = (): boolean => {
    const now = Date.now();
    if (now - lastQuickLogAtRef.current < QUICK_LOG_DEBOUNCE_MS) return false;
    lastQuickLogAtRef.current = now;
    return true;
  };

  const notifyLogUndo = (text: string, logId: string, undoneText = '已撤销该笔记录') => {
    notify({
      message: text,
      action: {
        label: '撤销',
        onAction: () => {
          onDeleteLog(logId, { silent: true });
          notify({ message: undoneText, durationMs: 2200 });
        },
      },
    });
  };

  const handleQuickCopy = async (key: 'book' | 'book_pdf', text: string) => {
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setQuickCopiedKey(key);
      window.setTimeout(() => setQuickCopiedKey(null), 1800);
    } else if (typeof window !== 'undefined') {
      window.prompt('当前浏览器限制自动复制，请长按全选复制：', text);
    }
  };

  const handleQuickRead = (book: BookItem, minutes: number) => {
    if (!guardQuickLog()) return;
    const newLogId = onLogReading(book, minutes);
    setPendingFeedback({ type: 'reading', targetId: book.id, logIds: [newLogId] });
    notifyLogUndo(`已记录阅读 +${minutes}m`, newLogId);
  };

  const handleQuickListen = (minutes: number) => {
    if (!listeningTarget || !guardQuickLog()) return;
    const newLogId = onLogListening(listeningTarget.resourceId, listeningTarget.name, minutes);
    setPendingFeedback({ type: 'listening', targetId: listeningTarget.resourceId, logIds: [newLogId] });
    notifyLogUndo(`已记录听力 +${minutes}m（${listeningTarget.name}）`, newLogId);
  };

  const handleDropCurrentBook = (book: BookItem) => {
    setPendingFeedback(null);
    onDropBook(book.id);
  };

  const openProgressEditor = (book: BookItem) => {
    setProgressDraft(String(book.progressPercent));
    setProgressEditing(true);
  };

  const adjustProgressDraft = (delta: number) => {
    const base = Number(progressDraft);
    const safe = Number.isFinite(base) ? base : currentBook?.progressPercent ?? 0;
    const next = Math.max(0, Math.min(100, Math.round(safe + delta)));
    setProgressDraft(String(next));
  };

  const handleCancelProgressEdit = () => {
    setProgressEditing(false);
    setProgressDraft('');
  };

  const handleSaveProgress = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!currentBook) return;
    const raw = progressDraft.trim();
    const parsed = Number(raw);
    if (!raw || !Number.isFinite(parsed)) {
      handleCancelProgressEdit();
      return;
    }
    const next = Math.max(0, Math.min(100, Math.round(parsed)));
    const prev = currentBook.progressPercent;
    const bookId = currentBook.id;
    const title = currentBook.title;
    if (next === prev) {
      handleCancelProgressEdit();
      return;
    }

    const snapshotBackup = clearBookPageSnapshots(bookId);
    onUpdateProgress(bookId, next);
    setProgressEditing(false);
    setProgressDraft(String(next));

    notify({
      message:
        next >= 100
          ? `已更新《${title}》进度至 100%，可点击「标为读完」归档`
          : next === 0
            ? `已清零《${title}》进度，重新打开将从第 1 页开始`
            : `已更新《${title}》进度 ${prev}% → ${next}%`,
      action: {
        label: '撤销',
        onAction: () => {
          onUpdateProgress(bookId, prev);
          restoreBookPageSnapshots(bookId, snapshotBackup);
          notify({ message: `已恢复《${title}》进度为 ${prev}%`, durationMs: 2200 });
        },
      },
    });
  };

  const openFinishDialog = (book: BookItem) => {
    setFinishNote(book.personalNote ?? '');
    setFinishFlow({ book, step: 'note' });
  };

  const handleConfirmFinish = (e: React.FormEvent) => {
    e.preventDefault();
    if (!finishFlow) return;
    const freshBook = state.books.find((b) => b.id === finishFlow.book.id) ?? finishFlow.book;
    const chainInfo = getNextChainBook(finishFlow.book, state.books, ability.fvrTargetLexile);
    const prevCount = getBookCompletedCount(freshBook);
    const nextCount = freshBook.status === 'done' ? Math.max(1, prevCount) : prevCount + 1;
    const undo = onMarkDone(finishFlow.book.id, finishNote.trim() || undefined, { silent: true });
    const noticeId = notify({
      message:
        nextCount > 1
          ? `已归档《${freshBook.title}》第 ${nextCount} 遍读完`
          : `已归档读完《${freshBook.title}》`,
      action: undo ? { label: '撤销', onAction: undo } : undefined,
    });
    setFinishFlow({
      book: finishFlow.book,
      step: 'chained',
      chainInfo,
      archiveNoticeId: noticeId,
    });
  };

  // 归档后若通过统一撤销恢复为未读完，关闭仍停留在“下一本”步骤的归档弹窗。
  useEffect(() => {
    if (!finishFlow || finishFlow.step !== 'chained') return;
    const freshBook = state.books.find((b) => b.id === finishFlow.book.id);
    if (!freshBook || freshBook.status !== 'done') {
      setFinishFlow(null);
    }
  }, [finishFlow, state.books]);

  const todayLabel = useMemo(
    () =>
      new Intl.DateTimeFormat('zh-CN', {
        month: 'long',
        day: 'numeric',
        weekday: 'short',
      }).format(new Date()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [todayKey]
  );

  const readGoalRatio =
    state.profile.dailyReadGoalMin <= 0
      ? todayMinutes.reading > 0
        ? 1
        : 0
      : Math.min(1, todayMinutes.reading / state.profile.dailyReadGoalMin);
  const listenGoalRatio =
    state.profile.dailyListenGoalMin <= 0
      ? todayMinutes.listening > 0
        ? 1
        : 0
      : Math.min(1, todayMinutes.listening / state.profile.dailyListenGoalMin);

  const displayMetaSuffix = useMemo(() => {
    if (!displayBook) return '';
    const topicsText = displayBook.topics
      .slice(0, 2)
      .map((t) => getTopicMeta(t, state.customTopics).label)
      .join(' / ');
    return `约 ${displayBook.estimatedWords.toLocaleString('en-US')} 词${topicsText ? ` · ${topicsText}` : ''}`;
  }, [displayBook, state.customTopics]);

  const remainingGoalHint = useMemo(() => {
    if (goalReached) return '今天的听读复利已落袋，想继续沉浸或随时休息都很棒。';
    const remainingParts: string[] = [];
    if (goalStatus.remainingRead > 0) remainingParts.push(`阅读还差 ${goalStatus.remainingRead}m`);
    if (goalStatus.remainingListen > 0) remainingParts.push(`听力还差 ${goalStatus.remainingListen}m`);
    return remainingParts.length > 0
      ? `${remainingParts.join(' · ')}，翻开两页或听一集科普就够。`
      : `还差 ${Math.max(1, goalStatus.remainingTotal)} 分钟，翻开两页或听一集科普就够。`;
  }, [goalReached, goalStatus.remainingRead, goalStatus.remainingListen, goalStatus.remainingTotal]);

  const coarsePointer = isCoarsePointer();

  return (
    <div className="max-w-3xl mx-auto space-y-4 sm:space-y-5">
      {/* 统一单行紧凑页头 */}
      <header className="flex items-center justify-between gap-3 px-0.5">
        <div className="flex items-baseline gap-2.5 min-w-0">
          <h1 className="page-title shrink-0">今日专注</h1>
          <span
            className="text-xs sm:text-sm font-medium tabular-nums truncate"
            style={{ color: 'var(--text-tertiary)' }}
          >
            {todayLabel} · 目标 {todayMinutes.total}/{totalGoal}m
          </span>
        </div>

        <button
          type="button"
          onClick={() => onNavigate('library')}
          className="btn-ghost-action shrink-0"
        >
          <span>换书</span>
          <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      </header>

      {/* 核心主角：统一 editorial-card 专注阅读卡 */}
      <section className="editorial-card p-5 sm:p-6 space-y-4 sm:space-y-5">
        {/* 顶栏：多本并读切换或安静状态指示 */}
        <div className="flex items-center justify-between gap-3">
          {activeReadingBooks.length > 1 ? (
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar max-w-full">
              {activeReadingBooks.map((b, idx) => {
                const isPrimary = idx === 0;
                return (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => onPinBook(b.id)}
                    aria-pressed={isPrimary}
                    className="shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium transition-colors cursor-pointer"
                    style={
                      isPrimary
                        ? { backgroundColor: 'var(--accent-gold-soft)', color: 'var(--accent-gold)' }
                        : { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }
                    }
                  >
                    {isPrimary && <Pin className="w-3 h-3 shrink-0" aria-hidden="true" />}
                    <span className="max-w-[130px] truncate">{b.title}</span>
                    <span className="font-mono-num tabular-nums">{b.progressPercent}%</span>
                  </button>
                );
              })}
            </div>
          ) : (
            <span
              className="inline-flex items-center gap-1.5 text-xs font-semibold"
              style={{ color: currentBook ? 'var(--accent-gold)' : 'var(--accent-ocean)' }}
            >
              <span
                className="h-1.5 w-1.5 rounded-full shrink-0"
                style={{ backgroundColor: currentBook ? 'var(--accent-gold-bright)' : 'var(--accent-ocean)' }}
                aria-hidden="true"
              />
              <span>
                {currentBook
                  ? isCurrentRereading
                    ? `第 ${currentCompletedCount + 1} 遍重读`
                    : '正在读'
                  : '下一步推荐'}
              </span>
            </span>
          )}

          {displayBook && (
            <span
              className="text-xs font-medium truncate"
              style={{ color: 'var(--text-tertiary)' }}
            >
              {STAGE_META[displayBook.stage].badge} · {displayBook.series}
            </span>
          )}
        </div>

        {/* 主体书封 + 内容区 */}
        {displayBook ? (
          <div className="flex flex-col gap-5 sm:flex-row sm:items-start sm:gap-6">
            <div className="flex justify-center sm:justify-start shrink-0">
              <button
                type="button"
                onClick={() => {
                  if (!displayAction || displayAction.isStatic) {
                    setQuickDetailOpen(true);
                    return;
                  }
                  if (displayAction.opensReader) onOpenReader(displayBook.id);
                  else if (currentBook) setQuickDetailOpen(true);
                  else onStartReading(displayBook.id);
                }}
                className="group [perspective:800px] cursor-pointer rounded-xl transition-transform duration-200 active:scale-[0.98]"
                aria-label={
                  displayAction?.opensReader
                    ? `打开《${displayBook.title}》阅读器`
                    : currentBook
                      ? `查看《${displayBook.title}》详情`
                      : `开始阅读《${displayBook.title}》`
                }
              >
                <BookCover
                  book={displayBook}
                  customTopics={state.customTopics}
                  size="lg"
                  className="w-[132px] sm:w-[156px] group-hover:[transform:rotateY(-4deg)_translateY(-2px)]"
                />
              </button>
            </div>

            <div className="flex min-w-0 flex-1 flex-col">
              <h2 className="font-editorial text-[26px] sm:text-[30px] font-semibold tracking-tight leading-[1.12]">
                {displayBook.title}
              </h2>

              {/* 单行清爽元信息（无框胶囊堆砌、零折行孤点） */}
              <div
                className="mt-2 flex items-center gap-2 text-xs min-w-0"
                style={{ color: 'var(--text-secondary)' }}
              >
                <span className="shrink-0 font-semibold">
                  <LexileBadge book={displayBook} className="font-semibold" />
                </span>
                <span className="truncate font-mono-num tabular-nums" style={{ color: 'var(--text-tertiary)' }}>
                  · {displayMetaSuffix}
                </span>
              </div>

              {currentBook ? (
                <div className="mt-4 space-y-4">
                  {/* 进度区：GPU scaleX 进度条 + 内联编辑 */}
                  <div className="space-y-2">
                    <div className="flex items-baseline justify-between gap-2">
                      <span
                        className="text-xs font-mono-num tabular-nums"
                        style={{ color: 'var(--text-tertiary)' }}
                      >
                        已读 {getEffectiveBookWords(currentBook).toLocaleString('en-US')} /{' '}
                        {currentBook.estimatedWords.toLocaleString('en-US')} 词
                      </span>
                      <span className="text-lg font-bold tabular-nums leading-none">
                        {currentBook.progressPercent}%
                      </span>
                    </div>

                    {progressEditing ? (
                      <form
                        onSubmit={handleSaveProgress}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') {
                            e.preventDefault();
                            e.stopPropagation();
                            handleCancelProgressEdit();
                          }
                        }}
                        className="flex flex-wrap items-center gap-2 rounded-2xl px-3 py-2"
                        style={{ backgroundColor: 'var(--bg-subtle)' }}
                      >
                        <button
                          type="button"
                          onClick={() => adjustProgressDraft(-5)}
                          aria-label="进度减少 5%"
                          className="min-h-[32px] px-2.5 rounded-full text-xs font-mono-num tabular-nums font-semibold cursor-pointer transition-transform active:scale-95"
                          style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                        >
                          -5%
                        </button>
                        <input
                          type="number"
                          name="reading-progress"
                          min={0}
                          max={100}
                          step={1}
                          value={progressDraft}
                          onChange={(e) => setProgressDraft(e.target.value)}
                          aria-label="阅读进度百分比"
                          autoFocus={!coarsePointer}
                          className="w-16 h-8 rounded-lg px-2 text-center text-sm font-mono-num tabular-nums font-semibold"
                          style={{ color: 'var(--text-primary)', backgroundColor: 'var(--bg-surface)' }}
                        />
                        <span className="text-xs font-mono-num" style={{ color: 'var(--text-tertiary)' }}>
                          %
                        </span>
                        <button
                          type="button"
                          onClick={() => adjustProgressDraft(5)}
                          aria-label="进度增加 5%"
                          className="min-h-[32px] px-2.5 rounded-full text-xs font-mono-num tabular-nums font-semibold cursor-pointer transition-transform active:scale-95"
                          style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                        >
                          +5%
                        </button>
                        <span className="flex-1" />
                        <button
                          type="button"
                          onClick={handleCancelProgressEdit}
                          className="btn-ghost-action"
                        >
                          取消
                        </button>
                        <button
                          type="submit"
                          className="min-h-[32px] px-3.5 rounded-full text-xs font-semibold cursor-pointer transition-transform active:scale-95"
                          style={{ backgroundColor: 'var(--accent-gold-bright)', color: 'var(--text-on-gold)' }}
                        >
                          保存
                        </button>
                      </form>
                    ) : (
                      <div
                        className="h-1.5 w-full rounded-full overflow-hidden"
                        style={{ backgroundColor: 'var(--bg-subtle)' }}
                        aria-hidden="true"
                      >
                        <div
                          className="h-full w-full rounded-full origin-left transition-transform duration-300"
                          style={{
                            transform: `scaleX(${Math.max(0, Math.min(1, currentBook.progressPercent / 100))})`,
                            backgroundColor: 'var(--accent-gold-bright)',
                          }}
                        />
                      </div>
                    )}
                  </div>

                  {/* Tier 1：单一 NatGeo 金主按钮 + 克制 Tinted 快捷记时与完结 */}
                  <div className="flex flex-wrap items-center gap-2">
                    {displayHasPdf ? (
                      <button
                        type="button"
                        onClick={() => onOpenReader(currentBook.id)}
                        className="min-h-[42px] px-5 rounded-full text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-transform active:scale-95"
                        style={{ backgroundColor: 'var(--accent-gold-bright)', color: 'var(--text-on-gold)' }}
                      >
                        <BookOpen className="w-4 h-4" aria-hidden="true" />
                        <span>继续阅读</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleQuickRead(currentBook, 20)}
                        className="min-h-[42px] px-5 rounded-full text-sm font-semibold tabular-nums cursor-pointer transition-transform active:scale-95"
                        style={{ backgroundColor: 'var(--accent-gold-bright)', color: 'var(--text-on-gold)' }}
                      >
                        +20m 阅读
                      </button>
                    )}

                    {(displayHasPdf ? [10, 20, 30] : [10, 30]).map((mins) => (
                      <button
                        key={mins}
                        type="button"
                        onClick={() => handleQuickRead(currentBook, mins)}
                        className="min-h-[40px] px-3.5 rounded-full text-xs sm:text-sm font-semibold tabular-nums cursor-pointer transition-transform active:scale-95"
                        style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-primary)' }}
                      >
                        +{mins}m
                      </button>
                    ))}

                    <button
                      type="button"
                      onClick={() => openFinishDialog(currentBook)}
                      className="min-h-[40px] px-3.5 rounded-full text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-transform active:scale-95"
                      style={{
                        backgroundColor: 'var(--accent-emerald-soft)',
                        color: 'var(--accent-emerald)',
                      }}
                    >
                      <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                      <span>标为读完</span>
                    </button>
                  </div>

                  {/* Tier 2：安静文字操作行 */}
                  <div
                    className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-2.5 border-t"
                    style={{ borderColor: 'var(--border-hairline)' }}
                  >
                    {!progressEditing && (
                      <button
                        type="button"
                        onClick={() => openProgressEditor(currentBook)}
                        className="btn-ghost-action"
                      >
                        <span>调整进度</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setQuickDetailOpen(true)}
                      className="btn-ghost-action"
                    >
                      <span>查看详情</span>
                    </button>

                    {isCurrentRereading ? (
                      <button
                        type="button"
                        onClick={() => {
                          setPendingFeedback(null);
                          onCancelReread(currentBook.id);
                        }}
                        className="btn-ghost-action"
                      >
                        <Undo2 className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>退出重读</span>
                      </button>
                    ) : currentBook.progressPercent === 0 ? (
                      <button
                        type="button"
                        onClick={() => {
                          setPendingFeedback(null);
                          onReturnToWant(currentBook.id);
                        }}
                        className="btn-ghost-action"
                      >
                        <Undo2 className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>放回待读</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleDropCurrentBook(currentBook)}
                        className="btn-ghost-action"
                      >
                        <BookX className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>暂时放下</span>
                      </button>
                    )}
                  </div>

                  {nextChainPreview && (
                    <div
                      className="flex items-center gap-2 text-xs"
                      style={{ color: 'var(--text-tertiary)' }}
                    >
                      <Layers className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent-gold)' }} aria-hidden="true" />
                      <span className="truncate">
                        同系列下一本：
                        <strong className="font-editorial font-semibold" style={{ color: 'var(--text-primary)' }}>
                          {nextChainPreview.book.title}
                        </strong>
                      </span>
                    </div>
                  )}
                </div>
              ) : (
                <div className="mt-4 space-y-4">
                  <p
                    className="text-[13px] sm:text-sm leading-relaxed line-clamp-2 sm:line-clamp-none"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    {displayBook.highlightZh ? `${displayBook.highlightZh} — ` : ''}
                    贴近你当前{' '}
                    <strong className="font-semibold tabular-nums" style={{ color: 'var(--text-primary)' }}>
                      {ability.fvrTargetLexile}L
                    </strong>{' '}
                    的 i+1 书目，翻开读两页顺畅就开刷。
                  </p>

                  {/* 推荐态：单一 NatGeo 金主按钮 + 安静次按钮 */}
                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        if (displayHasPdf) onOpenReader(displayBook.id);
                        else onStartReading(displayBook.id);
                      }}
                      className="min-h-[42px] px-5 rounded-full text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-transform active:scale-95"
                      style={{ backgroundColor: 'var(--accent-gold-bright)', color: 'var(--text-on-gold)' }}
                    >
                      <BookOpen className="w-4 h-4" aria-hidden="true" />
                      <span>{displayHasPdf ? '打开阅读' : '开始读'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setQuickDetailOpen(true)}
                      className="min-h-[42px] px-4 rounded-full text-sm font-medium cursor-pointer transition-colors"
                      style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-primary)' }}
                    >
                      查看详情
                    </button>
                  </div>

                  <div
                    className="flex items-center gap-2 border-t pt-3 text-xs"
                    style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-tertiary)' }}
                  >
                    <Info className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent-gold)' }} aria-hidden="true" />
                    <span>两页最多查 1 词，科普专词直接跳过，先把心流读起来。</span>
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="py-8 text-center space-y-3">
            <Sparkles className="w-8 h-8 mx-auto" style={{ color: 'var(--accent-gold)' }} aria-hidden="true" />
            <p className="text-lg font-semibold">书库里的所有书都已读完！</p>
            <button
              type="button"
              onClick={() => onNavigate('library')}
              className="px-5 py-2.5 rounded-full text-sm font-semibold cursor-pointer transition-transform active:scale-95"
              style={{ backgroundColor: 'var(--accent-gold-bright)', color: 'var(--text-on-gold)' }}
            >
              去书库添加新书
            </button>
          </div>
        )}
      </section>

      {/* 阅读体感反馈条：仅绑定本次快捷记录的日志，切换主书或删除日志后立即消失 */}
      {currentBook && readingFeedbackActive && (
        <section className="editorial-card p-4 sm:p-5">
          <FeelingFeedbackBar
            book={currentBook}
            visible={readingFeedbackActive}
            selectedFeeling={selectedReadFeeling}
            advice={advice}
            onSubmitFeeling={(b, feeling) => {
              const targetLogIds = existingLogIds(pendingReadLogIds);
              if (targetLogIds.length === 0) return;
              onSubmitFeeling(b, feeling, targetLogIds);
              notify(`已记录体感 · 本次有效时长按 ×${FEELING_FACTOR_MAP[feeling]} 计权`);
            }}
            onApplySuggestedLexile={(next) => {
              onUpdateLexile(next);
              notify(`已微调 FVR 心流选书甜区至 ${next}L（不影响实考能力值）`);
            }}
            onSwitchToBook={(bookId) => {
              setPendingFeedback(null);
              runBookPrimaryAction(bookId);
            }}
            onDropBook={handleDropCurrentBook}
          />
        </section>
      )}

      {/* 今日轻目标双轨 KPI 卡片（sans-serif tabular-nums + GPU scaleX 进度条） */}
      <section className="editorial-card p-4 sm:p-5 space-y-3.5" aria-label="今日轻目标进度">
        <div className="flex items-baseline justify-between gap-2">
          <h2
            className="text-sm sm:text-[15px] font-semibold tracking-tight inline-flex items-center gap-1.5"
            style={{ color: goalReached ? 'var(--accent-emerald)' : 'var(--text-primary)' }}
          >
            {goalReached && <Check className="w-4 h-4 shrink-0" strokeWidth={2.5} aria-hidden="true" />}
            <span>
              {goalReached
                ? '今日目标已达成'
                : goalStatus.totalReached
                  ? `总量达标 · ${
                      goalStatus.remainingRead > 0
                        ? `阅读还差 ${goalStatus.remainingRead}m`
                        : `听力还差 ${goalStatus.remainingListen}m`
                    }`
                  : '今日轻目标'}
            </span>
          </h2>
          <span
            className="text-xs font-semibold tabular-nums shrink-0"
            style={{ color: 'var(--text-tertiary)' }}
          >
            合计 {todayMinutes.total} / {totalGoal}m
          </span>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-2">
            <div className="flex items-baseline justify-between gap-1">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: 'var(--accent-gold-bright)' }} aria-hidden="true" />
                <span>阅读</span>
              </span>
              <div className="flex items-baseline gap-0.5 tabular-nums">
                <span className="text-xl sm:text-2xl font-bold tracking-tight leading-none">
                  {todayMinutes.reading}
                </span>
                <span className="text-[11px] font-medium" style={{ color: 'var(--text-tertiary)' }}>
                  /{state.profile.dailyReadGoalMin}m
                </span>
              </div>
            </div>
            <div className="h-1.5 w-full rounded-full overflow-hidden" style={{ backgroundColor: 'var(--bg-subtle)' }} aria-hidden="true">
              <div
                className="h-full w-full rounded-full origin-left transition-transform duration-300"
                style={{
                  transform: `scaleX(${readGoalRatio})`,
                  backgroundColor: 'var(--accent-gold-bright)',
                }}
              />
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-baseline justify-between gap-1">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: 'var(--accent-ocean)' }} aria-hidden="true" />
                <span>听力</span>
              </span>
              <div className="flex items-baseline gap-0.5 tabular-nums">
                <span className="text-xl sm:text-2xl font-bold tracking-tight leading-none">
                  {todayMinutes.listening}
                </span>
                <span className="text-[11px] font-medium" style={{ color: 'var(--text-tertiary)' }}>
                  /{state.profile.dailyListenGoalMin}m
                </span>
              </div>
            </div>
            <div className="h-1.5 w-full rounded-full overflow-hidden" style={{ backgroundColor: 'var(--bg-subtle)' }} aria-hidden="true">
              <div
                className="h-full w-full rounded-full origin-left transition-transform duration-300"
                style={{
                  transform: `scaleX(${listenGoalRatio})`,
                  backgroundColor: 'var(--accent-ocean)',
                }}
              />
            </div>
          </div>
        </div>

        <p className="text-xs leading-relaxed" style={{ color: 'var(--text-tertiary)' }}>
          {remainingGoalHint}
        </p>
      </section>

      {/* 今日配对听力：单一 Deep Ocean 主按钮 + 紧凑记时胶囊 */}
      {listeningTarget && (
        <section className="editorial-card p-4 sm:p-5 space-y-3.5">
          <div className="flex items-start gap-3.5">
            <span
              className="w-11 h-11 rounded-2xl shrink-0 inline-flex items-center justify-center"
              style={{
                backgroundColor: 'var(--accent-ocean-soft)',
                color: 'var(--accent-ocean)',
              }}
              aria-hidden="true"
            >
              <Headphones className="w-5 h-5" />
            </span>

            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span
                  className="text-xs font-semibold truncate"
                  style={{ color: listeningTarget.isExactSeriesMatch ? 'var(--accent-emerald)' : 'var(--accent-ocean)' }}
                >
                  {listeningTarget.reason}
                </span>
                <button
                  type="button"
                  onClick={() => onNavigate('audio')}
                  className="btn-ghost-action shrink-0 !py-0.5 !text-xs"
                >
                  <span>全部有声</span>
                  <ArrowRight className="w-3 h-3" aria-hidden="true" />
                </button>
              </div>
              <h3 className="font-editorial text-lg font-semibold leading-snug mt-0.5 truncate">
                {listeningTarget.name}
              </h3>
              <p className="text-xs line-clamp-1 mt-0.5" style={{ color: 'var(--text-tertiary)' }}>
                {listeningTarget.description}
              </p>
            </div>
          </div>

          <div
            className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <div className="flex flex-wrap items-center gap-2">
              {pairedLocalTrack ? (
                <button
                  type="button"
                  onClick={() => toggleLocalAudio(pairedLocalTrack)}
                  className="min-h-[38px] px-4 rounded-full text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-transform active:scale-95"
                  style={{ backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }}
                >
                  {isPairedLocalPlaying ? (
                    <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : (
                    <Play className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span>{isPairedLocalPlaying ? '暂停配套音频' : '播放配套音频'}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() =>
                    onOpenListeningTarget({
                      tab: listeningTarget.tab,
                      id: listeningTarget.id,
                    })
                  }
                  className="min-h-[38px] px-4 rounded-full text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-transform active:scale-95"
                  style={{ backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }}
                >
                  <Headphones className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>去听有声</span>
                </button>
              )}

              {[10, 15, 20].map((mins) => (
                <button
                  key={mins}
                  type="button"
                  onClick={() => handleQuickListen(mins)}
                  className="min-h-[38px] px-3 rounded-full text-xs sm:text-sm font-semibold tabular-nums cursor-pointer transition-transform active:scale-95"
                  style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-primary)' }}
                >
                  +{mins}m
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1">
              {pairedLocalTrack && (
                <button
                  type="button"
                  onClick={() =>
                    onOpenListeningTarget({
                      tab: listeningTarget.tab,
                      id: listeningTarget.id,
                    })
                  }
                  className="btn-ghost-action"
                >
                  <span>打开播放器</span>
                </button>
              )}
              {listeningTarget.tab === 'external' && listeningTarget.url && (
                <a
                  href={listeningTarget.url}
                  target="_blank"
                  rel="noreferrer"
                  className="btn-ghost-action"
                  style={{ color: 'var(--accent-ocean)' }}
                >
                  <span>直达收听</span>
                  <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                </a>
              )}
            </div>
          </div>

          {listeningFeedbackActive && (
            <ListeningFeelingBar
              sourceName={listeningTarget.name}
              visible={listeningFeedbackActive}
              selectedFeeling={selectedListenFeeling}
              onSelectFeeling={(feeling) => {
                const targetLogIds = existingLogIds(pendingListenLogIds);
                if (targetLogIds.length === 0) return;
                onSubmitListeningFeeling(
                  listeningTarget.resourceId,
                  listeningTarget.name,
                  feeling,
                  targetLogIds
                );
                notify(`已记录听力体感 · 本次有效时长按 ×${FEELING_FACTOR_MAP[feeling]} 计权`);
              }}
              onBrowseEasierAudio={() => onNavigate('audio')}
            />
          )}
        </section>
      )}

      {/* 首页书目速览弹窗 */}
      <NativeDialog
        open={Boolean(quickDetailOpen && displayBook)}
        onClose={() => setQuickDetailOpen(false)}
        title={displayBook?.title ?? '书目详情'}
        subtitle={displayBook ? `${displayBook.series} · ${STAGE_META[displayBook.stage].badge}` : undefined}
      >
        {displayBook && (
          <div className="space-y-4">
            <div className="flex items-start gap-4">
              <BookCover book={displayBook} customTopics={state.customTopics} size="md" className="w-[92px] sm:w-[100px]" />
              <div className="min-w-0 flex-1 space-y-2">
                <h3 className="font-editorial text-xl font-semibold leading-snug">{displayBook.title}</h3>
                <div className="flex flex-wrap gap-1.5">
                  {displayBook.topics.map((t) => {
                    const meta = getTopicMeta(t, state.customTopics);
                    return (
                      <span
                        key={t}
                        className="px-2 py-0.5 rounded-full text-[11px] font-medium"
                        style={{ backgroundColor: meta.softBg, color: meta.color }}
                      >
                        {meta.label}
                      </span>
                    );
                  })}
                </div>
                {displayBook.highlightZh && (
                  <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                    {displayBook.highlightZh}
                  </p>
                )}
              </div>
            </div>

            <div
              className="grid grid-cols-3 divide-x rounded-2xl py-2.5 text-center"
              style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
            >
              <div>
                <div className="text-sm font-semibold tabular-nums">
                  <LexileBadge book={displayBook} />
                </div>
                <div className="mt-1 text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                  蓝思值
                </div>
              </div>
              <div style={{ borderColor: 'var(--border-hairline)' }}>
                <div className="text-sm font-semibold tabular-nums">
                  {displayBook.estimatedWords.toLocaleString('en-US')}
                </div>
                <div className="mt-1 text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                  预估词数
                </div>
              </div>
              <div style={{ borderColor: 'var(--border-hairline)' }}>
                <div className="text-sm font-semibold">
                  {displayBook.recommendedFormat ?? 'PDF'}
                </div>
                <div className="mt-1 text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                  推荐格式
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleQuickCopy('book', displayBook.exactSearchTitle ?? displayBook.title)}
                className="px-3 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-primary)' }}
              >
                {quickCopiedKey === 'book' ? (
                  <>
                    <Check className="w-3.5 h-3.5" style={{ color: 'var(--accent-emerald)' }} aria-hidden="true" />
                    <span>已复制书名</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>复制精确书名</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  const base = (displayBook.exactSearchTitle ?? displayBook.title).trim();
                  void handleQuickCopy('book_pdf', /\bpdf$/i.test(base) ? base : `${base} PDF`);
                }}
                className="px-3 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-primary)' }}
              >
                {quickCopiedKey === 'book_pdf' ? (
                  <>
                    <Check className="w-3.5 h-3.5" style={{ color: 'var(--accent-emerald)' }} aria-hidden="true" />
                    <span>已复制 PDF 词</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>复制精确书名 PDF</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  openLexileHubWithBookTitle(displayBook.exactSearchTitle ?? displayBook.title);
                  setQuickCopiedKey('lexile');
                  window.setTimeout(() => setQuickCopiedKey(null), 2200);
                }}
                className="px-3 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                style={{ backgroundColor: 'var(--accent-ocean-soft)', color: 'var(--accent-ocean)' }}
              >
                {quickCopiedKey === 'lexile' ? (
                  <>
                    <Check className="w-3.5 h-3.5" style={{ color: 'var(--accent-emerald)' }} aria-hidden="true" />
                    <span>已复制书名并跳转</span>
                  </>
                ) : (
                  <>
                    <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>查官方蓝思</span>
                  </>
                )}
              </button>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t" style={{ borderColor: 'var(--border-hairline)' }}>
              <button
                type="button"
                onClick={() => {
                  setQuickDetailOpen(false);
                  onNavigate('library');
                }}
                className="btn-ghost-action"
              >
                去书库查看全部
              </button>
              {!currentBook && displayAction && !displayAction.isStatic && (
                <button
                  type="button"
                  onClick={() => {
                    if (displayAction.opensReader) onOpenReader(displayBook.id);
                    else onStartReading(displayBook.id);
                    setQuickDetailOpen(false);
                  }}
                  className="px-5 py-2 rounded-full text-xs font-semibold cursor-pointer"
                  style={{ backgroundColor: 'var(--accent-gold-bright)', color: 'var(--text-on-gold)' }}
                >
                  {displayAction.label}
                </button>
              )}
            </div>
          </div>
        )}
      </NativeDialog>

      {/* 读完归档 & 窄读连刷飞轮弹窗 */}
      <NativeDialog
        open={Boolean(finishFlow)}
        onClose={() => setFinishFlow(null)}
        title={
          finishFlow?.step === 'chained'
            ? `归档成功 · 词量 +${finishFlow.book.estimatedWords.toLocaleString('en-US')} 词`
            : finishFlow
              ? `归档读完：《${finishFlow.book.title}》`
              : '标为读完'
        }
        subtitle={
          finishFlow?.step === 'chained'
            ? '趁着语感滚烫，无缝衔接下一本吃满窄读复现红利'
            : '将计入 Karen 66 本书单里程碑与 100% 词数复利'
        }
      >
        {finishFlow?.step === 'note' ? (
          <form onSubmit={handleConfirmFinish} className="space-y-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                顺手记一句有趣的科普冷知识或感受（可留空直接归档）
              </span>
              <textarea
                name="finish-note"
                rows={3}
                value={finishNote}
                onChange={(e) => setFinishNote(e.target.value)}
                placeholder="例如：原来鲨鱼靠感应微弱电流就能找到藏在沙子底下的猎物！"
                className="w-full rounded-2xl p-3 text-sm editorial-subtle"
                autoFocus={!coarsePointer}
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setFinishFlow(null)}
                className="btn-ghost-action"
              >
                取消
              </button>
              <button
                type="submit"
                className="px-5 py-2 rounded-full text-sm font-semibold cursor-pointer"
                style={{ backgroundColor: 'var(--accent-emerald)', color: 'var(--text-on-accent)' }}
              >
                确认读完归档
              </button>
            </div>
          </form>
        ) : (
          <div className="space-y-4">
            {finishFlow?.chainInfo ? (
              <div className="p-4 rounded-2xl space-y-2.5" style={{ backgroundColor: 'var(--bg-subtle)' }}>
                <div className="text-xs font-semibold" style={{ color: 'var(--accent-ocean)' }}>
                  {finishFlow.chainInfo.sameSeries
                    ? '继续连刷同系列（高频词复现最高）'
                    : '本系列已通关！为你衔接最契合的下一本 i+1'}
                </div>
                <div className="flex items-start gap-3.5">
                  <BookCover book={finishFlow.chainInfo.book} size="sm" className="w-[56px]" />
                  <div className="min-w-0 flex-1">
                    <div className="font-editorial font-semibold text-base leading-snug">
                      {finishFlow.chainInfo.book.title}
                    </div>
                    <div
                      className="text-xs font-mono-num tabular-nums mt-0.5 flex items-center gap-2 min-w-0"
                      style={{ color: 'var(--text-tertiary)' }}
                    >
                      <span className="shrink-0">
                        <LexileBadge book={finishFlow.chainInfo.book} className="font-medium" />
                      </span>
                      <span className="truncate">
                        {`${finishFlow.chainInfo.book.series} · 约 ${finishFlow.chainInfo.book.estimatedWords.toLocaleString('en-US')} 词`}
                      </span>
                    </div>
                    {finishFlow.chainInfo.book.highlightZh && (
                      <p className="text-xs mt-1" style={{ color: 'var(--text-secondary)' }}>
                        {finishFlow.chainInfo.book.highlightZh}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <p className="text-sm text-center py-2" style={{ color: 'var(--text-secondary)' }}>
                所有内置书目已读完，了不起的成就！
              </p>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setFinishFlow(null)}
                className="btn-ghost-action"
              >
                先休息一下
              </button>
              {finishFlow?.chainInfo && (
                <button
                  type="button"
                  onClick={() => {
                    const nextBook = finishFlow.chainInfo!.book;
                    if (finishFlow.archiveNoticeId) dismiss(finishFlow.archiveNoticeId);
                    runBookPrimaryAction(nextBook.id);
                    setFinishFlow(null);
                  }}
                  className="px-5 py-2 rounded-full text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  style={{ backgroundColor: 'var(--accent-gold-bright)', color: 'var(--text-on-gold)' }}
                >
                  <span>接着读这本</span>
                  <ArrowRight className="w-4 h-4" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        )}
      </NativeDialog>
    </div>
  );
}
