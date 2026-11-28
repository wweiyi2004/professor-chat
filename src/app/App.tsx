import { bindUpdateMonitor } from '../services/updates.js'
import { useEffect, useState } from 'react'
import { useTranslate } from '../i18n/index.js'
import { useSettings } from '../services/settings.js'
import { useIsMobile, useMobileViewport, usePreventPageScroll } from './viewport.js'
import { useBackLayers } from './useBackLayers.js'
import {
  bindChatPersistence,
  initChat,
  getComposerOptions,
  newChat,
  prepareChatShutdown,
  reopenChatAfterShutdownError,
  retrySaveSessions,
  selectSession,
  useChatStore,
} from '../services/chat/store.js'
import { addDraftFiles, appendDraftText, getDraft, getDraftKey, queueDraftFiles } from '../services/chat/drafts.js'
import { prepareAttachmentSelection } from '../services/chat/inlineAttachments.js'
import { useProjectWorkspace } from '../services/project/workspace.js'
import {
  buildShareDraft,
  consumePendingShares,
  deleteSharedFile,
  isAndroidHost,
  onNotificationRoute,
  onShareReceived,
  readSharedFileBase64,
  takeNotificationRoute,
} from '../services/platform/android.js'
import type { NotificationRoute, SharedPayload } from '../services/platform/types.js'
import { SourceInspector } from '../components/search/SourceInspector.js'
import { closeSearchPanel, useSearchPanel } from '../components/search/searchPanelState.js'
import { bindWindowsShutdown, onWindowsShutdownError } from '../services/windowsPlatform.js'
import { SessionView } from '../components/session/SessionView.js'
import { SessionInstructionModal } from '../components/session/SessionInstruction.js'
import { WorkbenchModal } from '../components/tools/Workbench.js'
import { TopBar } from '../components/session/TopBar.js'
import { ProjectPage } from '../components/project/ProjectPage.js'
import { LibraryPage } from '../components/project/LibraryPage.js'
import { openConnectionSetupIfNeeded } from '../components/settings/settingsDialogState.js'
import { SettingsDialog } from '../components/settings/SettingsDialog.js'
import { ProjectWorkspaceModal } from '../components/project/ProjectWorkspaceModal.js'
import { ImageStudioModal } from '../components/image/ImageStudioModal.js'
import { DocumentToolsModal } from '../components/tools/DocumentToolsModal.js'
import { WorkspaceSecondaryModals } from '../components/modals/WorkspaceSecondaryModals.js'
import {
  backToChatView,
  closeSourcePreview,
  openProjectModal,
  requestScrollToMessage,
  useWorkspaceModals,
} from '../components/modals/workspaceModalsState.js'
import { Toast } from '../components/base/Toast.js'
import { showToast } from '../components/base/toastState.js'
import { onUploadNotice } from '../services/attachments.js'
import { Button } from '../components/base/Button.js'
import { closeTopModal, useModalCount } from '../components/base/Modal.js'
import { stopReadAloud } from '../services/speech/readAloud.js'
import { closeMobileSider, useMobileSider } from '../components/sider/mobileSiderState.js'
import { MobileSider, Sider } from '../components/sider/Sider.js'
import styles from './App.module.css'

const decodeBase64Bytes = (encoded: string): Uint8Array => {
  const binary = atob(encoded)
  return Uint8Array.from(binary, (char) => char.charCodeAt(0))
}

const applyAndroidRoute = (route: NotificationRoute | null) => {
  if (!route) {
    return
  }
  void initChat().then(() => {
    backToChatView()
    selectSession(route.sessionId)
    if (route.replyId) {
      requestScrollToMessage(route.sessionId, route.replyId)
    }
  })
}

const applyAndroidShares = async (payloads: SharedPayload[]) => {
  if (payloads.length === 0) {
    return
  }
  await initChat()
  backToChatView()
  const state = useChatStore.getState()
  const isStreaming = state.activeId !== null && Object.hasOwn(state.streaming, state.activeId)
  const targetSessionId = isStreaming ? null : state.activeId
  const draftKey = getDraftKey(targetSessionId, useProjectWorkspace.getState().activeProjectId)
  if (isStreaming) {
    newChat()
  }
  await queueDraftFiles(draftKey, async valid => {
    const files: File[] = []
    for (const payload of payloads) {
      const draft = buildShareDraft(payload)
      if (draft.text) {
        appendDraftText(draftKey, draft.text)
      }
      for (const item of draft.files) {
        try {
          const data = await readSharedFileBase64(item.localPath)
          const bytes = decodeBase64Bytes(data.base64)
          files.push(
            new File([bytes as BlobPart], item.name || 'shared-file', {
              type: item.mimeType || 'application/octet-stream',
            })
          )
        } catch (error) {
          showToast(error instanceof Error ? error.message : String(error))
        } finally {
          void deleteSharedFile(item.localPath).catch(() => {})
        }
      }
    }
    if (files.length > 0) {
      const existing = getDraft(draftKey).attachments
      const { service } = getComposerOptions(targetSessionId)
      const selection = await prepareAttachmentSelection(
        files, existing.length, service.capabilities, useSettings.getState().locale === 'zh-CN',
        existing.reduce((total, attachment) => total + attachment.file.size, 0),
      )
      if (!valid()) { return }
      if (selection.problems.length) { showToast(selection.problems.join(' · ')) }
      const error = addDraftFiles(draftKey, selection.files, null)
      if (error) {
        showToast(error)
      }
    }
  })
}

export const App = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const locale = useSettings((state) => state.locale)
  // 移动端侧边栏以独立抽屉管理开合状态；桌面端收起时保留 58px 窄工具轨
  const siderCollapsed = useSettings((state) => state.siderCollapsed) && !isMobile
  const ready = useChatStore((state) => state.ready)
  useEffect(() => ready ? bindUpdateMonitor() : undefined, [ready])
  const initError = useChatStore((state) => state.initError)
  const saveError = useChatStore((state) => Object.values(state.sessionSaveErrors).some(Boolean))
  const importingHistory = useChatStore((state) => state.importingHistory)
  const session = useChatStore((state) =>
    state.activeId !== null && Object.hasOwn(state.sessionCache, state.activeId)
      ? state.sessionCache[state.activeId]
      : undefined
  )
  const sessionLoadError = useChatStore((state) =>
    state.activeId === null ? false : state.sessionLoadErrors[state.activeId] === true
  )
  const frameRef = useMobileViewport(isMobile)
  const streaming = useChatStore((state) =>
    state.activeId === null ? false : Object.hasOwn(state.streaming, state.activeId)
  )
  const activeId = useChatStore((state) => state.activeId)
  const activeProjectId = useProjectWorkspace((state) => state.activeProjectId)
  const activeView = useWorkspaceModals((state) => state.activeView)
  const sourcePreviewOpen = useWorkspaceModals((state) => state.previewSource !== null)
  const modalCount = useModalCount()
  const mobileSiderOpen = useMobileSider((state) => state.open)
  const searchOpen = useSearchPanel((state) => state.entry !== null)
  const [instructionOpen, setInstructionOpen] = useState(false)
  usePreventPageScroll(isMobile)
  useBackLayers(
    isAndroidHost() ? 'android' : isMobile ? 'browser' : 'none',
    modalCount > 0 || sourcePreviewOpen || searchOpen || mobileSiderOpen || activeView !== 'chat',
    () => {
      if (closeTopModal()) {
        return
      }
      if (useWorkspaceModals.getState().previewSource || useSearchPanel.getState().entry !== null) {
        closeSourcePreview()
        closeSearchPanel()
      } else if (useMobileSider.getState().open) {
        closeMobileSider()
      } else {
        backToChatView()
      }
    }
  )

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  // 全局 Ctrl+K / Cmd+K 唤起会话命令检索
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        openProjectModal('search')
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  useEffect(() => {
    if (!isAndroidHost()) {
      return
    }
    void takeNotificationRoute().then(applyAndroidRoute).catch(() => {})
    void consumePendingShares()
      .then((items) => applyAndroidShares(items))
      .catch(() => {})
    const unlistenRoute = onNotificationRoute(applyAndroidRoute)
    const unlistenShare = onShareReceived((payload) => {
      void applyAndroidShares([payload])
    })
    return () => {
      void unlistenRoute.then((dispose) => dispose()).catch(() => {})
      void unlistenShare.then((dispose) => dispose()).catch(() => {})
    }
  }, [])

  // 文件数、存储空间达到上限时，附件上只显示「上传失败」，原因用 toast 说明
  useEffect(() => onUploadNotice(showToast), [])
  useEffect(bindChatPersistence, [])
  useEffect(() => bindWindowsShutdown(prepareChatShutdown), [])
  useEffect(() => {
    const unlisten = onWindowsShutdownError((message) => {
      reopenChatAfterShutdownError()
      showToast(message)
    })
    return () => {
      void unlisten.then((dispose) => dispose()).catch(() => {})
    }
  }, [])

  // 搜索结果面板只属于当前会话
  useEffect(closeSearchPanel, [activeId])
  useEffect(closeSourcePreview, [activeId, activeId ? session?.projectId : activeProjectId])
  // 切换会话时停止朗读并关闭会话指令弹窗
  useEffect(() => {
    stopReadAloud()
    setInstructionOpen(false)
  }, [activeId])
  // 移动端选中会话、切换布局后收起抽屉
  useEffect(closeMobileSider, [activeId, isMobile])

  useEffect(() => {
    void initChat()
    void openConnectionSetupIfNeeded()
  }, [])

  return (
    <>
      <div ref={frameRef} className={styles.frame}>
        {isMobile ? <MobileSider /> : <Sider folded={siderCollapsed} />}
        <main className={styles.main}>
          {saveError ? (
            <div className={styles.saveError} role="alert">
              <span>{t('sessionSaveFailed')}</span>
              <Button
                variant="outlined"
                size="s"
                disabled={importingHistory}
                onClick={retrySaveSessions}
              >
                {t('retry')}
              </Button>
            </div>
          ) : null}
          <TopBar onOpenInstruction={() => setInstructionOpen(true)} />
          <div className={styles.paneRow}>
            <div className={styles.workspace}>
              {!ready || (activeView === 'chat' && activeId !== null && !session) ? (
                <div className={styles.loadingView}>
                  <div className={styles.loadingState} role="status" aria-live="polite">
                    <span>
                      {(!ready ? initError : sessionLoadError)
                        ? t(!ready ? 'sessionListLoadFailed' : 'sessionLoadFailed')
                        : t('sessionLoading')}
                    </span>
                    {(!ready ? initError : sessionLoadError) ? (
                      <Button
                        variant="outlined"
                        size="m"
                        onClick={() => {
                          if (!ready) {
                            void initChat()
                          } else if (activeId !== null) {
                            selectSession(activeId)
                          }
                        }}
                      >
                        {t('retry')}
                      </Button>
                    ) : null}
                  </div>
                </div>
              ) : activeView === 'project' ? (
                <ProjectPage />
              ) : activeView === 'library' ? (
                <LibraryPage />
              ) : (
                <SessionView session={session ?? null} streaming={streaming} />
              )}
            </div>
            <SourceInspector />
          </div>
        </main>
      </div>
      {session ? (
        <SessionInstructionModal
          open={instructionOpen}
          sessionId={session.id}
          current={session.systemInstruction}
          onClose={() => setInstructionOpen(false)}
        />
      ) : null}
      <WorkbenchModal />
      <SettingsDialog />
      <ProjectWorkspaceModal />
      <ImageStudioModal />
      <DocumentToolsModal />
      <WorkspaceSecondaryModals />
      <Toast />
    </>
  )
}
