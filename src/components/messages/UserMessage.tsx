import { AttachmentReadInfo } from '../files/AttachmentReadInfo.js'
import { requestScrollToMessage } from '../modals/workspaceModalsState.js'
import { useTurnOptions } from '../chatInput/useTurnOptions.js'
import { useTranslate } from '../../i18n/index.js'
import clsx from 'clsx'
import { memo, useLayoutEffect, useRef, useState } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import { IconEditOutline16 } from '../base/icons.js'
import { getFileViewType, isImage } from '../../services/attachments.js'
import { editMessage, getComposerOptions, retryUpload, useChatStore } from '../../services/chat/store.js'
import { loadFile } from '../../services/chat/db.js'
import { useImageService } from '../../services/image/config.js'
import { importImageReferenceAsset } from '../../services/image/runtime.js'
import { useSettings } from '../../services/settings.js'
import { stopReadAloud } from '../../services/speech/readAloud.js'
import type { UserMessage as UserMessageType } from '../../services/chat/types.js'
import { Button } from '../base/Button.js'
import { showToast } from '../base/toastState.js'
import { openImageStudioForSource } from '../image/ImageStudioModal.js'
import { IconButton } from '../base/IconButton.js'
import { SaveAsPrompt } from '../chatInput/PromptPresets.js'
import { ensureTurnCredentials } from '../settings/settingsDialogState.js'
import {
  BranchSwitcher,
  type MessageVersions,
  type SelectMessageVersion,
} from './BranchSwitcher.js'
import { MessageFile } from './MessageFile.js'
import { CopyButton } from './CopyButton.js'
import styles from './UserMessage.module.css'

function HistoricalFileReading({ file, sessionId }: { file: UserMessageType['files'][number]; sessionId: string }) {
  const { service } = useTurnOptions(sessionId)
  return <AttachmentReadInfo file={file} capabilities={service.capabilities} />
}

export const UserMessage = memo(function UserMessage({
  sessionId,
  message,
  retryUploadId,
  isFirst,
  isLast,
  busy,
  versions,
  onSelectVersion,
}: {
  sessionId: string
  message: UserMessageType
  /** 回答因补传附件失败可重试时为该回答 id */
  retryUploadId: string | null
  isFirst: boolean
  isLast: boolean
  busy: boolean
  versions: MessageVersions
  onSelectVersion: SelectMessageVersion
}) {
  const t = useTranslate()
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const canEditImage = useImageService((state) => state.config?.canEdit === true)
  const projectId = useChatStore((state) => state.sessionCache[sessionId]?.projectId ?? null)
  const [importingImage, setImportingImage] = useState(false)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(message.content)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const isMobile = useIsMobile()
  const canSend = !busy && (draft.trim() !== '' || message.files.length > 0 || Boolean(message.quote))

  useLayoutEffect(() => {
    const textarea = textareaRef.current
    if (editing && textarea) {
      textarea.style.height = 'auto'
      textarea.style.height = `${Math.min(textarea.scrollHeight, 202)}px`
    }
  }, [editing, draft])

  const sendEdit = async () => {
    if (!canSend) { return }
    const options = getComposerOptions(sessionId)
    if (message.files.length > 0 && !options.service.capabilities.attachments) {
      showToast(t('originalAttachmentsUnsupported'))
      return
    }
    if (await ensureTurnCredentials(options) && editMessage(sessionId, message.id, draft.trim(), options)) {
      stopReadAloud()
      setEditing(false)
    }
  }

  const editAttachment = async (file: UserMessageType['files'][number]) => {
    setImportingImage(true)
    try {
      const blob = await loadFile(file.id)
      if (!blob) {
        throw new Error(zh ? '找不到本地图片原件' : 'The local image original is unavailable')
      }
      if (useChatStore.getState().activeId !== sessionId) {
        return
      }
      const asset = await importImageReferenceAsset({
        scope: { sessionId, projectId },
        file: new File([blob], file.name, { type: file.mimeType ?? blob.type }),
      })
      const state = useChatStore.getState()
      if (state.activeId === sessionId && (state.sessionCache[sessionId]?.projectId ?? null) === projectId) {
        openImageStudioForSource(asset.id, projectId)
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error))
    } finally {
      setImportingImage(false)
    }
  }

  const quote = message.quote
  return (
    <div data-message-id={message.id} className={clsx(styles.container, isFirst && styles.isFirst)}>
      {message.files.length > 0 ? (
        <div
          className={clsx(
            styles.files,
            message.files.some((file) => !isImage(getFileViewType(file.name))) &&
              styles.filesWithDocuments
          )}
        >
          {message.files.map(file => <div key={file.id}>
            <MessageFile file={file} onRetry={retryUploadId ? () => retryUpload(sessionId, retryUploadId) : null} />
            <HistoricalFileReading file={file} sessionId={sessionId} />
            {canEditImage && ['image/png', 'image/jpeg', 'image/webp'].includes(file.mimeType ?? '') &&
              <Button variant="outlined" size="s" disabled={busy || importingImage} onClick={() => void editAttachment(file)}>
                {zh ? '基于此图修改' : 'Edit this image'}
              </Button>}
          </div>)}
        </div>
      ) : null}
      {quote && <button type="button" className={styles.quoteLink}
        title={quote.text} onClick={() => {
          if (!requestScrollToMessage(quote.sessionId, quote.messageId, { quoteText: quote.text, blockIndex: quote.blockIndex })) {
            showToast(zh ? '原会话已不可用，引文仍保留在这里。' : 'The original chat is unavailable. The excerpt is preserved here.')
          }
        }}>
        {zh ? '引用第 ' + quote.turn + ' 轮' : 'Quoted turn ' + quote.turn} · {quote.text}
      </button>}
      {editing ? (
        <div className={styles.editor}>
          <textarea
            ref={textareaRef}
            className={styles.textarea}
            aria-label={t('editMessage')}
            autoFocus
            rows={1}
            value={draft}
            disabled={busy}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) {
                return
              }
              if (event.key === 'Escape') {
                setEditing(false)
              } else if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !isMobile) {
                event.preventDefault()
                sendEdit()
              }
            }}
          />
          <div className={styles.editorActions}>
            <Button size="s" variant="outlined" onClick={() => setEditing(false)}>
              {t('cancel')}
            </Button>
            <Button size="s" disabled={!canSend} onClick={sendEdit}>
              {t('send')}
            </Button>
          </div>
        </div>
      ) : (
        <>
          {message.content ? <div className={styles.bubble}>{message.content}</div> : null}
          <div className={styles.bottom}>
            <div className={clsx(styles.actions, isLast && styles.alwaysShow)}>
              {message.content ? <CopyButton text={message.content} /> : null}
              {message.content.trim() ? <SaveAsPrompt text={message.content} /> : null}
              <IconButton
                icon={<IconEditOutline16 />}
                tooltip={t('editMessage')}
                tooltipPlacement="bottom"
                disabled={busy}
                onClick={() => {
                  setDraft(message.content)
                  setEditing(true)
                }}
              />
            </div>
            <BranchSwitcher versions={versions} disabled={busy} onSelect={onSelectVersion} />
          </div>
        </>
      )}
    </div>
  )
})
