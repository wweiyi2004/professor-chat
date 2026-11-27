import { readJson } from './http.js'

const mcpResponseLimit = 8 * 1024 * 1024

export type McpCall = {
  jsonrpc: '2.0'
  id: number
  method: string
  params?: Record<string, unknown>
}

export type McpNotification = {
  jsonrpc: '2.0'
  method: string
  params?: Record<string, unknown>
}

export type McpRequest = McpCall | McpNotification

export type McpTransport = {
  request(message: McpRequest, signal: AbortSignal): Promise<Response>
}

export type McpTool = {
  name: string
  title?: string
  description?: string
  inputSchema: Record<string, unknown>
}

export type McpTextContent = { type: 'text'; text: string }
export type McpResourceContent = {
  type: 'resource'
  resource: {
    uri: string
    mimeType?: string
    text?: string
    blob?: string
  }
}
export type McpContent = McpTextContent | McpResourceContent

export type McpToolResult = {
  content: McpContent[]
  structuredContent?: Record<string, unknown>
  isError: boolean
}

export type McpCallOptions = {
  signal: AbortSignal
  idempotencyKey?: string
  maxResponseBytes?: number
}

export class McpError extends Error {
  readonly code: number

  constructor(code: number, message: string) {
    super(message)
    this.name = 'McpError'
    this.code = code
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const readContent = (value: unknown): McpContent => {
  if (!isRecord(value)) {
    throw new Error('MCP tool returned invalid content')
  }
  if (value.type === 'text' && typeof value.text === 'string') {
    return { type: 'text', text: value.text }
  }
  if (value.type === 'resource' && isRecord(value.resource)) {
    const resource = value.resource
    if (
      typeof resource.uri !== 'string' ||
      (resource.mimeType !== undefined && typeof resource.mimeType !== 'string') ||
      (resource.text !== undefined && typeof resource.text !== 'string') ||
      (resource.blob !== undefined && typeof resource.blob !== 'string')
    ) {
      throw new Error('MCP tool returned an invalid resource')
    }
    return {
      type: 'resource',
      resource: {
        uri: resource.uri,
        ...(typeof resource.mimeType === 'string' ? { mimeType: resource.mimeType } : {}),
        ...(typeof resource.text === 'string' ? { text: resource.text } : {}),
        ...(typeof resource.blob === 'string' ? { blob: resource.blob } : {}),
      },
    }
  }
  throw new Error('MCP tool returned unsupported content')
}

export class McpClient {
  serverInfo: { name: string; version: string }
  protocolVersion: string
  private readonly transport: McpTransport
  private nextId = 1

  private constructor(
    transport: McpTransport,
    protocolVersion: string,
    serverInfo: { name: string; version: string }
  ) {
    this.transport = transport
    this.protocolVersion = protocolVersion
    this.serverInfo = serverInfo
  }

  static async connect(transport: McpTransport, signal: AbortSignal): Promise<McpClient> {
    const client = new McpClient(transport, '', { name: '', version: '' })
    const result = await client.request(
      'initialize',
      {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'Professor Chat', version: '0.1.2' },
      },
      signal
    )
    if (
      !isRecord(result) ||
      typeof result.protocolVersion !== 'string' ||
      !isRecord(result.serverInfo) ||
      typeof result.serverInfo.name !== 'string' ||
      typeof result.serverInfo.version !== 'string'
    ) {
      throw new Error('MCP server returned an invalid initialize result')
    }
    client.protocolVersion = result.protocolVersion
    client.serverInfo = { name: result.serverInfo.name, version: result.serverInfo.version }
    await client.notify('notifications/initialized', undefined, signal)
    return client
  }

  private async readResponse(
    response: Response,
    id: number,
    signal: AbortSignal,
    limit: number
  ): Promise<unknown> {
    const payload = await readJson(response, limit, signal)
    if (!isRecord(payload) || payload.jsonrpc !== '2.0' || payload.id !== id) {
      throw new Error('MCP server returned a mismatched JSON-RPC response')
    }
    if (isRecord(payload.error)) {
      throw new McpError(
        typeof payload.error.code === 'number' ? payload.error.code : -32603,
        typeof payload.error.message === 'string' ? payload.error.message : 'MCP request failed'
      )
    }
    return payload.result
  }

  private async notify(
    method: string,
    params: Record<string, unknown> | undefined,
    signal: AbortSignal
  ): Promise<void> {
    const response = await this.transport.request(
      { jsonrpc: '2.0', method, ...(params ? { params } : {}) },
      signal
    )
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      throw new Error(`MCP notification returned HTTP ${response.status}`)
    }
    await response.body?.cancel().catch(() => {})
  }

  async listTools(signal: AbortSignal): Promise<McpTool[]> {
    const tools: McpTool[] = []
    let cursor: string | undefined
    for (let page = 0; page < 16; page += 1) {
      const result = await this.request('tools/list', cursor ? { cursor } : undefined, signal)
      if (!isRecord(result) || !Array.isArray(result.tools)) {
        throw new Error('MCP server returned an invalid tool list')
      }
      for (const value of result.tools) {
        if (
          !isRecord(value) ||
          typeof value.name !== 'string' ||
          !value.name ||
          !isRecord(value.inputSchema)
        ) {
          throw new Error('MCP server returned an invalid tool descriptor')
        }
        tools.push({
          name: value.name,
          ...(typeof value.title === 'string' ? { title: value.title } : {}),
          ...(typeof value.description === 'string' ? { description: value.description } : {}),
          inputSchema: value.inputSchema,
        })
      }
      if (typeof result.nextCursor !== 'string' || !result.nextCursor) {
        return tools
      }
      cursor = result.nextCursor
    }
    throw new Error('MCP tool discovery exceeded the page limit')
  }

  callTool(
    name: string,
    args: Record<string, unknown>,
    options: McpCallOptions
  ): Promise<McpToolResult> {
    if (!name) {
      throw new Error('MCP tool name is required')
    }
    return this.request(
      'tools/call',
      {
        name,
        arguments: args,
        ...(options.idempotencyKey ? { _meta: { 'idempotency-key': options.idempotencyKey } } : {}),
      },
      options.signal,
      options.maxResponseBytes
    ).then((result) => {
      if (!isRecord(result) || !Array.isArray(result.content)) {
        throw new Error('MCP tool returned an invalid result')
      }
      return {
        content: result.content.map(readContent),
        ...(isRecord(result.structuredContent)
          ? { structuredContent: result.structuredContent }
          : {}),
        isError: result.isError === true,
      }
    })
  }

  private async request(
    method: string,
    params: Record<string, unknown> | undefined,
    signal: AbortSignal,
    maxResponseBytes = mcpResponseLimit
  ): Promise<unknown> {
    const id = this.nextId
    this.nextId += 1
    const message: McpCall = { jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }
    const response = await this.transport.request(message, signal)
    return this.readResponse(response, id, signal, maxResponseBytes)
  }
}
