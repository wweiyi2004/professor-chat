import { TurnNavigator } from '../messages/TurnNavigator.js'
import { visibleLibraryAssets } from '../../services/project/assetScope.js'
import clsx from 'clsx'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import { useChatStore } from '../../services/chat/store.js'
import { projectCore, useProjectWorkspace } from '../../services/project/workspace.js'
import { listModelServices, setSiderCollapsed, useSettings } from '../../services/settings.js'
import { isWindowsHost } from '../../services/windowsPlatform.js'
import { Menu, type MenuOption } from '../base/Menu.js'
import { V2Icon } from '../base/v2Icons.js'
import { useTurnOptions } from '../chatInput/useTurnOptions.js'
import {
  openImageModal,
  openLibraryPage,
  openProjectModal,
  openProjectPage,
  openToolsModal,
  useWorkspaceModals,
} from '../modals/workspaceModalsState.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { openMobileSider } from '../sider/mobileSiderState.js'
import { useModelChoices } from '../../services/modelChoices.js'
import { openWorkbench } from '../tools/Workbench.js'
import { WindowsCaption } from './WindowsCaption.js'
import styles from './TopBar.module.css'

export const TopBar = ({
  onOpenInstruction,
}: {
  onOpenInstruction?: () => void
}) => {
  const t = useTranslate()
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const hasWindowsCaption = isWindowsHost()
  const isMobile = useIsMobile()
  const siderCollapsed = useSettings((state) => state.siderCollapsed) && !isMobile
  const settings = useSettings()
  const activeView = useWorkspaceModals((state) => state.activeView)
  const projectPageId = useWorkspaceModals((state) => state.projectPageId)
  const activeId = useChatStore((state) => state.activeId)
  const { service, choose } = useTurnOptions(activeId)
  const session = useChatStore((state) =>
    state.activeId !== null && Object.hasOwn(state.sessionCache, state.activeId)
      ? state.sessionCache[state.activeId]
      : undefined
  )
  const activeProjectId = useProjectWorkspace((state) => state.activeProjectId)
  const assets = useProjectWorkspace((state) => state.assets)
  const revision = useProjectWorkspace((state) => state.revision)
  void revision

  const effectiveProjectId =
    activeView === 'project'
      ? (projectPageId ?? activeProjectId)
      : activeId ? session?.projectId : activeProjectId
  const activeProject = effectiveProjectId ? projectCore.getProject(effectiveProjectId) : null

  const scopedFileCount = activeProject
    ? assets.filter((a) => a.projectId === activeProject.id).length
    : visibleLibraryAssets(assets, activeId, effectiveProjectId ?? null).filter(asset => asset.projectId === null).length

  const title =
    activeView === 'library'
      ? zh
        ? '素材库'
        : 'Library'
      : activeView === 'project'
        ? zh
          ? '项目概览与设置'
          : 'Project overview'
        : session
          ? session.title || t('untitledChat')
          : zh
            ? '新对话'
            : t('newChat')

  const models = useModelChoices(listModelServices(settings), service.id, zh)
  const modelMenuItems: MenuOption[] = [
    ...models.map((model) => ({
      key: model.id,
      label: model.label,
      icon: model.id === service.id ? <V2Icon name="check" size={14} /> : <span style={{ width: 14 }} />,
      onSelect: () => {
        if (model.id !== service.id) { choose({ modelServiceId: model.id }) }
      },
    })),
    {
      key: 'model-settings',
      label: zh ? '模型与服务设置…' : 'Model settings…',
      icon: <V2Icon name="settings" size={14} />,
      onSelect: () => openSettings('models'),
    },
  ]

  const moreMenuItems: MenuOption[] = [
    ...(isMobile ? [{
      key: 'assets', label: zh ? '项目资料' : 'Project assets',
      icon: <V2Icon name="folder" size={14} />, onSelect: openLibraryPage,
    }] : []),
    ...(session && onOpenInstruction
      ? [
          {
            key: 'instruction',
            label: zh ? '会话指令' : 'Session instructions',
            icon: <V2Icon name="doc" size={14} />,
            onSelect: onOpenInstruction,
          },
        ]
      : []),
    ...(session
      ? [
          {
            key: 'outline',
            label: zh ? '对话大纲' : 'Conversation outline',
            icon: <V2Icon name="list" size={14} />,
            onSelect: () => openProjectModal('outline'),
          },
          {
            key: 'export',
            label: zh ? '导出当前分支' : 'Export branch',
            icon: <V2Icon name="share" size={14} />,
            onSelect: () => openProjectModal('export'),
          },
        ]
      : []),
    {
      key: 'images',
      label: zh ? '图像工作室' : 'Image Studio',
      icon: <V2Icon name="image" size={14} />,
      onSelect: openImageModal,
    },
    {
      key: 'tools',
      label: zh ? '文档与 MCP 工具' : 'Docs & MCP tools',
      icon: <V2Icon name="plug" size={14} />,
      onSelect: openToolsModal,
    },
    { key: 'workbench', label: zh ? '指令、学习与创作工作区' : 'Instructions, study & story studio', icon: <V2Icon name="doc" size={14}/>, onSelect: () => openWorkbench('prompts') },
    {
      key: 'memories',
      label: zh ? '上下文与记忆' : 'Context & memory',
      icon: <V2Icon name="brain" size={14} />,
      onSelect: () => openSettings('memory'),
    },
  ]

  return (
    <header
      className={clsx(styles.topbar, hasWindowsCaption && styles.windowsTopbar)}
      data-tauri-drag-region={hasWindowsCaption ? 'deep' : undefined}
    >
      <div className={styles.topLeft}>
        {isMobile || siderCollapsed ? (
          <button
            type="button"
            className={styles.iconBtn}
            aria-label={zh ? '展开侧边栏' : 'Open sidebar'}
            title={zh ? '展开侧边栏' : 'Open sidebar'}
            onClick={() => (isMobile ? openMobileSider() : setSiderCollapsed(false))}
          >
            <V2Icon name="menu" size={17} />
          </button>
        ) : null}

        <div className={styles.crumbGroup}>
          {!isMobile && activeProject && activeView !== 'library' ? (
            <>
              <button
                type="button"
                className={styles.crumbProjBtn}
                title={zh ? '打开项目概览与设置' : 'Open project workspace'}
                onClick={() => openProjectPage(activeProject.id)}
              >
                {activeProject.name}
              </button>
              <span className={styles.crumbSep}>/</span>
            </>
          ) : null}
          <h1 className={styles.crumbTitle} title={title}>
            {isMobile && activeView === 'chat' && session ? (zh ? '对话' : 'Chat') :
              isMobile && activeView === 'project' ? (zh ? '项目' : 'Project') : title}
          </h1>
          {!isMobile && activeView === 'chat' && session && <TurnNavigator sessionId={session.id} zh={zh} />}
        </div>
      </div>

      <div className={styles.topRight}>
        {(!isMobile || activeView === 'chat') && <Menu options={modelMenuItems}>
          {({ toggle }) => (
            <button
              type="button"
              className={clsx(styles.ghostPill, styles.modelPill)}
              aria-label={zh ? '切换模型' : 'Switch model'}
              title={zh ? '为下一条消息选择模型' : 'Choose a model for the next message'}
              onClick={toggle}
            >
              {isMobile ? <><V2Icon name="cpu" size={16} />{zh ? '模型' : 'Model'}</> :
                <><span className={styles.modelDot} /><span className={styles.modelName}>{service.label}</span></>}
              <V2Icon name="chev-down" size={12} style={{ opacity: 0.65 }} />
            </button>
          )}
        </Menu>}

        {!isMobile && <button
          type="button"
          className={clsx(styles.ghostPill, activeView === 'library' && styles.ghostPillActive)}
          aria-label={zh ? '项目资料' : 'Project assets'}
          title={
            activeProject
              ? zh
                ? `浏览「${activeProject.name}」资料`
                : `Browse "${activeProject.name}" assets`
              : zh
                ? '浏览素材库资料'
                : 'Browse library assets'
          }
          onClick={openLibraryPage}
        >
          <V2Icon name="folder" size={14} />
          <span className={styles.filesWord}>{zh ? '资料' : 'Assets'}</span>
          <span className={styles.pillBadge}>{scopedFileCount}</span>
        </button>}

        <Menu options={moreMenuItems}>
          {({ toggle }) => (
            <button
              type="button"
              className={styles.iconBtn}
              aria-label={zh ? '对话大纲、导出与工具' : 'Outline, export & tools'}
              title={
                activeId
                  ? zh
                    ? '大纲、会话指令、图像与工具'
                    : 'Outline, instructions, images & tools'
                  : zh
                    ? '图像与文档工具'
                    : 'Images & tools'
              }
              onClick={toggle}
            >
              <V2Icon name={isMobile ? 'list' : 'more'} size={18} />
            </button>
          )}
        </Menu>
      </div>
      {hasWindowsCaption ? <WindowsCaption zh={zh} /> : null}
    </header>
  )
}
