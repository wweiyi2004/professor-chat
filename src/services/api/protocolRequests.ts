import type {
  CreateMessageRequest,
  MessageParam,
  ReasoningEffort,
  ServerToolUseBlockParam,
  WebFetchToolResultBlock,
  WebSearchToolResultBlock,
} from './types.js'
import { toWebToolCall } from './webTools.js'

const toAssistant = (
  message: Extract<MessageParam, { role: 'assistant' }>,
  prefix: boolean
): Record<string, unknown> => {
  const results = new Map(
    message.content.flatMap((block) =>
      block.type === 'web_search_tool_result' || block.type === 'web_fetch_tool_result'
        ? [[block.tool_use_id, block]]
        : []
    )
  )
  const calls = message.content.flatMap((block) =>
    block.type === 'server_tool_use'
      ? [
          toWebToolCall(
            block as ServerToolUseBlockParam,
            results.get(block.id) as WebSearchToolResultBlock | WebFetchToolResultBlock | undefined,
            'chat-completions'
          ),
        ]
      : []
  )
  const reasoning = message.content
    .flatMap((block) => (block.type === 'thinking' ? [block.thinking] : []))
    .join('')
  return {
    role: 'assistant',
    content: message.content
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join(''),
    ...(prefix && reasoning ? { reasoning_content: reasoning } : {}),
    ...(calls.length > 0
      ? { server_tool_calls: [{ index: 0, reasoning_content: '', calls }] }
      : {}),
    ...(prefix ? { prefix: true } : {}),
  }
}

const toMessage = (message: MessageParam, prefix: boolean): Record<string, unknown> => {
  if (message.role === 'assistant') {
    return toAssistant(message, prefix)
  }
  if (message.role === 'latest_reminder') {
    return { role: 'latest_reminder', content: message.content }
  }
  return {
    role: 'user',
    content:
      typeof message.content === 'string'
        ? message.content
        : message.content.map((block) =>
            block.type === 'inline_image' ? { type: 'image_url', image_url: { url: 'data:' + block.mime + ';base64,' + block.data } } : block.type === 'text'
              ? { type: 'text', text: block.text }
              : { type: 'file', file_id: block.source.file_id }
          ),
  }
}

/** Messages 请求体。思考关闭时 effort 为 none，其余沿用本次生成快照。 */
export const toMessagesRequest = (
  body: CreateMessageRequest,
  reasoningEffort: ReasoningEffort
): Record<string, unknown> => ({
  model: body.model,
  system: body.system,
  messages: body.messages,
  ...(body.thinking ? {
    thinking: body.thinking,
    output_config: { effort: body.thinking.type === 'disabled' ? 'none' : reasoningEffort },
  } : {}),
  ...(body.tools.length ? { tools: body.tools } : {}),
  ...(body.safety_check ? { safety_check: body.safety_check } : {}),
  ...(body.title ? { title: body.title } : {}),
  stream: true,
})

/** Chat Completions 请求体。只有末尾 assistant 才作为续写前缀。 */
export const toChatCompletionRequest = (
  body: CreateMessageRequest,
  reasoningEffort: ReasoningEffort
): Record<string, unknown> => ({
  model: body.model,
  messages: [
    ...(body.system ? [{ role: 'system', content: body.system }] : []),
    ...body.messages.map((message, index) =>
      toMessage(message, index === body.messages.length - 1 && message.role === 'assistant')
    ),
  ],
  ...(!body.standardApi && body.thinking ? {
    thinking: body.thinking,
    reasoning_effort: body.thinking.type === 'disabled' ? 'none' : reasoningEffort,
  } : {}),
  ...(body.standardWebSearch ? { web_search_options: {} } : {}),
  ...(body.standardApi && body.thinking?.type === 'enabled'
    ? { reasoning_effort: reasoningEffort === 'max' ? 'high' : reasoningEffort } : {}),
  ...(body.tools.length ? { tools: body.tools.map((tool) => ({ type: tool.type })) } : {}),
  ...(body.safety_check ? { safety_check: body.safety_check } : {}),
  ...(body.title ? { title: body.title } : {}),
  stream: true,
})

const toAssistantItems = (
  message: Extract<MessageParam, { role: 'assistant' }>
): Record<string, unknown>[] => {
  const results = new Map(
    message.content.flatMap((block) =>
      block.type === 'web_search_tool_result' || block.type === 'web_fetch_tool_result'
        ? [[block.tool_use_id, block]]
        : []
    )
  )
  const items: Record<string, unknown>[] = []
  let text = ''
  const flushText = () => {
    if (text) {
      items.push({
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text }],
      })
      text = ''
    }
  }
  for (const block of message.content) {
    if (block.type === 'text') {
      text += block.text
    } else if (block.type === 'server_tool_use') {
      flushText()
      const call = toWebToolCall(
        block as ServerToolUseBlockParam,
        results.get(block.id) as WebSearchToolResultBlock | WebFetchToolResultBlock | undefined,
        'responses'
      )
      call.type = 'web_search_call'
      items.push(call)
    }
  }
  flushText()
  return items
}

const toInput = (message: MessageParam): Record<string, unknown>[] => {
  if (message.role === 'assistant') {
    return toAssistantItems(message)
  }
  if (message.role === 'latest_reminder') {
    return [{ type: 'message', role: 'system', content: message.content }]
  }
  return [
    {
      type: 'message',
      role: 'user',
      content:
        typeof message.content === 'string'
          ? message.content
          : message.content.map((block) => {
              if (block.type === 'inline_image') { return { type: 'input_image', image_url: 'data:' + block.mime + ';base64,' + block.data } }
              if (block.type === 'text') {
                return { type: 'input_text', text: block.text }
              }
              return block.type === 'image'
                ? { type: 'input_image', file_id: block.source.file_id }
                : { type: 'input_file', file_id: block.source.file_id }
            }),
    },
  ]
}

/**
 * Responses 请求体。该协议不能续写，助手历史只保留正文和 read_link 所需的工具字段，
 * 不发送思考签名，也不带 prefix。
 */
export const toResponsesRequest = (
  body: CreateMessageRequest,
  reasoningEffort: ReasoningEffort
): Record<string, unknown> => ({
  model: body.model,
  instructions: body.system,
  input: body.messages.flatMap(toInput),
  ...(body.thinking && (!body.standardApi || body.thinking.type === 'enabled') ? {
    reasoning: { effort: body.thinking.type === 'disabled' ? 'none' :
      body.standardApi && reasoningEffort === 'max' ? 'high' : reasoningEffort },
  } : {}),
  ...(body.standardWebSearch ? { tools: [{ type: 'web_search' }] } : body.tools.length
    ? { tools: body.tools.map((tool) => ({ type: tool.type })) } : {}),
  ...(body.safety_check ? { safety_check: body.safety_check } : {}),
  ...(body.title ? { title: body.title } : {}),
  stream: true,
})
