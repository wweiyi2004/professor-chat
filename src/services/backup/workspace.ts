import type { MessageQuote } from '../chat/types.js'
import { readArchive, readEntry } from '../chat/history/zipReader.js'
import { writeArchive } from '../chat/history/zipWriter.js'

export const WORKSPACE_FORMAT = 'professor-chat-workspace'
export const WORKSPACE_VERSION = 2

const ID = /^[A-Za-z0-9_-]{1,80}$/
const SECRET_KEYS = new Set(['apikey', 'secret', 'password', 'token', 'credential', 'authorization'])

export class WorkspaceError extends Error {
  constructor(readonly code: 'damaged' | 'unsupported' | 'missing-file' | 'secret' | 'link') {
    super(code)
    this.name = 'WorkspaceError'
  }
}

function validQuote(value: unknown): boolean {
  if (value === undefined) { return true }
  if (!value || typeof value !== 'object') { return false }
  const q = value as Partial<MessageQuote>
  return typeof q.messageId === 'string' && Boolean(q.messageId) &&
    typeof q.sessionId === 'string' && Boolean(q.sessionId) &&
    typeof q.text === 'string' && Boolean(q.text.trim()) && typeof q.turn === 'number' && Number.isInteger(q.turn) && q.turn > 0 &&
    (q.blockIndex === undefined || (Number.isInteger(q.blockIndex) && q.blockIndex >= 0))
}

export type WorkspaceMessage = {
  quote?: MessageQuote
  id: string
  parentId: string | null
  role: 'user' | 'assistant'
  text: string
  selectedChildId?: string
  model?: string
  sessionInstruction?: string
}

export type WorkspaceSession = {
  rootMessageId?: string
  id: string
  title: string
  projectId?: string
  instruction?: string
  messages: WorkspaceMessage[]
}

export type WorkspaceProject = {
  id: string
  name: string
  instruction?: string
  memory?: string
}

export type WorkspacePreset = { id: string; name: string; text: string }

export type WorkspaceImage = {
  assetId: string
  projectId: string | null
  sessionId: string
  recipe: {
    operation: 'generate' | 'edit'
    sourceAssetId?: string
    serviceId: string
    model: string
    prompt: string
    options: Record<string, string>
  }
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp'
  width: number
  height: number
  createdAt: number
}

export type WorkspaceAppearance = {
  palette: 'blue' | 'green' | 'stone' | 'paper' | 'celadon' | 'oxford' | 'espresso' | 'slate' | 'sakura' | 'plum'
  uiFont: 'system' | 'sans' | 'serif' | 'sourceHan'
  chatFont: 'system' | 'sans' | 'serif' | 'sourceHan'
  codeFont: 'system' | 'monospace' | 'courier' | 'plex'
  chatSize: number
}

export type WorkspaceFile = { assetId: string; bytes: Uint8Array }

export type WorkspaceExtensionBinary = {
  kind: 'asset' | 'chat-file'
  id: string
  mimeType: string
  bytes: Uint8Array
}

export type WorkspaceExtensions = {
  fullData: Record<string, unknown>
  binaries: WorkspaceExtensionBinary[]
}

export type WorkspaceSnapshot = {
  sessions: WorkspaceSession[]
  projects: WorkspaceProject[]
  presets: WorkspacePreset[]
  images: WorkspaceImage[]
  files: WorkspaceFile[]
  appearance?: WorkspaceAppearance
  extensions?: WorkspaceExtensions
}

export type ArchiveKind = 'workspace' | 'baseline' | 'damaged'

const textBlob = (value: unknown) =>
  new Blob([JSON.stringify(value)], { type: 'application/json' })

const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer())

const sha256 = async (bytes: Uint8Array): Promise<string> => {
  const copy = new Uint8Array(bytes)
  const digest = await crypto.subtle.digest('SHA-256', copy)
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const assertNoSecrets = (value: unknown) => {
  if (Array.isArray(value)) {
    for (const item of value) {
      assertNoSecrets(item)
    }
    return
  }
  if (!isRecord(value) || value instanceof Uint8Array) {
    return
  }
  for (const [key, item] of Object.entries(value)) {
    if (SECRET_KEYS.has(key.toLowerCase().replaceAll('_', ''))) {
      throw new WorkspaceError('secret')
    }
    assertNoSecrets(item)
  }
}

const optionalText = (value: unknown): string | undefined => {
  if (value === undefined) {
    return undefined
  }
  if (typeof value !== 'string' || !value.trim()) {
    throw new WorkspaceError('damaged')
  }
  return value.trim()
}

const readEntries = async (blob: Blob): Promise<Map<string, Uint8Array>> => {
  const file = new File([blob], 'archive.zip', { type: 'application/zip' })
  const entries = new Map<string, Uint8Array>()
  for await (const entry of readArchive(file)) {
    if (entries.has(entry.path)) {
      throw new WorkspaceError('damaged')
    }
    entries.set(entry.path, await bytesOf(await readEntry(entry)))
  }
  return entries
}

const parseJson = (bytes: Uint8Array | undefined): unknown => {
  if (!bytes) {
    throw new WorkspaceError('damaged')
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown
  } catch (error) {
    if (error instanceof WorkspaceError) {
      throw error
    }
    throw new WorkspaceError('damaged')
  }
}

const fileName = (assetId: string) => `images/files/${assetId}`
const extensionBinaryName = (kind: 'asset' | 'chat-file', index: number) =>
  `extensions/${kind}/${index}.bin`

const safeIdCheck = (value: string) => ID.test(value)

const validateSnapshot = async (snapshot: WorkspaceSnapshot) => {
  assertNoSecrets(snapshot)
  const projects = new Set<string>()
  for (const project of snapshot.projects) {
    if (!ID.test(project.id) || projects.has(project.id) || !project.name.trim()) {
      throw new WorkspaceError('damaged')
    }
    projects.add(project.id)
    optionalText(project.instruction)
    optionalText(project.memory)
  }
  const presetIds = new Set<string>()
  for (const preset of snapshot.presets) {
    if (!ID.test(preset.id) || presetIds.has(preset.id) || !preset.name.trim() || !preset.text.trim()) {
      throw new WorkspaceError('damaged')
    }
    presetIds.add(preset.id)
  }
  for (const session of snapshot.sessions) {
    if (!ID.test(session.id) || !session.title.trim()) {
      throw new WorkspaceError('damaged')
    }
    if (session.projectId !== undefined && !projects.has(session.projectId)) {
      throw new WorkspaceError('link')
    }
    optionalText(session.instruction)
    const byId = new Map(session.messages.map((message) => [message.id, message]))
    if (byId.size !== session.messages.length) {
      throw new WorkspaceError('damaged')
    }
    const roots = session.messages.filter((message) => message.parentId === null)
    if (!roots.length || roots.some((root) => root.role !== 'user') ||
      (session.rootMessageId !== undefined && !roots.some((root) => root.id === session.rootMessageId))) {
      throw new WorkspaceError('damaged')
    }
    // Each edited first question roots a separate tree. Every ancestry chain must terminate.
    const rooted = new Set(roots.map((root) => root.id))
    for (const message of session.messages) {
      const path = new Set<string>()
      let current = message
      while (!rooted.has(current.id)) {
        const parent = current.parentId === null ? undefined : byId.get(current.parentId)
        if (!parent || path.has(current.id)) {throw new WorkspaceError('link')}
        path.add(current.id)
        current = parent
      }
      for (const id of path) {rooted.add(id)}
    }
    for (const message of session.messages) {
      if (!ID.test(message.id)) {
        throw new WorkspaceError('damaged')
      }
      if (message.parentId !== null && !byId.has(message.parentId)) {
        throw new WorkspaceError('link')
      }
      if (!validQuote(message.quote)) { throw new WorkspaceError('damaged') }
      if (message.role === 'user' && !message.text.trim() && !message.quote) {
        throw new WorkspaceError('damaged')
      }
      if (message.role === 'user' && (message.model || message.sessionInstruction)) {
        throw new WorkspaceError('damaged')
      }
      if (message.selectedChildId !== undefined && !byId.has(message.selectedChildId)) {
        throw new WorkspaceError('link')
      }
      const child = message.selectedChildId ? byId.get(message.selectedChildId) : undefined
      if (child && child.parentId !== message.id) {
        throw new WorkspaceError('link')
      }
    }
  }
  const files = new Map(snapshot.files.map((file) => [file.assetId, file.bytes]))
  if (files.size !== snapshot.files.length) {
    throw new WorkspaceError('damaged')
  }
  const extensionAssetIds = new Set<string>()
  if (snapshot.extensions) {
    const originals = new Map(snapshot.extensions.binaries.filter((b) => b.kind === 'asset').map((b) => [b.id, b.bytes]))
    const { fullSessions } = snapshot.extensions.fullData
    if (Array.isArray(fullSessions)) {
      const chatFiles = new Set(snapshot.extensions.binaries.filter((b) => b.kind === 'chat-file').map((b) => b.id))
      for (const session of fullSessions) {
        if (!isRecord(session) || !Array.isArray(session.messages)) {throw new WorkspaceError('damaged')}
        for (const message of session.messages) {
          if (message.role !== 'user') {continue}
          if (!validQuote(message.quote)) {throw new WorkspaceError('damaged')}
          for (const attachment of message.files) {
            // Legacy history imports can explicitly retain a name without a local original.
            if ((attachment.serverId || attachment.mimeType) && !chatFiles.has(attachment.id)) {
              throw new WorkspaceError('missing-file')
            }
          }
        }
      }
    }
    const rawAssets = snapshot.extensions.fullData.assets
    if (Array.isArray(rawAssets)) {
      for (const item of rawAssets) {
        if (!isRecord(item) || typeof item.id !== 'string' || !safeIdCheck(item.id) ||
          typeof item.storageRelPath !== 'string' || extensionAssetIds.has(item.id)) {
          throw new WorkspaceError('damaged')
        }
        const original = originals.get(item.storageRelPath)
        if (!original || original.byteLength !== item.sizeBytes ||
          (item.sha256 && await sha256(original) !== item.sha256)) {
          throw new WorkspaceError('missing-file')
        }
        extensionAssetIds.add(item.id)
      }
    }
  }
  const assets = new Set(snapshot.images.map((image) => image.assetId))
  if (assets.size !== snapshot.images.length) {
    throw new WorkspaceError('damaged')
  }
  for (const image of snapshot.images) {
    if (!ID.test(image.assetId) || !ID.test(image.sessionId) || !ID.test(image.recipe.serviceId)) {
      throw new WorkspaceError('damaged')
    }
    if (image.projectId !== null && !projects.has(image.projectId)) {
      throw new WorkspaceError('link')
    }
    const source = image.recipe.sourceAssetId
    if (image.recipe.operation === 'generate' && source) {
      throw new WorkspaceError('link')
    }
    if (
      image.recipe.operation === 'edit' &&
      (!source || (!assets.has(source) && !extensionAssetIds.has(source)))
    ) {
      throw new WorkspaceError('link')
    }
    if (!image.recipe.prompt.trim() || !image.recipe.model.trim()) {
      throw new WorkspaceError('damaged')
    }
    if (
      !['image/png', 'image/jpeg', 'image/webp'].includes(image.mimeType) ||
      !Number.isInteger(image.width) ||
      image.width < 1 ||
      !Number.isInteger(image.height) ||
      image.height < 1 ||
      !Number.isFinite(image.createdAt)
    ) {
      throw new WorkspaceError('damaged')
    }
    const bytes = files.get(image.assetId)
    if (!bytes) {
      throw new WorkspaceError('missing-file')
    }
  }
  if (snapshot.appearance) {
    const { palette, uiFont, chatFont, codeFont, chatSize } = snapshot.appearance
    if (
      !['blue', 'green', 'stone', 'paper', 'celadon', 'oxford', 'espresso', 'slate', 'sakura', 'plum'].includes(
        palette
      ) ||
      !['system', 'sans', 'serif', 'sourceHan'].includes(uiFont) ||
      !['system', 'sans', 'serif', 'sourceHan'].includes(chatFont) ||
      !['system', 'monospace', 'courier', 'plex'].includes(codeFont) ||
      typeof chatSize !== 'number' ||
      chatSize < 12 ||
      chatSize > 22
    ) {
      throw new WorkspaceError('damaged')
    }
  }
}

export const sampleWorkspace = (): WorkspaceSnapshot => ({
  projects: [
    {
      id: 'project-paper',
      name: '论文讨论',
      instruction: '新会话标明页码。',
      memory: '用户在比较模型 A 和模型 B。',
    },
  ],
  presets: [
    {
      id: 'preset-read',
      name: '论文精读',
      text: '请概括论文的研究问题、方法和主要发现，并标明支持这些结论的页码。',
    },
  ],
  sessions: [
    {
      id: 'session-paper',
      title: '论文结论',
      projectId: 'project-paper',
      instruction: '改用要点。',
      messages: [
        {
          id: 'msg-question',
          parentId: null,
          role: 'user',
          text: '这篇论文的主要结论是什么？',
          selectedChildId: 'msg-reply-b',
        },
        {
          id: 'msg-reply-a',
          parentId: 'msg-question',
          role: 'assistant',
          text: '论文结论是',
          model: 'deepseek-flash',
          sessionInstruction: '标明页码。',
        },
        {
          id: 'msg-reply-b',
          parentId: 'msg-question',
          role: 'assistant',
          text: '要点如下。',
          model: 'deepseek-v4-pro',
          sessionInstruction: '标明页码。',
        },
      ],
    },
  ],
  images: [
    {
      assetId: 'image-1',
      projectId: 'project-paper',
      sessionId: 'session-paper',
      recipe: {
        operation: 'generate',
        serviceId: 'image-service',
        model: 'image-v1',
        prompt: 'Original concept',
        options: { size: '1024x1024' },
      },
      mimeType: 'image/png',
      width: 1,
      height: 1,
      createdAt: 1_700_000_000_000,
    },
    {
      assetId: 'image-2',
      projectId: 'project-paper',
      sessionId: 'session-paper',
      recipe: {
        operation: 'edit',
        sourceAssetId: 'image-1',
        serviceId: 'image-service',
        model: 'image-v1',
        prompt: 'First change',
        options: { quality: 'high' },
      },
      mimeType: 'image/png',
      width: 1,
      height: 1,
      createdAt: 1_700_000_000_100,
    },
    {
      assetId: 'image-3',
      projectId: 'project-paper',
      sessionId: 'session-paper',
      recipe: {
        operation: 'edit',
        sourceAssetId: 'image-1',
        serviceId: 'image-service',
        model: 'image-v1',
        prompt: 'Second change',
        options: { quality: 'high' },
      },
      mimeType: 'image/png',
      width: 1,
      height: 1,
      createdAt: 1_700_000_000_200,
    },
  ],
  files: [
    { assetId: 'image-1', bytes: Uint8Array.of(1, 2, 3) },
    { assetId: 'image-2', bytes: Uint8Array.of(4, 5) },
    { assetId: 'image-3', bytes: Uint8Array.of(6) },
  ],
  appearance: {
    palette: 'blue',
    uiFont: 'system',
    chatFont: 'serif',
    codeFont: 'monospace',
    chatSize: 14.5,
  },
})

const imageRecord = async (image: WorkspaceImage, bytes: Uint8Array) => ({
  ...image,
  sizeBytes: bytes.byteLength,
  sha256: await sha256(bytes),
  file: fileName(image.assetId),
})

export const packWorkspace = async (snapshot: WorkspaceSnapshot): Promise<Blob> => {
  await validateSnapshot(snapshot)
  const files = new Map(snapshot.files.map((file) => [file.assetId, file.bytes]))
  const images = await Promise.all(
    snapshot.images.map((image) => {
      const bytes = files.get(image.assetId)
      if (!bytes) {
        throw new WorkspaceError('missing-file')
      }
      return imageRecord(image, bytes)
    })
  )
  const extensionEntries: Array<{ name: string; blob: Blob }> = []
  if (snapshot.extensions) {
    const extMeta = await Promise.all(
      snapshot.extensions.binaries.map(async (item, index) => {
        const entryPath = extensionBinaryName(item.kind, index)
        extensionEntries.push({ name: entryPath, blob: new Blob([item.bytes as BlobPart]) })
        return {
          kind: item.kind,
          id: item.id,
          mimeType: item.mimeType,
          sizeBytes: item.bytes.byteLength,
          sha256: await sha256(item.bytes),
          file: entryPath,
        }
      })
    )
    extensionEntries.unshift({
      name: 'extensions.json',
      blob: textBlob({ fullData: snapshot.extensions.fullData, binaries: extMeta }),
    })
  }
  const manifest = {
    format: WORKSPACE_FORMAT,
    version: WORKSPACE_VERSION,
    sessions: 'sessions.json',
    projects: 'projects.json',
    presets: 'presets.json',
    images: 'images.json',
    ...(snapshot.appearance ? { appearance: 'appearance.json' } : {}),
    ...(snapshot.extensions ? { extensions: 'extensions.json' } : {}),
  }
  assertNoSecrets(manifest)
  return writeArchive([
    { name: 'workspace.json', blob: textBlob(manifest) },
    { name: 'sessions.json', blob: textBlob(snapshot.sessions) },
    { name: 'projects.json', blob: textBlob(snapshot.projects) },
    { name: 'presets.json', blob: textBlob(snapshot.presets) },
    { name: 'images.json', blob: textBlob(images) },
    ...(snapshot.appearance
      ? [{ name: 'appearance.json', blob: textBlob(snapshot.appearance) }]
      : []),
    ...snapshot.files.map((file) => ({
      name: fileName(file.assetId),
      blob: new Blob([file.bytes as BlobPart]),
    })),
    ...extensionEntries,
  ])
}

const asArray = (value: unknown): unknown[] => {
  if (!Array.isArray(value)) {
    throw new WorkspaceError('damaged')
  }
  return value
}

export const readWorkspace = async (blob: Blob): Promise<WorkspaceSnapshot> => {
  try {
    const entries = await readEntries(blob)
    const manifest = parseJson(entries.get('workspace.json'))
    if (
      !isRecord(manifest) ||
      manifest.format !== WORKSPACE_FORMAT ||
      !Number.isInteger(manifest.version)
    ) {
      throw new WorkspaceError('damaged')
    }
    if (manifest.version !== WORKSPACE_VERSION) {
      throw new WorkspaceError('unsupported')
    }
    const images = asArray(parseJson(entries.get('images.json'))).map((item) => {
      if (!isRecord(item) || typeof item.assetId !== 'string' || typeof item.sha256 !== 'string') {
        throw new WorkspaceError('damaged')
      }
      const bytes = entries.get(fileName(item.assetId))
      if (!bytes || typeof item.sizeBytes !== 'number' || bytes.byteLength !== item.sizeBytes) {
        throw new WorkspaceError('missing-file')
      }
      return { item, bytes }
    })
    for (const { item, bytes } of images) {
      if ((await sha256(bytes)) !== item.sha256) {
        throw new WorkspaceError('missing-file')
      }
    }
    let extensions: WorkspaceExtensions | undefined
    if (manifest.extensions !== undefined &&
      (manifest.extensions !== 'extensions.json' || !entries.has('extensions.json'))) {
      throw new WorkspaceError('missing-file')
    }
    if (entries.has('extensions.json')) {
      const rawExt = parseJson(entries.get('extensions.json'))
      if (!isRecord(rawExt) || !isRecord(rawExt.fullData) || !Array.isArray(rawExt.binaries)) {
        throw new WorkspaceError('damaged')
      }
      const extBinaries: WorkspaceExtensionBinary[] = []
      for (const item of rawExt.binaries) {
        if (
          !isRecord(item) ||
          (item.kind !== 'asset' && item.kind !== 'chat-file') ||
          typeof item.id !== 'string' ||
          typeof item.mimeType !== 'string' ||
          typeof item.sha256 !== 'string' ||
          typeof item.file !== 'string' ||
          typeof item.sizeBytes !== 'number'
        ) {
          throw new WorkspaceError('damaged')
        }
        const bytes = entries.get(item.file)
        if (!bytes || bytes.byteLength !== item.sizeBytes || (await sha256(bytes)) !== item.sha256) {
          throw new WorkspaceError('missing-file')
        }
        extBinaries.push({ kind: item.kind, id: item.id, mimeType: item.mimeType, bytes })
      }
      extensions = { fullData: rawExt.fullData, binaries: extBinaries }
    }
    const snapshot: WorkspaceSnapshot = {
      sessions: asArray(parseJson(entries.get('sessions.json'))) as WorkspaceSession[],
      projects: asArray(parseJson(entries.get('projects.json'))) as WorkspaceProject[],
      presets: asArray(parseJson(entries.get('presets.json'))) as WorkspacePreset[],
      images: images.map(({ item }) => {
        const image = { ...item }
        delete image.sha256
        delete image.sizeBytes
        delete image.file
        return image as WorkspaceImage
      }),
      files: images.map(({ item, bytes }) => ({ assetId: String(item.assetId), bytes })),
      ...(entries.has('appearance.json')
        ? { appearance: parseJson(entries.get('appearance.json')) as WorkspaceAppearance }
        : {}),
      ...(extensions ? { extensions } : {}),
    }
    await validateSnapshot(snapshot)
    return snapshot
  } catch (error) {
    if (error instanceof WorkspaceError) {
      throw error
    }
    throw new WorkspaceError('damaged')
  }
}

export const classifyArchive = async (blob: Blob): Promise<ArchiveKind> => {
  try {
    const entries = await readEntries(blob)
    const first = entries.keys().next().value
    if (first === undefined) {
      return 'damaged'
    }
    if (first === 'manifest.json') {
      const manifest = parseJson(entries.get(first))
      return isRecord(manifest) && manifest.export_format_version === 3 ? 'baseline' : 'damaged'
    }
    if (first === 'workspace.json') {
      const manifest = parseJson(entries.get(first))
      return isRecord(manifest) &&
        manifest.format === WORKSPACE_FORMAT &&
        manifest.version === WORKSPACE_VERSION
        ? 'workspace'
        : 'damaged'
    }
    return 'damaged'
  } catch {
    return 'damaged'
  }
}

/** 恢复结果是新副本。调用方保留当前工作区，确认后再打开这份副本。 */
export const openWorkspaceCopy = (snapshot: WorkspaceSnapshot): WorkspaceSnapshot =>
  structuredClone(snapshot)
