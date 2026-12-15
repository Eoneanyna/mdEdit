import type { Root, Table } from 'mdast'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { describe, expect, it } from 'vitest'
import { withCrepeEditor } from '../test-utils'

const parser = unified().use(remarkParse).use(remarkGfm)

/** 保存结果必须仍能被 GFM 解析器识别为表格,返回其节点 */
function parsedTables(markdown: string): Table[] {
  const tree = parser.parse(markdown) as Root
  return tree.children.filter((node): node is Table => node.type === 'table')
}

/**
 * 表格原样保留回归:打开含表格的 Markdown 不做编辑直接保存,必须逐字节一致,
 * 包括分隔行破折号数量、对齐冒号与单元格空格风格。
 */

describe('表格分隔行原样保留', () => {
  it('短分隔行 | --- | 不被改写为列宽', async () => {
    const source = '| A | B |\n| --- | --- |\n| 1 | 2 |\n'
    await withCrepeEditor(source, (editor) => {
      expect(editor.getMarkdown()).toBe(source)
    })
  })

  it('对齐冒号(:---: / ---:)逐字节保留', async () => {
    const source = '| 左 | 中 | 右 |\n| :--- | :---: | ---: |\n| 1 | 2 | 3 |\n'
    await withCrepeEditor(source, (editor) => {
      expect(editor.getMarkdown()).toBe(source)
    })
  })

  it('中文列宽与单元格空格风格保留', async () => {
    const source =
      '| 里程碑 | 内容   | 状态 |\n| ------ | ------ | ---- |\n| M1     | 脚手架 | 完成 |\n'
    await withCrepeEditor(source, (editor) => {
      expect(editor.getMarkdown()).toBe(source)
    })
  })

  it('同文档其他语法(引用块、列表)不回归', async () => {
    const source =
      '> 引用\n\n- 列表项\n\n| A |\n| --- |\n| 1 |\n\n```js\nlet a = 1\n```\n'
    await withCrepeEditor(source, (editor) => {
      expect(editor.getMarkdown()).toBe(source)
    })
  })

  it('文档含多个表格时逐个保留', async () => {
    const source =
      '| A |\n| --- |\n| 1 |\n\n中间段落\n\n| B |\n| :---: |\n| 2 |\n'
    await withCrepeEditor(source, (editor) => {
      expect(editor.getMarkdown()).toBe(source)
    })
  })

  it('编辑单元格后仍为合法 GFM,对齐冒号不丢失', async () => {
    const source = '| 左 | 右 |\n| :--- | ---: |\n| 1 | 2 |\n'
    await withCrepeEditor(source, (editor) => {
      editor.search.setQuery('2')
      editor.search.replaceCurrent('22')
      const out = editor.getMarkdown()
      const [table] = parsedTables(out)
      expect(table).toBeDefined()
      expect(table!.align).toEqual(['left', 'right'])
      // mdast 的 children 不含表头行:表头 + 2 行数据
      expect(table!.children).toHaveLength(2)
      // 分隔行里冒号仍分别位于首列开头、次列结尾
      const separator = out.split('\n')[1]!
      const cells = separator.split('|').slice(1, -1).map((cell) => cell.trim())
      expect(cells[0]).toMatch(/^:-+$/)
      expect(cells[1]).toMatch(/^-+:$/)
    })
  })

  it('增删行列后仍为合法 GFM 表格', async () => {
    const source = '| A | B |\n| --- | --- |\n| 1 | 2 |\n'
    await withCrepeEditor(source, (editor) => {
      // 用全文替换模拟结构变化:新增一列一行
      const next = '| A | B | C |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |\n'
      editor.setMarkdown(next)
      const out = editor.getMarkdown()
      const [table] = parsedTables(out)
      expect(table).toBeDefined()
      expect(table!.align).toEqual([null, null, null])
      // mdast 的 children 不含表头行:表头 + 3 行数据
      expect(table!.children).toHaveLength(3)
      for (const row of table!.children) expect(row.children).toHaveLength(3)
      // 第二次保存不再变化
      editor.setMarkdown(out)
      expect(editor.getMarkdown()).toBe(out)
    })
  })
})
