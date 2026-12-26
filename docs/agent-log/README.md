# AI 工程日志总索引（Agent Log Index）

> **给未来 AI Agent 的 30 秒指南**：
> 1. 接手涉及架构、自由书库、后端 Worker、AI 或部署的任务前，**先读本页 + [CURRENT_STATE.md](./CURRENT_STATE.md)**。
> 2. 每次完成**重大更新**（架构/数据模型/同步协议/API/Worker/部署/页面级重构/高危 Bug 修复），复制 [_TEMPLATE.md](./_TEMPLATE.md) 到 `entries/YYYY-MM-DD-<slug>.md` 追加记录，并同步更新本页索引与 `CURRENT_STATE.md`。
> 3. **严禁**在任何日志中写入 API Key、Token、密码或私有密钥原文，仅记录变量名与绑定名。

---

## 增量变更时间线（最新在前）

| 日期 | 条目 | 提交范围 | 摘要 | 关键标签 |
| --- | --- | --- | --- | --- |
| 2026-12-26 | [frontend-apple-hig-unification-and-perf](./entries/2026-12-26-frontend-apple-hig-unification-and-perf.md) | 随 `main` 发布上线 | 全站前端 Apple HIG 视觉统一、性能重构与 PDF 连续滚动白屏修复：4 Tab 无眉标统一页头与字族、今日/有声/复利/书库右栏降噪、有声 Inset Grouped + 智能隐藏迷你条 + 移动端 Toast 零碰撞、暗色对比度修复、全站 `React.lazy` 分包、PDF 真实几何滚动渲染与显存释放，并通过无头 Chrome 双端深浅实测 | `ui-refactor` `apple-hig` `perf` `a11y` `bugfix` |
| 2026-12-20 | [project-structure-agent-friendly-reorg](./entries/2026-12-20-project-structure-agent-friendly-reorg.md) | 随 `main` 发布上线 | 整理全项目为 Agent 高效开发结构：清理垃圾、四层 `docs/` 治理、对称 `workers/`、Feature-Sliced `src/` + 6 域 `lib/`、独立 `tests/`、`@/` 别名、`tsconfig.test.json`、`README.md` 与 `npm run verify` | `refactor` `architecture` `dx` `docs` |
| 2026-12-20 | [library-refactor-and-apple-hig](./entries/2026-12-20-library-refactor-and-apple-hig.md) | `788387d` → `edd999b` → `0a0cf7f` | 书库系统重构里程碑 1→4（三合一 AI/私有媒体底座/IndexedDB 秒开）、Worker + Gemini 线上部署（R2 暂缓降级）、修复 Portal 菜单裁切、自由书库 Apple HIG 重构并沉淀 `AGENTS.md` | `library` `apple-hig` `worker` `ai` `bugfix` |

> 当本表超过 30 条时，将早期条目折叠或移入下方「历史归档」，保持入口文件轻量。

---

## 历史归档（重构前的早期日志与已完成阶段规划）

| 文件 | 覆盖范围 | 说明 |
| --- | --- | --- |
| [代码修改日志-2026-12-20.md](../archive/logs/代码修改日志-2026-12-20.md) | `ae79d3b` → `26ff67d`（2026-12-19 晚～12-20 凌晨） | 多账号同步后端（D1 + Durable Object）与前端接入、本地音频引擎与迷你播放器、GitHub Pages 部署（`24 KB`） |
| [对话修改日志-2026-12.md](../archive/logs/对话修改日志-2026-12.md) | 2026-12-19 | 早期书库导入闭环、AI 提示词与 Excel 编解码、垃圾箱与可扩展提示词设计（`34 KB`） |
| [LexiScope全站界面交互深度优化计划.md](../archive/plans/LexiScope全站界面交互深度优化计划.md) | 2026-12-19 | 已归档的全站界面交互深度优化阶段计划 |
| [内置书库与阅读器接入计划.md](../archive/plans/内置书库与阅读器接入计划.md) | 2026-12-19 | 已归档的内置书库与 PDF 阅读器接入阶段计划 |
| [多账号后端与实时同步重构计划.md](../archive/plans/多账号后端与实时同步重构计划.md) | 2026-12-19 | 已归档的多账号同步后端阶段计划 |

## 长期参考方案与维护指南

| 文件 | 用途 |
| --- | --- |
| [内置书库维护指南.md](../guides/内置书库维护指南.md) | 83 本内置 PDF / 75 条音频同步校验与资源仓库维护规范 |
| [书库系统重构与效率优化方案-2026-12-20.md](../specs/书库系统重构与效率优化方案-2026-12-20.md) | 书库系统重构 1→4 里程碑设计蓝图 |
| [在线模式桌面级体验优化方案.md](../specs/在线模式桌面级体验优化方案.md) | 在线模式桌面端交互与性能参考方案 |
| [prd_lexiscope_science_reader.md](../specs/prd_lexiscope_science_reader.md) | LexiScope 产品需求规格说明书（PRD v3.1） |
| [fvr_ielts_conversion_spec.md](../specs/fvr_ielts_conversion_spec.md) | FVR 阅读时长与雅思提分换算规范 |
| [pdf_reader_design_spec.md](../specs/pdf_reader_design_spec.md) | PDF 阅读页设计规范（配套 `pdf_reader_wireframe.svg`） |
| [README.md](../../README.md) | 项目入口、常用命令与分层架构总览 |
| [AGENTS.md](../../AGENTS.md) | 全项目强制规则（目录导航、Apple HIG、对比度、自由书库零删除、双端验收、日志维护） |
