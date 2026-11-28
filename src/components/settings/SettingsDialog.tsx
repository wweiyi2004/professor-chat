import { UpdateSettings } from './UpdateSettings.js'
import { useUpdates } from '../../services/updates.js'
import { currentWorkspace, workspaceCatalog } from '../../services/workspaceCopies.js'
import clsx from 'clsx'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import {
  BackupError,
  classifyBackupFile,
  clearHistory,
  collectDiagnosticsReport,
  exportHistory,
  exportWorkspaceBackup,
  importHistory,
  inspectWorkspaceBackup,
  restoreWorkspaceFromPreview,
  switchWorkspace,
  WorkspaceError,
  type WorkspacePreview,
} from '../../services/chat/backup.js'
import { useChatStore } from '../../services/chat/store.js'
import { regionCodes, getRegionName, provinces } from '../../services/location.js'
import { isAndroidHost } from '../../services/platform/android.js'
import {
  confirmWorkspaceMemory,
  dismissWorkspaceMemory,
  proposeWorkspaceMemory,
  useProjectWorkspace,
} from '../../services/project/workspace.js'
import {
  isChineseBrowser,
  setLocation,
  setSearch,
  setTtsVoice,
  useSettings,
} from '../../services/settings.js'
import { useTranslate, type TranslationKey, type TranslationMessage } from '../../i18n/index.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import { showToast } from '../base/toastState.js'
import { V2Icon, type V2IconName } from '../base/v2Icons.js'
import { BuiltInModelSettings, DefaultModelSettings, ModelProfiles } from './ModelSettings.js'
import { AccountUsage } from './AccountUsage.js'
import { openWorkbench } from '../tools/Workbench.js'
import { ModelConnections } from './ModelConnections.js'
import {
  closeSettings,
  useSettingsDialog,
  type CanonicalSettingsTab,
} from './settingsDialogState.js'
import { AppearanceSettings } from './AppearanceSettings.js'
import { ImageServiceSettings } from './ImageServiceSettings.js'
import { ToolServiceSettings } from './ToolServiceSettings.js'
import { useApplyAppearance } from './appearanceState.js'
import { saveLocalBlob } from '../../utils/saveLocalFile.js'
import styles from './Settings.module.css'

/** 窄屏在面板上方展示全部设置分组。 */
export const SettingsDialog = () => {
  useApplyAppearance()
  const open = useSettingsDialog((state) => state.open)
  return open ? <SettingsContent /> : null
}

const navItems: Array<{
  value: CanonicalSettingsTab
  labelZh: string
  labelEn: string
  icon: V2IconName
}> = [
  { value: 'models', labelZh: '模型与服务', labelEn: 'Models & API', icon: 'cpu' },
  { value: 'tools', labelZh: '联网与语音', labelEn: 'Web & Voice', icon: 'globe' },
  { value: 'appearance', labelZh: '外观与字体', labelEn: 'Appearance', icon: 'palette' },
  { value: 'memory', labelZh: '上下文与记忆', labelEn: 'Memory', icon: 'brain' },
  { value: 'updates', labelZh: '版本与更新', labelEn: 'Version & updates', icon: 'refresh' },
  { value: 'storage', labelZh: '存储与备份', labelEn: 'Storage & Backup', icon: 'database' },
]

const SettingsContent = () => {
  const t = useTranslate()
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const section = useSettingsDialog((state) => state.section)
  const updateBusy = useUpdates(state => state.phase === 'applying' || state.phase === 'rollingBack')
  const updateAvailable = useUpdates(state => Boolean(state.rememberedVersion || (state.available && state.available.kind !== 'current')))
  const panelId = useId()
  const contentRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (contentRef.current) {
      contentRef.current.scrollTop = 0
    }
  }, [section])
  const historyImport = useHistoryImport()
  const historyDelete = useHistoryDelete()
  const replacingHistory = useChatStore((state) => state.importingHistory)
  const historyBusy = historyImport.busy || historyDelete.busy || replacingHistory
  const memoryCount = useProjectWorkspace(
    (state) => state.memories.filter((m) => m.status !== 'dismissed').length
  )

  return (
    <>
      <Modal
        title={t('settings')}
        closable
        className={styles.dialog}
        mainClassName={styles.dialogMain}
        onClose={() => {
          if (!historyDelete.busy && !updateBusy) {
            closeSettings()
          }
        }}
      >
        <div role="tablist" className={styles.navigation}>
          {navItems.map((item) => {
            const active = section === item.value
            return (
              <button
                key={item.value}
                type="button"
                role="tab"
                id={`${panelId}-${item.value}`}
                aria-controls={panelId}
                aria-selected={active}
                disabled={updateBusy}
                className={clsx(styles.navItem, active && styles.navItemActive)}
                onClick={() => useSettingsDialog.setState({ section: item.value })}
              >
                <span className={styles.navItemIcon}>
                  <V2Icon name={item.icon} size={15} />
                </span>
                <span>{zh ? item.labelZh : item.labelEn}</span>
                {item.value === 'updates' && updateAvailable && <span className={styles.tabBadge}>{zh ? '新' : 'New'}</span>}
                {item.value === 'memory' && memoryCount > 0 ? (
                  <span className={styles.tabBadge}>{memoryCount}</span>
                ) : null}
              </button>
            )
          })}
        </div>

        <div
          ref={contentRef}
          id={panelId}
          role="tabpanel"
          aria-labelledby={`${panelId}-${section}`}
          className={styles.content}
        >
          {section === 'models' ? (
            <>
              <div className={styles.sectionHeader}>
                <h3 className={styles.sectionTitle}>{zh ? '模型与服务' : 'Models & Services'}</h3>
                <p className={styles.sectionSub}>
                  {zh
                    ? '连接订阅或自定义服务。账号授权和模型请求都由当前设备完成。'
                    : 'Connect a plan or custom endpoint from this device.'}
                </p>
              </div>
              <ModelConnections />
              <DefaultModelSettings />
              <div className={styles.settingsActions}>
                <Button size="s" variant="outlined" onClick={() => { closeSettings(); openWorkbench('prompts') }}>
                  {zh ? '全局指令与技能' : 'Global instructions and skills'}
                </Button>
              </div>
              <div className={styles.sCard}><ModelProfiles /></div>
              <AccountUsage />
              <BuiltInModelSettings />
              <ImageServiceSettings />
            </>
          ) : section === 'tools' ? (
            <ToolsAndVoiceTab />
          ) : section === 'appearance' ? (
            <>
              <div className={styles.sectionHeader}>
                <h3 className={styles.sectionTitle}>
                  {zh ? '外观与字体' : 'Appearance & Typography'}
                </h3>
                <p className={styles.sectionSub}>
                  {zh
                    ? '选择配色与字体，实时预览效果。'
                    : 'Choose a palette and typography with live preview.'}
                </p>
              </div>
              <AppearanceSettings />
            </>
          ) : section === 'updates' ? (
            <UpdateSettings zh={zh} />
          ) : section === 'memory' ? (
            <MemoryTab />
          ) : (
            <StorageTab
              historyImport={historyImport}
              historyDelete={historyDelete}
              historyBusy={historyBusy}
            />
          )}
        </div>
      </Modal>
      {historyImport.file ? <ImportConfirm historyImport={historyImport} /> : null}
      {historyImport.workspace ? <WorkspaceImportConfirm historyImport={historyImport} /> : null}
      {historyDelete.opened ? <DeleteAllConfirm historyDelete={historyDelete} /> : null}
    </>
  )
}

/** Tab 2: 联网与语音 */
const ToolsAndVoiceTab = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const zh = locale === 'zh-CN'
  const search = useSettings((state) => state.search)
  const ttsVoice = useSettings((state) => state.ttsVoice)
  const location = useSettings((state) => state.location)
  const province =
    location?.region === 'CN'
      ? provinces.find((item) => item.code === location.province)
      : undefined
  const city = province?.cities.find((item) => item.code === location?.city)
  const todayStr = new Date().toISOString().slice(0, 10)
  const locationSummary = province
    ? `${province.name}${city ? ` · ${city.name}` : ''}`
    : location?.region
      ? getRegionName(location.region, locale)
      : zh
        ? '未指定地区'
        : 'Unspecified region'
  const hostLabel = isAndroidHost() ? 'Android' : 'Windows'

  return (
    <>
      <div className={styles.sectionHeader}>
        <h3 className={styles.sectionTitle}>{zh ? '联网与语音' : 'Web Search & Voice'}</h3>
        <p className={styles.sectionSub}>
          {zh
            ? '管理联网默认策略、时效地区提示、朗读音色以及外部搜索与 MCP 文档服务。'
            : 'Configure web search defaults, location context, read-aloud voice, and external search / MCP servers.'}
        </p>
      </div>

      <div className={styles.sCard}>
        <div className={styles.sRow}>
          <div className={styles.sRowText}>
            <div className={styles.sLabel}>{zh ? '默认联网检索' : 'Default web search'}</div>
            <div className={styles.sDesc}>
              {zh
                ? '开启后新提问将按需自动检索公开网页并附带编号引用'
                : 'Automatically query the web when fresh facts are needed and attach numbered citations'}
            </div>
          </div>
          <div className={styles.seg} role="radiogroup">
            <button
              type="button"
              role="radio"
              aria-checked={search}
              className={clsx(styles.segBtn, search && styles.segBtnActive)}
              onClick={() => setSearch(true)}
            >
              {zh ? '自动' : 'Auto'}
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={!search}
              className={clsx(styles.segBtn, !search && styles.segBtnActive)}
              onClick={() => setSearch(false)}
            >
              {zh ? '关闭' : 'Off'}
            </button>
          </div>
        </div>

        <div className={styles.sRow}>
          <div className={styles.sRowText}>
            <div className={styles.sLabel}>{t('settingsLocation')}</div>
            <div className={styles.sDesc}>
              {zh
                ? '用于生成联网时效提示（仅在开启联网时附带）'
                : 'Used for localized search freshness hints when web search is enabled'}
            </div>
          </div>
          <div className={styles.locationSelectors}>
            {isChineseBrowser() ? (
              <>
                <Select
                  ariaLabel={t('settingsLocationProvince')}
                  value={province?.code ?? ''}
                  placeholder={t('settingsLocationProvince')}
                  options={provinces.map((item) => ({ value: item.code, label: item.name }))}
                  onChange={(value) => {
                    if (value !== province?.code) {
                      setLocation({ region: 'CN', province: value })
                    }
                  }}
                />
                <Select
                  ariaLabel={t('settingsLocationCity')}
                  value={province ? (location?.city ?? '') : ''}
                  disabled={!province?.cities.length}
                  placeholder={t('settingsLocationCity')}
                  options={
                    province?.cities.map((item) => ({ value: item.code, label: item.name })) ?? []
                  }
                  onChange={(value) => {
                    if (province) {
                      setLocation({ region: 'CN', province: province.code, city: value })
                    }
                  }}
                />
              </>
            ) : (
              <Select
                ariaLabel={t('settingsLocationRegion')}
                value={location?.region ?? ''}
                placeholder={t('settingsLocationRegion')}
                options={regionCodes
                  .map((code) => ({ value: code, label: getRegionName(code, locale) }))
                  .sort((a, b) => a.label.localeCompare(b.label, locale))}
                onChange={(value) => setLocation({ region: value })}
              />
            )}
          </div>
        </div>

        <div className={styles.reminderPreview}>
          latest_reminder · date={todayStr} · location={locationSummary} · host={hostLabel}
        </div>
      </div>

      <div className={styles.sCard}>
        <div className={styles.sRow}>
          <div className={styles.sRowText}>
            <div className={styles.sLabel}>{t('settingsTtsVoice')}</div>
            <div className={styles.sDesc}>
              {zh
                ? 'DeepSeek 语音朗读与录音转写共用当前主模型凭据'
                : 'DeepSeek read-aloud and voice dictation share your primary API credential'}
            </div>
          </div>
          <div className={styles.seg} role="radiogroup" aria-label={t('settingsTtsVoice')}>
            <button
              type="button"
              role="radio"
              aria-checked={ttsVoice === 'stella'}
              className={clsx(styles.segBtn, ttsVoice === 'stella' && styles.segBtnActive)}
              onClick={() => setTtsVoice('stella')}
            >
              {t('settingsTtsVoiceStella')}
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={ttsVoice === 'tide'}
              className={clsx(styles.segBtn, ttsVoice === 'tide' && styles.segBtnActive)}
              onClick={() => setTtsVoice('tide')}
            >
              {t('settingsTtsVoiceTide')}
            </button>
          </div>
        </div>
      </div>

      <label className={styles.sFieldLabel}>{zh?'云端朗读音色 ID':'Cloud voice ID'}<input className={styles.sInput} key={ttsVoice} defaultValue={ttsVoice} maxLength={128} onBlur={e=>{const id=e.target.value.trim();if(id){setTtsVoice(id)}}}/></label>
      <ToolServiceSettings />
    </>
  )
}

/** Tab 4: 上下文与记忆 */
const MemoryTab = () => {
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const memories = useProjectWorkspace((state) => state.memories)
  const projects = useProjectWorkspace((state) => state.projects)
  const activeProjectId = useProjectWorkspace((state) => state.activeProjectId)
  const [scope, setScope] = useState<'global' | 'project'>('global')
  const [draft, setDraft] = useState('')

  const visibleMemories = memories.filter((m) => m.status !== 'dismissed')
  const globalCount = visibleMemories.filter((m) => m.scope === 'global').length
  const projectCount = visibleMemories.filter((m) => m.scope === 'project').length
  const totalBlocks = Math.max(1, globalCount + projectCount + projects.length + 4)

  const handleAdd = async () => {
    const content = draft.trim()
    if (!content) {return}
    const targetProjectId = scope === 'project' ? activeProjectId : null
    const finalScope = scope === 'project' && targetProjectId ? 'project' : 'global'
    await proposeWorkspaceMemory({
      scope: finalScope,
      projectId: finalScope === 'project' ? targetProjectId : null,
      title: content.slice(0, 36),
      markdown: content,
      confirmed: true,
    })
    setDraft('')
    showToast(zh ? '已写入记忆' : 'Memory saved')
  }

  return (
    <>
      <div className={styles.sectionHeader}>
        <h3 className={styles.sectionTitle}>{zh ? '上下文与记忆' : 'Context & Memory'}</h3>
        <p className={styles.sectionSub}>
          {zh
            ? '全局偏好与项目级 Markdown 记忆严格隔离；确认后的条目会在对应范围的后续提问中自动注入。'
            : 'Global preferences and project-level Markdown memories stay strictly isolated and apply automatically once confirmed.'}
        </p>
      </div>

      <div className={styles.sCard}>
        <div className={styles.sCardHead}>
          <div>
            <h4 className={styles.sCardTitle}>{zh ? '上下文槽位构成' : 'Context Budget Overview'}</h4>
            <p className={styles.sCardDesc}>
              {zh
                ? `当前已管理 ${projects.length} 个项目指令、${globalCount} 条全局记忆与 ${projectCount} 条项目记忆`
                : `Managing ${projects.length} project instructions, ${globalCount} global memories, and ${projectCount} project memories`}
            </p>
          </div>
        </div>
        <div className={styles.stackedBar} aria-hidden="true">
          <span
            className={styles.segA}
            style={{ width: `${Math.round(((projects.length + 1) / totalBlocks) * 100)}%` }}
          />
          <span
            className={styles.segB}
            style={{ width: `${Math.round(((globalCount + 1) / totalBlocks) * 100)}%` }}
          />
          <span
            className={styles.segC}
            style={{ width: `${Math.round(((projectCount + 1) / totalBlocks) * 100)}%` }}
          />
          <span className={styles.segD} style={{ flex: 1 }} />
        </div>
        <div className={styles.legendRow}>
          <span className={styles.legendItem}>
            <span className={styles.legendDot} style={{ background: 'var(--accent)' }} />
            {zh ? `项目系统指令 (${projects.length})` : `Project system (${projects.length})`}
          </span>
          <span className={styles.legendItem}>
            <span className={styles.legendDot} style={{ background: '#467863' }} />
            {zh ? `全局记忆 (${globalCount})` : `Global memory (${globalCount})`}
          </span>
          <span className={styles.legendItem}>
            <span className={styles.legendDot} style={{ background: '#516a99' }} />
            {zh ? `项目记忆 (${projectCount})` : `Project memory (${projectCount})`}
          </span>
          <span className={styles.legendItem}>
            <span className={styles.legendDot} style={{ background: 'var(--border-strong)' }} />
            {zh ? '当前对话窗口' : 'Active turn window'}
          </span>
        </div>
      </div>

      <div className={styles.sCard}>
        <div className={styles.sCardHead}>
          <div>
            <h4 className={styles.sCardTitle}>{zh ? '记忆条目管理' : 'Saved Memories'}</h4>
            <p className={styles.sCardDesc}>
              {zh
                ? '支持新增、确认候选记忆或随时移除'
                : 'Add new memories, confirm pending candidates, or dismiss entries'}
            </p>
          </div>
          <div className={styles.seg}>
            <button
              type="button"
              className={clsx(styles.segBtn, scope === 'global' && styles.segBtnActive)}
              onClick={() => setScope('global')}
            >
              {zh ? '全局' : 'Global'}
            </button>
            <button
              type="button"
              className={clsx(styles.segBtn, scope === 'project' && styles.segBtnActive)}
              onClick={() => setScope('project')}
            >
              {zh ? '当前项目' : 'Active project'}
            </button>
          </div>
        </div>

        <div className={styles.memAddRow}>
          <input
            className={styles.sInput}
            placeholder={
              zh
                ? '例如：回答优先使用中文并附带精确页码与公式推导…'
                : 'e.g. Prefer concise answers with page citations and equation steps…'
            }
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {void handleAdd()}
            }}
          />
          <Button size="s" variant="primary" disabled={!draft.trim()} onClick={() => void handleAdd()}>
            {zh ? '添加' : 'Add'}
          </Button>
        </div>

        <div className={styles.memList}>
          {visibleMemories.length > 0 ? (
            visibleMemories.map((mem) => {
              const projName = mem.projectId
                ? projects.find((p) => p.id === mem.projectId)?.name
                : null
              return (
                <div
                  key={mem.id}
                  className={clsx(
                    styles.memItem,
                    mem.status === 'candidate' && styles.memItemPending
                  )}
                >
                  <div>
                    <div className={styles.memMeta}>
                      {mem.scope === 'global'
                        ? zh
                          ? '全局记忆'
                          : 'Global'
                        : `${zh ? '项目' : 'Project'} · ${projName ?? mem.projectId}`}
                      {' · '}
                      {mem.status === 'candidate'
                        ? zh
                          ? '待确认'
                          : 'Candidate'
                        : zh
                          ? '已生效'
                          : 'Confirmed'}
                    </div>
                    <div className={styles.memContent}>
                      {mem.title ? <strong>{mem.title}</strong> : null}
                      {mem.markdown ? (mem.title ? ` — ${mem.markdown}` : mem.markdown) : ''}
                    </div>
                  </div>
                  <div className={styles.memActions}>
                    {mem.status === 'candidate' ? (
                      <Button
                        size="s"
                        variant="primary"
                        onClick={() => void confirmWorkspaceMemory(mem.id)}
                      >
                        {zh ? '确认' : 'Confirm'}
                      </Button>
                    ) : null}
                    <Button
                      size="s"
                      variant="outlined"
                      onClick={() => void dismissWorkspaceMemory(mem.id)}
                    >
                      {zh ? '移除' : 'Remove'}
                    </Button>
                  </div>
                </div>
              )
            })
          ) : (
            <div className={styles.sDesc}>
              {zh
                ? '暂无记忆条目，可在上方直接添加长期学术偏好或写作规范。'
                : 'No memories yet. Add a long-term preference or writing convention above.'}
            </div>
          )}
        </div>
      </div>
    </>
  )
}

/** Tab 5: 存储与备份 */
const StorageTab = ({
  historyImport,
  historyDelete,
  historyBusy,
}: {
  historyImport: ReturnType<typeof useHistoryImport>
  historyDelete: ReturnType<typeof useHistoryDelete>
  historyBusy: boolean
}) => {
  const t = useTranslate()
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const sessionsCount = useChatStore((state) => state.sessions.length)
  const projectsCount = useProjectWorkspace((state) => state.projects.length)
  const assetsCount = useProjectWorkspace((state) => state.assets.length)
  const memoriesCount = useProjectWorkspace(
    (state) => state.memories.filter((m) => m.status !== 'dismissed').length
  )
  const copies = workspaceCatalog().copies
  const [switchError, setSwitchError] = useState('')
  const totalItems = sessionsCount + projectsCount + assetsCount + memoriesCount
  const itemGroups = [
    { count: sessionsCount, color: styles.segA, name: zh ? '会话' : 'Sessions' },
    { count: assetsCount, color: styles.segB, name: zh ? '资料原件' : 'Assets' },
    { count: projectsCount, color: styles.segC, name: zh ? '项目' : 'Projects' },
    { count: memoriesCount, color: styles.segD, name: zh ? '记忆' : 'Memories' },
  ]

  return (
    <>
      <div className={styles.sectionHeader}>
        <h3 className={styles.sectionTitle}>{zh ? '存储与备份' : 'Storage & Backup'}</h3>
        <p className={styles.sectionSub}>
          {zh
            ? '所有数据本地 SQLite WAL 持久化，支持 v2 完整工作区无密钥备份、基线历史兼容包导入导出与诊断摘要。'
            : 'All data is persisted locally in SQLite WAL with zero-secret v2 workspace backups, baseline ZIP compatibility, and diagnostics.'}
        </p>
      </div>

      <div className={styles.sCard}>
        <div className={styles.sCardHead}>
          <div>
            <h4 className={styles.sCardTitle}>{zh ? '本地工作区概览' : 'Local Workspace Overview'}</h4>
            {totalItems === 0 && (
              <p className={styles.sCardDesc}>{zh ? '工作区暂时为空。' : 'This workspace is empty.'}</p>
            )}
          </div>
        </div>
        {totalItems > 0 && (
          <>
            <div className={styles.stackedBar} aria-hidden="true">
              {itemGroups.filter(({ count }) => count > 0).map(({ count, color, name }) => (
                <span key={name} className={color} style={{ width: `${count / totalItems * 100}%` }} />
              ))}
            </div>
            <div className={styles.legendRow}>
              {itemGroups.map(({ count, color, name }) => (
                <span key={name} className={styles.legendItem}>
                  <span className={clsx(styles.legendDot, color)} aria-hidden="true" />
                  {name} ({count})
                </span>
              ))}
            </div>
          </>
        )}
      </div>

      {copies.length > 0 && (
        <label className={styles.sCard}>
          {zh ? '当前工作区' : 'Current workspace'}
          <select value={currentWorkspace ?? ''} disabled={historyBusy} onChange={(event) => {
            void switchWorkspace(event.target.value || null).catch((error: Error) => setSwitchError(error.message))
          }}>
            <option value="">{zh ? '原工作区' : 'Original workspace'}</option>
            {copies.map((copy, index) => <option key={copy.id} value={copy.id}>
              {zh ? '恢复副本' : 'Restored copy'} {index + 1} · {new Date(copy.createdAt).toLocaleString()}
            </option>)}
          </select>
          {switchError && <span role="alert">{switchError}</span>}
        </label>
      )}

      <div className={styles.sGrid2}>
        <ExportWorkspaceCard disabled={historyBusy} />
        <ExportHistoryCard disabled={historyBusy} />
      </div>

      <ImportHistoryCard historyImport={historyImport} disabled={historyBusy} />

      <DiagnosticsCard disabled={historyBusy} />

      <div className={clsx(styles.sCard, styles.sCardDanger)}>
        <div className={styles.sRow}>
          <div className={styles.sRowText}>
            <div className={styles.sLabel}>{t('deleteAllSessions')}</div>
            <div className={styles.sDesc}>
              {zh
                ? '清空当前所有本地会话记录；系统凭据不会被清除。'
                : 'Delete all local chat sessions; OS vault credentials remain untouched.'}
            </div>
          </div>
          <Button
            variant="dangerOutlined"
            size="s"
            className={styles.cellButton}
            disabled={historyBusy}
            onClick={historyDelete.open}
          >
            {t('delete')}
          </Button>
        </div>
      </div>
    </>
  )
}

/** 删除确认保留在设置之上；失败可重试，成功只关闭确认弹窗。 */
const DeleteAllConfirm = ({
  historyDelete,
}: {
  historyDelete: ReturnType<typeof useHistoryDelete>
}) => {
  const t = useTranslate()
  return (
    <Modal
      title={t('deleteAllSessionsModalTitle')}
      className={styles.deleteConfirm}
      onClose={historyDelete.cancel}
      footer={
        <div className={styles.deleteActions} aria-busy={historyDelete.busy}>
          <Button
            variant="outlined"
            autoFocus
            disabled={historyDelete.busy}
            onClick={historyDelete.cancel}
          >
            {t('cancel')}
          </Button>
          <Button
            variant="danger"
            disabled={historyDelete.busy}
            onClick={() => void historyDelete.confirm()}
          >
            {t(historyDelete.busy ? 'historyDeleting' : 'deleteAllSessions')}
          </Button>
        </div>
      }
    >
      {t('deleteAllSessionsModalDescription')}
    </Modal>
  )
}

const useHistoryDelete = () => {
  const [opened, setOpened] = useState(false)
  const [busy, setBusy] = useState(false)
  const deleting = useRef(false)

  const confirm = async () => {
    if (deleting.current) {return}
    deleting.current = true
    setBusy(true)
    try {
      await clearHistory()
      setOpened(false)
      showToast({ key: 'historyDeleted' })
    } catch {
      showToast({ key: 'historyDeleteFailed', type: 'error' })
    } finally {
      deleting.current = false
      setBusy(false)
    }
  }

  return {
    opened,
    busy,
    open: () => setOpened(true),
    cancel: () => {
      if (!deleting.current) {setOpened(false)}
    },
    confirm,
  }
}

const ImportConfirm = ({
  historyImport,
}: {
  historyImport: ReturnType<typeof useHistoryImport>
}) => {
  const t = useTranslate()
  return (
    <Modal
      title={t('historyImportConfirmTitle')}
      className={styles.importConfirm}
      onClose={historyImport.cancel}
      footer={
        <>
          <Button variant="outlined" size="m" autoFocus onClick={historyImport.cancel}>
            {t('cancel')}
          </Button>
          <Button variant="dangerOutlined" size="m" onClick={() => void historyImport.confirm()}>
            {t('historyImportConfirm')}
          </Button>
        </>
      }
    >
      <div className={styles.importConfirmText}>{t('historyImportConfirmDescription')}</div>
    </Modal>
  )
}

const WorkspaceImportConfirm = ({
  historyImport,
}: {
  historyImport: ReturnType<typeof useHistoryImport>
}) => {
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const preview = historyImport.workspace
  if (!preview) {return null}
  const { counts } = preview
  return (
    <Modal
      title={zh ? '预览并恢复工作区备份 (v2)' : 'Preview & Restore Workspace Backup (v2)'}
      className={styles.importConfirm}
      onClose={historyImport.cancel}
      footer={
        <>
          <Button variant="outlined" size="m" autoFocus onClick={historyImport.cancel}>
            {zh ? '取消' : 'Cancel'}
          </Button>
          <Button variant="primary" size="m" onClick={() => void historyImport.confirm()}>
            {zh ? '打开为新工作区副本' : 'Restore New Workspace Copy'}
          </Button>
        </>
      }
    >
      <div className={styles.importConfirmText}>
        {zh
          ? '校验通过（SHA-256 完整，零密钥泄漏）。确认后将从独立副本打开，并保留您现有的系统凭据。'
          : 'Validated (SHA-256 verified, zero credentials). Restoring opens an isolated copy while keeping your OS vault credentials intact.'}
      </div>
      <div className={styles.restoreStats}>
        <div className={styles.restoreStat}>
          <div className={styles.restoreStatVal}>{counts.sessions}</div>
          <div className={styles.restoreStatLabel}>{zh ? '会话' : 'Chats'}</div>
        </div>
        <div className={styles.restoreStat}>
          <div className={styles.restoreStatVal}>{counts.projects}</div>
          <div className={styles.restoreStatLabel}>{zh ? '项目' : 'Projects'}</div>
        </div>
        <div className={styles.restoreStat}>
          <div className={styles.restoreStatVal}>{counts.assets}</div>
          <div className={styles.restoreStatLabel}>{zh ? '原件' : 'Assets'}</div>
        </div>
        <div className={styles.restoreStat}>
          <div className={styles.restoreStatVal}>{counts.memories}</div>
          <div className={styles.restoreStatLabel}>{zh ? '记忆' : 'Memories'}</div>
        </div>
      </div>
    </Modal>
  )
}

type Status = (TranslationMessage & { error?: boolean; reason?: TranslationKey }) | null

const errorStatus = (key: TranslationKey, error: unknown): Status => ({
  key,
  ...(error instanceof BackupError
    ? { reason: error.key }
    : { params: { message: error instanceof Error ? error.message : String(error) } }),
  error: true,
})

const describeWorkspaceError = (code: WorkspaceError['code'], zh: boolean): string => {
  switch (code) {
    case 'secret':
      return zh
        ? '拒绝导入：工作区归档内不得包含任何密钥、Token 或凭据字段。'
        : 'Rejected: workspace backups cannot contain API keys, tokens, or credentials.'
    case 'missing-file':
      return zh
        ? '导入失败：归档缺少文件原件或 SHA-256 摘要校验未通过，原工作区未改动。'
        : 'Import failed: missing binary asset or SHA-256 checksum mismatch (current workspace preserved).'
    case 'link':
      return zh
        ? '导入失败：项目、消息分支或改图原图引用断裂，原工作区未改动。'
        : 'Import failed: broken branch, project, or image lineage link (current workspace preserved).'
    case 'unsupported':
      return zh
        ? '导入失败：不支持的工作区归档格式版本，原工作区未改动。'
        : 'Import failed: unsupported workspace archive version.'
    default:
      return zh
        ? '归档已损坏或无法解析，原工作区未作任何更改。'
        : 'Corrupted or unreadable backup archive (current workspace preserved).'
  }
}

const useHistoryImport = () => {
  const [file, setFile] = useState<File | null>(null)
  const [workspace, setWorkspace] = useState<WorkspacePreview | null>(null)
  const [rawStatus, setRawStatus] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<Status>(null)
  const importing = useRef(false)

  const select = async (picked: File) => {
    if (importing.current) {return}
    setStatus(null)
    setRawStatus(null)
    setFile(null)
    setWorkspace(null)
    setBusy(true)
    const zh = useSettings.getState().locale === 'zh-CN'
    try {
      const kind = await classifyBackupFile(picked)
      if (kind === 'baseline') {
        setFile(picked)
      } else if (kind === 'workspace') {
        const preview = await inspectWorkspaceBackup(picked)
        setWorkspace(preview)
      } else {
        setRawStatus(describeWorkspaceError('damaged', zh))
      }
    } catch (error) {
      if (error instanceof WorkspaceError) {
        setRawStatus(describeWorkspaceError(error.code, zh))
      } else {
        setStatus({ key: 'historyImportFailed', error: true })
      }
    } finally {
      setBusy(false)
    }
  }

  const cancel = () => {
    setFile(null)
    setWorkspace(null)
  }

  const confirm = async () => {
    if ((!file && !workspace) || importing.current) {return}
    const pickedFile = file
    const pickedWorkspace = workspace
    importing.current = true
    setFile(null)
    setWorkspace(null)
    setBusy(true)
    setStatus(null)
    setRawStatus(null)
    try {
      const count = pickedWorkspace
        ? await restoreWorkspaceFromPreview(pickedWorkspace)
        : pickedFile
          ? await importHistory(pickedFile)
          : 0
      setStatus({ key: count === 1 ? 'historyImportedOne' : 'historyImported', params: { count } })
    } catch (error) {
      if (error instanceof WorkspaceError) {
        setRawStatus(
          describeWorkspaceError(error.code, useSettings.getState().locale === 'zh-CN')
        )
      } else {
        setStatus({ key: 'historyImportFailed', error: true })
      }
    } finally {
      importing.current = false
      setBusy(false)
    }
  }

  return { file, workspace, busy, status, rawStatus, select, cancel, confirm }
}

const ExportWorkspaceCard = ({ disabled }: { disabled: boolean }) => {
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  const onExport = async () => {
    setBusy(true)
    setMessage(null)
    setFailed(false)
    try {
      const { name, blob } = await exportWorkspaceBackup()
      if (await saveLocalBlob(name, blob)) {
        setMessage(zh ? `已生成 ${name}` : `Exported ${name}`)
      }
    } catch (err) {
      setFailed(true)
      setMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={styles.sCard}>
      <div>
        <h4 className={styles.sCardTitle}>
          {zh ? '完整工作区备份 (v2)' : 'Full Workspace Backup (v2)'}
        </h4>
        <p className={styles.sCardDesc}>
          {zh
            ? '含项目、分支、记忆、原件、预设、外观与生成图像；绝不包含密钥。'
            : 'Projects, branches, memories, assets, presets, theme & images; zero credentials.'}
        </p>
      </div>
      {message ? (
        <div className={failed ? styles.error : styles.okText}>{message}</div>
      ) : null}
      <div>
        <Button
          variant="primary"
          size="s"
          disabled={disabled || busy}
          onClick={() => void onExport()}
        >
          <V2Icon name="download" size={14} />
          {zh ? '备份工作区' : 'Backup v2'}
        </Button>
      </div>
    </div>
  )
}

const ExportHistoryCard = ({ disabled }: { disabled: boolean }) => {
  const t = useTranslate()
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const empty = useChatStore((state) => state.sessions.length === 0)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<Status>(null)

  const onExport = async () => {
    setBusy(true)
    setStatus(null)
    try {
      const { name, blob } = await exportHistory()
      await saveLocalBlob(name, blob)
    } catch (error) {
      setStatus(errorStatus('historyExportFailed', error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={styles.sCard}>
      <div>
        <h4 className={styles.sCardTitle}>{t('exportAllLabel')}</h4>
        <p className={styles.sCardDesc}>
          {zh
            ? '导出为基线兼容的历史对话 .zip 包，可跨版本导入。'
            : t('historyExportDescription')}
        </p>
      </div>
      {status ? (
        <div className={status.error ? styles.error : styles.okText}>
          {t(status.key, status.reason ? { message: t(status.reason) } : status.params)}
        </div>
      ) : null}
      <div>
        <Button
          variant="outlined"
          size="s"
          disabled={disabled || busy || empty}
          onClick={() => void onExport()}
        >
          <V2Icon name="download" size={14} />
          {t('exportAllDownload')}
        </Button>
      </div>
    </div>
  )
}

const ImportHistoryCard = ({
  historyImport,
  disabled,
}: {
  historyImport: ReturnType<typeof useHistoryImport>
  disabled: boolean
}) => {
  const t = useTranslate()
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <div className={styles.sCard}>
      <div className={styles.sRow}>
        <div className={styles.sRowText}>
          <div className={styles.sLabel}>{t('historyImport')}</div>
          <div
            className={clsx(
              styles.sDesc,
              (historyImport.rawStatus || historyImport.status?.error) && styles.error
            )}
          >
            {historyImport.rawStatus ??
              (historyImport.status
                ? t(
                    historyImport.status.key,
                    historyImport.status.reason
                      ? { message: t(historyImport.status.reason) }
                      : historyImport.status.params
                  )
                : t('historyImportDescription'))}
          </div>
        </div>
        <Button
          variant="outlined"
          size="s"
          className={styles.cellButton}
          disabled={disabled}
          onClick={() => inputRef.current?.click()}
        >
          <V2Icon name="upload" size={14} />
          {t('upload')}
        </Button>
        <input
          ref={inputRef}
          type="file"
          accept=".zip,application/zip,application/x-zip-compressed"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) {
              void historyImport.select(file)
            }
          }}
        />
      </div>
    </div>
  )
}

const DiagnosticsCard = ({ disabled }: { disabled: boolean }) => {
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const [busy, setBusy] = useState(false)
  const [summary, setSummary] = useState<string | null>(null)

  const onExport = async () => {
    setBusy(true)
    try {
      const { name, report, blob } = await collectDiagnosticsReport()
      if (!await saveLocalBlob(name, blob)) { return }
      const counts = report.nativeStorage?.counts
      setSummary(
        `${report.host} v${report.appVersion}` +
          (counts
            ? ` · sessions=${counts.sessions}, assets=${counts.projectAssets}, tasks=${counts.toolJournalEntries}`
            : '')
      )
    } catch (error) {
      setSummary(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={styles.sCard}>
      <div className={styles.sRow}>
        <div className={styles.sRowText}>
          <div className={styles.sLabel}>
            {zh ? '应用与存储诊断信息' : 'App & Storage Diagnostics'}
          </div>
          <div className={styles.sDesc}>
            {summary ??
              (zh
                ? '导出宿主平台、SQLite 计数与凭据状态摘要（不含任何密钥）'
                : 'Export host platform, SQLite counts & credential status (zero secrets)')}
          </div>
        </div>
        <Button
          variant="outlined"
          size="s"
          className={styles.cellButton}
          disabled={disabled || busy}
          onClick={() => void onExport()}
        >
          <V2Icon name="download" size={14} />
          {zh ? '导出诊断' : 'Diagnostics'}
        </Button>
      </div>
    </div>
  )
}
