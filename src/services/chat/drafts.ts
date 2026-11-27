import { create } from 'zustand'
import type { TranslationMessage } from '../../i18n/index.js'
import { createId } from '../../utils/id.js'
import {
  cancelUpload,
  isImage,
  resolveMimeType,
  uploadAttachment,
  validateFiles,
  type UploadTask,
} from '../attachments.js'
import type { FileAttachment } from './types.js'

export type DraftAttachment = {
  /** 本地标识，也是 IndexedDB 原件与上传任务的 key */
  id: string
  file: File
  assetId?: string
  staged?: boolean
  isImage: boolean
}

type Draft = {
  text: string
  attachments: DraftAttachment[]
  referencedAssetIds?: string[]
  referencedChunks?: { assetId: string; chunkId: string }[]
}

export const EMPTY_DRAFT: Draft = { text: '', attachments: [] }

export const getDraftKey = (sessionId: string | null, projectId?: string | null) =>
  sessionId ?? (projectId ? `project-draft:${projectId}` : null)

/** 草稿只保存在本次页面的内存中。新对话按项目隔离。 */
export const useDrafts = create<{ drafts: Map<string | null, Draft> }>(() => ({
  drafts: new Map(),
}))

export const getDraft = (sessionId: string | null): Draft =>
  useDrafts.getState().drafts.get(sessionId) ?? EMPTY_DRAFT

const updateDraft = (sessionId: string | null, update: (draft: Draft) => Draft) =>
  useDrafts.setState((state) => {
    const draft = update(state.drafts.get(sessionId) ?? EMPTY_DRAFT)
    const drafts = new Map(state.drafts)
    if (draft.text || draft.attachments.length || draft.referencedAssetIds?.length || draft.referencedChunks?.length) {
      drafts.set(sessionId, draft)
    } else {
      drafts.delete(sessionId)
    }
    return { drafts }
  })

export const setDraftText = (sessionId: string | null, text: string) =>
  updateDraft(sessionId, (draft) => ({ ...draft, text }))

const upload = (attachment: DraftAttachment, baseUrl?: string, serviceId?: string) => {
  // 上传任务负责记录错误，输入框的附件卡片展示失败及重试入口。
  void uploadAttachment(
    attachment.id,
    attachment.file,
    attachment.file.name,
    attachment.isImage,
    baseUrl,
    serviceId
  ).catch(() => {})
}

/** 整批校验通过后才加入草稿并开始上传。 */
export const addDraftFiles = (
  sessionId: string | null,
  files: File[],
  baseUrl?: string | null,
  sourceAssetIds: readonly string[] = [],
  serviceId?: string
): TranslationMessage | null => {
  if (files.length === 0) {
    return null
  }
  const error = validateFiles(files, getDraft(sessionId).attachments.length)
  if (error) {
    return error
  }
  const added = files.map(
    (file, index): DraftAttachment => ({
      id: createId(),
      file,
      assetId: sourceAssetIds[index],
      staged: baseUrl === null,
      isImage: isImage(resolveMimeType(file)),
    })
  )
  updateDraft(sessionId, (draft) => ({
    ...draft,
    attachments: [...draft.attachments, ...added],
  }))
  if (baseUrl !== null) {
    added.forEach((attachment) => upload(attachment, baseUrl, serviceId))
  }
  return null
}

export const appendDraftText = (sessionId: string | null, addition: string) => {
  const next = addition.trim()
  if (!next) {
    return
  }
  updateDraft(sessionId, (draft) => ({
    ...draft,
    text: draft.text.trim() ? `${draft.text.trimEnd()}\n\n${next}` : next,
  }))
}

export const addDraftAssetReference = (
  sessionId: string | null,
  assetId: string,
  snippet?: string
) => {
  updateDraft(sessionId, (draft) => {
    const existingIds = draft.referencedAssetIds ?? []
    const referencedAssetIds = existingIds.includes(assetId)
      ? existingIds
      : [...existingIds, assetId]
    const snippetTrimmed = snippet?.trim()
    const text = snippetTrimmed
      ? draft.text.trim()
        ? `${draft.text.trimEnd()}\n\n${snippetTrimmed}`
        : snippetTrimmed
      : draft.text
    return { ...draft, text, referencedAssetIds }
  })
}

export const addDraftChunkReference = (
  draftKey: string | null,
  assetId: string,
  chunkId: string,
  prompt: string
) => {
  updateDraft(draftKey, (draft) => {
    const existing = draft.referencedChunks ?? []
    if (existing.some((item) => item.assetId === assetId && item.chunkId === chunkId)) {
      return draft
    }
    const text = draft.text.trim()
      ? `${draft.text.trimEnd()}\n\n${prompt}`
      : prompt
    return { ...draft, text, referencedChunks: [...existing, { assetId, chunkId }] }
  })
}

export const retryDraftAttachment = (
  sessionId: string | null,
  attachmentId: string,
  baseUrl?: string,
  serviceId?: string
) => {
  const attachment = getDraft(sessionId).attachments.find((item) => item.id === attachmentId)
  if (attachment) {
    upload(attachment, baseUrl, serviceId)
  }
}

/** 发送按钮和实际提交共用规则：有内容，且全部附件已上传成功。 */
export const prepareDraftMessage = (draft: Draft, tasks: Record<string, UploadTask>) => {
  const text = draft.text.trim()
  if (!text && draft.attachments.length === 0) {
    return null
  }
  const files: (FileAttachment & { blob: Blob })[] = []
  for (const attachment of draft.attachments) {
    const task = tasks[attachment.id]
    if (!attachment.staged && (task?.status !== 'done' || !task.serverId)) {
      return null
    }
    files.push({
      id: attachment.id,
      serverId: task?.status === 'done' ? task.serverId : null,
      ...(task?.status === 'done' ? { remoteIds: { [task.scope]: task.serverId } } : {}),
      name: attachment.file.name,
      size: attachment.file.size,
      isImage: attachment.isImage,
      mimeType: resolveMimeType(attachment.file),
      blob: attachment.file,
    })
  }
  const referencedAssetIds = new Set(draft.referencedAssetIds)
  for (const attachment of draft.attachments) {
    if (attachment.assetId) {referencedAssetIds.add(attachment.assetId)}
  }
  return { text, files, referencedAssetIds: [...referencedAssetIds], referencedChunks: draft.referencedChunks ?? [] }
}

export const removeDraftAttachment = (sessionId: string | null, attachmentId: string) => {
  const attachment = getDraft(sessionId).attachments.find((item) => item.id === attachmentId)
  if (!attachment) {
    return
  }
  cancelUpload(attachment.id)
  updateDraft(sessionId, (draft) => ({
    ...draft,
    attachments: draft.attachments.filter((item) => item.id !== attachmentId),
  }))
}

/** 发送成功后原件与 serverId 已交给会话，保留上传完成态。 */
export const clearSentDraft = (sessionId: string | null) => {
  updateDraft(sessionId, () => EMPTY_DRAFT)
}

/** 删除会话或替换历史成功后，释放尚未发送的草稿及上传任务。 */
export const clearDraft = (sessionId: string | null) => {
  getDraft(sessionId).attachments.forEach((attachment) => cancelUpload(attachment.id))
  updateDraft(sessionId, () => EMPTY_DRAFT)
}

export const clearAllDrafts = () => {
  for (const draft of useDrafts.getState().drafts.values()) {
    draft.attachments.forEach((attachment) => cancelUpload(attachment.id))
  }
  useDrafts.setState({ drafts: new Map() })
}
