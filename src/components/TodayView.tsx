import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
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
import { useLocalAudioActions, useLocalAudioMeta } from '../audio/LocalAudioProvider';
import { FEELING_FACTOR_MAP, getTopicMeta, STAGE_META } from '../data/rulesAndMilestones';
import { useFeedback } from '../feedback/FeedbackProvider';
import {
  resolveBookMediaAvailability,
  resolveBookPrimaryAction,
  resolveListeningTarget,
  type ListeningFocusTarget,
} from '../lib/bookActions';
import { copyTextToClipboard } from '../lib/clipboard';
import { getLocalDateKey } from '../lib/dateUtils';
import { getLocalAudioTracks, useLibraryManifest } from '../lib/libraryManifest';
import { useLocalMediaIndex } from '../lib/localPdfStore';
import { clearBookPageSnapshots, restoreBookPageSnapshots } from '../lib/pdfReaderState';
import { computeDailyGoalStatus } from '../lib/recordSafety';
import {
  getActiveReadingBooks,
  getBookCompletedCount,
  getEffectiveBookWords,
  getFeelingAdvice,
  getLanguageAbilitySnapshot,
  getNextChainBook,
  getTodayMinutes,
  recommendNextBook,
} from '../lib/metrics';
import { openLexileHubWithBookTitle } from '../lib/openLibrary';
import type { BookItem, LexiScopeState, NavTab, ReadingFeeling } from '../types/lexiscope';
import { BookCover } from './BookCover';
import { FeelingFeedbackBar, ListeningFeelingBar } from './FeelingFeedbackBar';
import { LexileBadge } from './LexileBadge';
import { NativeDialog } from './NativeDialog';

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

/** 全宽 Apple Fitness 质感双同心进度环（外环阅读金 + 内环听力海蓝） */
function DailyDualRings({
  readMinutes,
  listenMinutes,
  readGoal,
  listenGoal,
}: {
  readMinutes: number;
  listenMinutes: number;
  readGoal: number;
  listenGoal: number;
}) {
  const size = 92;
  const cx = size / 2;
  const cy = size / 2;
  const outerR = 38;
  const innerR = 26;
  const stroke = 8.5;

  const outerC = 2 * Math.PI * outerR;
  const innerC = 2 * Math.PI * innerR;
  const readPct = readGoal <= 0 ? (readMinutes > 0 ? 1 : 0) : Math.min(1, readMinutes / readGoal);
  const listenPct =
    listenGoal <= 0 ? (listenMinutes > 0 ? 1 : 0) : Math.min(1, listenMinutes / listenGoal);

  const readLen = readPct > 0 ? Math.max(stroke * 0.65, readPct * outerC) : 0;
  const listenLen = listenPct > 0 ? Math.max(stroke * 0.65, listenPct * innerC) : 0;
  const total = readMinutes + listenMinutes;
  const readReached = readGoal <= 0 || readMinutes >= readGoal;
  const listenReached = listenGoal <= 0 || listenMinutes >= listenGoal;
  const reached = readReached && listenReached;

  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} aria-hidden="true">
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
        <defs>
          <linearGradient id="lexi-ring-read" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#fde047" />
            <stop offset="100%" stopColor="#eab308" />
          </linearGradient>
          <linearGradient id="lexi-ring-listen" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#38bdf8" />
            <stop offset="100%" stopColor="#0284c7" />
          </linearGradient>
        </defs>

        {/* 外环底轨 & 进度（阅读） */}
        <circle
          cx={cx}
          cy={cy}
          r={outerR}
          fill="none"
          stroke="var(--bg-subtle)"
          strokeWidth={stroke}
        />
        {readLen > 0 ? (
          <circle
            cx={cx}
            cy={cy}
            r={outerR}
            fill="none"
            stroke="url(#lexi-ring-read)"
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={`${readLen} ${outerC}`}
            style={{ transition: 'stroke-dasharray 0.55s cubic-bezier(0.22, 1, 0.36, 1)' }}
          />
        ) : (
          <circle cx={cx + outerR} cy={cy} r={stroke / 2} fill="#eab308" opacity="0.32" />
        )}

        {/* 内环底轨 & 进度（听力） */}
        <circle
          cx={cx}
          cy={cy}
          r={innerR}
          fill="none"
          stroke="var(--bg-subtle)"
          strokeWidth={stroke}
        />
        {listenLen > 0 ? (
          <circle
            cx={cx}
            cy={cy}
            r={innerR}
            fill="none"
            stroke="url(#lexi-ring-listen)"
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={`${listenLen} ${innerC}`}
            style={{ transition: 'stroke-dasharray 0.55s cubic-bezier(0.22, 1, 0.36, 1)' }}
          />
        ) : (
          <circle cx={cx + innerR} cy={cy} r={stroke / 2} fill="#0284c7" opacity="0.3" />
        )}
      </svg>

      {/* 中心数值或达标勾标 */}
      <div className="absolute inset-0 flex flex-col items-center justify-center leading-none">
        {reached ? (
          <>
            <Check className="w-4 h-4" strokeWidth={2.8} style={{ color: 'var(--accent-emerald)' }} />
            <span className="font-mono-num text-[10px] font-bold mt-0.5" style={{ color: 'var(--text-secondary)' }}>
              {total}m
            </span>
          </>
        ) : (
          <div className="flex items-baseline">
            <span className="font-editorial text-[20px] font-semibold tabular-nums" style={{ color: 'var(--text-primary)' }}>
              {total}
            </span>
            <span className="text-[10px] font-mono-num ml-0.5" style={{ color: 'var(--text-tertiary)' }}>
              m
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * 极简一屏直觉闭环「今日专注」：
 * - 页头融合双色进度环胶囊，首屏直接聚焦书本
 * - 深海蓝主角卡专心做好阅读（三阶视觉权重分层，全部高频与纠错按钮一步直达）
 * - 下方独立轻卡片直达配对听力（无需切换 Tab 即可一键读 + 听双闭环）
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

  const todayKey = getLocalDateKey();
  const ability = getLanguageAbilitySnapshot(state);
  const { manifest: libraryManifest } = useLibraryManifest();
  const { items: localMediaItems } = useLocalMediaIndex();
  const { toggle: toggleLocalAudio } = useLocalAudioActions();
  const { currentTrack: playingLocalTrack, isPlaying: isLocalAudioPlaying } = useLocalAudioMeta();
  const activeReadingBooks = getActiveReadingBooks(state.books);
  const currentBook = activeReadingBooks[0] ?? null;
  const currentCompletedCount = currentBook ? getBookCompletedCount(currentBook) : 0;
  const isCurrentRereading = Boolean(currentBook && currentCompletedCount >= 1);
  const recommendedBook = currentBook ? null : recommendNextBook(state.books, ability.fvrTargetLexile);
  const displayBook = currentBook ?? recommendedBook;
  const displayHasPdf = Boolean(
    displayBook && resolveBookMediaAvailability(displayBook, libraryManifest, localMediaItems).localPdf
  );
  const displayAction = displayBook ? resolveBookPrimaryAction(displayBook, displayHasPdf) : null;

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
  const listeningTarget = resolveListeningTarget(
    displayBook,
    state.audioResources,
    localAudioTracks,
    { estimatedLexile: ability.fvrTargetLexile, customTopics: state.customTopics }
  );
  const pairedLocalTrack = listeningTarget?.tab === 'local' ? listeningTarget.track ?? null : null;
  const isPairedLocalPlaying = Boolean(
    pairedLocalTrack && playingLocalTrack?.id === pairedLocalTrack.id && isLocalAudioPlaying
  );

  const todayMinutes = getTodayMinutes(state.logs, todayKey);
  const goalStatus = computeDailyGoalStatus(
    todayMinutes.reading,
    todayMinutes.listening,
    state.profile.dailyReadGoalMin,
    state.profile.dailyListenGoalMin
  );
  const goalReached = goalStatus.allReached;
  const totalGoal = goalStatus.totalGoal;

  const advice = getFeelingAdvice(state, currentBook);
  const nextChainPreview = currentBook
    ? getNextChainBook(currentBook, state.books, ability.fvrTargetLexile)
    : null;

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
    const newLogId = onLogReading(book, minutes);
    setPendingFeedback({ type: 'reading', targetId: book.id, logIds: [newLogId] });
    notifyLogUndo(`已记录阅读 +${minutes}m`, newLogId);
  };

  const handleQuickListen = (minutes: number) => {
    if (!listeningTarget) return;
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

  const todayLabel = new Intl.DateTimeFormat('zh-CN', {
    month: 'long',
    day: 'numeric',
    weekday: 'short',
  }).format(new Date());

  return (
    <div className="max-w-3xl mx-auto space-y-4 sm:space-y-5">
      {/* 统一编辑部页头 */}
      <header className="px-0.5">
        <div className="editorial-eyebrow">TODAY&apos;S FOCUS · {todayLabel}</div>
        <h1 className="page-title mt-1">今日专注</h1>
      </header>

      {/* 核心主角：深海蓝精装杂志 Hero 阅读卡 */}
      <section className="hero-feature-card p-5 sm:p-7 space-y-4 sm:space-y-5">
        <svg
          className="pointer-events-none absolute -right-24 -top-24 h-[400px] w-[400px] opacity-[0.12]"
          viewBox="0 0 400 400"
          fill="none"
          aria-hidden="true"
        >
          <circle cx="200" cy="200" r="70" stroke="#F7F4EA" strokeWidth="1" />
          <circle cx="200" cy="200" r="118" stroke="#F7F4EA" strokeWidth="1" />
          <circle cx="200" cy="200" r="168" stroke="#F7F4EA" strokeWidth="1" />
          <circle cx="200" cy="200" r="216" stroke="#F7F4EA" strokeWidth="1" />
          <path d="M20 300 380 100M50 350 390 160" stroke="#F7F4EA" strokeWidth="1" />
        </svg>
        <div
          className="pointer-events-none absolute -bottom-16 -left-16 h-64 w-64 rounded-full blur-2xl"
          style={{ background: 'radial-gradient(circle at 12% 92%, rgba(234, 179, 8, 0.16), transparent 62%)' }}
          aria-hidden="true"
        />

        {/* 顶栏：多本并读切换 + 换书快捷入口 */}
        <div className="relative z-10 flex items-center justify-between gap-3">
          {activeReadingBooks.length > 1 ? (
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar max-w-full">
              {activeReadingBooks.map((b, idx) => {
                const isPrimary = idx === 0;
                return (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => onPinBook(b.id)}
                    className="shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium transition-all cursor-pointer border"
                    style={
                      isPrimary
                        ? { backgroundColor: '#eab308', color: '#18181b', borderColor: '#eab308' }
                        : { backgroundColor: 'rgba(255,255,255,0.08)', color: '#d7e6ef', borderColor: 'rgba(255,255,255,0.14)' }
                    }
                  >
                    {isPrimary && <Pin className="w-3 h-3" />}
                    <span className="max-w-[130px] truncate">{b.title}</span>
                    <span className="font-mono-num opacity-80">{b.progressPercent}%</span>
                  </button>
                );
              })}
            </div>
          ) : (
            <span
              className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-semibold tracking-wide"
              style={{
                backgroundColor: 'rgba(255, 255, 255, 0.08)',
                borderColor: 'rgba(255, 255, 255, 0.16)',
                color: '#f7f4ea',
              }}
            >
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: currentBook ? '#eab308' : '#7dd3fc' }}
                aria-hidden="true"
              />
              {currentBook
                ? isCurrentRereading
                  ? `第 ${currentCompletedCount + 1} 遍重读`
                  : '正在读'
                : '下一步推荐'}
            </span>
          )}

          <button
            type="button"
            onClick={() => onNavigate('library')}
            className="btn-ghost-hero shrink-0"
          >
            <span>换书</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* 主体跨页杂志排版 */}
        {displayBook ? (
          <div className="relative z-10 flex flex-col gap-5 sm:flex-row sm:items-start sm:gap-7">
            <div className="flex flex-col items-center gap-2.5 sm:items-start">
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
                className="group [perspective:800px] cursor-pointer transition-transform duration-200 active:scale-[0.98]"
                title={
                  displayAction?.opensReader
                    ? '点击书本直接打开阅读器'
                    : currentBook
                      ? '点击查看详情与找书工具'
                      : '点击书本开始阅读'
                }
              >
                <BookCover
                  book={displayBook}
                  size="lg"
                  className="w-[144px] sm:w-[178px] group-hover:[transform:rotateY(-5deg)_translateY(-2px)]"
                />
              </button>
              {displayHasPdf || !currentBook ? (
                <span
                  className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10.5px] font-medium tracking-wide"
                  style={{
                    background: 'linear-gradient(135deg, rgba(250,204,21,0.16) 0%, rgba(255,255,255,0.06) 100%)',
                    border: '1px solid rgba(250,204,21,0.28)',
                    color: '#f6e7b4',
                    boxShadow: '0 6px 18px -10px rgba(250,204,21,0.55)',
                  }}
                >
                  <span className="relative flex h-1.5 w-1.5" aria-hidden="true">
                    <span className="absolute inline-flex h-full w-full rounded-full bg-[#facc15] opacity-60 hint-ping" />
                    <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-[#facc15]" />
                  </span>
                  <span>{displayHasPdf ? '点击书本打开阅读' : '点击书本开始阅读'}</span>
                </span>
              ) : (
                <span
                  className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10.5px] font-medium tracking-wide"
                  style={{
                    backgroundColor: 'rgba(255,255,255,0.07)',
                    border: '1px solid rgba(255,255,255,0.16)',
                    color: '#cfe0ea',
                  }}
                >
                  <Info className="h-3 w-3 shrink-0" style={{ color: '#93c5fd' }} aria-hidden="true" />
                  <span>暂无内置 PDF · 点击看详情</span>
                </span>
              )}
            </div>

            <div className="flex min-w-0 flex-1 flex-col">
              <div
                className="text-[11px] font-bold uppercase tracking-[0.14em]"
                style={{ color: 'var(--feature-muted)' }}
              >
                {STAGE_META[displayBook.stage].badge} · {displayBook.series}
              </div>

              <h2
                className="mt-2 font-editorial text-[28px] sm:text-[34px] font-semibold tracking-tight leading-[1.08]"
                style={{ color: 'var(--feature-ink)' }}
              >
                {displayBook.title}
              </h2>

              {/* 精简元数据胶囊 */}
              <div className="mt-3.5 flex flex-wrap gap-2">
                <span
                  className="rounded-full border px-2.5 py-1 text-[11px] font-bold"
                  style={{ backgroundColor: 'rgba(255,255,255,0.06)', borderColor: 'rgba(255,255,255,0.16)' }}
                >
                  <LexileBadge book={displayBook} tone="hero" className="font-bold" />
                </span>
                <span
                  className="rounded-full border px-2.5 py-1 text-[11px] font-semibold font-mono-num"
                  style={{ backgroundColor: 'rgba(255,255,255,0.06)', borderColor: 'rgba(255,255,255,0.16)', color: '#e6eff4' }}
                >
                  约 {displayBook.estimatedWords.toLocaleString('en-US')} 词
                </span>
                <span
                  className="rounded-full border px-2.5 py-1 text-[11px] font-semibold"
                  style={{ backgroundColor: 'rgba(255,255,255,0.06)', borderColor: 'rgba(255,255,255,0.16)', color: '#e6eff4' }}
                >
                  {displayBook.topics.slice(0, 2).map((t) => getTopicMeta(t, state.customTopics).label).join(' · ')}
                </span>
              </div>

              {currentBook ? (
                <div className="mt-5 space-y-4">
                  {/* 进度区：显式“调整”编辑器，保存时清理阅读器页码快照并可撤销 */}
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-end justify-between gap-2">
                      <span className="text-[11px] font-medium font-mono-num" style={{ color: 'var(--feature-muted)' }}>
                        已读 {getEffectiveBookWords(currentBook).toLocaleString('en-US')} /{' '}
                        {currentBook.estimatedWords.toLocaleString('en-US')} 词
                      </span>
                      <div className="flex items-center gap-2">
                        {!progressEditing && (
                          <button
                            type="button"
                            onClick={() => openProgressEditor(currentBook)}
                            className="px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer transition-transform active:scale-95"
                            style={{ backgroundColor: 'rgba(255,255,255,0.09)', color: '#facc15' }}
                          >
                            调整进度
                          </button>
                        )}
                        <span
                          className="font-editorial text-[22px] font-semibold tabular-nums leading-none"
                          style={{ color: '#f7f4ea' }}
                        >
                          {currentBook.progressPercent}%
                        </span>
                      </div>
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
                        className="flex flex-wrap items-center gap-2 rounded-2xl px-2.5 py-2"
                        style={{
                          backgroundColor: 'rgba(255,255,255,0.08)',
                          border: '1px solid rgba(255,255,255,0.16)',
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => adjustProgressDraft(-5)}
                          aria-label="进度减少 5%"
                          className="min-h-[32px] px-2.5 rounded-full text-xs font-mono-num font-semibold cursor-pointer transition-transform active:scale-95"
                          style={{ backgroundColor: 'rgba(255,255,255,0.10)', color: '#f7f4ea' }}
                        >
                          -5%
                        </button>
                        <input
                          type="number"
                          min={0}
                          max={100}
                          step={1}
                          value={progressDraft}
                          onChange={(e) => setProgressDraft(e.target.value)}
                          aria-label="阅读进度百分比"
                          autoFocus
                          className="w-16 h-8 rounded-lg px-2 text-center text-sm font-mono-num font-semibold focus:outline-none"
                          style={{ color: '#f7f4ea', backgroundColor: 'rgba(255,255,255,0.12)' }}
                        />
                        <span className="text-xs font-mono-num" style={{ color: 'var(--feature-muted)' }}>
                          %
                        </span>
                        <button
                          type="button"
                          onClick={() => adjustProgressDraft(5)}
                          aria-label="进度增加 5%"
                          className="min-h-[32px] px-2.5 rounded-full text-xs font-mono-num font-semibold cursor-pointer transition-transform active:scale-95"
                          style={{ backgroundColor: 'rgba(255,255,255,0.10)', color: '#f7f4ea' }}
                        >
                          +5%
                        </button>
                        <span className="flex-1" />
                        <button
                          type="button"
                          onClick={handleCancelProgressEdit}
                          className="btn-ghost-hero"
                        >
                          取消
                        </button>
                        <button
                          type="submit"
                          className="min-h-[32px] px-3.5 rounded-full text-xs font-bold cursor-pointer transition-transform active:scale-95"
                          style={{ backgroundColor: '#eab308', color: '#18181b' }}
                        >
                          保存
                        </button>
                      </form>
                    ) : (
                      <div
                        className="h-1.5 w-full rounded-full overflow-hidden"
                        style={{ backgroundColor: 'rgba(255,255,255,0.12)' }}
                        aria-hidden="true"
                      >
                        <div
                          className="h-full rounded-full transition-all duration-300"
                          style={{
                            width: `${currentBook.progressPercent}%`,
                            background: 'linear-gradient(90deg, #fde047, #eab308)',
                          }}
                        />
                      </div>
                    )}
                  </div>

                  {/* Tier 1 / Tier 2：核心记时与完结主行 */}
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleQuickRead(currentBook, 20)}
                      className="min-h-[42px] px-5 rounded-full text-sm font-bold font-mono-num cursor-pointer transition-transform active:scale-95 shadow-sm"
                      style={{ backgroundColor: '#eab308', color: '#18181b' }}
                    >
                      +20m 阅读
                    </button>
                    {[10, 30].map((mins) => (
                      <button
                        key={mins}
                        type="button"
                        onClick={() => handleQuickRead(currentBook, mins)}
                        className="min-h-[42px] px-3.5 rounded-full text-sm font-semibold font-mono-num cursor-pointer transition-transform active:scale-95"
                        style={{ backgroundColor: 'rgba(255,255,255,0.10)', color: '#f7f4ea' }}
                      >
                        +{mins}m
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => openFinishDialog(currentBook)}
                      className="min-h-[42px] px-4 rounded-full text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-transform active:scale-95"
                      style={
                        currentBook.progressPercent >= 100
                          ? { backgroundColor: '#14b8a6', color: '#042f2e' }
                          : { backgroundColor: 'rgba(20, 184, 166, 0.22)', color: '#5eead4' }
                      }
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>标为读完</span>
                    </button>
                  </div>

                  {/* Tier 3：一步直达轻幽灵纠错与详情行（零隐藏菜单、零视觉杂音） */}
                  <div
                    className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-2.5 border-t"
                    style={{ borderColor: 'rgba(255,255,255,0.10)' }}
                  >
                    <button
                      type="button"
                      onClick={() => setQuickDetailOpen(true)}
                      className="btn-ghost-hero"
                    >
                      <span>详情 / 找书</span>
                    </button>

                    {isCurrentRereading ? (
                      <button
                        type="button"
                        onClick={() => {
                          setPendingFeedback(null);
                          onCancelReread(currentBook.id);
                        }}
                        className="btn-ghost-hero"
                      >
                        <Undo2 className="w-3.5 h-3.5" />
                        <span>退出重读</span>
                      </button>
                    ) : currentBook.progressPercent === 0 ? (
                      <button
                        type="button"
                        onClick={() => {
                          setPendingFeedback(null);
                          onReturnToWant(currentBook.id);
                        }}
                        className="btn-ghost-hero"
                      >
                        <Undo2 className="w-3.5 h-3.5" />
                        <span>放回待读</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleDropCurrentBook(currentBook)}
                        className="btn-ghost-hero"
                      >
                        <BookX className="w-3.5 h-3.5" />
                        <span>先放下</span>
                      </button>
                    )}
                  </div>

                  {nextChainPreview && (
                    <div
                      className="flex items-center gap-2 text-[11.5px]"
                      style={{ color: 'var(--feature-muted)' }}
                    >
                      <Layers className="h-3.5 w-3.5 shrink-0" style={{ color: '#eab308' }} aria-hidden="true" />
                      <span className="truncate">
                        同系列下一本：<strong style={{ color: '#f7f4ea' }}>{nextChainPreview.book.title}</strong>
                      </span>
                    </div>
                  )}
                </div>
              ) : (
                <div className="mt-3.5 sm:mt-5 space-y-3.5 sm:space-y-4">
                  <p className="text-[13px] sm:text-[13.5px] leading-relaxed line-clamp-2 sm:line-clamp-none" style={{ color: 'rgba(247, 244, 234, 0.84)' }}>
                    {displayBook.highlightZh ? `${displayBook.highlightZh} — ` : ''}
                    最贴近你当前{' '}
                    <strong className="font-bold font-mono-num" style={{ color: '#facc15' }}>
                      {ability.fvrTargetLexile}L
                    </strong>{' '}
                    的 i+1 书目，翻开读两页顺畅就开刷。
                  </p>

                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => setQuickDetailOpen(true)}
                      className="min-h-[44px] px-5 rounded-full text-sm font-medium border cursor-pointer transition-colors hover:bg-white/10"
                      style={{
                        backgroundColor: 'rgba(255,255,255,0.06)',
                        borderColor: 'rgba(255,255,255,0.2)',
                        color: '#f7f4ea',
                      }}
                    >
                      查看详情
                    </button>
                  </div>

                  <div
                    className="flex items-center gap-2 border-t pt-3 text-[11.5px]"
                    style={{ borderColor: 'rgba(255,255,255,0.12)', color: 'var(--feature-muted)' }}
                  >
                    <Info className="h-3.5 w-3.5 shrink-0" style={{ color: '#eab308' }} aria-hidden="true" />
                    <span>两页最多查 1 词，科普专词直接跳过，先把心流读起来。</span>
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="relative z-10 py-8 text-center space-y-3">
            <Sparkles className="w-8 h-8 mx-auto" style={{ color: '#eab308' }} />
            <p className="font-editorial text-xl font-semibold">书库里的所有书都已读完！</p>
            <button
              type="button"
              onClick={() => onNavigate('library')}
              className="px-5 py-2 rounded-full text-sm font-semibold cursor-pointer"
              style={{ backgroundColor: '#eab308', color: '#18181b' }}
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

      {/* 全宽 Apple Fitness 质感双同心进度环卡片（去除重复条形图，凸显衬线数字留白） */}
      <section className="editorial-card p-5 flex items-center gap-5 sm:gap-6" aria-label="今日轻目标进度">
        <DailyDualRings
          readMinutes={todayMinutes.reading}
          listenMinutes={todayMinutes.listening}
          readGoal={state.profile.dailyReadGoalMin}
          listenGoal={state.profile.dailyListenGoalMin}
        />

        <div className="min-w-0 flex-1 space-y-2.5">
          <div className="flex items-baseline justify-between gap-2">
            <h2
              className="text-sm sm:text-base font-semibold tracking-tight"
              style={{ color: goalReached ? 'var(--accent-emerald)' : 'var(--text-primary)' }}
            >
              {goalReached
                ? '今日目标已达成'
                : goalStatus.totalReached
                  ? `总量达标 · ${
                      goalStatus.remainingRead > 0
                        ? `阅读还差 ${goalStatus.remainingRead}m`
                        : `听力还差 ${goalStatus.remainingListen}m`
                    }`
                  : '今日轻目标'}
            </h2>
            <span className="font-mono-num text-xs font-semibold shrink-0" style={{ color: 'var(--text-tertiary)' }}>
              {todayMinutes.total} / {totalGoal} 分钟
            </span>
          </div>

          <div
            className="grid grid-cols-2 divide-x pt-0.5"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <div className="pr-4 space-y-0.5">
              <div className="inline-flex items-center gap-1.5 text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                <span className="w-2 h-2 rounded-full" style={{ backgroundColor: 'var(--accent-gold-bright)' }} />
                <span>阅读</span>
              </div>
              <div className="flex items-baseline gap-1">
                <span className="font-editorial text-[24px] sm:text-[26px] font-semibold tabular-nums leading-none">
                  {todayMinutes.reading}
                </span>
                <span className="font-mono-num text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                  / {state.profile.dailyReadGoalMin}m
                </span>
              </div>
            </div>

            <div className="pl-4 space-y-0.5" style={{ borderColor: 'var(--border-hairline)' }}>
              <div className="inline-flex items-center gap-1.5 text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                <span className="w-2 h-2 rounded-full" style={{ backgroundColor: 'var(--accent-ocean-bright)' }} />
                <span>听力</span>
              </div>
              <div className="flex items-baseline gap-1">
                <span className="font-editorial text-[24px] sm:text-[26px] font-semibold tabular-nums leading-none">
                  {todayMinutes.listening}
                </span>
                <span className="font-mono-num text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                  / {state.profile.dailyListenGoalMin}m
                </span>
              </div>
            </div>
          </div>

          <p className="text-[11.5px] leading-relaxed" style={{ color: 'var(--text-tertiary)' }}>
            {goalReached
              ? '今天的听读复利已落袋，想继续沉浸或随时休息都很棒。'
              : (() => {
                  const remainingParts: string[] = [];
                  if (goalStatus.remainingRead > 0) remainingParts.push(`阅读还差 ${goalStatus.remainingRead}m`);
                  if (goalStatus.remainingListen > 0) remainingParts.push(`听力还差 ${goalStatus.remainingListen}m`);
                  return remainingParts.length > 0
                    ? `${remainingParts.join(' · ')}，翻开两页或听一集科普就够。`
                    : `还差 ${Math.max(1, goalStatus.remainingTotal)} 分钟，翻开两页或听一集科普就够。`;
                })()}
          </p>
        </div>
      </section>

      {/* 今日配对听力：统一听力目标，本地配套优先并可直接携带目标去听 */}
      {listeningTarget && (
        <section className="editorial-card p-4 sm:p-5 space-y-3.5">
          <div className="flex items-start gap-3.5">
            <span
              className="cover-grain w-12 h-12 rounded-2xl shrink-0 inline-flex items-center justify-center shadow-sm"
              style={{
                background: 'linear-gradient(145deg, #0b4e66 0%, #0d3345 100%)',
                color: '#7dd3fc',
              }}
              aria-hidden="true"
            >
              <Headphones className="w-5 h-5" />
            </span>

            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span
                  className="text-[11px] font-semibold truncate"
                  style={{ color: listeningTarget.isExactSeriesMatch ? 'var(--accent-emerald)' : 'var(--accent-ocean)' }}
                >
                  {listeningTarget.reason}
                </span>
                <button
                  type="button"
                  onClick={() => onNavigate('audio')}
                  className="btn-ghost-action shrink-0 !py-0.5 !text-[11px]"
                >
                  <span>全部有声</span>
                  <ArrowRight className="w-3 h-3" />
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

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t" style={{ borderColor: 'var(--border-hairline)' }}>
            <div className="flex flex-wrap items-center gap-2">
              {pairedLocalTrack && (
                <button
                  type="button"
                  onClick={() => toggleLocalAudio(pairedLocalTrack)}
                  className="min-h-[38px] px-4 rounded-full text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-transform active:scale-95"
                  style={{ backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }}
                >
                  {isPairedLocalPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  <span>{isPairedLocalPlaying ? '暂停配套音频' : '播放配套音频'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  onOpenListeningTarget({
                    tab: listeningTarget.tab,
                    id: listeningTarget.id,
                  })
                }
                className="min-h-[38px] px-4 rounded-full text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-transform active:scale-95"
                style={
                  pairedLocalTrack
                    ? { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-primary)' }
                    : { backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }
                }
              >
                <Headphones className="w-3.5 h-3.5" />
                <span>{listeningTarget.tab === 'local' ? '去听配套音频' : '去听有声'}</span>
              </button>
              <button
                type="button"
                onClick={() => handleQuickListen(10)}
                className="min-h-[38px] px-3.5 rounded-full text-xs sm:text-sm font-semibold font-mono-num cursor-pointer transition-transform active:scale-95"
                style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-primary)' }}
              >
                +10m 手动补记
              </button>
              {[15, 20].map((mins) => (
                <button
                  key={mins}
                  type="button"
                  onClick={() => handleQuickListen(mins)}
                  className="min-h-[38px] px-3 rounded-full text-xs sm:text-sm font-semibold font-mono-num cursor-pointer transition-transform active:scale-95"
                  style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-primary)' }}
                >
                  +{mins}m
                </button>
              ))}
              {listeningTarget.tab === 'external' && listeningTarget.url && (
                <a
                  href={listeningTarget.url}
                  target="_blank"
                  rel="noreferrer"
                  className="btn-ghost-action"
                  style={{ color: 'var(--accent-ocean)' }}
                >
                  <span>直达收听</span>
                  <ExternalLink className="w-3.5 h-3.5" />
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
              className="grid grid-cols-3 divide-x rounded-2xl border py-2.5 text-center editorial-subtle"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <div>
                <div className="text-sm font-editorial font-semibold">
                  <LexileBadge book={displayBook} />
                </div>
                <div className="mt-1 text-[10px]" style={{ color: 'var(--text-tertiary)' }}>
                  蓝思值
                </div>
              </div>
              <div style={{ borderColor: 'var(--border-hairline)' }}>
                <div className="text-sm font-editorial font-semibold tabular-nums">
                  {displayBook.estimatedWords.toLocaleString('en-US')}
                </div>
                <div className="mt-1 text-[10px]" style={{ color: 'var(--text-tertiary)' }}>
                  预估词数
                </div>
              </div>
              <div style={{ borderColor: 'var(--border-hairline)' }}>
                <div className="text-sm font-editorial font-semibold">
                  {displayBook.recommendedFormat ?? 'PDF'}
                </div>
                <div className="mt-1 text-[10px]" style={{ color: 'var(--text-tertiary)' }}>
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
                    <Check className="w-3.5 h-3.5" style={{ color: 'var(--accent-emerald)' }} />
                    <span>已复制书名</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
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
                    <Check className="w-3.5 h-3.5" style={{ color: 'var(--accent-emerald)' }} />
                    <span>已复制 PDF 词</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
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
                    <Check className="w-3.5 h-3.5" style={{ color: 'var(--accent-emerald)' }} />
                    <span>已复制书名并跳转</span>
                  </>
                ) : (
                  <>
                    <ExternalLink className="w-3.5 h-3.5" />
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
                rows={3}
                value={finishNote}
                onChange={(e) => setFinishNote(e.target.value)}
                placeholder="例如：原来鲨鱼靠感应微弱电流就能找到藏在沙子底下的猎物！"
                className="w-full rounded-2xl p-3 text-sm editorial-subtle focus:outline-none"
                autoFocus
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
              <div className="p-4 rounded-2xl editorial-subtle space-y-2.5">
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
                    <div className="text-xs font-mono-num mt-0.5 flex flex-wrap items-center gap-1" style={{ color: 'var(--text-tertiary)' }}>
                      <span>{finishFlow.chainInfo.book.series}</span>
                      <span>·</span>
                      <LexileBadge book={finishFlow.chainInfo.book} className="font-medium" />
                      <span>· 约 {finishFlow.chainInfo.book.estimatedWords.toLocaleString('en-US')} 词</span>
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
                  <ArrowRight className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        )}
      </NativeDialog>
    </div>
  );
}
