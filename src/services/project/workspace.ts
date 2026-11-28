import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { create } from 'zustand'
import { createId } from '../../utils/id.js'
import { inNativeHost } from '../api/nativeModelTransport.js'
import { workspaceKey } from '../workspaceCopies.js'
import {
  nativeProjectAssetDelete,
  nativeProjectAssetPut,
  nativeProjectAssetRead,
  nativeWorkspaceKvGet,
  nativeWorkspaceKvSet,
} from '../chat/nativeDb.js'
import { getVisibleMessages } from '../chat/branches.js'
import type { Message, Session } from '../chat/types.js'
import { planTurnContextBudget } from './budget.js'
import { buildSessionOutline, searchWorkspace } from './search.js'
import { ProjectWorkspaceStore, type AssetBinaryStorage } from './store.js'
import type {
  AssetDerivation,
  MemoryEntry,
  MemoryScope,
  OutlineNode,
  ProjectAsset,
  ProjectRecord,
  ProjectSessionMeta,
  SearchHit,
  TurnContextPlan,
} from './types.js'

export const projectWorkspaceKey = 'm2d-workspace'
const LOCAL_KEY = 'professor-chat:m2d-workspace'
const DEFAULT_CONTEXT_BUDGET = 12000

type PersistedWorkspace = {
  activeProjectId: string | null
  contextBudgetTokens: number
  projects: ProjectRecord[]
  sessionMeta: ProjectSessionMeta[]
  assets: ProjectAsset[]
  memories: MemoryEntry[]
}

interface PreviewAssetDB extends DBSchema {
  assets: { key: string; value: { id: string; bytes: Uint8Array } }
}

let previewDbPromise: Promise<IDBPDatabase<PreviewAssetDB>> | null = null
const openAssetDb = (name: string) => openDB<PreviewAssetDB>(name, 1, {
    upgrade(db) {
      if (!db.objectStoreNames.contains('assets')) {
        db.createObjectStore('assets', { keyPath: 'id' })
      }
    },
  })
const getPreviewDb = () => (previewDbPromise ??= openAssetDb(workspaceKey('professor-chat-assets')))

const extractScopeFromRelPath = (relPath: string): { projectId: string } => {
  if (relPath.startsWith('projects/')) {
    const rest = relPath.slice('projects/'.length)
    const projectId = rest.split('/')[0] ?? 'proj'
    return { projectId: projectId || 'proj' }
  }
  return { projectId: 'standalone' }
}

class HostAssetBinaryStorage implements AssetBinaryStorage {
  async write(relPath: string, bytes: Uint8Array): Promise<void> {
    if (inNativeHost()) {
      const { projectId } = extractScopeFromRelPath(relPath)
      await nativeProjectAssetPut({
        id: relPath,
        projectId,
        sessionId: null,
        meta: { storageRelPath: relPath, sizeBytes: bytes.byteLength },
        bytes,
      })
      return
    }
    await (await getPreviewDb()).put('assets', { id: relPath, bytes: new Uint8Array(bytes) })
  }

  async read(relPath: string): Promise<Uint8Array | null> {
    if (inNativeHost()) {
      return nativeProjectAssetRead(relPath)
    }
    const row = await (await getPreviewDb()).get('assets', relPath)
    return row ? new Uint8Array(row.bytes) : null
  }

  async remove(relPath: string): Promise<boolean> {
    if (inNativeHost()) {
      await nativeProjectAssetDelete(relPath)
      return true
    }
    await (await getPreviewDb()).delete('assets', relPath)
    return true
  }
}

export const workspaceBinaryStorage = new HostAssetBinaryStorage()
export const projectCore = new ProjectWorkspaceStore(workspaceBinaryStorage, createId)

type WorkspaceViewState = {
  ready: boolean
  revision: number
  activeProjectId: string | null
  contextBudgetTokens: number
  projects: ProjectRecord[]
  assets: ProjectAsset[]
  memories: MemoryEntry[]
}

export const useProjectWorkspace = create<WorkspaceViewState>(() => ({
  ready: false,
  revision: 0,
  activeProjectId: null,
  contextBudgetTokens: DEFAULT_CONTEXT_BUDGET,
  projects: [],
  assets: [],
  memories: [],
}))

let initPromise: Promise<void> | null = null

const buildSnapshot = (): PersistedWorkspace => {
  const state = useProjectWorkspace.getState()
  return {
    activeProjectId: state.activeProjectId,
    contextBudgetTokens: state.contextBudgetTokens,
    ...projectCore.exportSnapshot(),
  }
}

const syncViewState = (patch: Partial<Pick<WorkspaceViewState, 'ready' | 'activeProjectId' | 'contextBudgetTokens'>> = {}) => {
  const prev = useProjectWorkspace.getState()
  useProjectWorkspace.setState({
    ...patch,
    revision: prev.revision + 1,
    projects: projectCore.listProjects(),
    assets: projectCore.listAllAssets(),
    memories: projectCore.listAllMemories(),
  })
}

let pendingWrite: Promise<void> = Promise.resolve()

const persistWorkspace = async (): Promise<void> => {
  if (!useProjectWorkspace.getState().ready) {
    throw new Error('Project workspace has not been loaded')
  }
  const payload = buildSnapshot()
  if (inNativeHost()) {
    const write = pendingWrite.then(() => nativeWorkspaceKvSet(projectWorkspaceKey, payload))
    pendingWrite = write.catch(() => {})
    return write
  }
  try {
    localStorage.setItem(workspaceKey(LOCAL_KEY), JSON.stringify(payload))
  } catch {
    // 非宿主预览下 localStorage 超限时只在当前会话内存保持。
  }
}

const applyPersistedWorkspace = async (saved: Partial<PersistedWorkspace> | null): Promise<void> => {
  if (saved === null) {
    syncViewState({ ready: true })
    return
  }
  if (!Array.isArray(saved.projects) ||
      !saved.projects.every((project) => typeof project?.id === 'string' && project.id.length > 0) ||
      [saved.sessionMeta, saved.assets, saved.memories].some((rows) => rows !== undefined && !Array.isArray(rows))) {
    throw new Error('Invalid project workspace data')
  }
  projectCore.hydrateSnapshot({
    projects: Array.isArray(saved.projects) ? saved.projects : [],
    sessionMeta: Array.isArray(saved.sessionMeta) ? saved.sessionMeta : [],
    assets: Array.isArray(saved.assets) ? saved.assets : [],
    memories: Array.isArray(saved.memories) ? saved.memories : [],
  })
  const activeProjectId =
    typeof saved.activeProjectId === 'string' && projectCore.getProject(saved.activeProjectId)
      ? saved.activeProjectId
      : null
  const budget =
    typeof saved.contextBudgetTokens === 'number' &&
    Number.isFinite(saved.contextBudgetTokens) &&
    saved.contextBudgetTokens >= 1024
      ? Math.round(saved.contextBudgetTokens)
      : DEFAULT_CONTEXT_BUDGET
  const reindexed = await projectCore.refreshFileIndexes()
  syncViewState({ ready: true, activeProjectId, contextBudgetTokens: budget })
  if (reindexed) {await persistWorkspace()}
}

export const initProjectWorkspace = async (): Promise<void> => {
  if (useProjectWorkspace.getState().ready) {
    return
  }
  if (initPromise) {
    return initPromise
  }
  initPromise = Promise.resolve().then(async () => {
    const saved = inNativeHost()
      ? await nativeWorkspaceKvGet<PersistedWorkspace>(projectWorkspaceKey)
      : (JSON.parse(localStorage.getItem(workspaceKey(LOCAL_KEY)) ?? 'null') as PersistedWorkspace | null)
    await applyPersistedWorkspace(saved)
  }).finally(() => {
    initPromise = null
  })
  return initPromise
}

export const flushProjectWorkspace = (): Promise<void> => persistWorkspace()

export const selectActiveProject = (projectId: string | null) => {
  if (!useProjectWorkspace.getState().ready) {return}
  const next = projectId && projectCore.getProject(projectId) ? projectId : null
  syncViewState({ activeProjectId: next })
  void persistWorkspace()
}

export const setContextBudgetTokens = (tokens: number) => {
  if (!useProjectWorkspace.getState().ready) {return}
  const clamped = Math.max(1024, Math.min(200_000, Math.round(tokens)))
  syncViewState({ contextBudgetTokens: clamped })
  void persistWorkspace()
}

export const createWorkspaceProject = async (input: {
  name: string
  description?: string
  defaultInstruction?: string
}): Promise<ProjectRecord> => {
  await initProjectWorkspace()
  const record = projectCore.createProject(input)
  syncViewState({ activeProjectId: record.id })
  await persistWorkspace()
  return record
}

export const updateWorkspaceProjectInstruction = async (
  projectId: string,
  defaultInstruction: string
): Promise<ProjectRecord> => {
  await initProjectWorkspace()
  const updated = projectCore.updateProjectDefaultInstruction(projectId, defaultInstruction)
  syncViewState()
  await persistWorkspace()
  return updated
}

export const updateWorkspaceProjectPreferences = async (
  projectId: string,
  preferences: ProjectRecord['defaultTurnPreferences']
): Promise<ProjectRecord> => {
  await initProjectWorkspace()
  const updated = projectCore.updateProjectTurnPreferences(projectId, preferences)
  syncViewState()
  await persistWorkspace()
  return updated
}

export const removeWorkspaceProject = async (projectId: string): Promise<boolean> => {
  await initProjectWorkspace()
  const deleted = projectCore.deleteProject(projectId)
  if (deleted) {
    const activeProjectId =
      useProjectWorkspace.getState().activeProjectId === projectId
        ? null
        : useProjectWorkspace.getState().activeProjectId
    syncViewState({ activeProjectId })
    await persistWorkspace()
    const { detachProjectSessions } = await import('../chat/store.js')
    await detachProjectSessions(projectId)
  }
  return deleted
}

export const importWorkspaceAsset = async (input: {
  projectId: string | null
  sessionId?: string
  name: string
  mimeType: string
  bytes: Uint8Array
  sourceAssetId?: string | null
  derivation?: AssetDerivation | null
}): Promise<ProjectAsset> => {
  await initProjectWorkspace()
  const asset = await projectCore.importAsset(input)
  syncViewState()
  await persistWorkspace()
  return asset
}

export const readWorkspaceAssetBytes = async (
  assetId: string,
  requestingProjectId?: string | null
): Promise<Uint8Array> => {
  await initProjectWorkspace()
  return projectCore.readAssetBytes(assetId, requestingProjectId)
}

export const removeWorkspaceAsset = async (assetId: string): Promise<boolean> => {
  await initProjectWorkspace()
  if (projectCore.listDerivedAssets(assetId).length > 0) {
    return false
  }
  const removed = projectCore.deleteAsset(assetId)
  if (removed) {
    syncViewState()
    await persistWorkspace()
  }
  return removed
}

export const proposeWorkspaceMemory = async (input: {
  scope: MemoryScope
  projectId: string | null
  title: string
  markdown: string
  confirmed?: boolean
  sourceSessionId?: string
  sourceMessageId?: string
}): Promise<MemoryEntry> => {
  await initProjectWorkspace()
  const entry = projectCore.proposeMemory(input)
  syncViewState()
  await persistWorkspace()
  return entry
}

export const confirmWorkspaceMemory = async (
  memoryId: string,
  edits?: { title?: string; markdown?: string }
): Promise<MemoryEntry> => {
  await initProjectWorkspace()
  const entry = projectCore.confirmMemory(memoryId, edits)
  syncViewState()
  await persistWorkspace()
  return entry
}

export const dismissWorkspaceMemory = async (memoryId: string): Promise<MemoryEntry> => {
  await initProjectWorkspace()
  const entry = projectCore.dismissMemory(memoryId)
  syncViewState()
  await persistWorkspace()
  return entry
}

export const listScopedMemories = (projectId: string | null, includeCandidates = false): MemoryEntry[] =>
  projectCore.listMemoriesForProject(projectId, { includeGlobal: true, includeCandidates })

export const planProjectTurnContext = (input: {
  session: Session
  effectiveInstruction?: string
  currentUserPrompt: string
  selectedAssetIds?: string[]
  selectedChunks?: { assetId: string; chunkId: string }[]
  history?: Message[]
}): TurnContextPlan & { sourceNames: Record<string, string> } => {
  const projectId = input.session.projectId ?? null
  const selectedAssetIds = new Set(input.selectedAssetIds)
  const requestedChunks = input.selectedChunks ?? []
  const explicitAssetIds = new Set([
    ...selectedAssetIds,
    ...requestedChunks.map((reference) => reference.assetId),
  ])
  const allScopedAssets = projectCore
    .listProjectAssets(projectId)
    .filter((asset) => projectId !== null || asset.sessionRefs.includes(input.session.id) ||
      (asset.sessionRefs.length === 0 && explicitAssetIds.has(asset.id)))
  const selectedAssets = allScopedAssets.flatMap((asset) => {
    if (explicitAssetIds.size === 0 || selectedAssetIds.has(asset.id)) {
      return [asset]
    }
    if (!explicitAssetIds.has(asset.id)) {
      return []
    }
    const chunks = asset.chunks.filter((chunk) =>
      requestedChunks.some((reference) => reference.assetId === asset.id && reference.chunkId === chunk.id)
    )
    return chunks.length ? [{ ...asset, chunks }] : []
  })
  const selectedAssetMap = new Map(selectedAssets.map((asset) => [asset.id, asset]))
  const priorityAssetChunkIds = requestedChunks.flatMap(({ assetId, chunkId }) =>
    selectedAssetMap.get(assetId)?.chunks.some((chunk) => chunk.id === chunkId) ? [chunkId] : []
  )
  const memories = projectCore.listMemoriesForProject(projectId, {
    includeGlobal: true,
    includeCandidates: false,
  })
  const historyMessages = (input.history ?? getVisibleMessages(input.session)).map((m) => ({
    id: m.id,
    role: m.role,
    text:
      m.role === 'user'
        ? m.content
        : m.blocks.map((b) => (b.type === 'text' ? b.text : '')).join('\n'),
  }))
  const plan = planTurnContextBudget({
    maxContextTokens: useProjectWorkspace.getState().contextBudgetTokens,
    reservedOutputTokens: Math.min(
      4096,
      Math.floor(useProjectWorkspace.getState().contextBudgetTokens * 0.25)
    ),
    effectiveInstruction: input.effectiveInstruction ?? null,
    memories,
    selectedAssets,
    priorityAssetChunkIds,
    historyMessages,
    currentUserPrompt: input.currentUserPrompt,
  })
  return { ...plan, sourceNames: Object.fromEntries(selectedAssets.map((asset) => [asset.id, asset.name])) }
}

export const runWorkspaceSearch = (input: {
  query: string
  sessions: Session[]
  scopeProjectId?: string | null
  scopeSessionId?: string | null
}): SearchHit[] => {
  const sessionMeta = new Map<string, ProjectSessionMeta>()
  for (const session of input.sessions) {
    sessionMeta.set(session.id, {
      sessionId: session.id,
      projectId: session.projectId ?? null,
      instruction: session.systemInstruction ?? null,
      inheritedProjectInstruction: false,
      updatedAt: session.updatedAt,
    })
  }
  return searchWorkspace(
    input.query,
    {
      sessions: input.sessions,
      sessionMeta,
      assets: projectCore.listAllAssets().filter((asset) =>
        input.scopeSessionId === undefined ||
        asset.projectId !== null ||
        asset.sessionRefs.length === 0 ||
        (input.scopeSessionId !== null && asset.sessionRefs.includes(input.scopeSessionId))
      ),
      memories: projectCore.listAllMemories(),
    },
    { projectId: input.scopeProjectId !== undefined ? input.scopeProjectId : 'all' }
  )
}

export const getWorkspaceSessionOutline = (session: Session): OutlineNode[] =>
  buildSessionOutline(session)

export async function writePreviewProjectCopy(
  id: string,
  snapshot: PersistedWorkspace,
  binaries: Array<{ relPath: string; bytes: Uint8Array }>
) {
  const database = await openAssetDb(workspaceKey('professor-chat-assets', id))
  try {
    const tx = database.transaction('assets', 'readwrite')
    await Promise.all([...binaries.map((file) => tx.store.add({ id: file.relPath, bytes: file.bytes })), tx.done])
    localStorage.setItem(workspaceKey(LOCAL_KEY, id), JSON.stringify(snapshot))
  } finally {
    database.close()
  }
}
