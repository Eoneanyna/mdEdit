import type { UpdateCheckResult } from '@shared/ipc'
import { createPromptDialogShell, setDialogButtons } from './dialog-shell'

type Phase =
  | { state: 'checking' }
  | { state: 'done'; result: UpdateCheckResult }
  | { state: 'failed'; error: string }

export interface UpdateDialogOptions {
  /** 执行一次检查;由调用方决定数据来源,便于测试替换 */
  run: () => Promise<{ ok: true; value: UpdateCheckResult } | { ok: false; error: string }>
  /** 打开 Release 页面 */
  openRelease: (url: string) => Promise<{ ok: true } | { ok: false; error: string }>
  /** 自动更新元数据异常时展示的回退原因 */
  notice?: string
}

/**
 * 应用内检查更新对话框。复用 prompt 的视觉样式,
 * 明确展示四种状态:检查中 / 已是最新 / 发现新版本 / 检查失败。
 * 对话框返回关闭函数;检查失败不抛出,不影响编辑。
 */
export function showUpdateDialog(options: UpdateDialogOptions): () => void {
  const shell = createPromptDialogShell({
    title: '检查更新',
    note: '仅查询 GitHub Releases 公开接口,不会上传任何数据。'
  })
  const { title, body, actions } = shell

  function render(phase: Phase): void {
    if (shell.isClosed()) return

    function appendNotice(): void {
      if (!options.notice) return
      const notice = document.createElement('div')
      notice.className = 'update-dialog__hint'
      notice.textContent = options.notice
      body.appendChild(notice)
    }

    if (phase.state === 'checking') {
      title.textContent = '检查更新'
      body.textContent = '正在检查更新…'
      setDialogButtons(actions, [])
      return
    }

    if (phase.state === 'failed') {
      title.textContent = '检查更新失败'
      body.replaceChildren()
      appendNotice()
      const error = document.createElement('div')
      error.textContent = phase.error
      body.appendChild(error)
      setDialogButtons(actions, [
        { label: '重试', onClick: () => void runCheck() },
        { label: '关闭', primary: true, onClick: shell.close }
      ])
      return
    }

    const info = phase.result
    if (info.status === 'available') {
      title.textContent = '发现新版本'
      body.replaceChildren()
      appendNotice()
      const line = document.createElement('div')
      line.textContent = `最新版本 ${info.latestVersion}(当前 ${info.currentVersion})`
      const hint = document.createElement('div')
      hint.className = 'update-dialog__hint'
      hint.textContent = '将打开 GitHub Releases 页面,由你决定是否下载安装。'
      body.append(line, hint)
      setDialogButtons(actions, [
        {
          label: '前往下载',
          onClick: () => {
            void (async () => {
              const opened = await options.openRelease(info.releaseUrl)
              if (!opened.ok) render({ state: 'failed', error: `打开下载页失败:${opened.error}` })
              else shell.close()
            })()
          }
        },
        { label: '稍后', primary: true, onClick: shell.close }
      ])
      return
    }

    title.textContent = '已是最新版本'
    body.replaceChildren()
    appendNotice()
    const latest = document.createElement('div')
    latest.textContent = `当前版本 ${info.currentVersion},没有可用的更新。`
    body.appendChild(latest)
    setDialogButtons(actions, [{ label: '确定', primary: true, onClick: shell.close }])
  }

  async function runCheck(): Promise<void> {
    render({ state: 'checking' })
    try {
      const result = await options.run()
      render(result.ok ? { state: 'done', result: result.value } : { state: 'failed', error: result.error })
    } catch (error) {
      render({ state: 'failed', error: error instanceof Error ? error.message : String(error) })
    }
  }

  void runCheck()
  return shell.close
}
