// @vitest-environment node
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { searchWorkspace } from './workspace-search'

let fixture: string
let root: string
beforeEach(async () => {
  fixture = await mkdtemp(join(tmpdir(), 'mdedit-workspace-'))
  root = join(fixture, 'notes')
  await mkdir(root)
})
afterEach(async () => {
  await rm(fixture, { recursive: true, force: true })
})

it('按字面搜索已保存的内容，兼容混合换行、大小写、长行，并按文件和行聚合', async () => {
  const path = join(root, '文档.MD')
  await writeFile(path, '首页\r\n重.[x] 另.[X]\r\r\n' + 'a'.repeat(300) + '.[X]末尾\n')
  const request = { mode: 'content' as const, query: '.[X]' }
  const result = await searchWorkspace(root, request)
  expect(result.notices).toEqual([])
  expect(result.files).toEqual([{
    path, relativePath: '文档.MD',
    hits: [
      { line: 2, offset: 1, snippet: '重.[x] 另.[X]' },
      { line: 4, offset: 24, snippet: 'a'.repeat(24) + '.[X]末尾' }
    ]
  }])
  await writeFile(path, '内容已修改')
  expect((await searchWorkspace(root, request)).files).toEqual([])
})

it('略过隐藏项、构建目录和非文本', async () => {
  await writeFile(join(root, 'visible.txt'), 'ok')
  await writeFile(join(root, 'word.docx'), 'ok')
  await writeFile(join(root, '.hidden.md'), 'ok')
  for (const name of ['.private', 'dist', 'node_modules', 'build']) {
    await mkdir(join(root, name))
    await writeFile(join(root, name, 'hidden.md'), 'ok')
  }
  for (const mode of ['content', 'files'] as const) {
    const result = await searchWorkspace(root, { mode, query: mode === 'files' ? '' : 'ok' })
    expect(result.files.map(file => file.relativePath)).toEqual(['visible.txt'])
  }
})

it('不跟随指向工作区之外的目录链接', async ({ skip }) => {
  const outside = join(fixture, 'notes-elsewhere')
  await mkdir(outside)
  await writeFile(join(outside, 'secret.md'), 'ok')
  try {
    await symlink(outside, join(root, 'alias'), process.platform === 'win32' ? 'junction' : 'dir')
  } catch (error) {
    if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') {
      skip('当前 Windows 沙箱禁止创建目录链接')
    }
    throw error
  }
  for (const mode of ['content', 'files'] as const) {
    const result = await searchWorkspace(root, { mode, query: mode === 'files' ? '' : 'ok' })
    expect(result.files).toEqual([])
  }
})

it('快速打开可查相对路径，优先文件名精确命中，文件大小不影响名称查找', async () => {
  await mkdir(join(root, 'todo'))
  await writeFile(join(root, 'todo', 'other.txt'), '内容')
  await writeFile(join(root, 'my-todo.mkd'), '内容')
  await writeFile(join(root, 'todo.md'), 'n'.repeat(2_000_001))
  const names = async (query: string) =>
    (await searchWorkspace(root, { mode: 'files', query })).files.map(file => file.relativePath)
  expect(await names('TODO')).toEqual(['todo.md', 'my-todo.mkd', 'todo/other.txt'])
  expect(await names('todo\\oth')).toEqual(['todo/other.txt'])
  expect(await names('../')).toEqual([])
  const result = await searchWorkspace(root, { mode: 'content', query: 'n' })
  expect(result.files).toEqual([])
  expect(result.notices[0]).toContain('超过 2 MB')
})

it('限制命中行数并报告截断，支持取消和查询校验', async () => {
  await writeFile(join(root, 'long.markdown'), '词\n'.repeat(210))
  const request = { mode: 'content' as const, query: '词' }
  const result = await searchWorkspace(root, request)
  expect(result.files[0].hits).toHaveLength(200)
  expect(result.notices[0]).toContain('200 行')
  await expect(searchWorkspace(root, request, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
  await expect(searchWorkspace(root, { ...request, query: 'x'.repeat(257) })).rejects.toThrow('256')
  await expect(searchWorkspace(root, { ...request, query: 'x\ny' })).rejects.toThrow('单行')
  expect((await searchWorkspace(root, { ...request, query: '' })).files).toEqual([])
})
