import { ApiError, readErrorResponse, request } from './client.js'
import type { ModelRequest } from './nativeModelTransport.js'
import { imageToolPayload, type ImageToolRound } from './imageTool.js'
import { ChatCompletionDecoder } from './chatCompletions.js'
import { toChatCompletionRequest } from './protocolRequests.js'
import { readServerSentEvents } from './sse.js'
import type { CreateMessageRequest, DeepSeekConfig, MessageStreamEvent } from './types.js'

export { toChatCompletionRequest }

export async function* streamChatCompletion(
  config: DeepSeekConfig,
  body: CreateMessageRequest,
  signal: AbortSignal,
  generation?: ModelRequest['generation']
): AsyncGenerator<MessageStreamEvent> {
  const continuing = body.messages.at(-1)?.role === 'assistant'
  const response = await request(config.baseUrl, continuing ? 'chatPrefix' : 'chat', {
    body: JSON.stringify(imageToolPayload('chat-completions', toChatCompletionRequest(body, config.reasoningEffort), body.imageTool)),
    signal,
    serviceId: config.serviceId,
    generation,
  })
  yield* decodeChatCompletionResponse(response, signal, body.imageTool?.observe)
}

export async function* decodeChatCompletionResponse(response: Response, signal: AbortSignal, observe?: ImageToolRound['observe']): AsyncGenerator<MessageStreamEvent> {
  const contentType = response.headers.get('Content-Type') ?? ''
  if (!response.body || !contentType.includes('text/event-stream')) {
    throw await readErrorResponse(response, 'protocol', '')
  }
  const decoder = new ChatCompletionDecoder()
  for await (const { event: eventName, data } of readServerSentEvents(response.body, signal)) {
    if (data === '[DONE]') {
      throw new ApiError('interrupted', '')
    }
    let payload: unknown
    try {
      payload = JSON.parse(data)
    } catch {
      if (eventName === 'error') {
        throw new ApiError('stream', data)
      }
      continue
    }
    observe?.(payload)
    let events: MessageStreamEvent[]
    try {
      events = decoder.push(payload)
    } catch (error) {
      throw new ApiError('stream', error instanceof Error ? error.message : String(error))
    }
    for (const event of events) {
      yield event
      if (event.type === 'message_stop') {
        return
      }
    }
  }
  throw new ApiError('interrupted', '')
}
