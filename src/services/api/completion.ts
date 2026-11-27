import { decodeChatCompletionResponse, streamChatCompletion } from './chatCompletionsClient.js'
import { ApiError, decodeMessageResponse, readErrorResponse, request, streamMessage } from './client.js'
import { imageToolPayload, type ImageToolRound } from './imageTool.js'
import { GeminiDecoder, toGeminiRequest } from './gemini.js'
import { readServerSentEvents } from './sse.js'
import { decodeResponsesResponse, streamResponse } from './responsesClient.js'
import {
  acknowledgeNativeCompletion,
  listNativeRecoverableCompletions,
  resumeNativeCompletion,
  type ModelRequest,
} from './nativeModelTransport.js'
import type { CreateMessageRequest, DeepSeekConfig, MessageStreamEvent } from './types.js'

async function* decodeGeminiResponse(response: Response, signal: AbortSignal, observe?: ImageToolRound['observe']): AsyncGenerator<MessageStreamEvent> {
  if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
    throw await readErrorResponse(response, 'protocol')
  }
  const decoder = new GeminiDecoder()
  for await (const { data } of readServerSentEvents(response.body, signal)) {
    const payload = JSON.parse(data)
    observe?.(payload)
    for (const event of decoder.push(payload)) {
      yield event
      if (event.type === 'message_stop') { return }
    }
  }
  throw new ApiError('interrupted', '')
}

export async function* streamCompletion(
  config: DeepSeekConfig,
  body: CreateMessageRequest,
  signal: AbortSignal,
  generation?: ModelRequest['generation']
): AsyncGenerator<MessageStreamEvent> {
  switch (config.protocol) {
    case 'chat-completions':
      return yield* streamChatCompletion(config, body, signal, generation)
    case 'responses':
      return yield* streamResponse(config, body, signal, generation)
    case 'anthropic': {
      const response = await request(config.baseUrl, 'anthropic', {
        body: JSON.stringify(imageToolPayload('anthropic', { model: body.model, system: body.system, max_tokens: 4096, stream: true,
          ...(body.thinking?.type === 'enabled' ? {
            thinking: { type: 'adaptive' },
            output_config: { effort: config.reasoningEffort === 'max' ? 'high' : config.reasoningEffort },
          } : {}),
          ...(body.standardWebSearch ? {tools:[{type:'web_search_20250305',name:'web_search'}]} : {}),
          messages: body.messages.filter((message) => message.role !== 'latest_reminder').map((message) => ({
            role: message.role, content: typeof message.content === 'string' ? message.content :
              message.content.flatMap<Record<string, unknown>>((block) => block.type === 'inline_image' ? [{type:'image',source:{type:'base64',media_type:block.mime,data:block.data}}] : block.type === 'text' ? [block] : []),
          })) }, body.imageTool)),
        signal, generation, serviceId: config.serviceId,
      })
      return yield* decodeMessageResponse(response, signal, body.imageTool?.observe)
    }
    case 'gemini': {
      const response = await request(config.baseUrl, 'gemini', {
        model: body.model.replace(/^models\//, ''), body: JSON.stringify(imageToolPayload('gemini', toGeminiRequest(body, config.reasoningEffort), body.imageTool)),
        serviceId: config.serviceId, signal, generation,
      })
      return yield* decodeGeminiResponse(response, signal, body.imageTool?.observe)
    }
    default:
      return yield* streamMessage(body, signal, {
        baseUrl: config.baseUrl,
        serviceId: config.serviceId,
        reasoningEffort: config.reasoningEffort,
        generation,
      })
  }
}

export const listRecoverableCompletions = listNativeRecoverableCompletions

export const acknowledgeCompletion = acknowledgeNativeCompletion

export { GenerationTerminalError } from './nativeModelTransport.js'

export async function resumeCompletion(taskId: string, signal: AbortSignal) {
  const result = await resumeNativeCompletion(taskId, signal)
  if (!result) {
    return null
  }
  const { response, baseBlocks, operation } = result
  if (!response.ok) {
    throw await readErrorResponse(response)
  }
  const decode = operation === 'gemini' ? decodeGeminiResponse : operation === 'responses'
    ? decodeResponsesResponse
    : operation === 'chat' || operation === 'chatPrefix'
      ? decodeChatCompletionResponse
      : decodeMessageResponse
  return { baseBlocks, events: decode(response, signal) }
}
