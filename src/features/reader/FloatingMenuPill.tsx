import { useState } from 'react';
import {
  AlignLeft,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Minus,
  Plus,
} from 'lucide-react';
import {
  ZOOM_MAX,
  ZOOM_MIN,
  type PdfFitMode,
  type PdfViewMode,
} from '@/lib/media/pdfReaderState';

interface FloatingMenuPillProps {
  visible: boolean;
  open: boolean;
  onToggleOpen: () => void;
  viewMode: PdfViewMode;
  onViewModeChange: (mode: PdfViewMode) => void;
  canSpread: boolean;
  coverAlone: boolean;
  onCoverAloneChange: (next: boolean) => void;
  fitMode: PdfFitMode;
  onFitModeChange: (mode: PdfFitMode) => void;
  zoomScale: number;
  onZoomIn: () => void;
  onZoomOut: () => void;
  autoCrop: boolean;
  onAutoCropChange: (next: boolean) => void;
  onOpenToc: () => void;
  bookmarkCount: number;
  onOpenJump: () => void;
}

function ToggleSwitch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className="relative inline-flex h-[22px] w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors duration-200 motion-reduce:transition-none before:content-[''] before:absolute before:-inset-x-1.5 before:-inset-y-2.5 focus-visible:outline-2! focus-visible:outline-offset-2! focus-visible:outline-[var(--reader-accent)]!"
      style={{ backgroundColor: checked ? 'var(--reader-accent)' : '#D1D1D6' }}
    >
      <span
        aria-hidden="true"
        className="inline-block h-[18px] w-[18px] rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.25)] transition-transform duration-200 motion-reduce:transition-none"
        style={{ transform: checked ? 'translateX(16px)' : 'translateX(2px)' }}
      />
    </button>
  );
}

const VIEW_OPTIONS: Array<{ value: PdfViewMode; label: string }> = [
  { value: 'single', label: '单页' },
  { value: 'spread', label: '双页' },
  { value: 'scroll', label: '连续滚动' },
];

const ShortcutRow = ({ keys, desc }: { keys: string[]; desc: string }) => (
  <div className="flex items-center justify-between gap-2">
    <span className="flex items-center gap-1">
      {keys.map((k) => (
        <kbd
          key={k}
          className="inline-block rounded-[4px] px-1.5 py-0.5 font-mono-num text-[10px] font-medium"
          style={{ backgroundColor: 'var(--reader-fill)', color: '#3A3A3C' }}
        >
          {k}
        </kbd>
      ))}
    </span>
    <span style={{ color: 'var(--reader-text-secondary)' }}>{desc}</span>
  </div>
);

/**
 * 右下角 Apple Books 风格悬浮胶囊菜单：
 * 仅包含 视图模式 / 缩放与适配 / 导航 / 快捷键提示 四组（无主题换色与查词）
 */
export function FloatingMenuPill({
  visible,
  open,
  onToggleOpen,
  viewMode,
  onViewModeChange,
  canSpread,
  coverAlone,
  onCoverAloneChange,
  fitMode,
  onFitModeChange,
  zoomScale,
  onZoomIn,
  onZoomOut,
  autoCrop,
  onAutoCropChange,
  onOpenToc,
  bookmarkCount,
  onOpenJump,
}: FloatingMenuPillProps) {
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const fitActive = Math.abs(zoomScale - 1) < 0.001;
  const activeAccentText = 'color-mix(in srgb, var(--reader-accent) 82%, #000)';

  return (
    <div
      className="pdf-chrome-layer pdf-chrome-bottom pointer-events-none absolute bottom-5 right-5 z-50 flex flex-col items-end gap-2.5"
      data-visible={visible}
      aria-hidden={!visible}
      inert={!visible}
      data-pdf-interactive
      data-pdf-menu-root
    >
      {/* 展开面板：向上弹出 */}
      <div
        role="dialog"
        aria-label="阅读设置与导航"
        className={`pdf-chrome pdf-menu-panel pointer-events-auto w-[260px] max-h-[min(74dvh,600px)] overflow-y-auto overscroll-contain rounded-2xl p-3.5 ${
          open ? '' : 'pointer-events-none'
        }`}
        data-open={open}
        aria-hidden={!open}
        inert={!open}
      >
        {/* 视图模式 */}
        <div className="mb-1.5 text-[11px] font-medium" style={{ color: 'var(--reader-text-muted)' }}>
          视图模式
        </div>
        <div
          className="grid grid-cols-3 gap-0.5 rounded-[8px] p-[3px]"
          style={{ backgroundColor: 'var(--reader-fill)' }}
        >
          {VIEW_OPTIONS.map((opt) => {
            const active = viewMode === opt.value;
            const disabled = opt.value === 'spread' && !canSpread;
            return (
              <button
                key={opt.value}
                type="button"
                disabled={disabled}
                aria-pressed={active}
                title={disabled ? '视口宽度 ≥ 1024px 时可用' : undefined}
                onClick={() => onViewModeChange(opt.value)}
                className="relative min-h-[32px] cursor-pointer rounded-[6px] text-[11.5px] transition-colors motion-reduce:transition-none before:content-[''] before:absolute before:-inset-y-1.5 before:inset-x-0 disabled:cursor-not-allowed disabled:opacity-35 focus-visible:outline-2! focus-visible:outline-offset-1! focus-visible:outline-[var(--reader-accent)]!"
                style={
                  active
                    ? {
                        backgroundColor: '#FFFFFF',
                        color: activeAccentText,
                        fontWeight: 600,
                        boxShadow: '0 1px 3px rgba(0,0,0,0.10)',
                      }
                    : { backgroundColor: 'transparent', color: 'var(--reader-text-primary)' }
                }
              >
                {opt.label}
              </button>
            );
          })}
        </div>
        {viewMode === 'spread' && canSpread && (
          <div className="mt-2.5 flex items-center justify-between pl-0.5">
            <span className="text-[12px]" style={{ color: 'var(--reader-text-primary)' }}>
              封面单独展示
            </span>
            <ToggleSwitch checked={coverAlone} onChange={onCoverAloneChange} label="双页模式下封面单独展示" />
          </div>
        )}

        <div className="my-2.5 h-px" style={{ backgroundColor: 'var(--reader-hairline)' }} />

        {/* 缩放与适配 */}
        <div className="mb-1.5 text-[11px] font-medium" style={{ color: 'var(--reader-text-muted)' }}>
          缩放与适配
        </div>
        <div
          className="flex h-9 items-center rounded-[8px]"
          style={{ backgroundColor: 'var(--reader-fill)' }}
        >
          <button
            type="button"
            onClick={onZoomOut}
            disabled={zoomScale <= ZOOM_MIN + 0.001}
            aria-label="缩小"
            title="缩小 (-)"
            className="relative inline-flex h-full w-10 cursor-pointer items-center justify-center rounded-l-[8px] transition-colors hover:bg-black/[0.04] motion-reduce:transition-none before:content-[''] before:absolute before:-inset-1 disabled:cursor-not-allowed disabled:opacity-30 focus-visible:outline-2! focus-visible:outline-offset-[-2px]! focus-visible:outline-[var(--reader-accent)]!"
            style={{ color: 'var(--reader-text-primary)' }}
          >
            <Minus className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
          </button>
          <span
            className="flex-1 text-center text-[12px] font-semibold font-mono-num tabular-nums"
            style={{ color: 'var(--reader-text-primary)' }}
            aria-live="polite"
          >
            {Math.round(zoomScale * 100)}%
          </span>
          <button
            type="button"
            onClick={onZoomIn}
            disabled={zoomScale >= ZOOM_MAX - 0.001}
            aria-label="放大"
            title="放大 (+)"
            className="relative inline-flex h-full w-10 cursor-pointer items-center justify-center rounded-r-[8px] transition-colors hover:bg-black/[0.04] motion-reduce:transition-none before:content-[''] before:absolute before:-inset-1 disabled:cursor-not-allowed disabled:opacity-30 focus-visible:outline-2! focus-visible:outline-offset-[-2px]! focus-visible:outline-[var(--reader-accent)]!"
            style={{ color: 'var(--reader-text-primary)' }}
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
          </button>
        </div>

        <div className="mt-1.5 grid grid-cols-2 gap-1.5">
          {(
            [
              { value: 'fit-width', label: '适应宽度' },
              { value: 'fit-page', label: '适应整页' },
            ] as Array<{ value: PdfFitMode; label: string }>
          ).map((item) => {
            const active = fitMode === item.value && fitActive;
            return (
              <button
                key={item.value}
                type="button"
                aria-pressed={active}
                onClick={() => onFitModeChange(item.value)}
                className="relative min-h-[34px] cursor-pointer rounded-[7px] text-[11.5px] font-medium transition-colors motion-reduce:transition-none before:content-[''] before:absolute before:-inset-y-1 before:inset-x-0 focus-visible:outline-2! focus-visible:outline-offset-1! focus-visible:outline-[var(--reader-accent)]!"
                style={{
                  backgroundColor: active ? 'var(--reader-accent-soft)' : 'var(--reader-fill)',
                  color: active ? activeAccentText : 'var(--reader-text-primary)',
                }}
              >
                {active && (
                  <Check
                    className="mr-0.5 inline h-3 w-3 align-[-2px]"
                    strokeWidth={2.4}
                    aria-hidden="true"
                  />
                )}
                {item.label}
              </button>
            );
          })}
        </div>

        <div className="mt-2.5 flex items-center justify-between pl-0.5">
          <span className="text-[12px]" style={{ color: 'var(--reader-text-primary)' }}>
            自动裁切白边
          </span>
          <ToggleSwitch checked={autoCrop} onChange={onAutoCropChange} label="自动裁切白边" />
        </div>

        <div className="my-2.5 h-px" style={{ backgroundColor: 'var(--reader-hairline)' }} />

        {/* 导航 */}
        <button
          type="button"
          onClick={onOpenToc}
          className="flex min-h-[40px] w-full cursor-pointer items-center justify-between rounded-lg px-1 text-[12px] transition-colors hover:bg-black/[0.04] motion-reduce:transition-none focus-visible:outline-2! focus-visible:outline-offset-[-2px]! focus-visible:outline-[var(--reader-accent)]!"
          style={{ color: 'var(--reader-text-primary)' }}
        >
          <span>打开目录 / 书签</span>
          <span className="flex items-center gap-1" style={{ color: 'var(--reader-text-muted)' }}>
            {bookmarkCount > 0 && <span className="text-[11px] tabular-nums">{bookmarkCount}</span>}
            <ChevronRight className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
          </span>
        </button>
        <button
          type="button"
          onClick={onOpenJump}
          className="flex min-h-[40px] w-full cursor-pointer items-center justify-between rounded-lg px-1 text-[12px] transition-colors hover:bg-black/[0.04] motion-reduce:transition-none focus-visible:outline-2! focus-visible:outline-offset-[-2px]! focus-visible:outline-[var(--reader-accent)]!"
          style={{ color: 'var(--reader-text-primary)' }}
        >
          <span>跳至指定页</span>
          <ChevronRight className="h-4 w-4" strokeWidth={1.8} style={{ color: 'var(--reader-text-muted)' }} aria-hidden="true" />
        </button>

        <div className="my-2 h-px" style={{ backgroundColor: 'var(--reader-hairline)' }} />

        {/* 快捷提示（可折叠） */}
        <button
          type="button"
          onClick={() => setShortcutsOpen((v) => !v)}
          aria-expanded={shortcutsOpen}
          className="relative flex min-h-[36px] w-full cursor-pointer items-center justify-between rounded-lg px-1 text-[11px] font-medium transition-colors hover:bg-black/[0.04] motion-reduce:transition-none before:content-[''] before:absolute before:-inset-y-1 before:inset-x-0 focus-visible:outline-2! focus-visible:outline-offset-[-2px]! focus-visible:outline-[var(--reader-accent)]!"
          style={{ color: 'var(--reader-text-muted)' }}
        >
          <span>快捷键提示</span>
          {shortcutsOpen ? (
            <ChevronUp className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
          )}
        </button>
        {shortcutsOpen && (
          <div className="mt-1.5 space-y-1.5 text-[11px]">
            <ShortcutRow keys={['←', '→']} desc="上 / 下一页" />
            <ShortcutRow keys={['Space']} desc="下一页" />
            <ShortcutRow keys={['Shift', 'Space']} desc="上一页" />
            <ShortcutRow keys={['+', '−']} desc="放大 / 缩小" />
            <ShortcutRow keys={['0']} desc="重置适配" />
            <ShortcutRow keys={['⌘', 'F']} desc="书内搜索" />
            <ShortcutRow keys={['Esc']} desc="关闭弹层 / 隐藏控件" />
          </div>
        )}
      </div>

      {/* 收起态胶囊按钮 */}
      <button
        type="button"
        onClick={onToggleOpen}
        aria-label={open ? '收起阅读设置菜单' : '打开阅读设置菜单'}
        aria-expanded={open}
        aria-haspopup="dialog"
        className="pdf-chrome relative pointer-events-auto inline-flex h-10 w-[52px] cursor-pointer items-center justify-center rounded-[20px] transition-colors motion-reduce:transition-none before:content-[''] before:absolute before:-inset-1 focus-visible:outline-2! focus-visible:outline-offset-2! focus-visible:outline-[var(--reader-accent)]!"
        style={{
          backgroundColor: open ? activeAccentText : undefined,
          color: open ? '#FFFFFF' : 'var(--reader-text-primary)',
        }}
      >
        <AlignLeft className="h-[18px] w-[18px]" strokeWidth={1.9} aria-hidden="true" />
      </button>
    </div>
  );
}
