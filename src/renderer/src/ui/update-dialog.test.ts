import { describe, expect, it, vi } from 'vitest'
import type { UpdateCheckResult } from '@shared/ipc'
import { showUpdateDialog } from './update-dialog'

const available: UpdateCheckResult = {
  status: 'available',
  currentVersion: '0.2.0',
  latestVersion: '0.2.10',
  releaseUrl: 'https://github.com/Eoneanyna/mdEdit/releases/tag/v0.2.10'
}

function text(): string {
  return document.querySelector('.update-dialog')?.textContent ?? ''
}

function buttons(): string[] {
  return [...document.querySelectorAll<HTMLButtonElement>('.update-dialog .prompt__btn')].map(
    (button) => button.textContent ?? ''
  )
}

describe('检查更新对话框', () => {
  it('展示检查中,随后显示已是最新并带当前版本', async () => {
    let resolve!: (value: { ok: true; value: UpdateCheckResult }) => void
    const close = showUpdateDialog({
      run: () => new Promise((r) => (resolve = r)),
      openRelease: async () => ({ ok: true })
    })
    expect(text()).toContain('正在检查更新')
    resolve({ ok: true, value: { status: 'up-to-date', currentVersion: '0.2.0', latestVersion: '0.2.0' } })
    await vi.waitFor(() => expect(text()).toContain('已是最新版本'))
    expect(text()).toContain('0.2.0')
    expect(buttons()).toEqual(['确定'])
    close()
    expect(document.querySelector('.update-dialog')).toBeNull()
  })

  it('发现新版本时显示版本号,前往下载打开 Release 页面后关闭', async () => {
    const openRelease = vi.fn(async () => ({ ok: true as const }))
    showUpdateDialog({ run: async () => ({ ok: true, value: available }), openRelease })
    await vi.waitFor(() => expect(text()).toContain('发现新版本'))
    expect(text()).toContain('0.2.10')
    expect(text()).toContain('0.2.0')
    const [download] = [...document.querySelectorAll<HTMLButtonElement>('.update-dialog .prompt__btn')]
    download!.click()
    await vi.waitFor(() => expect(openRelease).toHaveBeenCalledWith(available.releaseUrl))
    await vi.waitFor(() => expect(document.querySelector('.update-dialog')).toBeNull())
  })

  it('失败时展示原因且可重试,不抛出', async () => {
    const run = vi
      .fn<() => Promise<{ ok: true; value: UpdateCheckResult } | { ok: false; error: string }>>()
      .mockResolvedValueOnce({ ok: false, error: 'GitHub 请求过于频繁,请稍后再试' })
      .mockResolvedValueOnce({ ok: true, value: { status: 'up-to-date', currentVersion: '0.2.0', latestVersion: '0.2.0' } })
    showUpdateDialog({ run, openRelease: async () => ({ ok: true }) })
    await vi.waitFor(() => expect(text()).toContain('检查更新失败'))
    expect(text()).toContain('过于频繁')
    expect(buttons()).toEqual(['重试', '关闭'])
    ;[...document.querySelectorAll<HTMLButtonElement>('.update-dialog .prompt__btn')][0]!.click()
    await vi.waitFor(() => expect(text()).toContain('已是最新版本'))
    expect(run).toHaveBeenCalledTimes(2)
  })
})
