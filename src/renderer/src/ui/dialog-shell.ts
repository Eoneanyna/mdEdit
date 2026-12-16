export interface PromptDialogButton {
  label: string
  primary?: boolean
  onClick: () => void
}

export interface PromptDialogShellOptions {
  title: string
  note?: string
  className?: string
  onDismiss?: () => void
  /** false 时渲染为页面角落的非模态提示,不创建遮罩、不抢焦点。 */
  modal?: boolean
}

export interface PromptDialogShell {
  title: HTMLElement
  body: HTMLElement
  actions: HTMLElement
  close: () => void
  isClosed: () => boolean
}

/** 更新类对话框共用的 prompt 外观与 Esc/遮罩关闭行为。 */
export function createPromptDialogShell(options: PromptDialogShellOptions): PromptDialogShell {
  const modal = options.modal !== false
  const container = document.createElement('div')
  container.className = modal ? 'prompt-mask' : 'update-notice'

  const dialog = document.createElement('div')
  dialog.className = options.className
    ? `prompt update-dialog ${options.className}`
    : 'prompt update-dialog'
  dialog.setAttribute('role', 'dialog')
  dialog.setAttribute('aria-live', 'polite')

  const title = document.createElement('div')
  title.className = 'prompt__title'
  title.textContent = options.title

  const body = document.createElement('div')
  body.className = 'update-dialog__body'

  dialog.append(title, body)
  if (options.note) {
    const note = document.createElement('div')
    note.className = 'update-dialog__note'
    note.textContent = options.note
    dialog.appendChild(note)
  }
  const actions = document.createElement('div')
  actions.className = 'prompt__actions'
  dialog.appendChild(actions)
  container.appendChild(dialog)

  let closed = false
  function close(): void {
    if (closed) return
    closed = true
    if (modal) document.removeEventListener('keydown', onKeyDown, true)
    container.remove()
  }
  function dismiss(): void {
    if (closed) return
    close()
    options.onDismiss?.()
  }
  function onKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault()
      dismiss()
    }
  }

  if (modal) {
    container.addEventListener('mousedown', (event) => {
      if (event.target === container) dismiss()
    })
    document.addEventListener('keydown', onKeyDown, true)
  }
  document.body.appendChild(container)

  return { title, body, actions, close, isClosed: () => closed }
}

export function setDialogButtons(
  actions: HTMLElement,
  buttons: PromptDialogButton[]
): void {
  actions.replaceChildren(
    ...buttons.map((spec) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = spec.primary ? 'prompt__btn prompt__btn--primary' : 'prompt__btn'
      button.textContent = spec.label
      button.addEventListener('click', spec.onClick)
      return button
    })
  )
}
