import { describe, expect, it } from 'vitest'
import {
  compareVersions,
  evaluateRelease,
  isReleaseTagNewerThanVersion,
  parseReleaseResponse,
  parseVersion,
  validateUpdateMetadata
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

describe('更新元数据校验与回退', () => {
  const validFile = { url: 'mdEdit-0.4.0-win-x64.exe', sha512: 'dGVzdA==' }
  const valid = { version: '0.4.0', files: [validFile] }

  it('完整且版本递增的元数据通过校验', () => {
    expect(validateUpdateMetadata(valid, '0.3.1', 'win32')).toEqual({
      valid: true,
      reason: null
    })
    expect(
      validateUpdateMetadata(
        { version: '0.4.0', files: [{ url: 'mdEdit-0.4.0-linux-x64.AppImage', sha512: 'x' }] },
        '0.3.1',
        'linux'
      ).valid
    ).toBe(true)
  })

  it('缺字段与格式异常时返回可读原因', () => {
    expect(validateUpdateMetadata(null, '0.3.1', 'win32')).toMatchObject({ valid: false })
    expect(validateUpdateMetadata({ files: [validFile] }, '0.3.1', 'win32')).toMatchObject({
      valid: false,
      code: 'missing-field'
    })
    expect(validateUpdateMetadata({ version: '0.4.0' }, '0.3.1', 'win32')).toMatchObject({
      valid: false,
      code: 'missing-field'
    })
    expect(
      validateUpdateMetadata({ version: '0.4.0', files: [{ url: validFile.url }] }, '0.3.1')
    ).toMatchObject({ valid: false, code: 'missing-field' })
    expect(
      validateUpdateMetadata({ version: 'not-a-version', files: [validFile] }, '0.3.1')
    ).toMatchObject({ valid: false, code: 'malformed' })
    expect(
      validateUpdateMetadata(
        { version: '0.4.0', files: [{ url: 'ftp://example.com/a.exe', sha512: 'x' }] },
        '0.3.1',
        'win32'
      )
    ).toMatchObject({ valid: false, code: 'malformed' })
  })

  it('版本未递增时拒绝更新', () => {
    expect(
      validateUpdateMetadata({ version: '0.3.1', files: [validFile] }, '0.3.1', 'win32')
    ).toMatchObject({ valid: false, code: 'version-not-increased' })
    expect(
      validateUpdateMetadata({ version: '0.3.0', files: [validFile] }, '0.3.1', 'win32')
    ).toMatchObject({ valid: false, code: 'version-not-increased' })
  })

  it('当前平台没有可用安装包时拒绝并提示回退下载页', () => {
    const linuxOnly = {
      version: '0.4.0',
      files: [{ url: 'mdEdit-0.4.0-linux-x64.AppImage', sha512: 'x' }]
    }
    const result = validateUpdateMetadata(linuxOnly, '0.3.1', 'win32')
    expect(result).toMatchObject({ valid: false, code: 'no-platform-package' })
    expect(result.reason).toContain('手动下载')
    expect(
      validateUpdateMetadata({ version: '0.4.0', files: [] }, '0.3.1', 'win32')
    ).toMatchObject({ valid: false, code: 'no-platform-package' })
  })
})

describe('Release 标签与元数据版本一致性', () => {
  it('仅当标签版本高于当前版本时视为需要回退的版本未递增', () => {
    expect(isReleaseTagNewerThanVersion('v0.4.0', '0.3.1')).toBe(true)
    expect(isReleaseTagNewerThanVersion('0.4.0', '0.3.1')).toBe(true)
    expect(isReleaseTagNewerThanVersion('v0.3.1', '0.3.1')).toBe(false)
    expect(isReleaseTagNewerThanVersion('v0.3.0', '0.3.1')).toBe(false)
    expect(isReleaseTagNewerThanVersion(undefined, '0.3.1')).toBe(false)
    expect(isReleaseTagNewerThanVersion('not-a-version', '0.3.1')).toBe(false)
  })
})
