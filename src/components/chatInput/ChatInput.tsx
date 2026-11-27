import clsx from 'clsx'
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import type { ReasoningEffort } from '../../services/api/types.js'
import { DEFAULT_API_BASE_URL } from '../../services/api/config.js'
import { canUseModelSearch, modelProfileId, supportedReasoningEfforts } from '../../services/modelServices.js'
import { ACCEPT, useUploads } from '../../services/attachments.js'
import {
  addDraftFiles,
  EMPTY_DRAFT,
  getDraft,
  getDraftKey,
  prepareDraftMessage,
  removeDraftAttachment,
  retryDraftAttachment,
  setDraftText,
  useDrafts,
} from '../../services/chat/drafts.js'
import { getComposerOptions, sendMessage, stopReply, useChatStore } from '../../services/chat/store.js'
import { useImageService } from '../../services/image/config.js'
import { useProjectWorkspace } from '../../services/project/workspace.js'
import { useSettings } from '../../services/settings.js'
import { stopReadAloud } from '../../services/speech/readAloud.js'
import { createId } from '../../utils/id.js'
import { Menu, type MenuOption } from '../base/Menu.js'
import { showToast } from '../base/toastState.js'
import { V2Icon } from '../base/v2Icons.js'
import { ensureModelCredential } from '../settings/settingsDialogState.js'
import styles from './ChatInput.module.css'
import { DraftAttachments } from './DraftAttachments.js'
import { DragMask, useFileDrop } from './DragMask.js'
import { PromptPresets } from './PromptPresets.js'
import { Spectrum } from './Spectrum.js'
import { useVoiceInput } from './useVoiceInput.js'
import { useTurnOptions } from './useTurnOptions.js'
import { VoiceButton } from './VoiceButton.js'

export const ChatInput = memo(function ChatInput({ sessionId }: { sessionId: string | null }) {
  return <Input key={sessionId === null ? 'new' : `session:${sessionId}`} sessionId={sessionId} />
})

const EFFORT_LABELS: Record<ReasoningEffort, { zh: string; en: string }> = {
  low: { zh: '低', en: 'Low' },
  high: { zh: '高', en: 'High' },
  max: { zh: '最大', en: 'Max' },
}

const Input = ({ sessionId }: { sessionId: string | null }) => {
  const t = useTranslate()
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const projectId = useProjectWorkspace((state) => state.activeProjectId)
  const draftKey = getDraftKey(sessionId, projectId)
  const canGenerateImage = useImageService((state) => state.config?.canGenerate === true)
  const draft = useDrafts((state) => state.drafts.get(draftKey) ?? EMPTY_DRAFT)
  const { text, attachments } = draft
  const [sending, setSending] = useState(false)
  const pendingCommand = useRef<{ id: string; draft: typeof draft } | null>(null)
  const setText = (value: string) => setDraftText(draftKey, value)
  const draftReady = useUploads((state) => prepareDraftMessage(draft, state.tasks) !== null)
  const streaming = useChatStore(
    (state) => sessionId !== null && Object.hasOwn(state.streaming, sessionId)
  )
  const { service, thinking, reasoningEffort, search, imageGeneration, auxiliaryThinking, auxiliarySearch, choose } = useTurnOptions(sessionId)
  const thinkingOn = thinking || auxiliaryThinking
  const searchOn = search || auxiliarySearch
  const thinkingLabel = service.capabilities.thinking ? t('thinkingSwitch')
    : (zh ? 'DeepSeek 辅助思考' : 'DeepSeek-assisted reasoning')
  const searchLabel = canUseModelSearch(service) ? t('search') : (zh ? 'DeepSeek 联网' : 'DeepSeek web search')
  const { baseUrl, id: serviceId, capabilities } = service
  const assets = useProjectWorkspace((state) => state.assets)
  const selectedAssets = new Set([
    ...(draft.referencedAssetIds ?? []),
    ...(draft.referencedChunks ?? []).map((item) => item.assetId),
  ])
  const assetNames = assets.filter((asset) => selectedAssets.has(asset.id)).map((asset) => asset.name)
  const importingHistory = useChatStore((state) => state.importingHistory)
  const isMobile = useIsMobile()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  useLayoutEffect(() => {
    const ta = textareaRef.current
    if (!ta) {return}
    ta.style.height = ''
    if (text) {
      ta.style.height = `${Math.min(140, Math.max(44, ta.scrollHeight))}px`
    }
  }, [text])

  const acceptFiles = async (files: File[]) => {
    if (files.length === 0 || !capabilities.attachments || useChatStore.getState().importingHistory ||
        !await ensureModelCredential(baseUrl, serviceId)) {
      return
    }
    const error = addDraftFiles(draftKey, files, capabilities.deepSeek ? baseUrl : null, undefined, modelProfileId(serviceId))
    if (error) {
      showToast(error)
    }
  }

  const retryFile = useCallback(
    async (id: string) => {
      if (capabilities.attachments && !useChatStore.getState().importingHistory &&
          await ensureModelCredential(baseUrl, serviceId)) {
        retryDraftAttachment(draftKey, id, baseUrl, modelProfileId(serviceId))
      }
    },
    [draftKey, baseUrl, serviceId, capabilities.attachments]
  )

  const removeFile = useCallback(
    (id: string) => {
      if (!useChatStore.getState().importingHistory) {
        removeDraftAttachment(draftKey, id)
      }
    },
    [draftKey]
  )

  const dragging = useFileDrop(acceptFiles)

  const voice = useVoiceInput((transcript) => {
    const textarea = textareaRef.current
    const current = getDraft(draftKey).text
    const start = textarea?.selectionStart ?? current.length
    const end = textarea?.selectionEnd ?? current.length
    setText(current.slice(0, start) + transcript + current.slice(end))
    requestAnimationFrame(() => {
      textarea?.focus({ preventScroll: true })
      textarea?.setSelectionRange(start + transcript.length, start + transcript.length)
    })
  })

  const cancelVoice = voice.cancel
  useEffect(
    () =>
      useChatStore.subscribe((state, previous) => {
        if (state.importingHistory && !previous.importingHistory) {
          cancelVoice()
        }
      }),
    [cancelVoice]
  )

  const recording = voice.status === 'recording'
  const canUseAttachments = capabilities.attachments || attachments.length === 0
  const canSend = !sending && !importingHistory && !streaming && voice.status === 'idle' && draftReady && canUseAttachments

  const send = async () => {
    const currentDraft = getDraft(draftKey)
    if (
      sending ||
      useChatStore.getState().importingHistory ||
      voice.status !== 'idle' ||
      (!capabilities.attachments && currentDraft.attachments.length > 0) ||
      !prepareDraftMessage(currentDraft, useUploads.getState().tasks) ||
      !await ensureModelCredential(baseUrl, serviceId)
    ) {
      return
    }
    const currentOptions = getComposerOptions(sessionId)
    if (currentOptions.service.id !== serviceId || currentOptions.service.baseUrl !== baseUrl) { return }
    if ((currentOptions.auxiliaryThinking || currentOptions.auxiliarySearch) &&
      !await ensureModelCredential(DEFAULT_API_BASE_URL)) { return }
    const command = pendingCommand.current?.draft === currentDraft
      ? pendingCommand.current
      : { id: createId(), draft: currentDraft }
    pendingCommand.current = command
    setSending(true)
    const accepted = await sendMessage(sessionId, command.id).finally(() => setSending(false))
    if (!accepted) {
      return
    }
    pendingCommand.current = null
    stopReadAloud()
    if (isMobile) {
      textareaRef.current?.blur()
    } else {
      textareaRef.current?.focus()
    }
  }

  const effortItems: MenuOption[] = supportedReasoningEfforts(service).map((lv) => ({
    key: lv,
    label: zh ? `思考强度 · ${EFFORT_LABELS[lv].zh}` : `Effort · ${EFFORT_LABELS[lv].en}`,
    icon: lv === reasoningEffort ? <V2Icon name="check" size={14} /> : <span style={{ width: 14 }} />,
    onSelect: () => choose({ reasoningEffort: lv }),
  }))

  return (
    <footer className={styles.composerZone}>
      <div className={styles.wrap}>
        {dragging && capabilities.attachments ? <DragMask /> : null}
        <div className={styles.composer}>
          {auxiliaryThinking || auxiliarySearch || assetNames.length > 0 ? (
            <div className={styles.composerContext}>
              {(auxiliaryThinking || auxiliarySearch) && <span>{zh ? '使用 DeepSeek 官方额度' : 'Uses official DeepSeek quota'}</span>}
              {assetNames.length > 0 && (
                <span title={assetNames.join(', ')}>
                  {zh ? '引用资料' : 'Referenced files'} · {assetNames.join(', ')}
                </span>
              )}
            </div>
          ) : null}
          {!canUseAttachments ? (
            <div role="status">{zh ? '当前模型不支持附件。请选择支持附件的模型或移除附件。' :
              'Switch to a model that supports attachments or remove them.'}</div>
          ) : null}
          {attachments.length > 0 ? (
            <div className={styles.attachments}>
              <DraftAttachments
                items={attachments}
                onRetry={retryFile}
                onRemove={removeFile}
              />
            </div>
          ) : null}

          {recording && isMobile ? (
            <Spectrum getAnalyser={voice.getAnalyser} />
          ) : (
            <textarea
              ref={textareaRef}
              className={styles.textarea}
              rows={1}
              value={text}
              disabled={importingHistory}
              aria-label={zh ? '输入消息' : 'Message input'}
              placeholder={zh ? '输入消息…' : 'Write a message…'}
              onChange={(event) => setText(event.target.value)}
              onPaste={(event) => {
                const files = Array.from(event.clipboardData?.files ?? [])
                if (files.length > 0 && capabilities.attachments) {
                  event.preventDefault()
                  void acceptFiles(files)
                }
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) {
                  return
                }
                if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !isMobile) {
                  event.preventDefault()
                  void send()
                }
              }}
            />
          )}

          <div className={styles.composerBar}>
            <div className={styles.composerControls}>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept={ACCEPT}
                hidden
                onChange={(event) => {
                  const files = Array.from(event.target.files ?? [])
                  event.target.value = ''
                  void acceptFiles(files)
                }}
              />
              {capabilities.attachments ? <button
                type="button"
                className={clsx(styles.cBtn, styles.cBtnIconOnly)}
                aria-label={t('uploadFile')}
                title={t('uploadFile')}
                disabled={importingHistory}
                onClick={() => fileInputRef.current?.click()}
              >
                <V2Icon name="clip" size={15} />
              </button> : null}

              <PromptPresets
                disabled={importingHistory}
                onInsert={(preset) => setText(text ? `${text}\n${preset}` : preset)}
              />

              {canGenerateImage ? (
                <button
                  type="button"
                  className={clsx(styles.cBtn, styles.compactButton, imageGeneration && styles.cBtnActive)}
                  aria-label={zh ? '允许模型生图' : 'Let the model generate images'}
                  aria-pressed={imageGeneration}
                  title={zh ? '允许模型在本轮调用图像服务' : 'Let the model use the image service for this turn'}
                  disabled={importingHistory || streaming}
                  onClick={() => choose({ imageGeneration: !imageGeneration })}
                >
                  <V2Icon name="image" size={15} />
                  <span className={styles.compactLabel}>{zh ? '模型生图' : 'Image tool'}</span>
                </button>
              ) : null}
              <span className={styles.barSep} aria-hidden="true" />

              <div className={clsx(styles.thinkCluster, thinkingOn && styles.thinkClusterOn)}>
                <button
                  type="button"
                  className={clsx(styles.cBtn, styles.compactButton)}
                  aria-pressed={thinkingOn}
                  aria-label={thinkingLabel}
                  title={thinkingLabel}
                  onClick={() => choose({ thinking: !thinkingOn })}
                >
                  <V2Icon name="brain" size={14} />
                  <span className={styles.compactLabel}>{thinkingLabel}</span>
                </button>
                {thinkingOn ? (
                  <Menu options={effortItems}>
                    {({ toggle }) => (
                      <button
                        type="button"
                        className={clsx(styles.cBtn, styles.effortBtn)}
                        aria-label={zh ? '思考强度' : 'Thinking effort'}
                        title={zh ? '调整思考强度' : 'Adjust thinking effort'}
                        onClick={toggle}
                      >
                        <span>
                          {zh ? EFFORT_LABELS[reasoningEffort].zh : EFFORT_LABELS[reasoningEffort].en}
                        </span>
                        <V2Icon name="chev-down" size={11} style={{ opacity: 0.75 }} />
                      </button>
                    )}
                  </Menu>
                ) : null}
              </div>

              <button
                type="button"
                className={clsx(styles.cBtn, styles.compactButton, searchOn && styles.cBtnActive)}
                aria-pressed={searchOn}
                aria-label={searchLabel}
                title={searchLabel}
                onClick={() => choose({ search: !searchOn })}
              >
                <V2Icon name="globe" size={14} />
                <span className={styles.compactLabel}>
                  {searchLabel} · {searchOn ? (zh ? '开启' : 'On') : zh ? '关闭' : 'Off'}
                </span>
              </button>
            </div>

            <div className={styles.composerRight}>
              {voice.available ? (
                <VoiceButton
                  status={voice.status}
                  seconds={voice.seconds}
                  disabled={importingHistory}
                  onClick={() => void voice.toggle()}
                />
              ) : null}
              {streaming && sessionId !== null ? (
                <button
                  type="button"
                  className={clsx(styles.sendBtn, styles.sendBtnStopping)}
                  aria-label={t('chatInputStopButtonTooltip')}
                  title={t('chatInputStopButtonTooltip')}
                  onClick={() => stopReply(sessionId)}
                >
                  <V2Icon name="stop" size={15} />
                </button>
              ) : (
                <button
                  type="button"
                  className={styles.sendBtn}
                  disabled={!canSend}
                  aria-label={t('send')}
                  title={t('send')}
                  onClick={() => void send()}
                >
                  <V2Icon name="arrow-up" size={15} />
                </button>
              )}
            </div>
          </div>
        </div>
        <div className={styles.footnote}>{t('contentCaveat')}</div>
      </div>
    </footer>
  )
}
