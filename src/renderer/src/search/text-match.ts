export interface TextMatch {
  from: number
  to: number
}

export function findTextMatches(text: string, query: string): TextMatch[] {
  if (!query) return []
  const needle = query.toLowerCase()
  const haystack = text.toLowerCase()
  const matches: TextMatch[] = []

  let at = haystack.indexOf(needle)
  while (at !== -1) {
    matches.push({ from: at, to: at + query.length })
    at = haystack.indexOf(needle, at + needle.length)
  }

  return matches
}
