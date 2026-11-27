import { ApiError, readErrorResponse, request } from './client.js'
import type { ModelRequest } from './nativeModelTransport.js'
import { toResponsesRequest } from './protocolRequests.js'
import { imageToolPayload, type ImageToolRound } from './imageTool.js'
import { ResponsesDecoder } from './responses.js'
import { readServerSentEvents } from './sse.js'
import type { CreateMessageRequest, DeepSeekConfig, MessageStreamEvent } from './types.js'

export { toResponsesRequest }

export async function* streamResponse(
  config: DeepSeekConfig,
  body: CreateMessageRequest,
  signal: AbortSignal,
  generation?: ModelRequest['generation']
): AsyncGenerator<MessageStreamEvent> {
  const response = await request(config.baseUrl, 'responses', {
    body: JSON.stringify(imageToolPayload('responses', { ...toResponsesRequest(body, config.reasoningEffort),
      ...(config.serviceId?.startsWith('model-siwc-') ? { store: false } : {}),
    }, body.imageTool)),
    signal,
    serviceId: config.serviceId,
    generation,
  })
  yield* decodeResponsesResponse(response, signal, body.imageTool?.observe)
}

export async function* decodeResponsesResponse(response: Response, signal: AbortSignal, observe?: ImageToolRound['observe']): AsyncGenerator<MessageStreamEvent> {
  const contentType = response.headers.get('Content-Type') ?? ''
  if (!response.body || !contentType.includes('text/event-stream')) {
    throw await readErrorResponse(response, 'protocol', '')
  }
  const decoder = new ResponsesDecoder()
  for await (const { event: eventName, data } of readServerSentEvents(response.body, signal)) {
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
