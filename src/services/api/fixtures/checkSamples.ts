import assert from 'node:assert/strict'
import { applyEvent, getReplyText, settleReply } from '../../chat/reply.js'
import type { AssistantMessage } from '../../chat/types.js'
import { ChatCompletionDecoder } from '../chatCompletions.js'
import { readMessageEvent } from '../parseEvent.js'
import {
  toChatCompletionRequest,
  toMessagesRequest,
  toResponsesRequest,
} from '../protocolRequests.js'
import { ResponsesDecoder } from '../responses.js'
import { ServerSentEventDecoder } from '../sse.js'
import type { MessageStreamEvent } from '../types.js'
import {
  continuationRequest,
  encodeEventStream,
  expectedChatContinuation,
  expectedChatRequest,
  expectedMessagesContinuation,
  expectedMessagesRequest,
  expectedResponsesContinuation,
  expectedResponsesRequest,
  protocolSamples,
  sampleRequest,
  type ProtocolSample,
} from './samples.js'

const NOW = 1_700_000_000_000

const normalize = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map((item) => normalize(item))
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .map(([key, item]) => [key, normalize(item)])
    )
  }
  return value
}

const isErrorBody = (value: unknown): value is { error: { message: string } } =>
  typeof value === 'object' &&
  value !== null &&
  'error' in value &&
  typeof value.error === 'object' &&
  value.error !== null &&
  'message' in value.error &&
  typeof value.error.message === 'string'

const assertThrowsMessage = (run: () => void, message: string) => {
  assert.throws(run, (error: unknown) => {
    assert.ok(error instanceof Error)
    assert.equal(error.message, message)
    return true
  })
}

const replayMessages = (frames: readonly unknown[]): MessageStreamEvent[] => {
  const events: MessageStreamEvent[] = []
  for (const frame of frames) {
    if (isErrorBody(frame)) {
      throw new Error(frame.error.message)
    }
    const event = readMessageEvent(frame)
    if (event) {
      events.push(event)
    }
  }
  return events
}

const replayChat = (sample: ProtocolSample): MessageStreamEvent[] => {
  const decoder = new ChatCompletionDecoder()
  const events: MessageStreamEvent[] = []
  for (const frame of sample.frames) {
    events.push(...decoder.push(frame))
  }
  if (sample.failure) {
    const failure = sample.failure
    assertThrowsMessage(() => {
      decoder.push(failure.frame)
    }, failure.message)
  }
  return events
}

const replayResponses = (sample: ProtocolSample): MessageStreamEvent[] => {
  const decoder = new ResponsesDecoder()
  const events: MessageStreamEvent[] = []
  for (const frame of sample.frames) {
    events.push(...decoder.push(frame))
  }
  if (sample.failure) {
    const failure = sample.failure
    assertThrowsMessage(() => {
      decoder.push(failure.frame)
    }, failure.message)
  }
  return events
}

const replay = (sample: ProtocolSample): MessageStreamEvent[] => {
  if (sample.protocol === 'messages') {
    const events = replayMessages(sample.frames)
    if (sample.failure) {
      const failure = sample.failure
      assertThrowsMessage(() => {
        replayMessages([...sample.frames, failure.frame])
      }, failure.message)
    }
    return events
  }
  return sample.protocol === 'chat-completions' ? replayChat(sample) : replayResponses(sample)
}

const decodeEventStream = (text: string): unknown[] => {
  const decoder = new ServerSentEventDecoder()
  return [...decoder.push(text), ...decoder.end()].map((event) => JSON.parse(event.data) as unknown)
}

const applyAll = (events: readonly MessageStreamEvent[], sample: ProtocolSample): AssistantMessage => {
  let reply: AssistantMessage = {
    id: 'reply-sample',
    role: 'assistant',
    createdAt: 1,
    model: 'deepseek-flash',
    protocol: sample.protocol,
    prefix: true,
    status: 'pending',
    blocks: [],
  }
  const indexes = new Map<number, number>()
  for (const event of events) {
    reply = applyEvent(reply, event, NOW, indexes)
  }
  return reply
}

const thinkingText = (reply: AssistantMessage) =>
  reply.blocks.map((block) => (block.type === 'thinking' ? block.thinking : '')).join('')

const citationUrls = (reply: AssistantMessage) =>
  reply.blocks.flatMap((block) =>
    block.type === 'text' ? (block.citations ?? []).map((item) => item.url) : []
  )

const toolUseIds = (reply: AssistantMessage) =>
  reply.blocks.flatMap((block) => (block.type === 'server_tool_use' ? [block.id] : []))

const titlesOf = (events: readonly MessageStreamEvent[]) =>
  events.flatMap((event) =>
    event.type === 'message_delta' && event.delta.title ? [event.delta.title] : []
  )

const checkRetention = (sample: ProtocolSample, events: readonly MessageStreamEvent[]) => {
  const draft = applyAll(events, sample)
  if (sample.retention.deliveredText !== undefined) {
    assert.equal(getReplyText(draft), sample.retention.deliveredText)
    assert.equal(thinkingText(draft), sample.retention.deliveredThinking)
  }
  const settled =
    sample.retention.status === 'error'
      ? settleReply(draft, 'error', NOW, {
          kind: sample.retention.errorKind ?? 'stream',
          message: sample.retention.errorMessage ?? '',
        })
      : settleReply(draft, sample.retention.status, NOW)
  assert.equal(settled.status, sample.retention.status)
  assert.equal(settled.stopReason, sample.retention.stopReason)
  assert.equal(getReplyText(settled), sample.retention.text)
  assert.equal(thinkingText(settled), sample.retention.thinking)
  assert.deepEqual(citationUrls(settled), sample.retention.citationUrls)
  assert.deepEqual(toolUseIds(settled), sample.retention.toolUseIds)
  assert.equal(settled.usage?.output_tokens, sample.retention.usageOutputTokens)
  assert.deepEqual(titlesOf(events), sample.retention.title ? [sample.retention.title] : [])
  const signatures = settled.blocks.flatMap((block) =>
    block.type === 'thinking' ? [block.signature ?? ''] : []
  )
  assert.deepEqual(
    signatures,
    sample.retention.thinking === '' ? [] : [sample.retention.thinkingSignature]
  )
  if (sample.retention.status === 'error') {
    assert.equal(settled.error?.kind, sample.retention.errorKind)
    assert.equal(settled.error?.message, sample.retention.errorMessage)
  }
  if (sample.scenario === 'interrupted') {
    const stopped = settleReply(draft, 'stopped', NOW)
    assert.equal(stopped.status, 'stopped')
    assert.equal(stopped.error, undefined)
    assert.equal(getReplyText(stopped), sample.retention.text)
    assert.equal(thinkingText(stopped), sample.retention.thinking)
    assert.equal(events.some((event) => event.type === 'message_stop'), false)
  }
}

const checkSample = (sample: ProtocolSample) => {
  const wire = [...sample.frames, ...(sample.failure ? [sample.failure.frame] : [])]
  assert.deepEqual(decodeEventStream(encodeEventStream(wire)), wire)
  const events = replay(sample)
  assert.deepEqual(normalize(events), normalize(sample.events))
  checkRetention(sample, events)
}

const checkRequests = () => {
  assert.deepEqual(toMessagesRequest(sampleRequest, 'high'), expectedMessagesRequest)
  assert.deepEqual(toChatCompletionRequest(sampleRequest, 'high'), expectedChatRequest)
  assert.deepEqual(toResponsesRequest(sampleRequest, 'high'), expectedResponsesRequest)
  assert.deepEqual(
    toMessagesRequest(continuationRequest, 'high'),
    expectedMessagesContinuation
  )
  assert.deepEqual(
    toChatCompletionRequest(continuationRequest, 'high'),
    expectedChatContinuation
  )
  assert.deepEqual(
    toResponsesRequest(continuationRequest, 'high'),
    expectedResponsesContinuation
  )
  const disabled = { ...sampleRequest, thinking: { type: 'disabled' as const } }
  assert.deepEqual(toMessagesRequest(disabled, 'max').output_config, { effort: 'none' })
  assert.equal(toChatCompletionRequest(disabled, 'max').reasoning_effort, 'none')
  assert.deepEqual(toResponsesRequest(disabled, 'max').reasoning, { effort: 'none' })
}

const checkPartialUsage = () => {
  const sample = protocolSamples.find((item) => item.protocol === 'messages')
  assert.ok(sample)
  const base = { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null } }
  const common = [{ type: 'message_start', message: { id: 'delta-usage', model: 'fixture' } }]
  const fromFinalEvent = applyAll(replayMessages([
    ...common,
    { ...base, usage: { input_tokens: 21, output_tokens: 34 } },
  ]), sample)
  assert.deepEqual(fromFinalEvent.usage, {
    input_tokens: 21, output_tokens: 34, cache_creation_input_tokens: 0, cache_read_input_tokens: 0,
  })
  const fromMultipleEvents = applyAll(replayMessages([
    { type: 'message_start', message: { id: 'delta-usage', model: 'fixture', usage: {
      input_tokens: 7, cache_read_input_tokens: 5,
    } } },
    { ...base, usage: { output_tokens: 19, input_tokens: -1 } },
  ]), sample)
  assert.deepEqual(fromMultipleEvents.usage, {
    input_tokens: 7, output_tokens: 19, cache_creation_input_tokens: 0, cache_read_input_tokens: 5,
  })
}

const checkReasoningVariants = () => {
  const sample = protocolSamples.find((item) => item.protocol === 'responses')
  assert.ok(sample)
  const summary = 'response.reasoning_summary_text.delta'
  const raw = 'response.reasoning_text.delta'
  for (const [primary, duplicate] of [[summary, raw], [raw, summary]]) {
    const decoder = new ResponsesDecoder()
    const events = [
      { type: 'response.created', response: { id: 'reasoning-fixture', model: 'fixture' } },
      { type: primary, output_index: 0, delta: 'One ' },
      { type: duplicate, output_index: 0, delta: 'One stream' },
      { type: primary, output_index: 0, delta: 'stream' },
      { type: summary, output_index: 1, delta: ' plus another item' },
      { type: 'response.completed', response: { id: 'reasoning-fixture' } },
    ].flatMap((frame) => decoder.push(frame))
    assert.equal(thinkingText(applyAll(events, sample)), 'One stream plus another item')
  }
}

checkRequests()
checkPartialUsage()
checkReasoningVariants()
assert.equal(protocolSamples.length, 18)
for (const sample of protocolSamples) {
  try {
    checkSample(sample)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`${sample.protocol} ${sample.scenario}: ${message}`)
  }
}
