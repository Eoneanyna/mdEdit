/**
 * 渲染进程入口:只做 DOM 骨架与依赖装配,具体行为在 app/ 下的模块里。
 */

import { createEditor } from './editor/editor'
import { SAMPLE_DOC, SAMPLE_DOC_NAME } from './editor/sample'
import { Outline } from './outline/outline'
import { createSearchBar } from './search/search-bar'
import { showOpenWithMenu } from './sidebar/open-with'
import { FileTree } from './sidebar/tree'
import { DocumentState } from './state/document'
import { dirName } from './utils/path'
import { createAiPanelWiring } from './app/ai-panel-wiring'
import { createAutoSave } from './app/auto-save'
import { APP_SHELL_HTML, el, requireRoot } from './app/dom'
import { initAppearance } from './app/appearance'
import { createWorkbench } from './app/workbench'
import { createDraftTracker } from './history/drafts'
import { createHistoryPanel } from './history/panel'
import { createFileActions } from './app/file-actions'
import { createFileTreeActions } from './app/file-tree-actions'
import { bindImagePaste } from './app/image-drop'
import { wireMenu } from './app/menu-wiring'
import { createReadingProgress } from './app/reading-progress'
import { createStatusBar } from './app/status-bar'
import { createTabManager } from './app/tab-manager'
import { createUpdateFlow } from './app/update-flow'
import { isInTable } from '@milkdown/kit/prose/tables'
import { isTableGridPickerOpen, openTableGridPicker } from './ui/table-grid-picker'
import { restoreStartup, wireAppEvents } from './app/app-events'
import { mountTestHooks } from './app/test-hooks'
import './styles/main.css'

/** 停止输入多久后触发自动保存 */
const AUTO_SAVE_DELAY = 2000

requireRoot().innerHTML = APP_SHELL_HTML
initAppearance()

async function bootstrap(): Promise<void> {
  let activeDocument: DocumentState | null = null
  const editor = await createEditor(el('#editor-host'), SAMPLE_DOC, {
    uploadImage: file => uploadImage(file),
    resolveImageUrl: async (src) => {
      const documentPath = activeDocument?.imagePath(src)
      if (!documentPath) return src
      const result = await window.api.resolveImageUrl(documentPath, src)
      return result.ok ? result.value : src
    },
    openImage: async (src) => {
      const documentPath = activeDocument?.imagePath(src)
      if (!documentPath) return
      const result = await window.api.openImage(documentPath, src)
      if (!result.ok) notify(`打开图片失败:${result.error}`)
    }
  })
  const doc = new DocumentState(editor, SAMPLE_DOC_NAME)
  activeDocument = doc
  const status = createStatusBar(editor)
  const { notify, renderCount } = status
  const editorPane = el('.editor-pane')

  // 这些服务互相引用(打开文件要刷新树、切工作区要通知 AI、输入要排自动保存),
  // 用 holder 晚绑定,避免声明顺序造成循环依赖。
  const bind = {} as {
    files: import('./app/file-actions').FileActions
    treeActions: import('./app/file-tree-actions').FileTreeActions
    autoSave: import('./app/auto-save').AutoSave
    ai: import('./app/ai-panel-wiring').AiPanelWiring
  }

  // 输入过程中不必每次按键都重扫标题
  let outlineTimer: number | undefined
  const scheduleOutlineRefresh = (): void => {
    window.clearTimeout(outlineTimer)
    outlineTimer = window.setTimeout(() => outline.refresh(), 300)
  }

  // 大纲:滚动高亮与整节拖动都以编辑区为滚动容器
  const outline = new Outline(el('#outline'), editorPane, {
    getMarkdown: () => doc.currentContent,
    applyMarkdown: (markdown) => {
      editor.setMarkdown(markdown)
      renderCount()
      scheduleOutlineRefresh()
      bind.autoSave.schedule()
    },
    isPlainText: () => doc.kind === 'text',
    notify
  })
  const outlineDocEl = el('#outline-doc')

  const progress = createReadingProgress(editor, doc, editorPane)

  const tree = new FileTree(el('#tree'), {
    onRootChange: () => {
      el('#folder-header').hidden = false
      el('#folder-start').hidden = true
    },
    onOpenEditable: (entry) => void bind.files.openPath(entry.path),
    onOpenExternal: (entry, anchor) => void showOpenWithMenu(entry, anchor, notify),
    onContextMenu: (entry, point) => bind.treeActions.showContextMenu(entry, point),
    onError: notify
  })

  // 查找栏晚于标签管理器创建,用 holder 把「切换标签即清空查找」接进去
  let resetSearch = (): void => {}

  /** 多标签先于文件动作创建,打开路径时由它接管 */
  let drafts: ReturnType<typeof createDraftTracker> | undefined
  const tabs = createTabManager({
    editor,
    doc,
    editorPane,
    bar: el('#tab-bar'),
    progress,
    notify,
    save: id => bind.files.save(false, id),
    scheduleAutoSave: id => bind.autoSave.schedule(id),
    reportState: names => {
      window.api.setDocumentState(doc.name, doc.dirty, names)
      drafts?.sync()
    },
    resetSearch: () => resetSearch(),
    afterActivate: () => {
      renderCount()
      scheduleOutlineRefresh()
    }
  })

  drafts = createDraftTracker(tabs, () => tree.rootPath, notify)
  const files = createFileActions({
    editor,
    doc,
    tree,
    tabs,
    notify,
    historyScope: drafts.scopeFor,
    setWorkspace: (dir) => bind.treeActions.setWorkspace(dir)
  })

  const history = createHistoryPanel({
    tracker: drafts, getRoot: () => tree.rootPath, getFile: () => doc.path, notify,
    openCopy: async path => {
      await files.openPath(path)
      if (tree.rootPath) await tree.refresh()
    }
  })

  const treeActions = createFileTreeActions({
    tree,
    notify,
    openPath: files.openPath,
    onDocumentDeleted: tabs.deletePath,
    onDocumentRenamed: tabs.renamePath,
    onWorkspaceChanged: (dir) => {
      drafts?.sync()
      bind.ai.panel.workspaceChanged(dir)
      workbench.workspaceChanged()
    }
  })

  const autoSave = createAutoSave(tabs.activeId, files.autoSave, AUTO_SAVE_DELAY)
  autoSave.setEnabled(await window.api.getAutoSave())

  bind.files = files
  bind.treeActions = treeActions
  bind.autoSave = autoSave

  let imageDirectory: string | null = null
  let imageOrigins = doc.pendingImages
  // 文档状态驱动标题栏、状态栏与大纲标题
  doc.subscribe((snapshot) => {
    const directory = snapshot.path ? dirName(snapshot.path) ?? '' : null
    if (editor.getMode() === 'markdown' && (directory !== imageDirectory || imageOrigins !== doc.pendingImages)) {
      imageDirectory = directory
      imageOrigins = doc.pendingImages
      editor.refreshImageUrls?.()
    }
    syncTableMenuState()
    status.updateDocument(snapshot, doc.kind === 'text')
    outlineDocEl.textContent = snapshot.name
    outlineDocEl.title = snapshot.path ?? snapshot.name
    tree.setActive(snapshot.path)
    tabs.syncCurrent()
  })

  function canAlignTable(): boolean {
    const view = editor.getView?.()
    return !!view && document.hasFocus() && view.hasFocus() && isInTable(view.state)
  }

  /** 原生「编辑 → 表格」菜单的可用状态：.txt 纯文本时全部置灰，对齐项仅在表格内可用 */
  function syncTableMenuState(): void {
    const markdown = doc.kind !== 'text' && editor.getMode() === 'markdown'
    window.api.setTableMenuState({ markdown, inTable: markdown && canAlignTable() })
  }

  editor.onTableMenuStateChange(syncTableMenuState)
  editorPane.addEventListener('focusin', syncTableMenuState)
  editorPane.addEventListener('focusout', syncTableMenuState)
  window.addEventListener('focus', syncTableMenuState)
  window.addEventListener('blur', syncTableMenuState)

  renderCount()
  editor.onChange(renderCount)
  editor.onChange(drafts.changed)
  editor.onChange(scheduleOutlineRefresh)
  editor.onChange(() => bind.autoSave.schedule())
  const uploadImage = bindImagePaste({
    editor,
    host: editorPane,
    notify,
    documentPath: () => doc.path,
    activeId: tabs.activeId,
    ensureSaved: () => files.save(false),
    afterInsert: () => {
      renderCount()
      scheduleOutlineRefresh()
      bind.autoSave.schedule()
    }
  })
  outline.refresh()

  // 格式刷激活时给一句提示,退出时保持安静
  let painterWasActive = false
  editor.onFormatPainterChange((active) => {
    if (active === painterWasActive) return
    painterWasActive = active
    if (active) notify('格式刷已就绪:选中要应用格式的文字(Esc 取消)')
  })

  const searchBar = createSearchBar(el('.workbench'), editor.search, () => {
    renderCount()
    scheduleOutlineRefresh()
    bind.autoSave.schedule()
  })
  resetSearch = searchBar.reset

  const ai = createAiPanelWiring(editor, doc, notify, { tabs, exportContent: files.exportContent })
  bind.ai = ai

  window.api.onAutoSaveChanged((enabled) => {
    bind.autoSave.setEnabled(enabled)
    notify(enabled ? '已开启自动保存' : '已关闭自动保存')
  })

  let updatePreferences = {
    autoCheck: false,
    autoDownload: false,
    installOnQuit: false,
    skippedVersion: null as string | null
  }
  window.api.onAutoUpdateEvent((event) => {
    if (event.type === 'preferences-changed') updatePreferences = event.preferences
    else if ('preferences' in event) updatePreferences = event.preferences
  })

  /** 检查更新:自动更新平台走主进程链路,其余保持 GitHub Releases 下载页回退 */
  const autoUpdateSupported = await window.api.isAutoUpdateSupported()
  const updateFlow = createUpdateFlow({
    autoUpdateSupported,
    notify,
    checkLegacy: () => window.api.checkUpdate(),
    openRelease: (url) => window.api.openExternal(url)
  })
  const checkForUpdates = (): void => updateFlow.checkForUpdates()
  window.addEventListener('beforeunload', () => updateFlow.dispose())

  const newDocument = (kind: 'markdown' | 'text'): void => {
    // 新建总是追加空白标签,不覆盖任何已打开文档
    tabs.addBlank(kind)
    renderCount()
    scheduleOutlineRefresh()
    editor.focus()
    notify(kind === 'text' ? '已新建纯文本文档' : '已新建文档')
  }

  const workbench = createWorkbench({
    doc, editor, ai, files, tabs, notify,
    newDocument: () => newDocument('markdown'),
    getWorkspace: () => tree.rootPath,
    refreshOutline: () => outline.refresh(),
    openFolder: treeActions.openFolder,
    openFind: searchBar.open
  })
  wireMenu({
    newDocument,
    openFileDialog: workbench.openFileDialog,
    quickOpen: workbench.quickOpen,
    searchWorkspace: workbench.searchWorkspace,
    toggleSidebar: workbench.toggleSidebar,
    toggleFocus: workbench.toggleFocus,
    openFolder: () => void treeActions.openFolder(),
    save: () => void files.save(false),
    saveAs: () => void files.save(true),
    history: () => void history.open(),
    previewLink: workbench.previewLink,
    exportAs: (target) => void files.exportAs(target),
    toggleOutline: workbench.toggleOutline,
    toggleAi: workbench.toggleAi,
    rewrite: workbench.rewrite,
    openFind: () => searchBar.open(),
    checkUpdates: () => checkForUpdates(),
    setAutoCheckUpdate: (enabled) => void window.api.setAutoCheckUpdate(enabled),
    setAutoDownloadUpdate: (enabled) =>
      void window.api.chooseAutoUpdate(enabled ? 'enable' : 'later'),
    setAutoInstallOnQuit: (enabled) => void window.api.setAutoInstallOnQuit(enabled),
    skipUpdateVersion: () => void window.api.skipUpdateVersion(),
    tableInsert: () => {
      if (doc.kind === 'text' || editor.getMode() !== 'markdown') {
        notify('纯文本模式不支持表格')
        return
      }
      if (isTableGridPickerOpen()) return
      openTableGridPicker({
        anchor: el('#editor-host'),
        onPick: (cols, rows) => {
          const result = editor.insertTable(cols, rows)
          if (!result.ok) {
            notify(result.reason ?? '当前位置不支持插入表格')
            editor.focus()
            return
          }
          renderCount()
          scheduleOutlineRefresh()
          bind.autoSave.schedule()
          editor.focus()
        },
        onClose: () => {
          editor.focus()
        }
      })
    },
    tableAlign: (alignment) => {
      if (doc.kind === 'text' || editor.getMode() !== 'markdown') {
        notify('纯文本模式不支持表格')
        return
      }
      if (!canAlignTable() || !editor.alignTable(alignment)) {
        syncTableMenuState()
        return
      }
      renderCount()
      scheduleOutlineRefresh()
      bind.autoSave.schedule()
      editor.focus()
    },
    get preferences() {
      return updatePreferences
    }
  })

  // 标签快捷键:Ctrl+Tab 下一个,Ctrl+Shift+Tab 上一个
  window.addEventListener('keydown', (event) => {
    if (!event.ctrlKey || event.key !== 'Tab') return
    event.preventDefault()
    if (document.querySelector('dialog[open]')) return
    void (event.shiftKey ? tabs.previous() : tabs.next())
  })

  await treeActions.mountFilter()
  wireAppEvents({ editor, doc, files, treeActions, progress, notify, tabs })
  await restoreStartup(files, treeActions)
  await history.updateNotice()

  mountTestHooks({
    editor,
    doc,
    tree,
    outline,
    searchBar,
    autoSave,
    files,
    treeActions,
    setTab: workbench.setTab,
    checkForUpdates,
    tabs
  })
}

void bootstrap()
