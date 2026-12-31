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
- `menu.ts`：应用菜单；「帮助 → 检查更新…」通过 `menu:check-update` 发给渲染进程；「编辑 → 表格」子菜单（插入表格…、左对齐、居中对齐、右对齐）通过 `menu:table-*` 发给当前聚焦窗口，并根据渲染层同步的 `setTableMenuState` 置灰 `.txt` / 非表格场景。
- `store.ts`：读写 `userData/settings.json`；默认值集中在 `DEFAULTS`，AI 密钥走 `safeStorage`。
- `updater/`：`controller.ts` 更新状态机（检查/下载/取消/重试/安装、失败退避、离线与恢复、元数据校验回退、安装前停 RAG）；`scheduler.ts` 二十四小时单飞定时器；`platform.ts` 平台门控；`adapter.ts` electron-updater 无头适配；`startup.ts` 启动延迟；`errors.ts` 可读错误与元数据异常识别；`maintenance.ts` 缓存清理与本地更新日志；`ipc/update-settings.ts` 与 `ipc/index.ts` 负责偏好/跳过/取消/重试/安装/网络状态 IPC。
- `update-checker.ts`：现有 GitHub Releases API 检查器，返回 `Result<UpdateCheckResult>`。
- `app-version.ts`：打包后读 `app.getVersion()`，开发态回退 `package.json`。
- `ipc/`：按领域注册 IPC；`ipc/guard.ts` 把异常收敛为 `Result`；`ipc/close-guard.ts` 处理未保存关闭确认。
- `ipc/document-images.ts` 在跨目录另存时仅复制正文引用的本地图片，同名异图中止，失败回退本次新建资源。
- `ipc/file-identity.ts` 核对已打开、在写文件的实际身份。`ipc/document-copy.ts` 同目录暂写再提交副本；冲突草稿只能创建新文件。
- `workspace-search.ts` 与 `ipc/workspace.ts` 负责当前工作区文件名和正文搜索，限制遍历与读取量，支持取消。此路径独立于 AI 与 Python 检索服务。
- `local-history.ts` 用内置 `node:sqlite` 保存草稿与保存前版本，数据库为 `userData/writing-history.sqlite`。`ipc/history.ts` 按渲染会话清理正常关闭的草稿，异常退出留待恢复。恢复副本必须独占创建。
- `document-preview.ts` 依据 `shared/links.ts` 解析相对链接，在读取前校验工作区路径、真实路径、类型和大小。
- `ipc/index.ts`：窗口/IOS 基础 IPC 与 `update:check`、`app:get-version` 等注册入口。
- `ai/`：模型提供方、本地/联网检索、会话上下文、个人偏好与 RAG 子进程管理。
- `ai/rewrite.ts` 通过已保存的模型设置发起独立改写请求，验证目标、隐私设置和段落对应关系。`ipc/ai.ts` 管理问答、连接测试与改写的互斥和取消。
- `pending-file.ts`：双击文件/命令行文件参数暂存与解析。

### 渲染进程（`src/renderer/src`）

- `app/dom.ts`：应用骨架 `APP_SHELL_HTML` 与 `el`/`requireRoot` 查询工具。
- `app/workbench.ts` 管理侧栏、专注模式、最近文件、只读源码预览与窄窗切换。`app/appearance.ts` 将显示偏好存入本机 `localStorage`。
- `links/preview.ts` 管理文档预览栈、编辑稿和回到原文的操作。`links/anchors.ts` 处理标题定位和重名后缀。`ui/markdown.ts` 在只读预览和 AI 回答间共用，只有文档预览允许相对链接。验收见 `e2e/link-preview.spec.ts`。
- `search/workspace-search.ts` 处理搜索模式、键盘选择、请求取消与定位。Markdown 定位复用 `editor/citation.ts`，纯文本定位走 `editor/plain-text-editor.ts`。
- `app/menu-wiring.ts`：`MenuChannel` → 应用动作映射。
- `app/tab-manager.ts`：多标签状态、切换快照、脏标签关闭/保存保护 `closeAllForWindow`。
- `app/save-queue.ts` 按标签排队并预留写入路径，关窗等待保存与导出。`editor/markdown-session.ts` 保留 ProseMirror 状态和原文，`editor/plain-text-history.ts` 保存纯文本编辑记录，切换不产生撤销项。
- `app/file-actions.ts` 处理打开、另存与导出。手动及自动保存按标签串行，通过 `saveSnapshot` 和 `commitSave` 关联内容与写盘回执，同路径写入由主进程检查磁盘原文。
- `app/auto-save.ts` 按标签计时。外部冲突时 `tab-manager.keepLocalCopy` 解除路径关联。`history/drafts.ts` 追踪原路径与本机副本，`history/panel.ts` 提供差异预览、另存和设置，测试见 `e2e/local-history.spec.ts`。
- `app/app-events.ts`：关窗保存请求、外部改动、二次打开文件与启动恢复。
- `app/status-bar.ts`：`notify` 轻提示、字数统计与文档状态展示。
- `app/test-hooks.ts`：`--enable-test-hooks` 时挂载 `window.__actions` 等 E2E 钩子。
- `editor/`：Crepe/ProseMirror 编辑器、纯文本模式、图片粘贴、表格/格式刷。表格相关：`table-commands.ts` 为右键、Crepe 工具栏与原生菜单共用的共享事务层（选区/行列解析、多行/多列删除、表头提升、整表删除、整列对齐、插入表格）；`table-menu.ts` 为单元格右键菜单与 `mousedown` 捕获阶段选区保护；`table-preserve.ts` 保持未修改表格逐字节不变。
- `state/document.ts`、`state/tabs.ts`：文档脏标记基线与标签数据模型。
- `ui/prompt.ts`、`ui/close-tab-dialog.ts`、`ui/dialog-shell.ts`、`ui/update-dialog.ts`：通用输入/三选一/检查更新对话框；`dialog-shell.ts` 支持 `modal: false` 的非模态 `.update-notice` 提示（不创建遮罩、不捕获 Esc、不抢焦点），`update-dialog.ts` 支持展示元数据回退原因 `notice`。`ui/popup.ts` 为通用浮层菜单（支持关闭后回调恢复焦点）；`ui/table-grid-picker.ts` 为插入表格的图形化网格选择器（10×10 hover 网格 + 自定义行列输入与校验）。
- `app/update-flow.ts`：自动更新状态 → 界面映射；首次发现选择、下载进度/完成非模态提示、稍后处理、离线/恢复提示、元数据异常回退手动下载页，并在 `online`/`offline` 事件同步网络状态到主进程。
- `ai/`：AI 面板、会话、模型配置、发送流程与面板渲染。
- `ai/rewrite-panel.ts` 锁定原稿版本与标签。`ai/rewrite-review.ts` 处理逐段决定，`editor/rewrite.ts` 负责提取选中文字并把接受的修改合并为一次可撤销编辑。验收见 `e2e/rewrite.spec.ts`。

### 共享层（`src/shared`）

- `markdown-references.ts` 使用 remark 解析引用定义和实际使用的图片，供保存保真校验与另存资源复制共用。
- `ipc.ts`：`MenuChannel`、`RendererApi`、文件/阅读进度/AI/自动更新类型、`Result<T>`、`TEST_HOOKS_FLAG`；含自动更新检查/选择/安装/取消/跳过/偏好/网络状态与 `UpdaterEvent` 推送契约。
- `update.ts`：GitHub Releases 常量、语义版本解析/比较、Release 解析与更新判断、更新元数据校验（缺字段/版本未递增/当前平台无包/格式异常）及 Release 标签版本一致性检查。
- `update-schedule.ts`：集中定义后台更新检查周期、失败退避序列与上限、更新日志保留条数/字节上限、旧缓存与半成品清理时限、开发态缓存目录名。

## 可复用项

- 通知与状态：`createStatusBar(...).notify`，勿另造 toast。
- 对话框外观与行为：`.prompt-mask` / `.prompt` / `.prompt__title` / `.prompt__actions` / `.prompt__btn(--primary)`；`showPrompt`、`showCloseTabDialog`、`showUpdateDialog`；非模态更新提示复用 `.prompt` 并套 `.update-notice`，稍后按钮为 `.update-dialog__later`。
- 设置持久化：`src/main/store.ts` 的 `read/write` 与导出 getter/setter；新增偏好追加到 `Settings` 与 `DEFAULTS`。
- 主进程结果封装：`src/main/ipc/guard.ts` 的 `guard()` 与 `Result<T>`。
- 版本处理：`src/shared/update.ts` 的 `parseVersion`、`compareVersions`、`evaluateRelease`。
- 保存保护：`src/main/ipc/close-guard.ts` 与渲染层 `tab-manager.closeAllForWindow`、`file-actions.save`。
- RAG 生命周期：`src/main/ai/rag-process.ts` 的 `stopRagProcess()`；退出安装前必须调用。
- 更新状态机：复用 `updater/controller.ts` 的检查、下载、取消、重试、安装与偏好快照；固定周期来自 `update-schedule.ts`；失败退避统一用 `updateRetryDelayMs`，手动检查与主动重试穿透；`getSnapshot()` 暴露 `offline` 与 `paths.cache` / `paths.log`。
- 更新元数据校验与错误识别：`shared/update.ts` 的 `validateUpdateMetadata`、`isReleaseTagNewerThanVersion`；`updater/errors.ts` 的 `metadataFallbackReason` 与 `readableUpdaterError`。
- 缓存清理与日志：`updater/maintenance.ts` 的 `resolveUpdaterCacheDir`、`cleanupIncomplete`、`cleanupExpiredCache`、`readUpdateLog`；日志只记录更新事件/错误/清理/时间，不接收文档内容。
- AI IPC 模式：`src/main/ipc/ai.ts` 的 `event.sender.send` 推送 + `preload.subscribe` 订阅。
- 自动化：`e2e/helpers.ts` 的 `launchApp`/`makeWorkspace`/`delay`，主进程可用 `app.evaluate` 注入桩。

## 设计 Token（`src/renderer/src/styles/base.css`）

- [纸墨设计说明](docs/writing-workspace.md)记录布局与操作原则。品牌图直接引用 `build/icon.png`，操作图标集中在 `ui/icons.ts`。
- 颜色由 `color-scheme` 与 `light-dark()` 控制，默认跟随系统。复用 `--bg`、`--bg-subtle`、`--fg`、`--fg-muted`、`--border`、`--accent`、`--accent-soft`、`--kind-*`。
- `--font-ui` 用于界面，`--font-prose` 用于正文，`--font-mono` 用于代码。界面默认 14px，正文默认 16px。
- 布局使用 `--measure`、`--sidebar-width`、`--bar-height`、`--status-height`，浮层复用 `--radius` 和 `--shadow`。
- 约定：新增样式优先复用变量与 `.prompt*`/`.update-dialog*` 类，不新增硬编码色值、间距、字号或域名/路径。

## 配置与发布

- `electron-builder.yml`：appId `com.mdedit.app`，Windows NSIS x64、macOS dmg、Linux AppImage + deb，产物目录 `release/`；GitHub publish 配置生成 `resources/app-update.yml`（`updaterCacheDirName: mdedit-updater`），`release/latest*.yml` 与 `*.blockmap` 为更新元数据。
- `.github/workflows/ci.yml`：三平台 `typecheck`、`test:unit`、`build:rag` 与 E2E。
- `.github/workflows/release.yml`：`v*` tag/手动触发三平台构建（`--publish never`），上传草稿 Release，人工 Publish。

## 验证命令

- `npm run typecheck`：Node 与 Web 两套 `tsc --noEmit`。
- `npm run test:unit`：Vitest，`src/**/*.test.ts`，默认 jsdom，纯 Node 用例加 `// @vitest-environment node`。
- `npx playwright test` 先构建，再通过 `e2e/helpers.ts` 串行启动独立的 Electron 测试实例。`--enable-test-hooks` 和 `--background-test` 同时生效时窗口保持隐藏且不能获取系统焦点。测试需要模拟原生对话框响应，不依赖真实外网。
- `.github/workflows/ci.yml` 在 PR 和主分支推送时验证三个桌面平台。同一 PR 的新提交替换旧运行。端到端测试失败时，Actions 的 `e2e-failures-<平台>-<尝试次数>` 附件保留 7 天，可查看 `error-context.md` 和窗口尚可用时截取的 `failure.png`。
- `e2e/workbench.spec.ts` 覆盖布局、外观、键盘导航与首图。`e2e/workspace-search.spec.ts` 覆盖搜索与定位。`e2e/draft-guard.spec.ts` 覆盖后台草稿和关窗保护。
- `npm run build`：构建 main/preload/renderer 到 `out/`。
- `npm run build:win` / `build:mac` / `build:linux`：先构建并打包 RAG，再调用 electron-builder（本地验证需对应平台工具链）。
- 临时笔记放 `.ai-scratch/`（已 gitignore）；不要新增零散 Markdown，验收后再更新核心文档。
