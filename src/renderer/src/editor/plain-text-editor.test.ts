import { describe, expect, it } from 'vitest'
import { withCrepeEditor } from '../test-utils'
import { PlainTextEditor } from './plain-text-editor'

const TXT_FIXTURE = [
  '# 标题',
  '',
  '* 列表项',
  '',
  '**粗体** 与 `代码`',
  '',
  '| 表头 |',
  '| --- |',
  '| 单元格 |',
  '',
  '1. 有序 [链接](https://example.com)',
  ''
].join('\n')

describe('纯文本模式往返', () => {
  it('含 Markdown 语法的 .txt 打开再保存内容逐字节不变', async () => {
    await withCrepeEditor('', async (editor) => {
      editor.setMode('text')
      editor.setMarkdown(TXT_FIXTURE)
      expect(editor.getMode()).toBe('text')
      expect(editor.getMarkdown()).toBe(TXT_FIXTURE)
    })
  })

  it('编辑后只改编辑处,其余字符(含 # * | ` [])不被转义或结构化', async () => {
    await withCrepeEditor('', async (editor) => {
      editor.setMode('text')
      editor.setMarkdown(TXT_FIXTURE)
      editor.search.setQuery('粗体')
      editor.search.replaceCurrent('加粗')
      const out = editor.getMarkdown()
      expect(out).toContain('**加粗** 与 `代码`')
      expect(out).toContain('# 标题')
      expect(out).toContain('| --- |')
      expect(out).toContain('[链接](https://example.com)')
      expect(out.replace('**加粗**', '**粗体**')).toBe(TXT_FIXTURE)
    })
  })

  it('CRLF 换行风格保留', async () => {
    await withCrepeEditor('', async (editor) => {
      editor.setMode('text')
      editor.setMarkdown('# 标题\r\n正文\r\n')
      expect(editor.getMarkdown()).toBe('# 标题\r\n正文\r\n')
    })
  })

  it('切回 Markdown 模式后恢复所见即所得解析', async () => {
    await withCrepeEditor('', async (editor) => {
      editor.setMode('text')
      editor.setMarkdown('# 标题\n')
      editor.setMode('markdown')
      editor.setMarkdown('# 标题\n\n**粗体**\n')
      expect(editor.getMarkdown()).toBe('# 标题\n\n**粗体**\n')
    })
  })
})

describe('PlainTextEditor 搜索', () => {
  function mount(): { editor: PlainTextEditor; host: HTMLElement } {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const editor = new PlainTextEditor({ onInput: () => undefined })
    host.appendChild(editor.element)
    return { editor, host }
  }

  it('跨 # ** 等字符的查询命中并高亮,大小写不敏感', () => {
    const { editor } = mount()
    editor.setContent('# 标题\n**重点** 与 重点\n')
    expect(editor.search.setQuery('重点')).toEqual({ total: 2, index: 1 })
    expect(editor.element.querySelectorAll('.search-hit')).toHaveLength(2)
    expect(editor.element.querySelectorAll('.search-hit--current')).toHaveLength(1)
    editor.setContent('Hello hello\n')
    expect(editor.search.setQuery('hello')).toEqual({ total: 2, index: 1 })
    editor.destroy()
  })

  it('替换当前与全部替换不改动其余文本', () => {
    const { editor } = mount()
    editor.setContent('a#b a*b\n')
    editor.search.setQuery('a#b')
    expect(editor.search.replaceCurrent('X')).toEqual({ total: 0, index: 0 })
    expect(editor.getContent()).toBe('X a*b\n')
    editor.setContent('重**点** 重*点*\n')
    editor.search.setQuery('重**点**')
    expect(editor.search.replaceAll('Y')).toBe(1)
    expect(editor.getContent()).toBe('Y 重*点*\n')
    editor.destroy()
  })
})
