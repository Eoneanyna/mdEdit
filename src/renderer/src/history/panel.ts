import { DEFAULT_HISTORY_POLICY, RETENTION_DAYS, type HistoryEntry, type HistoryPolicy,
  type HistoryPreview, type HistoryScope } from '@shared/history'
import { el } from '../app/dom'
import { icon } from '../ui/icons'
import { lineDiff, renderDiff } from '../ui/text-diff'
import { baseName } from '../utils/path'
import type { createDraftTracker } from './drafts'

interface HistoryPanelOptions {
  tracker: ReturnType<typeof createDraftTracker>
  getRoot: () => HistoryScope
  getFile: () => string | null
  openCopy: (path: string) => Promise<void>
  notify: (message: string) => void
}

const date = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
})

/** Windows 上同一工作区可能有多个盘符大小写写法。 */
function samePath(a: string | null, b: string | null): boolean {
  return window.api.platform === 'win32' ? a?.toLowerCase() === b?.toLowerCase() : a === b
}

function displayPath({ path, scope }: HistoryEntry): string {
  if (!path) return '未指定保存位置'
  if (!scope) return path
  const file = path.slice(scope.length).replace(/\\/g, '/').replace(/^\//, '')
  return baseName(scope) + ' / ' + file
}

export function createHistoryPanel(options: HistoryPanelOptions) {
  const api = window.api.history
  const { tracker, notify, getRoot, getFile } = options
  const banner = el('#recovery-notice')
  const modal = document.createElement('dialog')
  modal.id = 'history-dialog'
  modal.setAttribute('aria-labelledby', 'history-title')
  modal.innerHTML = `
    <header>
      <h2 id="history-title">${icon('history')}草稿与版本历史</h2>
      <select id="history-scope" aria-label="历史记录工作区"></select>
      <button id="history-settings" aria-expanded="false" aria-controls="history-policy">${icon('sliders')}设置</button>
      <button id="close-history" aria-label="关闭历史">${icon('close')}</button>
    </header>
    <section id="history-policy" hidden>
      <div class="history-policy__controls">
        <label><input id="history-enabled" type="checkbox"> 记录本机副本</label>
        <label>保留 <select id="history-days">${RETENTION_DAYS.map(d => '<option value="' + d + '">' + d + ' 天</option>').join('')}</select></label>
        <button id="history-clear">清空此范围</button>
      </div>
      <p>仅影响上方选择的范围。副本以明文存放在本机应用数据目录。关闭后停止新增，已有记录按期清理。</p>
    </section>
    <div class="history-body">
      <section class="history-index" aria-label="历史列表">
        <div class="history-types" role="group" aria-label="历史类型">
          <button id="history-drafts">草稿</button>
          <button id="history-versions">版本</button>
        </div>
        <input id="history-query" type="search" aria-label="筛选历史记录" placeholder="按文件名或路径筛选">
        <div id="history-entries"></div>
      </section>
      <section class="history-reading" aria-label="历史内容">
        <div class="history-document" hidden>
          <strong></strong><small></small>
          <div class="history-compare">
            <span><del>磁盘</del> <ins>副本</ins></span>
            <button id="history-view">查看全文</button>
          </div>
        </div>
        <p id="history-hint"></p>
        <pre id="history-diff" tabindex="0" aria-label="内容预览"></pre>
      </section>
    </div>
    <footer>
      <span id="history-status" role="status"></span>
      <button id="history-delete">删除记录</button>
      <button id="history-restore" class="primary">另存副本…</button>
    </footer>
    <div class="history-confirm" hidden>
      <span></span><button id="history-no">取消</button><button id="history-yes">确认</button>
    </div>`
  document.body.appendChild(modal)
  const scopeInput = el<HTMLSelectElement>('#history-scope')
  const settings = el('#history-settings')
  const policyPane = el('#history-policy')
  const enabled = el<HTMLInputElement>('#history-enabled')
  const days = el<HTMLSelectElement>('#history-days')
  const drafts = el('#history-drafts')
  const versions = el('#history-versions')
  const filter = el<HTMLInputElement>('#history-query')
  const index = el('#history-entries')
  const head = el('.history-document')
  const hint = el('#history-hint')
  const diff = el('#history-diff')
  const view = el('#history-view')
  const status = el('#history-status')
  const remove = el<HTMLButtonElement>('#history-delete')
  const restore = el<HTMLButtonElement>('#history-restore')
  const confirm = el('.history-confirm')
  const scopes = new Map<string, HistoryScope>()
  let scope: HistoryScope = null
  let policy = DEFAULT_HISTORY_POLICY
  let records: HistoryEntry[] = []
  let type: HistoryEntry['type'] = 'draft'
  let selected: HistoryPreview | null = null
  let whole = false
  let generation = 0
  let action: (() => void) | undefined

  function cancelAction(): void {
    action = undefined
    confirm.hidden = true
    modal.querySelectorAll<HTMLElement>('header, #history-policy, .history-body, footer').forEach(node => { node.inert = false })
  }
  function confirmAction(message: string, next: () => void): void {
    action = next
    el('.history-confirm span').textContent = message
    confirm.hidden = false
    modal.querySelectorAll<HTMLElement>('header, #history-policy, .history-body, footer').forEach(node => { node.inert = true })
    el('#history-no').focus()
  }
  function policyControls(): void {
    enabled.checked = policy.enabled
    days.value = String(policy.days)
  }
  function back(): void { cancelAction(); policyControls(); settings.focus() }
  el('#history-no').onclick = back
  el('#history-yes').onclick = () => { const next = action; cancelAction(); next?.() }
  modal.addEventListener('cancel', event => { if (action) { event.preventDefault(); back() } })

  function setSettings(show: boolean): void {
    policyPane.hidden = !show
    settings.setAttribute('aria-expanded', String(show))
  }
  settings.onclick = () => setSettings(!!policyPane.hidden)
  function resetPreview(text: string): void {
    selected = null
    head.hidden = true
    diff.replaceChildren()
    hint.textContent = text
    remove.disabled = true
    restore.disabled = true
  }

  function display(data: HistoryPreview): void {
    const { entry, content, disk } = data
    const identical = content === disk
    head.hidden = false
    const name = el('.history-document strong')
    name.textContent = entry.name
    const origin = el('.history-document small')
    origin.textContent = displayPath(entry)
    origin.title = entry.path ?? origin.textContent
    el('.history-compare').hidden = disk === null || identical
    el('.history-compare span').hidden = whole
    view.textContent = whole ? '查看差异' : '查看全文'
    // 限制可视化开销，始终用主进程里的完整字节另存。
    const limit = 150_000
    let tip = identical ? '与当前磁盘内容一致' : data.diskHint
    if (whole || disk === null || identical) {
      diff.textContent = content.slice(0, limit)
      if (content.length > limit) tip = '这里只显示开头 15 万字符，另存会保留完整内容'
    } else {
      let offset = 0
      if (Math.max(disk.length, content.length) > limit) {
        while (offset < disk.length && disk[offset] === content[offset]) offset++
        offset = Math.max(0, offset - 500)
        tip = '长文档只显示首处差异附近的内容，另存会保留完整内容'
      }
      const parts = lineDiff(disk.slice(offset, offset + limit), content.slice(offset, offset + limit))
      renderDiff(parts, diff)
    }
    hint.textContent = tip || (content.length === 0 ? '此副本内容为空' : '')
    remove.disabled = entry.live
    remove.title = entry.live ? '正在编辑的草稿请在标签中处理' : ''
    restore.disabled = false
    diff.scrollTop = Math.max(0, (diff.querySelector<HTMLElement>('ins, del')?.offsetTop ?? 0) - 72)
  }

  async function choose(entry: HistoryEntry): Promise<void> {
    const ticket = ++generation
    resetPreview('读取中…')
    for (const row of index.querySelectorAll('button')) {
      row.setAttribute('aria-pressed', String(row.dataset.id === entry.id))
    }
    const result = await api.preview(entry.id)
    if (ticket !== generation || !modal.open) return
    if (!result.ok) return resetPreview(result.error)
    selected = result.value
    whole = false
    display(selected)
  }

  function renderList(): void {
    ++generation
    const query = filter.value.trim().toLowerCase()
    const filtered = records.filter(entry => !query ||
      (entry.name + ' ' + (entry.path ?? '')).toLowerCase().includes(query))
    for (const [button, key, label] of [[drafts, 'draft', '草稿'], [versions, 'version', '版本']] as const) {
      button.textContent = label + ' ' + filtered.filter(entry => entry.type === key).length
      button.setAttribute('aria-pressed', String(type === key))
    }
    const items = filtered.filter(entry => entry.type === type)
    // 同名文件显示目录，活动文件的历史放在最前。待恢复草稿优先于本次会话。
    items.sort((a, b) => type === 'draft' ? Number(a.live) - Number(b.live)
      : Number(samePath(b.path, getFile())) - Number(samePath(a.path, getFile())))
    index.replaceChildren(...items.map(entry => {
      const row = document.createElement('button')
      row.className = 'history-entry'
      row.dataset.id = entry.id
      row.title = entry.path ?? entry.name
      const title = document.createElement('strong')
      title.textContent = entry.name
      const meta = document.createElement('small')
      const tag = entry.conflict ? '外部冲突' : entry.type === 'draft' ? (entry.live ? '编辑中' : '待恢复') : '保存前'
      meta.textContent = tag + ' · ' + date.format(entry.time)
      row.append(title, meta)
      if (entry.path && (!entry.scope || entry.path.slice(entry.scope.length).replace(/^[\\/]/, '') !== entry.name)) {
        const path = document.createElement('small')
        path.textContent = entry.scope ? entry.path.slice(entry.scope.length).replace(/^[\\/]/, '') : entry.path
        row.appendChild(path)
      }
      row.onclick = () => void choose(entry)
      return row
    }))
    status.textContent = policy.enabled ? '仅本机 · 保留 ' + policy.days + ' 天' : '此范围已停止记录'
    if (!items.length) resetPreview(query ? '没有符合条件的记录' : type === 'draft'
      ? '暂无草稿。文档有未保存的修改时，会在这里保留本机副本。'
      : '暂无历史版本。修改并保存已有文件后，可在这里查看保存前的内容。')
    else void choose(items[0])
  }

  async function load(preferred?: HistoryEntry['type']): Promise<void> {
    const ticket = ++generation
    records = []
    index.replaceChildren()
    resetPreview('正在加载本机历史…')
    const result = await api.list(scope)
    if (!modal.open || ticket !== generation) return
    if (!result.ok) return resetPreview(result.error)
    records = result.value.entries
    policy = result.value.policy
    policyControls()
    type = preferred ?? (records.some(item => item.type === 'draft' && !item.live) ||
      !records.some(item => item.type === 'version') ? 'draft' : 'version')
    renderList()
  }

  async function updateNotice(): Promise<void> {
    const result = await api.overview()
    if (!result.ok) return notify('无法获取本机历史，请检查应用数据目录')
    const count = result.value.scopes.reduce((sum, row) => sum + row.recoverable, 0)
    banner.hidden = count === 0
    el('#recovery-notice span').textContent = '有 ' + count + ' 份上次未保存的草稿'
    if (modal.open) updateScopeLabels(result.value.scopes)
  }

  function updateScopeLabels(summary: Array<{ scope: HistoryScope; recoverable: number }>): void {
    const root = getRoot()
    scopeInput.replaceChildren(...[...scopes].map(([id, value]) => {
      const count = summary.find(item => samePath(item.scope, value))?.recoverable ?? 0
      const item = document.createElement('option')
      item.value = id
      item.selected = samePath(scope, value)
      item.textContent = (value ? (samePath(root, value) ? '当前 · ' + baseName(value) : value) : '独立文档') +
        (count ? ' · ' + count + ' 待恢复' : '')
      return item
    }))
    scopeInput.title = scope ?? '独立文档'
  }

  async function open(recovery = false): Promise<void> {
    if (modal.open || document.querySelector('dialog[open]')) return
    setSettings(false)
    filter.value = ''
    resetPreview('正在加载本机历史…')
    modal.showModal()
    await tracker.flush()
    const result = await api.overview()
    if (!modal.open) return
    if (!result.ok) return resetPreview(result.error)
    scopes.clear()
    const root = getRoot()
    const available = [root, null, ...result.value.scopes.map(row => row.scope)]
    const pending = result.value.scopes.find(item => item.recoverable)
    scope = recovery && pending ? pending.scope : root
    for (const value of available) {
      if (![...scopes.values()].some(item => samePath(item, value))) scopes.set(String(scopes.size), value)
    }
    updateScopeLabels(result.value.scopes)
    await load(recovery ? 'draft' : undefined)
  }

  scopeInput.onchange = () => {
    scope = scopes.get(scopeInput.value) ?? null
    scopeInput.title = scope ?? '独立文档'
    filter.value = ''
    void load()
  }
  filter.oninput = renderList
  drafts.onclick = () => { type = 'draft'; renderList() }
  versions.onclick = () => { type = 'version'; renderList() }
  view.onclick = () => { whole = !whole; if (selected) display(selected) }

  async function applyPolicy(next: HistoryPolicy): Promise<void> {
    const target = scope
    const resume = next.enabled && !policy.enabled
    const result = await api.configure(target, next)
    if (result.ok && resume) tracker.resume(target)
    if (!modal.open || scope !== target) return
    if (!result.ok) { status.textContent = result.error; policyControls(); return }
    await load(type)
    await updateNotice()
  }
  enabled.onchange = () => void applyPolicy({ ...policy, enabled: enabled.checked })
  days.onchange = () => {
    const next = { ...policy, days: Number(days.value) as HistoryPolicy['days'] }
    if (next.days < policy.days) confirmAction('超过 ' + next.days + ' 天的副本会立即删除。缩短保留期？', () => void applyPolicy(next))
    else void applyPolicy(next)
  }
  el('#history-clear').onclick = () => confirmAction('清空此范围的草稿和版本？原文件与已打开的内容会保留。', async () => {
    const target = scope
    await tracker.flush()
    const result = await api.clear(target)
    if (!result.ok) { status.textContent = result.error; return }
    await load(type)
    await updateNotice()
  })
  remove.onclick = () => {
    const entry = selected?.entry
    if (!entry || entry.live) return
    confirmAction('删除这条本机记录？原文件会保留。', async () => {
      const result = await api.remove(entry.id)
      if (!result.ok) { status.textContent = result.error; return }
      await load(type)
      await updateNotice()
    })
  }
  restore.onclick = async () => {
    if (!selected || restore.disabled) return
    restore.disabled = true
    const result = await api.restore(selected.entry.id)
    restore.disabled = false
    if (!result.ok) { status.textContent = result.error; return }
    if (result.value) {
      modal.close()
      await options.openCopy(result.value)
      notify('已另存副本 ' + baseName(result.value))
      await updateNotice()
    }
  }
  modal.onclose = () => {
    ++generation
    cancelAction()
    resetPreview('')
    index.replaceChildren()
    records = []
  }
  el('#close-history').onclick = () => modal.close()
  el('#btn-history').onclick = () => void open()
  el('#review-drafts').onclick = () => void open(true)
  el('#dismiss-drafts').onclick = () => { banner.hidden = true }
  api.onWarning(notify)
  return { open, updateNotice }
}
