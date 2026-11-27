import type { ApiProtocol } from './types.js'

const TOOL_NAME = 'generate_image'
const description =
  'Create one image and show it in the conversation. Call only when the user asks to create or draw an image. Describe the desired visual in the prompt.'
const parameters = {
  type: 'object',
  properties: { prompt: { type: 'string', description: 'A complete visual description.' } },
  required: ['prompt'],
}
type RecordData = Record<string, unknown>
const record = (value: unknown): RecordData | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as RecordData)
    : undefined
const records = (value: unknown): RecordData[] =>
  Array.isArray(value)
    ? value.flatMap((item) => {
        const r = record(item)
        return r ? [r] : []
      })
    : []
const text = (value: unknown) => (typeof value === 'string' ? value : '')
const indexOf = (value: unknown) =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0
function parseArguments(raw: string): RecordData {
  try {
    return record(JSON.parse(raw)) ?? {}
  } catch {
    return {}
  }
}
type Call = { id: string; name: string; arguments: RecordData }
type Output = { ok: boolean; assetId?: string; error?: string }
type Block = { wire: RecordData; json: string }
export type ImageToolRound = {
  observe?: (frame: unknown) => void
  continuation?: RecordData[]
}

export function imageToolPayload(
  protocol: ApiProtocol,
  payload: RecordData,
  round?: ImageToolRound
) {
  if (!round) {
    return payload
  }
  const tool = { name: TOOL_NAME, description, parameters }
  const oldTools = records(payload.tools)
  const followup = round.continuation
  if (protocol === 'gemini') {
    return {
      ...payload,
      tools: [...oldTools, { functionDeclarations: [tool] }],
      ...(followup
        ? {
            contents: [...records(payload.contents), ...followup],
            toolConfig: { functionCallingConfig: { mode: 'NONE' } },
          }
        : {}),
    }
  }
  if (protocol === 'responses') {
    return {
      ...payload,
      tools: [...oldTools, { type: 'function', ...tool }],
      ...(payload.store === false && payload.reasoning
        ? { include: ['reasoning.encrypted_content'] }
        : {}),
      ...(followup ? { input: [...records(payload.input), ...followup], tool_choice: 'none' } : {}),
    }
  }
  if (protocol === 'chat-completions') {
    return {
      ...payload,
      tools: [...oldTools, { type: 'function', function: tool }],
      ...(followup
        ? { messages: [...records(payload.messages), ...followup], tool_choice: 'none' }
        : {}),
    }
  }
  return {
    ...payload,
    tools: [...oldTools, { name: TOOL_NAME, description, input_schema: parameters }],
    // The continuation should explain the result. Avoid another tool call and keep prior signed thinking blocks.
    ...(followup
      ? { messages: [...records(payload.messages), ...followup], tool_choice: { type: 'none' } }
      : {}),
  }
}

/** Records only the current assistant turn for the provider's native tool-result exchange. */
export class ImageToolCapture {
  private readonly blocks = new Map<number, Block>()
  private readonly chatCalls = new Map<number, { id: string; name: string; args: string }>()
  private readonly responseItems = new Map<number, RecordData>()
  private responseOutput?: RecordData[]
  private readonly geminiParts: RecordData[] = []
  private chatText = ''
  private chatReasoning = ''
  private endedWithCalls = false

  constructor(readonly protocol: ApiProtocol) {}

  observe = (value: unknown) => {
    const frame = record(value)
    if (!frame) {
      return
    }
    switch (this.protocol) {
      case 'chat-completions':
        this.observeChat(frame)
        break
      case 'responses':
        this.observeResponses(frame)
        break
      case 'gemini':
        this.observeGemini(frame)
        break
      default:
        this.observeMessages(frame)
    }
  }

  private observeChat(frame: RecordData) {
    const choice = records(frame.choices)[0]
    if (!choice) {
      return
    }
    if (choice.finish_reason === 'tool_calls') {
      this.endedWithCalls = true
    }
    const delta = record(choice.delta)
    if (!delta) {
      return
    }
    this.chatText += text(delta.content)
    this.chatReasoning += text(delta.reasoning_content)
    for (const value of records(delta.tool_calls)) {
      const index = indexOf(value.index)
      const call = this.chatCalls.get(index) ?? { id: '', name: '', args: '' }
      const input = record(value.function)
      call.id ||= text(value.id)
      call.name += text(input?.name)
      call.args += text(input?.arguments)
      this.chatCalls.set(index, call)
    }
  }

  private observeResponses(frame: RecordData) {
    if (frame.type === 'response.output_item.done') {
      const item = record(frame.item)
      if (item) {
        this.responseItems.set(indexOf(frame.output_index), item)
      }
    }
    if (frame.type === 'response.completed') {
      const output = record(frame.response)?.output
      if (Array.isArray(output)) {
        this.responseOutput = records(output)
      }
      this.endedWithCalls = true
    }
  }

  private observeGemini(frame: RecordData) {
    const candidate = records(frame.candidates)[0]
    if (!candidate) {
      return
    }
    for (const part of records(record(candidate.content)?.parts)) {
      if (record(part.functionCall)?.willContinue !== true) {
        this.geminiParts.push(part)
      }
    }
    if (candidate.finishReason === 'STOP') {
      this.endedWithCalls = true
    }
  }

  private observeMessages(frame: RecordData) {
    const index = indexOf(frame.index)
    if (frame.type === 'content_block_start') {
      const block = record(frame.content_block)
      if (block) {
        this.blocks.set(index, { wire: { ...block }, json: '' })
      }
    }
    if (frame.type === 'content_block_delta') {
      const block = this.blocks.get(index)
      const delta = record(frame.delta)
      if (!block || !delta) {
        return
      }
      switch (delta.type) {
        case 'text_delta':
          block.wire.text = text(block.wire.text) + text(delta.text)
          break
        case 'thinking_delta':
          block.wire.thinking = text(block.wire.thinking) + text(delta.thinking)
          break
        case 'signature_delta':
          block.wire.signature = text(block.wire.signature) + text(delta.signature)
          break
        case 'input_json_delta':
          block.json += text(delta.partial_json)
      }
    }
    if (frame.type === 'content_block_stop') {
      const block = this.blocks.get(index)
      if (block?.json) {
        block.wire.input = parseArguments(block.json)
      }
    }
    if (frame.type === 'message_delta' && record(frame.delta)?.stop_reason === 'tool_use') {
      this.endedWithCalls = true
    }
  }

  private messagesOutput() {
    return [...this.blocks.entries()].sort(([a], [b]) => a - b).map(([, block]) => block.wire)
  }

  private responsesOutput() {
    return this.responseOutput?.length
      ? this.responseOutput
      : [...this.responseItems.entries()].sort(([a], [b]) => a - b).map(([, item]) => item)
  }

  calls(): Call[] {
    if (!this.endedWithCalls) {
      return []
    }
    switch (this.protocol) {
      case 'chat-completions':
        return [...this.chatCalls.values()].flatMap((call) =>
          call.id ? [{ id: call.id, name: call.name, arguments: parseArguments(call.args) }] : []
        )
      case 'responses':
        return this.responsesOutput().flatMap((item) =>
          item.type === 'function_call' && text(item.call_id)
            ? [
                {
                  id: text(item.call_id),
                  name: text(item.name),
                  arguments: parseArguments(text(item.arguments)),
                },
              ]
            : []
        )
      case 'gemini':
        return this.geminiParts.flatMap((part, index) => {
          const call = record(part.functionCall)
          return call
            ? [
                {
                  id: text(call.id) || String(index),
                  name: text(call.name),
                  arguments: record(call.args) ?? {},
                },
              ]
            : []
        })
      default:
        return this.messagesOutput().flatMap((item) =>
          item.type === 'tool_use' && text(item.id)
            ? [
                {
                  id: text(item.id),
                  name: text(item.name),
                  arguments: record(item.input) ?? {},
                },
              ]
            : []
        )
    }
  }

  continuation(outputs: Map<string, Output>): RecordData[] {
    const calls = this.calls()
    const result = (id: string): Output =>
      outputs.get(id) ?? { ok: false, error: 'Tool unavailable' }
    switch (this.protocol) {
      case 'chat-completions':
        return [
          {
            role: 'assistant',
            content: this.chatText || null,
            ...(this.chatReasoning ? { reasoning_content: this.chatReasoning } : {}),
            tool_calls: [...this.chatCalls.values()].map((call) => ({
              id: call.id,
              type: 'function',
              function: { name: call.name, arguments: call.args },
            })),
          },
          ...calls.map((call) => ({
            role: 'tool',
            tool_call_id: call.id,
            content: JSON.stringify(result(call.id)),
          })),
        ]
      case 'responses':
        return [
          ...this.responsesOutput(),
          ...calls.map((call) => ({
            type: 'function_call_output',
            call_id: call.id,
            output: JSON.stringify(result(call.id)),
          })),
        ]
      case 'gemini':
        return [
          { role: 'model', parts: this.geminiParts },
          {
            role: 'user',
            parts: this.geminiParts.flatMap((part, index) => {
              const call = record(part.functionCall)
              return call
                ? [
                    {
                      functionResponse: {
                        ...(call.id ? { id: call.id } : {}),
                        name: call.name,
                        response: result(text(call.id) || String(index)),
                      },
                    },
                  ]
                : []
            }),
          },
        ]
      default:
        return [
          { role: 'assistant', content: this.messagesOutput() },
          {
            role: 'user',
            content: calls.map((call) => ({
              type: 'tool_result',
              tool_use_id: call.id,
              is_error: !result(call.id).ok,
              content: JSON.stringify(result(call.id)),
            })),
          },
        ]
    }
  }
}

export function imageToolPrompt(call: Call): string | undefined {
  const prompt = text(call.arguments.prompt).trim()
  return call.name === TOOL_NAME && prompt && prompt.length <= 6000 ? prompt : undefined
}
