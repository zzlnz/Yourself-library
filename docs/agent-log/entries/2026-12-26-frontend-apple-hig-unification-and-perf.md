# 2026-12-26：全站前端 Apple HIG 视觉统一、交互精修与性能重构

> **日期**：2026-12-26  
> **提交范围**：合并推送至 `main`（基于 `0a0cf7f` 及 12-20 目录重组改动）  
> **类型**：UI 重构 / 性能优化 / 无障碍与对比度修复  
> **验证状态**：`npm run verify` 全绿（`tsc -b` 0 错、`vitest run` 157/157、`library:verify` 通过、`vite build` 懒加载分包完成）· `npm run sync:dry-run` 通过 · 无头 Chrome CDP 双端深浅实测（`1280×800` + `390×844`，`ConsoleErrors: 0`，零横向溢出）

---

## 1. 背景与目标
通过实跑 `http://localhost:5180/` 在桌面端 `1280×800` 与移动端 `390×844`（浅色/深色）下的 16 张页面实拍与源码审计，定位到前端“显得乱、割裂、不够跟手”的核心病根：4 个 Tab 页头/字族/卡片层次不统一、今日专注深蓝主角卡过载与推荐态缺明确主动作、有声清单 75 张独立浮卡且移动端同屏 3 重重复曲名并与 Toast 碰撞、暗色模式 `--accent-ocean` / `--accent-amber` / `--accent-rose` 白字对比度失败、复利进度卡片套卡片与不可点假胶囊、自由书库系列↔平铺视图右栏失联、以及入口未代码拆分、书库行级级联重渲染、PDF 串行页尺寸与全文搜索加载等性能瓶颈。

本次按 4 个零重叠文件边界的工作组并行重构，在不改动任何业务契约与同步协议的前提下，将全站统一收束至 Apple 效率工具质感，并一次性补齐性能拆分、无障碍焦点环、深浅双主题 AA 对比度与增量单测。

---

## 2. 变更摘要（按工作组模块）

| 模块 | 影响文件 | 核心改动 |
| --- | --- | --- |
| **工作组 A：全局底座、设计系统与性能壳层** | `index.html`、`src/index.css`、`src/lib/domain/storage.ts`、`src/shared/feedback/FeedbackProvider.tsx`、`src/shared/components/{NativeDialog,BookCover,LexileBadge,FeelingFeedbackBar}.tsx`、`src/app/{App,NavShell,CommandPalette}.tsx`、`tests/frontend/feedbackQueue.test.ts` | 动态 `<meta name="theme-color">`（浅 `#f7f5f0` / 深 `#111214`）；`.page-title` 统一 SF Pro 无衬线，衬线体专供英文书名与 `LexiScope`；强化 `:focus-visible`、暗色原生 `select/option`、`--reader-text-muted` 调深至 `#636366`、`prefers-reduced-motion` 降级与 `.feedback-viewport-root`（消费 `--lexi-mini-player-offset`）；`FeedbackProvider` 读写上下文拆分；`App.tsx` 全站 `React.lazy` 分包 + 悬停预加载 + 弹窗条件挂载 + `saveState` 150ms 防抖与 `pagehide`/`visibilitychange` 同步刷盘；`NavShell` Skip Link + 11px 底栏字号 + GPU `scaleX` 进度条；`NativeDialog` 打开聚焦 `h2[tabIndex=-1]` 消除关闭钮蓝圈；`FeelingFeedbackBar` 暗色琥珀钮改 `var(--text-on-accent)`；`BookCover` `React.memo`；`CommandPalette` 修复漏依赖与 listbox ARIA + `scrollIntoView`；`LexileBadge` 键盘可达且防小屏溢出 |
| **工作组 B：自由书库降噪、视图同步与长列表性能** | `src/lib/media/pdfReaderState.ts`、`src/lib/library/libraryFilters.ts`、`src/features/library/{LibraryView,LibraryBookRow,LibrarySeriesCard,BookDetailContent,AddBooksDialog,BookModal,BookImportDialog,LibraryManagerView}.tsx`、`tests/frontend/{pdfReader,libraryFilters}.test.ts` | `pdfReaderState` 写穿 + 跨 Tab `storage` 失效内存缓存；`countQuickFilterMatches` 重构为单遍 O(N)；`LibraryView` 单点订阅 `useLocalAudioMeta()` 下传布尔 `isAudioPlaying`、`useDeferredValue(query)`、懒加载 `AddBooksDialog`/`BookModal`/`BookImportDialog`（剥离 `jszip`）、修复「系列 ↔ 平铺」右栏选中失联；`LibraryBookRow` 移除行内音频订阅、保留 `createPortal` 并补齐 WAI-ARIA `menu`/`menuitem` 键盘导航与移动端扩热区；`BookDetailContent` 收束为清晰 3 段并去重第二枚「内置可读」绿标；`LibraryManagerView` 补 R2 骨架与刷新按钮并修复暗色 `--accent-rose` 白字对比度；全书库清理 `transition-all` / 裸 `focus:outline-none` / `flex-wrap` 内 `<span>·</span>` |
| **工作组 C：今日 / 有声 / 复利 / 设置重构** | `src/lib/library/libraryManifest.ts`、`src/features/today/TodayView.tsx`、`src/features/audio/{LocalAudioProvider,AudioView,LocalAudioPlayer,LocalAudioMiniPlayer}.tsx`、`src/features/progress/{ProgressView,IeltsMappingCard}.tsx`、`src/features/settings/{SettingsHubDialog,SyncAndBackupPanel,AiPromptConfigPanel}.tsx`、`tests/frontend/library.test.ts` | 4 个 Tab 统一移除英文大写 Kicker（消灭 `0 / 10M`）；`TodayView` 主角卡改为统一暖白/深石墨 `.editorial-card`（去深蓝渐变/同心圆/光晕/闪烁点），推荐态补明确 NatGeo Gold 主按钮，在读态收束为 2 层操作并加 350ms 记时防连点；`libraryManifest` 暴露 `retryLibraryManifestLoad()`；`LocalAudioProvider` 新增引用计数 `useSuppressMiniPlayer(active)`；`AudioView` 外部与内置音频全面升级 Apple Inset Grouped + 严格双槽位、补骨架屏与失败重试、`hideHeader` 去重；`LocalAudioPlayer`/`LocalAudioMiniPlayer` 暗色亮蓝按钮改 `var(--text-on-accent)`，移动端迷你条通过 `ResizeObserver` 同步 `--lexi-mini-player-offset` 实现 Toast 零碰撞；`ProgressView` / `IeltsMappingCard` 压平卡片嵌套、用可点 `校准能力 →` 替换假胶囊、消去重复蓝思与 390px 悬空 `|`、折叠理论说明、精修 390px 14 天图；设置页补全用户名输入属性与首错字段自动聚焦 |
| **工作组 D：PDF 阅读器并发与沉浸细节** | `src/features/reader/{BookReader,PdfReaderShell,PdfStage,FloatingTopBar,BottomProgressBar,FloatingMenuPill,SearchBar,TocDrawer}.tsx` | `PdfReaderShell` 页尺寸加载改两阶段并发（当前页 ±2 优先定型 → 并发度 6 分批补齐）、全文搜索 `loadAllPageTexts` 改并发度 6 并支持取消；`BookReader` 修复全来源 PDF（内置/云端 R2/本机 IndexedDB）失败均提供「重试」按钮，加载条切 GPU `scaleX`；`PdfStage` 改 `Set` O(1) 判定；`TocDrawer` 缓存 `flattenToc` 并完善焦点移交与 `overscroll-contain`；悬浮顶栏/底栏/搜索栏补齐 44px 触控热区、`aria-hidden`、清晰焦点环与图像尺寸属性 |

---

## 3. 关键决策与设计取舍
- **视觉去噪但保留品牌基因**：延续暖纸 `#f7f5f0` × 深石墨 `#111214` 与国家地理金（阅读主动作）/ 深海蓝（音频与交互焦点）色彩纪律，去掉装饰性光晕、同心圆与英文大写 Kicker，使 4 个核心页面像同一套 Apple 原生效率工具。
- **CSS 自定义属性解耦浮层避让**：`LocalAudioMiniPlayer` 与 `FeedbackViewport` 分属不同特性域，采用 `:root` 上的 `--lexi-mini-player-offset`（默认 `0px`，移动端迷你条可见时写入实测高度 + 12px）实现零模块耦合的防碰撞联动。
- **保持 Worker 共享闭环**：`src/lib/domain/storage.ts` 中新增 `<meta name="theme-color">` 同步严格采用 `typeof document !== 'undefined'` 守卫且零 `@/` 别名，确保 `workers/sync-api` Wrangler 独立打包不受影响。

---

## 4. 踩坑与防复发记录
- **现象 1**：`AudioView.tsx` 本地音频搜索清空 `×` 按钮同时写了 `relative`（用于伪元素热区）与 `absolute`（用于框内右对齐），编译后 `.relative` 覆盖 `.absolute`，导致输入关键词后 `×` 掉出输入框下方。
  - **根因**：Tailwind CSS 生成表中 `.relative` 位于 `.absolute` 之后；而 `absolute` 元素本身已是 `before:absolute` 的包含块，无需再叠加 `relative`。
  - **修复与守卫**：移除冲突的 `relative`，仅保留 `absolute ... before:absolute before:-inset-1.5`；全 `src/` 静态扫描确认 `0` 处 `relative` + `absolute`/`fixed`/`sticky` 混写，并在无头 Chrome 桌面/移动双端实测 `btnRect` 严格位于 `inputRect` 内部。
- **现象 2**：`LibraryManagerView.tsx` 与 `LocalAudioPlayer.tsx` / `FeelingFeedbackBar.tsx` 在暗色模式下将 `#fff` 硬编码在亮化的 `--accent-rose` / `--accent-ocean` / `--accent-amber` 按钮上导致对比度跌破 AA。
  - **修复与守卫**：全站统一改为 `var(--text-on-accent)`，经静态扫描与实跑计算样式验证暗色实心主按钮文字均为 `rgb(15, 23, 42)`（对比度 >10:1）。
- **现象 3**：`tests/frontend/libraryFilters.test.ts` 新增单测夹具初版遗漏 `LocalMediaMeta.id` 与 `CustomTopicDef.createdAt`，`vitest` 运行通过但 `tsc -b` 拦截。
  - **修复与守卫**：补齐必填字段并为上下文显式标注 `LibraryFilterContext`，重跑 `npm run verify` 全绿。
- **现象 4**：PDF 连续滚动滑到后面出现持久白页（手机端尤为明显，或缩小/长屏同屏显示 4+ 页时底页白屏）。
  - **根因**：① `PdfStage` 仅依赖 `<dialog.showModal()>` 顶层内的 `IntersectionObserver({ root })` 更新当前页，在 iOS Safari/WebKit 下存在滚动停摆 Bug，导致 4 页以后永远停留在白色占位块；② `mountPages` 只挂载 `currentPageIndex ± 2`，忽略实际视口可见范围 `[first..last]`，同屏 4+ 页时底部可见页必现白块；③ `PdfPageCanvas` 未串行化同 Canvas 的 `page.render()` 任务且卸载未归零 `canvas.width/height`，缩放/跨页竞态或 iOS 3× DPR 显存触顶会导致 Canvas 静默白屏；④ 连续滚动模式下 `fitBaseW/H` 随当前页跳变触发整书缩放重绘，且滚动态重开未恢复 `scrollTop`。
  - **修复与守卫**：`PdfStage` 改用 `rAF` 节流的真实几何滚动扫描（监听 `scroll`/`touchend`/`scrollend`/`ResizeObserver`）并将挂载窗口扩为 `[visibleFirst - 2 .. visibleLast + 2]`；`PdfPageCanvas` 串行化单画布渲染、移动端限 2× DPR 与 360 万像素上限、卸载归零释放 GPU 显存并提供失败重试与兜底「重新渲染」按钮；`PdfReaderShell` 滚动模式采用全书统一参考尺寸并支持续读页恢复；已通过无头 Chrome 复现场景（含 0.55× 缩小底页、12.5MB 大书 0%→100% 滚动与重开）及 `npm run verify` 全绿验收。

---

## 5. 验证证据
- **`npm run verify`（退出码 0）**：
  - `tsc -b`：0 错误。
  - `vitest run`：**15 文件 / 157 用例全部通过**（较上次基线新增 7 个用例覆盖 `FeedbackProvider` 上下文拆分、`pdfReaderState` 缓存与跨 Tab 失效、`countQuickFilterMatches` 单遍等价性、`retryLibraryManifestLoad` 失败重试）。
  - `library:verify`：83 本 PDF、75 条音频（70 配套 + 5 独立）、12 归档、`public/library` 同步一致。
  - `vite build`：懒加载分包生效，主入口 `index-*.js` `549.16 kB`（gzip `167.09 kB`），成功剥离 `pdf-*.js`（`450.87 kB`）、`pdf.worker-*.js`（`1.2M`）、`jszip.min-*.js`（`97.86 kB`）及各懒加载视图/弹窗独立 chunk；PWA SW 生成 38 条预缓存。
- **`npm run sync:dry-run`（退出码 0）**：Total Upload `188.00 KiB` / gzip `38.31 KiB`。
- **静态红线扫描**：自由书库日常 4 文件 `0` 删除入口；`LibraryBookRow.tsx` 保留 `createPortal`；`storage.ts` `0` `@/` 导入；全 `src/` `0` `transition-all`、`0` 裸 `focus:outline-none`、`0` `<span>·</span>`、`0` 暗色白字硬编码、`0` `relative`+`absolute` 冲突。
- **真实无头 Chrome CDP 双端深浅实测（`1280×800` + `390×844` Light & Dark）**：
  - 全路由与交互全程 `consoleErrors: []`、`pageErrors: []`、`scrollWidth === clientWidth`。
  - `<meta name="theme-color">` 随主题实时切换 `#f7f5f0` / `#111214`。
  - 移动端 `390×844` 播放音频切回「今日专注」触发 `+10m` Toast：实测 `toastRect.bottom = 676`、`miniRect.top = 692`（净间距 **16px**，零遮挡）。
  - 「有声清单 → 内置音频」播放时自动隐藏底部重复迷你条且隐藏播放器重复标题；暗色播放钮对比度达标；「自由书库」系列↔平铺切换右栏实时同步首本；「设置弹窗」打开首焦点落于 `<h2>设置与指南</h2>` 无关闭钮蓝圈；内置 PDF 正常渲染 3 张画布零报错。

---

## 6. 遗留待办与后续 AI 注意事项
- 新增或修改任何带伪元素热区扩展的定位按钮时，**若元素本身已是 `absolute`/`fixed`/`sticky`，切勿再叠加 `relative`**。
- 全站所有高饱和强调色（`--accent-gold`、`--accent-ocean`、`--accent-amber`、`--accent-rose`）实心按钮文字统一使用 `var(--text-on-accent)`，禁止硬编码 `#fff`/`#ffffff`。
- 继续严守自由书库日常 4 文件零删除、`LibraryBookRow` `createPortal` 与 `storage.ts` 无 `@/` 别名三条红线。
