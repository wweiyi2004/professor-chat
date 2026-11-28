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
  resolveModelService,
  setTurnChoice,
  turnChoiceScope,
  useSettings,
  withCredentialUpdate,
} from '../../services/settings.js'
import { useChatStore } from '../../services/chat/store.js'
import { useProjectWorkspace } from '../../services/project/workspace.js'
import { backToChatView } from '../modals/workspaceModalsState.js'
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
  deepseek: { name: 'DeepSeek', base: '', console: '' },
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

type ProviderDraft = {
  address: string
  key: string
  model: string
  choice: ProtocolChoice
  activeChecks: boolean
  manualModel: boolean
  catalog: string[]
  records: Map<string, unknown>
  filter: string
  additional: string[]
  savedSource: ModelService | null
  profileId: string
  odPair: { runtime: string; control: string } | null
}
const newDraft = (provider: Provider): ProviderDraft => ({
  address: options[provider].base,
  key: '',
  model: '',
  choice: provider === 'claude' ? 'anthropic' : provider === 'gemini' ? 'gemini' : 'auto',
  activeChecks: false,
  manualModel: false,
  catalog: [],
  records: new Map(),
  filter: '',
  additional: [],
  savedSource: null,
  profileId: 'model-' + createId(),
  odPair: null,
})
const apiProviders: Provider[] = ['custom', 'deepseek', 'claude', 'gemini']
const planProviders: Provider[] = ['chatgpt', 'openDesign', 'commandCode', 'opencode', 'workbuddy']

function explainConnectionError(error: unknown, zh: boolean) {
  const message = error instanceof Error ? error.message : String(error)
  if (/AbortError|aborted|cancelled/i.test(message)) {
    return zh ? '已取消本次连接，可以重新尝试。' : 'Connection cancelled. You can try again.'
  }
  if (/HTTP 401|unauthorized|invalid (?:api )?key/i.test(message)) {
    return zh
      ? '服务拒绝了凭据（401）。请检查密钥和服务地址是否匹配。使用账号登录时请重新授权。'
      : 'Credential rejected (401). Check that the key belongs to this endpoint, or sign in again.'
  }
  if (/HTTP 403|access denied/i.test(message)) {
    return zh
      ? '授权被拒绝（403）。请确认账号能使用所选模型，再重新授权或更换密钥。'
      : 'Access denied (403). Check model access, then authorize again or use another key.'
  }
  if (/HTTP 429|rate.limit/i.test(message)) {
    return zh
      ? '请求受限（429）。请检查服务额度，稍后重试。'
      : 'Rate limited (429). Check your allowance and try again later.'
  }
  if (/timed? ?out|timeout|expired/i.test(message)) {
    return zh
      ? '连接或授权已超时。请检查网络后重试。账号授权需要在系统浏览器内完成。'
      : 'Connection or authorization timed out. Check your network and retry. Complete account sign-in in the system browser.'
  }
  if (/fetch|network|connect error|dns|error sending request/i.test(message)) {
    return zh
      ? '无法访问服务。请检查网络、代理和服务地址后重试。'
      : 'Cannot reach the service. Check your network, proxy, and endpoint, then retry.'
  }
  if (/invalid url|API address must|invalid base url/i.test(message)) {
    return zh
      ? '请填写有效的服务地址，例如 https://api.example.com/v1。'
      : 'Enter a service URL, for example https://api.example.com/v1.'
  }
  return message
}

export function ModelConnections() {
  const zh = useSettings((s) => s.locale === 'zh-CN')
  const [provider, setProvider] = useState<Provider>('custom')
  const [draft, setDraft] = useState(() => newDraft('custom'))
  const savedDrafts = useRef(new Map<Provider, ProviderDraft>())
  const patch = (update: Partial<ProviderDraft>) => setDraft((prev) => ({ ...prev, ...update }))
  const {
    address,
    key,
    model,
    activeChecks,
    choice,
    catalog,
    manualModel,
    filter,
    additional,
    savedSource,
    profileId,
    odPair,
  } = draft
  const [chatgptId, setChatgptId] = useState(personal)
  const [alias, setAlias] = useState('')
  const accounts = useSettings((s) => s.modelServices).filter((s) => s.id.startsWith('model-siwc-'))
  const [models, setModels] = useState<AccountModel[]>([])
  const [connected, setConnected] = useState(false)
  const [status, setStatus] = useState('')
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<ModelService | null>(null)
  const profiles = useSettings((state) => state.modelServices)
  useEffect(() => {
    if (result && !profiles.some((item) => item.id === result.id)) {
      setResult(null)
      setStatus('')
    }
    if (savedSource && !profiles.some((item) => item.id === savedSource.id)) {
      patch({ savedSource: null, profileId: 'model-' + createId() })
    }
  }, [profiles, result, savedSource])
  const defaultId = useSettings((state) => resolveModelService(undefined, state).id)
  const [makeDefault, setMakeDefault] = useState(() => {
    const state = useSettings.getState()
    return !state.defaultModelServiceId && !state.credentialConfigured
  })
  const controller = useRef<AbortController | null>(null)
  const card = useRef<HTMLDivElement>(null)
  const requestedProfile = useSettingsDialog((state) => state.credentialServiceId)
  useEffect(() => {
    const profile = useSettings.getState().modelServices.find((p) => p.id === requestedProfile)
    if (!profile) {
      return
    }
    const preset: Provider = profile.id.startsWith('model-siwc-')
      ? 'chatgpt'
      : profile.model === 'workbuddy-cloud'
        ? 'workbuddy'
        : (planProviders
            .concat(apiProviders)
            .find((p) => options[p].base === profile.baseUrl && p !== 'chatgpt') ?? 'custom')
    if (profile.capabilities.deepSeek) {
      return
    }
    controller.current?.abort()
    const active = { cancelled: false }
    setProvider(preset)
    setDraft({
      ...newDraft(preset),
      profileId: profile.id,
      address: preset === 'workbuddy' ? new URL(profile.baseUrl).origin : profile.baseUrl,
      model: profile.model,
      choice: profile.protocol === 'messages' ? 'auto' : profile.protocol,
    })
    setMakeDefault(resolveModelService().id === profile.id)
    setResult(null)
    setFailed(false)
    setStatus('')
    if (preset === 'chatgpt') {
      setChatgptId(profile.id)
      setAlias(profile.label)
      setModels([])
    } else {
      void isModelCredentialConfigured(profile.baseUrl, profile.id)
        .then((configured) => {
          if (configured && !active.cancelled) {
            patch({ savedSource: profile })
          }
        })
        .catch(() => {})
    }
    card.current?.scrollIntoView({ block: 'start' })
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
    if (next === provider || busy) {
      return
    }
    savedDrafts.current.set(provider, draft)
    useSettingsDialog.setState({ credentialServiceId: null, credentialBaseUrl: null })
    setProvider(next)
    const stored = savedDrafts.current.get(next)
    const nextDraft =
      stored?.savedSource && !profiles.some((p) => p.id === stored.savedSource?.id)
        ? newDraft(next)
        : (stored ?? newDraft(next))
    setDraft(nextDraft)
    const state = useSettings.getState()
    setMakeDefault(
      resolveModelService(undefined, state).id === nextDraft.profileId ||
        (!state.defaultModelServiceId && !state.credentialConfigured)
    )
    setStatus('')
    setResult(null)
    setFailed(false)
  }
  const run = async (action: () => Promise<void>) => {
    if (busy) {
      return
    }
    setBusy(true)
    setStatus('')
    setFailed(false)
    setResult(null)
    try {
      await action()
    } catch (e) {
      setFailed(true)
      setStatus(explainConnectionError(e, zh))
    } finally {
      setBusy(false)
    }
  }
  const login = async () => {
    const requestId = createId()
    const abort = new AbortController()
    controller.current = abort
    const cancel = () => {
      void invoke('chatgpt_cancel_login', { requestId }).catch(() => {})
    }
    abort.signal.addEventListener('abort', cancel, { once: true })
    setStatus(
      zh
        ? '请在系统浏览器中完成授权，然后返回应用。'
        : 'Finish authorization in your system browser, then return to the app.'
    )
    try {
      await invoke('chatgpt_login', { serviceId: chatgptId, requestId })
      abort.signal.throwIfAborted()
      setConnected(true)
    } finally {
      abort.signal.removeEventListener('abort', cancel)
      controller.current = null
    }
  }
  const listModels = async () => {
    const choices = await invoke<AccountModel[]>('chatgpt_models', { serviceId: chatgptId })
    if (!choices.length) {
      throw new Error(zh ? '账号没有可用模型。' : 'No eligible models on this account.')
    }
    setModels(choices)
    patch({ model: choices.find((item) => item.slug === model)?.slug ?? choices[0].slug })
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
  const loadCatalog = async (signal: AbortSignal) => {
    const records = new Map<string, unknown>()
    try {
      const names = await discoverModels(
        address,
        key.trim(),
        choice,
        sendProbe,
        signal,
        (id, record) => records.set(id, record)
      )
      signal.throwIfAborted()
      patch({
        catalog: names,
        records,
        model: names.includes(model) ? model : names[0],
        manualModel: false,
      })
      return { names, records }
    } catch (error) {
      if (error instanceof Error && error.message.includes('未找到模型目录')) {
        patch({ manualModel: true })
      }
      throw error
    }
  }
  const saved = (service: ModelService, count = 1) => {
    if (makeDefault) {
      selectDefaultModelService(service.id)
    }
    setResult(service)
    setStatus(
      (makeDefault
        ? zh
          ? '已连接并设为默认'
          : 'Connected and selected'
        : zh
          ? '已保存连接'
          : 'Connection saved') +
        ' · ' +
        service.model +
        (count > 1 ? (zh ? ' · 已保存 ' : ' · Saved ') + count : '')
    )
  }
  const addAnother = () => {
    savedDrafts.current.delete(provider)
    setDraft(newDraft(provider))
    setResult(null)
    setFailed(false)
    setStatus('')
    setMakeDefault(false)
    useSettingsDialog.setState({ credentialServiceId: null, credentialBaseUrl: null })
  }
  const useInChat = (service: ModelService) => {
    const chat = useChatStore.getState()
    const projectId = chat.activeId
      ? chat.sessions.find((item) => item.id === chat.activeId)?.projectId
      : useProjectWorkspace.getState().activeProjectId
    setTurnChoice(turnChoiceScope(chat.activeId, projectId), { modelServiceId: service.id })
    closeSettings()
    backToChatView()
  }
  const connect = async () => {
    if (provider === 'opencode') {
      closeSettings()
      openWorkbench('research', true)
      return
    }
    if (provider === 'deepseek') {
      useSettingsDialog.setState({
        credentialBaseUrl: useSettings.getState().apiBaseUrl,
        credentialServiceId: null,
      })
      card.current?.parentElement
        ?.querySelector<HTMLElement>('[data-builtin-model-settings]')
        ?.scrollIntoView({ block: 'start' })
      return
    }
    if (provider === 'workbuddy') {
      const abort = new AbortController()
      controller.current = abort
      try {
        const result = await authorizeWorkBuddy(address.trim(), key.trim(), abort.signal)
        const id = profileId
        await invoke('model_profile_store_key', {
          baseUrl: result.baseUrl,
          serviceId: id,
          secret: result.token,
        })
        const service = saveModelService({
          authorization: 'subscription',
          baseUrl: result.baseUrl,
          protocol: 'chat-completions',
          id,
          label: 'WorkBuddy Cloud',
          model: 'workbuddy-cloud',
          capabilities: catalogCapabilities(null),
        })
        patch({ key: '' })
        saved(service)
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
          await login()
        }
        await listModels()
        return
      }
      const service = saveModelService({
        authorization: 'subscription',
        id: chatgptId,
        baseUrl: entry.base,
        model,
        label: (alias.trim() || 'ChatGPT · ' + model).slice(0, 100),
        protocol: 'responses',
        capabilities: catalogCapabilities(models.find((m) => m.slug === model)),
      })
      saved(service)
    } else {
      const abort = new AbortController()
      controller.current = abort
      const timer = setTimeout(() => abort.abort(), 90000)
      try {
        if (!key.trim() && !useSavedKey) {
          throw new Error(zh ? '请输入 API Key' : 'Enter an API key')
        }
        let selectedModel = model.trim()
        let known = new Map(draft.records)
        if (!selectedModel) {
          setStatus(zh ? '正在读取可用模型…' : 'Loading available models…')
          const { names, records } = await loadCatalog(abort.signal)
          if (names.length > 1) {
            setStatus(
              zh ? '请选择要连接的模型，再保存。' : 'Choose the model to connect, then save.'
            )
            return
          }
          selectedModel = names[0]
          // Reuse the same catalog for this single-model submission.
          known = records
        }
        const names = [...new Set([selectedModel, ...additional].filter(Boolean))]
        const editing = useSettings
          .getState()
          .modelServices.find((profile) => profile.id === profileId)
        const replacing = editing && requestedProfile === editing.id && editing.model === names[0]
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
          if (!known.has(bareId) && index === 0) {
            await discoverModels(
              route.baseUrl,
              key.trim(),
              route.protocol,
              sendProbe,
              abort.signal,
              (id, record) => {
                known.set(id, record)
              }
            )
              .then((names) => patch({ catalog: names }))
              .catch(() => {})
          }
          abort.signal.throwIfAborted()
          const declared = catalogCapabilities(known.get(modelName) ?? known.get(bareId))
          const candidates = useSettings
            .getState()
            .modelServices.filter(
              (saved) =>
                saved.baseUrl === route.baseUrl &&
                saved.model === modelName &&
                saved.protocol === route.protocol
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
            index === 0 &&
            replacing &&
            editing.protocol === route.protocol &&
            editing.baseUrl === route.baseUrl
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
          const id = previous?.id ?? (index === 0 && !editing ? profileId : 'model-' + createId())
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
                (odPair?.runtime === key.trim() ||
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
              if (provider === 'openDesign' && odPair?.runtime === key.trim()) {
                await invoke('billing_attach_opendesign', {
                  serviceId: id,
                  baseUrl,
                  control: odPair.control,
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
          throw new Error(zh ? '请选择或输入模型名。' : 'Select or enter a model name.')
        }
        patch({
          odPair: null,
          key: '',
          address: primary.baseUrl,
          model: primary.model,
          savedSource: inNativeHost() ? primary : null,
          profileId: primary.id,
          additional: [],
          records: known,
        })
        saved(primary, profiles.length)
        return
      } finally {
        clearTimeout(timer)
        controller.current = null
      }
    }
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
      <div
        className={styles.connectionRoutes}
        role="group"
        aria-label={zh ? '接入方式' : 'Connection method'}
      >
        <button
          type="button"
          disabled={busy}
          aria-pressed={apiProviders.includes(provider)}
          onClick={() => changeProvider('custom')}
        >
          {zh ? '我有 API Key' : 'Use an API key'}
        </button>
        <button
          type="button"
          disabled={busy}
          aria-pressed={planProviders.includes(provider)}
          onClick={() => changeProvider('chatgpt')}
        >
          {zh ? '使用订阅账号' : 'Use a subscription'}
        </button>
      </div>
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
            <optgroup label={zh ? 'API Key' : 'API keys'}>
              {apiProviders.map((p) => (
                <option key={p} value={p}>
                  {p === 'custom' ? (zh ? '自定义 Base URL' : 'Custom base URL') : options[p].name}
                </option>
              ))}
            </optgroup>
            <optgroup label={zh ? '订阅与云服务' : 'Subscriptions and cloud services'}>
              {planProviders.map((p) => (
                <option key={p} value={p}>
                  {p === 'workbuddy' ? 'WorkBuddy Cloud' : options[p].name}
                </option>
              ))}
            </optgroup>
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
              : provider === 'workbuddy'
                ? zh
                  ? '查看部署文档'
                  : 'Deployment guide'
                : provider === 'claude' || provider === 'gemini'
                  ? zh
                    ? '获取 API Key'
                    : 'Get an API key'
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
                  patch({
                    odPair: pair,
                    key: pair.runtime,
                    catalog: [],
                    records: new Map(),
                    model: '',
                    additional: [],
                  })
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
        {provider === 'deepseek' ? (
          <p>
            {zh
              ? '使用内置 DeepSeek 模型，只需验证服务密钥。'
              : 'Verify your key to use the built-in DeepSeek models.'}
          </p>
        ) : provider === 'workbuddy' ? (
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
                onChange={(e) => patch({ address: e.target.value })}
              />
            </label>
            <label>
              {zh ? '部署方接入码' : 'Enrollment key'}
              <input
                type="password"
                required
                value={key}
                onChange={(e) => patch({ key: e.target.value })}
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
                  patch({ model: '' })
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
                  onChange={(e) => patch({ model: e.target.value })}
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
                type="text"
                inputMode="url"
                autoCapitalize="none"
                spellCheck={false}
                className={styles.sInput}
                placeholder="https://example.com"
                value={address}
                disabled={busy || provider !== 'custom'}
                onChange={(e) => {
                  patch({
                    address: e.target.value,
                    records: new Map(),
                    catalog: [],
                    additional: [],
                    model: manualModel ? model : '',
                    savedSource: null,
                  })
                  setStatus('')
                  setResult(null)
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
                  patch({
                    key: e.target.value,
                    records: new Map(),
                    catalog: [],
                    additional: [],
                    model: manualModel ? model : '',
                    odPair: null,
                  })
                  setStatus('')
                  setResult(null)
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
                    const { names: choices } = await loadCatalog(abort.signal)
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
                  onClick={() => patch({ manualModel: !manualModel })}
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
                  onChange={(e) => patch({ model: e.target.value })}
                />
              ) : (
                <select
                  id="connection-model"
                  required
                  className={styles.sInput}
                  disabled={busy || (!catalog.length && !model)}
                  value={model}
                  onChange={(e) => {
                    patch({
                      model: e.target.value,
                      additional: additional.filter((item) => item !== e.target.value),
                    })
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
                      onChange={(e) => patch({ filter: e.target.value })}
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
                            patch({
                              model: name,
                              additional: additional.filter((item) => item !== name),
                            })
                          }}
                        >
                          {name}
                        </button>
                        {name === model ? (
                          <small>{zh ? '当前选择' : 'Selected'}</small>
                        ) : (
                          <input
                            type="checkbox"
                            aria-label={(zh ? '同时添加 ' : 'Also add ') + name}
                            checked={additional.includes(name)}
                            disabled={busy}
                            onChange={(event) =>
                              patch({
                                additional: event.target.checked
                                  ? [...additional, name]
                                  : additional.filter((item) => item !== name),
                              })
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
                onChange={(e) => patch({ activeChecks: e.target.checked })}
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
                onChange={(e) => patch({ choice: e.target.value as ProtocolChoice })}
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
        {provider !== 'opencode' && provider !== 'deepseek' && (
          <label className={styles.connectionDefault}>
            <input
              type="checkbox"
              checked={makeDefault}
              disabled={busy}
              onChange={(event) => setMakeDefault(event.target.checked)}
            />
            {zh ? '设为新对话的默认模型' : 'Use as the default for new chats'}
          </label>
        )}
        <Button type="submit" size="s" variant="primary" disabled={busy}>
          {busy
            ? zh
              ? '连接中…'
              : 'Connecting…'
            : provider === 'deepseek'
              ? zh
                ? '配置内置 DeepSeek'
                : 'Configure built-in DeepSeek'
              : provider === 'opencode'
                ? zh
                  ? '打开 OpenCode Go 编程助手'
                  : 'Open OpenCode Go coding assistant'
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
                      : makeDefault
                        ? zh
                          ? '连接并设为默认'
                          : 'Connect and select'
                        : zh
                          ? '保存连接'
                          : 'Save connection'}
        </Button>
        {oauth && connected && (
          <Button
            type="button"
            size="s"
            variant="outlined"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await login()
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
                patch({ model: '' })
              })
            }
          >
            {zh ? '断开 ChatGPT' : 'Disconnect ChatGPT'}
          </Button>
        )}
        {busy && controller.current && (
          <Button
            type="button"
            size="s"
            variant="outlined"
            onClick={() => controller.current?.abort()}
          >
            {zh ? '取消连接' : 'Cancel connection'}
          </Button>
        )}
        {status && (
          <div role={failed ? 'alert' : 'status'} className={failed ? styles.error : styles.sDesc}>
            {status}
          </div>
        )}
      </form>
      {result && (
        <div className={styles.connectionResult}>
          <strong>{result.model}</strong>
          <span>
            {[
              provider === 'commandCode'
                ? zh
                  ? 'Command Code 账户额度或 credits，依账号套餐计费'
                  : 'Command Code account allowance or credits, depending on your plan'
                : provider === 'workbuddy'
                  ? zh
                    ? '由 WorkBuddy 部署方账号计量'
                    : 'Usage billed to your WorkBuddy deployment'
                  : result.authorization === 'subscription'
                    ? zh
                      ? '使用已授权的服务套餐'
                      : 'Uses your authorized subscription'
                    : zh
                      ? '使用 API 账户额度'
                      : 'Uses API account allowance',
              result.capabilities.attachments
                ? zh
                  ? '可发送文件文字'
                  : 'File text enabled'
                : zh
                  ? '未启用文件输入'
                  : 'File input disabled',
              result.capabilities.vision === undefined
                ? zh
                  ? '图片能力未声明，可勾选额外实测以验证'
                  : 'Image support unreported; enable capability tests to verify'
                : result.capabilities.vision
                  ? zh
                    ? '可发送图片'
                    : 'Image input enabled'
                  : zh
                    ? '未启用图片输入'
                    : 'Image input disabled',
              result.id === defaultId ? (zh ? '新对话默认模型' : 'Default for new chats') : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
          <div className={styles.settingsActions}>
            <Button size="s" onClick={() => useInChat(result)}>
              {zh ? '使用此模型聊天' : 'Chat with this model'}
            </Button>
            <Button size="s" variant="outlined" onClick={addAnother}>
              {zh ? '添加其他连接' : 'Add another connection'}
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
