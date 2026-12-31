import type { Nodes } from 'mdast'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'

export const markdownParser = unified().use(remarkParse).use(remarkGfm)

function countEntry(counts: Map<string, number>, key: string): void {
  counts.set(key, (counts.get(key) ?? 0) + 1)
}

export function markdownReferences(markdown: string) {
  const definitions = new Map<string, string>()
  const originals = new Map<string, number>()
  const inline = new Map<string, Map<string, number>>()
  const usages = new Map<string, number>()
  const labels = new Map<string, Map<string, number>>()
  const images = new Set<string>()
  const references = new Set<string>()
  function collect(node: Nodes): void {
    if (node.type === 'definition') {
      if (!definitions.has(node.identifier)) definitions.set(node.identifier, node.url)
      countEntry(originals, markdown.slice(node.position?.start.offset, node.position?.end.offset))
    }
    if (node.type === 'link' || node.type === 'image') {
      const forms = inline.get(node.url) ?? new Map<string, number>()
      countEntry(forms, markdown.slice(node.position?.start.offset, node.position?.end.offset))
      inline.set(node.url, forms)
    }
    if (node.type === 'linkReference' || node.type === 'imageReference') {
      countEntry(usages, node.identifier)
      const forms = labels.get(node.identifier) ?? new Map<string, number>()
      const raw = markdown.slice(node.position?.start.offset, node.position?.end.offset)
      const label = node.referenceType === 'shortcut' ? raw : raw.slice(0, raw.lastIndexOf('][') + 1)
      countEntry(forms, label)
      labels.set(node.identifier, forms)
    }
    if (node.type === 'image') images.add(node.url)
    if (node.type === 'imageReference') references.add(node.identifier)
    if ('children' in node) node.children.forEach(collect)
  }
  collect(markdownParser.parse(markdown))
  for (const identifier of references) {
    const url = definitions.get(identifier)
    if (url) images.add(url)
  }
  return { originals, images, inline, usages, definitions, labels }
}

export function losesReferences(original: string, next: string): boolean {
  if (!original.includes(']:')) return false
  const before = markdownReferences(original)
  const after = markdownReferences(next)
  for (const [raw, count] of before.originals) {
    if ((after.originals.get(raw) ?? 0) < count) return true
  }
  for (const [identifier, count] of before.usages) {
    const url = before.definitions.get(identifier)
    if (url === undefined || (after.usages.get(identifier) ?? 0) >= count) continue
    for (const [form, occurrences] of after.inline.get(url) ?? []) {
      if (occurrences > (before.inline.get(url)?.get(form) ?? 0)) return true
      for (const [label, uses] of before.labels.get(identifier) ?? []) {
        if (form.startsWith(label + '(') && uses > (after.labels.get(identifier)?.get(label) ?? 0)) return true
      }
    }
  }
  return false
}
