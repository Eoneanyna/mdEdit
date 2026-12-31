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
  activeId?: () => string | null
  /** 未保存文档先走保存流程;返回 false 表示用户取消或保存失败 */
  ensureSaved: () => Promise<boolean>
  /** 图片插入后触发字数、大纲与自动保存 */
  afterInsert: () => void
}

function imageFiles(data: DataTransfer | null): File[] {
  if (!data) return []
  return Array.from(data.files).filter(file => file.type.toLowerCase().startsWith('image/'))
}

export function bindImagePaste(options: ImageDropOptions): (file: File) => Promise<string | null> {
  const { editor, host, notify } = options

  async function upload(files: File[], accept: (url: string) => boolean): Promise<void> {
    if (!files.length) return
    const path = options.documentPath()
    let owner = options.activeId?.()
    const plan = planImagePaste(files, { plainText: editor.getMode() === 'text' })
    const notice = imagePasteNotice(plan.failures)
    if (!plan.images.length) {
      if (notice) notify(notice)
      return
    }

    if (!path) {
      // 未保存文档先弹保存;用户取消则不写任何文件
      const saving = options.ensureSaved()
      owner ??= options.activeId?.()
      if (!(await saving)) {
        notify('请先保存文档,再插入图片')
        return
      }
    }
    const documentPath = options.documentPath()
    const current = () => options.activeId?.() === owner && options.documentPath() === documentPath && editor.getMode() === 'markdown'
    const changed = '文档已切换，图片没有插入，请重试'
    if (!current()) return notify(changed)
    if (!documentPath) {
      notify('请先保存文档,再插入图片')
      return
    }

    // 同一次粘贴/拖入共用一个时间戳,跨秒也不会让序号回到 1
    const stamp = Date.now()
    for (const file of plan.images) {
      try {
        const data = new Uint8Array(await file.arrayBuffer())
        if (!current()) return notify(changed)
        const result = await window.api.saveImage(documentPath, data, file.type, stamp)
        if (!current()) return notify(changed)
        if (!result.ok) {
          notify(`图片写入失败:${result.error}`)
          continue
        }
        if (!accept(result.value.relativePath)) return notify('图片插入失败，请重试')
      } catch (error) {
        notify(`图片写入失败:${error instanceof Error ? error.message : '未知错误'}`)
      }
    }
    if (notice) notify(notice)
  }

  async function insert(files: File[], cursor: number): Promise<void> {
    let inserted = false
    await upload(files, url => {
      const result = editor.insertImageAt(url, cursor)
      if (!result.ok) return false
      cursor = result.next
      inserted = true
      return true
    })
    if (inserted) options.afterInsert()
  }

  host.addEventListener('cancel', event => {
    if (event.target instanceof HTMLInputElement && event.target.matches('.image-edit input[type=file]')) {
      notify('已取消上传图片')
    }
  }, true)

  host.addEventListener('change', event => {
    const input = event.target
    if (input instanceof HTMLInputElement && input.matches('.image-edit input[type=file]')) {
      queueMicrotask(() => { input.value = '' })
    }
  })

  host.addEventListener('paste', (event) => {
    const files = imageFiles(event.clipboardData)
    if (!files.length) return
    // 有图片时阻止默认粘贴,避免把文件名或位图当作文本插入
    event.preventDefault()
    event.stopPropagation()
    const position = editor.getSelection().from
    void insert(files, position)
  }, true)

  host.addEventListener('dragover', (event) => {
    const files = imageFiles(event.dataTransfer)
    if (!files.length) return
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
  }, true)

  host.addEventListener('drop', (event) => {
    const files = imageFiles(event.dataTransfer)
    if (!files.length) return
    event.preventDefault()
    event.stopPropagation()
    // 落点优先用拖放坐标;拿不到坐标时退回当前光标
    const position = editor.getSelection().from
    void insert(files, position)
  }, true)

  return async file => {
    let path: string | null = null
    await upload([file], url => {
      path = url
      return true
    })
    return path
  }
}
