import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Pause, Play, RotateCcw, RotateCw } from 'lucide-react';
import { toLibraryAssetUrl, type LibraryAudioTrack } from '../lib/libraryManifest';
import { formatDurationClock } from '../lib/readerSession';

const PLAYBACK_RATES = [0.75, 1, 1.25, 1.5] as const;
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

interface LocalAudioPlayerProps {
  track: LibraryAudioTrack;
  /** 紧凑单行（阅读器底栏 / 面板内嵌） */
  compact?: boolean;
  /** light 用于浅色毛玻璃阅读器悬浮胶囊；dark 用于深色底栏；auto 跟随应用主题变量（有声清单默认） */
  tone?: 'auto' | 'dark' | 'light';
  /** 播放/暂停/结束/出错时通知父级（阅读器用于统计听力时长） */
  onPlayingChange?: (playing: boolean) => void;
  /** 数值递增时强制暂停（阅读器弹出结算面板时使用） */
  pauseSignal?: number;
  /** 有声清单：按实际播放且页面可见的会话时长一键入账（阅读器不传，仍由退出结算计时） */
  onFinishSession?: (minutes: number, elapsedSeconds: number) => void;
}

/**
 * 内置音频播放器（原生 <audio> + 自定义控件）：
 * 播放/暂停、拖动进度、±15 秒、0.75–1.5 倍速（跨会话记忆），
 * 同时服务阅读器配套音频与「有声清单 → 内置音频」。
 */
export function LocalAudioPlayer({
  track,
  compact = false,
  tone = 'auto',
  onPlayingChange,
  pauseSignal = 0,
  onFinishSession,
}: LocalAudioPlayerProps) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(track.durationSec ?? 0);
  const [rate, setRate] = useState<number>(() => loadStoredRate());
  const [error, setError] = useState<string | null>(null);
  const [sessionSeconds, setSessionSeconds] = useState(0);
  const [pageVisible, setPageVisible] = useState(() =>
    typeof document === 'undefined' ? true : document.visibilityState === 'visible'
  );
  const lastTickRef = useRef<number | null>(null);

  const src = useMemo(() => toLibraryAssetUrl(track.file), [track.file]);
  const isDark = tone === 'dark';
  const isLight = tone === 'light';

  const playingChangeRef = useRef(onPlayingChange);
  playingChangeRef.current = onPlayingChange;

  useEffect(() => {
    playingChangeRef.current?.(isPlaying);
  }, [isPlaying]);

  useEffect(() => {
    if (pauseSignal > 0) audioRef.current?.pause();
  }, [pauseSignal]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVisibility = () => setPageVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  // 本次会话计时：仅累计实际播放且页面可见的时间
  useEffect(() => {
    if (!isPlaying || !pageVisible) {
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
  }, [isPlaying, pageVisible, src, track.id]);

  const handleFinishSession = useCallback(() => {
    if (!onFinishSession || sessionSeconds < 1) return;
    const minutes = Math.max(1, Math.round(sessionSeconds / 60));
    onFinishSession(minutes, Math.floor(sessionSeconds));
    setSessionSeconds(0);
  }, [onFinishSession, sessionSeconds]);

  useEffect(() => {
    const audio = audioRef.current;
    return () => {
      audio?.pause();
      playingChangeRef.current?.(false);
    };
  }, []);

  // 切换曲目时重置状态
  useEffect(() => {
    const audio = audioRef.current;
    setCurrentTime(0);
    setDuration(track.durationSec ?? 0);
    setError(null);
    setIsPlaying(false);
    setIsBuffering(false);
    setSessionSeconds(0);
    if (audio) {
      audio.pause();
      audio.currentTime = 0;
      audio.load();
    }
  }, [src, track.id, track.durationSec]);

  // 应用倍速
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
  }, [rate, src]);

  const togglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || error) return;
    if (audio.paused) {
      const promise = audio.play();
      if (promise && typeof promise.catch === 'function') {
        promise.catch(() => {
          setIsPlaying(false);
          setIsBuffering(false);
          setError('浏览器阻止了播放或音频不可用，请再点一次播放。');
        });
      }
    } else {
      audio.pause();
    }
  }, [error]);

  const seekBy = useCallback(
    (deltaSec: number) => {
      const audio = audioRef.current;
      if (!audio) return;
      const max = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : duration;
      const next = Math.max(0, Math.min(max || 0, audio.currentTime + deltaSec));
      audio.currentTime = next;
      setCurrentTime(next);
    },
    [duration]
  );

  const handleSeek = useCallback((value: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = value;
    setCurrentTime(value);
  }, []);

  const cycleRate = useCallback(() => {
    setRate((prev) => {
      const idx = (PLAYBACK_RATES as readonly number[]).indexOf(prev);
      return PLAYBACK_RATES[(idx + 1) % PLAYBACK_RATES.length];
    });
  }, []);

  const subText = isDark ? 'rgba(247,244,234,0.72)' : isLight ? '#636366' : 'var(--text-secondary)';
  const faintText = isDark ? 'rgba(247,244,234,0.5)' : isLight ? '#8E8E93' : 'var(--text-tertiary)';
  const chipBg = isDark ? 'rgba(255,255,255,0.10)' : isLight ? '#F2F2F7' : 'var(--bg-subtle)';
  const chipFg = isDark ? '#f7f4ea' : isLight ? '#1C1C1E' : 'var(--text-primary)';
  const accent = isDark ? '#facc15' : isLight ? '#007AFF' : 'var(--accent-ocean)';
  const titleColor = isDark ? '#f7f4ea' : isLight ? '#1C1C1E' : 'var(--text-primary)';
  const playableDuration = duration > 0 ? duration : 0;
  const progressPct = playableDuration > 0 ? Math.min(100, (currentTime / playableDuration) * 100) : 0;

  return (
    <div className="w-full min-w-0">
      <audio
        ref={audioRef}
        data-lexiscope-local-audio="true"
        src={src}
        preload="metadata"
        onLoadedMetadata={(e) => {
          const audio = e.currentTarget;
          audio.playbackRate = rate;
          if (Number.isFinite(audio.duration) && audio.duration > 0) setDuration(audio.duration);
          setError(null);
        }}
        onDurationChange={(e) => {
          const audio = e.currentTarget;
          if (Number.isFinite(audio.duration) && audio.duration > 0) setDuration(audio.duration);
        }}
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onPlay={(e) => {
          // 全局同一时刻只允许一个内置音频播放（避免阅读器/有声清单/移动端隐藏实例叠音）
          const current = e.currentTarget;
          document.querySelectorAll<HTMLAudioElement>('audio[data-lexiscope-local-audio="true"]').forEach((el) => {
            if (el !== current && !el.paused) el.pause();
          });
          setIsPlaying(true);
          setIsBuffering(false);
          setError(null);
        }}
        onPlaying={() => setIsBuffering(false)}
        onPause={() => {
          setIsPlaying(false);
          setIsBuffering(false);
        }}
        onWaiting={() => setIsBuffering(true)}
        onEnded={() => {
          setIsPlaying(false);
          setIsBuffering(false);
          setCurrentTime(0);
          const audio = audioRef.current;
          if (audio) audio.currentTime = 0;
        }}
        onError={() => {
          setIsPlaying(false);
          setIsBuffering(false);
          setError('音频加载失败，请确认已运行 npm run library:sync。');
        }}
      />

      {error ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl px-3 py-2 text-xs leading-relaxed"
          style={{
            backgroundColor: isDark ? 'rgba(251,113,133,0.16)' : isLight ? '#FEE4E2' : 'var(--accent-rose-soft)',
            color: isDark ? '#fecdd3' : isLight ? '#B42318' : 'var(--accent-rose)',
          }}
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </div>
      ) : compact ? (
        /* 紧凑胶囊布局（阅读器悬浮音频胶囊）：播放键 + 时间/细进度条 + 快进快退/倍速，窄容器下不重叠 */
        <div className="flex w-full min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={togglePlay}
            aria-label={isPlaying ? '暂停配套音频' : '播放配套音频'}
            className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full transition-transform active:scale-95"
            style={{
              backgroundColor: accent,
              color: isDark ? '#18181b' : '#ffffff',
              boxShadow: isLight ? '0 3px 10px rgba(0, 122, 255, 0.28)' : undefined,
            }}
          >
            {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 translate-x-[1px]" />}
          </button>

          <div className="flex min-w-0 flex-1 flex-col justify-center gap-1">
            <div className="flex items-center justify-between gap-2 leading-none">
              <span
                className="truncate text-[11px] font-mono-num tabular-nums"
                style={{ color: isPlaying ? accent : subText }}
              >
                {formatDurationClock(currentTime)}
                <span style={{ color: faintText }}> / {formatDurationClock(playableDuration)}</span>
              </span>
              {isPlaying && isBuffering && (
                <span className="shrink-0 text-[10px] leading-none" style={{ color: faintText }}>
                  缓冲中…
                </span>
              )}
            </div>
            <input
              type="range"
              min={0}
              max={Math.max(1, playableDuration)}
              step={1}
              value={Math.min(currentTime, Math.max(1, playableDuration))}
              onChange={(e) => handleSeek(Number(e.target.value))}
              aria-label="音频播放进度"
              className="pdf-audio-range w-full"
              style={{
                ['--audio-progress' as string]: `${progressPct}%`,
                ['--audio-accent' as string]: accent,
                ['--audio-track' as string]: isDark
                  ? 'rgba(255,255,255,0.18)'
                  : isLight
                    ? 'rgba(0,0,0,0.12)'
                    : 'rgba(128,128,128,0.28)',
              }}
            />
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => seekBy(-15)}
              aria-label="后退 15 秒"
              title="后退 15 秒"
              className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full transition-opacity hover:opacity-75"
              style={{ backgroundColor: chipBg, color: chipFg }}
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => seekBy(15)}
              aria-label="前进 15 秒"
              title="前进 15 秒"
              className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full transition-opacity hover:opacity-75"
              style={{ backgroundColor: chipBg, color: chipFg }}
            >
              <RotateCw className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={cycleRate}
              aria-label={`播放倍速 ${rate}x，点击切换`}
              title="切换播放倍速"
              className="h-7 min-w-[34px] shrink-0 cursor-pointer rounded-full px-2 text-[11px] font-mono-num font-semibold transition-opacity hover:opacity-75"
              style={{ backgroundColor: chipBg, color: chipFg }}
            >
              {rate}×
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={togglePlay}
              aria-label={isPlaying ? '暂停配套音频' : '播放配套音频'}
              className="inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full transition-transform active:scale-95"
              style={{ backgroundColor: accent, color: isDark ? '#18181b' : '#ffffff' }}
            >
              {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 translate-x-[1px]" />}
            </button>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold truncate" style={{ color: titleColor }}>
                {track.title}
              </div>
              <div className="text-[11px] font-mono-num" style={{ color: faintText }}>
                {track.level === 'PRE' ? 'Pre-Reader' : track.level} · {track.bookId ? '配套音频' : '独立音频'}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => seekBy(-15)}
              aria-label="后退 15 秒"
              className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full transition-opacity hover:opacity-80"
              style={{ backgroundColor: chipBg, color: chipFg }}
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span className="sr-only">-15s</span>
            </button>
            <span className="text-[10px] font-mono-num -mx-1" style={{ color: faintText }}>
              15s
            </span>
            <button
              type="button"
              onClick={() => seekBy(15)}
              aria-label="前进 15 秒"
              className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full transition-opacity hover:opacity-80"
              style={{ backgroundColor: chipBg, color: chipFg }}
            >
              <RotateCw className="w-3.5 h-3.5" />
              <span className="sr-only">+15s</span>
            </button>
            <button
              type="button"
              onClick={cycleRate}
              aria-label={`播放倍速 ${rate}x，点击切换`}
              title="切换播放倍速"
              className="h-9 shrink-0 cursor-pointer rounded-full px-3 text-[11px] font-mono-num font-semibold transition-opacity hover:opacity-80"
              style={{ backgroundColor: chipBg, color: chipFg }}
            >
              {rate}×
            </button>
          </div>

          <div className="space-y-1.5">
            <input
              type="range"
              min={0}
              max={Math.max(1, playableDuration)}
              step={1}
              value={Math.min(currentTime, Math.max(1, playableDuration))}
              onChange={(e) => handleSeek(Number(e.target.value))}
              aria-label="音频播放进度"
              className="w-full h-1.5 cursor-pointer"
              style={{ accentColor: accent }}
            />
            <div className="flex items-center justify-between text-[11px] font-mono-num tabular-nums" style={{ color: subText }}>
              <span>{formatDurationClock(currentTime)}</span>
              <span>
                {isBuffering && isPlaying ? '缓冲中… · ' : ''}
                {formatDurationClock(playableDuration)}
                {progressPct >= 100 ? ' · 已播完' : ''}
              </span>
            </div>
          </div>
        </div>
      )}

      {onFinishSession && (
        <div
          className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-2xl px-3 py-2"
          style={{ backgroundColor: chipBg }}
        >
          <span className="text-[11px] font-mono-num tabular-nums" style={{ color: subText }}>
            本次已听{' '}
            <strong style={{ color: titleColor }}>{formatDurationClock(Math.floor(sessionSeconds))}</strong>
            {isPlaying && sessionSeconds >= 1 ? ' · 播放中' : ''}
          </span>
          {sessionSeconds >= 1 && !isPlaying ? (
            <button
              type="button"
              onClick={handleFinishSession}
              className="min-h-[34px] px-3.5 rounded-full text-xs font-semibold cursor-pointer transition-transform active:scale-95"
              style={{ backgroundColor: accent, color: isDark ? '#18181b' : '#ffffff' }}
            >
              记入听力 {Math.max(1, Math.round(sessionSeconds / 60))}m
            </button>
          ) : sessionSeconds >= 1 && isPlaying ? (
            <span className="text-[11px]" style={{ color: faintText }}>
              暂停后可记入
            </span>
          ) : null}
        </div>
      )}
    </div>
  );
}
