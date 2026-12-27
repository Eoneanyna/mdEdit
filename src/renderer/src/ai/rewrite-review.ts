import { el } from '../app/dom'
import { inlineDiff, renderDiff } from '../ui/text-diff'
import type { Passage } from '../editor/rewrite'

type Decision = 'accept' | 'reject' | 'pending' | 'same'

/** 这里只记录审阅决定。正文的唯一写入口是面板底部的应用按钮。 */
export function createReview(passages: Passage[], suggestions: string[]) {
  const items = el('#rewrite-items')
  const apply = el<HTMLButtonElement>('#rewrite-apply')
  const preview = el<HTMLButtonElement>('#rewrite-view')
  const acceptAll = el<HTMLButtonElement>('#rewrite-accept-all')
  const rejectAll = el<HTMLButtonElement>('#rewrite-reject-all')
  const states: Decision[] = passages.map((p, i) => p.text === suggestions[i] ? 'same' : 'pending')
  const count = states.filter(d => d !== 'same').length
  let locked = false
  let clean = false
  items.replaceChildren()
  const rows = passages.map(({ text }, i) => {
    const row = document.createElement('article')
    row.className = 'rewrite-item'
    row.innerHTML = `<header><strong>第 ${i + 1} 段</strong>
      <button data-choice="reject" aria-pressed="false">拒绝</button>
      <button data-choice="accept" aria-pressed="false">接受</button></header>
      <p></p>`
    const buttons = row.querySelectorAll('button')
    const diff = row.querySelector('p')!
    renderDiff(inlineDiff(text, suggestions[i]), diff)
    const final = document.createElement('p')
    final.hidden = true
    row.appendChild(final)
    if (states[i] === 'same') {
      row.querySelector('header')!.textContent = '第 ' + (i + 1) + ' 段 · 无变化'
    } else for (const button of buttons) {
      const decision = button.dataset.choice as Decision
      button.onclick = () => {
        states[i] = states[i] === decision ? 'pending' : decision
        sync()
      }
    }
    items.appendChild(row)
    return { row, buttons, diff, final }
  })
  function sync(): void {
    const accepted = states.filter(d => d === 'accept').length
    const rejected = states.filter(d => d === 'reject').length
    el('#rewrite-summary').textContent = count ? '已接受 ' + accepted + ' / ' + count + ' 段' : '无需修改'
    apply.disabled = locked || !accepted
    apply.textContent = accepted ? '应用 ' + accepted + ' 段' : '应用所选'
    acceptAll.disabled = locked || accepted === count
    rejectAll.disabled = locked || rejected === count
    preview.setAttribute('aria-pressed', String(clean))
    preview.textContent = clean ? '查看差异' : '预览结果'
    rows.forEach(({ row, buttons, diff, final }, i) => {
      row.dataset.decision = states[i]
      diff.hidden = clean
      final.hidden = !clean
      if (clean) final.textContent = states[i] === 'accept' ? suggestions[i] : passages[i].text
      for (const button of buttons) {
        button.disabled = locked
        button.setAttribute('aria-pressed', String(button.dataset.choice === states[i]))
      }
    })
  }
  const setAll = (choice: Decision): void => {
    states.forEach((d, i) => { if (d !== 'same') states[i] = choice })
    sync()
  }
  acceptAll.onclick = () => setAll('accept')
  rejectAll.onclick = () => setAll('reject')
  preview.onclick = () => { clean = !clean; sync() }
  sync()
  return {
    suggestions,
    choices: () => states.map((d, i) => d === 'accept' ? suggestions[i] : null),
    lock: () => { locked = true; clean = false; sync() },
    clear: () => {
      acceptAll.onclick = rejectAll.onclick = preview.onclick = null
      items.replaceChildren()
    }
  }
}
