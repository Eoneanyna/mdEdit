import { expect, it } from 'vitest'
import { losesReferences } from './markdown-references'

it.each(['', '!'])('删除相同文字的行内链接不能掩盖引用转行内：%s', prefix => {
  const original = `A ${prefix}[one][ref] B ${prefix}[one](/page)\n\n[ref]: /page\n`
  const inline = `A ${prefix}[one](/page) B\n\n[ref]: /page\n`
  expect(losesReferences(original, inline)).toBe(true)
})

it.each(['', '!'])('同 URL 的旧行内链接被删不能掩盖引用转行内：%s', prefix => {
  const before = `${prefix}[one][ref] [two][ref] [other](/page)\n\n[ref]: /page\n`
  const inline = `${prefix}[one](/page) [two][ref]\n\n[ref]: /page\n`
  expect(losesReferences(before, inline)).toBe(true)
  expect(losesReferences(before, '[two][ref] [other](/page)\n\n[ref]: /page\n')).toBe(false)
})
