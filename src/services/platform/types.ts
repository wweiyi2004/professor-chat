export type GenerationTaskStart = {
  taskId: string
  sessionId: string
  replyId: string
  title: string
  preview: string
}

export type GenerationTaskUpdate = {
  taskId: string
  title?: string
  preview?: string
  status?: string
}

export type GenerationTaskFinish = {
  taskId: string
  status: string
  title?: string
  preview?: string
  notifyOnFinish?: boolean
}

export type GenerationTaskInfo = {
  taskId: string
  sessionId: string
  replyId: string
  title: string
  preview: string
  status: string
  startedAtMs: number
  updatedAtMs: number
}

export type GenerationControlAction = {
  action: 'stop' | 'timeout' | 'task_removed'
  taskId: string
  sessionId: string
  replyId: string
  reason: string
  atMs: number
}

export type NotificationRoute = {
  routeId: string
  sessionId: string
  replyId: string
  taskId?: string | null
  status: string
  receivedAtMs: number
}

export type NotificationPermissionStatus = {
  granted: boolean
  canPrompt: boolean
  sdkInt: number
}

export type SharedFileItem = {
  id: string
  name: string
  mimeType: string
  sizeBytes: number
  sha256: string
  localPath: string
  sourceUri: string
}

export type SharedPayload = {
  id: string
  receivedAtMs: number
  action: string
  mimeType?: string | null
  subject?: string | null
  text?: string | null
  urls: string[]
  files: SharedFileItem[]
}

export type SharedFileData = {
  localPath: string
  sizeBytes: number
  sha256: string
  base64: string
}

export type ShareDraft = {
  id: string
  text: string
  urls: string[]
  files: SharedFileItem[]
}

export type WindowInsetsSnapshot = {
  top: number
  bottom: number
  left: number
  right: number
  imeBottom: number
  imeVisible: boolean
  density: number
}

export type FontInstallRequest = {
  fontId: string
  version: string
  familyName: string
  url: string
  expectedSha256: string
  maxBytes?: number
}

export type InstalledFont = {
  fontId: string
  version: string
  familyName: string
  fileName: string
  mimeType: string
  sha256: string
  sizeBytes: number
  localPath: string
  installedAtMs: number
}

export type FontBinaryData = {
  fontId: string
  version: string
  mimeType: string
  sha256: string
  sizeBytes: number
  base64: string
}

export type AndroidPlatformEvent = {
  kind: 'share' | 'notificationRoute' | 'generationAction' | 'windowInsets'
  share?: SharedPayload | null
  notificationRoute?: NotificationRoute | null
  generationAction?: GenerationControlAction | null
  windowInsets?: WindowInsetsSnapshot | null
}
