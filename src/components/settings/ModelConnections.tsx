import { useEffect, useRef, useState } from 'react'
import type { ModelService } from '../../services/modelServices.js'
import { invoke } from '@tauri-apps/api/core'
import { openUrl } from '@tauri-apps/plugin-opener'
import {
  discoverModels,
  discoverProtocol,
  measureCapabilities,
  type ProtocolChoice,
} from '../../services/api/discoverProtocol.js'
import { inNativeHost, nativeToolFetch } from '../../services/api/nativeModelTransport.js'
import {
  isModelCredentialConfigured,
  rememberVerifiedKey,
  saveModelService,
  selectDefaultModelService,
  useSettings,
  withCredentialUpdate,
} from '../../services/settings.js'
import { createId } from '../../utils/id.js'
import { normalizeModelService } from '../../services/modelServices.js'
import { catalogCapabilities } from '../../services/api/modelCapabilities.js'
import { openDesignLogin } from '../../services/api/openDesignLogin.js'
import { authorizeWorkBuddy } from '../../services/api/workbuddy.js'
import { openWorkbench } from '../tools/Workbench.js'
import { closeSettings } from './settingsDialogState.js'
import { Button } from '../base/Button.js'
import styles from './Settings.module.css'
import { useSettingsDialog } from './settingsDialogState.js'

const options = {
  custom: { name: '', base: '', console: '' },
  openDesign: {
    name: 'OpenDesign',
    base: 'https://amr-link.open-design.ai/v1',
    console: 'https://open-design.ai/cloud/dashboard',
  },
  commandCode: {
    name: 'Command Code',
    base: 'https://api.commandcode.ai/provider/v1',
    console: 'https://commandcode.ai/studio/',
  },
  claude: {
    name: 'Claude API',
    base: 'https://api.anthropic.com/v1',
    console: 'https://platform.claude.com/',
  },
  gemini: {
    name: 'Gemini API',
    base: 'https://generativelanguage.googleapis.com/v1beta',
    console: 'https://aistudio.google.com/api-keys',
  },
  workbuddy: {
    name: 'WorkBuddy',
    base: '',
    console: 'https://open.workbuddy.cn/docs/third-party-app',
  },
  opencode: { name: 'OpenCode Go', base: '', console: 'https://opencode.ai/console' },
  chatgpt: {
    name: 'ChatGPT',
    base: 'https://api.openai.com/v1',
    console: 'https://chatgpt.com/settings/usage',
  },
}
type Provider = keyof typeof options
const personal = 'model-siwc-personal'
type AccountModel = { slug: string; label: string }

export function ModelConnections() {
  const zh = useSettings((s) => s.locale === 'zh-CN')
  const [provider, setProvider] = useState<Provider>('custom')
  const [chatgptId, setChatgptId] = useState(personal)
  const odPair = useRef<{ runtime: string; control: string } | null>(null)
  const [alias, setAlias] = useState('')
  const accounts = useSettings((s) => s.modelServices).filter((s) => s.id.startsWith('model-siwc-'))
  const [address, setAddress] = useState('')
  const [key, setKey] = useState('')
  const [model, setModel] = useState('')
  const [activeChecks, setActiveChecks] = useState(false)
  const [choice, setChoice] = useState<ProtocolChoice>('auto')
  const [models, setModels] = useState<AccountModel[]>([])
  const [catalog, setCatalog] = useState<string[]>([])
  const [manualModel, setManualModel] = useState(false)
  const [filter, setFilter] = useState('')
  const [additional, setAdditional] = useState<string[]>([])
  const [savedSource, setSavedSource] = useState<ModelService | null>(null)
  const card = useRef<HTMLDivElement>(null)
  const [connected, setConnected] = useState(false)
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const profileId = useRef('model-' + createId())
  const requestedProfile = useSettingsDialog((state) => state.credentialServiceId)
  useEffect(() => {
    const profile = useSettings.getState().modelServices.find((p) => p.id === requestedProfile)
    if (!profile) {
      return
    }
    if (profile.id.startsWith('model-siwc-')) {
      setChatgptId(profile.id)
      setProvider('chatgpt')
      setAlias(profile.label)
      return
    }
    if (profile.capabilities.deepSeek) {
      return
    }
    const preset =
      profile.baseUrl === options.openDesign.base
        ? 'openDesign'
        : profile.baseUrl === options.commandCode.base
          ? 'commandCode'
          : 'custom'
    setProvider(preset)
    knownModels.current.clear()
    setSavedSource(null)
    setCatalog([])
    setAdditional([])
    setFilter('')
    const active = { cancelled: false }
    void isModelCredentialConfigured(profile.baseUrl, profile.id)
      .then((configured) => {
        if (configured && !active.cancelled) {
          setSavedSource(profile)
        }
      })
      .catch(() => {})
    card.current?.scrollIntoView({ block: 'start' })
    setAddress(profile.baseUrl)
    setModel(profile.model)
    setKey('')
    setStatus('')
    setChoice('auto')
    profileId.current = profile.id
    return () => {
      active.cancelled = true
    }
  }, [requestedProfile])
  const entry = options[provider]
  const oauth = provider === 'chatgpt'
  useEffect(() => () => controller.current?.abort(), [])
  useEffect(() => {
    if (!oauth || !inNativeHost()) {
      return
    }
    let live = true
    void isModelCredentialConfigured(options.chatgpt.base, chatgptId)
      .then((yes) => {
        if (live) {
          setConnected(yes)
        }
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [oauth, chatgptId])

  const changeProvider = (next: Provider) => {
    odPair.current = null
    useSettingsDialog.setState({ credentialServiceId: null, credentialBaseUrl: null })
    knownModels.current.clear()
    setProvider(next)
    setManualModel(false)
    setKey('')
    setModel('')
    setAddress(options[next].base)
    setChoice('auto')
    setStatus('')
    setModels([])
    setCatalog([])
    setAdditional([])
    setFilter('')
    setSavedSource(null)
    profileId.current = 'model-' + createId()
  }
  const run = async (action: () => Promise<void>) => {
    if (busy) {
      return
    }
    setBusy(true)
    setStatus('')
    try {
      await action()
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  const listModels = async () => {
    const choices = await invoke<AccountModel[]>('chatgpt_models', { serviceId: chatgptId })
    if (!choices.length) {
      throw new Error(zh ? '账号没有可用模型。' : 'No eligible models on this account.')
    }
    setModels(choices)
    setModel(choices[0].slug)
  }
  const useSavedKey =
    !key.trim() && savedSource && address.trim().replace(/\/+$/, '') === savedSource.baseUrl
  const sendProbe: typeof nativeToolFetch = async (probe) => {
    if (!useSavedKey || !savedSource || !inNativeHost()) {
      return nativeToolFetch(probe)
    }
    const headers = probe.headers ?? {}
    const result = await invoke<{ status: number; contentType: string; body: string }>(
      'model_profile_probe',
      {
        profileId: savedSource.id,
        baseUrl: savedSource.baseUrl,
        url: probe.url,
        method: probe.method,
        auth:
          'x-api-key' in headers ? 'anthropic' : 'x-goog-api-key' in headers ? 'gemini' : 'bearer',
        body: probe.body,
      }
    )
    probe.signal?.throwIfAborted()
    return new Response(result.body || null, {
      status: result.status,
      headers: { 'Content-Type': result.contentType },
    })
  }
  const knownModels = useRef(new Map<string, unknown>())
  const connect = async () => {
    if (provider === 'opencode') {
      closeSettings()
      openWorkbench('research')
      return
    }
    if (provider === 'workbuddy') {
      const abort = new AbortController()
      controller.current = abort
      try {
        const result = await authorizeWorkBuddy(address.trim(), key.trim(), abort.signal)
        const id = profileId.current
        await invoke('model_profile_store_key', {
          baseUrl: result.baseUrl,
          serviceId: id,
          secret: result.token,
        })
        saveModelService({
          baseUrl: result.baseUrl,
          protocol: 'chat-completions',
          id,
          label: 'WorkBuddy Cloud',
          model: 'workbuddy-cloud',
          capabilities: catalogCapabilities(null),
        })
        selectDefaultModelService(id)
        setKey('')
        setStatus(zh ? 'WorkBuddy 云端任务已连接' : 'WorkBuddy cloud connected')
      } finally {
        controller.current = null
      }
      return
    }
    if (oauth) {
      if (!inNativeHost()) {
        throw new Error(
          zh ? '请在 Windows 或 Android 应用中登录。' : 'Sign in from the Windows or Android app.'
        )
      }
      if (!connected || !models.length) {
        if (!connected) {
          await invoke('chatgpt_login', { serviceId: chatgptId })
          setConnected(true)
        }
        await listModels()
        return
      }
      saveModelService({
        id: chatgptId,
        baseUrl: entry.base,
        model,
        label: (alias.trim() || 'ChatGPT · ' + model).slice(0, 100),
        protocol: 'responses',
        capabilities: catalogCapabilities(models.find((m) => m.slug === model)),
      })
      selectDefaultModelService(chatgptId)
    } else {
      const abort = new AbortController()
      controller.current = abort
      const timer = setTimeout(() => abort.abort(), 90000)
      try {
        if (!key.trim() && !useSavedKey) {
          throw new Error(zh ? '请输入 API Key' : 'Enter an API key')
        }
        const names = [...new Set([model.trim(), ...additional].filter(Boolean))]
        const editing = useSettings
          .getState()
          .modelServices.find((profile) => profile.id === profileId.current)
        const replacing = editing && editing.model === names[0]
        const profiles: ModelService[] = []
        for (const [index, modelName] of names.entries()) {
          setStatus(
            (zh ? '正在验证 ' : 'Checking ') + modelName + ' · ' + (index + 1) + '/' + names.length
          )
          const route = await discoverProtocol(
            address,
            modelName,
            key.trim(),
            choice,
            sendProbe,
            abort.signal
          )
          abort.signal.throwIfAborted()
          const bareId = modelName.replace(/^models\//, '')
          if (!knownModels.current.has(bareId) && index === 0) {
            await discoverModels(
              route.baseUrl,
              key.trim(),
              route.protocol,
              sendProbe,
              abort.signal,
              (id, record) => {
                knownModels.current.set(id, record)
              }
            )
              .then(setCatalog)
              .catch(() => {})
          }
          abort.signal.throwIfAborted()
          const declared = catalogCapabilities(
            knownModels.current.get(modelName) ?? knownModels.current.get(bareId)
          )
          const candidates = useSettings
            .getState()
            .modelServices.filter(
              (saved) => saved.baseUrl === route.baseUrl && saved.model === modelName && saved.protocol === route.protocol
            )
          const matching =
            inNativeHost() &&
            candidates.length &&
            (!useSavedKey || savedSource?.baseUrl === route.baseUrl)
              ? await invoke<string[]>('model_profile_matching_ids', {
                  baseUrl: route.baseUrl,
                  candidates: candidates.map((candidate) => candidate.id),
                  secret: useSavedKey ? null : key.trim(),
                  sourceId: useSavedKey ? savedSource?.id : null,
                })
              : []
          const previous =
            index === 0 && replacing && editing.protocol === route.protocol
              ? editing
              : candidates.find((candidate) => matching.includes(candidate.id))
          const capabilities = activeChecks
            ? await measureCapabilities(
                route,
                modelName,
                key.trim(),
                declared,
                sendProbe,
                abort.signal
              )
            : (previous?.capabilities ?? declared)
          const id =
            previous?.id ?? (index === 0 && !editing ? profileId.current : 'model-' + createId())
          const label =
            previous?.label ??
            (entry.name ? entry.name + ' · ' + modelName : modelName).slice(0, 100)
          profiles.push(
            normalizeModelService({
              ...route,
              id,
              model: modelName,
              label,
              capabilities,
              authorization:
                provider === 'openDesign' &&
                (odPair.current?.runtime === key.trim() ||
                  (useSavedKey && savedSource?.authorization === 'subscription'))
                  ? 'subscription'
                  : useSavedKey
                    ? (previous?.authorization ?? savedSource?.authorization ?? 'api')
                    : 'api',
            })
          )
        }
        const savedIds = new Set(useSettings.getState().modelServices.map(({ id }) => id))
        if (savedIds.size + profiles.filter(({ id }) => !savedIds.has(id)).length > 100) {
          throw new Error(
            zh ? '最多保存 100 个模型配置。' : 'At most 100 model profiles can be saved.'
          )
        }
        for (const profile of profiles) {
          const { baseUrl, id } = profile
          await withCredentialUpdate(
            baseUrl,
            async () => {
              if (inNativeHost() && useSavedKey && savedSource) {
                await invoke('model_profile_copy_key', {
                  baseUrl: savedSource.baseUrl,
                  targetBaseUrl: baseUrl,
                  sourceId: savedSource.id,
                  targetId: id,
                })
              } else if (inNativeHost()) {
                await invoke('model_profile_store_key', {
                  baseUrl,
                  secret: key.trim(),
                  serviceId: id,
                })
              }
              if (provider === 'openDesign' && odPair.current?.runtime === key.trim()) {
                await invoke('billing_attach_opendesign', {
                  serviceId: id,
                  baseUrl,
                  control: odPair.current.control,
                })
              }
              if (!useSavedKey) {
                rememberVerifiedKey(baseUrl, key.trim(), id)
              }
              saveModelService(profile)
            },
            id
          )
        }
        const primary = profiles[0]
        if (!primary) {
          return
        }
        selectDefaultModelService(primary.id)
        odPair.current = null
        setKey('')
        setAddress(primary.baseUrl)
        setSavedSource(inNativeHost() ? primary : null)
        profileId.current = primary.id
        setAdditional([])
        setStatus(
          (zh ? '已连接并设为默认 · ' : 'Connected and selected · ') +
            primary.model +
            (profiles.length === 1 ? '' : (zh ? ' · 已保存 ' : ' · Saved ') + profiles.length)
        )
        return
      } finally {
        clearTimeout(timer)
        controller.current = null
      }
    }
    setStatus(zh ? '已连接并设为默认模型。' : 'Connected and selected.')
  }
  const shownModels = catalog.filter((name) =>
    name.toLowerCase().includes(filter.trim().toLowerCase())
  )
  return (
    <div ref={card} className={styles.sCard}>
      <h4 className={styles.sCardTitle}>
        {useSavedKey
          ? zh
            ? '管理模型连接'
            : 'Manage model connection'
          : zh
            ? '添加模型连接'
            : 'Add model connection'}
      </h4>
      <form
        className={styles.sField}
        onSubmit={(e) => {
          e.preventDefault()
          void run(connect)
        }}
      >
        <label className={styles.sFieldLabel}>
          {zh ? '服务' : 'Service'}
          <select
            className={styles.sInput}
            value={provider}
            disabled={busy}
            onChange={(e) => changeProvider(e.target.value as Provider)}
          >
            <option value="custom">{zh ? '自定义 Base URL' : 'Custom base URL'}</option>
            <option value="chatgpt">ChatGPT</option>
            <option value="openDesign">OpenDesign</option>
            <option value="commandCode">Command Code</option>
            <option value="claude">Claude API</option>
            <option value="gemini">Gemini API</option>
            <option value="workbuddy">WorkBuddy Cloud</option>
            <option value="opencode">OpenCode Go</option>
          </select>
        </label>
        {entry.console && (
          <Button
            size="s"
            variant="outlined"
            type="button"
            onClick={() => void run(() => openUrl(entry.console))}
          >
            {oauth
              ? zh
                ? '查看 ChatGPT 用量'
                : 'View ChatGPT usage'
              : zh
                ? '管理套餐 Key 与用量'
                : 'Manage plan keys and usage'}
          </Button>
        )}
        {provider === 'openDesign' && (
          <Button
            type="button"
            size="s"
            variant="outlined"
            className={styles.connectionAction}
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const a = new AbortController()
                controller.current = a
                try {
                  const pair = await openDesignLogin(a.signal, (code) =>
                    setStatus((zh ? '授权码 · ' : 'Authorization code · ') + code)
                  )
                  odPair.current = pair
                  setKey(pair.runtime)
                  setStatus(
                    zh ? '已授权，可读取模型并保存连接。' : 'Authorized. Select a model and save.'
                  )
                } finally {
                  controller.current = null
                }
              })
            }
          >
            {zh ? '使用 OpenDesign 账号授权（含账单）' : 'Authorize OpenDesign with billing access'}
          </Button>
        )}
        {provider === 'commandCode' && (
          <div className={styles.sDesc}>
            {zh
              ? 'GOAT 及以上可用套餐额度；Go 的 API 调用单独扣 credits。'
              : 'GOAT and higher include API allowance. Go API requests use separate credits.'}
          </div>
        )}
        {provider === 'claude' && (
          <p>
            {zh
              ? 'Claude API 独立计费。Claude Pro / Max 个人订阅不支持在此应用授权。'
              : 'Claude API is billed separately. Personal Claude subscriptions cannot authorize this app.'}
          </p>
        )}
        {provider === 'gemini' && (
          <p>
            {zh
              ? '使用 AI Studio API Key。Antigravity 消费者套餐不支持封装进本应用。'
              : 'Uses an AI Studio key. Consumer Antigravity plans do not support this integration.'}
          </p>
        )}
        {provider === 'workbuddy' ? (
          <>
            <p>
              {zh
                ? '需要已获腾讯云端任务权限的 HTTPS 授权服务。'
                : 'Requires a registered HTTPS broker with WorkBuddy cloud task scopes.'}
            </p>
            <label>
              Broker URL
              <input
                type="url"
                required
                value={address}
                onChange={(e) => setAddress(e.target.value)}
              />
            </label>
            <label>
              {zh ? '部署方接入码' : 'Enrollment key'}
              <input
                type="password"
                required
                value={key}
                onChange={(e) => setKey(e.target.value)}
              />
            </label>
          </>
        ) : provider === 'opencode' ? (
          <p>
            {zh
              ? '在科研工作区的 HTML / SVG 编辑预览中使用订阅进行代码修改。'
              : 'Use your subscription to edit code in the research workspace.'}
          </p>
        ) : oauth ? (
          <>
            <label className={styles.sFieldLabel}>
              {zh ? '账号配置' : 'Account profile'}
              <select
                className={styles.sInput}
                value={chatgptId}
                disabled={busy}
                onChange={(e) => {
                  const id = e.target.value === 'new' ? 'model-siwc-' + createId() : e.target.value
                  setChatgptId(id)
                  setAlias(accounts.find((p) => p.id === id)?.label ?? '')
                  setConnected(false)
                  setModels([])
                  setModel('')
                  setStatus('')
                }}
              >
                {!accounts.some((p) => p.id === chatgptId) && (
                  <option value={chatgptId}>{zh ? '当前账号' : 'Current account'}</option>
                )}
                {accounts.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
                <option value="new">{zh ? '添加另一个账号' : 'Add another account'}</option>
              </select>
            </label>
            <label className={styles.sFieldLabel}>
              {zh ? '账号备注' : 'Account label'}
              <input
                maxLength={100}
                className={styles.sInput}
                disabled={busy}
                value={alias}
                onChange={(e) => setAlias(e.target.value)}
              />
            </label>
            <div className={styles.sDesc}>
              {zh
                ? '使用符合条件的 ChatGPT 套餐，授权在这台设备的系统浏览器完成。'
                : 'Authorize an eligible ChatGPT plan in the browser on this device.'}
            </div>
            {models.length > 0 && (
              <label className={styles.sFieldLabel}>
                {zh ? '账号模型' : 'Account model'}
                <select
                  className={styles.sInput}
                  disabled={busy}
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                >
                  {models.map((item) => (
                    <option value={item.slug} key={item.slug}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </>
        ) : (
          <>
            <label className={styles.sFieldLabel}>
              Base URL
              <input
                required
                type="url"
                className={styles.sInput}
                placeholder="https://example.com"
                value={address}
                disabled={busy || provider !== 'custom'}
                onChange={(e) => {
                  setAddress(e.target.value)
                  setCatalog([])
                  setAdditional([])
                  knownModels.current.clear()
                }}
              />
            </label>

            <label className={styles.sFieldLabel}>
              API Key
              <input
                required={!useSavedKey}
                placeholder={
                  savedSource ? (zh ? '已保存，可留空' : 'Saved · leave blank to reuse') : undefined
                }
                id="connection-key"
                className={styles.sInput}
                type="password"
                autoComplete="off"
                disabled={busy}
                value={key}
                onChange={(e) => {
                  setKey(e.target.value)
                  setCatalog([])
                  setAdditional([])
                  knownModels.current.clear()
                }}
              />
            </label>
            <Button
              type="button"
              size="s"
              variant="outlined"
              disabled={busy || (!key.trim() && !useSavedKey) || !address.trim()}
              onClick={() =>
                void run(async () => {
                  const abort = new AbortController()
                  controller.current = abort
                  const timer = setTimeout(() => abort.abort(), 30000)
                  try {
                    knownModels.current.clear()
                    const choices = await discoverModels(
                      address,
                      key.trim(),
                      choice,
                      sendProbe,
                      abort.signal,
                      (id, record) => knownModels.current.set(id, record)
                    )
                    setCatalog(choices)
                    if (!model.trim()) {
                      setModel(choices[0])
                    }
                    setStatus((zh ? '可选模型 · ' : 'Available models · ') + choices.length)
                  } finally {
                    clearTimeout(timer)
                    controller.current = null
                  }
                })
              }
            >
              {zh ? '读取模型列表' : 'Load model list'}
            </Button>
            <div className={styles.modelField}>
              <div className={styles.sRow}>
                <label className={styles.sFieldLabel} htmlFor="connection-model">
                  {zh ? '模型名' : 'Model name'}
                </label>
                <Button
                  type="button"
                  size="s"
                  variant="outlined"
                  disabled={busy}
                  onClick={() => setManualModel(!manualModel)}
                >
                  {manualModel
                    ? zh
                      ? '从列表选择'
                      : 'Choose from list'
                    : zh
                      ? '手动输入'
                      : 'Enter manually'}
                </Button>
              </div>
              {manualModel ? (
                <input
                  id="connection-model"
                  required
                  className={styles.sInput}
                  disabled={busy}
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                />
              ) : (
                <select
                  id="connection-model"
                  required
                  className={styles.sInput}
                  disabled={busy || (!catalog.length && !model)}
                  value={model}
                  onChange={(e) => {
                    setModel(e.target.value)
                    setAdditional((selected) => selected.filter((item) => item !== e.target.value))
                  }}
                >
                  <option value="" disabled>
                    {catalog.length
                      ? zh
                        ? '选择模型'
                        : 'Select a model'
                      : zh
                        ? '先读取模型列表'
                        : 'Load the model list first'}
                  </option>
                  {model && !catalog.includes(model) && <option value={model}>{model}</option>}
                  {catalog.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              )}
            </div>
            {catalog.length > 0 && (
              <details className={styles.batchModels}>
                <summary>{zh ? '搜索或批量添加' : 'Search or add multiple models'}</summary>
                <div className={styles.catalogPanel}>
                  <div className={styles.sRow}>
                    <input
                      className={styles.sInput}
                      type="search"
                      aria-label={zh ? '搜索模型' : 'Search models'}
                      placeholder={zh ? '搜索模型' : 'Search models'}
                      value={filter}
                      onChange={(e) => setFilter(e.target.value)}
                    />
                    <small>
                      {shownModels.length} / {catalog.length}
                    </small>
                  </div>
                  <div
                    className={styles.catalogList}
                    role="group"
                    aria-label={zh ? '模型目录' : 'Model catalog'}
                  >
                    {shownModels.map((name) => (
                      <div className={styles.catalogItem} key={name}>
                        <button
                          type="button"
                          className={styles.catalogName}
                          aria-pressed={model === name}
                          disabled={busy}
                          onClick={() => {
                            setModel(name)
                            setAdditional((selected) => selected.filter((item) => item !== name))
                          }}
                        >
                          {name}
                        </button>
                        {name === model ? (
                          <small>{zh ? '默认' : 'Default'}</small>
                        ) : (
                          <input
                            type="checkbox"
                            aria-label={(zh ? '同时添加 ' : 'Also add ') + name}
                            checked={additional.includes(name)}
                            disabled={busy}
                            onChange={(event) =>
                              setAdditional((selected) =>
                                event.target.checked
                                  ? [...selected, name]
                                  : selected.filter((item) => item !== name)
                              )
                            }
                          />
                        )}
                      </div>
                    ))}
                    {shownModels.length === 0 && (
                      <p className={styles.sDesc}>{zh ? '没有匹配模型' : 'No matching models'}</p>
                    )}
                  </div>
                  {additional.length > 0 && (
                    <small>
                      {zh ? '同时添加 ' : 'Also adding '}
                      {additional.length}
                    </small>
                  )}
                </div>
              </details>
            )}
            <label>
              <input
                type="checkbox"
                checked={activeChecks}
                disabled={busy}
                onChange={(e) => setActiveChecks(e.target.checked)}
              />
              {zh
                ? '额外实测目录未声明的看图、思考和联网能力（最多三次模型请求，可能计费）'
                : 'Test undeclared vision, reasoning and search capabilities (up to three potentially billable requests)'}
            </label>
            <details>
              <summary>
                {zh ? '协议 · 自动识别或手动指定' : 'Protocol · automatic or manual'}
              </summary>
              <select
                aria-label="Protocol"
                className={styles.sInput}
                disabled={busy}
                value={choice}
                onChange={(e) => setChoice(e.target.value as ProtocolChoice)}
              >
                <option value="auto">{zh ? '自动识别' : 'Auto-detect'}</option>
                <option value="chat-completions">Chat Completions</option>
                <option value="responses">Responses</option>
                <option value="anthropic">Anthropic Messages</option>
                <option value="gemini">Gemini</option>
              </select>
            </details>
            <div className={styles.sDesc}>
              {zh
                ? '验证会发送简短测试提问，可能计入服务用量。'
                : 'Verification sends a short test prompt which can count toward usage.'}
            </div>
          </>
        )}
        <Button type="submit" size="s" variant="primary" disabled={busy}>
          {busy
            ? zh
              ? '连接中…'
              : 'Connecting…'
            : provider === 'opencode'
              ? zh
                ? '打开科研工作区'
                : 'Open research workspace'
              : provider === 'workbuddy'
                ? zh
                  ? '登录 WorkBuddy'
                  : 'Sign in with WorkBuddy'
                : oauth && !connected
                  ? zh
                    ? '使用 ChatGPT 登录'
                    : 'Continue with ChatGPT'
                  : oauth && !models.length
                    ? zh
                      ? '读取可用模型'
                      : 'Load available models'
                    : zh
                      ? '连接并设为默认'
                      : 'Connect and select'}
        </Button>
        {oauth && connected && (
          <Button
            type="button"
            size="s"
            variant="outlined"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await invoke('chatgpt_login', { serviceId: chatgptId })
                await listModels()
              })
            }
          >
            {zh ? '重新授权' : 'Authorize again'}
          </Button>
        )}
        {oauth && connected && (
          <Button
            type="button"
            size="s"
            variant="outlined"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await invoke('chatgpt_logout', { serviceId: chatgptId })
                setModels([])
                setConnected(false)
                setModel('')
              })
            }
          >
            {zh ? '断开 ChatGPT' : 'Disconnect ChatGPT'}
          </Button>
        )}
        {status && (
          <div role="status" className={styles.sDesc}>
            {status}
          </div>
        )}
      </form>
    </div>
  )
}
