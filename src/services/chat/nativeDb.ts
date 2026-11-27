import { currentWorkspace } from '../workspaceCopies.js'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { createId } from '../../utils/id.js'
import type { SessionRevision, SessionSnapshot, StoredFile, TurnSubmission } from './db.js'
import type { Session, SessionSummary } from './types.js'

type LegacyHistory = {
  sessionIds(): Promise<string[]>
  fileIds(): Promise<string[]>
  session(id: string): Promise<Session | undefined>
  file(id: string): Promise<StoredFile | undefined>
}

const query = <T>(type: string, params: Record<string, unknown> = {}, workspace = currentWorkspace): Promise<T> =>
  invoke('chat_storage_query', { workspace, action: { type, ...params } })

const mutate = async (type: string, params: Record<string, unknown>): Promise<void> => {
  await query(type, params)
}

export const subscribeNativeSessionRevisions = (listener: (event: SessionRevision) => void) =>
  listen<SessionRevision & { workspace: string | null }>('chat-session-revised', ({ payload }) => {
    if (payload.workspace === currentWorkspace) {
      listener({ sessionId: payload.sessionId, revision: payload.revision })
    }
  })

async function writeFile(bucket: string, file: StoredFile, workspace = currentWorkspace) {
  const header = new TextEncoder().encode(
    JSON.stringify({
      bucket,
      workspace,
      id: file.id,
      mime: file.blob.type,
    })
  )
  const bytes = new Uint8Array(await file.blob.arrayBuffer())
  const frame = buildBinaryFrame(header, bytes)
  await invoke('chat_storage_write_file', frame)
}

const buildBinaryFrame = (header: Uint8Array, bytes: Uint8Array): Uint8Array => {
  const frame = new Uint8Array(4 + header.byteLength + bytes.byteLength)
  new DataView(frame.buffer).setUint32(0, header.byteLength, true)
  frame.set(header, 4)
  frame.set(bytes, 4 + header.byteLength)
  return frame
}

export type NativeStorageDiagnostics = {
  platform: string
  arch: string
  appVersion: string
  storageEngine: string
  migratedFromIndexedDb: boolean
  counts: {
    sessions: number
    chatFiles: number
    projectAssets: number
    workspaceKvKeys: number
    toolJournalEntries: number
  }
}

export const nativeWorkspaceKvGet = <T>(key: string): Promise<T | null> =>
  query<T | null>('workspaceKvGet', { key })

export const nativeWorkspaceKvSet = (
  key: string,
  value: unknown | null,
  bucket?: string
): Promise<void> =>
  mutate('workspaceKvSet', {
    key,
    value: value === null ? null : JSON.stringify(value),
    ...(bucket ? { bucket } : {}),
  })

export const nativeProjectAssetPut = async (input: {
  bucket?: string
  id: string
  projectId: string
  sessionId?: string | null
  meta: unknown
  bytes: Uint8Array
}, workspace = currentWorkspace): Promise<void> => {
  const header = new TextEncoder().encode(
    JSON.stringify({
      workspace,
      bucket: input.bucket ?? 'live',
      id: input.id,
      projectId: input.projectId,
      sessionId: input.sessionId ?? null,
      meta: JSON.stringify(input.meta),
    })
  )
  await invoke('chat_storage_put_asset', buildBinaryFrame(header, input.bytes))
}

export const nativeProjectAssetList = <T>(projectId?: string): Promise<T[]> =>
  query<T[]>('projectAssetList', { projectId: projectId ?? null })

export const nativeProjectAssetRead = async (id: string): Promise<Uint8Array | null> => {
  const buffer = await invoke<ArrayBuffer>('chat_storage_read_asset', { id, workspace: currentWorkspace, framed: true })
  return buffer.byteLength === 0 ? null : new Uint8Array(buffer, 0, buffer.byteLength - 1)
}

export const nativeProjectAssetDelete = (id: string): Promise<void> =>
  mutate('projectAssetDelete', { id })

export const nativeToolJournalOp = <T>(params: {
  op: 'list' | 'get' | 'claim' | 'renew' | 'write' | 'release' | 'stage'
  commandId?: string
  owner?: string
  expiresAt?: number
  now?: number
  snapshot?: unknown
}): Promise<T> =>
  query<T>('toolJournal', {
    op: params.op,
    commandId: params.commandId ?? null,
    owner: params.owner ?? null,
    expiresAt: params.expiresAt ?? null,
    now: params.now ?? null,
    snapshot: params.snapshot !== undefined ? JSON.stringify(params.snapshot) : null,
  })

export const nativeDiagnostics = (): Promise<NativeStorageDiagnostics> => query('diagnostics')

async function readFile(id: string): Promise<Blob | undefined> {
  const buffer = await invoke<ArrayBuffer>('chat_storage_read_file', { id, workspace: currentWorkspace })
  if (buffer.byteLength === 0) {
    return undefined
  }
  const length = new DataView(buffer).getUint32(0, true)
  if (length > buffer.byteLength - 4) {
    throw new Error('Invalid native attachment frame')
  }
  const mime = new TextDecoder().decode(new Uint8Array(buffer, 4, length))
  return new Blob([new Uint8Array(buffer, 4 + length)], { type: mime })
}

async function withFiles<T>(
  files: StoredFile[],
  commit: (batch: string | null) => Promise<T>
): Promise<T> {
  if (!files.length) {
    return commit(null)
  }
  const batch = `batch-${createId()}`
  try {
    for (const file of files) {
      await writeFile(batch, file)
    }
    return await commit(batch)
  } catch (error) {
    await query('clear', { bucket: batch }).catch(() => {})
    throw error
  }
}

async function migrateLegacy(legacy: LegacyHistory) {
  if (!(await query<boolean>('needsMigration'))) {
    return
  }
  const bucket = `stage-${createId()}`
  try {
    for (const id of await legacy.fileIds()) {
      const file = await legacy.file(id)
      if (file) {
        await writeFile(bucket, file)
      }
    }
    for (const id of await legacy.sessionIds()) {
      const session = await legacy.session(id)
      if (session) {
        await query('addStaging', { bucket, session })
      }
    }
    await query('commit', { bucket, migration: true })
  } catch (error) {
    await query('clear', { bucket }).catch(() => {})
    throw error
  }
}

export async function writeNativeWorkspaceCopy(
  workspace: string,
  sessions: Session[],
  files: StoredFile[],
  projectKey: string,
  projectSnapshot: unknown,
  assets: Array<{ relPath: string; projectId: string; bytes: Uint8Array }>,
  tasks: Array<{ commandId: string }>
) {
  const bucket = `stage-${createId()}`
  const stage = (type: string, params: Record<string, unknown>) => query(type, params, workspace)
  try {
    for (const file of files) {await writeFile(bucket, file, workspace)}
    for (const session of sessions) {await stage('addStaging', { bucket, session })}
    await stage('workspaceKvSet', { bucket, key: projectKey, value: JSON.stringify(projectSnapshot) })
    for (const { relPath, projectId, bytes } of assets) {
      await nativeProjectAssetPut({
        bucket, id: relPath, projectId, bytes, meta: { storageRelPath: relPath, sizeBytes: bytes.byteLength },
      }, workspace)
    }
    for (const task of tasks) {
      await stage('toolJournal', { op: 'stage', commandId: task.commandId, owner: bucket, snapshot: JSON.stringify(task) })
    }
    await stage('commit', { bucket, migration: false, replaceWorkspace: true })
  } catch (error) {
    await stage('clear', { bucket }).catch(() => {})
    throw error
  }
}

export function createNativeChatDb(legacy: LegacyHistory) {
  let initialized = currentWorkspace !== null
  let tail: Promise<unknown> = Promise.resolve()
  let staging = `stage-${createId()}`

  // Match the order of overlapping IndexedDB transactions, including multipart writes.
  const run = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = tail.then(async () => {
      if (!initialized) {
        await migrateLegacy(legacy)
        initialized = true
      }
      return operation()
    })
    tail = result.catch(() => {})
    return result
  }

  return {
    loadSessionSummaries: () => run(() => query<SessionSummary[]>('summaries')),
    loadSession: (id: string) =>
      run(async () => (await query<Session | null>('load', { id })) ?? undefined),
    readSessionSnapshot: (id: string) =>
      run(() => query<SessionSnapshot>('sessionSnapshot', { id })),
    lookupTurn: (commandId: string) =>
      run(() => query<TurnSubmission | null>('lookupTurn', { commandId })),
    submitTurn: (commandId: string, session: Session, files: StoredFile[], replyId: string) =>
      run(async () => {
        if (files.length) {
          const existing = await query<TurnSubmission | null>('lookupTurn', { commandId })
          if (existing) {
            return existing
          }
        }
        return withFiles(files, (batch) =>
          query<TurnSubmission>('submitTurn', { commandId, session, replyId, batch })
        )
      }),
    saveSession: (session: Session, files: StoredFile[]) =>
      run(() => withFiles(files, (batch) => mutate('save', { session, batch }))),
    renameSession: (id: string, title: string) => run(() => mutate('rename', { id, title })),
    detachProject: (projectId: string) => run(() => mutate('detachProject', { projectId })),
    deleteSession: (id: string) => run(() => mutate('delete', { id })),
    loadFile: (id: string) => run(() => readFile(id)),
    saveFiles: (files: StoredFile[]) =>
      run(() =>
        withFiles(files, (batch) =>
          batch ? mutate('moveFiles', { from: batch, to: 'live' }) : Promise.resolve()
        )
      ),
    clearStaging: () =>
      run(async () => {
        await query('clear', { bucket: staging })
        staging = `stage-${createId()}`
      }),
    addStagingSession: (session: Session) =>
      run(() => mutate('addStaging', { bucket: staging, session })),
    saveStagingFiles: (files: StoredFile[]) =>
      run(() =>
        withFiles(files, (batch) =>
          batch ? mutate('moveFiles', { from: batch, to: staging }) : Promise.resolve()
        )
      ),
    updateStagingFileTypes: (types: ReadonlyMap<string, string>) =>
      run(() => mutate('stagingTypes', { bucket: staging, types: Object.fromEntries(types) })),
    commitStaging: () =>
      run(() =>
        query<SessionSummary[]>('commit', {
          bucket: staging,
          migration: false,
        })
      ),
  }
}
