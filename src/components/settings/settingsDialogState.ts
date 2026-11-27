import { create } from 'zustand'
import { modelProfileId } from '../../services/modelServices.js'
import { isModelCredentialConfigured, useSettings } from '../../services/settings.js'

/** 设置中心 5 个分组，兼容旧 section 名称 */
export type SettingsSection =
  | 'models'
  | 'tools'
  | 'appearance'
  | 'memory'
  | 'storage'
  | 'general'
  | 'model'
  | 'data'

export type CanonicalSettingsTab = 'models' | 'tools' | 'appearance' | 'memory' | 'storage'

export const normalizeSettingsSection = (section: SettingsSection): CanonicalSettingsTab => {
  switch (section) {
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

export const closeSettings = () => useSettingsDialog.setState({ open: false })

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
  openSettings('models')
  useSettingsDialog.setState({ credentialServiceId: serviceId ?? null, credentialBaseUrl: baseUrl })
  return false
}
