import {
  presetStorageKey,
  usePromptPresets,
  type PromptPreset,
} from '../../components/chatInput/presetStorage.js'
import {
  appearanceStorageKey,
  isDarkThemeId,
  useAppearance,
} from '../../components/settings/appearanceState.js'
import { formatDate } from '../../utils/format.js'
import { inNativeHost } from '../api/nativeModelTransport.js'
import { collectAllImageRecords } from '../image/runtime.js'
import type { ImageMime } from '../image/records.js'
import { writeNativeWorkspaceCopy, nativeDiagnostics, type NativeStorageDiagnostics } from './nativeDb.js'
import { hasCredential, isAndroidHost } from '../platform/android.js'
import {
  projectWorkspaceKey,
  initProjectWorkspace,
  flushProjectWorkspace,
  projectCore,
  writePreviewProjectCopy,
  useProjectWorkspace,
} from '../project/workspace.js'
import type { MemoryEntry, ProjectAsset, ProjectRecord, ProjectSessionMeta } from '../project/types.js'
import { useSettings } from '../settings.js'
import { hasWindowsCredential, isWindowsHost } from '../windowsPlatform.js'
import { useImageService } from '../image/config.js'
import {
  collectToolJournalBackup,
  mcpCredentialStatus,
  searchCredentialStatus,
  useToolServices,
} from '../tools/runtime.js'
import type { ToolTaskSnapshot } from '../tools/runner.js'
import {
  classifyArchive,
  openWorkspaceCopy,
  packWorkspace,
  readWorkspace,
  WorkspaceError,
  type ArchiveKind,
  type WorkspaceExtensionBinary,
  type WorkspaceImage,
  type WorkspaceProject,
  type WorkspaceSession,
  type WorkspaceSnapshot,
} from '../backup/workspace.js'
import * as db from './db.js'
import { openStoredWorkspace, workspaceKey } from '../workspaceCopies.js'
import { useWorkbench, validateWorkbench, workbenchStorage } from '../workbench.js'
import { createId } from '../../utils/id.js'
import { initChat, prepareChatShutdown, reopenChatAfterShutdownError, replaceHistory, useChatStore } from './store.js'
import type { Message, Session } from './types.js'

export { BackupError } from './history/errors.js'
export { WorkspaceError, type ArchiveKind, type WorkspaceSnapshot }

// 导入、导出与全部删除串行处理，避免读取归档时数据被清空或两个替换事务交错。
let backupQueue: Promise<unknown> = Promise.resolve()

const enqueueBackup = <T>(run: () => Promise<T>): Promise<T> => {
  const task = backupQueue.then(run)
  backupQueue = task.catch(() => {})
  return task
}

const backupFileName = (date: Date) => `deepseek_data-${formatDate(date)}.zip`
const workspaceFileName = (date: Date) => `professor_chat_workspace-${formatDate(date)}.zip`

const messageTextOf = (message: Message): string => {
  if (message.role === 'user') {
    return message.content.trim() || (message.quote ? '' : '(attachment)')
  }
  const text = message.blocks
    .filter((block): block is Extract<(typeof message.blocks)[number], { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
  return text.trim()
}

const toWorkspaceSession = (session: Session): WorkspaceSession | null => {
  if (session.messages.length === 0) {
    return null
  }
  const linear = session.rootMessageId === undefined
  return {
    id: session.id,
    ...(session.rootMessageId ? { rootMessageId: session.rootMessageId } : {}),
    title: session.title.trim() || 'Untitled Chat',
    ...(session.projectId ? { projectId: session.projectId } : {}),
    ...(session.systemInstruction?.trim() ? { instruction: session.systemInstruction.trim() } : {}),
    messages: session.messages.map((message, index) => {
      const prevMessage = session.messages[index - 1]
      const parentId = linear ? (prevMessage ? prevMessage.id : null) : (message.parentId ?? null)
      const selectedChildId = linear
        ? session.messages[index + 1]?.id
        : message.selectedChildId
      return {
        id: message.id,
        parentId,
        role: message.role,
        text: messageTextOf(message),
        ...(message.role === 'user' && message.quote ? { quote: message.quote } : {}),
        ...(selectedChildId ? { selectedChildId } : {}),
        ...(message.role === 'assistant' && message.model ? { model: message.model } : {}),
        ...(message.role === 'assistant' && message.systemInstruction?.trim()
          ? { sessionInstruction: message.systemInstruction.trim() }
          : {}),
      }
    }),
  }
}

const loadAllLiveSessions = async (): Promise<Session[]> => {
  const { sessions, sessionCache } = useChatStore.getState()
  const loaded: Session[] = []
  for (const summary of sessions) {
    const session = Object.hasOwn(sessionCache, summary.id)
      ? sessionCache[summary.id]
      : await db.loadSession(summary.id)
    if (!session) {throw new Error(`Missing conversation: ${summary.id}`)}
    loaded.push({ ...session, ...summary, projectId: summary.projectId && projectCore.getProject(summary.projectId) ? summary.projectId : undefined })
  }
  return loaded
}

/** 导出为历史会话导出格式的 ZIP，可再次导入。 */
export const exportHistory = (): Promise<{ name: string; blob: Blob }> =>
  enqueueBackup(async () => {
    const { sessions, sessionCache } = useChatStore.getState()
    async function* readSessions(): AsyncGenerator<Session> {
      for (const summary of sessions) {
        const session = Object.hasOwn(sessionCache, summary.id)
          ? sessionCache[summary.id]
          : await db.loadSession(summary.id)
        if (!session) {
          throw new Error(`History session disappeared during export: ${summary.id}`)
        }
        yield { ...session, ...summary }
      }
    }
    const { exportArchive } = await import('./history/exportArchive.js')
    const now = new Date()
    const blob = await exportArchive(readSessions())
    return { name: backupFileName(now), blob }
  })

/** 确认覆盖后调用：先检查 ZIP 格式与版本，校验失败时保留正在生成的回答。 */
export const importHistory = (file: File): Promise<number> =>
  enqueueBackup(async () => {
    const { checkArchiveFormat, importArchive } = await import('./history/importArchive.js')
    await checkArchiveFormat(file)
    return replaceHistory(() => importArchive(file))
  })

/** 导出包含项目、记忆、原件、预设、外观、图像与工具日志的完整 v2 工作区归档（不含任何凭据）。 */
export const exportWorkspaceBackup = (): Promise<{ name: string; blob: Blob }> =>
  enqueueBackup(async () => {
    await initProjectWorkspace()
    await initChat()
    if (!useChatStore.getState().ready) {throw new Error('Unable to read chat history')}
    const fullSessions = await loadAllLiveSessions()
    const projectSnap = projectCore.exportSnapshot()
    const projects: WorkspaceProject[] = projectSnap.projects.map((project) => {
      const mems = projectCore
        .listMemoriesForProject(project.id, { includeGlobal: false, includeCandidates: false })
        .map((m) => `## ${m.title}\n${m.markdown}`)
        .join('\n\n')
      return {
        id: project.id,
        name: project.name,
        ...(project.defaultInstruction.trim() ? { instruction: project.defaultInstruction.trim() } : {}),
        ...(mems.trim() ? { memory: mems.trim() } : {}),
      }
    })
    const sessions = fullSessions
      .map(toWorkspaceSession)
      .filter((s): s is WorkspaceSession => s !== null)

    const binaries: WorkspaceExtensionBinary[] = []
    const originals = new Map<string, Uint8Array>()
    for (const asset of projectSnap.assets) {
      const bytes = await projectCore.readAssetBytes(asset.id)
      originals.set(asset.id, bytes)
      binaries.push({ kind: 'asset', id: asset.storageRelPath, mimeType: asset.mimeType, bytes })
    }
    const rawImages = collectAllImageRecords()
    const images: WorkspaceImage[] = []
    const files: Array<{ assetId: string; bytes: Uint8Array }> = []
    const seenFileAssets = new Set<string>()
    for (const img of rawImages) {
      const asset = projectCore.getAsset(img.assetId)
      if (!asset) {
        continue
      }
      const bytes = originals.get(img.assetId)
      if (!bytes) {throw new WorkspaceError('missing-file')}
      images.push({
        assetId: img.assetId,
        projectId: img.projectId,
        sessionId: img.sessionId,
        recipe: img.recipe,
        mimeType: img.details.mimeType,
        width: img.details.width,
        height: img.details.height,
        createdAt: img.createdAt,
      })
      if (!seenFileAssets.has(img.assetId)) {
        seenFileAssets.add(img.assetId)
        files.push({ assetId: img.assetId, bytes })
      }
      if (img.recipe.operation === 'edit' && img.recipe.sourceAssetId && !seenFileAssets.has(img.recipe.sourceAssetId)) {
        const sourceAsset = projectCore.getAsset(img.recipe.sourceAssetId)
        if (sourceAsset) {
          const srcBytes = originals.get(sourceAsset.id)
          if (!srcBytes) {throw new WorkspaceError('missing-file')}
          seenFileAssets.add(sourceAsset.id)
          if (!sourceAsset.derivation) {
            // Ensure reference image exists inside images/files if referenced by an edited image
            const ext: WorkspaceImage = {
              assetId: sourceAsset.id,
              projectId: sourceAsset.projectId,
              sessionId: sourceAsset.sessionRefs[0] ?? img.sessionId,
              recipe: {
                operation: 'generate',
                serviceId: img.recipe.serviceId,
                model: img.recipe.model,
                prompt: sourceAsset.name,
                options: {},
              },
              mimeType: (['image/png', 'image/jpeg', 'image/webp'].includes(sourceAsset.mimeType)
                ? sourceAsset.mimeType
                : 'image/png') as ImageMime,
              width: 1,
              height: 1,
              createdAt: sourceAsset.createdAt,
            }
            images.unshift(ext)
          }
          files.push({ assetId: sourceAsset.id, bytes: srcBytes })
        }
      }
    }

    const seenChatFiles = new Set<string>()
    for (const session of fullSessions) {
      for (const message of session.messages) {
        if (message.role !== 'user') {
          continue
        }
        for (const attachment of message.files) {
          if (seenChatFiles.has(attachment.id)) {
            continue
          }
          seenChatFiles.add(attachment.id)
          const blob = await db.loadFile(attachment.id)
          if (!blob && (attachment.serverId || attachment.mimeType)) {
            throw new WorkspaceError('missing-file')
          }
          if (blob) {
            binaries.push({
              kind: 'chat-file',
              id: attachment.id,
              mimeType: blob.type || attachment.mimeType,
              bytes: new Uint8Array(await blob.arrayBuffer()),
            })
          }
        }
      }
    }

    const appearance = useAppearance.getState()
    const presets: PromptPreset[] = usePromptPresets
      .getState()
      .presets.filter((p) => p.name.trim() && p.text.trim())
    const toolTasks = await collectToolJournalBackup()
    const workspaceState = useProjectWorkspace.getState()

    const snapshot: WorkspaceSnapshot = {
      sessions,
      projects,
      presets,
      images,
      files,
      appearance: {
        palette: appearance.palette,
        uiFont: appearance.uiFont,
        chatFont: appearance.chatFont,
        codeFont: appearance.codeFont,
        chatSize: appearance.chatSize,
      },
      extensions: {
        fullData: {
          workbench: useWorkbench.getState().data,
          activeProjectId: workspaceState.activeProjectId,
          contextBudgetTokens: workspaceState.contextBudgetTokens,
          projectRecords: projectSnap.projects,
          sessionMeta: projectSnap.sessionMeta,
          assets: projectSnap.assets,
          memories: projectSnap.memories,
          fullSessions,
          toolTasks,
        },
        binaries,
      },
    }
    const blob = await packWorkspace(snapshot)
    return { name: workspaceFileName(new Date()), blob }
  })

export const classifyBackupFile = async (file: File): Promise<ArchiveKind> => classifyArchive(file)

export type WorkspacePreview = {
  kind: 'workspace'
  snapshot: WorkspaceSnapshot
  counts: {
    sessions: number
    projects: number
    assets: number
    memories: number
    presets: number
    images: number
    toolTasks: number
  }
}

export const inspectWorkspaceBackup = async (file: File): Promise<WorkspacePreview> => {
  const snapshot = await readWorkspace(file)
  const ext = snapshot.extensions?.fullData
  const projectsCount = Array.isArray(ext?.projectRecords)
    ? ext.projectRecords.length
    : snapshot.projects.length
  const sessionsCount = Array.isArray(ext?.fullSessions)
    ? ext.fullSessions.length
    : snapshot.sessions.length
  const assetsCount = Array.isArray(ext?.assets) ? ext.assets.length : snapshot.images.length
  const memoriesCount = Array.isArray(ext?.memories)
    ? ext.memories.length
    : snapshot.projects.filter((p) => Boolean(p.memory)).length
  const toolTasksCount = Array.isArray(ext?.toolTasks) ? ext.toolTasks.length : 0
  return {
    kind: 'workspace',
    snapshot,
    counts: {
      sessions: sessionsCount,
      projects: projectsCount,
      assets: assetsCount,
      memories: memoriesCount,
      presets: snapshot.presets.length,
      images: snapshot.images.length,
      toolTasks: toolTasksCount,
    },
  }
}

const sessionFromWorkspaceEntry = (ws: WorkspaceSession): Session => {
  const now = Date.now()
  return {
    id: ws.id,
    title: ws.title,
    createdAt: now,
    updatedAt: now,
    ...(ws.projectId ? { projectId: ws.projectId } : {}),
    ...(ws.instruction ? { systemInstruction: ws.instruction } : {}),
    rootMessageId: ws.rootMessageId ?? ws.messages.find((message) => message.parentId === null)?.id ?? null,
    messages: ws.messages.map((msg) =>
      msg.role === 'user'
        ? {
            id: msg.id,
            parentId: msg.parentId,
            ...(msg.selectedChildId ? { selectedChildId: msg.selectedChildId } : {}),
            role: 'user' as const,
            content: msg.text,
            ...(msg.quote ? { quote: msg.quote } : {}),
            files: [],
            createdAt: now,
          }
        : {
            id: msg.id,
            parentId: msg.parentId,
            ...(msg.selectedChildId ? { selectedChildId: msg.selectedChildId } : {}),
            role: 'assistant' as const,
            createdAt: now,
            model: (msg.model as Session['messages'][number] & { role: 'assistant' } extends { model: infer M } ? M : never) ?? 'deepseek-flash',
            ...(msg.sessionInstruction ? { systemInstruction: msg.sessionInstruction } : {}),
            prefix: true,
            status: 'done' as const,
            blocks: msg.text ? [{ type: 'text' as const, text: msg.text }] : [],
          }
    ),
  }
}

export async function switchWorkspace(id: string | null, created = false) {
  try {
    await prepareChatShutdown()
    if (useProjectWorkspace.getState().ready) {await flushProjectWorkspace()}
    openStoredWorkspace(id, created)
  } catch (error) {
    reopenChatAfterShutdownError()
    throw error
  }
}

/** Publish the new database only after all of its data and preferences have been written. */
export const restoreWorkspaceFromPreview = (preview: WorkspacePreview): Promise<number> =>
  enqueueBackup(async () => {
    const copy = openWorkspaceCopy(preview.snapshot)
    const ext = copy.extensions
    const fullData = ext?.fullData ?? {}
    const workbench = fullData.workbench === undefined ? undefined : validateWorkbench(fullData.workbench)
    const fullSessions: Session[] = Array.isArray(fullData.fullSessions)
      ? (fullData.fullSessions as Session[])
      : copy.sessions.map(sessionFromWorkspaceEntry)

    const projects: ProjectRecord[] = Array.isArray(fullData.projectRecords)
      ? (fullData.projectRecords as ProjectRecord[])
      : copy.projects.map((p) => ({
          id: p.id,
          name: p.name,
          description: '',
          defaultInstruction: p.instruction ?? '',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          archived: false,
        }))

    const memories: MemoryEntry[] = Array.isArray(fullData.memories)
      ? (fullData.memories as MemoryEntry[])
      : copy.projects.flatMap((p) =>
          p.memory
            ? [
                {
                  id: `mem-${p.id}`,
                  scope: 'project' as const,
                  projectId: p.id,
                  title: p.name,
                  markdown: p.memory,
                  tags: [],
                  status: 'confirmed' as const,
                  relPath: `projects/${p.id}/memories/mem-${p.id}.md`,
                  createdAt: Date.now(),
                  updatedAt: Date.now(),
                  confirmedAt: Date.now(),
                },
              ]
            : []
        )

    const assets: ProjectAsset[] = Array.isArray(fullData.assets)
      ? (fullData.assets as ProjectAsset[])
      : []
    const sessionMeta: ProjectSessionMeta[] = Array.isArray(fullData.sessionMeta)
      ? (fullData.sessionMeta as ProjectSessionMeta[])
      : []

    const activeProjectId =
      fullData.activeProjectId === null ? null : typeof fullData.activeProjectId === 'string' && projects.some((p) => p.id === fullData.activeProjectId)
        ? fullData.activeProjectId
        : (projects[0]?.id ?? null)
    const contextBudgetTokens =
      typeof fullData.contextBudgetTokens === 'number' ? fullData.contextBudgetTokens : 12000

    const fileMap = new Map(copy.files.map((f) => [f.assetId, f.bytes]))
    const assetBinaries: Array<{ relPath: string; projectId: string; bytes: Uint8Array }> = []
    const chatBinaries: db.StoredFile[] = []

    if (ext) {
      for (const bin of ext.binaries) {
        if (bin.kind === 'chat-file') {
          chatBinaries.push({ id: bin.id, blob: new Blob([bin.bytes as BlobPart], { type: bin.mimeType }) })
        } else {
          const projectId = bin.id.startsWith('projects/') ? (bin.id.split('/')[1] ?? 'proj') : 'standalone'
          assetBinaries.push({ relPath: bin.id, projectId, bytes: bin.bytes })
        }
      }
    } else {
      for (const img of copy.images) {
        const bytes = fileMap.get(img.assetId)
        if (!bytes) {
          continue
        }
        const relPath = `${img.projectId ? `projects/${img.projectId}` : 'standalone'}/assets/${img.assetId}.img`
        const imgAsset: ProjectAsset = {
          id: img.assetId,
          projectId: img.projectId,
          name: `${img.recipe.operation}.${img.mimeType.split('/')[1] ?? 'png'}`,
          ext: img.mimeType.split('/')[1] ?? 'png',
          mimeType: img.mimeType,
          kind: 'image',
          sizeBytes: bytes.byteLength,
          sha256: '',
          storageRelPath: relPath,
          sourceAssetId: img.recipe.sourceAssetId ?? null,
          derivation: {
            kind: img.recipe.operation === 'edit' ? 'edited-image' : 'generated-image',
            prompt: img.recipe.prompt,
            serviceId: img.recipe.serviceId,
            model: img.recipe.model,
            ...(img.recipe.options.size ? { size: img.recipe.options.size } : {}),
            params: {
              width: img.width,
              height: img.height,
              ...Object.fromEntries(
                Object.entries(img.recipe.options).map(([k, v]) => [`option:${k}`, v])
              ),
            },
            createdAt: img.createdAt,
          },
          parseStatus: 'ready',
          chunks: [],
          outline: [],
          remoteBindings: [],
          sessionRefs: [img.sessionId],
          createdAt: img.createdAt,
          updatedAt: img.createdAt,
        }
        assets.push(imgAsset)
        assetBinaries.push({ relPath, projectId: img.projectId ?? 'standalone', bytes })
      }
    }

    const toolTasks: ToolTaskSnapshot[] = Array.isArray(fullData.toolTasks)
      ? (fullData.toolTasks as ToolTaskSnapshot[])
      : []

    const id = `copy-${createId()}`
    const snapshot = { activeProjectId, contextBudgetTokens, projects, sessionMeta, assets, memories }
    if (inNativeHost()) {
      await writeNativeWorkspaceCopy(id, fullSessions, chatBinaries, projectWorkspaceKey, snapshot, assetBinaries, toolTasks)
    } else {
      await db.writePreviewChatCopy(id, fullSessions, chatBinaries)
      await writePreviewProjectCopy(id, snapshot, assetBinaries)
    }
    if (workbench) {
      localStorage.setItem(workspaceKey(workbenchStorage, id), JSON.stringify(workbench))
    }
    localStorage.setItem(workspaceKey(presetStorageKey, id), JSON.stringify(copy.presets))
    const appearance = copy.appearance ?? useAppearance.getState()
    localStorage.setItem(workspaceKey(appearanceStorageKey, id), JSON.stringify(appearance))
    localStorage.setItem(workspaceKey('chat-demo:theme-preference', id), isDarkThemeId(appearance.palette) ? 'dark' : 'light')
    await switchWorkspace(id, true)
    return fullSessions.length
  })

/** 确认删除后调用：以空历史原子替换全部本地会话与附件，保留 API Key 和其他设置。 */
export const clearHistory = (): Promise<void> =>
  enqueueBackup(async () => {
    await replaceHistory(async () => {})
  })

export type DiagnosticsReport = {
  generatedAt: string
  host: 'windows' | 'android' | 'web'
  appVersion: string
  userAgent: string
  locale: string
  nativeStorage?: NativeStorageDiagnostics
  credentialsConfigured: {
    chat: boolean
    image: boolean
    search: boolean
    mcp: boolean
  }
  services: {
    chatProtocol: string
    chatModel: string
    chatBaseUrl: string
    imageConfigured: boolean
    imageCanEdit: boolean
    mcpConfigured: boolean
    searchConfigured: boolean
  }
}

export const collectDiagnosticsReport = async (): Promise<{
  name: string
  report: DiagnosticsReport
  blob: Blob
}> => {
  const settings = useSettings.getState()
  const image = useImageService.getState().config
  const tools = useToolServices.getState().config
  const imageCred = image
    ? isWindowsHost()
      ? await hasWindowsCredential(image.id)
      : isAndroidHost()
        ? await hasCredential(image.id)
        : false
    : false

  const report: DiagnosticsReport = {
    generatedAt: new Date().toISOString(),
    host: isWindowsHost() ? 'windows' : isAndroidHost() ? 'android' : 'web',
    appVersion: '0.1.3',
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown',
    locale: settings.locale,
    ...(inNativeHost() ? { nativeStorage: await nativeDiagnostics().catch(() => undefined) } : {}),
    credentialsConfigured: {
      chat: settings.credentialConfigured,
      image: imageCred,
      search: await searchCredentialStatus().catch(() => false),
      mcp: await mcpCredentialStatus().catch(() => false),
    },
    services: {
      chatProtocol: settings.apiProtocol,
      chatModel: settings.apiModel,
      chatBaseUrl: settings.apiBaseUrl,
      imageConfigured: Boolean(image),
      imageCanEdit: Boolean(image?.canEdit),
      mcpConfigured: Boolean(tools.mcpEndpoint),
      searchConfigured: Boolean(tools.searchEndpoint),
    },
  }
  const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' })
  return { name: `professor_chat_diagnostics-${formatDate(new Date())}.json`, report, blob }
}
