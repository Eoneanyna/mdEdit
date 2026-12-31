import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { rename, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { writeDocumentCopy } from './document-copy'
import { withDocumentImages } from './document-images'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

it('冲突草稿只落新文件，不替换已有内容或留下临时文件', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mdedit-draft-'))
  roots.push(root)
  const target = join(root, '草稿.md')
  await writeDocumentCopy(target, '第一版', true)
  await expect(writeDocumentCopy(target, '第二版', true)).rejects.toMatchObject({ code: 'EEXIST' })
  expect(readFileSync(target, 'utf8')).toBe('第一版')
  expect(readdirSync(root)).toEqual(['草稿.md'])
})

it.each(['新文件', '覆盖副本', '提交失败', '冲突草稿'])('跨目录另存失败不留下半份正文、临时文件或新图片：%s', async scenario => {
  const root = mkdtempSync(join(tmpdir(), 'mdedit-save-'))
  roots.push(root)
  const folder = join(root, 'copy')
  const target = join(folder, '副本.md')
  mkdirSync(folder)
  writeFileSync(join(root, '图.png'), '图片')
  const existing = scenario === '覆盖副本' || scenario === '提交失败'
  if (existing) writeFileSync(target, '原有副本')
  const content = '![图片](图.png)'
  const failure = new Error(scenario === '提交失败' ? 'EPERM' : 'ENOSPC')
  const operations = {
    writeFile: async (file: Parameters<typeof writeFile>[0]) => {
      expect(readFileSync(join(folder, '图.png'), 'utf8')).toBe('图片')
      await writeFile(file, scenario === '提交失败' ? content : '半份')
      if (scenario !== '提交失败') throw failure
    },
    rename: scenario === '提交失败' ? async () => { throw failure } : rename
  }
  await expect(withDocumentImages(join(root, '原稿.md'), target, content, () =>
    writeDocumentCopy(target, content, scenario === '冲突草稿', operations))).rejects.toBe(failure)
  expect(readdirSync(folder)).toEqual(existing ? ['副本.md'] : [])
  if (existing) expect(readFileSync(target, 'utf8')).toBe('原有副本')
  expect(readFileSync(join(root, '图.png'), 'utf8')).toBe('图片')
})
