export class ToolServiceError extends Error {
  readonly status: number
  readonly retryable: boolean

  constructor(status: number) {
    super(`Tool service returned HTTP ${status}`)
    this.name = 'ToolServiceError'
    this.status = status
    this.retryable = status === 408 || status === 429 || status >= 500
  }
}

export const readResponseBytes = async (
  response: Response,
  limit: number,
  signal: AbortSignal
): Promise<Uint8Array> => {
  signal.throwIfAborted()
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw new ToolServiceError(response.status)
  }
  const advertised = Number(response.headers.get('content-length'))
  if (Number.isFinite(advertised) && advertised > limit) {
    await response.body?.cancel().catch(() => {})
    throw new Error('Tool service response exceeded the byte limit')
  }
  if (!response.body) {
    return new Uint8Array()
  }
  const reader = response.body.getReader()
  const cancel = () => {
    void reader.cancel(signal.reason).catch(() => {})
  }
  signal.addEventListener('abort', cancel, { once: true })
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    for (;;) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) {
        break
      }
      length += value.byteLength
      if (length > limit) {
        throw new Error('Tool service response exceeded the byte limit')
      }
      chunks.push(value)
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

export const readJson = async (
  response: Response,
  limit: number,
  signal: AbortSignal
): Promise<unknown> => {
  const bytes = await readResponseBytes(response, limit, signal)
  try {
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    throw new Error('Tool service returned invalid JSON')
  }
}

export const webUrl = (raw: string): string => {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('Tool URL must be absolute')
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) {
    throw new Error('Tool URL must use HTTP or HTTPS without embedded credentials')
  }
  return url.href
}
