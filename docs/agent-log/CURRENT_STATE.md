# 系统当前活快照（Current State）

> **更新原则**：本文件采用**覆盖式更新**，永远只描述此刻的真实状态，避免新 AI 从旧日志里读到过时信息。
> **最后更新**：2026-12-26（目录结构重组 + 全站前端 Apple HIG 统一与性能重构 + PDF 连续滚动白屏修复，已推送 `main` 发布线上）

---

## 1. 线上运行状态

| 服务 | 地址 / 状态 | 关键配置与备注 |
| --- | --- | --- |
| **前端（GitHub Pages）** | `https://zzlnz.github.io/Yourself-library/` | 推送 `main` 自动触发 `.github/workflows/deploy-pages.yml`（`npm ci && npm test && npm run build`），约 50s 完成部署 |
| **后端（Cloudflare Worker）** | `https://lexiscope-sync.zzlnz.workers.dev` | 绑定：`SYNC_HUB`（Durable Object）、`DB`（D1 `lexiscope-sync`）、`AI`（Workers AI） |
| **AI 编目服务** | 已启用（`/api/ai/status` 200） | `AI_PROVIDER="gemini"`、`AI_MODEL="gemini-3.5-flash-lite"`、`AI_ENABLE_SEARCH="false"`；兜底模型为 Workers AI `@cf/meta/llama-3.1-8b-instruct-fast`；密钥通过 Secret `AI_API_KEY` 注入 |
| **私有云盘（Cloudflare R2）** | **未启用（优雅降级）** | 因账号无付款方式，`workers/sync-api/wrangler.toml` 中 `[[r2_buckets]]` 已注释，`/api/media/status` 返回 `{"enabled":false}`；用户自定义 PDF/音频自动降级存储在本机 IndexedDB |

> 安全提示：任何 Secret / API Key 均不在仓库或日志中保存；仓库根目录 `.gitignore` 已忽略 `Google-key.xlsx`。

---

## 2. 最新验证基线

- **全量类型检查（`tsc -b`）**：**0 错误**（覆盖 `tsconfig.app.json`、`tsconfig.node.json`、`tsconfig.test.json`）
- **一键总验收（`npm run verify`）**：`typecheck` + `test` + `library:verify` + `build` **全部通过（退出码 0）**
- **单元测试（`npm test`）**：15 个测试文件（`tests/frontend/` 13 + `tests/workers/` 2） / **157 个用例全部通过**
- **生产构建（`npm run build`）**：`tsc -b && vite build` **零报错**（同步 83 本 PDF、75 条音频；主入口 `index-*.js` `549.16 kB` / gzip `167.09 kB`，懒加载拆出 `pdf-*.js`、`pdf.worker-*.js`、`jszip.min-*.js` 及 `LibraryView`/`AudioView`/`ProgressView`/`BookReader`/`SettingsHubDialog`/`CommandPalette`/`AddBooksDialog`/`BookModal`/`BookImportDialog`/`LibraryManagerView` 独立 chunk，PWA SW 生成 38 条预缓存）
- **书库一致性（`npm run library:verify`）**：83 本 PDF、75 条音频（70 配套 + 5 独立）、12 本归档、`public/library` 清单一致
- **Worker 干跑打包**：`npm run sync:dry-run`（188.00 KiB / gzip 38.31 KiB）与 `npm run library:proxy:dry-run`（4.66 KiB / gzip 1.68 KiB）全部通过（两 Worker 运行逻辑无实质变动，仅路径整理）
- **自由书库与全局红线**：日常自由书库 4 文件无任何删除入口；`LibraryBookRow.tsx` 保持 `createPortal(..., document.body)`；`src/lib/domain/storage.ts` 零 `@/` 别名；全 `src/` 零 `transition-all`、零裸 `focus:outline-none`、零 `<span>·</span>`、零暗色实心按钮硬编码白字、零 `relative`+`absolute` 冲突
- **双端视觉与控制台验收**：已通过独立无头 Chrome CDP 完成 **桌面端 `1280×800`** 与 **移动端 `390×844`**（浅色 + 深色）全页面交互实测，`ConsoleErrors: 0`、`PageErrors: 0`、零横向溢出，验证 `<meta name="theme-color">` 动态切换、暗色按钮对比度、移动端 Toast 位于迷你播放器上方 `16px` 零碰撞、有声清单 Inset Grouped 与去重、书库平铺/系列联动、设置首焦点落于标题、内置 PDF 正常渲染。

---

## 3. 核心模块地图

### 前端（`src/` · React 19 + TypeScript + Vite 6 + Tailwind CSS v4 · Feature-Sliced + `@/` 别名）

| 模块路径 | 职责与不可破坏约定 |
| --- | --- |
| `src/index.css` | 全局设计系统（Editorial Magazine 暖纸 × 深石墨双主题）、SF Pro 无衬线 `.page-title`、WCAG AA 对比度 Token（含 `--reader-text-muted: #636366`）、暗色原生 `select/option`、强化 `:focus-visible`、`prefers-reduced-motion` 降级、`.feedback-viewport-root`（消费 `--lexi-mini-player-offset`）、`.apple-grouped-card` / `.apple-grouped-list` |
| `src/app/App.tsx` / `src/app/NavShell.tsx` / `src/app/CommandPalette.tsx` | 全站 `React.lazy` 路由/弹窗代码拆分 + 悬停预加载 + 弹窗条件挂载 + `saveState` 150ms 防抖与 `pagehide` 兜底刷盘；Skip Link、11px 移动底栏、GPU `scaleX` 进度条；CommandPalette 完整 listbox ARIA 与 `scrollIntoView`；仅 `activeTab === 'library'` 放宽画布至 `max-w-[1240px]` |
| `src/features/today/TodayView.tsx` | 今日专注页：统一无眉标单行页头、暖白/深石墨主角卡（去深蓝装饰）、推荐态与在读态清晰单一主按钮 + 350ms 记时防连点 + 精简配对听力卡 |
| `src/features/library/LibraryView.tsx` | 自由书库主视图：单点订阅 `useLocalAudioMeta()`、`useDeferredValue(query)`、懒加载编目弹窗、系列↔平铺右栏精准同步、双栏 `minmax(0,1fr)_360px/390px` 与全键盘流（`/`、`Esc`、`↑↓/jk`、`Enter`、`e`） |
| `src/features/library/LibraryBookRow.tsx` | `React.memo` Apple 固定槽位书行（接收派生 `isAudioPlaying` 零级联重渲染）；移动端扩热区圆形耳机试听按钮；**`⋯` 菜单必须通过 `createPortal(..., document.body)` 渲染**并具备 WAI-ARIA `menu` 键盘流 |
| `src/features/library/LibrarySeriesCard.tsx` | `React.memo` 系列折叠卡：严格 2 行头部、GPU `scaleX` 进度条，展开后顶部轻工具条承载统计与「仅看此系列 / 搜合集」 |
| `src/features/library/BookDetailContent.tsx` | 3 段式 Apple HIG 详情面板（基础属性 / 试听条 + 单一主动作 / 折叠找书与笔记），去重冗余绿标、sans `tabular-nums` 数据、单本 AI 核验补全与 PDF/音频绑定 |
| `src/features/library/AddBooksDialog.tsx` / `BookImportDialog.tsx` / `BookModal.tsx` | 统一「+ 添加书本」弹窗与懒加载书目导入流（剥离 `jszip`），首错字段自动聚焦与移动端防软键盘抢焦点 |
| `src/features/library/LibraryManagerView.tsx` | 书库管理页（R2 状态骨架与刷新按钮、云端文件、批量整理、仓库重装、回收站均集中在此，日常自由书库保持零删除） |
| `src/features/reader/` | `BookReader.tsx`（全来源失败一键重试、GPU 加载条）、`PdfReaderShell`（两阶段并发页尺寸加载、并发度 6 全文搜索、滚动态全书统一基准与续读页恢复）、`PdfStage`（`rAF` 真实几何滚动扫描 + `[visibleFirst-2..visibleLast+2]` 挂载窗口，规避 iOS `<dialog>` 内 `IntersectionObserver` 停摆）、`PdfPageCanvas`（串行渲染 + 移动 DPR/像素上限 + 卸载显存释放 + 失败重试兜底）及目录/悬浮控制栏 |
| `src/features/audio/` | `LocalAudioProvider.tsx`（引用计数 `useSuppressMiniPlayer`）、`AudioView.tsx`（全量 Apple Inset Grouped + 2-slot 行 + 骨架与重试）、`LocalAudioPlayer.tsx`（`hideHeader` + 暗色高对比度）、`LocalAudioMiniPlayer.tsx`（智能隐藏 + 同步 `--lexi-mini-player-offset` 防 Toast 碰撞） |
| `src/features/progress/` | `ProgressView.tsx`、`IeltsMappingCard.tsx`（压平嵌套、可点 `校准能力 →`、折叠理论说明、390px 精修 14 天图）、`TopicEmblem.tsx` |
| `src/features/settings/` | `SettingsHubDialog.tsx`、`SyncAndBackupPanel.tsx`、`AiPromptConfigPanel.tsx`（登录输入规范、首错聚焦、轻层次） |
| `src/shared/` & `src/hooks/` | `NativeDialog`（打开聚焦标题消除关闭钮蓝圈）、`BookCover`（`React.memo`）、`LexileBadge`（键盘可达）、`FeelingFeedbackBar`（暗色 AA 对比度）、`FeedbackProvider`（读写分离上下文与防碰撞浮层）、`useAccountSync`、`useMediaQuery` |
| `src/lib/domain/` | `storage`、`metrics`、`ieltsEngine`、`bookActions`、`recordSafety`、`configSafety`、`formDrafts`、`profilePatch` |
| `src/lib/library/` | `libraryManifest`、`librarySeed`、`libraryFilters`、`libraryViewState` |
| `src/lib/catalog/` | `bookImporter`、`importDraft`、`ebookFileParser`、`xlsxCodec`、`aiBookPrompt`、`promptSchema`、`readabilityEstimator`、`openLibrary` |
| `src/lib/media/` | `localPdfStore`、`pdfjs`（与 `./pdfWorker?worker` 同目录相对引用）、`pdfReaderState`、`pdfPageAssets`、`readerSession` |
| `src/lib/api/` | `syncApi`、`accountSync`、`stateMerge`、`aiApi`、`mediaApi` |
| `src/lib/utils/` | `dateUtils`、`clipboard`、`dialogMotion`、`modalLayer`、`serviceAddress` |

> **Worker 共享闭环**：`accountSync`、`stateMerge`、`storage`、`ieltsEngine`、`librarySeed`、`seedBooks`、`seedAudio`、`rulesAndMilestones`、`types/lexiscope.ts` 之间必须保持相对路径导入（禁用 `@/`），确保 Wrangler esbuild 无需额外 alias 即可打包。

### 后端与测试（`workers/` · `tests/` · `docs/`）

| 模块路径 | 职责 |
| --- | --- |
| `workers/sync-api/` | 多账号同步、AI 编目与私有媒体 API（`src/index.ts`、`aiEnrich.ts`、`auth.ts`、`http.ts`、`env.ts`、`syncHub.ts`、`wrangler.toml`、`tsconfig.json`） |
| `workers/library-proxy/` | GitHub Releases 书库代理（`src/index.js`、`wrangler.toml`） |
| `tests/frontend/` & `tests/workers/` | 13 个前端测试 + 2 个 Worker 测试（由 `tsconfig.test.json` 纳入 `tsc -b`） |
| `docs/` | 四层文档：`agent-log/` · `specs/` · `guides/` · `reference/` · `archive/` |

---

## 4. 关键已知待办（Open Items）

1. **R2 私有云盘开通**：用户解决 Cloudflare 付款方式后，在控制台启用 R2、创建 `lexiscope-media` bucket、取消 `workers/sync-api/wrangler.toml` 中 `[[r2_buckets]]` 注释并重新部署 Worker。
2. **Gemini API Key 轮换**：历史排查中曾误将 `Google-key.xlsx` 纳入暂存（已 `git rm --cached` + `.gitignore` + `--amend` 强制覆盖），建议用户适时在 Google Cloud / AI Studio 轮换旧 Key 并更新 Worker Secret `AI_API_KEY`。
3. **移动端 PWA 强刷提示**：用户手机端若命中旧 Service Worker 缓存，需强刷或重开标签页才能看到最新 Apple HIG 自由书库。
