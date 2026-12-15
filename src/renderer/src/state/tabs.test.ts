import { expect, it } from 'vitest'
import { MAX_TABS, TabStore } from './tabs'

function addPaths(store: TabStore, paths: string[]): void {
  for (const path of paths) store.add({ path, name: path })
}

it('keeps tabs unique by absolute path and activates an already open file', () => {
  const store = new TabStore()
  const first = store.add({ path: '/a.md', name: 'a.md' })!
  store.add({ path: '/b.md', name: 'b.md' })
  const again = store.add({ path: '/a.md', name: 'a.md' })!
  expect(again.id).toBe(first.id)
  expect(store.tabs).toHaveLength(2)
  expect(store.activeId).toBe(first.id)
})

it('closes to the right, then the left, and finally returns null', () => {
  const store = new TabStore()
  addPaths(store, ['/a.md', '/b.md', '/c.md'])
  const [a, b, c] = store.tabs
  store.activate(b.id)
  expect(store.close(b.id)?.id).toBe(c.id)
  expect(store.close(c.id)?.id).toBe(a.id)
  expect(store.close(a.id)).toBeNull()
  expect(store.activeId).toBeNull()
})

it('keeps the active tab when closing an inactive one', () => {
  const store = new TabStore()
  addPaths(store, ['/a.md', '/b.md', '/c.md'])
  const [a, b] = store.tabs
  store.activate(b.id)
  store.close(a.id)
  expect(store.activeId).toBe(b.id)
})

it('caps open tabs at the documented limit', () => {
  const store = new TabStore()
  for (let i = 0; i < MAX_TABS; i += 1) expect(store.add({ path: `/n${i}.md`, name: `${i}.md` })).not.toBeNull()
  expect(store.add({ path: '/overflow.md', name: 'overflow.md' })).toBeNull()
  expect(store.tabs).toHaveLength(MAX_TABS)
})

it('updates dirty and name without reordering', () => {
  const store = new TabStore()
  addPaths(store, ['/a.md', '/b.md'])
  const [a] = store.tabs
  store.update(a.id, { dirty: true, name: '改名.md' })
  expect(store.tabs.map(tab => tab.name)).toEqual(['改名.md', '/b.md'])
  expect(store.tabs[0].dirty).toBe(true)
})
