import { useEffect, useId, useState } from 'react'
import { useChatStore, setSessionInstruction } from '../../services/chat/store.js'
import { useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { IconEditOutline16 } from '../base/icons.js'
import { Modal } from '../base/Modal.js'
import styles from './SessionInstruction.module.css'

const copy = {
  'zh-CN': {
    title: '会话指令',
    description: '指令用于本会话后续的提问。清空后保存即可移除。',
    cancel: '取消',
    save: '保存',
  },
  'en-US': {
    title: 'Session instructions',
    description:
      'Instructions apply to future questions in this session. Clear the field and save to remove them.',
    cancel: 'Cancel',
    save: 'Save',
  },
}

export function SessionInstructionModal({
  open,
  sessionId,
  current,
  onClose,
}: {
  open: boolean
  sessionId: string
  current?: string
  onClose: () => void
}) {
  const labels = copy[useSettings((state) => state.locale)]
  const busy = useChatStore((state) => state.importingHistory)
  const [draft, setDraft] = useState(current ?? '')
  const inputId = useId()

  useEffect(() => {
    if (open) {
      setDraft(current ?? '')
    }
  }, [open, current, sessionId])

  if (!open) {
    return null
  }

  return (
    <Modal
      title={labels.title}
      closable
      onClose={onClose}
      footer={
        <>
          <Button size="m" variant="outlined" onClick={onClose}>
            {labels.cancel}
          </Button>
          <Button
            size="m"
            disabled={busy}
            onClick={() => {
              if (setSessionInstruction(sessionId, draft)) {
                onClose()
              }
            }}
          >
            {labels.save}
          </Button>
        </>
      }
    >
      <label htmlFor={inputId}>{labels.description}</label>
      <textarea
        id={inputId}
        aria-label={labels.title}
        autoFocus
        rows={5}
        className={styles.field}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
      />
    </Modal>
  )
}

export function SessionInstruction({
  sessionId,
  current,
}: {
  sessionId: string
  current?: string
}) {
  const labels = copy[useSettings((state) => state.locale)]
  const busy = useChatStore((state) => state.importingHistory)
  const [open, setOpen] = useState(false)
  return (
    <>
      <IconButton
        size="m"
        icon={<IconEditOutline16 />}
        tooltip={labels.title}
        aria-haspopup="dialog"
        disabled={busy}
        onClick={() => setOpen(true)}
      />
      <SessionInstructionModal
        open={open}
        sessionId={sessionId}
        current={current}
        onClose={() => setOpen(false)}
      />
    </>
  )
}
