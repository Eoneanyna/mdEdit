import { describe, expect, it } from 'vitest'
import { isPathInside, samePath } from './path'

describe('文件路径归属判断', () => {
  it('Windows 正斜杠路径仍按大小写不敏感匹配', () => {
    expect(samePath('C:/Temp/File.md', 'c:/temp/file.md')).toBe(true)
    expect(samePath('C:\\Temp\\File.md', 'c:/TEMP/file.md')).toBe(true)
  })

  it('POSIX 文件名中的反斜杠不是目录分隔符', () => {
    expect(samePath('/src/a\\b', '/src/a/b')).toBe(false)
  })

  it('Windows 与 POSIX 分隔符都能识别', () => {
    expect(isPathInside('D:\\docs\\project', 'D:\\docs\\project\\a.md')).toBe(true)
    expect(isPathInside('D:/docs/project', 'D:/docs/project/a.md')).toBe(true)
    expect(isPathInside('D:\\docs\\project', 'D:/docs/project/a.md')).toBe(true)
  })

  it('Windows 下盘符与目录名大小写不敏感', () => {
    expect(isPathInside('D:/Docs/Project', 'd:\\docs\\project\\A.MD')).toBe(true)
  })

  it('只比较目录层级,不会被同名前缀骗过', () => {
    expect(isPathInside('D:/docs/project', 'D:/docs/project-other/a.md')).toBe(false)
  })

  it('文件在其他目录或尚无工作区时返回 false', () => {
    expect(isPathInside('D:/docs/project', 'E:/other/a.md')).toBe(false)
    expect(isPathInside(null, 'D:/docs/project/a.md')).toBe(false)
  })
})
