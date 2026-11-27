import type {
  CreateMessageRequest,
  MessageStreamEvent,
  MessageUsage,
  TextCitation,
} from '../types.js'

/** 固定样例只用于开发和最终复现，不是一次真实服务抓包。 */
export const SAMPLE_MESSAGE_ID = '8a3e1c0e-4b2a-4f0e-9c1a-sample000001'
export const SAMPLE_MODEL = 'deepseek-flash'
const PAPER_URL = 'https://example.edu/paper'
const THINKING = '先看摘要。'
const TEXT_HEAD = '论文结论是'
const TEXT_TAIL = '注意力机制有效。'
const FULL_TEXT = `${TEXT_HEAD}${TEXT_TAIL}`
const REFUSAL_TEXT = '不能回答。'
const TOOL_TEXT = '见来源。'
const TOOL_ID = 'srvtoolu_s_0_0123456789abcdef0123456789abcdef'
const TITLE = '论文结论'

const usageFinal: MessageUsage = {
  input_tokens: 16,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 4,
  output_tokens: 12,
}

const chatUsage = {
  prompt_tokens: 20,
  completion_tokens: 12,
  prompt_tokens_details: { cached_tokens: 4 },
}

const responsesUsage = {
  input_tokens: 20,
  output_tokens: 12,
  input_tokens_details: { cached_tokens: 4 },
}

const citation: TextCitation = {
  type: 'web_search_result_location',
  url: PAPER_URL,
  title: 'Attention Is All You Need',
  encrypted_index: '',
  cited_text: TEXT_TAIL,
}

const citationWire = {
  type: 'url_citation',
  url_citation: {
    url: PAPER_URL,
    title: 'Attention Is All You Need',
    start_index: TEXT_HEAD.length,
    end_index: FULL_TEXT.length,
  },
}

export type ProtocolName = 'messages' | 'chat-completions' | 'responses'
export type ProtocolScenario =
  | 'complete'
  | 'interrupted'
  | 'refusal'
  | 'failed'
  | 'max_tokens'
  | 'tool'

export type SampleRetention = {
  status: 'done' | 'error' | 'stopped'
  stopReason?: 'end_turn' | 'max_tokens' | 'tool_use' | 'refusal'
  thinking: string
  thinkingSignature: string
  text: string
  citationUrls: string[]
  toolUseIds: string[]
  /** 拒绝场景在清除前已经到达的内容 */
  deliveredThinking?: string
  deliveredText?: string
  usageOutputTokens?: number
  title?: string
  errorKind?: 'stream' | 'interrupted'
  errorMessage?: string
}

export type ProtocolSample = {
  protocol: ProtocolName
  scenario: ProtocolScenario
  frames: unknown[]
  failure?: { frame: unknown; message: string }
  events: MessageStreamEvent[]
  retention: SampleRetention
}

const messageStart: MessageStreamEvent = {
  type: 'message_start',
  message: { id: SAMPLE_MESSAGE_ID, model: SAMPLE_MODEL },
}

const thinkingStart: MessageStreamEvent = {
  type: 'content_block_start',
  index: 0,
  content_block: { type: 'thinking', thinking: '', signature: '' },
}

const thinkingDelta: MessageStreamEvent = {
  type: 'content_block_delta',
  index: 0,
  delta: { type: 'thinking_delta', thinking: THINKING },
}

const signatureDelta: MessageStreamEvent = {
  type: 'content_block_delta',
  index: 0,
  delta: { type: 'signature_delta', signature: SAMPLE_MESSAGE_ID },
}

const thinkingStop: MessageStreamEvent = { type: 'content_block_stop', index: 0 }

const textStart = (index: number): MessageStreamEvent => ({
  type: 'content_block_start',
  index,
  content_block: { type: 'text', text: '', citations: [] },
})

const textDelta = (index: number, text: string): MessageStreamEvent => ({
  type: 'content_block_delta',
  index,
  delta: { type: 'text_delta', text },
})

const textStop = (index: number): MessageStreamEvent => ({
  type: 'content_block_stop',
  index,
})

const citationDelta: MessageStreamEvent = {
  type: 'content_block_delta',
  index: 1,
  delta: { type: 'citations_delta', citation },
}

const messageStop: MessageStreamEvent = { type: 'message_stop' }

const finish = (
  stopReason: 'end_turn' | 'max_tokens' | 'refusal',
  options: {
    title?: string
    usage?: MessageUsage
    stopDetails?: { type: 'refusal'; category: null; explanation: null }
  } = {}
): MessageStreamEvent => ({
  type: 'message_delta',
  delta: {
    stop_reason: stopReason,
    stop_sequence: null,
    ...(options.title ? { title: options.title } : {}),
    ...(options.stopDetails ? { stop_details: options.stopDetails } : {}),
  },
  ...(options.usage ? { usage: options.usage } : {}),
})

const openedAnswer = (text: string): MessageStreamEvent[] => [
  messageStart,
  thinkingStart,
  thinkingDelta,
  thinkingStop,
  textStart(1),
  textDelta(1, text),
]

const closedAnswer = (
  text: string,
  stopReason: 'end_turn' | 'max_tokens' | 'refusal',
  options: {
    title?: string
    usage?: MessageUsage
    citation?: boolean
    stopDetails?: { type: 'refusal'; category: null; explanation: null }
  } = {}
): MessageStreamEvent[] => [
  ...openedAnswer(text),
  ...(options.citation ? [citationDelta] : []),
  textStop(1),
  finish(stopReason, options),
  messageStop,
]

const toolUse = {
  type: 'server_tool_use' as const,
  id: TOOL_ID,
  name: 'deepseek_web_search' as const,
  input: { action: 'search' as const, queries: ['attention paper'] },
  caller: { type: 'direct' as const },
  kind: 'search' as const,
}

const toolResult = {
  type: 'web_search_tool_result' as const,
  tool_use_id: TOOL_ID,
  kind: 'search' as const,
  content: [
    {
      type: 'web_search_result' as const,
      url: PAPER_URL,
      title: 'Attention Is All You Need',
      snippet: 'Transformer',
      site_icon: null,
      site_name: 'example.edu',
      encrypted_content: '',
      page_age: null,
    },
  ],
}

const toolEvents: MessageStreamEvent[] = [
  messageStart,
  { type: 'content_block_start', index: 0, content_block: toolUse },
  { type: 'content_block_stop', index: 0 },
  { type: 'content_block_start', index: 1, content_block: toolResult },
  { type: 'content_block_stop', index: 1 },
  textStart(2),
  textDelta(2, TOOL_TEXT),
  textStop(2),
  finish('end_turn', { usage: usageFinal }),
  messageStop,
]

const completeEvents = closedAnswer(FULL_TEXT, 'end_turn', {
  title: TITLE,
  usage: usageFinal,
  citation: true,
})

const interruptEvents = openedAnswer(TEXT_HEAD)

const refusalEvents = closedAnswer(REFUSAL_TEXT, 'refusal', { usage: usageFinal })

const maxTokensEvents = closedAnswer(TEXT_HEAD, 'max_tokens', { usage: usageFinal })

const messagesCompleteEvents: MessageStreamEvent[] = [
  messageStart,
  thinkingStart,
  thinkingDelta,
  signatureDelta,
  thinkingStop,
  textStart(1),
  textDelta(1, FULL_TEXT),
  citationDelta,
  textStop(1),
  finish('end_turn', { title: TITLE, usage: usageFinal }),
  messageStop,
]

const messagesRefusalEvents = closedAnswer(REFUSAL_TEXT, 'refusal', {
  usage: usageFinal,
  stopDetails: { type: 'refusal', category: null, explanation: null },
})

const kept = (
  text: string,
  options: Partial<SampleRetention> & Pick<SampleRetention, 'status'>
): SampleRetention => ({
  thinking: THINKING,
  thinkingSignature: '',
  text,
  citationUrls: [],
  toolUseIds: [],
  ...options,
})

const chatFrame = (
  delta: Record<string, unknown>,
  finishReason: string | null,
  extra: { usage?: Record<string, unknown>; serverToolEvent?: Record<string, unknown> } = {}
) => ({
  id: SAMPLE_MESSAGE_ID,
  model: SAMPLE_MODEL,
  choices: [
    {
      index: 0,
      delta,
      finish_reason: finishReason,
      ...(extra.serverToolEvent ? { server_tool_event: extra.serverToolEvent } : {}),
    },
  ],
  ...(extra.usage ? { usage: extra.usage } : {}),
})

const chatAnswer = (text: string, annotations?: unknown[]) => [
  chatFrame({ reasoning_content: THINKING }, null),
  chatFrame(annotations ? { content: text, annotations } : { content: text }, null),
]

const chatTerminal = (finishReason: string) =>
  chatFrame(finishReason === 'stop' ? { title: TITLE } : {}, finishReason, { usage: chatUsage })

const created = {
  type: 'response.created',
  response: { id: SAMPLE_MESSAGE_ID, model: SAMPLE_MODEL },
}

const responseAnswer = (text: string, annotation = false) => [
  created,
  { type: 'response.reasoning_text.delta', output_index: 0, delta: THINKING },
  { type: 'response.output_text.delta', output_index: 1, delta: text },
  ...(annotation
    ? [
        {
          type: 'response.output_text.annotation.added',
          output_index: 1,
          annotation: citationWire,
        },
      ]
    : []),
]

const responseTerminal = (
  type: 'response.completed' | 'response.incomplete',
  extra: Record<string, unknown>
) => ({
  type,
  response: { id: SAMPLE_MESSAGE_ID, model: SAMPLE_MODEL, usage: responsesUsage, ...extra },
})

const toolCall = {
  id: TOOL_ID,
  kind: 'search',
  action: { type: 'search', queries: ['attention paper'] },
}

const toolSources = {
  ...toolCall,
  status: 'completed',
  sources: [
    {
      url: PAPER_URL,
      title: 'Attention Is All You Need',
      snippet: 'Transformer',
      site_name: 'example.edu',
      site_icon: null,
      published_at: null,
    },
  ],
}

const streamFailure = {
  frame: { error: { message: 'upstream timeout', type: 'server_error' } },
  message: 'upstream timeout',
}

const responseFailure = {
  frame: {
    type: 'response.failed',
    response: {
      id: SAMPLE_MESSAGE_ID,
      model: SAMPLE_MODEL,
      error: { message: 'upstream timeout' },
    },
  },
  message: 'upstream timeout',
}

const messagesFailure = {
  frame: { type: 'error', error: { message: 'upstream timeout', type: 'api_error' } },
  message: 'upstream timeout',
}

const completeRetention = kept(FULL_TEXT, {
  status: 'done',
  stopReason: 'end_turn',
  citationUrls: [PAPER_URL],
  usageOutputTokens: 12,
  title: TITLE,
})

const interruptRetention = kept(TEXT_HEAD, {
  status: 'error',
  errorKind: 'interrupted',
  errorMessage: '',
})

const refusalRetention = kept('', {
  status: 'done',
  stopReason: 'refusal',
  thinking: '',
  deliveredThinking: THINKING,
  deliveredText: REFUSAL_TEXT,
  usageOutputTokens: 12,
})

const failedRetention = kept(TEXT_HEAD, {
  status: 'error',
  errorKind: 'stream',
  errorMessage: 'upstream timeout',
})

const maxTokensRetention = kept(TEXT_HEAD, {
  status: 'done',
  stopReason: 'max_tokens',
  usageOutputTokens: 12,
})

const toolRetention: SampleRetention = {
  status: 'done',
  stopReason: 'end_turn',
  thinking: '',
  thinkingSignature: '',
  text: TOOL_TEXT,
  citationUrls: [],
  toolUseIds: [TOOL_ID],
  usageOutputTokens: 12,
}

const sample = (
  protocol: ProtocolName,
  scenario: ProtocolScenario,
  frames: unknown[],
  events: MessageStreamEvent[],
  retention: SampleRetention,
  failure?: ProtocolSample['failure']
): ProtocolSample => ({
  protocol,
  scenario,
  frames,
  events,
  retention,
  ...(failure ? { failure } : {}),
})

export const protocolSamples: ProtocolSample[] = [
  sample('messages', 'complete', messagesCompleteEvents, messagesCompleteEvents, {
    ...completeRetention,
    thinkingSignature: SAMPLE_MESSAGE_ID,
  }),
  sample('messages', 'interrupted', interruptEvents, interruptEvents, interruptRetention),
  sample('messages', 'refusal', messagesRefusalEvents, messagesRefusalEvents, refusalRetention),
  sample('messages', 'failed', interruptEvents, interruptEvents, failedRetention, messagesFailure),
  sample('messages', 'max_tokens', maxTokensEvents, maxTokensEvents, maxTokensRetention),
  sample('messages', 'tool', toolEvents, toolEvents, toolRetention),

  sample(
    'chat-completions',
    'complete',
    [...chatAnswer(FULL_TEXT, [citationWire]), chatTerminal('stop')],
    completeEvents,
    completeRetention
  ),
  sample(
    'chat-completions',
    'interrupted',
    chatAnswer(TEXT_HEAD),
    interruptEvents,
    interruptRetention
  ),
  sample(
    'chat-completions',
    'refusal',
    [...chatAnswer(REFUSAL_TEXT), chatFrame({}, 'content_filter', { usage: chatUsage })],
    refusalEvents,
    refusalRetention
  ),
  sample(
    'chat-completions',
    'failed',
    chatAnswer(TEXT_HEAD),
    interruptEvents,
    failedRetention,
    streamFailure
  ),
  sample(
    'chat-completions',
    'max_tokens',
    [...chatAnswer(TEXT_HEAD), chatFrame({}, 'length', { usage: chatUsage })],
    maxTokensEvents,
    maxTokensRetention
  ),
  sample(
    'chat-completions',
    'tool',
    [
      chatFrame({}, null, { serverToolEvent: { type: 'call_started', call: toolCall } }),
      chatFrame({}, null, { serverToolEvent: { type: 'call_completed', call: toolSources } }),
      chatFrame({ content: TOOL_TEXT }, null),
      chatFrame({}, 'stop', { usage: chatUsage }),
    ],
    toolEvents,
    toolRetention
  ),

  sample(
    'responses',
    'complete',
    [...responseAnswer(FULL_TEXT, true), responseTerminal('response.completed', { title: TITLE })],
    completeEvents,
    completeRetention
  ),
  sample(
    'responses',
    'interrupted',
    responseAnswer(TEXT_HEAD),
    interruptEvents,
    interruptRetention
  ),
  sample(
    'responses',
    'refusal',
    [
      ...responseAnswer(REFUSAL_TEXT),
      responseTerminal('response.incomplete', { incomplete_details: { reason: 'content_filter' } }),
    ],
    refusalEvents,
    refusalRetention
  ),
  sample(
    'responses',
    'failed',
    responseAnswer(TEXT_HEAD),
    interruptEvents,
    failedRetention,
    responseFailure
  ),
  sample(
    'responses',
    'max_tokens',
    [
      ...responseAnswer(TEXT_HEAD),
      responseTerminal('response.incomplete', {
        incomplete_details: { reason: 'max_output_tokens' },
      }),
    ],
    maxTokensEvents,
    maxTokensRetention
  ),
  sample(
    'responses',
    'tool',
    [
      created,
      {
        type: 'response.output_item.added',
        output_index: 0,
        item: { type: 'web_search_call', ...toolCall },
      },
      {
        type: 'response.output_item.done',
        output_index: 0,
        item: { type: 'web_search_call', ...toolSources },
      },
      { type: 'response.output_text.delta', output_index: 1, delta: TOOL_TEXT },
      { type: 'response.content_part.done', output_index: 1 },
      responseTerminal('response.completed', {}),
    ],
    toolEvents,
    toolRetention
  ),
]

export const encodeEventStream = (frames: readonly unknown[]): string =>
  frames
    .map((frame) => {
      const eventName =
        typeof frame === 'object' &&
        frame !== null &&
        'type' in frame &&
        typeof frame.type === 'string'
          ? frame.type
          : 'message'
      return `event: ${eventName}\ndata: ${JSON.stringify(frame)}\n\n`
    })
    .join('')

export const sampleRequest: CreateMessageRequest = {
  model: 'deepseek-flash',
  system: '你是论文讨论助手。回答时标明依据。',
  messages: [{ role: 'user', content: '这篇论文的主要结论是什么？' }],
  thinking: { type: 'enabled' },
  tools: [{ type: 'deepseek_web_search', name: 'deepseek_web_search' }],
  safety_check: { level: 'high' },
  title: { enabled: true },
}

export const continuationRequest: CreateMessageRequest = {
  model: 'deepseek-flash',
  system: '你是论文讨论助手。回答时标明依据。',
  messages: [
    { role: 'user', content: '这篇论文的主要结论是什么？' },
    {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: THINKING, signature: 'sig-sample-1' },
        { type: 'text', text: TEXT_HEAD },
      ],
    },
  ],
  thinking: { type: 'enabled' },
  tools: [{ type: 'deepseek_web_search', name: 'deepseek_web_search' }],
  safety_check: { level: 'high' },
}

export const expectedMessagesRequest = {
  ...sampleRequest,
  output_config: { effort: 'high' },
  stream: true,
}

export const expectedChatRequest = {
  model: 'deepseek-flash',
  messages: [
    { role: 'system', content: '你是论文讨论助手。回答时标明依据。' },
    { role: 'user', content: '这篇论文的主要结论是什么？' },
  ],
  thinking: { type: 'enabled' },
  reasoning_effort: 'high',
  tools: [{ type: 'deepseek_web_search' }],
  safety_check: { level: 'high' },
  title: { enabled: true },
  stream: true,
}

export const expectedResponsesRequest = {
  model: 'deepseek-flash',
  instructions: '你是论文讨论助手。回答时标明依据。',
  input: [
    {
      type: 'message',
      role: 'user',
      content: '这篇论文的主要结论是什么？',
    },
  ],
  reasoning: { effort: 'high' },
  tools: [{ type: 'deepseek_web_search' }],
  safety_check: { level: 'high' },
  title: { enabled: true },
  stream: true,
}

export const expectedMessagesContinuation = {
  ...continuationRequest,
  output_config: { effort: 'high' },
  stream: true,
}

export const expectedChatContinuation = {
  model: 'deepseek-flash',
  messages: [
    { role: 'system', content: '你是论文讨论助手。回答时标明依据。' },
    { role: 'user', content: '这篇论文的主要结论是什么？' },
    {
      role: 'assistant',
      content: TEXT_HEAD,
      reasoning_content: THINKING,
      prefix: true,
    },
  ],
  thinking: { type: 'enabled' },
  reasoning_effort: 'high',
  tools: [{ type: 'deepseek_web_search' }],
  safety_check: { level: 'high' },
  stream: true,
}

export const expectedResponsesContinuation = {
  model: 'deepseek-flash',
  instructions: '你是论文讨论助手。回答时标明依据。',
  input: [
    { type: 'message', role: 'user', content: '这篇论文的主要结论是什么？' },
    {
      type: 'message',
      role: 'assistant',
      content: [{ type: 'output_text', text: TEXT_HEAD }],
    },
  ],
  reasoning: { effort: 'high' },
  tools: [{ type: 'deepseek_web_search' }],
  safety_check: { level: 'high' },
  stream: true,
}
