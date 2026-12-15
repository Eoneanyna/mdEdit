import type { Root, RootContent, Table } from 'mdast'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'

export interface TableBlock {
  start: number
  end: number
  source: string
  signature: string
}

const parser = unified().use(remarkParse).use(remarkGfm)

function sanitizeAst(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeAst)
  if (!value || typeof value !== 'object') return value

  const result: Record<string, unknown> = {}
  for (const key of Object.keys(value).sort()) {
    if (key === 'position') continue
    const field = (value as Record<string, unknown>)[key]
    if (field !== undefined) result[key] = sanitizeAst(field)
  }
  return result
}

function tablesOf(markdown: string): Array<{ node: Table; start: number; end: number }> {
  const tree = parser.parse(markdown) as Root
  const tables: Array<{ node: Table; start: number; end: number }> = []
  for (const child of tree.children as RootContent[]) {
    if (child.type !== 'table' || !child.position) continue
    const start = child.position.start.offset
    const end = child.position.end.offset
    if (start === undefined || end === undefined) continue
    tables.push({ node: child, start, end })
  }
  return tables
}

export function extractTableBlocks(markdown: string): TableBlock[] {
  return tablesOf(markdown).map(({ node, start, end }) => ({
    start,
    end,
    source: markdown.slice(start, end),
    signature: JSON.stringify(sanitizeAst(node))
  }))
}

export function preserveOriginalTables(original: readonly TableBlock[], serialized: string): string {
  if (original.length === 0 || !serialized.includes('|')) return serialized

  const queues = new Map<string, TableBlock[]>()
  for (const block of original) {
    const queue = queues.get(block.signature)
    if (queue) queue.push(block)
    else queues.set(block.signature, [block])
  }

  const serializedTables = tablesOf(serialized)
  if (serializedTables.length === 0) return serialized

  let output = ''
  let cursor = 0
  for (const table of serializedTables) {
    const signature = JSON.stringify(sanitizeAst(table.node))
    const originalTable = queues.get(signature)?.shift()
    output += serialized.slice(cursor, table.start)
    output += originalTable ? originalTable.source : serialized.slice(table.start, table.end)
    cursor = table.end
  }
  output += serialized.slice(cursor)
  return output
}
