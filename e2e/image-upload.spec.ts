import { expect, test } from '@playwright/test'
import { existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chooseSavePath, launchApp, makeWorkspace } from './helpers'

test('无标签空白页首次斜杠上传，先保存文档再插入图片', async () => {
  const root = makeWorkspace({ '临时.md': '正文\n' })
  const path = join(root, '首次保存.md')
  const { win, app, dispose } = await launchApp()
  try {
    await win.evaluate(file => window.__actions.openPath(file), join(root, '临时.md'))
    await win.evaluate(() => window.__actions.tabs.close(window.__actions.tabs.list()[0].id))
    await chooseSavePath(app, path)
    await win.locator('.ProseMirror').click()
    await win.keyboard.press('/')
    await win.getByText('Image', { exact: true }).click({ timeout: 5000 })
    await win.locator('.milkdown-image-block input[type=file]').setInputFiles(join(__dirname, '..', 'build', 'icon-small.png'))
    await expect(win.locator('.milkdown-image-block img')).toHaveCount(1)
    expect(await win.evaluate(() => window.__actions.save())).toBe(true)
    expect(readFileSync(path, 'utf8')).toContain('assets/')
  } finally {
    await dispose()
  }
})

test('斜杠菜单上传：取消和失败不写空图片，重试后图片可重开', async () => {
  const root = makeWorkspace({ '插图.md': '正文\n' })
  const path = join(root, '插图.md')
  const { win, dispose } = await launchApp()
  try {
    await win.evaluate(file => window.__actions.openPath(file), path)
    await win.locator('.ProseMirror').click()
    await win.keyboard.press('ControlOrMeta+End')
    await win.keyboard.press('Enter')
    await win.keyboard.press('/')
    await win.getByText('Image', { exact: true }).click({ timeout: 5000 })
    const chooser = win.locator('.milkdown-image-block input[type=file]')
    await chooser.dispatchEvent('cancel')
    await expect.soft(win.locator('#status-hint')).toContainText('取消', { timeout: 1000 })
    expect(await win.evaluate(() => window.__actions.save())).toBe(true)
    expect.soft(readFileSync(path, 'utf8')).toBe('正文\n')
    await chooser.setInputFiles({ name: '空.png', mimeType: 'image/png', buffer: Buffer.alloc(0) })
    await expect.soft(win.locator('#status-hint')).toContainText('图片', { timeout: 1000 })
    expect(await win.evaluate(() => window.__actions.save())).toBe(true)
    expect.soft(readFileSync(path, 'utf8')).toBe('正文\n')
    expect(existsSync(join(root, 'assets'))).toBe(false)
    const png = join(__dirname, '..', 'build', 'icon-small.png')
    writeFileSync(join(root, 'assets'), '占用资源路径')
    await chooser.setInputFiles(png)
    await expect(win.locator('#status-hint')).toContainText('图片写入失败')
    expect(await win.evaluate(() => window.__actions.save())).toBe(true)
    expect(readFileSync(path, 'utf8')).toBe('正文\n')
    renameSync(join(root, 'assets'), join(root, 'existing'))
    await expect(chooser).toHaveValue('')
    await chooser.setInputFiles(png)
    const image = win.locator('.milkdown-image-block img')
    await expect.poll(() => image.evaluateAll(nodes => nodes.some(node => node instanceof HTMLImageElement && node.naturalWidth > 0))).toBe(true)
    expect(await win.evaluate(() => window.__actions.save())).toBe(true)
    const markdown = readFileSync(path, 'utf8')
    const relative = markdown.match(/\((assets\/[^)]+\.png)\)/)?.[1]
    if (!relative) throw new Error('未写入本地图片路径')
    expect(readFileSync(join(root, decodeURIComponent(relative)))).toEqual(readFileSync(png))
    await win.evaluate(() => window.__actions.tabs.close(window.__actions.tabs.list()[0].id))
    await win.evaluate(file => window.__actions.openPath(file), path)
    await expect.poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBeGreaterThan(0)
  } finally {
    await dispose()
  }
})

test('拖入正文只写一份资源和一个引用', async () => {
  const root = makeWorkspace({ '拖入.md': '正文\n' })
  const path = join(root, '拖入.md')
  const { win, dispose } = await launchApp()
  try {
    await win.evaluate(file => window.__actions.openPath(file), path)
    await win.locator('.ProseMirror').evaluate((element, base64) => {
      const files = new DataTransfer()
      const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0))
      files.items.add(new File([bytes], '图.png', { type: 'image/png' }))
      element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: files }))
    }, readFileSync(join(__dirname, '..', 'build', 'icon-small.png'), 'base64'))
    await expect(win.locator('.milkdown-image-block img')).toHaveCount(1)
    expect(await win.evaluate(() => window.__actions.save())).toBe(true)
    expect(readFileSync(path, 'utf8').match(/!\[/g)).toHaveLength(1)
    expect(readdirSync(join(root, 'assets'))).toHaveLength(1)
  } finally {
    await dispose()
  }
})
