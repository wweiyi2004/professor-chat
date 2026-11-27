import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { addDraftFiles, getDraftKey } from '../../services/chat/drafts.js'
import { appendImageTurn, captureImageTurnTarget, selectSession, useChatStore } from '../../services/chat/store.js'
import { useImageService } from '../../services/image/config.js'
import type { ImageRecord, ImageScope } from '../../services/image/records.js'
import {
  editImageInWorkspace,
  exportWorkspaceImage,
  generateImageInWorkspace,
  importImageReferenceAsset,
  listWorkspaceImages,
  rerunImageInWorkspace,
} from '../../services/image/runtime.js'
import { selectActiveProject, useProjectWorkspace } from '../../services/project/workspace.js'
import { useSettings } from '../../services/settings.js'
import { createId } from '../../utils/id.js'
import { saveLocalBlob } from '../../utils/saveLocalFile.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { savePromptPreset, usePromptPresets } from '../chatInput/presetStorage.js'
import { backToChatView, closeImageModal, useWorkspaceModals } from '../modals/workspaceModalsState.js'
import styles from '../project/WorkspaceModal.module.css'
import { openSettings } from '../settings/settingsDialogState.js'
import { MaskEditor } from './MaskEditor.js'
import { ImageComparison } from './ImageResult.js'

import { useImageStudioEntry, type StudioEntry } from './imageStudioState.js'

export { openImageStudioForSource } from './imageStudioState.js'

export const ImageStudioModal = () => {
  const open = useWorkspaceModals((state) => state.imageModalOpen)
  const entry = useImageStudioEntry()
  return open ? <ImageStudioContent key={entry ? [entry.assetId, entry.preview].join(':') : 'studio'} entry={entry} /> : null
}
const legacyScope: ImageScope = { projectId: null, sessionId: 'standalone' }

const ImageStudioContent = ({ entry }: { entry: StudioEntry | null }) => {
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const t = useTranslate()
  const config = useImageService((state) => state.config)
  const customPresets = usePromptPresets((state) => state.presets)
  const activeId = useChatStore((state) => state.activeId)
  const sessions = useChatStore((state) => state.sessions)
  const activeSession = sessions.find((session) => session.id === activeId)
  const activeProjectId = useProjectWorkspace((state) => state.activeProjectId)
  const revision = useProjectWorkspace((state) => state.revision)
  const [newSessionId] = useState(createId)
  const [projectId] = useState(() =>
    entry ? entry.projectId : activeSession ? activeSession.projectId ?? null : activeProjectId
  )
  const matchingSession = activeSession && (activeSession.projectId ?? null) === projectId
  const scope: ImageScope = { projectId, sessionId: matchingSession ? activeSession.id : newSessionId }
  const hasDraft = matchingSession || (!activeSession && projectId === activeProjectId)
  const { records, references } = useMemo(() => {
    void revision
    return listWorkspaceImages({ projectId, sessionId: scope.sessionId })
  }, [projectId, scope.sessionId, revision])
  const legacy = projectId === null && !activeSession ? listWorkspaceImages(legacyScope) : null
  const gallery = [...records, ...(legacy?.records ?? [])].sort((a, b) => b.createdAt - a.createdAt)
  const sourceOptions = [
    ...references.map((asset) => ({ id: asset.id, name: asset.name })),
    ...records.map((record) => ({ id: record.assetId, name: record.recipe.prompt })),
    ...(legacy?.references ?? []).map((asset) => ({ id: asset.id, name: asset.name })),
    ...(legacy?.records ?? []).map((record) => ({ id: record.assetId, name: record.recipe.prompt })),
  ]
  const templates = [
    {
      id: 'concept',
      name: zh ? '论文概念示意图' : 'Paper concept illustration',
      text: zh
        ? '绘制主题为……的论文概念示意图。标注主要模块并说明其关系，使用简洁配色。'
        : 'Create a paper concept illustration about …. Label the main components and show their relationships.',
    },
    {
      id: 'cover',
      name: zh ? '演示封面' : 'Presentation cover',
      text: zh
        ? '绘制主题为……的演示封面。突出一个主体，并为标题留出空间。'
        : 'Create a presentation cover about …. Emphasize one subject and leave room for a title.',
    },
    ...customPresets,
  ]
  const [prompt, setPrompt] = useState('')
  const [presetName, setPresetName] = useState('')
  const [size, setSize] = useState('1024x1024')
  const [source, setSource] = useState(entry && !entry.preview ? entry.assetId : '')
  const [count,setCount]=useState(1)
  const [mask,setMask]=useState<Blob|null>(null)
  const [painting,setPainting]=useState(false)
  const [selectedId, setSelectedId] = useState(entry?.preview ? entry.assetId : '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const controller = useRef<AbortController | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  useEffect(() => () => controller.current?.abort(), [])

  const run = async (action: (signal: AbortSignal) => Promise<void>) => {
    if (controller.current) {
      return
    }
    const request = new AbortController()
    controller.current = request
    setBusy(true)
    setError('')
    try {
      await action(request.signal)
    } catch (err) {
      if (!request.signal.aborted) {
        setError(err instanceof Error ? err.message : String(err))
      }
    } finally {
      controller.current = null
      if (!request.signal.aborted) {
        setBusy(false)
      }
    }
  }

  const execute = (action: (target: ImageScope, signal: AbortSignal) => Promise<ImageRecord>, total=1) =>
    void run(async (signal) => {
      const initial = captureImageTurnTarget(projectId,newSessionId)
      for (let index=0;index<total;index++) {
      const target = index===0 ? initial : captureImageTurnTarget(projectId,newSessionId)
      if (target.id!==initial.id) { throw new Error('Conversation changed; batch stopped') }
      const result = await action({ projectId, sessionId: target.id }, signal)
      signal.throwIfAborted()
      await appendImageTurn(target, result.assetId, result.recipe.prompt)
      signal.throwIfAborted()
      setSelectedId(result.assetId)
      if (target.newSession && useChatStore.getState().activeId === target.initialActiveId &&
          useProjectWorkspace.getState().activeProjectId === target.initialProjectId) {
        selectActiveProject(target.projectId)
        selectSession(target.id)
      }
      if (index===total-1 && useChatStore.getState().activeId === target.id) { backToChatView() }
      }
    })

  const selected = gallery.find((record) => record.assetId === selectedId)
  const recordScope = (record: ImageRecord) => record.sessionId === 'standalone' && !record.projectId ? legacyScope : scope

  return (
    <Modal title={zh ? '图像工作室' : 'Image Studio'} closable className={styles.modal} onClose={closeImageModal}>
      <div className={styles.section}>
        {config ? (
          <div className={styles.card}>
            <div className={styles.meta}>
              {config.model}{config.canGenerate ? (zh ? ' · 文生图' : ' · Generate') : ''}
                          {config.canEdit ? (zh ? ' · 参考图修改' : ' · Edit') : ''}
            </div>
            <div className={styles.row}>
              <select
                className={styles.select}
                aria-label={zh ? '图像提示词预设' : 'Image prompt preset'}
                value=""
                disabled={busy}
                onChange={(event) => {
                  const selected = templates.find((preset) => preset.id === event.target.value)
                  if (selected) {setPrompt(selected.text)}
                }}
              >
                <option value="">{zh ? '选择提示词预设' : 'Choose a prompt preset'}</option>
                {templates.map((preset) => <option key={preset.id} value={preset.id}>{preset.name}</option>)}
              </select>
            </div>
            <textarea
              className={styles.textarea}
              aria-label={zh ? '画面描述或修改要求' : 'Image prompt or edit instructions'}
              placeholder={zh ? '画面描述或修改要求' : 'Image prompt or edit instructions'}
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
            />
            <div className={styles.row}>
              <input
                className={styles.input}
                aria-label={zh ? '新预设名称' : 'New preset name'}
                placeholder={zh ? '新预设名称' : 'New preset name'}
                value={presetName}
                onChange={(event) => setPresetName(event.target.value)}
              />
              <Button variant="outlined" size="s" disabled={!presetName.trim() || !prompt.trim()} onClick={() => {
                if (savePromptPreset(undefined, presetName, prompt)) {
                  setPresetName('')
                } else {
                  setError(zh ? '预设保存失败' : 'Could not save the preset')
                }
              }}>
                {zh ? '保存为预设' : 'Save as preset'}
              </Button>
            </div>
            <div className={styles.row}>
              <select aria-label={zh ? '尺寸' : 'Size'} className={styles.select} value={size} onChange={(event) => setSize(event.target.value)}>
                {['1024x1024', '1024x1536', '1536x1024', 'auto'].map((value) => <option key={value}>{value}</option>)}
              </select>
              {config.canGenerate && <label>{zh?'生成张数':'Image count'} <input type="number" min={1} max={12} value={count} disabled={busy} onChange={e=>setCount(Math.max(1,Math.min(12,Math.floor(+e.target.value)||1)))}/></label>}
              {config.canGenerate ? (
                <Button variant="primary" size="m" disabled={busy || !prompt.trim()} onClick={() =>
                  execute((target, signal) => generateImageInWorkspace({ scope: target, prompt, size, signal }),count)
                }>
                  {zh ? '生成图片' : 'Generate image'}
                </Button>
              ) : null}
            </div>
            {config.canEdit ? (
              <div className={styles.row}>
                <Button variant="outlined" size="s" disabled={busy} onClick={() => fileInput.current?.click()}>
                  {zh ? '导入参考图' : 'Import reference'}
                </Button>
                <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(event) => {
                  const file = event.target.files?.[0]
                  event.target.value = ''
                  if (file) {
                    void run(async (signal) => {
                      const asset = await importImageReferenceAsset({ scope, file })
                      signal.throwIfAborted()
                      setSource(asset.id);setMask(null);setPainting(false)
                    })
                  }
                }} />
                <select aria-label={zh ? '参考图' : 'Reference image'} className={styles.select} value={source} onChange={(event) => {setSource(event.target.value);setMask(null);setPainting(false)}}>
                  <option value="">{zh ? '选择参考图' : 'Select a reference'}</option>
                  {sourceOptions.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
                <Button variant="outlined" size="m" disabled={busy || !prompt.trim() || (painting && !mask) || !sourceOptions.some((item) => item.id === source)}
                  onClick={() => execute(async (target, signal) => editImageInWorkspace({
                    maskAssetId: mask && painting ? (await importImageReferenceAsset({scope:target,file:new File([mask],'mask.png',{type:'image/png'})})).id : undefined,
                    scope: target, sourceAssetId: source, prompt, size, signal,
                    legacySource: legacy !== null && !references.some((asset) => asset.id === source) &&
                      !records.some((record) => record.assetId === source),
                  }))}
                >
                  {zh ? '基于此图修改' : 'Edit this image'}
                </Button>
                {source&&<label><input type="checkbox" checked={painting} onChange={e=>{setPainting(e.target.checked);setMask(null)}}/>{zh?'局部涂抹':'Paint a mask'}</label>}
                {source && painting && <span role="status">{mask ? (zh?'蒙版已就绪':'Mask ready') : (zh?'在参考图上涂抹后即可修改':'Paint on the reference to enable editing')}</span>}
                {source&&painting&&<MaskEditor key={source} id={source} scope={legacy && !references.some(a=>a.id===source) && !records.some(a=>a.assetId===source)?legacyScope:scope} zh={zh} onMask={setMask}/>}
              </div>
            ) : null}
          </div>
        ) : (
          <div className={styles.card}>
            <span>{zh ? '尚未配置图像服务' : 'Image service is not configured'}</span>
            <Button variant="outlined" size="s" onClick={() => {
              closeImageModal()
              openSettings('models')
            }}>
              {zh ? '打开模型设置' : 'Open model settings'}
            </Button>
          </div>
        )}

        {busy ? <div role="status">{zh ? '处理中…' : 'Working…'}</div> : null}
        {error ? <div className={styles.errorText} role="alert">{error}</div> : null}
        {selected ? <ImageComparison key={selected.assetId} scope={recordScope(selected)} record={selected} /> : null}
        <div className={styles.list}>
          {gallery.length === 0 ? <div className={styles.meta}>{zh ? '暂无图像素材' : 'No image assets yet'}</div> : null}
          {gallery.map((record) => {
            const canRerun = config?.id === record.recipe.serviceId &&
              (record.recipe.operation === 'edit' ? config.canEdit : config.canGenerate)
            const origin = sessions.some((session) =>
              session.id === record.sessionId && (session.projectId ?? null) === record.projectId
            )
            return (
              <div key={record.assetId} className={styles.card}>
                <div className={styles.cardTitle}>{record.recipe.prompt}</div>
                <div className={styles.meta}>{record.recipe.model} · {record.details.width} × {record.details.height}</div>
                <div className={styles.row}>
                  <Button variant="outlined" size="s" onClick={() => setSelectedId(record.assetId)}>
                    {zh ? '查看原图与结果' : 'View original and result'}
                  </Button>
                  <Button variant="outlined" size="s" disabled={busy} onClick={() => void run(async (signal) => {
                    const result = await exportWorkspaceImage(recordScope(record), record, signal)
                    signal.throwIfAborted()
                    await saveLocalBlob(result.name, result.blob)
                  })}>
                    {zh ? '保存到本机' : 'Save to device'}
                  </Button>
                  {hasDraft ? (
                    <Button variant="outlined" size="s" disabled={busy} onClick={() => void run(async (signal) => {
                      const result = await exportWorkspaceImage(recordScope(record), record, signal)
                      signal.throwIfAborted()
                      if (useChatStore.getState().activeId !== activeId ||
                          (!activeId && useProjectWorkspace.getState().activeProjectId !== projectId)) {
                        throw new Error(zh ? '当前对话已更改' : 'The current conversation changed')
                      }
                      const failure = addDraftFiles(
                        getDraftKey(activeId, projectId),
                        [new File([result.blob], result.name, { type: result.blob.type })],
                        null,
                        recordScope(record) === legacyScope ? undefined : [record.assetId]
                      )
                      if (failure) {throw new Error(t(failure.key, failure.params))}
                      backToChatView()
                      closeImageModal()
                    })}>
                      {zh ? '加入当前对话' : 'Attach to current chat'}
                    </Button>
                  ) : null}
                  {canRerun ? (
                    <Button variant="outlined" size="s" disabled={busy} onClick={() =>
                      execute((target, signal) => rerunImageInWorkspace({
                        scope: target, record, signal, previousScope: recordScope(record),
                      }))
                    }>
                      {zh ? '按原参数再生成' : 'Rerun with original settings'}
                    </Button>
                  ) : null}
                  {origin ? (
                    <Button variant="outlined" size="s" disabled={busy} onClick={() => {
                      selectActiveProject(record.projectId)
                      selectSession(record.sessionId)
                      backToChatView()
                      closeImageModal()
                    }}>
                      {zh ? '打开原对话' : 'Open original chat'}
                    </Button>
                  ) : null}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </Modal>
  )
}
