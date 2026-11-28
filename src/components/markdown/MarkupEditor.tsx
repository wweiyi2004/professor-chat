import { useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Modal } from '../base/Modal.js'
import { saveLocalBlob } from '../../utils/saveLocalFile.js'
import { useSettings } from '../../services/settings.js'
import { createId } from '../../utils/id.js'
import s from '../tools/Workbench.module.css'
import styles from './MarkupEditor.module.css'

export function isolatedMarkup(source: string) {
  const template = document.createElement('template')
  template.innerHTML = source
  const doc = template.content
  for (const el of doc.querySelectorAll(
    'script,meta,base,link,iframe,frame,object,embed,form,foreignObject,animate,set,animateTransform,animateMotion'
  )) {
    el.remove()
  }
  for (const el of doc.querySelectorAll('*')) {
    for (const attr of Array.from(el.attributes)) {
      if (/^on|^(?:href|xlink:href|action|srcdoc|target|ping|formaction)$/i.test(attr.name)) { el.removeAttribute(attr.name) }
    }
  }
  const csp = document.createElement('meta')
  csp.httpEquiv = 'Content-Security-Policy'
  csp.content =
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; object-src 'none'"
  return (
    '<!doctype html><html><head>' +
    csp.outerHTML +
    '</head><body>' +
    template.innerHTML +
    '</body></html>'
  )
}
const goBase = 'https://opencode.ai/inference/go/openai/v1'
export function MarkupEditor({
  initial,
  format,
  onClose,
  initialCodingAssistant = false,
}: {
  initial: string
  format: string
  onClose: () => void
  initialCodingAssistant?: boolean
}) {
  const zh = useSettings((s) => s.locale === 'zh-CN')
  const [source, setSource] = useState(initial),
    [proposal, setProposal] = useState(''),
    [prompt, setPrompt] = useState('')
  const [key, setKey] = useState(''),
    [model, setModel] = useState(''),
    [models, setModels] = useState<string[]>([]),
    [busy, setBusy] = useState(false),
    [status, setStatus] = useState('')
  const [session] = useState(createId)
  const [showCode, setShowCode] = useState(initialCodingAssistant)
  const editor = useRef<HTMLTextAreaElement>(null)
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  const previewSource = proposal || source
  const html = useMemo(() => previewSource.trim() ? isolatedMarkup(previewSource) : null, [previewSource])
  const run = async (action: () => Promise<void>) => {
    if (busy) {
      return
    }
    setBusy(true)
    setStatus('')
    try {
      await action()
    } catch (e) {
      if (live.current) {
        setStatus(String(e))
      }
    } finally {
      if (live.current) {
        setBusy(false)
      }
    }
  }
  const catalog = async () => {
    const catalog = await invoke<{ data?: { id: string }[] }>('opencode_editor', {
      operation: 'models',
      key: key.trim() || null,
    })
    const ids = catalog.data?.map((m) => m.id) ?? []
    if (!ids.length) {
      throw Error('Model catalog unavailable')
    }
    if (key.trim()) {
      await invoke('model_profile_store_key', {
        baseUrl: goBase,
        serviceId: 'model-opencode-editor',
        secret: key.trim(),
      })
    }
    setKey('')
    setModels(ids)
    setModel(ids[0])
  }
  return (
    <Modal
      title={zh ? 'HTML / SVG 编辑预览' : 'HTML / SVG editor'}
      closable
      className={s.modal}
      onClose={onClose}
    >
      <div className={s.body}>
        <label>
          {zh ? '源码' : 'Source'}
          <textarea
            ref={editor}
            style={{ minHeight: 140, fontFamily: 'monospace' }}
            value={source}
            maxLength={250000}
            disabled={busy}
            onChange={(e) => {
              setSource(e.target.value)
              setProposal('')
            }}
          />
        </label>
        <figure className={styles.preview}>
          <figcaption>{zh ? '预览' : 'Preview'}</figcaption>
          {html ? (
            <iframe
              className={styles.frame}
              title={zh ? '隔离预览' : 'Isolated preview'}
              sandbox=""
              referrerPolicy="no-referrer"
              srcDoc={html}
            />
          ) : (
            <div className={styles.empty}>
              {zh ? '输入 HTML 或 SVG 即可预览。' : 'Enter HTML or SVG to see a preview.'}
            </div>
          )}
        </figure>
        <nav>
          <button
            onClick={() =>
              void saveLocalBlob(
                'preview.' + (format === 'svg' ? 'svg' : 'html'),
                new Blob([source], { type: format === 'svg' ? 'image/svg+xml' : 'text/html' })
              )
            }
          >
            {zh ? '保存源码' : 'Save source'}
          </button>
          <button onClick={() => setShowCode(!showCode)}>
            OpenCode Go · {zh ? '编程助手' : 'Coding assistant'}
          </button>
        </nav>
        {showCode && (
          <>
            <label>
              OpenCode Go Key
              <input
                type="password"
                autoComplete="off"
                value={key}
                onChange={(e) => setKey(e.target.value)}
              />
            </label>
            <button disabled={busy} onClick={() => void run(catalog)}>
              {zh ? '读取编程模型' : 'Load coding models'}
            </button>
            {models.length > 0 && (
              <>
                <select value={model} onChange={(e) => setModel(e.target.value)}>
                  {models.map((m) => (
                    <option key={m}>{m}</option>
                  ))}
                </select>
                <label>
                  {zh ? '修改要求' : 'Requested code change'}
                  <input value={prompt} onChange={(e) => setPrompt(e.target.value)} />
                </label>
                <button
                  disabled={busy || !prompt.trim()}
                  onClick={() =>
                    void run(async () => {
                      const r = await invoke<{ choices: { message: { content: string } }[] }>(
                        'opencode_editor',
                        { operation: 'edit', session, model, source, instruction: prompt }
                      )
                      const code = r.choices?.[0]?.message.content?.trim()
                      if (!code) {
                        throw Error('No code returned')
                      }
                      setProposal(code.replace(/^```(?:html|svg|xml)?\s*|\s*```$/g, ''))
                    })
                  }
                >
                  {zh ? '生成代码修改' : 'Propose code change'}
                </button>
              </>
            )}
            {proposal && (
              <>
                <textarea readOnly aria-label="Proposed source" value={proposal} />
                <nav>
                  <button
                    onClick={() => {
                      setSource(proposal)
                      setProposal('')
                    }}
                  >
                    {zh ? '采用修改' : 'Apply change'}
                  </button>
                  <button onClick={() => setProposal('')}>{zh ? '放弃修改' : 'Discard'}</button>
                </nav>
              </>
            )}
          </>
        )}
        {status && <p role="alert">{status}</p>}
      </div>
    </Modal>
  )
}
