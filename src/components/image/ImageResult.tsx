import { useEffect, useState } from 'react'
import { useImageService } from '../../services/image/config.js'
import { readProjectImageRecord } from '../../services/image/projectMaterials.js'
import type { ImageRecord, ImageScope } from '../../services/image/records.js'
import { compareWorkspaceImage } from '../../services/image/runtime.js'
import { projectCore, useProjectWorkspace } from '../../services/project/workspace.js'
import { useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import styles from '../project/WorkspaceModal.module.css'
import { openImageStudioForRecord, openImageStudioForSource } from './imageStudioState.js'

export const ImageComparison = ({ scope, record }: { scope: ImageScope; record: ImageRecord }) => {
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const { projectId, sessionId } = scope
  const [preview, setPreview] = useState<{ result: string; reference: string | null } | null>(null)
  const [error, setError] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    let urls: string[] = []
    setPreview(null)
    setError(false)
    void compareWorkspaceImage({ projectId, sessionId }, record, controller.signal).then(({ result, reference }) => {
      if (controller.signal.aborted) {return}
      if (!result) {
        setError(true)
        return
      }
      const image = URL.createObjectURL(result.blob)
      const original = reference ? URL.createObjectURL(reference.blob) : null
      urls = original ? [image, original] : [image]
      setPreview({ result: image, reference: original })
    }).catch(() => {
      if (!controller.signal.aborted) {setError(true)}
    })
    return () => {
      controller.abort()
      urls.forEach((url) => URL.revokeObjectURL(url))
    }
  }, [projectId, sessionId, record])

  if (error) {
    return <div role="status">{zh ? '图片原件不可用' : 'The image original is unavailable'}</div>
  }
  if (!preview) {
    return null
  }
  const operationLabel = record.recipe.operation === 'edit'
    ? (zh ? '修改结果' : 'Edited image')
    : (zh ? '生成结果' : 'Generated image')

  return (
    <div className={styles.compareGrid}>
      {preview.reference ? (
        <figure>
          <figcaption>{zh ? '参考原图' : 'Original reference'}</figcaption>
          <img src={preview.reference} alt={zh ? '参考原图' : 'Original reference'} className={styles.imagePreview} />
        </figure>
      ) : null}
      <figure>
        <figcaption>{operationLabel}</figcaption>
        <img src={preview.result} alt={record.recipe.prompt} className={styles.imagePreview} />
      </figure>
    </div>
  )
}

export const ImageResult = ({ assetId, sessionId, projectId }: ImageScope & { assetId: string }) => {
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const canEdit = useImageService((state) => state.config?.canEdit === true)
  const revision = useProjectWorkspace((state) => state.revision)
  const [record, setRecord] = useState<ImageRecord | null>(null)
  useEffect(() => {
    try {
      setRecord(readProjectImageRecord(projectCore, { projectId, sessionId }, assetId))
    } catch {
      setRecord(null)
    }
  }, [assetId, projectId, revision, sessionId])

  if (!record) {
    return <div role="status">{zh ? '图片原件不可用' : 'The image original is unavailable'}</div>
  }
  return (
    <div>
      <ImageComparison scope={{ sessionId, projectId }} record={record} />
      <div className={styles.meta}>
        {record.recipe.model} · {record.details.width} × {record.details.height}
      </div>
      <div className={styles.row}>
        <Button variant="outlined" size="s" onClick={() => openImageStudioForRecord(assetId, projectId)}>
          {zh ? '在图像工作室中打开' : 'Open in Image Studio'}
        </Button>
        {canEdit ? (
          <Button variant="outlined" size="s" onClick={() => openImageStudioForSource(assetId, projectId)}>
            {zh ? '基于此图修改' : 'Edit this image'}
          </Button>
        ) : null}
      </div>
    </div>
  )
}