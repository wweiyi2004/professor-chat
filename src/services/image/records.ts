export type ImageMime = 'image/png' | 'image/jpeg' | 'image/webp'

export type ImageOptions = {
  maskAssetId?: string
  size?: string
  outputFormat?: 'png' | 'jpeg' | 'webp'
  quality?: 'auto' | 'low' | 'medium' | 'high' | 'standard' | 'hd'
  background?: 'auto' | 'transparent' | 'opaque'
}

export type ImageAction =
  | { operation: 'generate'; sourceAssetId?: never }
  | { operation: 'edit'; sourceAssetId: string }

export type ImageIntent = ImageAction & {
  prompt: string
  options?: ImageOptions
}

export type ImageScope = {
  projectId: string | null
  sessionId: string
}

/** The submitted recipe is independent of changes to the service settings. */
export type ImageRecipe = ImageAction & {
  serviceId: string
  model: string
  prompt: string
  options: ImageOptions
}

export type ImageDetails = {
  mimeType: ImageMime
  sizeBytes: number
  width: number
  height: number
}

export type CompletedImage = ImageScope & {
  recipe: ImageRecipe
  details: ImageDetails
  revisedPrompt?: string
  createdAt: number
}

/** assetId refers to the persisted original bytes in the workspace material store. */
export type ImageRecord = CompletedImage & { assetId: string }

export type ImageMaterial = ImageScope & {
  assetId: string
  name: string
  blob: Blob
}

export type ImageMaterials = {
  read(scope: ImageScope, assetId: string, signal: AbortSignal): Promise<ImageMaterial | null>
  /** Commit the generated asset and its record together. Never replace the source asset. */
  commit(result: CompletedImage, blob: Blob, signal: AbortSignal): Promise<ImageRecord>
}
