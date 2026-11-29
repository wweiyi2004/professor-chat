import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { ACCEPTED_EXTS } from '../../services/attachments.js'
import { useChatStore } from '../../services/chat/store.js'
import { visibleLibraryAssets } from '../../services/project/assetScope.js'
import { detectAssetKind } from '../../services/project/parsers.js'
import type { ProjectAsset } from '../../services/project/types.js'
import { readWorkspaceAssetBytes, useProjectWorkspace } from '../../services/project/workspace.js'
import { Modal } from '../base/Modal.js'
import { V2Icon } from '../base/v2Icons.js'
import styles from './ChatInput.module.css'

const documentTypes = ACCEPTED_EXTS.map((ext) => '.' + ext)
  .filter((ext) => detectAssetKind(ext, '') !== 'image')
  .join(',')

function GalleryImage({
  asset,
  disabled,
  onPick,
}: {
  asset: ProjectAsset
  disabled: boolean
  onPick: (file: File) => void
}) {
  const [preview, setPreview] = useState<{ file: File; url: string }>()
  useEffect(() => {
    let active = true
    let url: string | undefined
    void readWorkspaceAssetBytes(asset.id, asset.projectId)
      .then((bytes) => {
        if (!active) {
          return
        }
        const file = new File([bytes as BlobPart], asset.name, { type: asset.mimeType })
        url = URL.createObjectURL(file)
        setPreview({ file, url })
      })
      .catch(() => {})
    return () => {
      active = false
      if (url) {
        URL.revokeObjectURL(url)
      }
    }
  }, [asset.id, asset.projectId, asset.name, asset.mimeType])
  return (
    <button
      type="button"
      className={styles.galleryItem}
      disabled={disabled || !preview}
      title={asset.name}
      onClick={() => {
        if (preview) {
          onPick(preview.file)
        }
      }}
    >
      {preview ? <img src={preview.url} alt="" /> : <V2Icon name="image" />}
      <span>{asset.name}</span>
    </button>
  )
}

export function AttachmentPicker({
  sessionId,
  zh,
  compact,
  canPickImages,
  disabled,
  onPick,
}: {
  sessionId: string | null
  zh: boolean
  compact: boolean
  canPickImages: boolean
  disabled: boolean
  onPick: (files: File[], assetId?: string) => Promise<void>
}) {
  const assets = useProjectWorkspace((state) => state.assets)
  const activeProject = useProjectWorkspace((state) => state.activeProjectId)
  const sessionProject = useChatStore((state) =>
    sessionId ? state.sessionCache[sessionId]?.projectId : null
  )
  const scope = (sessionId ? sessionProject : activeProject) ?? null
  const images = visibleLibraryAssets(assets, sessionId, scope)
    .filter((asset) => asset.projectId === scope && asset.kind === 'image')
    .sort((a, b) => b.createdAt - a.createdAt)
  const photoInput = useRef<HTMLInputElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [gallery, setGallery] = useState(false)
  const [page, setPage] = useState(0)
  const pageSize = 6
  const currentPage = Math.min(page, Math.max(0, Math.ceil(images.length / pageSize) - 1))
  const label = zh ? '添加附件' : 'Add attachment'
  const select = async (files: File[], assetId?: string) => {
    if (!files.length || disabled) {
      return
    }
    await onPick(files, assetId)
    setGallery(false)
    setOpen(false)
  }
  const changed = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget
    await select(Array.from(input.files ?? []))
    input.value = ''
  }
  const choices = (
    <div className={styles.attachmentChoices}>
      {canPickImages && (
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            if (images.length) {
              setPage(0)
              setGallery(true)
            } else {
              photoInput.current?.click()
            }
          }}
        >
          <V2Icon name="image" size={19} />
          {zh ? '图片' : 'Photos'}
        </button>
      )}
      <button type="button" disabled={disabled} onClick={() => fileInput.current?.click()}>
        <V2Icon name="doc" size={19} />
        {zh ? '文件' : 'Files'}
      </button>
    </div>
  )
  return (
    <>
      <input ref={photoInput} type="file" accept="image/*" multiple hidden onChange={changed} />
      <input
        ref={fileInput}
        type="file"
        accept={documentTypes}
        multiple
        hidden
        onChange={changed}
      />
      {compact ? (
        <>
          <button
            type="button"
            className={styles.desktopTool}
            aria-label={label}
            title={label}
            disabled={disabled}
            aria-haspopup="dialog"
            onClick={() => setOpen(true)}
          >
            <V2Icon name="clip" />
          </button>
          {open && (
            <Modal
              title={label}
              className={styles.mobilePanel}
              closable
              onClose={() => setOpen(false)}
            >
              {choices}
            </Modal>
          )}
        </>
      ) : (
        choices
      )}
      {gallery && (
        <Modal
          title={zh ? '选择图片' : 'Choose a photo'}
          className={styles.mobilePanel}
          closable
          onClose={() => setGallery(false)}
        >
          <div className={styles.gallery}>
            {images.slice(currentPage * pageSize, (currentPage + 1) * pageSize).map((asset) => (
              <GalleryImage
                key={asset.id}
                asset={asset}
                disabled={disabled}
                onPick={(file) => select([file], asset.id)}
              />
            ))}
          </div>
          {images.length > pageSize && (
            <div className={styles.galleryPages}>
              <button
                type="button"
                disabled={!currentPage}
                onClick={() => setPage(currentPage - 1)}
              >
                {zh ? '上一页' : 'Previous'}
              </button>
              <span>
                {currentPage + 1} / {Math.ceil(images.length / pageSize)}
              </span>
              <button
                type="button"
                disabled={(currentPage + 1) * pageSize >= images.length}
                onClick={() => setPage(currentPage + 1)}
              >
                {zh ? '下一页' : 'Next'}
              </button>
            </div>
          )}
          <button
            type="button"
            className={styles.mobileOption}
            disabled={disabled}
            onClick={() => photoInput.current?.click()}
          >
            <V2Icon name="image" />
            {zh ? '从设备选择图片' : 'Choose from device'}
          </button>
        </Modal>
      )}
    </>
  )
}
