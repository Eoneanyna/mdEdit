import { expect, it } from 'vitest'
import { MAX_IMAGE_BYTES, imagePasteNotice, planImagePaste } from './image-paste'

function file(type: string, size = 4, name = 'x'): File {
  return new File([new Uint8Array(size)], name, { type })
}

it('keeps images in order and rejects non-images and oversized files', () => {
  const plan = planImagePaste(
    [file('image/png'), file('text/plain'), file('image/jpeg', MAX_IMAGE_BYTES + 1), file('image/webp', 4, 'c.webp')],
    { plainText: false }
  )
  expect(plan.images.map(item => item.name)).toEqual(['x', 'c.webp'])
  expect(plan.failures).toEqual(['not-image', 'too-large'])
})

it('rejects every file in plain text mode', () => {
  const plan = planImagePaste([file('image/png')], { plainText: true })
  expect(plan.images).toEqual([])
  expect(imagePasteNotice(plan.failures)).toBe('纯文本模式不支持插入图片')
})

it('asks to save first when the document has no path', () => {
  const plan = planImagePaste([file('image/png')], { plainText: false })
  expect(plan.images).toHaveLength(1)
  expect(plan.failures).toEqual([])
})

it('reports the size limit and non-image rejection', () => {
  expect(imagePasteNotice(['too-large'])).toBe('图片超过 20 MB,无法插入')
  expect(imagePasteNotice(['not-image'])).toBe('只能插入图片文件')
  expect(imagePasteNotice([])).toBeNull()
})
