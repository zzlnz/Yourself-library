import { useCallback, useEffect, useRef } from 'react';
import { AlertCircle, Pause, Play, RotateCcw, RotateCw } from 'lucide-react';
import { useLocalAudio } from './LocalAudioProvider';
import type { LibraryAudioTrack } from '@/lib/library/libraryManifest';
import { formatDurationClock } from '@/lib/media/readerSession';

interface LocalAudioPlayerProps {
  track: LibraryAudioTrack;
  /** 紧凑单行（阅读器底栏 / 面板内嵌） */
  compact?: boolean;
  /** 隐藏内嵌重复标题区（当外层卡片/列表行已展示曲目标题时开启） */
  hideHeader?: boolean;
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
 * 内置音频播放器（绑定全局 LocalAudioProvider，不再自行挂载 <audio>）：
 * 播放/暂停、拖动进度、±15 秒、0.75–1.5 倍速（跨会话记忆），
 * 同时服务阅读器配套音频与「有声清单 → 内置音频」。
 */
export function LocalAudioPlayer({
  track,
  compact = false,
  hideHeader = false,
  tone = 'auto',
  onPlayingChange,
  pauseSignal = 0,
  onFinishSession,
}: LocalAudioPlayerProps) {
  const audio = useLocalAudio();
  const {
    toggle,
    seek: seekTo,
    seekBy: seekByGlobal,
    cycleRate,
    resetSession,
    pause: pauseGlobal,
  } = audio;

  const isActive = audio.currentTrack?.id === track.id;
  const isPlaying = isActive && audio.isPlaying;
  const isBuffering = isActive && audio.isBuffering;
  const currentTime = isActive ? audio.currentTime : 0;
  const metadataDuration = track.durationSec ?? 0;
  const duration = isActive ? (audio.duration > 0 ? audio.duration : metadataDuration) : metadataDuration;
  const rate = audio.rate;
  const error = isActive ? audio.error : null;
  const hasEnded = isActive && audio.hasEnded;
  const sessionSeconds = isActive ? audio.sessionSeconds : 0;

  const isDark = tone === 'dark';
  const isLight = tone === 'light';

  const playingChangeRef = useRef(onPlayingChange);
  playingChangeRef.current = onPlayingChange;

  const activeRef = useRef(isActive);
  activeRef.current = isActive;
  const pauseRef = useRef(pauseGlobal);
  pauseRef.current = pauseGlobal;

  // 仅在播放状态变化时通知父级（阅读器据此区分听力/阅读计时）
  useEffect(() => {
    playingChangeRef.current?.(isPlaying);
  }, [isPlaying]);

  useEffect(() => {
    return () => {
      playingChangeRef.current?.(false);
    };
  }, []);

  // 阅读器弹出结算面板等场景：信号递增时暂停正在播放的本曲目
  useEffect(() => {
    if (pauseSignal > 0 && activeRef.current) pauseRef.current();
  }, [pauseSignal]);

  const togglePlay = useCallback(() => {
    toggle(track);
  }, [toggle, track]);

  const handleSeekBy = useCallback(
    (deltaSec: number) => {
      if (!isActive) return;
      seekByGlobal(deltaSec);
    },
    [isActive, seekByGlobal]
  );

  const handleSeek = useCallback(
    (value: number) => {
      if (!isActive) return;
      seekTo(value);
    },
    [isActive, seekTo]
  );

  const handleCycleRate = useCallback(() => {
    cycleRate();
  }, [cycleRate]);

  const handleFinishSession = useCallback(() => {
    if (!onFinishSession || sessionSeconds < 1) return;
    const minutes = Math.max(1, Math.round(sessionSeconds / 60));
    onFinishSession(minutes, Math.floor(sessionSeconds));
    resetSession();
  }, [onFinishSession, sessionSeconds, resetSession]);

  const subText = isDark ? 'rgba(247,244,234,0.72)' : isLight ? '#636366' : 'var(--text-secondary)';
  const faintText = isDark ? 'rgba(247,244,234,0.5)' : isLight ? '#636366' : 'var(--text-tertiary)';
  const chipBg = isDark ? 'rgba(255,255,255,0.10)' : isLight ? '#F2F2F7' : 'var(--bg-subtle)';
  const chipFg = isDark ? '#f7f4ea' : isLight ? '#1C1C1E' : 'var(--text-primary)';
  const accent = isDark ? '#facc15' : isLight ? '#007AFF' : 'var(--accent-ocean)';
  const accentFg = isDark ? '#18181b' : isLight ? '#ffffff' : 'var(--text-on-accent)';
  const titleColor = isDark ? '#f7f4ea' : isLight ? '#1C1C1E' : 'var(--text-primary)';
  const playableDuration = duration > 0 ? duration : 0;
  const progressPct = playableDuration > 0 ? Math.min(100, (currentTime / playableDuration) * 100) : 0;

  return (
    <div className="w-full min-w-0">
      {error ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs leading-relaxed"
          style={{
            backgroundColor: isDark ? 'rgba(251,113,133,0.16)' : isLight ? '#FEE4E2' : 'var(--accent-rose-soft)',
            color: isDark ? '#fecdd3' : isLight ? '#B42318' : 'var(--accent-rose)',
          }}
        >
          <span className="flex min-w-0 items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{error}</span>
          </span>
          <button
            type="button"
            onClick={togglePlay}
            className="shrink-0 cursor-pointer rounded-full px-2.5 py-1 text-[11px] font-semibold transition-opacity hover:opacity-80"
            style={{ backgroundColor: chipBg, color: chipFg }}
          >
            重试
          </button>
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
              color: accentFg,
              boxShadow: isLight ? '0 3px 10px rgba(0, 122, 255, 0.28)' : undefined,
            }}
          >
            {isPlaying ? (
              <Pause className="w-4 h-4" aria-hidden="true" />
            ) : (
              <Play className="w-4 h-4 translate-x-[1px]" aria-hidden="true" />
            )}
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
              disabled={!isActive}
              aria-label="音频播放进度"
              className="pdf-audio-range w-full disabled:opacity-50"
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
              onClick={() => handleSeekBy(-15)}
              disabled={!isActive}
              aria-label="后退 15 秒"
              title="后退 15 秒"
              className="relative before:content-[''] before:absolute before:-inset-1.5 inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full transition-opacity hover:opacity-75 disabled:cursor-default disabled:opacity-40"
              style={{ backgroundColor: chipBg, color: chipFg }}
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => handleSeekBy(15)}
              disabled={!isActive}
              aria-label="前进 15 秒"
              title="前进 15 秒"
              className="relative before:content-[''] before:absolute before:-inset-1.5 inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full transition-opacity hover:opacity-75 disabled:cursor-default disabled:opacity-40"
              style={{ backgroundColor: chipBg, color: chipFg }}
            >
              <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={handleCycleRate}
              aria-label={`播放倍速 ${rate}x，点击切换`}
              title="切换播放倍速"
              className="relative before:content-[''] before:absolute before:-inset-1 h-7 min-w-[34px] shrink-0 cursor-pointer rounded-full px-2 text-[11px] font-mono-num tabular-nums font-semibold transition-opacity hover:opacity-75"
              style={{ backgroundColor: chipBg, color: chipFg }}
            >
              {rate}×
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-2.5">
          {!hideHeader ? (
            <>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={togglePlay}
                  aria-label={isPlaying ? '暂停配套音频' : '播放配套音频'}
                  className="inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full transition-transform active:scale-95"
                  style={{ backgroundColor: accent, color: accentFg }}
                >
                  {isPlaying ? (
                    <Pause className="w-4 h-4" aria-hidden="true" />
                  ) : (
                    <Play className="w-4 h-4 translate-x-[1px]" aria-hidden="true" />
                  )}
                </button>
                <div className="min-w-0 flex-1">
                  <div className="font-editorial text-sm font-semibold truncate" style={{ color: titleColor }}>
                    {track.title}
                  </div>
                  <div className="text-[11px] font-mono-num tabular-nums" style={{ color: faintText }}>
                    {track.level === 'PRE' ? 'Pre-Reader' : track.level} · {track.bookId ? '配套音频' : '独立音频'}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleSeekBy(-15)}
                  disabled={!isActive}
                  aria-label="后退 15 秒"
                  className="relative before:content-[''] before:absolute before:-inset-1 inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full transition-opacity hover:opacity-80 disabled:cursor-default disabled:opacity-40"
                  style={{ backgroundColor: chipBg, color: chipFg }}
                >
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                  <span className="sr-only">-15s</span>
                </button>
                <span className="text-[10px] font-mono-num tabular-nums -mx-1" style={{ color: faintText }}>
                  15s
                </span>
                <button
                  type="button"
                  onClick={() => handleSeekBy(15)}
                  disabled={!isActive}
                  aria-label="前进 15 秒"
                  className="relative before:content-[''] before:absolute before:-inset-1 inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full transition-opacity hover:opacity-80 disabled:cursor-default disabled:opacity-40"
                  style={{ backgroundColor: chipBg, color: chipFg }}
                >
                  <RotateCw className="w-3.5 h-3.5" aria-hidden="true" />
                  <span className="sr-only">+15s</span>
                </button>
                <button
                  type="button"
                  onClick={handleCycleRate}
                  aria-label={`播放倍速 ${rate}x，点击切换`}
                  title="切换播放倍速"
                  className="h-9 shrink-0 cursor-pointer rounded-full px-3 text-[11px] font-mono-num tabular-nums font-semibold transition-opacity hover:opacity-80"
                  style={{ backgroundColor: chipBg, color: chipFg }}
                >
                  {rate}×
                </button>
              </div>
            </>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={togglePlay}
                aria-label={isPlaying ? '暂停配套音频' : '播放配套音频'}
                className="inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full transition-transform active:scale-95"
                style={{ backgroundColor: accent, color: accentFg }}
              >
                {isPlaying ? (
                  <Pause className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <Play className="w-4 h-4 translate-x-[1px]" aria-hidden="true" />
                )}
              </button>
              <button
                type="button"
                onClick={() => handleSeekBy(-15)}
                disabled={!isActive}
                aria-label="后退 15 秒"
                title="后退 15 秒"
                className="relative before:content-[''] before:absolute before:-inset-1 inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full transition-opacity hover:opacity-80 disabled:cursor-default disabled:opacity-40"
                style={{ backgroundColor: chipBg, color: chipFg }}
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="sr-only">-15s</span>
              </button>
              <span className="text-[10px] font-mono-num tabular-nums -mx-1" style={{ color: faintText }}>
                15s
              </span>
              <button
                type="button"
                onClick={() => handleSeekBy(15)}
                disabled={!isActive}
                aria-label="前进 15 秒"
                title="前进 15 秒"
                className="relative before:content-[''] before:absolute before:-inset-1 inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full transition-opacity hover:opacity-80 disabled:cursor-default disabled:opacity-40"
                style={{ backgroundColor: chipBg, color: chipFg }}
              >
                <RotateCw className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="sr-only">+15s</span>
              </button>
              <button
                type="button"
                onClick={handleCycleRate}
                aria-label={`播放倍速 ${rate}x，点击切换`}
                title="切换播放倍速"
                className="h-9 shrink-0 cursor-pointer rounded-full px-3 text-[11px] font-mono-num tabular-nums font-semibold transition-opacity hover:opacity-80"
                style={{ backgroundColor: chipBg, color: chipFg }}
              >
                {rate}×
              </button>
            </div>
          )}

          <div className="space-y-1.5">
            <input
              type="range"
              min={0}
              max={Math.max(1, playableDuration)}
              step={1}
              value={Math.min(currentTime, Math.max(1, playableDuration))}
              onChange={(e) => handleSeek(Number(e.target.value))}
              disabled={!isActive}
              aria-label="音频播放进度"
              className="w-full h-1.5 cursor-pointer disabled:cursor-default disabled:opacity-50"
              style={{ accentColor: accent }}
            />
            <div className="flex items-center justify-between text-[11px] font-mono-num tabular-nums" style={{ color: subText }}>
              <span>{formatDurationClock(currentTime)}</span>
              <span>
                {isBuffering && isPlaying ? '缓冲中… · ' : ''}
                {formatDurationClock(playableDuration)}
                {hasEnded ? ' · 已播完' : ''}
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
              style={{ backgroundColor: accent, color: accentFg }}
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
