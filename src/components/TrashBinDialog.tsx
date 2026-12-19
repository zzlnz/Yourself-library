import { useEffect, useMemo, useState } from 'react';
import { ChevronRight, RotateCcw, Trash2 } from 'lucide-react';
import { formatBookLexile } from '../data/rulesAndMilestones';
import { getBookCompletedCount } from '../lib/metrics';
import type { BookItem } from '../types/lexiscope';
import { NativeDialog } from './NativeDialog';

interface TrashBinDialogProps {
  open: boolean;
  trashedBooks: BookItem[];
  onClose: () => void;
  onRestoreSeries: (seriesName: string) => void;
  onRestoreBooks: (bookIds: string[]) => void;
  onPermanentlyDeleteTrashed: (bookIds: string[]) => void;
}

interface TrashSeriesGroup {
  series: string;
  books: BookItem[];
  latestTrashedAt: number;
  withProgressCount: number;
}

function formatTrashedTime(timestamp?: number): string {
  if (!timestamp) return '未知时间';
  const diffMs = Date.now() - timestamp;
  if (diffMs < 60_000) return '刚刚';
  if (diffMs < 3_600_000) return `${Math.max(1, Math.floor(diffMs / 60_000))} 分钟前`;
  if (diffMs < 86_400_000) return `${Math.max(1, Math.floor(diffMs / 3_600_000))} 小时前`;
  const d = new Date(timestamp);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatBookStatusBadge(book: BookItem): string {
  if (book.status === 'done') {
    const count = getBookCompletedCount(book);
    return count > 1 ? `已读 ${count} 遍` : '已读完';
  }
  if (book.status === 'reading') return `在读 ${book.progressPercent}%`;
  if (book.status === 'dropped') return '已放下';
  return '待读';
}

export function TrashBinDialog({
  open,
  trashedBooks,
  onClose,
  onRestoreSeries,
  onRestoreBooks,
  onPermanentlyDeleteTrashed,
}: TrashBinDialogProps) {
  const [expandedSeries, setExpandedSeries] = useState<Set<string>>(() => new Set());
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [confirmDeleteSeries, setConfirmDeleteSeries] = useState<string | null>(null);
  const [confirmDeleteBookId, setConfirmDeleteBookId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setConfirmClearAll(false);
    setConfirmDeleteSeries(null);
    setConfirmDeleteBookId(null);
  }, [open]);

  const groups = useMemo<TrashSeriesGroup[]>(() => {
    const map = new Map<string, TrashSeriesGroup>();
    for (const book of trashedBooks) {
      const series = book.series || '未分类书单';
      const ts = book.trashedAt ?? 0;
      const hasProgress = book.status === 'reading' || book.status === 'done' || Boolean(book.personalNote);
      const existing = map.get(series);
      if (!existing) {
        map.set(series, {
          series,
          books: [book],
          latestTrashedAt: ts,
          withProgressCount: hasProgress ? 1 : 0,
        });
      } else {
        existing.books.push(book);
        if (ts > existing.latestTrashedAt) existing.latestTrashedAt = ts;
        if (hasProgress) existing.withProgressCount += 1;
      }
    }
    return Array.from(map.values()).sort((a, b) => b.latestTrashedAt - a.latestTrashedAt);
  }, [trashedBooks]);

  const toggleExpand = (series: string) => {
    setExpandedSeries((prev) => {
      const next = new Set(prev);
      if (next.has(series)) next.delete(series);
      else next.add(series);
      return next;
    });
  };

  return (
    <NativeDialog
      open={open}
      onClose={onClose}
      title="书单垃圾箱"
      subtitle={
        trashedBooks.length > 0
          ? `共 ${groups.length} 个书单 · ${trashedBooks.length} 本书可随时无损找回（保留原进度与笔记）`
          : '已删除的书单或书目会暂存在这里，随时可找回'
      }
    >
      <div className="space-y-4">
        {groups.length === 0 ? (
          <div className="py-10 text-center space-y-2">
            <Trash2 className="w-8 h-8 mx-auto opacity-30" aria-hidden="true" />
            <p className="text-sm font-medium" style={{ color: 'var(--text-secondary)' }}>
              垃圾箱是空的
            </p>
            <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
              删除书单或单本书时不会立刻抹除，都会先放在这里以防误删。
            </p>
          </div>
        ) : (
          <div className="max-h-[55dvh] overflow-y-auto space-y-2.5 pr-1">
            {groups.map((group) => {
              const isExpanded = expandedSeries.has(group.series);
              const isConfirmingGroup = confirmDeleteSeries === group.series;

              return (
                <section
                  key={group.series}
                  className="rounded-2xl border overflow-hidden"
                  style={{
                    borderColor: isConfirmingGroup ? 'var(--accent-rose)' : 'var(--border-hairline)',
                    backgroundColor: 'var(--bg-subtle)',
                  }}
                >
                  <div className="p-3 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => toggleExpand(group.series)}
                        className="flex items-start gap-1.5 min-w-0 flex-1 text-left cursor-pointer"
                        aria-expanded={isExpanded}
                      >
                        <ChevronRight
                          className={`w-4 h-4 mt-0.5 shrink-0 transition-transform duration-150 ${isExpanded ? 'rotate-90' : ''}`}
                          style={{ color: 'var(--text-tertiary)' }}
                          aria-hidden="true"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="text-sm font-semibold truncate">{group.series}</div>
                          <div
                            className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] font-mono-num mt-0.5"
                            style={{ color: 'var(--text-tertiary)' }}
                          >
                            <span>{group.books.length} 本</span>
                            <span>·</span>
                            <span>{formatTrashedTime(group.latestTrashedAt)}</span>
                            {group.withProgressCount > 0 && (
                              <>
                                <span>·</span>
                                <span style={{ color: 'var(--accent-amber)' }}>
                                  含 {group.withProgressCount} 本阅读记录/笔记
                                </span>
                              </>
                            )}
                          </div>
                        </div>
                      </button>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmDeleteSeries(null);
                            onRestoreSeries(group.series);
                          }}
                          className="px-2.5 py-1 rounded-full text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-opacity hover:opacity-85"
                          style={{ backgroundColor: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald)' }}
                        >
                          <RotateCcw className="w-3 h-3" aria-hidden="true" />
                          <span>恢复书单</span>
                        </button>
                      </div>
                    </div>

                    {/* 书单级彻底删除内联确认 */}
                    <div className="flex items-center justify-end gap-2 pl-5">
                      {isConfirmingGroup ? (
                        <div className="flex flex-wrap items-center gap-2 text-[11px]">
                          <span style={{ color: 'var(--accent-rose)' }}>
                            彻底删除「{group.series}」全部 {group.books.length} 本？无法再找回
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              onPermanentlyDeleteTrashed(group.books.map((b) => b.id));
                              setConfirmDeleteSeries(null);
                            }}
                            className="px-2.5 py-0.5 rounded-full font-semibold cursor-pointer"
                            style={{ backgroundColor: 'var(--accent-rose)', color: '#ffffff' }}
                          >
                            确认彻底删除
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteSeries(null)}
                            className="px-2 py-0.5 rounded-full font-medium cursor-pointer"
                            style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}
                          >
                            取消
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmDeleteSeries(group.series);
                            setConfirmDeleteBookId(null);
                            setConfirmClearAll(false);
                          }}
                          className="text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer hover:opacity-80"
                          style={{ color: 'var(--text-tertiary)' }}
                        >
                          <Trash2 className="w-3 h-3" aria-hidden="true" />
                          <span>彻底删除该书单</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {isExpanded && (
                    <div
                      className="px-3 pb-3 pt-2 space-y-1.5 border-t"
                      style={{ borderColor: 'var(--border-hairline)' }}
                    >
                      {group.books.map((book) => {
                        const isConfirmingBook = confirmDeleteBookId === book.id;
                        return (
                          <div
                            key={book.id}
                            className="px-3 py-2 rounded-xl flex items-center justify-between gap-2 text-xs"
                            style={{ backgroundColor: 'var(--bg-surface)' }}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="font-medium truncate">{book.title}</div>
                              <div
                                className="flex flex-wrap items-center gap-x-1.5 text-[11px] font-mono-num"
                                style={{ color: 'var(--text-tertiary)' }}
                              >
                                {book.author && (
                                  <>
                                    <span className="truncate max-w-[110px]">{book.author}</span>
                                    <span>·</span>
                                  </>
                                )}
                                <span>{formatBookLexile(book)}</span>
                                <span>·</span>
                                <span>{formatBookStatusBadge(book)}</span>
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              {isConfirmingBook ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      onPermanentlyDeleteTrashed([book.id]);
                                      setConfirmDeleteBookId(null);
                                    }}
                                    className="px-2 py-0.5 rounded-full text-[10px] font-semibold cursor-pointer"
                                    style={{ backgroundColor: 'var(--accent-rose)', color: '#ffffff' }}
                                  >
                                    确认删
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteBookId(null)}
                                    className="px-2 py-0.5 rounded-full text-[10px] font-medium cursor-pointer editorial-subtle"
                                  >
                                    取消
                                  </button>
                                </>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => onRestoreBooks([book.id])}
                                    className="px-2.5 py-1 rounded-full text-[11px] font-medium cursor-pointer"
                                    style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--accent-emerald)' }}
                                  >
                                    找回
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setConfirmDeleteBookId(book.id);
                                      setConfirmDeleteSeries(null);
                                      setConfirmClearAll(false);
                                    }}
                                    aria-label={`彻底删除《${book.title}》`}
                                    title="彻底删除"
                                    className="w-7 h-7 rounded-full inline-flex items-center justify-center cursor-pointer hover:opacity-80"
                                    style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-tertiary)' }}
                                  >
                                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        )}

        <div
          className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <div>
            {trashedBooks.length > 0 && (
              confirmClearAll ? (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span style={{ color: 'var(--accent-rose)' }}>
                    确认彻底清空全部 {trashedBooks.length} 本？
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      onPermanentlyDeleteTrashed(trashedBooks.map((b) => b.id));
                      setConfirmClearAll(false);
                    }}
                    className="px-3 py-1 rounded-full text-xs font-semibold cursor-pointer"
                    style={{ backgroundColor: 'var(--accent-rose)', color: '#ffffff' }}
                  >
                    确认清空
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearAll(false)}
                    className="px-2.5 py-1 rounded-full text-xs font-medium editorial-subtle cursor-pointer"
                  >
                    取消
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setConfirmClearAll(true);
                    setConfirmDeleteSeries(null);
                    setConfirmDeleteBookId(null);
                  }}
                  className="px-3 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                  style={{ backgroundColor: 'var(--accent-rose-soft)', color: 'var(--accent-rose)' }}
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>清空垃圾箱</span>
                </button>
              )
            )}
          </div>

          <div className="flex items-center gap-2">
            {trashedBooks.length > 0 && !confirmClearAll && (
              <button
                type="button"
                onClick={() => onRestoreBooks(trashedBooks.map((b) => b.id))}
                className="px-3.5 py-2 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                style={{ backgroundColor: 'var(--accent-emerald-soft)', color: 'var(--accent-emerald)' }}
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>全部找回</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-full text-sm font-medium editorial-subtle cursor-pointer"
            >
              关闭
            </button>
          </div>
        </div>
      </div>
    </NativeDialog>
  );
}
