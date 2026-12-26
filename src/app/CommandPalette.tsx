import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  BookMarked,
  BookOpen,
  Clock,
  Cloud,
  Headphones,
  RotateCcw,
  Search,
  SunMoon,
} from 'lucide-react';
import { formatBookLexile } from '@/data/rulesAndMilestones';
import {
  getCommandPaletteBookActionLabel,
  resolveBookMediaAvailability,
  resolveBookPrimaryAction,
  resolveListeningTarget,
  type ListeningFocusTarget,
} from '@/lib/domain/bookActions';
import { getLocalDateKey } from '@/lib/utils/dateUtils';
import { closeDialogWithMotion, prepareDialogOpen } from '@/lib/utils/dialogMotion';
import { getLocalAudioTracks, useLibraryManifest } from '@/lib/library/libraryManifest';
import { useLocalMediaIndex } from '@/lib/media/localPdfStore';
import { documentHasOpenDialog } from '@/lib/utils/modalLayer';
import { getActiveReadingBooks, recommendNextBook } from '@/lib/domain/metrics';
import type { BookItem, LexiScopeState } from '@/types/lexiscope';
import type { SettingsTab } from '@/features/settings/SettingsHubDialog';

interface CommandItem {
  id: string;
  group: '快捷行动' | '科普书单' | '有声频道';
  label: string;
  hint?: string;
  icon: typeof Clock;
  accent?: string;
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  state: LexiScopeState;
  onClose: () => void;
  onLogReading: (book: BookItem, minutes: number) => string;
  onLogListening: (resourceId: string | undefined, title: string, minutes: number) => string;
  onDeleteLog: (logId: string, options?: { silent?: boolean }) => void;
  onStartReading: (bookId: string) => void;
  onOpenReader: (bookId: string) => void;
  onOpenBookDetail: (bookId: string) => void;
  onOpenListeningTarget: (target: ListeningFocusTarget) => void;
  onCycleTheme: () => void;
  onOpenSettings: (tab: SettingsTab) => void;
  onNotify: (msg: string, options?: { undoLabel?: string; onUndo?: () => void; durationMs?: number }) => void;
}

/**
 * 全局 ⌘K 命令面板（基于原生 <dialog>）：
 * 零输入时直达高频记时/撤回/铁律/同步；输入关键词时实时搜书开读或搜频道记听力。
 */
export function CommandPalette({
  open,
  state,
  onClose,
  onLogReading,
  onLogListening,
  onDeleteLog,
  onStartReading,
  onOpenReader,
  onOpenBookDetail,
  onOpenListeningTarget,
  onCycleTheme,
  onOpenSettings,
  onNotify,
}: CommandPaletteProps) {
  const { manifest } = useLibraryManifest();
  const { items: localMediaItems } = useLocalMediaIndex();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const optionRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const lastNavMethodRef = useRef<'keyboard' | 'pointer'>('pointer');
  const pressedOutsideRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const listboxId = useId();
  const optionIdPrefix = useId();

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const todayKey = getLocalDateKey();
  const activeBook = useMemo(() => getActiveReadingBooks(state.books)[0] ?? null, [state.books]);
  const fallbackBook = useMemo(
    () => activeBook ?? recommendNextBook(state.books, state.profile.estimatedLexile),
    [activeBook, state.books, state.profile.estimatedLexile]
  );
  const localAudioTracks = useMemo(() => getLocalAudioTracks(manifest), [manifest]);
  const listeningTarget = useMemo(
    () =>
      resolveListeningTarget(fallbackBook, state.audioResources, localAudioTracks, {
        estimatedLexile: state.profile.estimatedLexile,
        customTopics: state.customTopics,
      }),
    [fallbackBook, state.audioResources, localAudioTracks, state.profile.estimatedLexile, state.customTopics]
  );
  const latestTodayLog = useMemo(
    () => state.logs.find((l) => l.date === todayKey) ?? null,
    [state.logs, todayKey]
  );

  const notifyLogUndo = useCallback(
    (message: string, logId: string) => {
      onNotify(message, {
        undoLabel: '撤销',
        onUndo: () => {
          onDeleteLog(logId, { silent: true });
          onNotify('已撤销该笔听读记录', { durationMs: 2200 });
        },
      });
    },
    [onDeleteLog, onNotify]
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      if (documentHasOpenDialog(document, dialog)) {
        onCloseRef.current();
        return;
      }
      setQuery('');
      setActiveIndex(0);
      prepareDialogOpen(dialog);
      dialog.showModal();
      window.setTimeout(() => inputRef.current?.focus(), 20);
    } else if (!open && dialog.open) {
      void closeDialogWithMotion(dialog);
    }
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleCancel = (e: Event) => {
      e.preventDefault();
      void closeDialogWithMotion(dialog);
    };
    const handleClose = () => {
      dialog.returnValue = '';
      dialog.removeAttribute('data-closing');
      onClose();
    };
    dialog.addEventListener('cancel', handleCancel);
    dialog.addEventListener('close', handleClose);
    return () => {
      dialog.removeEventListener('cancel', handleCancel);
      dialog.removeEventListener('close', handleClose);
    };
  }, [onClose]);

  const items = useMemo<CommandItem[]>(() => {
    const q = query.trim().toLowerCase();
    const list: CommandItem[] = [];

    // 1. 高频快捷行动
    const quickActions: CommandItem[] = [];
    if (fallbackBook) {
      quickActions.push(
        {
          id: 'act-read-20',
          group: '快捷行动',
          label: `记录阅读 +20m · ${fallbackBook.title}`,
          hint: activeBook ? '当前在读' : '自动开读并记录',
          icon: Clock,
          accent: 'var(--accent-gold)',
          run: () => {
            if (!activeBook) onStartReading(fallbackBook.id);
            const logId = onLogReading(fallbackBook, 20);
            notifyLogUndo(`已记录阅读 +20m（${fallbackBook.title}）`, logId);
          },
        },
        {
          id: 'act-read-10',
          group: '快捷行动',
          label: `记录阅读 +10m · ${fallbackBook.title}`,
          hint: '碎片阅读入账',
          icon: Clock,
          accent: 'var(--accent-gold)',
          run: () => {
            if (!activeBook) onStartReading(fallbackBook.id);
            const logId = onLogReading(fallbackBook, 10);
            notifyLogUndo(`已记录阅读 +10m（${fallbackBook.title}）`, logId);
          },
        }
      );
    }

    if (listeningTarget) {
      if (listeningTarget.tab === 'local') {
        quickActions.push({
          id: 'act-listen-local-target',
          group: '快捷行动',
          label: `去听配套音频 · ${listeningTarget.name}`,
          hint: '当前书内置配套',
          icon: Headphones,
          accent: 'var(--accent-ocean)',
          run: () => onOpenListeningTarget({ tab: 'local', id: listeningTarget.id }),
        });
      }
      quickActions.push({
        id: 'act-listen-10',
        group: '快捷行动',
        label: `+10m 手动补记听力 · ${listeningTarget.name}`,
        hint: listeningTarget.tab === 'local' ? '当前书内置配套（手动补记）' : '配对有声输入（手动补记）',
        icon: Headphones,
        accent: 'var(--accent-ocean)',
        run: () => {
          const logId = onLogListening(listeningTarget.resourceId, listeningTarget.name, 10);
          notifyLogUndo(`已记录听力 +10m（${listeningTarget.name}）`, logId);
        },
      });
    }

    if (latestTodayLog) {
      const latestLogTitle =
        latestTodayLog.titleSnapshot ?? (latestTodayLog.type === 'reading' ? '英文阅读' : '有声输入');
      quickActions.push({
        id: 'act-undo-latest',
        group: '快捷行动',
        label: `撤回今日上一笔（-${latestTodayLog.durationMinutes}m ${latestTodayLog.type === 'reading' ? '阅读' : '听力'}）`,
        hint: `${latestLogTitle} · 可撤销删除`,
        icon: RotateCcw,
        accent: 'var(--accent-rose)',
        run: () => {
          // 删除由 App 统一给出「撤销」提示，可恢复原索引与同步墓碑
          onDeleteLog(latestTodayLog.id);
        },
      });
    }

    quickActions.push(
      {
        id: 'act-rules',
        group: '快捷行动',
        label: '查看防破戒心流铁律 & Mac 词典配置',
        hint: '设置与指南',
        icon: BookMarked,
        run: () => onOpenSettings('rules'),
      },
      {
        id: 'act-sync',
        group: '快捷行动',
        label: '打开账号同步与本地 JSON 备份',
        hint: '账号实时同步',
        icon: Cloud,
        run: () => onOpenSettings('sync'),
      },
      {
        id: 'act-theme',
        group: '快捷行动',
        label: '切换外观主题（浅色纸感 / 深色暗室 / 跟随系统）',
        hint: '外观',
        icon: SunMoon,
        run: () => {
          onCycleTheme();
          onNotify('已切换界面外观');
        },
      }
    );

    if (!q) {
      list.push(...quickActions);
    } else {
      list.push(
        ...quickActions.filter((a) => `${a.label} ${a.hint ?? ''}`.toLowerCase().includes(q))
      );

      // 2. 搜索科普书单
      const matchedBooks = state.books
        .filter((b) =>
          `${b.title} ${b.series} ${b.highlightZh ?? ''} ${formatBookLexile(b)}`.toLowerCase().includes(q)
        )
        .slice(0, 6);

      for (const book of matchedBooks) {
        const hasPdf = resolveBookMediaAvailability(book, manifest, localMediaItems).localPdf;
        const action = resolveBookPrimaryAction(book, hasPdf);
        const actionLabel = getCommandPaletteBookActionLabel(action);
        list.push({
          id: `book-${book.id}`,
          group: '科普书单',
          label: book.title,
          hint: `${book.series} · ${formatBookLexile(book)} · ${actionLabel}`,
          icon: BookOpen,
          accent: 'var(--accent-gold)',
          run: () => {
            if (action.isStatic) {
              onOpenBookDetail(book.id);
              return;
            }
            if (action.opensReader) onOpenReader(book.id);
            else onStartReading(book.id);
          },
        });
      }

      // 3. 搜索有声频道：内置配套音频优先，合并外部频道
      const matchedLocal = localAudioTracks
        .filter((track) => {
          const paired = track.bookId ? state.books.find((b) => b.id === track.bookId) : null;
          return `${track.title} ${paired?.title ?? ''} ${paired?.series ?? ''} ${track.level}`
            .toLowerCase()
            .includes(q);
        })
        .slice(0, 6);

      for (const track of matchedLocal) {
        const pairedBook = track.bookId ? state.books.find((b) => b.id === track.bookId) : null;
        list.push({
          id: `local-audio-${track.id}`,
          group: '有声频道',
          label: `去听配套音频 · ${track.title}`,
          hint: `${pairedBook ? `《${pairedBook.title}》` : '内置音频'} · ${track.level}`,
          icon: Headphones,
          accent: 'var(--accent-ocean)',
          run: () => onOpenListeningTarget({ tab: 'local', id: track.id }),
        });
      }

      const matchedAudio = state.audioResources
        .filter((a) => `${a.name} ${a.description}`.toLowerCase().includes(q))
        .slice(0, 4);

      for (const res of matchedAudio) {
        list.push({
          id: `audio-${res.id}`,
          group: '有声频道',
          label: `+10m 手动记听力 · ${res.name}`,
          hint: `外部频道 · Stage ${res.stage}`,
          icon: Headphones,
          accent: 'var(--accent-ocean)',
          run: () => {
            const logId = onLogListening(res.id, res.name, 10);
            notifyLogUndo(`已记录听力 +10m（${res.name}）`, logId);
          },
        });
      }
    }

    return list;
  }, [
    query,
    fallbackBook,
    activeBook,
    listeningTarget,
    localAudioTracks,
    latestTodayLog,
    state.books,
    state.audioResources,
    state.customTopics,
    manifest,
    localMediaItems,
    notifyLogUndo,
    onStartReading,
    onOpenReader,
    onOpenBookDetail,
    onOpenListeningTarget,
    onLogReading,
    onLogListening,
    onDeleteLog,
    onOpenSettings,
    onCycleTheme,
    onNotify,
  ]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (items.length === 0) return;
    if (activeIndex >= items.length) {
      setActiveIndex(0);
      return;
    }
    if (lastNavMethodRef.current !== 'keyboard') return;
    const active = items[activeIndex];
    if (active) {
      optionRefs.current.get(active.id)?.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex, items]);

  const activeItem = items[activeIndex];
  const activeOptionId = activeItem ? `${optionIdPrefix}-${activeItem.id}` : undefined;

  const executeItem = (item: CommandItem | undefined) => {
    if (!item) return;
    void closeDialogWithMotion(dialogRef.current);
    item.run();
  };

  const isOutside = (clientX: number, clientY: number) => {
    const dialog = dialogRef.current;
    if (!dialog) return false;
    const rect = dialog.getBoundingClientRect();
    return clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom;
  };

  return (
    <dialog
      ref={dialogRef}
      className="lexi-dialog"
      aria-label="快捷命令与全局搜索"
      {...({ closedby: 'any' } as Record<string, string>)}
      onPointerDown={(e) => {
        if (!('closedBy' in HTMLDialogElement.prototype)) {
          pressedOutsideRef.current = isOutside(e.clientX, e.clientY);
        }
      }}
      onPointerUp={(e) => {
        if (!('closedBy' in HTMLDialogElement.prototype)) {
          if (pressedOutsideRef.current && isOutside(e.clientX, e.clientY)) {
            void closeDialogWithMotion(dialogRef.current);
          }
          pressedOutsideRef.current = false;
        }
      }}
    >
      {/* 搜索输入头 */}
      <div
        className="flex items-center gap-3 px-4 py-3.5 border-b"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <Search className="w-4 h-4 shrink-0" style={{ color: 'var(--text-tertiary)' }} aria-hidden="true" />
        <input
          ref={inputRef}
          type="text"
          name="command-search"
          autoComplete="off"
          spellCheck={false}
          role="combobox"
          aria-label="搜索书目、有声频道或快捷指令"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={listboxId}
          aria-activedescendant={activeOptionId}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              lastNavMethodRef.current = 'keyboard';
              setActiveIndex((prev) => (items.length > 0 ? (prev + 1) % items.length : 0));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              lastNavMethodRef.current = 'keyboard';
              setActiveIndex((prev) => (items.length > 0 ? (prev - 1 + items.length) % items.length : 0));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              executeItem(items[activeIndex]);
            }
          }}
          placeholder="输入书名、频道名，或直接选快捷记时…"
          className="flex-1 bg-transparent text-sm rounded-lg px-1.5 py-0.5"
        />
        <kbd
          className="font-mono-num text-[10px] px-1.5 py-0.5 rounded border shrink-0"
          style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-tertiary)' }}
        >
          ESC
        </kbd>
      </div>

      {/* 命令结果列表 */}
      <div
        id={listboxId}
        role="listbox"
        aria-label="命令与搜索结果"
        className="p-2 max-h-[60dvh] overflow-y-auto overscroll-contain space-y-0.5"
      >
        {items.length === 0 ? (
          <div className="py-10 text-center text-xs" style={{ color: 'var(--text-tertiary)' }}>
            没有找到匹配的命令或书目
          </div>
        ) : (
          items.map((item, idx) => {
            const Icon = item.icon;
            const selected = idx === activeIndex;
            const prevGroup = idx > 0 ? items[idx - 1].group : null;
            const showGroup = item.group !== prevGroup;
            const optionId = `${optionIdPrefix}-${item.id}`;

            return (
              <div key={item.id} role="presentation">
                {showGroup && (
                  <div
                    role="presentation"
                    className="px-3 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-wider"
                    style={{ color: 'var(--text-tertiary)' }}
                  >
                    {item.group}
                  </div>
                )}
                <button
                  ref={(el) => {
                    if (el) optionRefs.current.set(item.id, el);
                    else optionRefs.current.delete(item.id);
                  }}
                  id={optionId}
                  type="button"
                  role="option"
                  tabIndex={-1}
                  aria-selected={selected}
                  onMouseEnter={() => {
                    lastNavMethodRef.current = 'pointer';
                    setActiveIndex(idx);
                  }}
                  onClick={() => executeItem(item)}
                  className="w-full px-3 py-2.5 rounded-xl flex items-center justify-between gap-3 text-left transition-colors cursor-pointer"
                  style={{
                    backgroundColor: selected ? 'var(--bg-subtle)' : 'transparent',
                  }}
                >
                  <span className="inline-flex items-center gap-2.5 min-w-0">
                    <Icon
                      className="w-4 h-4 shrink-0"
                      style={{ color: item.accent ?? 'var(--text-secondary)' }}
                    />
                    <span className="text-sm font-medium truncate">{item.label}</span>
                  </span>
                  {item.hint && (
                    <span className="text-[11px] shrink-0 max-w-[160px] truncate" style={{ color: 'var(--text-tertiary)' }}>
                      {item.hint}
                    </span>
                  )}
                </button>
              </div>
            );
          })
        )}
      </div>

      {/* 极简键盘底部提示 */}
      <div
        className="px-4 py-2 border-t flex items-center justify-between text-[11px]"
        style={{
          borderColor: 'var(--border-hairline)',
          backgroundColor: 'var(--bg-subtle)',
          color: 'var(--text-tertiary)',
        }}
      >
        <span>↑↓ 选择 · Enter 执行</span>
        <span>随时按 ⌘K 呼出</span>
      </div>
    </dialog>
  );
}
