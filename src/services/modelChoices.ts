import { invoke } from '@tauri-apps/api/core'
import { useEffect, useState } from 'react'
import { useSettings } from './settings.js'
import { inNativeHost } from './api/nativeModelTransport.js'
import type { ModelService } from './modelServices.js'

type Identity = { id: string; account: string; subscription: boolean }
function providerName(service: ModelService): string {
  if (service.id.startsWith('model-siwc-')) {
    return 'ChatGPT'
  }
  const host = new URL(service.baseUrl).hostname
  if (host === 'api.deepseek.com') {
    return 'DeepSeek'
  }
  if (host.endsWith('.open-design.ai')) {
    return 'OpenDesign'
  }
  if (host === 'api.commandcode.ai') {
    return 'Command Code'
  }
  if (host === 'api.openai.com') {
    return 'OpenAI'
  }
  if (host === 'api.anthropic.com') {
    return 'Claude'
  }
  if (host === 'generativelanguage.googleapis.com') {
    return 'Gemini'
  }
  if (service.model === 'workbuddy-cloud') {
    return 'WorkBuddy'
  }
  const suffix = ' · ' + service.model
  return service.label.endsWith(suffix) ? service.label.slice(0, -suffix.length) : host
}
export function modelChoices(
  services: ModelService[],
  identities: Identity[],
  preferred: string | null | undefined,
  zh: boolean
) {
  const match = new Map(identities.map((entry) => [entry.id, entry]))
  const unique = new Map<string, { service: ModelService; label: string }>()
  for (const service of services) {
    const identity = match.get(service.id)
    const subscription =
      service.id.startsWith('model-siwc-') ||
      identity?.subscription ||
      service.authorization === 'subscription' ||
      service.model === 'workbuddy-cloud'
    // Credential equality is established by the native vault. Models with unknown or distinct
    // credentials retain separate entries and historical IDs remain resolvable.
    const key = JSON.stringify([service.baseUrl, identity?.account ?? service.id, service.model, service.protocol])
    const provider = providerName(service)
    const label = [
      provider,
      service.model,
      subscription ? (zh ? '订阅' : 'Subscription') : 'API',
    ].join(' · ')
    if (!unique.has(key) || service.id === preferred) {
      unique.set(key, { service, label })
    }
  }
  const protocolsByLabel = new Map<string, Set<ModelService['protocol']>>()
  for (const entry of unique.values()) {
    const protocols = protocolsByLabel.get(entry.label) ?? new Set<ModelService['protocol']>()
    protocols.add(entry.service.protocol)
    protocolsByLabel.set(entry.label, protocols)
  }
  const entries = [...unique.values()].map(({ service, label }) => ({
    service,
    label: (protocolsByLabel.get(label)?.size ?? 0) > 1 ? `${label} · ${service.protocol}` : label,
  }))
  const groups = new Map<string, number>()
  for (const entry of entries) {
    groups.set(entry.label, (groups.get(entry.label) ?? 0) + 1)
  }
  const seen = new Map<string, number>()
  return entries.map(({ service, label }) => {
    if ((groups.get(label) ?? 0) === 1) {
      return { ...service, label }
    }
    const number = (seen.get(label) ?? 0) + 1
    seen.set(label, number)
    return { ...service, label: label + (zh ? ' · 配置 ' : ' · Profile ') + number }
  })
}

export function useModelChoices(
  services: ModelService[],
  preferred: string | null | undefined,
  zh: boolean
) {
  const profiles = useSettings((state) => state.modelServices)
  const signature = JSON.stringify(
    services
      .filter((service) => service.id.startsWith('model-') && !service.id.startsWith('model-siwc-'))
      .map(({ id, baseUrl }) => ({ id, baseUrl }))
  )
  const [snapshot, setSnapshot] = useState<{ signature: string; identities: Identity[] }>({
    signature: '',
    identities: [],
  })
  useEffect(() => {
    if (!inNativeHost() || signature === '[]') {
      return
    }
    let active = true
    void invoke<Identity[]>('model_profile_identities', { profiles: JSON.parse(signature) })
      .then((identities) => {
        if (active) {
          setSnapshot({ signature, identities })
        }
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [signature, profiles])
  return modelChoices(
    services,
    snapshot.signature === signature ? snapshot.identities : [],
    preferred,
    zh
  )
}
