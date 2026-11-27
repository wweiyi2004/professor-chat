import { apiUrl } from '../api/config.js'
import type { ImageServiceConfig } from './config.js'
import type {
  ImageIntent,
  ImageMaterial,
  ImageMaterials,
  ImageMime,
  ImageRecipe,
  ImageRecord,
  ImageScope,
} from './records.js'

const maxImageBytes = 32 * 1024 * 1024
const maxJsonBytes = Math.ceil(maxImageBytes / 3) * 4 + 512 * 1024

export type ImageServiceRequest = {
  serviceId: string
  url: string
  body: string | FormData
}

export type ImageTransport = {
  /** Read the configured secret by serviceId in the host. POST without redirecting credentials. */
  request(request: ImageServiceRequest, signal: AbortSignal): Promise<Response>
  /** Download the result without service authorization. */
  download(url: string, signal: AbortSignal): Promise<Response>
}

export type ImageWorkflow = {
  materials: ImageMaterials
  transport: ImageTransport
  inspect: (blob: Blob) => Promise<{ width: number; height: number }>
}

export async function inspectImage(blob: Blob): Promise<{ width: number; height: number }> {
  const bitmap = await createImageBitmap(blob)
  try {
    return { width: bitmap.width, height: bitmap.height }
  } finally {
    bitmap.close()
  }
}

const matchesScope = (scope: ImageScope, found: ImageScope) =>
  found.projectId === scope.projectId &&
  (scope.projectId !== null || found.sessionId === scope.sessionId)

const readMaterial = async (
  materials: ImageMaterials,
  scope: ImageScope,
  assetId: string,
  signal: AbortSignal
): Promise<ImageMaterial | null> => {
  signal.throwIfAborted()
  const result = await materials.read(scope, assetId, signal)
  if (result && (result.assetId !== assetId || !matchesScope(scope, result))) {
    throw new Error('Image does not belong to this workspace scope')
  }
  return result
}

const readReference = async (
  materials: ImageMaterials,
  scope: ImageScope,
  assetId: string,
  signal: AbortSignal
) => {
  const source = await readMaterial(materials, scope, assetId, signal)
  return source ?? (scope.projectId === null && scope.sessionId !== 'standalone'
    ? readMaterial(materials, { projectId: null, sessionId: 'standalone' }, assetId, signal)
    : null)
}

export const readImageComparison = async (
  materials: ImageMaterials,
  scope: ImageScope,
  image: ImageRecord,
  signal: AbortSignal
) => {
  if (!matchesScope(scope, image)) {
    throw new Error('Image does not belong to this workspace scope')
  }
  const [result, reference] = await Promise.all([
    readMaterial(materials, scope, image.assetId, signal),
    image.recipe.operation === 'edit'
      ? readReference(materials, scope, image.recipe.sourceAssetId, signal)
      : null,
  ])
  return { result, reference }
}

export const readImageExport = async (
  materials: ImageMaterials,
  scope: ImageScope,
  image: ImageRecord,
  signal: AbortSignal
): Promise<{ name: string; blob: Blob }> => {
  if (!matchesScope(scope, image)) {
    throw new Error('Image does not belong to this workspace scope')
  }
  const asset = await readMaterial(materials, scope, image.assetId, signal)
  if (!asset) {
    throw new Error('The image original is unavailable')
  }
  const extension =
    image.details.mimeType === 'image/jpeg' ? 'jpg' : image.details.mimeType.split('/')[1]
  return { name: `professor-chat-image-${image.createdAt}.${extension}`, blob: asset.blob }
}

const isMime = (type: string): type is ImageMime =>
  type === 'image/png' || type === 'image/jpeg' || type === 'image/webp'

const imageMime = (bytes: Uint8Array): ImageMime => {
  const has = (offset: number, sequence: number[]) =>
    sequence.every((byte, index) => bytes[offset + index] === byte)
  if (has(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return 'image/png'
  }
  if (has(0, [0xff, 0xd8, 0xff])) {
    return 'image/jpeg'
  }
  if (has(0, [0x52, 0x49, 0x46, 0x46]) && has(8, [0x57, 0x45, 0x42, 0x50])) {
    return 'image/webp'
  }
  throw new Error('The image service returned an unsupported file')
}

const bytesFrom = async (response: Response, limit: number, signal: AbortSignal) => {
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {})
    throw new Error(`The image service returned HTTP ${response.status}`)
  }
  const advertised = Number(response.headers.get('content-length'))
  if (advertised > limit) {
    await response.body.cancel().catch(() => {})
    throw new Error('The image service response exceeded the byte limit')
  }
  const reader = response.body.getReader()
  const cancel = () => {
    void reader.cancel(signal.reason).catch(() => {})
  }
  signal.addEventListener('abort', cancel, { once: true })
  let length = 0
  const chunks: Uint8Array[] = []
  try {
    for (;;) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) {
        break
      }
      length += value.byteLength
      if (length > limit) {
        throw new Error('The image service response exceeded the byte limit')
      }
      chunks.push(value)
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return bytes
}

const decodeBase64 = (encoded: string) => {
  if (encoded.length > Math.ceil(maxImageBytes / 3) * 4) {
    throw new Error('The image service response exceeded the byte limit')
  }
  const binary = atob(encoded)
  if (binary.length > maxImageBytes) {
    throw new Error('The image service response exceeded the byte limit')
  }
  return Uint8Array.from(binary, (byte) => byte.charCodeAt(0))
}

const readResponse = async (response: Response, transport: ImageTransport, signal: AbortSignal) => {
  const payload: unknown = JSON.parse(
    new TextDecoder().decode(await bytesFrom(response, maxJsonBytes, signal))
  )
  const item =
    payload && typeof payload === 'object' && 'data' in payload && Array.isArray(payload.data)
      ? (payload.data[0] as unknown)
      : null
  if (!item || typeof item !== 'object') {
    throw new Error('The image service returned no image')
  }
  const revisedPrompt =
    'revised_prompt' in item && typeof item.revised_prompt === 'string'
      ? item.revised_prompt
      : undefined
  if ('b64_json' in item && typeof item.b64_json === 'string' && item.b64_json) {
    return { bytes: decodeBase64(item.b64_json), revisedPrompt }
  }
  if ('url' in item && typeof item.url === 'string') {
    const url = new URL(item.url)
    if (url.protocol !== 'https:' || url.username || url.password) {
      throw new Error('The image download URL must use HTTPS')
    }
    const bytes = await bytesFrom(await transport.download(url.href, signal), maxImageBytes, signal)
    return { bytes, revisedPrompt }
  }
  throw new Error('The image service returned no downloadable image')
}

const requestFor = (
  config: ImageServiceConfig,
  recipe: ImageRecipe,
  reference?: ImageMaterial,
  mask?: ImageMaterial
): ImageServiceRequest => {
  const parameters = {
    model: recipe.model,
    prompt: recipe.prompt,
    ...(recipe.options.size ? { size: recipe.options.size } : {}),
    ...(recipe.options.outputFormat ? { output_format: recipe.options.outputFormat } : {}),
    ...(recipe.options.quality ? { quality: recipe.options.quality } : {}),
    ...(recipe.options.background ? { background: recipe.options.background } : {}),
  }
  if (!reference) {
    return {
      serviceId: config.id,
      url: apiUrl(config.baseUrl, '/images/generations'),
      body: JSON.stringify(parameters),
    }
  }
  const body = new FormData()
  for (const [key, value] of Object.entries(parameters)) {
    body.append(key, value)
  }
  body.append('image[]', reference.blob, reference.name)
  if (mask) { body.append('mask', mask.blob, 'mask.png') }
  return { serviceId: config.id, url: apiUrl(config.baseUrl, '/images/edits'), body }
}

const execute = async (
  workflow: ImageWorkflow,
  scope: ImageScope,
  config: ImageServiceConfig,
  recipe: ImageRecipe,
  signal: AbortSignal,
  referenceScope = scope
): Promise<ImageRecord> => {
  signal.throwIfAborted()
  if (config.id !== recipe.serviceId) {
    throw new Error('The image service used for this result is unavailable')
  }
  if (recipe.operation === 'edit' ? !config.canEdit : !config.canGenerate) {
    throw new Error('The image service does not support this operation')
  }
  const { size } = recipe.options
  if (
    !recipe.prompt ||
    !recipe.model ||
    (size && size !== 'auto' && !/^[1-9]\d*x[1-9]\d*$/.test(size))
  ) {
    throw new Error('Enter an image prompt, model and valid size')
  }
  let reference: ImageMaterial | undefined
  if (recipe.operation === 'edit') {
    const source = await readReference(workflow.materials, referenceScope, recipe.sourceAssetId, signal)
    if (
      !source ||
      !isMime(source.blob.type) ||
      source.blob.size === 0 ||
      source.blob.size > maxImageBytes
    ) {
      throw new Error('Select an available PNG, JPEG or WebP reference image')
    }
    reference = source
  }
  signal.throwIfAborted()
  let mask: ImageMaterial | undefined
  if (reference && recipe.options.maskAssetId) {
    mask = await readReference(workflow.materials, scope, recipe.options.maskAssetId, signal) ?? undefined
    if (!mask || mask.blob.type !== 'image/png') { throw new Error('Original edit mask unavailable') }
    const [a,b] = await Promise.all([workflow.inspect(reference.blob), workflow.inspect(mask.blob)])
    if (a.width !== b.width || a.height !== b.height) { throw new Error('Mask dimensions must match the source image') }
  }
  const response = await workflow.transport.request(requestFor(config, recipe, reference, mask), signal)
  const { bytes, revisedPrompt } = await readResponse(response, workflow.transport, signal)
  const mimeType = imageMime(bytes)
  const blob = new Blob([bytes], { type: mimeType })
  const { width, height } = await workflow.inspect(blob)
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
    throw new Error('The generated image has invalid dimensions')
  }
  signal.throwIfAborted()
  return workflow.materials.commit(
    {
      ...scope,
      recipe,
      details: { width, height, mimeType, sizeBytes: blob.size },
      revisedPrompt,
      createdAt: Date.now(),
    },
    blob,
    signal
  )
}

export const runImage = (
  workflow: ImageWorkflow,
  scope: ImageScope,
  config: ImageServiceConfig,
  intent: ImageIntent,
  signal: AbortSignal,
  referenceScope = scope
): Promise<ImageRecord> =>
  execute(
    workflow,
    scope,
    config,
    {
      ...intent,
      serviceId: config.id,
      model: config.model.trim(),
      prompt: intent.prompt.trim(),
      options: { ...intent.options },
    },
    signal,
    referenceScope
  )

export const rerunImage = async (
  workflow: ImageWorkflow,
  scope: ImageScope,
  config: ImageServiceConfig,
  previous: ImageRecord,
  signal: AbortSignal,
  previousScope = scope
): Promise<ImageRecord> => {
  if (!matchesScope(previousScope, previous) || scope.projectId !== previousScope.projectId ||
      (scope.projectId === null && previousScope.sessionId !== scope.sessionId && previousScope.sessionId !== 'standalone')) {
    throw new Error('Image does not belong to this workspace scope')
  }
  return execute(
    workflow,
    scope,
    config,
    {
      ...previous.recipe,
      options: { ...previous.recipe.options },
    },
    signal,
    previousScope
  )
}
