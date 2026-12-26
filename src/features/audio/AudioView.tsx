import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Headphones,
  Mic,
  PlayCircle,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useLocalAudioActions, useSuppressMiniPlayer } from './LocalAudioProvider';
import { FEELING_FACTOR_MAP, getAllTopics, getTopicMeta } from '@/data/rulesAndMilestones';
import { useFeedback } from '@/shared/feedback/FeedbackProvider';
import {
  resolveBookMediaAvailability,
  resolveBookPrimaryAction,
  resolveListeningTarget,
  toLocalAudioDisplayName,
  toLocalAudioResourceId,
  type ListeningFocusTarget,
} from '@/lib/domain/bookActions';
import { getLocalDateKey } from '@/lib/utils/dateUtils';
import {
  getLocalAudioTracks,
  retryLibraryManifestLoad,
  useLibraryManifest,
  type LibraryAudioTrack,
} from '@/lib/library/libraryManifest';
import { useLocalMediaIndex } from '@/lib/media/localPdfStore';
import { getActiveReadingBooks, getLanguageAbilitySnapshot, getTodayMinutes } from '@/lib/domain/metrics';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import type { AudioResource, LexiScopeState, ReadingFeeling, Stage, TopicKey } from '@/types/lexiscope';
import { ListeningFeelingBar } from '@/shared/components/FeelingFeedbackBar';
import { LocalAudioPlayer } from './LocalAudioPlayer';
import { NativeDialog } from '@/shared/components/NativeDialog';

interface AudioViewProps {
  state: LexiScopeState;
  onLogListening: (resourceId: string | undefined, title: string, minutes: number) => string;
  onSubmitListeningFeeling: (
    resourceId: string | undefined,
    sourceName: string,
    feeling: ReadingFeeling,
    logIds?: string[]
  ) => void;
  onDeleteLog: (logId: string, options?: { silent?: boolean }) => void;
  onAddAudioResource: (payload: {
    name: string;
    stage: Stage;
    type: AudioResource['type'];
    topics: TopicKey[];
    description: string;
    url?: string;
  }) => void;
  onDeleteCustomAudio: (id: string) => void;
  onOpenReader?: (bookId: string) => void;
  focusTarget?: ListeningFocusTarget | null;
  onFocusHandled?: () => void;
}

const LOCAL_AUDIO_GROUPS = [
  { key: 'PRE', label: 'Pre-Reader · 启蒙跟读' },
  { key: 'L1', label: 'Level 1 · 热身听读' },
  { key: 'L2', label: 'Level 2 · 图鉴听读' },
  { key: 'L3', label: 'Level 3 · 进阶听读' },
  { key: 'EXTRA', label: '独立音频 · 无原书' },
] as const;

function getLocalAudioGroupKey(track: LibraryAudioTrack): string {
  return track.bookId === null ? 'EXTRA' : track.level;
}

function formatTrackLevel(level: LibraryAudioTrack['level']): string {
  return level === 'PRE' ? 'Pre-Reader' : `Level ${level.slice(1)}`;
}

function isCoarsePointer(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(pointer: coarse)').matches
    : false;
}

const TYPE_META: Record<AudioResource['type'], { label: string; icon: typeof Headphones; bg: string; fg: string }> = {
  video: { label: '科普视频', icon: PlayCircle, bg: 'linear-gradient(145deg, #b54b2a 0%, #7c2d1b 100%)', fg: '#fde68a' },
  podcast: { label: '趣味播客', icon: Mic, bg: 'linear-gradient(145deg, #1d4c3b 0%, #123328 100%)', fg: '#a7f3d0' },
  audiobook: { label: '原版有声书', icon: Headphones, bg: 'linear-gradient(145deg, #0b4e66 0%, #0d2f40 100%)', fg: '#7dd3fc' },
};

/**
 * 与「自由书库」保持一致的 Apple Inset Grouped 列表 + 桌面端右栏详情架构：
 * - 单行紧凑页头，搜索与来源分段一体化融入顶栏
 * - 外部频道与内置音频均收纳进 `.apple-grouped-card` + `.apple-grouped-list`
 * - 内置音频视图自动抑制全局迷你播放器并隐藏播放器重复标题，消除重复展示
 */
export function AudioView({
  state,
  onLogListening,
  onSubmitListeningFeeling,
  onDeleteLog,
  onAddAudioResource,
  onDeleteCustomAudio,
  onOpenReader,
  focusTarget,
  onFocusHandled,
}: AudioViewProps) {
  const { notify } = useFeedback();
  const { getActiveTrackId } = useLocalAudioActions();
  const isDesktop = useMediaQuery('(min-width: 1024px)');
  const [stageFilter, setStageFilter] = useState<'all' | Stage>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [audioSourceTab, setAudioSourceTab] = useState<'external' | 'local'>('external');
  const [selectedLocalId, setSelectedLocalId] = useState<string | null>(null);
  const [localQuery, setLocalQuery] = useState('');
  const [onlyPaired, setOnlyPaired] = useState(false);
  const [expandedLocalGroups, setExpandedLocalGroups] = useState<Set<string> | null>(null);
  const didInitialSelectRef = useRef(false);
  const { status: manifestStatus, manifest } = useLibraryManifest();
  const { items: localMediaItems } = useLocalMediaIndex();
  const [addOpen, setAddOpen] = useState(false);
  const [name, setName] = useState('');
  const [stage, setStage] = useState<Stage>(1);
  const [type, setType] = useState<AudioResource['type']>('podcast');
  const [topics, setTopics] = useState<TopicKey[]>(['science']);
  const [description, setDescription] = useState('');
  const [url, setUrl] = useState('');
  const [lastLoggedMeta, setLastLoggedMeta] = useState<{
    logId: string;
    resourceId: string;
    name: string;
    feeling?: ReadingFeeling;
  } | null>(null);

  // 停留在内置音频视图时自动隐藏全局迷你播放器，切回其他页或外部频道自动恢复
  useSuppressMiniPlayer(audioSourceTab === 'local');

  const todayKey = getLocalDateKey();
  const todayMinutes = useMemo(() => getTodayMinutes(state.logs, todayKey), [state.logs, todayKey]);
  const ability = useMemo(() => getLanguageAbilitySnapshot(state), [state]);
  const activeBook = useMemo(() => getActiveReadingBooks(state.books)[0] ?? null, [state.books]);
  const localTracks = useMemo(() => getLocalAudioTracks(manifest), [manifest]);
  const listeningTarget = useMemo(
    () =>
      resolveListeningTarget(activeBook, state.audioResources, localTracks, {
        estimatedLexile: ability.fvrTargetLexile,
        customTopics: state.customTopics,
      }),
    [activeBook, state.audioResources, localTracks, ability.fvrTargetLexile, state.customTopics]
  );

  const booksById = useMemo(
    () => new Map(state.books.map((book) => [book.id, book])),
    [state.books]
  );

  const todayMinutesBySource = useMemo(() => {
    const map = new Map<string, number>();
    for (const log of state.logs) {
      if (log.date === todayKey && log.type === 'listening' && log.bookOrResourceId) {
        map.set(log.bookOrResourceId, (map.get(log.bookOrResourceId) ?? 0) + log.durationMinutes);
      }
    }
    return map;
  }, [state.logs, todayKey]);

  // 将配对有声源自然置顶在列表首位（仅在统一首选目标为外部频道时）
  const visibleItems = useMemo(() => {
    const base =
      stageFilter === 'all'
        ? state.audioResources
        : state.audioResources.filter((r) => r.stage === stageFilter);

    if (!listeningTarget || listeningTarget.tab !== 'external') return base;
    return [...base].sort((a, b) => {
      if (a.id === listeningTarget.id) return -1;
      if (b.id === listeningTarget.id) return 1;
      return 0;
    });
  }, [state.audioResources, stageFilter, listeningTarget]);

  useEffect(() => {
    if (visibleItems.length === 0) {
      setSelectedId(null);
      return;
    }
    if (!selectedId || !visibleItems.some((item) => item.id === selectedId)) {
      setSelectedId(visibleItems[0].id);
    }
  }, [visibleItems, selectedId]);

  const selectedItem = visibleItems.find((i) => i.id === selectedId) ?? visibleItems[0] ?? null;

  const currentBookLocalTrack = useMemo(
    () => (activeBook ? localTracks.find((track) => track.bookId === activeBook.id) ?? null : null),
    [activeBook, localTracks]
  );
  const onlyPairedLabel = currentBookLocalTrack ? '只看当前书配套' : '只看含原书';

  const filteredLocalTracks = useMemo(() => {
    const q = localQuery.trim().toLowerCase();
    return localTracks.filter((track) => {
      if (onlyPaired) {
        if (currentBookLocalTrack) {
          if (track.id !== currentBookLocalTrack.id) return false;
        } else if (!track.bookId) {
          return false;
        }
      }
      if (!q) return true;
      const paired = track.bookId ? booksById.get(track.bookId) ?? null : null;
      const hay = [track.title, paired?.title ?? '', paired?.series ?? '', track.level].join(' ').toLowerCase();
      return hay.includes(q);
    });
  }, [localTracks, localQuery, onlyPaired, currentBookLocalTrack, booksById]);

  const localGroups = useMemo(
    () =>
      LOCAL_AUDIO_GROUPS.map((group) => ({
        ...group,
        tracks: filteredLocalTracks.filter((track) => getLocalAudioGroupKey(track) === group.key),
      })).filter((group) => group.tracks.length > 0),
    [filteredLocalTracks]
  );

  useEffect(() => {
    if (filteredLocalTracks.length === 0) return;
    if (!selectedLocalId || !filteredLocalTracks.some((track) => track.id === selectedLocalId)) {
      setSelectedLocalId(filteredLocalTracks[0].id);
    }
  }, [filteredLocalTracks, selectedLocalId]);

  // 初次进入有声清单：已有全局本地音频（播放中/暂停）时自动切到内置分段并选中该曲目；有聚焦目标时让位
  useEffect(() => {
    if (didInitialSelectRef.current) return;
    if (focusTarget) {
      didInitialSelectRef.current = true;
      return;
    }
    if (manifestStatus === 'loading') return;
    didInitialSelectRef.current = true;
    const activeId = getActiveTrackId();
    if (!activeId || !localTracks.some((track) => track.id === activeId)) return;
    setAudioSourceTab('local');
    setLocalQuery('');
    setOnlyPaired(false);
    setSelectedLocalId(activeId);
  }, [focusTarget, manifestStatus, localTracks, getActiveTrackId]);

  // 从首页 / 命令面板携带目标进入：定位分段、选中目标并滚动到卡片
  useEffect(() => {
    if (!focusTarget) return;
    if (focusTarget.tab === 'local' && manifestStatus === 'loading') return;
    if (focusTarget.tab === 'local') {
      setAudioSourceTab('local');
      if (localTracks.some((track) => track.id === focusTarget.id)) {
        setLocalQuery('');
        setOnlyPaired(false);
        setSelectedLocalId(focusTarget.id);
      }
    } else {
      setAudioSourceTab('external');
      setStageFilter('all');
      if (state.audioResources.some((res) => res.id === focusTarget.id)) {
        setSelectedId(focusTarget.id);
      }
    }
    const targetId = focusTarget.id;
    window.setTimeout(() => {
      const el = document.querySelector(`[data-audio-focus-id="${targetId}"]`);
      if (el instanceof HTMLElement) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 120);
    onFocusHandled?.();
  }, [focusTarget, manifestStatus, localTracks, state.audioResources, onFocusHandled]);

  const selectedLocalTrack =
    filteredLocalTracks.find((track) => track.id === selectedLocalId) ?? filteredLocalTracks[0] ?? null;
  const selectedLocalGroupKey = selectedLocalTrack ? getLocalAudioGroupKey(selectedLocalTrack) : null;

  useEffect(() => {
    setExpandedLocalGroups(null);
  }, [selectedLocalId]);

  const isLocalGroupExpanded = (groupKey: string) => {
    if (localQuery.trim() !== '' || onlyPaired) return true;
    if (expandedLocalGroups) return expandedLocalGroups.has(groupKey);
    return groupKey === selectedLocalGroupKey;
  };

  const toggleLocalGroup = (groupKey: string) => {
    setExpandedLocalGroups((prev) => {
      const next = new Set(prev ?? (selectedLocalGroupKey ? [selectedLocalGroupKey] : []));
      if (next.has(groupKey)) next.delete(groupKey);
      else next.add(groupKey);
      return next;
    });
  };

  const activeAudioKey =
    audioSourceTab === 'local'
      ? selectedLocalTrack
        ? toLocalAudioResourceId(selectedLocalTrack.id)
        : null
      : selectedItem?.id ?? null;

  // 记录后切换到另一音源时旧体感条立即失效，切回也不重新浮现
  useEffect(() => {
    setLastLoggedMeta((prev) => (prev && prev.resourceId !== activeAudioKey ? null : prev));
  }, [activeAudioKey]);

  const lastLoggedLogExists = Boolean(
    lastLoggedMeta && state.logs.some((log) => log.id === lastLoggedMeta.logId)
  );

  const notifyLogUndo = (text: string, logId: string) => {
    notify({
      message: text,
      action: {
        label: '撤销',
        onAction: () => {
          onDeleteLog(logId, { silent: true });
          notify({ message: '已撤销该笔听力记录', durationMs: 2200 });
        },
      },
    });
  };

  const handleLog = (res: AudioResource, mins: number) => {
    const newId = onLogListening(res.id, res.name, mins);
    setLastLoggedMeta({ logId: newId, resourceId: res.id, name: res.name });
    notifyLogUndo(`已记录「${res.name}」+${mins}m`, newId);
  };

  const handleLogLocal = (track: LibraryAudioTrack, mins: number, message?: string) => {
    const resourceId = toLocalAudioResourceId(track.id);
    const displayName = toLocalAudioDisplayName(track);
    const newId = onLogListening(resourceId, displayName, mins);
    setLastLoggedMeta({ logId: newId, resourceId, name: displayName });
    notifyLogUndo(message ?? `已记录「${displayName}」+${mins}m`, newId);
  };

  /** 内置音频播放 + 记听力 + 体感条（hideHeader 隐藏重复曲名；按断点只挂载一份） */
  const renderLocalTrackControls = (track: LibraryAudioTrack) => {
    const resourceId = toLocalAudioResourceId(track.id);
    const displayName = toLocalAudioDisplayName(track);
    const pairedBook = track.bookId ? booksById.get(track.bookId) ?? null : null;
    const hasPdf = Boolean(
      pairedBook && resolveBookMediaAvailability(pairedBook, manifest, localMediaItems).localPdf
    );
    const bookAction = pairedBook ? resolveBookPrimaryAction(pairedBook, hasPdf) : null;
    return (
      <div className="space-y-3">
        <LocalAudioPlayer
          key={track.id}
          track={track}
          hideHeader
          onFinishSession={(minutes, elapsedSeconds) => {
            const minsText = Math.max(1, Math.round(elapsedSeconds / 60));
            handleLogLocal(
              track,
              minutes,
              `已按本次实际播放记入听力 ${minsText}m（${displayName}）`
            );
          }}
        />

        <div
          className="space-y-3 pt-3 border-t"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <div className="flex items-center justify-between gap-2 text-xs">
            <span style={{ color: 'var(--text-secondary)' }}>手动补记听力时长</span>
            <span className="font-mono-num tabular-nums shrink-0" style={{ color: 'var(--text-tertiary)' }}>
              今日 +{todayMinutesBySource.get(resourceId) ?? 0}m
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {[10, 15, 20].map((mins) => (
              <button
                key={mins}
                type="button"
                onClick={() => handleLogLocal(track, mins)}
                className="min-h-[38px] px-3.5 rounded-full text-xs sm:text-sm font-semibold tabular-nums cursor-pointer transition-transform active:scale-95"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                +{mins}m
              </button>
            ))}
          </div>

          {track.bookId && hasPdf && onOpenReader && bookAction && bookAction.opensReader ? (
            <button
              type="button"
              onClick={() => onOpenReader(track.bookId!)}
              title={bookAction.label}
              className="w-full min-h-[42px] px-4 rounded-2xl text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer transition-transform active:scale-[0.98]"
              style={{ backgroundColor: 'var(--accent-gold-bright)', color: 'var(--text-on-gold)' }}
            >
              <BookOpen className="w-4 h-4" aria-hidden="true" />
              <span>{bookAction.shortLabel} · 边听边看</span>
            </button>
          ) : track.bookId ? (
            <p className="text-xs leading-relaxed" style={{ color: 'var(--text-tertiary)' }}>
              {hasPdf
                ? `已配对内置书《${pairedBook?.title ?? track.title}》，原书暂不在书库，可在此直接听。`
                : `已配对内置书《${pairedBook?.title ?? track.title}》，暂无本地 PDF，可在此直接听或配外部书阅读。`}
            </p>
          ) : (
            <p className="text-xs leading-relaxed" style={{ color: 'var(--text-tertiary)' }}>
              独立音频：暂无对应原书，适合纯听力输入。
            </p>
          )}

          {lastLoggedMeta && lastLoggedLogExists && lastLoggedMeta.resourceId === resourceId && (
            <ListeningFeelingBar
              sourceName={displayName}
              visible
              selectedFeeling={lastLoggedMeta.feeling}
              onSelectFeeling={(feeling) => {
                onSubmitListeningFeeling(resourceId, displayName, feeling, [lastLoggedMeta.logId]);
                setLastLoggedMeta((prev) => (prev ? { ...prev, feeling } : null));
                notify(`已记录听力体感 · 本次有效时长按 ×${FEELING_FACTOR_MAP[feeling]} 计权`);
              }}
              onBrowseEasierAudio={() => setAudioSourceTab('external')}
            />
          )}
        </div>
      </div>
    );
  };

  /** 外部频道详情与操作区：桌面右栏与移动端选中行内联共用，按断点只渲染一份 */
  const renderExternalDetail = (item: AudioResource, variant: 'desktop' | 'inline') => {
    const typeInfo = TYPE_META[item.type];
    const TypeIcon = typeInfo.icon;
    const pairedReason =
      listeningTarget?.tab === 'external' && listeningTarget.id === item.id
        ? listeningTarget.reason
        : null;
    const deleteButton = item.isCustom ? (
      <button
        type="button"
        onClick={() => onDeleteCustomAudio(item.id)}
        className="relative before:content-[''] before:absolute before:-inset-1.5 p-1.5 rounded-full cursor-pointer shrink-0 transition-opacity hover:opacity-80"
        style={{ color: 'var(--accent-rose)' }}
        aria-label={`删除 ${item.name}`}
        title="删除自建频道"
      >
        <Trash2 className="w-4 h-4" aria-hidden="true" />
      </button>
    ) : null;

    return (
      <div className={variant === 'desktop' ? 'space-y-5' : 'space-y-3.5'}>
        {variant === 'desktop' ? (
          <div className="flex items-start gap-4">
            <span
              className="cover-grain relative w-14 h-14 rounded-2xl shrink-0 inline-flex items-center justify-center shadow-sm overflow-hidden"
              style={{ background: typeInfo.bg, color: typeInfo.fg }}
              aria-hidden="true"
            >
              <TypeIcon className="w-6 h-6 relative z-10" />
            </span>
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span
                  className="text-xs font-semibold truncate"
                  style={{ color: pairedReason ? 'var(--accent-emerald)' : 'var(--accent-ocean)' }}
                >
                  {pairedReason ?? `Stage ${item.stage} · ${typeInfo.label}`}
                </span>
                {deleteButton}
              </div>
              <h2 className="font-editorial text-xl font-semibold tracking-tight leading-snug">{item.name}</h2>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2">
            <span
              className="text-xs font-semibold"
              style={{ color: pairedReason ? 'var(--accent-emerald)' : 'var(--accent-ocean)' }}
            >
              {pairedReason ?? `Stage ${item.stage} · ${typeInfo.label}`}
            </span>
            {deleteButton}
          </div>
        )}

        <p
          className={variant === 'desktop' ? 'text-sm leading-relaxed' : 'text-xs leading-relaxed'}
          style={{ color: 'var(--text-secondary)' }}
        >
          {item.description}
        </p>

        <div className="space-y-2">
          <div className="flex flex-wrap gap-1.5">
            {item.topics.map((t) => {
              const meta = getTopicMeta(t, state.customTopics);
              return (
                <span
                  key={t}
                  className="px-2.5 py-0.5 rounded-full text-[11px] font-medium"
                  style={{ backgroundColor: meta.softBg, color: meta.color }}
                >
                  {meta.label}
                </span>
              );
            })}
          </div>
          {item.pairedSeries && item.pairedSeries.length > 0 && (
            <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
              推荐窄听搭配书系：{item.pairedSeries.join(' / ')}
            </p>
          )}
        </div>

        <div
          className="space-y-3 pt-3 sm:pt-4 border-t"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <div className="flex items-center justify-between gap-2 text-xs">
            <span style={{ color: 'var(--text-secondary)' }}>
              手动补记听力时长（外链无法自动计时）
            </span>
            <span className="font-mono-num tabular-nums shrink-0" style={{ color: 'var(--text-tertiary)' }}>
              今日 +{todayMinutesBySource.get(item.id) ?? 0}m
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {item.url && (
              <a
                href={item.url}
                target="_blank"
                rel="noreferrer"
                className="min-h-[40px] px-4 rounded-full text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-1.5 transition-opacity hover:opacity-90"
                style={{ backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }}
              >
                <span>直达收听</span>
                <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              </a>
            )}
            {[10, 15, 20].map((mins) => (
              <button
                key={mins}
                type="button"
                onClick={() => handleLog(item, mins)}
                className="min-h-[40px] px-3.5 rounded-full text-xs sm:text-sm font-semibold tabular-nums cursor-pointer transition-transform active:scale-95"
                style={{
                  backgroundColor: !item.url && mins === 10 ? 'var(--accent-ocean)' : 'var(--bg-subtle)',
                  color: !item.url && mins === 10 ? 'var(--text-on-accent)' : 'var(--text-primary)',
                }}
              >
                +{mins}m
              </button>
            ))}
          </div>

          {lastLoggedMeta && lastLoggedLogExists && lastLoggedMeta.resourceId === item.id && (
            <ListeningFeelingBar
              sourceName={item.name}
              visible
              selectedFeeling={lastLoggedMeta.feeling}
              onSelectFeeling={(feeling) => {
                onSubmitListeningFeeling(item.id, item.name, feeling, [lastLoggedMeta.logId]);
                setLastLoggedMeta((prev) => (prev ? { ...prev, feeling } : null));
                notify(`已记录听力体感 · 本次有效时长按 ×${FEELING_FACTOR_MAP[feeling]} 计权`);
              }}
              onBrowseEasierAudio={() => setStageFilter(1)}
            />
          )}
        </div>
      </div>
    );
  };

  const toggleTopic = (key: TopicKey) => {
    setTopics((prev) => {
      if (prev.includes(key)) return prev.length > 1 ? prev.filter((t) => t !== key) : prev;
      return [...prev, key];
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    onAddAudioResource({
      name: name.trim(),
      stage,
      type,
      topics,
      description: description.trim() || '个人收藏英文科普有声输入源',
      url: url.trim() || undefined,
    });
    setName('');
    setDescription('');
    setUrl('');
    setTopics(['science']);
    setAddOpen(false);
    notify('已添加自定义频道');
  };

  const coarsePointer = isCoarsePointer();

  return (
    <div className="space-y-4">
      {/* 统一单行紧凑页头（对齐 LibraryView，无全大写英文 kicker） */}
      <header className="flex items-center justify-between gap-3">
        <div className="flex items-baseline gap-2.5 min-w-0">
          <h1 className="page-title shrink-0">有声清单</h1>
          <span
            className="text-xs sm:text-sm font-mono-num tabular-nums font-medium truncate"
            style={{ color: 'var(--text-tertiary)' }}
          >
            今日已听 {todayMinutes.listening} / {state.profile.dailyListenGoalMin}m
          </span>
        </div>

        <button
          type="button"
          onClick={() => setAddOpen(true)}
          aria-label="添加自定义频道"
          className="w-9 h-9 sm:w-auto sm:h-9 sm:px-3.5 rounded-full text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-opacity hover:opacity-90 shrink-0"
          style={{ backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }}
        >
          <Plus className="w-4 h-4" aria-hidden="true" />
          <span className="hidden sm:inline">添加频道</span>
        </button>
      </header>

      {/* 一体化顶栏：来源分段 + 筛选 / 内置音频搜索 */}
      <section className="space-y-2.5">
        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
          {/* Apple 分段控件 */}
          <div className="inline-flex p-1 rounded-xl editorial-subtle self-start shrink-0">
            {(
              [
                { id: 'external', label: `外部频道 (${state.audioResources.length})`, icon: ExternalLink },
                { id: 'local', label: `内置音频 (${localTracks.length})`, icon: Headphones },
              ] as const
            ).map((tab) => {
              const active = audioSourceTab === tab.id;
              const TabIcon = tab.icon;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setAudioSourceTab(tab.id)}
                  aria-pressed={active}
                  className="h-8 px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors tabular-nums"
                  style={
                    active
                      ? {
                          backgroundColor: 'var(--bg-surface)',
                          color: 'var(--text-primary)',
                          boxShadow: '0 1px 2px rgba(0, 0, 0, 0.08)',
                        }
                      : { color: 'var(--text-secondary)' }
                  }
                >
                  <TabIcon className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {/* 外部频道：阶段筛选胶囊 / 内置音频：一体化搜索框 */}
          {audioSourceTab === 'external' ? (
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
              {(
                [
                  { id: 'all', label: `全部 (${state.audioResources.length})` },
                  { id: 1, label: 'Stage 1' },
                  { id: 2, label: 'Stage 2' },
                  { id: 3, label: 'Stage 3' },
                ] as const
              ).map((tab) => {
                const active = stageFilter === tab.id;
                return (
                  <button
                    key={String(tab.id)}
                    type="button"
                    onClick={() => setStageFilter(tab.id)}
                    aria-pressed={active}
                    className="shrink-0 h-8 px-3 rounded-full text-xs font-semibold cursor-pointer transition-colors tabular-nums"
                    style={
                      active
                        ? { backgroundColor: 'var(--text-primary)', color: 'var(--bg-surface)' }
                        : { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }
                    }
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          ) : (
            manifestStatus !== 'loading' &&
            localTracks.length > 0 && (
              <div className="relative flex-1 min-w-0">
                <Search
                  className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  style={{ color: 'var(--text-tertiary)' }}
                  aria-hidden="true"
                />
                <input
                  type="text"
                  name="local-audio-search"
                  autoComplete="off"
                  value={localQuery}
                  onChange={(e) => setLocalQuery(e.target.value)}
                  aria-label="搜索内置音频"
                  placeholder="搜内置音频标题、配对书名或系列…"
                  className="w-full min-h-[40px] pl-10 pr-9 rounded-xl text-[13.5px] sm:text-sm editorial-subtle"
                />
                {localQuery && (
                  <button
                    type="button"
                    onClick={() => setLocalQuery('')}
                    aria-label="清空搜索词"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 before:content-[''] before:absolute before:-inset-1.5 p-1 rounded-full cursor-pointer"
                    style={{ color: 'var(--text-tertiary)' }}
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>
            )
          )}
        </div>

        {/* 内置音频快捷筛选条 */}
        {audioSourceTab === 'local' && manifestStatus !== 'loading' && localTracks.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setOnlyPaired((v) => !v)}
              aria-pressed={onlyPaired}
              className="h-8 px-3 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              style={
                onlyPaired
                  ? { backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }
                  : { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }
              }
            >
              <Headphones className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{onlyPairedLabel}</span>
              {onlyPaired && (
                <span className="font-mono-num tabular-nums">({filteredLocalTracks.length})</span>
              )}
            </button>
            <span className="text-xs font-mono-num tabular-nums" style={{ color: 'var(--text-tertiary)' }}>
              显示 {filteredLocalTracks.length} / {localTracks.length} 条
            </span>
          </div>
        )}
      </section>

      {/* 外部频道：Apple Inset Grouped 单卡列表 + 桌面右栏工作台 */}
      {audioSourceTab === 'external' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <div className="lg:col-span-7">
            <div className="apple-grouped-card">
              <div className="apple-grouped-list">
                {visibleItems.map((item) => {
                  const typeInfo = TYPE_META[item.type];
                  const TypeIcon = typeInfo.icon;
                  const isPaired = listeningTarget?.tab === 'external' && listeningTarget.id === item.id;
                  const isSelected = selectedItem?.id === item.id;
                  const todayMins = todayMinutesBySource.get(item.id) ?? 0;

                  return (
                    <article
                      key={item.id}
                      data-audio-focus-id={item.id}
                      data-selected={isSelected ? 'true' : undefined}
                      className="library-book-item relative transition-colors"
                      style={{
                        backgroundColor: isSelected ? 'var(--accent-ocean-soft)' : 'transparent',
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedId(item.id)}
                        className="w-full px-3.5 sm:px-4 py-3 text-left flex items-center gap-3.5 cursor-pointer"
                      >
                        <span
                          className="cover-grain relative w-11 h-11 rounded-2xl shrink-0 inline-flex items-center justify-center shadow-sm overflow-hidden"
                          style={{ background: typeInfo.bg, color: typeInfo.fg }}
                          aria-hidden="true"
                        >
                          <TypeIcon className="w-5 h-5 relative z-10" />
                        </span>
                        <div className="min-w-0 flex-1 space-y-0.5">
                          {/* Slot 1: 纯标题 */}
                          <h2 className="font-editorial text-[16px] font-semibold tracking-tight leading-snug truncate">
                            {item.name}
                          </h2>
                          {/* Slot 2: 单行元信息 + 例外轻标 */}
                          <div className="flex items-center gap-2 min-w-0 text-xs">
                            <span
                              className="font-mono-num tabular-nums truncate"
                              style={{ color: 'var(--text-tertiary)' }}
                            >
                              Stage {item.stage} · {typeInfo.label}
                            </span>
                            {isPaired && (
                              <span
                                className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold leading-none"
                                style={{ backgroundColor: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald)' }}
                              >
                                <Sparkles className="w-2.5 h-2.5" aria-hidden="true" />
                                当前配对
                              </span>
                            )}
                          </div>
                          <p className="text-xs line-clamp-1" style={{ color: 'var(--text-secondary)' }}>
                            {item.description}
                          </p>
                        </div>

                        {todayMins > 0 && (
                          <span
                            className="shrink-0 text-[11px] font-mono-num tabular-nums font-semibold px-2 py-0.5 rounded-full"
                            style={{ backgroundColor: 'var(--accent-ocean-soft)', color: 'var(--accent-ocean)' }}
                          >
                            +{todayMins}m
                          </span>
                        )}
                      </button>

                      {/* 移动端：选中后就地展开完整详情与操作 */}
                      {!isDesktop && isSelected && (
                        <div
                          className="px-3.5 pb-4 pt-3 border-t"
                          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}
                        >
                          {renderExternalDetail(item, 'inline')}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            </div>
          </div>

          {/* 桌面端右栏常驻面板 */}
          {isDesktop && selectedItem && (
            <aside className="lg:col-span-5 sticky top-6">
              <div className="editorial-card p-6">
                {renderExternalDetail(selectedItem, 'desktop')}
              </div>
            </aside>
          )}
        </div>
      )}

      {/* 内置音频：骨架屏 / 显式重试错误面板 / Apple Inset Grouped 分组列表 */}
      {audioSourceTab === 'local' && (
        <section className="space-y-4">
          {manifestStatus === 'loading' && (
            <div className="apple-grouped-card" aria-busy="true" aria-label="正在加载内置音频清单">
              <p className="visually-hidden">正在读取内置音频清单…</p>
              <div className="apple-grouped-list">
                {Array.from({ length: 5 }, (_, idx) => (
                  <div
                    key={idx}
                    className="library-book-item relative px-4 py-3 flex items-center gap-3 animate-pulse motion-reduce:animate-none"
                  >
                    <div
                      className="w-10 h-10 rounded-xl shrink-0"
                      style={{ backgroundColor: 'var(--bg-subtle)' }}
                    />
                    <div className="flex-1 space-y-2 min-w-0">
                      <div
                        className="h-4 w-2/5 rounded-md"
                        style={{ backgroundColor: 'var(--bg-subtle)' }}
                      />
                      <div
                        className="h-3 w-1/4 rounded-md"
                        style={{ backgroundColor: 'var(--bg-subtle)' }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {manifestStatus !== 'loading' && localTracks.length === 0 && (
            <div className="editorial-card p-8 text-center space-y-3">
              {manifestStatus === 'missing' ? (
                <AlertCircle
                  className="w-7 h-7 mx-auto"
                  style={{ color: 'var(--accent-amber)' }}
                  aria-hidden="true"
                />
              ) : (
                <Headphones
                  className="w-7 h-7 mx-auto"
                  style={{ color: 'var(--text-tertiary)' }}
                  aria-hidden="true"
                />
              )}
              <p className="text-sm font-semibold">
                {manifestStatus === 'missing' ? '内置音频清单加载失败' : '暂无内置音频'}
              </p>
              <p className="text-xs leading-relaxed max-w-md mx-auto" style={{ color: 'var(--text-tertiary)' }}>
                {manifestStatus === 'missing'
                  ? '网络连接中断或书库清单暂不可达，请检查网络后点击下方按钮重新加载。'
                  : '请确认已将音频放入 library/audio/ 并运行 npm run library:sync，然后重新加载。'}
              </p>
              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => void retryLibraryManifestLoad()}
                  className="min-h-[38px] px-4 rounded-full text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-opacity hover:opacity-90"
                  style={{ backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }}
                >
                  <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>重新加载</span>
                </button>
              </div>
            </div>
          )}

          {manifestStatus !== 'loading' && localTracks.length > 0 && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              {/* 左：按级别折叠的 Apple Inset Grouped 音频清单 */}
              <div className="lg:col-span-7 space-y-3.5">
                {localGroups.length === 0 && (
                  <div className="editorial-card p-6 text-center space-y-2.5">
                    <p className="text-sm font-medium">没有匹配的内置音频</p>
                    <button
                      type="button"
                      onClick={() => {
                        setLocalQuery('');
                        setOnlyPaired(false);
                      }}
                      className="btn-ghost-action"
                    >
                      清空搜索与筛选
                    </button>
                  </div>
                )}

                {localGroups.map((group) => {
                  const expanded = isLocalGroupExpanded(group.key);
                  return (
                    <div key={group.key} className="space-y-1.5">
                      <button
                        type="button"
                        onClick={() => toggleLocalGroup(group.key)}
                        aria-expanded={expanded}
                        className="w-full flex items-center justify-between px-1.5 py-1.5 rounded-lg cursor-pointer"
                      >
                        <span
                          className="inline-flex items-center gap-1.5 text-xs font-semibold"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          {expanded ? (
                            <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                          )}
                          <span>{group.label}</span>
                        </span>
                        <span className="text-xs font-mono-num tabular-nums" style={{ color: 'var(--text-tertiary)' }}>
                          {group.tracks.length} 条
                        </span>
                      </button>

                      {expanded && (
                        <div className="apple-grouped-card">
                          <div className="apple-grouped-list">
                            {group.tracks.map((track) => {
                              const resourceId = toLocalAudioResourceId(track.id);
                              const isSelected = selectedLocalTrack?.id === track.id;
                              const isCurrentPair =
                                listeningTarget?.tab === 'local' && listeningTarget.id === track.id;
                              const todayMins = todayMinutesBySource.get(resourceId) ?? 0;
                              const pairedForCard = track.bookId ? booksById.get(track.bookId) ?? null : null;
                              const hasPdf = Boolean(
                                pairedForCard &&
                                  resolveBookMediaAvailability(pairedForCard, manifest, localMediaItems).localPdf
                              );
                              const durationText =
                                track.durationSec && track.durationSec > 0
                                  ? `${Math.max(1, Math.round(track.durationSec / 60))} 分钟`
                                  : '本地音频';
                              const metaText = `${formatTrackLevel(track.level)} · ${durationText}`;

                              return (
                                <article
                                  key={track.id}
                                  data-audio-focus-id={track.id}
                                  data-selected={isSelected ? 'true' : undefined}
                                  className="library-book-item relative transition-colors"
                                  style={{
                                    backgroundColor: isSelected ? 'var(--accent-ocean-soft)' : 'transparent',
                                  }}
                                >
                                  <button
                                    type="button"
                                    onClick={() => setSelectedLocalId(track.id)}
                                    className="w-full px-3.5 sm:px-4 py-3 text-left flex items-center gap-3 cursor-pointer"
                                  >
                                    <span
                                      className="w-10 h-10 rounded-xl shrink-0 inline-flex items-center justify-center transition-colors"
                                      style={
                                        isSelected
                                          ? { backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }
                                          : { backgroundColor: 'var(--accent-ocean-soft)', color: 'var(--accent-ocean)' }
                                      }
                                      aria-hidden="true"
                                    >
                                      <Headphones className="w-4 h-4" />
                                    </span>

                                    {/* 严格 2-Slot 行结构：Slot 1 纯书名，Slot 2 单行元信息 + 例外轻标 */}
                                    <div className="min-w-0 flex-1 space-y-0.5">
                                      <h3 className="font-editorial text-[15px] sm:text-base font-semibold tracking-tight leading-snug truncate">
                                        {track.title}
                                      </h3>
                                      <div className="flex items-center gap-1.5 min-w-0">
                                        <span
                                          className="text-xs font-mono-num tabular-nums truncate"
                                          style={{ color: 'var(--text-tertiary)' }}
                                        >
                                          {metaText}
                                        </span>
                                        {isCurrentPair ? (
                                          <span
                                            className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold leading-none"
                                            style={{
                                              backgroundColor: 'var(--accent-emerald-soft)',
                                              color: 'var(--accent-emerald)',
                                            }}
                                          >
                                            <Sparkles className="w-2.5 h-2.5" aria-hidden="true" />
                                            当前配套
                                          </span>
                                        ) : !track.bookId ? (
                                          <span
                                            className="shrink-0 px-1.5 py-0.5 rounded-full text-[10px] font-medium leading-none"
                                            style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
                                          >
                                            独立音频
                                          </span>
                                        ) : !hasPdf ? (
                                          <span
                                            className="shrink-0 px-1.5 py-0.5 rounded-full text-[10px] font-medium leading-none"
                                            style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
                                          >
                                            无内置书
                                          </span>
                                        ) : null}
                                      </div>
                                    </div>

                                    {todayMins > 0 && (
                                      <span
                                        className="shrink-0 text-[11px] font-mono-num tabular-nums font-semibold px-2 py-0.5 rounded-full"
                                        style={{
                                          backgroundColor: 'var(--accent-ocean-soft)',
                                          color: 'var(--accent-ocean)',
                                        }}
                                      >
                                        +{todayMins}m
                                      </span>
                                    )}
                                  </button>

                                  {/* 移动端：选中音频后就地展开播放与记听力（外层已有标题，播放器 hideHeader） */}
                                  {!isDesktop && isSelected && (
                                    <div
                                      className="px-3.5 pb-4 pt-3 border-t"
                                      style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}
                                    >
                                      {renderLocalTrackControls(track)}
                                    </div>
                                  )}
                                </article>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* 右：桌面端常驻播放与记听力面板（外层已展示标题，播放器 hideHeader） */}
              {isDesktop && selectedLocalTrack && (
                <aside className="lg:col-span-5 sticky top-6">
                  <div className="editorial-card p-6 space-y-5">
                    <div className="flex items-start gap-4">
                      <span
                        className="w-12 h-12 rounded-2xl shrink-0 inline-flex items-center justify-center"
                        style={{
                          backgroundColor: 'var(--accent-ocean-soft)',
                          color: 'var(--accent-ocean)',
                        }}
                        aria-hidden="true"
                      >
                        <Headphones className="w-5 h-5" />
                      </span>
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="text-xs font-semibold" style={{ color: 'var(--accent-ocean)' }}>
                          {listeningTarget?.tab === 'local' && listeningTarget.id === selectedLocalTrack.id
                            ? `当前配对 · ${listeningTarget.reason}`
                            : `${formatTrackLevel(selectedLocalTrack.level)} · ${
                                selectedLocalTrack.bookId ? '内置配套音频' : '独立内置音频'
                              }`}
                        </div>
                        <h2 className="font-editorial text-xl font-semibold tracking-tight leading-snug">
                          {selectedLocalTrack.title}
                        </h2>
                        <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
                          {selectedLocalTrack.bookId
                            ? (() => {
                                const paired = booksById.get(selectedLocalTrack.bookId) ?? null;
                                return paired &&
                                  resolveBookMediaAvailability(paired, manifest, localMediaItems).localPdf
                                  ? '可点击下方按钮边听边看，或直接播放并在暂停后按实际时长入账。'
                                  : '已与书库中的书籍配对，但该书暂无可读 PDF。';
                              })()
                            : '没有对应原书的独立音频，适合纯听力输入。'}
                        </p>
                      </div>
                    </div>
                    {renderLocalTrackControls(selectedLocalTrack)}
                  </div>
                </aside>
              )}
            </div>
          )}
        </section>
      )}

      {/* 新增自定义有声源弹窗 */}
      <NativeDialog
        open={addOpen}
        onClose={() => setAddOpen(false)}
        title="添加自定义科普播客 / 频道"
        subtitle="支持 Apple Podcasts、YouTube、B 站或原版有声书链接"
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <label className="block space-y-1">
            <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              频道 / 播客名称 *
            </span>
            <input
              type="text"
              name="audio-name"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：Tumble Science Podcast for Kids"
              className="w-full h-10 px-3 rounded-xl text-sm editorial-subtle"
              autoFocus={!coarsePointer}
            />
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                适合阶段
              </span>
              <select
                name="audio-stage"
                value={stage}
                onChange={(e) => setStage(Number(e.target.value) as Stage)}
                className="w-full h-10 px-3 rounded-xl text-sm editorial-subtle"
              >
                <option value={1}>Stage 1</option>
                <option value={2}>Stage 2</option>
                <option value={3}>Stage 3</option>
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                内容形式
              </span>
              <select
                name="audio-type"
                value={type}
                onChange={(e) => setType(e.target.value as AudioResource['type'])}
                className="w-full h-10 px-3 rounded-xl text-sm editorial-subtle"
              >
                <option value="podcast">播客</option>
                <option value="video">视频</option>
                <option value="audiobook">有声书</option>
              </select>
            </label>
          </div>

          <div className="space-y-1.5">
            <span className="text-xs font-medium block" style={{ color: 'var(--text-secondary)' }}>
              覆盖主题（用于自动窄听配对）
            </span>
            <div className="flex flex-wrap gap-1.5">
              {getAllTopics(state.customTopics).map((t) => {
                const active = topics.includes(t.key);
                return (
                  <button
                    key={t.key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleTopic(t.key)}
                    className="px-3 py-1.5 rounded-full text-xs font-medium border cursor-pointer transition-colors"
                    style={
                      active
                        ? { backgroundColor: t.softBg, color: t.color, borderColor: t.color }
                        : { backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)', borderColor: 'transparent' }
                    }
                  >
                    {t.label}
                  </button>
                );
              })}
            </div>
          </div>

          <label className="block space-y-1">
            <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              直达链接（可选）
            </span>
            <input
              type="url"
              name="audio-url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://…"
              className="w-full h-10 px-3 rounded-xl text-sm editorial-subtle"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              简短介绍
            </span>
            <textarea
              name="audio-description"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="一句话备注语速或特色"
              className="w-full rounded-xl p-3 text-sm editorial-subtle"
            />
          </label>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setAddOpen(false)}
              className="px-4 py-2 rounded-full text-sm font-medium editorial-subtle cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              className="px-5 py-2 rounded-full text-sm font-semibold cursor-pointer"
              style={{ backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }}
            >
              添加
            </button>
          </div>
        </form>
      </NativeDialog>
    </div>
  );
}
