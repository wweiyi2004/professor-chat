import { useModelChoices } from '../../services/modelChoices.js'
import { safeDeepSeekUrl } from '../../services/api/deepSeekAssist.js'
import { useTranslate } from '../../i18n/index.js'
import clsx from 'clsx'
import { ImageResult } from '../image/ImageResult.js'
import { memo, useState } from 'react'
import { IconWarningOutline16 } from '../base/icons.js'
import { V2Icon } from '../base/v2Icons.js'
import { describeReply } from '../../services/chat/describe.js'
import { canContinueReply } from '../../services/chat/reply.js'
import { illustrateReply, continueReply, getComposerOptions, getRerunOptions, regenerateReply, useChatStore } from '../../services/chat/store.js'
import { stopReadAloud } from '../../services/speech/readAloud.js'
import type { AssistantMessage as AssistantMessageType } from '../../services/chat/types.js'
import { formatAssistantSourceReferences } from '../../services/project/export.js'
import { modelConfigurationId, type ModelService } from '../../services/modelServices.js'
import { listModelServices, useSettings } from '../../services/settings.js'
import { ensureModelCredential, ensureTurnCredentials, openConnectionFor } from '../settings/settingsDialogState.js'
import { openMessageShare } from '../modals/workspaceModalsState.js'
import { IconButton } from '../base/IconButton.js'
import { Button } from '../base/Button.js'
import { MascotAvatar } from '../brand/Mascot.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { Markdown } from '../markdown/Markdown.js'
import { SiteThumbnails } from '../search/SiteLogo.js'
import { toggleSearchPanel, useSearchPanel } from '../search/searchPanelState.js'
import { ReadAloudButton } from './ReadAloudButton.js'
import { CopyButton } from './CopyButton.js'
import { ReplyArea } from './ReplyArea.js'
import { useReplyView } from './useReplyView.js'
import {
  BranchSwitcher,
  type MessageVersions,
  type SelectMessageVersion,
} from './BranchSwitcher.js'
import styles from './AssistantMessage.module.css'

const usageUrls: Record<string, string> = {
  'https://api.deepseek.com': 'https://platform.deepseek.com/top_up',
  'https://api.anthropic.com/v1': 'https://platform.claude.com/',
  'https://generativelanguage.googleapis.com/v1beta': 'https://aistudio.google.com/',
  'https://api.commandcode.ai/provider/v1': 'https://commandcode.ai/studio/',
  'https://amr-link.open-design.ai/v1': 'https://open-design.ai/cloud/dashboard',
  'https://api.openai.com/v1': 'https://platform.openai.com/usage',
}

function RerunWithModel({
  message,
  disabled,
  onSelect,
  onClose,
}: {
  message: AssistantMessageType
  disabled: boolean
  onSelect: (service: ModelService) => void
  onClose: () => void
}) {
  const settings = useSettings()
  const zh = settings.locale === 'zh-CN'
  const title = zh ? '用另一模型重答' : 'Rerun with another model'
  const choices = useModelChoices(listModelServices(settings), message.serviceId, zh)
  return (
    <Modal
      title={title}
      closable
      onClose={onClose}
    >
      <div style={{ display: 'grid', gap: 8 }}>
      {choices
        .filter((option) => message.serviceId
          ? modelConfigurationId(option) !== message.serviceId ||
            option.model !== message.model || option.baseUrl !== message.baseUrl || option.protocol !== message.protocol
          : option.model !== message.model)
        .map((option) => (
          <Button
            key={option.id}
            size="m"
            variant="outlined"
            disabled={disabled}
            onClick={() => {
              onClose()
              onSelect(option)
            }}
          >
            {option.label}
          </Button>
        ))}
      </div>
    </Modal>
  )
}

export const AssistantMessage = memo(function AssistantMessage({
  sessionId,
  message,
  isLast,
  streaming,
  busy,
  versions,
  onSelectVersion,
}: {
  sessionId: string
  message: AssistantMessageType
  isLast: boolean
  streaming: boolean
  busy: boolean
  versions: MessageVersions
  onSelectVersion: SelectMessageVersion
}) {
  const t = useTranslate()
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const [actionPanel, setActionPanel] = useState<'actions' | 'models' | null>(null)
  const actionsLabel = zh ? '回答操作' : 'Answer actions'
  const projectId = useChatStore((state) => state.sessionCache[sessionId]?.projectId ?? null)
  const hasOriginalAttachments = useChatStore((state) => {
    const question = state.sessionCache[sessionId]?.messages.find((item) => item.id === message.parentId)
    return question?.role === 'user' && question.files.length > 0
  })
  const rerun = async (options: ReturnType<typeof getComposerOptions> | undefined) => {
    if (!options) { return }
    if (hasOriginalAttachments && !options.service.capabilities.attachments) {
      showToast(t('originalAttachmentsUnsupported'))
      return
    }
    if (await ensureTurnCredentials(options)) {
      stopReadAloud()
      regenerateReply(sessionId, message.id, undefined, undefined, options)
    }
  }
  const view = useReplyView(message, streaming)
  const panelEntry = useSearchPanel((state) => state.entry)
  const notice = streaming ? null : describeReply(message)
  const baseUrl = message.baseUrl ?? useSettings.getState().apiBaseUrl
  const accountLogin = message.serviceId?.startsWith('model-siwc-')
  const usageUrl = accountLogin ? 'https://chatgpt.com/settings/usage' : usageUrls[baseUrl.replace(/\/+$/, '')]
  // 安全拒绝：已下发的思考与正文按协议丢弃，只显示模板答复。
  const refused = message.stopReason === 'refusal'
  const answer = refused ? null : view.answer
  const responseText = [answer?.text, notice?.presentation === 'response' ? notice.text : null]
    .filter(Boolean)
    .join('\n\n')
  const copyText = responseText || notice?.text
  const waiting = streaming && view.steps.length === 0 && !view.answer && !message.thinking
  const summaryEntry = `${message.id}-summary`
  const isErrorNotice = Boolean(notice && notice.presentation !== 'response' && notice.action)
  const auxiliarySources = message.turnContext?.deepSeekNotes?.sources?.flatMap((source) => {
    const url = safeDeepSeekUrl(source?.url)
    return url ? [{ url, title: source.title || url }] : []
  }) ?? []

  return (
    <div data-message-id={message.id} className={styles.message}>
      <div className={styles.avatarLine}><MascotAvatar size={28} /></div>
      {refused ? null : (
        <ReplyArea
          message={message}
          view={view}
          streaming={streaming}
          hasResponse={!!responseText}
        />
      )}
      {answer ? (
        <Markdown
          className="ds-assistant-message-main-content"
          content={answer.markdown}
          loading={streaming}
          cacheKey={message.id}
          disableLink={false}
          sources={view.sources}
        />
      ) : null}
      {auxiliarySources.length > 0 && <details className={styles.assistSources}>
        <summary>{zh ? 'DeepSeek 联网来源' : 'DeepSeek web sources'}</summary>
        <ul>{auxiliarySources.map(({ url, title }) => <li key={url}><a href={url} target="_blank" rel="noreferrer">{title}</a></li>)}</ul>
      </details>}
      {message.generatedImageId ? (
        <ImageResult assetId={message.generatedImageId} sessionId={sessionId} projectId={projectId} />
      ) : null}
      {streaming && message.imageToolRunning && <div className={styles.notice} role="status">{zh ? '正在生成图片…' : 'Generating an image…'}</div>}
      {message.illustrations?.map(id=><ImageResult key={id} assetId={id} sessionId={sessionId} projectId={projectId}/>)}
      {message.illustrationError&&<div role="alert">{message.illustrationError}</div>}
      {waiting ? (
        <div className={styles.waiting}>
          {[0, 1, 2].map((index) => (
            <span key={index} className={styles.waitingDot} />
          ))}
        </div>
      ) : null}
      {notice?.presentation === 'response' ? (
        <Markdown
          className="ds-assistant-message-main-content"
          content={notice.text}
          loading={false}
          cacheKey={`${message.id}-template`}
          disableLink={false}
        />
      ) : notice ? (
        <div className={clsx(styles.notice, isErrorNotice && styles.noticeError)}>
          <IconWarningOutline16 />
          <span>
            {notice.text}
            {notice.action === 'apiKey' ? (
              <>
                {' '}
                <button
                  type="button"
                  className={styles.noticeAction}
                  onClick={() => openConnectionFor(baseUrl, message.serviceId)}
                >
                  {accountLogin ? (zh ? '重新授权此账号' : 'Reconnect this account') : t('changeApiKey')}
                </button>
              </>
            ) : null}
            {notice.action === 'topUp' ? (
              <>
                {' '}
                {usageUrl ? (
                  <a className={styles.noticeAction} href={usageUrl} target="_blank" rel="noreferrer">
                    {zh ? '查看服务用量' : 'View provider usage'}
                  </a>
                ) : (
                  <button type="button" className={styles.noticeAction} onClick={() => openConnectionFor(baseUrl, message.serviceId)}>
                    {zh ? '管理此连接' : 'Manage this connection'}
                  </button>
                )}
              </>
            ) : null}
          </span>
        </div>
      ) : null}
      {!streaming && !refused && view.searchResults.length > 0 ? (
        <div
          className={clsx(styles.summary, panelEntry === summaryEntry && styles.summaryActive)}
          onClick={() => toggleSearchPanel(summaryEntry, view.searchResults)}
        >
          <SiteThumbnails sources={view.searchResults} />
          <span>
            {t(
              view.searchResults.length === 1 ? 'messageSearchSummary' : 'messageSearchSummaries',
              { count: view.searchResults.length }
            )}
          </span>
        </div>
      ) : null}
      {streaming ? null : (
        <div className={styles.bottom}>
          <div className={clsx(styles.actions, isLast && styles.alwaysShow)}>
            {copyText ? <CopyButton text={copyText} /> : null}
            {responseText && !refused ? (
              <ReadAloudButton messageId={message.id} text={responseText} />
            ) : null}
            {(copyText || !message.generatedImageId || (isLast && canContinueReply(message))) &&
              <IconButton icon={<V2Icon name="more" />} tooltip={actionsLabel} tooltipPlacement="bottom"
                aria-haspopup="dialog" onClick={() => setActionPanel('actions')} />}
          </div>
          <BranchSwitcher versions={versions} disabled={busy} onSelect={onSelectVersion} />
          {actionPanel === 'actions' && <Modal title={actionsLabel} closable
            className={styles.actionPanel} mainClassName={styles.actionList} onClose={() => setActionPanel(null)}>
            {copyText && <button type="button" onClick={() => {
              setActionPanel(null)
              openMessageShare({ title: message.model ?? 'Professor Chat', text: formatAssistantSourceReferences(copyText, message) })
            }}><V2Icon name="share" />{zh ? '分享' : 'Share'}</button>}
            {!message.generatedImageId && <>
              <button type="button" disabled={busy || refused} onClick={() => {
                setActionPanel(null)
                void rerun(getComposerOptions(sessionId))
              }}><V2Icon name="refresh" />{t('regenerate')}</button>
              <button type="button" disabled={busy || refused} onClick={() => setActionPanel('models')}>
                <V2Icon name="cpu" />{zh ? '用另一模型重答' : 'Rerun with another model'}
              </button>
            </>}
            {message.status === 'done' && responseText.length >= 150 &&
              (!message.illustrations?.length || message.illustrationError) && (
                <button type="button" onClick={() => {
                  setActionPanel(null)
                  void illustrateReply(sessionId, message.id)
                }}><V2Icon name="image" />{zh ? '为回答配图' : 'Illustrate answer'}</button>
              )}
            {isLast && canContinueReply(message) && <button type="button" disabled={busy}
              onClick={async () => {
                setActionPanel(null)
                const { service } = getComposerOptions(sessionId)
                if (!await ensureModelCredential(message.baseUrl ?? service.baseUrl, message.serviceId)) { return }
                stopReadAloud()
                continueReply(sessionId, message.id)
              }}
            >
              <V2Icon name="chev-right" />{t('continueGenerating')}
            </button>}
          </Modal>}
          {actionPanel === 'models' && <RerunWithModel message={message} disabled={busy || refused}
            onClose={() => setActionPanel(null)} onSelect={(service) => void rerun(getRerunOptions(sessionId, service.id))} />}
        </div>
      )}
    </div>
  )
})
