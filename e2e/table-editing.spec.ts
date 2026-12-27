/**
 * 事项 #19 表格编辑端到端验收（真实 Electron 打包产物）：
 * F1 右键多行/多列选区删除、表头提升与整表边界；
 * F2 原生「编辑 → 表格」菜单、整列对齐、多标签隔离与 .txt 兜底；
 * F3 图形化网格选择器、自定义行列、默认无显式对齐与插入位置。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { launchApp, makeWorkspace, type AppHarness, type PageHooks } from './helpers'

const THREE_BY_FOUR = [
  '| A | B | C |',
  '| --- | --- | --- |',
  '| 1 | 2 | 3 |',
  '| 4 | 5 | 6 |',
  '| 7 | 8 | 9 |',
  ''
].join('\n')

/** 撤销/重做快捷键：macOS 用 Meta，其余平台用 Control */
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'
const UNDO_KEY = `${MOD}+z`
const REDO_KEY = `${MOD}+Shift+z`

/** 应用自定义的顶级菜单（不含 macOS 系统自动追加的应用菜单） */
const APP_TOP_MENUS = ['文件', '编辑', '视图', 'AI', '帮助']

let harness: AppHarness | undefined

test.beforeEach(async () => {
  harness = await launchApp()
})

test.afterEach(async () => {
  const current = harness
  harness = undefined
  if (current) await current.dispose()
})

async function openContent(win: Page, name: string, content: string): Promise<string> {
  const file = join(makeWorkspace({ [name]: content }), name)
  await win.evaluate((p: string) => (window as unknown as PageHooks).__actions.openPath(p), file)
  await expect.poll(() => win.evaluate(() => (window as unknown as PageHooks).__doc.name)).toBe(name)
  return file
}

function markdown(win: Page): Promise<string> {
  return win.evaluate(() => (window as unknown as PageHooks).__editor.getMarkdown())
}

async function dragCells(
  win: Page,
  fromRow: number,
  fromCol: number,
  toRow: number,
  toCol: number
): Promise<void> {
  const rows = win.locator('.ProseMirror table.children > tbody > tr')
  const from = await rows.nth(fromRow).locator('th, td').nth(fromCol).boundingBox()
  const to = await rows.nth(toRow).locator('th, td').nth(toCol).boundingBox()
  expect(from).not.toBeNull()
  expect(to).not.toBeNull()
  await win.mouse.move(from!.x + from!.width / 2, from!.y + from!.height / 2)
  await win.mouse.down()
  await win.mouse.move(to!.x + to!.width / 2, to!.y + to!.height / 2, { steps: 10 })
  await win.mouse.up()
}

async function rightClickCell(win: Page, row: number, col: number, header = false): Promise<void> {
  const selector = header ? 'th' : 'td'
  await win.locator('.ProseMirror table.children > tbody > tr').nth(row).locator(selector).nth(col).click({ button: 'right' })
}

/**
 * 左键点击单元格并等待 ProseMirror 选区同步到该格。
 * Chromium 的 selectionchange 是异步任务，普通 click 返回时编辑器 state 可能仍指向上一个格子，
 * 此时立刻触发原生菜单/键盘输入会作用在旧选区。
 * 传入 { caret: 'start' } 时点击单元格左内边缘，让光标稳定落在文本开头（不依赖字体度量）。
 */
async function clickCell(win: Page, row: number, col: number, options: { caret?: 'start' } = {}): Promise<void> {
  const cell = contentRows(win).nth(row).locator('th, td').nth(col)
  if (options.caret === 'start') {
    const box = await cell.boundingBox()
    expect(box).not.toBeNull()
    await cell.click({ position: { x: 6, y: Math.floor(box!.height / 2) } })
  } else {
    await cell.click()
  }
  await expect.poll(() => win.evaluate(([r, c]) => {
    const view = (window as unknown as {
      __editor: { getView?: () => { state: { selection: { from: number } }; domAtPos: (pos: number) => { node: Node } } | null }
    }).__editor.getView?.()
    const target = document.querySelectorAll('.ProseMirror table.children > tbody > tr')[r]?.children[c] ?? null
    if (!view || !target) return false
    const { node } = view.domAtPos(view.state.selection.from)
    const element = node instanceof Element ? node : node.parentElement
    return Boolean(element && target.contains(element))
  }, [row, col] as const)).toBe(true)
}

/**
 * 用真实鼠标拖选段落内指定子串（跨平台稳定，不依赖像素偏移或字体度量）：
 * 从子串首字符的文本矩形左侧拖到末字符矩形右侧，再断言实际 DOM 选区包含该子串。
 */
async function dragSelectText(win: Page, paragraphIndex: number, text: string): Promise<void> {
  const rects = await win.evaluate(([index, target]) => {
    const p = document.querySelectorAll('.ProseMirror > p')[index]
    if (!p) return null
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT)
    const entries: Array<{ node: Text; start: number }> = []
    let combined = ''
    let node: Node | null
    while ((node = walker.nextNode())) {
      const textNode = node as Text
      entries.push({ node: textNode, start: combined.length })
      combined += textNode.textContent ?? ''
    }
    const found = combined.indexOf(target)
    if (found < 0) return null
    const locate = (pos: number): { node: Text; offset: number } | null => {
      for (const entry of entries) {
        const length = entry.node.textContent?.length ?? 0
        if (pos <= entry.start + length) return { node: entry.node, offset: pos - entry.start }
      }
      return null
    }
    const start = locate(found)
    const end = locate(found + target.length)
    if (!start || !end) return null
    const range = document.createRange()
    range.setStart(start.node, start.offset)
    range.setEnd(end.node, end.offset)
    const rects = Array.from(range.getClientRects())
      .filter((rect) => rect.width > 0 && rect.height > 0)
      .map((rect) => ({
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom
      }))
    // 按视觉位置排序（先上后左），不依赖 getClientRects 在不同平台/对齐方式下的顺序
    rects.sort((a, b) => (Math.abs(a.top - b.top) > 1 ? a.top - b.top : a.left - b.left))
    return rects
  }, [paragraphIndex, text] as const)
  expect(rects, `找不到要拖选的文字：${text}`).not.toBeNull()
  expect(rects!.length).toBeGreaterThan(0)
  const first = rects![0]!
  const last = rects![rects!.length - 1]!
  const midY = (rect: { top: number; bottom: number }): number => rect.top + (rect.bottom - rect.top) / 2
  const firstY = midY(first)
  const lastY = midY(last)
  await win.mouse.move(first.left + 1, firstY)
  await win.mouse.down()
  if (Math.abs(lastY - firstY) < 1) {
    await win.mouse.move(last.right - 1, firstY, { steps: 12 })
  } else {
    await win.mouse.move(first.right - 1, firstY, { steps: 6 })
    await win.mouse.move(last.left + 1, lastY, { steps: 6 })
    await win.mouse.move(last.right - 1, lastY, { steps: 6 })
  }
  await win.mouse.up()
  await expect.poll(() => win.evaluate(() => window.getSelection()?.toString() ?? '')).toContain(text)
  // ProseMirror 通过 selectionchange 异步同步内部选区；等待 state.selection 也覆盖目标文字后再打开原生菜单
  await expect.poll(() => win.evaluate((target) => {
    const view = (window as unknown as {
      __editor: {
        getView?: () => {
          state: {
            selection: { from: number; to: number }
            doc: { textBetween: (from: number, to: number, blockSeparator?: string, leafText?: string) => string }
          }
        } | null
      }
    }).__editor.getView?.()
    if (!view) return false
    return view.state.doc.textBetween(view.state.selection.from, view.state.selection.to, '\n', '\n').includes(target)
  }, text)).toBe(true)
}

/**
 * 左键点击正文段落并等待 ProseMirror 选区同步进该段落（同样是 selectionchange 异步问题）。
 * 若选区尚未同步，原生菜单会读到上一个选区（例如仍在表格内），导致插入位置漂移。
 */
async function clickParagraph(win: Page, index = 0): Promise<void> {
  await win.locator('.ProseMirror > p').nth(index).click()
  await expect.poll(() => win.evaluate((i) => {
    const view = (window as unknown as {
      __editor: {
        getView?: () => {
          state: { selection: { from: number; to: number } }
          domAtPos: (pos: number) => { node: Node }
        } | null
      }
    }).__editor.getView?.()
    const target = document.querySelectorAll('.ProseMirror > p')[i] ?? null
    if (!view || !target) return false
    if (view.state.selection.from !== view.state.selection.to) return false
    const { node } = view.domAtPos(view.state.selection.from)
    const element = node instanceof Element ? node : node.parentElement
    return Boolean(element && target.contains(element))
  }, index)).toBe(true)
}

/** Crepe 的 TableNodeView 每个表格渲染一个 drag-preview 空表 + 一个真实 table.children */
function contentTables(win: Page): Locator {
  return win.locator('.ProseMirror table.children')
}

/** 真实内容表格里的行（不含 drag-preview 空表） */
function contentRows(win: Page): Locator {
  return win.locator('.ProseMirror table.children > tbody > tr')
}

/** 判断当前选区（ProseMirror 的 contenteditable 根拿到焦点，选区落在单元格文字内）是否位于指定表格 */
function selectionInsideTable(win: Page, tableIndex: number): Promise<boolean> {
  return win.evaluate((index: number) => {
    const selection = window.getSelection()
    if (!selection || selection.rangeCount === 0) return false
    const node = selection.anchorNode
    const element = node instanceof Element ? node : node?.parentElement ?? null
    const cell = element?.closest('td, th') ?? null
    const table = cell?.closest('table.children') ?? null
    const tables = Array.from(document.querySelectorAll('.ProseMirror table.children'))
    return table !== null && tables.indexOf(table) === index
  }, tableIndex)
}

function popupLabels(win: Page): Promise<string[]> {
  return win.locator('.popup__item').allTextContents()
}

async function clickMenuChannel(app: AppHarness['app'], channel: string): Promise<void> {
  await app.evaluate(({ BrowserWindow }, name) => {
    BrowserWindow.getAllWindows()[0]?.webContents.send(name)
  }, channel)
}

async function tableMenuInfo(app: AppHarness['app']): Promise<{
  top: string[]
  tableLabels: string[]
  enabled: Array<{ label: string; enabled: boolean }>
}> {
  return app.evaluate(({ Menu }) => {
    const menu = Menu.getApplicationMenu()
    const top = menu?.items.map((item) => item.label) ?? []
    const edit = menu?.items.find((item) => item.label === '编辑')
    const table = edit?.submenu?.items.find((item) => item.label === '表格')
    return {
      top,
      tableLabels: table?.submenu?.items.map((item) => item.label) ?? [],
      enabled:
        table?.submenu?.items.map((item) => ({ label: item.label, enabled: item.enabled })) ?? []
    }
  })
}

async function clickTableMenuItem(app: AppHarness['app'], label: string): Promise<void> {
  await app.evaluate(({ Menu }, target) => {
    const edit = Menu.getApplicationMenu()?.items.find((item) => item.label === '编辑')
    const table = edit?.submenu?.items.find((item) => item.label === '表格')
    table?.submenu?.items.find((item) => item.label === target)?.click()
  }, label)
}

test('F1 拖选多行后选区内右键保留选区并一次删除，Ctrl+Z/Shift+Z 可撤销重做', async () => {
  const { win } = harness!
  await openContent(win, 'table.md', THREE_BY_FOUR)
  await expect(win.locator('.ProseMirror td')).toHaveCount(9)

  await dragCells(win, 1, 0, 2, 2)
  await expect.poll(() => win.locator('.selectedCell').count()).toBe(6)

  await rightClickCell(win, 2, 1)
  await expect.poll(() => win.locator('.selectedCell').count()).toBe(6)
  expect(await popupLabels(win)).toContain('删除选中的 2 行')
  await win.locator('.popup__item', { hasText: '删除选中的 2 行' }).click()

  await expect.poll(() => markdown(win)).toBe('| A | B | C |\n| - | - | - |\n| 7 | 8 | 9 |\n')
  expect(await win.evaluate(() => document.activeElement?.classList.contains('ProseMirror'))).toBe(true)

  await win.keyboard.press(UNDO_KEY)
  await expect.poll(() => markdown(win)).toBe(THREE_BY_FOUR)
  await win.keyboard.press(REDO_KEY)
  await expect.poll(() => markdown(win)).toBe('| A | B | C |\n| - | - | - |\n| 7 | 8 | 9 |\n')
})

test('F1 拖选多列后右键只删选中列；选区外右键只删落点当前行', async () => {
  const { win } = harness!
  await openContent(win, 'table.md', THREE_BY_FOUR)

  await dragCells(win, 0, 0, 3, 1)
  await rightClickCell(win, 1, 1)
  expect(await popupLabels(win)).toContain('删除选中的 2 列')
  await win.locator('.popup__item', { hasText: '删除选中的 2 列' }).click()
  await expect.poll(() => markdown(win)).toContain('| C |')
  // remark-stringify 会按列宽规范化分隔行（单列表格输出 `| - |`）
  expect(await markdown(win)).toBe('| C |\n| - |\n| 3 |\n| 6 |\n| 9 |\n')

  // 重置文档，验证选区外右键切换目标
  await win.evaluate((src: string) => (window as unknown as PageHooks).__editor.setMarkdown(src), THREE_BY_FOUR)
  await expect(win.locator('.ProseMirror td')).toHaveCount(9)
  await dragCells(win, 1, 0, 2, 1)
  await expect.poll(() => win.locator('.selectedCell').count()).toBe(4)
  await rightClickCell(win, 2, 2)
  expect(await popupLabels(win)).toContain('删除当前行')
  expect(await popupLabels(win)).not.toContain('删除选中的 2 行')
  await win.locator('.popup__item', { hasText: '删除当前行' }).click()
  // 删除落点第 3 数据行后表格被规范化序列化，分隔行按列宽写成 `| - | - | - |`
  await expect.poll(() => markdown(win)).toBe('| A | B | C |\n| - | - | - |\n| 1 | 2 | 3 |\n| 7 | 8 | 9 |\n')
})

test('F1 表格外右键不弹表格菜单；删除表头提升下一行并保留样式与对齐', async () => {
  const { win } = harness!
  const source = '正文段落\n\n| **标题** | *值* |\n| --- | ---: |\n| **粗体** | *斜体* |\n| 3 | 4 |\n'
  await openContent(win, 'table.md', source)

  await win.locator('.ProseMirror > p').first().click({ button: 'right' })
  expect(await win.locator('.popup__item', { hasText: '删除当前行' }).count()).toBe(0)

  await rightClickCell(win, 0, 0, true)
  await win.locator('.popup__item', { hasText: '删除当前行' }).click()
  await expect.poll(() => win.locator('.ProseMirror th').count()).toBe(2)
  await expect(win.locator('.ProseMirror th strong')).toHaveText('粗体')
  await expect(win.locator('.ProseMirror th em')).toHaveText('斜体')
  expect(await win.locator('.ProseMirror th').nth(1).evaluate((el) => (el as HTMLElement).style.textAlign)).toBe('right')
  const out = await markdown(win)
  expect(out).toContain('**粗体**')
  expect(out).toContain('*斜体*')
  expect(out).toMatch(/\|\s*-{3,}\s*\|\s*-+:\s*\|/)
})

test('F1 删除最后一行、最后一列与全覆盖选区均删除整表，可一次撤销', async () => {
  const { win } = harness!
  const source = '| A | B |\n| --- | --- |\n| 1 | 2 |\n'
  await openContent(win, 'table.md', source)

  await rightClickCell(win, 1, 0)
  await win.locator('.popup__item', { hasText: '删除当前行' }).click()
  await expect.poll(() => contentTables(win).count()).toBe(0)
  await win.keyboard.press(UNDO_KEY)
  await expect.poll(() => contentTables(win).count()).toBe(1)

  // 全覆盖选区：整行整列
  await dragCells(win, 0, 0, 1, 1)
  await expect.poll(() => win.locator('.selectedCell').count()).toBe(4)
  await rightClickCell(win, 1, 1)
  expect(await popupLabels(win)).toContain('删除整张表格')
  await win.locator('.popup__item', { hasText: '删除整张表格' }).first().click()
  await expect.poll(() => contentTables(win).count()).toBe(0)
})

test('F1 删除表头且无剩余数据行时删除整表', async () => {
  const { win } = harness!
  const source = '| A | B |\n| --- | --- |\n| 1 | 2 |\n'
  await openContent(win, 'table.md', source)
  await rightClickCell(win, 0, 0, true)
  await win.locator('.popup__item', { hasText: '删除当前行' }).click()
  await expect.poll(() => contentTables(win).count()).toBe(0)
})

test('F1 Crepe 工具栏删除与对齐按钮与右键共用共享规则', async () => {
  const { win } = harness!
  await openContent(win, 'table.md', THREE_BY_FOUR)
  await dragCells(win, 2, 0, 3, 2)
  await expect.poll(() => win.locator('.selectedCell').count()).toBe(6)
  // 让列拖柄按钮组显示后点击删除按钮
  const rowHandle = win.locator('[data-role="row-drag-handle"]')
  await rowHandle.evaluate((el) => {
    const group = el.querySelector<HTMLElement>('.button-group')
    if (group) group.dataset.show = 'true'
  })
  await rowHandle.locator('.button-group button').dispatchEvent('pointerdown')
  await expect.poll(() => markdown(win)).toBe('| A | B | C |\n| - | - | - |\n| 1 | 2 | 3 |\n')
})

test('F2 原生「编辑 → 表格」仅含四项且无新增顶级菜单；对齐写入整列 GFM', async () => {
  const { app, win } = harness!
  await openContent(win, 'table.md', `${THREE_BY_FOUR}\n正文\n`)
  await clickParagraph(win)

  const info = await tableMenuInfo(app)
  // macOS 上模板首项是 role: 'appMenu'（标签为应用名 Electron/mdEdit），不是应用自定义菜单；
  // 去掉它后仍逐项证明没有新增顶级「表格」菜单、顺序未变。
  const topMenus = process.platform === 'darwin' ? info.top.slice(1) : info.top
  expect(info.top.length).toBe(APP_TOP_MENUS.length + (process.platform === 'darwin' ? 1 : 0))
  expect(topMenus).toEqual(APP_TOP_MENUS)
  expect(topMenus).not.toContain('表格')
  expect(info.tableLabels).toEqual(['插入表格…', '左对齐', '居中对齐', '右对齐'])
  expect(info.enabled.find((i) => i.label === '插入表格…')?.enabled).toBe(true)
  expect(info.enabled.find((i) => i.label === '居中对齐')?.enabled).toBe(false)

  await clickCell(win, 1, 1)
  await expect.poll(async () => (await tableMenuInfo(app)).enabled.find((i) => i.label === '居中对齐')?.enabled).toBe(true)
  await clickTableMenuItem(app, '居中对齐')
  await expect.poll(() => markdown(win)).toContain('| - | :-: | - |')
  for (let row = 0; row < 4; row++) {
    expect(
      await contentRows(win).nth(row).locator('td, th').nth(1).evaluate(
        (el) => (el as HTMLElement).style.textAlign
      )
    ).toBe('center')
  }

  // 左对齐与右对齐语义
  await clickCell(win, 1, 0)
  await clickTableMenuItem(app, '右对齐')
  await expect.poll(() => markdown(win)).toMatch(/\|\s*-+:\s*\|\s*:-:\s*\|\s*-+\s*\|/)
  await clickTableMenuItem(app, '左对齐')
  await expect.poll(() => markdown(win)).toMatch(/\|\s*:-+\s*\|\s*:-:\s*\|\s*-+\s*\|/)

  // 保存到磁盘并检查 GFM 对齐解析语义
  const file = await win.evaluate(() => (window as unknown as PageHooks).__doc.path as string)
  await win.evaluate(() => (window as unknown as PageHooks).__actions.save(false))
  const saved = readFileSync(file, 'utf-8')
  expect(saved.split('\n')[1]).toMatch(/\|\s*:-+\s*\|\s*:-+:\s*\|\s*-+\s*\|/)
})

async function expectAlignmentEnabled(app: AppHarness['app'], enabled: boolean): Promise<void> {
  await expect.poll(async () => (await tableMenuInfo(app)).enabled.map(item => item.enabled))
    .toEqual([true, enabled, enabled, enabled])
}

async function sendStaleAlignment({ app, win }: AppHarness): Promise<void> {
  const receipt = await win.evaluateHandle(() => {
    const status = { received: false }
    const unsubscribe = window.api.onMenu('menu:table-align-center', () => {
      status.received = true
      unsubscribe()
    })
    return status
  })
  await clickMenuChannel(app, 'menu:table-align-center')
  await expect.poll(() => receipt.evaluate(status => status.received)).toBe(true)
  await receipt.dispose()
}

async function checkInactiveTable(current: AppHarness, target: Locator, original: string): Promise<void> {
  const { app, win } = current
  await expect(target).toBeFocused()
  await expectAlignmentEnabled(app, false)
  await sendStaleAlignment(current)
  expect(await markdown(win)).toBe(original)
  expect(await win.evaluate(() => (window as unknown as PageHooks).__doc.dirty)).toBe(false)
  await expect(target).toBeFocused()
  await expectAlignmentEnabled(app, false)
}

async function checkAlignmentRestored({ app, win }: AppHarness): Promise<void> {
  await clickCell(win, 1, 1)
  await expect(win.locator('.ProseMirror')).toBeFocused()
  await expectAlignmentEnabled(app, true)
  await clickTableMenuItem(app, '居中对齐')
  await expect.poll(() => markdown(win)).toContain('| - | :-: | - |')
}

test('F2 搜索框获焦时禁用对齐，旧菜单命令不改纯表文档，回到表格后恢复', async () => {
  const { app, win } = harness!
  await openContent(win, 'table.md', THREE_BY_FOUR)
  await expectAlignmentEnabled(app, false)
  await clickCell(win, 1, 1)
  await expectAlignmentEnabled(app, true)
  await win.evaluate(() => (window as unknown as PageHooks).__search.open())
  await checkInactiveTable(harness!, win.locator('.search-bar [data-role="query"]'), THREE_BY_FOUR)
  await win.evaluate(() => (window as unknown as PageHooks).__search.close())
  await checkAlignmentRestored(harness!)
})

for (const [panel, trigger, focus] of [
  ['工作区搜索', '[data-tab="search"]', '#workspace-search-input'],
  ['AI 改写', '#ai-rewrite', '#rewrite-instruction'],
  ['链接预览', '.ProseMirror a', '#link-content'],
  ['历史', '#btn-history', '#history-scope'],
  ['源码', '#btn-source', '#source-text']
] as const) {
  test(`F2 ${panel}获焦时旧命令不改表格，复焦后可对齐`, async () => {
    const { app, win } = harness!
    const file = await openContent(win, 'table.md', THREE_BY_FOUR + '\n[定位](#标题)\n\n## 标题\n')
    await win.evaluate(dir => (window as unknown as {
      __actions: { setWorkspace(path: string): Promise<void> }
    }).__actions.setWorkspace(dir), dirname(file))
    const original = await markdown(win)
    await clickCell(win, 1, 1)
    await expectAlignmentEnabled(app, true)
    if (trigger === '#ai-rewrite') await win.locator('#btn-ai').click()
    await win.locator(trigger).click({ modifiers: trigger === '.ProseMirror a' ? [MOD] : [] })
    await checkInactiveTable(harness!, win.locator(focus), original)
    await win.keyboard.press('Escape')
    await checkAlignmentRestored(harness!)
  })
}

test('F2 多列选区对齐逐列生效；未在表格内不执行；多标签只改当前标签', async () => {
  const { app, win } = harness!
  // 窄窗下编辑器左边缘和侧栏拖动条相邻，必须点击表格外真实可编辑的段落。
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 680))
  const original = '表格说明\n\n' + THREE_BY_FOUR
  await openContent(win, 'A.md', original)
  const bFile = join(makeWorkspace({ 'B.md': THREE_BY_FOUR }), 'B.md')
  await win.evaluate((p: string) => (window as unknown as PageHooks).__actions.openPath(p), bFile)
  await expect.poll(() => win.evaluate(() => (window as unknown as PageHooks).__doc.name)).toBe('B.md')

  // B 中多列选区右对齐
  await dragCells(win, 0, 0, 3, 1)
  await clickTableMenuItem(app, '右对齐')
  await expect.poll(() => markdown(win)).toMatch(/\|\s*-+:\s*\|\s*-+:\s*\|\s*-+\s*\|/)
  const aligned = await markdown(win)

  // 切回 A：A 未被修改且不脏
  const tabs = await win.evaluate(() => (window as unknown as PageHooks).__actions.tabs.list())
  const tabA = tabs.find((tab) => tab.name === 'A.md')!
  await win.evaluate((id: string) => (window as unknown as PageHooks).__actions.tabs.activate(id), tabA.id)
  await expect.poll(() => win.evaluate(() => (window as unknown as PageHooks).__doc.name)).toBe('A.md')
  expect(await markdown(win)).toBe(original)
  expect(await win.evaluate(() => (window as unknown as PageHooks).__doc.dirty)).toBe(false)

  // 光标移出表格：对齐项禁用且菜单 IPC 不修改文档
  await clickCell(win, 1, 0)
  await expect.poll(async () => (await tableMenuInfo(app)).enabled.find((i) => i.label === '居中对齐')?.enabled).toBe(true)
  await clickParagraph(win)
  await expect.poll(async () => (await tableMenuInfo(app)).enabled.find((i) => i.label === '居中对齐')?.enabled).toBe(false)
  await sendStaleAlignment(harness!)
  expect(await markdown(win)).toBe(original)
  expect(await win.evaluate(() => (window as unknown as PageHooks).__doc.dirty)).toBe(false)
  await win.evaluate(() => (window as unknown as PageHooks).__actions.tabs.next())
  await expect.poll(() => win.evaluate(() => (window as unknown as PageHooks).__doc.name)).toBe('B.md')
  expect(await markdown(win)).toBe(aligned)
})

test('F2 .txt 纯文本下四项菜单置灰，强制 IPC 提示且不改写文本', async () => {
  const { app, win } = harness!
  const source = '# raw text\n| A | B |\n| --- | --- |\n| 1 | 2 |\n'
  const file = await openContent(win, 'notes.txt', source)
  await expect.poll(() => win.evaluate(() => (window as unknown as PageHooks).__doc.kind)).toBe('text')
  await expect.poll(async () => (await tableMenuInfo(app)).enabled.every((item) => !item.enabled)).toBe(true)

  await clickMenuChannel(app, 'menu:table-align-center')
  await clickMenuChannel(app, 'menu:table-insert')
  await expect(win.locator('#status-hint')).toHaveText('纯文本模式不支持表格')
  expect(await win.locator('.table-picker').count()).toBe(0)
  await win.evaluate(() => (window as unknown as PageHooks).__actions.save(false))
  expect(readFileSync(file, 'utf-8')).toBe(source)
})

test('F2 两个表格只改第一个：第二个逐字节保留，保存幂等；不编辑保存逐字节不变', async () => {
  const { app, win } = harness!
  const second = '| 名称   | 值 |\n| ------ | --- |\n| 甲     | 1 |\n'
  const first = '| A | B |\n| --- | --- |\n| 1 | 2 |\n'
  const source = `${first}\n${second}`
  const file = await openContent(win, 'two.md', source)

  // 不编辑直接保存逐字节一致
  await win.evaluate(() => (window as unknown as PageHooks).__actions.save(false))
  expect(readFileSync(file, 'utf-8')).toBe(source)

  await clickCell(win, 1, 1)
  await clickTableMenuItem(app, '居中对齐')
  await expect.poll(() => markdown(win)).toContain('| - | :-: |')
  const once = await markdown(win)
  expect(once.endsWith(second)).toBe(true)
  await win.evaluate(() => (window as unknown as PageHooks).__actions.save(false))
  const saved = readFileSync(file, 'utf-8')
  expect(saved.endsWith(second)).toBe(true)
  await win.evaluate(() => (window as unknown as PageHooks).__actions.save(false))
  expect(readFileSync(file, 'utf-8')).toBe(saved)
})

test('F2 对齐后继续编辑与新增列：既有整列一致，新列无显式对齐', async () => {
  const { app, win } = harness!
  await openContent(win, 'table.md', THREE_BY_FOUR)
  await clickCell(win, 1, 1)
  await clickTableMenuItem(app, '居中对齐')
  await expect.poll(() => markdown(win)).toContain('| - | :-: | - |')

  // 编辑已对齐列的数据格
  // 先把光标确定地放到单元格文本开头，再输入 X，避免点击落点依赖字体/操作系统度量
  await clickCell(win, 2, 1, { caret: 'start' })
  await win.keyboard.type('X')
  // 新字符落在已对齐列的数据格内，且未破坏整列对齐
  await expect.poll(() => markdown(win)).toContain('| 4 |  X5 | 6 |')
  for (let row = 0; row < 4; row++) {
    expect(
      await contentRows(win).nth(row).locator('td, th').nth(1).evaluate(
        (el) => (el as HTMLElement).style.textAlign
      )
    ).toBe('center')
  }

  // 悬停到表头行最右侧单元格的右边界内侧，让 Crepe 定位并显示加列按钮后点击新增一列
  const lastHeaderCell = contentRows(win).nth(0).locator('th').nth(2)
  const cellBox = await lastHeaderCell.boundingBox()
  expect(cellBox).not.toBeNull()
  await win.mouse.move(cellBox!.x + cellBox!.width - 3, cellBox!.y + cellBox!.height / 2)
  const addCol = win.locator('[data-role="y-line-drag-handle"] button.add-button')
  await expect(addCol).toBeVisible()
  await addCol.click()
  await expect.poll(() => markdown(win)).toBe(
    '| A |  B  | C |   |\n| - | :-: | - | - |\n| 1 |  2  | 3 |   |\n| 4 |  X5 | 6 |   |\n| 7 |  8  | 9 |   |\n'
  )
  const table = await markdown(win)
  expect(table.split('\n')[1]).toMatch(/^\|\s*-\s*\|\s*:-:\s*\|\s*-\s*\|\s*-\s*\|$/)
})

test('F3 原生菜单打开网格选择器：默认 3×3、悬停高亮、Esc 关闭不改文档', async () => {
  const { app, win } = harness!
  await openContent(win, 'table.md', '段落\n')
  const before = await markdown(win)
  await clickTableMenuItem(app, '插入表格…')
  await expect(win.locator('.table-picker')).toBeVisible()
  await expect(win.locator('[data-role="size"]')).toHaveText('3 列 × 3 行（含表头）')
  await win.locator('.table-picker__cell[data-col="3"][data-row="4"]').hover()
  await expect(win.locator('[data-role="size"]')).toHaveText('3 列 × 4 行（含表头）')
  expect(await win.locator('.table-picker__cell.is-on').count()).toBe(12)
  await win.keyboard.press('Escape')
  await expect(win.locator('.table-picker')).toHaveCount(0)
  expect(await markdown(win)).toBe(before)
  expect(await win.evaluate(() => document.activeElement?.classList.contains('ProseMirror'))).toBe(true)
})

test('F3 网格选 3 列 × 4 行插入后一次 Ctrl+Z 移除整表，光标在表内', async () => {
  const { app, win } = harness!
  await openContent(win, 'table.md', '段落\n')
  await clickParagraph(win)
  await clickTableMenuItem(app, '插入表格…')
  await win.locator('.table-picker__cell[data-col="3"][data-row="4"]').click()
  await expect(contentTables(win)).toHaveCount(1)
  expect(await win.locator('.ProseMirror th').count()).toBe(3)
  expect(await win.locator('.ProseMirror td').count()).toBe(9)
  expect(await selectionInsideTable(win, 0)).toBe(true)
  await win.keyboard.press(UNDO_KEY)
  await expect.poll(() => contentTables(win).count()).toBe(0)
  await expect.poll(() => markdown(win)).toBe('段落\n')
})

test('F3 默认 3×3 与自定义 5×2；非法输入阻止提交并显示错误', async () => {
  const { app, win } = harness!
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 680))
  await openContent(win, 'table.md', '段落\n')

  await clickParagraph(win)
  await clickTableMenuItem(app, '插入表格…')
  await win.locator('[data-act="confirm"]').click()
  await expect(contentTables(win)).toHaveCount(1)
  expect(await win.locator('.ProseMirror th').count()).toBe(3)
  expect(await win.locator('.ProseMirror td').count()).toBe(6)

  await clickParagraph(win)
  await clickTableMenuItem(app, '插入表格…')
  const cols = win.locator('[data-role="cols"]')
  const rows = win.locator('[data-role="rows"]')
  const confirm = win.locator('[data-act="confirm"]')
  for (const [c, r] of [
    ['0', '3'],
    ['3', '1'],
    ['11', '3'],
    ['-1', '3'],
    ['2.5', '3']
  ] as const) {
    await cols.fill(c)
    await rows.fill(r)
    await expect(win.locator('[data-role="error"]')).not.toHaveText('')
    await expect(confirm).toBeDisabled()
  }
  // 非数字输入：type=number 输入框会拒绝字母，值变空并显示可读错误
  await cols.fill('')
  await cols.pressSequentially('abc')
  await expect(cols).toHaveValue('')
  await expect(win.locator('[data-role="error"]')).toHaveText('请输入整数行列数')
  await expect(confirm).toBeDisabled()
  await cols.fill('5')
  await rows.fill('2')
  await expect(win.locator('[data-role="size"]')).toHaveText('5 列 × 2 行（含表头）')
  await expect(confirm).toBeEnabled()
  await rows.press('Enter')
  await expect(contentTables(win)).toHaveCount(2)
  // 光标已回到原段落，第二次插入的新表应位于原表之前。
  const dims = await contentTables(win).evaluateAll((tables) =>
    tables.map((table) => ({
      headers: table.querySelectorAll('th').length,
      cells: table.querySelectorAll('td').length
    }))
  )
  expect(dims).toEqual([
    { headers: 5, cells: 5 },
    { headers: 3, cells: 6 }
  ])
  const out = await markdown(win)
  expect(out).toContain('|   |   |   |   |   |\n| - | - | - | - | - |\n|   |   |   |   |   |\n')
})

test('F3 已有表格内插入 2×2：原表不变、新表在原表之后、不嵌套', async () => {
  const { app, win } = harness!
  await openContent(win, 'table.md', THREE_BY_FOUR)
  await clickCell(win, 1, 1)
  await clickTableMenuItem(app, '插入表格…')
  await win.locator('.table-picker__cell[data-col="2"][data-row="2"]').click()

  await expect.poll(() => contentTables(win).count()).toBe(2)
  expect(await win.locator('.ProseMirror table.children table.children').count()).toBe(0)
  expect(await contentTables(win).nth(0).locator('td').count()).toBe(9)
  expect(await contentTables(win).nth(1).locator('th').count()).toBe(2)
  expect(await contentTables(win).nth(1).locator('td').count()).toBe(2)
  expect(await selectionInsideTable(win, 1)).toBe(true)
  const out = await markdown(win)
  const oldTableEnd = out.indexOf('| 7 | 8 | 9 |')
  const newTableStart = out.indexOf('|   |   |', oldTableEnd)
  expect(oldTableEnd).toBeGreaterThan(-1)
  expect(newTableStart).toBeGreaterThan(oldTableEnd)
  expect(out.slice(newTableStart)).toBe('|   |   |\n| - | - |\n|   |   |\n')
})

test('F3 新表默认无显式对齐、合法 GFM 且重复保存幂等；旧表逐字节保留', async () => {
  const { app, win } = harness!
  const special = '| 名称   | 值 |\n| :----- | ---: |\n| 甲     | 1 |\n'
  const file = await openContent(win, 'preserve.md', `${special}\n段落\n`)
  await clickParagraph(win)
  await clickTableMenuItem(app, '插入表格…')
  await win.locator('[data-act="confirm"]').click()
  await expect(contentTables(win)).toHaveCount(2)

  const out = await markdown(win)
  expect(out.startsWith(special)).toBe(true)
  // 新表插入在光标所在段落之后，段落保持原样；旧表逐字节保留
  expect(out).toBe(`${special}\n段落\n\n|   |   |   |\n| - | - | - |\n|   |   |   |\n|   |   |   |\n`)
  const newTable = out.slice(out.indexOf('|   |   |   |')).trim()
  const lines = newTable.split('\n')
  expect(lines[1]).toMatch(/^\|\s*-+\s*\|\s*-+\s*\|\s*-+\s*\|$/)
  expect(lines[1]).not.toContain(':')
  expect(lines[0]!.split('|').length - 2).toBe(3)
  expect(lines.length).toBe(4)

  await win.evaluate(() => (window as unknown as PageHooks).__actions.save(false))
  const saved = readFileSync(file, 'utf-8')
  expect(saved).toBe(out)
  await win.evaluate(() => (window as unknown as PageHooks).__actions.save(false))
  expect(readFileSync(file, 'utf-8')).toBe(saved)
})

test('F3 选中段落文字后插入表格：选区被替换，一次 Ctrl+Z 恢复原文字', async () => {
  const { app, win } = harness!
  const source = '前缀 选中文字 后缀\n'
  await openContent(win, 'replace.md', source)
  // 用真实鼠标按实际渲染的文字矩形拖选「选中文字」（不依赖像素偏移/字体度量）
  await dragSelectText(win, 0, '选中文字')
  await clickTableMenuItem(app, '插入表格…')
  await win.locator('.table-picker__cell[data-col="2"][data-row="2"]').click()
  await expect(contentTables(win)).toHaveCount(1)
  expect(await markdown(win)).not.toContain('选中文字')
  await win.keyboard.press(UNDO_KEY)
  await expect.poll(() => markdown(win)).toBe(source)
})
