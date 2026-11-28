import { DeleteWorkspaceItemButton } from './DeleteWorkspaceItemButton.js'
import { prepareAttachmentSelection } from '../../services/chat/inlineAttachments.js'
import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { formatSize } from '../../services/attachments.js'
import { addDraftFiles, getDraft, getDraftKey, queueDraftFiles } from '../../services/chat/drafts.js'
import { getComposerOptions, newChat, useChatStore } from '../../services/chat/store.js'
import type { ReasoningEffort } from '../../services/api/types.js'
import type { TurnPreferences } from '../../services/modelServices.js'
import { formatLocator } from '../../services/project/parsers.js'
import {
  createWorkspaceProject,
  dismissWorkspaceMemory,
  importWorkspaceAsset,
  projectCore,
  proposeWorkspaceMemory,
  readWorkspaceAssetBytes,
  selectActiveProject,
  updateWorkspaceProjectInstruction,
  updateWorkspaceProjectPreferences,
  useProjectWorkspace,
} from '../../services/project/workspace.js'
import { useModelChoices } from '../../services/modelChoices.js'
import { listModelServices, useSettings } from '../../services/settings.js'
import { showToast } from '../base/toastState.js'
import { V2Icon } from '../base/v2Icons.js'
import {
  backToChatView,
  openProjectPage,
  useWorkspaceModals,
} from '../modals/workspaceModalsState.js'
import { openAssetPreview } from '../search/assetPreview.js'
import { ProjectChartAction } from '../chart/ProjectChartAction.js'
import styles from './EditorialPages.module.css'

const badgeForAsset = (name: string, kind: string) => {
  const ext = name.split('.').pop()?.toUpperCase() || kind.toUpperCase()
  const label = ext.slice(0, 4)
  const cls =
    label === 'XLSX' || label === 'CSV'
      ? styles.docBadgeXlsx
      : label === 'MD' || label === 'TXT'
        ? styles.docBadgeMd
        : undefined
  return { label, cls }
}

export const ProjectPage = () => {
  const projectPageId = useWorkspaceModals((state) => state.projectPageId)
  const projects = useProjectWorkspace((state) => state.projects)
  const activeProjectId = useProjectWorkspace((state) => state.activeProjectId)
  const targetId = [projectPageId, activeProjectId, projects[0]?.id].find((id) =>
    id && projects.some((project) => project.id === id)
  ) ?? null
  return <ProjectPageContent key={targetId} targetId={targetId} />
}

const ProjectPageContent = ({ targetId }: { targetId: string | null }) => {
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const settings = useSettings()
  const activeId = useChatStore((state) => state.activeId)
  const sessions = useChatStore((state) => state.sessions)
  const revision = useProjectWorkspace((state) => state.revision)
  void revision

  const project = targetId ? projectCore.getProject(targetId) : null

  const [instructionDraft, setInstructionDraft] = useState(project?.defaultInstruction ?? '')
  const [preferences, setPreferences] = useState<TurnPreferences>(project?.defaultTurnPreferences ?? {})
  const modelChoices = useModelChoices(listModelServices(settings), preferences.modelServiceId, zh)
  const [addingMem, setAddingMem] = useState(false)
  const [memTitle, setMemTitle] = useState('')
  const [memBody, setMemBody] = useState('')
  const [creatingName, setCreatingName] = useState('')
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setInstructionDraft(project?.defaultInstruction ?? '')
  }, [project?.id, project?.defaultInstruction])

  if (!project) {
    return (
      <div className={styles.scroller}>
        <div className={styles.wrap}>
          <button type="button" className={styles.backLink} onClick={backToChatView}>
            <V2Icon name="chev-left" size={15} />
            <span>{zh ? '返回当前对话' : 'Back to chat'}</span>
          </button>
          <div className={styles.sCard}>
            <div className={styles.sCardTitle}>
              <b>{zh ? '还没有项目' : 'No projects yet'}</b>
              <span>{zh ? '创建项目后可严格隔离资料、指令与记忆' : 'Isolate papers, instructions & memory'}</span>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                className={styles.sInput}
                placeholder={zh ? '输入新项目名称，例如「可穿戴传感研究」' : 'Project name…'}
                value={creatingName}
                onChange={(e) => setCreatingName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && creatingName.trim()) {
                    void createWorkspaceProject({ name: creatingName.trim() }).then((p) => {
                      setCreatingName('')
                      openProjectPage(p.id)
                    })
                  }
                }}
              />
              <button
                type="button"
                className={clsx(styles.sBtn, styles.sBtnPrimary)}
                onClick={() => {
                  if (!creatingName.trim()) {return}
                  void createWorkspaceProject({ name: creatingName.trim() }).then((p) => {
                    setCreatingName('')
                    openProjectPage(p.id)
                  })
                }}
              >
                {zh ? '创建项目' : 'Create'}
              </button>
            </div>
          </div>
        </div>
      </div>
    )
  }

  const projectSessions = sessions.filter((s) => s.projectId === project.id)
  const projectAssets = projectCore.listProjectAssets(project.id)
  const projectMemories = projectCore.listMemoriesForProject(project.id, {
    includeGlobal: false,
    includeCandidates: false,
  })

  const handleImportFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) {return}
    const selected = Array.from(files)
    let imported = 0
    const failures: string[] = []
    for (const file of selected) {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer())
        await importWorkspaceAsset({
          projectId: project.id,
          name: file.name,
          mimeType: file.type || 'application/octet-stream',
          bytes,
        })
        imported++
      } catch (err) {
        failures.push(`${file.name} · ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    const result = zh ? `已导入 ${imported}/${selected.length} 份资料` : `Imported ${imported}/${selected.length} files`
    showToast(failures.length ? `${result} · ${failures[0]}` : result)
  }

  const handleAttachAssetToChat = async (assetId: string, name: string, mimeType: string) => {
    const targetId = projectSessions.some((session) => session.id === activeId) ? activeId : null
    const { service } = getComposerOptions(targetId, project.id)
    if (!service.capabilities.attachments) {
      showToast(zh ? '当前模型不支持原件附件。可打开资料并引用摘录。' : 'This model accepts excerpts. Open the file to quote an excerpt.')
      return
    }
    const key = getDraftKey(targetId, project.id)
    try {
      await queueDraftFiles(key, async valid => {
        const bytes = await readWorkspaceAssetBytes(assetId, project.id)
        const file = new File([bytes as BlobPart], name, { type: mimeType || 'application/octet-stream' })
        const checked = await prepareAttachmentSelection([file], getDraft(key).attachments.length, service.capabilities, zh,
          getDraft(key).attachments.reduce((sum, a) => sum + a.file.size, 0))
        if (!valid()) { return }
        if (!checked.files.length) { showToast(checked.problems.join(' · ')); return }
        const err = addDraftFiles(key, checked.files, null, [assetId])
        if (err) {
          showToast(err)
        } else {
          if (!targetId) {
            selectActiveProject(project.id)
            newChat()
          }
          backToChatView()
          showToast(zh ? `已附加「${name}」到项目对话草稿` : `Attached "${name}" to project draft`)
        }
      })
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div className={styles.scroller}>
      <div className={styles.wrap}>
        <button type="button" className={styles.backLink} onClick={backToChatView}>
          <V2Icon name="chev-left" size={15} />
          <span>{zh ? '返回当前对话' : 'Back to chat'}</span>
        </button>

        <div className={styles.projectHero}>
          <div>
            <div className={styles.projectTitleRow}>
              <i className={styles.projDot} />
              <h1 className={styles.pageHeading}>{project.name}</h1>
            </div>
            <div className={styles.projectStats}>
              <span className={styles.sPill}>
                {zh ? `${projectSessions.length} 个会话` : `${projectSessions.length} chats`}
              </span>
              <span className={styles.sPill}>
                {zh ? `${projectAssets.length} 份资料` : `${projectAssets.length} files`}
              </span>
              <span className={clsx(styles.sPill, styles.sPillOk)}>
                {zh
                  ? `${projectMemories.length} 条项目记忆 · 严格隔离`
                  : `${projectMemories.length} memories · isolated`}
              </span>
            </div>
          </div>
          <div className={styles.btnGroup}>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                void handleImportFiles(e.target.files)
                e.target.value = ''
              }}
            />
            <button
              type="button"
              className={styles.sBtn}
              onClick={() => fileInputRef.current?.click()}
            >
              <V2Icon name="upload" size={14} />
              <span>{zh ? '导入本地论文' : 'Import files'}</span>
            </button>
            <button
              type="button"
              className={clsx(styles.sBtn, styles.sBtnPrimary)}
              onClick={() => {
                selectActiveProject(project.id)
                newChat()
                backToChatView()
              }}
            >
              <V2Icon name="edit" size={14} />
              <span>{zh ? '新建项目对话' : 'New project chat'}</span>
            </button>
          </div>
        </div>

        <div className={styles.sCard}>
          <div className={styles.sCardTitle}>
            <b>{zh ? '项目说明（System Context）' : 'Project Instructions (System Context)'}</b>
            <span>
              {zh
                ? '自动注入该项目下所有新建对话，不跨项目共享'
                : 'Inherited by new chats in this project'}
            </span>
          </div>
          <textarea
            className={styles.sTextarea}
            aria-label={zh ? '项目说明' : 'Project instructions'}
            placeholder={
              zh
                ? '例如：聚焦电池供电传感器功耗权衡；回答时优先引用项目资料中的页码与表号。'
                : 'Default system instructions for chats in this project…'
            }
            value={instructionDraft}
            onChange={(e) => setInstructionDraft(e.target.value)}
          />
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 10 }}>
            <button
              type="button"
              className={clsx(styles.sBtn, styles.sBtnSm)}
              onClick={() =>
                void updateWorkspaceProjectInstruction(project.id, instructionDraft).then(() =>
                  showToast(zh ? '已保存项目默认说明' : 'Saved project instructions')
                )
              }
            >
              {zh ? '保存说明' : 'Save instructions'}
            </button>
          </div>
        </div>

        <div className={styles.sCard}>
          <div className={styles.sCardTitle}>
            <b>{zh ? '新对话默认偏好' : 'Defaults for new chats'}</b>
            <span>{zh ? '新建项目对话时继承，发送前可调整单轮设置。' : 'New project chats inherit these settings. Each turn can override them.'}</span>
          </div>
          <div className={styles.sGrid3}>
            <label className={styles.sField}>
              <span>{zh ? '默认聊天模型' : 'Default chat model'}</span>
              <select className={styles.sSelect} value={preferences.modelServiceId ?? ''}
                onChange={(event) => setPreferences({ ...preferences, modelServiceId: event.target.value || undefined })}>
                <option value="">{zh ? '跟随全局' : 'Use app default'}</option>
                {modelChoices.map((service) => <option key={service.id} value={service.id}>{service.label}</option>)}
              </select>
            </label>
            <label className={styles.sField}>
              <span>{zh ? '默认思考强度' : 'Default reasoning effort'}</span>
              <select className={styles.sSelect}
                value={preferences.thinking === false ? 'off' : preferences.reasoningEffort ?? (preferences.thinking ? settings.reasoningEffort : '')}
                onChange={(event) => {
                  const value = event.target.value as ReasoningEffort | 'off' | ''
                  setPreferences({ ...preferences,
                    thinking: value === '' ? undefined : value !== 'off',
                    reasoningEffort: value === 'off' || value === '' ? undefined : value,
                  })
                }}>
                <option value="">{zh ? '跟随全局' : 'Use app default'}</option>
                <option value="off">{zh ? '关闭' : 'Off'}</option>
                <option value="low">{zh ? '低' : 'Low'}</option>
                <option value="high">{zh ? '高' : 'High'}</option>
                <option value="max">{zh ? '最大' : 'Max'}</option>
              </select>
            </label>
            <label className={styles.sField}>
              <span>{zh ? '默认联网' : 'Default web search'}</span>
              <select className={styles.sSelect} value={preferences.search === undefined ? '' : String(preferences.search)}
                onChange={(event) => setPreferences({
                  ...preferences, search: event.target.value ? event.target.value === 'true' : undefined,
                })}>
                <option value="">{zh ? '跟随全局' : 'Use app default'}</option>
                <option value="true">{zh ? '开启' : 'On'}</option>
                <option value="false">{zh ? '关闭' : 'Off'}</option>
              </select>
            </label>
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 10 }}>
            <button type="button" className={clsx(styles.sBtn, styles.sBtnSm)} onClick={async () => {
              try {
                await updateWorkspaceProjectPreferences(project.id, preferences)
                showToast(zh ? '已保存新对话默认偏好' : 'Saved defaults for new chats')
              } catch (error) {
                showToast(error instanceof Error ? error.message : String(error))
              }
            }}>
              {zh ? '保存项目偏好' : 'Save project defaults'}
            </button>
          </div>
        </div>

        <div className={styles.sCard}>
          <div className={styles.sCardTitle}>
            <b>{zh ? '项目资料库' : 'Project Files'}</b>
            <span>
              {zh ? '本地提取文字层、页码与表格坐标，跨模型复用' : 'Local extraction with citations'}
            </span>
          </div>
          <div className={styles.catalogList}>
            {projectAssets.length > 0 ? (
              projectAssets.map((asset) => {
                const badge = badgeForAsset(asset.name, asset.kind)
                const firstChunk = asset.chunks[0]
                return (
                  <div key={asset.id} className={clsx(styles.catalogCard, styles.catalogCardNested)}>
                    <span className={clsx(styles.docBadge, badge.cls)}>{badge.label}</span>
                    <button
                      type="button"
                      className={styles.catalogMain}
                      onClick={() => openAssetPreview(asset)}
                    >
                      <span className={styles.catalogName}>{asset.name}</span>
                      <span className={styles.catalogMeta}>
                        {firstChunk
                          ? formatLocator(firstChunk.locator)
                          : asset.parseNotice || asset.kind.toUpperCase()}{' '}
                        · {formatSize(asset.sizeBytes)}
                      </span>
                    </button>
                    <button
                      type="button"
                      className={styles.cardAction}
                      onClick={() =>
                        void handleAttachAssetToChat(asset.id, asset.name, asset.mimeType)
                      }
                    >
                      {zh ? '引用到对话' : 'Attach'}
                    </button>
                    <ProjectChartAction asset={asset} className={styles.cardAction} />
                    <DeleteWorkspaceItemButton asset={asset} iconOnly className={styles.iconBtn}
                      disabled={projectAssets.some(item => item.sourceAssetId === asset.id)} />
                  </div>
                )
              })
            ) : (
              <p className={styles.pageSub} style={{ margin: '4px 0' }}>
                {zh
                  ? '当前项目尚未导入资料，点击右上角「导入本地论文」即可本地解析。'
                  : 'No files imported yet. Click "Import files" above.'}
              </p>
            )}
          </div>
        </div>

        <div className={styles.sCard}>
          <div className={styles.sCardTitle}>
            <b>{zh ? '项目专属记忆（Markdown）' : 'Project Memory (Markdown)'}</b>
            <button
              type="button"
              className={clsx(styles.sBtn, styles.sBtnSm)}
              onClick={() => setAddingMem((v) => !v)}
            >
              <V2Icon name="plus" size={13} />
              <span>{zh ? '新增项目记忆' : 'Add memory'}</span>
            </button>
          </div>
          {addingMem ? (
            <div style={{ display: 'grid', gap: 8, marginBottom: 12 }}>
              <input
                className={styles.sInput}
                placeholder={zh ? '记忆标题…' : 'Memory title…'}
                value={memTitle}
                onChange={(e) => setMemTitle(e.target.value)}
              />
              <textarea
                className={styles.sTextarea}
                style={{ minHeight: 64 }}
                placeholder={zh ? '填写要长期记住的研究约束或结论（Markdown）…' : 'Markdown content…'}
                value={memBody}
                onChange={(e) => setMemBody(e.target.value)}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                <button
                  type="button"
                  className={clsx(styles.sBtn, styles.sBtnSm)}
                  onClick={() => setAddingMem(false)}
                >
                  {zh ? '取消' : 'Cancel'}
                </button>
                <button
                  type="button"
                  className={clsx(styles.sBtn, styles.sBtnSm, styles.sBtnPrimary)}
                  onClick={() => {
                    if (!memBody.trim()) {return}
                    void proposeWorkspaceMemory({
                      scope: 'project',
                      projectId: project.id,
                      title: memTitle.trim() || (zh ? '项目笔记' : 'Project note'),
                      markdown: memBody.trim(),
                      confirmed: true,
                    }).then(() => {
                      setMemTitle('')
                      setMemBody('')
                      setAddingMem(false)
                      showToast(zh ? '已写入项目记忆' : 'Memory saved')
                    })
                  }}
                >
                  {zh ? '写入记忆' : 'Save'}
                </button>
              </div>
            </div>
          ) : null}

          {projectMemories.length > 0 ? (
            projectMemories.map((m) => (
              <div key={m.id} className={styles.memoryItem}>
                <div>
                  <p>
                    <strong>{m.title}</strong>
                    {m.markdown ? ` — ${m.markdown}` : ''}
                  </p>
                  <small>
                    <span className={styles.sPill} style={{ marginRight: 6 }}>
                      {zh ? '项目记忆' : 'Project'}
                    </span>
                    {new Date(m.updatedAt).toLocaleDateString()}
                  </small>
                </div>
                <button
                  type="button"
                  className={styles.iconBtn}
                  aria-label={zh ? '删除记忆' : 'Delete memory'}
                  onClick={() => void dismissWorkspaceMemory(m.id)}
                >
                  <V2Icon name="trash" size={14} />
                </button>
              </div>
            ))
          ) : (
            <p className={styles.pageSub} style={{ margin: '4px 0' }}>
              {zh
                ? '暂无项目记忆。可点击右上角手动添加，仅在当前项目会话中生效。'
                : 'No project memories yet.'}
            </p>
          )}
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 8 }}>
          <DeleteWorkspaceItemButton project={project} className={clsx(styles.sBtn, styles.sBtnSm, styles.sBtnDanger)}
            onDeleted={backToChatView} />
        </div>
      </div>
    </div>
  )
}
