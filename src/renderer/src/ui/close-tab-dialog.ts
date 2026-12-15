/**
 * 关闭脏标签的三选一对话框:保存 / 放弃 / 取消。
 * Electron 渲染进程不支持三按钮的 window.confirm,这里沿用 prompt 的遮罩样式。
 */
export type CloseTabChoice = 'save' | 'discard' | 'cancel'

export function showCloseTabDialog(name: string): Promise<CloseTabChoice> {
  return new Promise((resolve) => {
    const mask = document.createElement('div')
    mask.className = 'prompt-mask'
    mask.innerHTML = `
      <div class="prompt" role="dialog" aria-modal="true">
        <div class="prompt__title"></div>
        <div class="prompt__error"></div>
        <div class="prompt__actions">
          <button class="prompt__btn" type="button" data-act="cancel">取消</button>
          <button class="prompt__btn" type="button" data-act="discard">不保存</button>
          <button class="prompt__btn prompt__btn--primary" type="button" data-act="save">保存</button>
        </div>
      </div>
    `
    mask.querySelector<HTMLElement>('.prompt__title')!.textContent = `「${name}」有未保存的修改`
    mask.querySelector<HTMLElement>('.prompt__error')!.textContent = '关闭前是否保存这些修改?'

    let settled = false
    function close(choice: CloseTabChoice): void {
      if (settled) return
      settled = true
      document.removeEventListener('keydown', onKeyDown, true)
      mask.remove()
      resolve(choice)
    }
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape') {
        event.preventDefault()
        close('cancel')
      }
    }
    mask.addEventListener('click', (event) => {
      const target = event.target as HTMLElement
      const act = target.closest<HTMLElement>('[data-act]')?.dataset.act as CloseTabChoice | undefined
      if (act) close(act)
      else if (target === mask) close('cancel')
    })
    document.addEventListener('keydown', onKeyDown, true)
    document.body.appendChild(mask)
    mask.querySelector<HTMLButtonElement>('[data-act="save"]')!.focus()
  })
}
