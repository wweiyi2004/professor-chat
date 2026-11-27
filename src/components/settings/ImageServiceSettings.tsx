import { useEffect, useId, useState } from 'react'
import { useSettings } from '../../services/settings.js'
import {
  hasImageCredentialVault,
  imageCredentialStatus,
  saveImageCredential,
  saveImageService,
  useImageService,
} from '../../services/image/config.js'
import { Button } from '../base/Button.js'
import styles from './Settings.module.css'

const copy = {
  'zh-CN': {
    title: '图像生成与改图服务',
    desc: '独立配置 OpenAI Images 兼容服务，支持文生图与参考图修改，密钥单独存入系统凭据',
    address: '图像服务地址',
    model: '图像模型',
    generate: '支持文生图',
    edit: '支持参考图修改',
    save: '保存图像服务',
    saved: '图像服务配置已保存',
    credential: '图像服务 API Key',
    credentialSaved: '密钥已存入系统凭据',
    saving: '保存中…',
    error: '无法保存配置。请检查服务地址、模型名称和应用存储。',
  },
  'en-US': {
    title: 'Image Generation & Editing Service',
    desc: 'Configure an OpenAI Images compatible service; credentials are stored separately in the OS vault',
    address: 'Image service URL',
    model: 'Image model',
    generate: 'Generate images',
    edit: 'Edit reference images',
    save: 'Save image service',
    saved: 'Image service configuration saved',
    credential: 'Image service API key',
    credentialSaved: 'Key stored in system credentials',
    saving: 'Saving…',
    error: 'Could not save the configuration. Check the service URL, model name, and app storage.',
  },
}

export function ImageServiceSettings() {
  const locale=useSettings((state)=>state.locale)
  const zh=locale==='zh-CN'
  const labels=copy[locale]
  const config = useImageService((state) => state.config)
  const [draft, setDraft] = useState(() => ({
    baseUrl: config?.baseUrl ?? '',
    model: config?.model ?? '',
    canGenerate: config?.canGenerate ?? true,
    canEdit: config?.canEdit ?? false,
  }))
  const [status, setStatus] = useState<'saved' | 'error' | null>(null)
  const [credential, setCredential] = useState('')
  const [configuredId, setConfiguredId] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const nativeVault = hasImageCredentialVault()
  const baseId = useId()
  const modelId = useId()
  const credentialId = useId()

  useEffect(() => {
    if (!nativeVault || !config?.id) {
      return
    }
    let active = true
    const id = config.id
    void imageCredentialStatus(id)
      .then((configured) => {
        if (active && configured) {
          setConfiguredId(id)
        }
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [config?.id, nativeVault])

  const update = (change: Partial<typeof draft>) => {
    setDraft((previous) => ({ ...previous, ...change }))
    setStatus(null)
  }

  const submit = async () => {
    if (saving) {return}
    setSaving(true)
    setStatus(null)
    try {
      const saved = saveImageService(draft)
      setDraft(saved)
      const secret = credential.trim()
      if (nativeVault && secret) {
        await saveImageCredential(saved.id, secret)
        setCredential('')
        setConfiguredId(saved.id)
      }
      setStatus('saved')
    } catch {
      setStatus('error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <form
      className={styles.sCard}
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <div className={styles.sCardHead}>
        <div>
          <h4 className={styles.sCardTitle}>{labels.title}</h4>
            <label><input type="checkbox" defaultChecked={localStorage.getItem('professor-chat:auto-illustrate')==='1'} onChange={e=>localStorage.setItem('professor-chat:auto-illustrate',e.target.checked?'1':'0')}/> {zh?'为长回答自动生成最多两张配图（计入图像服务用量）':'Automatically illustrate long answers with up to two billed images'}</label>
          <p className={styles.sCardDesc}>{labels.desc}</p>
        </div>
        <Button
          size="s"
          type="submit"
          variant="outlined"
          disabled={saving || !draft.baseUrl.trim() || !draft.model.trim()}
        >
          {saving ? labels.saving : labels.save}
        </Button>
      </div>

      <div className={styles.sGrid2}>
        <div className={styles.sField}>
          <label className={styles.sFieldLabel} htmlFor={baseId}>
            {labels.address}
          </label>
          <input
            id={baseId}
            className={`${styles.sInput} ${styles.sInputMono}`}
            type="url"
            required
            autoComplete="url"
            spellCheck={false}
            placeholder="https://images.example.com/v1"
            value={draft.baseUrl}
            onChange={(event) => update({ baseUrl: event.target.value })}
          />
        </div>
        <div className={styles.sField}>
          <label className={styles.sFieldLabel} htmlFor={modelId}>
            {labels.model}
          </label>
          <input
            id={modelId}
            className={`${styles.sInput} ${styles.sInputMono}`}
            required
            spellCheck={false}
            placeholder="gpt-image-1"
            value={draft.model}
            onChange={(event) => update({ model: event.target.value })}
          />
        </div>
      </div>

      <div className={styles.sCheckboxRow}>
        <label className={styles.sCheckbox}>
          <input
            type="checkbox"
            checked={draft.canGenerate}
            onChange={(event) => update({ canGenerate: event.target.checked })}
          />
          {labels.generate}
        </label>
        <label className={styles.sCheckbox}>
          <input
            type="checkbox"
            checked={draft.canEdit}
            onChange={(event) => update({ canEdit: event.target.checked })}
          />
          {labels.edit}
        </label>
      </div>

      {nativeVault ? (
        <div className={styles.sField}>
          <label className={styles.sFieldLabel} htmlFor={credentialId}>
            {labels.credential}
          </label>
          <input
            id={credentialId}
            className={`${styles.sInput} ${styles.sInputMono}`}
            type="password"
            autoComplete="off"
            disabled={saving}
            placeholder={
              configuredId &&
              configuredId === config?.id &&
              draft.baseUrl.trim() === config.baseUrl
                ? labels.credentialSaved
                : labels.credential
            }
            value={credential}
            onChange={(event) => setCredential(event.target.value)}
          />
        </div>
      ) : null}

      {status ? (
        <div
          role={status === 'error' ? 'alert' : 'status'}
          className={status === 'error' ? styles.error : styles.okText}
        >
          {labels[status]}
        </div>
      ) : null}
    </form>
  )
}
