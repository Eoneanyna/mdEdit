import { afterEach, expect, it, vi } from 'vitest'
import type { RendererApi } from '@shared/ipc'
import type { TabState } from '../state/tabs'
import { createDraftTracker } from './drafts'

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

function setup() {
  vi.useFakeTimers()
  const checkpoint = vi.fn<RendererApi['history']['checkpoint']>().mockResolvedValue({ ok: true, value: null })
  vi.stubGlobal('api', { history: { checkpoint } })
  const list: TabState[] = [{ id: 'tab-1', dirty: false, name: '甲.md', path: '/one/甲.md' }]
  let active = 'tab-1'
  let root = '/one'
  const texts = new Map([['tab-1', '初稿'], ['tab-2', '乙']])
  const tracker = createDraftTracker({
    tabs: () => list,
    activeId: () => active,
    saveSnapshot: id => {
      const tab = list.find(row => row.id === id)!
      return { id: tab.id, markdown: texts.get(tab.id)!, document: {
        kind: 'markdown', name: tab.name, path: tab.path, baseline: '', rawContent: '',
        detached: !tab.path && tab.name.includes('冲突') ? '/one/甲.md' : undefined
      } }
    }
  }, () => root, vi.fn())
  tracker.sync()
  return { tracker, checkpoint, list, texts, switchTo(next: string) { active = next; root = '/two'; tracker.sync() } }
}

it('首笔修改立即记录，连续输入被合并，离开标签保留最新文本及原工作区', () => {
  const { tracker, checkpoint, list, texts, switchTo } = setup()
  list[0].dirty = true
  tracker.sync()
  expect(checkpoint).toHaveBeenCalledWith('tab-1', expect.objectContaining({ content: '初稿', scope: '/one' }))
  texts.set('tab-1', '中间')
  tracker.changed()
  texts.set('tab-1', '最终')
  tracker.changed()
  expect(checkpoint).toHaveBeenCalledTimes(1)
  list.push({ id: 'tab-2', path: null, name: '未命名.md', dirty: true })
  switchTo('tab-2')
  expect(checkpoint.mock.calls[1][1]).toMatchObject({ content: '最终', scope: '/one' })
  expect(checkpoint.mock.calls[2][1]).toMatchObject({ content: '乙', scope: '/two', path: null })
  vi.advanceTimersByTime(1000)
  expect(checkpoint).toHaveBeenCalledTimes(3)
  Object.assign(list[0], { path: null, name: '冲突.md' })
  tracker.sync()
  expect(checkpoint).toHaveBeenLastCalledWith('tab-1', expect.objectContaining({ scope: '/one', path: '/one/甲.md', conflict: true }))
})

it('保存或关闭后取消待写的快照，不会重建已清除草稿', () => {
  const { tracker, list, checkpoint } = setup()
  list[0].dirty = true
  tracker.sync()
  tracker.changed()
  list[0].dirty = false
  tracker.sync()
  vi.advanceTimersByTime(1000)
  expect(checkpoint).toHaveBeenLastCalledWith('tab-1', null)
  list[0].dirty = true
  tracker.sync()
  tracker.changed()
  list.pop()
  tracker.sync()
  vi.advanceTimersByTime(1000)
  expect(checkpoint).toHaveBeenCalledTimes(4)
  expect(checkpoint).toHaveBeenLastCalledWith('tab-1', null)
})
