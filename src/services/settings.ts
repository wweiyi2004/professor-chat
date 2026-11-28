import { invoke } from '@tauri-apps/api/core'
import { workspaceKey } from './workspaceCopies.js'
import { create } from 'zustand'
import {
  DEFAULT_MODEL,
  DEFAULT_PROTOCOL,
  DEFAULT_REASONING_EFFORT,
  normalizeApiBaseUrl,
} from './api/config.js'
import type { TtsVoice } from './api/speech.js'
import type { ApiProtocol, ChatModel, DeepSeekConfig, ReasoningEffort } from './api/types.js'
import {
  copyLegacyCredentialToProfile,
  credentialStatus,
  importLegacyCredential,
  inNativeHost,
  legacyKeyStorage,
  previewCredentialStorage,
  readLegacyKey,
} from './api/nativeModelTransport.js'
import { normalizeLocation, type UserLocation } from './location.js'
import { createId } from '../utils/id.js'
import {
  BUILTIN_MODELS,
  builtinServiceId,
  canUseModelSearch,
  supportedReasoningEfforts,
  DEFAULT_MODEL_CAPABILITIES,
  normalizeModelService,
  parseModelServiceSettings,
  type ModelService,
  type ModelServiceSettings,
  type TurnPreferences,
} from './modelServices.js'

export type Locale = 'zh-CN' | 'en-US'

/** 主题偏好；默认跟随系统 */
export type ThemePreference = 'light' | 'dark' | 'system'

type Settings = {
  credentialReady: boolean
  credentialConfigured: boolean
  apiBaseUrl: string
  apiProtocol: ApiProtocol
  apiModel: ChatModel
  modelServices: ModelService[]
  defaultModelServiceId: string | null
  reasoningEffort: ReasoningEffort
  locale: Locale
  themePreference: ThemePreference
  location: UserLocation | null
  ttsVoice: TtsVoice
  thinking: boolean
  search: boolean
  siderCollapsed: boolean
}

const KEYS = {
  apiBaseUrl: 'chat-demo:api-base-url',
  apiProtocol: 'chat-demo:api-protocol',
  apiModel: 'chat-demo:api-model',
  modelServices: 'chat-demo:model-services-v1',
  defaultModelServiceId: 'chat-demo:default-model-service',
  reasoningEffort: 'chat-demo:reasoning-effort',
  locale: 'chat-demo:locale',
  location: 'chat-demo:location',
  themePreference: workspaceKey('chat-demo:theme-preference'),
  ttsVoice: 'chat-demo:tts-voice',
  thinking: 'chat-demo:thinking',
  search: 'chat-demo:search',
  siderCollapsed: 'chat-demo:sider-collapsed',
} as const

const read = (key: string) => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

const write = (key: string, value: string | null) => {
  try {
    if (value === null) {
      localStorage.removeItem(key)
    } else {
      localStorage.setItem(key, value)
    }
  } catch {
    // 存储不可用时只在内存中生效
  }
}

/** 位置选择模式跟随浏览器语言，与应用内选择的界面语言无关。 */
export const isChineseBrowser = (): boolean =>
  (typeof navigator === 'undefined' ? 'zh' : navigator.language).toLowerCase().startsWith('zh')

const initialLocale = (): Locale => {
  const saved = read(KEYS.locale)
  if (saved === 'zh-CN' || saved === 'en-US') {
    return saved
  }
  return isChineseBrowser() ? 'zh-CN' : 'en-US'
}

const initialLocation = (): UserLocation | null => {
  try {
    const location = normalizeLocation(JSON.parse(read(KEYS.location) ?? 'null'))
    if (!location) {
      return null
    }
    return isChineseBrowser()
      ? location.region === 'CN' && location.province
        ? location
        : null
      : { region: location.region }
  } catch {
    return null
  }
}

const initialThemePreference = (): ThemePreference => {
  const saved = read(KEYS.themePreference)
  return saved === 'light' || saved === 'dark' ? saved : 'system'
}

const initialTtsVoice = (): TtsVoice => (read(KEYS.ttsVoice)?.trim().slice(0,128) || 'stella')

const initialBaseUrl = () => {
  try {
    return normalizeApiBaseUrl(read(KEYS.apiBaseUrl) ?? __API_ORIGIN__)
  } catch {
    return normalizeApiBaseUrl(__API_ORIGIN__)
  }
}

const initialProtocol = (): ApiProtocol => {
  const saved = read(KEYS.apiProtocol)
  return saved === 'chat-completions' || saved === 'responses' ? saved : DEFAULT_PROTOCOL
}

const initialModel = (): ChatModel =>
  read(KEYS.apiModel) === 'deepseek-v4-pro' ? 'deepseek-v4-pro' : DEFAULT_MODEL

const initialReasoningEffort = (): ReasoningEffort => {
  const saved = read(KEYS.reasoningEffort)
  return saved === 'low' || saved === 'max' ? saved : DEFAULT_REASONING_EFFORT
}

function initialThinking(): boolean {
  const enabled = read(KEYS.thinking)
  if (enabled === 'true' || enabled === 'false') { return enabled === 'true' }
  const effort = read(KEYS.reasoningEffort)
  return effort === 'low' || effort === 'high' || effort === 'max'
}

const initialModelServices = () => {
  try {
    const raw: unknown = JSON.parse(read(KEYS.modelServices) ?? '[]')
    return Array.isArray(raw) ? raw.map(normalizeModelService) : []
  } catch {
    return []
  }
}

const initialPreviewCredentialConfigured = () => {
  if (inNativeHost()) { return false }
  const slot = previewCredentialStorage(initialBaseUrl())
  const legacy = readLegacyKey()
  if (legacy) {
    if (!read(slot)) { write(slot, legacy) }
    if (read(slot)) { write(legacyKeyStorage, null) }
  }
  return Boolean(read(slot))
}

export const useSettings = create<Settings>(() => ({
  credentialReady: !inNativeHost(),
  credentialConfigured: initialPreviewCredentialConfigured(),
  apiBaseUrl: initialBaseUrl(),
  apiProtocol: initialProtocol(),
  apiModel: initialModel(),
  modelServices: initialModelServices(),
  defaultModelServiceId: read(KEYS.defaultModelServiceId),
  reasoningEffort: initialReasoningEffort(),
  locale: initialLocale(),
  location: initialLocation(),
  themePreference: initialThemePreference(),
  ttsVoice: initialTtsVoice(),
  // Older versions saved the chosen effort without recording the associated switch.
  // An explicitly saved off choice still wins; an untouched installation stays off.
  thinking: initialThinking(),
  search: read(KEYS.search) === 'true',
  siderCollapsed: read(KEYS.siderCollapsed) === 'true',
}))

export const listModelServices = (state = useSettings.getState()): ModelService[] => [
  ...BUILTIN_MODELS.map((model): ModelService => ({
    id: builtinServiceId(model),
    label: model,
    model,
    baseUrl: state.apiBaseUrl,
    protocol: state.apiProtocol,
    capabilities: DEFAULT_MODEL_CAPABILITIES,
  })),
  ...state.modelServices,
]

export const resolveModelService = (id?: string | null, state = useSettings.getState()) => {
  const services = listModelServices(state)
  return services.find((service) => service.id === id) ??
    services.find((service) => service.id === state.defaultModelServiceId) ??
    services.find((service) => service.model === state.apiModel) ??
    services[0]
}

export const resolveTurnOptions = (
  state: Settings,
  defaults?: TurnPreferences,
  choices?: TurnPreferences
) => {
  const service = resolveModelService(choices?.modelServiceId ?? defaults?.modelServiceId, state)
  const requestedEffort = choices?.reasoningEffort ?? defaults?.reasoningEffort ?? state.reasoningEffort
  return {
    service,
    thinking: service.capabilities.thinking &&
      (choices?.thinking ?? defaults?.thinking ?? (defaults?.reasoningEffort ? true : state.thinking)),
    reasoningEffort: supportedReasoningEfforts(service).includes(requestedEffort) ? requestedEffort : 'high' as const,
    search: canUseModelSearch(service) && (choices?.search ?? defaults?.search ?? state.search),
    auxiliaryThinking: !service.capabilities.thinking && choices?.thinking === true,
    auxiliarySearch: !canUseModelSearch(service) && choices?.search === true,
    imageGeneration: choices?.imageGeneration ?? false,
  }
}

export const useTurnChoices = create<{ choices: Map<string, TurnPreferences> }>(() => ({
  choices: new Map(),
}))

export const setTurnChoice = (scope: string, update: TurnPreferences) => {
  useTurnChoices.setState((state) => {
    const choices = new Map(state.choices)
    const previous = choices.get(scope)
    const changedModel = update.modelServiceId !== undefined && update.modelServiceId !== previous?.modelServiceId
    // An explicit native thinking or search choice must not become a request to a different provider.
    const retained = changedModel ? { imageGeneration: previous?.imageGeneration } : previous
    choices.set(scope, { ...retained, ...update })
    return { choices }
  })
}

export const clearTurnChoices = (scope?: string) => {
  useTurnChoices.setState((state) => {
    const choices = scope === undefined ? new Map() : new Map(state.choices)
    if (scope !== undefined) { choices.delete(scope) }
    return { choices }
  })
}

export const turnChoiceScope = (sessionId: string | null, projectId?: string | null) =>
  JSON.stringify([sessionId, projectId ?? null])

export const saveModelService = (input: ModelService) => {
  const service = normalizeModelService(input)
  const settings = useSettings.getState()
  const modelServices = settings.modelServices.some((item) => item.id === service.id)
    ? settings.modelServices.map((item) => item.id === service.id ? service : item)
    : [...settings.modelServices, service]
  if (modelServices.length > 100) { throw new Error('At most 100 model profiles can be saved') }
  write(KEYS.modelServices, JSON.stringify(modelServices))
  useSettings.setState({ modelServices })
  return service
}

export const selectDefaultModelService = (id: string) => {
  const service = listModelServices().find((item) => item.id === id)
  if (!service) { return }
  if (id.startsWith('builtin:')) {
    setApiModel(service.model)
  } else {
    write(KEYS.defaultModelServiceId, id)
    useSettings.setState({ defaultModelServiceId: id })
  }
}

export const removeModelService = async (profile: ModelService) => {
  await withCredentialUpdate(profile.baseUrl, async () => {
    if (inNativeHost()) {
      await invoke('model_profile_forget', {baseUrl:profile.baseUrl, serviceId:profile.id})
    } else {
      write(previewCredentialStorage(profile.baseUrl, profile.id), null)
    }
    setFileAccountEpoch(credentialSlot(profile.baseUrl, profile.id))
    const state = useSettings.getState()
    const remaining = state.modelServices.filter((item) => item.id !== profile.id)
    write(KEYS.modelServices, JSON.stringify(remaining))
    if (state.defaultModelServiceId === profile.id) {
      const fallback = state.credentialConfigured ? null : remaining[0]?.id ?? null
      write(KEYS.defaultModelServiceId, fallback)
      useSettings.setState({modelServices:remaining, defaultModelServiceId:fallback})
    } else {
      useSettings.setState({modelServices:remaining})
    }
  }, profile.id)
}

export const exportModelServiceSettings = (): ModelServiceSettings => {
  const state = useSettings.getState()
  return {
    version: 1,
    baseUrl: state.apiBaseUrl,
    protocol: state.apiProtocol,
    builtinModel: state.apiModel === 'deepseek-v4-pro' ? state.apiModel : 'deepseek-flash',
    defaultServiceId: state.modelServices.some((item) => item.id === state.defaultModelServiceId)
      ? state.defaultModelServiceId : null,
    reasoningEffort: state.reasoningEffort,
    thinking: state.thinking,
    search: state.search,
    profiles: state.modelServices,
  }
}

export const importModelServiceSettings = (value: unknown) => {
  const settings = parseModelServiceSettings(value)
  const profiles = new Map(useSettings.getState().modelServices.map((item) => [item.id, item]))
  for (const profile of settings.profiles) {
    profiles.set(profile.id, profile)
  }
  if (profiles.size > 100) { throw new Error('At most 100 model profiles can be saved') }
  const modelServices = [...profiles.values()]
  write(KEYS.modelServices, JSON.stringify(modelServices))
  useSettings.setState({ modelServices })
  setApiBaseUrl(settings.baseUrl)
  setApiProtocol(settings.protocol)
  setApiModel(settings.builtinModel)
  setReasoningEffort(settings.reasoningEffort)
  setThinking(settings.thinking)
  setSearch(settings.search)
  if (settings.defaultServiceId) { selectDefaultModelService(settings.defaultServiceId) }
}

export const getDeepSeekConfig = (): DeepSeekConfig => {
  const { apiBaseUrl, apiProtocol, reasoningEffort } = useSettings.getState()
  return {
    baseUrl: apiBaseUrl,
    protocol: apiProtocol,
    reasoningEffort,
  }
}

export const setLocale = (locale: Locale) => {
  write(KEYS.locale, locale)
  useSettings.setState({ locale })
}

export const setLocation = (value: UserLocation | null) => {
  const location = normalizeLocation(value)
  write(KEYS.location, location ? JSON.stringify(location) : null)
  useSettings.setState({ location })
}

export const setThemePreference = (themePreference: ThemePreference) => {
  write(KEYS.themePreference, themePreference)
  useSettings.setState({ themePreference })
}

export const setTtsVoice = (ttsVoice: TtsVoice) => {
  write(KEYS.ttsVoice, ttsVoice)
  useSettings.setState({ ttsVoice })
}

let credentialRevision = 0
let credentialInit: Promise<void> | undefined
const fileAccountEpochs = new Map<string, string>()
const changingCredentials = new Set<string>()
const sendingWithCredentials = new Map<string, Set<Promise<void>>>()
const credentialSlot = (baseUrl: string, serviceId?: string) => serviceId
  ? JSON.stringify([normalizeApiBaseUrl(baseUrl), serviceId])
  : normalizeApiBaseUrl(baseUrl)

export class FileBindingScopeError extends Error {}

const setFileAccountEpoch = (slot: string, epoch = createId()) => {
  fileAccountEpochs.set(slot, epoch)
  write(`chat-demo:file-account-epoch:${slot}`, epoch)
  return epoch
}

/** Device-local account generation. The epoch and the active credential are excluded from backups. */
const currentFileBindingScope = (baseUrl: string, serviceId?: string, allowPendingChange = false) => {
  const normalized = normalizeApiBaseUrl(baseUrl)
  const slot = credentialSlot(normalized, serviceId)
  if (!allowPendingChange && changingCredentials.has(slot)) {
    throw new FileBindingScopeError('The model credential is being updated')
  }
  const epoch = fileAccountEpochs.get(slot) ??
    setFileAccountEpoch(slot, read(`chat-demo:file-account-epoch:${slot}`) ?? undefined)
  return JSON.stringify(serviceId ? [normalized, epoch, serviceId] : [normalized, epoch])
}

export const getFileBindingScope = (baseUrl: string, serviceId?: string) =>
  currentFileBindingScope(baseUrl, serviceId)

export const assertFileBindingScope = (
  baseUrl: string,
  scope: string,
  serviceId?: string,
  allowPendingChange = false
) => {
  if (currentFileBindingScope(baseUrl, serviceId, allowPendingChange) !== scope) {
    throw new FileBindingScopeError('The model credential changed. Retry with the current credential.')
  }
}

/** Credential writes wait until already-started attachment requests have passed native auth. */
export const holdFileBindingScope = (baseUrl: string, scope: string, serviceId?: string) => {
  assertFileBindingScope(baseUrl, scope, serviceId)
  const slot = credentialSlot(baseUrl, serviceId)
  const sends = sendingWithCredentials.get(slot) ?? new Set<Promise<void>>()
  let release = () => {}
  const pending = new Promise<void>((resolve) => { release = resolve })
  sends.add(pending)
  sendingWithCredentials.set(slot, sends)
  return () => {
    release()
    sends.delete(pending)
    if (sends.size === 0 && sendingWithCredentials.get(slot) === sends) {
      sendingWithCredentials.delete(slot)
    }
  }
}

export const withCredentialUpdate = async (baseUrl: string, update: () => Promise<void>, serviceId?: string) => {
  const slot = credentialSlot(baseUrl, serviceId)
  if (changingCredentials.has(slot)) {
    throw new FileBindingScopeError('The model credential is being updated')
  }
  changingCredentials.add(slot)
  try {
    await Promise.all(sendingWithCredentials.get(slot) ?? [])
    await update()
  } finally {
    changingCredentials.delete(slot)
  }
}

const refreshCredential = async (baseUrl: string, migrate: boolean) => {
  const revision = ++credentialRevision
  let configured = false
  try {
    const legacy = migrate ? readLegacyKey() : null
    if (legacy) {
      await withCredentialUpdate(baseUrl, async () => {
        await importLegacyCredential(baseUrl, legacy)
        setFileAccountEpoch(credentialSlot(baseUrl))
      })
      if (readLegacyKey() === legacy) {
        write(legacyKeyStorage, null)
      }
    }
    configured = await credentialStatus(baseUrl)
  } catch {
    // Failed migration leaves the old value available for another startup.
  }
  if (revision === credentialRevision && useSettings.getState().apiBaseUrl === baseUrl) {
    useSettings.setState({ credentialReady: true, credentialConfigured: configured })
  }
}

export const initializeModelCredentials = (): Promise<void> =>
  (credentialInit ??= inNativeHost()
    ? refreshCredential(useSettings.getState().apiBaseUrl, true)
    : Promise.resolve())

export const rememberVerifiedKey = (baseUrl: string, key: string, serviceId?: string) => {
  setFileAccountEpoch(credentialSlot(baseUrl, serviceId))
  if (!inNativeHost()) {
    write(previewCredentialStorage(baseUrl, serviceId), key)
  }
  if (serviceId || useSettings.getState().apiBaseUrl !== baseUrl) {
    return
  }
  credentialRevision++
  useSettings.setState({ credentialReady: true, credentialConfigured: true })
}

export const isModelCredentialConfigured = async (baseUrl: string, serviceId?: string) =>
  inNativeHost() ? credentialStatus(baseUrl, serviceId) : Boolean(read(previewCredentialStorage(baseUrl, serviceId)))

export const migrateLegacyModelCredential = async (baseUrl: string, serviceId: string) => {
  if (!inNativeHost()) { return false }
  let copied = false
  await withCredentialUpdate(baseUrl, async () => {
    copied = await copyLegacyCredentialToProfile(baseUrl, serviceId)
    if (copied) { setFileAccountEpoch(credentialSlot(baseUrl, serviceId)) }
  }, serviceId)
  return copied
}

export const setApiBaseUrl = (value: string) => {
  const apiBaseUrl = normalizeApiBaseUrl(value)
  if (apiBaseUrl !== useSettings.getState().apiBaseUrl) {
    write(KEYS.apiBaseUrl, apiBaseUrl)
    if (inNativeHost()) {
      useSettings.setState({ apiBaseUrl, credentialReady: false, credentialConfigured: false })
      void refreshCredential(apiBaseUrl, false)
    } else {
      useSettings.setState({
        apiBaseUrl,
        credentialConfigured: Boolean(read(previewCredentialStorage(apiBaseUrl))),
      })
    }
  }
  return apiBaseUrl
}

export const setApiProtocol = (apiProtocol: ApiProtocol) => {
  write(KEYS.apiProtocol, apiProtocol)
  useSettings.setState({ apiProtocol })
}

export const setApiModel = (apiModel: ChatModel) => {
  write(KEYS.apiModel, apiModel)
  write(KEYS.defaultModelServiceId, null)
  useSettings.setState({ apiModel, defaultModelServiceId: null })
}

export const setReasoningEffort = (reasoningEffort: ReasoningEffort) => {
  write(KEYS.reasoningEffort, reasoningEffort)
  useSettings.setState({ reasoningEffort })
}

export const setDefaultReasoning = (level: ReasoningEffort | 'off') => {
  if (level === 'off') {
    setThinking(false)
    return
  }
  write(KEYS.reasoningEffort, level)
  write(KEYS.thinking, 'true')
  useSettings.setState({ reasoningEffort: level, thinking: true })
}

export const setThinking = (thinking: boolean) => {
  write(KEYS.thinking, String(thinking))
  useSettings.setState({ thinking })
}

export const setSearch = (search: boolean) => {
  write(KEYS.search, String(search))
  useSettings.setState({ search })
}

export const setSiderCollapsed = (siderCollapsed: boolean) => {
  write(KEYS.siderCollapsed, String(siderCollapsed))
  useSettings.setState({ siderCollapsed })
}
