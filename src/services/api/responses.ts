import type {
  MessageStreamEvent,
  MessageUsage,
  OutputBlockStart,
  StopReason,
  TextCitation,
} from './types.js'
import { readWebToolResult, readWebToolUse } from './webTools.js'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const readUsage = (value: unknown): MessageUsage | undefined => {
  if (
    !isRecord(value) ||
    typeof value.input_tokens !== 'number' ||
    typeof value.output_tokens !== 'number'
  ) {
    return undefined
  }
  const details = value.input_tokens_details
  const cached =
    isRecord(details) && typeof details.cached_tokens === 'number' ? details.cached_tokens : 0
  const tools = isRecord(value.server_tool_use) ? value.server_tool_use : undefined
  return {
    input_tokens: Math.max(0, value.input_tokens - cached),
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: cached,
    output_tokens: value.output_tokens,
    ...(tools
      ? {
          server_tool_use: {
            web_search_requests: typeof tools.tool_search === 'number' ? tools.tool_search : 0,
            tool_search: typeof tools.tool_search === 'number' ? tools.tool_search : 0,
          },
        }
      : {}),
  }
}

const readCitation = (value: unknown, text: string): TextCitation | null => {
  if (!isRecord(value) || value.type !== 'url_citation' || !isRecord(value.url_citation)) {
    return null
  }
  const citation = value.url_citation
  if (typeof citation.url !== 'string') {
    return null
  }
  const start = typeof citation.start_index === 'number' ? citation.start_index : 0
  const end = typeof citation.end_index === 'number' ? citation.end_index : Array.from(text).length
  return {
    type: 'web_search_result_location',
    url: citation.url,
    title: typeof citation.title === 'string' && citation.title ? citation.title : null,
    encrypted_index: '',
    cited_text: Array.from(text).slice(start, end).join('').trim(),
  }
}

export class ResponsesDecoder {
  private started = false
  private finished = false
  private nextIndex = 0
  private active: { key: number; index: number; kind: 'thinking' | 'text' } | null = null
  private readonly reasoningEventTypes = new Map<number, string>()
  private readonly texts = new Map<number, string>()
  private readonly calls = new Map<number, Record<string, unknown>>()
  private readonly completedCalls = new Set<number>()

  push(value: unknown): MessageStreamEvent[] {
    if (!isRecord(value) || typeof value.type !== 'string' || this.finished) {
      return []
    }
    const events: MessageStreamEvent[] = []
    const response = isRecord(value.response) ? value.response : undefined
    if (!this.started && (value.type === 'response.created' || response)) {
      this.started = true
      events.push({
        type: 'message_start',
        message: {
          id: typeof response?.id === 'string' ? response.id : '',
          model: typeof response?.model === 'string' ? response.model : '',
          usage: readUsage(response?.usage),
        },
      })
    }
    const outputIndex = typeof value.output_index === 'number' ? value.output_index : 0
    switch (value.type) {
      case 'response.reasoning_text.delta':
      case 'response.reasoning_summary_text.delta': {
        const selected = this.reasoningEventTypes.get(outputIndex)
        if (selected && selected !== value.type) {
          break
        }
        if (typeof value.delta === 'string' && value.delta) {
          this.reasoningEventTypes.set(outputIndex, value.type)
          this.openBlock(events, outputIndex, 'thinking', {
            type: 'thinking',
            thinking: '',
            signature: '',
          })
          events.push({
            type: 'content_block_delta',
            index: this.active?.index ?? 0,
            delta: { type: 'thinking_delta', thinking: value.delta },
          })
        }
        break
      }
      case 'response.output_text.delta':
        if (typeof value.delta === 'string' && value.delta) {
          this.openBlock(events, outputIndex, 'text', { type: 'text', text: '', citations: [] })
          this.texts.set(outputIndex, (this.texts.get(outputIndex) ?? '') + value.delta)
          events.push({
            type: 'content_block_delta',
            index: this.active?.index ?? 0,
            delta: { type: 'text_delta', text: value.delta },
          })
        }
        break
      case 'response.output_text.annotation.added': {
        const citation = readCitation(value.annotation, this.texts.get(outputIndex) ?? '')
        if (citation && this.active?.kind === 'text') {
          events.push({
            type: 'content_block_delta',
            index: this.active.index,
            delta: { type: 'citations_delta', citation },
          })
        }
        break
      }
      case 'response.output_item.added':
        this.readCallStart(events, outputIndex, value.item)
        break
      case 'response.output_item.done':
        if (isRecord(value.item) && value.item.type === 'web_search_call') {
          this.readCallDone(events, outputIndex, value.item)
        } else if (this.active?.key === outputIndex) {
          this.closeActive(events)
        }
        break
      case 'response.content_part.done':
        if (this.active?.key === outputIndex) {
          this.closeActive(events)
        }
        break
      case 'response.failed': {
        const message =
          isRecord(response?.error) && typeof response.error.message === 'string'
            ? response.error.message
            : 'DeepSeek response failed'
        throw new Error(message)
      }
      case 'response.completed':
      case 'response.incomplete': {
        this.closeActive(events)
        const reason = isRecord(response?.incomplete_details)
          ? response.incomplete_details.reason
          : undefined
        const stopReason: StopReason =
          value.type === 'response.completed'
            ? 'end_turn'
            : reason === 'content_filter'
              ? 'refusal'
              : 'max_tokens'
        events.push({
          type: 'message_delta',
          delta: {
            stop_reason: stopReason,
            stop_sequence: null,
            ...(typeof response?.title === 'string' ? { title: response.title } : {}),
          },
          usage: readUsage(response?.usage),
        })
        events.push({ type: 'message_stop' })
        this.finished = true
        break
      }
      default:
        break
    }
    return events
  }

  private openBlock(
    events: MessageStreamEvent[],
    key: number,
    kind: 'thinking' | 'text',
    block: OutputBlockStart
  ) {
    if (this.active?.key === key && this.active.kind === kind) {
      return
    }
    this.closeActive(events)
    const index = this.nextIndex++
    this.active = { key, index, kind }
    events.push({ type: 'content_block_start', index, content_block: block })
  }

  private closeActive(events: MessageStreamEvent[]) {
    if (this.active) {
      events.push({ type: 'content_block_stop', index: this.active.index })
      this.active = null
    }
  }

  private emitAtomicBlock(events: MessageStreamEvent[], block: OutputBlockStart) {
    this.closeActive(events)
    const index = this.nextIndex++
    events.push(
      { type: 'content_block_start', index, content_block: block },
      { type: 'content_block_stop', index }
    )
  }

  private readCallStart(events: MessageStreamEvent[], outputIndex: number, value: unknown) {
    if (!isRecord(value) || value.type !== 'web_search_call') {
      return
    }
    this.calls.set(outputIndex, { ...this.calls.get(outputIndex), ...value })
    const block = readWebToolUse(value)
    if (block) {
      this.emitAtomicBlock(events, block)
    }
  }

  private readCallDone(events: MessageStreamEvent[], outputIndex: number, value: unknown) {
    if (this.completedCalls.has(outputIndex) || !isRecord(value)) {
      return
    }
    const call = { ...this.calls.get(outputIndex), ...value }
    this.calls.set(outputIndex, call)
    const block = readWebToolResult(call)
    if (block) {
      this.emitAtomicBlock(events, block)
      this.completedCalls.add(outputIndex)
    }
  }
}
