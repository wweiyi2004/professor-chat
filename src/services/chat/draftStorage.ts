import { openDB, type DBSchema } from 'idb'
import { workspaceKey } from '../workspaceCopies.js'
import type { Draft, DraftAttachment } from './drafts.js'

type StoredDraft = Omit<Draft, 'attachments'> & {
  key: string | null
  attachments: Omit<DraftAttachment, 'file'>[]
}

interface DraftDatabase extends DBSchema {
  drafts: { key: string; value: StoredDraft }
  files: { key: string; value: File }
}

const open = () => openDB<DraftDatabase>(workspaceKey('professor-chat:drafts-v1'), 1, {
  upgrade(db) {
    db.createObjectStore('drafts')
    db.createObjectStore('files')
  },
})
let connection: ReturnType<typeof open> | undefined
const database = () => (connection ??= open().catch(error => {
  connection = undefined
  throw error
}))

export async function readStoredDrafts(): Promise<Map<string | null, Draft>> {
  const result = new Map<string | null, Draft>()
  if (typeof indexedDB === 'undefined') { return result }
  const db = await database()
  const tx = db.transaction(['drafts', 'files'])
  for (const { key, attachments: items, ...rest } of await tx.objectStore('drafts').getAll()) {
    const attachments: DraftAttachment[] = []
    for (const item of items) {
      const file = await tx.objectStore('files').get(item.id)
      if (!file) { throw Error('Missing saved draft attachment') }
      // A previous process's upload task cannot be reused. The sending path
      // obtains the remote ID for the selected account from the original file.
      attachments.push({ ...item, file, staged: true })
    }
    result.set(key, { ...rest, attachments })
  }
  return result
}

// Updating the text never clones previously saved file contents. Metadata and
// newly attached or detached originals commit in the same transaction.
export async function writeStoredDraft(key: string | null, draft?: Draft): Promise<void> {
  if (typeof indexedDB === 'undefined') { return }
  const db = await database()
  const tx = db.transaction(['drafts', 'files'], 'readwrite')
  const records = tx.objectStore('drafts')
  const originals = tx.objectStore('files')
  const id = JSON.stringify(key)
  const previous = await records.get(id)
  const oldIds = new Set(previous?.attachments.map(item => item.id))
  const retained = new Set(draft?.attachments.map(item => item.id))
  for (const old of oldIds) {
    if (!retained.has(old)) { await originals.delete(old) }
  }
  if (draft) {
    for (const { id: attachmentId, file } of draft.attachments) {
      if (!oldIds.has(attachmentId)) { await originals.put(file, attachmentId) }
    }
    const attachments = draft.attachments.map(({ id, assetId, isImage }) => ({ id, assetId, isImage }))
    await records.put({ ...draft, key, attachments }, id)
  } else {
    await records.delete(id)
  }
  await tx.done
}
