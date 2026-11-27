import { recordQuota } from './quotas.js'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { isAndroidHost } from '../platform/android.js'
import { currentWorkspace } from '../workspaceCopies.js'
import type { ReplyBlock } from '../chat/types.js'
import { fetch as nativeFetch } from '@tauri-apps/plugin-http'
import { apiUrl, normalizeApiBaseUrl } from './config.js'

export const legacyKeyStorage = 'chat-demo:api-key'
export const previewCredentialStorage = (baseUrl: string, serviceId?: string) =>
  `${legacyKeyStorage}:${JSON.stringify([normalizeApiBaseUrl(baseUrl), serviceId ?? null])}`

const routes = {
  balance: ['GET', '/user/balance'],
  messages: ['POST', '/anthropic/v1/messages'],
  anthropic: ['POST', '/messages'],
  gemini: ['POST', '/models'],
  chat: ['POST', '/chat/completions'],
  chatPrefix: ['POST', '/beta/chat/completions'],
  responses: ['POST', '/responses'],
  uploadFile: ['POST', '/anthropic/v1/files'],
  deleteFile: ['DELETE', '/anthropic/v1/files'],
  transcribe: ['POST', '/v1/tools/asr'],
  synthesize: ['POST', '/v1/tools/tts'],
  imageGenerate: ['POST', '/images/generations'],
  imageEdit: ['POST', '/images/edits'],
} as const

export type ModelOperation = keyof typeof routes
export type ModelRequest = {
  body?: string | FormData
  signal?: AbortSignal
  fileId?: string
  model?: string
  filesBeta?: boolean
  serviceId?: string
  generation?: GenerationIdentity & { baseBlocks: ReplyBlock[] }
}

export type GenerationIdentity = { taskId: string; sessionId: string; replyId: string }

export class GenerationTerminalError extends Error {
  constructor(readonly reason: 'stopped' | 'timeout') {
    super(reason === 'stopped' ? 'Generation stopped' : 'Generation timed out')
  }
}

type ResponseHead = {
  quota?: Record<string,string>
  status: number
  statusText: string
  contentType: string | null
  hasBody: boolean
}

export const inNativeHost = (): boolean => typeof window !== 'undefined' && isTauri()

export const readLegacyKey = (): string | null => {
  try {
    return localStorage.getItem(legacyKeyStorage)
  } catch {
    return null
  }
}

export const credentialStatus = (baseUrl: string, serviceId?: string): Promise<boolean> =>
  invoke('model_credential_status', { baseUrl, serviceId })

export const importLegacyCredential = (baseUrl: string, secret: string): Promise<void> =>
  invoke('model_credential_import', { baseUrl, secret })

export const verifyNativeCredential = (baseUrl: string, secret: string, serviceId?: string): Promise<number> =>
  invoke('model_credential_verify', { baseUrl, secret, serviceId })

export const copyLegacyCredentialToProfile = (baseUrl: string, serviceId: string): Promise<boolean> =>
  invoke('model_credential_copy_legacy', { baseUrl, serviceId })

const requestFrame = async (baseUrl: string, operation: ModelOperation, init: ModelRequest) => {
  const { body, fileId, filesBeta, serviceId, signal, generation } = init
  const content =
    body === undefined
      ? null
      : new Request('https://localhost/', {
          method: 'POST',
          body,
          headers: typeof body === 'string' ? { 'Content-Type': 'application/json' } : undefined,
        })
  const header = new TextEncoder().encode(
    JSON.stringify({
      baseUrl,
      operation,
      fileId,
      filesBeta,
      model: init.model,
      serviceId,
      generation: generation ? { ...generation, workspace: currentWorkspace } : undefined,
      contentType: content?.headers.get('Content-Type'),
    })
  )
  const bytes = content ? new Uint8Array(await content.arrayBuffer()) : new Uint8Array(0)
  signal?.throwIfAborted()
  const frame = new Uint8Array(4 + header.length + bytes.length)
  new DataView(frame.buffer).setUint32(0, header.length, true)
  frame.set(header, 4)
  frame.set(bytes, 4 + header.length)
  return frame
}

export const listNativeRecoverableCompletions = (): Promise<GenerationIdentity[]> =>
  isAndroidHost()
    ? invoke('generation_replay_list', { workspace: currentWorkspace })
    : Promise.resolve([])

const generationParams = (taskId: string) => ({ taskId, workspace: currentWorkspace })

export const acknowledgeNativeCompletion = (taskId: string): Promise<void> =>
  isAndroidHost()
    ? invoke('generation_replay_acknowledge', generationParams(taskId))
    : Promise.resolve()

const cancelNativeCompletion = (taskId: string) =>
  invoke('generation_replay_cancel', generationParams(taskId)).catch(() => {})

export async function resumeNativeCompletion(taskId: string, signal?: AbortSignal) {
  const params = generationParams(taskId)
  const onAbort = () => { void cancelNativeCompletion(taskId) }
  const unsubscribe = () => signal?.removeEventListener('abort', onAbort)
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    signal?.throwIfAborted()
    const result = await invoke<{ head: ResponseHead; baseBlocks: ReplyBlock[]; operation: ModelOperation } | null>(
      'generation_replay_attach', params
    )
    signal?.throwIfAborted()
    if (!result) {
      unsubscribe()
      return null
    }
    const { head, baseBlocks } = result
    let offset = 0
    const body = head.hasBody ? new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          signal?.throwIfAborted()
          const frame = new Uint8Array(await invoke<ArrayBuffer>('generation_replay_read', { ...params, offset }))
          signal?.throwIfAborted()
          if (frame.length > 1 && frame[0] === 1) {
            const bytes = frame.subarray(1)
            offset += bytes.length
            controller.enqueue(bytes)
            return
          }
          if (frame.length !== 1 || frame[0] === undefined || frame[0] > 3 || frame[0] === 1) {
            throw new Error('Invalid generation stream frame')
          }
          if (frame[0] !== 0) {
            throw new GenerationTerminalError(frame[0] === 2 ? 'stopped' : 'timeout')
          }
          controller.close()
        } catch (error) {
          controller.error(error)
        }
        unsubscribe()
      },
      // Reader disposal detaches this WebView. Explicit abort cancels the host task.
      cancel: unsubscribe,
    }, { highWaterMark: 0 }) : null
    if (!body) {
      unsubscribe()
    }
    return {
      baseBlocks,
      operation: result.operation,
      response: new Response(body, {
        status: head.status,
        statusText: head.statusText,
        headers: { ...head.quota, ...(head.contentType ? { 'Content-Type': head.contentType } : {}) },
      }),
    }
  } catch (error) {
    unsubscribe()
    throw error
  }
}

async function nativeModelRequest(
  baseUrl: string,
  operation: ModelOperation,
  init: ModelRequest
): Promise<Response> {
  const { signal } = init
  if (init.generation && isAndroidHost()) {
    const { taskId } = init.generation
    await invoke('generation_replay_open', await requestFrame(baseUrl, operation, init))
    if (signal?.aborted) {
      await cancelNativeCompletion(taskId)
    }
    const result = await resumeNativeCompletion(taskId, signal)
    if (!result) {
      throw new Error('Generation response is unavailable')
    }
    return result.response
  }
  const rid = await invoke<number>('model_http_open', await requestFrame(baseUrl, operation, init))
  let closed = false
  const close = () => {
    if (!closed) {
      closed = true
      signal?.removeEventListener('abort', close)
      void invoke('model_http_close', { rid }).catch(() => {})
    }
  }
  signal?.addEventListener('abort', close, { once: true })

  try {
    signal?.throwIfAborted()
    const head = await invoke<ResponseHead>('model_http_send', { rid })
    signal?.throwIfAborted()
    const body = head.hasBody
      ? new ReadableStream<Uint8Array>(
          {
            async pull(controller) {
              try {
                signal?.throwIfAborted()
                const frame = new Uint8Array(await invoke<ArrayBuffer>('model_http_read', { rid }))
                signal?.throwIfAborted()
                if (frame[0] === 1) {
                  controller.enqueue(frame.subarray(1))
                } else if (frame.length === 1 && frame[0] === 0) {
                  close()
                  controller.close()
                } else {
                  throw new Error('Invalid model response frame')
                }
              } catch (error) {
                close()
                controller.error(signal?.aborted ? signal.reason : error)
              }
            },
            cancel: close,
          },
          { highWaterMark: 0 }
        )
      : null
    if (!body) {
      close()
    }
    return new Response(body, {
      status: head.status,
      statusText: head.statusText,
      headers: { ...head.quota, ...(head.contentType ? { 'Content-Type': head.contentType } : {}) },
    })
  } catch (error) {
    close()
    signal?.throwIfAborted()
    throw error
  }
}

/** The old browser preview path remains available for fixtures and development. */
const previewRequest = (baseUrl: string, operation: ModelOperation, init: ModelRequest) => {
  const [method, route] = routes[operation]
  const path = operation === 'gemini'
    ? `/models/${encodeURIComponent(init.model ?? '')}:streamGenerateContent?alt=sse`
    : init.fileId ? `${route}/${encodeURIComponent(init.fileId)}` : route
  const key = localStorage.getItem(previewCredentialStorage(
    baseUrl,
    init.serviceId?.startsWith('model-') ? init.serviceId : undefined
  )) ?? ''
  const headers = new Headers(
    route.startsWith('/anthropic/') ? { 'x-api-key': key } : { Authorization: `Bearer ${key}` }
  )
  if (operation === 'anthropic') {
    headers.delete('Authorization')
    headers.set('x-api-key', key)
    headers.set('anthropic-version', '2023-06-01')
  } else if (operation === 'gemini') {
    headers.delete('Authorization')
    headers.set('x-goog-api-key', key)
  }
  if (init.filesBeta) {
    headers.set('anthropic-beta', 'files-api-2025-04-14')
  }
  if (typeof init.body === 'string') {
    headers.set('Content-Type', 'application/json')
  }
  if (
    operation === 'messages' ||
    operation === 'chat' ||
    operation === 'chatPrefix' ||
    operation === 'responses'
  ) {
    headers.set('Accept', 'text/event-stream')
  }
  return nativeFetch(apiUrl(baseUrl, path), {
    method,
    headers,
    body: init.body,
    signal: init.signal,
    maxRedirections: 0,
  })
}

export const sendModelRequest = async (baseUrl: string, operation: ModelOperation, init: ModelRequest) => {
  const response = inNativeHost() ? await nativeModelRequest(baseUrl,operation,init) : await previewRequest(baseUrl,operation,init)
  if (init.serviceId?.startsWith('model-')) { recordQuota(baseUrl,init.serviceId,response.headers) }
  return response
}

export type ToolHttpFetchOptions = {
  url: string
  method?: 'GET' | 'POST'
  headers?: Record<string, string>
  body?: string | Uint8Array
  serviceId?: string
  allowRedirects?: boolean
  requireHttps?: boolean
  maxResponseBytes?: number
  signal?: AbortSignal
}

export async function nativeToolFetch(options: ToolHttpFetchOptions): Promise<Response> {
  if (!inNativeHost()) {
    const fetchBody: BodyInit | undefined =
      options.body === undefined
        ? undefined
        : typeof options.body === 'string'
          ? options.body
          : new Blob([options.body as BlobPart])
    return nativeFetch(options.url, {
      method: options.method ?? 'GET',
      headers: options.headers,
      body: fetchBody,
      signal: options.signal,
      maxRedirections: options.allowRedirects ? 5 : 0,
    })
  }
  const { signal } = options
  const bodyBytes =
    typeof options.body === 'string'
      ? new TextEncoder().encode(options.body)
      : (options.body ?? new Uint8Array(0))
  const header = new TextEncoder().encode(
    JSON.stringify({
      url: options.url,
      method: options.method ?? 'GET',
      headers: options.headers ?? {},
      serviceId: options.serviceId ?? null,
      allowRedirects: options.allowRedirects ?? false,
      requireHttps: options.requireHttps ?? false,
      maxResponseBytes: options.maxResponseBytes ?? 8 * 1024 * 1024,
    })
  )
  signal?.throwIfAborted()
  const frame = new Uint8Array(4 + header.byteLength + bodyBytes.byteLength)
  new DataView(frame.buffer).setUint32(0, header.byteLength, true)
  frame.set(header, 4)
  frame.set(bodyBytes, 4 + header.byteLength)
  const rid = await invoke<number>('tool_http_open', frame)
  let closed = false
  const close = () => {
    if (!closed) {
      closed = true
      signal?.removeEventListener('abort', close)
      void invoke('tool_http_close', { rid }).catch(() => {})
    }
  }
  signal?.addEventListener('abort', close, { once: true })
  try {
    signal?.throwIfAborted()
    const raw = await invoke<ArrayBuffer>('tool_http_run', { rid })
    signal?.throwIfAborted()
    const view = new DataView(raw)
    if (raw.byteLength < 4) {
      throw new Error('Invalid tool response frame')
    }
    const headLen = view.getUint32(0, true)
    if (4 + headLen > raw.byteLength) {
      throw new Error('Invalid tool response header')
    }
    const head: { status: number; statusText: string; contentType: string | null } = JSON.parse(
      new TextDecoder().decode(new Uint8Array(raw, 4, headLen))
    )
    const body = new Uint8Array(raw, 4 + headLen)
    return new Response(body.byteLength > 0 ? body : null, {
      status: head.status,
      statusText: head.statusText,
      headers: head.contentType ? { 'Content-Type': head.contentType } : undefined,
    })
  } finally {
    close()
  }
}
