/**
 * 多标签页的状态机:开/关/切换与关闭后的激活顺序。
 *
 * 只管理「有哪些标签、当前激活哪一个」,不碰 DOM 与编辑器实例。
 * 标签按绝对路径唯一;未保存的新文档用临时 id 区分。
 */

import { samePath } from '../utils/path'

export const MAX_TABS = 20

export interface TabState {
  id: string
  path: string | null
  name: string
  dirty: boolean
}

export interface TabsSnapshot {
  tabs: TabState[]
  activeId: string | null
}

export class TabStore {
  #tabs: TabState[] = []
  #activeId: string | null = null
  #nextId = 1

  get tabs(): readonly TabState[] {
    return this.#tabs
  }

  get activeId(): string | null {
    return this.#activeId
  }

  get active(): TabState | null {
    return this.#tabs.find(tab => tab.id === this.#activeId) ?? null
  }

  /** 已打开同一路径时直接返回原标签,不新建 */
  findPath(path: string): TabState | null {
    return this.#tabs.find(tab => tab.path && samePath(tab.path, path)) ?? null
  }

  /** 新标签追加到末尾并激活;超过上限返回 null */
  add(input: { path: string | null; name: string; dirty?: boolean }): TabState | null {
    if (input.path) {
      const existing = this.findPath(input.path)
      if (existing) {
        this.#activeId = existing.id
        return existing
      }
    }
    if (this.#tabs.length >= MAX_TABS) return null
    const tab: TabState = {
      id: `tab-${this.#nextId++}`,
      path: input.path,
      name: input.name,
      dirty: input.dirty ?? false
    }
    this.#tabs.push(tab)
    this.#activeId = tab.id
    return tab
  }

  activate(id: string): TabState | null {
    const tab = this.#tabs.find(item => item.id === id)
    if (!tab) return null
    this.#activeId = tab.id
    return tab
  }

  /**
   * 关闭后优先激活右侧标签,没有右侧则激活左侧;关完回到 null。
   * 返回下一个应激活的标签。
   */
  close(id: string): TabState | null {
    const index = this.#tabs.findIndex(tab => tab.id === id)
    if (index < 0) return this.active
    const wasActive = this.#activeId === id
    this.#tabs.splice(index, 1)
    if (!this.#tabs.length) {
      this.#activeId = null
      return null
    }
    if (!wasActive) return this.active
    const next = this.#tabs[index] ?? this.#tabs[index - 1] ?? null
    this.#activeId = next?.id ?? null
    return next
  }

  update(id: string, patch: Partial<Pick<TabState, 'path' | 'name' | 'dirty'>>): void {
    const tab = this.#tabs.find(item => item.id === id)
    if (tab) Object.assign(tab, patch)
  }

  snapshot(): TabsSnapshot {
    return { tabs: this.#tabs.map(tab => ({ ...tab })), activeId: this.#activeId }
  }
}
