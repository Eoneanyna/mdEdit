import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import * as imageWrites from './images'
import { MAX_IMAGE_BYTES, extensionOf, imageFilePath, saveImageFile, stampOf, stemOf } from './images'
import { withDocumentImages } from './document-images'

const roots: string[] = []

function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), 'mdedit-image-'))
  roots.push(root)
  return root
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

it('同目录两份副本使用同一资源，第一份写入失败不能删掉第二份已复用的图片', async () => {
  const queued = vi.spyOn(imageWrites, 'serializeImageWrite')
  const root = workspace()
  const source = join(root, '原稿.md')
  const target = join(root, 'copies')
  mkdirSync(target)
  writeFileSync(join(root, '共享.png'), '图片')
  const content = '![图](共享.png)'
  let started!: () => void
  const writing = new Promise<void>(resolve => { started = resolve })
  let finish!: () => void
  const hold = new Promise<void>(resolve => { finish = resolve })
  const failure = new Error('注入写盘失败')
  const first = withDocumentImages(source, join(target, '甲.md'), content, async () => {
    started()
    await hold
    throw failure
  })
  await writing
  const second = withDocumentImages(source, join(target, '乙.md'), content, async () => {
    writeFileSync(join(target, '乙.md'), content)
  })
  expect.soft(queued).toHaveBeenCalledTimes(2)
  expect.soft(existsSync(join(target, '乙.md'))).toBe(false)
  finish()
  await expect(first).rejects.toBe(failure)
  await second
  expect(readFileSync(join(target, '共享.png'), 'utf8')).toBe('图片')
})

it('复制中途缺图时回滚本次新资源和空目录，不碰现有资源和正文', async () => {
  const root = workspace()
  const source = join(root, '原稿.md')
  const target = join(root, 'copies')
  mkdirSync(target)
  mkdirSync(join(root, 'assets'))
  writeFileSync(join(root, 'assets', '图.png'), '图片')
  writeFileSync(join(target, '旧.png'), '旧图')
  const file = join(target, '副本.md')
  const content = '![图](assets/图.png)\n\n![缺失](missing.png)'
  await expect(withDocumentImages(source, file, content, async () => writeFileSync(file, content))).rejects.toThrow('不存在')
  expect(existsSync(file)).toBe(false)
  expect(existsSync(join(target, 'assets'))).toBe(false)
  expect(readFileSync(join(target, '旧.png'), 'utf8')).toBe('旧图')
})

it('maps MIME types to extensions and falls back to png', () => {
  expect(extensionOf('image/png')).toBe('png')
  expect(extensionOf('image/jpeg')).toBe('jpg')
  expect(extensionOf('image/svg+xml')).toBe('svg')
  expect(extensionOf('image/x-unknown')).toBe('png')
})

it('builds a timestamp and strips the document extension for the asset name', () => {
  expect(stampOf(new Date(2026, 11, 15, 9, 5, 7))).toBe('20261215-090507')
  expect(stemOf('D:/notes/周报 2026.md')).toBe('周报 2026')
  expect(stemOf('/tmp/a:b.md')).toBe('a_b')
})

it('writes into assets/ and returns a URL-encoded relative path', async () => {
  const root = workspace()
  const document = join(root, '中文 文档.md')
  writeFileSync(document, '# 标题\n', 'utf-8')
  const data = new Uint8Array([1, 2, 3, 4])

  const saved = await saveImageFile({
    documentPath: document,
    data,
    mime: 'image/png',
    now: new Date(2026, 11, 15, 9, 5, 7)
  })

  expect(saved.relativePath).toBe('assets/%E4%B8%AD%E6%96%87%20%E6%96%87%E6%A1%A3-20261215-090507-1.png')
  expect(saved.absolutePath).toBe(join(root, 'assets', '中文 文档-20261215-090507-1.png'))
  expect(saved.size).toBe(4)
  expect(Array.from(readFileSync(saved.absolutePath))).toEqual([1, 2, 3, 4])
})

it('avoids overwriting an existing asset by appending a sequence', async () => {
  const root = workspace()
  const document = join(root, '笔记.md')
  writeFileSync(document, '', 'utf-8')
  const now = new Date(2026, 11, 15, 9, 5, 7)

  const first = await saveImageFile({ documentPath: document, data: new Uint8Array([1]), mime: 'image/png', now })
  const second = await saveImageFile({ documentPath: document, data: new Uint8Array([2]), mime: 'image/png', now })

  expect(first.relativePath).toContain('-1.png')
  expect(second.relativePath).toContain('-2.png')
  expect(Array.from(readFileSync(second.absolutePath))).toEqual([2])
})

it('rejects non-image MIME, empty payloads and files over 20 MB', async () => {
  const root = workspace()
  const document = join(root, 'a.md')
  writeFileSync(document, '', 'utf-8')

  await expect(saveImageFile({ documentPath: document, data: new Uint8Array([1]), mime: 'text/plain' }))
    .rejects.toThrow('只能插入图片文件')
  await expect(saveImageFile({ documentPath: document, data: new Uint8Array(), mime: 'image/png' }))
    .rejects.toThrow('图片内容为空')
  await expect(saveImageFile({ documentPath: document, data: new Uint8Array(MAX_IMAGE_BYTES + 1), mime: 'image/png' }))
    .rejects.toThrow('20 MB')
})

it('resolves an asset relative to the document and blocks escapes', async () => {
  const root = workspace()
  const document = join(root, '笔记.md')
  writeFileSync(document, '', 'utf-8')
  mkdirSync(join(root, 'assets'), { recursive: true })
  const target = join(root, 'assets', '图 片.png')
  writeFileSync(target, '', 'utf-8')

  expect(await imageFilePath(document, 'assets/%E5%9B%BE%20%E7%89%87.png')).toBe(target)
  expect(await imageFilePath(document, 'assets/%E5%9B%BE%20%E7%89%87.png?v=1#image')).toBe(target)
  await expect(imageFilePath(document, '../secret.png')).rejects.toThrow('文档所在目录内')
  await expect(imageFilePath(document, 'file:///etc/passwd')).rejects.toThrow('相对路径')
  await expect(imageFilePath(document, 'assets/missing.png')).rejects.toThrow('图片文件不存在')
})
