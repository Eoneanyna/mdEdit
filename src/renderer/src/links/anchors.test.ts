import { expect, it, vi } from 'vitest'
import { headingFor, headingsIn } from './anchors'
import { renderMarkdown } from '../ui/markdown'

it('中英文标题、强调、重复短名与 Setext 标题都能定位，代码围栏不参与', () => {
  const root = document.createElement('section')
  renderMarkdown(root, '# 01. **第一章** 导读\n\n## 开始\n\n~~~\n## 开始\n~~~\n\n## 开始\n\nMy TITLE\n====\n\n## 开始-1')
  const headings = headingsIn(root)
  expect(headings.map(h => h.slug)).toEqual(['01-第一章-导读', '开始', '开始-1', 'my-title', '开始-1-1'])
  expect(headingFor(headings, '01. 第一章 导读')).toBe(headings[0])
  expect(headingFor(headings, '开始-1')).toBe(headings[2])
  expect(headingFor(headings, 'MY-title')).toBe(headings[3])
  expect(headingFor(headings, '失效')).toBeUndefined()
})

it('相对链接与引用式链接仅在显式启用预览时可交互，HTML 和图片都不会加载', () => {
  const root = document.createElement('section')
  const openDocument = vi.fn()
  const source = '[目录](../目录.md) [说明][ref] [不安全](file:///tmp/a.md)\n\n[ref]: #标题\n\n<img src=abc>\n\n![图](./原图.png)'
  renderMarkdown(root, source)
  expect(root.querySelector('a')).toBeNull()
  renderMarkdown(root, source, { openDocument })
  expect(root.querySelector('img')).toBeNull()
  root.querySelectorAll('a').forEach(link => link.click())
  expect(openDocument.mock.calls).toEqual([['../目录.md'], ['#标题']])
})
