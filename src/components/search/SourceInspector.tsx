import clsx from 'clsx'
import { useState } from 'react'
import { addDraftAssetReference, addDraftChunkReference, getDraftKey } from '../../services/chat/drafts.js'
import { useChatStore } from '../../services/chat/store.js'
import { formatLocator, formatLocatorLabel } from '../../services/project/parsers.js'
import { readWorkspaceAssetBytes, useProjectWorkspace } from '../../services/project/workspace.js'
import { useSettings } from '../../services/settings.js'
import { readSourceUrlText } from '../../services/tools/runtime.js'
import { saveLocalBlob } from '../../utils/saveLocalFile.js'
import { showToast } from '../base/toastState.js'
import { V2Icon } from '../base/v2Icons.js'
import {
  closeSourcePreview,
  openSourcePreview,
  useWorkspaceModals,
} from '../modals/workspaceModalsState.js'
import { openAssetPreview } from './assetPreview.js'
import { closeSearchPanel, useSearchPanel } from './searchPanelState.js'
import styles from './SourceInspector.module.css'

/**
 * 统一右侧浮动「来源原文 / 网页来源」检查器（1:1 对齐 v2-redesign.html .inspector）
 * 宽屏右侧悬浮卡片，中等屏幕右侧覆层，窄屏手机自动切换底部抽屉。
 */
export const SourceInspector = () => {
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const activeId = useChatStore((state) => state.activeId)
  const sessionProjectId = useChatStore((state) =>
    state.sessions.find((session) => session.id === state.activeId)?.projectId ?? null
  )
  const activeProjectId = useProjectWorkspace((state) => state.activeProjectId)
  const chatProjectId = activeId ? sessionProjectId : activeProjectId
  const preview = useWorkspaceModals((state) => state.previewSource)
  const activeView = useWorkspaceModals((state) => state.activeView)
  const projectPageId = useWorkspaceModals((state) => state.projectPageId)
  const asset = useProjectWorkspace((state) => state.assets.find((entry) => entry.id === preview?.assetId))
  const searchEntry = useSearchPanel((state) => state.entry)
  const searchSources = useSearchPanel((state) => state.sources)
  const [selectedWebIdx, setSelectedWebIdx] = useState(0)
  const [loadingUrl, setLoadingUrl] = useState(false)
  const [readingPage, setReadingPage] = useState<object | null>(null)

  const open = Boolean(preview || searchEntry)
  if (!open) {
    return null
  }

  const handleClose = () => {
    if (preview) {
      closeSourcePreview()
    }
    if (searchEntry) {
      closeSearchPanel()
    }
  }

  const activeWebSource =
    !preview && searchSources.length > 0
      ? (searchSources[Math.min(selectedWebIdx, searchSources.length - 1)] ?? searchSources[0])
      : null

  const isWeb = preview ? /^https?:\/\//i.test(preview.source.url) : Boolean(activeWebSource)
  const citedChunk = preview?.source.projectExcerpt
  const locator = citedChunk?.locator
  const inChatScope = asset?.projectId === chatProjectId &&
      (chatProjectId !== null || asset.sessionRefs.length === 0 || (activeId !== null && asset.sessionRefs.includes(activeId)))
  const readableAsset = asset && (
    activeView === 'library' ||
    (activeView === 'project' && asset.projectId === (projectPageId ?? activeProjectId)) ||
    inChatScope
  ) ? asset : undefined
  const historical = Boolean(citedChunk && readableAsset && !readableAsset.chunks.some((chunk) => chunk.id === citedChunk.chunkId))
  const canQuote = readableAsset && inChatScope && !historical
  const pdfChunks = !historical && locator?.kind === 'pdf' ? readableAsset?.chunks.filter((chunk) =>
    chunk.locator.kind === 'pdf' && chunk.locator.page === locator.page
  ) : undefined
  const showPage = Boolean(preview && readingPage === preview && pdfChunks?.length)

  const title = preview?.title || activeWebSource?.title || (zh ? '来源原文' : 'Source excerpt')
  const url = preview?.source.url || activeWebSource?.url || ''
  const siteName = preview?.source.siteName || activeWebSource?.siteName || ''
  const excerpt =
    (showPage ? pdfChunks?.map((chunk) => chunk.text).join('\n\n') : preview?.content) ||
    activeWebSource?.snippet ||
    (zh ? '暂无可展示摘录内容。' : 'No excerpt available.')

  const badgeText = isWeb
    ? 'WEB'
    : title.split('.').pop()?.toUpperCase().slice(0, 4) || 'DOC'

  const handleReadInline = async () => {
    const targetSource = preview?.source ?? activeWebSource
    if (!targetSource || !/^https?:\/\//i.test(targetSource.url) || loadingUrl) {
      return
    }
    setLoadingUrl(true)
    const controller = new AbortController()
    try {
      const page = await readSourceUrlText(targetSource.url, controller.signal)
      if (useWorkspaceModals.getState().previewSource !== preview || useSearchPanel.getState().entry !== searchEntry) {
        return
      }
      openSourcePreview({ source: targetSource, title: page.title, content: page.content })
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    } finally {
      setLoadingUrl(false)
    }
  }

  const downloadOriginal = async () => {
    if (!readableAsset) {
      return
    }
    try {
      const bytes = await readWorkspaceAssetBytes(readableAsset.id, readableAsset.projectId)
      await saveLocalBlob(readableAsset.name, new Blob([bytes as BlobPart], { type: readableAsset.mimeType }))
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <>
      <div className={styles.scrim} onClick={handleClose} aria-hidden="true" />
      <aside
        className={styles.inspector}
        aria-label={isWeb ? (zh ? '网页来源' : 'Web source') : zh ? '来源原文' : 'Source excerpt'}
      >
        <div className={styles.head}>
          <span className={styles.kicker}>
            {isWeb ? (zh ? '网页来源' : 'Web Source') : zh ? '来源原文' : 'Source Excerpt'}
          </span>
          <button
            type="button"
            className={styles.iconBtn}
            aria-label={zh ? '关闭' : 'Close'}
            onClick={handleClose}
          >
            <V2Icon name="close" size={16} />
          </button>
        </div>

        <div className={styles.body}>
          <div className={styles.sourceHeaderCard}>
            <span className={clsx(styles.docBadge, isWeb && styles.docBadgeWeb)}>{badgeText}</span>
            <div className={styles.titleWrap}>
              <h3>{title}</h3>
              <div className={styles.tags}>
                {siteName ? <span className={styles.metaTag}>{siteName}</span> : null}
              </div>
              {isWeb && url ? <div className={styles.webUrl}>{url}</div> : null}
            </div>
          </div>

          <div className={styles.excerptLabel}>
            {isWeb
              ? zh
                ? '检索与阅读摘录'
                : 'Extracted web snippet'
              : zh
                ? '本地解析原文摘录'
                : 'Local parsed excerpt'}
          </div>
          {readableAsset && (readableAsset.chunks.length > 1 || (historical && readableAsset.chunks.length > 0)) ? (
            <label className={styles.locatorSelect}>
              {zh ? '原件位置' : 'Location in original'}
              <select
                value={citedChunk?.chunkId ?? ''}
                onChange={(event) => openAssetPreview(readableAsset, event.target.value)}
              >
                {citedChunk && !readableAsset.chunks.some((chunk) => chunk.id === citedChunk.chunkId) ? (
                  <option value={citedChunk.chunkId}>{formatLocator(citedChunk.locator)}</option>
                ) : null}
                {readableAsset.chunks.map((chunk) => (
                  <option key={chunk.id} value={chunk.id}>
                    {formatLocator(chunk.locator)} · {chunk.text.trim().slice(0, 64)}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {historical && <p>{zh ? '这是回答生成时保存的摘录。请选择上方重新解析的位置查看当前原文。' : 'This excerpt was saved with the answer. Select a reindexed location to read the current source.'}</p>}
          <div className={styles.excerptPaper}>{excerpt}</div>

          <div className={styles.excerptNote}>
            <span>
              {isWeb ? (zh ? '联网溯源摘录' : 'Web citation') : zh ? '本地解析摘录' : 'Local excerpt'}
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              {isWeb && /^https?:\/\//i.test(url) ? (
                <>
                  <button
                    type="button"
                    className={styles.actionBtn}
                    disabled={loadingUrl}
                    onClick={() => void handleReadInline()}
                  >
                    <span>
                      {loadingUrl
                        ? zh
                          ? '读取中…'
                          : 'Loading…'
                        : zh
                          ? '阅读原文'
                          : 'Read source'}
                    </span>
                  </button>
                  <a
                    className={styles.actionBtn}
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <V2Icon name="external" size={13} />
                    <span>{zh ? '打开原网页' : 'Open URL'}</span>
                  </a>
                </>
              ) : null}
              {pdfChunks?.length ? (
                <button type="button" className={styles.actionBtn} onClick={() => setReadingPage(showPage ? null : preview)}>
                  {showPage
                    ? (zh ? '查看引用摘录' : 'View cited excerpt')
                    : (zh ? '阅读该页文字' : 'Read page text')}
                </button>
              ) : null}
              {readableAsset ? (
                <button type="button" className={styles.actionBtn} onClick={() => void downloadOriginal()}>
                  <V2Icon name="external" size={13} />
                  {zh ? '导出原件' : 'Export original'}
                </button>
              ) : null}
              {canQuote ? (
                <button
                  type="button"
                  className={styles.actionBtn}
                  onClick={() => {
                    const draftKey = getDraftKey(activeId, chatProjectId)
                    const label = citedChunk ? formatLocatorLabel(title, citedChunk.locator) : title
                    const prompt = zh ? `请结合「${label}」继续分析` : `Continue the analysis using "${label}"`
                    if (citedChunk) {
                      addDraftChunkReference(draftKey, readableAsset.id, citedChunk.chunkId, prompt)
                    } else {
                      addDraftAssetReference(draftKey, readableAsset.id, prompt)
                    }
                    showToast(zh ? '已加入下轮提问草稿' : 'Added reference to draft')
                  }}
                >
                  <V2Icon name="plus" size={13} />
                  <span>{zh ? '加入下轮提问' : 'Quote in draft'}</span>
                </button>
              ) : null}
            </div>
          </div>

          {!preview && searchSources.length > 0 ? (
            <div className={styles.siblings}>
              <div className={styles.excerptLabel}>
                {zh ? '本轮引用的来源' : 'Referenced sources'}
              </div>
              <div className={styles.siblingList}>
                {searchSources.map((src, idx) => (
                  <button
                    key={src.url}
                    type="button"
                    className={clsx(
                      styles.siblingBtn,
                      idx === selectedWebIdx && styles.siblingBtnActive
                    )}
                    onClick={() => setSelectedWebIdx(idx)}
                  >
                    <span className={styles.siblingName}>
                      {src.title || src.siteName || src.url}
                    </span>
                    <span className={styles.siblingIdx}>{idx + 1}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </aside>
    </>
  )
}
