import clsx from 'clsx'
import { useState } from 'react'
import { useSettings } from '../../services/settings.js'
import { readSourceUrlText } from '../../services/tools/runtime.js'
import type { Source } from '../../services/chat/view.js'
import { formatDate } from '../../utils/format.js'
import { showToast } from '../base/toastState.js'
import { openSourcePreview } from '../modals/workspaceModalsState.js'
import { SiteLogo } from './SiteLogo.js'
import styles from './SourceCard.module.css'

/** 显示为 YYYY/MM/DD；无法解析的日期原样显示 */
const formatPublishedAt = (value: string | null) => (value ? (formatDate(value, '/') ?? value) : '')

/**
 * 搜索结果卡片：站点图标与名称、日期、标题、摘要，以及应用内原文阅读按钮。
 */
export const SourceCard = ({ source, className }: { source: Source; className?: string }) => {
  const date = formatPublishedAt(source.publishedAt)
  const zh = useSettings((s) => s.locale === 'zh-CN')
  const [loading, setLoading] = useState(false)

  const readInline = async () => {
    if (loading) {
      return
    }
    setLoading(true)
    const controller = new AbortController()
    try {
      const page = await readSourceUrlText(source.url, controller.signal)
      openSourcePreview({ source, title: page.title, content: page.content })
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className={clsx(styles.card, className)}>
      <a className={styles.anchor} href={source.url} target="_blank" rel="noreferrer">
        <div className={styles.meta}>
          <SiteLogo url={source.siteIcon} className={styles.siteIcon} />
          {source.siteName ? <span className={styles.siteName}>{source.siteName}</span> : null}
          {source.siteName && date ? <span className={styles.divider} /> : null}
          {date ? <span className={styles.date}>{date}</span> : null}
        </div>
        <div className={styles.title}>{source.title}</div>
        {source.snippet ? <div className={styles.snippet}>{source.snippet}</div> : null}
      </a>
      <div style={{ marginTop: '6px' }}>
        <button
          type="button"
          onClick={() => void readInline()}
          disabled={loading}
          style={{
            padding: '2px 8px',
            borderRadius: '6px',
            border: '1px solid var(--dsw-alias-border-l2)',
            background: 'transparent',
            color: 'var(--dsw-alias-label-secondary)',
            fontSize: '11px',
            cursor: 'pointer',
          }}
        >
          {loading ? (zh ? '读取中...' : 'Loading...') : zh ? '阅读原文' : 'Read source'}
        </button>
      </div>
    </div>
  )
}
