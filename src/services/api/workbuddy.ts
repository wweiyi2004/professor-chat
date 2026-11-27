import { openUrl } from '@tauri-apps/plugin-opener'
import { nativeToolFetch } from './nativeModelTransport.js'

export async function authorizeWorkBuddy(address: string, enrollment: string, signal: AbortSignal) {
  const base = new URL(address)
  if (
    base.protocol !== 'https:' ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    base.pathname !== '/'
  ) {
    throw new Error('Enter the HTTPS origin of your registered WorkBuddy broker')
  }
  const post = (path: string, data: object, headers: Record<string, string> = {}) =>
    nativeToolFetch({
      url: base.origin + path,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(data),
      requireHttps: true,
      allowRedirects: false,
      maxResponseBytes: 64000,
      signal,
    })
  const start = await post('/devices', {}, { Authorization: 'Bearer ' + enrollment })
  if (!start.ok) {
    throw Error('WorkBuddy enrollment HTTP ' + start.status)
  }
  const { device, verification_uri } = await start.json()
  const verify = new URL(verification_uri)
  if (
    verify.origin !== base.origin ||
    verify.pathname !== '/authorize' ||
    typeof device !== 'string'
  ) {
    throw Error('Invalid WorkBuddy authorization response')
  }
  await openUrl(verify.href)
  const end = Date.now() + 300000
  while (Date.now() < end) {
    signal.throwIfAborted()
    const res = await post('/devices/token', { device })
    if (res.status === 200) {
      const { token } = await res.json()
      if (typeof token !== 'string' || !token) {
        throw Error('Missing WorkBuddy session')
      }
      return { baseUrl: base.origin + '/v1', token }
    }
    if (res.status !== 202) {
      throw Error('WorkBuddy authorization HTTP ' + res.status)
    }
    await new Promise((r) => setTimeout(r, 1500))
  }
  throw Error('WorkBuddy authorization timed out')
}
