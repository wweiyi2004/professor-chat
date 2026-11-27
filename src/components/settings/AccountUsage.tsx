import { useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { useSettings } from '../../services/settings.js'
import { quotaRows, quotaSlot, useQuotas } from '../../services/api/quotas.js'
import { Button } from '../base/Button.js'
import styles from './Settings.module.css'
export function AccountUsage() {
  const { locale, modelServices } = useSettings()
  const zh = locale === 'zh-CN',
    samples = useQuotas((s) => s.samples)
  const [go, setGo] = useState(''),
    [busy, setBusy] = useState(false)
  const [billing, setBilling] = useState<Record<string, string>>({})
  return (
    <details className={`${styles.sCard} ${styles.usageDetails}`}>
      <summary>{zh ? '账号额度与重置时间' : 'Account limits and resets'}</summary>
      {modelServices.map((p) => {
        const sample = samples[quotaSlot(p.baseUrl, p.id)]
        return (
          <div key={p.id} className={styles.sField}>
            <strong>{p.label}</strong>
            {[
              'https://amr-link.open-design.ai/v1',
              'https://api.commandcode.ai/provider/v1',
            ].includes(p.baseUrl) && (
              <Button variant="outlined" size="s" className={styles.connectionAction}
                disabled={busy}
                onClick={async () => {
                  setBusy(true)
                  try {
                    const rows = await invoke<
                      {
                        label: string
                        remaining: number | string
                        unit?: string
                        limit?: number | string
                        reset?: string | number
                      }[]
                    >('provider_billing', { baseUrl: p.baseUrl, serviceId: p.id })
                    setBilling((v) => ({
                      ...v,
                      [p.id]: rows
                        .map(
                          (r) =>
                            r.label +
                            ' · ' +
                            r.remaining +
                            (r.limit != null ? ' / ' + r.limit : '') +
                            ' ' +
                            (r.unit ?? '') +
                            (r.reset ? ' · ' + new Date(r.reset).toLocaleString() : '')
                        )
                        .join('\n'),
                    }))
                  } catch (e) {
                    setBilling((v) => ({ ...v, [p.id]: String(e) }))
                  } finally {
                    setBusy(false)
                  }
                }}
              >
                {zh ? '刷新套餐余额' : 'Refresh plan allowance'}
              </Button>
            )}
            {billing[p.id] && <pre>{billing[p.id]}</pre>}
            {sample && quotaRows(sample.headers).length ? (
              <>
                <small>{new Date(sample.at).toLocaleString()}</small>
                {quotaRows(sample.headers).map((row) => (
                  <div key={row}>{row}</div>
                ))}
              </>
            ) : billing[p.id] ? null : (
              <span>
                {zh
                  ? '服务尚未返回剩余额度或重置时间，可在服务商账单页查看。'
                  : 'No remaining allowance or reset reported. See the provider’s billing page.'}
              </span>
            )}
          </div>
        )
      })}
      <Button variant="outlined" size="s"
        disabled={busy}
        onClick={async () => {
          setBusy(true)
          try {
            const r = await invoke<{
              usage: Record<string, { percent: number; resetsAt: string }>
            }>('opencode_editor', { operation: 'usage' })
            setGo(
              Object.entries(r.usage)
                .map(
                  ([k, v]) =>
                    k + ' · ' + (100 - v.percent) + '% · ' + new Date(v.resetsAt).toLocaleString()
                )
                .join('\n')
            )
          } catch (e) {
            setGo(String(e))
          } finally {
            setBusy(false)
          }
        }}
      >
        {zh ? '刷新 OpenCode Go 额度' : 'Refresh OpenCode Go allowance'}
      </Button>
      {go && <pre>{go}</pre>}
    </details>
  )
}
