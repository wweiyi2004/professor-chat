import { create } from 'zustand'
import { DEFAULT_API_BASE_URL } from '../../services/api/config.js'
import { modelProfileId } from '../../services/modelServices.js'
import { initializeModelCredentials, isModelCredentialConfigured, resolveModelService, useSettings, type resolveTurnOptions } from '../../services/settings.js'

/** 设置中心 5 个分组，兼容旧 section 名称 */
export type SettingsSection =
  | 'models'
  | 'tools'
  | 'appearance'
  | 'memory'
  | 'storage'
  | 'updates'
  | 'general'
  | 'model'
  | 'data'

export type CanonicalSettingsTab = 'models' | 'tools' | 'appearance' | 'memory' | 'storage' | 'updates'

export const normalizeSettingsSection = (section: SettingsSection): CanonicalSettingsTab => {
  switch (section) {
    case 'updates':
      return 'updates'
    case 'model':
    case 'models':
      return 'models'
    case 'tools':
      return 'tools'
    case 'general':
    case 'appearance':
      return 'appearance'
    case 'memory':
      return 'memory'
    case 'data':
    case 'storage':
      return 'storage'
  }
}

export const useSettingsDialog = create(() => ({
  open: false,
  section: 'models' as CanonicalSettingsTab,
  credentialServiceId: null as string | null,
  credentialBaseUrl: null as string | null,
}))

export const openSettings = (section: SettingsSection = 'models') =>
  useSettingsDialog.setState({
    open: true,
    section: normalizeSettingsSection(section),
    credentialServiceId: null,
    credentialBaseUrl: null,
  })

export const openConnectionFor = (baseUrl: string, serviceId?: string | null) => {
  openSettings('models')
  useSettingsDialog.setState({credentialBaseUrl:baseUrl, credentialServiceId:modelProfileId(serviceId) ?? null})
}

export const closeSettings = () => useSettingsDialog.setState({ open: false })

/** Check the default profile's own credential slot before opening first-run setup. */
export const openConnectionSetupIfNeeded = async () => {
  await initializeModelCredentials()
  const state = useSettings.getState()
  const service = resolveModelService(undefined, state)
  const profileId = modelProfileId(service.id)
  let configured = state.credentialConfigured
  if (profileId) {
    try {
      configured = await isModelCredentialConfigured(service.baseUrl, profileId)
    } catch {
      // The device vault can be temporarily unavailable. Sending will offer recovery.
      return
    }
  }
  if (!configured && useSettings.getState().credentialReady && !useSettingsDialog.getState().open &&
      resolveModelService().id === service.id) {
    openSettings('models')
    if (profileId) { useSettingsDialog.setState({credentialServiceId:profileId, credentialBaseUrl:service.baseUrl}) }
  }
}

/** 没有 API Key 时打开「模型与服务」，返回是否已有 Key */
export const ensureApiKey = () => {
  const { apiBaseUrl, credentialConfigured, credentialReady } = useSettings.getState()
  if (credentialConfigured) {
    return true
  }
  if (credentialReady) {
    useSettingsDialog.setState({
      open: true,
      section: 'models',
      credentialServiceId: null,
      credentialBaseUrl: apiBaseUrl,
    })
  }
  return false
}

export const ensureModelCredential = async (baseUrl: string, serviceId?: string) => {
  const profileId = modelProfileId(serviceId)
  if (!profileId && baseUrl === useSettings.getState().apiBaseUrl) {
    return ensureApiKey()
  }
  try {
    if (await isModelCredentialConfigured(baseUrl, profileId)) { return true }
  } catch {
    // The user can verify the configured endpoint in Settings.
  }
  openConnectionFor(baseUrl, serviceId)
  return false
}

export const ensureTurnCredentials = async ({ service, auxiliaryThinking, auxiliarySearch }: ReturnType<typeof resolveTurnOptions>) => {
  if (!await ensureModelCredential(service.baseUrl, service.id)) { return false }
  return !(auxiliaryThinking || auxiliarySearch) || await ensureModelCredential(DEFAULT_API_BASE_URL)
}
