import { afterEach, expect, it, vi } from 'vitest'
import type { EditorSearch } from '../editor/editor'
import { createSearchBar } from './search-bar'

function fakeSearch(): EditorSearch & { query: string } {
  const state = {
    query: '',
    snapshot: { total: 0, index: 0 },
    setQuery(query: string) {
      state.query = query
      state.snapshot = query ? { total: 2, index: 1 } : { total: 0, index: 0 }
      return state.snapshot
    },
    next() { return state.snapshot },
    prev() { return state.snapshot },
    replaceCurrent() { return state.snapshot },
    replaceAll() { return 0 },
    clear() { state.query = ''; state.snapshot = { total: 0, index: 0 } }
  }
  return state
}

afterEach(() => {
  vi.useRealTimers()
  document.body.replaceChildren()
})

it('reset clears the query text, count and editor highlights', () => {
  vi.useFakeTimers()
  document.body.innerHTML = '<div class="workbench"></div>'
  const search = fakeSearch()
  const bar = createSearchBar(document.querySelector<HTMLElement>('.workbench')!, search, () => {})
  bar.open()

  const input = document.querySelector<HTMLInputElement>('[data-role="query"]')!
  input.value = '重点'
  input.dispatchEvent(new Event('input'))
  vi.advanceTimersByTime(200)
  expect(document.querySelector('[data-role="count"]')!.textContent).toBe('1/2')

  bar.reset()
  vi.advanceTimersByTime(200)
  expect(input.value).toBe('')
  expect(document.querySelector('[data-role="count"]')!.textContent).toBe('0/0')
  expect(search.query).toBe('')
})
