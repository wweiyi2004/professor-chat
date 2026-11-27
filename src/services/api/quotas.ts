import { create } from 'zustand'
type Sample = { at: number; headers: Record<string, string> }
const key = 'professor-chat:quota-headers'
const read = (): Record<string, Sample> => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? '{}') ?? {}
  } catch {
    return {}
  }
}
export const quotaSlot = (base: string, id: string) => JSON.stringify([base, id])
export const useQuotas = create<{ samples: Record<string, Sample> }>(() => ({ samples: read() }))
export function recordQuota(base: string, id: string, headers: Headers) {
  const entries: Record<string, string> = {}
  headers.forEach((v, k) => {
    if (
      /^(?:x-ratelimit-|anthropic-ratelimit-|x-codex-(?:primary|secondary)-)|^retry-after$/i.test(
        k
      ) &&
      v.length <= 120
    ) {
      entries[k] = v
    }
  })
  if (!Object.keys(entries).length) {
    return
  }
  const samples = {
    ...useQuotas.getState().samples,
    [quotaSlot(base, id)]: { at: Date.now(), headers: entries },
  }
  useQuotas.setState({ samples })
  try {
    localStorage.setItem(key, JSON.stringify(samples))
  } catch {
    /* memory copy remains usable */
  }
}
export function quotaRows(headers: Record<string, string>): string[] {
  const rows: string[] = []
  for (const [k, v] of Object.entries(headers)) {
    if (k.endsWith('-used-percent') && Number.isFinite(Number(v))) {
      rows.push(k.replace('-used-percent', '') + ' · ' + (100 - Number(v)) + '% remaining')
    } else if (k.endsWith('-reset-at') && /^\d{10}$/.test(v)) {
      rows.push(k + ' · ' + new Date(Number(v) * 1000).toLocaleString())
    } else if (/remaining|reset|retry-after/.test(k)) {
      rows.push(k + ' · ' + v)
    }
  }
  return rows
}
