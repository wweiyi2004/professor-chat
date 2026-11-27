import type { ApiProtocol, ChatModel, ReasoningEffort } from './types.js'

export const DEFAULT_API_BASE_URL = 'https://api.deepseek.com'
export const DEFAULT_MODEL: ChatModel = 'deepseek-flash'
export const DEFAULT_PROTOCOL: ApiProtocol = 'messages'
export const DEFAULT_REASONING_EFFORT: ReasoningEffort = 'high'

export const normalizeApiBaseUrl = (value: string): string => {
  const url = new URL(value.trim())
  if (
    (url.protocol !== 'https:' && url.protocol !== 'http:') ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error('API address must be an HTTP(S) URL without credentials, query, or hash')
  }
  return url.toString().replace(/\/+$/, '')
}

export const apiUrl = (baseUrl: string, path: string): string =>
  `${normalizeApiBaseUrl(baseUrl)}${path.startsWith('/') ? path : `/${path}`}`
