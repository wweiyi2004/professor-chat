import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Message, Session } from '../../services/chat/types.js'
import { revealMessageBranch, selectMessageVersion } from '../../services/chat/store.js'
import { showToast } from '../base/toastState.js'
import { clearScrollTarget, useWorkspaceModals } from '../modals/workspaceModalsState.js'
import { closeSearchPanel } from '../search/searchPanelState.js'
import { updateReadingTurn } from './TurnNavigator.js'
import {
  captureAnchor,
  findReadingBlock,
  readPosition,
  restoreAnchor,
  savePosition,
  type ReadingAnchor,
  type ReadingMode,
} from './readingPositions.js'

const bottomThreshold = 40
type View = {
  key: string
  sessionId: string
  leaf: string
  turns: Map<string, number>
  total: number
}

function quoteRect(row: HTMLElement, text: string): DOMRect | undefined {
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  let content = ''
  while (walker.nextNode()) {
    const node = walker.currentNode as Text
    if (node.parentElement?.closest('button, script, style, annotation, [aria-hidden=true]')) {
      continue
    }
    nodes.push(node)
    content += node.data
  }
  // Browser selections insert newlines between paragraphs; preserve the start of such a selection.
  if (!content.includes(text)) {
    text =
      text
        .split(/\r?\n/)
        .find((line) => line.trim())
        ?.trim() ?? text
  }
  const start = content.indexOf(text)
  if (start < 0) {
    return undefined
  }
  let offset = 0
  const range = document.createRange()
  for (const node of nodes) {
    if (start >= offset && start < offset + node.length) {
      range.setStart(node, start - offset)
    }
    if (start + text.length > offset && start + text.length <= offset + node.length) {
      range.setEnd(node, start + text.length - offset)
      return range.getBoundingClientRect()
    }
    offset += node.length
  }
  return undefined
}

export function useReadingNavigation(session: Session, messages: Message[], zh: boolean) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const view = useRef<View>({ key: '', sessionId: '', leaf: '', turns: new Map(), total: 0 })
  const position = useRef<{ mode: ReadingMode; anchor: ReadingAnchor | null }>({
    mode: 'follow',
    anchor: null,
  })
  const lastTop = useRef(0)
  const switcher = useRef<{ messageId: string; top: number } | null>(null)
  const [mode, setMode] = useState<ReadingMode>('follow')
  const [returnPoint, setReturnPoint] = useState<ReadingAnchor | null>(null)
  const scrollTarget = useWorkspaceModals((state) => state.scrollTarget)
  const leaf = messages.at(-1)?.id ?? ''

  const remember = useCallback(() => {
    const scroll = scrollRef.current
    if (!scroll || !view.current.key) {
      return
    }
    const m = position.current.mode
    const anchor = m === 'follow' ? null : captureAnchor(scroll)
    position.current = { mode: m, anchor }
    savePosition(view.current.key, position.current)
    lastTop.current = scroll.scrollTop
    const { turns, total, sessionId } = view.current
    updateReadingTurn(sessionId, anchor ? (turns.get(anchor.messageId) ?? 1) : total, total)
  }, [])

  const align = useCallback(() => {
    const scroll = scrollRef.current
    if (!scroll) {
      return
    }
    if (position.current.mode === 'follow') {
      scroll.scrollTop = scroll.scrollHeight
    } else {
      restoreAnchor(scroll, position.current.anchor)
    }
    lastTop.current = scroll.scrollTop
  }, [])

  const enter = useCallback(
    (next: ReadingMode, anchor: ReadingAnchor | null = null) => {
      position.current = { mode: next, anchor }
      setMode(next)
      align()
      remember()
    },
    [align, remember]
  )

  useLayoutEffect(() => {
    const scroll = scrollRef.current
    if (!scroll || !leaf) {
      return
    }
    const previous = view.current
    const key = JSON.stringify([session.id, leaf])
    if (previous.key === key) {
      return
    }
    const turns = new Map<string, number>()
    let total = 0
    for (const message of messages) {
      if (message.role === 'user') {
        total++
      }
      turns.set(message.id, total)
    }
    view.current = { key, sessionId: session.id, leaf, turns, total }
    setReturnPoint(null)
    const saved = readPosition(key)
    const branchSwitch = switcher.current
    switcher.current = null
    if (
      saved &&
      (!branchSwitch || saved.mode !== 'follow') &&
      (!saved.anchor || turns.has(saved.anchor.messageId))
    ) {
      enter(saved.mode, saved.anchor)
    } else if (branchSwitch) {
      const el = scroll.querySelector<HTMLElement>(
        '[data-message-version="' + CSS.escape(branchSwitch.messageId) + '"]'
      )
      if (el) {
        scroll.scrollTop += el.getBoundingClientRect().top - branchSwitch.top
      }
      enter('reading', captureAnchor(scroll))
    } else if (
      previous.sessionId === session.id &&
      turns.has(previous.leaf) &&
      position.current.mode === 'paused'
    ) {
      enter('paused', position.current.anchor)
    } else {
      enter('follow')
    }
  }, [session.id, leaf, messages, enter])

  useLayoutEffect(() => {
    const scroll = scrollRef.current
    const content = contentRef.current
    if (!scroll || !content) {
      return
    }
    const observer = new ResizeObserver(align)
    observer.observe(content)
    observer.observe(scroll)
    const onScroll = () => {
      const top = scroll.scrollTop
      if (Math.abs(top - lastTop.current) < 0.5) {
        return
      }
      const m = position.current.mode
      const near = scroll.scrollHeight - top - scroll.clientHeight < bottomThreshold
      if (m !== 'paused') {
        const next =
          near && top > lastTop.current ? 'follow' : !near && top < lastTop.current ? 'reading' : m
        position.current.mode = next
        setMode(next)
      }
      if (top < lastTop.current) {
        setReturnPoint(null)
      }
      remember()
    }
    scroll.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      scroll.removeEventListener('scroll', onScroll)
      observer.disconnect()
    }
  }, [align, remember])

  useEffect(closeSearchPanel, [session.id, leaf])

  useLayoutEffect(() => {
    if (!scrollTarget || scrollTarget.sessionId !== session.id) {
      return
    }
    const scroll = scrollRef.current
    if (!scroll) {
      return
    }
    const row = scroll.querySelector<HTMLElement>(
      '[data-message-id="' + CSS.escape(scrollTarget.messageId) + '"]'
    )
    if (!row) {
      if (revealMessageBranch(session.id, scrollTarget.messageId)) {
        return
      }
      clearScrollTarget(scrollTarget.nonce)
      showToast(
        zh
          ? '暂时无法打开这条消息。若正在生成，请在结束后切换分支。'
          : 'This message is unavailable. A branch can be opened after generation finishes.'
      )
      return
    }
    const headings = row.querySelectorAll<HTMLElement>(
      '.ds-assistant-message-main-content :is(h1,h2,h3,h4,h5,h6)'
    )
    const heading =
      scrollTarget.headingIndex === undefined ? undefined : headings[scrollTarget.headingIndex]
    const block = findReadingBlock(row, scrollTarget.blockIndex)
    const target = heading ?? block ?? row
    const rect =
      (scrollTarget.quoteText ? quoteRect(block ?? row, scrollTarget.quoteText) : undefined) ??
      target.getBoundingClientRect()
    const viewport = scroll.getBoundingClientRect()
    scroll.scrollTop += rect.top - viewport.top - Math.min(40, scroll.clientHeight / 8)
    enter(position.current.mode === 'paused' ? 'paused' : 'reading', captureAnchor(scroll))
    clearScrollTarget(scrollTarget.nonce)
  }, [scrollTarget, session.id, leaf, zh, enter])

  const pause = () => {
    if (scrollRef.current) {
      enter('paused', captureAnchor(scrollRef.current))
    }
  }
  const latest = () => {
    if (scrollRef.current) {
      setReturnPoint(captureAnchor(scrollRef.current))
      enter('follow')
    }
  }
  const back = () => {
    if (returnPoint) {
      enter('reading', returnPoint)
      setReturnPoint(null)
    }
  }
  const selectVersion = useCallback(
    (messageId: string, top: number) => {
      remember()
      switcher.current = { messageId, top }
      closeSearchPanel()
      selectMessageVersion(session.id, messageId)
    },
    [remember, session.id]
  )

  const turnFor = useCallback((messageId: string) => view.current.turns.get(messageId) ?? 1, [])
  return {
    scrollRef,
    contentRef,
    align,
    mode,
    pause,
    latest,
    back,
    returnPoint,
    selectVersion,
    turnFor,
  }
}
