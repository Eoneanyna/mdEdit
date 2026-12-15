import { net } from 'electron'
import type { Result } from '@shared/ipc'
import { appVersion } from './app-version'
import {
  evaluateRelease,
  parseReleaseResponse,
  RELEASES_API_URL,
  type ReleaseInfo,
  type UpdateCheckResult
} from '@shared/update'

export interface CheckOptions {
  fetchImpl?: typeof fetch
  url?: string
  currentVersion?: string
  timeoutMs?: number
}

/** 只读公开 Releases 接口,不带任何本机数据;失败统一收敛为可展示的一句话 */
export async function checkForUpdates(options: CheckOptions = {}): Promise<Result<UpdateCheckResult>> {
  const fetchImpl: typeof fetch =
    options.fetchImpl ?? ((input, init) => net.fetch(input instanceof URL ? input.href : input, init))
  const url = options.url ?? RELEASES_API_URL
  // 版本号由主进程统一解析;测试可显式注入。
  const currentVersion = options.currentVersion ?? appVersion()

  try {
    const response = await fetchImpl(url, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'mdEdit' },
      signal: AbortSignal.timeout(options.timeoutMs ?? 10_000)
    })

    if (response.status === 403 || response.status === 429) {
      return { ok: false, error: 'GitHub 请求过于频繁,请稍后再试' }
    }
    if (!response.ok) {
      return { ok: false, error: `GitHub 返回 ${response.status}` }
    }

    const release: ReleaseInfo | null = parseReleaseResponse(await response.json())
    if (!release) return { ok: false, error: '未找到正式发布的版本' }
    return { ok: true, value: evaluateRelease(currentVersion, release) }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return {
      ok: false,
      error: /abort|timeout|timed out/i.test(reason)
        ? '连接 GitHub 超时,请检查网络后重试'
        : '无法连接 GitHub,请检查网络后重试'
    }
  }
}
