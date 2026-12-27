import { expect, test } from '@playwright/test'
import { copyFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { launchApp, makeWorkspace, type AppHarness, type PageHooks } from './helpers'

let harness: AppHarness | undefined
test.beforeEach(async () => { harness = await launchApp() })
test.afterEach(async () => {
  const current = harness
  harness = undefined
  await current?.dispose()
})

async function openRecent({ app, win }: AppHarness, path: string): Promise<void> {
  const receipt = await win.evaluateHandle(() => {
    const status = { path: '' }
    const unsubscribe = window.api.onOpenRecent(file => {
      status.path = file
      unsubscribe()
    })
    return status
  })
  await app.evaluate(({ Menu }) => {
    const file = Menu.getApplicationMenu()?.items.find(item => item.label === '文件')
    const recent = file?.submenu?.items.find(item => item.label === '最近打开')
    recent?.submenu?.items.find(item => item.label === 'other.md')?.click()
  })
  await expect.poll(() => receipt.evaluate(status => status.path)).toBe(path)
  await receipt.dispose()
}

for (const panel of ['source', 'history']) {
  test(`${panel} 弹窗拦截原生最近打开，关闭后可切换文档`, async () => {
    const { win } = harness!
    const root = makeWorkspace({ 'current.md': '当前正文\n', 'other.md': '另一份正文\n' })
    const current = join(root, 'current.md')
    const other = join(root, 'other.md')
    for (const path of [other, current]) {
      await win.evaluate(file => (window as unknown as PageHooks).__actions.openPath(file), path)
    }
    const dialog = win.locator(`#${panel}-dialog`)
    await win.locator(`#btn-${panel}`).click()
    await expect(dialog).toBeVisible()
    await openRecent(harness!, other)
    await expect(dialog).toBeVisible()
    expect(await win.evaluate(() => (window as unknown as PageHooks).__doc.path)).toBe(current)
    await expect(win.locator('.ProseMirror')).toHaveText('当前正文')
    expect(await win.evaluate(() => (window as unknown as PageHooks).__doc.dirty)).toBe(false)
    await win.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await openRecent(harness!, other)
    expect(await win.evaluate(() => (window as unknown as PageHooks).__doc.path)).toBe(other)
    await expect(win.locator('.ProseMirror')).toHaveText('另一份正文')
  })
}

test('跨目录另存仅在成功后更新相对图片，切过纯文本标签后预览和点击仍一致', async () => {
  const { app, win } = harness!
  const source = '![cover|0.75](cover.png)\n'
  const root = makeWorkspace({ 'one/doc.md': source, 'one/note.txt': '纯文本', 'two/cover.png': '' })
  const original = join(root, 'one', 'doc.md')
  const copy = join(root, 'two', 'doc.md')
  copyFileSync(join(__dirname, '..', 'build', 'icon.png'), join(root, 'one', 'cover.png'))
  copyFileSync(join(__dirname, '..', 'build', 'icon-small.png'), join(root, 'two', 'cover.png'))
  const opened = await app.evaluateHandle(({ shell }) => {
    const paths: string[] = []
    Object.assign(shell, { openPath: async (path: string) => { paths.push(path); return '' } })
    return paths
  })
  await win.evaluate(file => (window as unknown as PageHooks).__actions.openPath(file), original)
  const saveAs = async (target: string | null) => {
    await app.evaluate(({ dialog }, filePath) => {
      Object.assign(dialog, { showSaveDialog: async () => ({ canceled: !filePath, filePath }) })
    }, target)
    return win.evaluate(() => (window as unknown as PageHooks).__actions.save(true))
  }
  const checkImage = async (folder: string, path: string) => {
    const target = join(root, folder, 'cover.png')
    const image = win.locator('.milkdown-image-block img')
    await expect(image).toHaveAttribute('src', pathToFileURL(target).href)
    await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThan(0)
    await win.locator('.milkdown-image-block .image-wrapper').click()
    await expect.poll(() => opened.evaluate(paths => paths.length)).toBe(1)
    expect(await opened.evaluate(paths => paths.shift())).toBe(target)
    expect(await win.evaluate(() => {
      const { __doc } = window as unknown as PageHooks
      return { path: __doc.path, dirty: __doc.dirty }
    })).toEqual({ path, dirty: false })
  }
  await checkImage('one', original)
  expect(await saveAs(null)).toBe(false)
  await checkImage('one', original)
  expect(await saveAs(join(root, 'missing', 'doc.md'))).toBe(false)
  await checkImage('one', original)
  expect(await saveAs(copy)).toBe(true)
  await checkImage('two', copy)
  expect(readFileSync(original, 'utf8')).toBe(source)
  expect(readFileSync(copy, 'utf8')).toBe(source)
  await win.evaluate(file => (window as unknown as PageHooks).__actions.openPath(file), join(root, 'one', 'note.txt'))
  expect(await win.evaluate(() => (window as unknown as PageHooks).__doc.kind)).toBe('text')
  await win.evaluate(file => (window as unknown as PageHooks).__actions.openPath(file), original)
  await checkImage('one', original)
  await opened.dispose()
})
