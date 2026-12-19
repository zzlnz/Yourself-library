export type Stage = 0 | 1 | 2 | 3;
export type LexilePrefix = 'NC' | 'IG' | 'HL';
export type LexileSource = 'official' | 'ai_verified' | 'open_library' | 'estimated' | 'manual';
export type BookStatus = 'want' | 'reading' | 'done' | 'dropped';
export type BuiltInTopicKey =
  | 'space'
  | 'ocean'
  | 'disaster'
  | 'engineering'
  | 'ancient'
  | 'science'
  | 'story'
  | 'comic'
  | 'general';
export type TopicKey = BuiltInTopicKey | (string & {});

export interface CustomTopicDef {
  key: string;
  label: string;
  enLabel?: string;
  color: string;
  softBg: string;
  aliases?: string[];
  createdAt: number;
}

export type OptionalBookPromptFieldId = 'highlightZh' | 'recommendedFormat' | 'stage';

export interface AiPromptConfig {
  enabledOptionalFields: OptionalBookPromptFieldId[];
  includeAbilityContext: boolean;
  extraInstruction?: string;
  customTemplate?: string;
}
export type ReadingFeeling = 'flow' | 'just_right' | 'easy' | 'hard';
export type IeltsCalcMode = 'lr_only' | 'overall';
export type ThemePreference = 'system' | 'light' | 'dark';
export type RecommendedFormat = 'PDF' | 'EPUB' | 'EPUB / PDF';
export type NavTab = 'today' | 'library' | 'audio' | 'progress';

export interface FeelingRecord {
  id: string;
  date: string; // YYYY-MM-DD
  feeling: ReadingFeeling;
  mediaType?: 'reading' | 'listening';
  bookId: string;
  bookTitle: string;
  bookLexile: number | null;
  /** 绑定的听读日志 ID；同一日志重复改选体感时覆盖同一条历史 */
  logId?: string;
  createdAt: number;
}

export interface IeltsProfileConfig {
  enabled: boolean; // 是否在「复利进度」显示雅思能力映射卡片
  baselineIelts: number; // 起点分或最新实考锚点分（3.0 - 8.5）
  targetIelts: number; // 目标分（3.5 - 9.0）
  mode: IeltsCalcMode; // 'lr_only' 仅听读 | 'overall' 雅思四科总分
  anchorTimestamp: number; // 锚点生效时间戳（0 表示累计所有历史记录）
  countObservedFactor?: boolean; // 雅思计划器是否按个人实测均效推算（持久化，默认 true）
}

export type BookMatchLevel = 'easy' | 'fluent' | 'i_plus_1' | 'stretch' | 'too_hard' | 'unrated';

export interface UserProfile {
  estimatedLexile: number; // FVR 选书中心蓝思（向下兼容缓存值；运行时由统一能力模型实时同步）
  fvrLexileOffset?: number; // 向下兼容字段：当前生效的官方能力与通畅上限差值
  fvrBias?: number; // 个人体感修正值（默认 0L，范围 -180L ~ +180L；正值偏挑战，负值偏轻松）
  dailyReadGoalMin: number; // 默认 20
  dailyListenGoalMin: number; // 默认 10
  theme: ThemePreference; // 默认 'system'
  manualWords: number; // 手动补录的零散网站科普阅读词数
  ieltsConfig?: IeltsProfileConfig; // 统一语言能力锚点与雅思映射配置
  aiPromptConfig?: AiPromptConfig; // 可拓展 AI 提示词与 Excel 模板字段配置
  updatedAt: number;
}

export interface LanguageAbilitySnapshot {
  /** 当前精确雅思能力分（起点锚点 + 锚点后逐条加权有效小时推进） */
  currentIeltsExact: number;
  /** 雅思 0.5 展示档 */
  currentIeltsBand: number;
  /** 对应 CEFR 等级（A2 / B1 / B2 / C1 / C2） */
  cefr: string;
  /** MetaMetrics 官方精读能力蓝思（75% 理解率参考上限，如 5.0 -> 1090L） */
  abilityLexile: number;
  /** 锚点时的官方精读能力蓝思 */
  baselineAbilityLexile: number;
  /** 按当前能力自适应计算出的基础偏移（A2 约 190L -> B1 约 420L -> C1 约 500L） */
  baseAdaptiveOffset: number;
  /** 个人体感修正（默认 0L；正值提高通畅/i+1 区间，负值降低区间） */
  fvrBias: number;
  /** 当前实际生效偏移（abilityLexile - fluentRange.max） */
  fvrLexileOffset: number;
  /** 通畅阅读区间（几乎不查词、95%+ 理解率，最适合顺畅连刷与建立心流） */
  fluentRange: { min: number; max: number };
  /** 黄金 i+1 区间（略高于通畅上限，两页最多查 1 词，词汇吸收最快） */
  iPlusOneRange: { min: number; max: number };
  /** 综合推荐中心蓝思（通畅与 i+1 交界处，用于推荐排序） */
  fvrTargetLexile: number;
  /** 综合 FVR 推荐窗（覆盖通畅区 + 黄金 i+1 区） */
  fvrWindow: { min: number; max: number };
}

export interface BookCloudPdfMeta {
  bytes: number;
  fileName: string;
  updatedAt: number;
}

export interface BookCloudAudioMeta {
  bytes: number;
  fileName: string;
  mimeType?: string;
  durationSec?: number;
  updatedAt: number;
}

export interface BookItem {
  id: string;
  title: string;
  author?: string; // 英文原版作者名
  exactSearchTitle?: string; // 精确英文书名，用于一键复制搜书
  series: string; // 狭窄阅读分组键
  seriesSearchKeyword?: string; // 合集快捷搜索词
  stage: Stage;
  weekHint?: string; // 如 "W0 Level 1 热身" / "W1–2 图鉴点火" / "W3–6 科普章节书过渡"
  batchLabel?: string; // 如 "热身批" / "第一批" ~ "第五批"
  lexile: number | null; // 官方蓝思数值，无公开单本蓝思值时为 null
  lexilePrefix?: LexilePrefix; // 如 'NC' | 'IG' | 'HL'
  lexileLabel?: string; // 如 "IG870L" / "HL680L" / "NC600L" / "L1 未评级" / "未评级"
  lexileSource?: LexileSource; // 蓝思来源：official | open_library | estimated | manual
  topics: TopicKey[];
  estimatedWords: number;
  recommendedFormat?: RecommendedFormat;
  highlightZh?: string; // 中文一句话科普亮点
  status: BookStatus;
  progressPercent: number; // 0 - 100
  isPinned?: boolean; // 多本并读时的首页置顶主读
  isAcquired?: boolean; // 是否已下载入库
  formatNote?: string; // 如 "Mac 预览 PDF / Apple Books"
  personalNote?: string; // 读完后的趣味科普冷知识 / 感受
  lastFeeling?: ReadingFeeling;
  isCustom?: boolean;
  userEditedMeta?: boolean; // 用户通过覆盖导入或编辑主动修订过书目元数据，种子合并时优先保留
  trashedAt?: number; // 移入垃圾箱时的时间戳（毫秒）
  finishedAt?: string; // YYYY-MM-DD
  completedCount?: number; // 累计完整读完遍数（支持二刷/重读保留历史复利；老数据 status==='done' 视作 1）
  previousProgressBeforeDone?: number; // 标为读完前的进度百分比，便于误触撤回时精准还原
  cloudPdf?: BookCloudPdfMeta; // 云端 R2 私有 PDF 轻量元信息（严禁塞入二进制或 base64）
  cloudAudio?: BookCloudAudioMeta; // 云端 R2 私有音频轻量元信息
  updatedAt: number;
}

export interface AudioResource {
  id: string;
  name: string;
  stage: Stage;
  type: 'video' | 'podcast' | 'audiobook';
  topics: TopicKey[];
  pairedSeries?: string[];
  description: string;
  url?: string;
  isCustom?: boolean;
  updatedAt: number;
}

export interface InputLog {
  id: string;
  date: string; // YYYY-MM-DD
  type: 'reading' | 'listening';
  durationMinutes: number;
  effectiveFactor?: number; // 质量加权系数（默认 1.0；心流 1.15 / 丝滑 1.0 / 太简单 0.75 / 卡壳无聊 0.40）
  bookOrResourceId?: string;
  titleSnapshot?: string;
  feeling?: ReadingFeeling;
  createdAt: number;
}

export interface LexiScopeState {
  schemaVersion: number;
  profile: UserProfile;
  books: BookItem[];
  trashedBooks: BookItem[]; // 软删除移入垃圾箱的书目（保留原系列、进度、遍数与笔记）
  permanentlyDeletedBookIds: string[]; // 从垃圾箱彻底删除的书目 ID 墓碑（防止内置书或云同步复活）
  /** 彻底删除墓碑时间戳（ms），用于仓库书重装后在多端合并时解除旧墓碑 */
  bookTombstoneTimestamps?: Record<string, number>;
  customTopics: CustomTopicDef[]; // 用户可扩展的自定义主题标签
  audioResources: AudioResource[];
  logs: InputLog[];
  deletedLogIds: string[];
  feelingHistory: FeelingRecord[];
}

export interface AccountUser {
  id: string;
  username: string;
  createdAt: number;
}

export interface AccountSession {
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt: number;
  user: AccountUser;
}

export type AccountSyncPhase =
  | 'signed-out'
  | 'connecting'
  | 'syncing'
  | 'synced'
  | 'offline'
  | 'error';

export interface AccountSyncSnapshot {
  user: AccountUser | null;
  phase: AccountSyncPhase;
  realtimeConnected: boolean;
  lastSyncedAt?: number;
  error?: string;
}

export interface FeelingAdvice {
  kind: 'level_up' | 'step_down' | 'flow' | 'none';
  title: string;
  message: string;
  suggestedLexile?: number;
  alternativeBooks?: BookItem[];
}

export interface PairedAudioRecommendation {
  resource: AudioResource;
  reason: string;
  isExactSeriesMatch: boolean;
}
