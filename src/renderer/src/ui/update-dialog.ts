import type { UpdateCheckResult } from '@shared/ipc'

type Phase =
  | { state: 'checking' }
  | { state: 'done'; result: UpdateCheckResult }
  | { state: 'failed'; error: string }

export interface UpdateDialogOptions {
  /** 执行一次检查;由调用方决定数据来源,便于测试替换 */
  run: () => Promise<{ ok: true; value: UpdateCheckResult } | { ok: false; error: string }>
  /** 打开 Release 页面 */
  openRelease: (url: string) => Promise<{ ok: true } | { ok: false; error: string }>
}

/**
 * 应用内检查更新对话框。复用 prompt 的视觉样式,
 * 明确展示四种状态:检查中 / 已是最新 / 发现新版本 / 检查失败。
 * 对话框返回关闭函数;检查失败不抛出,不影响编辑。
 */
export function showUpdateDialog(options: UpdateDialogOptions): () => void {
  const mask = document.createElement('div')
  mask.className = 'prompt-mask'
  mask.innerHTML = `
    <div class="prompt update-dialog" role="dialog" aria-live="polite">
      <div class="prompt__title" data-role="title">检查更新</div>
      <div class="update-dialog__body" data-role="body"></div>
      <div class="update-dialog__note">仅查询 GitHub Releases 公开接口,不会上传任何数据。</div>
      <div class="prompt__actions" data-role="actions"></div>
    </div>
  `

  const body = mask.querySelector<HTMLElement>('[data-role="body"]')!
  const actions = mask.querySelector<HTMLElement>('[data-role="actions"]')!
  let closed = false

  function render(phase: Phase): void {
    if (closed) return
    actions.innerHTML = ''

    if (phase.state === 'checking') {
      body.textContent = '正在检查更新…'
      mask.querySelector<HTMLElement>('[data-role="title"]')!.textContent = '检查更新'
      return
    }

    if (phase.state === 'failed') {
      mask.querySelector<HTMLElement>('[data-role="title"]')!.textContent = '检查更新失败'
      body.textContent = phase.error
      addButton('重试', false, () => void runCheck())
      addButton('关闭', true, close)
      return
    }

    const info = phase.result
    if (info.status === 'available') {
      mask.querySelector<HTMLElement>('[data-role="title"]')!.textContent = '发现新版本'
      body.innerHTML = ''
      const line = document.createElement('div')
      line.textContent = `最新版本 ${info.latestVersion}(当前 ${info.currentVersion})`
      body.appendChild(line)
      const note = document.createElement('div')
      note.className = 'update-dialog__hint'
      note.textContent = '将打开 GitHub Releases 页面,由你决定是否下载安装。'
      body.appendChild(note)
      addButton('前往下载', false, () => {
        void (async () => {
          const opened = await options.openRelease(info.releaseUrl)
          if (!opened.ok) render({ state: 'failed', error: `打开下载页失败:${opened.error}` })
          else close()
        })()
      })
      addButton('稍后', true, close)
      return
    }

    mask.querySelector<HTMLElement>('[data-role="title"]')!.textContent = '已是最新版本'
    body.textContent = `当前版本 ${info.currentVersion},没有可用的更新。`
    addButton('确定', true, close)
  }

  function addButton(label: string, primary: boolean, onClick: () => void): void {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = primary ? 'prompt__btn prompt__btn--primary' : 'prompt__btn'
    button.textContent = label
    button.addEventListener('click', onClick)
    actions.appendChild(button)
  }

  function close(): void {
    if (closed) return
    closed = true
    document.removeEventListener('keydown', onKeyDown, true)
    mask.remove()
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault()
      close()
    }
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

  mask.addEventListener('mousedown', (event) => {
    if (event.target === mask) close()
  })
  document.addEventListener('keydown', onKeyDown, true)
  document.body.appendChild(mask)
  void runCheck()

  return close
}
