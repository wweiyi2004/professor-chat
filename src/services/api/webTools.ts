import type {
  ServerToolInput,
  ServerToolKind,
  ServerToolUseBlock,
  WebFetchToolResultBlock,
  WebSearchResult,
  WebSearchToolResultBlock,
} from './types.js'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const kinds: ServerToolKind[] = [
  'search',
  'deep_search',
  'read_link',
  'image_search',
  'deep_image_search',
]

const readKind = (value: unknown): ServerToolKind | null =>
  kinds.includes(value as ServerToolKind) ? (value as ServerToolKind) : null

const readInput = (call: Record<string, unknown>, kind: ServerToolKind): ServerToolInput | null => {
  const action = call.action
  if (!isRecord(action)) {
    return null
  }
  if (action.type === 'search') {
    return Array.isArray(action.queries) &&
      action.queries.every((query) => typeof query === 'string')
      ? { action: 'search', queries: action.queries }
      : null
  }
  if (action.type === 'find_in_page') {
    return typeof action.url === 'string' && typeof action.pattern === 'string'
      ? { action: 'find_in_page', url: action.url, pattern: action.pattern }
      : null
  }
  if (action.type === 'open_page' || action.type === 'read_link') {
    if (typeof action.url !== 'string') {
      return null
    }
    return kind === 'read_link'
      ? { action: 'read_link', url: action.url }
      : { action: 'open_page', url: action.url }
  }
  return null
}

export const readWebToolUse = (value: unknown): ServerToolUseBlock | null => {
  if (!isRecord(value) || typeof value.id !== 'string') {
    return null
  }
  const kind = readKind(value.kind)
  const input = kind ? readInput(value, kind) : null
  if (!kind || !input) {
    return null
  }
  const name =
    value.type === 'deepseek_read_url' || kind === 'read_link'
      ? 'deepseek_read_url'
      : 'deepseek_web_search'
  return { type: 'server_tool_use', id: value.id, name, input, caller: { type: 'direct' }, kind }
}

const readSources = (value: unknown): WebSearchResult[] =>
  Array.isArray(value)
    ? value.flatMap((source): WebSearchResult[] => {
        if (!isRecord(source) || typeof source.url !== 'string') {
          return []
        }
        return [
          {
            type: 'web_search_result',
            url: source.url,
            title: typeof source.title === 'string' ? source.title : source.url,
            snippet: typeof source.snippet === 'string' ? source.snippet : '',
            site_icon: typeof source.site_icon === 'string' ? source.site_icon : null,
            site_name: typeof source.site_name === 'string' ? source.site_name : null,
            encrypted_content:
              typeof source.encrypted_content === 'string' ? source.encrypted_content : '',
            page_age:
              typeof source.published_at === 'string'
                ? source.published_at
                : typeof source.page_age === 'string'
                  ? source.page_age
                  : null,
            ...(typeof source.image_url === 'string' ? { image_url: source.image_url } : {}),
          },
        ]
      })
    : []

const errorCode = (value: Record<string, unknown>) => {
  const code = isRecord(value.error) ? value.error.code : undefined
  return code === 'url_not_accessible' || code === 'url_not_allowed' ? code : 'unavailable'
}

export const readWebToolResult = (
  value: unknown
): WebSearchToolResultBlock | WebFetchToolResultBlock | null => {
  if (!isRecord(value) || typeof value.id !== 'string') {
    return null
  }
  const kind = readKind(value.kind)
  if (!kind) {
    return null
  }
  const failed = value.status === 'failed' || isRecord(value.error)
  const action = isRecord(value.action) ? value.action.type : undefined
  if (
    kind === 'search' ||
    kind === 'image_search' ||
    kind === 'deep_image_search' ||
    (kind === 'deep_search' && action === 'search')
  ) {
    return {
      type: 'web_search_tool_result',
      tool_use_id: value.id,
      kind,
      content: failed
        ? [{ type: 'web_search_tool_result_error', error_code: 'unavailable' }]
        : readSources(value.sources),
    }
  }
  const page = value.page
  if (!failed && isRecord(page) && typeof page.url === 'string') {
    return {
      type: 'web_fetch_tool_result',
      tool_use_id: value.id,
      kind,
      content: {
        type: 'web_fetch_result',
        url: page.url,
        content: {
          type: 'document',
          source: { type: 'text', media_type: 'text/plain', data: '' },
          title: typeof page.title === 'string' ? page.title : null,
        },
        published_at: typeof page.published_at === 'string' ? page.published_at : null,
      },
      ...(typeof value.signature === 'string' ? { signature: value.signature } : {}),
    }
  }
  return {
    type: 'web_fetch_tool_result',
    tool_use_id: value.id,
    kind,
    content: { type: 'web_fetch_tool_result_error', error_code: errorCode(value) },
  }
}

export const toWebToolCall = (
  use: Omit<ServerToolUseBlock, 'caller'>,
  result: WebSearchToolResultBlock | WebFetchToolResultBlock | undefined,
  protocol: 'chat-completions' | 'responses'
): Record<string, unknown> => {
  const input = use.input
  const action =
    input.action === 'search'
      ? { type: 'search', queries: input.queries }
      : input.action === 'find_in_page'
        ? { type: 'find_in_page', url: input.url, pattern: input.pattern }
        : input.action === 'read_link' && protocol === 'responses'
          ? { type: 'open_page', url: input.url }
          : { type: input.action, url: input.url }
  const failed = result
    ? result.type === 'web_search_tool_result'
      ? result.content.some((item) => item.type === 'web_search_tool_result_error')
      : result.content.type === 'web_fetch_tool_result_error'
    : false
  const searchResults = result?.type === 'web_search_tool_result' && !failed ? result.content : []
  const fetchResult =
    result?.type === 'web_fetch_tool_result' && result.content.type === 'web_fetch_result'
      ? result.content
      : undefined
  return {
    id: use.id,
    type: use.name,
    kind: use.kind,
    action,
    status: failed ? 'failed' : 'completed',
    ...(searchResults.length > 0
      ? {
          sources: searchResults.flatMap((item) =>
            item.type === 'web_search_result'
              ? [
                  {
                    type: 'url',
                    url: item.url,
                    title: item.title,
                    snippet: item.snippet,
                    site_name: item.site_name,
                    site_icon: item.site_icon,
                    published_at: item.page_age,
                  },
                ]
              : []
          ),
        }
      : {}),
    ...(fetchResult
      ? {
          page: {
            url: fetchResult.url,
            title: fetchResult.content.title,
            published_at: fetchResult.published_at,
          },
        }
      : {}),
    ...(result?.type === 'web_fetch_tool_result' && result.signature
      ? { signature: result.signature }
      : {}),
    ...(failed
      ? {
          error: {
            code:
              result?.type === 'web_fetch_tool_result' &&
              result.content.type === 'web_fetch_tool_result_error'
                ? result.content.error_code
                : 'unavailable',
          },
        }
      : {}),
  }
}
