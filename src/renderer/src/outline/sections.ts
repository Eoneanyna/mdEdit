/**
 * 大纲「整节移动」的纯逻辑。
 *
 * 一个节 = 标题行 + 其后所有内容,直到下一个同级或更高级标题为止。
 * 因此移动二级标题时,它下面的三级标题、正文、表格都会被一起带走。
 * 这里只处理 Markdown 源码行,不依赖 DOM,便于独立测试。
 */

import { markdownParser } from '@shared/markdown-references'

export interface HeadingInfo {
  level: number
  text: string
  /** 标题所在的行下标 */
  line: number
}

export interface Section extends HeadingInfo {
  /** 本节结束行(不含) */
  endLine: number
}

interface SplitDocument {
  /** 正文行,末尾空行已剥离 */
  body: string[]
  /** 末尾空行,移动正文后原样拼回,保证文档仍以换行结尾 */
  tail: string
  newline: string
}

function splitDocument(markdown: string): SplitDocument {
  const lines = markdown.split(/(?<=\n)/)
  let end = lines.length
  while (end > 0 && lines[end - 1]!.trim() === '') end--
  const tail = (lines[end - 1]?.match(/\r?\n$/)?.[0] ?? '') + lines.slice(end).join('')
  return { body: lines.slice(0, end), tail, newline: markdown.match(/\r?\n/)?.[0] ?? '\n' }
}

function findHeadings(markdown: string): HeadingInfo[] {
  const headings: HeadingInfo[] = []
  for (const node of markdownParser.parse(markdown).children) {
    if (node.type !== 'heading' || !node.position) continue
    headings.push({
      level: node.depth,
      text: node.children.length
        ? markdown.slice(node.children[0].position?.start.offset, node.children.at(-1)?.position?.end.offset)
        : '',
      line: node.position.start.line - 1
    })
  }
  return headings
}

/** 解析出每个标题及其所辖的行范围 */
export function parseSections(markdown: string): Section[] {
  const { body } = splitDocument(markdown)
  const headings = findHeadings(markdown)

  return headings.map((heading, index) => {
    let endLine = body.length
    for (let next = index + 1; next < headings.length; next++) {
      if (headings[next]!.level <= heading.level) {
        endLine = headings[next]!.line
        break
      }
    }
    return { ...heading, endLine }
  })
}

/**
 * 把 fromIndex 这一节整体移动到 targetIndex 这一节之前/之后。
 * 返回新的 Markdown 源码;无法移动时(目标是自身或自己的子节)原样返回。
 */
export function moveSection(
  markdown: string,
  fromIndex: number,
  targetIndex: number,
  placement: 'before' | 'after'
): string {
  const sections = parseSections(markdown)
  const source = sections[fromIndex]
  const target = sections[targetIndex]
  if (!source || !target || fromIndex === targetIndex) return markdown

  // 目标落在源节内部说明拖进了自己的子标题,会造成结构自吞,直接拒绝
  if (target.line >= source.line && target.line < source.endLine) return markdown

  const { body, tail, newline } = splitDocument(markdown)
  const indices = body.map((_, index) => index)
  const block = indices.slice(source.line, source.endLine)
  if (block.length === 0) return markdown

  let insertLine = placement === 'before' ? target.line : target.endLine
  const remaining = [...indices.slice(0, source.line), ...indices.slice(source.endLine)]
  if (insertLine >= source.endLine) insertLine -= block.length
  else if (insertLine > source.line) return markdown

  const order = [
    ...remaining.slice(0, insertLine),
    ...block,
    ...remaining.slice(insertLine)
  ]
  const headings = new Set(sections.map(section => section.line))
  const moved = order.map((line, index) => {
    const previous = order[index - 1]
    const needsGap = index > 0 && previous + 1 !== line && headings.has(line)
      && !/^ {0,3}#{1,6}(?:\s|$)/.test(body[line]) && body[previous].trim() !== ''
    return (needsGap ? newline : '') + body[line]
  })
  while (moved.at(-1)?.trim() === '') moved.pop()
  const last = moved.pop()!.replace(/\r?\n$/, '')
  return moved.map(line => line.endsWith('\n') ? line : line + newline).join('') + last + tail
}
