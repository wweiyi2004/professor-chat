import { useEffect, useRef, useState } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import { getBalance } from '../../services/api/client.js'
import type { ApiProtocol, ReasoningEffort } from '../../services/api/types.js'
import {
  canUseModelSearch,
  modelProfileId,
  supportedReasoningEfforts,
  type ModelCapabilities,
  type ModelService,
} from '../../services/modelServices.js'
import {
  exportModelServiceSettings,
  importModelServiceSettings,
  isModelCredentialConfigured,
  listModelServices,
  migrateLegacyModelCredential,
  resolveModelService,
  removeModelService,
  saveModelService,
  selectDefaultModelService,
  setApiBaseUrl,
  setTurnChoice,
  turnChoiceScope,
  setApiProtocol,
  setDefaultReasoning,
  useSettings,
} from '../../services/settings.js'
import { useChatStore, getComposerOptions } from '../../services/chat/store.js'
import { backToChatView } from '../modals/workspaceModalsState.js'
import { useProjectWorkspace } from '../../services/project/workspace.js'
import { useModelChoices } from '../../services/modelChoices.js'
import { useTranslate } from '../../i18n/index.js'
import { createId } from '../../utils/id.js'
import { saveLocalBlob } from '../../utils/saveLocalFile.js'
import { Button } from '../base/Button.js'
import { Select, type SelectOption } from '../base/Select.js'
import { ApiKeyConfirm, ApiKeyField, useApiKeyEditor } from './ApiKeyField.js'
import { closeSettings, ensureModelCredential, useSettingsDialog } from './settingsDialogState.js'
import { useApiKeyForm } from './useApiKeyForm.js'
import styles from './Settings.module.css'

const builtInProtocols: SelectOption<ApiProtocol>[] = [
  { value: 'messages', label: 'DeepSeek Messages' },
  { value: 'chat-completions', label: 'Chat Completions' },
  { value: 'responses', label: 'Responses' },
]

const effortLabels = {
  low: 'settingsReasoningEffortLow',
  high: 'settingsReasoningEffortHigh',
  max: 'settingsReasoningEffortMax',
} as const

const ApiBaseUrlField = () => {
  const t = useTranslate()
  const saved = useSettings((state) => state.apiBaseUrl)
  const [value, setValue] = useState(saved)
  const [error, setError] = useState(false)

  useEffect(() => {
    setValue(saved)
  }, [saved])

  const save = () => {
    try {
      const normalized = setApiBaseUrl(value)
      setValue(normalized)
      setError(false)
    } catch {
      setError(true)
    }
  }

  return (
    <div className={styles.sField}>
      <label className={styles.sFieldLabel} htmlFor="api-base-url">
        {t('settingsApiBaseUrl')}
      </label>
      <input
        id="api-base-url"
        type="url"
        className={`${styles.sInput} ${styles.sInputMono}`}
        value={value}
        spellCheck={false}
        autoComplete="url"
        placeholder="https://api.deepseek.com"
        aria-invalid={error}
        onChange={(event) => {
          setValue(event.target.value)
          setError(false)
        }}
        onBlur={save}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.currentTarget.blur()
          }
        }}
      />
      {error ? <div className={styles.error}>{t('settingsApiBaseUrlInvalid')}</div> : null}
    </div>
  )
}

const Balance = () => {
  const t = useTranslate()
  const settings = useSettings()
  const selected = resolveModelService(undefined, settings)
  const { baseUrl } = selected
  const serviceId = modelProfileId(selected.id)
  const contextKey = JSON.stringify([baseUrl, serviceId])
  const currentContext = useRef(contextKey)
  currentContext.current = contextKey
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    setBusy(false)
    setResult(null)
    setFailed(false)
  }, [baseUrl, serviceId])

  const query = async () => {
    if (busy || !await ensureModelCredential(baseUrl, serviceId) ||
        currentContext.current !== contextKey) {
      return
    }
    setBusy(true)
    setFailed(false)
    try {
      const balances = await getBalance(baseUrl, undefined, serviceId)
      if (currentContext.current !== contextKey) { return }
      setResult(
        balances.length > 0
          ? balances.map((balance) => `${balance.currency} ${balance.total_balance}`).join(' · ')
          : t('settingsBalanceEmpty')
      )
    } catch (error) {
      if (currentContext.current !== contextKey) { return }
      setResult(error instanceof Error ? error.message : String(error))
      setFailed(true)
    } finally {
      if (currentContext.current === contextKey) { setBusy(false) }
    }
  }

  return (
    <div className={styles.sRow}>
      <div className={styles.sRowText}>
        <div className={styles.sLabel}>{t('settingsBalance')}</div>
        {result ? (
          <div className={failed ? styles.error : styles.sDesc}>{result}</div>
        ) : null}
      </div>
      <Button
        variant="outlined"
        size="s"
        className={styles.cellButton}
        disabled={busy}
        onClick={() => void query()}
      >
        {t(busy ? 'settingsBalanceLoading' : 'settingsBalanceQuery')}
      </Button>
    </div>
  )
}

export const DefaultModelSettings = () => {
  const t = useTranslate()
  const settings = useSettings()
  const zh = settings.locale === 'zh-CN'
  const model = resolveModelService(undefined, settings)
  const efforts = supportedReasoningEfforts(model)
  const effort = efforts.includes(settings.reasoningEffort) ? settings.reasoningEffort : 'high'
  const choices = useModelChoices(listModelServices(settings), model.id, zh)

  return (
    <section className={styles.sCard} aria-label={zh ? '默认对话模型' : 'Default chat model'}>
      <div className={styles.settingsRow}>
        <div className={styles.sRowText}>
          <h4 className={styles.sCardTitle}>{zh ? '默认对话模型' : 'Default chat model'}</h4>
          <p className={styles.sCardDesc}>
            {zh ? '普通新对话使用此模型。' : 'New chats use this model by default.'}
          </p>
        </div>
        <Select<string>
          ariaLabel={t('settingsModel')}
          className={styles.modelSelect}
          value={model.id}
          options={choices.map((service) => ({ value: service.id, label: service.label }))}
          onChange={selectDefaultModelService}
        />
      </div>
      <div className={styles.sDesc}>
        {canUseModelSearch(model)
          ? zh ? '支持原生联网搜索。' : 'Supports native web search.'
          : zh ? '可在对话中单轮开启 DeepSeek 联网。' : 'You can enable DeepSeek web search for an individual turn.'}
        {' '}
        {!model.capabilities.thinking && (zh
          ? '可在对话中单轮开启 DeepSeek 辅助思考。'
          : 'You can enable DeepSeek-assisted reasoning for an individual turn.')}
      </div>
      {model.capabilities.thinking && (
        <div className={styles.sRow}>
          <div className={styles.sRowText}>
            <div className={styles.sLabel}>{t('settingsReasoningEffort')}</div>
            <div className={styles.sDesc}>{t('settingsReasoningEffortDescription')}</div>
          </div>
          <Select<ReasoningEffort | 'off'>
            ariaLabel={t('settingsReasoningEffort')}
            className={styles.modelSelect}
            value={settings.thinking ? effort : 'off'}
            options={[{ value: 'off', label: zh ? '关闭' : 'Off' }, ...efforts.map((value) => ({ value, label: t(effortLabels[value]) }))]}
            onChange={setDefaultReasoning}
          />
        </div>
      )}
      {model.capabilities.deepSeek && <Balance />}
    </section>
  )
}

export const BuiltInModelSettings = () => {
  const t = useTranslate()
  const { apiBaseUrl, apiProtocol, locale } = useSettings()
  const zh = locale === 'zh-CN'
  const isMobile = useIsMobile()
  const editor = useApiKeyEditor()
  const cardRef = useRef<HTMLElement>(null)
  const credentialBaseUrl = useSettingsDialog((state) => state.credentialBaseUrl)
  const credentialServiceId = useSettingsDialog((state) => state.credentialServiceId)
  const requested = credentialBaseUrl === apiBaseUrl && !credentialServiceId
  useEffect(() => {
    if (requested) {
      cardRef.current?.scrollIntoView({ block: 'start' })
    }
  }, [requested])

  return (
    <section ref={cardRef} data-builtin-model-settings className={styles.sCard} aria-label={zh ? '内置 DeepSeek 服务' : 'Built-in DeepSeek service'}>
      <div>
        <h4 className={styles.sCardTitle}>{zh ? '内置 DeepSeek 服务' : 'Built-in DeepSeek service'}</h4>
        <p className={styles.sCardDesc}>{zh
          ? '配置内置模型的地址和密钥。使用官方地址和密钥时，也可在对话中开启 DeepSeek 辅助。'
          : 'Configure the built-in models. The official endpoint and key also enable DeepSeek assistance in chat.'}</p>
      </div>
      <ApiBaseUrlField />
      <div className={styles.sRow}>
        <div className={styles.sRowText}>
          <div className={styles.sLabel}>{t('settingsApiProtocol')}</div>
        </div>
        <Select<ApiProtocol>
          ariaLabel={t('settingsApiProtocol')}
          className={styles.modelSelect}
          value={apiProtocol}
          options={builtInProtocols}
          onChange={setApiProtocol}
        />
      </div>
      <ApiKeyField editor={editor} />
      {isMobile && <ApiKeyConfirm editor={editor} />}
      {editor.configured && !editor.editing && (
        <Button size="s" onClick={() => {
          const {activeId,sessions} = useChatStore.getState()
          const projectId = activeId ? sessions.find((chat) => chat.id === activeId)?.projectId :
            useProjectWorkspace.getState().activeProjectId
          const previous = getComposerOptions(activeId).service
          const builtin = previous.id.startsWith('builtin:') ? previous.id : 'builtin:' + useSettings.getState().apiModel
          setTurnChoice(turnChoiceScope(activeId, projectId), {modelServiceId:builtin})
          backToChatView()
          closeSettings()
        }}>{zh ? '使用 DeepSeek 聊天' : 'Chat with DeepSeek'}</Button>
      )}
    </section>
  )
}

const ProfileCredential = ({ baseUrl, serviceId, zh }: { baseUrl: string; serviceId?: string; zh: boolean }) => {
  const [configured, setConfigured] = useState(false)
  const [canMigrate, setCanMigrate] = useState(false)
  const [migrationMessage, setMigrationMessage] = useState<string | null>(null)
  const [migrating, setMigrating] = useState(false)
  const form = useApiKeyForm(() => setConfigured(true), baseUrl, serviceId)

  useEffect(() => {
    let active = true
    void Promise.all([
      isModelCredentialConfigured(baseUrl, serviceId),
      serviceId ? isModelCredentialConfigured(baseUrl) : Promise.resolve(false),
    ]).then(([profileConfigured, legacyConfigured]) => {
      if (active) {
        setConfigured(profileConfigured)
        setCanMigrate(legacyConfigured)
      }
    }).catch(() => {})
    return () => { active = false }
  }, [baseUrl, serviceId])

  const migrate = async () => {
    if (!serviceId || migrating) { return }
    setMigrating(true)
    try {
      if (await migrateLegacyModelCredential(baseUrl, serviceId) ||
          await isModelCredentialConfigured(baseUrl, serviceId)) {
        setConfigured(true)
        setMigrationMessage(null)
      } else {
        setMigrationMessage(zh ? '当前地址没有可迁移的密钥。' : 'No saved key for this endpoint.')
      }
    } catch (error) {
      setMigrationMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setMigrating(false)
    }
  }
  return (
    <form className={styles.sField} onSubmit={(event) => {
      event.preventDefault()
      void form.submit()
    }}>
      <label className={styles.sFieldLabel}>
        {zh ? '此服务的密钥 · 验证并保存' : 'Verify and save this service’s API key'}
        <input
          type="password"
          autoComplete="off"
          className={styles.sInput}
          value={form.value}
          onChange={(event) => form.setValue(event.target.value)}
        />
      </label>
      <Button type="submit" size="s" variant="outlined" className={styles.connectionAction} disabled={!form.value.trim() || form.verifying}>
        {form.verifying ? (zh ? '正在验证…' : 'Verifying…') : (zh ? '验证连接' : 'Verify connection')}
      </Button>
      {form.error ? <div className={styles.error}>{form.error}</div> : null}
      {configured ? <div role="status">{zh ? '此配置已保存密钥。' : 'This profile has a saved key.'}</div> : null}
      {canMigrate && !configured ? (
        <Button size="s" variant="outlined" disabled={migrating || form.verifying} onClick={() => void migrate()}>
          {zh ? '采用此地址原有密钥' : 'Use the key already saved for this endpoint'}
        </Button>
      ) : null}
      {migrationMessage ? <div role="status">{migrationMessage}</div> : null}
    </form>
  )
}

export const ModelProfiles = () => {
  const settings = useSettings()
  const zh = settings.locale === 'zh-CN'
  const credentialServiceId = useSettingsDialog((state) => state.credentialServiceId)
  const credentialBaseUrl = useSettingsDialog((state) => state.credentialBaseUrl)
  const [draft, setDraft] = useState<ModelService | null>(null)
  const [status, setStatus] = useState<{ error: boolean; text: string } | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const profiles = settings.modelServices
  const [confirmRemove, setConfirmRemove] = useState<ModelService | null>(null)
  const [removing, setRemoving] = useState(false)
  const remove = async (profile: ModelService) => {
    if (removing) { return }
    setRemoving(true)
    try {
      await removeModelService(profile)
      setConfirmRemove(null)
      if (draft?.id === profile.id) { setDraft(null) }
      if (credentialServiceId === profile.id) { useSettingsDialog.setState({credentialServiceId:null,credentialBaseUrl:null}) }
      setStatus({error:false,text:zh ? '已移除模型连接。' : 'Model connection removed.'})
    } catch (error) {
      issue(error)
    } finally {
      setRemoving(false)
    }
  }

  useEffect(() => {
    if (credentialServiceId) {
      const profile = profiles.find((service) => service.id === credentialServiceId)
      setDraft(profile?.capabilities.deepSeek ? profile : null)
      setStatus(null)
    }
  }, [credentialServiceId, profiles])

  const issue = (error: unknown) =>
    setStatus({ error: true, text: error instanceof Error ? error.message : String(error) })
  const saved = draft && profiles.find((profile) => profile.id === draft.id)
  const savedEndpoint = saved && saved.baseUrl === draft?.baseUrl ? saved : null
  const capabilities: { field: keyof ModelCapabilities; label: string }[] = [
    { field: 'thinking', label: zh ? '可调思考' : 'Reasoning controls' },
    { field: 'search', label: zh ? '模型内联网搜索' : 'Model web search' },
    { field: 'attachments', label: zh ? '附件与文件正文' : 'File attachments' },
    { field: 'vision', label: zh ? '原生图片输入' : 'Image input' },
    { field: 'deepSeek', label: zh ? 'DeepSeek 扩展字段' : 'DeepSeek extensions' },
  ]

  return <div className={styles.sField}>
    {credentialBaseUrl && (credentialServiceId || credentialBaseUrl !== settings.apiBaseUrl) && !profiles.some((profile) => profile.id === credentialServiceId) && !credentialServiceId?.startsWith('model-siwc-') && savedEndpoint?.baseUrl !== credentialBaseUrl ? (
      <div className={styles.sField}>
        <div className={styles.sLabel}>{credentialBaseUrl}</div>
        <ProfileCredential
          key={JSON.stringify([credentialBaseUrl, credentialServiceId])}
          baseUrl={credentialBaseUrl}
          serviceId={modelProfileId(credentialServiceId)}
          zh={zh}
        />
      </div>
    ) : null}
    <div className={styles.sRow}>
      <div className={styles.sRowText}>
        <div className={styles.sLabel}>{zh ? '自定义模型配置' : 'Custom model profiles'}</div>
        <div className={styles.sDesc}>{zh ? '已连接的模型可用作默认模型，也可以手动编辑。' :
          'Set each model’s name, endpoint, protocol, and capabilities.'}</div>
      </div>
      <Button size="s" variant="outlined" onClick={() => {
        setStatus(null)
        setDraft({
          id: `model-${createId()}`, label: '', model: '', baseUrl: settings.apiBaseUrl,
          protocol: 'chat-completions',
          capabilities: { thinking: false, search: false, attachments: false, deepSeek: false },
        })
      }}>
        {zh ? '手动配置' : 'Manual setup'}
      </Button>
    </div>
    {profiles.map((profile) => <div className={styles.sRow} key={profile.id}>
      <div className={styles.sRowText}>
        <div className={styles.sLabel}>{profile.label}</div>
        <div className={styles.sDesc} title={profile.id}>{profile.model} · {profile.baseUrl}</div>
      </div>
      <div className={styles.profileActions}>
        <Button size="s" variant="outlined" onClick={() => {
          setStatus(null)
          if (profile.capabilities.deepSeek) { setDraft(profile) }
          else { setDraft(null); useSettingsDialog.setState({credentialServiceId:profile.id,credentialBaseUrl:profile.baseUrl}) }
        }}>
          {zh ? '编辑与凭据' : 'Edit and verify'}
        </Button>
        {!profile.capabilities.deepSeek && <Button size="s" variant="outlined" onClick={() => {
          setDraft(profile)
          setStatus(null)
        }}>{zh ? '高级设置' : 'Advanced settings'}</Button>}
        <Button size="s" variant="dangerOutlined" disabled={removing}
          onClick={() => {setConfirmRemove(profile);setStatus(null)}}>{zh ? '移除' : 'Remove'}</Button>
      </div>
    </div>)}
    {confirmRemove && <div className={styles.sField} role="group" aria-label={zh ? '确认移除连接' : 'Confirm connection removal'}>
      <p>{zh ? '移除「' + confirmRemove.label + '」及此连接保存的凭据？已生成的回答会保留。' :
        'Remove “' + confirmRemove.label + '” and its saved credentials? Existing replies will stay in your history.'}</p>
      <div className={styles.settingsActions}>
        <Button size="s" variant="outlined" disabled={removing} onClick={() => setConfirmRemove(null)}>{zh ? '取消' : 'Cancel'}</Button>
        <Button size="s" variant="danger" disabled={removing} onClick={() => void remove(confirmRemove)}>{zh ? '确认移除' : 'Remove connection'}</Button>
      </div>
    </div>}
    {draft ? <>
      <form className={styles.sField} onSubmit={(event) => {
        event.preventDefault()
        try {
          const profile = saveModelService(draft)
          setDraft(profile)
          setStatus({ error: false, text: zh ? '模型配置已保存。' : 'Model profile saved.' })
        } catch (error) { issue(error) }
      }}>
        {([
          ['label', zh ? '显示名称' : 'Display name'],
          ['model', zh ? '请求模型名' : 'API model name'],
          ['baseUrl', zh ? '服务地址' : 'Service URL'],
        ] as const).map(([field, label]) => <label key={field} className={styles.sFieldLabel}>
          {label}
          <input
            className={styles.sInput}
            required
            type={field === 'baseUrl' ? 'url' : 'text'}
            value={draft[field]}
            onChange={(event) => setDraft({ ...draft, [field]: event.target.value })}
          />
        </label>)}
        <label className={styles.sFieldLabel}>
          {zh ? 'API 协议' : 'API protocol'}
          <select className={styles.sInput} value={draft.protocol} onChange={(event) => {
            const protocol = event.target.value as ApiProtocol
            setDraft({ ...draft, protocol, capabilities: {
              ...draft.capabilities, deepSeek: protocol === 'messages' || draft.capabilities.deepSeek,
            } })
          }}>
            {builtInProtocols.map((entry) => <option key={entry.value} value={entry.value}>{entry.label}</option>)}
            <option value="anthropic">Anthropic Messages</option><option value="gemini">Gemini</option>
          </select>
        </label>
        {capabilities.map(({ field, label }) => <label key={field} className={styles.sFieldLabel}>
          <input
            type="checkbox"
            checked={draft.capabilities[field]}
            disabled={(field === 'deepSeek' && draft.protocol === 'messages') || (field === 'vision' && !draft.capabilities.attachments)}
            onChange={(event) => setDraft({ ...draft, capabilities: {
              ...draft.capabilities, [field]: event.target.checked,
            } })}
          />
          {label}
        </label>)}
        <div style={{ display: 'flex', gap: 6 }}>
          <Button size="s" variant="primary" type="submit">{zh ? '保存模型' : 'Save model'}</Button>
          <Button size="s" variant="outlined" onClick={() => setDraft(null)}>{zh ? '关闭编辑' : 'Close editor'}</Button>
        </div>
      </form>
      {savedEndpoint && !savedEndpoint.id.startsWith('model-siwc-') ? <ProfileCredential
        key={JSON.stringify([savedEndpoint.baseUrl, savedEndpoint.id])}
        baseUrl={savedEndpoint.baseUrl}
        serviceId={savedEndpoint.id}
        zh={zh}
      /> : null}
    </> : null}
    <div className={styles.sRow}>
      <div className={styles.sRowText}>
        <div className={styles.sLabel}>{zh ? '迁移模型配置' : 'Transfer model settings'}</div>
        <div className={styles.sDesc}>{zh ? 'JSON 包含地址、协议、模型和能力。密钥由本机保管。' :
          'The JSON contains endpoints, protocols, models, and capabilities. Keys stay on this device.'}</div>
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <Button size="s" variant="outlined" onClick={async () => {
          try {
            await saveLocalBlob('professor-chat-model-services.json', new Blob([
              JSON.stringify(exportModelServiceSettings(), null, 2),
            ], { type: 'application/json' }))
          } catch (error) { issue(error) }
        }}>{zh ? '导出配置' : 'Export settings'}</Button>
        <Button size="s" variant="outlined" onClick={() => inputRef.current?.click()}>
          {zh ? '导入配置' : 'Import settings'}
        </Button>
        <input type="file" accept=".json,application/json" hidden ref={inputRef} onChange={async (event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (!file) { return }
          try {
            if (file.size > 128 * 1024) { throw new Error('Model settings exceed 128 KB') }
            importModelServiceSettings(JSON.parse(await file.text()))
            setStatus({ error: false, text: zh ? '已合并模型配置。' : 'Model settings imported.' })
          } catch (error) { issue(error) }
        }} />
      </div>
    </div>
    {status ? <div className={status.error ? styles.error : styles.sDesc} role="status">{status.text}</div> : null}
  </div>
}
