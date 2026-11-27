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
  if (!isRecord(value)) {
    return undefined
  }
  const input = value.prompt_tokens
  const output = value.completion_tokens
  if (typeof input !== 'number' || typeof output !== 'number') {
    return undefined
  }
  const details = value.prompt_tokens_details
  const cached =
    isRecord(details) && typeof details.cached_tokens === 'number'
      ? details.cached_tokens
      : typeof value.prompt_cache_hit_tokens === 'number'
        ? value.prompt_cache_hit_tokens
        : 0
  const tools = isRecord(value.server_tool_use) ? value.server_tool_use : undefined
  return {
    input_tokens: Math.max(0, input - cached),
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: cached,
    output_tokens: output,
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

const stopReason = (value: unknown): StopReason => {
  switch (value) {
    case 'length':
      return 'max_tokens'
    case 'content_filter':
      return 'refusal'
    case 'tool_calls':
      return 'tool_use'
    default:
      return 'end_turn'
  }
}

const readAnnotations = (value: unknown, text: string): TextCitation[] => {
  if (!Array.isArray(value)) {
    return []
  }
  const characters = Array.from(text)
  return value.flatMap((annotation): TextCitation[] => {
    if (
      !isRecord(annotation) ||
      annotation.type !== 'url_citation' ||
      !isRecord(annotation.url_citation)
    ) {
      return []
    }
    const citation = annotation.url_citation
    if (
      typeof citation.url !== 'string' ||
      typeof citation.start_index !== 'number' ||
      typeof citation.end_index !== 'number'
    ) {
      return []
    }
    return [
      {
        type: 'web_search_result_location',
        url: citation.url,
        title: typeof citation.title === 'string' && citation.title ? citation.title : null,
        encrypted_index: '',
        cited_text: characters.slice(citation.start_index, citation.end_index).join('').trim(),
      },
    ]
  })
}

export class ChatCompletionDecoder {
  private started = false
  private finished = false
  private nextIndex = 0
  private active: { index: number; kind: 'thinking' | 'text' } | null = null
  private text = ''
  private readonly calls = new Map<string, Record<string, unknown>>()
  private readonly completedCalls = new Set<string>()

  push(value: unknown): MessageStreamEvent[] {
    if (!isRecord(value)) {
      return []
    }
    if (isRecord(value.error) && typeof value.error.message === 'string') {
      throw new Error(value.error.message)
    }
    if (this.finished) {
      return []
    }
    const events: MessageStreamEvent[] = []
    if (!this.started) {
      this.started = true
      events.push({
        type: 'message_start',
        message: {
          id: typeof value.id === 'string' ? value.id : '',
          model: typeof value.model === 'string' ? value.model : '',
          usage: readUsage(value.usage),
        },
      })
    }
    const choice =
      Array.isArray(value.choices) && isRecord(value.choices[0]) ? value.choices[0] : null
    if (!choice) {
      return events
    }
    const delta = isRecord(choice.delta) ? choice.delta : {}
    if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
      this.openBlock(events, 'thinking', { type: 'thinking', thinking: '', signature: '' })
      events.push({
        type: 'content_block_delta',
        index: this.active?.index ?? 0,
        delta: { type: 'thinking_delta', thinking: delta.reasoning_content },
      })
    }
    if (typeof delta.content === 'string' && delta.content) {
      this.openBlock(events, 'text', { type: 'text', text: '', citations: [] })
      this.text += delta.content
      events.push({
        type: 'content_block_delta',
        index: this.active?.index ?? 0,
        delta: { type: 'text_delta', text: delta.content },
      })
    }
    this.readServerToolEvent(events, choice.server_tool_event)
    if (this.active?.kind === 'text') {
      for (const citation of readAnnotations(delta.annotations, this.text)) {
        events.push({
          type: 'content_block_delta',
          index: this.active.index,
          delta: { type: 'citations_delta', citation },
        })
      }
    }
    this.readFinalServerTools(events, delta.server_tool_calls)
    if (choice.finish_reason !== null && choice.finish_reason !== undefined) {
      if (
        choice.finish_reason === 'insufficient_system_resource' ||
        choice.finish_reason === 'aborted'
      ) {
        throw new Error(`DeepSeek generation ended: ${String(choice.finish_reason)}`)
      }
      this.closeActive(events)
      events.push({
        type: 'message_delta',
        delta: {
          stop_reason: stopReason(choice.finish_reason),
          stop_sequence: null,
          ...(typeof delta.title === 'string' ? { title: delta.title } : {}),
        },
        usage: readUsage(value.usage),
      })
      events.push({ type: 'message_stop' })
      this.finished = true
    }
    return events
  }

  private openBlock(
    events: MessageStreamEvent[],
    kind: 'thinking' | 'text',
    block: OutputBlockStart
  ) {
    if (this.active?.kind === kind) {
      return
    }
    this.closeActive(events)
    const index = this.nextIndex++
    this.active = { index, kind }
    events.push({ type: 'content_block_start', index, content_block: block })
  }

  private closeActive(events: MessageStreamEvent[]) {
    if (this.active) {
      events.push({ type: 'content_block_stop', index: this.active.index })
      this.active = null
    }
  }

  private emitAtomicBlock(events: MessageStreamEvent[], block: OutputBlockStart) {
    const index = this.nextIndex++
    events.push(
      { type: 'content_block_start', index, content_block: block },
      { type: 'content_block_stop', index }
    )
  }

  private readServerToolEvent(events: MessageStreamEvent[], value: unknown) {
    if (!isRecord(value)) {
      return
    }
    if (value.type === 'step_reasoning_done' && this.active?.kind === 'thinking') {
      this.closeActive(events)
      return
    }
    if (!isRecord(value.call) || typeof value.call.id !== 'string') {
      return
    }
    const id = value.call.id
    const merged = { ...this.calls.get(id), ...value.call }
    this.calls.set(id, merged)
    if (value.type === 'call_started') {
      const block = readWebToolUse(merged)
      if (block) {
        this.closeActive(events)
        this.emitAtomicBlock(events, block)
      }
    } else if (value.type === 'call_completed' && merged.kind !== 'read_link') {
      this.emitResult(events, merged)
    }
  }

  private readFinalServerTools(events: MessageStreamEvent[], value: unknown) {
    if (!Array.isArray(value)) {
      return
    }
    for (const step of value) {
      if (!isRecord(step) || !Array.isArray(step.calls)) {
        continue
      }
      for (const call of step.calls) {
        if (!isRecord(call) || typeof call.id !== 'string') {
          continue
        }
        const merged = { ...this.calls.get(call.id), ...call }
        this.calls.set(call.id, merged)
        if (!this.completedCalls.has(call.id)) {
          const use = readWebToolUse(merged)
          if (use) {
            this.closeActive(events)
            this.emitAtomicBlock(events, use)
          }
          this.emitResult(events, merged)
        }
      }
    }
  }

  private emitResult(events: MessageStreamEvent[], call: Record<string, unknown>) {
    const id = call.id
    if (typeof id !== 'string' || this.completedCalls.has(id)) {
      return
    }
    const result = readWebToolResult(call)
    if (result) {
      this.closeActive(events)
      this.emitAtomicBlock(events, result)
      this.completedCalls.add(id)
    }
  }
}
