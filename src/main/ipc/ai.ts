import { app, BrowserWindow, ipcMain } from 'electron'
import { isAbsolute, relative, resolve, join } from 'node:path'
import type { AiConfig, AiPrivacySettings, AiQueryRequest, AiSource, Result } from '@shared/ipc'
import { queryAi } from '../ai/query'
import { getRagStatus } from '../ai/search-rag'
import * as store from '../store'
import { guard } from './guard'
import { AiProfileStore, enforceLocalPrivacy } from '../ai/profile'
import { restartRagProcess } from '../ai/rag-process'
import { validateRequest } from '../ai/conversation'
import { testAiConnection } from '../ai/connection'
import type { RewriteRequest } from '@shared/rewrite'
import { rewriteSelection } from '../ai/rewrite'
import { backgroundTest } from '../window'

export function registerAiIpc(): void {
  const profile = new AiProfileStore(join(app.getPath('userData'), 'ai'))
  const active = new Map<number, { controller: AbortController; rewrite: boolean }>()
  async function run<T>(sender: Electron.WebContents, rewrite: boolean, execute: (signal: AbortSignal) => Promise<T>): Promise<Result<T>> {
    const id = sender.id
    if (active.has(id)) return { ok: false, error: '已有 AI 请求进行中，请等待或停止' }
    const controller = new AbortController()
    const destroyed = (): void => controller.abort()
    active.set(id, { controller, rewrite })
    sender.once('destroyed', destroyed)
    try {
      return await guard(() => execute(controller.signal))
    } finally {
      active.delete(id)
      sender.removeListener('destroyed', destroyed)
    }
  }
  ipcMain.handle('ai:test-connection', (event, config: AiConfig) =>
    run(event.sender, false, signal => testAiConnection(config, profile.getPrivacy(), signal)))
  ipcMain.handle('ai:rewrite', (event, request: RewriteRequest) =>
    run(event.sender, true, signal => rewriteSelection(request, store.getAiConfig(), profile.getPrivacy(), signal)))
  ipcMain.handle('ai:query', (event, req: AiQueryRequest) =>
    run(event.sender, false, async signal => {
      const request = validateRequest(req)
      const privacy = profile.getPrivacy()
      if (privacy.localOnly && request.mode === 'auto') request.useWeb = false
      enforceLocalPrivacy(request, privacy)
      const preferences = privacy.personalize ? profile.get().markdown : undefined
      const result = await queryAi(request, store.getLastWorkspace(), signal,
        request.requestId ? update => { if (!event.sender.isDestroyed()) event.sender.send('ai:event', update) } : undefined, preferences)
      signal.throwIfAborted()
      try { result.learnedPreferences = profile.learn(request.question) }
      catch { result.notices.push('本轮回答已完成，但个人偏好未能保存。') }
      return result
    }))
  function cancel(sender: Electron.WebContents, rewrite: boolean): void {
    const task = active.get(sender.id)
    if (task?.rewrite === rewrite) task.controller.abort()
  }
  ipcMain.handle('ai:cancel', event => cancel(event.sender, false))
  ipcMain.handle('ai:rewrite-cancel', event => cancel(event.sender, true))
  ipcMain.handle('ai:rag-status', () => getRagStatus())
  ipcMain.handle('ai:rag-restart', () => guard(async () => {
    if (active.size) throw new Error('请在当前问答结束后重启检索服务')
    await restartRagProcess(); return null
  }))
  ipcMain.handle('ai:profile-get', () => profile.get())
  ipcMain.handle('ai:privacy-set', (_event, settings: AiPrivacySettings) => profile.setPrivacy(settings))
  ipcMain.handle('ai:preferences-save', (_event, markdown: string, revision: string) => profile.save(markdown, revision))
  ipcMain.handle('ai:preferences-clear', () => profile.clear())
  ipcMain.handle('ai:preferences-undo', () => profile.undoLearning())
  ipcMain.handle('ai:get-config', () => store.getAiConfig())
  ipcMain.handle('ai:set-config', (_event, config: AiConfig) => {
    store.setAiConfig(config)
  })
  ipcMain.handle('ai:open-local', (event, filePath: string, source?: AiSource): Promise<Result<null>> => guard(() => {
    const workspace = store.getLastWorkspace()
    if (!workspace || typeof filePath !== 'string') throw new Error('请先打开工作区')
    const rel = relative(resolve(workspace), resolve(filePath))
    if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('来源文件不在当前工作区')
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) throw new Error('窗口已关闭')
    event.sender.send('app:open-file', filePath, source && source.type === 'local' && source.path === filePath ? source : undefined)
    if (!backgroundTest) win.focus()
    return null
  }))
}
