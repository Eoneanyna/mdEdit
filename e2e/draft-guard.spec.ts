import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { launchApp, makeWorkspace, type PageHooks } from './helpers'

test('编辑无标签的语法帮助后打开文件，关窗仍会询问后台草稿', async () => {
  const { app, win, dispose } = await launchApp()
  try {
    const file = join(makeWorkspace({ '乙.md': '乙的内容\n' }), '乙.md')
    const tabs = await win.evaluate(async path => {
      const { __actions, __editor } = window as unknown as PageHooks
      __actions.setAutoSave(false)
      __editor.setMarkdown('留在语法帮助里的草稿\n')
      await __actions.openPath(path)
      return __actions.tabs.list()
    }, file)
    expect(tabs).toMatchObject([{ path: null, dirty: true }, { path: file, dirty: false }])
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle()))
      .toBe('乙.md — mdEdit')
    const message = await app.evaluate(async ({ BrowserWindow, dialog }) => {
      const original = dialog.showMessageBox
      try {
        return await new Promise<string>(resolve => {
          dialog.showMessageBox = (async (_window: unknown, options: { message: string }) => {
            resolve(options.message)
            return { response: 2, checkboxChecked: false }
          }) as typeof dialog.showMessageBox
          BrowserWindow.getAllWindows()[0].close()
        })
      } finally {
        dialog.showMessageBox = original
      }
    })
    expect(message).toContain(tabs[0].name)
    expect(await win.evaluate(async id => {
      const { __actions, __editor } = window as unknown as PageHooks
      await __actions.tabs.activate(id)
      return __editor.getMarkdown()
    }, tabs[0].id)).toBe('留在语法帮助里的草稿\n')
  } finally {
    await dispose()
  }
})

test('外部修改后台未保存文档时保留草稿，重新打开原文件能看到磁盘版本', async () => {
  const { win, dispose } = await launchApp()
  try {
    const dir = makeWorkspace({ '甲.md': '初稿\n', '乙.md': '乙的内容\n' })
    const a = join(dir, '甲.md')
    const b = join(dir, '乙.md')
    const id = await win.evaluate(async ([first, second]) => {
      const { __actions, __editor } = window as unknown as PageHooks
      __actions.setAutoSave(false)
      await __actions.openPath(first)
      __editor.setMarkdown('本地版\n')
      await __actions.openPath(second)
      return __actions.tabs.list()[0].id
    }, [a, b])
    writeFileSync(a, '外部版\n', 'utf8')
    await expect.poll(() => win.evaluate(() => (window as unknown as PageHooks).__actions.tabs.list()[0]),
      { timeout: 15_000 }).toMatchObject({ id, path: null, dirty: true })
    expect(await win.evaluate(() => (window as unknown as PageHooks).__doc.path)).toBe(b)
    expect(await win.evaluate(async ({ id, a }) => {
      const { __actions, __editor } = window as unknown as PageHooks
      await __actions.tabs.activate(id)
      const draft = __editor.getMarkdown()
      await __actions.openPath(a)
      return [draft, __editor.getMarkdown()]
    }, { id, a })).toEqual(['本地版\n', '外部版\n'])
    expect(readFileSync(a, 'utf8')).toBe('外部版\n')
  } finally {
    await dispose()
  }
})
