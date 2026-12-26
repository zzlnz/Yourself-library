# LexiScope（科读镜）— 产品需求规格说明书（PRD / README v3.1 官方蓝思核验终稿）

**文档定位**：面向 AI 编程（Google Antigravity）从零构建的单一事实来源（Single Source of Truth）  
**产品形态**：本地优先（Local-First）、零后端、高颜值个人科普英文听读决策与复利记录看板  
**目标用户**：阅读词汇量约 2,500、起步蓝思值 **450L–600L**、极度喜欢《DK 透视眼》《环球少年地理》这类趣味科普、主力在 **Mac 上看电子版（PDF / EPUB）** 的学习者  
**v3.1 更新说明**：全部内置书目的蓝思值均经 MetaMetrics Lexile Hub、Penguin Random House、Scholastic、OverDrive、Epic、RIF、Bookroo 与 DK 官方蓝思目录逐本核验，按真实难度重排了 Stage 1–3 书单，并在数据模型中原生支持 `NC` / `IG` / `HL` 蓝思前缀与无官方蓝思值（`null`）展示。

---

## 1. 为什么要做这个软件（Why & 产品灵魂）

### 1.1 缘起与真实痛点
本产品源自用户看完 B 站 UP 主罗肖尼《这个视频将会颠覆你对英语学习的认知——总述·阅读篇》（BV1aD4y127GE）后的行动共鸣：成年人 95% 的外语流利能力来自**大量、有趣、可理解（i+1）的听读输入**，自由阅读的提分效率是传统课堂的 2–3 倍（Mr. Tanaka 247 小时托业提分 180 分，传统课程 500 小时仅 135 分）。

用户**不想**在网页里阅读电子书（阅读本身在 Mac 自带的「预览」双页看图鉴 PDF、或「Apple Books」看章节书里完成），而是面临三个纯粹靠聊天记录和意志力无法解决的痛点：
1. **看过文字书单就忘**：每天想看书时不知道今天该接着看哪一本、下一阶段该换什么系列。
2. **前两个月弹药容易断档**：只看 15 本薄图鉴（约 1.5 万词）不到两周就会刷完，必须把“图鉴点火 → 科普探险章节书 → 灾难大片心流”无缝衔接起来，才能稳稳扛起前 60 天 **12 万词+** 的有效输入量。
3. **慢热期缺乏复利实感**：可理解输入需要 3 个月、100 小时才见质变，需要一个没有焦虑惩罚、但能直观看见“输入时长与阅读词数在滚雪球”的专属空间。

**一句话定位**：LexiScope 不是电子书阅读器，也不是背单词 App，而是**把你稳稳留在“像小时候翻《DK 透视眼》一样快乐的英文科普心流”里的私人听读执行看板**。

### 1.2 视频理论到产品机制的 1-to-1 映射

| 视频核心理论（Krashen） | 在 LexiScope 中的具体设计 |
| :--- | :--- |
| **可理解输入（i+1）** | 蓝思值（Lexile）定位与推荐区间（`当前值 -100L ~ +50L`，默认 `520L` 起步），自动推荐匹配难度的下一本书；支持显示 `NC` / `IG` / `HL` 前缀及悬停解释 |
| **狭窄阅读（Narrow Reading）** | 书单按“系列”和“科普主题”聚合，提供**同系列连读进度条**，督促连刷同系列吃满高频词复现红利 |
| **情感过滤假说（Affective Filter）** | Apple Editorial + DK/国家地理杂志质感；无弹窗催促、无断签惩罚、无测试打分羞辱 |
| **复利时间锚点** | 仪表盘内置视频实证里程碑：**`11h 破冰 → 100h 质变 → 200h（10 年传统课堂有效输入对照）→ 247h（Mr. Tanaka 跃升线）`** 与 **`66 本（Karen 一年分级阅读标杆）`** |
| **防破戒心流铁律** | 首页内置可折叠“执行铁律与视频金句卡”，含 Mac 电子版专属防中文查词配置提示 |

### 1.3 Anti-Goals（明确坚决不做的功能，严禁开发偏题）
- **不做**网页端电子书阅读器（不解析 `.epub` / `.pdf` 正文，不内置词典查词，不做 TTS 朗读）。
- **不做**任何背单词卡片机、艾宾浩斯强制复习、语法选择题或应试打分测验。
- **不做**中英双语对照功能、连胜断签清零惩罚、焦虑红点或社交排行榜。

---

## 2. 核心功能模块规格（4 栏极简导航）

全局采用 4 栏清晰导航：**`今日行动` / `科普书单` / `有声清单` / `复利进度`**，桌面端与移动端均顺畅操作。

### 模块 A：今日行动台（Today's Compass — 首页首屏）
1. **“今天看这本”主卡片**：
   - 自动置顶当前状态为 `在读` 的书（展示书名、系列、官方蓝思值标签如 `520L` / `IG870L` / `HL680L`、预估词数、当前阅读进度条、阶段/周次标签）。
   - 若暂无在读书籍，系统按用户当前蓝思值与推荐顺序自动推选 1 本最契合的下一本书，点击 `开始读这本` 一键置顶。
   - 快捷操作区：`+10m` / `+20m` / `+30m` 一键记阅读时长、拖动更新进度百分比、`标记已读完`（自动记录完成日期并累加词数）。
2. **今日 30 分钟轻目标（无惩罚）**：
   - 双进度环展示今日 **阅读 20 分钟 + 有声输入 10 分钟**。
   - 配套有声快捷栏：展示当前阶段推荐的 1 个科普音视频源，支持外链直达与 `+10m` 一键记听力。
3. **可折叠“核心执行铁律 & 视频金句”备忘卡**：
   - 五条核心铁律：
     1. **两页最多查 1 词**：不影响主线直接滑过，保住阅读心流。
     2. **放过科普专词**：恐龙、矿石、星体、拉丁学名看图知道是什么就行，不查不背。
     3. **Mac 电子版防破戒**：在 macOS `词典 App → 设置` 中把英英词典（*New Oxford American Dictionary*）拖到第一位，三指查词不看中文；图鉴 PDF 用「预览」双页看，章节书用「Apple Books」暖色底色看。
     4. **绝不看中英双语版**：母语拐杖会让语言习得效率趋近于零。
     5. **无趣或太难立刻换书**：遵循 *Content is king*（`00:09:34`）与 *Grammar takes care of itself*（`00:07:48`），读不懂就果断降级（`00:16:27`）。

### 模块 B：三阶段“60 天 12 万词+”科普狭窄阅读书单库（官方蓝思核验版）
彻底解决“前两个月薄书太少不够读”与“估算蓝思不准”的问题，内置完整 **45+ 本** 经官方核验的精选科普书单（另有可选 Level 1 350L–600L 热身清单供极低阻力起步）：

#### Stage 1｜筑基心流与章节书起飞（第 1–2 个月｜490L–670L｜前 60 天目标 ~15 万词）
副标题提示：`第 1–2 周刷 NG Kids / DK 图鉴点火，第 3–6 周刷神奇校车与 Fact Tracker Space 过渡，第 7–8 周用 I Survived 灾难大片冲刺 12 万词+`
- **W1–2｜图鉴点火（约 1.8 万词，单本 ~1,000–2,000 词）**：
  - *NG Kids Level 2*：*Snakes!* (`490L`), *Sharks!* (`520L`), *Sea Turtles* (`550L`, 另一版本 `NC620L`), *Alexander Graham Bell* (`570L`), *Cheetahs* (`580L`, 另一版本 `NC620L`), *Penguins!* (`NC580L`), *Planets* (`600L`), *Dolphins* (`NC600L`), *Rocks and Minerals* (`NC630L`), *Mummies* (`640L`), *Thomas Edison* (`650L`), *Arctic Animals* (`670L`)
  - *DK Readers Level 2–3*：*Spaceships and Rockets* (`500L`), *Stars and Galaxies* (`560L`), *Survivors: The Night the Titanic Sank* (`560L`), *Eruption!: The Story of Volcanoes* (`650L`), *Spacebusters: The Race to the Moon* (L3, `670L`)
- **W3–6｜科普章节书过渡（约 4 万词，单本 ~8,000 词）**：
  - *Magic School Bus Chapter Books*：*Polar Bear Patrol* (`560L`), *Twister Trouble* (`610L`), *Space Explorers* (`640L`), *The Giant Germ* (`660L`)
  - *Magic Tree House Fact Tracker*：*Fact Tracker: Space* (`630L`)
- **W7–8+｜灾难大片心流爆发（约 9.5 万词，单本 ~15,000–17,000 词，纯文字章节书非漫画版）**：
  - *I Survived*：*I Survived the Attack of the Grizzlies, 1967* (`550L`), *I Survived the Black Death, 1348* (`560L`), *I Survived the Sinking of the Titanic, 1912* (`590L`), *I Survived the Great Alaska Earthquake, 1964* (`600L`), *I Survived the California Wildfires, 2018* (`610L`), *I Survived the American Revolution, 1776* (`660L`)

#### Stage 2｜进阶纯科普与科学家传记（第 3–5 个月｜710L–840L + HL680L 彩蛋）
副标题提示：`稳定驾驭 700L–840L 科普长文与人物传记，并可提前尝鲜日志体硬核科幻《火星救援》`
- *NG Kids Level 2–3*（单本 ~2,300 词）：*Volcanoes!* (L2, `710L`), *Ancient Egypt* (L3, `710L`), *Robots* (L3, `840L`)
- *Magic Tree House Fact Tracker*（单本 ~8,000 词）：*Tsunamis and Other Natural Disasters* (`720L`), *Mummies and Pyramids* (`740L`), *Sharks and Other Predators* (`820L`)
- *Who Was* 科学家与航天传记（单本 ~8,500–9,000 词）：*Who Was Albert Einstein?* (`810L`), *Who Was Neil Armstrong?* (`810L`), *Who Was Isaac Newton?* (`840L`)
- **理工科幻彩蛋**：*The Martian*（安迪·威尔，`HL680L`，~100,000 词；句法门槛低、仅需适应理工专词）

#### Stage 3｜高阶视觉图鉴与《DK 透视眼》圆梦（第 6–12 个月｜IG850L–1100L）
副标题提示：`解锁 DK findout!、DK Readers 高阶与原版《DK 透视眼》，迈向成年人硬核趣味科普自由`
- *DK findout!*（全彩剖面图鉴，单本 ~5,000 词）：*Robots* (`IG850L`), *Science* (`IG870L`), *Earth* (`IG890L`), *Engineering* (`IG920L`), *Solar System* (`IG930L`), *Space Travel* (`970L`)
- *DK Readers L3–L4 & NG Kids L3 高阶*（单本 ~2,600–4,000 词）：*DK Readers L3: Titanic* (`820L`), *DK Readers L3: Space Heroes* (`870L`), *DK Readers L4: Earthquakes and Other Natural Disasters* (`870L`), *DK Readers L3: Mythical Beasts* (`910L`), *NG Kids L3 Fact Reader: Mythical Beasts* (`960L`)
- **原版 *DK Eyewitness*（《DK 透视眼》圆梦目标，单本 ~8,000 词）**：*DK Eyewitness: Volcano and Earthquake* (`IG1050L`), *DK Eyewitness: Ocean* (`1100L`), *DK Eyewitness: Space Exploration* (`1100L`)
- **成年人硬核趣味科普**：*What If?*（兰道尔·门罗，`无官方蓝思值`，~45,000 词，建议适应 1000L+ 科普后拓展阅读）

- **书单交互功能**：
  - 支持按 **阶段（Stage 1/2/3）**、**主题标签（太空/海洋生物/自然灾害/机械工程/古文明/自然科学）**、**状态（待读/在读/已读）** 多维筛选与搜索。
  - **狭窄阅读系列进度条**：按系列自动聚合展示已读本数与累计词数（如 `I Survived：2 / 6 本 · 3.2 万词`）。
  - **自定义书目与笔记**：支持手动新增书目（书名、系列、蓝思值/可留空标为未评级、主题、预估词数、来源备注如 `Mac 预览 PDF` / `Apple Books`），支持为每本书写一句读完后的“趣味科普冷知识/感受”。

### 模块 C：分级科普有声清单（Audio Companion）
不内置播放器，专注“选源直达 + 一键记听力”：
- **Stage 1**：*SciShow Kids*（YouTube/B站，开英文字幕）、*Nat Geo Kids*、*BBC 6 Minute English*（挑科技/自然集）
- **Stage 2**：*Brains On!*（NPR 趣味科普播客，带文字稿）、*I Survived* 原版有声书（昨晚读一章、次日通勤听一章）
- **Stage 3**：*Kurzgesagt – In a Nutshell*、*Veritasium*、*TED-Ed*、*Stuff You Should Know*
- 支持点击外链跳转、`+10m / +15m / +20m` 快捷记录听力时长、以及手动添加自定义播客/频道。

### 模块 D：复利进度与蓝思校准（Progress & Milestones）
1. **4 张核心 KPI 卡片**：
   - **当前预估蓝思值**（默认 `520L`，展示推荐区间 `420L–570L`，支持手动微调或弹窗按“两页一词法则”快速校准）
   - **累计已读原版书**（附 Karen 一年 66 本参照进度）
   - **累计有效听读小时数**（清晰展示四段里程碑进度条：`11h 破冰 → 100h 质变 → 200h 传统 10 年课堂对照 → 247h Mr. Tanaka 托业跃升线`）
   - **累计英文阅读词数**（标记已读自动累加 + 支持手动补录零散网站科普阅读词数，如 *Nat Geo Kids* 官网或 *Simple English Wikipedia*）
2. **可视化图表**：
   - 近 14 天每日听读时长双色堆叠柱状图（阅读 vs 听力）。
   - 科普主题窄读分布图（展示太空、海洋、灾害、机械、古文明、自然科学各读了多少本/多少词）。
3. **数据主权**：一键 **导出 JSON 备份** 与 **导入 JSON 恢复**（严格校验格式，错误不破坏原数据）。

---

## 3. 视觉与交互设计规范

- **设计语言**：**Apple Editorial 的克制精致 + DK / 国家地理现代科普杂志感**——大留白、清晰层次、细腻卡片、克制动效。
- **双色主题**：
  - 浅色纸感主题：温润米白底色（`#FBFBFD` / `#F7F6F2`）+ 深炭黑正文（`#1D1D1F`）+ 国家地理暖黄（`#EAB308`）与深海蓝（`#0284C7`）作点缀。
  - 深色主题：柔和石墨灰（`#141416`）+ 暖灰正文（`#E5E5E7`），支持右上角一键切换。
- **字体排印**：系统无衬线字体栈（`-apple-system, BlinkMacSystemFont, "Inter", "PingFang SC", sans-serif`），英文书名与蓝思数值采用等宽或清晰数字对齐（`tabular-nums`）。

---

## 4. 技术架构与关键工程约束

- **技术栈**：React 18+ + TypeScript + Vite + Tailwind CSS + Lucide Icons（图表可用轻量自定义 SVG 或 Recharts）。
- **本地持久化与无损种子合并（必须实现）**：
  - 使用 `localStorage`（带版本号封装，如 `lexiscope:v3`）保存全部状态。
  - **关键工程约束**：`loadState()` 读取已有本地数据时，必须执行**非破坏性种子合并（Non-destructive seed merge）**——自动将 `SEED_BOOKS` / `SEED_AUDIO` 中新增的 `id` 追加到已有列表末尾，并同步更新已有内置书目的官方蓝思元数据（`lexile` / `lexileLabel` / `stage`），同时 100% 保留用户已有书目的 `status`、`progressPercent`、`personalNote` 与 `logs`，确保后续升级书单绝不丢失用户进度。

### 核心 TypeScript 类型参考

```typescript
export type Stage = 1 | 2 | 3;
export type BookStatus = 'want' | 'reading' | 'done';
export type TopicKey = 'space' | 'ocean' | 'disaster' | 'engineering' | 'ancient' | 'science';
export type LexilePrefix = 'NC' | 'IG' | 'HL';

export interface UserProfile {
  estimatedLexile: number;          // 默认 520
  dailyReadGoalMin: number;         // 默认 20
  dailyListenGoalMin: number;       // 默认 10
  theme: 'light' | 'dark';
  manualWords: number;              // 手动补录的零散网站科普阅读词数
}

export interface BookItem {
  id: string;
  title: string;
  series: string;                   // 狭窄阅读分组键
  stage: Stage;
  weekHint?: string;                // 如 "W1–2 图鉴点火" / "W3–6 章节过渡"
  lexile: number | null;            // 官方蓝思数值，未评级书目为 null
  lexilePrefix?: LexilePrefix;      // 如 'IG' | 'HL' | 'NC'
  lexileLabel?: string;             // 如 "IG870L" / "HL680L" / "未评级"
  topics: TopicKey[];
  estimatedWords: number;
  status: BookStatus;
  progressPercent: number;          // 0 - 100
  formatNote?: string;              // 如 "Mac 预览 PDF / Apple Books"
  personalNote?: string;
  isCustom?: boolean;
  finishedAt?: string;              // YYYY-MM-DD
}

export interface AudioResource {
  id: string;
  name: string;
  stage: Stage;
  type: 'video' | 'podcast' | 'audiobook';
  description: string;
  url?: string;
  isCustom?: boolean;
}

export interface InputLog {
  id: string;
  date: string;                     // YYYY-MM-DD
  type: 'reading' | 'listening';
  durationMinutes: number;
  bookOrResourceId?: string;
  titleSnapshot?: string;
}
```

---

## 5. 分阶段开发里程碑（供 Antigravity 从零执行）

| 阶段 | 交付范围 | 验收标准（DoD） |
| :--- | :--- | :--- |
| **M1：脚手架 + 45+ 本官方核验数据层** | Vite + React + TS + Tailwind 初始化；浅/深双色设计系统；4 栏响应式导航；完整内置 45+ 本经官方蓝思核验的科普书单与有声资源（支持 `NC`/`IG`/`HL` 前缀与 `null` 未评级）；`localStorage` 持久化 + **无损种子合并** | 启动零报错；刷新数据持久化正常；Stage 1 前 8 周主力书目词量超过 12 万词 |
| **M2：今日行动台 + 科普书单库** | 首屏“今天看这本”自动推选主卡片 + 快捷记时（+10m/+20m/+30m）+ 可折叠“铁律与 Mac 词典设置卡”；书单多维筛选 + 狭窄阅读系列进度条（含累计词数）+ 自定义书目与一句话科普笔记 | 标记在读自动置顶首页；标记已读实时更新系列进度与总词数；支持蓝思前缀悬停说明 |
| **M3：有声清单 + 复利进度 + 备份** | 分级科普有声清单（外链 + 快捷记时 + 自定义添加）；复利进度页（4 KPI + 11h/100h/200h/247h 里程碑 + 66 本 Karen 参照 + 14 天堆叠柱状图 + 主题分布）；蓝思值校准弹窗；JSON 一键导出/导入 | 所有记录实时联动图表与里程碑；导出清空再导入 100% 还原；`npm run build` 零错误，桌面/移动端视觉验收且 Console 零 Error |

---

## 6. 给反重力（Antigravity）从零启动的开场指令

> 请完整阅读根目录下的 `prd_lexiscope_science_reader.md`（v3.1 官方蓝思核验终稿），我们要从零开始干净地构建（或同步更新）**LexiScope（科读镜）**。请特别注意第 1.3 节的 Anti-Goals（**不要做**网页电子书阅读器、查词器或背单词机），完整内置第 2 节经官方核验的 45+ 本科普书单（含 `NC` / `IG` / `HL` 蓝思标签及未评级 `null` 处理）与第 4 节的 `localStorage` 无损种子合并机制。视觉遵循 Apple Editorial + DK 科普图鉴质感，完成后执行 `npm run build` 并做浏览器可视化与控制台验收。
