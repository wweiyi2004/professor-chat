import { normalizeApiBaseUrl } from './api/config.js'
import type { ApiProtocol, ChatModel, ReasoningEffort } from './api/types.js'

export type ModelCapabilities = {
  vision?: boolean
  thinking: boolean
  search: boolean
  attachments: boolean
  deepSeek: boolean
}

export type ModelService = {
  id: string
  label: string
  baseUrl: string
  protocol: ApiProtocol
  model: ChatModel
  capabilities: ModelCapabilities
  authorization?: 'api' | 'subscription'
}

export type TurnPreferences = {
  modelServiceId?: string
  thinking?: boolean
  reasoningEffort?: ReasoningEffort
  imageGeneration?: boolean
  search?: boolean
}

export const BUILTIN_MODELS = ['deepseek-flash', 'deepseek-v4-pro'] as const
export const builtinServiceId = (model: ChatModel) => `builtin:${model}`
export const DEFAULT_MODEL_CAPABILITIES: ModelCapabilities = {
  thinking: true,
  search: true,
  attachments: true,
  deepSeek: true,
}

export const modelConfigurationId = (service: ModelService) =>
  service.id.startsWith('builtin:')
    ? `${service.id}@${service.protocol}:${service.baseUrl}`
    : service.id

export const modelProfileId = (configurationId?: string | null) =>
  configurationId?.startsWith('model-') ? configurationId : undefined

export const canUseModelSearch = ({ protocol, capabilities }: ModelService) =>
  capabilities.search && (capabilities.deepSeek || ['responses','gemini','anthropic','chat-completions'].includes(protocol))

export function supportedReasoningEfforts(service: ModelService): ReasoningEffort[] {
  if (service.capabilities.deepSeek || !service.capabilities.thinking ||
      (service.protocol === 'gemini' && /gemini[-_.]?2[.-]5/i.test(service.model))) {
    return ['low', 'high', 'max']
  }
  if (service.protocol === 'gemini' && !/gemini[-_.]?3/i.test(service.model)) { return ['high'] }
  return ['low', 'high']
}

const hasOnlyKeys = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).every((key) => keys.includes(key))

const asRecord = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid model service settings')
  }
  return value as Record<string, unknown>
}

export const normalizeModelService = (value: unknown): ModelService => {
  const profile = asRecord(value)
  const fields = ['id', 'label', 'baseUrl', 'protocol', 'model', 'capabilities', 'authorization']
  if (!hasOnlyKeys(profile, fields) ||
      typeof profile.id !== 'string' || !/^model-[\w-]{1,100}$/.test(profile.id) ||
      typeof profile.label !== 'string' || !profile.label.trim() || profile.label.length > 100 ||
      typeof profile.baseUrl !== 'string' ||
      (profile.protocol !== 'messages' && profile.protocol !== 'chat-completions' && profile.protocol !== 'responses' &&
       profile.protocol !== 'anthropic' && profile.protocol !== 'gemini') ||
      (profile.authorization !== undefined && profile.authorization !== 'api' && profile.authorization !== 'subscription') ||
      typeof profile.model !== 'string' || !/^[\w][\w./:@+-]{0,199}$/.test(profile.model.trim())) {
    throw new Error('Invalid model service name, ID, address or protocol')
  }
  if (profile.id.startsWith('model-siwc-') && (normalizeApiBaseUrl(profile.baseUrl) !== 'https://api.openai.com/v1' || profile.protocol !== 'responses')) {
    throw new Error('ChatGPT requires its official Responses endpoint')
  }
  const capabilities = asRecord(profile.capabilities)
  if (!hasOnlyKeys(capabilities, ['thinking', 'search', 'attachments', 'deepSeek','vision']) ||
      (capabilities.vision !== undefined && typeof capabilities.vision !== 'boolean') ||
      typeof capabilities.thinking !== 'boolean' ||
      typeof capabilities.search !== 'boolean' ||
      typeof capabilities.attachments !== 'boolean' ||
      typeof capabilities.deepSeek !== 'boolean') {
    throw new Error('Invalid model service capabilities')
  }
  return {
    id: profile.id,
    label: profile.label.trim(),
    baseUrl: normalizeApiBaseUrl(profile.baseUrl),
    protocol: profile.protocol,
    model: profile.model.trim(),
    ...(profile.authorization ? { authorization: profile.authorization } : {}),
    capabilities: {
      thinking: capabilities.thinking,
      ...(typeof capabilities.vision === 'boolean' ? { vision: capabilities.vision } : {}),
      search: capabilities.search,
      attachments: capabilities.attachments,
      deepSeek: profile.protocol === 'messages' || capabilities.deepSeek,
    },
  }
}

export type ModelServiceSettings = {
  version: 1
  baseUrl: string
  protocol: ApiProtocol
  builtinModel: (typeof BUILTIN_MODELS)[number]
  defaultServiceId: string | null
  reasoningEffort: ReasoningEffort
  thinking: boolean
  search: boolean
  profiles: ModelService[]
}

export const parseModelServiceSettings = (value: unknown): ModelServiceSettings => {
  const data = asRecord(value)
  if (!hasOnlyKeys(data, ['version', 'baseUrl', 'protocol', 'builtinModel', 'defaultServiceId',
    'reasoningEffort', 'thinking', 'search', 'profiles']) ||
    data.version !== 1 || typeof data.baseUrl !== 'string' ||
    (data.protocol !== 'messages' && data.protocol !== 'chat-completions' && data.protocol !== 'responses') ||
    (data.builtinModel !== 'deepseek-flash' && data.builtinModel !== 'deepseek-v4-pro') ||
    (data.reasoningEffort !== 'low' && data.reasoningEffort !== 'high' && data.reasoningEffort !== 'max') ||
    typeof data.thinking !== 'boolean' || typeof data.search !== 'boolean' ||
    !Array.isArray(data.profiles) || data.profiles.length > 100) {
    throw new Error('Invalid or unsupported model settings file')
  }
  const profiles = data.profiles.map(normalizeModelService)
  const ids = new Set(profiles.map((profile) => profile.id))
  if (profiles.length !== ids.size ||
      (data.defaultServiceId !== null && (typeof data.defaultServiceId !== 'string' || !ids.has(data.defaultServiceId)))) {
    throw new Error('Invalid model settings file: inconsistent profiles')
  }
  return {
    version: 1,
    baseUrl: normalizeApiBaseUrl(data.baseUrl),
    protocol: data.protocol,
    builtinModel: data.builtinModel,
    defaultServiceId: data.defaultServiceId,
    reasoningEffort: data.reasoningEffort,
    thinking: data.thinking,
    search: data.search,
    profiles,
  }
}
