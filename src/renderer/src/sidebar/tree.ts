import { type FileEntry, type FileKind, isEditableKind } from '@shared/ipc'
import { baseName } from '../utils/path'
import { icon } from '../ui/icons'

interface TreeNode {
  entry: FileEntry
  /** null 表示尚未加载,展开时才去读 */
  children: TreeNode[] | null
  expanded: boolean
}

export interface FileTreeCallbacks {
  /** 点击可在应用内编辑的文件 */
  onOpenEditable: (entry: FileEntry) => void
  /** 点击只能交给外部程序的文件,anchor 用于定位弹出菜单 */
  onOpenExternal: (entry: FileEntry, anchor: HTMLElement) => void
  /** 右键。entry 为 null 表示点在树的空白处 */
  onContextMenu: (entry: FileEntry | null, point: { x: number; y: number }) => void
  onError: (message: string) => void
  onRootChange?: () => void
}

/**
 * 左侧常驻文件树。子目录按需加载,避免打开大目录时一次性递归扫描。
 */
export class FileTree {
  #rootNode: TreeNode | null = null
  #activePath: string | null = null
  #rows = new Map<string, HTMLElement>()
  /** null 表示不过滤 */
  #filter: Set<FileKind> | null = null

  constructor(
    private readonly container: HTMLElement,
    private readonly callbacks: FileTreeCallbacks
  ) {
    this.container.addEventListener('keydown', event => {
      const current = (event.target as Element).closest<HTMLElement>('.tree__row')
      if (!current || event.ctrlKey || event.altKey || event.metaKey) return
      const rows = [...this.#rows.values()]
      const index = rows.indexOf(current)
      const expanded = current.getAttribute('aria-expanded')
      let next: HTMLElement | undefined
      switch (event.key) {
        case 'ArrowDown': next = rows[index + 1]; break
        case 'ArrowUp': next = rows[index - 1]; break
        case 'Home': next = rows[0]; break
        case 'End': next = rows.at(-1); break
        case 'ArrowRight':
          if (expanded === 'false') current.click()
          else if (expanded === 'true') next = current.nextElementSibling?.querySelector<HTMLElement>('.tree__row') ?? undefined
          break
        case 'ArrowLeft':
          if (expanded === 'true') current.click()
          else next = current.closest('.tree__children')?.parentElement?.querySelector<HTMLElement>('.tree__row') ?? undefined
          break
        case 'Enter': case ' ': current.click(); break
        default: return
      }
      event.preventDefault()
      next?.focus()
    })
    this.container.addEventListener('focusin', event => {
      for (const row of this.#rows.values()) row.tabIndex = row === event.target ? 0 : -1
    })
    // 空白处右键。落在某一行上的右键由该行自己处理并阻止冒泡
    this.container.addEventListener('contextmenu', (event) => {
      event.preventDefault()
      this.callbacks.onContextMenu(null, { x: event.clientX, y: event.clientY })
    })
  }

  get rootPath(): string | null {
    return this.#rootNode?.entry.path ?? null
  }

  async setRoot(dirPath: string): Promise<void> {
    const children = await this.#loadChildren(dirPath)
    this.#rootNode = {
      entry: { name: baseName(dirPath), path: dirPath, isDirectory: true, kind: null },
      children,
      expanded: true
    }
    this.#render()
    this.callbacks.onRootChange?.()
  }

  /** 设置类型筛选,传 null 表示显示全部 */
  setFilter(kinds: Set<FileKind> | null): void {
    this.#filter = kinds && kinds.size > 0 ? kinds : null
    this.#render()
  }

  /**
   * 目录一律显示 —— 子项按需加载,无法预先知道里面是否有匹配的文件,
   * 贸然隐藏会让用户找不到尚未展开的内容。
   */
  #matchesFilter(entry: FileEntry): boolean {
    if (entry.isDirectory) return true
    if (!this.#filter) return true
    return entry.kind !== null && this.#filter.has(entry.kind)
  }

  /** 高亮当前正在编辑的文件 */
  setActive(path: string | null): void {
    this.#activePath = path
    for (const [rowPath, element] of this.#rows) {
      element.classList.toggle('is-active', rowPath === path)
      element.setAttribute('aria-selected', String(rowPath === path))
    }
  }

  /** 重新读取整棵树,保留已展开的目录 */
  async refresh(): Promise<void> {
    if (!this.#rootNode) return
    const expanded = new Set<string>()
    const collect = (node: TreeNode): void => {
      if (node.expanded) expanded.add(node.entry.path)
      for (const child of node.children ?? []) collect(child)
    }
    collect(this.#rootNode)

    const rebuild = async (dirPath: string): Promise<TreeNode[]> => {
      const nodes = await this.#loadChildren(dirPath)
      for (const node of nodes) {
        if (node.entry.isDirectory && expanded.has(node.entry.path)) {
          node.expanded = true
          node.children = await rebuild(node.entry.path)
        }
      }
      return nodes
    }

    this.#rootNode.children = await rebuild(this.#rootNode.entry.path)
    this.#render()
  }

  async #loadChildren(dirPath: string): Promise<TreeNode[]> {
    const result = await window.api.readDir(dirPath)
    if (!result.ok) {
      this.callbacks.onError(`读取目录失败:${result.error}`)
      return []
    }
    return result.value.map((entry) => ({ entry, children: null, expanded: false }))
  }

  async #toggle(node: TreeNode): Promise<void> {
    node.expanded = !node.expanded
    if (node.expanded && node.children === null) {
      node.children = await this.#loadChildren(node.entry.path)
    }
    this.#render()
  }

  #render(): void {
    const scrollTop = this.container.scrollTop
    const focusPath = this.container.contains(document.activeElement)
      ? (document.activeElement as HTMLElement).title : null
    this.container.innerHTML = ''
    this.#rows.clear()

    if (!this.#rootNode) return
    const visible = (this.#rootNode.children ?? []).filter((child) =>
      this.#matchesFilter(child.entry)
    )

    if (visible.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'tree__empty'
      empty.textContent = this.#filter ? '没有符合筛选条件的文件' : '此文件夹为空'
      this.container.appendChild(empty)
      return
    }

    const list = document.createElement('ul')
    list.className = 'tree'
    list.setAttribute('role', 'tree')
    list.setAttribute('aria-label', '工作区文件')
    for (const child of visible) {
      list.appendChild(this.#renderNode(child, 0))
    }
    this.container.appendChild(list)
    const active = this.#rows.get(this.#activePath ?? '') ?? list.querySelector<HTMLElement>('.tree__row')
    if (active) active.tabIndex = 0
    if (focusPath) this.#rows.get(focusPath)?.focus({ preventScroll: true })
    this.container.scrollTop = scrollTop
  }

  #renderNode(node: TreeNode, depth: number): HTMLElement {
    const item = document.createElement('li')
    item.className = 'tree__item'
    item.setAttribute('role', 'none')

    const row = document.createElement('div')
    row.className = 'tree__row'
    row.tabIndex = -1
    row.setAttribute('role', 'treeitem')
    row.setAttribute('aria-level', String(depth + 1))
    row.setAttribute('aria-selected', String(node.entry.path === this.#activePath))
    if (node.entry.isDirectory) row.setAttribute('aria-expanded', String(node.expanded))
    row.style.paddingLeft = `${6 + depth * 14}px`
    row.title = node.entry.path
    if (node.entry.path === this.#activePath) row.classList.add('is-active')

    const arrow = document.createElement('span')
    arrow.className = 'tree__arrow'
    if (node.entry.isDirectory) arrow.innerHTML = icon('chevron')
    row.appendChild(arrow)

    const glyph = document.createElement('span')
    glyph.className = 'tree__icon'
    glyph.innerHTML = icon(node.entry.isDirectory ? node.expanded ? 'open' : 'folder' : 'file')
    if (node.entry.kind) glyph.classList.add('tree__icon--' + node.entry.kind)
    row.appendChild(glyph)

    const name = document.createElement('span')
    name.className = 'tree__name'
    name.textContent = node.entry.name
    row.appendChild(name)

    row.addEventListener('click', () => {
      if (node.entry.isDirectory) {
        void this.#toggle(node)
        return
      }
      if (isEditableKind(node.entry.kind)) {
        this.callbacks.onOpenEditable(node.entry)
      } else {
        this.callbacks.onOpenExternal(node.entry, row)
      }
    })

    row.addEventListener('contextmenu', (event) => {
      event.preventDefault()
      // 阻止冒泡,否则容器会再按"空白处"处理一次
      event.stopPropagation()
      this.callbacks.onContextMenu(node.entry, { x: event.clientX, y: event.clientY })
    })

    this.#rows.set(node.entry.path, row)
    item.appendChild(row)

    if (node.entry.isDirectory && node.expanded && node.children) {
      const sublist = document.createElement('ul')
      sublist.className = 'tree__children'
      sublist.setAttribute('role', 'group')
      for (const child of node.children) {
        if (!this.#matchesFilter(child.entry)) continue
        sublist.appendChild(this.#renderNode(child, depth + 1))
      }
      item.appendChild(sublist)
    }

    return item
  }
}
