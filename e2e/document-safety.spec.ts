import { expect, test, type Page } from '@playwright/test'
import { linkSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chooseSavePath, launchApp, makeWorkspace } from './helpers'

test('另存不能经硬链接覆盖其他标签，打开别名复用原标签', async () => {
  const root = makeWorkspace({ '原文.md': '保留\n', '乙.md': '第二份\n' })
  const first = join(root, '原文.md')
  const alias = join(root, '别名.md')
  const second = join(root, '乙.md')
  linkSync(first, alias)
  const { app, win, dispose } = await launchApp()
  try {
    await open(win, first)
    await open(win, second)
    await chooseSavePath(app, alias)
    expect.soft(await win.evaluate(() => window.__actions.save(true))).toBe(false)
    expect.soft(readFileSync(first, 'utf8')).toBe('保留\n')
    expect.soft(await win.evaluate(() => window.__doc.path)).toBe(second)
    await open(win, alias)
    expect(await win.evaluate(() => window.__doc.path)).toBe(first)
  } finally {
    await dispose()
  }
})

test('冲突草稿选回原路径不能覆盖外部版本或丢失引用', async () => {
  const path = join(makeWorkspace({ '原文.md': 'Initial\n\n[spare]: /a\n' }), '原文.md')
  const external = 'Externally edited\n\n[spare]: /a\n'
  const { app, win, dispose } = await launchApp()
  try {
    await win.evaluate(() => window.__actions.setAutoSave(false))
    await open(win, path)
    await win.evaluate(() => window.__editor.setMarkdown('Local edit\n'))
    writeFileSync(path, external)
    await expect.poll(() => win.evaluate(() => window.__doc.path)).toBeNull()
    await chooseSavePath(app, path)
    expect.soft(await win.evaluate(() => window.__actions.save(true))).toBe(false)
    expect.soft(readFileSync(path, 'utf8')).toBe(external)
    expect(await win.evaluate(() => [window.__doc.path, window.__doc.dirty])).toEqual([null, true])
    await win.evaluate(() => { document.querySelector('#status-hint')!.textContent = '' })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('menu:export-markdown'))
    await expect(win.locator('#status-hint')).toContainText(/导出|本地草稿/)
    expect(readFileSync(path, 'utf8')).toBe(external)
  } finally {
    await dispose()
  }
})

test('普通原地保存删除图片后的后续编辑不会拆断硬链接', async () => {
  const root = makeWorkspace({ '原文.md': '原文\n\n![图](a.png)\n', 'a.png': '图片' })
  const file = join(root, '原文.md')
  const alias = join(root, '别名.md')
  linkSync(file, alias)
  const { win, dispose } = await launchApp()
  try {
    await win.evaluate(() => window.__actions.setAutoSave(false))
    await open(win, file)
    for (const text of ['正文\n', '再次修改\n']) {
      await win.evaluate(value => window.__editor.setMarkdown(value), text)
      expect(await win.evaluate(() => window.__actions.save())).toBe(true)
      expect(readFileSync(file, 'utf8')).toBe(text)
      expect(readFileSync(alias, 'utf8')).toBe(text)
    }
  } finally {
    await dispose()
  }
})

async function open(win: Page, path: string) {
  await win.evaluate(file => window.__actions.openPath(file), path)
  await win.locator('.ProseMirror').click()
}

async function append(win: Page, text: string) {
  await win.keyboard.press('ControlOrMeta+End')
  await win.keyboard.insertText(text)
}

test('原生关窗确认等待期间不会自动保存放弃的修改', async () => {
  const path = join(makeWorkspace({ '放弃.md': '保留\n' }), '放弃.md')
  const { app, win, dispose } = await launchApp()
  try {
    await open(win, path)
    await win.clock.install()
    await win.evaluate(() => window.__actions.setAutoSave(true))
    await append(win, '放弃')
    const choice = await app.evaluateHandle(({ BrowserWindow, dialog }) => new Promise<() => void>(shown => {
      let answer!: () => void
      const result = new Promise(resolve => { answer = () => resolve({ response: 1 }) })
      Object.assign(dialog, { showMessageBox: () => { shown(answer); return result } })
      BrowserWindow.getAllWindows()[0].close()
    }))
    await win.clock.fastForward(3000)
    await choice.evaluate(answer => answer())
    await expect.poll(() => win.isClosed()).toBe(true)
    expect(readFileSync(path, 'utf8')).toBe('保留\n')
  } finally {
    await dispose()
  }
})

test('另存途中继续编辑并快速切换，等待自动保存后关窗重开核对三份磁盘内容', async () => {
  const root = makeWorkspace({ '甲.md': '原甲\n', '乙.md': '原乙\n' })
  const first = join(root, '甲.md')
  const second = join(root, '乙.md')
  const copy = join(root, '副本.md')
  const { app, win, dispose } = await launchApp()
  try {
    await open(win, second)
    await open(win, first)
    await chooseSavePath(app, copy)
    const complete = await win.evaluate(async () => {
      window.__actions.setAutoSave(true)
      window.__editor.setMarkdown('第一版\n')
      const saving = window.__actions.save(true)
      window.__editor.setMarkdown('第二版\n')
      await window.__actions.tabs.next()
      window.__editor.setMarkdown('乙改\n')
      return saving
    })
    expect(complete).toBe(false)
    await expect.poll(() => readFileSync(copy, 'utf8')).toBe('第二版\n')
    await expect.poll(() => readFileSync(second, 'utf8')).toBe('乙改\n')
    expect(readFileSync(first, 'utf8')).toBe('原甲\n')
    await win.evaluate(() => window.__actions.setAutoSave(false))
    await win.locator('.ProseMirror').click()
    await append(win, '关窗')
    expect(await win.evaluate(() => [window.__doc.path, window.__editor.getMarkdown(), window.__doc.dirty]))
      .toEqual([second, '乙改关窗\n', true])
    await app.evaluate(({ BrowserWindow, dialog }) => {
      Object.assign(dialog, { showMessageBox: async () => ({ response: 0 }) })
      BrowserWindow.getAllWindows()[0].close()
    })
    await expect.poll(() => win.isClosed()).toBe(true)
    expect(readFileSync(second, 'utf8')).toBe('乙改关窗\n')
  } finally {
    await dispose()
  }
  const reopened = await launchApp()
  try {
    for (const [path, content] of [[first, '原甲\n'], [second, '乙改关窗\n'], [copy, '第二版\n']]) {
      await open(reopened.win, path)
      expect(await reopened.win.evaluate(() => window.__editor.getMarkdown())).toBe(content)
    }
  } finally {
    await reopened.dispose()
  }
})

for (const [label, body] of [
  ['多段', '# 原稿\r\n\r\n[参考][doc]\r\n\r\n* 清单\r\n\r\n目标行'],
  ['同段多行', '[参考][doc]\r\n目标行'],
  ['同行共用定义', '[其他][doc]\r\n\r\n[参考][doc] 目标行']
]) {
  test(`${label}只改目标行，引用、备用定义、空白与 CRLF 全部保留`, async () => {
    const source = body + '\r\n\r\n[doc]: https://example.org "标题"\r\n[备用]: /later\r\n'
    const root = makeWorkspace({ '原稿.md': source })
    const path = join(root, '原稿.md')
    const { win, dispose } = await launchApp()
    try {
      await open(win, path)
      await append(win, '修改')
      expect(await win.evaluate(() => window.__actions.save())).toBe(true)
      expect(readFileSync(path, 'utf8')).toBe(source.replace('目标行', '目标行修改'))
    } finally {
      await dispose()
    }
  })
}

test('切换纯文本标签仍保留各自的撤销和重做', async () => {
  const root = makeWorkspace({ '甲.txt': '甲', '乙.txt': '乙' })
  const { win, dispose } = await launchApp()
  try {
    const input = win.locator('.plain-text-editor__input')
    const select = async (name: string) => {
      await win.evaluate(file => window.__actions.openPath(file), join(root, name))
      await input.focus()
    }
    const appendText = async (text: string) => {
      await input.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(field.value.length, field.value.length))
      await win.keyboard.insertText(text)
    }
    await select('甲.txt')
    await appendText('改')
    await expect(input).toHaveValue('甲改')
    await select('乙.txt')
    await appendText('新')
    await expect(input).toHaveValue('乙新')
    await select('甲.txt')
    await win.keyboard.press('ControlOrMeta+z')
    await expect(input).toHaveValue('甲')
    await select('乙.txt')
    await expect(input).toHaveValue('乙新')
    await select('甲.txt')
    await win.keyboard.press('ControlOrMeta+Shift+z')
    await expect(input).toHaveValue('甲改')
  } finally {
    await dispose()
  }
})

for (const other of ['乙.md', '另一目录/甲.md']) {
  test(`切换到 ${other} 后撤销与重做只作用于原标签`, async () => {
    const root = makeWorkspace({ '甲.md': '甲\n', [other]: '乙\n' })
    const first = join(root, '甲.md')
    const second = join(root, other)
    const { win, dispose } = await launchApp()
    try {
      await win.evaluate(() => window.__actions.setAutoSave(true))
      await open(win, first)
      await append(win, '编辑')
      await expect.poll(() => readFileSync(first, 'utf8')).toBe('甲编辑\n')
      await open(win, second)
      await append(win, '追加')
      await open(win, first)
      await win.keyboard.press('ControlOrMeta+z')
      await expect.poll(() => readFileSync(first, 'utf8')).toBe('甲\n')
      await expect.poll(() => readFileSync(second, 'utf8')).toBe('乙追加\n')
      await open(win, second)
      await win.keyboard.press('ControlOrMeta+z')
      await open(win, first)
      await win.keyboard.press('ControlOrMeta+Shift+z')
      await expect.poll(() => readFileSync(first, 'utf8')).toBe('甲编辑\n')
      await expect.poll(() => readFileSync(second, 'utf8')).toBe('乙\n')
    } finally {
      await dispose()
    }
  })
}
