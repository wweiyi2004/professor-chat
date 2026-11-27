import { nativeToolFetch, sendModelRequest } from '../api/nativeModelTransport.js'
import {
  flushProjectWorkspace,
  importWorkspaceAsset,
  initProjectWorkspace,
  projectCore,
  useProjectWorkspace,
} from '../project/workspace.js'
import type { ProjectAsset } from '../project/types.js'
import { useImageService, type ImageServiceConfig } from './config.js'
import { createProjectImageMaterials, readProjectImageRecord } from './projectMaterials.js'
import type { ImageMaterials, ImageRecord, ImageScope } from './records.js'
import {
  inspectImage,
  readImageComparison,
  readImageExport,
  rerunImage,
  runImage,
  type ImageTransport,
  type ImageWorkflow,
} from './workflow.js'

const getActiveConfig = (): ImageServiceConfig => {
  const config = useImageService.getState().config
  if (!config) {
    throw new Error('Image service is not configured')
  }
  return config
}

const createImageTransport = (getBaseUrl: () => string): ImageTransport => ({
  request: (request, signal) =>
    sendModelRequest(getBaseUrl(), request.body instanceof FormData ? 'imageEdit' : 'imageGenerate', {
      body: request.body,
      serviceId: request.serviceId,
      signal,
    }),
  download: (url, signal) =>
    nativeToolFetch({
      url,
      method: 'GET',
      allowRedirects: false,
      requireHttps: true,
      maxResponseBytes: 32 * 1024 * 1024,
      signal,
    }),
})

const createPersistentMaterials = (): ImageMaterials => {
  const inner = createProjectImageMaterials(projectCore)
  return {
    read: async (scope, assetId, signal) => {
      await initProjectWorkspace()
      return inner.read(scope, assetId, signal)
    },
    commit: async (result, blob, signal) => {
      await initProjectWorkspace()
      const saved = await inner.commit(result, blob, signal)
      useProjectWorkspace.setState((state) => ({
        revision: state.revision + 1,
        assets: projectCore.listAllAssets(),
      }))
      await flushProjectWorkspace()
      return saved
    },
  }
}

export const imageMaterials = createPersistentMaterials()

const createWorkflow = (config: ImageServiceConfig): ImageWorkflow => ({
  materials: imageMaterials,
  transport: createImageTransport(() => config.baseUrl),
  inspect: inspectImage,
})

export const generateImageInWorkspace = async (input: {
  scope: ImageScope
  prompt: string
  size?: string
  signal: AbortSignal
}): Promise<ImageRecord> => {
  await initProjectWorkspace()
  const config = getActiveConfig()
  return runImage(
    createWorkflow(config),
    input.scope,
    config,
    {
      operation: 'generate',
      prompt: input.prompt,
      options: input.size ? { size: input.size } : {},
    },
    input.signal
  )
}

export const editImageInWorkspace = async (input: {
  scope: ImageScope
  sourceAssetId: string
  prompt: string
  size?: string
  signal: AbortSignal
  maskAssetId?: string
  legacySource?: boolean
}): Promise<ImageRecord> => {
  await initProjectWorkspace()
  const config = getActiveConfig()
  return runImage(
    createWorkflow(config),
    input.scope,
    config,
    {
      operation: 'edit',
      sourceAssetId: input.sourceAssetId,
      prompt: input.prompt,
      options: {size:input.size,maskAssetId:input.maskAssetId},
    },
    input.signal,
    input.legacySource && input.scope.projectId === null ? { projectId: null, sessionId: 'standalone' } : input.scope
  )
}

export const rerunImageInWorkspace = async (input: {
  scope: ImageScope
  record: ImageRecord
  signal: AbortSignal
  previousScope?: ImageScope
}): Promise<ImageRecord> => {
  await initProjectWorkspace()
  const config = getActiveConfig()
  return rerunImage(createWorkflow(config), input.scope, config, input.record, input.signal, input.previousScope)
}

export const importImageReferenceAsset = async (input: {
  scope: ImageScope
  file: File
}): Promise<ProjectAsset> => {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(input.file.type) ||
      input.file.size === 0 || input.file.size > 32 * 1024 * 1024) {
    throw new Error('Select a PNG, JPEG or WebP image under 32 MB')
  }
  await inspectImage(input.file)
  const bytes = new Uint8Array(await input.file.arrayBuffer())
  return importWorkspaceAsset({
    projectId: input.scope.projectId,
    sessionId: input.scope.sessionId,
    name: input.file.name,
    mimeType: input.file.type,
    bytes,
  })
}

export const compareWorkspaceImage = async (
  scope: ImageScope,
  record: ImageRecord,
  signal: AbortSignal
) => {
  await initProjectWorkspace()
  return readImageComparison(imageMaterials, scope, record, signal)
}

export const readMaskSource = async (scope: ImageScope, id: string, signal: AbortSignal) => (await imageMaterials.read(scope,id,signal))?.blob

export const exportWorkspaceImage = async (
  scope: ImageScope,
  record: ImageRecord,
  signal: AbortSignal
) => {
  await initProjectWorkspace()
  return readImageExport(imageMaterials, scope, record, signal)
}

export const listWorkspaceImages = (scope: ImageScope): {
  references: ProjectAsset[]
  records: ImageRecord[]
} => {
  const assets = projectCore
    .listProjectAssets(scope.projectId)
    .filter((asset) => {
      if (asset.kind !== 'image') {
        return false
      }
      if (scope.projectId === null && !asset.sessionRefs.includes(scope.sessionId)) {
        return false
      }
      return true
    })
  const records: ImageRecord[] = []
  const references: ProjectAsset[] = []
  for (const asset of assets) {
    const rec = readProjectImageRecord(projectCore, scope, asset.id)
    if (rec) {
      records.push(rec)
    } else {
      references.push(asset)
    }
  }
  return { references, records }
}

export const collectAllImageRecords = (): ImageRecord[] => {
  const records: ImageRecord[] = []
  for (const asset of projectCore.listAllAssets()) {
    if (asset.kind !== 'image' || !asset.derivation) {
      continue
    }
    const sessionId = asset.sessionRefs[0] ?? 'standalone'
    const rec = readProjectImageRecord(
      projectCore,
      { projectId: asset.projectId, sessionId },
      asset.id
    )
    if (rec) {
      records.push(rec)
    }
  }
  return records
}
