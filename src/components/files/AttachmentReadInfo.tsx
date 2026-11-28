import { useEffect, useState } from 'react'
import { loadFile } from '../../services/chat/db.js'
import {
  describeAttachmentReading,
  inspectAttachment,
  type AttachmentReading,
} from '../../services/chat/inlineAttachments.js'
import type { FileAttachment } from '../../services/chat/types.js'
import type { ModelCapabilities } from '../../services/modelServices.js'
import { useSettings } from '../../services/settings.js'
import styles from './AttachmentReadInfo.module.css'

export function AttachmentReadInfo({
  file,
  capabilities,
}: {
  file: File | FileAttachment
  capabilities: ModelCapabilities
}) {
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const [open, setOpen] = useState(false)
  const [reading, setReading] = useState<AttachmentReading | null>(null)
  const [error, setError] = useState('')
  const draft = file instanceof File
  const { attachments, deepSeek, vision } = capabilities
  useEffect(() => {
    let active = true
    setReading(null)
    setError('')
    if (draft || open) {
      void (async () => {
        const blob = draft ? file : await loadFile(file.id)
        if (!blob) {
          throw Error(zh ? '本机没有此附件的原件' : 'The original is unavailable on this device')
        }
        const next = await inspectAttachment(
          blob,
          file.name,
          blob.type || (draft ? '' : file.mimeType),
          { attachments, deepSeek, vision }
        )
        if (active) {
          setReading(next)
        }
      })().catch((err: unknown) => {
        if (active) {
          setError(err instanceof Error ? err.message : String(err))
        }
      })
    }
    return () => {
      active = false
    }
  }, [file, draft, open, attachments, deepSeek, vision, zh])
  const description =
    error ||
    (reading ? describeAttachmentReading(reading, zh) : zh ? '正在检查文件…' : 'Checking file…')
  if (draft) {
    return (
      <div className={styles.note} role="status">
        {description}
      </div>
    )
  }
  return (
    <details className={styles.details} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{zh ? '当前模型可读范围' : 'What the current model can read'}</summary>
      {open && <div role="status">{description}</div>}
    </details>
  )
}
