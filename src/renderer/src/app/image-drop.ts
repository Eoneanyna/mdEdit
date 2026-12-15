/**
 * 编辑区图片粘贴与拖入。
 *
 * 只处理剪贴板/拖入里的 image/*;文本拖动仍交给编辑器自身的 drag-move。
 * 图片先经主进程落盘成 assets/ 下的文件,再用相对路径插入 Markdown。
 */
import type { EditorHandle } from '../editor/editor'
import { imagePasteNotice, planImagePaste } from '../editor/image-paste'

export interface ImageDropOptions {
  editor: EditorHandle
  host: HTMLElement
  notify: (message: string) => void
  /** 当前文档路径;未保存时为 null */
  documentPath: () => string | null
  /** 未保存文档先走保存流程;返回 false 表示用户取消或保存失败 */
  ensureSaved: () => Promise<boolean>
  /** 图片插入后触发字数、大纲与自动保存 */
  afterInsert: () => void
}

function imageFiles(data: DataTransfer | null): File[] {
  if (!data) return []
  return Array.from(data.files).filter(file => file.type.toLowerCase().startsWith('image/'))
}

export function bindImagePaste(options: ImageDropOptions): void {
  const { editor, host, notify } = options

  async function insert(files: File[], position: number): Promise<void> {
    if (!files.length) return
    const path = options.documentPath()
    const plan = planImagePaste(files, { plainText: editor.getMode() === 'text' })
    const notice = imagePasteNotice(plan.failures)
    if (!plan.images.length) {
      if (notice) notify(notice)
      return
    }

    if (!path) {
      // 未保存文档先弹保存;用户取消则不写任何文件
      if (!(await options.ensureSaved())) {
        notify('请先保存文档,再插入图片')
        return
      }
    }
    const documentPath = options.documentPath()
    if (!documentPath) {
      notify('请先保存文档,再插入图片')
      return
    }

    let cursor = position
    let inserted = 0
    // 同一次粘贴/拖入共用一个时间戳,跨秒也不会让序号回到 1
    const stamp = Date.now()
    for (const file of plan.images) {
      try {
        const data = new Uint8Array(await file.arrayBuffer())
        const result = await window.api.saveImage(documentPath, data, file.type, stamp)
        if (!result.ok) {
          notify(`图片写入失败:${result.error}`)
          continue
        }
        const insertedAt = editor.insertImageAt(result.value.relativePath, cursor)
        if (!insertedAt.ok) {
          notify('纯文本模式不支持插入图片')
          break
        }
        // 插入后返回图片块末尾位置,下一张按顺序接在后面
        cursor = insertedAt.next
        inserted += 1
      } catch (error) {
        notify(`图片写入失败:${error instanceof Error ? error.message : '未知错误'}`)
      }
    }
    if (inserted > 0) {
      options.afterInsert()
      if (notice) notify(notice)
    }
  }

  host.addEventListener('paste', (event) => {
    const files = imageFiles(event.clipboardData)
    if (!files.length) return
    // 有图片时阻止默认粘贴,避免把文件名或位图当作文本插入
    event.preventDefault()
    const position = editor.getSelection().from
    void insert(files, position)
  })

  host.addEventListener('dragover', (event) => {
    const files = imageFiles(event.dataTransfer)
    if (!files.length) return
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
  })

  host.addEventListener('drop', (event) => {
    const files = imageFiles(event.dataTransfer)
    if (!files.length) return
    event.preventDefault()
    event.stopPropagation()
    // 落点优先用拖放坐标;拿不到坐标时退回当前光标
    const position = editor.getSelection().from
    void insert(files, position)
  })
}
