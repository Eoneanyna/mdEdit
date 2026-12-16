import type {
  AutoUpdateSnapshot,
  Result,
  UpdateCheckResult,
  UpdaterChoice,
  UpdaterEvent,
  UpdaterPreferencesSnapshot
} from '@shared/ipc'
import { createPromptDialogShell, setDialogButtons, type PromptDialogShell } from '../ui/dialog-shell'
import { showUpdateDialog } from '../ui/update-dialog'

const UPDATE_NOTE = '更新仅从 GitHub Releases 获取,不会上传任何数据。'

export interface UpdateFlowOptions {
  autoUpdateSupported: boolean
  notify: (message: string) => void
  checkLegacy: () => Promise<Result<UpdateCheckResult>>
  openRelease: (url: string) => Promise<Result<null>>
}

export interface UpdateFlow {
  checkForUpdates: () => void
  dispose: () => void
}

function preferencesText(preferences: UpdaterPreferencesSnapshot): string {
  if (preferences.autoDownload) return `正在下载更新…`
  if (preferences.installOnQuit) return `更新已下载,将在退出时安装`
  if (preferences.skippedVersion) return `已跳过版本 ${preferences.skippedVersion}`
  return `发现可用更新`
}

export function createUpdateFlow(options: UpdateFlowOptions): UpdateFlow {
  let legacyClose: (() => void) | null = null
  let autoShell: PromptDialogShell | null = null
  let progressShell: PromptDialogShell | null = null

  function closeLegacy(): void {
    legacyClose?.()
    legacyClose = null
  }

  function clearShell(shell: PromptDialogShell): void {
    shell.close()
    if (autoShell === shell) autoShell = null
  }

  function closeAuto(): void {
    const current = autoShell
    autoShell = null
    progressShell = null
    current?.close()
  }

  function openShell(
    config: Parameters<typeof createPromptDialogShell>[0]
  ): PromptDialogShell {
    const previous = autoShell
    autoShell = null
    previous?.close()

    const holder: { shell: PromptDialogShell | null } = { shell: null }
    const shell = createPromptDialogShell({
      ...config,
      onDismiss: () => {
        if (autoShell === holder.shell) autoShell = null
        config.onDismiss?.()
      }
    })
    holder.shell = shell
    autoShell = shell
    return shell
  }

  function fallbackToManual(reason: string): void {
    closeAuto()
    legacyClose?.()
    legacyClose = showUpdateDialog({
      run: options.checkLegacy,
      openRelease: options.openRelease,
      notice: reason
    })
  }

  function showMessage(titleText: string, message: string): void {
    const shell = openShell({ title: titleText, note: UPDATE_NOTE })
    shell.body.textContent = message
    setDialogButtons(shell.actions, [
      { label: '确定', primary: true, onClick: () => clearShell(shell) }
    ])
  }

  function setNoticeBody(
    shell: PromptDialogShell,
    lineText: string,
    hintText: string,
    notes: string | null = null
  ): void {
    shell.body.replaceChildren()
    const line = document.createElement('div')
    line.textContent = lineText
    shell.body.appendChild(line)
    if (notes) {
      const notesElement = document.createElement('div')
      notesElement.className = 'update-dialog__notes'
      notesElement.textContent = notes
      notesElement.setAttribute('tabindex', '0')
      shell.body.appendChild(notesElement)
    }
    if (hintText) {
      const hint = document.createElement('div')
      hint.className = 'update-dialog__hint'
      hint.textContent = hintText
      shell.body.appendChild(hint)
    }
  }

  async function choose(choice: UpdaterChoice, message?: string): Promise<void> {
    const result = await window.api.chooseAutoUpdate(choice)
    if (!result.ok) {
      options.notify(`更新操作失败:${result.error}`)
      return
    }
    if (message) options.notify(message)
  }

  async function runManualCheck(): Promise<void> {
    const result = await window.api.checkAutoUpdate(true)
    if (!result.ok) options.notify(`检查更新失败:${result.error}`)
  }

  async function retryDownload(shell: PromptDialogShell): Promise<void> {
    clearShell(shell)
    const result = await window.api.retryUpdateDownload()
    if (!result.ok) options.notify(`重试下载失败:${result.error}`)
  }

  async function installNow(shell: PromptDialogShell): Promise<void> {
    const result = await window.api.installUpdateNow()
    if (!result.ok) {
      options.notify(`安装更新失败:${result.error}`)
      return
    }
    clearShell(shell)
  }

  async function installOnQuit(shell: PromptDialogShell): Promise<void> {
    const result = await window.api.installUpdateOnQuit()
    if (!result.ok) {
      options.notify(`无法安排退出安装:${result.error}`)
      return
    }
    clearShell(shell)
    options.notify('将在退出应用时安装更新')
  }

  function showFirstAvailable(event: Extract<UpdaterEvent, { type: 'available' }>): void {
    const shell = openShell({
      title: '发现新版本',
      note: UPDATE_NOTE,
      onDismiss: () => void choose('later')
    })
    setNoticeBody(
      shell,
      `最新版本 ${event.latestVersion}(当前 ${event.currentVersion})`,
      '自动更新当前关闭。开启后,后续新版本会在后台下载。',
      event.releaseNotes
    )

    const pick = (choice: UpdaterChoice, message?: string): void => {
      clearShell(shell)
      void choose(choice, message)
    }
    setDialogButtons(shell.actions, [
      {
        label: '跳过此版本',
        onClick: () => {
          clearShell(shell)
          syncStatus(`已跳过版本 ${event.latestVersion}`)
            window.api.skipUpdateVersion()
        }
      },
      { label: '暂不更新', onClick: () => pick('later') },
      { label: '仅本次下载', onClick: () => pick('once', '正在下载更新…') },
      {
        label: '开启自动更新并下载',
        primary: true,
        onClick: () => pick('enable', '已开启自动更新,正在下载…')
      }
    ])
  }

  function showDownloaded(
    version: string,
    preferences: UpdaterPreferencesSnapshot
  ): void {
    void preferences
    const shell = openShell({ title: '更新已下载', note: UPDATE_NOTE, modal: false })
    setNoticeBody(
      shell,
      `新版本 ${version} 已下载并通过校验。`,
      '立即重启安装会先处理未保存文档;也可以退出时安装或稍后处理。'
    )
    setDialogButtons(shell.actions, [
      { label: '退出时安装', onClick: () => void installOnQuit(shell) },
      { label: '立即重启安装', primary: true, onClick: () => void installNow(shell) }
    ])
    const later = document.createElement('button')
    later.type = 'button'
    later.className = 'update-dialog__later'
    later.textContent = '稍后'
    later.addEventListener('click', () => {
      clearShell(shell)
      syncStatus(`更新 ${version} 已下载，可稍后通过“帮助 → 检查更新…”继续安装`)
    })
    shell.actions.prepend(later)
  }

  function showDownloadProgress(percent: number): void {
    if (progressShell && !progressShell.isClosed()) {
      const line = progressShell.body.firstElementChild
      if (line) line.textContent = `下载进度 ${Math.round(percent)}%`
      return
    }
    const shell = openShell({ title: '正在下载更新', note: UPDATE_NOTE, modal: false })
    progressShell = shell
    setNoticeBody(shell, `下载进度 ${Math.round(percent)}%`, '可以取消下载,取消后不会安装。')
    setDialogButtons(shell.actions, [
      { label: '取消下载', onClick: () => void window.api.cancelUpdateDownload() }
    ])
  }

  function syncStatus(message: string): void {
    options.notify(message)
  }

  function showErrorWithRetry(
    titleText: string,
    message: string,
    retry: (shell: PromptDialogShell) => void
  ): void {
    const shell = openShell({ title: titleText, note: UPDATE_NOTE })
    shell.body.textContent = message
    setDialogButtons(shell.actions, [
      { label: '重试', onClick: () => retry(shell) },
      { label: '关闭', primary: true, onClick: () => clearShell(shell) }
    ])
  }

  function handleEvent(event: UpdaterEvent): void {
    switch (event.type) {
      case 'checking':
        syncStatus(event.manual ? '正在检查更新…' : '自动检查更新中…')
        if (!event.manual) return
        closeAuto()
        openShell({ title: '检查更新', note: UPDATE_NOTE }).body.textContent = '正在检查更新…'
        return
      case 'up-to-date':
        syncStatus('当前已是最新版本')
        if (!event.manual) return
        showMessage(
          '已是最新版本',
          `当前版本 ${event.currentVersion},没有可用的更新。`
        )
        return
      case 'check-failed':
        syncStatus(`检查更新失败:${event.error}`)
        if (!event.manual) return
        showErrorWithRetry('检查更新失败', event.error, (shell) => {
          clearShell(shell)
          void runManualCheck()
        })
        return
      case 'available':
        if (event.preferences.autoDownload) {
          if (!event.manual) return
          const shell = openShell({ title: '发现新版本', note: UPDATE_NOTE })
          setNoticeBody(
            shell,
              `最新版本 ${event.latestVersion}(当前 ${event.currentVersion})`,
              '已开启自动更新,正在后台下载,完成后会提示安装。',
              event.releaseNotes
          )
          setDialogButtons(shell.actions, [
            { label: '关闭', primary: true, onClick: () => clearShell(shell) }
          ])
          return
        }
        showFirstAvailable(event)
        return
      case 'metadata-fallback':
        syncStatus(`更新信息异常，已回退到手动下载:${event.reason}`)
        if (!event.manual) return
        fallbackToManual(event.reason)
        return
      case 'offline':
        syncStatus('当前离线，无法检查更新')
        if (!event.manual) return
        closeAuto()
        showMessage(
          '当前离线',
          '当前没有网络连接。联网后若已开启自动检查更新会自动重试，也可以随时手动检查。'
        )
        return
      case 'network-restored':
        syncStatus(event.preferences.autoCheck ? '网络已恢复，正在检查更新…' : '网络已恢复')
        return
      case 'download-progress':
        syncStatus(`正在下载更新 ${Math.round(event.percent)}%`)
        showDownloadProgress(event.percent)
        return
      case 'downloaded':
        syncStatus('更新已下载')
        showDownloaded(event.version, event.preferences)
        return
      case 'download-canceled':
        syncStatus('已取消更新下载')
        closeAuto()
        return
      case 'download-failed':
        syncStatus(`下载更新失败:${event.error}`)
        if (event.manual === false) return
        showErrorWithRetry('下载更新失败', event.error, (shell) => void retryDownload(shell))
        return
      case 'install-failed':
        showErrorWithRetry('安装更新失败', event.error, (shell) => void installNow(shell))
        return
      case 'install-canceled':
        syncStatus('已取消安装更新')
        return
      case 'installing':
        closeAuto()
        syncStatus('正在安装更新…')
        return
      case 'preferences-changed':
        syncStatus(preferencesText(event.preferences))
        return
    }
  }

  function checkForUpdates(): void {
    closeLegacy()
    if (options.autoUpdateSupported) {
      closeAuto()
      void runManualCheck()
      return
    }
    closeAuto()
    legacyClose = showUpdateDialog({
      run: options.checkLegacy,
      openRelease: options.openRelease
    })
  }

  const unsubscribe = window.api.onAutoUpdateEvent(handleEvent)

  const publishNetwork = (): void => {
    try {
      const result = window.api.setUpdateNetworkOnline?.(navigator.onLine)
      if (result) void Promise.resolve(result).catch(() => undefined)
    } catch {
      // 测试环境可能未提供该接口
    }
  }
  window.addEventListener('online', publishNetwork)
  window.addEventListener('offline', publishNetwork)

  if (options.autoUpdateSupported) {
    void window.api
      .getAutoUpdateState()
      .then((snapshot: AutoUpdateSnapshot) => {
        if (snapshot.status === 'downloaded' && snapshot.availableVersion) {
          handleEvent({
            type: 'downloaded',
            version: snapshot.availableVersion,
            preferences: snapshot.preferences
          })
        } else if (
          snapshot.status === 'available' &&
          !snapshot.preferences.autoDownload &&
          snapshot.availableVersion
        ) {
          handleEvent({
            type: 'available',
            manual: false,
            currentVersion: snapshot.currentVersion,
            latestVersion: snapshot.availableVersion,
            releaseNotes: snapshot.releaseNotes,
            preferences: snapshot.preferences
          })
        }
      })
      .catch(() => undefined)
  }

  function dispose(): void {
    unsubscribe()
    window.removeEventListener('online', publishNetwork)
    window.removeEventListener('offline', publishNetwork)
    closeLegacy()
    closeAuto()
  }

  return { checkForUpdates, dispose }
}
