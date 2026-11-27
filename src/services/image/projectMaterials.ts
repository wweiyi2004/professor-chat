import { ProjectAccessError, type ProjectWorkspaceStore } from '../project/store.js'
import type { ImageMaterial, ImageMaterials, ImageMime, ImageRecord, ImageScope } from './records.js'

const optionPrefix = 'option:'

const mimeExtension = (mimeType: ImageMime) => {
  switch (mimeType) {
    case 'image/jpeg':
      return 'jpg'
    case 'image/webp':
      return 'webp'
    default:
      return 'png'
  }
}

const isImageMime = (mimeType: string): mimeType is ImageMime =>
  mimeType === 'image/png' || mimeType === 'image/jpeg' || mimeType === 'image/webp'

const blobFrom = (bytes: Uint8Array, mimeType: string) => new Blob([new Uint8Array(bytes)], { type: mimeType })

const recordFromAsset = (
  store: ProjectWorkspaceStore,
  assetId: string,
  scope: ImageScope
): ImageRecord | null => {
  const asset = store.getAsset(assetId, scope.projectId)
  if (!asset?.derivation || !isImageMime(asset.mimeType)) {
    return null
  }
  if (scope.projectId === null && !asset.sessionRefs.includes(scope.sessionId)) {
    return null
  }
  if (asset.derivation.kind !== 'generated-image' && asset.derivation.kind !== 'edited-image') {
    return null
  }
  const params = asset.derivation.params ?? {}
  const width = params.width
  const height = params.height
  if (typeof width !== 'number' || typeof height !== 'number') {
    return null
  }
  const options = Object.fromEntries(
    Object.entries(params).flatMap(([key, value]) =>
      key.startsWith(optionPrefix) && typeof value === 'string'
        ? [[key.slice(optionPrefix.length), value]]
        : []
    )
  )
  const sourceAssetId = asset.sourceAssetId
  const revisedPrompt = params.revisedPrompt
  return {
    assetId: asset.id,
    projectId: asset.projectId,
    sessionId: typeof params.sessionId === 'string' ? params.sessionId : asset.sessionRefs[0] ?? scope.sessionId,
    recipe:
      asset.derivation.kind === 'edited-image' && sourceAssetId
        ? {
            operation: 'edit',
            sourceAssetId,
            serviceId: asset.derivation.serviceId ?? '',
            model: asset.derivation.model ?? '',
            prompt: asset.derivation.prompt ?? '',
            options,
          }
        : {
            operation: 'generate',
            serviceId: asset.derivation.serviceId ?? '',
            model: asset.derivation.model ?? '',
            prompt: asset.derivation.prompt ?? '',
            options,
          },
    details: {
      mimeType: asset.mimeType,
      sizeBytes: asset.sizeBytes,
      width,
      height,
    },
    ...(typeof revisedPrompt === 'string' ? { revisedPrompt } : {}),
    createdAt: asset.derivation.createdAt,
  }
}

/**
 * 把图像工作流的素材读写落到 M2-D 的项目原件事务。
 * 同项目可跨会话读取；普通会话只读自己的原件。跨项目由项目库拒绝。
 */
export const createProjectImageMaterials = (store: ProjectWorkspaceStore): ImageMaterials => ({
  async read(scope, assetId, signal) {
    signal.throwIfAborted()
    let asset: ReturnType<ProjectWorkspaceStore['getAsset']>
    try {
      asset = store.getAsset(assetId, scope.projectId)
    } catch (error) {
      if (error instanceof ProjectAccessError) {
        throw error
      }
      return null
    }
    if (!asset || !isImageMime(asset.mimeType)) {
      return null
    }
    if (scope.projectId === null && !asset.sessionRefs.includes(scope.sessionId)) {
      return null
    }
    const bytes = await store.readAssetBytes(assetId, scope.projectId)
    return {
      ...scope,
      projectId: asset.projectId,
      assetId: asset.id,
      name: asset.name,
      blob: blobFrom(bytes, asset.mimeType),
    }
  },
  async commit(result, blob, signal) {
    signal.throwIfAborted()
    const bytes = new Uint8Array(await blob.arrayBuffer())
    if (bytes.byteLength !== result.details.sizeBytes) {
      throw new Error('Image byte length does not match the completed record')
    }
    signal.throwIfAborted()
    const sourceAssetId = result.recipe.operation === 'edit' ? result.recipe.sourceAssetId : null
    const asset = await store.importAsset({
      projectId: result.projectId,
      sessionId: result.sessionId,
      name: `${result.recipe.operation}.${mimeExtension(result.details.mimeType)}`,
      mimeType: result.details.mimeType,
      bytes,
      sourceAssetId,
      now: result.createdAt,
      derivation: {
        kind: result.recipe.operation === 'edit' ? 'edited-image' : 'generated-image',
        prompt: result.recipe.prompt,
        serviceId: result.recipe.serviceId,
        model: result.recipe.model,
        ...(result.recipe.options.size ? { size: result.recipe.options.size } : {}),
        params: {
          width: result.details.width,
          height: result.details.height,
          sessionId: result.sessionId,
          ...(result.revisedPrompt ? { revisedPrompt: result.revisedPrompt } : {}),
          ...Object.fromEntries(
            Object.entries(result.recipe.options).flatMap(([key, value]) =>
              value === undefined ? [] : [[`${optionPrefix}${key}`, value]]
            )
          ),
        },
        createdAt: result.createdAt,
      },
    })
    const saved = recordFromAsset(store, asset.id, result)
    if (!saved) {
      throw new Error('Saved image record could not be read back')
    }
    return saved
  },
})

export const readProjectImageRecord = (
  store: ProjectWorkspaceStore,
  scope: ImageScope,
  assetId: string
): ImageRecord | null => recordFromAsset(store, assetId, scope)

export type { ImageMaterial }
