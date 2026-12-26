import { useEffect, useMemo, useRef, useState } from 'react';
import { Bookmark, ListTree, Trash2, X } from 'lucide-react';

export interface TocItem {
  title: string;
  /** 0-indexed 目标页；无法解析时为 null */
  pageIndex: number | null;
  children: TocItem[];
}

export interface FlatTocEntry {
  title: string;
  pageIndex: number | null;
  depth: number;
}

export function flattenToc(items: TocItem[], depth = 0, out: FlatTocEntry[] = []): FlatTocEntry[] {
  for (const item of items) {
    out.push({ title: item.title, pageIndex: item.pageIndex, depth });
    if (item.children.length > 0) flattenToc(item.children, depth + 1, out);
  }
  return out;
}

interface TocDrawerProps {
  open: boolean;
  onClose: () => void;
  outline: TocItem[];
  /** 1-indexed 书签页码（升序） */
  bookmarks: number[];
  totalPages: number;
  currentPageIndex: number;
  onJumpToPage: (pageIndex0: number) => void;
  onRemoveBookmark: (page1: number) => void;
}

/** 左侧轻量浮出抽屉：PDF Outline 目录 + 书签双标签 */
export function TocDrawer({
  open,
  onClose,
  outline,
  bookmarks,
  totalPages,
  currentPageIndex,
  onJumpToPage,
  onRemoveBookmark,
}: TocDrawerProps) {
  const [tab, setTab] = useState<'toc' | 'bookmarks'>('toc');
  const flat = useMemo(() => flattenToc(outline), [outline]);
  const drawerRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const activeItemRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  // 打开抽屉时将焦点移入抽屉内并滚动到当前章节；关闭时安全恢复先前焦点
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      wasOpenRef.current = true;
      previousFocusRef.current =
        typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      const frame = window.requestAnimationFrame(() => {
        headingRef.current?.focus({ preventScroll: true });
        activeItemRef.current?.scrollIntoView({ block: 'nearest' });
      });
      return () => window.cancelAnimationFrame(frame);
    }
    if (!open && wasOpenRef.current) {
      wasOpenRef.current = false;
      const drawer = drawerRef.current;
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (
        prev &&
        prev.isConnected &&
        !prev.closest('[inert]') &&
        (!drawer || drawer.contains(document.activeElement) || document.activeElement === document.body)
      ) {
        prev.focus({ preventScroll: true });
      }
    }
  }, [open]);

  const activeAccentText = 'color-mix(in srgb, var(--reader-accent) 82%, #000)';

  return (
    <>
      <div
        className={`absolute inset-0 z-50 bg-black/25 transition-opacity duration-200 motion-reduce:transition-none ${
          open ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        ref={drawerRef}
        role="dialog"
        aria-modal="true"
        aria-label="目录与书签"
        aria-hidden={!open}
        inert={!open}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          }
        }}
        className="absolute inset-y-0 left-0 z-50 flex w-[min(86vw,340px)] flex-col rounded-r-2xl transition-transform duration-200 motion-reduce:transition-none"
        style={{
          transform: open ? 'translateX(0)' : 'translateX(-102%)',
          backgroundColor: 'rgba(250, 250, 252, 0.96)',
          backdropFilter: 'blur(20px) saturate(180%)',
          WebkitBackdropFilter: 'blur(20px) saturate(180%)',
          boxShadow: '0 8px 32px rgba(0, 0, 0, 0.18)',
          borderRight: '1px solid rgba(0, 0, 0, 0.08)',
          visibility: open ? 'visible' : 'hidden',
          transitionProperty: 'transform, visibility',
          color: 'var(--reader-text-primary)',
        }}
      >
        <div
          className="flex items-center justify-between px-4 pb-3"
          style={{ paddingTop: 'max(18px, env(safe-area-inset-top))' }}
        >
          <h2
            ref={headingRef}
            tabIndex={-1}
            className="rounded-md text-[15px] font-semibold tracking-[-0.01em] focus-visible:outline-2! focus-visible:outline-offset-2! focus-visible:outline-[var(--reader-accent)]!"
          >
            目录与书签
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭目录抽屉"
            className="pdf-chrome-btn relative inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full transition-colors motion-reduce:transition-none before:content-[''] before:absolute before:-inset-1.5 focus-visible:outline-2! focus-visible:outline-offset-1! focus-visible:outline-[var(--reader-accent)]!"
          >
            <X className="h-4 w-4" strokeWidth={2} style={{ color: 'var(--reader-text-primary)' }} aria-hidden="true" />
          </button>
        </div>

        <div className="px-4 pb-3">
          <div
            className="grid grid-cols-2 gap-0.5 rounded-[8px] p-[3px]"
            style={{ backgroundColor: 'var(--reader-fill)' }}
          >
            {(
              [
                { value: 'toc', label: '目录', icon: ListTree },
                { value: 'bookmarks', label: `书签${bookmarks.length > 0 ? ` ${bookmarks.length}` : ''}`, icon: Bookmark },
              ] as const
            ).map((item) => {
              const active = tab === item.value;
              const Icon = item.icon;
              return (
                <button
                  key={item.value}
                  type="button"
                  onClick={() => setTab(item.value)}
                  aria-pressed={active}
                  className="relative inline-flex min-h-[32px] cursor-pointer items-center justify-center gap-1.5 rounded-[6px] text-[12px] transition-colors motion-reduce:transition-none before:content-[''] before:absolute before:-inset-y-1.5 before:inset-x-0 focus-visible:outline-2! focus-visible:outline-offset-1! focus-visible:outline-[var(--reader-accent)]!"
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
                  <Icon className="h-3.5 w-3.5" strokeWidth={1.9} aria-hidden="true" />
                  <span className="tabular-nums">{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-5">
          {tab === 'toc' ? (
            flat.length === 0 ? (
              <p className="px-3 py-8 text-center text-xs leading-relaxed" style={{ color: 'var(--reader-text-muted)' }}>
                这本书没有内置 PDF 目录
                <br />
                可以切换到「书签」查看你收藏的页面
              </p>
            ) : (
              <ul>
                {flat.map((entry, index) => {
                  const active = entry.pageIndex !== null && entry.pageIndex === currentPageIndex;
                  const disabled = entry.pageIndex === null;
                  return (
                    <li key={`${entry.title}-${index}`}>
                      <button
                        ref={active ? activeItemRef : undefined}
                        type="button"
                        disabled={disabled}
                        aria-current={active ? 'page' : undefined}
                        onClick={() => {
                          if (entry.pageIndex !== null) onJumpToPage(entry.pageIndex);
                        }}
                        className="flex min-h-[40px] w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] transition-colors hover:bg-black/[0.04] motion-reduce:transition-none disabled:cursor-default disabled:opacity-50 focus-visible:outline-2! focus-visible:outline-offset-[-2px]! focus-visible:outline-[var(--reader-accent)]!"
                        style={{
                          paddingLeft: 8 + entry.depth * 14,
                          backgroundColor: active ? 'var(--reader-accent-soft)' : undefined,
                          color: active ? activeAccentText : 'var(--reader-text-primary)',
                          fontWeight: active ? 600 : 400,
                        }}
                      >
                        <span className="min-w-0 flex-1 truncate">{entry.title}</span>
                        {entry.pageIndex !== null && (
                          <span className="shrink-0 text-[11px] tabular-nums" style={{ color: 'var(--reader-text-muted)' }}>
                            {entry.pageIndex + 1}
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )
          ) : bookmarks.length === 0 ? (
            <p className="px-3 py-8 text-center text-xs leading-relaxed" style={{ color: 'var(--reader-text-muted)' }}>
              还没有书签
              <br />
              点击顶栏右侧书签图标可收藏当前页
            </p>
          ) : (
            <ul className="space-y-0.5">
              {bookmarks.map((page1) => {
                const active = page1 - 1 === currentPageIndex;
                return (
                  <li key={page1} className="flex items-center gap-1">
                    <button
                      type="button"
                      aria-current={active ? 'page' : undefined}
                      onClick={() => onJumpToPage(page1 - 1)}
                      className="flex min-h-[40px] flex-1 cursor-pointer items-center justify-between rounded-lg px-2.5 text-left text-[13px] transition-colors hover:bg-black/[0.04] motion-reduce:transition-none focus-visible:outline-2! focus-visible:outline-offset-[-2px]! focus-visible:outline-[var(--reader-accent)]!"
                      style={{
                        backgroundColor: active ? 'var(--reader-accent-soft)' : undefined,
                        color: active ? activeAccentText : 'var(--reader-text-primary)',
                        fontWeight: active ? 600 : 400,
                      }}
                    >
                      <span className="inline-flex items-center gap-2 tabular-nums">
                        <Bookmark
                          className="h-3.5 w-3.5"
                          strokeWidth={1.9}
                          aria-hidden="true"
                          style={{
                            color: active ? activeAccentText : 'var(--reader-text-muted)',
                            fill: active ? activeAccentText : 'transparent',
                          }}
                        />
                        第 {page1} 页
                      </span>
                      <span className="text-[11px] tabular-nums" style={{ color: 'var(--reader-text-muted)' }}>
                        {page1} / {totalPages}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemoveBookmark(page1)}
                      aria-label={`移除第 ${page1} 页书签`}
                      className="pdf-chrome-btn relative inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors motion-reduce:transition-none before:content-[''] before:absolute before:-inset-1.5 focus-visible:outline-2! focus-visible:outline-offset-1! focus-visible:outline-[var(--reader-accent)]!"
                    >
                      <Trash2
                        className="h-3.5 w-3.5"
                        strokeWidth={1.8}
                        style={{ color: 'var(--reader-text-muted)' }}
                        aria-hidden="true"
                      />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </aside>
    </>
  );
}
