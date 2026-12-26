import { memo, type ReactNode } from 'react';
import { formatBookLexile, getTopicMeta } from '@/data/rulesAndMilestones';
import type { BookItem, BuiltInTopicKey, CustomTopicDef, Stage, TopicKey } from '@/types/lexiscope';

interface CoverPalette {
  bg: string;
  ink: string;
  accent: string;
  secondary: string;
  index: string;
  shortLabel: string;
}

const COVER_PALETTES: Record<BuiltInTopicKey, CoverPalette> = {
  space: { bg: '#0E2B3D', ink: '#F7F3E8', accent: '#EAB308', secondary: '#2E7195', index: '01', shortLabel: '太空' },
  ocean: { bg: '#0B4E66', ink: '#F5F1E6', accent: '#F2C14E', secondary: '#6AC5D8', index: '02', shortLabel: '海洋' },
  disaster: { bg: '#B54B2A', ink: '#FFF6E8', accent: '#F6D27A', secondary: '#782D1B', index: '03', shortLabel: '灾害' },
  engineering: { bg: '#DDA91A', ink: '#132C3B', accent: '#F8F1DE', secondary: '#0E5673', index: '04', shortLabel: '工程' },
  ancient: { bg: '#D2AE78', ink: '#241C15', accent: '#B44F2C', secondary: '#F7EBD4', index: '05', shortLabel: '文明' },
  science: { bg: '#1D4C3B', ink: '#F5F1E6', accent: '#EAB308', secondary: '#7AB59B', index: '06', shortLabel: '科学' },
  story: { bg: '#5C1D3A', ink: '#FAF2EC', accent: '#F2C14E', secondary: '#C96A8B', index: '07', shortLabel: '故事' },
  comic: { bg: '#C8501A', ink: '#FFF7EC', accent: '#FACC15', secondary: '#1D3557', index: '08', shortLabel: '漫画' },
  general: { bg: '#35255B', ink: '#F6F2FB', accent: '#F5C451', secondary: '#8D79C8', index: '09', shortLabel: '泛读' },
};

function resolveCoverPalette(topic: TopicKey, customTopics: CustomTopicDef[] = []): CoverPalette {
  const builtIn = (COVER_PALETTES as Record<string, CoverPalette | undefined>)[topic];
  if (builtIn) return builtIn;
  const meta = getTopicMeta(topic, customTopics);
  return {
    bg: meta.color,
    ink: '#F8FAFC',
    accent: '#FACC15',
    secondary: 'rgba(255,255,255,0.45)',
    index: 'EX',
    shortLabel: meta.label.slice(0, 2),
  };
}

const SERIES_TITLE_PREFIX_REGEX =
  /^(?:National Geographic Kids Readers|NG Kids Readers|NG Kids|DK Readers\s+(?:L|Level\s*)\d|DKfindout!|Magic Tree House Fact Tracker|Magic Tree House\s*#?\d+|Fact Tracker)\s*[:：\-–—]\s*/i;

/**
 * 封面主标题清洗：剥离过长的系列前缀，突出书籍本身的名字
 */
export function getCoverDisplayTitle(rawTitle: string): string {
  const clean = rawTitle.trim();
  const stripped = clean.replace(SERIES_TITLE_PREFIX_REGEX, '').trim();
  if (stripped.length >= 3 && stripped !== clean) {
    return stripped;
  }
  const dkfindoutMatch = clean.match(/^DKfindout!\s+(.+)$/i);
  if (dkfindoutMatch?.[1] && dkfindoutMatch[1].trim().length >= 3) {
    return dkfindoutMatch[1].trim();
  }
  return clean;
}

/**
 * 确定性哈希生成同主题封面构图变体（0 | 1 | 2），避免书库中同主题书籍千篇一律
 */
export function getBookCoverVariant(seed: string): 0 | 1 | 2 {
  let sum = 0;
  for (let i = 0; i < seed.length; i += 1) {
    sum = (sum + seed.charCodeAt(i) * (i + 1)) % 997;
  }
  return (sum % 3) as 0 | 1 | 2;
}

function CoverArt({ topic, palette, variant }: { topic: TopicKey; palette: CoverPalette; variant: 0 | 1 | 2 }) {
  const { ink, accent, secondary, bg } = palette;
  const artTransform =
    variant === 1
      ? 'translate(300, 0) scale(-1, 1)'
      : variant === 2
        ? 'translate(150, 140) scale(1.09) rotate(-5) translate(-150, -140)'
        : undefined;

  const wrap = (node: ReactNode) => (
    <svg viewBox="0 0 300 400" className="absolute inset-0 h-full w-full" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <g transform={artTransform}>{node}</g>
    </svg>
  );

  if (topic === 'space') {
    return wrap(
      <>
        <g fill="none" stroke={secondary} strokeWidth="1.4">
          <ellipse cx="178" cy="124" rx="124" ry="46" transform="rotate(-24 178 124)" opacity="0.75" />
          <ellipse cx="178" cy="124" rx="154" ry="64" transform="rotate(-24 178 124)" opacity="0.4" />
          <ellipse cx="178" cy="124" rx="88" ry="28" transform="rotate(32 178 124)" opacity="0.65" />
        </g>
        <circle cx="192" cy="116" r="56" fill={secondary} />
        <path d="M136 116a56 56 0 0 1 112 0c-20-16-34-22-56-22s-36 6-56 22Z" fill={accent} opacity="0.25" />
        <ellipse cx="192" cy="116" rx="88" ry="19" transform="rotate(-18 192 116)" fill="none" stroke={accent} strokeWidth="5" />
        <circle cx="58" cy="62" r="3.2" fill={accent} />
        <circle cx="244" cy="202" r="2.4" fill={ink} opacity="0.75" />
        <circle cx="88" cy="204" r="2" fill={ink} opacity="0.5" />
        <circle cx="40" cy="124" r="1.8" fill={ink} opacity="0.5" />
        <path d="M238 34l3 8 8 3-8 3-3 8-3-8-8-3 8-3 3-8Z" fill={accent} opacity="0.85" />
      </>
    );
  }

  if (topic === 'ocean') {
    return wrap(
      <>
        <circle cx="212" cy="98" r="44" fill={accent} />
        <path d="M186 98c14-19 38-21 54-2-16 18-38 20-54 2Z" fill={bg} opacity="0.55" />
        <g fill={ink}>
          <path d="M76 112c22-18 48-18 68 0-20 18-46 18-68 0Z" />
          <path d="M144 112l19-15v30l-19-15Z" />
        </g>
        <circle cx="95" cy="107" r="2.4" fill={bg} />
        <g fill="none" stroke={secondary} strokeWidth="2.4">
          <path d="M-24 162c40-26 80-26 120 0s80 26 120 0 80-26 120 0" opacity="0.8" />
          <path d="M-24 194c40-26 80-26 120 0s80 26 120 0 80-26 120 0" opacity="0.55" />
          <path d="M-24 226c40-26 80-26 120 0s80 26 120 0 80-26 120 0" opacity="0.35" />
        </g>
        <circle cx="238" cy="178" r="7" fill="none" stroke={accent} strokeWidth="2" opacity="0.8" />
        <circle cx="54" cy="84" r="5" fill="none" stroke={ink} strokeWidth="1.8" opacity="0.55" />
        <circle cx="68" cy="64" r="3" fill={ink} opacity="0.45" />
      </>
    );
  }

  if (topic === 'disaster') {
    return wrap(
      <>
        <circle cx="220" cy="86" r="46" fill={accent} />
        <path d="M22 268 124 94l48 78 34-48 78 144Z" fill={secondary} />
        <path d="M124 94l22 36-20 12 25 27-25 17 19 33-21 40-19-38 14-14-16-21 17-12-17-25Z" fill={accent} />
        <g stroke={ink} strokeOpacity="0.24" strokeWidth="1.4" fill="none">
          <path d="M0 286h300M0 312h300M0 338h300M0 364h300" />
        </g>
        <circle cx="58" cy="70" r="4" fill={ink} opacity="0.5" />
        <circle cx="84" cy="50" r="2.4" fill={ink} opacity="0.4" />
        <circle cx="44" cy="44" r="2" fill={ink} opacity="0.35" />
      </>
    );
  }

  if (topic === 'engineering') {
    return wrap(
      <>
        <g stroke={secondary} strokeWidth="1.1" opacity="0.32" fill="none">
          <path d="M0 58h300M0 108h300M0 158h300M0 208h300M60 0v250M120 0v250M180 0v250M240 0v250" />
        </g>
        <g transform="translate(198 108)">
          <circle r="58" fill="none" stroke={secondary} strokeWidth="18" strokeDasharray="22 12" />
          <circle r="31" fill={secondary} />
          <circle r="13" fill={accent} />
        </g>
        <g transform="translate(98 124) rotate(-16)">
          <rect x="-58" y="-32" width="116" height="64" rx="8" fill={ink} opacity="0.94" />
          <rect x="-43" y="-17" width="50" height="8" rx="4" fill={accent} />
          <rect x="-43" y="0" width="70" height="6" rx="3" fill={accent} opacity="0.55" />
          <circle cx="35" cy="1" r="11" fill={accent} />
        </g>
        <path d="M38 242h224" stroke={ink} strokeWidth="2" strokeDasharray="4 8" opacity="0.35" />
      </>
    );
  }

  if (topic === 'ancient') {
    return wrap(
      <>
        <circle cx="84" cy="86" r="40" fill={accent} />
        <g fill={secondary}>
          <rect x="84" y="230" width="156" height="26" rx="2" />
          <rect x="104" y="204" width="116" height="26" rx="2" />
          <rect x="124" y="178" width="76" height="26" rx="2" />
          <rect x="144" y="156" width="36" height="22" rx="2" />
        </g>
        <g fill="none" stroke={ink} strokeOpacity="0.35" strokeWidth="1.4">
          <path d="M0 284h300M0 310h300M0 336h300M0 362h300" />
          <path d="M54 272V158M68 272V158M40 158h42" />
        </g>
        <circle cx="234" cy="76" r="4" fill={ink} opacity="0.35" />
        <circle cx="252" cy="100" r="2.5" fill={ink} opacity="0.3" />
      </>
    );
  }

  if (topic === 'story') {
    return wrap(
      <>
        <circle cx="212" cy="88" r="42" fill={accent} opacity="0.92" />
        <circle cx="228" cy="78" r="36" fill={bg} />
        <path d="M-10 218c54-36 106-36 160 0s106 36 160 0v80H-10Z" fill={secondary} opacity="0.45" />
        <g transform="translate(150 162)" fill="none" stroke={ink} strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M0 10c-22-18-50-22-78-12v62c28-10 56-6 78 12" fill={ink} fillOpacity="0.14" />
          <path d="M0 10c22-18 50-22 78-12v62c-28-10-56-6-78 12" fill={ink} fillOpacity="0.22" />
          <path d="M0 10v62" />
        </g>
        <path d="M74 62l3 8 8 3-8 3-3 8-3-8-8-3 8-3 3-8Z" fill={accent} opacity="0.88" />
        <circle cx="114" cy="94" r="2.6" fill={ink} opacity="0.7" />
        <circle cx="52" cy="126" r="2" fill={ink} opacity="0.55" />
      </>
    );
  }

  if (topic === 'comic') {
    return wrap(
      <>
        <g stroke={ink} strokeOpacity="0.14" strokeWidth="14">
          <path d="M-40 120 120 -40M-40 200 200 -40M100 280 340 40" />
        </g>
        <g transform="translate(160 128) rotate(-8)">
          <rect x="-86" y="-56" width="172" height="104" rx="28" fill={accent} />
          <path d="M-38 44-56 76-8 46Z" fill={accent} />
          <rect x="-56" y="-22" width="112" height="12" rx="6" fill={secondary} opacity="0.85" />
          <rect x="-56" y="4" width="76" height="10" rx="5" fill={secondary} opacity="0.55" />
        </g>
        <path d="M72 64l6 15 16 2-12 11 3 16-13-8-14 8 3-16-12-11 16-2 7-15Z" fill={ink} opacity="0.92" />
        <circle cx="242" cy="196" r="14" fill={secondary} opacity="0.8" />
        <circle cx="62" cy="204" r="7" fill={accent} opacity="0.85" />
      </>
    );
  }

  if (topic === 'general') {
    return wrap(
      <>
        <g fill="none" stroke={secondary} strokeWidth="1.5" opacity="0.72">
          <circle cx="164" cy="126" r="96" />
          <circle cx="164" cy="126" r="68" strokeDasharray="6 6" />
          <ellipse cx="164" cy="126" rx="96" ry="34" />
          <ellipse cx="164" cy="126" rx="34" ry="96" />
        </g>
        <polygon points="164,52 184,126 164,200 144,126" fill={accent} />
        <polygon points="164,52 184,126 164,126" fill={ink} opacity="0.32" />
        <circle cx="164" cy="126" r="11" fill={bg} stroke={ink} strokeWidth="3" />
        <circle cx="60" cy="70" r="3" fill={accent} opacity="0.85" />
        <circle cx="246" cy="206" r="2.6" fill={ink} opacity="0.65" />
      </>
    );
  }

  // science (default)
  return wrap(
    <>
      <g transform="translate(152 126)" fill="none" stroke={secondary} strokeWidth="2.2">
        <ellipse rx="108" ry="38" transform="rotate(28)" />
        <ellipse rx="108" ry="38" transform="rotate(-28)" />
        <ellipse rx="108" ry="38" />
      </g>
      <circle cx="152" cy="126" r="27" fill={accent} />
      <circle cx="222" cy="76" r="7.5" fill={ink} />
      <circle cx="96" cy="180" r="6" fill={secondary} />
      <path d="M32 236c16-56 52-70 80-40 28-30 64-16 80 40-30 36-64 36-80 10-16 26-50 26-80-10Z" fill={secondary} opacity="0.22" />
      <path d="M112 196c10 22 10 46 0 68" stroke={secondary} strokeWidth="2" opacity="0.5" fill="none" />
    </>
  );
}

interface BookCoverProps {
  book: Pick<BookItem, 'title' | 'series' | 'stage' | 'topics' | 'lexile' | 'lexilePrefix' | 'lexileLabel' | 'lexileSource'>;
  customTopics?: CustomTopicDef[];
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

/**
 * 纯前端动态生成精装科普杂志封面（3:4 比例 + 书脊暗影 + 纸质噪点颗粒 + 9 大题材定制插画）
 * - 完整兼容 Stage 0、NC/IG/HL 官方前缀、本地估算（~XXX L）、未评级与可扩展自定义标签
 */
function BookCoverInner({ book, customTopics = [], size = 'sm', className = '' }: BookCoverProps) {
  const topic = book.topics[0] ?? 'science';
  const palette = resolveCoverPalette(topic, customTopics);
  const variant = getBookCoverVariant(book.title);
  const displayTitle = getCoverDisplayTitle(book.title);
  const lexileText = formatBookLexile(book);

  const isLarge = size === 'lg';
  const isMedium = size === 'md';
  const showText = isLarge || isMedium;

  const titleSizeClass = isLarge
    ? displayTitle.length > 34
      ? 'text-[15px]'
      : displayTitle.length > 22
        ? 'text-[18px]'
        : 'text-[22px]'
    : 'text-[11px]';

  return (
    <div
      className={`cover-grain book-cover-3d relative aspect-[3/4] shrink-0 overflow-hidden rounded-[10px] shadow-[0_14px_28px_-12px_rgba(0,0,0,0.48)] ring-1 ring-black/10 ${className}`}
      style={{ backgroundColor: palette.bg, color: palette.ink }}
      aria-hidden="true"
      title={getTopicMeta(topic, customTopics).label}
    >
      <CoverArt topic={topic} palette={palette} variant={variant} />

      {/* 底部渐隐遮罩保证书名对比度 */}
      <div
        className="pointer-events-none absolute inset-0 z-[6]"
        style={{
          background: `linear-gradient(to top, ${palette.bg} 4%, ${palette.bg}d6 30%, ${palette.bg}26 58%, transparent 74%)`,
        }}
      />

      {/* 斜向印刷铜版纸漫射反光 */}
      <div
        className="pointer-events-none absolute inset-0 z-[8]"
        style={{
          background: 'linear-gradient(128deg, rgba(255,255,255,0.14) 0%, transparent 42%, rgba(0,0,0,0.10) 100%)',
        }}
      />

      {/* 实体精装书脊左侧暗影与双线压痕折痕 */}
      <div className="pointer-events-none absolute inset-y-0 left-0 z-10 w-[7.5%] bg-gradient-to-r from-black/30 via-black/8 to-transparent" />
      <div className="pointer-events-none absolute inset-y-0 left-[7%] z-10 w-px bg-black/25" />
      <div className="pointer-events-none absolute inset-y-0 left-[8%] z-10 w-px bg-white/18" />

      {/* 实体书右侧奶油纸页切口厚度（中/大封面专属） */}
      {showText && (
        <div
          className="pointer-events-none absolute inset-y-[3px] right-0 z-10 w-[3px] rounded-r-[2px]"
          style={{
            background: 'linear-gradient(to left, rgba(252, 248, 238, 0.52), rgba(252, 248, 238, 0.14))',
          }}
        />
      )}

      <div className="relative z-10 flex h-full flex-col justify-between p-[9%] pl-[13%]">
        <div className="flex items-center justify-between gap-1 whitespace-nowrap">
          <span
            className={`font-sans font-extrabold uppercase leading-none tracking-[0.14em] ${
              isLarge ? 'text-[7.5px]' : isMedium ? 'text-[6.5px]' : 'text-[6.5px]'
            }`}
          >
            {showText ? 'LexiScope' : 'LS'}
          </span>
          <span
            className={`font-mono-num font-bold uppercase leading-none tracking-[0.1em] opacity-75 ${
              isLarge ? 'text-[7.5px]' : 'text-[6px]'
            }`}
          >
            No.{palette.index}
          </span>
        </div>

        {showText ? (
          <div className="min-w-0">
            <div
              className={`rounded-full ${isLarge ? 'mb-2 h-[3px] w-8' : 'mb-1.5 h-[2px] w-4'}`}
              style={{ backgroundColor: palette.accent }}
            />
            <div
              className={`font-editorial font-semibold leading-[1.08] tracking-[-0.01em] ${titleSizeClass}`}
              style={{
                display: '-webkit-box',
                WebkitLineClamp: isLarge ? 3 : 3,
                WebkitBoxOrient: 'vertical',
                overflow: 'hidden',
              }}
            >
              {displayTitle}
            </div>
            <div
              className={`mt-1.5 truncate font-sans font-bold uppercase opacity-72 ${
                isLarge ? 'text-[7.5px] tracking-[0.14em]' : 'text-[6px] tracking-[0.1em]'
              }`}
            >
              {book.series}
            </div>
            {isLarge ? (
              <div className="mt-2.5 flex items-center gap-1.5 whitespace-nowrap overflow-hidden font-mono-num text-[7.5px] font-bold uppercase tracking-[0.06em] opacity-85">
                <span className="truncate">{lexileText}</span>
                <span className="h-1 w-1 shrink-0 rounded-full bg-current opacity-60" />
                <span className="shrink-0">S{book.stage}</span>
                <span className="h-1 w-1 shrink-0 rounded-full bg-current opacity-60" />
                <span className="shrink-0">{palette.shortLabel}</span>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="flex items-end justify-between">
            <span className="h-[2px] w-4 rounded-full" style={{ backgroundColor: palette.accent }} />
            <span className="font-mono-num text-[6px] font-bold uppercase tracking-[0.08em] opacity-75">
              {palette.shortLabel}
            </span>
          </div>
        )}
      </div>

      <div className="pointer-events-none absolute inset-0 z-20 rounded-[inherit] ring-1 ring-inset ring-white/10" />
    </div>
  );
}

export const BookCover = memo(BookCoverInner);
BookCover.displayName = 'BookCover';

interface SeriesCoverStackProps {
  primaryTopic: TopicKey;
  customTopics?: CustomTopicDef[];
  stage: Stage;
  className?: string;
}

/**
 * 系列书架头部专属「叠放双书封」小视觉，一眼识别为成套系列书
 */
function SeriesCoverStackInner({ primaryTopic, customTopics = [], stage, className = '' }: SeriesCoverStackProps) {
  const palette = resolveCoverPalette(primaryTopic, customTopics);
  const backTopic: BuiltInTopicKey =
    primaryTopic === 'space'
      ? 'engineering'
      : primaryTopic === 'ocean'
        ? 'science'
        : primaryTopic === 'science'
          ? 'ocean'
          : 'space';
  const backPalette = COVER_PALETTES[backTopic];

  return (
    <div className={`relative h-[46px] w-[42px] shrink-0 ${className}`} aria-hidden="true">
      <div
        className="absolute left-0 top-1 h-[38px] w-[28px] -rotate-6 rounded-[5px] shadow-sm ring-1 ring-black/15"
        style={{ backgroundColor: backPalette.bg }}
      >
        <div
          className="absolute bottom-1.5 left-1.5 h-[2px] w-3 rounded-full opacity-80"
          style={{ backgroundColor: backPalette.accent }}
        />
      </div>
      <div
        className="cover-grain relative left-2.5 top-0.5 flex h-[40px] w-[30px] flex-col justify-between overflow-hidden rounded-[6px] p-1 pl-1.5 shadow-[0_6px_14px_-6px_rgba(0,0,0,0.45)] ring-1 ring-white/15"
        style={{ backgroundColor: palette.bg, color: palette.ink }}
      >
        <div className="pointer-events-none absolute inset-y-0 left-0 w-[12%] bg-black/22" />
        <span className="relative z-10 font-mono-num text-[6px] font-extrabold leading-none opacity-85">
          S{stage}
        </span>
        <div className="relative z-10 flex items-center justify-between">
          <span className="h-[2px] w-3 rounded-full" style={{ backgroundColor: palette.accent }} />
          <span className="font-mono-num text-[5.5px] font-bold leading-none opacity-75">
            {palette.index}
          </span>
        </div>
      </div>
    </div>
  );
}

export const SeriesCoverStack = memo(SeriesCoverStackInner);
SeriesCoverStack.displayName = 'SeriesCoverStack';
