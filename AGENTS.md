---
description: LexiScope 界面设计（Apple HIG 标准）、书库安全红线与多端验收规则
---

# LexiScope UI & 工程守卫规则

## 0. 项目目录导航与 Agent 高效开发约定
- **顶层 6 大工作区**：`src/`（前端源码）、`tests/`（`frontend/` + `workers/` 测试）、`workers/`（`sync-api/` + `library-proxy/` 对称 Worker）、`scripts/`（书库同步与发布脚本）、`docs/`（`agent-log/` · `specs/` · `guides/` · `reference/` · `archive/`）、根目录配置（`README.md`、`AGENTS.md`、`vite.config.ts`、`tsconfig*.json`、`package.json`）。
- **`src/` 单向分层**：`app/` → `features/*`（`today` / `library` / `reader` / `audio` / `progress` / `settings`）→ `shared/` & `hooks/` → `lib/*`（`domain` / `library` / `catalog` / `media` / `api` / `utils`）→ `data/` & `types/`。禁止在某 `features/<A>/` 中直接耦合另一 `features/<B>/` 的内部私有组件。
- **路径别名与 Worker 闭环**：前端与测试跨目录引用 `src/` 统一使用 `@/`；同目录兄弟模块使用 `./`。`workers/sync-api/src/index.ts` 直接复用了 `src/` 下 `accountSync`、`stateMerge`、`storage`、`ieltsEngine`、`librarySeed`、`seedBooks`、`seedAudio`、`rulesAndMilestones`、`types/lexiscope.ts`，**该闭环内部及 Worker 自身严禁使用 `@/`，必须保持相对路径导入**，以确保 Wrangler esbuild 独立打包成功。
- **本地资产勿动**：`library/`、`public/library/`、`.release-library/`、`Google-key.xlsx` 均为本地资产（已忽略），严禁误删、移动或提交；`src/data/libraryCatalog.json` 路径不可改动。
- **交付验收门禁**：每次改动完成后必须通过 `npm run verify`（`tsc -b` + 全量测试 + 书库校验 + 生产构建）；若改动涉及 `workers/`，还须运行 `npm run sync:dry-run` / `npm run library:proxy:dry-run`。

## 1. Apple HIG 列表与卡片设计铁律（防“标签汤”）
- **移动端 390px 优先**：任何列表/工具栏页面须先验算 390px 首屏占比；头部控件压缩在 2 层以内，禁止重复展示同一内容（如顶部大卡片与列表首组重复）。
- **固定槽位（Fixed-Slot），禁止标题混排药丸**：书名/主标题行只放纯标题，严禁在标题 `flex-wrap` 中混入状态药丸导致高低乱跳。
- **禁止手写中点 `·` 配合 `flex-wrap`**：严禁通过 `<span>·</span>` 在可折行容器中拼接元信息（会产生行尾悬空孤点）；元信息须单行定型或分组排列。
- **例外显性原则**：全库默认高频状态（如 100% 内置可读 PDF）不贴满屏重复徽标；只对例外状态（云端、本机、外部已有、待补）展示轻标。
- **Apple Inset Grouped 层次**：分组列表与展开系列内部使用单张圆角白卡 + 左侧缩进发丝分隔线，避免超过 2 层的卡片套卡片嵌套。
- **按钮视觉克制**：同一列表屏幕只对最高优先级动作（如“继续读”）使用高饱和主色按钮，常规行操作使用 Tinted 轻胶囊。

## 2. 对比度与无障碍底线
- 所有正文、次要元信息与状态标签须满足 WCAG AA（≥ 4.5:1）对比度，明暗双主题同步达标。
- 所有可点击控件在移动端保持充足热区，严禁因桌面端 `hidden sm:*` 丢失移动端核心高频能力（如音频试听）。

## 3. 自由书库核心红线
- 日常自由书库组件（`src/features/library/` 下的 `LibraryView`、`LibraryBookRow`、`LibrarySeriesCard`、`BookDetailContent`）严禁引入任何删除/回收站入口。
- `LibraryBookRow` 的 `⋯` 菜单必须通过 `createPortal(..., document.body)` 渲染，避免被 `content-visibility: auto` 裁切。

## 4. UI 改动必做双端实测验收
- 每次前端 UI 改动必须通过浏览器（或 Chrome DevTools MCP）同时验证 **移动端 `390×844`** 与 **桌面端 `1280×800`（浅色 + 深色）**，确认无孤立折行、无标签错位、零横向溢出、`ConsoleErrors: 0` 后方可交付。

## 5. AI 工程日志维护规则（`docs/agent-log/`）
- **接手任务先读快照**：涉及架构、自由书库、后端 Worker、AI 或部署改动前，先阅读 `docs/agent-log/README.md` 与 `docs/agent-log/CURRENT_STATE.md`，按需查阅对应 `entries/` 历史记录，避免重复踩坑或违背既定决策。
- **重大更新必写日志**：完成以下任一变更后，必须同步更新 `docs/agent-log/`（未更新不视为完成交付）：
  1. 架构、数据模型、同步协议、目录结构变更；
  2. 后端 API、Worker 绑定、模型/环境变量或线上部署变动；
  3. 页面级 UI 重构、核心功能新增/移除或规则变更；
  4. 高危或易复发 Bug 修复（写清根因与防复发方案）。
- **更新方式**：复制 `docs/agent-log/_TEMPLATE.md` 新建 `docs/agent-log/entries/YYYY-MM-DD-<slug>.md` → 更新 `README.md` 索引表 → 覆盖刷新 `CURRENT_STATE.md` 中的受影响状态（线上状态、测试基线、已知待办）。
- **严禁记录密钥**：日志内绝不可写入任何 `API_KEY`、Token、密码或私有密钥原文，仅记录变量名与状态。
