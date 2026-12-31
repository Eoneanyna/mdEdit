import type { AutoUpdateSnapshot, UpdateCheckResult, UpdaterChoice, UpdaterEvent } from './update'
import type { UpdaterPreferencesSnapshot } from './update'
import type { HistoryApi, HistoryScope } from './history'
import type { DocumentPreview } from './links'

export type {
  AutoUpdateSnapshot,
  UpdateCheckResult,
  UpdaterChoice,
  UpdaterEvent,
  UpdaterPreferencesSnapshot
}

/**
 * 主进程与渲染进程共享的 IPC 契约。
 * 两端都从这里取类型,避免通道名各写一份导致漂移。
 * 注意:本文件会被渲染进程加载,不得依赖 Node 类型。
 */

/** 写入前发现原文件已变化或不在原处，保留本地草稿交给用户处理。 */
export const FILE_CONFLICT = 'FILE_CONFLICT'

export type ImageOrigins = Array<[url: string, source: string]>
export type CloseSaveMode = 'check' | 'save'
export type FileWriteContext = HistoryScope | {
  kind: 'copy'
  imageSource?: string
  pendingImages?: ImageOrigins
  exclusive?: boolean
  scope?: HistoryScope
}

/** 主进程菜单向渲染进程派发的动作。每一项都必须在渲染层有对应实现 */
export type MenuChannel =
  | 'menu:file-new'
  | 'menu:file-open'
  | 'menu:folder-open'
  | 'menu:file-save'
  | 'menu:file-save-as'
  | 'menu:history'
  | 'menu:preview-link'
  | 'menu:export-text'
  | 'menu:export-markdown'
  | 'menu:file-new-text'
  | 'menu:find'
  | 'menu:toggle-outline'
  | 'menu:toggle-sidebar'
  | 'menu:toggle-focus'
  | 'menu:quick-open'
  | 'menu:workspace-search'
  | 'menu:ai-toggle'
  | 'menu:ai-rewrite'
  | 'menu:check-update'
  | 'menu:update-auto-check'
  | 'menu:update-auto-download'
  | 'menu:update-install-on-quit'
  | 'menu:update-skip-version'
  | 'menu:table-insert'
  | 'menu:table-align-left'
  | 'menu:table-align-center'
  | 'menu:table-align-right'

/** 表格菜单项的可用状态：由渲染层同步给主进程，用于置灰原生菜单项 */
export interface TableMenuState {
  /** 当前激活文档是否可编辑 Markdown（.txt 纯文本 / 无文档时为 false） */
  markdown: boolean
  /** 当前选区/光标是否位于表格内（对齐项可用） */
  inTable: boolean
}

/** 目标平台,仅覆盖本项目支持的三个系统 */
export type Platform = 'win32' | 'darwin' | 'linux'

/** 运行环境信息,用于界面展示与平台差异判断 */
export interface RuntimeVersions {
  electron: string
  chrome: string
  node: string
}

/**
 * 侧边栏关心的文件类别:
 * - markdown / text 在应用内编辑
 * - word / excel 只能交给外部程序打开
 */
export type FileKind = 'markdown' | 'text' | 'word' | 'excel'

/** 扩展到类别的映射,两端共用以保证判定一致 */
export const KIND_BY_EXT: Readonly<Record<string, FileKind>> = {
  '.md': 'markdown',
  '.markdown': 'markdown',
  '.mdown': 'markdown',
  '.mkd': 'markdown',
  '.txt': 'text',
  '.doc': 'word',
  '.docx': 'word',
  '.xls': 'excel',
  '.xlsx': 'excel',
  '.csv': 'excel'
}

/** 类别的中文名,用于筛选菜单等界面展示 */
export const KIND_LABEL: Readonly<Record<FileKind, string>> = {
  markdown: 'Markdown',
  text: '文本',
  word: 'Word',
  excel: 'Excel'
}

/** 类别的短标签,用于空间紧张的按钮上 */
export const KIND_SHORT: Readonly<Record<FileKind, string>> = {
  markdown: 'MD',
  text: 'TXT',
  word: 'DOC',
  excel: 'XLS'
}

/** 全部类别,顺序即筛选菜单中的展示顺序 */
export const ALL_KINDS: readonly FileKind[] = ['markdown', 'text', 'word', 'excel']

/** 能在应用内编辑的类别 */
export const EDITABLE_KINDS: readonly FileKind[] = ['markdown', 'text']

export function isEditableKind(kind: FileKind | null): boolean {
  return kind !== null && EDITABLE_KINDS.includes(kind)
}

/** 取文件类别,不支持的扩展名返回 null */
export function kindOf(fileName: string): FileKind | null {
  const dot = fileName.lastIndexOf('.')
  if (dot < 0) return null
  return KIND_BY_EXT[fileName.slice(dot).toLowerCase()] ?? null
}

/** 文件树中的一个条目。目录不预载子项,展开时再调用 readDir */
export interface FileEntry {
  name: string
  path: string
  isDirectory: boolean
  /** 目录恒为 null;文件为其类别 */
  kind: FileKind | null
}

/** 根目录由主进程根据当前工作区决定，检索词只按字面匹配。 */
export interface WorkspaceSearchRequest {
  mode: 'files' | 'content'
  query: string
}

export interface WorkspaceSearchHit {
  /** 磁盘文件行号，从 1 开始。同一行仅列出一次。 */
  line: number
  snippet: string
  /** 第一个命中在片段中的位置 */
  offset: number
}

export interface WorkspaceSearchFile {
  path: string
  relativePath: string
  hits: WorkspaceSearchHit[]
}

export interface WorkspaceSearchResult {
  files: WorkspaceSearchFile[]
  /** 搜索有截断或跳过的文件时，说明未覆盖的范围。 */
  notices: string[]
}

/** 读入的文档内容 */
export interface OpenedDocument {
  path: string
  name: string
  content: string
  kind: FileKind
}

/** 记住的外部应用 */
export interface ExternalApp {
  name: string
  path: string
}

/**
 * 单个文件的阅读进度。以文件绝对路径为键持久化,
 * ratio 用比例而非像素,这样窗口大小或字体变化后仍能回到大致相同的位置。
 */
export interface ReadingProgress {
  /** 0~1 的滚动比例 */
  ratio: number
  /** 光标在编辑器文档中的偏移;null 表示不恢复光标 */
  cursor: number | null
  /** 更新时间戳,用于淘汰长期未打开的记录 */
  updatedAt: number
}

/** 统一的操作结果,避免渲染进程直接吃到主进程异常栈 */
export type Result<T> = { ok: true; value: T } | { ok: false; error: string }

/** preload 通过 contextBridge 暴露给渲染进程的能力集合 */
/** 启用自动化测试钩子的命令行开关 */
export const TEST_HOOKS_FLAG = '--enable-test-hooks'

export interface RendererApi {
  history: HistoryApi
  platform: Platform
  versions: RuntimeVersions

  /**
   * 是否启用测试钩子。仅当进程带 --enable-test-hooks 启动时为 true,
   * 正常使用不会向 window 挂载任何内部对象。
   */
  testHooks: boolean

  /** 订阅菜单动作,返回取消订阅的函数 */
  onMenu: (channel: MenuChannel, handler: () => void) => () => void

  /** 弹出文件夹选择框,返回选中的目录 */
  chooseFolder: () => Promise<string | null>
  /** 读取某个目录下的直接子项(已过滤为受支持的类型与目录) */
  readDir: (dirPath: string) => Promise<Result<FileEntry[]>>
  searchWorkspace: (request: WorkspaceSearchRequest) => Promise<Result<WorkspaceSearchResult>>
  cancelWorkspaceSearch: () => void
  previewLink: (source: string, href: string) => Promise<Result<DocumentPreview>>

  /** 弹出文件选择框 */
  chooseFile: () => Promise<string | null>
  /** 弹出保存位置选择框 */
  chooseSavePath: (defaultName: string) => Promise<string | null>
  /** 读取可编辑文件的文本内容 */
  readFile: (filePath: string) => Promise<Result<OpenedDocument>>
  /**
   * 把剪贴板或拖入的图片写入文档同目录的 assets/。
   * documentPath 必须是已保存的文档路径,返回可直接写进 Markdown 的相对路径。
   */
  saveImage: (documentPath: string, data: Uint8Array, mime: string, stamp?: number) => Promise<Result<SavedImage>>
  /** 解析文档内相对图片路径,返回本地可加载的地址 */
  resolveImageUrl: (documentPath: string, relativePath: string) => Promise<Result<string>>
  /** 用系统默认程序打开文档内的图片 */
  openImage: (documentPath: string, relativePath: string) => Promise<Result<null>>
  /** 写入文本内容 */
  writeFile: (filePath: string, content: string, expectedContent?: string, context?: FileWriteContext) => Promise<Result<null>>

  /** 在目录下新建文件,返回新文件路径 */
  createFile: (dirPath: string, name: string) => Promise<Result<string>>
  /** 在目录下新建子目录,返回新目录路径 */
  createFolder: (dirPath: string, name: string) => Promise<Result<string>>
  /** 同目录内改名,返回新路径 */
  renameEntry: (oldPath: string, newName: string) => Promise<Result<string>>
  /** 移入系统回收站 */
  trashEntry: (target: string) => Promise<Result<null>>
  /** 在系统文件管理器中定位 */
  showInFolder: (target: string) => Promise<Result<null>>

  /** 用系统默认程序打开 */
  openWithDefault: (filePath: string) => Promise<Result<null>>
  /** 用指定应用打开,并记住该应用 */
  openWithApp: (filePath: string, appPath: string) => Promise<Result<null>>
  /** 弹出选择器让用户挑一个可执行程序 */
  chooseApp: () => Promise<ExternalApp | null>
  /** 取该类别下记住过的外部应用 */
  getRememberedApps: (kind: FileKind) => Promise<ExternalApp[]>

  /**
   * 取走冷启动时待打开的文件(双击文件启动的场景)。
   * 只应在渲染层初始化时调用一次,取过即清空。
   */
  takePendingFile: () => Promise<string | null>
  /** 应用已在运行时,用户又双击了文件 */
  onOpenFile: (handler: (filePath: string, source?: AiSource) => void) => () => void

  /** 自动保存开关。仅对已有路径的文档生效 */
  getAutoSave: () => Promise<boolean>
  /** 开关被菜单切换时的通知 */
  onAutoSaveChanged: (handler: (enabled: boolean) => void) => () => void

  /** 文件树的类型筛选。null 表示不过滤 */
  getFileFilter: () => Promise<FileKind[] | null>
  setFileFilter: (kinds: FileKind[] | null) => Promise<void>

  /** 上次打开的工作区,用于启动时恢复 */
  getLastWorkspace: () => Promise<string | null>
  /** 记录当前工作区 */
  setLastWorkspace: (dirPath: string) => Promise<void>

  /** 读取某个文件上次保存的阅读进度 */
  getReadingProgress: (filePath: string) => Promise<ReadingProgress | null>
  /** 记录某个文件当前的阅读进度 */
  setReadingProgress: (filePath: string, progress: ReadingProgress) => Promise<void>

  /** 同步窗口标题上的文件名与未保存标记 */
  setDocumentState: (fileName: string | null, dirty: boolean, unsavedNames?: string[]) => void
  /** 同步「编辑 → 表格」子菜单的可用状态（.txt 纯文本与不在表格内时置灰） */
  setTableMenuState: (state: TableMenuState) => void

  /** 最近打开过的文件,最新的在前 */
  getRecentFiles: () => Promise<string[]>
  /** 菜单「最近打开」被点击 */
  onOpenRecent: (handler: (filePath: string) => void) => () => void

  /**
   * 关闭窗口前主进程请求保存。处理完毕后必须调用 replySaveResult,
   * 否则主进程会在超时后按「保存失败」处理。
   */
  onSaveRequest: (handler: (requestId: number, mode: CloseSaveMode) => void) => () => void
  onCloseCancelled: (handler: () => void) => () => void
  replySaveResult: (saved: boolean, requestId: number) => void

  /** 监听指定文件的外部改动;传 null 停止监听 */
  watchFiles: (filePaths: string[]) => void
  /** 当前文件被其他程序改动 */
  onExternalChange: (handler: (filePath: string) => void) => () => void

  /** AI 助手:读取持久化的模型配置 */
  getAiConfig: () => Promise<AiConfig>
  /** AI 助手:保存模型配置 */
  setAiConfig: (config: AiConfig) => Promise<void>
  testAiConnection: (config: AiConfig) => Promise<Result<{ model: string; latencyMs: number }>>
  /** AI 助手:发起一次检索增强问答 */
  aiQuery: (req: AiQueryRequest) => Promise<Result<AiQueryResponse>>
  rewriteSelection: (request: import('./rewrite').RewriteRequest) => Promise<Result<string[]>>
  cancelRewrite: () => Promise<void>
  cancelAiQuery: () => Promise<void>
  onAiEvent: (handler: (event: AiQueryEvent) => void) => () => void
  getRagStatus: () => Promise<RagStatus>
  restartRag: () => Promise<Result<null>>
  getAiProfile: () => Promise<AiProfile>
  setAiPrivacy: (settings: AiPrivacySettings) => Promise<void>
  saveAiPreferences: (markdown: string, revision: string) => Promise<AiProfile>
  clearAiPreferences: () => Promise<AiProfile>
  undoAiPreferences: () => Promise<AiProfile>
  /** 当前工作区路径,供 AI 面板展示 */
  getWorkspacePath: () => Promise<string | null>
  /** 点击来源时打开本地文件 */
  openLocalFile: (filePath: string, source?: AiSource) => Promise<Result<null>>
  /** 点击来源时在浏览器打开网页 */
  openExternal: (url: string) => Promise<Result<null>>

  /** 检查更新:查询 GitHub Releases 最新正式版本 */
  checkUpdate: () => Promise<Result<UpdateCheckResult>>
  /** 当前安装形态是否启用应用内自动更新 */
  isAutoUpdateSupported: () => Promise<boolean>
  /** 手动触发自动更新检查(与启动延迟检查共用链路) */
  checkAutoUpdate: (manual: boolean) => Promise<Result<null>>
  /** 首次发现新版本时的选择 */
  chooseAutoUpdate: (choice: UpdaterChoice) => Promise<Result<null>>
  /** 下载失败后重试 */
  retryUpdateDownload: () => Promise<Result<null>>
  /** 立即重启并安装已下载的更新 */
  installUpdateNow: () => Promise<Result<'installing' | 'canceled'>>
  /** 安排在退出应用时安装已下载的更新 */
  installUpdateOnQuit: () => Promise<Result<null>>
  cancelUpdateDownload: () => Promise<Result<null>>
  skipUpdateVersion: () => Promise<Result<null>>
  setAutoCheckUpdate: (enabled: boolean) => Promise<Result<null>>
  setAutoInstallOnQuit: (enabled: boolean) => Promise<Result<null>>
  /** 渲染层网络离线/恢复事件同步到主进程 */
  setUpdateNetworkOnline: (online: boolean) => Promise<Result<null>>
  /** 读取主进程当前自动更新状态 */
  getAutoUpdateState: () => Promise<AutoUpdateSnapshot>
  /** 订阅主进程推送的自动更新事件 */
  onAutoUpdateEvent: (handler: (event: UpdaterEvent) => void) => () => void
  /** 应用版本号,由主进程 app.getVersion() 提供 */
  getAppVersion: () => Promise<string>
}

/** AI 助手:一条检索到的资料 */
export interface AiSource {
  id: number
  type: 'local' | 'web' | 'context'
  title: string
  path?: string
  url?: string
  snippet: string
  heading?: string
  startLine?: number
  endLine?: number
  contextKind?: 'document' | 'selection'
  documentHash?: string
  dirty?: boolean
  selectionFrom?: number
  selectionTo?: number
  webKind?: 'page' | 'search-summary'
  retrievedAt?: string
}

/** 粘贴或拖入图片后的落盘结果 */
export interface SavedImage {
  /** 相对文档所在目录的 POSIX 路径,空格与中文等已做 URL 编码 */
  relativePath: string
  /** 绝对路径,供打开原图或排查问题 */
  absolutePath: string
  /** 写入字节数 */
  size: number
}

export interface AiDocumentContext {
  kind: 'document' | 'selection'
  name: string
  path: string | null
  content: string
  documentHash: string
  dirty: boolean
  allowUnsaved: boolean
  selectionFrom?: number
  selectionTo?: number
}

export interface AiQueryRequest {
  requestId?: string
  question: string
  provider: 'openrouter' | 'siliconcloud' | 'ollama' | 'custom'
  model: string
  apiKey?: string
  baseUrl?: string
  useLocal: boolean
  useWeb: boolean
  history?: AiTurn[]
  context?: AiDocumentContext
  mode?: 'auto' | 'notes' | 'notes-web' | 'general'
}

export interface AiPrivacySettings {
  persistHistory: boolean
  personalize: boolean
  autoLearn: boolean
  localOnly: boolean
}

export interface AiProfile {
  markdown: string
  path: string
  revision: string
  privacy: AiPrivacySettings
  canUndo: boolean
}

export type AiEventPayload =
  | { type: 'tool'; name: string; state: 'running' | 'done' | 'error' }
  | { type: 'web-status'; status: AiWebSearchStatus }
  | { type: 'stage'; stage: 'rewriting' | 'local' | 'web' | 'answering' }
  | { type: 'delta'; text: string }
  | { type: 'sources'; sources: AiSource[] }

export type AiQueryEvent = { requestId: string } & AiEventPayload

export interface RagStatus {
  available: boolean
  compatible: boolean
  indexed: boolean
  chunks: number
  embedder: string | null
  workspace: string | null
  building: boolean
  phase: string
  completed: number
  total: number
  error: string | null
  managed?: boolean
  serviceState?: 'starting' | 'running' | 'stopped' | 'unavailable' | 'external'
}

/** 只有成功完成的轮次进入后续上下文。 */
export interface AiTurn {
  question: string
  answer: string
  sources: AiSource[]
  webSearch?: AiWebSearchStatus
}

export interface AiWebSearchStatus {
  state: 'disabled' | 'success' | 'empty' | 'unavailable'
  query: string
  searchedAt?: string
  candidates: number
  selected: number
  pages: number
  summaries: number
  attempts: Array<{ engine: 'DuckDuckGo' | 'Bing'; outcome: 'ok' | 'empty' | 'filtered' | 'error' }>
}

export interface AiQueryResponse {
  answer: string
  sources: AiSource[]
  retrievalQuery: string
  retrievalMode: 'rag' | 'keyword' | 'none'
  notices: string[]
  webSearch?: AiWebSearchStatus
  learnedPreferences?: string[]
}

export interface AiConfig {
  provider: 'openrouter' | 'siliconcloud' | 'ollama' | 'custom'
  model: string
  apiKey: string
  baseUrl: string
  useLocal: boolean
  useWeb: boolean
}
