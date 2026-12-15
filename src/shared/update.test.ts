import { describe, expect, it } from 'vitest'
import {
  compareVersions,
  evaluateRelease,
  parseReleaseResponse,
  parseVersion
} from './update'

describe('版本号比较', () => {
  it('按数值比较每一段,而不是字符串字典序', () => {
    expect(compareVersions('0.2.10', '0.2.9')).toBeGreaterThan(0)
    expect(compareVersions('0.10.0', '0.9.99')).toBeGreaterThan(0)
    expect(compareVersions('1.0.0', '0.99.99')).toBeGreaterThan(0)
  })

  it('相等版本返回 0,并接受 v 前缀与构建元数据', () => {
    expect(compareVersions('v0.2.0', '0.2.0')).toBe(0)
    expect(compareVersions('0.2.0+build.7', '0.2.0')).toBe(0)
  })

  it('预发布版本低于同版本正式版', () => {
    expect(compareVersions('0.2.0-beta.2', '0.2.0')).toBeLessThan(0)
    expect(compareVersions('0.2.0-beta.10', '0.2.0-beta.2')).toBeGreaterThan(0)
    expect(compareVersions('0.2.0-alpha', '0.2.0-beta')).toBeLessThan(0)
  })

  it('非法版本号解析返回 null', () => {
    expect(parseVersion('0.2')).toBeNull()
    expect(parseVersion('not-a-version')).toBeNull()
    expect(parseVersion('0.2.0-')).toBeNull()
  })
})

describe('Release 响应解析', () => {
  const valid = {
    tag_name: 'v0.2.1',
    html_url: 'https://github.com/Eoneanyna/mdEdit/releases/tag/v0.2.1',
    published_at: '2026-12-15T00:00:00Z',
    draft: false,
    prerelease: false
  }

  it('解析正式版本', () => {
    expect(parseReleaseResponse(valid)).toEqual({
      version: '0.2.1',
      tagName: 'v0.2.1',
      releaseUrl: valid.html_url,
      publishedAt: valid.published_at
    })
  })

  it('忽略草稿、预发布与非法字段', () => {
    expect(parseReleaseResponse({ ...valid, draft: true })).toBeNull()
    expect(parseReleaseResponse({ ...valid, prerelease: true })).toBeNull()
    expect(parseReleaseResponse({ ...valid, tag_name: 'v0.2' })).toBeNull()
    expect(parseReleaseResponse({ ...valid, html_url: 'https://example.com/x' })).toBeNull()
    expect(parseReleaseResponse(null)).toBeNull()
  })
})

describe('更新判断', () => {
  const release = {
    version: '0.2.10',
    tagName: 'v0.2.10',
    releaseUrl: 'https://github.com/Eoneanyna/mdEdit/releases/tag/v0.2.10'
  }

  it('发现更高语义化版本', () => {
    expect(evaluateRelease('0.2.9', release)).toEqual({
      status: 'available',
      currentVersion: '0.2.9',
      latestVersion: '0.2.10',
      releaseUrl: release.releaseUrl
    })
  })

  it('当前已是最新或更新版本时不提示更新', () => {
    expect(evaluateRelease('0.2.10', release)).toEqual({
      status: 'up-to-date',
      currentVersion: '0.2.10',
      latestVersion: '0.2.10'
    })
    expect(evaluateRelease('0.3.0', release).status).toBe('up-to-date')
  })
})
