import { expect, test } from '@playwright/test'
import { copyFileSync, existsSync, readFileSync, readdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chooseSavePath, launchApp, makeWorkspace, type AppHarness, type PageHooks } from './helpers'

let harness: AppHarness | undefined
test.beforeEach(async () => { harness = await launchApp() })
test.afterEach(async () => {
  const current = harness
  harness = undefined
  await current?.dispose()
})

test('跨目录另存期间新增图片，切换标签后补存先验证并复制新增图片再确认保存', async () => {
  const { app, win } = harness!
  const root = makeWorkspace({ 'before/first.md': 'Initial\n', 'after/other.md': 'Other\n' })
  const source = join(root, 'before', 'first.md')
  const target = join(root, 'after', 'first.md')
  const original = join(root, 'before', 'new.png')
  const copy = join(root, 'after', 'new.png')
  copyFileSync(join(__dirname, '..', 'build', 'icon-small.png'), original)
  await chooseSavePath(app, target)
  await win.evaluate(async file => {
    window.__actions.setAutoSave(false)
    await window.__actions.openPath(file)
  }, source)
  expect(await win.evaluate(async () => {
    const saving = window.__actions.save(true)
    window.__editor.setMarkdown('Initial\n\n![added](new.png)\n')
    return saving
  })).toBe(false)
  expect(await win.evaluate(() => [window.__doc.path, window.__doc.dirty])).toEqual([target, true])
  await win.evaluate(file => window.__actions.openPath(file), join(root, 'after', 'other.md'))
  await win.evaluate(() => window.__actions.tabs.next())
  copyFileSync(join(__dirname, '..', 'build', 'icon.png'), copy)
  const image = win.locator('.milkdown-image-block img')
  await expect.soft(image).toHaveAttribute('src', pathToFileURL(original).href)
  await win.evaluate(() => window.__editor.setMarkdown('Initial\n\n![added](./new.png)\n'))
  expect.soft(await win.evaluate(() => window.__actions.save())).toBe(false)
  expect.soft(readFileSync(target, 'utf8')).toBe('Initial\n')
  expect.soft(await win.evaluate(() => window.__doc.dirty)).toBe(true)
  renameSync(copy, copy + '.old')
  expect(await win.evaluate(() => window.__actions.save())).toBe(true)
  expect(readFileSync(target, 'utf8')).toContain('new.png')
  expect(readFileSync(source, 'utf8')).toBe('Initial\n')
  expect(readFileSync(copy)).toEqual(readFileSync(original))
  await expect(image).toHaveAttribute('src', pathToFileURL(copy).href)
})

for (const saved of [true, false]) test(`${saved ? '原稿' : '新插入'}图片删除后另存不复制，撤销删除后补存再复制`, async () => {
  const { app, win } = harness!
  const full = 'Initial\n\n![before](a.png)\n'
  const root = makeWorkspace({ 'from/doc.md': saved ? full : 'Initial\n', 'to/other.md': '' })
  const source = join(root, 'from', 'doc.md')
  const target = join(root, 'to', 'doc.md')
  const original = join(root, 'from', 'a.png')
  const copy = join(root, 'to', 'a.png')
  copyFileSync(join(__dirname, '..', 'build', 'icon-small.png'), original)
  await chooseSavePath(app, target)
  await win.evaluate(async path => {
    window.__actions.setAutoSave(false)
    await window.__actions.openPath(path)
  }, source)
  if (!saved) {
    await win.evaluate(markdown => window.__editor.setMarkdown(markdown), full)
    await expect(win.locator('.milkdown-image-block img')).toHaveAttribute('src', pathToFileURL(original).href)
  }
  await win.evaluate(() => window.__editor.setMarkdown('Initial\n'))
  expect(await win.evaluate(() => window.__actions.save(true))).toBe(true)
  expect(existsSync(copy)).toBe(false)
  await win.locator('.ProseMirror').focus()
  await win.keyboard.press('ControlOrMeta+z')
  expect(await win.evaluate(() => window.__editor.getMarkdown())).toContain('a.png')
  expect(await win.evaluate(() => window.__actions.save())).toBe(true)
  expect(readFileSync(target, 'utf8')).toContain('a.png')
  expect(readFileSync(copy)).toEqual(readFileSync(original))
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
    await chooseSavePath(app, target)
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
  expect(await saveAs(copy)).toBe(false)
  expect(existsSync(copy)).toBe(false)
  expect(readFileSync(join(root, 'two', 'cover.png'))).toEqual(readFileSync(join(__dirname, '..', 'build', 'icon-small.png')))
  await checkImage('one', original)
  renameSync(join(root, 'two', 'cover.png'), join(root, 'two', 'existing.png'))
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

test('跨目录另存仅复制实际引用的图片，移走原目录后可独立重开', async () => {
  const { win, app } = harness!
  const text = '![封面](assets/a%20b.png)\n\n![插图][photo]\n\n`![忽略](assets/other.png)`\n\n[photo]: assets/photo.png\n[unused]: assets/other.png\n'
  const root = makeWorkspace({
    'src/原稿.md': text, 'src/assets/other.png': '不应拷贝', 'copy/占位.txt': ''
  })
  const png = join(__dirname, '..', 'build', 'icon-small.png')
  for (const name of ['a b.png', 'photo.png']) copyFileSync(png, join(root, 'src', 'assets', name))
  const file = join(root, 'copy', '副本.md')
  await win.evaluate(path => window.__actions.openPath(path), join(root, 'src', '原稿.md'))
  await chooseSavePath(app, file)
  expect(await win.evaluate(() => window.__actions.save(true))).toBe(true)
  expect(readFileSync(file, 'utf8')).toBe(text)
  expect(readdirSync(join(root, 'copy', 'assets')).sort()).toEqual(['a b.png', 'photo.png'])
  await win.evaluate(() => window.__actions.tabs.close(window.__actions.tabs.list()[0].id))
  renameSync(join(root, 'src'), join(root, 'moved'))
  await win.context().setOffline(true)
  await win.evaluate(path => window.__actions.openPath(path), file)
  await expect.poll(() => win.locator('.ProseMirror img').evaluateAll(nodes =>
    nodes.filter(node => node instanceof HTMLImageElement && node.naturalWidth > 0).length)).toBe(2)
})
