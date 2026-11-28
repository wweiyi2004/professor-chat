import type { FilePurpose } from '../api/types.js'
import { detectAssetKind, PARSER_VERSION, parseAssetBytes } from './parsers.js'
import type {
  AssetDerivation,
  MemoryEntry,
  MemoryScope,
  OutlineNode,
  ProjectAsset,
  ProjectRecord,
  ProjectSessionMeta,
} from './types.js'

type AssetImport = {
  projectId: string | null
  sessionId?: string
  name: string
  mimeType: string
  bytes: Uint8Array
  sourceAssetId?: string | null
  derivation?: AssetDerivation | null
  now?: number
}

export type AssetBinaryStorage = {
  write: (relPath: string, bytes: Uint8Array) => Promise<void>
  read: (relPath: string) => Promise<Uint8Array | null>
  remove: (relPath: string) => Promise<boolean>
}

export class MemoryBinaryStorage implements AssetBinaryStorage {
  private readonly blobs = new Map<string, Uint8Array>()

  async write(relPath: string, bytes: Uint8Array): Promise<void> {
    this.blobs.set(relPath, new Uint8Array(bytes))
  }

  async read(relPath: string): Promise<Uint8Array | null> {
    const existing = this.blobs.get(relPath)
    return existing ? new Uint8Array(existing) : null
  }

  async remove(relPath: string): Promise<boolean> {
    return this.blobs.delete(relPath)
  }
}

const sanitizeRelSegment = (raw: string, fallback = 'item'): string => {
  const cleaned = raw
    .trim()
    .replace(/[^A-Za-z0-9._\-\u4E00-\u9FFF]/g, '_')
    .slice(0, 64)
  return !cleaned || cleaned === '.' || cleaned === '..' ? fallback : cleaned
}

const sha256Hex = async (bytes: Uint8Array): Promise<string> => {
  if (typeof globalThis.crypto?.subtle?.digest !== 'function') {
    throw new Error('WebCrypto SHA-256 is unavailable in this runtime')
  }
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
  const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer as ArrayBuffer)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export class ProjectAccessError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProjectAccessError'
  }
}

export type ProjectStoreIdSource = () => string

/**
 * Authoritative local-first project, asset, instruction, and Markdown memory workspace.
 *
 * Designed symmetrically for IndexedDB/WebView prototyping and SQLite/filesystem backing:
 * - Enforces strict `projectId` boundaries across reads, derivations, remote uploads, and memories.
 * - Stores relative `storageRelPath` / `relPath` paths for portable v2 archive backups.
 * - Preserves `sourceAssetId` lineage for `M2-I` image generations/edits and `M3-T` document conversions.
 */
export class ProjectWorkspaceStore {
  private readonly storage: AssetBinaryStorage
  private readonly nextId: ProjectStoreIdSource
  private readonly projects = new Map<string, ProjectRecord>()
  private readonly sessionMeta = new Map<string, ProjectSessionMeta>()
  private readonly assets = new Map<string, ProjectAsset>()
  private readonly memories = new Map<string, MemoryEntry>()

  constructor(storage: AssetBinaryStorage, nextId: ProjectStoreIdSource) {
    this.storage = storage
    this.nextId = nextId
  }

  createProject(input: {
    name: string
    description?: string
    defaultInstruction?: string
    now?: number
  }): ProjectRecord {
    const now = input.now ?? Date.now()
    const record: ProjectRecord = {
      id: this.nextId(),
      name: input.name.trim() || 'Untitled Project',
      description: input.description?.trim() ?? '',
      defaultInstruction: input.defaultInstruction?.trim() ?? '',
      createdAt: now,
      updatedAt: now,
      archived: false,
    }
    this.projects.set(record.id, record)
    return { ...record }
  }

  getProject(projectId: string): ProjectRecord | null {
    const found = this.projects.get(projectId)
    return found ? { ...found } : null
  }

  listProjects(includeArchived = false): ProjectRecord[] {
    return [...this.projects.values()]
      .filter((p) => includeArchived || !p.archived)
      .map((p) => ({ ...p }))
  }

  /** Updating a project's default instruction only affects sessions created afterward. */
  updateProjectDefaultInstruction(
    projectId: string,
    defaultInstruction: string,
    now = Date.now()
  ): ProjectRecord {
    const project = this.projects.get(projectId)
    if (!project) {
      throw new ProjectAccessError(`Unknown project: ${projectId}`)
    }
    const updated: ProjectRecord = {
      ...project,
      defaultInstruction: defaultInstruction.trim(),
      updatedAt: now,
    }
    this.projects.set(projectId, updated)
    return { ...updated }
  }

  updateProjectTurnPreferences(
    projectId: string,
    defaultTurnPreferences: ProjectRecord['defaultTurnPreferences'],
    now = Date.now()
  ): ProjectRecord {
    const project = this.projects.get(projectId)
    if (!project) {
      throw new ProjectAccessError(`Unknown project: ${projectId}`)
    }
    const updated = { ...project, defaultTurnPreferences, updatedAt: now }
    this.projects.set(projectId, updated)
    return { ...updated }
  }

  bindSessionToProject(
    sessionId: string,
    projectId: string | null,
    now = Date.now()
  ): ProjectSessionMeta {
    let defaultInstruction: string | null = null
    if (projectId !== null) {
      const project = this.projects.get(projectId)
      if (!project) {
        throw new ProjectAccessError(`Unknown project: ${projectId}`)
      }
      defaultInstruction = project.defaultInstruction || null
    }
    const meta: ProjectSessionMeta = {
      sessionId,
      projectId,
      instruction: defaultInstruction,
      inheritedProjectInstruction: defaultInstruction !== null,
      updatedAt: now,
    }
    this.sessionMeta.set(sessionId, meta)
    return { ...meta }
  }

  setSessionInstruction(
    sessionId: string,
    instruction: string | null,
    now = Date.now()
  ): ProjectSessionMeta {
    const existing = this.sessionMeta.get(sessionId) ?? {
      sessionId,
      projectId: null,
      instruction: null,
      inheritedProjectInstruction: false,
      updatedAt: now,
    }
    const normalized = instruction?.trim() ? instruction.trim() : null
    const updated: ProjectSessionMeta = {
      ...existing,
      instruction: normalized,
      inheritedProjectInstruction: false,
      updatedAt: now,
    }
    this.sessionMeta.set(sessionId, updated)
    return { ...updated }
  }

  getSessionMeta(sessionId: string): ProjectSessionMeta | null {
    const found = this.sessionMeta.get(sessionId)
    return found ? { ...found } : null
  }

  listSessionMetaMap(): ReadonlyMap<string, ProjectSessionMeta> {
    return this.sessionMeta
  }

  private pendingImport: Promise<void> = Promise.resolve()

  importAsset(input: AssetImport): Promise<ProjectAsset> {
    const result = this.pendingImport.then(() => this.importOriginal(input))
    this.pendingImport = result.then(() => {}, () => {})
    return result
  }

  private async importOriginal(input: AssetImport): Promise<ProjectAsset> {
    const now = input.now ?? Date.now()
    if (input.projectId !== null && !this.projects.has(input.projectId)) {
      throw new ProjectAccessError(`Unknown project: ${input.projectId}`)
    }
    if (input.sourceAssetId) {
      const parent = this.assets.get(input.sourceAssetId)
      if (!parent) {
        throw new ProjectAccessError(`Unknown source asset: ${input.sourceAssetId}`)
      }
      if (parent.projectId !== input.projectId) {
        throw new ProjectAccessError('Derived asset cannot cross project boundaries')
      }
    }

    const sha256 = await sha256Hex(input.bytes)
    // Deduplicate identical binary originals within the same project scope unless derivation differs.
    if (!input.derivation) {
      for (const existing of this.assets.values()) {
        if (
          existing.projectId === input.projectId &&
          existing.sha256 === sha256 &&
          !existing.derivation
        ) {
          if (input.sessionId && !existing.sessionRefs.includes(input.sessionId)) {
            existing.sessionRefs.push(input.sessionId)
            existing.updatedAt = now
          }
          return structuredClone(existing)
        }
      }
    }

    const assetId = this.nextId()
    const safeName = sanitizeRelSegment(input.name, 'asset.bin')
    const ext = safeName.includes('.') ? (safeName.split('.').pop()?.toLowerCase() ?? '') : ''
    const scopeDir =
      input.projectId === null
        ? 'standalone'
        : `projects/${sanitizeRelSegment(input.projectId, 'proj')}`
    const storageRelPath = `${scopeDir}/assets/${sanitizeRelSegment(assetId, 'asset')}_${safeName}`

    const parsed = await parseAssetBytes(assetId, safeName, input.mimeType, input.bytes)
    await this.storage.write(storageRelPath, input.bytes)
    if ((input.projectId !== null && !this.projects.has(input.projectId)) ||
        (input.sourceAssetId && !this.assets.has(input.sourceAssetId))) {
      await this.storage.remove(storageRelPath)
      throw new ProjectAccessError('The destination project or original file was removed')
    }

    const asset: ProjectAsset = {
      id: assetId,
      projectId: input.projectId,
      name: input.name,
      ext,
      mimeType: input.mimeType,
      kind: parsed.kind,
      sizeBytes: input.bytes.byteLength,
      sha256,
      storageRelPath,
      sourceAssetId: input.sourceAssetId ?? null,
      derivation: input.derivation ?? null,
      parserVersion: PARSER_VERSION,
      parseStatus: parsed.parseStatus,
      parseNotice: parsed.parseNotice,
      chunks: parsed.chunks,
      outline: parsed.outline,
      remoteBindings: [],
      sessionRefs: input.sessionId ? [input.sessionId] : [],
      createdAt: now,
      updatedAt: now,
    }
    this.assets.set(assetId, asset)
    return structuredClone(asset)
  }

  /** Keep saved answers and their source snapshots intact while correcting the live resource index. */
  async refreshFileIndexes(): Promise<boolean> {
    let changed = false
    for (const asset of this.assets.values()) {
      if ((asset.parserVersion ?? 0) >= PARSER_VERSION) {continue}
      const affected = asset.kind === 'pdf' || asset.ext === 'xls' ||
        (asset.kind === 'docx' && asset.parseStatus !== 'ready') ||
        (asset.kind === 'binary' && detectAssetKind(asset.name, asset.mimeType) !== 'binary') ||
        ((asset.kind === 'text' || asset.kind === 'markdown') &&
          (asset.parseStatus !== 'ready' || asset.chunks.some(chunk => (chunk.text.includes('\0') || chunk.text.includes('\uFFFD')))))
      if (affected) {
        try {
          const bytes = await this.storage.read(asset.storageRelPath)
          if (!bytes) {throw Error('Original missing')}
          const parsed = await parseAssetBytes(asset.id, asset.name, asset.mimeType, bytes)
          // Old positional IDs must never silently point at a different page or passage.
          const old = new Map(asset.chunks.map(chunk => [chunk.id, chunk]))
          for (const chunk of parsed.chunks) {
            const previous = old.get(chunk.id)
            if (!previous || previous.text !== chunk.text || JSON.stringify(previous.locator) !== JSON.stringify(chunk.locator)) {
              chunk.id = `${asset.id}#v${PARSER_VERSION}-chunk-${chunk.chunkIndex}`
            }
          }
          asset.kind = parsed.kind
          asset.parseStatus = parsed.parseStatus
          asset.parseNotice = parsed.parseNotice
          asset.chunks = parsed.chunks
          asset.outline = parsed.outline
        } catch {
          asset.parseStatus = 'error'
          asset.parseNotice = '原件暂不可用，无法重新校验资料索引。 / The original is unavailable for reindexing.'
          asset.chunks = []
          asset.outline = []
          changed = true
          continue
        }
      }
      asset.parserVersion = PARSER_VERSION
      changed = true
    }
    return changed
  }

  getAsset(assetId: string, requestingProjectId?: string | null): ProjectAsset | null {
    const asset = this.assets.get(assetId)
    if (!asset) {
      return null
    }
    if (requestingProjectId !== undefined && asset.projectId !== requestingProjectId) {
      throw new ProjectAccessError(
        `Asset ${assetId} belongs to project ${String(asset.projectId)}, not ${String(requestingProjectId)}`
      )
    }
    return structuredClone(asset)
  }

  listProjectAssets(projectId: string | null): ProjectAsset[] {
    return [...this.assets.values()]
      .filter((asset) => asset.projectId === projectId)
      .map((asset) => structuredClone(asset))
  }

  listAllAssets(): ProjectAsset[] {
    return [...this.assets.values()].map((asset) => structuredClone(asset))
  }

  listDerivedAssets(sourceAssetId: string): ProjectAsset[] {
    return [...this.assets.values()]
      .filter((asset) => asset.sourceAssetId === sourceAssetId)
      .map((asset) => structuredClone(asset))
  }

  async readAssetBytes(assetId: string, requestingProjectId?: string | null): Promise<Uint8Array> {
    const asset = this.getAsset(assetId, requestingProjectId)
    if (!asset) {
      throw new ProjectAccessError(`Unknown asset: ${assetId}`)
    }
    const bytes = await this.storage.read(asset.storageRelPath)
    if (!bytes) {
      throw new ProjectAccessError(`Original file missing for asset ${assetId}`)
    }
    return bytes
  }

  getAssetOutline(assetId: string, requestingProjectId?: string | null): OutlineNode[] {
    const asset = this.getAsset(assetId, requestingProjectId)
    return asset ? structuredClone(asset.outline) : []
  }

  bindRemoteFile(
    assetId: string,
    binding: {
      serviceId: string
      accountKey: string
      remoteFileId: string
      purpose: FilePurpose | null
      uploadedAt?: number
    }
  ): ProjectAsset {
    const asset = this.assets.get(assetId)
    if (!asset) {
      throw new ProjectAccessError(`Unknown asset: ${assetId}`)
    }
    const filtered = asset.remoteBindings.filter(
      (b) => !(b.serviceId === binding.serviceId && b.accountKey === binding.accountKey)
    )
    filtered.push({
      serviceId: binding.serviceId,
      accountKey: binding.accountKey,
      remoteFileId: binding.remoteFileId,
      purpose: binding.purpose,
      uploadedAt: binding.uploadedAt ?? Date.now(),
    })
    asset.remoteBindings = filtered
    asset.updatedAt = binding.uploadedAt ?? Date.now()
    return structuredClone(asset)
  }

  getRemoteFileId(assetId: string, serviceId: string, accountKey: string): string | null {
    const asset = this.assets.get(assetId)
    if (!asset) {
      return null
    }
    return (
      asset.remoteBindings.find((b) => b.serviceId === serviceId && b.accountKey === accountKey)
        ?.remoteFileId ?? null
    )
  }

  proposeMemory(input: {
    scope: MemoryScope
    projectId: string | null
    title: string
    markdown: string
    tags?: string[]
    confirmed?: boolean
    sourceSessionId?: string
    sourceMessageId?: string
    now?: number
  }): MemoryEntry {
    if (input.scope === 'project' && (!input.projectId || !this.projects.has(input.projectId))) {
      throw new ProjectAccessError(`Project memory requires valid projectId`)
    }
    const now = input.now ?? Date.now()
    const id = this.nextId()
    const projectId = input.scope === 'global' ? null : input.projectId
    const relPath =
      input.scope === 'global'
        ? `memories/global/${sanitizeRelSegment(id, 'mem')}.md`
        : `projects/${sanitizeRelSegment(projectId ?? 'proj', 'proj')}/memories/${sanitizeRelSegment(id, 'mem')}.md`
    const status = input.confirmed ? 'confirmed' : 'candidate'
    const entry: MemoryEntry = {
      id,
      scope: input.scope,
      projectId,
      title: input.title.trim() || 'Untitled Memory',
      markdown: input.markdown.trim(),
      tags: [...(input.tags ?? [])],
      status,
      relPath,
      sourceSessionId: input.sourceSessionId,
      sourceMessageId: input.sourceMessageId,
      createdAt: now,
      updatedAt: now,
      confirmedAt: status === 'confirmed' ? now : undefined,
    }
    this.memories.set(id, entry)
    return structuredClone(entry)
  }

  confirmMemory(
    memoryId: string,
    edits?: { title?: string; markdown?: string },
    now = Date.now()
  ): MemoryEntry {
    const existing = this.memories.get(memoryId)
    if (!existing) {
      throw new ProjectAccessError(`Unknown memory: ${memoryId}`)
    }
    const updated: MemoryEntry = {
      ...existing,
      title: edits?.title !== undefined ? edits.title.trim() : existing.title,
      markdown: edits?.markdown !== undefined ? edits.markdown.trim() : existing.markdown,
      status: 'confirmed',
      updatedAt: now,
      confirmedAt: now,
    }
    this.memories.set(memoryId, updated)
    return structuredClone(updated)
  }

  dismissMemory(memoryId: string, now = Date.now()): MemoryEntry {
    const existing = this.memories.get(memoryId)
    if (!existing) {
      throw new ProjectAccessError(`Unknown memory: ${memoryId}`)
    }
    const updated: MemoryEntry = {
      ...existing,
      status: 'dismissed',
      updatedAt: now,
    }
    this.memories.set(memoryId, updated)
    return structuredClone(updated)
  }

  listMemoriesForProject(
    projectId: string | null,
    options: { includeGlobal?: boolean; includeCandidates?: boolean } = {}
  ): MemoryEntry[] {
    const includeGlobal = options.includeGlobal ?? true
    const includeCandidates = options.includeCandidates ?? false
    return [...this.memories.values()]
      .filter((m) => {
        if (m.status === 'dismissed') {
          return false
        }
        if (!includeCandidates && m.status !== 'confirmed') {
          return false
        }
        if (m.scope === 'global') {
          return includeGlobal
        }
        return projectId !== null && m.projectId === projectId
      })
      .map((m) => structuredClone(m))
  }

  listAllMemories(): MemoryEntry[] {
    return [...this.memories.values()].map((m) => structuredClone(m))
  }

  exportConfirmedMemoriesAsMarkdown(
    projectId: string | null
  ): { relPath: string; content: string }[] {
    return this.listMemoriesForProject(projectId, {
      includeGlobal: true,
      includeCandidates: false,
    }).map((mem) => ({
      relPath: mem.relPath,
      content: `# ${mem.title}\n\n- scope: ${mem.scope}\n- projectId: ${mem.projectId ?? 'global'}\n- updatedAt: ${mem.updatedAt}\n\n${mem.markdown}\n`,
    }))
  }

  deleteProject(projectId: string): boolean {
    if (!this.projects.delete(projectId)) {
      return false
    }
    for (const [id, meta] of this.sessionMeta.entries()) {
      if (meta.projectId === projectId) {
        this.sessionMeta.delete(id)
      }
    }
    for (const [id, asset] of this.assets.entries()) {
      if (asset.projectId === projectId) {
        this.assets.delete(id)
        void this.storage.remove(asset.storageRelPath).catch(() => {})
      }
    }
    for (const [id, mem] of this.memories.entries()) {
      if (mem.scope === 'project' && mem.projectId === projectId) {
        this.memories.delete(id)
      }
    }
    return true
  }

  deleteAsset(assetId: string): boolean {
    const asset = this.assets.get(assetId)
    if (!asset) {
      return false
    }
    this.assets.delete(assetId)
    void this.storage.remove(asset.storageRelPath).catch(() => {})
    return true
  }

  exportSnapshot(): {
    projects: ProjectRecord[]
    sessionMeta: ProjectSessionMeta[]
    assets: ProjectAsset[]
    memories: MemoryEntry[]
  } {
    return {
      projects: structuredClone([...this.projects.values()]),
      sessionMeta: structuredClone([...this.sessionMeta.values()]),
      assets: structuredClone([...this.assets.values()]),
      memories: structuredClone([...this.memories.values()]),
    }
  }

  hydrateSnapshot(snapshot: {
    projects: ProjectRecord[]
    sessionMeta: ProjectSessionMeta[]
    assets: ProjectAsset[]
    memories: MemoryEntry[]
  }): void {
    this.projects.clear()
    this.sessionMeta.clear()
    this.assets.clear()
    this.memories.clear()
    for (const project of snapshot.projects) {
      this.projects.set(project.id, structuredClone(project))
    }
    for (const meta of snapshot.sessionMeta) {
      this.sessionMeta.set(meta.sessionId, structuredClone(meta))
    }
    for (const asset of snapshot.assets) {
      this.assets.set(asset.id, structuredClone(asset))
    }
    for (const memory of snapshot.memories) {
      this.memories.set(memory.id, structuredClone(memory))
    }
  }
}
