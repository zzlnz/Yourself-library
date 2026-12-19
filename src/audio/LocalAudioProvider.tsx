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
import { toLibraryAssetUrl, type LibraryAudioTrack } from '../lib/libraryManifest';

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

export interface LocalAudioState {
  currentTrack: LibraryAudioTrack | null;
  isPlaying: boolean;
  isBuffering: boolean;
  currentTime: number;
  duration: number;
  rate: number;
  error: string | null;
  /** 本次会话已听秒数：仅累计实际播放且页面可见的时间 */
  sessionSeconds: number;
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

const LocalAudioStateContext = createContext<LocalAudioState | null>(null);
const LocalAudioActionsContext = createContext<LocalAudioActions | null>(null);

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

  const [currentTrack, setCurrentTrack] = useState<LibraryAudioTrack | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [rate, setRate] = useState<number>(() => loadStoredRate());
  const [error, setError] = useState<string | null>(null);
  const [sessionSeconds, setSessionSeconds] = useState(0);
  const [pageVisible, setPageVisible] = useState(() =>
    typeof document === 'undefined' ? true : document.visibilityState === 'visible'
  );
  const lastTickRef = useRef<number | null>(null);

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

  // 本次会话计时：仅累计实际播放且页面可见的时间
  useEffect(() => {
    if (!isPlaying || !pageVisible || !currentTrack) {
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
  }, [isPlaying, pageVisible, currentTrack]);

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
      trackRef.current = track;
      setCurrentTrack(track);
      setCurrentTime(0);
      setDuration(track.durationSec ?? 0);
      setError(null);
      setIsPlaying(false);
      setIsBuffering(false);
      setSessionSeconds(0);
      if (!audio) return;
      audio.pause();
      audio.src = toLibraryAssetUrl(track.file);
      audio.load();
      audio.playbackRate = rateRef.current;
      audio.defaultPlaybackRate = rateRef.current;
      attemptPlay();
    },
    [attemptPlay]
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
    trackRef.current = null;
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
    setSessionSeconds(0);
  }, []);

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

  const stateValue = useMemo<LocalAudioState>(
    () => ({
      currentTrack,
      isPlaying,
      isBuffering,
      currentTime,
      duration,
      rate,
      error,
      sessionSeconds,
    }),
    [currentTrack, isPlaying, isBuffering, currentTime, duration, rate, error, sessionSeconds]
  );

  return (
    <LocalAudioActionsContext.Provider value={actionsValue}>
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
            setCurrentTime(0);
            e.currentTarget.currentTime = 0;
          }}
          onError={() => {
            if (!trackRef.current) return;
            setIsPlaying(false);
            setIsBuffering(false);
            setError('音频加载失败，请确认已运行 npm run library:sync。');
          }}
        />
      </LocalAudioStateContext.Provider>
    </LocalAudioActionsContext.Provider>
  );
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
