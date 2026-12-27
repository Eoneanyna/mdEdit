export interface DocumentPreview {
  path: string
  relativePath: string
  kind: 'markdown' | 'text'
  content: string
  anchor: string
}

export function isWebLink(href: string): boolean {
  return typeof href === 'string' && /^(?:https?:\/\/|mailto:)/i.test(href)
}

export function isRelativeLink(href: string): boolean {
  const value = href.trim()
  return !!value && !/^(?:[a-z][\w+.-]*:|[\\/])/i.test(value)
}

/** 先按未转义的 #、? 切分，避免把文件名中的 %23 误当作标题锚点。 */
export function splitRelativeLink(href: string): { path: string; anchor: string } {
  if (typeof href !== 'string' || href.length > 4096 || !isRelativeLink(href)) throw new Error('仅支持工作区内的相对链接')
  const value = href.trim()
  const hash = value.indexOf('#')
  const rawPath = (hash < 0 ? value : value.slice(0, hash)).split('?')[0]
  let path: string, anchor: string
  try {
    path = decodeURIComponent(rawPath).replace(/\\/g, '/')
    anchor = hash < 0 ? '' : decodeURIComponent(value.slice(hash + 1)).trim()
  } catch {
    throw new Error('链接中的路径或标题编码不完整')
  }
  if (/[\0-\x1f:]/.test(path) || path.startsWith('/') || (!path && hash < 0)) {
    throw new Error('仅支持工作区内的相对链接')
  }
  return { path, anchor }
}
