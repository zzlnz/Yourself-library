# 2026-12-20：项目目录整理为 Agent 高效开发结构

> **日期**：2026-12-20  
> **提交范围**：本地未提交（基于 `0a0cf7f`）  
> **类型**：架构重构 / 目录结构整理 / 工具链升级 / 文档治理  
> **验证状态**：`npx tsc -b --force` 0 错误 · `npm run verify`（15 文件 / **150 用例全绿** · 83 PDF / 75 音频 / 12 归档 · `vite build` 零报错）· `sync:dry-run` / `library:proxy:dry-run` 双 Worker 打包成功 · `npm run preview` HTTP 冒烟与 `pdfWorker` 产物校验通过（Chrome 未开启远程调试端口，待补做双端 UI 实测）

---

## 1. 背景与目标
原有项目在多轮快速迭代后，根目录堆放了大量历史规划/参考文件与废弃分享包（`.trae/`、`.trae-html-share-packages/`、`.screenshots/`、`prd_*.md`、`*.xlsx`、`*.srt` 等），`src/components/` 与 `src/lib/` 呈平铺堆积，测试混在 `src/lib/__tests__/` 中，缺少统一的 `@/` 路径别名、根 `README.md` 与一键验收脚本。本次整理旨在在不改变任何业务逻辑与 UI 表现的前提下，重构为高信噪比、单向分层、对称多 Worker、四层文档治理且对 AI Agent 开发效率最高的结构。

## 2. 变更摘要（按模块）

| 模块 | 影响路径 | 核心改动 |
| --- | --- | --- |
| 垃圾清理与文档四层治理 | 根目录、`docs/{specs,guides,reference,archive}/`、`.trae/` | `git rm -r .trae-html-share-packages`、删除 `.screenshots/` 与多余 `.DS_Store`；将规格、指南、参考素材、历史日志与旧阶段规划归整到 4 层 `docs/` 子目录并更新 `scripts/library-organize.mjs` 与 `scripts/library-release.mjs` 路径引用 |
| 对称多 Worker 目录 | `workers/library-proxy/`、`workers/sync-api/tsconfig.json` | 将 `workers/library-proxy.js` 与 `workers/wrangler.toml` 归入 `workers/library-proxy/{src/index.js,wrangler.toml}`，与 `workers/sync-api/` 对称；新增 `workers/sync-api/tsconfig.json` |
| Feature-Sliced + 分层 `src/` | `src/{app,features,shared,hooks,lib}/` | 拆分为应用外壳 `app/`、6 大特性域 `features/{today,library,reader,audio,progress,settings}`、共享层 `shared/{components,feedback}`、`hooks/` 与 6 域 `lib/{domain,library,catalog,media,api,utils}`；保持 `data/`、`types/`、`main.tsx`、`index.css`、`vite-env.d.ts` 原位不动 |
| 独立测试目录 | `tests/{frontend,workers}/` | 将 13 个前端测试迁至 `tests/frontend/`，2 个 Worker 测试迁至 `tests/workers/`，清理旧 `src/lib/__tests__/` |
| `@/` 别名与工程配置 | `vite.config.ts`、`tsconfig*.json`、`package.json`、`.gitignore` | 使用无 `@types/node` 依赖的 Web 标准 `URL` + `decodeURIComponent` 配置 `@/` 别名（兼容中文目录路径）；新增 `tsconfig.test.json` 并接入 `tsconfig.json` project references；批量重写 76 个文件 / 371 条 import；新增 `typecheck`、`verify`、`sync:dry-run`、`library:proxy:*` 脚本 |
| 入口文档与守卫规则 | `README.md`、`AGENTS.md`、`docs/guides/内置书库维护指南.md`、`docs/agent-log/*` | 新建根 `README.md`；在 `AGENTS.md` 顶部补充目录导航、单向分层、Worker 闭环与 `npm run verify` 门禁；更新 `docs/agent-log/` 索引与活快照 |

## 3. 关键决策与设计取舍
- **无 `@types/node` 的中文路径别名**：仓库未安装 `@types/node`，在 `vite.config.ts` 中使用 `decodeURIComponent(new URL('./src', import.meta.url).pathname)` 解析 `@` 别名，避免引入额外 Node 类型依赖，同时正确解码中文项目路径。
- **Worker 共享闭环保留相对路径**：`workers/sync-api/src/index.ts` 直接引用 `src/` 下的 8 个文件（`accountSync`、`stateMerge`、`storage`、`ieltsEngine`、`librarySeed`、`seedBooks`、`seedAudio`、`rulesAndMilestones`）与 `types/lexiscope.ts`。这些文件内部彼此保留相对路径（禁用 `@/`），保证 Wrangler esbuild 无需额外 alias 即可独立打包。
- **保留历史日志与本地资产原位边界**：`library/`、`public/library/`、`.release-library/`、`Google-key.xlsx` 与 `src/data/libraryCatalog.json` 全程未动；旧日志与计划仅通过 `git mv` 归档至 `docs/archive/`，保留完整 Git 重命名历史。

## 4. 踩坑与防复发记录
- **现象 1**：新增 `tsconfig.test.json` 初次 `npx tsc -b --force` 报 `ImportMeta.env` 与 `./pdfWorker?worker` 类型缺失（5 处）。
  - **根因**：`tsconfig.test.json` 的 `include` 仅写了 `["tests", "workers/sync-api/src"]`，未包含提供 `vite/client` 类型引用的 `src/vite-env.d.ts`。
  - **修复与守卫**：将 `include` 补充为 `["tests", "workers/sync-api/src", "src/vite-env.d.ts"]`，随后 `tsc -b --force` 0 错误通过。
- **现象 2**：`npm run sync:dry-run` 初次报 6 处 `Could not resolve "@/..."`。
  - **根因**：Wrangler 的 esbuild 打包 `workers/sync-api/src/index.ts` 时不会读取前端 `tsconfig.app.json` 的 `@/` path alias。
  - **修复与守卫**：将 Worker 共享闭环内 8 个文件共 16 条 `@/` 导入还原为相对路径，并将此约定写入 `README.md` 与 `AGENTS.md` 第 0 节。

## 5. 验证证据
- `npx tsc -b --force`：0 错误。
- `npm run verify`：
  - `typecheck`（`tsc -b`）：0 错误。
  - `test`（Vitest）：**15 个测试文件 / 150 个用例全通过**（含 `tests/frontend/*` 与 `tests/workers/*`）。
  - `library:verify`：83 本 PDF、75 条音频（配对 70 + 独立 5）、12 本归档、`public/library` 清单一致。
  - `build`：`tsc -b && vite build` 零报错，生成 `dist/assets/pdfWorker-*.js`、`dist/assets/pdf.worker-*.js` 与 PWA `sw.js`（11 precache entries）。
- `npm run sync:dry-run`：打包成功（188.00 KiB / gzip 38.31 KiB）。
- `npm run library:proxy:dry-run`：打包成功（4.66 KiB / gzip 1.68 KiB）。
- 红线与断链检查：`src/features/library/{LibraryView,LibraryBookRow,LibrarySeriesCard,BookDetailContent}.tsx` 零删除入口残留，`LibraryBookRow.tsx` 仍使用 `createPortal(..., document.body)`，旧目录均已清除，所有校验文档相对链接零断链。
- `npm run preview` HTTP 冒烟与产物校验：`/`、`/sw.js`、`/manifest.webmanifest`、`/library/manifest.json` 均返回 `200`；`dist/assets/pdfWorker-CD5c9-Dw.js` 正确包含 `getOrInsertComputed` polyfill 与 `./pdf.worker-DlWx0Fix.js` 动态导入。
- **未完成项**：浏览器子代理因本机未开启 Chrome 远程调试（缺少 `~/Library/Application Support/Google/Chrome/DevToolsActivePort`）未能连接浏览器完成交互式双端 UI 验收。

## 6. 遗留待办与后续 AI 注意事项
- 修改 `src/lib/api/{accountSync,stateMerge}.ts`、`src/lib/domain/{storage,ieltsEngine}.ts`、`src/lib/library/librarySeed.ts`、`src/data/{rulesAndMilestones,seedAudio,seedBooks}.ts`、`src/types/lexiscope.ts` 时，内部相互引用请保持相对路径，勿改为 `@/`，并跑 `npm run sync:dry-run` 复核。
- R2 私有云盘开通、Gemini API Key 轮换、移动端 PWA 强刷等既有待办仍见 [CURRENT_STATE.md](../CURRENT_STATE.md)。
