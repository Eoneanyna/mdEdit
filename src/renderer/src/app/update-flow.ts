import type {
  AutoUpdateSnapshot,
  Result,
  UpdateCheckResult,
  UpdaterChoice,
  UpdaterEvent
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

export function createUpdateFlow(options: UpdateFlowOptions): UpdateFlow {
  let legacyClose: (() => void) | null = null
  let autoShell: PromptDialogShell | null = null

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

  function showMessage(titleText: string, message: string): void {
    const shell = openShell({ title: titleText, note: UPDATE_NOTE })
    shell.body.textContent = message
    setDialogButtons(shell.actions, [
      { label: '确定', primary: true, onClick: () => clearShell(shell) }
    ])
  }

  function setNoticeBody(shell: PromptDialogShell, lineText: string, hintText: string): void {
    shell.body.replaceChildren()
    const line = document.createElement('div')
    line.textContent = lineText
    const hint = document.createElement('div')
    hint.className = 'update-dialog__hint'
    hint.textContent = hintText
    shell.body.append(line, hint)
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
      '自动更新当前关闭。开启后,后续新版本会在后台下载。'
    )

    const pick = (choice: UpdaterChoice, message?: string): void => {
      clearShell(shell)
      void choose(choice, message)
    }
    setDialogButtons(shell.actions, [
      { label: '暂不更新', onClick: () => pick('later') },
      { label: '仅本次下载', onClick: () => pick('once', '正在下载更新…') },
      {
        label: '开启自动更新并下载',
        primary: true,
        onClick: () => pick('enable', '已开启自动更新,正在下载…')
      }
    ])
  }

  function showDownloaded(version: string): void {
    const shell = openShell({ title: '更新已下载', note: UPDATE_NOTE })
    setNoticeBody(
      shell,
      `新版本 ${version} 已下载并通过校验。`,
      '立即重启安装会先处理未保存文档;也可以选择退出时安装。'
    )
    setDialogButtons(shell.actions, [
      { label: '退出时安装', onClick: () => void installOnQuit(shell) },
      { label: '立即重启安装', primary: true, onClick: () => void installNow(shell) }
    ])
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
        if (!event.manual) return
        closeAuto()
        openShell({ title: '检查更新', note: UPDATE_NOTE }).body.textContent = '正在检查更新…'
        return
      case 'up-to-date':
        if (!event.manual) return
        showMessage(
          '已是最新版本',
          `当前版本 ${event.currentVersion},没有可用的更新。`
        )
        return
      case 'check-failed':
        if (!event.manual) return
        showErrorWithRetry('检查更新失败', event.error, (shell) => {
          clearShell(shell)
          void runManualCheck()
        })
        return
      case 'available':
        if (event.autoUpdate) {
          if (!event.manual) return
          const shell = openShell({ title: '发现新版本', note: UPDATE_NOTE })
          setNoticeBody(
            shell,
            `最新版本 ${event.latestVersion}(当前 ${event.currentVersion})`,
            '已开启自动更新,正在后台下载,完成后会提示安装。'
          )
          setDialogButtons(shell.actions, [
            { label: '关闭', primary: true, onClick: () => clearShell(shell) }
          ])
          return
        }
        showFirstAvailable(event)
        return
      case 'downloaded':
        showDownloaded(event.version)
        return
      case 'download-failed':
        showErrorWithRetry('下载更新失败', event.error, (shell) => void retryDownload(shell))
        return
      case 'install-failed':
        showErrorWithRetry('安装更新失败', event.error, (shell) => void installNow(shell))
        return
      case 'install-canceled':
        options.notify('已取消安装更新')
        return
      case 'installing':
        closeAuto()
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

  if (options.autoUpdateSupported) {
    void window.api
      .getAutoUpdateState()
      .then((snapshot: AutoUpdateSnapshot) => {
        if (snapshot.status === 'downloaded' && snapshot.availableVersion) {
          handleEvent({ type: 'downloaded', version: snapshot.availableVersion })
        } else if (
          snapshot.status === 'available' &&
          !snapshot.autoUpdate &&
          snapshot.availableVersion
        ) {
          handleEvent({
            type: 'available',
            manual: false,
            currentVersion: snapshot.currentVersion,
            latestVersion: snapshot.availableVersion,
            autoUpdate: false
          })
        }
      })
      .catch(() => undefined)
  }

  function dispose(): void {
    unsubscribe()
    closeLegacy()
    closeAuto()
  }

  return { checkForUpdates, dispose }
}
