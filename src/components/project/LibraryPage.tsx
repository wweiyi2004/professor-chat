import { DeleteWorkspaceItemButton } from './DeleteWorkspaceItemButton.js'
import { visibleLibraryAssets } from '../../services/project/assetScope.js'
import { prepareAttachmentSelection } from '../../services/chat/inlineAttachments.js'
import clsx from 'clsx'
import { useRef, useState } from 'react'
import { formatSize } from '../../services/attachments.js'
import { addDraftFiles, getDraft, getDraftKey, queueDraftFiles } from '../../services/chat/drafts.js'
import { getComposerOptions, useChatStore } from '../../services/chat/store.js'
import { useImageService } from '../../services/image/config.js'
import { formatLocator } from '../../services/project/parsers.js'
import {
  importWorkspaceAsset,
  projectCore,
  readWorkspaceAssetBytes,
  useProjectWorkspace,
} from '../../services/project/workspace.js'
import { useSettings } from '../../services/settings.js'
import { showToast } from '../base/toastState.js'
import { V2Icon } from '../base/v2Icons.js'
import { MascotIllustration } from '../brand/Mascot.js'
import { openImageStudioForSource } from '../image/imageStudioState.js'
import { ProjectChartAction } from '../chart/ProjectChartAction.js'
import {
  backToChatView,
  openImageModal,
  openToolsModal,
} from '../modals/workspaceModalsState.js'
import { openAssetPreview } from '../search/assetPreview.js'
import styles from './EditorialPages.module.css'

export const LibraryPage = () => {
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const activeId = useChatStore((state) => state.activeId)
  const activeProjectId = useProjectWorkspace((state) => state.activeProjectId)
  const sessionProjectId = useChatStore((state) =>
    state.sessions.find((session) => session.id === state.activeId)?.projectId ?? null
  )
  const chatProjectId = activeId ? sessionProjectId : activeProjectId
  const canEditImage = useImageService((state) => state.config?.canEdit === true)
  const projects = useProjectWorkspace((state) => state.projects)
  const assets = useProjectWorkspace((state) => state.assets)
  const [filter, setFilter] = useState<string>('scope')
  const fileInputRef = useRef<HTMLInputElement>(null)

  const visibleAssets = visibleLibraryAssets(assets, activeId, chatProjectId)
  const libraryEmpty = visibleAssets.length === 0
  const scopedAssets = visibleAssets.filter((asset) => asset.projectId === chatProjectId)
  const filtered =
    filter === 'all'
      ? visibleAssets
      : filter === 'scope'
        ? scopedAssets
      : filter === 'images'
        ? scopedAssets.filter((a) => a.kind === 'image')
        : visibleAssets.filter((a) => a.projectId === filter)

  const handleImport = async (files: FileList | null) => {
    if (!files || files.length === 0) {return}
    const targetProject = projects.find((project) => project.id === filter)?.id ?? chatProjectId
    const selected = Array.from(files)
    let imported = 0
    const failures: string[] = []
    for (const file of selected) {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer())
        await importWorkspaceAsset({
          projectId: targetProject,
          sessionId: targetProject === chatProjectId ? activeId ?? undefined : undefined,
          name: file.name,
          mimeType: file.type || 'application/octet-stream',
          bytes,
        })
        imported++
      } catch (err) {
        failures.push(`${file.name} · ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    const result = zh ? `已导入 ${imported}/${selected.length} 份资料` : `Imported ${imported}/${selected.length} files`
    showToast(failures.length ? `${result} · ${failures[0]}` : result)
  }

  const handleAttach = async (assetId: string, projectId: string | null, name: string, mimeType: string) => {
    if (projectId !== chatProjectId) {return}
    const key = getDraftKey(activeId, chatProjectId)
    try {
      await queueDraftFiles(key, async valid => {
        const bytes = await readWorkspaceAssetBytes(assetId, projectId)
        const file = new File([bytes as BlobPart], name, { type: mimeType || 'application/octet-stream' })
        const { service } = getComposerOptions(activeId, chatProjectId)
        const checked = await prepareAttachmentSelection([file], getDraft(key).attachments.length, service.capabilities, zh,
          getDraft(key).attachments.reduce((sum, a) => sum + a.file.size, 0))
        if (!valid()) { return }
        if (!checked.files.length) { showToast(checked.problems.join(' · ')); return }
        const err = addDraftFiles(key, checked.files, null, [assetId])
        if (err) {
          showToast(err)
        } else {
          showToast(zh ? `已附加「${name}」到当前对话` : `Attached "${name}"`)
          backToChatView()
        }
      })
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div className={styles.scroller}>
      <div className={styles.wrap}>
        <button type="button" className={styles.backLink} onClick={backToChatView}>
          <V2Icon name="chev-left" size={15} />
          <span>{zh ? '返回当前对话' : 'Back to chat'}</span>
        </button>

        <div className={styles.projectHero}>
          <div>
            <h1 className={styles.pageHeading}>{zh ? '素材库' : 'Library'}</h1>
            <p className={styles.pageSub}>
              {zh
                ? '管理本地解析的论文、表格、图像与研究笔记，按项目隔离并支持精确页码溯源。'
                : 'Manage local papers, spreadsheets, generated images, and notes across projects.'}
            </p>
          </div>
          <div className={styles.btnGroup}>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                void handleImport(e.target.files)
                e.target.value = ''
              }}
            />
            <button
              type="button"
              className={styles.sBtn}
              onClick={() => fileInputRef.current?.click()}
            >
              <V2Icon name="upload" size={14} />
              <span>{zh ? '导入资料' : 'Import'}</span>
            </button>
            <button type="button" className={styles.sBtn} onClick={openImageModal}>
              <V2Icon name="image" size={14} />
              <span>{zh ? '图像生成' : 'Image Studio'}</span>
            </button>
            <button type="button" className={styles.sBtn} onClick={openToolsModal}>
              <V2Icon name="plug" size={14} />
              <span>{zh ? '文档 MCP' : 'Docs/MCP'}</span>
            </button>
          </div>
        </div>

        <div className={styles.filterRow}>
          <button
            type="button"
            className={clsx(styles.filterChip, filter === 'scope' && styles.filterChipActive)}
            onClick={() => setFilter('scope')}
          >
            {zh ? `当前范围 · ${scopedAssets.length}` : `Current scope · ${scopedAssets.length}`}
          </button>
          <button
            type="button"
            className={clsx(styles.filterChip, filter === 'all' && styles.filterChipActive)}
            onClick={() => setFilter('all')}
          >
            {zh ? `全部资料 · ${visibleAssets.length}` : `All · ${visibleAssets.length}`}
          </button>
          <button
            type="button"
            className={clsx(styles.filterChip, filter === 'images' && styles.filterChipActive)}
            onClick={() => setFilter('images')}
          >
            {zh
              ? `图像素材 · ${scopedAssets.filter((a) => a.kind === 'image').length}`
              : `Images · ${scopedAssets.filter((a) => a.kind === 'image').length}`}
          </button>
          {projects.map((p) => {
            const cnt = assets.filter((a) => a.projectId === p.id).length
            return (
              <button
                key={p.id}
                type="button"
                className={clsx(styles.filterChip, filter === p.id && styles.filterChipActive)}
                onClick={() => setFilter(p.id)}
              >
                {p.name} · {cnt}
              </button>
            )
          })}
        </div>

        <div className={styles.catalogList}>
          {filtered.length > 0 ? (
            filtered.map((asset) => {
              const projName = asset.projectId
                ? (projectCore.getProject(asset.projectId)?.name ?? (zh ? '项目资料' : 'Project'))
                : zh
                  ? '全局资料'
                  : 'Standalone'
              const ext = (asset.name.split('.').pop() || asset.kind).toUpperCase().slice(0, 4)
              const firstChunk = asset.chunks[0]
              return (
                <div key={asset.id} className={styles.catalogCard}>
                  <span
                    className={clsx(
                      styles.docBadge,
                      (ext === 'XLSX' || ext === 'CSV') && styles.docBadgeXlsx,
                      (ext === 'MD' || ext === 'TXT') && styles.docBadgeMd
                    )}
                  >
                    {ext}
                  </span>
                  <button
                    type="button"
                    className={styles.catalogMain}
                    onClick={() => openAssetPreview(asset)}
                  >
                    <span className={styles.catalogName}>{asset.name}</span>
                    <span className={styles.catalogMeta}>
                      {projName} ·{' '}
                      {firstChunk ? formatLocator(firstChunk.locator) : ext} ·{' '}
                      {formatSize(asset.sizeBytes)}
                    </span>
                    {firstChunk?.text || asset.parseNotice ? (
                      <span className={styles.catalogExcerpt}>
                        {firstChunk?.text ?? asset.parseNotice}
                      </span>
                    ) : null}
                  </button>
                  <button
                    type="button"
                    className={styles.cardAction}
                    disabled={asset.projectId !== chatProjectId}
                    onClick={() =>
                      void handleAttach(asset.id, asset.projectId, asset.name, asset.mimeType)
                    }
                  >
                    {zh ? '引用到对话' : 'Attach'}
                  </button>
                  {asset.kind === 'image' && canEditImage && asset.projectId === chatProjectId &&
                  (chatProjectId !== null || (activeId !== null && asset.sessionRefs.includes(activeId))) ? (
                    <button
                      type="button"
                      className={styles.cardAction}
                      onClick={() => openImageStudioForSource(asset.id, asset.projectId)}
                    >
                      {zh ? '基于此图修改' : 'Edit this image'}
                    </button>
                  ) : null}
                  <ProjectChartAction asset={asset} className={styles.cardAction} />
                  <DeleteWorkspaceItemButton asset={asset} iconOnly className={styles.iconBtn}
                    disabled={assets.some(item => item.sourceAssetId === asset.id)} />
                </div>
              )
            })
          ) : (
            <div className={styles.catalogEmpty}>
              <div className={styles.catalogEmptyArt}><MascotIllustration /></div>
              <h2>{libraryEmpty
                ? zh ? '素材库还是空的' : 'Your library is empty'
                : zh ? '没有匹配的资料' : 'No files match this filter'}</h2>
              <p className={styles.pageSub}>{libraryEmpty
                ? zh ? '导入论文、笔记或图片，然后在对话中引用。' : 'Import papers, notes, or images to reference in a chat.'
                : zh ? '切换筛选范围以查看其他资料。' : 'Choose another filter to see other files.'}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
