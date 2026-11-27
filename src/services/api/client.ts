import { fetch as nativeFetch } from '@tauri-apps/plugin-http'
import { translate, type TranslationMessage } from '../../i18n/index.js'
import { apiUrl } from './config.js'
import {
  inNativeHost,
  sendModelRequest,
  verifyNativeCredential,
  type ModelOperation,
  type ModelRequest,
} from './nativeModelTransport.js'
import { imageToolPayload, type ImageToolRound } from './imageTool.js'
import { readMessageEvent } from './parseEvent.js'
import { toMessagesRequest } from './protocolRequests.js'
import { readServerSentEvents } from './sse.js'
import type {
  ApiErrorBody,
  CreateMessageRequest,
  FileObject,
  FilePurpose,
  MessageStreamEvent,
  ReasoningEffort,
} from './types.js'

/** 构建期 API 地址，默认 https://api.deepseek.com；本地开发支持开发服务器代理 */
export const API_ORIGIN = __API_ORIGIN__
export type ApiErrorKind =
  /** 非 2xx 响应 */
  | 'http'
  /** 流中返回的错误帧（如等待生成超时），随后连接关闭 */
  | 'stream'
  /** 请求没有到达服务端（断网、跨域被拦截等） */
  | 'network'
  /** 流在 message_stop 之前结束 */
  | 'interrupted'
  /** 响应不符合协议（如非 SSE 响应） */
  | 'protocol'

export class ApiError extends Error {
  readonly localMessage?: TranslationMessage

  constructor(
    readonly kind: ApiErrorKind,
    message: string | TranslationMessage,
    readonly status?: number
  ) {
    super(typeof message === 'string' ? message : translate(message.key, message.params))
    this.name = 'ApiError'
    this.localMessage = typeof message === 'string' ? undefined : message
  }
}

const isErrorBody = (value: unknown): value is ApiErrorBody =>
  typeof value === 'object' &&
  value !== null &&
  'error' in value &&
  typeof (value as ApiErrorBody).error?.message === 'string'

export const readErrorResponse = async (
  response: Response,
  kind: 'http' | 'protocol' = 'http',
  fallback = response.statusText
): Promise<ApiError> => {
  const text = await response.text().catch(() => '')
  let message = text || fallback
  try {
    const body: unknown = JSON.parse(text)
    if (isErrorBody(body)) {
      message = body.error.message
    }
  } catch {
    // 非 JSON 响应体直接展示原文
  }
  return new ApiError(kind, message, response.status)
}

export const request = async (
  baseUrl: string,
  operation: ModelOperation,
  init: ModelRequest = {}
): Promise<Response> => {
  let response: Response
  try {
    response = await sendModelRequest(baseUrl, operation, init)
  } catch (error) {
    if (init.signal?.aborted) {
      throw error
    }
    throw new ApiError('network', error instanceof Error ? error.message : String(error))
  }
  if (!response.ok) {
    throw await readErrorResponse(response)
  }
  return response
}

/** 用 GET /models 校验 API Key（不产生费用） */
export const verifyApiKey = async (apiKey: string, baseUrl = API_ORIGIN, serviceId?: string): Promise<void> => {
  if (inNativeHost()) {
    let status: number
    try {
      status = await verifyNativeCredential(baseUrl, apiKey, serviceId)
    } catch (error) {
      throw new ApiError('network', error instanceof Error ? error.message : String(error))
    }
    if (status < 200 || status >= 300) {
      throw new ApiError('http', `HTTP ${status}`, status)
    }
  } else {
    const response = await nativeFetch(apiUrl(baseUrl, '/models'), {
      headers: { Authorization: `Bearer ${apiKey}` },
      maxRedirections: 0,
    }).catch((error: unknown) => {
      throw new ApiError('network', error instanceof Error ? error.message : String(error))
    })
    if (!response.ok) {
      throw await readErrorResponse(response)
    }
    await response.body?.cancel()
  }
}

export type BalanceInfo = {
  currency: string
  total_balance: string
  granted_balance: string
  topped_up_balance: string
}

export const getBalance = async (
  baseUrl = API_ORIGIN,
  signal?: AbortSignal,
  serviceId?: string
): Promise<BalanceInfo[]> => {
  const response = await request(baseUrl, 'balance', { signal, serviceId })
  const body = (await response.json()) as { balance_infos?: BalanceInfo[] }
  return Array.isArray(body.balance_infos) ? body.balance_infos : []
}

/**
 * POST /anthropic/v1/files 上传附件（不设过期时间，会话里的历史附件一直可用）。
 * purpose 为 null 时不传该字段（图片）；purpose 必须排在 file 之前。
 */
export const uploadFile = async (
  file: File,
  purpose: FilePurpose | null,
  signal?: AbortSignal,
  baseUrl = API_ORIGIN,
  serviceId?: string
): Promise<FileObject> => {
  const form = new FormData()
  if (purpose) {
    form.append('purpose', purpose)
  }
  form.append('file', file)
  const response = await request(baseUrl, 'uploadFile', {
    filesBeta: true,
    body: form,
    signal,
    serviceId,
  })
  return (await response.json()) as FileObject
}

/** DELETE /anthropic/v1/files/{file_id} */
export const deleteFile = async (fileId: string, baseUrl = API_ORIGIN, serviceId?: string): Promise<void> => {
  const response = await request(baseUrl, 'deleteFile', { fileId, filesBeta: true, serviceId })
  await response.body?.cancel()
}

const hasFile = (body: CreateMessageRequest) =>
  body.messages.some(
    (message) =>
      typeof message.content !== 'string' &&
      message.content.some((block) => block.type === 'image' || block.type === 'document')
  )

/**
 * POST /anthropic/v1/messages（stream: true），逐个产出流式事件，收到 message_stop 时结束。
 * ping、保活注释与无法解析的内容不产出；中止请求时抛出 signal 的 AbortError。
 */
export async function* streamMessage(
  body: CreateMessageRequest,
  signal: AbortSignal,
  options: { baseUrl?: string; serviceId?: string; reasoningEffort?: ReasoningEffort; generation?: ModelRequest['generation'] } = {}
): AsyncGenerator<MessageStreamEvent> {
  const response = await request(options.baseUrl ?? API_ORIGIN, 'messages', {
    filesBeta: hasFile(body),
    body: JSON.stringify(imageToolPayload('messages', toMessagesRequest(body, options.reasoningEffort ?? 'high'), body.imageTool)),
    signal,
    serviceId: options.serviceId,
    generation: options.generation,
  })
  yield* decodeMessageResponse(response, signal, body.imageTool?.observe)
}

export async function* decodeMessageResponse(response: Response, signal: AbortSignal, observe?: ImageToolRound['observe']): AsyncGenerator<MessageStreamEvent> {
  const contentType = response.headers.get('Content-Type') ?? ''
  if (!response.body || !contentType.includes('text/event-stream')) {
    throw await readErrorResponse(response, 'protocol', '')
  }
  for await (const { event: eventName, data } of readServerSentEvents(response.body, signal)) {
    let payload: unknown
    try {
      payload = JSON.parse(data)
    } catch {
      if (eventName !== 'error') {
        continue
      }
    }
    if (isErrorBody(payload)) {
      throw new ApiError('stream', payload.error.message)
    }
    if (eventName === 'error') {
      throw new ApiError('stream', data)
    }
    observe?.(payload)
    const event = readMessageEvent(payload)
    if (!event) {
      continue
    }
    yield event
    if (event.type === 'message_stop') {
      return
    }
  }
  // 服务端没有提供错误内容时保持为空，不推测断流原因。
  throw new ApiError('interrupted', '')
}
