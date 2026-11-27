import { ChatCompletionDecoder } from './chatCompletions.js'
import type { CreateMessageRequest, ReasoningEffort } from './types.js'

export function toGeminiRequest(body: CreateMessageRequest, effort: ReasoningEffort = 'high') {
  const thinking = body.thinking?.type === 'enabled' && (
    /gemini[-_.]?3/i.test(body.model) ? { thinkingLevel: effort === 'low' ? 'LOW' : 'HIGH' }
      : /gemini[-_.]?2[.-]5/i.test(body.model) ? { thinkingBudget: { low: 1024, high: 8192, max: 16384 }[effort] } : {}
  )
  return {
    ...(body.system ? { systemInstruction: { parts: [{ text: body.system }] } } : {}),
    ...(body.standardWebSearch ? { tools: [{ googleSearch: {} }] } : {}),
    ...(thinking ? { generationConfig: { thinkingConfig: { includeThoughts: true, ...thinking } } } : {}),
    contents: body.messages.map((message) => ({
      role: message.role === 'assistant' ? 'model' : 'user',
      parts: typeof message.content === 'string'
        ? [{ text: message.content }]
        : message.content.flatMap<Record<string, unknown>>((block) => block.type === 'inline_image' ? [{inlineData:{mimeType:block.mime,data:block.data}}] : block.type === 'text' ? [{ text: block.text }] : []),
    })).filter((message) => message.parts.length > 0),
  }
}

type GeminiChunk = {
  responseId?: string
  modelVersion?: string
  error?: { message?: string }
  promptFeedback?: { blockReason?: string }
  candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[]
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number; cachedContentTokenCount?: number }
}

export class GeminiDecoder {
  private readonly decoder = new ChatCompletionDecoder()

  push(chunk: GeminiChunk) {
    if (chunk.error) { throw new Error(chunk.error.message ?? 'Gemini request failed') }
    const candidate = chunk.candidates?.[0]
    const common = { id: chunk.responseId, model: chunk.modelVersion }
    const events = (candidate?.content?.parts ?? []).flatMap((part) => part.text ? this.decoder.push({
      ...common, choices: [{ delta: part.thought ? { reasoning_content: part.text } : { content: part.text } }],
    }) : [])
    const reason = candidate?.finishReason ?? chunk.promptFeedback?.blockReason
    if (reason) {
      const usage = chunk.usageMetadata
      events.push(...this.decoder.push({
        ...common,
        choices: [{ delta: {}, finish_reason: reason === 'STOP' ? 'stop' : reason === 'MAX_TOKENS' ? 'length' : 'content_filter' }],
        usage: usage ? { prompt_tokens: usage.promptTokenCount ?? 0,
          completion_tokens: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
          prompt_tokens_details: { cached_tokens: usage.cachedContentTokenCount ?? 0 } } : undefined,
      }))
    }
    return events
  }
}

