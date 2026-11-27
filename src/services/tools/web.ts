import type {
  ServerToolUseBlock,
  WebFetchToolResultBlock,
  WebSearchResult,
  WebSearchToolResultBlock,
} from '../api/types.js'
import { readJson, readResponseBytes, webUrl } from './http.js'

const searchResponseLimit = 2 * 1024 * 1024
const pageResponseLimit = 4 * 1024 * 1024

export type WebToolTransport = {
  search(input: { queries: string[] }, signal: AbortSignal): Promise<Response>
  read(url: string, signal: AbortSignal): Promise<Response>
}

export type WebSearchIntent = {
  id: string
  queries: string[]
  maxResults?: number
}

export type WebSearchResultPair = {
  use: ServerToolUseBlock
  result: WebSearchToolResultBlock
}

export type WebPageIntent = {
  id: string
  url: string
}

export type WebPageResultPair = {
  use: ServerToolUseBlock
  result: WebFetchToolResultBlock
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const searchUse = (intent: WebSearchIntent, queries: string[]): ServerToolUseBlock => ({
  type: 'server_tool_use',
  id: intent.id,
  name: 'deepseek_web_search',
  input: { action: 'search', queries },
  caller: { type: 'direct' },
  kind: 'search',
})

const readSources = (payload: unknown, maxResults: number): WebSearchResult[] => {
  const values = Array.isArray(payload)
    ? payload
    : isRecord(payload) && Array.isArray(payload.results)
      ? payload.results
      : null
  if (!values) {
    throw new Error('Search service returned an invalid result list')
  }
  const seen = new Set<string>()
  const sources: WebSearchResult[] = []
  for (const value of values) {
    if (!isRecord(value) || typeof value.url !== 'string') {
      continue
    }
    let url: string
    try {
      url = webUrl(value.url)
    } catch {
      continue
    }
    if (seen.has(url)) {
      continue
    }
    seen.add(url)
    sources.push({
      type: 'web_search_result',
      title: typeof value.title === 'string' && value.title.trim() ? value.title : url,
      url,
      snippet: typeof value.snippet === 'string' ? value.snippet : '',
      site_icon: typeof value.site_icon === 'string' ? value.site_icon : null,
      site_name: typeof value.site_name === 'string' ? value.site_name : new URL(url).hostname,
      encrypted_content: '',
      page_age:
        typeof value.page_age === 'string'
          ? value.page_age
          : typeof value.published_at === 'string'
            ? value.published_at
            : null,
    })
    if (sources.length >= maxResults) {
      break
    }
  }
  return sources
}

export const runWebSearch = async (
  transport: WebToolTransport,
  intent: WebSearchIntent,
  signal: AbortSignal
): Promise<WebSearchResultPair> => {
  const queries = intent.queries.map((query) => query.trim()).filter(Boolean)
  if (!intent.id || queries.length === 0) {
    throw new Error('Search requires an id and at least one query')
  }
  const maxResults = Math.min(20, Math.max(1, intent.maxResults ?? 8))
  const response = await transport.search({ queries }, signal)
  const payload = await readJson(response, searchResponseLimit, signal)
  return {
    use: searchUse(intent, queries),
    result: {
      type: 'web_search_tool_result',
      tool_use_id: intent.id,
      kind: 'search',
      content: readSources(payload, maxResults),
    },
  }
}

const decodeEntities = (raw: string): string =>
  raw
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, value: string) => {
      const code = Number(value)
      return Number.isSafeInteger(code) && code > 0 ? String.fromCodePoint(code) : ''
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, value: string) => {
      const code = Number.parseInt(value, 16)
      return Number.isSafeInteger(code) && code > 0 ? String.fromCodePoint(code) : ''
    })
    .replace(/&amp;/g, '&')

const htmlText = (html: string): { title: string | null; text: string } => {
  const title = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]
  const text = decodeEntities(
    html
      .replace(/<(script|style|noscript|svg|title)\b[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(
        /<\/?(?:address|article|aside|blockquote|br|dd|div|dl|dt|figcaption|figure|footer|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|table|tbody|td|th|thead|tr|ul)\b[^>]*>/gi,
        '\n'
      )
      .replace(/<[^>]+>/g, ' ')
  )
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
  return { title: title ? decodeEntities(title).trim() || null : null, text }
}

export const readWebPage = async (
  transport: WebToolTransport,
  intent: WebPageIntent,
  signal: AbortSignal
): Promise<WebPageResultPair> => {
  if (!intent.id) {
    throw new Error('Page reading requires an id')
  }
  const url = webUrl(intent.url)
  const response = await transport.read(url, signal)
  if (response.url) {
    webUrl(response.url)
  }
  const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  if (
    contentType &&
    contentType !== 'text/html' &&
    contentType !== 'application/xhtml+xml' &&
    contentType !== 'text/plain'
  ) {
    await response.body?.cancel().catch(() => {})
    throw new Error('Page reader only accepts HTML or plain text')
  }
  const raw = new TextDecoder().decode(await readResponseBytes(response, pageResponseLimit, signal))
  const page = contentType === 'text/plain' ? { title: null, text: raw.trim() } : htmlText(raw)
  return {
    use: {
      type: 'server_tool_use',
      id: intent.id,
      name: 'deepseek_read_url',
      input: { action: 'read_link', url },
      caller: { type: 'direct' },
      kind: 'read_link',
    },
    result: {
      type: 'web_fetch_tool_result',
      tool_use_id: intent.id,
      kind: 'read_link',
      content: {
        type: 'web_fetch_result',
        url: response.url || url,
        content: {
          type: 'document',
          title: page.title,
          source: { type: 'text', media_type: 'text/plain', data: page.text },
        },
        published_at: null,
      },
    },
  }
}
