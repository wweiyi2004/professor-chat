import { create } from 'zustand'
import { createId } from '../../utils/id.js'
import { nativeToolFetch } from '../api/nativeModelTransport.js'
import { nativeToolJournalOp } from '../chat/nativeDb.js'
import { inNativeHost } from '../api/nativeModelTransport.js'
import { hasCredential, isAndroidHost, setCredential } from '../platform/android.js'
import {
  importWorkspaceAsset,
  initProjectWorkspace,
  projectCore,
  readWorkspaceAssetBytes,
} from '../project/workspace.js'
import { hasWindowsCredential, isWindowsHost, setWindowsCredential } from '../windowsPlatform.js'
import {
  runDocumentOperation,
  type DocumentAsset,
  type DocumentAssets,
  type DocumentOperation,
} from './documents.js'
import { McpClient, type McpTool, type McpTransport } from './mcp.js'
import {
  MemoryToolTaskJournal,
  ToolTaskRunner,
  type ToolTaskClaim,
  type ToolTaskJournal,
  type ToolTaskResult,
  type ToolTaskSnapshot,
} from './runner.js'
import { readWebPage, runWebSearch, type WebToolTransport } from './web.js'

const KEY = 'professor-chat:tool-services'
const SEARCH_CRED_ID = 'tool-web-search-v1'
const MCP_CRED_ID = 'tool-mcp-v1'

export type ToolServiceConfig = {
  searchEndpoint: string
  mcpEndpoint: string
  maxSteps: number
  maxAttempts: number
}

const DEFAULT_CONFIG: ToolServiceConfig = {
  searchEndpoint: '',
  mcpEndpoint: '',
  maxSteps: 8,
  maxAttempts: 3,
}

const normalizeEndpoint = (raw: string): string => {
  const trimmed = raw.trim()
  if (!trimmed) {
    return ''
  }
  const url = new URL(trimmed)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Tool service URL must use http or https')
  }
  if (url.username || url.password) {
    throw new Error('Tool service URL cannot embed credentials')
  }
  return url.href.replace(/\/+$/, '')
}

const readConfig = (): ToolServiceConfig => {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<ToolServiceConfig> | null
    if (!raw || typeof raw !== 'object') {
      return DEFAULT_CONFIG
    }
    return {
      searchEndpoint:
        typeof raw.searchEndpoint === 'string' ? normalizeEndpoint(raw.searchEndpoint) : '',
      mcpEndpoint: typeof raw.mcpEndpoint === 'string' ? normalizeEndpoint(raw.mcpEndpoint) : '',
      maxSteps:
        typeof raw.maxSteps === 'number' && Number.isInteger(raw.maxSteps) && raw.maxSteps >= 1
          ? Math.min(32, raw.maxSteps)
          : DEFAULT_CONFIG.maxSteps,
      maxAttempts:
        typeof raw.maxAttempts === 'number' &&
        Number.isInteger(raw.maxAttempts) &&
        raw.maxAttempts >= 1
          ? Math.min(10, raw.maxAttempts)
          : DEFAULT_CONFIG.maxAttempts,
    }
  } catch {
    return DEFAULT_CONFIG
  }
}

export const useToolServices = create<{
  config: ToolServiceConfig
  tasks: ToolTaskSnapshot[]
  mcpTools: McpTool[]
  mcpServerName: string | null
}>(() => ({
  config: readConfig(),
  tasks: [],
  mcpTools: [],
  mcpServerName: null,
}))

export const saveToolServices = (patch: Partial<ToolServiceConfig>): ToolServiceConfig => {
  const prev = useToolServices.getState().config
  const next: ToolServiceConfig = {
    searchEndpoint:
      patch.searchEndpoint !== undefined
        ? normalizeEndpoint(patch.searchEndpoint)
        : prev.searchEndpoint,
    mcpEndpoint:
      patch.mcpEndpoint !== undefined ? normalizeEndpoint(patch.mcpEndpoint) : prev.mcpEndpoint,
    maxSteps:
      patch.maxSteps !== undefined ? Math.max(1, Math.min(32, Math.floor(patch.maxSteps))) : prev.maxSteps,
    maxAttempts:
      patch.maxAttempts !== undefined
        ? Math.max(1, Math.min(10, Math.floor(patch.maxAttempts)))
        : prev.maxAttempts,
  }
  localStorage.setItem(KEY, JSON.stringify(next))
  useToolServices.setState({ config: next })
  return next
}

export const hasToolVault = (): boolean => isWindowsHost() || isAndroidHost()

const credStatus = (id: string): Promise<boolean> =>
  isWindowsHost() ? hasWindowsCredential(id) : isAndroidHost() ? hasCredential(id) : Promise.resolve(false)

const saveCred = (id: string, secret: string): Promise<void> =>
  isWindowsHost() ? setWindowsCredential(id, secret) : isAndroidHost() ? setCredential(id, secret) : Promise.resolve()

export const searchCredentialStatus = () => credStatus(SEARCH_CRED_ID)
export const saveSearchCredential = (secret: string) => saveCred(SEARCH_CRED_ID, secret)
export const mcpCredentialStatus = () => credStatus(MCP_CRED_ID)
export const saveMcpCredential = (secret: string) => saveCred(MCP_CRED_ID, secret)

const memoryJournalFallback = new MemoryToolTaskJournal()

class SqliteToolTaskJournal implements ToolTaskJournal {
  async read(commandId: string): Promise<ToolTaskSnapshot | null> {
    if (!inNativeHost()) {
      return memoryJournalFallback.read(commandId)
    }
    return nativeToolJournalOp<ToolTaskSnapshot | null>({ op: 'get', commandId })
  }

  async claim(commandId: string, owner: string, expiresAt: number): Promise<ToolTaskClaim> {
    if (!inNativeHost()) {
      return memoryJournalFallback.claim(commandId, owner, expiresAt)
    }
    return nativeToolJournalOp<ToolTaskClaim>({
      op: 'claim',
      commandId,
      owner,
      expiresAt,
      now: Date.now(),
    })
  }

  async renew(commandId: string, owner: string, expiresAt: number): Promise<void> {
    if (!inNativeHost()) {
      return memoryJournalFallback.renew(commandId, owner, expiresAt)
    }
    await nativeToolJournalOp({ op: 'renew', commandId, owner, expiresAt, now: Date.now() })
  }

  async write(snapshot: ToolTaskSnapshot, owner: string): Promise<void> {
    if (!inNativeHost()) {
      await memoryJournalFallback.write(snapshot, owner)
      return
    }
    await nativeToolJournalOp({
      op: 'write',
      commandId: snapshot.commandId,
      owner,
      snapshot,
      now: Date.now(),
    })
  }

  async release(commandId: string, owner: string): Promise<void> {
    if (!inNativeHost()) {
      await memoryJournalFallback.release(commandId, owner)
      return
    }
    await nativeToolJournalOp({ op: 'release', commandId, owner })
  }
}

export const toolTaskJournal: ToolTaskJournal = new SqliteToolTaskJournal()

export const refreshToolTasks = async (): Promise<ToolTaskSnapshot[]> => {
  if (!inNativeHost()) {
    return useToolServices.getState().tasks
  }
  const rows = await nativeToolJournalOp<Array<{ snapshot: ToolTaskSnapshot | null }>>({
    op: 'list',
  })
  const tasks = rows
    .flatMap((row) => (row.snapshot ? [row.snapshot] : []))
    .reverse()
  useToolServices.setState({ tasks })
  return tasks
}

const createWebTransport = (): WebToolTransport => ({
  async search({ queries }, signal) {
    const endpoint = useToolServices.getState().config.searchEndpoint
    if (!endpoint) {
      throw new Error('Configure a search service URL in Model Settings first')
    }
    const useCred = await searchCredentialStatus()
    return nativeToolFetch({
      url: endpoint,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ queries }),
      ...(useCred ? { serviceId: SEARCH_CRED_ID } : {}),
      allowRedirects: false,
      maxResponseBytes: 2 * 1024 * 1024,
      signal,
    })
  },
  read(url, signal) {
    return nativeToolFetch({
      url,
      method: 'GET',
      allowRedirects: true,
      maxResponseBytes: 4 * 1024 * 1024,
      signal,
    })
  },
})

const createMcpTransport = async (endpoint: string): Promise<McpTransport> => {
  const useCred = await mcpCredentialStatus()
  return {
    request(message, signal) {
      return nativeToolFetch({
        url: endpoint,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(message),
        ...(useCred ? { serviceId: MCP_CRED_ID } : {}),
        allowRedirects: false,
        maxResponseBytes: 64 * 1024 * 1024,
        signal,
      })
    },
  }
}

export const projectDocumentAssets: DocumentAssets = {
  async read(scope, assetId, signal) {
    signal.throwIfAborted()
    await initProjectWorkspace()
    const asset = projectCore.getAsset(assetId, scope.projectId)
    if (!asset) {
      return null
    }
    if (scope.projectId === null && !asset.sessionRefs.includes(scope.sessionId)) {
      return null
    }
    const bytes = await readWorkspaceAssetBytes(assetId, scope.projectId)
    return {
      assetId: asset.id,
      name: asset.name,
      mimeType: asset.mimeType,
      bytes,
    }
  },
  async commit(draft, signal) {
    signal.throwIfAborted()
    await initProjectWorkspace()
    const existing = projectCore
      .listProjectAssets(draft.projectId)
      .find(
        (asset) =>
          asset.sourceAssetId === draft.sourceAssetId &&
          asset.derivation?.kind === draft.derivation &&
          asset.derivation.params?.commandId === draft.commandId
      )
    if (existing) {
      return {
        assetId: existing.id,
        name: existing.name,
        mimeType: existing.mimeType,
        sourceAssetId: existing.sourceAssetId ?? draft.sourceAssetId,
      }
    }
    const asset = await importWorkspaceAsset({
      projectId: draft.projectId,
      sessionId: draft.sessionId,
      name: draft.name,
      mimeType: draft.mimeType,
      bytes: draft.bytes,
      sourceAssetId: draft.sourceAssetId,
      derivation: {
        kind: draft.derivation,
        params: {
          commandId: draft.commandId,
          targetFormat: draft.targetFormat,
          scopeSessionId: draft.sessionId,
        },
        createdAt: draft.createdAt,
      },
    })
    return {
      assetId: asset.id,
      name: asset.name,
      mimeType: asset.mimeType,
      sourceAssetId: asset.sourceAssetId ?? draft.sourceAssetId,
    }
  },
}

export const readSourceUrlText = async (
  url: string,
  signal: AbortSignal
): Promise<{ title: string; url: string; content: string; snippet: string }> => {
  const { result } = await readWebPage(createWebTransport(), { id: `web_${createId()}`, url }, signal)
  if (result.content.type === 'web_fetch_tool_result_error') {
    throw new Error(`Could not read web page (${result.content.error_code})`)
  }
  const source = result.content
  const raw = source.content.source.data ?? ''
  return {
    title: source.content.title || url,
    url: source.url,
    content: raw,
    snippet: raw.slice(0, 280),
  }
}

export const searchConfiguredWeb = (queries: string[], signal: AbortSignal) =>
  runWebSearch(createWebTransport(), { id: `search_${createId()}`, queries }, signal)

export const connectAndDiscoverMcp = async (
  signal: AbortSignal
): Promise<{ serverName: string; tools: McpTool[] }> => {
  const endpoint = useToolServices.getState().config.mcpEndpoint
  if (!endpoint) {
    throw new Error('Configure an MCP endpoint URL in Model Settings first')
  }
  const transport = await createMcpTransport(endpoint)
  const client = await McpClient.connect(transport, signal)
  const tools = await client.listTools(signal)
  const serverName = client.serverInfo.name || endpoint
  useToolServices.setState({ mcpTools: tools, mcpServerName: serverName })
  return { serverName, tools }
}

export const runWorkspaceDocumentTask = async (input: {
  scope: { projectId: string | null; sessionId: string }
  operation: DocumentOperation
  signal: AbortSignal
}): Promise<{ task: ToolTaskResult; asset: DocumentAsset }> => {
  const config = useToolServices.getState().config
  if (!config.mcpEndpoint) {
    throw new Error('Configure an MCP endpoint URL in Model Settings first')
  }
  const transport = await createMcpTransport(config.mcpEndpoint)
  const client = await McpClient.connect(transport, input.signal)
  const runner = new ToolTaskRunner(toolTaskJournal)
  const upsertTask = (snapshot: ToolTaskSnapshot) => {
    const existing = useToolServices.getState().tasks
    const filtered = existing.filter((t) => t.commandId !== snapshot.commandId)
    useToolServices.setState({ tasks: [snapshot, ...filtered] })
  }
  try {
    const outcome = await runDocumentOperation(
      {
        assets: projectDocumentAssets,
        client,
        runner,
        scope: input.scope,
      },
      input.operation,
      input.signal
    )
    upsertTask(outcome.task)
    await refreshToolTasks().catch(() => {})
    return outcome
  } catch (error) {
    const latest = await toolTaskJournal.read(input.operation.commandId).catch(() => null)
    if (latest) {
      upsertTask(latest)
    }
    throw error
  }
}

export const collectToolJournalBackup = async (): Promise<ToolTaskSnapshot[]> => {
  if (!inNativeHost()) {
    return useToolServices.getState().tasks
  }
  return refreshToolTasks()
}
