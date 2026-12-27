// @vitest-environment node
import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { readDocumentPreview } from './document-preview'
import { splitRelativeLink } from '@shared/links'

let dir: string, workspace: string, source: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mdedit-link-'))
  workspace = join(dir, '文档')
  source = join(workspace, '甲', '索引.md')
  for (const folder of ['甲', '乙']) await mkdir(join(workspace, folder), { recursive: true })
  await writeFile(source, '# 索引')
  await writeFile(join(workspace, '甲', '资料 #1.md'), '甲')
  await writeFile(join(workspace, '乙', '资料 #1.md'), '乙')
})
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

it('优先按来源目录解析同名文件，保留编码的 # 与空格，单独解码标题', async () => {
  const href = encodeURIComponent('资料 #1.md') + '?mode=local#' + encodeURIComponent('第一 节')
  const a = await readDocumentPreview(workspace, source, href)
  expect(a).toMatchObject({ relativePath: '甲/资料 #1.md', content: '甲', anchor: '第一 节' })
  const b = await readDocumentPreview(workspace, source, '../乙/' + href)
  expect(b).toMatchObject({ relativePath: '乙/资料 #1.md', content: '乙', anchor: '第一 节' })
  expect((await readDocumentPreview(workspace, source, '#索引')).path).toBe(source)
})

it('限制工作区边界与文件类型，不跟随指向外部的目录链接', async () => {
  const outside = join(dir, '文档备份')
  await mkdir(outside)
  await writeFile(join(outside, '笔记.md'), 'outside')
  await symlink(outside, join(workspace, '甲', '跳转'), process.platform === 'win32' ? 'junction' : 'dir')
  for (const href of ['跳转/笔记.md', '../../文档备份/笔记.md', '%2e%2e%2f%2e%2e/文档备份/笔记.md']) {
    await expect(readDocumentPreview(workspace, source, href)).rejects.toThrow(/工作区之外/)
  }
  await expect(readDocumentPreview(workspace, join(outside, '笔记.md'), '#标题')).rejects.toThrow(/工作区之外/)
  await expect(readDocumentPreview(workspace, source, '附件.docx')).rejects.toThrow(/仅支持/)
  await expect(readDocumentPreview(workspace, source, '失效.md')).rejects.toThrow(/找不到/)
  await expect(readDocumentPreview(null, source, '笔记.md')).rejects.toThrow(/先打开/)
})

it('拒绝协议、绝对地址、无效转义和控制字符', () => {
  for (const link of ['file:///tmp/a.md', 'C:\\foo.md', '//host/a.md', '/foo.md', '%2Ffoo.md',
    '%5C%5Cserver%5Cx.md', 'https://example.com/a', 'bad%XX.md', 'nul%00.md', 'x%3Ay.md']) {
    expect(() => splitRelativeLink(link)).toThrow()
  }
})

it('只按文本读取允许大小的 txt，超限时不加载', async () => {
  const file = join(workspace, '甲', '记录.txt')
  await writeFile(file, '# 原文')
  expect(await readDocumentPreview(workspace, source, './记录.txt')).toMatchObject({ content: '# 原文', kind: 'text' })
  await writeFile(file, '0'.repeat(2_000_001))
  await expect(readDocumentPreview(workspace, source, './记录.txt')).rejects.toThrow(/2 MB/)
})
