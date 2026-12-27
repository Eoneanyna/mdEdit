// @vitest-environment node
import { afterEach, expect, it } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { LocalHistory, suggestedCopyPath, writeHistoryCopy } from './local-history'
import { HISTORY_MAX_BYTES, type DraftCheckpoint } from '@shared/history'

let root: string
let db: LocalHistory
let now = 10_000_000_000
const clock = () => now
const start = async () => {
  root = await mkdtemp(join(tmpdir(), 'mdedit-history-'))
  const store = join(root, 'history.sqlite')
  const workspace = join(root, '中文工作区')
  const path = join(workspace, '笔记.md')
  const draft: DraftCheckpoint = {
    scope: workspace, path, name: '笔记.md', kind: 'markdown', conflict: false, content: '我的草稿\n'
  }
  db = new LocalHistory(store, clock)
  return { workspace, path, draft, store }
}
afterEach(async () => {
  db.close()
  await rm(root, { recursive: true, force: true })
})

it('跨启动区分会话，同时保留同名未命名稿，替换一笔不会误删另一笔', async () => {
  const { workspace, draft, store } = await start()
  const a = { ...draft, path: null, name: '未命名.md' }
  db.checkpoint('一', 'tab-1', a)
  db.checkpoint('一', 'tab-2', a)
  const previous = db.list(workspace, '一').entries[0]
  db.checkpoint('一', 'tab-2', { ...a, content: '新稿' })
  expect(() => db.snapshot(previous.id, '一')).toThrow(/记录已变更/)
  expect(db.overview('一').scopes[0].recoverable).toBe(0)
  db.close()
  db = new LocalHistory(store, clock)
  expect(db.overview('二').scopes[0].recoverable).toBe(2)
  const items = db.list(workspace, '二').entries
  expect(items.every(item => !item.live)).toBe(true)
  expect(db.snapshot(items[0].id, '二').content).toBe('新稿')
  db.checkpoint('二', 'tab-1', a)
  db.discardSession('二')
  expect(db.list(workspace, '二').entries).toHaveLength(2)
  db.remove(items[1].id)
  expect(db.list(workspace, '二').entries).toHaveLength(1)
})

it('禁用、重新启用、清空、过期均按工作区隔离，独立文件单列', async () => {
  const { workspace, path, draft } = await start()
  db.configure(workspace, { enabled: false, days: 1 })
  db.version(workspace, path, '禁用的版本')
  db.checkpoint('s', 'tab-1', draft)
  db.version(workspace, join(root, '外部.md'), '独立')
  expect(db.list(workspace, 's').entries).toHaveLength(0)
  expect(db.list(null, 's').entries).toHaveLength(1)
  db.configure(workspace, { enabled: true, days: 1 })
  db.checkpoint('s', 'tab-2', draft)
  db.version(workspace, path, '第一版')
  db.version(workspace, path, '第一版')
  expect(db.list(workspace, 's').entries).toHaveLength(2)
  now += 86_400_001
  expect(db.list(workspace, 'new').entries).toHaveLength(0)
  db.checkpoint('s', 'tab-3', draft)
  db.clear(workspace)
  expect(db.list(workspace, 's').entries).toHaveLength(0)
  expect(db.list(null, 's').entries).toHaveLength(1)
  expect(db.policy(workspace)).toEqual({ enabled: true, days: 1 })
})

it('版本有数量上限，草稿只在保存、关闭或明确删除后解除', async () => {
  const { workspace, path, draft } = await start()
  db.checkpoint('s', 'tab-1', draft)
  for (let i = 0; i < 45; i++) db.version(workspace, path, String(i))
  const { entries } = db.list(workspace, 's')
  expect(entries).toHaveLength(41)
  expect(db.snapshot(entries[0].id, 's').content).toBe('44')
  expect(entries.at(-1)?.type).toBe('draft')
  db.checkpoint('s', 'tab-1', null)
  expect(db.list(workspace, 's').entries).toHaveLength(40)
})

it('预览与独占另存保留原文件及换行细节，拒绝覆盖其他文件或更改类型', async () => {
  const { draft } = await start()
  const path = join(root, '原件.md')
  const content = '## 本地\r\n\r\n* 继续\r\n'
  await writeFile(path, '磁盘版')
  db.checkpoint('s', 'tab-1', { ...draft, scope: root, path, conflict: true, content })
  const { entries } = db.list(root, 'new')
  const data = await db.preview(entries[0].id, 'new')
  expect(data).toMatchObject({ content, disk: '磁盘版', entry: { conflict: true } })
  await expect(writeHistoryCopy(data, path)).rejects.toThrow(/不同/)
  const copy = suggestedCopyPath(data.entry)
  await writeHistoryCopy(data, copy)
  expect(await readFile(copy, 'utf8')).toBe(content)
  await expect(writeHistoryCopy(data, copy)).rejects.toThrow(/已存在/)
  await expect(writeHistoryCopy(data, copy + '.txt')).rejects.toThrow(/类型/)
  expect(await readFile(path, 'utf8')).toBe('磁盘版')
})

it('拒绝不合法来源、过大草稿与无效保留期限', async () => {
  const { draft, workspace } = await start()
  expect(() => db.checkpoint('s', 'tab-1', { ...draft, path: '../a.md' })).toThrow()
  expect(() => db.checkpoint('s', 'tab-1', { ...draft, content: 'a'.repeat(HISTORY_MAX_BYTES + 1) })).toThrow(/8 MiB/)
  expect(() => db.configure(workspace, { enabled: true, days: 0 as 1 })).toThrow()
  expect(db.list(workspace, 's').entries).toHaveLength(0)
})
