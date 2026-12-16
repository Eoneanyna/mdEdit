import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AutoUpdateSnapshot,
  RendererApi,
  Result,
  UpdateCheckResult,
  UpdaterChoice,
  UpdaterEvent
} from '@shared/ipc'
import { createUpdateFlow, type UpdateFlow } from './update-flow'

type EventHandler = (event: UpdaterEvent) => void

const preferences = {
  autoCheck: false,
  autoDownload: false,
  installOnQuit: false,
  skippedVersion: null
}

const idleSnapshot: AutoUpdateSnapshot = {
  status: 'idle',
  currentVersion: '0.3.1',
  availableVersion: null,
  error: null,
  releaseNotes: null,
  offline: false,
  paths: { cache: '', log: '' },
  preferences,
}

let activeFlow: UpdateFlow | null = null

function setupFlow(
  options: {
    supported?: boolean
    snapshot?: AutoUpdateSnapshot
    legacyResult?: UpdateCheckResult
  } = {}
): {
  flow: UpdateFlow
  emit: (event: UpdaterEvent) => void
  choices: UpdaterChoice[]
  checkAuto: boolean[]
  retry: ReturnType<typeof vi.fn>
  installNow: ReturnType<typeof vi.fn>
  installOnQuit: ReturnType<typeof vi.fn>
  cancelDownload: ReturnType<typeof vi.fn>
  skipVersion: ReturnType<typeof vi.fn>
  legacy: ReturnType<typeof vi.fn>
  openExternal: ReturnType<typeof vi.fn>
  notifications: string[]
} {
  let handler: EventHandler | null = null
  const snapshot = options.snapshot ?? idleSnapshot
  const choices: UpdaterChoice[] = []
  const checkAuto: boolean[] = []
  const notifications: string[] = []
  const chooseAutoUpdate = vi.fn(async (choice: UpdaterChoice): Promise<Result<null>> => {
    choices.push(choice)
    return { ok: true, value: null }
  })
  const checkAutoUpdate = vi.fn(async (manual: boolean): Promise<Result<null>> => {
    checkAuto.push(manual)
    return { ok: true, value: null }
  })
  const retry = vi.fn(async (): Promise<Result<null>> => ({ ok: true, value: null }))
  const installNow = vi.fn(async (): Promise<Result<'installing' | 'canceled'>> => ({
    ok: true,
    value: 'installing'
  }))
  const installOnQuit = vi.fn(async (): Promise<Result<null>> => ({ ok: true, value: null }))
  const cancelDownload = vi.fn(async (): Promise<Result<null>> => ({ ok: true, value: null }))
  const skipVersion = vi.fn(async (): Promise<Result<null>> => ({ ok: true, value: null }))
  const legacy = vi.fn(async (): Promise<Result<UpdateCheckResult>> => ({
    ok: true,
    value: options.legacyResult ?? {
      status: 'up-to-date',
      currentVersion: '0.3.1',
      latestVersion: '0.3.1'
    }
  }))
  const openExternal = vi.fn(async (_url?: string): Promise<Result<null>> => ({
    ok: true,
    value: null
  }))

  window.api = {
    onAutoUpdateEvent: (next: EventHandler) => {
      handler = next
      return () => {
        if (handler === next) handler = null
      }
    },
    getAutoUpdateState: vi.fn(async () => snapshot),
    chooseAutoUpdate,
    checkAutoUpdate,
    retryUpdateDownload: retry,
    installUpdateNow: installNow,
    installUpdateOnQuit: installOnQuit,
    cancelUpdateDownload: cancelDownload,
    skipUpdateVersion: skipVersion,
    checkUpdate: legacy,
    openExternal
  } as unknown as RendererApi

  const flow = createUpdateFlow({
    autoUpdateSupported: options.supported ?? true,
    notify: (message) => notifications.push(message),
    checkLegacy: () => legacy() as Promise<Result<UpdateCheckResult>>,
    openRelease: (url) => openExternal(url) as Promise<Result<null>>
  })
  activeFlow = flow

  return {
    flow,
    emit: (event) => handler?.(event),
    choices,
    checkAuto,
    retry,
    installNow,
    installOnQuit,
    cancelDownload,
    skipVersion,
    legacy,
    openExternal,
    notifications
  }
}

function dialog(): Element | null {
  return document.querySelector('.update-dialog')
}

function text(): string {
  return dialog()?.textContent ?? ''
}

function buttons(): HTMLButtonElement[] {
  return [...document.querySelectorAll<HTMLButtonElement>('.update-dialog .prompt__btn')]
}

function clickButton(label: string): void {
  const button = buttons().find((item) => item.textContent === label)
  expect(button, `缺少按钮 ${label}`).toBeDefined()
  button!.click()
}

afterEach(() => {
  activeFlow?.dispose()
  activeFlow = null
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

describe('自动更新交互流程', () => {
  it('平台不支持时继续走原有 GitHub 检查对话框', async () => {
    const { flow, legacy, checkAuto } = setupFlow({ supported: false })
    flow.checkForUpdates()
    await vi.waitFor(() => expect(text()).toContain('已是最新版本'))
    expect(legacy).toHaveBeenCalledTimes(1)
    expect(checkAuto).toEqual([])
  })

  it('首次发现新版本展示版本号与三个选择,选择前不下载', async () => {
    const { emit, choices } = setupFlow()
    emit({
      type: 'available',
      manual: false,
      currentVersion: '0.3.1',
      latestVersion: '0.4.0',
      releaseNotes: null,
      preferences
    })
    expect(dialog()).not.toBeNull()
    expect(text()).toContain('0.4.0')
    expect(text()).toContain('0.3.1')
    expect(buttons().map((button) => button.textContent)).toEqual([
      '跳过此版本',
      '暂不更新',
      '仅本次下载',
      '开启自动更新并下载'
    ])
    expect(choices).toEqual([])
  })

  it('开启自动更新并下载会提交 enable 选择', async () => {
    const { emit, choices } = setupFlow()
    emit({
      type: 'available',
      manual: false,
      currentVersion: '0.3.1',
      latestVersion: '0.4.0',
      releaseNotes: null,
      preferences
    })
    clickButton('开启自动更新并下载')
    await vi.waitFor(() => expect(choices).toEqual(['enable']))
    expect(dialog()).toBeNull()
  })

  it('仅本次下载不会持久化偏好', async () => {
    const { emit, choices } = setupFlow()
    emit({
      type: 'available',
      manual: false,
      currentVersion: '0.3.1',
      latestVersion: '0.4.0',
      releaseNotes: null,
      preferences
    })
    clickButton('仅本次下载')
    await vi.waitFor(() => expect(choices).toEqual(['once']))
  })

  it('暂不更新提交 later,Esc 关闭同样视为暂不更新', async () => {
    const first = setupFlow()
    first.emit({
      type: 'available',
      manual: false,
      currentVersion: '0.3.1',
      latestVersion: '0.4.0',
      releaseNotes: null,
      preferences
    })
    clickButton('暂不更新')
    await vi.waitFor(() => expect(first.choices).toEqual(['later']))

    const second = setupFlow()
    second.emit({
      type: 'available',
      manual: false,
      currentVersion: '0.3.1',
      latestVersion: '0.4.0',
      releaseNotes: null,
      preferences
    })
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await vi.waitFor(() => expect(second.choices).toEqual(['later']))
  })

  it('已开启自动更新时发现新版本不弹首次选择框', () => {
    const { emit, choices } = setupFlow()
    emit({
      type: 'available',
      manual: false,
      currentVersion: '0.3.1',
      latestVersion: '0.4.0',
      releaseNotes: null,
      preferences: { ...preferences, autoDownload: true }
    })
    expect(dialog()).toBeNull()
    expect(choices).toEqual([])
  })

  it('下载失败展示可读错误,重试调用下载重试入口', async () => {
    const { emit, retry } = setupFlow()
    emit({
      type: 'download-failed',
      version: '0.4.0',
      error: '更新包校验失败,请重试',
      preferences
    })
    expect(text()).toContain('下载更新失败')
    expect(text()).toContain('更新包校验失败,请重试')
    clickButton('重试')
    await vi.waitFor(() => expect(retry).toHaveBeenCalledTimes(1))
    expect(dialog()).toBeNull()
  })

  it('下载完成提供立即重启安装与退出时安装', async () => {
    const { emit, installNow, installOnQuit, notifications } = setupFlow()
    emit({ type: 'downloaded', version: '0.4.0', preferences })
    expect(text()).toContain('0.4.0')
    expect(buttons().map((button) => button.textContent)).toEqual([
      '退出时安装',
      '立即重启安装'
    ])
    clickButton('立即重启安装')
    await vi.waitFor(() => expect(installNow).toHaveBeenCalledTimes(1))
    expect(dialog()).toBeNull()

    emit({ type: 'downloaded', version: '0.4.0', preferences })
    clickButton('退出时安装')
    await vi.waitFor(() => expect(installOnQuit).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(notifications).toContain('将在退出应用时安装更新'))
  })

  it('手动检查走自动更新链路并处理检查结果', async () => {
    const { flow, emit, checkAuto } = setupFlow()
    flow.checkForUpdates()
    await vi.waitFor(() => expect(checkAuto).toEqual([true]))
    emit({ type: 'checking', manual: true })
    expect(text()).toContain('正在检查更新')
    emit({
      type: 'up-to-date',
      manual: true,
      currentVersion: '0.3.1',
      latestVersion: '0.3.1',
      preferences
    })
    expect(text()).toContain('已是最新版本')
    expect(text()).toContain('0.3.1')
    clickButton('确定')
    expect(dialog()).toBeNull()
  })

  it('手动检查失败可重试', async () => {
    const { emit, checkAuto } = setupFlow()
    emit({
      type: 'check-failed',
      manual: true,
      error: '无法连接更新服务,请检查网络后重试',
      preferences
    })
    expect(text()).toContain('检查更新失败')
    expect(text()).toContain('无法连接更新服务')
    clickButton('重试')
    await vi.waitFor(() => expect(checkAuto).toEqual([true]))
  })

  it('取消安装提示不打断编辑,安装失败给出错误', () => {
    const { emit, notifications } = setupFlow()
    emit({ type: 'install-canceled', preferences })
    expect(notifications).toContain('已取消安装更新')
    emit({ type: 'install-failed', error: '安装更新失败,请稍后重试',
      preferences })
    expect(text()).toContain('安装更新失败')
    expect(text()).toContain('安装更新失败,请稍后重试')
    expect(buttons().map((button) => button.textContent)).toEqual(['重试', '关闭'])
  })

  it('初始化时恢复已下载和待选择状态', async () => {
    const first = setupFlow({
      snapshot: { ...idleSnapshot, status: 'downloaded', availableVersion: '0.4.0' }
    })
    await vi.waitFor(() => expect(text()).toContain('更新已下载'))
    expect(buttons().map((button) => button.textContent)).toEqual([
      '退出时安装',
      '立即重启安装'
    ])
    first.flow.dispose()

    setupFlow({
      snapshot: { ...idleSnapshot, status: 'available', availableVersion: '0.4.0' }
    })
    await vi.waitFor(() => expect(text()).toContain('发现新版本'))
    expect(text()).toContain('0.4.0')
  })

  it('下载进度展示百分比并支持取消,取消后不进入安装', async () => {
    const { emit, cancelDownload, notifications } = setupFlow()
    emit({
      type: 'available',
      manual: false,
      currentVersion: '0.3.1',
      latestVersion: '0.4.0',
      releaseNotes: null,
      preferences: { ...preferences, autoDownload: true }
    })
    emit({ type: 'download-progress', version: '0.4.0', percent: 42.4 })
    expect(text()).toContain('下载进度 42%')
    clickButton('取消下载')
    await vi.waitFor(() => expect(cancelDownload).toHaveBeenCalledTimes(1))
    emit({ type: 'download-canceled', preferences })
    expect(notifications).toContain('已取消更新下载')
    expect(dialog()).toBeNull()
  })

  it('发布说明保持纯文本,跳过版本关闭对话框并同步状态', async () => {
    const { emit, skipVersion, notifications } = setupFlow()
    emit({
      type: 'available',
      manual: false,
      currentVersion: '0.3.1',
      latestVersion: '0.4.0',
      releaseNotes: '<img src=x onerror=alert(1)> 修复记录',
      preferences
    })
    const notes = dialog()?.querySelector('.update-dialog__notes')
    expect(notes?.textContent).toContain('<img src=x onerror=alert(1)> 修复记录')
    expect(notes?.innerHTML).not.toContain('<img')
    clickButton('跳过此版本')
    await vi.waitFor(() => expect(skipVersion).toHaveBeenCalledTimes(1))
    expect(notifications).toContain('已跳过版本 0.4.0')
    expect(dialog()).toBeNull()
  })

  it('下载完成使用非模态提示且可稍后处理,不抢焦点', async () => {
    const { emit, installNow, notifications } = setupFlow()
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    emit({ type: 'downloaded', version: '0.4.0', preferences })
    expect(dialog()).not.toBeNull()
    expect(document.querySelector('.prompt-mask')).toBeNull()
    expect(document.querySelector('.update-notice')).not.toBeNull()
    expect(document.activeElement).toBe(input)
    expect(buttons().map((button) => button.textContent)).toEqual([
      '退出时安装',
      '立即重启安装'
    ])
    const later = document.querySelector<HTMLButtonElement>('.update-dialog__later')
    expect(later?.textContent).toBe('稍后')
    later!.click()
    expect(dialog()).toBeNull()
    expect(notifications).toContain(
      '更新 0.4.0 已下载，可稍后通过“帮助 → 检查更新…”继续安装'
    )
    expect(installNow).not.toHaveBeenCalled()
  })

  it('后台下载失败只做非模态提示,不反复弹窗', () => {
    const { emit, notifications } = setupFlow()
    emit({
      type: 'download-failed',
      version: '0.4.0',
      error: '下载更新失败,请检查网络后重试',
      manual: false,
      preferences
    })
    expect(dialog()).toBeNull()
    expect(notifications).toContain('下载更新失败:下载更新失败,请检查网络后重试')
  })

  it('下载进度非模态展示并复用同一个提示,避免打断编辑', () => {
    const { emit } = setupFlow()
    emit({ type: 'download-progress', version: '0.4.0', percent: 10 })
    emit({ type: 'download-progress', version: '0.4.0', percent: 42 })
    expect(document.querySelectorAll('.update-dialog')).toHaveLength(1)
    expect(document.querySelector('.prompt-mask')).toBeNull()
    expect(text()).toContain('下载进度 42%')
  })

  it('元数据异常时回退到现有手动下载页并展示原因', async () => {
    const release: UpdateCheckResult = {
      status: 'available',
      currentVersion: '0.3.1',
      latestVersion: '0.4.0',
      releaseUrl: 'https://github.com/Eoneanyna/mdEdit/releases/tag/v0.4.0'
    }
    const { emit, legacy, openExternal } = setupFlow({ legacyResult: release })
    emit({
      type: 'metadata-fallback',
      manual: true,
      reason: '当前平台没有可用的更新包,已回退到手动下载',
      preferences
    })
    await vi.waitFor(() => expect(text()).toContain('发现新版本'))
    expect(text()).toContain('当前平台没有可用的更新包')
    expect(legacy).toHaveBeenCalledTimes(1)
    clickButton('前往下载')
    await vi.waitFor(() => expect(openExternal).toHaveBeenCalledWith(release.releaseUrl))
  })

  it('后台元数据异常不弹窗;离线可读且手动检查才提示', () => {
    const background = setupFlow()
    background.emit({
      type: 'metadata-fallback',
      manual: false,
      reason: '更新版本号未递增,已回退到手动下载',
      preferences
    })
    expect(dialog()).toBeNull()
    expect(background.notifications.some((item) => item.includes('更新信息异常'))).toBe(true)
    background.flow.dispose()

    const offline = setupFlow()
    offline.emit({ type: 'offline', manual: false, preferences })
    expect(dialog()).toBeNull()
    expect(offline.notifications).toContain('当前离线，无法检查更新')
    offline.emit({ type: 'network-restored', preferences: { ...preferences, autoCheck: true } })
    expect(offline.notifications).toContain('网络已恢复，正在检查更新…')

    offline.emit({ type: 'offline', manual: true, preferences })
    expect(text()).toContain('当前离线')
    expect(buttons().map((button) => button.textContent)).toEqual(['确定'])
  })
})
