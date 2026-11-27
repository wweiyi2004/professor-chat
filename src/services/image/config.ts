import { create } from 'zustand'
import { createId } from '../../utils/id.js'
import { normalizeApiBaseUrl } from '../api/config.js'
import { hasCredential, isAndroidHost, setCredential } from '../platform/android.js'
import { hasWindowsCredential, isWindowsHost, setWindowsCredential } from '../windowsPlatform.js'

type ImageServiceFields = {
  baseUrl: string
  model: string
  canGenerate: boolean
  canEdit: boolean
}

export type ImageServiceConfig = ImageServiceFields & { id: string }

const key = 'professor-chat:image-service'

const read = (): ImageServiceConfig | null => {
  try {
    const config: Partial<ImageServiceConfig> | null = JSON.parse(
      localStorage.getItem(key) ?? 'null'
    )
    if (
      !config ||
      typeof config.id !== 'string' ||
      !config.id ||
      typeof config.baseUrl !== 'string' ||
      typeof config.model !== 'string' ||
      !config.model.trim() ||
      typeof config.canGenerate !== 'boolean' ||
      typeof config.canEdit !== 'boolean'
    ) {
      return null
    }
    return {
      id: config.id,
      baseUrl: normalizeApiBaseUrl(config.baseUrl),
      model: config.model.trim(),
      canGenerate: config.canGenerate,
      canEdit: config.canEdit,
    }
  } catch {
    return null
  }
}

export const useImageService = create<{ config: ImageServiceConfig | null }>(() => ({
  config: read(),
}))

export const saveImageService = (fields: ImageServiceFields): ImageServiceConfig => {
  const baseUrl = normalizeApiBaseUrl(fields.baseUrl)
  const model = fields.model.trim()
  if (!model) {
    throw new Error('Image model name is empty')
  }
  const previous = useImageService.getState().config
  const config: ImageServiceConfig = {
    ...fields,
    id: previous?.baseUrl === baseUrl ? previous.id : createId(),
    baseUrl,
    model,
  }
  localStorage.setItem(key, JSON.stringify(config))
  useImageService.setState({ config })
  return config
}

export const hasImageCredentialVault = (): boolean => isWindowsHost() || isAndroidHost()

export const imageCredentialStatus = (id: string): Promise<boolean> =>
  isWindowsHost() ? hasWindowsCredential(id) : hasCredential(id)

export const saveImageCredential = (id: string, secret: string): Promise<void> =>
  isWindowsHost() ? setWindowsCredential(id, secret) : setCredential(id, secret)
