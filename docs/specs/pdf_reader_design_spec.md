# PDF 电子书阅读页设计规范（Agent 执行版）

> **定位**：面向 AI 编程 Agent 的前端 UI/UX 与工程实现规范。参考 Apple Books（苹果阅读）的“内容绝对主角、控件按需浮现”理念，专为 **纯 PDF 原版书籍**（含图文科普、杂志、画册）定制。

## 1. 范围与明确不做的功能（Non-Goals）

在编写代码前，Agent 必须严格遵守以下边界，**不要自行添加**：

- **不做查词 / 翻译 / 词典 / AI 释义弹窗**（本阶段不含划词菜单、生词本、高亮标注、笔记系统）。
- **不做背景颜色 / 阅读主题切换**（不提供羊皮纸、护眼绿、纯黑、暗色反转滤镜等主题按钮，**严禁**对 PDF Canvas 使用 CSS `invert()`、`sepia()`、`hue-rotate()` 等色彩滤镜，保持 PDF 原版色彩 100% 真实）。
- **不常驻侧边栏或双排工具栏**（默认打开即进入全屏沉浸阅读态）。

## 2. 视觉设计系统（固定中性舞台）

由于 PDF 本身自带底色（多为白纸）且不做主题换色，阅读器外围采用**单一固定的浅中性灰画布**，像书桌一样承托原版纸页：

| Token | Value | 用途 |
| :--- | :--- | :--- |
| `--reader-stage-bg` | `#F2F2F7` | 阅读器外围固定背景色（柔和冷灰，与白底 PDF 自然区分） |
| `--reader-page-shadow` | `0 4px 24px rgba(0, 0, 0, 0.08), 0 1px 4px rgba(0, 0, 0, 0.04)` | PDF 纸页立体投影，无硬边框 |
| `--reader-gutter-shadow` | `linear-gradient(90deg, rgba(0,0,0,0.06), rgba(0,0,0,0) 12%, rgba(0,0,0,0) 88%, rgba(0,0,0,0.06))` | 双页对开时的中缝折痕阴影 |
| `--reader-chrome-bg` | `rgba(255, 255, 255, 0.82)` | 悬浮顶栏、胶囊菜单、缩略图浮窗背景 |
| `--reader-chrome-blur` | `blur(20px) saturate(180%)` | Apple 风格毛玻璃（`backdrop-filter`） |
| `--reader-chrome-border` | `1px solid rgba(0, 0, 0, 0.08)` | 悬浮控件 1px 极细描边 |
| `--reader-chrome-shadow` | `0 8px 32px rgba(0, 0, 0, 0.12)` | 悬浮层阴影 |
| `--reader-text-primary` | `#1C1C1E` | 顶栏标题、菜单文字、图标 |
| `--reader-text-muted` | `#8E8E93` | 页脚静默页码、辅助信息 |
| `--reader-accent` | `#007AFF` | 进度条已读部分、当前激活视图图标 |
| `--reader-transition` | `200ms cubic-bezier(0.25, 0.46, 0.45, 0.94)` | 所有悬浮层显隐与菜单展开动画 |

### z-index 分层

1. `z-0`：固定舞台背景（`--reader-stage-bg`）
2. `z-10`：PDF Canvas 页面层 + 可选透明 Text Layer（仅用于书内搜索高亮与系统原生复制）
3. `z-20`：点击翻页热区覆盖层（透明，不阻塞鼠标拖拽滚动或文本选择）
4. `z-30`：静默页脚页码指示（仅在默认沉浸态显示）
5. `z-40`：悬浮顶栏、底部进度条、右下角悬浮胶囊菜单
6. `z-50`：目录抽屉（Drawer）、跳页输入、拖动缩略图预览浮窗、书内搜索悬浮框

## 3. 双状态交互模型

详细布局结构请同步参阅 companion 文件 `pdf_reader_wireframe.svg`。

### 状态 A：默认沉浸阅读态（Immersive Default）

- **可见元素**：仅完整渲染的 PDF 页面 + 底部居中的极小静默页码（如 `18 / 124`，`12px`，`--reader-text-muted`）。
- **隐藏元素**：悬浮顶栏、进度条滑块、右下角胶囊菜单均通过 `opacity: 0` + `pointer-events: none` 隐藏（带 `transform: translateY` 微位移退场）。
- **安全留白**：单页/双页模式下，PDF 纸页四周至少保留桌面端 `24px–40px`、移动端 `8px–12px` 舞台灰底呼吸感（缩放放大超过视口时允许溢出并自由平移/滚动）。

### 状态 B：唤出控件态（Controls Revealed）

触发方式：轻点/单击页面中央 `60%` 区域，或按 `Escape` / 移动鼠标至屏幕上下边缘（桌面端可选）。

1. **悬浮磨砂顶栏**（顶部居中悬浮，宽度 `min(92%, 720px)` 或全宽窄条，高 `48px`，圆角 `24px` 胶囊或贴顶半透明条）：
   - 左侧：`←` 返回书架按钮
   - 中间：书名（单行溢出省略）+ 可选子标题（当前章节名）
   - 右侧：`书内搜索` 图标、`书签` 开关图标
2. **底部进度条**（左下至中右，位于底部 `20px` 处）：
   - 细轨道（高 `3px`），已读部分 `--reader-accent`
   - 拖动滑块时，在滑块正上方弹出**圆角缩略图预览气泡**（显示目标页低分屏缩略图 + `第 X 页`）
3. **右下角悬浮胶囊菜单（Apple Books 标志元素）**：
   - 收起态：圆形或短胶囊按钮（高 `40px`），图标为目录/视图设置
   - 展开态：向上弹出毛玻璃面板（宽 `260px`，圆角 `16px`），**仅包含以下 4 组功能**：
     - **视图模式**（三选一分段控件）：`单页` | `双页` | `连续滚动`
     - **缩放与适配**：`−` / `100%` / `+`、`适应宽度`、`适应整页`、`裁切白边`（开关）
     - **导航**：`打开目录`（从左侧或顶部滑出轻量 Drawer）、`跳至指定页`
     - **快捷提示**：可折叠展示键盘快捷键

### 翻页与手势热区

- **左边缘 `20%` 区域**：单击 → 上一页（连续滚动模式下平滑上滚一屏）
- **中央 `60%` 区域**：单击 → 切换 `controlsVisible` 显隐
- **右边缘 `20%` 区域**：单击 → 下一页（连续滚动模式下平滑下滚一屏）
- **防误触规则**：若用户正在拖动选中文本（`window.getSelection()?.toString().length > 0`），或本次指针移动距离超过 `6px`（拖拽滚动），**禁止**触发翻页或切换控件显隐。
- **键盘快捷键**：
  - `ArrowLeft` / `PageUp`：上一页
  - `ArrowRight` / `PageDown` / `Space`：下一页
  - `Shift + Space`：上一页
  - `+` / `=` 与 `-`：放大 / 缩小（步进 `15%`，范围 `50%–300%`）
  - `0`：重置为当前适配模式
  - `Cmd/Ctrl + F`：打开书内搜索框
  - `Escape`：依次关闭弹窗 → 目录抽屉 → 搜索框 → 隐藏控件

## 4. PDF 渲染引擎工程规范（以 PDF.js 为例）

### 4.1 清晰度与性能

- **HiDPI 渲染**：Canvas 物理像素尺寸 = `viewport.width * window.devicePixelRatio`，CSS 显示尺寸保持 `viewport.width`；缩放操作做 `120ms` 防抖，缩放过程中先用 CSS `transform: scale()` 保证丝滑，停手后按新分辨率重绘 Canvas。
- **预渲染与内存回收**：
  - 始终保持 `[currentPage - 2, currentPage + 2]` 共最多 5 页在内存中已渲染（双页模式按对页前后各预渲染 1 组）。
  - 超出范围的页面释放 Canvas（宽高置 `0`），防止大型科普图文 PDF 在移动端或 Safari 上 OOM 崩溃。
- **取消过期渲染任务**：快速拖动进度条时，务必调用 `renderTask.cancel()` 取消旧页面的异步渲染。

### 4.2 视图模式与自动裁边

- **单页模式（`single`）**：居中展示 1 页，适合竖屏平板、手机、分屏窗口。
- **双页对开模式（`spread`）**：当视口宽 ≥ `1024px` 且处于 `spread` 模式时，两页并排紧贴展示，中间叠加 `--reader-gutter-shadow`。**封面（第 1 页）单独居中展示**，第 2–3 页起成对显示（还原实体画册排版，若用户需要可提供“封面成对”小开关）。
- **连续滚动模式（`scroll`）**：纵向流式排列，页间距 `16px`，使用 `IntersectionObserver` 实时更新 `currentPage`。
- **自动裁边（`autoCrop`）**：扫描页面低分辨率离屏 Canvas（如宽 `200px`）边缘像素，剔除纯白留白边距（四周各留 `2%` 安全缓冲），只裁切视觉显示框而不修改原始 PDF。

### 4.3 透明文本层（仅基础能力）

- 仅用于支持浏览器原生 `Ctrl+F` 书内搜索高亮与复制文本。
- **不绑定任何自定义划词菜单、查词 API 或高亮工具栏**。

## 5. 数据结构与组件拆分（TypeScript 参考）

```ts
export type PdfViewMode = 'single' | 'spread' | 'scroll';
export type PdfFitMode = 'fit-width' | 'fit-page';

export interface PdfReaderState {
  bookId: string;
  currentPage: number;        // 1-indexed
  totalPages: number;
  viewMode: PdfViewMode;
  fitMode: PdfFitMode;
  zoomScale: number;          // 0.5 ~ 3.0, default 1.0
  autoCrop: boolean;          // 是否开启自动裁切白边
  coverAlone: boolean;        // 双页模式下第 1 页是否单独居中
  controlsVisible: boolean;   // 是否唤出悬浮控件
  menuOpen: boolean;          // 右下角胶囊菜单是否展开
  tocOpen: boolean;           // 目录抽屉是否展开
  searchOpen: boolean;        // 书内搜索栏是否展开
  bookmarks: number[];        // 书签页码数组
  scrollOffsetRatio: number;  // 0 ~ 1，当前页内或滚动视图的精确偏移
}
```

推荐组件拆分：

```text
PdfReader/
├── PdfReaderShell.tsx       // 舞台容器、状态管理、快捷键、进度持久化
├── PdfStage.tsx             // single / spread / scroll 渲染编排与预渲染窗口
├── PdfPageCanvas.tsx        // 单页 HiDPI Canvas + 可选透明文本层 + 白边裁切
├── FloatingTopBar.tsx       // 悬浮毛砂顶栏（返回 / 书名 / 搜索 / 书签）
├── BottomProgressBar.tsx    // 细线进度条 + 拖动缩略图预览浮窗
├── FloatingMenuPill.tsx     // 右下角 Apple 风格胶囊菜单（不含主题色与查词）
├── TocDrawer.tsx            // PDF Outline 目录与书签双标签抽屉
└── SearchBar.tsx            // 轻量书内搜索浮条
```

## 6. 状态持久化与阅读计时钩子

- **进度持久化**：每当 `currentPage`、`viewMode`、`fitMode`、`zoomScale`、`autoCrop`、`bookmarks` 变更时，防抖 `300ms` 写入本地存储（`localStorage` 或 IndexedDB，key 格式 `pdf_reader:${bookId}`），下次打开无缝恢复。
- **预留阅读活跃度回调（可选）**：向父组件暴露 `onReadingTick?: (activeSeconds: number) => void`，仅在 `document.visibilityState === 'visible'` 且距离上次翻页/滚动操作小于 `60s` 时累计活跃阅读秒数，方便后续对接阅读控制台统计。

## 7. Agent 自检清单（Acceptance Criteria）

完成实现后，请逐项核验：

- [ ] 打开 PDF 后默认是全屏沉浸态，屏幕四周无常驻侧边栏、无顶部工具栏，仅见原版 PDF 纸页与底部静默页码。
- [ ] 全项目无任何主题色/背景色切换 UI，PDF 页面颜色与原文件完全一致，未施加任何 CSS 滤镜。
- [ ] 全项目无查词弹窗、无划词高亮菜单、无笔记输入框。
- [ ] 单击中央区域平滑显隐悬浮顶栏、进度条与右下角胶囊菜单；选中文本或拖拽时不误触发。
- [ ] `单页`、`双页`、`连续滚动` 三种模式切换流畅，双页模式下第 1 页封面独立居中，第 2–3 页起对称拼接并有中缝阴影。
- [ ] 高分屏（Retina / 2x）文字锐利不发虚，快速拖动进度条时显示缩略图预览且不报控制台取消异常。
- [ ] 刷新页面后自动恢复上次阅读页码、缩放比例、视图模式与书签列表。
