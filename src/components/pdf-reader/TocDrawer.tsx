import { useState } from 'react';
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
  const flat = flattenToc(outline);

  return (
    <>
      <div
        className={`absolute inset-0 z-50 bg-black/25 transition-opacity duration-200 ${
          open ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        role="dialog"
        aria-label="目录与书签"
        aria-hidden={!open}
        inert={!open}
        className="absolute inset-y-0 left-0 z-50 flex w-[min(86vw,340px)] flex-col rounded-r-2xl transition-transform duration-200"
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
          <h2 className="text-[15px] font-semibold tracking-[-0.01em]">目录与书签</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭目录抽屉"
            className="pdf-chrome-btn inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full"
          >
            <X className="h-4 w-4" strokeWidth={2} style={{ color: 'var(--reader-text-primary)' }} />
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
                  className="inline-flex h-[28px] cursor-pointer items-center justify-center gap-1.5 rounded-[6px] text-[12px] transition-colors"
                  style={
                    active
                      ? {
                          backgroundColor: '#FFFFFF',
                          color: 'var(--reader-accent)',
                          fontWeight: 600,
                          boxShadow: '0 1px 3px rgba(0,0,0,0.10)',
                        }
                      : { backgroundColor: 'transparent', color: 'var(--reader-text-primary)' }
                  }
                >
                  <Icon className="h-3.5 w-3.5" strokeWidth={1.9} />
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-5">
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
                        type="button"
                        disabled={disabled}
                        onClick={() => {
                          if (entry.pageIndex !== null) onJumpToPage(entry.pageIndex);
                        }}
                        className="flex min-h-[36px] w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] transition-colors hover:bg-black/[0.04] disabled:cursor-default disabled:opacity-50"
                        style={{
                          paddingLeft: 8 + entry.depth * 14,
                          color: active ? 'var(--reader-accent)' : 'var(--reader-text-primary)',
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
                      onClick={() => onJumpToPage(page1 - 1)}
                      className="flex min-h-[38px] flex-1 cursor-pointer items-center justify-between rounded-lg px-2.5 text-left text-[13px] transition-colors hover:bg-black/[0.04]"
                      style={{
                        color: active ? 'var(--reader-accent)' : 'var(--reader-text-primary)',
                        fontWeight: active ? 600 : 400,
                      }}
                    >
                      <span className="inline-flex items-center gap-2">
                        <Bookmark
                          className="h-3.5 w-3.5"
                          strokeWidth={1.9}
                          style={{
                            color: active ? 'var(--reader-accent)' : 'var(--reader-text-muted)',
                            fill: active ? 'var(--reader-accent)' : 'transparent',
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
                      className="pdf-chrome-btn inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full"
                    >
                      <Trash2 className="h-3.5 w-3.5" strokeWidth={1.8} style={{ color: 'var(--reader-text-muted)' }} />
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
