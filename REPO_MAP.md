# mdEdit 仓库地图

> 最小初始化地图，供后续开发快速定位架构、复用项、设计 Token 与验证流程。

## 架构总览

- 桌面壳：Electron + electron-vite（`electron.vite.config.ts`），包类型为 CommonJS。
- 进程边界：`src/main` 主进程、`src/preload` 上下文桥、`src/renderer` 渲染进程、`src/shared` 双向共享类型。
- 路径别名：`@shared` → `src/shared`，`@renderer` → `src/renderer/src`（构建、Vitest、tsconfig 同步配置）。
- 主进程入口：`src/main/index.ts` 注册单实例、RAG 进程、IPC、菜单、主窗口与退出钩子。
- 预加载桥：`src/preload/index.ts` 通过 `contextBridge` 暴露 `window.api`，IPC 通道名在 `src/shared/ipc.ts` 统一约束。
- 渲染入口：`src/renderer/src/main.ts` 组装编辑器、文件树、标签、AI 面板、更新对话框与自动化钩子。
- 内置检索：`rag-service/` Python 服务，主进程经 `src/main/ai/rag-process.ts` 启动/停止，打包时由 `scripts/build-rag.cjs` 产出到 `build/rag-service/`。

## 关键模块

### 主进程（`src/main`）

- `window.ts`：创建主窗口、加载 renderer、挂载关窗保护与外部链接拦截。
- `menu.ts`：应用菜单；「帮助 → 检查更新…」通过 `menu:check-update` 发给渲染进程。
- `store.ts`：读写 `userData/settings.json`；默认值集中在 `DEFAULTS`，AI 密钥走 `safeStorage`。
- `updater/`：阶段一更新器状态机、平台门控、平台适配器、启动延迟检查；阶段二新增单飞定时器 `scheduler.ts` 与 `ipc/update-settings.ts` 偏好/跳过/取消入口。
- `update-checker.ts`：现有 GitHub Releases API 检查器，返回 `Result<UpdateCheckResult>`。
- `app-version.ts`：打包后读 `app.getVersion()`，开发态回退 `package.json`。
- `ipc/`：按领域注册 IPC；`ipc/guard.ts` 把异常收敛为 `Result`；`ipc/close-guard.ts` 处理未保存关闭确认。
- `ipc/index.ts`：窗口/IOS 基础 IPC 与 `update:check`、`app:get-version` 等注册入口。
- `ai/`：模型提供方、本地/联网检索、会话上下文、个人偏好与 RAG 子进程管理。
- `pending-file.ts`：双击文件/命令行文件参数暂存与解析。

### 渲染进程（`src/renderer/src`）

- `app/dom.ts`：应用骨架 `APP_SHELL_HTML` 与 `el`/`requireRoot` 查询工具。
- `app/menu-wiring.ts`：`MenuChannel` → 应用动作映射。
- `app/tab-manager.ts`：多标签状态、切换快照、脏标签关闭/保存保护 `closeAllForWindow`。
- `app/file-actions.ts`：打开/另存/导出与 `confirmDiscard` 放弃确认。
- `app/auto-save.ts`：停止输入后自动保存。
- `app/app-events.ts`：关窗保存请求、外部改动、二次打开文件与启动恢复。
- `app/status-bar.ts`：`notify` 轻提示、字数统计与文档状态展示。
- `app/test-hooks.ts`：`--enable-test-hooks` 时挂载 `window.__actions` 等 E2E 钩子。
- `editor/`：Crepe/ProseMirror 编辑器、纯文本模式、图片粘贴、表格/格式刷。
- `state/document.ts`、`state/tabs.ts`：文档脏标记基线与标签数据模型。
- `ui/prompt.ts`、`ui/close-tab-dialog.ts`、`ui/update-dialog.ts`：通用输入/三选一/检查更新对话框。
- `ai/`：AI 面板、会话、模型配置、发送流程与面板渲染。

### 共享层（`src/shared`）

- `ipc.ts`：`MenuChannel`、`RendererApi`、文件/阅读进度/AI 类型、`Result<T>`、`TEST_HOOKS_FLAG`。
- `update.ts`：GitHub Releases 常量、语义版本解析/比较、Release 解析与更新判断。
- `update-schedule.ts`：集中定义后台更新检查周期，避免周期常量散落。

## 可复用项

- 通知与状态：`createStatusBar(...).notify`，勿另造 toast。
- 对话框外观与行为：`.prompt-mask` / `.prompt` / `.prompt__title` / `.prompt__actions` / `.prompt__btn(--primary)`；`showPrompt`、`showCloseTabDialog`、`showUpdateDialog`。
- 设置持久化：`src/main/store.ts` 的 `read/write` 与导出 getter/setter；新增偏好追加到 `Settings` 与 `DEFAULTS`。
- 主进程结果封装：`src/main/ipc/guard.ts` 的 `guard()` 与 `Result<T>`。
- 版本处理：`src/shared/update.ts` 的 `parseVersion`、`compareVersions`、`evaluateRelease`。
- 保存保护：`src/main/ipc/close-guard.ts` 与渲染层 `tab-manager.closeAllForWindow`、`file-actions.save`。
- RAG 生命周期：`src/main/ai/rag-process.ts` 的 `stopRagProcess()`；退出安装前必须调用。
- 更新状态机：复用 `updater/controller.ts` 的检查、下载、取消、重试、安装与偏好快照；自动检查固定周期来自 `update-schedule.ts`。
- AI IPC 模式：`src/main/ipc/ai.ts` 的 `event.sender.send` 推送 + `preload.subscribe` 订阅。
- 自动化：`e2e/helpers.ts` 的 `launchApp`/`makeWorkspace`/`delay`，主进程可用 `app.evaluate` 注入桩。

## 设计 Token（`src/renderer/src/styles/base.css`）

- 颜色：`--bg`、`--bg-subtle`、`--bg-hover`、`--fg`、`--fg-muted`、`--border`、`--accent`、`--accent-soft`、`--kind-*`；暗色由 `prefers-color-scheme: dark` 覆盖。
- 字体：`--font-ui`、`--font-mono`；正文默认 14px，浮层/对话框常用 13px，辅助提示 12px/11px。
- 尺寸：`--sidebar-width`、`--status-height`；浮层圆角/阴影/间距沿用 `overlays.css` 现有写法。
- 约定：新增样式优先复用变量与 `.prompt*`/`.update-dialog*` 类，不新增硬编码色值、间距、字号或域名/路径。

## 配置与发布

- `electron-builder.yml`：appId `com.mdedit.app`，Windows NSIS x64、macOS dmg、Linux AppImage + deb，产物目录 `release/`。
- `.github/workflows/ci.yml`：三平台 `typecheck`、`test:unit`、`build:rag` 与 E2E。
- `.github/workflows/release.yml`：`v*` tag/手动触发三平台构建（`--publish never`），上传草稿 Release，人工 Publish。

## 验证命令

- `npm run typecheck`：Node 与 Web 两套 `tsc --noEmit`。
- `npm run test:unit`：Vitest，`src/**/*.test.ts`，默认 jsdom，纯 Node 用例加 `// @vitest-environment node`。
- `npx playwright test`：globalSetup 先 `electron-vite build`，串行启动真实 Electron；E2E 断言不得依赖真实外网。
- `npm run build`：构建 main/preload/renderer 到 `out/`。
- `npm run build:win` / `build:mac` / `build:linux`：先构建并打包 RAG，再调用 electron-builder（本地验证需对应平台工具链）。
- 临时笔记放 `.ai-scratch/`（已 gitignore）；不要新增零散 Markdown，验收后再更新核心文档。
