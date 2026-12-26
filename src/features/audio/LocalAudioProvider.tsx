import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { toLibraryAssetUrl, type LibraryAudioTrack } from '@/lib/library/libraryManifest';
import { getLocalMediaRecord } from '@/lib/media/localPdfStore';
import { requestCloudAudioStreamUrl } from '@/lib/api/mediaApi';

export const PLAYBACK_RATES = [0.75, 1, 1.25, 1.5] as const;
const RATE_STORAGE_KEY = 'lexiscope:audio-rate';

function loadStoredRate(): number {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(RATE_STORAGE_KEY) : null;
    const value = raw ? Number(raw) : 1;
    return (PLAYBACK_RATES as readonly number[]).includes(value) ? value : 1;
  } catch {
    return 1;
  }
}

function getAudioLoadErrorMessage(): string {
  const remoteBase = import.meta.env.VITE_LIBRARY_BASE_URL;
  const hasRemoteBase = typeof remoteBase === 'string' && remoteBase.trim().length > 0;
  if (hasRemoteBase || !import.meta.env.DEV) {
    return '音频加载失败，请检查网络连接后重试。';
  }
  return '音频加载失败，请确认已运行 npm run library:sync。';
}

export interface LocalAudioMetaState {
  currentTrack: LibraryAudioTrack | null;
  isPlaying: boolean;
  rate: number;
  error: string | null;
  hasEnded: boolean;
  miniPlayerSuppressed: boolean;
}

export interface LocalAudioState {
  currentTrack: LibraryAudioTrack | null;
  isPlaying: boolean;
  isBuffering: boolean;
  currentTime: number;
  duration: number;
  rate: number;
  error: string | null;
  hasEnded: boolean;
  /** 本次会话已听秒数：仅累计实际播放、非缓冲且页面可见的时间 */
  sessionSeconds: number;
  miniPlayerSuppressed: boolean;
}

export interface LocalAudioActions {
  /** 一元化“开始播放”：已加载同一曲目时暂停中则续播、播放中保持；否则加载并播放 */
  playTrack: (track: LibraryAudioTrack) => void;
  /** 切换播放/暂停；传入非当前曲目时切歌并开始播放 */
  toggle: (track?: LibraryAudioTrack) => void;
  pause: () => void;
  resume: () => void;
  seek: (value: number) => void;
  seekBy: (deltaSec: number) => void;
  cycleRate: () => void;
  resetSession: () => void;
  stop: () => void;
  getActiveTrackId: () => string | null;
}

interface MiniPlayerSuppressionController {
  add: (token: symbol) => void;
  remove: (token: symbol) => void;
}

const LocalAudioMetaContext = createContext<LocalAudioMetaState | null>(null);
const LocalAudioStateContext = createContext<LocalAudioState | null>(null);
const LocalAudioActionsContext = createContext<LocalAudioActions | null>(null);
const MiniPlayerSuppressionContext = createContext<MiniPlayerSuppressionController | null>(null);

/**
 * 全局本地音频引擎：
 * - 整个应用只挂载一个 <audio data-lexiscope-local-audio="true">，切换四个 Tab / 打开阅读器都不重建
 * - 有声清单、阅读器配套音频胶囊、今日配套卡与迷你播放器共享同一份播放状态
 * - 状态与动作拆成两个 context：只需触发动作的组件（TodayView、BookReader）不会随播放进度重渲染
 */
export function LocalAudioProvider({ children }: { children: ReactNode }) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const trackRef = useRef<LibraryAudioTrack | null>(null);
  const errorRef = useRef<string | null>(null);
  const activeObjectUrlRef = useRef<string | null>(null);
  const loadSeqRef = useRef(0);

  const revokeActiveObjectUrl = useCallback(() => {
    if (activeObjectUrlRef.current) {
      try {
        URL.revokeObjectURL(activeObjectUrlRef.current);
      } catch {
        // ignore
      }
      activeObjectUrlRef.current = null;
    }
  }, []);

  useEffect(() => () => revokeActiveObjectUrl(), [revokeActiveObjectUrl]);

  const [currentTrack, setCurrentTrack] = useState<LibraryAudioTrack | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [rate, setRate] = useState<number>(() => loadStoredRate());
  const [error, setError] = useState<string | null>(null);
  const [hasEnded, setHasEnded] = useState(false);
  const [sessionSeconds, setSessionSeconds] = useState(0);
  const [miniPlayerSuppressed, setMiniPlayerSuppressed] = useState(false);
  const [pageVisible, setPageVisible] = useState(() =>
    typeof document === 'undefined' ? true : document.visibilityState === 'visible'
  );
  const lastTickRef = useRef<number | null>(null);
  const suppressorsRef = useRef<Set<symbol>>(new Set());

  const addMiniPlayerSuppressor = useCallback((token: symbol) => {
    const set = suppressorsRef.current;
    if (!set.has(token)) {
      set.add(token);
      if (set.size === 1) {
        setMiniPlayerSuppressed(true);
      }
    }
  }, []);

  const removeMiniPlayerSuppressor = useCallback((token: symbol) => {
    const set = suppressorsRef.current;
    if (set.delete(token) && set.size === 0) {
      setMiniPlayerSuppressed(false);
    }
  }, []);

  const suppressionController = useMemo<MiniPlayerSuppressionController>(
    () => ({ add: addMiniPlayerSuppressor, remove: removeMiniPlayerSuppressor }),
    [addMiniPlayerSuppressor, removeMiniPlayerSuppressor]
  );

  const rateRef = useRef(rate);
  rateRef.current = rate;
  errorRef.current = error;

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVisibility = () => setPageVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  // 应用并记忆全局倍速
  useEffect(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.playbackRate = rate;
      audio.defaultPlaybackRate = rate;
    }
    try {
      if (typeof window !== 'undefined') window.localStorage.setItem(RATE_STORAGE_KEY, String(rate));
    } catch {
      // 忽略存储上限或隐私模式
    }
  }, [rate]);

  // 本次会话计时：仅累计实际播放、未处于缓冲且页面可见的时间
  useEffect(() => {
    if (!isPlaying || isBuffering || !pageVisible || !currentTrack) {
      lastTickRef.current = null;
      return;
    }
    lastTickRef.current = Date.now();
    const timer = window.setInterval(() => {
      const now = Date.now();
      const previous = lastTickRef.current ?? now;
      const deltaSeconds = Math.max(0, Math.min(5000, now - previous)) / 1000;
      lastTickRef.current = now;
      if (deltaSeconds > 0) setSessionSeconds((prev) => prev + deltaSeconds);
    }, 500);
    return () => {
      window.clearInterval(timer);
      lastTickRef.current = null;
    };
  }, [isPlaying, isBuffering, pageVisible, currentTrack]);

  const attemptPlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !trackRef.current) return;
    let promise: Promise<void> | undefined;
    try {
      promise = audio.play();
    } catch {
      setIsPlaying(false);
      setIsBuffering(false);
      setError('浏览器阻止了播放或音频不可用，请再点一次播放。');
      return;
    }
    if (promise && typeof promise.catch === 'function') {
      promise.catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (audio.paused) {
          setIsPlaying(false);
          setIsBuffering(false);
          setError('浏览器阻止了播放或音频不可用，请再点一次播放。');
        }
      });
    }
  }, []);

  const loadAndPlay = useCallback(
    (track: LibraryAudioTrack) => {
      const audio = audioRef.current;
      const seq = loadSeqRef.current + 1;
      loadSeqRef.current = seq;
      trackRef.current = track;
      revokeActiveObjectUrl();
      setCurrentTrack(track);
      setCurrentTime(0);
      setDuration(track.durationSec ?? 0);
      setError(null);
      setHasEnded(false);
      setIsPlaying(false);
      setIsBuffering(false);
      setSessionSeconds(0);
      if (!audio) return;
      audio.pause();

      const applySrcAndPlay = (src: string, objectUrl?: string) => {
        if (loadSeqRef.current !== seq) {
          if (objectUrl) {
            try {
              URL.revokeObjectURL(objectUrl);
            } catch {
              // ignore
            }
          }
          return;
        }
        if (objectUrl) activeObjectUrlRef.current = objectUrl;
        audio.src = src;
        audio.load();
        audio.playbackRate = rateRef.current;
        audio.defaultPlaybackRate = rateRef.current;
        attemptPlay();
      };

      if (track.sourceKind === 'local-idb' && track.bookId) {
        setIsBuffering(true);
        void getLocalMediaRecord(track.bookId, 'audio')
          .then((record) => {
            if (loadSeqRef.current !== seq) return;
            if (!record) {
              setIsBuffering(false);
              setError('未找到本机保存的配套音频文件。');
              return;
            }
            const objectUrl = URL.createObjectURL(record.blob);
            applySrcAndPlay(objectUrl, objectUrl);
          })
          .catch(() => {
            if (loadSeqRef.current !== seq) return;
            setIsBuffering(false);
            setError('读取本机配套音频失败，请重试。');
          });
        return;
      }

      if (track.sourceKind === 'cloud-r2' && track.bookId) {
        setIsBuffering(true);
        void requestCloudAudioStreamUrl(track.bookId)
          .then((streamUrl) => {
            if (loadSeqRef.current !== seq) return;
            applySrcAndPlay(streamUrl);
          })
          .catch((err: unknown) => {
            if (loadSeqRef.current !== seq) return;
            setIsBuffering(false);
            setError(err instanceof Error ? err.message : '获取云端音频播放链接失败。');
          });
        return;
      }

      applySrcAndPlay(toLibraryAssetUrl(track.file));
    },
    [attemptPlay, revokeActiveObjectUrl]
  );

  const playTrack = useCallback(
    (track: LibraryAudioTrack) => {
      const audio = audioRef.current;
      if (trackRef.current?.id === track.id) {
        if (audio && audio.paused) {
          if (errorRef.current) {
            setError(null);
            audio.load();
          }
          attemptPlay();
        }
        return;
      }
      loadAndPlay(track);
    },
    [attemptPlay, loadAndPlay]
  );

  const toggle = useCallback(
    (track?: LibraryAudioTrack) => {
      const audio = audioRef.current;
      if (!audio) return;
      if (track && trackRef.current?.id !== track.id) {
        loadAndPlay(track);
        return;
      }
      if (!trackRef.current) {
        if (track) loadAndPlay(track);
        return;
      }
      if (audio.paused) {
        if (errorRef.current) {
          setError(null);
          audio.load();
        }
        attemptPlay();
      } else {
        audio.pause();
      }
    },
    [attemptPlay, loadAndPlay]
  );

  const pause = useCallback(() => {
    const audio = audioRef.current;
    if (audio && !audio.paused) audio.pause();
  }, []);

  const resume = useCallback(() => {
    if (!trackRef.current) return;
    const audio = audioRef.current;
    if (audio && audio.paused) {
      if (errorRef.current) {
        setError(null);
        audio.load();
      }
      attemptPlay();
    }
  }, [attemptPlay]);

  const seek = useCallback((value: number) => {
    const audio = audioRef.current;
    if (!audio || !trackRef.current) return;
    const rawMax =
      Number.isFinite(audio.duration) && audio.duration > 0
        ? audio.duration
        : trackRef.current.durationSec ?? 0;
    const clamped = Math.max(0, Math.min(Math.max(0, rawMax), value));
    audio.currentTime = clamped;
    setCurrentTime(clamped);
    setHasEnded(false);
  }, []);

  const seekBy = useCallback((deltaSec: number) => {
    const audio = audioRef.current;
    if (!audio || !trackRef.current) return;
    const rawMax =
      Number.isFinite(audio.duration) && audio.duration > 0
        ? audio.duration
        : trackRef.current.durationSec ?? 0;
    const next = Math.max(0, Math.min(Math.max(0, rawMax), audio.currentTime + deltaSec));
    audio.currentTime = next;
    setCurrentTime(next);
    setHasEnded(false);
  }, []);

  const cycleRate = useCallback(() => {
    setRate((prev) => {
      const idx = (PLAYBACK_RATES as readonly number[]).indexOf(prev);
      return PLAYBACK_RATES[(idx + 1) % PLAYBACK_RATES.length];
    });
  }, []);

  const resetSession = useCallback(() => {
    setSessionSeconds(0);
  }, []);

  const stop = useCallback(() => {
    loadSeqRef.current += 1;
    trackRef.current = null;
    revokeActiveObjectUrl();
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }
    setCurrentTrack(null);
    setIsPlaying(false);
    setIsBuffering(false);
    setCurrentTime(0);
    setDuration(0);
    setError(null);
    setHasEnded(false);
    setSessionSeconds(0);
  }, [revokeActiveObjectUrl]);

  const getActiveTrackId = useCallback(() => trackRef.current?.id ?? null, []);

  const actionsValue = useMemo<LocalAudioActions>(
    () => ({
      playTrack,
      toggle,
      pause,
      resume,
      seek,
      seekBy,
      cycleRate,
      resetSession,
      stop,
      getActiveTrackId,
    }),
    [playTrack, toggle, pause, resume, seek, seekBy, cycleRate, resetSession, stop, getActiveTrackId]
  );

  const metaValue = useMemo<LocalAudioMetaState>(
    () => ({
      currentTrack,
      isPlaying,
      rate,
      error,
      hasEnded,
      miniPlayerSuppressed,
    }),
    [currentTrack, isPlaying, rate, error, hasEnded, miniPlayerSuppressed]
  );

  const stateValue = useMemo<LocalAudioState>(
    () => ({
      currentTrack,
      isPlaying,
      isBuffering,
      currentTime,
      duration,
      rate,
      error,
      hasEnded,
      sessionSeconds,
      miniPlayerSuppressed,
    }),
    [
      currentTrack,
      isPlaying,
      isBuffering,
      currentTime,
      duration,
      rate,
      error,
      hasEnded,
      sessionSeconds,
      miniPlayerSuppressed,
    ]
  );

  return (
    <MiniPlayerSuppressionContext.Provider value={suppressionController}>
      <LocalAudioActionsContext.Provider value={actionsValue}>
        <LocalAudioMetaContext.Provider value={metaValue}>
          <LocalAudioStateContext.Provider value={stateValue}>
            {children}
            <audio
          ref={audioRef}
          data-lexiscope-local-audio="true"
          preload="metadata"
          className="hidden"
          aria-hidden="true"
          tabIndex={-1}
          onLoadedMetadata={(e) => {
            const audio = e.currentTarget;
            audio.playbackRate = rateRef.current;
            if (Number.isFinite(audio.duration) && audio.duration > 0) setDuration(audio.duration);
            if (trackRef.current) setError(null);
          }}
          onDurationChange={(e) => {
            const audio = e.currentTarget;
            if (Number.isFinite(audio.duration) && audio.duration > 0) setDuration(audio.duration);
          }}
          onTimeUpdate={(e) => {
            if (!trackRef.current) return;
            setCurrentTime(e.currentTarget.currentTime);
          }}
          onPlay={(e) => {
            const audio = e.currentTarget;
            // 同一 tick 内切歌/暂停时事件可能迟到，以元素实时状态为准
            if (audio.paused) return;
            audio.playbackRate = rateRef.current;
            setIsPlaying(true);
            setIsBuffering(false);
            setHasEnded(false);
            setError(null);
          }}
          onPlaying={() => setIsBuffering(false)}
          onPause={(e) => {
            // play() 已发起时忽略迟到的旧 pause 事件
            if (!e.currentTarget.paused) return;
            setIsPlaying(false);
            setIsBuffering(false);
          }}
          onWaiting={() => {
            if (trackRef.current) setIsBuffering(true);
          }}
          onEnded={(e) => {
            setIsPlaying(false);
            setIsBuffering(false);
            setHasEnded(true);
            const finalDuration =
              Number.isFinite(e.currentTarget.duration) && e.currentTarget.duration > 0
                ? e.currentTarget.duration
                : trackRef.current?.durationSec ?? e.currentTarget.currentTime;
            setCurrentTime(finalDuration);
          }}
          onError={() => {
            if (!trackRef.current) return;
            setIsPlaying(false);
            setIsBuffering(false);
            setError(getAudioLoadErrorMessage());
          }}
        />
          </LocalAudioStateContext.Provider>
        </LocalAudioMetaContext.Provider>
      </LocalAudioActionsContext.Provider>
    </MiniPlayerSuppressionContext.Provider>
  );
}

/**
 * 引用计数式抑制全局迷你播放器显示（如进入内置音频页内嵌主播放器时）。
 * 多处同时挂载/卸载互不干扰，所有抑制源释放后自动恢复显示。
 */
export function useSuppressMiniPlayer(active: boolean): void {
  const controller = useContext(MiniPlayerSuppressionContext);
  const tokenRef = useRef<symbol | null>(null);
  if (!tokenRef.current) {
    tokenRef.current = Symbol('mini-player-suppressor');
  }

  useEffect(() => {
    if (!controller || !active) return;
    const token = tokenRef.current!;
    controller.add(token);
    return () => {
      controller.remove(token);
    };
  }, [controller, active]);
}

/** 订阅低频播放元信息（是否播放、当前曲目、倍速、错误、是否播完），不随播放进度重渲染 */
export function useLocalAudioMeta(): LocalAudioMetaState {
  const ctx = useContext(LocalAudioMetaContext);
  if (!ctx) throw new Error('useLocalAudioMeta 必须在 LocalAudioProvider 内使用');
  return ctx;
}

export function useLocalAudioState(): LocalAudioState {
  const ctx = useContext(LocalAudioStateContext);
  if (!ctx) throw new Error('useLocalAudioState 必须在 LocalAudioProvider 内使用');
  return ctx;
}

export function useLocalAudioActions(): LocalAudioActions {
  const ctx = useContext(LocalAudioActionsContext);
  if (!ctx) throw new Error('useLocalAudioActions 必须在 LocalAudioProvider 内使用');
  return ctx;
}

/** 同时订阅播放状态与动作（播放器主体 / 迷你播放器使用） */
export function useLocalAudio(): LocalAudioState & LocalAudioActions {
  const state = useLocalAudioState();
  const actions = useLocalAudioActions();
  return useMemo(() => ({ ...state, ...actions }), [state, actions]);
}
