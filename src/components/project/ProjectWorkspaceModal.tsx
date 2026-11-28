import clsx from 'clsx'
import { useEffect, useMemo, useRef, useState } from 'react'
import { formatLocatorLabel } from '../../services/project/parsers.js'
import { exportBranchToMarkdown, buildAssetCitationRefs } from '../../services/project/export.js'
import {
  confirmWorkspaceMemory,
  createWorkspaceProject,
  dismissWorkspaceMemory,
  importWorkspaceAsset,
  planProjectTurnContext,
  projectCore,
  proposeWorkspaceMemory,
  readWorkspaceAssetBytes,
  runWorkspaceSearch,
  selectActiveProject,
  setContextBudgetTokens,
  updateWorkspaceProjectInstruction,
  useProjectWorkspace,
} from '../../services/project/workspace.js'
import type { MemoryScope, ProjectAsset } from '../../services/project/types.js'
import { addDraftAssetReference, addDraftChunkReference, addDraftFiles, getDraftKey } from '../../services/chat/drafts.js'
import { loadSession } from '../../services/chat/db.js'
import { selectSession, useChatStore } from '../../services/chat/store.js'
import type { Session } from '../../services/chat/types.js'
import { useSettings } from '../../services/settings.js'
import { saveLocalBlob, shareOrCopyText } from '../../utils/saveLocalFile.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { DeleteWorkspaceItemButton } from './DeleteWorkspaceItemButton.js'
import { useTurnIndicator } from '../messages/TurnNavigator.js'
import { buildReplyView } from '../../services/chat/view.js'
import { buildSessionOutline } from '../../services/project/search.js'
import { openAssetPreview } from '../search/assetPreview.js'
import {
  closeProjectModal,
  openLibraryPage,
  openProjectModal,
  requestScrollToMessage,
  useWorkspaceModals,
  type ProjectModalTab,
} from '../modals/workspaceModalsState.js'
import styles from './WorkspaceModal.module.css'

const copy = {
  'zh-CN': {
    title: '项目资料与工作区',
    tabProjects: '项目',
    tabAssets: '素材库',
    tabMemories: '记忆与预算',
    tabSearch: '检索',
    tabOutline: '大纲',
    tabExport: '导出/分享',
    standalone: '独立会话（无项目）',
    projectName: '新项目名称',
    defaultInstruction: '项目默认指令（新建项目会话自动继承）',
    createProject: '创建项目',
    updateInstruction: '保存默认指令',
    useProject: '设为当前项目',
    activeBadge: '当前',
    deleteProject: '删除',
    uploadAsset: '导入资料 (PDF/Office/MD/文本/图片)',
    scopeNote: '当前作用域：',
    citeToDraft: '引用页码/摘录到提问',
    attachToDraft: '附加到草稿',
    saveAsset: '导出原件',
    memoryScopeProject: '当前项目记忆',
    memoryScopeGlobal: '全局记忆',
    memoryTitle: '记忆标题',
    memoryBody: 'Markdown 记忆内容',
    addMemory: '添加并确认记忆',
    budgetLabel: '上下文预算上限（Tokens）',
    budgetSave: '应用预算',
    searchPlaceholder: '搜索会话消息、解析片段与记忆...',
    searchAll: '全部工作区',
    searchScoped: '仅当前作用域',
    searchRun: '检索',
    noSession: '请先打开一个会话。',
    exportBranchMd: '导出当前分支 (.md)',
    copyBranchMd: '分享/复制 Markdown',
    noResults: '暂无内容',
  },
  'en-US': {
    title: 'Projects & Workspace',
    tabProjects: 'Projects',
    tabAssets: 'Assets',
    tabMemories: 'Memory & Budget',
    tabSearch: 'Search',
    tabOutline: 'Outline',
    tabExport: 'Export / Share',
    standalone: 'Standalone (No project)',
    projectName: 'New project name',
    defaultInstruction: 'Project default instruction (inherited by new project sessions)',
    createProject: 'Create project',
    updateInstruction: 'Save default instruction',
    useProject: 'Set active',
    activeBadge: 'Active',
    deleteProject: 'Delete',
    uploadAsset: 'Import document / asset (PDF/Office/MD/TXT/Image)',
    scopeNote: 'Current scope: ',
    citeToDraft: 'Cite into draft',
    attachToDraft: 'Attach to draft',
    saveAsset: 'Export file',
    memoryScopeProject: 'Project memory',
    memoryScopeGlobal: 'Global memory',
    memoryTitle: 'Memory title',
    memoryBody: 'Confirmed Markdown memory',
    addMemory: 'Save confirmed memory',
    budgetLabel: 'Context token budget',
    budgetSave: 'Apply budget',
    searchPlaceholder: 'Search messages, parsed pages, and memories...',
    searchAll: 'All workspace',
    searchScoped: 'Current scope only',
    searchRun: 'Search',
    noSession: 'Open a conversation first.',
    exportBranchMd: 'Export branch (.md)',
    copyBranchMd: 'Share / Copy Markdown',
    noResults: 'No items yet',
  },
} as const

export const ProjectWorkspaceModal = () => {
  const tab = useWorkspaceModals((s) => s.projectTab)
  const locale = useSettings((s) => s.locale)
  const activeId = useChatStore((s) => s.activeId)
  const sessionProjectId = useChatStore((s) =>
    s.sessions.find((session) => session.id === s.activeId)?.projectId ?? null
  )
  const activeProjectId = useProjectWorkspace((s) => s.activeProjectId)
  const scopeProjectId = activeId ? sessionProjectId : activeProjectId
  if (!tab) {
    return null
  }
  return <ProjectWorkspaceContent key={JSON.stringify([activeId, scopeProjectId])} tab={tab} labels={copy[locale]} scopeProjectId={scopeProjectId} />
}

const ProjectWorkspaceContent = ({
  tab,
  labels,
  scopeProjectId,
}: {
  tab: ProjectModalTab
  labels: (typeof copy)['zh-CN'] | (typeof copy)['en-US']
  scopeProjectId: string | null
}) => {
  const activeProjectId = useProjectWorkspace((s) => s.activeProjectId)
  const projects = useProjectWorkspace((s) => s.projects)
  const assetsRevision = useProjectWorkspace((s) => s.revision)
  const budgetTokens = useProjectWorkspace((s) => s.contextBudgetTokens)
  const activeId = useChatStore((s) => s.activeId)
  const session = useChatStore((s) =>
    s.activeId !== null && Object.hasOwn(s.sessionCache, s.activeId)
      ? s.sessionCache[s.activeId]
      : undefined
  )
  const summaries = useChatStore((s) => s.sessions)
  const scopeProject = scopeProjectId ? projectCore.getProject(scopeProjectId) : null
  const draftKey = getDraftKey(activeId, scopeProjectId)

  const [newName, setNewName] = useState('')
  const [newInstr, setNewInstr] = useState('')
  const [editInstr, setEditInstr] = useState(scopeProject?.defaultInstruction ?? '')
  const [memScope, setMemScope] = useState<MemoryScope>(scopeProjectId ? 'project' : 'global')
  const [memTitle, setMemTitle] = useState('')
  const [memBody, setMemBody] = useState('')
  const [budgetDraft, setBudgetDraft] = useState(String(budgetTokens))
  const [searchQuery, setSearchQuery] = useState('')
  const [outlineQuery, setOutlineQuery] = useState('')
  const [expandedTurn, setExpandedTurn] = useState<number | null>()
  const currentTurn = useTurnIndicator((p) => p.sessionId === activeId ? p.turn : 0)
  const zh = labels === copy['zh-CN']
  const [searchAll, setSearchAll] = useState(false)
  const [searchSessions, setSearchSessions] = useState<Session[]>([])
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setEditInstr(scopeProject?.defaultInstruction ?? '')
  }, [scopeProject?.id, scopeProject?.defaultInstruction])

  useEffect(() => {
    setBudgetDraft(String(budgetTokens))
  }, [budgetTokens])

  useEffect(() => {
    if (tab !== 'search') {
      return
    }
    let active = true
    void Promise.all(
      summaries.map(async (item) => {
        const cached = useChatStore.getState().sessionCache[item.id]
        return cached ?? (await loadSession(item.id))
      })
    ).then((loaded) => {
      if (active) {
        setSearchSessions(loaded.filter((item): item is Session => Boolean(item)))
      }
    })
    return () => {
      active = false
    }
  }, [tab, summaries])

  const scopedAssets = useMemo(() => {
    void assetsRevision
    return projectCore
      .listProjectAssets(scopeProjectId)
      .filter((asset) => scopeProjectId !== null || asset.sessionRefs.length === 0 || (activeId !== null && asset.sessionRefs.includes(activeId)))
  }, [assetsRevision, scopeProjectId, activeId])

  const visibleMemories = useMemo(() => {
    void assetsRevision
    return projectCore.listMemoriesForProject(scopeProjectId, {
      includeGlobal: true,
      includeCandidates: true,
    })
  }, [assetsRevision, scopeProjectId])

  const searchHits = useMemo(() => {
    void assetsRevision
    if (!searchQuery.trim()) {
      return []
    }
    return runWorkspaceSearch({
      query: searchQuery,
      sessions: searchSessions,
      scopeProjectId: searchAll ? undefined : scopeProjectId,
      scopeSessionId: searchAll ? undefined : activeId,
    })
  }, [assetsRevision, searchQuery, searchSessions, searchAll, scopeProjectId, activeId])

  const budgetPlan = useMemo(() => {
    void assetsRevision
    if (tab !== 'memories' || !session) {
      return null
    }
    return planProjectTurnContext({
      session,
      effectiveInstruction: session.systemInstruction,
      currentUserPrompt: searchQuery.trim() || 'summary',
    })
  }, [assetsRevision, session, searchQuery, tab])

  const outline = useMemo(() => tab === 'outline' && session
    ? buildSessionOutline(session, (reply) => buildReplyView(reply, reply.status === 'streaming').answer?.markdown ?? '')
    : [], [session, tab])
  const term = outlineQuery.trim().toLocaleLowerCase()
  const visibleOutline = outline.map((node, index) => ({ node, turn: index + 1 })).filter(({ node, turn }) =>
    !term || term === String(turn) || (node.title + ' ' + node.children.map((child) => child.title).join(' ')).toLocaleLowerCase().includes(term))

  const branchMarkdown = useMemo(() => {
    void assetsRevision
    if (tab !== 'export' || !session) {
      return ''
    }
    return exportBranchToMarkdown(session, {
      projectName: scopeProject?.name,
      effectiveInstruction: session.systemInstruction,
      assets: scopedAssets,
      includeMetadata: true,
    })
  }, [assetsRevision, session, scopeProject?.name, scopedAssets, tab])

  const handleImportFiles = async (files: File[]) => {
    for (const file of files) {
      const bytes = new Uint8Array(await file.arrayBuffer())
      await importWorkspaceAsset({
        projectId: scopeProjectId,
        sessionId: activeId ?? undefined,
        name: file.name,
        mimeType: file.type || 'application/octet-stream',
        bytes,
      })
    }
    showToast(scopeProject ? `${scopeProject.name}: +${files.length}` : `+${files.length}`)
  }

  const citeAssetChunk = (asset: ProjectAsset, chunkIndex: number) => {
    const chunk = asset.chunks.find((c) => c.chunkIndex === chunkIndex) ?? asset.chunks[0]
    if (!chunk) {
      addDraftAssetReference(draftKey, asset.id, `[${asset.name}]`)
      closeProjectModal()
      return
    }
    const label = formatLocatorLabel(asset.name, chunk.locator)
    addDraftChunkReference(draftKey, asset.id, chunk.id, `[${label}]`)
    closeProjectModal()
  }

  const attachAssetToChat = async (asset: ProjectAsset) => {
    const bytes = await readWorkspaceAssetBytes(asset.id, scopeProjectId)
    const file = new File([bytes as BlobPart], asset.name, {
      type: asset.mimeType || 'application/octet-stream',
    })
    const err = addDraftFiles(draftKey, [file], null, [asset.id])
    if (err) {
      showToast(err)
      return
    }
    closeProjectModal()
  }

  const tabs: Array<{ id: ProjectModalTab; label: string }> = [
    { id: 'projects', label: labels.tabProjects },
    { id: 'assets', label: labels.tabAssets },
    { id: 'memories', label: labels.tabMemories },
    { id: 'search', label: labels.tabSearch },
    { id: 'outline', label: labels.tabOutline },
    { id: 'export', label: labels.tabExport },
  ]

  return (
    <Modal title={tab === 'outline' ? (zh ? '对话大纲' : 'Conversation outline') : labels.title} closable className={styles.modal} onClose={closeProjectModal}>
      {tab !== 'outline' && <div role="tablist" className={styles.tabs}>
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={clsx(styles.tab, tab === item.id && styles.tabActive)}
            onClick={() => openProjectModal(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>}

      {tab === 'projects' ? (
        <div className={styles.section}>
          <div className={styles.card}>
            <div className={styles.cardTitle}>{labels.createProject}</div>
            <input
              className={styles.input}
              placeholder={labels.projectName}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
            />
            <textarea
              className={styles.textarea}
              placeholder={labels.defaultInstruction}
              value={newInstr}
              onChange={(e) => setNewInstr(e.target.value)}
            />
            <div className={styles.row}>
              <Button
                variant="primary"
                size="m"
                disabled={!newName.trim()}
                onClick={async () => {
                  await createWorkspaceProject({
                    name: newName,
                    defaultInstruction: newInstr,
                  })
                  setNewName('')
                  setNewInstr('')
                }}
              >
                {labels.createProject}
              </Button>
              <Button
                variant="outlined"
                size="m"
                onClick={() => selectActiveProject(null)}
              >
                {labels.standalone}
              </Button>
            </div>
          </div>

          <div className={styles.list}>
            {projects.map((proj) => {
              const active = proj.id === activeProjectId
              return (
                <div key={proj.id} className={clsx(styles.card, active && styles.cardActive)}>
                  <div className={styles.cardHeader}>
                    <div className={styles.cardTitle}>
                      {proj.name} {active ? `(${labels.activeBadge})` : ''}
                    </div>
                    <div className={styles.row}>
                      {!active ? (
                        <Button
                          variant="outlined"
                          size="s"
                          onClick={() => selectActiveProject(proj.id)}
                        >
                          {labels.useProject}
                        </Button>
                      ) : null}
                      <DeleteWorkspaceItemButton project={proj} />
                    </div>
                  </div>
                  <div className={styles.meta}>
                    {proj.defaultInstruction || '-'}
                  </div>
                </div>
              )
            })}
          </div>

          {scopeProject ? (
            <div className={styles.card}>
              <div className={styles.cardTitle}>{scopeProject.name} · {labels.defaultInstruction}</div>
              <textarea
                className={styles.textarea}
                value={editInstr}
                onChange={(e) => setEditInstr(e.target.value)}
              />
              <div>
                <Button
                  variant="outlined"
                  size="s"
                  onClick={async () => {
                    await updateWorkspaceProjectInstruction(scopeProject.id, editInstr)
                    showToast('OK')
                  }}
                >
                  {labels.updateInstruction}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {tab === 'assets' ? (
        <div className={styles.section}>
          <div className={styles.row}>
            <span className={styles.meta}>
              {labels.scopeNote}
              {scopeProject ? scopeProject.name : labels.standalone}
            </span>
            <Button variant="outlined" size="m" onClick={() => fileRef.current?.click()}>
              {labels.uploadAsset}
            </Button>
            <input
              ref={fileRef}
              type="file"
              multiple
              hidden
              onChange={(event) => {
                const picked = Array.from(event.target.files ?? [])
                event.target.value = ''
                if (picked.length > 0) {
                  void handleImportFiles(picked)
                }
              }}
            />
          </div>
          <div className={styles.list}>
            {scopedAssets.length === 0 ? (
              <div className={styles.meta}>{labels.noResults}</div>
            ) : (
              scopedAssets.map((asset) => {
                const refs = buildAssetCitationRefs(asset, asset.chunks.slice(0, 3).map((c) => c.chunkIndex))
                return (
                  <div key={asset.id} className={styles.card}>
                    <div className={styles.cardHeader}>
                      <div className={styles.cardTitle}>
                        {asset.name} ({asset.kind} · {asset.parseStatus})
                      </div>
                      <div className={styles.row}>
                        <Button
                          variant="outlined"
                          size="s"
                          onClick={() => void attachAssetToChat(asset)}
                        >
                          {labels.attachToDraft}
                        </Button>
                        <Button
                          variant="outlined"
                          size="s"
                          onClick={async () => {
                            const bytes = await readWorkspaceAssetBytes(asset.id, scopeProjectId)
                            await saveLocalBlob(
                              asset.name,
                              new Blob([bytes as BlobPart], { type: asset.mimeType })
                            )
                          }}
                        >
                          {labels.saveAsset}
                        </Button>
                        <DeleteWorkspaceItemButton asset={asset} disabled={scopedAssets.some((item) => item.sourceAssetId === asset.id)} />
                      </div>
                    </div>
                    {asset.sourceAssetId ? (
                      <div className={styles.meta}>
                        sourceAssetId: {asset.sourceAssetId} ({asset.derivation?.kind})
                      </div>
                    ) : null}
                    <div className={styles.meta}>
                      chunks: {asset.chunks.length} · size: {asset.sizeBytes} B
                      {asset.parseNotice ? ` · ${asset.parseNotice}` : ''}
                    </div>
                    {refs.length > 0 ? (
                      <div className={styles.row}>
                        {refs.map((ref, idx) => (
                          <button
                            key={`${asset.id}-${idx}`}
                            type="button"
                            className={styles.chipButton}
                            onClick={() => citeAssetChunk(asset, asset.chunks[idx]?.chunkIndex ?? 0)}
                          >
                            {labels.citeToDraft}: {ref.label}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                )
              })
            )}
          </div>
        </div>
      ) : null}

      {tab === 'memories' ? (
        <div className={styles.section}>
          <div className={styles.card}>
            <div className={styles.row}>
              <label className={styles.meta} htmlFor="budget-input">
                {labels.budgetLabel}
              </label>
              <input
                id="budget-input"
                type="number"
                className={clsx(styles.input, styles.grow)}
                value={budgetDraft}
                onChange={(e) => setBudgetDraft(e.target.value)}
              />
              <Button
                variant="outlined"
                size="s"
                onClick={() => {
                  const n = Number.parseInt(budgetDraft, 10)
                  if (Number.isFinite(n)) {
                    setContextBudgetTokens(n)
                    showToast(`${n} tokens`)
                  }
                }}
              >
                {labels.budgetSave}
              </Button>
            </div>
            {budgetPlan ? (
              <div className={styles.meta}>
                budget={budgetPlan.totalBudget} (avail {budgetPlan.availableInputTokens}):
                instruction={budgetPlan.instructionTokens}, memory={budgetPlan.memoryTokens},
                assets={budgetPlan.assetTokens}, history={budgetPlan.historyTokens},
                compressed={String(budgetPlan.compressed)} (dropped {budgetPlan.droppedHistoryMessages})
              </div>
            ) : null}
          </div>

          <div className={styles.card}>
            <div className={styles.row}>
              <select
                className={clsx(styles.select, styles.grow)}
                value={memScope}
                onChange={(e) => {
                  setMemScope(e.target.value as MemoryScope)
                  setMemTitle('')
                  setMemBody('')
                }}
              >
                {scopeProjectId ? <option value="project">{labels.memoryScopeProject}</option> : null}
                <option value="global">{labels.memoryScopeGlobal}</option>
              </select>
              <input
                className={clsx(styles.input, styles.grow)}
                placeholder={labels.memoryTitle}
                value={memTitle}
                onChange={(e) => setMemTitle(e.target.value)}
              />
            </div>
            <textarea
              className={styles.textarea}
              placeholder={labels.memoryBody}
              value={memBody}
              onChange={(e) => setMemBody(e.target.value)}
            />
            <div>
              <Button
                variant="primary"
                size="s"
                disabled={!memBody.trim()}
                onClick={async () => {
                  const targetScope: MemoryScope =
                    memScope === 'project' && scopeProjectId ? 'project' : 'global'
                  await proposeWorkspaceMemory({
                    scope: targetScope,
                    projectId: targetScope === 'project' ? scopeProjectId : null,
                    title: memTitle.trim() || 'Note',
                    markdown: memBody,
                    confirmed: true,
                    sourceSessionId: session?.id,
                  })
                  setMemTitle('')
                  setMemBody('')
                }}
              >
                {labels.addMemory}
              </Button>
            </div>
          </div>

          <div className={styles.list}>
            {visibleMemories.map((mem) => (
              <div key={mem.id} className={styles.card}>
                <div className={styles.cardHeader}>
                  <div className={styles.cardTitle}>
                    [{mem.scope}] {mem.title} ({mem.status})
                  </div>
                  <div className={styles.row}>
                    {mem.status === 'candidate' ? (
                      <Button
                        variant="outlined"
                        size="s"
                        onClick={() => void confirmWorkspaceMemory(mem.id)}
                      >
                        OK
                      </Button>
                    ) : null}
                    <Button
                      variant="dangerOutlined"
                      size="s"
                      onClick={() => void dismissWorkspaceMemory(mem.id)}
                    >
                      {labels.deleteProject}
                    </Button>
                  </div>
                </div>
                <div className={styles.meta}>{mem.relPath}</div>
                <div className={styles.codeBox}>{mem.markdown}</div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {tab === 'search' ? (
        <div className={styles.section}>
          <div className={styles.row}>
            <input
              className={clsx(styles.input, styles.grow)}
              placeholder={labels.searchPlaceholder}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            <label className={styles.meta}>
              <input
                type="checkbox"
                checked={searchAll}
                onChange={(e) => setSearchAll(e.target.checked)}
              />{' '}
              {labels.searchAll}
            </label>
          </div>
          <div className={styles.list}>
            {searchHits.length === 0 ? (
              <div className={styles.meta}>{searchQuery.trim() ? (zh ? '没有找到匹配的消息或资料。' : 'No matching messages or files.') :
                (zh ? '输入关键词，查找消息、资料摘录或记忆。' : 'Enter a keyword to search messages, excerpts or memories.')}</div>
            ) : (
              searchHits.map((hit) => (
                <div key={hit.id} className={styles.card}>
                  <div className={styles.cardHeader}>
                    <div className={styles.cardTitle}>
                      {hit.title || (zh ? '未命名对话' : 'Untitled chat')}
                    </div>
                    {hit.sessionId ? (
                      <Button
                        variant="outlined"
                        size="s"
                        onClick={() => {
                          const sid = hit.sessionId
                          if (!sid) {
                            return
                          }
                          selectActiveProject(hit.projectId ?? null)
                          selectSession(sid)
                          if (hit.messageId) {
                            requestScrollToMessage(sid, hit.messageId)
                          }
                          closeProjectModal()
                        }}
                      >
                        {zh ? '打开消息' : 'Open message'}
                      </Button>
                    ) : hit.assetId ? (
                      <Button
                        variant="outlined"
                        size="s"
                        onClick={() => {
                          const asset = hit.assetId ? projectCore.getAsset(hit.assetId) : null
                          if (!asset) {
                            return
                          }
                          closeProjectModal()
                          if (asset.projectId !== scopeProjectId) {
                            openLibraryPage()
                          }
                          openAssetPreview(asset, hit.id.startsWith('hit:chunk:') ? hit.id.slice('hit:chunk:'.length) : undefined)
                        }}
                      >
                        {labels.tabAssets}
                      </Button>
                    ) : null}
                  </div>
                  <div className={styles.meta}>
                    {hit.kind === 'message'
                      ? hit.branchState === 'alternate' ? zh ? '其他分支' : 'Other branch' : zh ? '当前分支' : 'Current branch'
                      : hit.kind === 'asset' ? zh ? '资料摘录' : 'File excerpt' : zh ? '记忆' : 'Memory'}
                  </div>
                  <div>{hit.snippet}</div>
                </div>
              ))
            )}
          </div>
        </div>
      ) : null}

      {tab === 'outline' ? (
        <div className={styles.section}>
          <input type="search" className={styles.input}
            aria-label={zh ? '查找轮次' : 'Find a turn'}
            placeholder={zh ? '输入轮次、提问或回答标题' : 'Turn number, question or section title'}
            value={outlineQuery} onChange={(event) => { setOutlineQuery(event.target.value); setExpandedTurn(undefined) }} />
          {!session ? <div className={styles.meta}>{labels.noSession}</div> : !visibleOutline.length ? (
            <div className={styles.meta}>{zh ? '没有匹配的轮次' : 'No matching turns'}</div>
          ) : (
            <div className={styles.list}>
              {visibleOutline.map(({ node, turn }) => {
                const isExpanded = expandedTurn === undefined ? Boolean(term) || turn === currentTurn : turn === expandedTurn
                const go = (messageId?: string, headingIndex?: number) => {
                  if (!messageId) { return }
                  requestScrollToMessage(session.id, messageId, { headingIndex })
                  closeProjectModal()
                }
                return (
                  <div key={node.id} className={clsx(styles.turnRow, turn === currentTurn && styles.cardActive)}>
                    <button className={styles.turnLink} type="button"
                      aria-current={turn === currentTurn ? 'location' : undefined}
                      onClick={() => go(node.messageId)}>
                      <span className={styles.turnNumber}>{zh ? `第 ${turn} 轮` : `Turn ${turn}`}</span>
                      <span>{node.title || (zh ? '提问' : 'Question')}</span>
                    </button>
                    {node.children.length > 0 && <button className={styles.sectionsToggle} type="button"
                      aria-label={zh ? `第 ${turn} 轮回答章节` : `Sections in turn ${turn}`}
                      aria-expanded={isExpanded}
                      onClick={() => setExpandedTurn(isExpanded ? null : turn)}>
                      {zh ? '回答章节' : 'Sections'} · {node.children.length}
                    </button>}
                    {node.children.length > 0 && isExpanded && <ul className={styles.headingList}>
                      {node.children.map((heading, index) => (
                        <li key={heading.id}><button type="button" onClick={() => go(heading.messageId, index)}>{heading.title}</button></li>
                      ))}
                    </ul>}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      ) : null}

      {tab === 'export' ? (
        <div className={styles.section}>
          {!session ? (
            <div className={styles.meta}>{labels.noSession}</div>
          ) : (
            <>
              <div className={styles.row}>
                <Button
                  variant="primary"
                  size="m"
                  onClick={() =>
                    void saveLocalBlob(
                      `${(session.title || 'session').replace(/[^\w\u4E00-\u9FFF-]+/g, '_')}.md`,
                      new Blob([branchMarkdown], { type: 'text/markdown' })
                    )
                  }
                >
                  {labels.exportBranchMd}
                </Button>
                <Button
                  variant="outlined"
                  size="m"
                  onClick={() =>
                    void shareOrCopyText(session.title || 'Professor Chat', branchMarkdown).then(
                      (mode) => showToast(mode === 'shared' ? 'Shared' : 'Copied')
                    )
                  }
                >
                  {labels.copyBranchMd}
                </Button>
              </div>
              <pre className={styles.codeBox}>{branchMarkdown}</pre>
            </>
          )}
        </div>
      ) : null}
    </Modal>
  )
}
