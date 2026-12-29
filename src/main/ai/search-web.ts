import { parseHTML, DOMParser } from 'linkedom'
import { Readability } from '@mozilla/readability'
import { downloadPublicPage, publicUrl } from './public-page'
import { keywords } from './search-local'
import type { AiWebSearchStatus } from '@shared/ipc'

export interface WebSearchResult {
  title: string
  url: string
  description: string
  webKind?: 'page' | 'search-summary'
  retrievedAt?: string
}

export function extractWebText(html: string, url: string): { title: string; text: string } | null {
  const { document } = parseHTML(html)
  for (const element of document.querySelectorAll('script,style,noscript,iframe,form,nav,footer,header')) element.remove()
  const article = new Readability(document as unknown as Document, { charThreshold: 100 }).parse()
  const text = (article?.textContent || document.querySelector('main,article')?.textContent || '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n/g, '\n\n').trim()
  if (text.length < 80) return null
  return { title: article?.title || document.title || new URL(url).hostname, text }
}
export function relevantWebExcerpt(text: string, query: string, limit = 3500): string {
  if (text.length <= limit) return text
  const terms = keywords(query)
  let best = 0, score = -1
  for (let start = 0; start < text.length; start += 1000) {
    const window = text.slice(start, start + limit).toLowerCase()
    const overlap = terms.filter(term => window.includes(term)).length
    if (overlap > score) { score = overlap; best = start }
  }
  return (best ? '…\n' : '') + text.slice(best, best + limit) + (best + limit < text.length ? '\n…' : '')
}
function normalizeResultUrl(value: string): string | null {
  if (!value.trim()) return null
  try {
    let url = new URL(value, 'https://duckduckgo.com')
    if (url.searchParams.has('uddg')) url = new URL(url.searchParams.get('uddg')!)
    return publicUrl(url.href).href
  } catch { return null }
}
export function parseSearchResults(html: string, rss = false): WebSearchResult[] {
  const results: WebSearchResult[] = []
  if (rss) {
    const document = new DOMParser().parseFromString(html, 'text/xml')
    for (const item of document.querySelectorAll('item')) {
      const url = normalizeResultUrl(item.querySelector('link')?.textContent || '')
      if (url) results.push({ title: item.querySelector('title')?.textContent || url, url, description: item.querySelector('description')?.textContent || '' })
    }
  } else {
    const { document } = parseHTML(html)
    for (const item of document.querySelectorAll('.result')) {
      const link = item.querySelector('a.result__a')
      const url = normalizeResultUrl(link?.getAttribute('href') || '')
      if (url && link) results.push({ title: link.textContent || url, url, description: item.querySelector('.result__snippet')?.textContent || '' })
    }
  }
  return [...new Map(results.map(result => [result.url, result])).values()]
}
/** 过滤只碰巧命中一个普通词的结果；这只是词面相关性，不代替事实核对。 */
export function rankWebResults(results: WebSearchResult[], query: string): WebSearchResult[] {
  const generic = new Set(['定义', '概念', '解释', '介绍', '的定义', '的定', '是什么', '什么是', 'definition', 'define', 'explain', 'please'])
  const topic = query.trim().replace(/[？?。]+$/, '').trim()
    .replace(/^请问\s*/, '').replace(/^什么是\s*/, '')
    .replace(/(?:的(?:定义|概念|含义)\s*)?是什么$/, '').trim()
  if (!topic) return []
  const terms = keywords(topic).filter(term => !generic.has(term))
  if (!terms.length) terms.push(topic.toLowerCase())
  const minimum = Math.min(2, terms.length)
  const shortWord = /^[a-z0-9_]{1,3}$/
  return results.map(result => {
    const text = (result.title + ' ' + result.description).toLowerCase()
    const words = new Set(text.match(/[a-z0-9_]+/g))
    const score = terms.filter(term => shortWord.test(term) ? words.has(term) : text.includes(term)).length
    return { result, score }
  })
    .filter(item => item.score >= minimum).sort((a, b) => b.score - a.score).map(item => item.result)
}
export function webQuery(question: string): string {
  const compact = question.replace(/结合(?:我的)?(?:本地)?(?:文档|笔记)(?:内容)?/g, ' ')
    .replace(/(^|[\s，。；])(?:请(?:帮我)?|帮我)?(?:实时)?(?:联网|上网)(?:搜索|检索|查询|查找)(?:一下)?/g, '$1 ')
    .replace(/(?:请(?:帮我)?|帮我)(?:在)?(?:网络|网页)(?:上)?(?:搜索|检索|查询|查找)(?:一下)?/g, ' ')
    .replace(/\s+/g, ' ').trim()
  return (compact || question).slice(0, 1000)
}
export async function searchWeb(query: string, limit = 4, signal?: AbortSignal,
  onStatus?: (status: AiWebSearchStatus) => void): Promise<WebSearchResult[]> {
  query = webQuery(query)
  const status: AiWebSearchStatus = { state: 'empty', query, searchedAt: new Date().toISOString(), candidates: 0,
    selected: 0, pages: 0, summaries: 0, attempts: [] }
  const candidates = new Set<string>()
  let results: WebSearchResult[] = []
  for (const engine of [
    { name: 'DuckDuckGo' as const, url: 'https://html.duckduckgo.com/html/?q=' + encodeURIComponent(query), rss: false },
    { name: 'Bing' as const, url: 'https://www.bing.com/search?format=rss&mkt=en-US&setlang=en&q=' + encodeURIComponent(query), rss: true }
  ]) {
    try {
      const page = await downloadPublicPage(engine.url, signal)
      const parsed = parseSearchResults(page.body, engine.rss)
      parsed.forEach(item => candidates.add(item.url))
      results = rankWebResults(parsed, query).slice(0, Math.min(limit, 3))
      status.attempts.push({ engine: engine.name, outcome: results.length ? 'ok' : parsed.length ? 'filtered'
        : /captcha|anomaly-modal|verify.{0,30}human|验证码/i.test(page.body) ? 'error' : 'empty' })
      if (results.length) break
    } catch { signal?.throwIfAborted(); status.attempts.push({ engine: engine.name, outcome: 'error' }) }
  }
  const pages = await Promise.all(results.map(async result => {
    try {
      const page = await downloadPublicPage(result.url, signal)
      const extracted = page.contentType.includes('text/plain') ? { title: result.title, text: page.body } : extractWebText(page.body, page.url)
      if (extracted) return { title: extracted.title, url: page.url, description: relevantWebExcerpt(extracted.text, query),
        webKind: 'page' as const, retrievedAt: new Date().toISOString() }
    } catch { signal?.throwIfAborted() }
    return { ...result, webKind: 'search-summary' as const, retrievedAt: new Date().toISOString() }
  }))
  status.state = pages.length ? 'success' : status.attempts.every(attempt => attempt.outcome === 'error') ? 'unavailable' : 'empty'
  status.candidates = candidates.size; status.selected = pages.length
  status.pages = pages.filter(page => page.webKind === 'page').length; status.summaries = pages.length - status.pages
  onStatus?.(status)
  return pages
}
