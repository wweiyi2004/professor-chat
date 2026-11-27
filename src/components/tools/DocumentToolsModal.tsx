import clsx from 'clsx'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createId } from '../../utils/id.js'
import type { DocumentTargetFormat } from '../../services/tools/documents.js'
import {
  connectAndDiscoverMcp,
  refreshToolTasks,
  runWorkspaceDocumentTask,
  searchConfiguredWeb,
  useToolServices,
} from '../../services/tools/runtime.js'
import { useChatStore } from '../../services/chat/store.js'
import {
  projectCore,
  readWorkspaceAssetBytes,
  useProjectWorkspace,
} from '../../services/project/workspace.js'
import { useSettings } from '../../services/settings.js'
import { saveLocalBlob } from '../../utils/saveLocalFile.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { toggleSearchPanel } from '../search/searchPanelState.js'
import { openAssetPreview } from '../search/assetPreview.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { closeToolsModal, useWorkspaceModals } from '../modals/workspaceModalsState.js'
import styles from '../project/WorkspaceModal.module.css'

const copy = {
  'zh-CN': {
    title: '文档 MCP 工具与外部搜索',
    openSettings: '配置搜索 / MCP 服务',
    connectMcp: '连接 MCP 并发现工具',
    mcpNotSet: '请在「联网与语音」中填写 MCP 服务地址。',
    selectAsset: '选择项目/会话原件',
    sheet: '工作表名',
    cell: '单元格 (如 B2)',
    cellValue: '新值',
    runEdit: '修改表格',
    targetFormat: '目标格式',
    runConvert: '格式转换',
    searchQuery: '外部搜索关键词',
    runSearch: '执行检索并查看来源',
    tasksTitle: '工具任务日志与重试（SQLite 持久化）',
    retry: '单步重试（保持同幂等键）',
    saveDerived: '保存/打开新附件',
    noAssets: '请先在「项目资料」中导入文件。',
  },
  'en-US': {
    title: 'Document MCP Tools & Web Search',
    openSettings: 'Configure Search / MCP',
    connectMcp: 'Connect MCP & Discover Tools',
    mcpNotSet: 'Add an MCP server URL in Web & Voice.',
    selectAsset: 'Select project / session asset',
    sheet: 'Sheet name',
    cell: 'Cell (e.g. B2)',
    cellValue: 'Value',
    runEdit: 'Edit spreadsheet',
    targetFormat: 'Target format',
    runConvert: 'Convert format',
    searchQuery: 'External search query',
    runSearch: 'Run search & open sources',
    tasksTitle: 'Persisted Tool Journal & Retries',
    retry: 'Retry step (same commandId)',
    saveDerived: 'Save / Open derived file',
    noAssets: 'Import a file under Projects & Workspace first.',
  },
} as const

export const DocumentToolsModal = () => {
  const open = useWorkspaceModals((s) => s.toolsModalOpen)
  const locale = useSettings((s) => s.locale)
  const activeId = useChatStore((s) => s.activeId)
  const sessionProjectId = useChatStore((s) =>
    s.sessions.find((session) => session.id === s.activeId)?.projectId ?? null
  )
  const activeProjectId = useProjectWorkspace((s) => s.activeProjectId)
  const projectId = activeId ? sessionProjectId : activeProjectId
  if (!open) {
    return null
  }
  return <DocumentToolsContent key={JSON.stringify([activeId, projectId])} labels={copy[locale]} projectId={projectId} />
}

const DocumentToolsContent = ({
  labels,
  projectId,
}: {
  labels: (typeof copy)['zh-CN'] | (typeof copy)['en-US']
  projectId: string | null
}) => {
  const config = useToolServices((s) => s.config)
  const mcpTools = useToolServices((s) => s.mcpTools)
  const mcpServerName = useToolServices((s) => s.mcpServerName)
  const tasks = useToolServices((s) => s.tasks)
  const activeId = useChatStore((s) => s.activeId)
  const workspaceRev = useProjectWorkspace((s) => s.revision)

  const scope = useMemo(
    () => ({
      projectId,
      sessionId: activeId ?? 'standalone',
    }),
    [projectId, activeId]
  )

  const scopedAssets = useMemo(() => {
    void workspaceRev
    return projectCore
      .listProjectAssets(scope.projectId)
      .filter((a) => scope.projectId !== null || a.sessionRefs.includes(scope.sessionId))
  }, [workspaceRev, scope])

  const [assetId, setAssetId] = useState('')
  const [sheet, setSheet] = useState('Sheet1')
  const [cell, setCell] = useState('B2')
  const [value, setValue] = useState('')
  const [targetFormat, setTargetFormat] = useState<DocumentTargetFormat>('csv')
  const [searchQuery, setSearchQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [lastOperation, setLastOperation] = useState<
    Parameters<typeof runWorkspaceDocumentTask>[0]['operation'] | null
  >(null)
  const controllerRef = useRef<AbortController | null>(null)

  useEffect(() => {
    void refreshToolTasks().catch(() => {})
    return () => {
      controllerRef.current?.abort()
    }
  }, [])

  const runTask = async (fn: (signal: AbortSignal) => Promise<void>) => {
    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    setBusy(true)
    setError(null)
    try {
      await fn(controller.signal)
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : String(err))
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title={labels.title} closable className={styles.modal} onClose={closeToolsModal}>
      <div className={styles.section}>
        <div className={styles.row}>
          <Button
            variant="outlined"
            size="s"
            onClick={() => {
              closeToolsModal()
              openSettings('tools')
            }}
          >
            {labels.openSettings}
          </Button>
          {config.mcpEndpoint ? (
            <Button
              variant="primary"
              size="s"
              disabled={busy}
              onClick={() =>
                void runTask(async (signal) => {
                  const res = await connectAndDiscoverMcp(signal)
                  showToast(`${res.serverName} (${res.tools.length})`)
                })
              }
            >
              {labels.connectMcp}
            </Button>
          ) : (
            <span className={styles.meta}>{labels.mcpNotSet}</span>
          )}
          <span className={styles.meta}>
            budget: maxSteps={config.maxSteps}, maxAttempts={config.maxAttempts}
          </span>
        </div>

        {mcpServerName ? (
          <div className={styles.card}>
            <div className={styles.cardTitle}>
              {mcpServerName} · tools ({mcpTools.length})
            </div>
            <div className={styles.meta}>
              {mcpTools.map((tool) => tool.name).join(', ') || '-'}
            </div>
          </div>
        ) : null}

        {config.searchEndpoint ? (
          <div className={styles.card}>
            <div className={styles.row}>
              <input
                className={clsx(styles.input, styles.grow)}
                placeholder={labels.searchQuery}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              <Button
                variant="outlined"
                size="s"
                disabled={busy || !searchQuery.trim()}
                onClick={() =>
                  void runTask(async (signal) => {
                    const pair = await searchConfiguredWeb([searchQuery.trim()], signal)
                    const results = pair.result.content.filter((r) => r.type === 'web_search_result')
                    toggleSearchPanel(
                      `tool-search-${Date.now()}`,
                      results.map((r, index) => ({
                        index: index + 1,
                        url: r.url,
                        title: r.title,
                        snippet: r.snippet,
                        siteIcon: r.site_icon,
                        siteName: r.site_name ?? '',
                        publishedAt: r.page_age,
                      }))
                    )
                    closeToolsModal()
                  })
                }
              >
                {labels.runSearch}
              </Button>
            </div>
          </div>
        ) : null}

        <div className={styles.card}>
          {scopedAssets.length === 0 ? (
            <div className={styles.meta}>{labels.noAssets}</div>
          ) : (
            <>
              <select
                aria-label={labels.selectAsset}
                className={styles.select}
                value={assetId}
                onChange={(e) => setAssetId(e.target.value)}
              >
                <option value="">{labels.selectAsset}</option>
                {scopedAssets.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({a.kind} · {a.sizeBytes}B)
                  </option>
                ))}
              </select>

              <div className={styles.row}>
                <input
                  className={clsx(styles.input, styles.grow)}
                  placeholder={labels.sheet}
                  value={sheet}
                  onChange={(e) => setSheet(e.target.value)}
                />
                <input
                  className={clsx(styles.input, styles.grow)}
                  placeholder={labels.cell}
                  value={cell}
                  onChange={(e) => setCell(e.target.value)}
                />
                <input
                  className={clsx(styles.input, styles.grow)}
                  placeholder={labels.cellValue}
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                />
                <Button
                  variant="outlined"
                  size="s"
                  disabled={busy || !assetId || !config.mcpEndpoint}
                  onClick={() => {
                    const op = {
                      commandId: createId(),
                      kind: 'edit' as const,
                      sourceAssetId: assetId,
                      edits: [{ sheet: sheet.trim() || 'Sheet1', cell: cell.trim() || 'A1', value }],
                    }
                    setLastOperation(op)
                    void runTask(async (signal) => {
                      const outcome = await runWorkspaceDocumentTask({ scope, operation: op, signal })
                      showToast(outcome.asset.name)
                    })
                  }}
                >
                  {labels.runEdit}
                </Button>
              </div>

              <div className={styles.row}>
                <select
                  aria-label={labels.targetFormat}
                  className={clsx(styles.select, styles.grow)}
                  value={targetFormat}
                  onChange={(e) => setTargetFormat(e.target.value as DocumentTargetFormat)}
                >
                  <option value="markdown">markdown</option>
                  <option value="csv">csv</option>
                  <option value="txt">txt</option>
                  <option value="docx">docx</option>
                  <option value="xlsx">xlsx</option>
                  <option value="pptx">pptx</option>
                  <option value="pdf">pdf</option>
                </select>
                <Button
                  variant="outlined"
                  size="s"
                  disabled={busy || !assetId || !config.mcpEndpoint}
                  onClick={() => {
                    const op = {
                      commandId: createId(),
                      kind: 'convert' as const,
                      sourceAssetId: assetId,
                      targetFormat,
                    }
                    setLastOperation(op)
                    void runTask(async (signal) => {
                      const outcome = await runWorkspaceDocumentTask({ scope, operation: op, signal })
                      showToast(outcome.asset.name)
                    })
                  }}
                >
                  {labels.runConvert}
                </Button>
              </div>
            </>
          )}
          {error ? (
            <div className={styles.row}>
              <span className={styles.errorText}>{error}</span>
              {lastOperation ? (
                <Button
                  variant="outlined"
                  size="s"
                  disabled={busy}
                  onClick={() =>
                    void runTask(async (signal) => {
                      const outcome = await runWorkspaceDocumentTask({
                        scope,
                        operation: lastOperation,
                        signal,
                      })
                      showToast(outcome.asset.name)
                    })
                  }
                >
                  {labels.retry}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className={styles.card}>
          <div className={styles.cardTitle}>{labels.tasksTitle}</div>
          <div className={styles.list}>
            {tasks.map((task) => {
              const taskScope = (task.steps[0]?.input as { scope?: typeof scope } | undefined)?.scope
              if (taskScope?.projectId !== scope.projectId ||
                  (scope.projectId === null && taskScope.sessionId !== scope.sessionId)) {
                return null
              }
              const committedAsset = (() => {
                const lastStep = task.steps.at(-1)
                if (
                  lastStep?.output &&
                  typeof lastStep.output === 'object' &&
                  'assetId' in lastStep.output &&
                  typeof lastStep.output.assetId === 'string'
                ) {
                  return projectCore.getAsset(lastStep.output.assetId)
                }
                return null
              })()
              return (
                <div key={task.commandId} className={styles.card}>
                  <div className={styles.cardHeader}>
                    <div className={styles.cardTitle}>
                      {task.commandId.slice(0, 12)} · {task.status}
                    </div>
                    {committedAsset ? (
                      <><Button
                        variant="outlined"
                        size="s"
                        onClick={() => {
                          closeToolsModal()
                          openAssetPreview(committedAsset)
                        }}
                      >
                        {labels === copy['zh-CN'] ? '查看产物' : 'View result'} · {committedAsset.name}
                      </Button><Button
                        variant="outlined"
                        size="s"
                        onClick={async () => {
                          const bytes = await readWorkspaceAssetBytes(committedAsset.id, scope.projectId)
                          await saveLocalBlob(
                            committedAsset.name,
                            new Blob([bytes as BlobPart], { type: committedAsset.mimeType })
                          )
                        }}
                      >
                        {labels.saveDerived} ({committedAsset.name})
                      </Button></>
                    ) : null}
                  </div>
                  <div className={styles.meta}>
                    {task.steps
                      .map((s) => `${s.name}:${s.status}(attempts=${s.attempts})`)
                      .join(' → ')}
                  </div>
                  {task.error ? <div className={styles.errorText}>{task.error}</div> : null}
                </div>
              )
            })}
          </div>
        </div>
      </div>
    </Modal>
  )
}
