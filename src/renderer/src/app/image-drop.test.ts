import { afterEach, expect, it, vi } from 'vitest'
import type { RendererApi } from '@shared/ipc'
import type { EditorHandle } from '../editor/editor'
import { bindImagePaste } from './image-drop'

function png(name = 'a.png'): File {
  return new File([new Uint8Array([1, 2, 3])], name, { type: 'image/png' })
}

function editor(): EditorHandle {
  return {
    getMode: () => 'markdown',
    getSelection: () => ({ text: '', from: 1, to: 1 }),
    insertImageAt: vi.fn(() => ({ ok: true, next: 2 }))
  } as unknown as EditorHandle
}

afterEach(() => document.body.replaceChildren())

it('re-reads the document path after saving an unsaved document, then writes the image', async () => {
  let path: string | null = null
  let owner: string | null = null
  const saveImage = vi.fn(async () => ({
    ok: true as const,
    value: { relativePath: 'assets/a.png', absolutePath: 'D:/notes/assets/a.png', size: 3 }
  }))
  window.api = { saveImage } as unknown as RendererApi
  const host = document.createElement('div')
  document.body.appendChild(host)
  const target = editor()
  const notify = vi.fn()

  bindImagePaste({
    editor: target,
    host,
    notify,
    documentPath: () => path,
    activeId: () => owner,
    ensureSaved: async () => {
      owner = 'first'
      path = 'D:/notes/a.md'
      return true
    },
    afterInsert: () => {}
  })

  paste(host, [png()])

  await vi.waitFor(() => expect(saveImage).toHaveBeenCalled())
  expect(saveImage).toHaveBeenCalledWith('D:/notes/a.md', expect.any(Uint8Array), 'image/png', expect.any(Number))
  expect(target.insertImageAt).toHaveBeenCalledWith('assets/a.png', 1)
})

it('writes nothing when the user cancels saving an unsaved document', async () => {
  const saveImage = vi.fn()
  window.api = { saveImage } as unknown as RendererApi
  const host = document.createElement('div')
  document.body.appendChild(host)
  const target = editor()
  const notify = vi.fn()

  bindImagePaste({
    editor: target,
    host,
    notify,
    documentPath: () => null,
    ensureSaved: async () => false,
    afterInsert: () => {}
  })

  paste(host, [png()])

  await vi.waitFor(() => expect(notify).toHaveBeenCalledWith('请先保存文档,再插入图片'))
  expect(saveImage).not.toHaveBeenCalled()
  expect(target.insertImageAt).not.toHaveBeenCalled()
})

function paste(host: HTMLElement, files: File[]): void {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: { files } })
  host.dispatchEvent(event)
}
