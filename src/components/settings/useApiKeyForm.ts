import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { ApiError, verifyApiKey } from '../../services/api/client.js'
import { discoverProtocol } from '../../services/api/discoverProtocol.js'
import { inNativeHost, nativeToolFetch } from '../../services/api/nativeModelTransport.js'
import { classifyApiError } from '../../services/api/errors.js'
import { rememberVerifiedKey, saveModelService, useSettings, withCredentialUpdate } from '../../services/settings.js'
import { useTranslate } from '../../i18n/index.js'

/** 输入 API Key 后先用 GET /models 校验，通过才保存 */
export const useApiKeyForm = (onSaved?: () => void, targetBaseUrl?: string, serviceId?: string) => {
  const t = useTranslate()
  const [value, setValue] = useState('')
  const [verifying, setVerifying] = useState(false)
  const [failure, setFailure] = useState<{ cause: unknown } | null>(null)
  const defaultBaseUrl = useSettings((state) => state.apiBaseUrl)
  const apiBaseUrl = targetBaseUrl ?? defaultBaseUrl
  useEffect(() => {
    setValue('')
    setFailure(null)
  }, [apiBaseUrl, serviceId])
  const cause = failure?.cause
  const error =
    failure === null
      ? null
      : classifyApiError(cause) === 'unauthorized'
        ? t('apiKeyInvalid')
        : classifyApiError(cause) === 'network'
          ? t('commonNetworkErrorToast')
          : t('apiKeyVerificationFailed', {
              message:
                cause instanceof ApiError && cause.localMessage
                  ? t(cause.localMessage.key, cause.localMessage.params)
                  : cause instanceof Error
                    ? cause.message
                    : String(cause),
            })

  const submit = async () => {
    const apiKey = value.trim()
    if (!apiKey || verifying) {
      return
    }
    setVerifying(true)
    setFailure(null)
    try {
      const profile = useSettings.getState().modelServices.find((p) => p.id === serviceId && p.baseUrl === apiBaseUrl)
      if (profile && !profile.capabilities.deepSeek && profile.protocol !== 'messages') {
        if (profile.id.startsWith('model-siwc-')) { throw new Error('Use Continue with ChatGPT') }
        const route = await discoverProtocol(apiBaseUrl, profile.model, apiKey, profile.protocol, nativeToolFetch, AbortSignal.timeout(90000))
        await withCredentialUpdate(route.baseUrl, async () => {
          if (inNativeHost()) { await invoke('model_profile_store_key', { baseUrl: route.baseUrl, secret: apiKey, serviceId }) }
          rememberVerifiedKey(route.baseUrl, apiKey, serviceId)
          if (route.baseUrl !== profile.baseUrl) { saveModelService({ ...profile, ...route }) }
        }, serviceId)
      } else {
        await withCredentialUpdate(apiBaseUrl, async () => {
          await verifyApiKey(apiKey, apiBaseUrl, serviceId)
          rememberVerifiedKey(apiBaseUrl, apiKey, serviceId)
        }, serviceId)
      }
      setValue('')
      onSaved?.()
    } catch (e) {
      setFailure({ cause: e })
    } finally {
      setVerifying(false)
    }
  }

  return { value, setValue, verifying, error, submit }
}
