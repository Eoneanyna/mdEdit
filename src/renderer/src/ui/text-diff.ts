export interface Difference {
  kind: 'same' | 'remove' | 'add'
  text: string
}

/** 首尾相同内容线性跳过。仅对小片段求最长公共子序列，避免大文档占用二次方空间。 */
function compare(before: string[], after: string[]): Difference[] {
  const parts: Difference[] = []
  function emit(kind: Difference['kind'], text: string): void {
    const last = parts.at(-1)
    if (!text) return
    if (last?.kind === kind) last.text += text
    else parts.push({ kind, text })
  }
  let i = 0, j = 0, left = before.length, right = after.length
  while (i < left && j < right && before[i] === after[j]) { i++; j++ }
  emit('same', before.slice(0, i).join(''))
  while (left > i && right > j && before[left - 1] === after[right - 1]) { left--; right-- }
  const width = right - j + 1
  const start = i
  const cells = (left - i + 1) * width
  if (i === left || j === right || cells > 300_000) {
    emit('remove', before.slice(i, left).join(''))
    emit('add', after.slice(j, right).join(''))
  } else {
    const grid = new Uint32Array(cells)
    const at = (a: number, b: number): number => (a - start) * width + b - start
    for (let a = left - 1; a >= i; a--) {
      for (let b = right - 1; b >= j; b--) {
        grid[at(a, b)] = before[a] === after[b] ? 1 + grid[at(a + 1, b + 1)]
          : Math.max(grid[at(a + 1, b)], grid[at(a, b + 1)])
      }
    }
    while (i < left || j < right) {
      if (i < left && j < right && before[i] === after[j]) { emit('same', before[i++]); j++ }
      else if (j === right || (i < left && grid[at(i + 1, j)] >= grid[at(i, j + 1)])) emit('remove', before[i++])
      else emit('add', after[j++])
    }
  }
  emit('same', before.slice(left).join(''))
  return parts
}

export function lineDiff(before: string, after: string): Difference[] {
  return compare(before.split(/(?<=\n)/), after.split(/(?<=\n)/))
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
export function inlineDiff(before: string, after: string): Difference[] {
  const split = (text: string) => Array.from(graphemes.segment(text), item => item.segment)
  return compare(split(before), split(after))
}

export function renderDiff(parts: Difference[], container: HTMLElement): void {
  container.replaceChildren(...parts.map(({ kind, text }) => {
    const element = document.createElement(kind === 'same' ? 'span' : kind === 'add' ? 'ins' : 'del')
    element.textContent = text
    return element
  }))
}
