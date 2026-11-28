import { useEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import { WindowTasks } from './WindowTasks.js'
import { isWindowsHost } from '../../services/windowsPlatform.js'
import { VoiceConversation } from './VoiceConversation.js'
import { MarkupEditor } from '../markdown/MarkupEditor.js'
import { Modal } from '../base/Modal.js'
import { Button } from '../base/Button.js'
import { createId } from '../../utils/id.js'
import { saveLocalBlob } from '../../utils/saveLocalFile.js'
import {
  instructionFor,
  keywordsOf,
  updateWorkbench,
  useWorkbench,
  validateWorkbench,
  type Notebook,
} from '../../services/workbench.js'
import { useModelChoices } from '../../services/modelChoices.js'
import { workbenchText } from '../../services/workbenchModel.js'
import { listModelServices, resolveModelService, useSettings } from '../../services/settings.js'
import { useProjectWorkspace } from '../../services/project/workspace.js'
import { useChatStore } from '../../services/chat/store.js'
import { ensureModelCredential } from '../settings/settingsDialogState.js'
import s from './Workbench.module.css'

type Page = 'prompts' | 'study' | 'research' | 'story'
export const useWorkbenchView = create<{ page: Page | null; coding: boolean }>(() => ({ page: null, coding: false }))
export const openWorkbench = (page: Page, coding = false) => useWorkbenchView.setState({ page, coding })
const empty: Notebook = { scene: '', outline: '', cast: [], lines: [] }
export function WorkbenchModal() {
  const page = useWorkbenchView((s) => s.page)
  const coding = useWorkbenchView((s) => s.coding)
  if (coding) {
    return <MarkupEditor initial="" format="html" initialCodingAssistant onClose={() => useWorkbenchView.setState({ page: null, coding: false })} />
  }
  return page ? <WorkbenchContent key={page} page={page} /> : null
}
function WorkbenchContent({ page }: { page: Page }) {
  const data = useWorkbench((s) => s.data)
  const zh = useSettings((s) => s.locale === 'zh-CN')
  const settings = useSettings()
  const projectState = useProjectWorkspace()
  const session = useChatStore((s) => (s.activeId ? s.sessionCache[s.activeId] : undefined))
  const projectId = session ? session.projectId : projectState.activeProjectId
  const scope = page + '/' + (projectId ?? session?.id ?? 'standalone')
  const book = data.notebooks[scope] ?? empty
  const [voice, setVoice] = useState(false)
  const [markup, setMarkup] = useState(false)
  const [modelId, setModel] = useState(resolveModelService().id)
  const choices = useModelChoices(listModelServices(settings), modelId, zh)
  const [item, setItem] = useState<'skills' | 'characters' | 'world'>(page==='story'?'characters':'skills')
  const [editId, setEditId] = useState('')
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [keywords, setKeywords] = useState('')
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const [assetIds, setAssetIds] = useState<string[]>([])
  const abort = useRef<AbortController | null>(null)
  useEffect(() => () => abort.current?.abort(), [])
  const setBook = (patch: Partial<Notebook>) => {
    const books = useWorkbench.getState().data.notebooks
    updateWorkbench({ notebooks: { ...books, [scope]: { ...(books[scope] ?? empty), ...patch } } })
  }
  const append = (speaker: string, text: string) =>
    setBook({
      lines: [...(useWorkbench.getState().data.notebooks[scope]?.lines ?? []), { speaker, text }],
    })
  const clear = () => {
    setEditId('')
    setName('')
    setDescription('')
    setKeywords('')
  }
  const saveItem = () => {
    const id = editId || createId()
    const core = { id, name: name.trim() }
    const replace = <T extends { id: string }>(items: T[], row: T) =>
      items.some((x) => x.id === id) ? items.map((x) => (x.id === id ? row : x)) : [...items, row]
    if (item === 'skills') {
      updateWorkbench({
        skills: replace(data.skills, { ...core, keywords, instructions: description.trim() }),
      })
    }
    if (item === 'world') {
      updateWorkbench({
        world: replace(data.world, { ...core, keywords, description: description.trim() }),
      })
    }
    if (item === 'characters') {
      updateWorkbench({
        characters: replace(data.characters, { ...core, description: description.trim() }),
      })
    }
    clear()
  }
  const run = async (action: 'answer' | 'outline' | 'cast' | 'scene') => {
    if (abort.current) {
      return
    }
    const service = resolveModelService(modelId)
    if (!(await ensureModelCredential(service.baseUrl, service.id))) {
      return
    }
    const controller = new AbortController()
    abort.current = controller
    setRunning(true)
    setError('')
    const history = book.lines
      .slice(-20)
      .map((l) => l.speaker + ': ' + l.text)
      .join('\n')
    const files = projectState.assets.filter(
      (a) =>
        a.projectId === (projectId ?? null) &&
        (projectId || (session && a.sessionRefs.includes(session.id))) &&
        assetIds.includes(a.id)
    )
    const material = files
      .map((a) => a.name + '\n' + a.chunks.map((c) => c.text).join('\n'))
      .join('\n\n')
      .slice(0, 32000)
    const context = [book.scene, book.outline, history, material].filter(Boolean).join('\n\n')
    const world = data.world
      .filter(
        (w) =>
          !w.keywords.trim() ||
          keywordsOf(w.keywords).some((k) => context.toLowerCase().includes(k))
      )
      .map((w) => w.name + ': ' + w.description)
      .join('\n')
    const request = (rule: string, prompt: string) =>
      workbenchText(
        service,
        instructionFor(book.scene, rule) ?? rule,
        prompt,
        controller.signal,
        setProgress
      )
    try {
      if (action === 'cast') {
        const cast = await request(
          'Choose fitting characters. Return only a JSON array of their exact IDs.',
          JSON.stringify(data.characters) + '\n' + context
        )
        const parsed: unknown = JSON.parse(cast.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, ''))
        if (!Array.isArray(parsed)) {
          throw Error('Invalid cast response')
        }
        const ids = data.characters.filter((c) => parsed.includes(c.id)).map((c) => c.id)
        if (!ids.length) {
          throw Error('No matching character IDs')
        }
        setBook({ cast: ids })
      } else if (action === 'outline') {
        setBook({
          outline: await request(
            '作为故事导演，为指定角色和场景生成可编辑的分幕大纲，遵循用户的语言。',
            context +
              '\n' +
              world +
              '\n' +
              JSON.stringify(data.characters.filter((c) => book.cast.includes(c.id)))
          ),
        })
      } else if (action === 'scene') {
        let transcript = context
        for (const character of data.characters.filter((c) => book.cast.includes(c.id))) {
          controller.signal.throwIfAborted()
          const text = await request(
            '扮演 ' +
              character.name +
              '。只输出这个角色当前的一轮台词和动作。\n' +
              character.description +
              '\n世界设定\n' +
              world,
            transcript
          )
          append(character.name, text)
          transcript += '\n' + character.name + ': ' + text
        }
      } else {
        const rule =
          page === 'research'
            ? '依据所选资料分析方法、证据和未解决问题。标注引用文件名。没有依据时说明。'
            : '以导师身份讲解、出题或批改，以学生指定的目标为准。'
        append(zh ? '我' : 'Me', book.scene)
        append(service.label, await request(rule, context))
      }
    } catch (e) {
      if (!controller.signal.aborted) {
        setError(String(e))
      }
    } finally {
      abort.current = null
      setRunning(false)
      setProgress('')
    }
  }
  const title = {
    prompts: zh ? '指令与技能' : 'Instructions and skills',
    study: zh ? '学习工作区' : 'Study',
    research: zh ? '科研工作区' : 'Research',
    story: zh ? '创作工作室' : 'Story studio',
  }[page]
  return (
    <Modal
      title={title}
      closable
      className={s.modal}
      onClose={() => useWorkbenchView.setState({ page: null })}
    >
      <div className={s.body}>
        <nav className={s.tabs} aria-label={zh ? '工作区' : 'Workspace'}>
          {(['prompts', 'study', 'research', 'story'] as const).map((p, i) => (
            <button key={p} aria-current={p === page ? 'page' : undefined} disabled={running} onClick={() => openWorkbench(p)}>
              {
                (zh
                  ? ['指令与技能', '学习', '科研', '创作']
                  : ['Instructions', 'Study', 'Research', 'Story'])[i]
              }
            </button>
          ))}
        </nav>
        <button className={s.shortcut} onClick={() => setVoice(true)}>{zh ? '连续语音对话' : 'Voice conversation'}</button>
        {voice && <VoiceConversation onClose={() => setVoice(false)} />}
        {page === 'research' && isWindowsHost() && <WindowTasks zh={zh} />}
        {page === 'research' && (
          <button className={s.shortcut} onClick={() => setMarkup(true)}>
            {zh ? 'HTML / SVG 编程与预览' : 'HTML / SVG coding and preview'}
          </button>
        )}
        {markup && <MarkupEditor initial="" format="html" onClose={() => setMarkup(false)} />}
        {page === 'prompts' ? (
          <>
            <label>
              {zh ? '全局系统指令' : 'Global system instructions'}
              <textarea
                value={data.globalInstruction}
                maxLength={32000}
                onChange={(e) => updateWorkbench({ globalInstruction: e.target.value })}
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={data.autoSkills}
                onChange={(e) => updateWorkbench({ autoSkills: e.target.checked })}
              />
              {zh
                ? '按关键词自动选择技能，也可在提问开头输入 /技能名'
                : 'Select skills by keyword, or start a message with /skill'}
            </label>
          </>
        ) : (
          <>
            <label>
              {zh ? '模型' : 'Model'}
              <select value={modelId} disabled={running} onChange={(e) => setModel(e.target.value)}>
                {choices.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {page === 'story'
                ? zh
                  ? '场景与导演指令'
                  : 'Scene and direction'
                : zh
                  ? '问题或学习目标'
                  : 'Question or learning goal'}
              <textarea
                maxLength={32000}
                value={book.scene}
                onChange={(e) => setBook({ scene: e.target.value })}
              />
            </label>
            <details>
              <summary>{zh ? '随本轮发送的资料' : 'Materials for this turn'}</summary>
              {projectState.assets
                .filter(
                  (a) =>
                    a.projectId === (projectId ?? null) &&
                    (projectId || (session && a.sessionRefs.includes(session.id))) &&
                    a.chunks.length > 0
                )
                .map((a) => (
                  <label key={a.id}>
                    <input
                      type="checkbox"
                      checked={assetIds.includes(a.id)}
                      onChange={(e) =>
                        setAssetIds(
                          e.target.checked
                            ? [...assetIds, a.id]
                            : assetIds.filter((i) => i !== a.id)
                        )
                      }
                    />
                    {a.name}
                  </label>
                ))}
            </details>
            {page === 'story' ? (
              <>
                <fieldset>
                  <legend>{zh ? '出场角色' : 'Cast'}</legend>
                  {data.characters.map((c) => (
                    <label key={c.id}>
                      <input
                        type="checkbox"
                        checked={book.cast.includes(c.id)}
                        onChange={(e) =>
                          setBook({
                            cast: e.target.checked
                              ? [...book.cast, c.id]
                              : book.cast.filter((id) => id !== c.id),
                          })
                        }
                      />
                      {c.name}
                    </label>
                  ))}
                </fieldset>
                <label>
                  {zh ? '故事大纲' : 'Outline'}
                  <textarea
                    value={book.outline}
                    maxLength={32000}
                    onChange={(e) => setBook({ outline: e.target.value })}
                  />
                </label>
                <nav>
                  <button
                    disabled={running || !data.characters.length}
                    onClick={() => void run('cast')}
                  >
                    {zh ? 'AI 选角' : 'Choose cast'}
                  </button>
                  <button disabled={running || !book.scene} onClick={() => void run('outline')}>
                    {zh ? '拟大纲' : 'Draft outline'}
                  </button>
                  <button
                    disabled={running || !book.cast.length || !book.scene}
                    onClick={() => void run('scene')}
                  >
                    {zh ? '演出一轮' : 'Play one round'}
                  </button>
                </nav>
              </>
            ) : (
              <Button disabled={running || !book.scene.trim()} onClick={() => void run('answer')}>
                {zh ? '发送' : 'Send'}
              </Button>
            )}
            {running && (
              <button onClick={() => abort.current?.abort()}>{zh ? '停止' : 'Stop'}</button>
            )}
            {book.lines.map((l, i) => (
              <article key={i}>
                <b>{l.speaker}</b>
                <p>{l.text}</p>
              </article>
            ))}
            {progress && <p aria-live="polite">{progress}</p>}
          </>
        )}
        {(page === 'prompts' || page === 'story') && (
          <>
            <select
              aria-label={zh?'资料类型':'Collection type'} value={item}
              onChange={(e) => {
                setItem(e.target.value as typeof item)
                clear()
              }}
            >
              <option value="skills">{zh ? '技能库' : 'Skills'}</option>
              <option value="characters">{zh ? '角色卡' : 'Characters'}</option>
              <option value="world">{zh ? '世界书' : 'World book'}</option>
            </select>
            <div>
              {data[item].map((row) => (
                <button
                  key={row.id}
                  onClick={() => {
                    setEditId(row.id)
                    setName(row.name)
                    setDescription('instructions' in row ? row.instructions : row.description)
                    setKeywords('keywords' in row ? row.keywords : '')
                  }}
                >
                  {row.name}
                </button>
              ))}
            </div>
            <label>
              {zh ? '名称' : 'Name'}
              <input maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            {item !== 'characters' && (
              <label>
                {zh ? '触发关键词（逗号分隔）' : 'Keywords (comma-separated)'}
                <input
                  maxLength={1000}
                  value={keywords}
                  onChange={(e) => setKeywords(e.target.value)}
                />
              </label>
            )}
            <label>
              {zh ? '内容' : 'Content'}
              <textarea
                maxLength={32000}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </label>
            <nav>
              <button disabled={!name.trim() || !description.trim()} onClick={saveItem}>
                {zh ? '保存' : 'Save'}
              </button>
              <button onClick={clear}>{zh ? '新建' : 'New'}</button>
              {editId && (
                <button
                  onClick={() => {
                    updateWorkbench({ [item]: data[item].filter((x) => x.id !== editId) })
                    clear()
                  }}
                >
                  {zh ? '删除' : 'Delete'}
                </button>
              )}
              <button
                onClick={() =>
                  void saveLocalBlob(
                    item + '.json',
                    new Blob([JSON.stringify({ [item]: data[item] }, null, 2)], {
                      type: 'application/json',
                    })
                  )
                }
              >
                {zh ? '导出' : 'Export'}
              </button>
              <label>
                {zh ? '导入' : 'Import'}
                <input
                  type="file"
                  accept=".json"
                  onChange={async (e) => {
                    const f = e.target.files?.[0]
                    if (!f) {
                      return
                    }
                    try {
                      if (f.size > 2 * 1024 * 1024) {
                        throw Error('File too large')
                      }
                      const rows = JSON.parse(await f.text())[item]
                      if (!Array.isArray(rows)) {
                        throw Error('Invalid file')
                      }
                      const merged = new Map(data[item].map((r) => [r.id, r] as const))
                      for (const row of rows) {
                        merged.set(row.id, row)
                      }
                      const incoming = validateWorkbench({ ...data, [item]: [...merged.values()] })
                      updateWorkbench({ [item]: incoming[item] })
                    } catch (err) {
                      setError(String(err))
                    }
                  }}
                />
              </label>
            </nav>
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </Modal>
  )
}
