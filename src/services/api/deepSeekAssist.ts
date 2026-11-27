import { DEFAULT_API_BASE_URL, DEFAULT_MODEL } from './config.js'
import { streamCompletion } from './completion.js'
import type {
  CreateMessageRequest,
  DeepSeekConfig,
  MessageStreamEvent,
  ReasoningEffort,
} from './types.js'

type AssistantWork = { prompt: string; thinking: boolean; search: boolean; effort: ReasoningEffort }
type Completion = (
  config: DeepSeekConfig,
  body: CreateMessageRequest,
  signal: AbortSignal
) => AsyncIterable<MessageStreamEvent>

export function safeDeepSeekUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  try {
    const url = new URL(value)
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password
      ? url.href
      : undefined
  } catch {
    return undefined
  }
}

export async function requestDeepSeekNotes(
  work: AssistantWork,
  signal: AbortSignal,
  stream: Completion = streamCompletion
) {
  const model = work.thinking ? 'deepseek-v4-pro' : DEFAULT_MODEL
  const events = stream(
    { baseUrl: DEFAULT_API_BASE_URL, protocol: 'messages', reasoningEffort: work.effort },
    {
      model,
      system:
        'Provide concise research notes that help another assistant answer this question. For web research, use the search tool and include sources. Clearly distinguish evidence from assumptions.',
      messages: [{ role: 'user', content: work.prompt }],
      thinking: { type: work.thinking ? 'enabled' : 'disabled' },
      safety_check: { level: 'high' },
      tools: work.search ? [{ type: 'deepseek_web_search', name: 'deepseek_web_search' }] : [],
    },
    signal
  )
  let text = ''
  const sources = new Map<string, { url: string; title: string; snippet: string }>()
  const addSource = (value: { url: string; title: string | null; snippet?: string }) => {
    const url = safeDeepSeekUrl(value.url)
    if (url && sources.size < 12 && !sources.has(url)) {
      sources.set(url, {
        url,
        title: (value.title ?? '').slice(0, 180),
        snippet: (value.snippet ?? '').slice(0, 400),
      })
    }
  }
  for await (const event of events) {
    signal.throwIfAborted()
    if (event.type === 'content_block_start') {
      const block = event.content_block
      if (block.type === 'text') {
        text = (text + block.text).slice(0, 12000)
        for (const item of block.citations ?? []) {
          addSource({ ...item, snippet: item.cited_text })
        }
      }
      if (block.type === 'web_search_tool_result') {
        for (const item of block.content) {
          if (item.type === 'web_search_result') {
            addSource(item)
          }
        }
      }
    }
    if (event.type === 'content_block_delta') {
      if (event.delta.type === 'text_delta') {
        text = (text + event.delta.text).slice(0, 12000)
      }
      if (event.delta.type === 'citations_delta') {
        const citation = event.delta.citation
        addSource({ ...citation, snippet: citation.cited_text })
      }
    }
  }
  if (!text.trim() && !sources.size) {
    throw new Error('DeepSeek did not return auxiliary notes')
  }
  return { text: text.trim(), sources: [...sources.values()] }
}
