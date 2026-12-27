import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { app, BrowserWindow, ipcMain, type WebContents } from 'electron'
import type { DraftCheckpoint, HistoryPolicy, HistoryScope } from '@shared/history'
import { LocalHistory, suggestedCopyPath, writeHistoryCopy } from '../local-history'
import { guard } from './guard'
import { showSaveDialog } from './dialogs'
import * as store from '../store'

let db: LocalHistory | undefined
function history(): LocalHistory {
  return db ??= new LocalHistory(join(app.getPath('userData'), 'writing-history.sqlite'))
}

// 正常关窗（含明确放弃）清理本次会话。进程异常退出、崩溃和重载保留上次的快照。
const sessions = new WeakMap<WebContents, string>()
function sessionFor(sender: WebContents): string {
  const existing = sessions.get(sender)
  if (existing) return existing
  const owner = BrowserWindow.fromWebContents(sender)
  if (!owner) throw new Error('窗口已关闭')
  const session = randomUUID()
  sessions.set(sender, session)
  const closed = (): void => {
    try { db?.discardSession(session) } catch { /* 数据不可写时优先保留副本 */ }
  }
  const interrupted = (): void => {
    owner.off('closed', closed)
    sessions.delete(sender)
    sender.off('render-process-gone', interrupted)
    sender.off('did-start-navigation', navigation)
  }
  const navigation = (event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>): void => {
    if (event.isMainFrame && !event.isSameDocument) interrupted()
  }
  owner.once('closed', closed)
  sender.once('render-process-gone', interrupted)
  sender.on('did-start-navigation', navigation)
  return session
}

/** 历史记录不可用时，仍允许保存用户的原文，并明确提示。 */
export function recordVersion(sender: WebContents, file: string, previous: string, scope?: HistoryScope): void {
  try {
    history().version(scope === undefined ? store.getLastWorkspace() : scope, file, previous)
  } catch (error) {
    if (!sender.isDestroyed()) sender.send('history:warning', error instanceof Error && error.message.includes('8 MiB')
      ? error.message : '无法记录本机版本，请检查应用数据目录的可用空间')
  }
}

export function registerHistoryIpc(): void {
  ipcMain.handle('history:overview', ({ sender }) => guard(() => history().overview(sessionFor(sender))))
  ipcMain.handle('history:list', ({ sender }, scope: HistoryScope) =>
    guard(() => history().list(scope, sessionFor(sender))))
  ipcMain.handle('history:checkpoint', ({ sender }, tab: string, draft: DraftCheckpoint | null) =>
    guard(() => { history().checkpoint(sessionFor(sender), tab, draft); return null }))
  ipcMain.handle('history:preview', ({ sender }, id: string) =>
    guard(() => history().preview(id, sessionFor(sender))))
  ipcMain.handle('history:configure', (_event, scope: HistoryScope, policy: HistoryPolicy) =>
    guard(() => { history().configure(scope, policy); return null }))
  ipcMain.handle('history:clear', (_event, scope: HistoryScope) =>
    guard(() => { history().clear(scope); return null }))
  ipcMain.handle('history:remove', (_event, id: string) =>
    guard(() => { history().remove(id); return null }))
  ipcMain.handle('history:restore', (event, id: string) => guard(async () => {
    const session = sessionFor(event.sender)
    const { entry } = history().snapshot(id, session)
    const selected = await showSaveDialog(event, {
      title: '另存恢复副本', defaultPath: suggestedCopyPath(entry),
      filters: entry.kind === 'text' ? [{ name: '纯文本', extensions: ['txt'] }]
        : [{ name: 'Markdown', extensions: ['md', 'markdown', 'mdown', 'mkd'] }]
    })
    if (selected.canceled || !selected.filePath) return null
    // 等待选择路径时若草稿已更新或记录被清除，拒绝套用过期的预览。
    await writeHistoryCopy(history().snapshot(id, session), selected.filePath)
    if (entry.type === 'draft' && !entry.live) history().remove(id)
    return selected.filePath
  }))
  app.once('will-quit', () => {
    db?.close()
    db = undefined
  })
}
