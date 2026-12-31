import { expect, test } from '@playwright/test'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chooseSavePath, launchApp, makeWorkspace, type AppHarness, type PageHooks } from './helpers'

type Hooks = PageHooks & { __actions: { setWorkspace(path: string): Promise<void> } }

let harness: AppHarness | undefined
test.afterEach(async () => {
  const current = harness
  harness = undefined
  await current?.dispose()
})

test('强制结束后可找回两个草稿，预览差异后另存新文件，磁盘原件不变', async () => {
  test.setTimeout(90_000)
  const userData = mkdtempSync(join(tmpdir(), 'mdedit-recover-'))
  const dir = makeWorkspace({ '原件.md': '原文不能覆盖\n' })
  const original = join(dir, '原件.md')
  const copy = join(dir, '恢复.md')
  harness = await launchApp({ userData })
  const first = harness.win
  await first.evaluate(async ([root, path]) => {
    const hooks = window as unknown as Hooks
    hooks.__actions.setAutoSave(false)
    await hooks.__actions.setWorkspace(root)
    await hooks.__actions.openPath(path)
    hooks.__editor.setMarkdown('保留这份修改\n')
  }, [dir, original])
  await first.locator('#add-tab').click()
  await first.keyboard.insertText('无路径的第二份草稿')
  await expect.poll(() => first.evaluate(async root => {
    const data = await window.api.history.list(root)
    return data.ok && data.value.entries.filter(row => row.live).length
  }, dir)).toBe(2)
  // 直接终止整个进程树，不经过关窗、保存或清理回调。
  await harness.dispose()
  harness = undefined
  expect(readFileSync(original, 'utf8')).toBe('原文不能覆盖\n')
  harness = await launchApp({ userData })
  const { win } = harness
  await expect(win.locator('#recovery-notice')).toContainText('2 份')
  await win.locator('#review-drafts').click()
  await expect(win.locator('.history-entry')).toHaveCount(2)
  await win.locator('.history-entry').filter({ hasText: '未命名' }).click()
  await expect(win.locator('#history-diff')).toContainText('无路径的第二份草稿')
  await win.locator('.history-entry').filter({ hasText: '原件.md' }).click()
  await expect(win.locator('#history-diff del')).toContainText('原文不能覆盖')
  await expect(win.locator('#history-diff ins')).toContainText('保留这份修改')
  await chooseSavePath(harness!.app, original)
  await win.locator('#history-restore').click()
  await expect(win.locator('#history-status')).toContainText('不同')
  await chooseSavePath(harness!.app, copy)
  await win.locator('#history-restore').click()
  await expect(win.locator('#history-dialog')).toBeHidden()
  await expect(win.locator('.tab__label')).toContainText('恢复.md')
  expect(readFileSync(copy, 'utf8')).toBe('保留这份修改\n')
  expect(readFileSync(original, 'utf8')).toBe('原文不能覆盖\n')
  await expect(win.locator('#recovery-notice')).toContainText('1 份')
})

test('保存前版本保留原始字节，取消清空不影响记录，禁用后不再新增', async () => {
  const dir = makeWorkspace({ '原件.txt': '一\r\n二\r\n' })
  const file = join(dir, '原件.txt')
  harness = await launchApp()
  const { win } = harness
  await win.evaluate(async ([root, path]) => {
    const hooks = window as unknown as Hooks
    await hooks.__actions.setWorkspace(root)
    await hooks.__actions.openPath(path)
    hooks.__editor.setMarkdown('新版本')
    await hooks.__actions.save()
  }, [dir, file])
  await win.getByRole('button', { name: '恢复草稿与历史版本' }).click({ timeout: 3000 })
  await expect(win.locator('#history-versions')).toHaveAttribute('aria-pressed', 'true')
  await expect(win.locator('#history-diff ins')).toContainText('一')
  await expect(win.locator('#history-diff del')).toContainText('新版本')
  await expect(win.locator('#history-hint')).toContainText('不会覆盖原文件')
  await win.locator('#history-view').click()
  await expect(win.locator('#history-diff')).toHaveText('一\n二\n')
  await win.locator('#history-view').click()
  await expect(win.locator('#history-diff del')).toContainText('新版本')
  const copy = join(dir, '上一版.txt')
  await chooseSavePath(harness!.app, copy)
  await win.locator('#history-restore').click()
  await expect(win.locator('.tab__label').last()).toHaveText('上一版.txt')
  expect(readFileSync(copy, 'utf8')).toBe('一\r\n二\r\n')
  expect(readFileSync(file, 'utf8')).toBe('新版本')

  await win.locator('#btn-history').click()
  await win.locator('#history-settings').click()
  await win.locator('#history-clear').click()
  await win.locator('#history-no').click()
  await expect(win.locator('.history-entry')).toHaveCount(1)
  await win.locator('#history-clear').click()
  await win.locator('#history-yes').click()
  await expect(win.locator('.history-entry')).toHaveCount(0)
  await win.locator('#history-enabled').uncheck()
  await expect(win.locator('#history-status')).toContainText('停止记录')
  await win.keyboard.press('Escape')
  await win.evaluate(async path => {
    const hooks = window as unknown as Hooks
    await hooks.__actions.openPath(path)
    hooks.__editor.setMarkdown('新内容')
    await hooks.__actions.save()
  }, file)
  await win.locator('#btn-history').click()
  await expect(win.locator('.history-entry')).toHaveCount(0)
  await expect(win.locator('#history-status')).toContainText('停止记录')
  expect(readFileSync(file, 'utf8')).toBe('新内容')
})

test('后台冲突保留本机稿及原路径，取消并关闭该标签后清除本次草稿', async () => {
  const dir = makeWorkspace({ '甲.md': '原文\n', '乙.md': '乙\n' })
  const file = join(dir, '甲.md')
  harness = await launchApp()
  const { win } = harness
  await win.evaluate(async ([root, a, b]) => {
    const { __actions, __editor } = window as unknown as Hooks
    __actions.setAutoSave(false)
    await __actions.setWorkspace(root)
    await __actions.openPath(a)
    __editor.setMarkdown('本地尚未保存\n')
    await __actions.openPath(b)
  }, [dir, file, join(dir, '乙.md')])
  writeFileSync(file, '其他程序写入\n')
  await expect.poll(() => win.evaluate(async root => {
    const rows = await window.api.history.list(root)
    return rows.ok && rows.value.entries.some(row => row.conflict && row.live)
  }, dir), { timeout: 15_000 }).toBe(true)
  await win.locator('#btn-history').click()
  await expect(win.locator('#history-diff del')).toContainText('其他程序写入')
  await expect(win.locator('#history-diff ins')).toContainText('本地尚未保存')
  await expect(win.locator('.history-document small')).toHaveText(/ \/ 甲\.md$/)
  await expect(win.locator('.history-document small')).toHaveAttribute('title', file)
  await win.keyboard.press('Control+Tab')
  await expect(win.locator('.tab.is-active .tab__label')).toHaveText('乙.md')
  await win.keyboard.press('Escape')
  await win.locator('.tab__close').first().click()
  await win.locator('[data-act=discard]').click()
  await expect.poll(() => win.evaluate(async root => {
    const rows = await window.api.history.list(root)
    return rows.ok && rows.value.entries.length
  }, dir)).toBe(0)
  expect(readFileSync(file, 'utf8')).toBe('其他程序写入\n')
})

test('刷新窗口仍能找到未保存内容，删除单条记录后同步更新恢复数量', async () => {
  harness = await launchApp()
  const { win } = harness
  const root = makeWorkspace({ '示例.md': '旧文字\n' })
  await win.evaluate(async ([dir, file]) => {
    const { __actions, __editor } = window as unknown as Hooks
    __actions.setAutoSave(false)
    await __actions.setWorkspace(dir)
    await __actions.openPath(file)
    __editor.setMarkdown('刷新前的修改\n')
  }, [root, join(root, '示例.md')])
  await expect.poll(() => win.evaluate(async dir => {
    const rows = await window.api.history.list(dir)
    return rows.ok && rows.value.entries.some(row => row.live)
  }, root)).toBe(true)
  await win.reload()
  await expect(win.locator('#recovery-notice')).toContainText('1 份')
  await win.click('#review-drafts')
  await expect(win.locator('#history-diff ins')).toContainText('刷新前的修改')
  await expect(win.locator('#history-scope option:checked')).toContainText('1 待恢复')
  await win.click('#history-delete')
  await win.click('#history-yes')
  await expect(win.locator('#history-scope option:checked')).not.toContainText('待恢复')
  await expect(win.locator('#recovery-notice')).toBeHidden()
  expect(readFileSync(join(root, '示例.md'), 'utf8')).toBe('旧文字\n')
})
