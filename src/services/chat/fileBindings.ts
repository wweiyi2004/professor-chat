import { uploadScopedFile, useUploads } from '../attachments.js'
import { assertFileBindingScope } from '../settings.js'
import type { FileAttachment } from './types.js'

export const getScopedFileId = (file: FileAttachment, scope: string): string | null =>
  file.remoteIds?.[scope] ?? null

export const bindScopedFileId = (
  file: FileAttachment,
  scope: string,
  serverId: string
): FileAttachment => ({
  ...file,
  serverId,
  remoteIds: { ...file.remoteIds, [scope]: serverId },
})

export const clearScopedFileId = (file: FileAttachment, scope: string): FileAttachment => {
  const removedId = getScopedFileId(file, scope)
  if (!removedId) {
    return file
  }
  const remoteIds = Object.fromEntries(
    Object.entries(file.remoteIds ?? {}).filter(([key]) => key !== scope)
  )
  return { ...file, remoteIds, serverId: file.serverId === removedId ? null : file.serverId }
}

/** Legacy file ids have no proven account scope. Use the local original to bind them again. */
export const resolveRequestFile = async (
  file: FileAttachment,
  baseUrl: string,
  scope: string,
  loadOriginal: (id: string) => Promise<Blob | null | undefined>,
  serviceId?: string
): Promise<string | null> => {
  assertFileBindingScope(baseUrl, scope, serviceId)
  const bound = getScopedFileId(file, scope)
  if (bound) {
    return bound
  }
  const task = useUploads.getState().tasks[file.id]
  if (task?.status === 'done' && task.scope === scope) {
    return task.serverId
  }
  const original = await loadOriginal(file.id)
  return original ? uploadScopedFile(file.id, original, file.name, file.isImage, baseUrl, scope, serviceId) : null
}
