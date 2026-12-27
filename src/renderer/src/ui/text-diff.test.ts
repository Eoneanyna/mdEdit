import { expect, it } from 'vitest'
import { inlineDiff, lineDiff, renderDiff } from './text-diff'

it('逐字比较不拆开 emoji，合并相邻修改并原样展示 HTML', () => {
  const parts = inlineDiff('你好👩‍💻世界', '你好🌻世界')
  expect(parts).toEqual([
    { kind: 'same', text: '你好' }, { kind: 'remove', text: '👩‍💻' },
    { kind: 'add', text: '🌻' }, { kind: 'same', text: '世界' }
  ])
  const view = document.createElement('div')
  renderDiff(inlineDiff('', '<img src=x>'), view)
  expect(view.querySelector('img')).toBeNull()
  expect(view.textContent).toBe('<img src=x>')
})

it('首尾、空文本、重复行和超限差异都能还原前后文', () => {
  for (const [before, after] of [
    ['a\nb\n旧\na\n', 'a\nb\n新\na\n'], ['', '第一行\n'], ['\r\n', ''],
    ['重复\n中间\n重复\n', '中间\n重复'], ['旧\n'.repeat(3000), '新\n'.repeat(3000)]
  ]) {
    const parts = lineDiff(before, after)
    expect(parts.filter(p => p.kind !== 'add').map(p => p.text).join('')).toBe(before)
    expect(parts.filter(p => p.kind !== 'remove').map(p => p.text).join('')).toBe(after)
  }
})
