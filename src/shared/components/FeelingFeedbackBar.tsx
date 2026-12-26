import { ArrowDownRight, ArrowUpRight, BookX, Flame, Headphones, Sparkles, Waves } from 'lucide-react';
import { FEELING_OPTIONS, formatBookLexile } from '@/data/rulesAndMilestones';
import type { BookItem, FeelingAdvice, ReadingFeeling } from '@/types/lexiscope';

interface FeelingChoiceGridProps {
  selectedFeeling?: ReadingFeeling;
  onSelectFeeling: (feeling: ReadingFeeling) => void;
  /** reading 用 readingSub，listening 用 listeningSub */
  variant?: 'reading' | 'listening';
}

/**
 * 3 秒单点 4 选 1 体感网格（阅读体感条、听力体感条与阅读器读后结算共用）
 */
export function FeelingChoiceGrid({
  selectedFeeling,
  onSelectFeeling,
  variant = 'reading',
}: FeelingChoiceGridProps) {
  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 sm:gap-2">
      {FEELING_OPTIONS.map((opt) => {
        const selected = selectedFeeling === opt.value;
        const tone =
          opt.value === 'flow'
            ? { dot: 'var(--accent-gold-bright)', soft: 'var(--accent-gold-soft)', border: 'var(--accent-gold-bright)' }
            : opt.value === 'hard'
              ? { dot: 'var(--accent-amber)', soft: 'var(--accent-amber-soft)', border: 'var(--accent-amber)' }
              : opt.value === 'easy'
                ? { dot: 'var(--accent-emerald)', soft: 'var(--accent-emerald-soft)', border: 'var(--accent-emerald)' }
                : { dot: 'var(--accent-ocean)', soft: 'var(--accent-ocean-soft)', border: 'var(--accent-ocean)' };
        return (
          <button
            key={opt.value}
            type="button"
            onClick={() => onSelectFeeling(opt.value)}
            aria-pressed={selected}
            className="px-2.5 py-2 rounded-xl text-left border transition-[background-color,border-color,box-shadow,transform] duration-150 cursor-pointer active:scale-[0.98]"
            style={
              selected
                ? {
                    backgroundColor: tone.soft,
                    borderColor: tone.border,
                    boxShadow: '0 4px 12px -6px rgba(0,0,0,0.14)',
                  }
                : {
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-hairline)',
                  }
            }
          >
            <div className="flex items-center gap-1.5 text-xs sm:text-sm font-semibold leading-tight">
              <span
                className="w-1.5 h-1.5 rounded-full shrink-0"
                style={{ backgroundColor: tone.dot }}
                aria-hidden="true"
              />
              <span>{opt.label}</span>
            </div>
            <div className="text-[11px] mt-0.5 leading-tight pl-3" style={{ color: 'var(--text-tertiary)' }}>
              {variant === 'listening' ? opt.listeningSub : opt.readingSub}
            </div>
          </button>
        );
      })}
    </div>
  );
}

interface FeelingFeedbackBarProps {
  book: BookItem;
  visible: boolean;
  selectedFeeling?: ReadingFeeling;
  advice: FeelingAdvice;
  onSubmitFeeling: (book: BookItem, feeling: ReadingFeeling) => void;
  onApplySuggestedLexile: (nextLexile: number) => void;
  onSwitchToBook: (bookId: string) => void;
  onDropBook: (book: BookItem) => void;
}

/**
 * 3 秒单点 4 选 1 心流体感条 + Karen 降级换书 / 无罪弃书护航
 * - 零阻断：记时默认按 ×1.0 入账，点一下同时完成有效时长加权 + 蓝思雷达 + 情感过滤护航
 */
export function FeelingFeedbackBar({
  book,
  visible,
  selectedFeeling,
  advice,
  onSubmitFeeling,
  onApplySuggestedLexile,
  onSwitchToBook,
  onDropBook,
}: FeelingFeedbackBarProps) {
  const activeFeeling = selectedFeeling;

  return (
    <div className="space-y-2.5">
      {visible && (
        <div
          className="rounded-2xl p-3 border transition-colors"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5 mb-2">
            <span className="text-xs font-medium flex items-center gap-1.5" style={{ color: 'var(--text-secondary)' }}>
              <Sparkles className="w-3.5 h-3.5" style={{ color: 'var(--accent-gold)' }} />
              3 秒心流体感（可选）：刚才读《{book.title}》状态如何？
            </span>
            <span className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
              默认 ×1.0 · 点选自动加权本次有效时长
            </span>
          </div>
          <FeelingChoiceGrid
            selectedFeeling={activeFeeling}
            onSelectFeeling={(feeling) => onSubmitFeeling(book, feeling)}
            variant="reading"
          />
        </div>
      )}

      {advice.kind !== 'none' && (
        <div
          className="rounded-2xl p-3 border"
          style={{
            backgroundColor:
              advice.kind === 'step_down'
                ? 'var(--accent-amber-soft)'
                : advice.kind === 'level_up'
                  ? 'var(--accent-emerald-soft)'
                  : 'var(--accent-ocean-soft)',
            borderColor: 'transparent',
          }}
        >
          <div className="flex items-start gap-2.5">
            <div className="mt-0.5 shrink-0">
              {advice.kind === 'step_down' && (
                <ArrowDownRight className="w-4 h-4" style={{ color: 'var(--accent-amber)' }} />
              )}
              {advice.kind === 'level_up' && (
                <ArrowUpRight className="w-4 h-4" style={{ color: 'var(--accent-emerald)' }} />
              )}
              {advice.kind === 'flow' &&
                (activeFeeling === 'flow' ? (
                  <Flame className="w-4 h-4" style={{ color: 'var(--accent-gold)' }} />
                ) : (
                  <Waves className="w-4 h-4" style={{ color: 'var(--accent-ocean)' }} />
                ))}
            </div>
            <div className="min-w-0 flex-1 space-y-2">
              <div>
                <div className="text-xs sm:text-sm font-semibold">{advice.title}</div>
                <p className="text-xs mt-0.5 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  {advice.message}
                </p>
              </div>

              {advice.kind === 'level_up' && advice.suggestedLexile && (
                <button
                  type="button"
                  onClick={() => onApplySuggestedLexile(advice.suggestedLexile!)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer transition-opacity hover:opacity-90"
                  style={{
                    backgroundColor: 'var(--accent-emerald)',
                    color: 'var(--text-on-accent)',
                  }}
                >
                  一键微调选书甜区至 {advice.suggestedLexile}L
                </button>
              )}

              {advice.kind === 'step_down' && (
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <button
                    type="button"
                    onClick={() => onDropBook(book)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer transition-opacity hover:opacity-90"
                    style={{
                      backgroundColor: 'var(--accent-amber)',
                      color: 'var(--text-on-accent)',
                    }}
                  >
                    <BookX className="w-3.5 h-3.5" />
                    <span>先无罪放下这本</span>
                  </button>

                  {advice.alternativeBooks?.map((alt) => (
                    <button
                      key={alt.id}
                      type="button"
                      onClick={() => onSwitchToBook(alt.id)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium cursor-pointer transition-opacity hover:opacity-90"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        color: 'var(--text-primary)',
                        border: '1px solid var(--border-strong)',
                      }}
                    >
                      <span>换读：{alt.title}</span>
                      <span className="font-mono-num text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                        {formatBookLexile(alt)}
                      </span>
                    </button>
                  ))}

                  {advice.suggestedLexile && (
                    <button
                      type="button"
                      onClick={() => onApplySuggestedLexile(advice.suggestedLexile!)}
                      className="text-xs underline underline-offset-2 cursor-pointer"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      同时下调选书甜区至 {advice.suggestedLexile}L
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

interface ListeningFeelingBarProps {
  sourceName: string;
  visible: boolean;
  selectedFeeling?: ReadingFeeling;
  onSelectFeeling: (feeling: ReadingFeeling) => void;
  onBrowseEasierAudio?: () => void;
}

/**
 * 听力专用 3 秒单点 4 选 1 体感条（用于首页听力模式与有声清单）
 */
export function ListeningFeelingBar({
  sourceName,
  visible,
  selectedFeeling,
  onSelectFeeling,
  onBrowseEasierAudio,
}: ListeningFeelingBarProps) {
  if (!visible) return null;

  return (
    <div className="space-y-2">
      <div
        className="rounded-2xl p-3 border transition-colors"
        style={{
          backgroundColor: 'var(--bg-subtle)',
          borderColor: 'var(--border-hairline)',
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-1.5 mb-2">
          <span className="text-xs font-medium flex items-center gap-1.5" style={{ color: 'var(--text-secondary)' }}>
            <Headphones className="w-3.5 h-3.5" style={{ color: 'var(--accent-ocean)' }} />
            3 秒听力体感（可选）：刚听「{sourceName}」能听懂吗？
          </span>
          <span className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
            自动加权本次有效听力时长
          </span>
        </div>

        <FeelingChoiceGrid selectedFeeling={selectedFeeling} onSelectFeeling={onSelectFeeling} variant="listening" />
      </div>

      {selectedFeeling === 'hard' && (
        <div
          className="rounded-2xl p-3 flex flex-wrap items-center justify-between gap-2 text-xs"
          style={{ backgroundColor: 'var(--accent-amber-soft)', color: 'var(--text-secondary)' }}
        >
          <span>听不懂的音频容易沦为背景噪音（本次按 0.4× 计权），换语速更慢、故事感更强的频道会吸收更快。</span>
          {onBrowseEasierAudio && (
            <button
              type="button"
              onClick={onBrowseEasierAudio}
              className="px-3 py-1 rounded-full font-semibold cursor-pointer"
              style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
            >
              去换更丝滑的有声源
            </button>
          )}
        </div>
      )}
    </div>
  );
}
