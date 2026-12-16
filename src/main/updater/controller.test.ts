// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { UpdaterEvent } from '@shared/update'
import type {
  UpdaterAdapter,
  UpdaterCheckOutcome,
  UpdaterEventHandlers
} from './adapter'
import { createUpdaterController } from './controller'

interface FakeAdapterHandle {
  adapter: UpdaterAdapter
  calls: { check: number; download: number; quitAndInstall: number }
  hooks: { onQuitAndInstall: () => void }
  setCheckResult(result: UpdaterCheckOutcome): void
  setCheckError(error: unknown): void
  setDownloadError(error: unknown): void
  setInstallError(error: unknown): void
  setDownloadCancelled(cancelled: boolean): void
  setPendingCheck(pending: boolean): void
  releasePendingCheck(): void
}

function createFakeAdapter(): FakeAdapterHandle {
  let handlers: UpdaterEventHandlers | null = null
  let checkResult: UpdaterCheckOutcome = {
    isUpdateAvailable: true,
    updateInfo: { version: '0.4.0' }
  }
  let checkError: unknown = null
  let downloadError: unknown = null
  let installError: unknown = null
  let downloadCancelled = false
  let pendingChecks = 0
  let pendingCheckResolvers: Array<() => void> = []
  const calls = { check: 0, download: 0, quitAndInstall: 0 }
  const hooks = { onQuitAndInstall: (): void => {} }

  const adapter: UpdaterAdapter = {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    async checkForUpdates(): Promise<UpdaterCheckOutcome> {
      calls.check += 1
      handlers?.onChecking?.()
      if (checkError) {
        const error = checkError
        handlers?.onError?.(error)
        throw error
      }
      if (pendingChecks > 0) {
        pendingChecks -= 1
        await new Promise<void>((resolve) => {
          pendingCheckResolvers.push(resolve)
        })
      }
      if (checkResult.isUpdateAvailable) {
        handlers?.onUpdateAvailable?.(checkResult.updateInfo)
      } else {
        handlers?.onUpdateNotAvailable?.(checkResult.updateInfo)
      }
      return checkResult
    },
    async downloadUpdate(): Promise<unknown> {
      calls.download += 1
      if (downloadError) {
        const error = downloadError
        downloadError = null
        handlers?.onError?.(error)
        throw error
      }
      if (downloadCancelled) {
        downloadCancelled = false
        handlers?.onDownloadProgress?.({ version: checkResult.updateInfo.version, percent: 25 })
        const error = new Error('cancelled')
        handlers?.onError?.(error)
        throw error
      }
      handlers?.onUpdateDownloaded?.(checkResult.updateInfo)
      return []
    },
    quitAndInstall(): boolean {
      calls.quitAndInstall += 1
      hooks.onQuitAndInstall()
      if (installError) {
        const error = installError
        installError = null
        handlers?.onError?.(error)
        return false
      }
      return true
    },
    subscribe(next: UpdaterEventHandlers): () => void {
      handlers = next
      return () => {
        if (handlers === next) handlers = null
      }
    }
    ,
    isCancellationError(error: unknown): boolean {
      return error instanceof Error && error.message === 'cancelled'
    }
  }

  return {
    adapter,
    calls,
    hooks,
    setCheckResult(result) {
      checkResult = result
    },
    setCheckError(error) {
      checkError = error
    },
    setDownloadError(error) {
      downloadError = error
    },
    setInstallError(error) {
      installError = error
    },
    setDownloadCancelled(cancelled) {
      downloadCancelled = cancelled
    },
    setPendingCheck(pending) {
      if (pending) {
        pendingChecks += 1
      } else {
        pendingChecks = 0
        pendingCheckResolvers = []
      }
    },
    releasePendingCheck() {
      pendingCheckResolvers.forEach((resolve) => resolve())
      pendingCheckResolvers = []
    }
  }
}

async function flush(): Promise<void> {
  for (let index = 0; index < 6; index += 1) await Promise.resolve()
}

function setup(
  options: {
    autoUpdate?: boolean
    supported?: boolean
    autoCheck?: boolean
    skippedVersion?: string | null
  } = {}
) {
  const fake = createFakeAdapter()
  const events: UpdaterEvent[] = []
  const log: string[] = []
  const setCalls: boolean[] = []
  const setAutoInstallCalls: boolean[] = []
  let autoUpdate = options.autoUpdate ?? false
  let autoCheckUpdate = options.autoCheck ?? false
  let autoInstallOnQuit = false
  let skippedVersion = options.skippedVersion ?? null
  let confirmResult = true

  fake.hooks.onQuitAndInstall = () => log.push('quitAndInstall')

  const controller = createUpdaterController({
    createAdapter: () => fake.adapter,
    isSupported: () => options.supported ?? true,
    currentVersion: () => '0.3.1',
    preferences: {
      getAutoUpdate: () => autoUpdate,
      setAutoUpdate: (enabled) => {
        autoUpdate = enabled
        setCalls.push(enabled)
        log.push('setAutoUpdate')
      },
      getAutoCheckUpdate: () => autoCheckUpdate,
      setAutoCheckUpdate: (enabled) => {
        autoCheckUpdate = enabled
        log.push('setAutoCheckUpdate')
      },
      getAutoInstallOnQuit: () => autoInstallOnQuit,
      setAutoInstallOnQuit: (enabled) => {
        autoInstallOnQuit = enabled
        setAutoInstallCalls.push(enabled)
        log.push('setAutoInstallOnQuit')
      },
      getSkippedUpdateVersion: () => skippedVersion,
      setSkippedUpdateVersion: (version) => {
        skippedVersion = version
        log.push('setSkippedUpdateVersion')
      }
    },
    emitEvent: (event) => events.push(event),
    confirmClose: async (detail) => {
      log.push('confirmClose')
      return detail.length > 0 && confirmResult
    },
    stopRag: async () => {
      log.push('stopRag')
    }
  })

  return {
    controller,
    fake,
    events,
    log,
    setCalls,
    setConfirm(value: boolean) {
      confirmResult = value
    },
    getAutoUpdate: () => autoUpdate,
    getAutoCheckUpdate: () => autoCheckUpdate,
    getSkippedVersion: () => skippedVersion,
    setAutoInstallCalls
  }
}

describe('自动更新状态机', () => {
  it('平台不支持时不创建 adapter、不发起检查', async () => {
    const { controller, fake, events } = setup({ supported: false })
    await controller.check({ manual: true })
    expect(fake.calls.check).toBe(0)
    expect(events).toEqual([])
  })

  it('首次启动检查不受开关限制,后续后台请求受开关控制', async () => {
    const { controller, fake, events } = setup({ autoCheck: false })
    await controller.check({ manual: false })
    expect(fake.calls.check).toBe(1)
    expect(controller.getSnapshot().preferences.autoCheck).toBe(false)
    expect(events).toContainEqual(expect.objectContaining({ type: 'available' }))

    await controller.check({ manual: false })
    expect(fake.calls.check).toBe(1)
    expect(controller.getSnapshot().preferences.autoCheck).toBe(false)

    controller.setAutoCheckUpdate(false)
    await controller.check({ manual: false })
    expect(fake.calls.check).toBe(1)

    controller.choose('later')
    await controller.check({ manual: true })
    expect(fake.calls.check).toBe(2)
  })

  it('手动检查会取消进行中的后台检查并重新发起', async () => {
    const { controller, fake, events } = setup()
    fake.setPendingCheck(true)
    const background = controller.check({ manual: false })
    await flush()
    expect(controller.getSnapshot().status).toBe('checking')

    fake.setCheckResult({
      isUpdateAvailable: false,
      updateInfo: { version: '0.3.1' }
    })
    fake.setPendingCheck(true)
    const manual = controller.check({ manual: true })
    expect(controller.getSnapshot().status).toBe('checking')
    expect(controller.getSnapshot().status).toBe('checking')

    fake.releasePendingCheck()
    await background
    await manual

    expect(fake.calls.check).toBe(2)
    expect(events).not.toContainEqual(
      expect.objectContaining({ type: 'up-to-date', manual: false })
    )
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'up-to-date', manual: true })
    )
    expect(controller.getSnapshot().status).toBe('idle')
  })

  it('跳过版本持久化并抑制后台提示,手动检查仍重新提示', async () => {
    const first = setup()
    await first.controller.check({ manual: false })
    first.controller.skipVersion()
    expect(first.getSkippedVersion()).toBe('0.4.0')
    expect(first.controller.getSnapshot()).toMatchObject({
      status: 'idle',
      availableVersion: null,
      releaseNotes: null
    })

    const second = setup({ skippedVersion: first.getSkippedVersion() })
    await second.controller.check({ manual: false })
    expect(second.events).not.toContainEqual(expect.objectContaining({ type: 'available' }))
    expect(second.controller.getSnapshot()).toMatchObject({
      status: 'idle',
      availableVersion: null
    })

    await second.controller.check({ manual: true })
    expect(second.events).toContainEqual(expect.objectContaining({
      type: 'available',
      manual: true,
      latestVersion: '0.4.0'
    }))
  })

  it('自动下载开关持久化,下载完成后开启退出安装偏好会立即武装退出安装', async () => {
    const { controller, fake, getAutoUpdate, setAutoInstallCalls } = setup({ autoUpdate: true })
    await controller.check({ manual: false })
    await vi.waitFor(() => expect(fake.calls.download).toBe(1))
    expect(getAutoUpdate()).toBe(true)

    controller.setAutoInstallOnQuit(true)
    expect(setAutoInstallCalls).toEqual([true])
    expect(controller.getSnapshot().preferences.installOnQuit).toBe(true)
  })

  it('下载取消不进入安装,保留新版本并允许重新下载', async () => {
    const { controller, fake, events } = setup()
    await controller.check({ manual: false })
    fake.setDownloadCancelled(true)
    controller.choose('once')
    await vi.waitFor(() =>
      expect(events).toContainEqual(expect.objectContaining({ type: 'download-canceled' }))
    )
    expect(fake.calls.quitAndInstall).toBe(0)
    expect(controller.getSnapshot()).toMatchObject({
      status: 'available',
      availableVersion: '0.4.0'
    })

    controller.choose('once')
    await vi.waitFor(() => expect(controller.getSnapshot().status).toBe('downloaded'))
    expect(fake.calls.download).toBe(2)
  })

  it('发布说明从更新元数据透传且仍是纯文本', async () => {
    const { controller, fake } = setup()
    fake.setCheckResult({
      isUpdateAvailable: true,
      updateInfo: {
        version: '0.4.0',
        releaseNotes: '<script>alert(1)</script> 功能摘要'
      }
    })
    await controller.check({ manual: false })
    expect(controller.getSnapshot()).toMatchObject({
      status: 'available',
      releaseNotes: '<script>alert(1)</script> 功能摘要'
    })
  })

  it('默认自动更新关闭:首次发现只提示,未选择前不下载;暂不更新不下载', async () => {
    const { controller, fake, events, getAutoUpdate } = setup()
    expect(controller.hasChecked()).toBe(false)
    await controller.check({ manual: false })
    expect(controller.hasChecked()).toBe(true)
    expect(fake.calls.check).toBe(1)
    expect(fake.calls.download).toBe(0)
    expect(fake.adapter.autoDownload).toBe(false)
    expect(fake.adapter.autoInstallOnAppQuit).toBe(false)
    expect(getAutoUpdate()).toBe(false)
    expect(events).toContainEqual({
      type: 'available',
      manual: false,
      currentVersion: '0.3.1',
      latestVersion: '0.4.0',
      releaseNotes: null,
      preferences: {
        autoCheck: false,
        autoDownload: false,
        installOnQuit: false,
        skippedVersion: null
      }
    })

    controller.choose('later')
    await flush()
    expect(fake.calls.download).toBe(0)
    expect(controller.getSnapshot().status).toBe('idle')
  })

  it('已有待确认的新版本时不重复检查,手动检查重新展示提示', async () => {
    const { controller, fake, events } = setup()
    await controller.check({ manual: false })
    await controller.check({ manual: false })
    expect(fake.calls.check).toBe(1)
    expect(fake.calls.download).toBe(0)

    await controller.check({ manual: true })
    expect(fake.calls.check).toBe(1)
    expect(events).toContainEqual({
      type: 'available',
      manual: true,
      currentVersion: '0.3.1',
      latestVersion: '0.4.0',
      releaseNotes: null,
      preferences: {
        autoCheck: false,
        autoDownload: false,
        installOnQuit: false,
        skippedVersion: null
      }
    })
  })

  it('仅本次下载不持久化偏好,下载完成后提示安装', async () => {
    const { controller, fake, events, getAutoUpdate } = setup()
    await controller.check({ manual: true })
    controller.choose('once')
    await vi.waitFor(() => expect(fake.calls.download).toBe(1))
    await flush()
    expect(getAutoUpdate()).toBe(false)
    expect(events).toContainEqual({
      type: 'downloaded',
      version: '0.4.0',
      preferences: {
        autoCheck: false,
        autoDownload: false,
        installOnQuit: false,
        skippedVersion: null
      }
    })
    expect(controller.getSnapshot()).toMatchObject({
      status: 'downloaded',
      availableVersion: '0.4.0',
      preferences: {
        autoCheck: false,
        autoDownload: false,
        installOnQuit: false,
        skippedVersion: null
      }
    })
  })

  it('开启自动更新会持久化,后续新版本直接后台下载', async () => {
    const first = setup()
    await first.controller.check({ manual: false })
    first.controller.choose('enable')
    await vi.waitFor(() => expect(first.fake.calls.download).toBe(1))
    expect(first.setCalls).toEqual([true])
    expect(first.getAutoUpdate()).toBe(true)

    const next = setup({ autoUpdate: first.getAutoUpdate() })
    await next.controller.check({ manual: false })
    await vi.waitFor(() => expect(next.fake.calls.download).toBe(1))
    expect(next.events).toContainEqual(expect.objectContaining({
      type: 'available',
      manual: false,
      currentVersion: '0.3.1',
      latestVersion: '0.4.0',
      preferences: expect.objectContaining({ autoDownload: true })
    }))
    expect(next.controller.getSnapshot().status).toBe('downloaded')
  })

  it('检查失败给出可读错误,重试可恢复', async () => {
    const { controller, fake, events } = setup()
    fake.setCheckError(new Error('net::ERR_INTERNET_DISCONNECTED'))
    await controller.check({ manual: true })
    expect(fake.calls.download).toBe(0)
    expect(events).toContainEqual(expect.objectContaining({
      type: 'check-failed',
      manual: true,
      error: '无法连接更新服务,请检查网络后重试'
    }))
    expect(controller.getSnapshot()).toMatchObject({
      status: 'error',
      error: '无法连接更新服务,请检查网络后重试'
    })

    fake.setCheckError(null)
    await controller.check({ manual: true })
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'available', manual: true })
    )
  })

  it('下载校验失败不影响状态机,可手动重试并成功', async () => {
    const { controller, fake, events } = setup()
    await controller.check({ manual: false })
    fake.setDownloadError(new Error('sha512 checksum mismatch'))
    controller.choose('once')
    await vi.waitFor(() =>
      expect(events).toContainEqual(expect.objectContaining({
        type: 'download-failed',
        version: '0.4.0',
        error: '更新包校验失败,请重试'
      }))
    )
    expect(controller.getSnapshot().status).toBe('error')

    controller.retryDownload()
    await vi.waitFor(() => expect(fake.calls.download).toBe(2))
    await vi.waitFor(() =>
      expect(events).toContainEqual(expect.objectContaining({ type: 'downloaded' }))
    )
    expect(controller.getSnapshot().status).toBe('downloaded')
  })

  it('立即重启安装先走保存保护,并在安装前停止 RAG', async () => {
    const { controller, fake, log } = setup()
    await controller.check({ manual: false })
    controller.choose('once')
    await vi.waitFor(() => expect(controller.getSnapshot().status).toBe('downloaded'))

    expect(await controller.installNow()).toBe('installing')
    expect(log).toEqual(['confirmClose', 'stopRag', 'quitAndInstall'])
    expect(fake.calls.quitAndInstall).toBe(1)
  })

  it('保存保护取消时既不重启安装也不停止 RAG,并保留已下载更新', async () => {
    const { controller, fake, log, events, setConfirm } = setup()
    await controller.check({ manual: false })
    controller.choose('once')
    await vi.waitFor(() => expect(controller.getSnapshot().status).toBe('downloaded'))

    setConfirm(false)
    expect(await controller.installNow()).toBe('canceled')
    expect(log).toEqual(['confirmClose'])
    expect(fake.calls.quitAndInstall).toBe(0)
    expect(events).toContainEqual(expect.objectContaining({ type: 'install-canceled' }))
    expect(controller.getSnapshot()).toMatchObject({
      status: 'downloaded',
      availableVersion: '0.4.0'
    })
  })

  it('立即安装失败会回滚到已下载并发出 install-failed,之后仍可重新安装', async () => {
    const { controller, fake, events } = setup()
    await controller.check({ manual: false })
    controller.choose('once')
    await vi.waitFor(() => expect(controller.getSnapshot().status).toBe('downloaded'))

    fake.setInstallError(new Error('installer exited'))
    expect(await controller.installNow()).toBe('canceled')
    expect(events).toContainEqual(expect.objectContaining({
      type: 'install-failed',
      error: '安装更新失败,请稍后重试'
    }))
    expect(controller.getSnapshot()).toMatchObject({
      status: 'downloaded',
      availableVersion: '0.4.0',
      preferences: expect.objectContaining({ installOnQuit: false })
    })

    expect(await controller.installNow()).toBe('installing')
    expect(fake.calls.quitAndInstall).toBe(2)
  })

  it('安装失败后不会残留 installing 状态阻止检查,手动检查重新展示已下载', async () => {
    const { controller, fake, events } = setup()
    await controller.check({ manual: false })
    controller.choose('once')
    await vi.waitFor(() => expect(controller.getSnapshot().status).toBe('downloaded'))

    fake.setInstallError(new Error('installer exited'))
    await controller.installNow()
    expect(controller.getSnapshot().status).toBe('downloaded')

    await controller.check({ manual: true })
    expect(fake.calls.check).toBe(1)
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'downloaded', version: '0.4.0' })
    )
  })

  it('退出时安装复用未保存保护,取消则不安装且保留下载', async () => {
    const { controller, fake, log, events, setConfirm } = setup()
    await controller.check({ manual: false })
    controller.choose('once')
    await vi.waitFor(() => expect(controller.getSnapshot().status).toBe('downloaded'))

    controller.installOnQuit()
    expect(controller.getSnapshot().preferences.installOnQuit).toBe(true)
    setConfirm(false)
    let prevented = false
    controller.handleBeforeQuit({
      preventDefault: () => {
        prevented = true
      }
    })
    await vi.waitFor(() =>
      expect(events).toContainEqual(expect.objectContaining({ type: 'install-canceled' }))
    )
    expect(prevented).toBe(true)
    expect(log).toEqual(['confirmClose'])
    expect(fake.calls.quitAndInstall).toBe(0)
    expect(controller.getSnapshot()).toMatchObject({
      status: 'downloaded',
      preferences: expect.objectContaining({ installOnQuit: false })
    })
  })

  it('退出时安装确认后先停止 RAG 再交给更新器安装', async () => {
    const { controller, fake, log, events } = setup()
    await controller.check({ manual: false })
    controller.choose('once')
    await vi.waitFor(() => expect(controller.getSnapshot().status).toBe('downloaded'))

    controller.installOnQuit()
    let prevented = false
    controller.handleBeforeQuit({
      preventDefault: () => {
        prevented = true
      }
    })
    await vi.waitFor(() => expect(fake.calls.quitAndInstall).toBe(1))
    expect(prevented).toBe(true)
    expect(log).toEqual(['confirmClose', 'stopRag', 'quitAndInstall'])
    expect(events).toContainEqual(expect.objectContaining({ type: 'installing' }))
    expect(controller.getSnapshot().status).toBe('installing')
  })

  it('退出时安装失败会回滚到已下载并发出 install-failed,之后仍可重新安装', async () => {
    const { controller, fake, events } = setup()
    await controller.check({ manual: false })
    controller.choose('once')
    await vi.waitFor(() => expect(controller.getSnapshot().status).toBe('downloaded'))

    controller.installOnQuit()
    fake.setInstallError(new Error('installer exited'))
    controller.handleBeforeQuit({ preventDefault: () => {} })
    await vi.waitFor(() =>
      expect(events).toContainEqual(expect.objectContaining({
        type: 'install-failed',
        error: '安装更新失败,请稍后重试'
      }))
    )
    expect(controller.getSnapshot()).toMatchObject({
      status: 'downloaded',
      availableVersion: '0.4.0',
      preferences: expect.objectContaining({ installOnQuit: false })
    })

    expect(await controller.installNow()).toBe('installing')
    expect(fake.calls.quitAndInstall).toBe(2)
  })
})
