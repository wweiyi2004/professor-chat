import { useEffect, useMemo, useRef, useState } from 'react'
import {
  buildMessageVersions,
  getVisibleMessages,
  type MessageVersions,
} from '../../services/chat/branches.js'
import { setDraftQuote } from '../../services/chat/drafts.js'
import type { MessageQuote, Session } from '../../services/chat/types.js'
import { useSettings } from '../../services/settings.js'
import { useReadingNavigation } from './useReadingNavigation.js'
import { quoteBlockIndex } from './readingPositions.js'
import { showToast } from '../base/toastState.js'
import { AssistantMessage } from './AssistantMessage.js'
import { ScrollToBottomContext } from './scrollContext.js'
import { UserMessage } from './UserMessage.js'
import type { Message } from '../../services/chat/types.js'

/**
 * 会话共用可重试的附件上传失败入口，覆盖当前提问与历史消息中的附件。
 * 点击后按失败的回答重新补传附件并请求。
 */
const getUploadRetryId = (messages: Message[], streaming: boolean) => {
  const last = messages.at(-1)
  return !streaming &&
    last?.role === 'assistant' &&
    last.status === 'error' &&
    last.error?.kind === 'upload' &&
    last.error.retryable
    ? last.id
    : null
}
import styles from './MessageList.module.css'

const EMPTY_VERSIONS: MessageVersions = { ids: [], index: -1 }

export const MessageList = ({ session, streaming }: { session: Session; streaming: boolean }) => {
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const messages = getVisibleMessages(session)
  const nav = useReadingNavigation(session, messages, zh)
  const { contentRef, turnFor } = nav
  const quoteRef = useRef<MessageQuote | null>(null)
  const [canQuote, setCanQuote] = useState(false)
  useEffect(() => {
    const onSelection = () => {
      const selection = window.getSelection()
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null
      const messageFor = (node: Node | undefined) =>
        (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>(
          '[data-message-id]'
        )
      const start = messageFor(range?.startContainer)
      const end = messageFor(range?.endContainer)
      const text = selection?.toString().trim()
      if (!text || !start || start !== end || !contentRef.current?.contains(start)) {
        quoteRef.current = null
        setCanQuote(false)
        return
      }
      const rowId = start.dataset.messageId
      if (!rowId) {
        return
      }
      quoteRef.current = {
        sessionId: session.id,
        messageId: rowId,
        turn: turnFor(rowId),
        text,
        blockIndex: range ? quoteBlockIndex(start, range.startContainer) : undefined,
      }
      setCanQuote(true)
    }
    document.addEventListener('selectionchange', onSelection)
    onSelection()
    return () => document.removeEventListener('selectionchange', onSelection)
  }, [session.id, contentRef, turnFor])
  const quoteSelection = () => {
    const quote = quoteRef.current
    if (!quote) {
      return
    }
    setDraftQuote(session.id, quote)
    window.getSelection()?.removeAllRanges()
    const text = document.querySelector<HTMLTextAreaElement>('footer textarea')
    text?.focus({ preventScroll: true })
    showToast(zh ? '引文已加入草稿' : 'Quote added to draft')
  }
  const [previousVersions, setPreviousVersions] = useState(() =>
    buildMessageVersions(session, new Map())
  )
  const versions = useMemo(
    () => buildMessageVersions(session, previousVersions),
    [session, previousVersions]
  )
  if (versions !== previousVersions) {
    setPreviousVersions(versions)
  }
  const lastIndex = messages.length - 1
  const uploadRetryId = getUploadRetryId(messages, streaming)
  return (
    <ScrollToBottomContext.Provider value={nav.align}>
      <div className={styles.viewport}>
        <div ref={nav.scrollRef} className={styles.scroll}>
          <div ref={nav.contentRef} className={styles.column}>
            {messages.map((message, index) =>
              message.role === 'user' ? (
                <UserMessage
                  key={message.id}
                  sessionId={session.id}
                  message={message}
                  retryUploadId={uploadRetryId}
                  isFirst={index === 0}
                  isLast={index === lastIndex || index === lastIndex - 1}
                  busy={streaming}
                  versions={versions.get(message.id) ?? EMPTY_VERSIONS}
                  onSelectVersion={nav.selectVersion}
                />
              ) : (
                <AssistantMessage
                  key={message.id}
                  sessionId={session.id}
                  message={message}
                  isLast={index === lastIndex}
                  streaming={streaming && index === lastIndex}
                  busy={streaming}
                  versions={versions.get(message.id) ?? EMPTY_VERSIONS}
                  onSelectVersion={nav.selectVersion}
                />
              )
            )}
          </div>
        </div>
        <div className={styles.readingControls} aria-label={zh ? '阅读操作' : 'Reading controls'}>
          {canQuote && (
            <button
              type="button"
              onPointerDown={(event) => event.preventDefault()}
              onClick={quoteSelection}
            >
              {zh ? '引用并追问' : 'Quote in reply'}
            </button>
          )}
          {nav.mode !== 'follow' ? (
            <button type="button" onClick={nav.latest}>
              <span aria-hidden="true">↓ </span>
              {zh ? '回到最新' : 'Jump to latest'}
              {streaming && (
                <span
                  className={styles.generatingDot}
                  aria-label={zh ? '正在生成' : 'Generating'}
                />
              )}
            </button>
          ) : (
            <>
              {nav.returnPoint && (
                <button type="button" onClick={nav.back}>
                  {zh ? '返回阅读位置' : 'Back to reading position'}
                </button>
              )}
              {streaming && (
                <button type="button" onClick={nav.pause}>
                  {zh ? '暂停跟随' : 'Pause scrolling'}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </ScrollToBottomContext.Provider>
  )
}
