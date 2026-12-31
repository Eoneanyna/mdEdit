import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import {
  type AiConfig,
  type AiQueryRequest,
  type AiQueryResponse,
  type AiQueryEvent,
  type AiSource,
  type AiProfile,
  type AiPrivacySettings,
  type RagStatus,
  type ReadingProgress,
  type ExternalApp,
  type FileEntry,
  type FileKind,
  type MenuChannel,
  type OpenedDocument,
  type Platform,
  type RendererApi,
  type Result,
  type UpdateCheckResult,
  type AutoUpdateSnapshot,
  type UpdaterChoice,
  type UpdaterEvent,
  TEST_HOOKS_FLAG
} from '@shared/ipc'

/**
 * 订阅主进程的推?返回取消订阅的函数?
 * 各订阅接口的差异只在通道名与载荷类型,故统一由此生成,
 * 新增一路推送只需加一?不必再抄一?on/off 的样板?
 */
function subscribe<A extends unknown[]>(
  channel: string,
  handler: (...args: A) => void
): () => void {
  const listener = (_event: IpcRendererEvent, ...args: A): void => handler(...args)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.off(channel, listener)
}

const api: RendererApi = {
  history: {
    overview: () => ipcRenderer.invoke('history:overview'),
    list: scope => ipcRenderer.invoke('history:list', scope),
    preview: id => ipcRenderer.invoke('history:preview', id),
    restore: id => ipcRenderer.invoke('history:restore', id),
    checkpoint: (tab, draft) => ipcRenderer.invoke('history:checkpoint', tab, draft),
    configure: (scope, policy) => ipcRenderer.invoke('history:configure', scope, policy),
    clear: scope => ipcRenderer.invoke('history:clear', scope),
    remove: id => ipcRenderer.invoke('history:remove', id),
    onWarning: handler => subscribe('history:warning', handler)
  },
  platform: process.platform as Platform,

  // 主进程通过 additionalArguments 透传,未开启时渲染层不会挂载任何内部对?
  testHooks: process.argv.includes(TEST_HOOKS_FLAG),

  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node
  },

  onMenu: (channel: MenuChannel, handler: () => void): (() => void) =>
    subscribe(channel, handler),

  chooseFolder: (): Promise<string | null> => ipcRenderer.invoke('workspace:choose-folder'),

  readDir: (dirPath: string): Promise<Result<FileEntry[]>> =>
    ipcRenderer.invoke('workspace:read-dir', dirPath),

  searchWorkspace: (request) => ipcRenderer.invoke('workspace:search', request),
  cancelWorkspaceSearch: () => ipcRenderer.send('workspace:cancel-search'),
  previewLink: (source, href) => ipcRenderer.invoke('workspace:preview-link', source, href),

  chooseFile: (): Promise<string | null> => ipcRenderer.invoke('file:choose'),

  chooseSavePath: (defaultName: string): Promise<string | null> =>
    ipcRenderer.invoke('file:choose-save-path', defaultName),

  readFile: (filePath: string): Promise<Result<OpenedDocument>> =>
    ipcRenderer.invoke('file:read', filePath),

  writeFile: (filePath, content, expectedContent, context) =>
    ipcRenderer.invoke('file:write', filePath, content, expectedContent, context),

  saveImage: (documentPath: string, data: Uint8Array, mime: string, stamp?: number) =>
    ipcRenderer.invoke('image:save', documentPath, data, mime, stamp),

  resolveImageUrl: (documentPath: string, relativePath: string) =>
    ipcRenderer.invoke('image:resolve-url', documentPath, relativePath),

  openImage: (documentPath: string, relativePath: string): Promise<Result<null>> =>
    ipcRenderer.invoke('image:open', documentPath, relativePath),

  createFile: (dirPath: string, name: string): Promise<Result<string>> =>
    ipcRenderer.invoke('fs:create-file', dirPath, name),

  createFolder: (dirPath: string, name: string): Promise<Result<string>> =>
    ipcRenderer.invoke('fs:create-folder', dirPath, name),

  renameEntry: (oldPath: string, newName: string): Promise<Result<string>> =>
    ipcRenderer.invoke('fs:rename', oldPath, newName),

  trashEntry: (target: string): Promise<Result<null>> => ipcRenderer.invoke('fs:trash', target),

  showInFolder: (target: string): Promise<Result<null>> =>
    ipcRenderer.invoke('fs:show-in-folder', target),

  openWithDefault: (filePath: string): Promise<Result<null>> =>
    ipcRenderer.invoke('external:open-default', filePath),

  openWithApp: (filePath: string, appPath: string): Promise<Result<null>> =>
    ipcRenderer.invoke('external:open-with', filePath, appPath),

  chooseApp: (): Promise<ExternalApp | null> => ipcRenderer.invoke('external:choose-app'),

  getRememberedApps: (kind: FileKind): Promise<ExternalApp[]> =>
    ipcRenderer.invoke('external:remembered-apps', kind),

  takePendingFile: (): Promise<string | null> => ipcRenderer.invoke('app:take-pending-file'),

  onOpenFile: (handler: (filePath: string, source?: AiSource) => void): (() => void) =>
    subscribe('app:open-file', handler),

  getAutoSave: (): Promise<boolean> => ipcRenderer.invoke('app:get-autosave'),

  onAutoSaveChanged: (handler: (enabled: boolean) => void): (() => void) =>
    subscribe('app:autosave-changed', handler),

  getFileFilter: (): Promise<FileKind[] | null> => ipcRenderer.invoke('workspace:get-filter'),

  setFileFilter: (kinds: FileKind[] | null): Promise<void> =>
    ipcRenderer.invoke('workspace:set-filter', kinds),

  getLastWorkspace: (): Promise<string | null> => ipcRenderer.invoke('workspace:get-last'),

  setLastWorkspace: (dirPath: string): Promise<void> =>
    ipcRenderer.invoke('workspace:set-last', dirPath),

  getReadingProgress: (filePath: string): Promise<ReadingProgress | null> =>
    ipcRenderer.invoke('app:get-reading-progress', filePath),

  setReadingProgress: (filePath: string, progress: ReadingProgress): Promise<void> =>
    ipcRenderer.invoke('app:set-reading-progress', filePath, progress),

  setDocumentState: (fileName: string | null, dirty: boolean, unsavedNames?: string[]): void => {
    ipcRenderer.send('window:document-state', fileName, dirty, unsavedNames)
  },

  setTableMenuState: (state) => {
    ipcRenderer.send('window:table-menu-state', state)
  },

  getRecentFiles: (): Promise<string[]> => ipcRenderer.invoke('file:recent'),

  onOpenRecent: (handler: (filePath: string) => void): (() => void) =>
    subscribe('menu:open-recent', handler),

  onSaveRequest: handler => subscribe('app:save-request', handler),
  onCloseCancelled: handler => subscribe('app:close-cancelled', handler),

  replySaveResult: (saved, requestId) => {
    ipcRenderer.send('app:save-result', saved, requestId)
  },

  watchFiles: (filePaths: string[]): void => {
    ipcRenderer.send('file:watch', filePaths)
  },

  onExternalChange: (handler: (filePath: string) => void): (() => void) =>
    subscribe('file:external-change', handler),

  getAiConfig: (): Promise<AiConfig> => ipcRenderer.invoke('ai:get-config'),
  setAiConfig: (config: AiConfig): Promise<void> => ipcRenderer.invoke('ai:set-config', config),
  testAiConnection: (config: AiConfig) => ipcRenderer.invoke('ai:test-connection', config),
  aiQuery: (req: AiQueryRequest): Promise<Result<AiQueryResponse>> => ipcRenderer.invoke('ai:query', req),
  rewriteSelection: (request) => ipcRenderer.invoke('ai:rewrite', request),
  cancelRewrite: () => ipcRenderer.invoke('ai:rewrite-cancel'),
  cancelAiQuery: (): Promise<void> => ipcRenderer.invoke('ai:cancel'),
  onAiEvent: (handler: (event: AiQueryEvent) => void): (() => void) => subscribe('ai:event', handler),
  getRagStatus: (): Promise<RagStatus> => ipcRenderer.invoke('ai:rag-status'),
  restartRag: (): Promise<Result<null>> => ipcRenderer.invoke('ai:rag-restart'),
  getAiProfile: (): Promise<AiProfile> => ipcRenderer.invoke('ai:profile-get'),
  setAiPrivacy: (settings: AiPrivacySettings): Promise<void> => ipcRenderer.invoke('ai:privacy-set', settings),
  saveAiPreferences: (markdown: string, revision: string): Promise<AiProfile> => ipcRenderer.invoke('ai:preferences-save', markdown, revision),
  clearAiPreferences: (): Promise<AiProfile> => ipcRenderer.invoke('ai:preferences-clear'),
  undoAiPreferences: (): Promise<AiProfile> => ipcRenderer.invoke('ai:preferences-undo'),
  getWorkspacePath: (): Promise<string | null> => ipcRenderer.invoke('workspace:get-last'),
  openLocalFile: (filePath: string, source?: AiSource): Promise<Result<null>> => ipcRenderer.invoke('ai:open-local', filePath, source),
  openExternal: (url: string): Promise<Result<null>> => ipcRenderer.invoke('external:open-url', url),

  checkUpdate: (): Promise<Result<UpdateCheckResult>> => ipcRenderer.invoke('update:check'),

  isAutoUpdateSupported: (): Promise<boolean> => ipcRenderer.invoke('update:auto-supported'),

  checkAutoUpdate: (manual: boolean): Promise<Result<null>> =>
    ipcRenderer.invoke('update:auto-check', manual),

  chooseAutoUpdate: (choice: UpdaterChoice): Promise<Result<null>> =>
    ipcRenderer.invoke('update:auto-choose', choice),

  retryUpdateDownload: (): Promise<Result<null>> =>
    ipcRenderer.invoke('update:auto-retry-download'),

  installUpdateNow: (): Promise<Result<'installing' | 'canceled'>> =>
    ipcRenderer.invoke('update:auto-install-now'),

  installUpdateOnQuit: (): Promise<Result<null>> =>
    ipcRenderer.invoke('update:auto-install-on-quit'),

  cancelUpdateDownload: (): Promise<Result<null>> =>
    ipcRenderer.invoke('update:auto-cancel-download'),

  skipUpdateVersion: (): Promise<Result<null>> =>
    ipcRenderer.invoke('update:auto-skip-version'),

  setAutoCheckUpdate: (enabled: boolean): Promise<Result<null>> =>
    ipcRenderer.invoke('update:auto-set-check', enabled),

  setAutoInstallOnQuit: (enabled: boolean): Promise<Result<null>> =>
    ipcRenderer.invoke('update:auto-set-install-quit', enabled),

  setUpdateNetworkOnline: (online: boolean): Promise<Result<null>> =>
    ipcRenderer.invoke('update:auto-network', online),

  getAutoUpdateState: (): Promise<AutoUpdateSnapshot> =>
    ipcRenderer.invoke('update:auto-state'),

  onAutoUpdateEvent: (handler: (event: UpdaterEvent) => void): (() => void) =>
    subscribe('update:auto-event', handler),

  getAppVersion: (): Promise<string> => ipcRenderer.invoke('app:get-version')
}

contextBridge.exposeInMainWorld('api', api)

