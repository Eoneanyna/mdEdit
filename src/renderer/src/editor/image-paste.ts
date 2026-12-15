/**
 * 图片粘贴/拖入的渲染层逻辑:筛选图片、校验大小、提示未保存文档。
 *
 * 文件命名、落盘与 URL 编码由主进程负责;这里只决定「哪些文件要处理」与
 * 「用户会看到什么提示」,便于单测覆盖拒绝分支。
 */

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024

export type ImagePasteFailure = 'plain-text' | 'unsaved' | 'too-large' | 'not-image'

export interface ImagePastePlan {
  images: File[]
  failures: ImagePasteFailure[]
}

function isImage(file: File): boolean {
  return file.type.toLowerCase().startsWith('image/')
}

/**
 * 纯文本模式直接拒绝全部;否则把文件分成可用与失败两类。
 * 空文件按超限以外的「非图片」处理,避免把空内容写进 assets/。
 */
export function planImagePaste(files: File[], options: { plainText: boolean }): ImagePastePlan {
  if (options.plainText) return { images: [], failures: files.length ? ['plain-text'] : [] }
  const images: File[] = []
  const failures: ImagePasteFailure[] = []
  for (const file of files) {
    if (!isImage(file)) failures.push('not-image')
    else if (file.size === 0) failures.push('not-image')
    else if (file.size > MAX_IMAGE_BYTES) failures.push('too-large')
    else images.push(file)
  }
  return { images, failures }
}

/** 一次操作只提示最需要用户处理的那条;成功插入的图片仍会继续 */
export function imagePasteNotice(failures: ImagePasteFailure[]): string | null {
  if (failures.includes('plain-text')) return '纯文本模式不支持插入图片'
  if (failures.includes('too-large')) return '图片超过 20 MB,无法插入'
  if (failures.includes('not-image')) return '只能插入图片文件'
  return null
}
