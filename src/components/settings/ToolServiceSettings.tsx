import { useEffect, useId, useState } from 'react'
import { useSettings } from '../../services/settings.js'
import {
  hasToolVault,
  mcpCredentialStatus,
  saveMcpCredential,
  saveSearchCredential,
  saveToolServices,
  searchCredentialStatus,
  useToolServices,
} from '../../services/tools/runtime.js'
import { Button } from '../base/Button.js'
import styles from './Settings.module.css'

const copy = {
  'zh-CN': {
    heading: '外部搜索与 MCP 文档服务',
    desc: '连接自定义外部检索端点与 JSON-RPC HTTP MCP 服务，用于长文档跨段读取、验证与续做',
    searchUrl: '外部搜索端点 URL',
    searchKey: '搜索服务密钥',
    mcpUrl: 'MCP 服务 URL（JSON-RPC HTTP）',
    mcpKey: 'MCP 服务密钥',
    maxSteps: '任务最大步数',
    maxAttempts: '单步最大重试次数',
    save: '保存工具服务配置',
    saved: '已保存（密钥已存入系统凭据）',
    error: '配置无效，请检查 HTTP(S) URL 与预算数值',
    keyConfigured: '已存入系统凭据',
  },
  'en-US': {
    heading: 'External Search & MCP Services',
    desc: 'Connect custom web search endpoints and JSON-RPC HTTP MCP servers with step/retry budgets',
    searchUrl: 'Search service URL',
    searchKey: 'Search service API key',
    mcpUrl: 'MCP server URL (JSON-RPC HTTP)',
    mcpKey: 'MCP service API key',
    maxSteps: 'Max task steps',
    maxAttempts: 'Max step attempts',
    save: 'Save tool services',
    saved: 'Saved (credentials stored in OS vault)',
    error: 'Invalid URL or budget settings',
    keyConfigured: 'Stored in OS vault',
  },
} as const

export function ToolServiceSettings() {
  const labels = copy[useSettings((s) => s.locale)]
  const config = useToolServices((s) => s.config)
  const [searchEndpoint, setSearchEndpoint] = useState(config.searchEndpoint)
  const [mcpEndpoint, setMcpEndpoint] = useState(config.mcpEndpoint)
  const [maxSteps, setMaxSteps] = useState(String(config.maxSteps))
  const [maxAttempts, setMaxAttempts] = useState(String(config.maxAttempts))
  const [searchKey, setSearchKey] = useState('')
  const [mcpKey, setMcpKey] = useState('')
  const [hasSearchCred, setHasSearchCred] = useState(false)
  const [hasMcpCred, setHasMcpCred] = useState(false)
  const [status, setStatus] = useState<'saved' | 'error' | null>(null)
  const vault = hasToolVault()
  const searchUrlId = useId()
  const mcpUrlId = useId()

  useEffect(() => {
    if (!vault) {return}
    void searchCredentialStatus().then(setHasSearchCred).catch(() => {})
    void mcpCredentialStatus().then(setHasMcpCred).catch(() => {})
  }, [vault])

  const submit = async () => {
    setStatus(null)
    try {
      const saved = saveToolServices({
        searchEndpoint,
        mcpEndpoint,
        maxSteps: Number.parseInt(maxSteps, 10) || 8,
        maxAttempts: Number.parseInt(maxAttempts, 10) || 3,
      })
      setSearchEndpoint(saved.searchEndpoint)
      setMcpEndpoint(saved.mcpEndpoint)
      setMaxSteps(String(saved.maxSteps))
      setMaxAttempts(String(saved.maxAttempts))
      if (vault && searchKey.trim()) {
        await saveSearchCredential(searchKey.trim())
        setSearchKey('')
        setHasSearchCred(true)
      }
      if (vault && mcpKey.trim()) {
        await saveMcpCredential(mcpKey.trim())
        setMcpKey('')
        setHasMcpCred(true)
      }
      setStatus('saved')
    } catch {
      setStatus('error')
    }
  }

  return (
    <div className={styles.sCard}>
      <div className={styles.sCardHead}>
        <div>
          <h4 className={styles.sCardTitle}>{labels.heading}</h4>
          <p className={styles.sCardDesc}>{labels.desc}</p>
        </div>
        <Button variant="outlined" size="s" onClick={() => void submit()}>
          {labels.save}
        </Button>
      </div>

      <div className={styles.sGrid2}>
        <div className={styles.sField}>
          <label className={styles.sFieldLabel} htmlFor={searchUrlId}>
            {labels.searchUrl}
          </label>
          <input
            id={searchUrlId}
            className={`${styles.sInput} ${styles.sInputMono}`}
            type="url"
            value={searchEndpoint}
            placeholder="https://search.example.com/query"
            onChange={(e) => {
              setSearchEndpoint(e.target.value)
              setStatus(null)
            }}
          />
        </div>
        {vault ? (
          <div className={styles.sField}>
            <span className={styles.sFieldLabel}>{labels.searchKey}</span>
            <input
              className={`${styles.sInput} ${styles.sInputMono}`}
              type="password"
              value={searchKey}
              placeholder={
                hasSearchCred ? `${labels.searchKey} (${labels.keyConfigured})` : labels.searchKey
              }
              onChange={(e) => setSearchKey(e.target.value)}
            />
          </div>
        ) : null}
      </div>

      <div className={styles.sGrid2}>
        <div className={styles.sField}>
          <label className={styles.sFieldLabel} htmlFor={mcpUrlId}>
            {labels.mcpUrl}
          </label>
          <input
            id={mcpUrlId}
            className={`${styles.sInput} ${styles.sInputMono}`}
            type="url"
            value={mcpEndpoint}
            placeholder="https://mcp.example.com/rpc"
            onChange={(e) => {
              setMcpEndpoint(e.target.value)
              setStatus(null)
            }}
          />
        </div>
        {vault ? (
          <div className={styles.sField}>
            <span className={styles.sFieldLabel}>{labels.mcpKey}</span>
            <input
              className={`${styles.sInput} ${styles.sInputMono}`}
              type="password"
              value={mcpKey}
              placeholder={
                hasMcpCred ? `${labels.mcpKey} (${labels.keyConfigured})` : labels.mcpKey
              }
              onChange={(e) => setMcpKey(e.target.value)}
            />
          </div>
        ) : null}
      </div>

      <div className={styles.sGrid2}>
        <div className={styles.sField}>
          <span className={styles.sFieldLabel}>{labels.maxSteps}</span>
          <input
            className={styles.sInput}
            type="number"
            min={1}
            max={32}
            aria-label={labels.maxSteps}
            value={maxSteps}
            onChange={(e) => setMaxSteps(e.target.value)}
          />
        </div>
        <div className={styles.sField}>
          <span className={styles.sFieldLabel}>{labels.maxAttempts}</span>
          <input
            className={styles.sInput}
            type="number"
            min={1}
            max={10}
            aria-label={labels.maxAttempts}
            value={maxAttempts}
            onChange={(e) => setMaxAttempts(e.target.value)}
          />
        </div>
      </div>

      {status === 'saved' ? <div className={styles.okText}>{labels.saved}</div> : null}
      {status === 'error' ? <div className={styles.error}>{labels.error}</div> : null}
    </div>
  )
}
