import type { MouseEvent } from 'react'
import { openUrl } from '@tauri-apps/plugin-opener'
import { inNativeHost } from '../../services/api/nativeModelTransport.js'
import type { Source } from '../../services/chat/view.js'
import { openSourcePreview } from '../modals/workspaceModalsState.js'
import { HoverCard, type HoverCardTrigger } from './HoverCard.js'
import { SourceCard } from './SourceCard.js'

/**
 * 正文里 [citation:N] 的数字角标：悬停预览来源，点击新标签打开。
 * 角标使用带 link 角色的 span，可嵌入链接文字。样式由 .ds-markdown-cite 提供。
 */
export const CitationLink = ({ source }: { source: Source }) => {
  const excerpt = source.projectExcerpt
  const activate = () => {
    if (excerpt) {
      openSourcePreview({ source, title: excerpt.name, content: excerpt.text, assetId: excerpt.assetId })
    } else if (inNativeHost()) {
      void openUrl(source.url).catch(() => {
        window.open(source.url, '_blank', 'noopener,noreferrer')
      })
    } else {
      window.open(source.url, '_blank', 'noopener,noreferrer')
    }
  }
  const open = (event: MouseEvent<HTMLElement>) => {
    event.preventDefault()
    event.stopPropagation()
    activate()
  }
  const renderTrigger: HoverCardTrigger = ({ domRef, domProps }) => (
    <span
      ref={domRef}
      className="ds-markdown-cite"
      {...domProps}
      role="link"
      tabIndex={0}
      aria-label={excerpt ? `P${source.index} · ${source.title} · ${source.siteName}` : source.title}
      onClick={open}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          activate()
        }
      }}
    >
      {excerpt ? `P${source.index}` : source.index}
    </span>
  )
  return (
    <HoverCard renderTrigger={renderTrigger}>
      {excerpt ? <div>{source.title} · {source.siteName}</div> : <SourceCard source={source} />}
    </HoverCard>
  )
}
