import { basename } from 'node:path'
import { app, BrowserWindow, dialog, Menu, type MenuItemConstructorOptions, shell } from 'electron'
import type { MenuChannel, TableMenuState } from '@shared/ipc'
import pkg from '../../package.json'
import * as store from './store'
import { appVersion } from './app-version'
import { getUpdaterController } from './updater/runtime'
import { isAutoUpdateSupported } from './updater/platform'
import { backgroundTest } from './window'

const isMac = process.platform === 'darwin'
const APP_NAME = 'mdEdit'
const autoUpdateMenuContext = {
  isPackaged: app.isPackaged,
  platform: process.platform,
  appImagePath: process.env.APPIMAGE,
  portableExecutableFile: process.env.PORTABLE_EXECUTABLE_FILE
}
const autoUpdateMenuVisible = isAutoUpdateSupported(autoUpdateMenuContext)
// 作者与仓库地址取自 package.json,避免两处各写一份而失同步
const REPO_URL = pkg.homepage

// 后台测试的唯一窗口不获取系统焦点，原生菜单仍需把指令发给它。
function menuTarget(): BrowserWindow | null {
  return backgroundTest ? BrowserWindow.getAllWindows()[0] ?? null : BrowserWindow.getFocusedWindow()
}

function emit(channel: MenuChannel): void {
  menuTarget()?.webContents.send(channel)
}

/**
 * 「编辑 → 表格」子菜单的可用状态。渲染层会在文档/选区变化时同步，
 * 菜单每次重建（最近文件、自动保存、更新偏好等）都必须沿用最新状态。
 */
let tableMenuState: TableMenuState = { markdown: true, inTable: false }

export function setTableMenuState(state: TableMenuState): void {
  const next = { markdown: Boolean(state.markdown), inTable: Boolean(state.inTable) }
  if (next.markdown === tableMenuState.markdown && next.inTable === tableMenuState.inTable) return
  tableMenuState = next
  // 只原地更新四个菜单项的 enabled，避免每次选区变化都重建整个应用菜单
  const menu = Menu.getApplicationMenu()
  const edit = menu?.items.find((item) => item.label === '编辑')
  const table = edit?.submenu?.items.find((item) => item.label === '表格')
  const items = table?.submenu?.items ?? []
  const byLabel: Record<string, boolean> = {
    '插入表格…': next.markdown,
    左对齐: next.markdown && next.inTable,
    居中对齐: next.markdown && next.inTable,
    右对齐: next.markdown && next.inTable
  }
  for (const item of items) {
    if (item.label in byLabel) item.enabled = byLabel[item.label]!
  }
}

export function getTableMenuState(): TableMenuState {
  return tableMenuState
}

/** 最近打开子菜单。列表随每次读写变化,菜单需在其后重建 */
function recentSubmenu(): MenuItemConstructorOptions[] {
  const files = store.getRecentFiles()
  if (files.length === 0) return [{ label: '(暂无记录)', enabled: false }]

  return files.map((filePath) => ({
    label: basename(filePath),
    toolTip: filePath,
    click: () => {
      menuTarget()?.webContents.send('menu:open-recent', filePath)
    }
  }))
}

export function buildAppMenu(): void {
  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? ([{ role: 'appMenu' }] satisfies MenuItemConstructorOptions[])
      : []),
    {
      label: '文件',
      submenu: [
        { label: '新建', accelerator: 'CmdOrCtrl+N', click: () => emit('menu:file-new') },
        { label: '新建纯文本文件', click: () => emit('menu:file-new-text') },
        { label: '打开文件…', accelerator: 'CmdOrCtrl+O', click: () => emit('menu:file-open') },
        { label: '快速打开…', accelerator: 'CmdOrCtrl+P', click: () => emit('menu:quick-open') },
        {
          label: '打开文件夹…',
          accelerator: 'CmdOrCtrl+Shift+O',
          click: () => emit('menu:folder-open')
        },
        { label: '最近打开', submenu: recentSubmenu() },
        { type: 'separator' },
        { label: '保存', accelerator: 'CmdOrCtrl+S', click: () => emit('menu:file-save') },
        {
          label: '另存为…',
          accelerator: 'CmdOrCtrl+Shift+S',
          click: () => emit('menu:file-save-as')
        },
        { label: '恢复草稿与历史版本…', accelerator: 'CmdOrCtrl+Shift+H', click: () => emit('menu:history') },
        {
          label: '导出',
          submenu: [
            {
              label: '导出为纯文本…',
              click: () => emit('menu:export-text')
            },
            {
              label: '转换为 Markdown…',
              click: () => emit('menu:export-markdown')
            }
          ]
        },
        {
          label: '自动保存',
          type: 'checkbox',
          checked: store.getAutoSave(),
          click: () => {
            const next = !store.getAutoSave()
            store.setAutoSave(next)
            // 勾选状态存在菜单模板里,改完要重建才会更新
            buildAppMenu()
            menuTarget()?.webContents.send('app:autosave-changed', next)
          }
        },
        { type: 'separator' },
        isMac ? { role: 'close', label: '关闭窗口' } : { role: 'quit', label: '退出' }
      ]
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
        { type: 'separator' },
        { label: '查找', accelerator: 'CmdOrCtrl+F', click: () => emit('menu:find') },
        { label: '搜索工作区', accelerator: 'CmdOrCtrl+Shift+F', click: () => emit('menu:workspace-search') },
        { type: 'separator' },
        {
          label: '表格',
          submenu: [
            {
              label: '插入表格…',
              enabled: tableMenuState.markdown,
              click: () => emit('menu:table-insert')
            },
            {
              label: '左对齐',
              enabled: tableMenuState.markdown && tableMenuState.inTable,
              click: () => emit('menu:table-align-left')
            },
            {
              label: '居中对齐',
              enabled: tableMenuState.markdown && tableMenuState.inTable,
              click: () => emit('menu:table-align-center')
            },
            {
              label: '右对齐',
              enabled: tableMenuState.markdown && tableMenuState.inTable,
              click: () => emit('menu:table-align-right')
            }
          ]
        }
      ]
    },
    {
      label: '视图',
      submenu: [
        { label: '大纲', accelerator: 'CmdOrCtrl+K', click: () => emit('menu:toggle-outline') },
        { label: '预览光标处的链接', accelerator: 'Alt+Enter', click: () => emit('menu:preview-link') },
        { label: '切换侧栏', accelerator: 'CmdOrCtrl+J', click: () => emit('menu:toggle-sidebar') },
        { label: '专注写作', accelerator: 'CmdOrCtrl+Shift+J', click: () => emit('menu:toggle-focus') },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' }
      ]
    },
    {
      label: 'AI',
      submenu: [
        { label: 'AI 助手', accelerator: 'CmdOrCtrl+Shift+A', click: () => emit('menu:ai-toggle') },
        { label: '改写选区…', accelerator: 'CmdOrCtrl+Alt+R', click: () => emit('menu:ai-rewrite') }
      ]
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '检查更新…',
          click: () => emit('menu:check-update')
        },
        {
          label: '自动检查更新',
          type: 'checkbox',
          visible: autoUpdateMenuVisible,
          checked: store.getAutoCheckUpdate(),
          click: () => {
            const next = !store.getAutoCheckUpdate()
            getUpdaterController().setAutoCheckUpdate(next)
            buildAppMenu()
          }
        },
        {
          label: '自动下载更新',
          type: 'checkbox',
          visible: autoUpdateMenuVisible,
          checked: store.getAutoUpdate(),
          click: () => {
            const next = !store.getAutoUpdate()
            if (next && !getUpdaterController().getSnapshot().preferences.autoCheck) {
              getUpdaterController().setAutoCheckUpdate(true)
            }
            getUpdaterController().choose(next ? 'enable' : 'later')
            buildAppMenu()
          }
        },
        {
          label: '下载后自动安装(退出时)',
          type: 'checkbox',
          visible: autoUpdateMenuVisible,
          checked: store.getAutoInstallOnQuit(),
          click: () => {
            const next = !store.getAutoInstallOnQuit()
            getUpdaterController().setAutoInstallOnQuit(next)
            buildAppMenu()
          }
        },
        {
          label: '跳过当前更新版本',
          visible: autoUpdateMenuVisible,
          click: () => emit('menu:update-skip-version')
        },
        { type: 'separator' },
        {
          label: `关于 ${APP_NAME}`,
          // 纯展示信息,主进程直接弹框即可,无需绕到渲染层
          click: () => {
            void (async () => {
              const { response } = await dialog.showMessageBox({
                type: 'info',
                title: `关于 ${APP_NAME}`,
                message: `${APP_NAME} ${appVersion()}`,
                detail: [
                  pkg.description,
                  '',
                  `作者:${pkg.author}`,
                  `仓库:${REPO_URL}`,
                  '',
                  `Electron ${process.versions.electron} · Chromium ${process.versions.chrome}`
                ].join('\n'),
                buttons: ['访问仓库', '关闭'],
                defaultId: 1,
                cancelId: 1
              })
              if (response === 0) void shell.openExternal(REPO_URL)
            })()
          }
        }
      ]
    }
  ]

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
