import { create } from 'zustand'
import { selectSession, useChatStore } from '../../services/chat/store.js'
import { selectActiveProject } from '../../services/project/workspace.js'
import type { Source } from '../../services/chat/view.js'

export type ProjectModalTab = 'projects' | 'assets' | 'memories' | 'search' | 'outline' | 'export'
export type MainPageView = 'chat' | 'project' | 'library'
export type MessageLocation = { headingIndex?: number; quoteText?: string; blockIndex?: number }

type WorkspaceModalsState = {
  activeView: MainPageView
  projectPageId: string | null
  projectTab: ProjectModalTab | null
  imageModalOpen: boolean
  toolsModalOpen: boolean
  previewSource: { source: Source; title: string; content: string; assetId?: string } | null
  shareDraft: { title: string; text: string } | null
  scrollTarget: (MessageLocation & { sessionId: string; messageId: string; nonce: number }) | null
}

export const useWorkspaceModals = create<WorkspaceModalsState>(() => ({
  activeView: 'chat',
  projectPageId: null,
  projectTab: null,
  imageModalOpen: false,
  toolsModalOpen: false,
  previewSource: null,
  shareDraft: null,
  scrollTarget: null,
}))

export const openProjectPage = (projectId: string | null) =>
  useWorkspaceModals.setState({
    activeView: 'project',
    projectPageId: projectId,
    projectTab: null,
    imageModalOpen: false,
    toolsModalOpen: false,
  })

export const openLibraryPage = () =>
  useWorkspaceModals.setState({
    activeView: 'library',
    projectTab: null,
    imageModalOpen: false,
    toolsModalOpen: false,
  })

export const backToChatView = () =>
  useWorkspaceModals.setState({ activeView: 'chat' })

export const openProjectModal = (tab: ProjectModalTab = 'projects') => {
  if (tab === 'projects') {
    useWorkspaceModals.setState({
      activeView: 'project',
      projectTab: null,
      imageModalOpen: false,
      toolsModalOpen: false,
    })
    return
  }
  if (tab === 'assets') {
    useWorkspaceModals.setState({
      activeView: 'library',
      projectTab: null,
      imageModalOpen: false,
      toolsModalOpen: false,
    })
    return
  }
  useWorkspaceModals.setState({ projectTab: tab, imageModalOpen: false, toolsModalOpen: false })
}

export const closeProjectModal = () => useWorkspaceModals.setState({ projectTab: null })

export const openImageModal = () =>
  useWorkspaceModals.setState({ imageModalOpen: true, projectTab: null, toolsModalOpen: false })

export const closeImageModal = () => useWorkspaceModals.setState({ imageModalOpen: false })

export const openToolsModal = () =>
  useWorkspaceModals.setState({ toolsModalOpen: true, projectTab: null, imageModalOpen: false })

export const closeToolsModal = () => useWorkspaceModals.setState({ toolsModalOpen: false })

export const openSourcePreview = (previewSource: WorkspaceModalsState['previewSource']) =>
  useWorkspaceModals.setState({ previewSource })

export const closeSourcePreview = () => useWorkspaceModals.setState({ previewSource: null })

export const openMessageShare = (shareDraft: WorkspaceModalsState['shareDraft']) =>
  useWorkspaceModals.setState({ shareDraft })

export const closeMessageShare = () => useWorkspaceModals.setState({ shareDraft: null })

let scrollRequestSerial = 0
export const requestScrollToMessage = (sessionId: string, messageId: string, location?: MessageLocation) => {
  const state = useChatStore.getState()
  if (state.activeId !== sessionId) {
    const session = state.sessions.find((item) => item.id === sessionId)
    if (!session || state.importingHistory) { return false }
    selectActiveProject(session.projectId ?? null)
    selectSession(sessionId)
  }
  useWorkspaceModals.setState({
    activeView: 'chat',
    scrollTarget: { sessionId, messageId, ...location, nonce: ++scrollRequestSerial },
  })
  return true
}

export const clearScrollTarget = (nonce: number) => {
  if (useWorkspaceModals.getState().scrollTarget?.nonce === nonce) {
    useWorkspaceModals.setState({ scrollTarget: null })
  }
}

export const closeAnyWorkspaceModal = (): boolean => {
  const s = useWorkspaceModals.getState()
  if (s.previewSource) {
    useWorkspaceModals.setState({ previewSource: null })
    return true
  }
  if (s.shareDraft) {
    useWorkspaceModals.setState({ shareDraft: null })
    return true
  }
  if (s.projectTab || s.imageModalOpen || s.toolsModalOpen) {
    useWorkspaceModals.setState({
      projectTab: null,
      imageModalOpen: false,
      toolsModalOpen: false,
    })
    return true
  }
  if (s.activeView !== 'chat') {
    useWorkspaceModals.setState({ activeView: 'chat' })
    return true
  }
  return false
}
