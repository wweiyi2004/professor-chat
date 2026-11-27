import { streamCompletion } from './api/completion.js'
import type { MessageParam } from './api/types.js'
import { modelProfileId, type ModelService } from './modelServices.js'

export async function workbenchText(
  service: ModelService,
  instructions: string,
  text: string,
  signal: AbortSignal,
  onText?: (v: string) => void
) {
  const messages: MessageParam[] = [{ role: 'user', content: text }]
  let result = ''
  for await (const e of streamCompletion(
    {
      baseUrl: service.baseUrl,
      serviceId: modelProfileId(service.id),
      protocol: service.protocol,
      reasoningEffort: 'low',
    },
    {
      model: service.model,
      system: instructions,
      messages,
      tools: [],
      standardApi: !service.capabilities.deepSeek,
    },
    signal
  )) {
    if (e.type === 'content_block_delta' && e.delta.type === 'text_delta') {
      result += e.delta.text
      onText?.(result)
    }
  }
  if (!result.trim()) {
    throw new Error('服务没有返回正文 / No text returned')
  }
  return result
}
