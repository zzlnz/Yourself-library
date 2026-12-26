import { useCallback, useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { Loader2 } from 'lucide-react';
import { renderPdfPageThumbnail } from '@/lib/media/pdfPageAssets';

interface BottomProgressBarProps {
  visible: boolean;
  doc: PDFDocumentProxy;
  /** 1-indexed 当前页（双页模式取对页组起始页） */
  currentPage1: number;
  totalPages: number;
  /** 页码显示文案（双页模式可为 "2–3"），默认当前页数字 */
  pageLabel?: string;
  /** 当前可视范围的最大页码（用于计算剩余页数），默认 currentPage1 */
  rangeEndPage1?: number;
  /** 拖动 / 键盘调整时实时跳页（1-indexed） */
  onSeekPage: (page1: number) => void;
  /** 3 分钟无操作且未播放音频时显示计时暂停提示 */
  timerPaused?: boolean;
}

const HIDE_DELAY_MS = 180;

/** 底部细线进度条：拖动时上方弹出低分屏缩略图预览气泡 */
export function BottomProgressBar({
  visible,
  doc,
  currentPage1,
  totalPages,
  pageLabel,
  rangeEndPage1,
  onSeekPage,
  timerPaused = false,
}: BottomProgressBarProps) {
  const [dragging, setDragging] = useState(false);
  const [previewPage, setPreviewPage] = useState<number | null>(null);
  const [thumbUrl, setThumbUrl] = useState<string | null>(null);
  const hideTimerRef = useRef<number | null>(null);

  const shownPage = previewPage ?? currentPage1;
  const maxPage = Math.max(1, totalPages);
  const pct = maxPage > 1 ? ((shownPage - 1) / (maxPage - 1)) * 100 : 0;
  const bubblePct = Math.max(6, Math.min(94, pct));
  const endPage = rangeEndPage1 ?? currentPage1;
  const remaining = Math.max(0, totalPages - endPage);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const scheduleHide = useCallback(() => {
    clearHideTimer();
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null;
      setDragging(false);
      setPreviewPage(null);
    }, HIDE_DELAY_MS);
  }, [clearHideTimer]);

  useEffect(() => clearHideTimer, [clearHideTimer]);

  // 拖动 / 键盘调整期间预取目标页低分屏缩略图
  useEffect(() => {
    if (!dragging || previewPage === null) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void renderPdfPageThumbnail(doc, previewPage, 96).then((url) => {
        if (cancelled) return;
        setThumbUrl(url);
      });
    }, 40);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [dragging, previewPage, doc]);

  // 拖动期间在任意位置松开都收起气泡
  useEffect(() => {
    if (!dragging) return;
    const onUp = () => scheduleHide();
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [dragging, scheduleHide]);

  const handleChange = (value: number) => {
    const page = Math.max(1, Math.min(maxPage, Math.round(value)));
    setPreviewPage(page);
    onSeekPage(page);
  };

  return (
    <div
      className="pdf-chrome-layer pdf-chrome-bottom absolute inset-x-0 z-40 mx-auto"
      style={{
        bottom: 'max(14px, env(safe-area-inset-bottom))',
        width: 'min(calc(100% - 140px), 640px)',
      }}
      data-visible={visible}
      aria-hidden={!visible}
      inert={!visible}
      data-pdf-interactive
    >
      <div className="relative">
        {/* 拖动缩略图预览气泡 */}
        <div
          className="pdf-chrome pointer-events-none absolute z-50 flex w-16 flex-col items-center rounded-[10px] px-1.5 pb-1.5 pt-1.5 transition-[opacity,transform] duration-150 ease-out motion-reduce:transition-none"
          style={{
            left: `${bubblePct}%`,
            bottom: '26px',
            opacity: dragging ? 1 : 0,
            transform: `translate3d(-50%, ${dragging ? '0px' : '4px'}, 0) scale(${dragging ? 1 : 0.96})`,
          }}
          aria-hidden="true"
        >
          <div
            className="flex h-[58px] w-12 items-center justify-center overflow-hidden rounded-[4px]"
            style={{ backgroundColor: 'var(--reader-stage-bg)' }}
          >
            {thumbUrl ? (
              <img
                src={thumbUrl}
                alt=""
                width={48}
                height={58}
                className="max-h-full max-w-full object-contain"
                draggable={false}
              />
            ) : (
              <Loader2
                className="h-4 w-4 animate-spin motion-reduce:animate-none"
                style={{ color: 'var(--reader-text-muted)' }}
                aria-hidden="true"
              />
            )}
          </div>
          <span
            className="mt-1 whitespace-nowrap text-[10.5px] font-medium font-mono-num tabular-nums"
            style={{ color: 'var(--reader-text-muted)' }}
          >
            第 {shownPage} 页
          </span>
          <div
            className="absolute -bottom-[6px] left-1/2 -translate-x-1/2"
            style={{
              width: 0,
              height: 0,
              borderLeft: '6px solid transparent',
              borderRight: '6px solid transparent',
              borderTop: '7px solid #ffffff',
              filter: 'drop-shadow(0 2px 2px rgba(0,0,0,0.10))',
            }}
          />
        </div>

        <input
          type="range"
          name="reading-progress"
          min={1}
          max={maxPage}
          step={1}
          value={Math.max(1, Math.min(maxPage, currentPage1))}
          aria-label="阅读进度"
          aria-valuetext={`第 ${currentPage1} 页，共 ${totalPages} 页`}
          disabled={totalPages <= 1}
          onChange={(e) => handleChange(Number(e.target.value))}
          onPointerDown={() => {
            clearHideTimer();
            setDragging(true);
            setPreviewPage(currentPage1);
            setThumbUrl(null);
          }}
          onPointerUp={scheduleHide}
          onBlur={() => {
            clearHideTimer();
            setDragging(false);
            setPreviewPage(null);
          }}
          onKeyDown={() => {
            clearHideTimer();
            setDragging(true);
          }}
          onKeyUp={scheduleHide}
          className="pdf-progress-range block w-full cursor-pointer rounded-full focus-visible:outline-2! focus-visible:outline-offset-2! focus-visible:outline-[var(--reader-accent)]! focus-visible:ring-2 focus-visible:ring-[var(--reader-accent)]/25"
          style={{ ['--pdf-progress' as string]: `${pct}%` }}
        />
      </div>

      <div
        className="mt-2 flex items-center justify-between text-[11px] font-mono-num tabular-nums"
        style={{ color: 'var(--reader-text-muted)' }}
      >
        <span className="tabular-nums">
          {pageLabel ?? currentPage1} / {totalPages}
        </span>
        <span className="tabular-nums">剩余 {remaining} 页</span>
      </div>

      {timerPaused && (
        <div
          role="status"
          className="mt-1 text-center text-[11px] font-medium"
          style={{ color: 'var(--reader-text-secondary)' }}
        >
          计时已暂停 · 3 分钟无操作
        </div>
      )}
    </div>
  );
}
