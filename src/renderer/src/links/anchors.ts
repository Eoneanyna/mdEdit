export interface HeadingAnchor {
  element: HTMLElement
  text: string
  slug: string
}

function normalize(text: string): string {
  return text.normalize('NFC').trim().toLowerCase()
}

function slug(text: string): string {
  return normalize(text).replace(/[^\p{L}\p{N}\p{M}_\s-]/gu, '').replace(/\s+/g, '-')
}

/** 以真实标题元素为准，代码围栏中的 # 不参与编号。相同标题追加 -1、-2 等后缀。 */
export function headingsIn(root: HTMLElement): HeadingAnchor[] {
  const used = new Set<string>()
  const counts = new Map<string, number>()
  return [...root.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')].map(element => {
    const text = element.textContent?.trim() ?? ''
    const base = slug(text)
    let index = counts.get(base) ?? 0
    let id = index ? base + '-' + index : base
    while (used.has(id)) id = base + '-' + ++index
    counts.set(base, index + 1)
    used.add(id)
    return { element, text, slug: id }
  })
}

export function headingFor(headings: HeadingAnchor[], anchor: string): HeadingAnchor | undefined {
  if (!anchor) return
  const id = normalize(anchor)
  const converted = slug(id)
  return headings.find(item => item.slug === id)
    ?? headings.find(item => normalize(item.text) === id)
    ?? (converted ? headings.find(item => item.slug === converted) : undefined)
}
