import { invoke } from '@tauri-apps/api/core'
import { openUrl } from '@tauri-apps/plugin-opener'
import { create } from 'zustand'
import { openSettings } from '../components/settings/settingsDialogState.js'
import {
  openLibraryPage,
  openProjectPage,
  useWorkspaceModals,
} from '../components/modals/workspaceModalsState.js'
import { inNativeHost } from './api/nativeModelTransport.js'
import {
  prepareUiReload,
  reopenChatAfterShutdownError,
  selectSession,
  useChatStore,
} from './chat/store.js'
import {
  flushProjectWorkspace,
  selectActiveProject,
  useProjectWorkspace,
} from './project/workspace.js'
import { currentWorkspace } from './workspaceCopies.js'

export const releasePage = 'https://github.com/wweiyi2004/professor-chat/releases'
const autoKey = 'professor-chat:update:auto'
const attemptKey = 'professor-chat:update:last-attempt'
const checkedKey = 'professor-chat:update:last-checked'
const offerKey = 'professor-chat:update:available-version'
const returnKey = 'professor-chat:update:return'
const day = 24 * 60 * 60 * 1000

const read = (key: string) => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
const write = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* In-memory preferences still work. */
  }
}

export interface InstalledUpdate {
  nativeVersion: string
  uiVersion: string
  platform: string
  canRollback: boolean
}
export interface AvailableUpdate {
  kind: 'current' | 'hot' | 'installer'
  version: string
  nativeVersion: string
  uiVersion: string
  releaseUrl: string
  installerUrl?: string
  notes: string
}
interface State {
  automatic: boolean
  installed: InstalledUpdate | null
  available: AvailableUpdate | null
  checkedAt: number
  rememberedVersion: string
  phase: 'idle' | 'checking' | 'applying' | 'rollingBack'
  error: string
}
export const useUpdates = create<State>(() => ({
  automatic: read(autoKey) !== 'false',
  installed: null,
  available: null,
  checkedAt: Number(read(checkedKey)) || 0,
  rememberedVersion: read(offerKey) ?? '',
  phase: 'idle',
  error: '',
}))
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function setAutomaticUpdates(value: boolean) {
  write(autoKey, String(value))
  useUpdates.setState({ automatic: value })
  if (value) {
    void checkUpdates()
  }
}

export async function readInstalledUpdate() {
  if (!inNativeHost()) {
    return
  }
  try {
    const installed = await invoke<InstalledUpdate>('update_status')
    if (useUpdates.getState().rememberedVersion === installed.uiVersion) {
      write(offerKey, '')
      useUpdates.setState({ rememberedVersion: '' })
    }
    useUpdates.setState({ installed })
  } catch (error) {
    useUpdates.setState({ error: errorText(error) })
  }
}

export async function checkUpdates() {
  if (!inNativeHost() || useUpdates.getState().phase !== 'idle') {
    return
  }
  useUpdates.setState({ phase: 'checking', error: '' })
  write(attemptKey, String(Date.now()))
  try {
    const available = await invoke<AvailableUpdate>('update_check')
    const checkedAt = Date.now()
    const rememberedVersion = available.kind === 'current' ? '' : available.version
    write(checkedKey, String(checkedAt))
    write(offerKey, rememberedVersion)
    useUpdates.setState({ available, checkedAt, rememberedVersion })
  } catch (error) {
    useUpdates.setState({ error: errorText(error) })
  } finally {
    useUpdates.setState({ phase: 'idle' })
  }
}

export function bindUpdateMonitor() {
  if (!inNativeHost()) {
    return () => {}
  }
  const ticket =
    document.querySelector<HTMLMetaElement>('meta[name="professor-chat-update-boot"]')?.content ??
    null
  void invoke('update_ready', { bootId: ticket }).catch(() => {})
  void readInstalledUpdate()
  try {
    const restored = sessionStorage.getItem(returnKey)
    if (restored) {
      sessionStorage.removeItem(returnKey)
      const value = JSON.parse(restored)
      if (value.workspace === currentWorkspace) {
        if (
          value.projectId &&
          useProjectWorkspace.getState().projects.some((p) => p.id === value.projectId)
        ) {
          selectActiveProject(value.projectId)
        }
        if (value.sessionId) {
          selectSession(value.sessionId)
        }
        if (value.view === 'library') {
          openLibraryPage()
        }
        if (
          value.view === 'project' &&
          useProjectWorkspace.getState().projects.some((p) => p.id === value.projectPageId)
        ) {
          openProjectPage(value.projectPageId)
        }
        openSettings('updates')
      }
    }
  } catch {
    /* An old return target does not affect app startup. */
  }
  const due = () => {
    if (
      !useUpdates.getState().automatic ||
      document.visibilityState !== 'visible' ||
      !navigator.onLine
    ) {
      return
    }
    const successful = Number(read(checkedKey)) || 0
    const attempt = Number(read(attemptKey)) || 0
    if (Date.now() - successful >= day && Date.now() - attempt >= 60 * 60 * 1000) {
      void checkUpdates()
    }
  }
  const first = setTimeout(due, 6000)
  const recurring = setInterval(due, 60 * 60 * 1000)
  window.addEventListener('online', due)
  document.addEventListener('visibilitychange', due)
  return () => {
    clearTimeout(first)
    clearInterval(recurring)
    window.removeEventListener('online', due)
    document.removeEventListener('visibilitychange', due)
  }
}

export async function changeUiVersion(rollback = false) {
  const { available, installed, phase } = useUpdates.getState()
  if (
    !inNativeHost() ||
    phase !== 'idle' ||
    (rollback ? !installed?.canRollback : available?.kind !== 'hot')
  ) {
    return
  }
  useUpdates.setState({ phase: rollback ? 'rollingBack' : 'applying', error: '' })
  let locked = false
  try {
    await prepareUiReload()
    locked = true
    await flushProjectWorkspace()
    const { activeView, projectPageId } = useWorkspaceModals.getState()
    const position = {
      workspace: currentWorkspace,
      sessionId: useChatStore.getState().activeId,
      projectId: useProjectWorkspace.getState().activeProjectId,
      view: activeView,
      projectPageId,
    }
    if (rollback) {
      await invoke('update_rollback')
    } else {
      await invoke('update_apply', { expectedVersion: available?.version })
    }
    try {
      sessionStorage.setItem(returnKey, JSON.stringify(position))
    } catch {
      /* Content is already saved. */
    }
    window.location.reload()
  } catch (error) {
    if (locked) {
      reopenChatAfterShutdownError()
    }
    useUpdates.setState({ phase: 'idle', error: errorText(error) })
  }
}

export async function openUpdateDownload(url = releasePage) {
  // Even persisted display state or a malformed IPC result cannot open another origin.
  if (
    url !== releasePage &&
    !/^https:\/\/github\.com\/wweiyi2004\/professor-chat\/releases\/(?:tag\/v\d+\.\d+\.\d+|download\/v\d+\.\d+\.\d+\/[A-Za-z0-9._-]+)$/.test(
      url
    )
  ) {
    useUpdates.setState({ error: 'UPDATE_INVALID' })
    return
  }
  try {
    await openUrl(url)
  } catch (error) {
    useUpdates.setState({ error: errorText(error) })
  }
}

export function updateErrorMessage(error: string, zh: boolean) {
  const choices: Array<[string, string, string]> = [
    [
      'BUSY',
      '请等待当前回复、文件读取或工作区操作结束，再应用更新。',
      'Wait for the current reply or workspace operation to finish before updating.',
    ],
    [
      'OFFLINE',
      '暂时无法连接 GitHub。现有版本仍可使用，可以稍后重试。',
      'GitHub is unreachable. Your installed version remains available; try again later.',
    ],
    [
      'INVALID',
      '更新签名或文件校验失败。已保留当前版本。',
      'Update verification failed. The current version was kept.',
    ],
    [
      'INCOMPATIBLE',
      '此更新需要新版安装包，请从发布页下载。',
      'This update needs a newer installer. Download it from Releases.',
    ],
    ['STALE', '发布版本已变化，请重新检查更新。', 'The release changed. Check for updates again.'],
    [
      'STORAGE',
      '无法保存更新或工作区。请检查剩余存储空间后重试。',
      'Could not save the update or workspace. Check your available storage and try again.',
    ],
  ]
  const match = choices.find(([code]) => error.includes('UPDATE_' + code))
  return match ? match[zh ? 1 : 2] : (zh ? '更新操作失败：' : 'Update failed: ') + error
}
