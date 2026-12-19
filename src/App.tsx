import { useCallback, useEffect, useRef, useState } from 'react';
import { LocalAudioProvider } from './audio/LocalAudioProvider';
import { AudioView } from './components/AudioView';
import { BookReader } from './components/BookReader';
import { CommandPalette } from './components/CommandPalette';
import { LibraryManagerView } from './components/LibraryManagerView';
import { LibraryView } from './components/LibraryView';
import { NavShell } from './components/NavShell';
import { ProgressView } from './components/ProgressView';
import { SettingsHubDialog, type SettingsTab } from './components/SettingsHubDialog';
import { TodayView } from './components/TodayView';
import { FEELING_FACTOR_MAP } from './data/rulesAndMilestones';
import { useFeedback } from './feedback/FeedbackProvider';
import { documentHasOpenDialog, nextCommandPaletteOpen } from './lib/modalLayer';
import type { ListeningFocusTarget } from './lib/bookActions';
import { applyBookOverwrite, type BookOverwriteUpdate } from './lib/bookImporter';
import {
  applyCustomTopicRemoval,
  createCustomTopicRemovalSnapshot,
  restoreCustomTopicRemoval,
} from './lib/configSafety';
import { createId, getLocalDateKey } from './lib/dateUtils';
import {
  applyFeelingSubmission,
  captureDeletedLog,
  removeLogWithSnapshot,
  restoreLogFromSnapshot,
} from './lib/recordSafety';
import { applyProfilePatch, type ProfilePatch } from './lib/profilePatch';
import { clearBookPageSnapshots } from './lib/pdfReaderState';
import { splitDailyGoalMinutes } from './lib/formDrafts';
import { computeReadingBands, MAX_FVR_BIAS, MIN_FVR_BIAS } from './lib/ieltsEngine';
import {
  getActiveReadingBooks,
  getBookCompletedCount,
  getLanguageAbilitySnapshot,
  getTodayMinutes,
} from './lib/metrics';
import {
  applyThemePreference,
  loadState,
  saveState,
} from './lib/storage';
import { useAccountSync } from './sync/useAccountSync';
import { SEED_BOOKS } from './data/seedBooks';
import type {
  AudioResource,
  BookCloudAudioMeta,
  BookCloudPdfMeta,
  BookItem,
  BookStatus,
  CustomTopicDef,
  IeltsProfileConfig,
  LexiScopeState,
  LexilePrefix,
  LexileSource,
  NavTab,
  ReadingFeeling,
  RecommendedFormat,
  Stage,
  ThemePreference,
  TopicKey,
} from './types/lexiscope';

export function App() {
  const { notify } = useFeedback();
  const [state, setState] = useState<LexiScopeState>(() => loadState());
  const [activeTab, setActiveTab] = useState<NavTab>('today');
  const [libraryManagerOpen, setLibraryManagerOpen] = useState(false);
  const [readerBookId, setReaderBookId] = useState<string | null>(null);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('calibration');
  const [cmdOpen, setCmdOpen] = useState(false);
  const [libraryFocusBookId, setLibraryFocusBookId] = useState<string | null>(null);
  const [audioFocusTarget, setAudioFocusTarget] = useState<ListeningFocusTarget | null>(null);

  const {
    snapshot: accountSnapshot,
    isSyncing,
    login: loginWithAccount,
    register: registerWithAccount,
    logout: logoutFromAccount,
    syncNow,
  } = useAccountSync({ state, setState, notify });

  const stateRef = useRef(state);
  stateRef.current = state;
  const currentAccountId = accountSnapshot.user?.id ?? null;
  const prevAccountIdRef = useRef<string | null>(currentAccountId);

  // 账号登录/切换/退出时清理可能属于上一账号的阅读器与定位焦点，避免跨账号残影
  useEffect(() => {
    if (prevAccountIdRef.current === currentAccountId) return;
    prevAccountIdRef.current = currentAccountId;
    setReaderBookId(null);
    setLibraryFocusBookId(null);
    setAudioFocusTarget(null);
    setLibraryManagerOpen(false);
  }, [currentAccountId]);

  const activeReadingBooks = getActiveReadingBooks(state.books);
  const todayMinutes = getTodayMinutes(state.logs);

  useEffect(() => {
    saveState(state);
  }, [state]);

  useEffect(() => {
    applyThemePreference(state.profile.theme);
  }, [state.profile.theme]);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'lexiscope:v3') {
        setState(loadState());
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  // 全局 ⌘K / Ctrl+K 呼出快捷命令面板；任何模态弹窗打开时不再叠加
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((prev) => nextCommandPaletteOpen(prev, documentHasOpenDialog()));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const openCommandPalette = useCallback(() => {
    if (documentHasOpenDialog()) return;
    setCmdOpen(true);
  }, []);

  const showGlobalNotice = useCallback(
    (msg: string, options?: { undoLabel?: string; onUndo?: () => void; durationMs?: number }) => {
      return notify({
        message: msg,
        action: options?.onUndo
          ? { label: options.undoLabel ?? '撤销', onAction: options.onUndo }
          : undefined,
        durationMs: options?.durationMs,
      });
    },
    [notify]
  );

  /** 为单本书状态变更创建原子级撤销回调（精准还原该书状态与原首页置顶状态，不影响其他书） */
  const createBookUndo = useCallback(
    (bookId: string, undoDoneText: string): (() => void) | undefined => {
      const currentBooks = stateRef.current.books;
      const target = currentBooks.find((b) => b.id === bookId);
      if (!target) return undefined;
      const prevBook: BookItem = { ...target, topics: [...target.topics] };
      const prevPinnedIds = new Set(currentBooks.filter((b) => b.isPinned).map((b) => b.id));

      return () => {
        const now = Date.now();
        setState((prev) => ({
          ...prev,
          books: prev.books.map((b) => {
            if (b.id === bookId) {
              return { ...prevBook, updatedAt: now };
            }
            const shouldPin = prevPinnedIds.has(b.id) && b.status === 'reading';
            if (Boolean(b.isPinned) !== shouldPin) {
              return { ...b, isPinned: shouldPin };
            }
            return b;
          }),
        }));
        showGlobalNotice(undoDoneText, { durationMs: 2200 });
      };
    },
    [showGlobalNotice]
  );

  const openSettingsModal = useCallback((tab: SettingsTab = 'sync') => {
    setSettingsTab(tab);
    setSettingsOpen(true);
  }, []);

  const handleOpenBookDetail = useCallback((bookId: string) => {
    setLibraryFocusBookId(bookId);
    setActiveTab('library');
  }, []);

  const handleLibraryFocusHandled = useCallback(() => {
    setLibraryFocusBookId(null);
  }, []);

  const handleOpenListeningTarget = useCallback((target: ListeningFocusTarget) => {
    setAudioFocusTarget(target);
    setActiveTab('audio');
  }, []);

  const handleAudioFocusHandled = useCallback(() => {
    setAudioFocusTarget(null);
  }, []);

  const handleLocateLocalTrack = useCallback(
    (trackId: string) => {
      handleOpenListeningTarget({ tab: 'local', id: trackId });
    },
    [handleOpenListeningTarget]
  );

  // --- 核心业务动作 ---

  const handleCycleTheme = useCallback(() => {
    const order: ThemePreference[] = ['light', 'dark', 'system'];
    setState((prev) => {
      const idx = order.indexOf(prev.profile.theme);
      const nextTheme = order[(idx + 1) % order.length];
      return {
        ...prev,
        profile: { ...prev.profile, theme: nextTheme, updatedAt: Date.now() },
      };
    });
  }, []);

  /** 将书切换为当前主读：已读完重读时进度归零并保留历史遍数；已放下/在读保留既有进度 */
  const applyBookAsCurrent = useCallback(
    (
      bookId: string
    ): {
      target: BookItem;
      wasDone: boolean;
      wasReading: boolean;
      nextRunNumber: number;
      alreadyCurrent: boolean;
    } | null => {
      const target = stateRef.current.books.find((b) => b.id === bookId);
      if (!target) return null;
      const wasDone = target.status === 'done';
      const wasReading = target.status === 'reading';
      const wasPinned = Boolean(target.isPinned);
      const nextRunNumber = Math.max(1, getBookCompletedCount(target)) + 1;
      const alreadyCurrent = wasReading && wasPinned;
      if (alreadyCurrent) {
        return { target, wasDone, wasReading, nextRunNumber, alreadyCurrent };
      }

      const now = Date.now();
      setState((prev) => ({
        ...prev,
        books: prev.books.map((b) => {
          if (b.id === bookId) {
            if (b.status === 'done') {
              return {
                ...b,
                status: 'reading',
                progressPercent: 0,
                completedCount: Math.max(1, getBookCompletedCount(b)),
                isPinned: true,
                updatedAt: now,
              };
            }
            return { ...b, status: 'reading', isPinned: true, updatedAt: now };
          }
          return b.isPinned ? { ...b, isPinned: false } : b;
        }),
      }));
      return { target, wasDone, wasReading, nextRunNumber, alreadyCurrent };
    },
    []
  );

  /** 设为当前读 / 开启重读（无 PDF 或非阅读器入口）：所有状态变更均带撤销 */
  const handleStartReading = useCallback(
    (bookId: string) => {
      const info = applyBookAsCurrent(bookId);
      if (!info || info.alreadyCurrent) return;
      const { target, wasDone, wasReading, nextRunNumber } = info;
      const undo = createBookUndo(bookId, `已撤销，恢复《${target.title}》原状态`);

      if (wasDone) {
        showGlobalNotice(`已开启《${target.title}》第 ${nextRunNumber} 遍重读（已保留历史词量）`, {
          onUndo: undo,
        });
      } else if (!wasReading) {
        if (target.status === 'dropped') {
          showGlobalNotice(
            target.progressPercent > 0
              ? `已继续读《${target.title}》（保留已读进度 ${target.progressPercent}%）`
              : `已继续读《${target.title}》`,
            { onUndo: undo }
          );
        } else {
          showGlobalNotice(`已开始读《${target.title}》`, { onUndo: undo });
        }
      } else {
        showGlobalNotice(`已设为当前读《${target.title}》`, { onUndo: undo });
      }
    },
    [applyBookAsCurrent, createBookUndo, showGlobalNotice]
  );

  /** 打开内置 PDF 阅读器：待读/已放下保留进度，已读完进度归零；主读切换时明确提示 */
  const handleOpenReader = useCallback(
    (bookId: string) => {
      const info = applyBookAsCurrent(bookId);
      if (!info) return;
      if (!info.alreadyCurrent) {
        const { target, wasDone, wasReading, nextRunNumber } = info;
        const undo = createBookUndo(bookId, `已撤销，恢复《${target.title}》原状态`);
        if (wasDone) {
          showGlobalNotice(`主读已切换为《${target.title}》 · 开启第 ${nextRunNumber} 遍重读`, {
            onUndo: undo,
          });
        } else if (!wasReading) {
          showGlobalNotice(
            target.status === 'dropped' && target.progressPercent > 0
              ? `主读已切换为《${target.title}》 · 继续读（保留 ${target.progressPercent}%）`
              : `主读已切换为《${target.title}》`,
            { onUndo: undo }
          );
        } else {
          showGlobalNotice(`主读已切换为《${target.title}》`, { onUndo: undo });
        }
      }
      setReaderBookId(bookId);
    },
    [applyBookAsCurrent, createBookUndo, showGlobalNotice]
  );

  const handlePinBook = useCallback(
    (bookId: string) => {
      const target = stateRef.current.books.find((b) => b.id === bookId);
      if (!target || target.isPinned) return;
      const undo = createBookUndo(bookId, `已撤销，恢复《${target.title}》原主读`);
      const now = Date.now();
      setState((prev) => ({
        ...prev,
        books: prev.books.map((b) =>
          b.id === bookId
            ? { ...b, isPinned: true, updatedAt: now }
            : b.isPinned
              ? { ...b, isPinned: false }
              : b
        ),
      }));
      showGlobalNotice(`已切换当前主读到《${target.title}》`, { onUndo: undo });
    },
    [createBookUndo, showGlobalNotice]
  );

  const handleUpdateProgress = useCallback((bookId: string, progress: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(progress)));
    const now = Date.now();
    setState((prev) => ({
      ...prev,
      books: prev.books.map((b) =>
        b.id === bookId
          ? {
              ...b,
              progressPercent: clamped,
              status: b.status === 'want' && clamped > 0 ? 'reading' : b.status,
              updatedAt: now,
            }
          : b
      ),
    }));
  }, []);

  const handleLogReading = useCallback((book: BookItem, minutes: number): string => {
    const id = createId('log');
    const now = Date.now();
    const today = getLocalDateKey();
    setState((prev) => ({
      ...prev,
      logs: [
        {
          id,
          date: today,
          type: 'reading',
          durationMinutes: minutes,
          bookOrResourceId: book.id,
          titleSnapshot: book.title,
          createdAt: now,
        },
        ...prev.logs,
      ],
    }));
    return id;
  }, []);

  const handleLogListening = useCallback(
    (resourceId: string | undefined, title: string, minutes: number): string => {
      const id = createId('log');
      const now = Date.now();
      const today = getLocalDateKey();
      setState((prev) => ({
        ...prev,
        logs: [
          {
            id,
            date: today,
            type: 'listening',
            durationMinutes: minutes,
            bookOrResourceId: resourceId,
            titleSnapshot: title,
            createdAt: now,
          },
          ...prev.logs,
        ],
      }));
      return id;
    },
    []
  );

  const handleMarkDone = useCallback(
    (bookId: string, note?: string, options?: { silent?: boolean }): (() => void) | undefined => {
      const target = stateRef.current.books.find((b) => b.id === bookId);
      if (!target) return undefined;
      const undo = createBookUndo(bookId, `已撤销归档，《${target.title}》已放回原位`);
      const now = Date.now();
      const today = getLocalDateKey();

      setState((prev) => ({
        ...prev,
        books: prev.books.map((b) => {
          if (b.id !== bookId) return b;
          const prevCount = getBookCompletedCount(b);
          const nextCount = b.status === 'done' ? Math.max(1, prevCount) : prevCount + 1;
          return {
            ...b,
            status: 'done',
            progressPercent: 100,
            isPinned: false,
            finishedAt: today,
            completedCount: nextCount,
            previousProgressBeforeDone: b.status === 'done' ? b.previousProgressBeforeDone : b.progressPercent,
            personalNote: note !== undefined ? note : b.personalNote,
            updatedAt: now,
          };
        }),
      }));

      if (!options?.silent) {
        const nextCount = target.status === 'done' ? Math.max(1, getBookCompletedCount(target)) : getBookCompletedCount(target) + 1;
        showGlobalNotice(
          nextCount > 1
            ? `已归档《${target.title}》第 ${nextCount} 遍读完`
            : `已归档读完《${target.title}》`,
          { onUndo: undo }
        );
      }
      return undo;
    },
    [createBookUndo, showGlobalNotice]
  );

  /** 减少 1 次读完记录：3 遍 -> 2 遍 -> 1 遍 -> 未读（待读且进度归 0），支持原子级一键撤销 */
  const handleDecrementCompletedCount = useCallback(
    (bookId: string) => {
      const target = stateRef.current.books.find((b) => b.id === bookId);
      if (!target) return;
      const prevCount = getBookCompletedCount(target);
      if (prevCount <= 0 && target.status !== 'done') return;

      const nextCount = Math.max(0, prevCount - 1);
      const undo = createBookUndo(bookId, `已撤销，恢复《${target.title}》原读完记录`);
      const now = Date.now();

      setState((prev) => ({
        ...prev,
        books: prev.books.map((b) => {
          if (b.id !== bookId) return b;
          if (nextCount === 0) {
            return {
              ...b,
              status: 'want',
              progressPercent: 0,
              isPinned: false,
              completedCount: 0,
              finishedAt: undefined,
              previousProgressBeforeDone: undefined,
              updatedAt: now,
            };
          }
          return {
            ...b,
            status: 'done',
            progressPercent: 100,
            isPinned: false,
            completedCount: nextCount,
            updatedAt: now,
          };
        }),
      }));

      showGlobalNotice(
        nextCount === 0
          ? `已取消《${target.title}》读完记录，重置为未读`
          : `已将《${target.title}》读完次数减至 ${nextCount} 遍`,
        { onUndo: undo }
      );
    },
    [createBookUndo, showGlobalNotice]
  );

  /** 误触标为读完后的放回动作：撤回最近一遍读完，放回在读或放回待读 */
  const handleRevertDone = useCallback(
    (bookId: string, targetStatus: 'reading' | 'want') => {
      const target = stateRef.current.books.find((b) => b.id === bookId);
      if (!target) return;
      const undo = createBookUndo(bookId, `已撤销放回，恢复《${target.title}》已读完状态`);
      const now = Date.now();

      setState((prev) => ({
        ...prev,
        books: prev.books.map((b) => {
          if (b.id !== bookId) {
            return targetStatus === 'reading' && b.isPinned ? { ...b, isPinned: false } : b;
          }
          const prevCount = getBookCompletedCount(b);
          if (targetStatus === 'want') {
            return {
              ...b,
              status: 'want',
              progressPercent: 0,
              isPinned: false,
              completedCount: 0,
              finishedAt: undefined,
              previousProgressBeforeDone: undefined,
              updatedAt: now,
            };
          }
          const nextCount = Math.max(0, prevCount - 1);
          const restoredProgress =
            typeof b.previousProgressBeforeDone === 'number' && b.previousProgressBeforeDone < 100
              ? b.previousProgressBeforeDone
              : 90;
          return {
            ...b,
            status: 'reading',
            progressPercent: restoredProgress,
            isPinned: true,
            completedCount: nextCount,
            finishedAt: nextCount > 0 ? b.finishedAt : undefined,
            previousProgressBeforeDone: undefined,
            updatedAt: now,
          };
        }),
      }));

      showGlobalNotice(
        targetStatus === 'want'
          ? `已撤回读完，将《${target.title}》放回待读`
          : `已撤回读完，将《${target.title}》放回在读`,
        { onUndo: undo }
      );
    },
    [createBookUndo, showGlobalNotice]
  );

  /** 温和放回待读（如书库误点「开始读」或从无罪放下恢复至待读） */
  const handleReturnToWant = useCallback(
    (bookId: string) => {
      const target = stateRef.current.books.find((b) => b.id === bookId);
      if (!target) return;
      const undo = createBookUndo(bookId, `已撤销，恢复《${target.title}》原状态`);
      const now = Date.now();

      setState((prev) => ({
        ...prev,
        books: prev.books.map((b) =>
          b.id === bookId
            ? {
                ...b,
                status: 'want',
                progressPercent: 0,
                isPinned: false,
                updatedAt: now,
              }
            : b
        ),
      }));

      showGlobalNotice(`已将《${target.title}》放回待读`, { onUndo: undo });
    },
    [createBookUndo, showGlobalNotice]
  );

  /** 结束本次重读（二刷中途退出或误点「再读一遍」→ 恢复为已读完，保留历史完结遍数） */
  const handleCancelReread = useCallback(
    (bookId: string) => {
      const target = stateRef.current.books.find((b) => b.id === bookId);
      if (!target) return;
      const undo = createBookUndo(bookId, `已撤销，继续《${target.title}》重读`);
      const now = Date.now();

      setState((prev) => ({
        ...prev,
        books: prev.books.map((b) =>
          b.id === bookId
            ? {
                ...b,
                status: 'done',
                progressPercent: 100,
                isPinned: false,
                completedCount: Math.max(1, getBookCompletedCount(b)),
                updatedAt: now,
              }
            : b
        ),
      }));

      showGlobalNotice(`已结束本次重读，《${target.title}》已恢复为已读完`, { onUndo: undo });
    },
    [createBookUndo, showGlobalNotice]
  );

  const handleDropBook = useCallback(
    (bookId: string) => {
      const target = stateRef.current.books.find((b) => b.id === bookId);
      if (!target) return;
      const undo = createBookUndo(bookId, `已撤销放下，《${target.title}》已放回在读`);
      const now = Date.now();
      setState((prev) => ({
        ...prev,
        books: prev.books.map((b) =>
          b.id === bookId
            ? {
                ...b,
                status: 'dropped',
                isPinned: false,
                updatedAt: now,
              }
            : b
        ),
      }));
      showGlobalNotice(`已无罪放下《${target.title}》，随时可重新捡起`, { onUndo: undo });
    },
    [createBookUndo, showGlobalNotice]
  );

  const handleBatchImportBooks = useCallback(
    (newBooks: BookItem[], overwriteUpdates: BookOverwriteUpdate[] = []) => {
      if (newBooks.length === 0 && overwriteUpdates.length === 0) return;
      const now = Date.now();
      const overwriteMap = new Map(overwriteUpdates.map((u) => [u.existingId, u.candidate]));
      const prevBooks = stateRef.current.books;
      const prevBookIds = new Set(prevBooks.map((b) => b.id));
      const importedNewIds = new Set(newBooks.map((b) => b.id));
      const overwrittenBefore = new Map<string, BookItem>();
      for (const update of overwriteUpdates) {
        const prev = prevBooks.find((b) => b.id === update.existingId);
        if (prev) overwrittenBefore.set(prev.id, prev);
      }

      setState((prev) => ({
        ...prev,
        books: [
          ...newBooks,
          ...prev.books.map((b, idx) => {
            const incoming = overwriteMap.get(b.id);
            return incoming ? applyBookOverwrite(b, incoming, now + idx) : b;
          }),
        ],
      }));

      const rollback = () => {
        setState((prev) => ({
          ...prev,
          books: prev.books
            .filter((b) => !(importedNewIds.has(b.id) && !prevBookIds.has(b.id)))
            .map((b) => overwrittenBefore.get(b.id) ?? b),
        }));
        showGlobalNotice('已撤销本次导入，书库恢复为导入前状态', { durationMs: 2400 });
      };

      if (newBooks.length > 0 && overwriteUpdates.length > 0) {
        showGlobalNotice(
          `已新增 ${newBooks.length} 本并覆盖更新 ${overwriteUpdates.length} 本（已保留原阅读进度与笔记）`,
          { undoLabel: '撤销本次导入', onUndo: rollback, durationMs: 6000 }
        );
      } else if (overwriteUpdates.length > 0) {
        showGlobalNotice(`已覆盖更新 ${overwriteUpdates.length} 本书目信息（已保留原阅读进度与笔记）`, {
          undoLabel: '撤销本次导入',
          onUndo: rollback,
          durationMs: 6000,
        });
      } else {
        showGlobalNotice(`已成功导入 ${newBooks.length} 本新书至自由书库`, {
          undoLabel: '撤销本次导入',
          onUndo: rollback,
          durationMs: 6000,
        });
      }
    },
    [showGlobalNotice]
  );

  const handleUpdateBookNote = useCallback((bookId: string, note: string) => {
    const now = Date.now();
    setState((prev) => ({
      ...prev,
      books: prev.books.map((b) =>
        b.id === bookId ? { ...b, personalNote: note || undefined, updatedAt: now } : b
      ),
    }));
  }, []);

  const handleSubmitFeeling = useCallback((book: BookItem, feeling: ReadingFeeling, logIds?: string[]) => {
    const now = Date.now();
    const today = getLocalDateKey();
    const factor = FEELING_FACTOR_MAP[feeling];
    const targetIds = logIds ?? [];
    if (targetIds.length === 0) return;

    setState((prev) => {
      const result = applyFeelingSubmission(prev.logs, prev.feelingHistory, {
        logIds: targetIds,
        mediaType: 'reading',
        feeling,
        factor,
        date: today,
        bookId: book.id,
        bookTitle: book.title,
        bookLexile: book.lexile,
        now,
        recordId: createId('feel'),
      });
      if (result.appliedLogIds.length === 0) return prev;
      return {
        ...prev,
        books: prev.books.map((b) => (b.id === book.id ? { ...b, lastFeeling: feeling, updatedAt: now } : b)),
        logs: result.logs,
        feelingHistory: result.feelingHistory,
      };
    });
  }, []);

  const handleSubmitListeningFeeling = useCallback(
    (resourceId: string | undefined, sourceName: string, feeling: ReadingFeeling, logIds?: string[]) => {
      const now = Date.now();
      const today = getLocalDateKey();
      const factor = FEELING_FACTOR_MAP[feeling];
      const targetIds = logIds ?? [];
      if (targetIds.length === 0) return;

      setState((prev) => {
        const result = applyFeelingSubmission(prev.logs, prev.feelingHistory, {
          logIds: targetIds,
          mediaType: 'listening',
          feeling,
          factor,
          date: today,
          bookId: resourceId ?? 'listening',
          bookTitle: sourceName,
          bookLexile: prev.profile.estimatedLexile,
          now,
          recordId: createId('feel'),
        });
        if (result.appliedLogIds.length === 0) return prev;
        return {
          ...prev,
          logs: result.logs,
          feelingHistory: result.feelingHistory,
        };
      });
    },
    []
  );

  const handleUpdateProfile = useCallback((patch: ProfilePatch, now?: number) => {
    setState((prev) => applyProfilePatch(prev, patch, now));
  }, []);

  const handleAddCustomTopic = useCallback(
    (topic: Omit<CustomTopicDef, 'key' | 'createdAt'>) => {
      const cleanLabel = topic.label.trim();
      if (!cleanLabel) return;
      const now = Date.now();
      const newDef: CustomTopicDef = {
        ...topic,
        key: createId('topic'),
        label: cleanLabel,
        createdAt: now,
      };
      setState((prev) => ({
        ...prev,
        customTopics: [...prev.customTopics, newDef],
      }));
      showGlobalNotice(`已添加自定义标签「${cleanLabel}」，已自动同步至 AI 提示词与书库`);
    },
    [showGlobalNotice]
  );

  const handleDeleteCustomTopic = useCallback(
    (key: string) => {
      const snapshot = createCustomTopicRemovalSnapshot(stateRef.current, key);
      if (!snapshot) return;
      const target = snapshot.topic;
      const affectedCount =
        snapshot.books.length + snapshot.trashedBooks.length + snapshot.audioResources.length;

      setState((prev) => applyCustomTopicRemoval(prev, snapshot));

      const undo = () => {
        setState((prev) => restoreCustomTopicRemoval(prev, snapshot));
        showGlobalNotice(`已撤销删除，标签「${target.label}」及 ${affectedCount} 处引用已恢复`, {
          durationMs: 2400,
        });
      };

      showGlobalNotice(
        affectedCount > 0
          ? `已删除自定义标签「${target.label}」，${affectedCount} 处引用已回退为「通用」`
          : `已删除自定义标签「${target.label}」`,
        { undoLabel: '撤销', onUndo: undo }
      );
    },
    [showGlobalNotice]
  );

  /** 日常 3 秒体感微调通畅与 i+1 区间：只更新个人体感修正 fvrBias，绝不改实考能力锚点 */
  const handleAdjustFvrTargetLexile = useCallback((nextFvrTargetLexile: number) => {
    setState((prev) => {
      const snap = getLanguageAbilitySnapshot(prev);
      const baseFluentMax = snap.abilityLexile - snap.baseAdaptiveOffset;
      const nextBias = Math.max(
        MIN_FVR_BIAS,
        Math.min(MAX_FVR_BIAS, Math.round((nextFvrTargetLexile - baseFluentMax) / 10) * 10)
      );
      const bands = computeReadingBands(snap.abilityLexile, nextBias);
      return {
        ...prev,
        profile: {
          ...prev.profile,
          estimatedLexile: bands.fvrTargetLexile,
          fvrLexileOffset: bands.effectiveOffset,
          fvrBias: bands.fvrBias,
          updatedAt: Date.now(),
        },
      };
    });
  }, []);

  const handleUpdateIeltsConfig = useCallback(
    (patch: Partial<IeltsProfileConfig>) => {
      handleUpdateProfile({ ieltsConfig: patch });
    },
    [handleUpdateProfile]
  );

  const handleSyncDailyGoalFromIelts = useCallback(
    (dailyTotalMin: number) => {
      const { readMin, listenMin } = splitDailyGoalMinutes(dailyTotalMin);
      handleUpdateProfile({
        dailyReadGoalMin: readMin,
        dailyListenGoalMin: listenMin,
      });
      showGlobalNotice(`已更新每日轻目标：阅读 ${readMin}m + 听力 ${listenMin}m`);
    },
    [handleUpdateProfile, showGlobalNotice]
  );

  const handleAddManualWords = useCallback((deltaWords: number) => {
    if (!Number.isFinite(deltaWords) || deltaWords === 0) return;
    setState((prev) => ({
      ...prev,
      profile: {
        ...prev.profile,
        manualWords: Math.max(0, prev.profile.manualWords + Math.round(deltaWords)),
        updatedAt: Date.now(),
      },
    }));
  }, []);

  const handleToggleAcquired = useCallback((bookId: string) => {
    const now = Date.now();
    setState((prev) => ({
      ...prev,
      books: prev.books.map((b) => (b.id === bookId ? { ...b, isAcquired: !b.isAcquired, updatedAt: now } : b)),
    }));
  }, []);

  const handleSaveBook = useCallback(
    (payload: {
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
    }) => {
      const now = Date.now();
      const today = getLocalDateKey();

      if (payload.id) {
        // 编辑表单手动修改进度后清除页码快照，避免重开阅读器被旧页码带走
        const prevBook = stateRef.current.books.find((b) => b.id === payload.id);
        if (prevBook && prevBook.progressPercent !== payload.progressPercent) {
          clearBookPageSnapshots(payload.id);
        }
      }

      setState((prev) => {
        if (payload.id) {
          return {
            ...prev,
            books: prev.books.map((b) => {
              if (b.id !== payload.id) return b;
              const prevCount = getBookCompletedCount(b);
              const explicitCount =
                typeof payload.completedCount === 'number' && Number.isFinite(payload.completedCount)
                  ? Math.max(0, Math.min(99, Math.round(payload.completedCount)))
                  : undefined;
              const nextCompletedCount =
                payload.status === 'done'
                  ? Math.max(1, explicitCount ?? prevCount)
                  : explicitCount !== undefined
                    ? explicitCount
                    : payload.status === 'want' && prevCount <= 1
                      ? 0
                      : prevCount;
              return {
                ...b,
                ...payload,
                completedCount: nextCompletedCount,
                finishedAt: payload.status === 'done' ? b.finishedAt ?? today : nextCompletedCount > 0 ? b.finishedAt : undefined,
                isPinned: payload.status === 'reading' ? b.isPinned : false,
                userEditedMeta: true,
                updatedAt: now,
              };
            }),
          };
        }

        const newBook: BookItem = {
          id: createId('book'),
          title: payload.title,
          author: payload.author?.trim() || undefined,
          exactSearchTitle: payload.exactSearchTitle ?? payload.title,
          series: payload.series,
          stage: payload.stage,
          lexile: payload.lexile,
          lexilePrefix: payload.lexilePrefix,
          lexileLabel: payload.lexileLabel,
          lexileSource: payload.lexileSource,
          topics: payload.topics,
          estimatedWords: payload.estimatedWords,
          recommendedFormat: payload.recommendedFormat,
          highlightZh: payload.highlightZh,
          status: payload.status,
          progressPercent: payload.progressPercent,
          isPinned: payload.status === 'reading',
          isAcquired: payload.isAcquired,
          formatNote: payload.formatNote,
          personalNote: payload.personalNote,
          isCustom: true,
          completedCount:
            payload.status === 'done'
              ? Math.max(1, payload.completedCount ?? 1)
              : Math.max(0, payload.completedCount ?? 0),
          finishedAt: payload.status === 'done' ? today : undefined,
          updatedAt: now,
        };

        return {
          ...prev,
          books: [newBook, ...prev.books],
        };
      });
    },
    []
  );

  const handleRestoreBooks = useCallback(
    (bookIds: string[]) => {
      if (bookIds.length === 0) return;
      const idSet = new Set(bookIds);
      const targets = stateRef.current.trashedBooks.filter((b) => idSet.has(b.id));
      if (targets.length === 0) return;
      const now = Date.now();

      setState((prev) => {
        const existingIds = new Set(prev.books.map((b) => b.id));
        const toRestore = prev.trashedBooks
          .filter((b) => idSet.has(b.id) && !existingIds.has(b.id))
          .map((b, idx) => ({
            ...b,
            trashedAt: undefined,
            updatedAt: now + idx,
          }));
        return {
          ...prev,
          books: [...toRestore, ...prev.books],
          trashedBooks: prev.trashedBooks.filter((b) => !idSet.has(b.id)),
        };
      });

      showGlobalNotice(
        targets.length === 1
          ? `已从垃圾箱找回《${targets[0].title}》`
          : `已从垃圾箱找回 ${targets.length} 本书`,
        { durationMs: 2600 }
      );
    },
    [showGlobalNotice]
  );

  const handleRestoreSeries = useCallback(
    (seriesName: string) => {
      const targets = stateRef.current.trashedBooks.filter((b) => b.series === seriesName);
      if (targets.length === 0) return;
      const idSet = new Set(targets.map((b) => b.id));
      const now = Date.now();

      setState((prev) => {
        const existingIds = new Set(prev.books.map((b) => b.id));
        const toRestore = prev.trashedBooks
          .filter((b) => idSet.has(b.id) && !existingIds.has(b.id))
          .map((b, idx) => ({
            ...b,
            trashedAt: undefined,
            updatedAt: now + idx,
          }));
        return {
          ...prev,
          books: [...toRestore, ...prev.books],
          trashedBooks: prev.trashedBooks.filter((b) => !idSet.has(b.id)),
        };
      });

      showGlobalNotice(`已从垃圾箱找回书单「${seriesName}」（${targets.length} 本）`, { durationMs: 2600 });
    },
    [showGlobalNotice]
  );

  const handlePermanentlyDeleteTrashed = useCallback(
    (bookIds: string[]) => {
      if (bookIds.length === 0) return;
      const idSet = new Set(bookIds);
      const removedCount = stateRef.current.trashedBooks.filter((b) => idSet.has(b.id)).length;
      if (removedCount === 0) return;
      const now = Date.now();

      setState((prev) => {
        const nextTs: Record<string, number> = { ...(prev.bookTombstoneTimestamps ?? {}) };
        for (const id of bookIds) nextTs[id] = now;
        return {
          ...prev,
          trashedBooks: prev.trashedBooks.filter((b) => !idSet.has(b.id)),
          permanentlyDeletedBookIds: Array.from(new Set([...prev.permanentlyDeletedBookIds, ...bookIds])),
          bookTombstoneTimestamps: nextTs,
        };
      });

      showGlobalNotice(`已从回收站彻底删除 ${removedCount} 本书（内置仓库书可随时在「仓库与推荐目录」重装）`, {
        durationMs: 2800,
      });
    },
    [showGlobalNotice]
  );

  const handleBatchUpdateBooks = useCallback(
    (bookIds: string[], patch: Partial<BookItem>) => {
      if (bookIds.length === 0) return;
      const idSet = new Set(bookIds);
      const prevSnapshots = stateRef.current.books
        .filter((b) => idSet.has(b.id))
        .map((b) => ({ ...b, topics: [...b.topics] }));
      if (prevSnapshots.length === 0) return;
      const now = Date.now();
      const today = getLocalDateKey();

      setState((prev) => ({
        ...prev,
        books: prev.books.map((b) => {
          if (!idSet.has(b.id)) return b;
          const nextStatus = patch.status ?? b.status;
          const nextPatch: Partial<BookItem> = {};
          for (const [k, v] of Object.entries(patch)) {
            if (v !== undefined) (nextPatch as Record<string, unknown>)[k] = v;
          }
          return {
            ...b,
            ...nextPatch,
            ...(nextStatus === 'done'
              ? {
                  progressPercent: 100,
                  isPinned: false,
                  finishedAt: b.finishedAt ?? today,
                  completedCount: Math.max(1, getBookCompletedCount(b)),
                }
              : {}),
            ...(nextStatus !== 'reading' && patch.status !== undefined ? { isPinned: false } : {}),
            updatedAt: now,
          };
        }),
      }));

      showGlobalNotice(`已批量更新 ${prevSnapshots.length} 本书`, {
        onUndo: () => {
          const restoreTs = Date.now();
          const snapMap = new Map(prevSnapshots.map((s) => [s.id, s]));
          setState((prev) => ({
            ...prev,
            books: prev.books.map((b) => {
              const old = snapMap.get(b.id);
              return old ? { ...old, updatedAt: restoreTs } : b;
            }),
          }));
          showGlobalNotice('已撤销批量更新', { durationMs: 2200 });
        },
      });
    },
    [showGlobalNotice]
  );

  const handleBatchTrashBooks = useCallback(
    (bookIds: string[]) => {
      if (bookIds.length === 0) return;
      const idSet = new Set(bookIds);
      const targets = stateRef.current.books.filter((b) => idSet.has(b.id));
      if (targets.length === 0) return;
      const snapshots = targets.map((b) => ({ ...b, topics: [...b.topics] }));
      const now = Date.now();

      setState((prev) => ({
        ...prev,
        books: prev.books.filter((b) => !idSet.has(b.id)),
        trashedBooks: [
          ...targets.map((b, idx) => ({
            ...b,
            isPinned: false,
            trashedAt: now,
            updatedAt: now + idx,
          })),
          ...prev.trashedBooks.filter((b) => !idSet.has(b.id)),
        ],
      }));

      showGlobalNotice(`已将 ${targets.length} 本书移出书架（可在回收站找回）`, {
        onUndo: () => {
          const restoreTs = Date.now();
          setState((prev) => {
            const existing = new Set(prev.books.map((b) => b.id));
            const restored = snapshots
              .filter((b) => !existing.has(b.id))
              .map((b, idx) => ({ ...b, trashedAt: undefined, updatedAt: restoreTs + idx }));
            return {
              ...prev,
              books: [...restored, ...prev.books],
              trashedBooks: prev.trashedBooks.filter((b) => !idSet.has(b.id)),
            };
          });
          showGlobalNotice('已撤销移出书架', { durationMs: 2200 });
        },
      });
    },
    [showGlobalNotice]
  );

  const handleReinstallRepoBooks = useCallback(
    (bookIds: string[]) => {
      if (bookIds.length === 0) return;
      const idSet = new Set(bookIds);
      const now = Date.now();
      const seedMap = new Map(SEED_BOOKS.map((b) => [b.id, b]));
      const prevState = stateRef.current;
      const existingIds = new Set(prevState.books.map((b) => b.id));
      const trashedMap = new Map(prevState.trashedBooks.map((b) => [b.id, b]));

      const toAdd: BookItem[] = [];
      let idx = 0;
      for (const id of idSet) {
        if (existingIds.has(id)) continue;
        const fromTrash = trashedMap.get(id);
        if (fromTrash) {
          toAdd.push({ ...fromTrash, trashedAt: undefined, updatedAt: now + idx });
          idx += 1;
          continue;
        }
        const seed = seedMap.get(id);
        if (seed) {
          toAdd.push({ ...seed, topics: [...seed.topics], updatedAt: now + idx });
          idx += 1;
        }
      }
      if (toAdd.length === 0) return;
      const addedIds = new Set(toAdd.map((b) => b.id));

      setState((prev) => {
        const nextTs: Record<string, number> = { ...(prev.bookTombstoneTimestamps ?? {}) };
        for (const id of addedIds) delete nextTs[id];
        return {
          ...prev,
          books: [...toAdd, ...prev.books],
          trashedBooks: prev.trashedBooks.filter((b) => !addedIds.has(b.id)),
          permanentlyDeletedBookIds: prev.permanentlyDeletedBookIds.filter((id) => !addedIds.has(id)),
          bookTombstoneTimestamps: nextTs,
        };
      });

      showGlobalNotice(`已将 ${toAdd.length} 本书重新加载回自由书库`, {
        onUndo: () => {
          setState((prev) => ({
            ...prev,
            books: prev.books.filter((b) => !addedIds.has(b.id)),
            trashedBooks: prevState.trashedBooks,
            permanentlyDeletedBookIds: prevState.permanentlyDeletedBookIds,
            bookTombstoneTimestamps: prevState.bookTombstoneTimestamps,
          }));
          showGlobalNotice('已撤销重装', { durationMs: 2200 });
        },
      });
    },
    [showGlobalNotice]
  );

  const handleUpdateBookCloudMedia = useCallback(
    (
      bookId: string,
      patch: { cloudPdf?: BookCloudPdfMeta | null; cloudAudio?: BookCloudAudioMeta | null }
    ) => {
      const now = Date.now();
      setState((prev) => ({
        ...prev,
        books: prev.books.map((b) => {
          if (b.id !== bookId) return b;
          const next: BookItem = { ...b, updatedAt: now };
          if ('cloudPdf' in patch) {
            next.cloudPdf = patch.cloudPdf ?? undefined;
            if (patch.cloudPdf) next.isAcquired = true;
          }
          if ('cloudAudio' in patch) {
            next.cloudAudio = patch.cloudAudio ?? undefined;
          }
          return next;
        }),
      }));
    },
    []
  );

  const handleAddAudioResource = useCallback(
    (payload: {
      name: string;
      stage: Stage;
      type: AudioResource['type'];
      topics: TopicKey[];
      description: string;
      url?: string;
    }) => {
      const newRes: AudioResource = {
        id: createId('audio'),
        ...payload,
        isCustom: true,
        updatedAt: Date.now(),
      };
      setState((prev) => ({
        ...prev,
        audioResources: [...prev.audioResources, newRes],
      }));
    },
    []
  );

  const handleDeleteCustomAudio = useCallback((id: string) => {
    setState((prev) => ({
      ...prev,
      audioResources: prev.audioResources.filter((a) => !(a.id === id && a.isCustom)),
    }));
  }, []);

  const handleDeleteLog = useCallback(
    (logId: string, options?: { silent?: boolean }) => {
      const snapshot = captureDeletedLog(stateRef.current, logId);
      if (!snapshot) return;
      setState((prev) => removeLogWithSnapshot(prev, logId).state);

      if (options?.silent) return;

      const title = snapshot.log.titleSnapshot ?? (snapshot.log.type === 'reading' ? '英文阅读' : '有声输入');
      const kind = snapshot.log.type === 'reading' ? '阅读' : '听力';
      showGlobalNotice(
        `已删除听读记录：${title} · -${snapshot.log.durationMinutes}m ${kind}`,
        {
          undoLabel: '撤销',
          onUndo: () => {
            setState((prev) => restoreLogFromSnapshot(prev, snapshot));
            showGlobalNotice('已恢复该条听读记录', { durationMs: 2200 });
          },
        }
      );
    },
    [showGlobalNotice]
  );

  const handleImportState = useCallback(
    (nextState: LexiScopeState) => {
      const snapshot = stateRef.current;
      const willAutoSync = Boolean(accountSnapshot.user);
      setState(nextState);
      if (willAutoSync) {
        void syncNow(nextState);
      }

      const undo = () => {
        setState(snapshot);
        if (willAutoSync) {
          void syncNow(snapshot);
          showGlobalNotice('已撤销恢复，本机回到恢复前数据；云端已受上次恢复影响，正在重新合并同步', {
            durationMs: 3200,
          });
        } else {
          showGlobalNotice('已撤销恢复，本机回到恢复前数据', { durationMs: 2400 });
        }
      };

      showGlobalNotice(
        `已恢复备份：${nextState.books.length} 本书 · ${nextState.logs.length} 条听读记录${
          willAutoSync ? '（已开启账号同步，正在同步到账号；撤销仅恢复本机）' : '（撤销仅恢复本机快照）'
        }`,
        { undoLabel: '撤销恢复', onUndo: undo }
      );
    },
    [accountSnapshot.user, showGlobalNotice, syncNow]
  );

  const readerBook = readerBookId ? state.books.find((b) => b.id === readerBookId) ?? null : null;

  return (
    <LocalAudioProvider>
      <NavShell
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        onLocateTrack={handleLocateLocalTrack}
        theme={state.profile.theme}
        onCycleTheme={handleCycleTheme}
        account={accountSnapshot}
        isSyncing={isSyncing}
        todayTotalMinutes={todayMinutes.total}
        readingCount={activeReadingBooks.length}
        currentBook={activeReadingBooks[0] ?? null}
        onOpenCommandPalette={openCommandPalette}
        onOpenSettings={() => openSettingsModal('calibration')}
      >
        <div key={`${activeTab}:${currentAccountId ?? 'guest'}`} className="view-enter">
          {activeTab === 'today' && (
            <TodayView
              state={state}
              onStartReading={handleStartReading}
              onOpenReader={handleOpenReader}
              onPinBook={handlePinBook}
              onUpdateProgress={handleUpdateProgress}
              onLogReading={handleLogReading}
              onLogListening={handleLogListening}
              onDeleteLog={handleDeleteLog}
              onMarkDone={handleMarkDone}
              onDropBook={handleDropBook}
              onReturnToWant={handleReturnToWant}
              onCancelReread={handleCancelReread}
              onSubmitFeeling={handleSubmitFeeling}
              onSubmitListeningFeeling={handleSubmitListeningFeeling}
              onUpdateLexile={handleAdjustFvrTargetLexile}
              onNavigate={setActiveTab}
              onOpenListeningTarget={handleOpenListeningTarget}
            />
          )}

          {activeTab === 'library' && (
            libraryManagerOpen ? (
              <LibraryManagerView
                state={state}
                isLoggedIn={Boolean(accountSnapshot.user)}
                onBack={() => setLibraryManagerOpen(false)}
                onBatchUpdateBooks={handleBatchUpdateBooks}
                onBatchTrashBooks={handleBatchTrashBooks}
                onRestoreBooks={handleRestoreBooks}
                onRestoreSeries={handleRestoreSeries}
                onPermanentlyDeleteTrashed={handlePermanentlyDeleteTrashed}
                onReinstallRepoBooks={handleReinstallRepoBooks}
                onUpdateBookCloudMedia={handleUpdateBookCloudMedia}
                onNotify={showGlobalNotice}
              />
            ) : (
              <LibraryView
                state={state}
                accountId={currentAccountId}
                isLoggedIn={Boolean(accountSnapshot.user)}
                onStartReading={handleStartReading}
                onOpenReader={handleOpenReader}
                focusBookId={libraryFocusBookId}
                onFocusBookHandled={handleLibraryFocusHandled}
                onDecrementCompleted={handleDecrementCompletedCount}
                onRevertDone={handleRevertDone}
                onReturnToWant={handleReturnToWant}
                onCancelReread={handleCancelReread}
                onToggleAcquired={handleToggleAcquired}
                onMarkDone={handleMarkDone}
                onDropBook={handleDropBook}
                onUpdateNote={handleUpdateBookNote}
                onSaveBook={handleSaveBook}
                onBatchImportBooks={handleBatchImportBooks}
                onUpdateBookCloudMedia={handleUpdateBookCloudMedia}
                onOpenManager={() => setLibraryManagerOpen(true)}
                onOpenPromptConfig={() => openSettingsModal('ai')}
                onNotify={showGlobalNotice}
              />
            )
          )}

          {activeTab === 'audio' && (
            <AudioView
              state={state}
              onLogListening={handleLogListening}
              onSubmitListeningFeeling={handleSubmitListeningFeeling}
              onDeleteLog={handleDeleteLog}
              onAddAudioResource={handleAddAudioResource}
              onDeleteCustomAudio={handleDeleteCustomAudio}
              onOpenReader={handleOpenReader}
              focusTarget={audioFocusTarget}
              onFocusHandled={handleAudioFocusHandled}
            />
          )}

          {activeTab === 'progress' && (
            <ProgressView
              state={state}
              onOpenCalibration={() => openSettingsModal('calibration')}
              onAddManualWords={handleAddManualWords}
              onDeleteLog={handleDeleteLog}
              onUpdateIeltsConfig={handleUpdateIeltsConfig}
              onSyncDailyGoal={handleSyncDailyGoalFromIelts}
            />
          )}
        </div>
      </NavShell>

      <CommandPalette
        open={cmdOpen}
        state={state}
        onClose={() => setCmdOpen(false)}
        onLogReading={handleLogReading}
        onLogListening={handleLogListening}
        onDeleteLog={handleDeleteLog}
        onStartReading={handleStartReading}
        onOpenReader={handleOpenReader}
        onOpenBookDetail={handleOpenBookDetail}
        onOpenListeningTarget={handleOpenListeningTarget}
        onCycleTheme={handleCycleTheme}
        onOpenSettings={openSettingsModal}
        onNotify={showGlobalNotice}
      />

      <SettingsHubDialog
        open={settingsOpen}
        initialTab={settingsTab}
        state={state}
        account={accountSnapshot}
        isSyncing={isSyncing}
        onClose={() => setSettingsOpen(false)}
        onUpdateProfile={handleUpdateProfile}
        onAddCustomTopic={handleAddCustomTopic}
        onDeleteCustomTopic={handleDeleteCustomTopic}
        onLogin={loginWithAccount}
        onRegister={registerWithAccount}
        onLogout={logoutFromAccount}
        onSyncNow={syncNow}
        onImportState={handleImportState}
        onOpenLibraryManager={() => {
          setSettingsOpen(false);
          setActiveTab('library');
          setLibraryManagerOpen(true);
        }}
      />

      {readerBook && (
        <BookReader
          key={readerBook.id}
          book={readerBook}
          onClose={() => setReaderBookId(null)}
          onUpdateProgress={handleUpdateProgress}
          onLogReading={handleLogReading}
          onLogListening={handleLogListening}
          onSubmitFeeling={handleSubmitFeeling}
          onSubmitListeningFeeling={handleSubmitListeningFeeling}
          onMarkDone={handleMarkDone}
          onNotify={showGlobalNotice}
        />
      )}

    </LocalAudioProvider>
  );
}

export default App;
