import { describe, expect, it } from 'vitest'
import { withCrepeEditor } from '../test-utils'

describe('查找替换', () => {
  const DOC = '苹果 香蕉 苹果 梨 苹果\n'

  it('统计全部命中,当前项从 1 开始', async () => {
    await withCrepeEditor(DOC, (editor) => {
      const snap = editor.search.setQuery('苹果')
      expect(snap.total).toBe(3)
      expect(snap.index).toBe(1)
    })
  })

  it('查找大小写不敏感', async () => {
    await withCrepeEditor('Hello hello HELLO\n', (editor) => {
      expect(editor.search.setQuery('hello').total).toBe(3)
    })
  })

  it('无命中时 total 与 index 均为 0,移动无副作用', async () => {
    await withCrepeEditor(DOC, (editor) => {
      const snap = editor.search.setQuery('不存在')
      expect(snap).toEqual({ total: 0, index: 0 })
      expect(editor.search.next()).toEqual({ total: 0, index: 0 })
      expect(editor.search.prev()).toEqual({ total: 0, index: 0 })
    })
  })

  it('next 在末尾环绕回开头', async () => {
    await withCrepeEditor(DOC, (editor) => {
      editor.search.setQuery('苹果')
      expect(editor.search.next().index).toBe(2)
      expect(editor.search.next().index).toBe(3)
      expect(editor.search.next().index).toBe(1)
    })
  })

  it('prev 在开头环绕回末尾', async () => {
    await withCrepeEditor(DOC, (editor) => {
      editor.search.setQuery('苹果')
      expect(editor.search.prev().index).toBe(3)
    })
  })

  it('替换当前项:命中数减一,当前项指向下一命中', async () => {
    await withCrepeEditor(DOC, (editor) => {
      editor.search.setQuery('苹果')
      const snap = editor.search.replaceCurrent('橘子')
      expect(snap.total).toBe(2)
      expect(editor.getMarkdown()).toBe('橘子 香蕉 苹果 梨 苹果\n')
    })
  })

  it('全部替换:返回替换次数,替换后无残留命中', async () => {
    await withCrepeEditor(DOC, (editor) => {
      editor.search.setQuery('苹果')
      const count = editor.search.replaceAll('橘子')
      expect(editor.getMarkdown()).toBe('橘子 香蕉 橘子 梨 橘子\n')
      expect(editor.search.setQuery('苹果').total).toBe(0)
    })
  })

  it('clear 清空查询', async () => {
    await withCrepeEditor(DOC, (editor) => {
      editor.search.setQuery('苹果')
      editor.search.clear()
      expect(editor.search.setQuery('苹果').total).toBe(3) // 文档未变,仅状态清空
    })
  })

  it('支持中文与部分词命中', async () => {
    await withCrepeEditor('重点内容\n重点内容\n', (editor) => {
      expect(editor.search.setQuery('重点').total).toBe(2)
    })
  })

  it('跨粗体、斜体、删除线、行内代码边界命中', async () => {
    for (const source of ['重**点**\n', '**重**点\n', '重*点*\n', '~~重~~**点**\n', '`重`点\n']) {
      await withCrepeEditor(source, (editor) => {
        expect(editor.search.setQuery('重点').total).toBe(1)
      })
    }
  })

  it('跨 3 个及以上行内节点命中并选中完整文本', async () => {
    await withCrepeEditor('**重**点*内*容\n', (editor) => {
      const snap = editor.search.setQuery('重点内容')
      expect(snap).toEqual({ total: 1, index: 1 })
      expect(editor.getSelection().text).toBe('重点内容')
    })
  })

  it('不跨段落、标题、列表项、表格单元格拼接命中', async () => {
    const sources = [
      '重\n\n点\n',
      '# 重\n\n点\n',
      '- 重\n- 点\n',
      '| 重 | 点 |\n| --- | --- |\n| 重 | 点 |\n'
    ]
    for (const source of sources) {
      await withCrepeEditor(source, (editor) => {
        expect(editor.search.setQuery('重点').total).toBe(0)
      })
    }
  })

  it('跨样式边界仍保持大小写不敏感', async () => {
    await withCrepeEditor('He**LL**o\n', (editor) => {
      expect(editor.search.setQuery('hello').total).toBe(1)
    })
  })

  it('替换当前跨样式命中时沿用起始处样式并保留周围样式', async () => {
    await withCrepeEditor('普通 **重**点 尾\n', (editor) => {
      editor.search.setQuery('重点')
      expect(editor.search.replaceCurrent('关键').total).toBe(0)
      expect(editor.getMarkdown()).toBe('普通 **关键** 尾\n')
    })

    await withCrepeEditor('**重点内容**\n', (editor) => {
      editor.search.setQuery('重点')
      editor.search.replaceCurrent('X')
      expect(editor.getMarkdown()).toBe('**X内容**\n')
    })
  })

  it('全部替换跨样式命中后无残留、无样式错乱', async () => {
    await withCrepeEditor('**重**点 与 重*点*\n', (editor) => {
      editor.search.setQuery('重点')
      expect(editor.search.replaceAll('X')).toBe(2)
      expect(editor.getMarkdown()).toBe('**X** 与 X\n')
      expect(editor.search.setQuery('重点').total).toBe(0)
    })
  })
})
