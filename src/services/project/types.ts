import type { FilePurpose } from '../api/types.js'
import type { TurnPreferences } from '../modelServices.js'

export type ProjectRecord = {
  id: string
  name: string
  description: string
  defaultInstruction: string
  defaultTurnPreferences?: TurnPreferences
  createdAt: number
  updatedAt: number
  archived: boolean
}

export type ProjectSessionMeta = {
  sessionId: string
  projectId: string | null
  /** Effective per-session instruction inherited on creation, overridable or clearable anytime. */
  instruction: string | null
  inheritedProjectInstruction: boolean
  updatedAt: number
}

export type PdfLocator = {
  kind: 'pdf'
  page: number
  pageEnd?: number
  section?: string
}

export type SheetLocator = {
  kind: 'sheet'
  sheetName: string
  sheetIndex: number
  rowStart: number
  rowEnd: number
}

export type SlideLocator = {
  kind: 'slide'
  slide: number
  title?: string
}

export type TextLocator = {
  kind: 'text'
  lineStart: number
  lineEnd: number
  section?: string
}

export type AssetLocator = PdfLocator | SheetLocator | SlideLocator | TextLocator

export type AssetKind = 'pdf' | 'docx' | 'xlsx' | 'pptx' | 'markdown' | 'text' | 'image' | 'binary'

export type ParseStatus = 'pending' | 'ready' | 'image-only' | 'unsupported' | 'error'

export type ParsedChunk = {
  id: string
  assetId: string
  chunkIndex: number
  heading?: string
  text: string
  tokenEstimate: number
  locator: AssetLocator
}

export type OutlineNode = {
  id: string
  assetId?: string
  messageId?: string
  title: string
  level: number
  locator?: AssetLocator
  children: OutlineNode[]
}

export type RemoteFileBinding = {
  serviceId: string
  accountKey: string
  remoteFileId: string
  purpose: FilePurpose | null
  uploadedAt: number
}

export type DerivationKind = 'generated-image' | 'edited-image' | 'doc-edit' | 'doc-convert' | 'data-chart'

export type AssetDerivation = {
  kind: DerivationKind
  prompt?: string
  serviceId?: string
  model?: string
  size?: string
  params?: Record<string, string | number | boolean>
  createdAt: number
}

export type ProjectAsset = {
  id: string
  /** null means standalone session asset not belonging to any project. */
  projectId: string | null
  name: string
  ext: string
  mimeType: string
  kind: AssetKind
  sizeBytes: number
  sha256: string
  /** Relative storage path inside appData for native backups and SQLite index. */
  storageRelPath: string
  sourceAssetId: string | null
  derivation: AssetDerivation | null
  parserVersion?: number
  parseStatus: ParseStatus
  parseNotice?: string
  chunks: ParsedChunk[]
  outline: OutlineNode[]
  remoteBindings: RemoteFileBinding[]
  sessionRefs: string[]
  createdAt: number
  updatedAt: number
}

export type ParsedAssetResult = {
  fullText?: string
  pages?: number
  embeddedImages?: { name: string; mime: string | null; bytes?: Uint8Array }[]
  kind: AssetKind
  parseStatus: ParseStatus
  parseNotice?: string
  chunks: ParsedChunk[]
  outline: OutlineNode[]
}

export type MemoryScope = 'global' | 'project'
export type MemoryStatus = 'candidate' | 'confirmed' | 'dismissed'

export type MemoryEntry = {
  id: string
  scope: MemoryScope
  projectId: string | null
  title: string
  markdown: string
  tags: string[]
  status: MemoryStatus
  relPath: string
  sourceSessionId?: string
  sourceMessageId?: string
  createdAt: number
  updatedAt: number
  confirmedAt?: number
}

export type SearchHitKind = 'message' | 'asset' | 'memory'

export type SearchHit = {
  id: string
  kind: SearchHitKind
  score: number
  projectId: string | null
  sessionId?: string
  messageId?: string
  branchState?: 'visible' | 'alternate'
  assetId?: string
  assetName?: string
  locator?: AssetLocator
  memoryId?: string
  title: string
  snippet: string
}

export type AssetCitationRef = {
  index: number
  assetId: string
  assetName: string
  locator: AssetLocator
  label: string
  excerpt: string
}

export type BudgetMessage = {
  id: string
  role: 'user' | 'assistant'
  text: string
}

export type ContextBudgetInput = {
  maxContextTokens: number
  reservedOutputTokens: number
  effectiveInstruction: string | null
  memories: MemoryEntry[]
  selectedAssets: ProjectAsset[]
  priorityAssetChunkIds?: readonly string[]
  preferredAssetQuery?: string
  historyMessages: BudgetMessage[]
  currentUserPrompt: string
}

export type TurnContextPlan = {
  totalBudget: number
  reservedOutputTokens: number
  availableInputTokens: number
  instructionTokens: number
  memoryTokens: number
  assetTokens: number
  historyTokens: number
  userTokens: number
  compressed: boolean
  droppedHistoryMessages: number
  includedInstruction: string | null
  includedMemories: MemoryEntry[]
  includedAssetChunks: ParsedChunk[]
  includedHistory: BudgetMessage[]
  temporarySummary: string | null
  currentUserPrompt: string
}

export type BranchExportOptions = {
  projectName?: string
  effectiveInstruction?: string | null
  assets?: readonly ProjectAsset[]
  includeMetadata?: boolean
}
