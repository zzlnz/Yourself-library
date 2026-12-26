# 2026-12-20：书库系统重构 1→4、Worker+AI 上线与自由书库 Apple HIG 重构

> **日期**：2026-12-20  
> **提交范围**：`788387d` → `edd999b` → `0a0cf7f`（均已推送至 `origin/main`）  
> **类型**：架构重构 / 后端部署 / 高危 Bug 修复 / UI 重构 / 规则沉淀  
> **验证状态**：`npm test` 15 文件 / **150 用例全绿** · `npm run build` 零报错 · 83 PDF / 75 音频 · 双端浏览器实测 `ConsoleErrors: 0`

---

## 1. 背景与目标
1. 执行《书库系统重构与效率优化方案-2026-12-20》里程碑 1→4，打通私有媒体/三合一 AI 编目底座、统一加书与书库管理页、日常自由书库零删除与秒开体验，并完成 Cloudflare Worker + Gemini AI + GitHub Pages 线上部署。
2. 修复线上发现的 `LibraryBookRow` 右侧 `⋯` 菜单被裁切 Bug。
3. 根据用户真机 `390px` 截图反馈（8 层头部、标题混排 `[内置]` 乱跳、行尾悬空中点 `·`、4 层嵌套拥挤、对比度偏低），按 **Apple Books / iOS HIG 标准**彻底重构自由书库页面，并沉淀项目级规则 [AGENTS.md](../../AGENTS.md)。

---

## 2. 提交与变更摘要

### 2.1 `788387d` — 书库系统重构与效率优化（52 个文件，`+10,510 / -1,803`）
- **后端 `workers/sync-api/`**：
  - 新增 `src/aiEnrich.ts`（`797` 行）：三合一 AI 查书引擎（Gemini + Workers AI 兜底 + 字段白名单防幻觉）。
  - 扩展 `src/index.ts`、`src/auth.ts`、`src/http.ts`、`src/env.ts`、`wrangler.toml`：补充私有媒体与 AI 路由、状态接口与鉴权支持。
  - **线上部署状态**：Cloudflare Worker `https://lexiscope-sync.zzlnz.workers.dev` 部署完成；绑定 `SYNC_HUB`、`DB`、`AI`，配置 Secret `AI_API_KEY`、`AI_PROVIDER="gemini"`、`AI_MODEL="gemini-3.5-flash-lite"`、`AI_ENABLE_SEARCH="false"`；线上实测 `/api/health`、`/api/media/status`（`{"enabled":false}`）、`/api/ai/status`（`enabled:true`）与 `POST /api/ai/enrich-books` 均返回 `200 OK`。
  - **R2 优雅降级**：因暂无付款方式，在 `wrangler.toml` 注释 `[[r2_buckets]]`，自定义 PDF/音频自动降级存本机 IndexedDB。
- **前端核心重构**：
  - 新增 `AddBooksDialog.tsx`（统一加书）、`LibraryManagerView.tsx`（集中收纳批量整理/云端/重装/回收站）、`LibraryBookRow.tsx`、`LibrarySeriesCard.tsx`。
  - 从日常自由书库剥离删除入口，移除 `TrashBinDialog.tsx` 旧直出依赖。
  - 新增 `aiApi.ts`、`mediaApi.ts`、`localPdfStore.ts`（IndexedDB/LRU）、`libraryViewState.ts`（视图会话记忆），并增强 `pdfjs.ts`、`pdfReaderState.ts`、`libraryFilters.ts`、`bookActions.ts`、`ebookFileParser.ts`、`metrics.ts`、`stateMerge.ts`、`storage.ts`。
  - 新增/更新测试：`libraryRefactor.test.ts`、`libraryFilters.test.ts`、`syncBackend.test.ts`、`accountSync.test.ts`、`bookActions.test.ts`、`lexiscope.test.ts`。
  - 更新 `.gitignore` 忽略本地敏感表格 `Google-key.xlsx`。

### 2.2 `edd999b` — 修复 `LibraryBookRow` `⋯` 菜单裁切（1 个文件，`+114 / -59`）
- 修改 `src/components/LibraryBookRow.tsx`：将 `⋯` 下拉菜单从行内绝对定位改为 `createPortal(..., document.body)` + 视口自适应 `fixed z-[60]` 定位（支持下方空间不足时自动向上翻转、滚动/缩放关闭、`Esc` 回焦触发按钮）。

### 2.3 `0a0cf7f` — 自由书库 Apple HIG 重构与 `AGENTS.md` 落盘（7 个文件，`+689 / -529`）
- **新增 `AGENTS.md`**：固化 Apple HIG 固定槽位、禁悬空中点、例外显性、WCAG AA 对比度、移动端热区、自由书库零删除、Portal 菜单防裁切、双端实测验收 4 大章节。
- **`src/index.css`**：
  - 浅色 `--text-tertiary: #84817a → #636059`、`--accent-gold: #c98f06 → #9a6700`、`--border-hairline` 提升至 `0.09`、`--bg-elevated` 不透明度提升至 `0.90`。
  - 深色 `--text-tertiary: #7c7a74 → #9b9890`、`--border-hairline` 提升至 `0.10`、`--bg-elevated` 不透明度提升至 `0.90`。
  - 新增 `.library-list-container`（`container-type: inline-size`）、`.apple-grouped-card`、`.apple-grouped-list`（左侧缩进发丝分隔线：移动 `68px` / 桌面 `76px`）、`.editorial-prose`、`.detail-scroll-pane` 与 `@media (forced-colors: active)` 选中态兜底。
- **`src/components/NavShell.tsx`**：仅在 `activeTab === 'library'` 时将主容器放宽至 `max-w-[1240px]`，桌面水平内边距调整为 `lg:px-8`；其余 3 个 Tab 维持 `max-w-5xl`。
- **`src/components/LibraryBookRow.tsx`**：
  - 去除嵌套独立边框，改为 Apple Inset Grouped 列表行；桌面端选中态增补柔和海蓝底 + 左侧 `3px` 强调竖条。
  - **固定 2–3 槽位**：槽位 1 纯书名（绝不混排 `[内置]`）；槽位 2 单行结构化元信息（词数前置、纯字符串拼接杜绝悬空中点、移动端隐藏长系列名避免 `· N...` 残影、移除低频 `26MB`、仅云端/本机/外部已有显示例外来源标）；槽位 3 可选细进度条。
  - **移动端恢复一键试听**：新增 `w-7 h-7` 圆形耳机试听按钮；桌面端保留带时长胶囊。
  - **按钮分级**：仅 `book.status === 'reading' && primaryAction.opensReader` 用暖金实心胶囊，其余用 Apple Tinted 轻胶囊；移动端主按钮文案紧凑为 2 字（`阅读` / `继续`），为书名与词数腾出 `+42px`。
- **`src/components/LibrarySeriesCard.tsx`**：头部压缩为严格 2 行（系列名 + `S0 热身` 精简阶段标签与单行指标），右侧只留 `N 本` 与展开箭头；「仅看此系列」与条件显示的「搜合集」移入展开后的顶部轻工具条。
- **`src/components/LibraryView.tsx`**：
  - 顶栏压缩为 1 行（移动端圆形图标钮）；默认无筛选时不渲染顶部重复「继续阅读」大白卡，仅搜索/筛选激活时按需显示紧凑单行续读条。
  - 排序控件改为「跨平台居中视觉层 + 透明原生 `<select>` 叠层」，根治双箭头与文字偏上。
  - 快筛胶囊精选高频 5 项（`全部`、`在读`、`适合我`、`音频`、`筛选`），`390px` 手机一屏完整可见；`可直读 PDF` 保留于筛选弹窗。
  - 双栏比例改为 `lg:grid-cols-[minmax(0,1fr)_360px] xl:grid-cols-[minmax(0,1fr)_390px]`；右侧 `sticky` 详情卡增加 `max-h-[calc(100dvh-3rem)] overflow-y-auto detail-scroll-pane`；键盘快捷键提示下移至列表底部安静展示。
- **`src/components/BookDetailContent.tsx`**：静态属性与「试听配套音频」独立按钮条分离；已有「内置可读」时省略重复灰底 `PDF` 标；移除三宫格下方重复「在读 X%」胶囊，改为紧凑进度细条整合词数与续读页码；三宫格副标题升至 `11px`，简介与笔记使用 `editorial-prose`。

---

## 3. 关键决策与设计取舍
1. **日志与规则分离**：`AGENTS.md` 保持精炼规则（受 `24 KB` 限制），日志按 `docs/agent-log/`（索引 + 活快照 + 标准模板 + 单次增量）组织，避免未来 AI 吞入过多历史文本。
2. **保留旧日志原位不动**：`docs/对话修改日志-2026-12.md` 与 `docs/代码修改日志-2026-12-20.md` 仅在索引中归档引用，避免破坏历史链接。
3. **例外显性**：全库 83/83 均为内置可读 PDF 时，书行不再满屏贴 `[内置]` 绿药丸，也不在快筛栏挤占「可直读 PDF」位置；该信息分别由详情面板、筛选弹窗和例外状态标签承担。

---

## 4. 踩坑与防复发记录

| 问题现象 | 根因 | 修复与防复发守卫 |
| --- | --- | --- |
| R2 创建 bucket 报 `code: 10042` | 账号未在 Cloudflare 控制台启用 R2（无付款方式） | 注释 `wrangler.toml` 的 `[[r2_buckets]]`，前端自动降级至本机 IndexedDB |
| Gemini `2.5-flash` 404、`3.5-flash` 503/超时、带 `google_search` 报 429 | 新账号模型可用性变化与免费档联网配额限制 | 切换为 `gemini-3.5-flash-lite` + `AI_ENABLE_SEARCH="false"` |
| Workers AI `@cf/meta/llama-3.1-8b-instruct` 报 `code 5028` | 模型已于 2026-05-30 废弃 | 升级兜底模型为 `@cf/meta/llama-3.1-8b-instruct-fast` |
| `Google-key.xlsx` 曾被误提交到公开仓库 | 使用宽泛 `git add` 未过滤根目录本地文件 | 已 `git rm --cached` + 加入 `.gitignore` + `--amend` + `--force-with-lease`；**提交前必须核对 `git status` 并按文件精准 `git add`** |
| `LibraryBookRow` 的 `⋯` 菜单被裁切 | `.library-book-item` 的 `content-visibility: auto` 隐式触发 `contain: paint` | 改为 `createPortal(..., document.body)` + `fixed z-[60]`（已写入 `AGENTS.md` 红线） |
| 排序 `<select>` 出现双箭头且文字偏上 | Electron/Webview 渲染原生 `<select>` 与 `appearance-none` + `min-height` 组合存在基线 Bug | 视觉层用 flex 绝对居中 + 原生 `<select>` 透明覆盖（`opacity-0 absolute inset-0`），兼顾完美排版与原生交互/无障碍 |
| 手机端 `390px` 书行词数被长系列名截断、出现 `· N...` 残影 | 右侧按钮过宽且 `series` 排在 `estimatedWords` 之前 | 词数前置、移动端主按钮缩为 2 字释放 `+42px`、移动端隐藏长系列名后缀 |

---

## 5. 验证证据
- `npm test`：15 个测试文件 / **150 用例全绿**。
- `npm run build`：`tsc -b && vite build` 零报错，同步 83 本 PDF / 75 条音频。
- 零删除红线 `grep` 扫描：零命中。
- 浏览器三轮实测（桌面 `1280×800` 浅色/深色 + 手机 `390×844`）：
  - 移动端 5 个快筛胶囊全部在 `390px` 内完整露出（`筛选` 右边界 `364.33px`）；
  - `html`/`body`/`main` 宽度均为 `390px`，横向滚轮测试无偏移（零横向溢出）；
  - Portal `⋯` 菜单在桌面和手机均完整无裁切；
  - `ConsoleErrors: 0`。
- GitHub Pages：`0a0cf7f` 已推送 `origin/main`，自动触发 `deploy-pages.yml`。

---

## 6. 遗留待办与后续 AI 注意事项
- R2 开通后需取消 `workers/sync-api/wrangler.toml` 中 `[[r2_buckets]]` 注释并重新部署 Worker。
- 提醒用户尽快在 Google Cloud / AI Studio 轮换旧 Gemini API Key 并更新 Worker Secret `AI_API_KEY`。
- 后续任何前端 UI 改动必须遵守 `AGENTS.md` 的双端实测验收铁律；任何重大变更完成时同步更新 `docs/agent-log/`。
