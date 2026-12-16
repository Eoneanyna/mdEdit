import { describe, expect, it } from 'vitest'
import { extractReleaseNotes } from './update'

describe('extractReleaseNotes', () => {
  it('只保留纯文本,不解析 HTML 结构', () => {
    expect(extractReleaseNotes('  <img src=x onerror=alert(1)> 新功能  ')).toBe(
      '<img src=x onerror=alert(1)> 新功能'
    )
    expect(extractReleaseNotes({ markdown: '### 修复\n<script>alert(1)</script>' })).toBe(
      '### 修复\n<script>alert(1)</script>'
    )
    expect(extractReleaseNotes({ notes: 'plain' })).toBeNull()
    expect(extractReleaseNotes([{ body: '<script>' }])).toBe('<script>')
  })

  it('兼容 legacy release body 字段', () => {
    expect(extractReleaseNotes({ body: '  修复记录  ' })).toBe('修复记录')
    expect(extractReleaseNotes([{ body: '第一段' }, { note: '第二段' }])).toBe(
      '第一段\n\n第二段'
    )
  })

  it('数组合并字符串,空内容返回 null', () => {
    expect(extractReleaseNotes(['修复', '', '新增'])).toBe('修复\n\n新增')
    expect(extractReleaseNotes(['  '])).toBeNull()
    expect(extractReleaseNotes(null)).toBeNull()
  })

  it('兼容 electron-updater 的 ReleaseNoteInfo 数组', () => {
    expect(
      extractReleaseNotes([
        { version: '0.4.0', note: '<script>alert(1)</script> 修复' },
        { version: '0.3.2', note: '稳定性更新' }
      ])
    ).toBe('<script>alert(1)</script> 修复\n\n稳定性更新')
    expect(extractReleaseNotes([{ version: '0.4.0', note: '  ' }])).toBeNull()
  })
})
