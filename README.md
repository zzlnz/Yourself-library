<div align="center">

# 科读镜 · LexiScope

**个人英文科普可理解输入（i+1）听读决策、内置书库阅读器与复利进度追踪控制台**

[简体中文](./README.md) | [English](./README.en.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![React 19](https://img.shields.io/badge/React-19-61dafb.svg)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178c6.svg)](https://www.typescriptlang.org/)
[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-f38020.svg)](https://workers.cloudflare.com/)
[![Live Demo](https://img.shields.io/badge/Live-GitHub%20Pages-2ea44f.svg)](https://zzlnz.github.io/Yourself-library/)

</div>

---

- **前端**：React 19 + TypeScript + Vite 6 + Tailwind CSS v4 + pdfjs-dist v6 + PWA
- **测试**：Vitest（前端单元测试 + Cloudflare Workers 后端测试）
- **后端**：Cloudflare Workers（`sync-api`：D1 + Durable Object + Workers AI + Gemini；`library-proxy`：GitHub Releases 代理）
- **线上地址**：`https://zzlnz.github.io/Yourself-library/`

---

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `npm run dev` | 自动同步本地书库并启动开发服务器（`http://localhost:5180`） |
| `npm run verify` | **交付前总验收**：`typecheck` → `test` → `library:verify` → `build` |
| `npm run typecheck` | 运行 `tsc -b`（覆盖前端、Vite 配置、测试与 `sync-api`） |
| `npm test` | 运行 Vitest 全部测试（15 个测试文件 / 150 个用例） |
| `npm run build` | 同步书库并构建生产包到 `dist/` |
| `npm run preview` | 预览生产构建产物（`http://localhost:5180`） |
| `npm run library:verify` | 校验 `library/`（83 PDF / 75 音频 / 12 归档）与 `public/library/` 一致性 |
| `npm run library:sync` | 根据 `library/` 与 `src/data/libraryCatalog.json` 重建 `public/library/` |
| `npm run library:release` | 暂存或发布书库资源到 GitHub Release |
| `npm run sync:dev` | 本地启动 `workers/sync-api`（端口 `8787`） |
| `npm run sync:dry-run` | 校验 `workers/sync-api` Wrangler 打包 |
| `npm run sync:deploy` | 部署 `workers/sync-api` 到 Cloudflare |
| `npm run library:proxy:dry-run` | 校验 `workers/library-proxy` Wrangler 打包 |
| `npm run library:proxy:deploy` | 部署 `workers/library-proxy` 到 Cloudflare |

---

## 目录结构

```text
.
├── AGENTS.md                 # AI Agent 强制工程守卫与目录导航规则
├── README.md                 # 本文件：项目入口与命令速查
├── index.html                # Vite HTML 入口
├── package.json              # 脚本与依赖定义
├── tsconfig*.json            # TypeScript 分层工程引用配置（含 test/worker）
├── vite.config.ts            # Vite + Vitest + PWA 构建配置（含 @/ 别名）
├── scripts/                  # 书库整理、同步校验与 Release 发布脚本
├── workers/                  # 对称多 Cloudflare Worker 目录
│   ├── sync-api/             # 多账号同步、AI 编目与私有媒体 API
│   └── library-proxy/        # GitHub Releases 书库代理（CORS / Range / MIME）
├── src/
│   ├── main.tsx              # React 挂载入口
│   ├── index.css             # 全局设计 Token 与 Apple HIG 样式体系
│   ├── vite-env.d.ts         # Vite 类型声明
│   ├── app/                  # 应用外壳（App / NavShell / CommandPalette）
│   ├── features/             # 业务特性域（today / library / reader / audio / progress / settings）
│   ├── shared/               # 跨特性共享组件（components/）与全局反馈（feedback/）
│   ├── hooks/                # 通用 React Hooks（useAccountSync / useMediaQuery）
│   ├── data/                 # 权威书目清单（libraryCatalog.json）与种子数据
│   ├── types/                # 核心 TypeScript 类型定义（lexiscope.ts）
│   └── lib/                  # 按领域分组的纯逻辑与 API 层
│       ├── domain/           # 核心领域模型、统计、雅思换算、状态安全
│       ├── library/          # 内置书库清单、筛选与视图会话状态
│       ├── catalog/          # 书目导入、文件解析、AI 提示词与可读性估算
│       ├── media/            # IndexedDB 媒体存储、PDF.js 封装与阅读器状态
│       ├── api/              # 同步、状态合并、AI 与云盘媒体 API 客户端
│       └── utils/            # 日期、剪贴板、弹窗动效与层级、本地服务地址
├── tests/
│   ├── frontend/             # 前端单元与状态机测试
│   └── workers/              # Cloudflare Workers 后端与代理测试
└── docs/
    ├── agent-log/            # AI 工程日志（README 索引 + CURRENT_STATE 活快照）
    ├── specs/                # 产品 PRD、算法规范、阅读器与重构设计规格
    ├── guides/               # 长期维护指南（内置书库维护等）
    ├── reference/            # 原始书单、核验表与理论字幕素材
    └── archive/              # 历史日志与已完成阶段规划归档
```

> 本地资产目录（不提交 Git，已被 `.gitignore` 忽略）：`library/`（原始 83 PDF + 75 MP3 + 12 归档）、`public/library/`（构建生成物）、`.release-library/`（发布暂存）、`Google-key.xlsx`（本地密钥表格）。

---

## `src/` 分层与依赖约定

- **单向依赖**：`app/` → `features/*` → `shared/` & `hooks/` → `lib/*` → `data/` & `types/`。
- **跨特性隔离**：`features/<A>/` 不直接依赖 `features/<B>/` 内部私有组件；需要复用时上提到 `shared/` 或由 `app/` 编排。
- **路径别名**：前端与测试跨目录引用 `src/` 统一使用 `@/`（如 `@/lib/domain/storage`）；同目录兄弟模块使用 `./`。
- **Worker 共享闭环**：`workers/sync-api/src/index.ts` 直接复用了 `src/` 下 8 个文件（`accountSync`、`stateMerge`、`storage`、`ieltsEngine`、`librarySeed`、`seedBooks`、`seedAudio`、`rulesAndMilestones`）与 `types/lexiscope.ts`。**这些文件内部彼此之间必须保持相对路径导入**（禁用 `@/`），以保证 Wrangler esbuild 无需额外 alias 配置即可独立打包。

---

## AI Agent 30 秒接手指南

1. 先读 [AGENTS.md](./AGENTS.md)（架构导航、Apple HIG 铁律、自由书库零删除红线、双端验收与日志规则）。
2. 再读 [docs/agent-log/README.md](./docs/agent-log/README.md) 与 [docs/agent-log/CURRENT_STATE.md](./docs/agent-log/CURRENT_STATE.md) 获取此刻真实线上状态与已知坑位。
3. 改动结束后运行 `npm run verify`（如涉及 Worker 再跑 `npm run sync:dry-run` / `npm run library:proxy:dry-run`），重大更新须同步追加 `docs/agent-log/`。
