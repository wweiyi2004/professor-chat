import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import type {
  AndroidPlatformEvent,
  FontBinaryData,
  FontInstallRequest,
  GenerationControlAction,
  GenerationTaskFinish,
  GenerationTaskInfo,
  GenerationTaskStart,
  GenerationTaskUpdate,
  InstalledFont,
  NotificationPermissionStatus,
  NotificationRoute,
  ShareDraft,
  SharedFileData,
  SharedPayload,
  WindowInsetsSnapshot,
} from './types.js'

export const ANDROID_PLATFORM_EVENT = 'professor-chat://android-event'
export const ANDROID_SHARE_EVENT = 'professor-chat://share-received'
export const ANDROID_NOTIFICATION_ROUTE_EVENT = 'professor-chat://notification-route'
export const ANDROID_GENERATION_ACTION_EVENT = 'professor-chat://generation-action'
export const ANDROID_WINDOW_INSETS_EVENT = 'professor-chat://window-insets'

export const isAndroidHost = (): boolean => {
  if (typeof window === 'undefined' || !isTauri()) {
    return false
  }
  return /android/i.test(window.navigator.userAgent)
}

const requireAndroidHost = (): void => {
  if (!isAndroidHost()) {
    throw new Error('Android host bridge is only available in Android Tauri builds')
  }
}

const listenTyped = <T>(eventName: string, handler: (payload: T) => void): Promise<UnlistenFn> => {
  if (!isAndroidHost()) {
    return Promise.resolve(() => {})
  }
  return listen<T>(eventName, (event) => {
    handler(event.payload)
  })
}

export const base64ToUint8Array = (base64: string): Uint8Array => {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

/** Stream data to the host, then let Android choose the destination using SAF. */
export const saveAndroidBlob = async (filename: string, blob: Blob): Promise<boolean> => {
  requireAndroidHost()
  const chunkSize = 256 * 1024
  if (blob.size > 512 * 1024 * 1024) {
    throw new Error('The document exceeds the local export size limit')
  }
  const ticket = await invoke<string>('android_save_begin')
  const encoder = new TextEncoder()
  try {
    for (let offset = 0; offset < blob.size; offset += chunkSize) {
      const data = new Uint8Array(await blob.slice(offset, offset + chunkSize).arrayBuffer())
      const header = encoder.encode(JSON.stringify({ ticket, offset }))
      const frame = new Uint8Array(4 + header.length + data.length)
      new DataView(frame.buffer).setUint32(0, header.length, true)
      frame.set(header, 4)
      frame.set(data, 4 + header.length)
      await invoke('android_save_append', frame)
    }
    return await invoke<boolean>('android_save_finish', {
      ticket,
      filename,
      mimeType: blob.type || 'application/octet-stream',
      size: blob.size,
    })
  } finally {
    await invoke('android_save_cancel', { ticket }).catch(() => {})
  }
}

export const buildShareDraft = (payload: SharedPayload): ShareDraft => {
  const parts: string[] = []
  const subject = payload.subject?.trim()
  const text = payload.text?.trim()
  if (subject && (!text || !text.includes(subject))) {
    parts.push(subject)
  }
  if (text) {
    parts.push(text)
  }
  const combinedText = parts.join('\n\n')
  const extraUrls = payload.urls.filter((url) => url && !combinedText.includes(url))
  const finalText = [...parts, ...extraUrls].join('\n\n')
  return {
    id: payload.id,
    text: finalText,
    urls: payload.urls,
    files: payload.files,
  }
}

export const hasCredential = (serviceId: string): Promise<boolean> => {
  requireAndroidHost()
  return invoke<boolean>('android_credential_has', { serviceId })
}

export const setCredential = async (serviceId: string, secret: string): Promise<void> => {
  requireAndroidHost()
  await invoke('android_credential_set', { serviceId, secret })
}

export const deleteCredential = (serviceId: string): Promise<boolean> => {
  requireAndroidHost()
  return invoke<boolean>('android_credential_delete', { serviceId })
}

export const listCredentialIds = (): Promise<string[]> => {
  requireAndroidHost()
  return invoke<string[]>('android_credential_list_ids')
}

export const startGenerationForeground = (
  request: GenerationTaskStart
): Promise<GenerationTaskInfo> => {
  requireAndroidHost()
  return invoke<GenerationTaskInfo>('android_generation_start', { request })
}

export const updateGenerationForeground = (
  update: GenerationTaskUpdate
): Promise<GenerationTaskInfo> => {
  requireAndroidHost()
  return invoke<GenerationTaskInfo>('android_generation_update', { update })
}

export const finishGenerationForeground = (
  finish: GenerationTaskFinish
): Promise<GenerationTaskInfo | null> => {
  requireAndroidHost()
  return invoke<GenerationTaskInfo | null>('android_generation_finish', { finish })
}

export const listActiveGenerations = (): Promise<GenerationTaskInfo[]> => {
  requireAndroidHost()
  return invoke<GenerationTaskInfo[]>('android_generation_list_active')
}

export const consumeGenerationActions = (): Promise<GenerationControlAction[]> => {
  requireAndroidHost()
  return invoke<GenerationControlAction[]>('android_generation_consume_actions')
}

export const takeNotificationRoute = (): Promise<NotificationRoute | null> => {
  requireAndroidHost()
  return invoke<NotificationRoute | null>('android_notification_take_route')
}

export const getNotificationPermissionStatus = (): Promise<NotificationPermissionStatus> => {
  requireAndroidHost()
  return invoke<NotificationPermissionStatus>('android_notification_permission_status')
}

export const requestNotificationPermission = (): Promise<NotificationPermissionStatus> => {
  requireAndroidHost()
  return invoke<NotificationPermissionStatus>('android_notification_request_permission')
}

export const consumePendingShares = (): Promise<SharedPayload[]> => {
  requireAndroidHost()
  return invoke<SharedPayload[]>('android_share_consume_pending')
}

export const readSharedFileBase64 = (
  localPath: string,
  maxBytes?: number
): Promise<SharedFileData> => {
  requireAndroidHost()
  return invoke<SharedFileData>('android_share_read_file_base64', { localPath, maxBytes })
}

export const deleteSharedFile = (localPath: string): Promise<boolean> => {
  requireAndroidHost()
  return invoke<boolean>('android_share_delete_file', { localPath })
}

export const getWindowInsets = (): Promise<WindowInsetsSnapshot> => {
  requireAndroidHost()
  return invoke<WindowInsetsSnapshot>('android_window_insets_get')
}

export const installFont = (request: FontInstallRequest): Promise<InstalledFont> => {
  requireAndroidHost()
  return invoke<InstalledFont>('android_font_install', { request })
}

export const listInstalledFonts = (): Promise<InstalledFont[]> => {
  requireAndroidHost()
  return invoke<InstalledFont[]>('android_font_list')
}

export const removeInstalledFont = (fontId: string, version?: string): Promise<boolean> => {
  requireAndroidHost()
  return invoke<boolean>('android_font_remove', { fontId, version })
}

export const readFontBinary = (fontId: string, version: string): Promise<FontBinaryData> => {
  requireAndroidHost()
  return invoke<FontBinaryData>('android_font_read_base64', { fontId, version })
}

export const loadCachedFontFace = async (
  fontId: string,
  version: string,
  familyName: string
): Promise<FontFace> => {
  const binary = await readFontBinary(fontId, version)
  const bytes = base64ToUint8Array(binary.base64)
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
  const face = new FontFace(familyName, buffer as ArrayBuffer)
  await face.load()
  document.fonts.add(face)
  return face
}

export const onAndroidPlatformEvent = (
  handler: (event: AndroidPlatformEvent) => void
): Promise<UnlistenFn> => listenTyped(ANDROID_PLATFORM_EVENT, handler)

export const onShareReceived = (handler: (payload: SharedPayload) => void): Promise<UnlistenFn> =>
  listenTyped(ANDROID_SHARE_EVENT, handler)

export const onNotificationRoute = (
  handler: (route: NotificationRoute) => void
): Promise<UnlistenFn> => listenTyped(ANDROID_NOTIFICATION_ROUTE_EVENT, handler)

export const onGenerationAction = (
  handler: (action: GenerationControlAction) => void
): Promise<UnlistenFn> => listenTyped(ANDROID_GENERATION_ACTION_EVENT, handler)

export const onWindowInsetsChange = (
  handler: (insets: WindowInsetsSnapshot) => void
): Promise<UnlistenFn> => listenTyped(ANDROID_WINDOW_INSETS_EVENT, handler)
