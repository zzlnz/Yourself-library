import { useEffect, useRef } from 'react';
import { Pause, Play, RotateCcw, RotateCw, X } from 'lucide-react';
import { useLocalAudio } from './LocalAudioProvider';
import { formatDurationClock } from '@/lib/media/readerSession';

interface LocalAudioMiniPlayerProps {
  /** sidebar：桌面侧栏底部内嵌卡片；mobile：移动端固定在底栏上方 */
  variant?: 'sidebar' | 'mobile';
  /** 点击曲名跳到「有声清单」并定位当前本地曲目 */
  onLocateTrack?: (trackId: string) => void;
}

/**
 * 全局本地音频迷你播放器：
 * - 切换四个 Tab 时保持挂载，可暂停/续播、±15s 跳转、拖动定位进度、点击曲名回到有声清单
 * - 仅在全局已加载曲目且未被页内主播放器抑制（miniPlayerSuppressed）时出现
 * - 移动端实时上报 --lexi-mini-player-offset，确保全局 Toast 自动避让不遮挡
 */
export function LocalAudioMiniPlayer({ variant = 'sidebar', onLocateTrack }: LocalAudioMiniPlayerProps) {
  const {
    currentTrack,
    isPlaying,
    isBuffering,
    currentTime,
    duration,
    error,
    miniPlayerSuppressed,
    toggle,
    seek,
    seekBy,
    stop,
  } = useLocalAudio();

  const visible = Boolean(currentTrack && !miniPlayerSuppressed);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (variant !== 'mobile' || typeof document === 'undefined') return;
    const root = document.documentElement;
    if (!visible) {
      root.style.setProperty('--lexi-mini-player-offset', '0px');
      return;
    }

    const applyOffset = (rawHeight: number) => {
      const value = rawHeight > 0 ? `${Math.ceil(rawHeight + 12)}px` : '84px';
      root.style.setProperty('--lexi-mini-player-offset', value);
    };

    const el = containerRef.current;
    applyOffset(el?.getBoundingClientRect().height ?? 0);

    let observer: ResizeObserver | null = null;
    if (el && typeof ResizeObserver === 'function') {
      observer = new ResizeObserver((entries) => {
        const measured = entries[0]?.contentRect.height ?? el.getBoundingClientRect().height;
        applyOffset(measured);
      });
      observer.observe(el);
    }

    return () => {
      observer?.disconnect();
      root.style.setProperty('--lexi-mini-player-offset', '0px');
    };
  }, [variant, visible]);

  if (!visible || !currentTrack) return null;

  const metadataDuration = currentTrack.durationSec ?? 0;
  const playableDuration = duration > 0 ? duration : metadataDuration;
  const clampedTime = Math.min(currentTime, Math.max(1, playableDuration));
  const progressRatio =
    playableDuration > 0 ? Math.max(0, Math.min(1, currentTime / playableDuration)) : 0;

  const card = (
    <div
      data-lexiscope-mini-player="true"
      role="region"
      aria-label="本地音频迷你播放器"
      className="rounded-2xl px-3 py-2.5 space-y-2"
      style={{
        backgroundColor: 'var(--bg-surface)',
        border: '1px solid var(--border-hairline)',
        boxShadow: 'var(--card-inner-highlight), 0 6px 18px -10px rgba(0, 0, 0, 0.28)',
      }}
    >
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => toggle()}
          aria-label={isPlaying ? '暂停音频' : '继续播放音频'}
          title={isPlaying ? '暂停' : '继续播放'}
          className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full transition-transform active:scale-95"
          style={{ backgroundColor: 'var(--accent-ocean)', color: 'var(--text-on-accent)' }}
        >
          {isPlaying ? (
            <Pause className="w-4 h-4" aria-hidden="true" />
          ) : (
            <Play className="w-4 h-4 translate-x-[1px]" aria-hidden="true" />
          )}
        </button>

        <div className="min-w-0 flex-1">
          {onLocateTrack ? (
            <button
              type="button"
              onClick={() => onLocateTrack(currentTrack.id)}
              title="在「有声清单」中定位该音频"
              className="block w-full text-left cursor-pointer hover:opacity-80 transition-opacity"
            >
              <span className="font-editorial block truncate text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                {currentTrack.title}
              </span>
            </button>
          ) : (
            <div className="font-editorial truncate text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
              {currentTrack.title}
            </div>
          )}
          <div
            className="mt-0.5 flex items-center gap-1 text-[10px] font-mono-num tabular-nums"
            style={{ color: 'var(--text-tertiary)' }}
          >
            <span>
              {formatDurationClock(currentTime)} / {formatDurationClock(playableDuration)}
            </span>
            {error ? (
              <span className="truncate" style={{ color: 'var(--accent-rose)' }}>
                · 音频加载失败
              </span>
            ) : isBuffering && isPlaying ? (
              <span>· 缓冲中…</span>
            ) : null}
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {variant === 'mobile' && (
            <>
              <button
                type="button"
                onClick={() => seekBy(-15)}
                aria-label="后退 15 秒"
                title="后退 15 秒"
                className="relative before:content-[''] before:absolute before:-inset-1.5 inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full transition-opacity hover:opacity-75"
                style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => seekBy(15)}
                aria-label="前进 15 秒"
                title="前进 15 秒"
                className="relative before:content-[''] before:absolute before:-inset-1.5 inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full transition-opacity hover:opacity-75"
                style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
              >
                <RotateCw className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={stop}
            aria-label="关闭迷你播放器"
            title="停止并关闭"
            className="relative before:content-[''] before:absolute before:-inset-1.5 inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full transition-opacity hover:opacity-75"
            style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* GPU scaleX 视觉进度条 + 原生可访问拖动滑块 */}
      <div className="relative h-4 flex items-center rounded-full focus-within:ring-2 focus-within:ring-[var(--accent-ocean)] focus-within:ring-offset-1">
        <div
          className="h-1.5 w-full rounded-full overflow-hidden pointer-events-none"
          style={{ backgroundColor: 'var(--bg-subtle)' }}
          aria-hidden="true"
        >
          <div
            className="h-full w-full rounded-full origin-left transition-transform duration-150"
            style={{
              transform: `scaleX(${progressRatio})`,
              backgroundColor: 'var(--accent-ocean)',
            }}
          />
        </div>
        <input
          type="range"
          min={0}
          max={Math.max(1, playableDuration)}
          step={1}
          value={clampedTime}
          onChange={(e) => seek(Number(e.target.value))}
          disabled={playableDuration <= 0}
          aria-label="迷你播放器播放进度"
          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer disabled:cursor-default"
        />
      </div>
    </div>
  );

  if (variant === 'mobile') {
    return (
      <div
        className="md:hidden fixed inset-x-0 z-40 px-3 pointer-events-none"
        style={{ bottom: 'calc(62px + env(safe-area-inset-bottom) + 8px)' }}
      >
        <div ref={containerRef} className="max-w-lg mx-auto pointer-events-auto">
          {card}
        </div>
      </div>
    );
  }

  return card;
}
