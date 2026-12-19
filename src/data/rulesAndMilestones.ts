import type {
  BookItem,
  BuiltInTopicKey,
  CustomTopicDef,
  LexilePrefix,
  ReadingFeeling,
  Stage,
  TopicKey,
} from '../types/lexiscope';

export interface TopicMeta {
  key: TopicKey;
  label: string;
  enLabel: string;
  color: string;
  softBg: string;
  isCustom?: boolean;
  aliases?: string[];
}

export const TOPICS: TopicMeta[] = [
  { key: 'space', label: '太空宇宙', enLabel: 'SPACE', color: '#0284C7', softBg: 'rgba(2, 132, 199, 0.12)' },
  { key: 'ocean', label: '海洋生物', enLabel: 'OCEAN', color: '#0D9488', softBg: 'rgba(13, 148, 136, 0.12)' },
  { key: 'disaster', label: '自然灾害', enLabel: 'DISASTER', color: '#D97706', softBg: 'rgba(217, 119, 6, 0.13)' },
  { key: 'engineering', label: '机械工程', enLabel: 'ENGINEERING', color: '#4F46E5', softBg: 'rgba(79, 70, 229, 0.12)' },
  { key: 'ancient', label: '古文明考古', enLabel: 'ANCIENT', color: '#B45309', softBg: 'rgba(180, 83, 9, 0.12)' },
  { key: 'science', label: '自然科学', enLabel: 'SCIENCE', color: '#15803D', softBg: 'rgba(21, 128, 61, 0.12)' },
  { key: 'story', label: '故事小说', enLabel: 'STORY', color: '#BE185D', softBg: 'rgba(190, 24, 93, 0.12)' },
  { key: 'comic', label: '漫画绘本', enLabel: 'COMIC', color: '#EA580C', softBg: 'rgba(234, 88, 12, 0.12)' },
  { key: 'general', label: '自由泛读', enLabel: 'FREE READ', color: '#6D28D9', softBg: 'rgba(109, 40, 217, 0.12)' },
];

export const VALID_TOPIC_KEYS = new Set<string>(TOPICS.map((t) => t.key));

/** 每本书最多选择的主题标签数：1 个主标签 + 最多 2 个副标签 */
export const MAX_BOOK_TOPICS = 3;

export const TOPIC_MAP: Record<BuiltInTopicKey, TopicMeta> = TOPICS.reduce(
  (acc, item) => {
    acc[item.key as BuiltInTopicKey] = item;
    return acc;
  },
  {} as Record<BuiltInTopicKey, TopicMeta>
);

export const CUSTOM_TOPIC_PALETTE: ReadonlyArray<{ name: string; color: string; softBg: string }> = [
  { name: '湖蓝', color: '#0369A1', softBg: 'rgba(3, 105, 161, 0.12)' },
  { name: '青绿', color: '#0F766E', softBg: 'rgba(15, 118, 110, 0.12)' },
  { name: '森绿', color: '#166534', softBg: 'rgba(22, 101, 52, 0.12)' },
  { name: '琥珀', color: '#C2410C', softBg: 'rgba(194, 65, 12, 0.12)' },
  { name: '绯红', color: '#9F1239', softBg: 'rgba(159, 18, 57, 0.12)' },
  { name: '靛紫', color: '#4338CA', softBg: 'rgba(67, 56, 202, 0.12)' },
  { name: '梅紫', color: '#7E22CE', softBg: 'rgba(126, 34, 206, 0.12)' },
  { name: '岩灰', color: '#334155', softBg: 'rgba(51, 65, 85, 0.13)' },
];

export function getAllTopics(customTopics: CustomTopicDef[] = []): TopicMeta[] {
  const seen = new Set<string>(TOPICS.map((t) => t.key));
  const merged: TopicMeta[] = [...TOPICS];
  for (const item of customTopics) {
    if (!item || !item.key || !item.label || seen.has(item.key)) continue;
    seen.add(item.key);
    merged.push({
      key: item.key,
      label: item.label,
      enLabel: (item.enLabel?.trim() || item.label).toUpperCase(),
      color: item.color,
      softBg: item.softBg,
      isCustom: true,
      aliases: item.aliases,
    });
  }
  return merged;
}

export function getTopicMeta(key: TopicKey, customTopics: CustomTopicDef[] = []): TopicMeta {
  const builtIn = (TOPIC_MAP as Record<string, TopicMeta | undefined>)[key];
  if (builtIn) return builtIn;
  const custom = customTopics.find((t) => t.key === key);
  if (custom) {
    return {
      key: custom.key,
      label: custom.label,
      enLabel: (custom.enLabel?.trim() || custom.label).toUpperCase(),
      color: custom.color,
      softBg: custom.softBg,
      isCustom: true,
      aliases: custom.aliases,
    };
  }
  return {
    key,
    label: String(key || '自由泛读'),
    enLabel: String(key || 'TOPIC').toUpperCase(),
    color: '#475569',
    softBg: 'rgba(71, 85, 105, 0.12)',
    isCustom: true,
  };
}

export const STAGE_META: Record<
  Stage,
  { title: string; badge: string; lexileRange: string; conduitLabel: string; hint: string }
> = {
  0: {
    title: 'Level 1 无痛热身',
    badge: 'Stage 0 热身',
    lexileRange: '320L–600L',
    conduitLabel: 'Stage 0 · Level 1 无痛热身（320L–600L）',
    hint: 'NG Kids 与 DK Readers Level 1 入门版，先刷 5–10 本建立「10 分钟无痛读完纯英文书」的心流自信',
  },
  1: {
    title: '筑基心流与章节书起飞',
    badge: 'Stage 1',
    lexileRange: '490L–670L',
    conduitLabel: 'Stage 1 · 图鉴点火 → 章节过渡 → I Survived 心流（490L–670L）',
    hint: '第 1–2 周刷 NG Kids / DK 图鉴点火，第 3–6 周神奇校车与 Fact Tracker 过渡，第 7–8 周 I Survived 冲刺 12 万词+',
  },
  2: {
    title: '进阶纯科普与科学家传记',
    badge: 'Stage 2',
    lexileRange: '710L–840L + HL680L',
    conduitLabel: 'Stage 2 · 进阶纯科普、Who Was 传记与火星救援彩蛋',
    hint: '稳定驾驭 700L–840L 科普长文与人物传记，并可提前尝鲜日志体硬核科幻《火星救援》',
  },
  3: {
    title: '高阶图鉴与《DK 透视眼》圆梦',
    badge: 'Stage 3',
    lexileRange: 'IG850L–1100L',
    conduitLabel: 'Stage 3 · DK findout!、DK 高阶与原版《DK 透视眼》',
    hint: '解锁 DK findout!、DK Readers 高阶与原版《DK 透视眼》，迈向成年人硬核趣味科普自由',
  },
};

export interface LexilePrefixMeta {
  code: LexilePrefix;
  nameZh: string;
  shortExplain: string;
}

export const LEXILE_PREFIX_META: Record<LexilePrefix, LexilePrefixMeta> = {
  NC: {
    code: 'NC',
    nameZh: 'Non-Conforming（内容轻松·句法偏高）',
    shortExplain: 'NC（Non-Conforming）：题材轻松适龄较低，但词汇与句法偏高，适合在轻松科普中自然拔高阅读力。',
  },
  IG: {
    code: 'IG',
    nameZh: 'Illustrated Guide（图文百科图鉴）',
    shortExplain: 'IG（Illustrated Guide）：全彩图文图鉴/百科，配图丰富且模块化短段，实际阅读体感常比同蓝思纯文字更友好。',
  },
  HL: {
    code: 'HL',
    nameZh: 'High-Low（高趣味·低语言门槛）',
    shortExplain: 'HL（High-Low）：内容成熟精彩但句法门槛较低，极适合成年人无痛拉高英文原版阅读量。',
  },
};

export function formatBookLexile(
  book: Pick<BookItem, 'lexile' | 'lexilePrefix' | 'lexileLabel' | 'lexileSource'>
): string {
  if (book.lexileLabel && book.lexileLabel.trim()) {
    return book.lexileLabel.trim();
  }
  if (typeof book.lexile === 'number' && Number.isFinite(book.lexile)) {
    const prefix = book.lexilePrefix ?? '';
    const core = `${prefix}${book.lexile}L`;
    return book.lexileSource === 'estimated' ? `~${core}` : core;
  }
  return '未评级';
}

export function getBookLexileTooltip(
  book: Pick<BookItem, 'lexile' | 'lexilePrefix' | 'lexileLabel' | 'lexileSource'>
): string | undefined {
  const parts: string[] = [];
  if (book.lexilePrefix && LEXILE_PREFIX_META[book.lexilePrefix]) {
    parts.push(LEXILE_PREFIX_META[book.lexilePrefix].shortExplain);
  }
  if (book.lexile === null) {
    parts.push('暂无公开官方单本蓝思值，建议结合所属阶段与「两页最多查 1 词」体感直接试读几页。');
  } else if (book.lexileSource === 'estimated') {
    parts.push('基于本地英文文本可读性算法估算（仅供参考，误差约 ±80–120L），可点击「查官方蓝思 ↗」在 Lexile Hub 核验。');
  } else if (book.lexileSource === 'ai_verified') {
    parts.push('蓝思值由外部 AI 经多平台交叉校验录入，可在 Lexile Hub 复核。');
  } else if (book.lexileSource === 'open_library') {
    parts.push('蓝思值来自 Open Library 公开书目目录，可在 Lexile Hub 复核。');
  }
  return parts.length > 0 ? parts.join(' ') : undefined;
}

export interface FeelingMeta {
  value: ReadingFeeling;
  label: string;
  readingSub: string;
  listeningSub: string;
  factor: number;
}

export const FEELING_OPTIONS: FeelingMeta[] = [
  {
    value: 'flow',
    label: '心流上头',
    readingSub: '忘掉是英文 ×1.15',
    listeningSub: '听得入迷 ×1.15',
    factor: 1.15,
  },
  {
    value: 'just_right',
    label: '刚好丝滑',
    readingSub: '两页 ≤ 1 词 ×1.0',
    listeningSub: '大意清晰 ×1.0',
    factor: 1.0,
  },
  {
    value: 'easy',
    label: '太简单了',
    readingSub: '零生词舒适区 ×0.75',
    listeningSub: '完全无压力 ×0.75',
    factor: 0.75,
  },
  {
    value: 'hard',
    label: '卡壳 / 无聊',
    readingSub: '偏难或提不起劲 ×0.4',
    listeningSub: '听不懂或走神 ×0.4',
    factor: 0.4,
  },
];

export const FEELING_FACTOR_MAP: Record<ReadingFeeling, number> = {
  flow: 1.15,
  just_right: 1.0,
  easy: 0.75,
  hard: 0.4,
};

export interface GoldenRule {
  id: number;
  title: string;
  body: string;
  quote?: string;
  timestamp?: string;
}

export const GOLDEN_RULES: GoldenRule[] = [
  {
    id: 1,
    title: '两页最多查 1 词',
    body: '不影响主线理解就直接滑过，保住像小时候翻画册一样的沉浸心流。',
  },
  {
    id: 2,
    title: '放过科普专词',
    body: '恐龙名、矿石、星体、拉丁学名看图知道是什么就行，不查也不背。',
  },
  {
    id: 3,
    title: 'Mac 电子版防破戒配置',
    body: '在 macOS「词典 App → 设置」中将英英词典（New Oxford American Dictionary）拖到第一位，三指查词不看中文；图鉴 PDF 用「预览」双页看，章节书用「Apple Books」暖色底色看。',
  },
  {
    id: 4,
    title: '绝不看中英双语版',
    body: '下载电子书时避开 Bilingual / 双语版。母语拐杖会让大脑跳过英文解码，习得效率趋近于零。',
  },
  {
    id: 5,
    title: '无趣或太难立刻换书',
    body: '选书永远优先于坚持，读得卡壳不是毅力不够，而是还没落进你的 i+1 舒适甜区。',
    quote: 'Content is king · Grammar takes care of itself',
    timestamp: '00:07:48 / 00:09:34 / 00:16:27',
  },
];

export interface HourMilestone {
  hours: number;
  label: string;
  detail: string;
}

export const HOUR_MILESTONES: HourMilestone[] = [
  { hours: 11, label: '11h 破冰', detail: '跨过启动摩擦，进入纯英文科普阅读节奏' },
  { hours: 100, label: '100h 质变', detail: '摆脱中文心译，高频句型与语感开始自然浮现' },
  { hours: 200, label: '200h 十年对照', detail: '相当于传统 10 年英语课堂的有效可理解输入总量' },
  { hours: 247, label: '247h 跃升线', detail: 'Mr. Tanaka 实证标杆（自由阅读 247h 托业提分 180 分）' },
];

export const KAREN_BOOK_BENCHMARK = 66;
