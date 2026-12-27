import type { RewriteRequest } from '@shared/rewrite'
import type { TabManager } from '../app/tab-manager'
import type { EditorHandle } from '../editor/editor'
import { samePassages, type RewriteSnapshot } from '../editor/rewrite'
import type { DocumentState } from '../state/document'
import { modelLocation } from './model-config'
import { mountRewrite, presets } from './rewrite-elements'
import { createReview } from './rewrite-review'

export function createRewritePanel(
  container: HTMLElement, editor: EditorHandle, doc: DocumentState, tabs: TabManager,
  configure: () => void, notify: (message: string) => void
) {
  const ui = mountRewrite(container)
  const adapter = editor.rewrite!
  let snapshot: RewriteSnapshot | undefined
  let review: ReturnType<typeof createReview> | undefined
  let target: RewriteRequest['target'] | undefined
  let source: { id: string | null; path: string | null } | undefined
  let generation = 0
  let opening = 0
  let busy = false
  let applying = false
  let needsConsent = false
  let stale = false

  function highlight(): void {
    if (typeof Highlight === 'undefined') return
    const name = 'mdedit-rewrite'
    CSS.highlights.delete(name)
    const view = editor.getView?.()
    if (!snapshot || !view || stale) return
    const ranges = snapshot.passages.map(({ from, to }) => {
      const start = view.domAtPos(from, 1)
      const end = view.domAtPos(to, -1)
      const range = document.createRange()
      range.setStart(start.node, start.offset)
      range.setEnd(end.node, end.offset)
      return range
    })
    CSS.highlights.set(name, new Highlight(...ranges))
  }

  function status(message: string, warning = false): void {
    ui.status.textContent = message
    ui.status.classList.toggle('is-warning', warning)
  }

  function render(): void {
    ui.setup.hidden = !!review
    ui.review.hidden = !review
    ui.run.hidden = !!review || busy || stale
    ui.run.disabled = !target || !snapshot || !ui.instruction.value.trim() || (needsConsent && !ui.allow.checked)
    ui.stop.hidden = !busy
    ui.read.disabled = ui.allow.disabled = ui.instruction.disabled = busy
    ui.config.disabled = busy
    ui.consent.hidden = !needsConsent
    ui.apply.hidden = !review || stale
    ui.view.hidden = !review || stale
    ui.reset.hidden = busy || (!review && !stale)
    ui.compare.hidden = busy || !review || !stale
    for (const button of ui.presetButtons) {
      button.disabled = busy
      button.setAttribute('aria-pressed', String(ui.instruction.value === presets[button.textContent as keyof typeof presets]))
    }
  }

  function clear(): void {
    generation++
    if (busy) void window.api.cancelRewrite().catch(() => {})
    busy = stale = needsConsent = false
    ui.allow.checked = false
    snapshot = undefined
    highlight()
    review?.clear()
    review = undefined
    ui.original.replaceChildren()
    ui.range.textContent = '未选择正文'
    ui.scroll.scrollTop = 0
    status('')
  }

  function read(): void {
    clear()
    source = { id: tabs.activeId(), path: doc.path }
    try {
      snapshot = adapter.capture()
      highlight()
      const paragraphs = snapshot.passages.map(p => p.text)
      ui.range.textContent = '已选择 ' + paragraphs.length + ' 段 · ' + Array.from(paragraphs.join('')).length + ' 字符'
      ui.original.textContent = paragraphs.join('\n\n')
      ui.read.textContent = '更新选区'
      needsConsent = !doc.path || doc.dirty
    } catch (error) {
      ui.original.textContent = error instanceof Error ? error.message : '请先在正文中选中文字'
      ui.read.textContent = '读取选区'
    }
    render()
  }

  function sameDocument(): boolean {
    return !!source && source.id === tabs.activeId() && source.path === doc.path
  }

  function check(): boolean {
    if (!source || applying) return false
    if (!sameDocument()) {
      clear()
      source = { id: tabs.activeId(), path: doc.path }
      ui.original.textContent = '文档已切换，请重新选择正文'
      ui.read.textContent = '读取选区'
      render()
      return false
    }
    if (snapshot && !adapter.current(snapshot)) {
      if (!stale) {
        stale = true
        highlight()
        review?.lock()
      }
      status(busy ? '原文已变化，生成后需要重新比对。'
        : review ? '原文已变化，请重新比对。此前的审阅决定将重置。'
        : '原文已变化，请更新选区。', true)
      render()
      return false
    }
    return !!snapshot
  }

  function showReview(suggestions: string[], message: string): void {
    if (!snapshot) return
    review?.clear()
    review = createReview(snapshot.passages, suggestions)
    if (stale) review.lock()
    ui.scroll.scrollTop = 0
    status(message)
    check()
    render()
  }

  async function run(): Promise<void> {
    if (!target || busy || review || !check() || !snapshot || !ui.instruction.value.trim()) return
    if ((!doc.path || doc.dirty) && !ui.allow.checked) {
      needsConsent = true
      status('请先确认允许发送未保存内容。', true)
      render()
      return
    }
    const ticket = ++generation
    busy = true
    status('正在生成建议，原文保持不变…')
    render()
    try {
      const result = await window.api.rewriteSelection({
        target, instruction: ui.instruction.value.trim(), paragraphs: snapshot.passages.map(p => p.text)
      })
      if (generation !== ticket || !sameDocument()) return
      if (!result.ok) throw new Error(result.error)
      showReview(result.value, '只应用接受的段落，可一次撤销。')
    } catch (error) {
      if (generation === ticket) status(error instanceof Error ? error.message : '无法生成改写，请重试。', true)
    } finally {
      if (generation === ticket) {
        busy = false
        check()
        render()
      }
    }
  }

  ui.compare.onclick = () => {
    if (!sameDocument() || !snapshot || !review) return
    // 只在原位置仍是同一份选文时复用建议。不能在全文中猜测一个相似或重名的段落。
    try {
      const next = adapter.capture(snapshot)
      if (samePassages(snapshot, next)) {
        snapshot = next
        stale = false
        highlight()
        showReview(review.suggestions, '已在本机重新比对，请再次选择要应用的段落。')
        return
      }
    } catch { /* 原文范围可能已删除 */ }
    status('原选区已改动或移动。请在正文中重新选取文字，再点击「重新选择」生成新建议。', true)
  }
  ui.apply.onclick = () => {
    if (!check() || stale || !snapshot || !review || busy) return
    const choices = review.choices()
    applying = true
    try {
      adapter.apply(snapshot, choices)
      clear()
      ui.original.textContent = '在正文中选中文字，继续改写。'
      ui.read.textContent = '读取选区'
      const message = '已应用 ' + choices.filter(Boolean).length + ' 段，按 ' +
        (window.api.platform === 'darwin' ? '⌘Z' : 'Ctrl+Z') + ' 可一次撤销'
      status(message)
      notify(message)
    } catch (error) {
      status(error instanceof Error ? error.message : '应用失败，请重新比对。', true)
    } finally {
      applying = false
      render()
    }
  }
  ui.stop.onclick = () => {
    if (!busy) return
    generation++
    busy = false
    void window.api.cancelRewrite().catch(() => {})
    status('已停止，原文未改动。')
    check()
    render()
  }
  ui.instruction.value = presets['润色']
  for (const button of ui.presetButtons) button.onclick = () => {
    ui.instruction.value = presets[button.textContent as keyof typeof presets]
    render()
  }
  ui.instruction.oninput = ui.allow.onchange = render
  ui.config.onclick = configure
  ui.read.onclick = ui.reset.onclick = read
  ui.run.onclick = () => void run()
  editor.onChange(() => { if (source) check() })
  doc.subscribe(() => { if (source) check() })

  async function open(): Promise<void> {
    const ticket = ++opening
    target = undefined
    ui.destination.textContent = '正在读取模型设置…'
    read()
    ui.instruction.focus()
    try {
      const [cfg, profile] = await Promise.all([window.api.getAiConfig(), window.api.getAiProfile()])
      if (ticket !== opening) return
      const { provider, model, baseUrl } = cfg
      const location = modelLocation(cfg)
      ui.destination.textContent = location + ' · ' + (model || '未设置')
      ui.destination.title = ui.destination.textContent
      const blocked = profile.privacy.localOnly && (location !== '本机模型' || !['custom', 'ollama'].includes(provider))
      const missing = !model || (!cfg.apiKey && ['openrouter', 'siliconcloud'].includes(provider)) ||
        (provider === 'custom' && !baseUrl)
      ui.privacy.textContent = blocked ? '仅本机模式已开启，请改用本机模型。'
        : missing ? '请先在模型设置中配置并保存模型。'
        : '仅发送要求和选中文字，不附带其他笔记或会话。'
      if (!blocked && !missing) target = { provider, model, baseUrl }
    } catch {
      if (ticket !== opening) return
      ui.destination.textContent = '无法读取模型设置'
      ui.privacy.textContent = '请检查已保存的模型和隐私设置。'
    }
    render()
  }

  function close(): void {
    opening++
    clear()
    target = source = undefined
  }
  return { open, close }
}
