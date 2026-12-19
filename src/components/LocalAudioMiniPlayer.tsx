import { Pause, Play, X } from 'lucide-react';
import { useLocalAudio } from '../audio/LocalAudioProvider';
import { formatDurationClock } from '../lib/readerSession';

interface LocalAudioMiniPlayerProps {
  /** sidebar：桌面侧栏底部内嵌卡片；mobile：移动端固定在底栏上方 */
  variant?: 'sidebar' | 'mobile';
  /** 点击曲名跳到「有声清单」并定位当前本地曲目 */
  onLocateTrack?: (trackId: string) => void;
}

/**
 * 全局本地音频迷你播放器：
 * - 切换四个 Tab 时保持挂载，可暂停/续播、拖动定位进度、点击曲名回到有声清单
 * - 仅在全局已加载曲目后出现；关闭按钮停止播放并清空当前曲目
 */
export function LocalAudioMiniPlayer({ variant = 'sidebar', onLocateTrack }: LocalAudioMiniPlayerProps) {
  const { currentTrack, isPlaying, isBuffering, currentTime, duration, error, toggle, seek, stop } = useLocalAudio();

  if (!currentTrack) return null;

  const metadataDuration = currentTrack.durationSec ?? 0;
  const playableDuration = duration > 0 ? duration : metadataDuration;
  const clampedTime = Math.min(currentTime, Math.max(1, playableDuration));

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
          style={{ backgroundColor: 'var(--accent-ocean)', color: '#ffffff' }}
        >
          {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 translate-x-[1px]" />}
        </button>

        <div className="min-w-0 flex-1">
          {onLocateTrack ? (
            <button
              type="button"
              onClick={() => onLocateTrack(currentTrack.id)}
              title="在「有声清单」中定位该音频"
              className="block w-full text-left cursor-pointer hover:opacity-80 transition-opacity"
            >
              <span className="block truncate text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                {currentTrack.title}
              </span>
            </button>
          ) : (
            <div className="truncate text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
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

        <button
          type="button"
          onClick={stop}
          aria-label="关闭迷你播放器"
          title="停止并关闭"
          className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full transition-opacity hover:opacity-75"
          style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
        >
          <X className="w-3.5 h-3.5" />
        </button>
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
        className="w-full h-1.5 cursor-pointer disabled:cursor-default disabled:opacity-50"
        style={{ accentColor: 'var(--accent-ocean)' }}
      />
    </div>
  );

  if (variant === 'mobile') {
    return (
      <div
        className="md:hidden fixed inset-x-0 z-40 px-3 pointer-events-none"
        style={{ bottom: 'calc(62px + env(safe-area-inset-bottom) + 8px)' }}
      >
        <div className="max-w-lg mx-auto pointer-events-auto">{card}</div>
      </div>
    );
  }

  return card;
}
