import { Crepe } from '@milkdown/crepe'
import type { Ctx } from '@milkdown/kit/ctx'
import {
  SchemaReady,
  commandsCtx,
  editorViewCtx,
  editorViewOptionsCtx,
  editorViewTimerCtx,
  nodeViewCtx,
  remarkStringifyOptionsCtx
} from '@milkdown/kit/core'
import { imageBlockSchema } from '@milkdown/kit/component/image-block'
import { imageSchema, remarkPreserveEmptyLinePlugin } from '@milkdown/kit/preset/commonmark'
import {
  deleteSelectedCellsCommand,
  remarkGFMPlugin,
  setAlignCommand,
  tableCellSchema,
  tableHeaderSchema
} from '@milkdown/kit/preset/gfm'
import { Plugin, PluginKey, TextSelection } from '@milkdown/kit/prose/state'
import { isInTable } from '@milkdown/kit/prose/tables'
import type { EditorView, NodeView, NodeViewConstructor } from '@milkdown/kit/prose/view'
import { $prose, addTimer, replaceAll } from '@milkdown/kit/utils'
import { displayWidth } from './display-width'
import type { AiSource } from '@shared/ipc'
import { revealCitation, type CitationMatch } from './citation'
import {
  clearSearch,
  moveMatch,
  replaceAll as replaceAllMatches,
  replaceCurrent,
  type SearchSnapshot,
  searchPlugin,
  setQuery
} from '../search/search-plugin'
import { createMoveDragProps } from './drag-move'
import {
  createFormatPainterPlugin,
  FORMAT_PAINTER_ICON,
  isFormatPainterActive,
  PROGRAMMATIC_SELECTION,
  toggleFormatPainter
} from './format-painter'
import { attachTableContextMenu } from './table-menu'
import { PlainTextEditor } from './plain-text-editor'
import {
  acceptedPassages, applyMarkdownRewrite, markdownPassages, samePassages, selectedBounds,
  textPassages, textReplacement, type RewriteEditor
} from './rewrite'
import { extractTableBlocks, preserveOriginalTables, type TableBlock } from './table-preserve'
import {
  alignTableColumns,
  deleteSelection,
  insertTable as insertTableTransaction,
  type InsertTableResult,
  type TableAlignment
} from './table-commands'

/** 编辑器内容变化的回调 */
export type MarkdownChangeHandler = (markdown: string) => void
export type EditorMode = 'markdown' | 'text'

/** 图片上传与显示由宿主注入:编辑器本身不持有文档路径 */
export interface EditorHooks {
  /** 把图片交给主进程落盘,返回写入 Markdown 的相对路径;null 表示未落盘 */
  uploadImage?: (file: File) => Promise<string | null>
  /** 把 Markdown 里的相对图片路径解析为可加载地址 */
  resolveImageUrl?: (src: string) => Promise<string>
  /** 点击图片时用系统默认程序打开原始文件 */
  openImage?: (src: string) => void | Promise<void>
}

/**
 * 序列化器总会在文档末尾补换行,数量与原文未必一致。
 * 统一收敛为单个换行,避免「打开后直接保存」也把文件改掉。
 */
function normalizeTail(markdown: string): string {
  return markdown.replace(/\n+$/, '\n')
}

/** 在指定位置插入图片块;位置越界时夹到文档范围内 */
function insertImageNode(view: EditorView, src: string, position: number): { ok: boolean; next: number } {
  const type = view.state.schema.nodes['image-block']
  if (!type) return { ok: false, next: position }
  const node = type.create({ src })
  const safe = Math.max(0, Math.min(position, view.state.doc.content.size))
  // 光标常在段落内部;先按块级边界拆分,否则图片会被 ProseMirror 归位到段落后
  const $pos = view.state.doc.resolve(safe)
  const insertAt = $pos.depth > 0 ? $pos.after($pos.depth) : safe
  const tr = view.state.tr.insert(insertAt, node)
  const next = Math.min(tr.doc.content.size, insertAt + node.nodeSize)
  tr.setSelection(TextSelection.near(tr.doc.resolve(next)))
  view.dispatch(tr.scrollIntoView())
  return { ok: true, next }
}

export interface EditorSearch {
  setQuery: (query: string) => SearchSnapshot
  next: () => SearchSnapshot
  prev: () => SearchSnapshot
  replaceCurrent: (replacement: string) => SearchSnapshot
  /** 返回替换次数 */
  replaceAll: (replacement: string) => number
  clear: () => void
}

export interface EditorHandle {
  /** 取当前文档的 Markdown 源码 */
  getMarkdown: () => string
  /** 取当前文档的纯文本内容(用于字数统计) */
  getText: () => string
  /** 切换 Markdown / 纯文本模式 */
  setMode: (mode: EditorMode) => void
  getMode: () => EditorMode
  /** 在当前光标处插入一张已落盘的图片;纯文本模式返回 false */
  insertImage: (src: string) => boolean
  /** 在指定文档位置插入图片;用于粘贴时选区已被浏览器处理掉的场景 */
  insertImageAt: (src: string, pos: number) => { ok: boolean; next: number }
  getSelection: () => { text: string; from: number; to: number }
  rewrite?: RewriteEditor
  revealSource: (source: AiSource, lineContext?: string) => CitationMatch
  /** 查找替换 */
  search: EditorSearch
  /** 整篇替换内容,用于切换文件与大纲拖动 */
  setMarkdown: (markdown: string) => void
  /** 订阅内容变化 */
  onChange: (handler: MarkdownChangeHandler) => void
  /** 让编辑区取得焦点 */
  focus: () => void
  /** 当前光标偏移,用于保存阅读进度 */
  getCursor: () => number
  /** 恢复光标位置:只改选区,不滚动、不触发格式刷 */
  setCursor: (pos: number) => void
  /** 订阅格式刷的激活状态,供状态栏给出提示 */
  onFormatPainterChange: (handler: (active: boolean) => void) => void
  /** 整列对齐（共享表格事务层） */
  alignTable: (alignment: TableAlignment) => boolean
  /** 插入表格（共享表格事务层） */
  insertTable: (cols: number, rows: number) => InsertTableResult
  /** 订阅「选区/光标是否位于表格内」的变化，用于同步原生表格菜单的可用状态 */
  onTableMenuStateChange: (handler: (inTable: boolean) => void) => void
  /** 测试接缝:取底层 ProseMirror 视图（仅 markdown 模式） */
  getView?: () => EditorView | null
  /** 测试接缝:取 Milkdown 上下文 */
  getEditorContext?: () => Ctx
  /** 释放编辑器 */
  destroy: () => Promise<void>
}

/**
 * 创建所见即所得编辑器。
 *
 * 关闭的特性:
 * - 内置 AI:由本项目独立的知识库问答面板替代
 * - Latex:公式渲染属于第二层功能,留到后续里程碑再开
 */
export async function createEditor(
  root: HTMLElement,
  defaultValue: string,
  hooks: EditorHooks = {}
): Promise<EditorHandle> {
  const uploadImage = async (file: File): Promise<string> => {
    if (!hooks.uploadImage) throw new Error('当前文档不支持插入图片')
    const result = await hooks.uploadImage(file)
    if (!result) throw new Error('图片未保存')
    return result
  }
  const proxyImageUrl = async (url: string): Promise<string> => {
    if (!hooks.resolveImageUrl || /^(?:[a-z]+:|data:|blob:|#|\/)/i.test(url)) return url
    try {
      return await hooks.resolveImageUrl(url)
    } catch {
      return url
    }
  }
  let painterListener: (active: boolean) => void = () => {}
  const tableMenuListeners: Array<(inTable: boolean) => void> = []
  let mode: EditorMode = 'markdown'
  let revision = 0
  let originalTables: TableBlock[] = extractTableBlocks(defaultValue)
  let tableCacheInput: string | null = null
  let tableCacheOutput = ''
  const changeHandlers: MarkdownChangeHandler[] = []
  // 编辑器内部拖动一律按「剪切」处理
  const moveDrag = createMoveDragProps()

  const crepe = new Crepe({
    root,
    defaultValue,
    features: {
      [Crepe.Feature.AI]: false,
      [Crepe.Feature.Latex]: false
    },
    featureConfigs: {
      [Crepe.Feature.BlockEdit]: { blockHandle: { getOffset: () => 5 } },
      // 图片落盘由主进程完成;相对路径在显示前解析成 file:// 地址
      [Crepe.Feature.ImageBlock]: {
        proxyDomURL: (url: string) => proxyImageUrl(url),
        inlineOnUpload: (file: File) => uploadImage(file),
        blockOnUpload: (file: File) => uploadImage(file)
      },
      // 浮动工具栏补一个格式刷:选中源文字 -> 点刷子 -> 选中目标文字即应用
      [Crepe.Feature.Toolbar]: {
        buildToolbar: (builder) => {
          builder.getGroup('formatting').addItem('format-painter', {
            icon: FORMAT_PAINTER_ICON,
            label: '格式刷',
            active: (ctx) => isFormatPainterActive(ctx.get(editorViewCtx)),
            onRun: (ctx) => toggleFormatPainter(ctx.get(editorViewCtx))
          })
        }
      }
    }
  })

  // 保存时尽量不改写用户原有的书写风格:
  // 1) 列表符号沿用更常见的 "-",而不是 remark-stringify 默认的 "*"
  crepe.editor.config((ctx) => {
    ctx.set(remarkStringifyOptionsCtx, {
      ...ctx.get(remarkStringifyOptionsCtx),
      bullet: '-'
    })

    // 表格列宽默认按字符个数算,中文因此对不齐;改用等宽字体下的实际列数
    ctx.set(remarkGFMPlugin.options.key, {
      ...ctx.get(remarkGFMPlugin.options.key),
      stringLength: displayWidth
    })

    // 放在 DirectEditorProps 上而非插件 props 里,优先级高于各插件的
    // handleDrop,确保内部文本拖放一定走剪切分支。
    ctx.update(editorViewOptionsCtx, (prev) => ({
      ...prev,
      ...moveDrag,
      handleDOMEvents: { ...prev.handleDOMEvents, ...moveDrag.handleDOMEvents }
    }))
  })

  crepe.editor.config((ctx) => {
    // remark 将缺省图片标题解析成 null。ProseMirror 的字符串校验会拒绝它，
    // 使整张图片在载入时消失。保留校验，在解析边界补齐缺省值。
    const inlineImage = ctx.get(imageSchema.key)
    ctx.set(imageSchema.key, innerCtx => {
      const base = inlineImage(innerCtx)
      return {
        ...base,
        parseMarkdown: {
          ...base.parseMarkdown,
          runner: (state, node, type) => base.parseMarkdown.runner(state, {
            ...node, title: node.title ?? '', alt: node.alt ?? ''
          }, type)
        }
      }
    })
    const blockImage = ctx.get(imageBlockSchema.key)
    ctx.set(imageBlockSchema.key, innerCtx => {
      const base = blockImage(innerCtx)
      return {
        ...base,
        attrs: { ...base.attrs, alt: { default: '', validate: 'string' } },
        parseMarkdown: {
          ...base.parseMarkdown,
          runner: (state, node, type) => {
            // Crepe 将数字替代文本用作图片缩放比例，普通替代文本需单独保留。
            const alt = String(node.alt ?? '')
            const ratio = Number(alt)
            state.addNode(type, {
              src: node.url, caption: node.title ?? '', alt,
              ratio: Number.isFinite(ratio) && ratio > 0 ? ratio : 1
            })
          }
        },
        toMarkdown: {
          ...base.toMarkdown,
          runner: (state, node) => {
            const { src, caption, alt, ratio } = node.attrs
            const numeric = Number(alt)
            const descriptive = alt && !(Number.isFinite(numeric) && numeric > 0)
            const text = descriptive || (numeric || 1) === ratio ? alt : Number(ratio).toFixed(2)
            state.openNode('paragraph')
            state.addNode('image', undefined, undefined, { url: src, title: caption, alt: text })
            state.closeNode()
          }
        }
      }
    })

    // 新表默认无显式对齐（D4）。将 alignment 默认值改为 null，避免被写成 :- 。
    const originalCell = ctx.get(tableCellSchema.key)
    const originalHeader = ctx.get(tableHeaderSchema.key)
    const patchAttrs = (attrs: Record<string, { default?: unknown; getFromDOM?: (dom: HTMLElement) => unknown; setDOMAttr?: (value: unknown, attrs: Record<string, string>) => void }>) => ({
      ...attrs,
      alignment: {
        default: null,
        getFromDOM: (dom: HTMLElement) => dom.style.textAlign || null,
        setDOMAttr: (value: unknown, attrs: Record<string, string>) => {
          if (value) attrs.style = `text-align: ${String(value)}`
        }
      }
    })
    ctx.set(tableCellSchema.key, (innerCtx) => {
      const base = originalCell(innerCtx)
      return { ...base, attrs: patchAttrs((base.attrs ?? {}) as never) }
    })
    ctx.set(tableHeaderSchema.key, (innerCtx) => {
      const base = originalHeader(innerCtx)
      return { ...base, attrs: patchAttrs((base.attrs ?? {}) as never) }
    })
  })

  // Crepe 的 tableBlockView 在 SchemaReady 之后才把 'table' 注册进 nodeViewCtx,
  // 而 EditorView 要等 editorViewTimerCtx 中的全部 timer 完成后才读取 nodeViewCtx。
  // 因此把 stopEvent 修补放进注入 editorViewTimerCtx 的 timer,确保在 EditorView 创建前生效:
  // 原实现会在 mousedown/pointerdown 拦截单元格事件（含右键与拖选）,
  // 导致 prosemirror-tables 收不到事件、无法建立/保持多行多列 CellSelection。
  crepe.editor.use(
    addTimer(
      async (ctx) => {
        await ctx.wait(SchemaReady)
        let found = false
        for (let attempt = 0; attempt < 50; attempt++) {
          if (ctx.get(nodeViewCtx).some(([id]) => id === 'table')) {
            found = true
            break
          }
          await Promise.resolve()
        }
        if (!found) return
        const wrapFactory = (originalFactory: NodeViewConstructor): NodeViewConstructor => {
          return (node, view, getPos, decorations, innerDecos) => {
            const nodeView: NodeView = originalFactory(node, view, getPos, decorations, innerDecos)
            const originalStop = nodeView.stopEvent?.bind(nodeView)
            nodeView.stopEvent = (event) => {
              if (event.type === 'mousedown' || event.type === 'pointerdown') {
                const target = event.target
                if (target instanceof Element && target.closest('button')) return true
                // 单元格上的鼠标按下交给 ProseMirror / prosemirror-tables 处理,
                // 否则多行/多列 CellSelection 会被折叠为单格
                return false
              }
              return originalStop ? originalStop(event) : false
            }
            return nodeView
          }
        }
        ctx.update(nodeViewCtx, (views) =>
          views.map(([id, factory]) => (id === 'table' ? [id, wrapFactory(factory)] : [id, factory]))
        )
      },
      editorViewTimerCtx,
      'MDEDIT_TABLE_NODEVIEW_PATCH'
    )
  )

  // 2) 该插件会把空段落序列化成 <br />,导致 HTML 标签混进 Markdown 源码,移除之
  await crepe.editor.remove(remarkPreserveEmptyLinePlugin)

  // 查找高亮与格式刷以 ProseMirror 插件实现,须在创建前注册
  crepe.editor.use(searchPlugin)
  crepe.editor.use(createFormatPainterPlugin((active) => painterListener(active)))
  crepe.editor.use(
    $prose(() => new Plugin({
      key: new PluginKey('MDEDIT_TABLE_MENU_STATE'),
      view: () => ({
        update: (currentView, prevState) => {
          if (currentView.state.doc !== prevState.doc) revision++
          if (currentView.state.selection === prevState.selection && currentView.state.doc === prevState.doc) return
          const inside = isInTable(currentView.state)
          for (const listener of tableMenuListeners) listener(inside)
        }
      })
    }))
  )

  await crepe.create()

  const ctx: Ctx = crepe.editor.action((c) => c)
  const view = ctx.get(editorViewCtx)

  // P-2：Crepe 工具栏的删除/对齐按钮在 pointerdown 时动态从 commandsCtx 取命令,
  // 这里把两个命令替换为共享事务层,使右键、Crepe 工具栏与原生菜单规则一致。
  const manager = ctx.get(commandsCtx)
  manager.create(deleteSelectedCellsCommand.key, () => (state, dispatch) => {
    if (!dispatch) return true
    return deleteSelection(view)
  })
  manager.create(setAlignCommand.key, (alignment?: TableAlignment) => (state, dispatch) => {
    if (!dispatch) return true
    return alignTableColumns(view, alignment ?? 'left')
  })

  const detachTableMenu = attachTableContextMenu(view, () => ctx)
  // 单击图片用系统看图程序打开;仅图片块生效,不影响文本选中与编辑
  const onImageClick = (event: MouseEvent): void => {
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    const block = target.closest<HTMLElement>('.milkdown-image-block')
    if (!block || !hooks.openImage) return
    // 图片块上的操作按钮、标题输入不应触发打开原图
    if (target.closest('input, textarea, .operation')) return
    try {
      const pos = view.posAtDOM(block, 0)
      const node = view.state.doc.nodeAt(pos) ?? view.state.doc.nodeAt(Math.max(0, pos - 1))
      const src = node?.type.name === 'image-block' ? String(node.attrs.src ?? '') : ''
      if (src) void Promise.resolve(hooks.openImage(src)).catch(() => {})
    } catch {
      // 图片节点刚被替换时可能拿不到位置,忽略这次点击
    }
  }
  root.addEventListener('click', onImageClick)
  const plainEditor = new PlainTextEditor({
    onInput: (content) => {
      if (mode !== 'text') return
      revision++
      for (const handler of changeHandlers) handler(content)
    }
  })
  root.appendChild(plainEditor.element)

  crepe.on((listener) => {
    listener.markdownUpdated((_ctx, markdown) => {
      if (mode !== 'markdown') return
      const content = normalizeTail(markdown)
      for (const handler of changeHandlers) handler(content)
    })
  })

  const withView = <T,>(fn: (view: EditorView) => T): T =>
    crepe.editor.action((c) => fn(c.get(editorViewCtx)))

  const getMarkdown = (): string => {
    if (mode === 'text') return plainEditor.getContent()
    const normalized = normalizeTail(crepe.getMarkdown())
    if (originalTables.length === 0) return normalized
    if (tableCacheInput === normalized) return tableCacheOutput
    tableCacheOutput = preserveOriginalTables(originalTables, normalized)
    tableCacheInput = normalized
    return tableCacheOutput
  }

  const rewrite: RewriteEditor = {
    capture: bounds => {
      const { from, to } = bounds ?? (mode === 'text' ? plainEditor.getSelection() : selectedBounds(view))
      const passages = mode === 'text'
        ? textPassages(plainEditor.getEditingText(), from, to)
        : markdownPassages(view.state.doc, from, to)
      return { from, to, passages, revision }
    },
    current: snapshot => revision === snapshot.revision,
    apply: (snapshot, choices) => {
      if (!rewrite.current(snapshot) || !samePassages(snapshot, rewrite.capture(snapshot))) {
        throw new Error('原文已变化，请重新比对')
      }
      const edits = acceptedPassages(snapshot, choices)
      if (mode === 'text') plainEditor.applyRewrite(textReplacement(plainEditor.getEditingText(), edits))
      else applyMarkdownRewrite(view, edits)
    }
  }

  return {
    getMarkdown,
    rewrite,
    getText: () => mode === 'text'
      ? plainEditor.getEditingText()
      : (root.querySelector('.ProseMirror')?.textContent ?? ''),
    setMode: (nextMode) => {
      if (nextMode === mode) return
      revision++
      mode = nextMode
      root.classList.toggle('is-plain-text', mode === 'text')
      if (mode === 'text') plainEditor.syncLayout()
    },
    getMode: () => mode,

    insertImage: (src) => {
      if (mode !== 'markdown') return false
      return withView(currentView => insertImageNode(currentView, src, currentView.state.selection.from).ok)
    },

    insertImageAt: (src, pos) => {
      if (mode !== 'markdown') return { ok: false, next: pos }
      return withView(currentView => insertImageNode(currentView, src, pos))
    },
    getSelection: () => mode === 'text'
      ? plainEditor.getSelection()
      : withView(currentView => {
          const { from, to } = currentView.state.selection
          return { from, to, text: currentView.state.doc.textBetween(from, to, '\n') }
        }),
    revealSource: (source, lineContext) => mode === 'text'
      ? plainEditor.revealSource(source)
      : withView(currentView => revealCitation(currentView, getMarkdown(), source, lineContext)),

    search: {
      setQuery: (query) => mode === 'text'
        ? plainEditor.search.setQuery(query)
        : withView((currentView) => setQuery(currentView, query)),
      next: () => mode === 'text'
        ? plainEditor.search.next()
        : withView((currentView) => moveMatch(currentView, 1)),
      prev: () => mode === 'text'
        ? plainEditor.search.prev()
        : withView((currentView) => moveMatch(currentView, -1)),
      replaceCurrent: (replacement) => mode === 'text'
        ? plainEditor.search.replaceCurrent(replacement)
        : withView((currentView) => replaceCurrent(currentView, replacement)),
      replaceAll: (replacement) => mode === 'text'
        ? plainEditor.search.replaceAll(replacement)
        : withView((currentView) => replaceAllMatches(currentView, replacement)),
      clear: () => mode === 'text'
        ? plainEditor.search.clear()
        : withView((currentView) => clearSearch(currentView))
    },

    setMarkdown: (markdown) => {
      revision++
      if (mode === 'text') {
        plainEditor.setContent(markdown)
        return
      }
      originalTables = extractTableBlocks(markdown)
      tableCacheInput = null
      crepe.editor.action(replaceAll(markdown))
    },

    onChange: (handler) => {
      changeHandlers.push(handler)
    },

    focus: () => {
      if (mode === 'text') plainEditor.focus()
      else withView(currentView => currentView.focus())
    },

    getCursor: () => mode === 'text'
      ? plainEditor.getCursor()
      : withView(currentView => currentView.state.selection.head),

    setCursor: (pos) => {
      if (mode === 'text') {
        plainEditor.setCursor(pos)
        return
      }
      withView(currentView => {
        const { doc } = currentView.state
        let safe = Math.max(0, Math.min(pos, doc.content.size))
        // 新打开时跳过文首的表格和图片，避免误启用首列操作或用首次输入替换整张图片。
        // 非零位置来自已有阅读进度，仍允许还原到单元格内。
        if (safe === 0) {
          for (let i = 0; i < doc.childCount; i++) {
            const block = doc.child(i)
            if (block.type.name !== 'table' && block.type.name !== 'image-block') break
            safe += block.nodeSize
          }
        }
        const position = doc.resolve(safe)
        const selection = TextSelection.findFrom(position, 1, true) ?? TextSelection.findFrom(position, -1, true)
        if (!selection) return
        currentView.dispatch(
          currentView.state.tr.setSelection(selection).setMeta(PROGRAMMATIC_SELECTION, true)
        )
      })
    },

    onFormatPainterChange: (handler) => {
      painterListener = handler
    },

    alignTable: (alignment) => {
      if (mode !== 'markdown') return false
      return withView((currentView) => alignTableColumns(currentView, alignment))
    },

    insertTable: (cols, rows) => {
      if (mode !== 'markdown') return { ok: false, reason: '纯文本模式不支持表格' }
      return withView((currentView) => insertTableTransaction(currentView, cols, rows))
    },

    onTableMenuStateChange: (handler) => {
      tableMenuListeners.push(handler)
    },

    getView: () => (mode === 'markdown' ? view : null),
    getEditorContext: () => ctx,

    destroy: async () => {
      // Crepe 工具栏按钮的 pointerdown 会排一个 rAF 回焦；等这一帧跑完再销毁上下文，
      // 避免 rAF 在 editorViewCtx 已被移除后访问它。
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      root.removeEventListener('click', onImageClick)
      detachTableMenu()
      plainEditor.destroy()
      await crepe.destroy()
    }
  }
}
