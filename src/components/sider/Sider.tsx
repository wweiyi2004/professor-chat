import clsx from 'clsx'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTheme } from '../../app/theme.js'
import { useTranslate } from '../../i18n/index.js'
import { groupSessions } from '../../services/chat/sessionGroups.js'
import {
  moveSessionToProject,
  newChat,
  removeSession,
  renameSession,
  selectSession,
  useChatStore,
} from '../../services/chat/store.js'
import type { SessionSummary } from '../../services/chat/types.js'
import {
  createWorkspaceProject,
  selectActiveProject,
  useProjectWorkspace,
} from '../../services/project/workspace.js'
import { setSiderCollapsed, useSettings } from '../../services/settings.js'
import { Menu, type MenuOption } from '../base/Menu.js'
import { showToast } from '../base/toastState.js'
import { V2Icon } from '../base/v2Icons.js'
import { MascotAvatar } from '../brand/Mascot.js'
import {
  backToChatView,
  openLibraryPage,
  openProjectModal,
  openProjectPage,
  useWorkspaceModals,
} from '../modals/workspaceModalsState.js'
import { toggleQuickDarkTheme } from '../settings/appearanceState.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { closeMobileSider, useMobileSider } from './mobileSiderState.js'
import styles from './Sider.module.css'

const dotClassForIndex = (index: number) =>
  index % 3 === 1 ? styles.projDot2 : index % 3 === 2 ? styles.projDot3 : undefined

const ChatRow = ({
  session,
  active,
  projects,
  onSelect,
  onDragStart,
}: {
  session: SessionSummary
  active: boolean
  projects: Array<{ id: string; name: string }>
  onSelect: () => void
  onDragStart: (id: string) => void
}) => {
  const t = useTranslate()
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(session.title)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus()
      inputRef.current?.select()
    }
  }, [editing])

  const commitRename = () => {
    const trimmed = draft.trim()
    setEditing(false)
    if (trimmed && trimmed !== session.title) {
      renameSession(session.id, trimmed)
    }
  }

  const menuItems: MenuOption[] = [
    {
      key: 'rename',
      label: zh ? '重命名' : 'Rename',
      icon: <V2Icon name="edit" size={14} />,
      onSelect: () => {
        setDraft(session.title)
        setEditing(true)
      },
    },
    ...projects
      .filter((p) => p.id !== session.projectId)
      .map((p) => ({
        key: `move-${p.id}`,
        label: zh ? `移入「${p.name}」` : `Move to "${p.name}"`,
        icon: <V2Icon name="folder" size={14} />,
        onSelect: () => {
          moveSessionToProject(session.id, p.id)
          showToast(zh ? `已移入「${p.name}」` : `Moved to "${p.name}"`)
        },
      })),
    ...(session.projectId
      ? [
          {
            key: 'move-free',
            label: zh ? '移出为独立对话' : 'Move to Recent chats',
            icon: <V2Icon name="chat" size={14} />,
            onSelect: () => {
              moveSessionToProject(session.id, null)
              showToast(zh ? '已移出到最近对话' : 'Moved to Recent chats')
            },
          },
        ]
      : []),
    {
      key: 'delete',
      label: t('delete'),
      danger: true,
      icon: <V2Icon name="trash" size={14} />,
      onSelect: () => void removeSession(session.id),
    },
  ]

  return (
    <div
      className={clsx(styles.chatRow, active && styles.chatRowActive)}
      draggable={!editing}
      onDragStart={(event) => {
        event.dataTransfer.setData('text/professor-session-id', session.id)
        onDragStart(session.id)
      }}
    >
      {editing ? (
        <input
          ref={inputRef}
          className={styles.renameInput}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commitRename}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              commitRename()
            } else if (event.key === 'Escape') {
              setEditing(false)
            }
          }}
        />
      ) : (
        <>
          <button type="button" className={styles.chatBtn} onClick={onSelect}>
            <span className={styles.navLabel}>{session.title || t('untitledChat')}</span>
          </button>
          <Menu options={menuItems}>
            {({ toggle }) => (
              <button
                type="button"
                className={styles.chatRowMore}
                aria-label={zh ? '更多操作' : 'More actions'}
                title={zh ? '重命名、移动或删除' : 'Rename, move, or delete'}
                onClick={toggle}
              >
                <V2Icon name="more" size={14} />
              </button>
            )}
          </Menu>
        </>
      )}
    </div>
  )
}

const SiderContent = ({
  folded = false,
  isMobileDrawer = false,
  onCloseMobile,
}: {
  folded?: boolean
  isMobileDrawer?: boolean
  onCloseMobile?: () => void
}) => {
  const t = useTranslate()
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const theme = useTheme()
  const sessions = useChatStore((state) => state.sessions)
  const activeId = useChatStore((state) => state.activeId)
  const activeView = useWorkspaceModals((state) => state.activeView)
  const projectPageId = useWorkspaceModals((state) => state.projectPageId)
  const projects = useProjectWorkspace((state) => state.projects)
  const activeProjectId = useProjectWorkspace((state) => state.activeProjectId)

  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [creatingProject, setCreatingProject] = useState(false)
  const [newProjName, setNewProjName] = useState('')
  const [dragSessionId, setDragSessionId] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const projInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (creatingProject) {
      projInputRef.current?.focus()
    }
  }, [creatingProject])

  const projectSessionsMap = useMemo(() => {
    const map = new Map<string, SessionSummary[]>()
    for (const p of projects) {
      map.set(p.id, [])
    }
    for (const s of sessions) {
      if (s.projectId) {
        map.get(s.projectId)?.push(s)
      }
    }
    return map
  }, [projects, sessions])

  const independentGroups = useMemo(() => {
    const knownProjectIds = new Set(projects.map((p) => p.id))
    const free = sessions.filter((s) => !s.projectId || !knownProjectIds.has(s.projectId))
    return groupSessions(free, Date.now(), t)
  }, [projects, sessions, t])

  const isProjectOpen = (projectId: string) => {
    if (projectId in expanded) {
      return expanded[projectId]
    }
    return projectId === activeProjectId || projects[0]?.id === projectId
  }

  const toggleProject = (projectId: string) => {
    const cur = isProjectOpen(projectId)
    setExpanded((prev) => ({ ...prev, [projectId]: !cur }))
  }

  const handleCreateProject = async () => {
    const trimmed = newProjName.trim()
    setCreatingProject(false)
    setNewProjName('')
    if (!trimmed) {return}
    const created = await createWorkspaceProject({ name: trimmed })
    setExpanded((prev) => ({ ...prev, [created.id]: true }))
    openProjectPage(created.id)
    onCloseMobile?.()
  }

  const handleDropOnTarget = (targetProjectId: string | null, event: React.DragEvent) => {
    event.preventDefault()
    const sid = event.dataTransfer.getData('text/professor-session-id') || dragSessionId
    setDropTarget(null)
    setDragSessionId(null)
    if (!sid) {return}
    moveSessionToProject(sid, targetProjectId)
    if (targetProjectId) {
      setExpanded((prev) => ({ ...prev, [targetProjectId]: true }))
    }
    showToast(
      targetProjectId
        ? zh
          ? '已将对话移入项目'
          : 'Moved chat into project'
        : zh
          ? '已移出为独立对话'
          : 'Moved to Recent chats'
    )
  }

  const handleNewChat = (projectId: string | null) => {
    selectActiveProject(projectId)
    newChat()
    backToChatView()
    onCloseMobile?.()
  }

  const handleSelectSession = (s: SessionSummary) => {
    selectActiveProject(s.projectId ?? null)
    selectSession(s.id)
    backToChatView()
    onCloseMobile?.()
  }

  const handleOpenSettings = () => {
    onCloseMobile?.()
    openSettings('models')
  }

  return (
    <aside
      className={clsx(styles.rail, folded && styles.railFolded)}
      aria-label={zh ? '工作空间导航' : 'Workspace navigation'}
    >
      <div className={styles.railHead}>
        <button
          type="button"
          className={styles.brandMark}
          aria-label={folded ? (zh ? '展开侧边栏' : 'Open sidebar') : 'Professor Chat'}
          title={folded ? (zh ? '展开侧边栏' : 'Open sidebar') : 'Professor Chat'}
          onClick={() => {
            if (folded) {
              setSiderCollapsed(false)
            } else {
              backToChatView()
              newChat()
            }
          }}
        >
          <MascotAvatar size={26} />
        </button>
        {!folded ? <span className={styles.brandTitle}>Professor Chat</span> : null}
        {!folded ? (
          <button
            type="button"
            className={clsx(styles.iconBtn, styles.headToggle)}
            aria-label={zh ? '收起侧边栏' : 'Collapse sidebar'}
            title={zh ? '收起侧边栏' : 'Collapse sidebar'}
            onClick={() => (isMobileDrawer ? onCloseMobile?.() : setSiderCollapsed(true))}
          >
            <V2Icon name="sidebar" size={16} />
          </button>
        ) : null}
      </div>

      <button
        type="button"
        className={styles.newChatBtn}
        aria-label={t('newChat')}
        title={t('newChat')}
        onClick={() => handleNewChat(null)}
      >
        <V2Icon name="edit" size={15} className={styles.newChatIcon} />
        {!folded ? <span>{zh ? '新建对话' : t('newChat')}</span> : null}
      </button>

      <button
        type="button"
        className={styles.navItem}
        aria-label={zh ? '搜索会话' : 'Search chats'}
        title={zh ? '搜索会话 (Ctrl K)' : 'Search chats (Ctrl K)'}
        onClick={() => {
          onCloseMobile?.()
          openProjectModal('search')
        }}
      >
        <V2Icon name="search" size={15} className={styles.navIcon} />
        {!folded ? (
          <>
            <span className={styles.navLabel}>{zh ? '搜索会话' : 'Search'}</span>
            <kbd className={styles.kbdHint}>Ctrl K</kbd>
          </>
        ) : null}
      </button>

      <button
        type="button"
        className={clsx(styles.navItem, activeView === 'library' && styles.navItemActive)}
        aria-label={zh ? '素材库' : 'Library'}
        title={zh ? '素材库与资料' : 'Library & Assets'}
        onClick={() => {
          openLibraryPage()
          onCloseMobile?.()
        }}
      >
        <V2Icon name="library" size={15} className={styles.navIcon} />
        {!folded ? <span className={styles.navLabel}>{zh ? '素材库' : 'Library'}</span> : null}
      </button>

      {!folded ? (
        <div className={styles.railScroll}>
          <div className={styles.railSectionRow}>
            <span className={styles.railSection}>{zh ? '项目' : 'Projects'}</span>
            <button
              type="button"
              className={styles.railSecAdd}
              aria-label={zh ? '新建项目' : 'New project'}
              title={zh ? '新建项目' : 'New project'}
              onClick={() => setCreatingProject((prev) => !prev)}
            >
              <V2Icon name="plus" size={14} />
            </button>
          </div>

          {creatingProject ? (
            <div className={styles.inlineCreate}>
              <input
                ref={projInputRef}
                className={styles.inlineCreateInput}
                placeholder={zh ? '项目名称…' : 'Project name…'}
                value={newProjName}
                onChange={(e) => setNewProjName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    void handleCreateProject()
                  } else if (e.key === 'Escape') {
                    setCreatingProject(false)
                    setNewProjName('')
                  }
                }}
              />
              <button
                type="button"
                className={styles.inlineCreateBtn}
                onClick={() => void handleCreateProject()}
              >
                {zh ? '创建' : 'Add'}
              </button>
            </div>
          ) : null}

          {projects.map((p, idx) => {
            const children = projectSessionsMap.get(p.id) ?? []
            const isOpen = isProjectOpen(p.id)
            const hasActive =
              (activeView === 'project' && projectPageId === p.id) ||
              (activeView === 'chat' && children.some((c) => c.id === activeId))
            return (
              <div
                key={p.id}
                className={clsx(styles.projGroup, hasActive && styles.projGroupActive)}
              >
                <div
                  className={clsx(styles.projRow, dropTarget === p.id && styles.dropTarget)}
                  onDragOver={(e) => {
                    e.preventDefault()
                    setDropTarget(p.id)
                  }}
                  onDragLeave={() => setDropTarget((cur) => (cur === p.id ? null : cur))}
                  onDrop={(e) => handleDropOnTarget(p.id, e)}
                >
                  <button
                    type="button"
                    className={styles.projToggleBtn}
                    aria-expanded={isOpen}
                    onClick={() => toggleProject(p.id)}
                  >
                    <V2Icon
                      name="chev-right"
                      size={13}
                      className={clsx(styles.projChev, isOpen && styles.projChevOpen)}
                    />
                    <i className={clsx(styles.projDot, dotClassForIndex(idx))} />
                    <span className={styles.navLabel}>{p.name}</span>
                    {!isOpen && children.length > 0 ? (
                      <span className={styles.navCount}>{children.length}</span>
                    ) : null}
                  </button>
                  <span className={styles.projActions}>
                    <button
                      type="button"
                      className={styles.projMiniBtn}
                      aria-label={zh ? `在「${p.name}」下新建对话` : `New chat in ${p.name}`}
                      title={zh ? '在此项目下新建对话' : 'New chat in project'}
                      onClick={() => handleNewChat(p.id)}
                    >
                      <V2Icon name="plus" size={13} />
                    </button>
                    <button
                      type="button"
                      className={styles.projMiniBtn}
                      aria-label={zh ? `${p.name} 项目设置` : `${p.name} settings`}
                      title={zh ? '项目说明、资料与项目记忆' : 'Project workspace & settings'}
                      onClick={() => {
                        selectActiveProject(p.id)
                        openProjectPage(p.id)
                        onCloseMobile?.()
                      }}
                    >
                      <V2Icon name="settings" size={13} />
                    </button>
                  </span>
                </div>
                {isOpen ? (
                  <div className={styles.projChildren}>
                    {children.length > 0 ? (
                      children.map((child) => (
                        <ChatRow
                          key={child.id}
                          session={child}
                          active={activeView === 'chat' && activeId === child.id}
                          projects={projects}
                          onSelect={() => handleSelectSession(child)}
                          onDragStart={setDragSessionId}
                        />
                      ))
                    ) : (
                      <div className={styles.projEmpty}>
                        {zh ? '暂无对话，点右侧 + 新建' : 'No chats yet · click +'}
                      </div>
                    )}
                  </div>
                ) : null}
              </div>
            )
          })}

          <div
            className={clsx(dropTarget === 'free' && styles.dropTarget)}
            onDragOver={(e) => {
              e.preventDefault()
              setDropTarget('free')
            }}
            onDragLeave={() => setDropTarget((cur) => (cur === 'free' ? null : cur))}
            onDrop={(e) => handleDropOnTarget(null, e)}
          >
            <div className={styles.railSectionRow}>
              <span className={styles.railSection}>{zh ? '最近对话' : 'Recent chats'}</span>
            </div>
            {independentGroups.length > 0 ? (
              independentGroups.map((group) => (
                <div key={group.key}>
                  <div className={styles.timeSublabel}>
                    {group.key === 'today'
                      ? t('sessionHistoryTimelineLabelToday')
                      : group.key === 'yesterday'
                        ? t('sessionHistoryTimelineLabelYesterday')
                        : group.key === '7days'
                          ? t('sessionHistoryTimelineLabel7days')
                          : group.key === '30days'
                            ? t('sessionHistoryTimelineLabel30days')
                            : group.label}
                  </div>
                  {group.sessions.map((s) => (
                    <ChatRow
                      key={s.id}
                      session={s}
                      active={activeView === 'chat' && activeId === s.id}
                      projects={projects}
                      onSelect={() => handleSelectSession(s)}
                      onDragStart={setDragSessionId}
                    />
                  ))}
                </div>
              ))
            ) : (
              <div className={styles.projEmpty} style={{ padding: '4px 10px' }}>
                {zh ? '点击上方「新建对话」开始自由聊天' : 'Start a new independent chat'}
              </div>
            )}
          </div>
        </div>
      ) : null}

      <div className={styles.railFoot}>
        <button
          type="button"
          className={styles.navItem}
          aria-label={t('settings')}
          title={t('settings')}
          onClick={handleOpenSettings}
        >
          <V2Icon name="settings" size={15} className={styles.navIcon} />
          {!folded ? <span className={styles.navLabel}>{t('settings')}</span> : null}
        </button>
        <button
          type="button"
          className={styles.iconBtn}
          aria-label={zh ? '切换夜间/日间主题' : 'Toggle light/dark theme'}
          title={zh ? '切换夜间/日间主题' : 'Toggle light/dark theme'}
          onClick={() => toggleQuickDarkTheme(theme === 'dark')}
        >
          <V2Icon name={theme === 'dark' ? 'sun' : 'moon'} size={16} />
        </button>
      </div>
    </aside>
  )
}

export const Sider = ({ folded = false }: { folded?: boolean }) => <SiderContent folded={folded} />

export const MobileSider = () => {
  const open = useMobileSider((state) => state.open)
  if (!open) {
    return null
  }
  return (
    <>
      <div className={styles.mobileScrim} onClick={closeMobileSider} aria-hidden="true" />
      <div className={styles.mobileDrawer}>
        <SiderContent isMobileDrawer onCloseMobile={closeMobileSider} />
      </div>
    </>
  )
}
