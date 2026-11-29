import { TurnInstruction } from './TurnInstruction.js'
import { prepareAttachmentSelection } from '../../services/chat/inlineAttachments.js'
import { getVisibleMessages } from '../../services/chat/branches.js'
import clsx from 'clsx'
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import { DEFAULT_API_BASE_URL } from '../../services/api/config.js'
import { canUseModelSearch, modelProfileId, supportedReasoningEfforts } from '../../services/modelServices.js'
import { resolveMimeType, useUploads } from '../../services/attachments.js'
import { isAndroidHost } from '../../services/platform/android.js'
import {
  addDraftFiles,
  EMPTY_DRAFT,
  insertDraftPreset,
  setDraftQuote,
  getDraft,
  getDraftKey,
  queueDraftFiles,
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
import { AttachmentPicker } from './AttachmentPicker.js'
import { DraftAttachments } from './DraftAttachments.js'
import { DragMask, useFileDrop } from './DragMask.js'
import { EFFORT_LABELS, MobileComposerTools } from './MobileComposerTools.js'
import { PromptPresets } from './PromptPresets.js'
import { Spectrum } from './Spectrum.js'
import { useVoiceInput } from './useVoiceInput.js'
import { useTurnOptions } from './useTurnOptions.js'
import { VoiceButton } from './VoiceButton.js'

export const ChatInput = memo(function ChatInput({ sessionId }: { sessionId: string | null }) {
  return <Input key={sessionId === null ? 'new' : `session:${sessionId}`} sessionId={sessionId} />
})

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
  const historyFiles = useChatStore(state => {
    const session = sessionId ? state.sessionCache[sessionId] : undefined
    if (!session || (capabilities.attachments && (capabilities.deepSeek || capabilities.vision))) { return '' }
    const names = getVisibleMessages(session).flatMap(m => m.role === 'user' ? m.files
      .filter(f => !capabilities.attachments || f.isImage).map(f => f.name) : [])
    return [...new Set(names)].join('、')
  })
  const readingFiles = useDrafts(state => state.reading.has(draftKey))
  const storageFailed = useDrafts(state => state.storageFailed)
  const isMobile = useIsMobile()
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  useLayoutEffect(() => {
    const ta = textareaRef.current
    if (!ta) {return}
    ta.style.height = ''
    if (text) {
      ta.style.height = `${Math.min(140, Math.max(44, ta.scrollHeight))}px`
    }
  }, [text])

  const acceptFiles = async (files: File[], assetId?: string, fromPicker = false) => {
    if (!files.length || !capabilities.attachments || useChatStore.getState().importingHistory) { return }
    try {
      await queueDraftFiles(draftKey, async valid => {
        if (!await ensureModelCredential(baseUrl, serviceId) || !valid()) { return }
        const current = getDraft(draftKey).attachments
        const result = await prepareAttachmentSelection(files, current.length, capabilities, zh,
          current.reduce((bytes, a) => bytes + a.file.size, 0))
        if (!valid()) { return }
        if (result.problems.length) { showToast(result.problems.join(' · ')) }
        if (!result.files.length) { return }
        // Android grants the WebView temporary access to the picker URI. Keep
        // the input alive until the draft owns the original bytes.
        const originals: File[] = []
        for (const file of result.files) {
          if (!valid()) { return }
          originals.push(fromPicker && isAndroidHost() && !assetId
            ? new File([await file.arrayBuffer()], file.name, { type: resolveMimeType(file), lastModified: file.lastModified })
            : file)
        }
        if (!valid()) { return }
        const error = addDraftFiles(draftKey, originals, capabilities.deepSeek ? baseUrl : null, assetId ? [assetId] : undefined, modelProfileId(serviceId))
        if (error) { showToast(error) }
      })
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error))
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
  const canUseAttachments = !attachments.length || (capabilities.attachments &&
    (capabilities.deepSeek || capabilities.vision || attachments.every(a => !a.isImage)))
  const canSend = !sending && !readingFiles && !importingHistory && !streaming && voice.status === 'idle' && draftReady && canUseAttachments

  const send = async () => {
    const currentDraft = getDraft(draftKey)
    if (
      sending ||
      useChatStore.getState().importingHistory || useDrafts.getState().reading.has(draftKey) ||
      voice.status !== 'idle' ||
      !canUseAttachments ||
      !prepareDraftMessage(currentDraft, useUploads.getState().tasks) ||
      !await ensureModelCredential(baseUrl, serviceId)
    ) {
      return
    }
    setSending(true)
    try {
      if (currentDraft.attachments.length) {
        const checked = await prepareAttachmentSelection(currentDraft.attachments.map(a => a.file), 0, capabilities, zh)
        if (checked.problems.length) { showToast(checked.problems.join(' · ')); return }
      }
      const currentOptions = getComposerOptions(sessionId)
      if (currentDraft !== getDraft(draftKey) || currentOptions.service.id !== serviceId || currentOptions.service.baseUrl !== baseUrl) { return }
      if ((currentOptions.auxiliaryThinking || currentOptions.auxiliarySearch) &&
          !await ensureModelCredential(DEFAULT_API_BASE_URL)) { return }
      const command = pendingCommand.current?.draft === currentDraft
        ? pendingCommand.current
        : { id: createId(), draft: currentDraft }
      pendingCommand.current = command
      if (!await sendMessage(sessionId, command.id)) { return }
      pendingCommand.current = null
      stopReadAloud()
      if (isMobile) { textareaRef.current?.blur() } else { textareaRef.current?.focus() }
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error))
    } finally {
      setSending(false)
    }
  }

  const efforts = supportedReasoningEfforts(service)
  const effortItems: MenuOption[] = efforts.map((lv) => ({
    key: lv,
    label: zh ? `思考强度 · ${EFFORT_LABELS[lv].zh}` : `Effort · ${EFFORT_LABELS[lv].en}`,
    icon: lv === reasoningEffort ? <V2Icon name="check" size={14} /> : <span style={{ width: 14 }} />,
    onSelect: () => choose({ reasoningEffort: lv }),
  }))
  const insertPrompt = (preset: string, name: string) => insertDraftPreset(draftKey, preset, name)
  const attachmentPicker = (onDone?: () => void) => capabilities.attachments ? (
    <AttachmentPicker sessionId={sessionId} zh={zh} compact={!isMobile}
      disabled={importingHistory} canPickImages={Boolean(capabilities.deepSeek || capabilities.vision)}
      onPick={async (files, assetId) => { await acceptFiles(files, assetId, true); onDone?.() }} />
  ) : null
  const instruction = <TurnInstruction sessionId={sessionId} draftKey={draftKey} zh={zh} compact={!isMobile} />
  const voiceButton = voice.available && (
    <VoiceButton status={voice.status} seconds={voice.seconds} disabled={importingHistory}
      onClick={() => void voice.toggle()} />
  )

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
          {readingFiles && <div className={styles.composerNotice} role="status">{zh ? '正在读取附件…' : 'Reading attachments…'}</div>}
          {storageFailed && <div role="alert">{zh ? '草稿保存失败，请检查设备存储。' : 'Could not save the draft. Check available storage.'}</div>}
          {historyFiles && <div className={styles.composerNotice} role="status">{zh ? '本轮模型无法读取历史附件内容' : 'This model cannot read these earlier attachments'} · {historyFiles}</div>}
          {draft.quote && <div className={styles.quoteDraft}>
            <span title={draft.quote.text}>{zh ? '引用第 ' + draft.quote.turn + ' 轮' : 'Quoted turn ' + draft.quote.turn} · {draft.quote.text}</span>
            <button type="button" aria-label={zh ? '移除引用' : 'Remove quote'} onClick={() => setDraftQuote(draftKey, undefined)}>×</button>
          </div>}
          {!canUseAttachments ? (
            <div role="status">{zh ? '当前模型无法读取这些附件。请选择支持该文件类型的模型或移除附件。' :
              'Switch to a model that supports attachments or remove them.'}</div>
          ) : null}
          {attachments.length > 0 ? (
            <DraftAttachments
              items={attachments}
              capabilities={capabilities}
              onRetry={retryFile}
              onRemove={removeFile}
            />
          ) : null}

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

          <div className={clsx(styles.composerBar, isMobile && styles.composerBarMobile)}>
            {isMobile ? (
              <div className={styles.mobileControls}>
                {recording ? <div className={styles.voiceMeter}>
                  <Spectrum getAnalyser={voice.getAnalyser} />
                  <span>{t('voiceInputTimer', { seconds: voice.seconds })}</span>
                </div> : <MobileComposerTools
                  zh={zh} attachments={attachmentPicker} instruction={instruction} onInsertPrompt={insertPrompt}
                  busy={importingHistory} streaming={streaming}
                  canGenerateImage={canGenerateImage} imageGeneration={imageGeneration}
                  thinkingOn={thinkingOn} thinkingLabel={thinkingLabel} reasoningEffort={reasoningEffort}
                  efforts={efforts} searchOn={searchOn} searchLabel={searchLabel} choose={choose}
                />}
                {voiceButton}
              </div>
            ) : <div className={styles.composerControls}>
              {attachmentPicker()}

              <PromptPresets
                disabled={importingHistory}
                onInsert={insertPrompt}
              />
              {instruction}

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
            </div>}

            <div className={styles.composerRight}>
              {!isMobile && voiceButton}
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
      </div>
    </footer>
  )
}
