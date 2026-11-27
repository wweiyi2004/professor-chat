import type { McpCallOptions, McpToolResult } from './mcp.js'
import { ToolStepError, type ToolTaskResult, type ToolTaskRunner } from './runner.js'

const maxSourceBytes = 32 * 1024 * 1024
const maxResultBytes = 64 * 1024 * 1024

export type DocumentScope = {
  projectId: string | null
  sessionId: string
}

export type DocumentMaterial = {
  assetId: string
  name: string
  mimeType: string
  bytes: Uint8Array
}

export type DocumentAsset = {
  assetId: string
  name: string
  mimeType: string
  sourceAssetId: string
}

export type DocumentAssetDraft = DocumentScope & {
  commandId: string
  sourceAssetId: string
  name: string
  mimeType: string
  bytes: Uint8Array
  derivation: 'doc-edit' | 'doc-convert'
  targetFormat: string
  createdAt: number
}

export type DocumentAssets = {
  read(scope: DocumentScope, assetId: string, signal: AbortSignal): Promise<DocumentMaterial | null>
  /** Must return an existing asset when commandId was already committed. */
  commit(draft: DocumentAssetDraft, signal: AbortSignal): Promise<DocumentAsset>
}

export type DocumentToolClient = {
  callTool(
    name: string,
    args: Record<string, unknown>,
    options: McpCallOptions
  ): Promise<McpToolResult>
}

export type SheetCellValue = string | number | boolean | null
export type SheetEdit = {
  sheet: string
  cell: string
  value: SheetCellValue
}

export type DocumentTargetFormat = 'pdf' | 'docx' | 'xlsx' | 'pptx' | 'markdown' | 'txt' | 'csv'

export type DocumentOperation =
  | {
      commandId: string
      kind: 'edit'
      sourceAssetId: string
      edits: SheetEdit[]
      outputName?: string
    }
  | {
      commandId: string
      kind: 'convert'
      sourceAssetId: string
      targetFormat: DocumentTargetFormat
      outputName?: string
    }

export type DocumentWorkflow = {
  assets: DocumentAssets
  client: DocumentToolClient
  runner: ToolTaskRunner
  scope: DocumentScope
}

export class DocumentOperationError extends Error {
  readonly task: ToolTaskResult

  constructor(task: ToolTaskResult) {
    super(task.error ?? 'Document operation failed')
    this.name = 'DocumentOperationError'
    this.task = task
  }
}

const mimeByFormat: Record<DocumentTargetFormat, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  markdown: 'text/markdown',
  txt: 'text/plain',
  csv: 'text/csv',
}

const extensionFor = (format: DocumentTargetFormat): string =>
  format === 'markdown' ? 'md' : format

const extensionOf = (name: string): string =>
  name.includes('.') ? (name.split('.').pop()?.toLowerCase() ?? '') : ''

const safeName = (name: string): string => {
  const cleaned = Array.from(name.trim().replace(/[\\/]/g, '_'), (character) =>
    character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127 ? '_' : character
  ).join('')
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    throw new Error('Document service returned an invalid file name')
  }
  return cleaned
}

const encodeBase64 = (bytes: Uint8Array): string => {
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  }
  return btoa(binary)
}

const decodeBase64 = (encoded: string): Uint8Array => {
  if (
    encoded.length > Math.ceil(maxResultBytes / 3) * 4 + 4 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)
  ) {
    throw new Error('Document result exceeded the byte limit or is not Base64')
  }
  try {
    const binary = atob(encoded)
    if (binary.length > maxResultBytes) {
      throw new Error('Document result exceeded the byte limit')
    }
    return Uint8Array.from(binary, (character) => character.charCodeAt(0))
  } catch (error) {
    if (error instanceof Error && error.message.includes('byte limit')) {
      throw error
    }
    throw new Error('Document service returned invalid Base64')
  }
}

const resultText = (result: McpToolResult): string =>
  result.content.flatMap((item) => (item.type === 'text' ? [item.text] : [])).join('\n')

const isDocumentAsset = (value: unknown): value is DocumentAsset => {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const asset = value as Record<string, unknown>
  return (
    typeof asset.assetId === 'string' &&
    typeof asset.name === 'string' &&
    typeof asset.mimeType === 'string' &&
    typeof asset.sourceAssetId === 'string'
  )
}

export const runDocumentOperation = async (
  workflow: DocumentWorkflow,
  operation: DocumentOperation,
  signal: AbortSignal
): Promise<{ task: ToolTaskResult; asset: DocumentAsset }> => {
  signal.throwIfAborted()
  if (!operation.commandId || !operation.sourceAssetId) {
    throw new Error('Document operation requires a command id and source asset')
  }
  if (
    operation.kind === 'edit' &&
    (operation.edits.length === 0 ||
      operation.edits.length > 100 ||
      operation.edits.some((edit) => !edit.sheet || !/^[A-Za-z]{1,3}[1-9]\d*$/.test(edit.cell)))
  ) {
    throw new Error('Document edit requires between 1 and 100 valid sheet cells')
  }
  const input = {
    scope: workflow.scope,
    sourceAssetId: operation.sourceAssetId,
    ...(operation.kind === 'edit'
      ? { kind: operation.kind, edits: operation.edits, outputName: operation.outputName }
      : {
          kind: operation.kind,
          targetFormat: operation.targetFormat,
          outputName: operation.outputName,
        }),
  }
  const task = await workflow.runner.run(
    {
      commandId: operation.commandId,
      maxAttempts: 2,
      steps: [
        {
          id: 'document',
          name: operation.kind === 'edit' ? 'document.edit' : 'document.convert',
          input,
          async execute({ idempotencyKey, signal: stepSignal }) {
            const source = await workflow.assets.read(
              workflow.scope,
              operation.sourceAssetId,
              stepSignal
            )
            if (!source || source.assetId !== operation.sourceAssetId) {
              throw new Error('Document source asset is unavailable in this workspace')
            }
            if (source.bytes.byteLength === 0 || source.bytes.byteLength > maxSourceBytes) {
              throw new Error('Document source is empty or exceeds the byte limit')
            }
            const sourceExtension = extensionOf(source.name)
            const targetFormat =
              operation.kind === 'convert' ? operation.targetFormat : sourceExtension
            const targetExtension =
              operation.kind === 'convert' ? extensionFor(operation.targetFormat) : sourceExtension
            const expectedMime = (
              operation.kind === 'convert' ? mimeByFormat[operation.targetFormat] : source.mimeType
            )
              .split(';')[0]
              .trim()
              .toLowerCase()
            const result = await workflow.client.callTool(
              operation.kind === 'edit' ? 'document.edit' : 'document.convert',
              {
                source: {
                  name: source.name,
                  mimeType: source.mimeType,
                  data: encodeBase64(source.bytes),
                },
                ...(operation.kind === 'edit'
                  ? { edits: operation.edits }
                  : { targetFormat: operation.targetFormat }),
              },
              {
                signal: stepSignal,
                idempotencyKey,
                maxResponseBytes: Math.ceil(maxResultBytes / 3) * 4 + 1024 * 1024,
              }
            )
            if (result.isError) {
              throw new ToolStepError(resultText(result) || 'Document tool rejected the operation')
            }
            const resource = result.content.find(
              (item) => item.type === 'resource' && typeof item.resource.blob === 'string'
            )
            if (!resource || resource.type !== 'resource' || !resource.resource.blob) {
              throw new ToolStepError('Document tool returned no binary result')
            }
            const fallbackBase = source.name.includes('.')
              ? source.name.slice(0, source.name.lastIndexOf('.'))
              : source.name
            const fallbackName = `${fallbackBase}${operation.kind === 'edit' ? '-edited' : ''}.${targetExtension}`
            const structuredName = result.structuredContent?.name
            const name = safeName(
              operation.outputName ??
                (typeof structuredName === 'string' ? structuredName : fallbackName)
            )
            if (extensionOf(name) !== targetExtension) {
              throw new ToolStepError('Document result extension does not match the target format')
            }
            const mimeType = (resource.resource.mimeType ?? expectedMime)
              .split(';')[0]
              .trim()
              .toLowerCase()
            if (mimeType !== expectedMime) {
              throw new ToolStepError('Document result MIME does not match the target format')
            }
            const bytes = decodeBase64(resource.resource.blob)
            if (bytes.byteLength === 0) {
              throw new ToolStepError('Document tool returned an empty file')
            }
            return workflow.assets.commit(
              {
                ...workflow.scope,
                commandId: operation.commandId,
                sourceAssetId: source.assetId,
                name,
                mimeType,
                bytes,
                derivation: operation.kind === 'edit' ? 'doc-edit' : 'doc-convert',
                targetFormat,
                createdAt: Date.now(),
              },
              stepSignal
            )
          },
        },
      ],
    },
    signal
  )
  if (task.status !== 'done') {
    throw new DocumentOperationError(task)
  }
  const asset = task.steps[0].output
  if (!isDocumentAsset(asset)) {
    throw new Error('Document task journal contains an invalid asset result')
  }
  return { task, asset }
}
