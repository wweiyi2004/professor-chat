import { workspaceKey } from '../../services/workspaceCopies.js'

export type ReadingMode = 'follow' | 'reading' | 'paused'
export type ReadingAnchor = { messageId: string; blockIndex: number; offset: number }
export type ReadingPosition = { mode: ReadingMode; anchor: ReadingAnchor | null }

const key = workspaceKey('professor-chat:reading-positions-v1')
const maxEntries = 96
const positions = new Map<string, ReadingPosition>()
let pendingWrite: ReturnType<typeof setTimeout> | undefined

// Anchors contain only a message ID, a block ordinal and an offset, and are scoped to this workspace.
try {
  const items: unknown = JSON.parse(localStorage.getItem(key) || '[]')
  if (Array.isArray(items)) {
    for (const item of items.slice(-maxEntries)) {
      if (!Array.isArray(item) || typeof item[0] !== 'string') {
        continue
      }
      const p = item[1] as ReadingPosition | undefined
      if (!p || !['follow', 'reading', 'paused'].includes(p.mode)) {
        continue
      }
      if (
        p.anchor &&
        (typeof p.anchor.messageId !== 'string' ||
          !Number.isFinite(p.anchor.offset) ||
          !Number.isInteger(p.anchor.blockIndex))
      ) {
        continue
      }
      positions.set(item[0], p)
    }
  }
} catch {
  /* Unavailable storage still permits in-session navigation. */
}

export const readPosition = (key: string) => positions.get(key)

const flush = () => {
  if (pendingWrite !== undefined) {
    clearTimeout(pendingWrite)
  }
  pendingWrite = undefined
  try {
    localStorage.setItem(key, JSON.stringify([...positions]))
  } catch {
    /* Keep the in-memory anchor. */
  }
}

export const savePosition = (viewKey: string, position: ReadingPosition) => {
  if (!viewKey) {
    return
  }
  positions.delete(viewKey)
  positions.set(viewKey, position)
  const oldest = positions.size > maxEntries ? positions.keys().next().value : undefined
  if (oldest !== undefined) {
    positions.delete(oldest)
  }
  pendingWrite ??= setTimeout(flush, 250)
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    if (pendingWrite !== undefined) {
      flush()
    }
  })
}

const bodyBlocks = (message: Element) =>
  message.querySelectorAll<HTMLElement>(
    '.ds-assistant-message-main-content p, .ds-assistant-message-main-content :is(h1,h2,h3,h4,h5,h6), ' +
      '.ds-assistant-message-main-content li, .ds-assistant-message-main-content pre, .ds-assistant-message-main-content tr'
  )

export const quoteBlockIndex = (message: Element, node: Node): number | undefined => {
  const element = node instanceof Element ? node : node.parentElement
  const block = element?.closest<HTMLElement>('p,h1,h2,h3,h4,h5,h6,li,pre,tr')
  if (!block) {
    return undefined
  }
  const index = Array.from(bodyBlocks(message)).indexOf(block)
  return index >= 0 ? index : undefined
}

export const findReadingBlock = (message: Element, index?: number) =>
  index !== undefined && index >= 0 ? bodyBlocks(message)[index] : undefined

// Rows may contain collapsed thinking or nested lists. Use document order to keep a stable block ordinal.
export function captureAnchor(scroller: HTMLElement): ReadingAnchor | null {
  const rows = scroller.firstElementChild?.children
  if (!rows?.length) {
    return null
  }
  const top = scroller.getBoundingClientRect().top
  let lo = 0
  let hi = rows.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (rows[mid].getBoundingClientRect().bottom > top) {
      hi = mid
    } else {
      lo = mid + 1
    }
  }
  const row = rows[lo] as HTMLElement
  const messageId = row.dataset.messageId
  if (!messageId) {
    return null
  }
  let target: Element = row
  let blockIndex = -1
  if (row.getBoundingClientRect().top < top) {
    const blocks = bodyBlocks(row)
    let left = 0
    let right = blocks.length
    while (left < right) {
      const mid = (left + right) >>> 1
      if (blocks[mid].getBoundingClientRect().top <= top) {
        left = mid + 1
      } else {
        right = mid
      }
    }
    blockIndex = left - 1
    if (blockIndex >= 0) {
      target = blocks[blockIndex]
    }
  }
  return { messageId, blockIndex, offset: target.getBoundingClientRect().top - top }
}

export function restoreAnchor(scroller: HTMLElement, anchor: ReadingAnchor | null): boolean {
  if (!anchor) {
    return false
  }
  const row = scroller.querySelector<HTMLElement>(
    '[data-message-id="' + CSS.escape(anchor.messageId) + '"]'
  )
  if (!row) {
    return false
  }
  const target = anchor.blockIndex < 0 ? row : (bodyBlocks(row)[anchor.blockIndex] ?? row)
  const delta =
    target.getBoundingClientRect().top - scroller.getBoundingClientRect().top - anchor.offset
  if (Math.abs(delta) > 1) {
    scroller.scrollTop += delta
  }
  return true
}
