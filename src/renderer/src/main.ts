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
import { showUpdateDialog } from './ui/update-dialog'
import { createAiPanelWiring } from './app/ai-panel-wiring'
import { createAutoSave } from './app/auto-save'
import { APP_SHELL_HTML, el, requireRoot } from './app/dom'
import { createFileActions } from './app/file-actions'
import { createFileTreeActions } from './app/file-tree-actions'
import { wireMenu } from './app/menu-wiring'
import { createReadingProgress } from './app/reading-progress'
import { createStatusBar } from './app/status-bar'
import { restoreStartup, wireAppEvents } from './app/app-events'
import { mountTestHooks } from './app/test-hooks'
import { baseName } from './utils/path'
import './styles/main.css'

/** 停止输入多久后触发自动保存 */
const AUTO_SAVE_DELAY = 2000

requireRoot().innerHTML = APP_SHELL_HTML

async function bootstrap(): Promise<void> {
  const editor = await createEditor(el('#editor-host'), SAMPLE_DOC)
  const doc = new DocumentState(editor, SAMPLE_DOC_NAME)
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
    getMarkdown: () => editor.getMarkdown(),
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

  type SidebarTab = 'files' | 'outline'
  let activeTab: SidebarTab = 'files'
  const setTab = (tab: SidebarTab): void => {
    activeTab = tab
    for (const button of document.querySelectorAll<HTMLElement>('.sidebar__tab')) {
      button.classList.toggle('is-active', button.dataset.tab === tab)
    }
    for (const panel of document.querySelectorAll<HTMLElement>('.sidebar__panel')) {
      panel.classList.toggle('is-hidden', panel.dataset.panel !== tab)
    }
    // 面板隐藏时元素无尺寸,切回来必须重算
    if (tab === 'outline') outline.refresh()
  }
  for (const button of document.querySelectorAll<HTMLElement>('.sidebar__tab')) {
    button.addEventListener('click', () => setTab(button.dataset.tab as SidebarTab))
  }

  const progress = createReadingProgress(editor, doc, editorPane)

  const tree = new FileTree(el('#tree'), {
    onOpenEditable: (entry) => void bind.files.openPath(entry.path),
    onOpenExternal: (entry, anchor) => void showOpenWithMenu(entry, anchor, notify),
    onContextMenu: (entry, point) => bind.treeActions.showContextMenu(entry, point),
    onError: notify
  })

  const files = createFileActions({
    editor,
    doc,
    tree,
    editorPane,
    progress,
    notify,
    renderCount,
    scheduleOutlineRefresh,
    scheduleAutoSave: () => bind.autoSave.schedule(),
    setWorkspace: (dir) => bind.treeActions.setWorkspace(dir)
  })

  const treeActions = createFileTreeActions({
    tree,
    notify,
    openPath: files.openPath,
    onDocumentDeleted: () => {
      if (!doc.path) return
      progress.remember()
      doc.reset()
      renderCount()
      window.api.watchFile(null)
    },
    onDocumentRenamed: (newPath) => {
      if (!doc.path) return
      doc.renamed(newPath, baseName(newPath))
      window.api.watchFile(newPath)
    },
    onWorkspaceChanged: (dir) => bind.ai.panel.workspaceChanged(dir)
  })

  const autoSave = createAutoSave(doc, () => bind.files.save(false), AUTO_SAVE_DELAY)
  autoSave.setEnabled(await window.api.getAutoSave())

  bind.files = files
  bind.treeActions = treeActions
  bind.autoSave = autoSave

  // 文档状态驱动标题栏、状态栏与大纲标题
  doc.subscribe((snapshot) => {
    window.api.setDocumentState(snapshot.name, snapshot.dirty)
    status.updateDocument(snapshot, doc.kind === 'text')
    outlineDocEl.textContent = snapshot.name
    outlineDocEl.title = snapshot.path ?? snapshot.name
    tree.setActive(snapshot.path)
  })

  renderCount()
  editor.onChange(renderCount)
  editor.onChange(scheduleOutlineRefresh)
  editor.onChange(bind.autoSave.schedule)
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

  const ai = createAiPanelWiring(editor, doc, notify)
  bind.ai = ai

  window.api.onAutoSaveChanged((enabled) => {
    bind.autoSave.setEnabled(enabled)
    notify(enabled ? '已开启自动保存' : '已关闭自动保存')
  })

  /** 检查更新:只查询 GitHub Releases 公开接口;失败在对话框内提示并可重试,不影响编辑 */
  let closeUpdateDialog: (() => void) | null = null
  const checkForUpdates = (): void => {
    closeUpdateDialog?.()
    closeUpdateDialog = showUpdateDialog({
      run: () => window.api.checkUpdate(),
      openRelease: (url) => window.api.openExternal(url)
    })
  }

  const newDocument = (kind: 'markdown' | 'text'): void => {
    if (!files.confirmDiscard()) return
    progress.remember()
    doc.reset('', kind)
    renderCount()
    scheduleOutlineRefresh()
    // 新文档尚无对应文件,停止监听
    window.api.watchFile(null)
    editor.focus()
    notify(kind === 'text' ? '已新建纯文本文档' : '已新建文档')
  }

  wireMenu({
    newDocument,
    openFileDialog: () => void (async () => {
      if (!files.confirmDiscard()) return
      const filePath = await window.api.chooseFile()
      if (filePath) await files.openPath(filePath)
    })(),
    openFolder: () => void treeActions.openFolder(),
    save: () => void files.save(false),
    saveAs: () => void files.save(true),
    exportAs: (target) => void files.exportAs(target),
    toggleOutline: () => setTab(activeTab === 'outline' ? 'files' : 'outline'),
    toggleAi: () => ai.toggle(),
    openFind: () => searchBar.open(),
    checkUpdates: () => checkForUpdates()
  })

  el('#btn-open-folder').addEventListener('click', () => void treeActions.openFolder())
  await treeActions.mountFilter()
  wireAppEvents({ editor, doc, files, treeActions, progress, notify })
  await restoreStartup(files, treeActions)

  mountTestHooks({
    editor,
    doc,
    tree,
    outline,
    searchBar,
    autoSave,
    files,
    treeActions,
    setTab,
    checkForUpdates
  })
}

void bootstrap()
