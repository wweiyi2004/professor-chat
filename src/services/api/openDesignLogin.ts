import { openUrl } from '@tauri-apps/plugin-opener'
import { nativeToolFetch } from './nativeModelTransport.js'
export async function openDesignLogin(signal: AbortSignal, show: (code: string) => void) {
  const root = 'https://amr-api.open-design.ai/api/v1/cli/device-authorizations'
  const post = async (url: string, data: object) =>
    nativeToolFetch({
      url,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
      requireHttps: true,
      allowRedirects: false,
      maxResponseBytes: 32768,
      signal,
    })
  const started = await post(root, {
    host: 'Professor Chat',
    profile: 'prod',
    cliVersion: 'professor-chat/0.1.7',
  })
  if (!started.ok) {
    throw Error('OpenDesign HTTP ' + started.status)
  }
  const d = await started.json()
  const url = new URL(d.activationUrl)
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    !(url.hostname === 'open-design.ai' || url.hostname.endsWith('.open-design.ai')) ||
    typeof d.deviceId !== 'string' ||
    typeof d.deviceSecret !== 'string' ||
    typeof d.userCode !== 'string'
  ) {
    throw Error('Invalid OpenDesign activation')
  }
  show(d.userCode)
  await openUrl(url.href)
  const limit = Math.min(Date.parse(d.expiresAt) || Date.now() + 300000, Date.now() + 600000)
  while (Date.now() < limit) {
    signal.throwIfAborted()
    await new Promise((r) =>
      setTimeout(r, Math.max(2, Math.min(30, Number(d.pollIntervalSeconds) || 5)) * 1000)
    )
    const response = await post(root + '/' + encodeURIComponent(d.deviceId) + '/token', {
      deviceSecret: d.deviceSecret,
    })
    const result = await response.json()
    if (
      response.ok &&
      typeof result.runtimeKey === 'string' &&
      typeof result.controlKey === 'string'
    ) {
      return { runtime: result.runtimeKey as string, control: result.controlKey as string }
    }
    if (
      (!response.ok && response.status !== 202) ||
      ['denied', 'expired', 'cancelled'].includes(result.status)
    ) {
      throw Error('OpenDesign authorization failed: ' + response.status)
    }
  }
  throw Error('OpenDesign authorization expired')
}
