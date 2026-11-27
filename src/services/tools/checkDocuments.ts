import assert from 'node:assert/strict'
import {
  runDocumentOperation,
  type DocumentAsset,
  type DocumentAssetDraft,
  type DocumentAssets,
  type DocumentMaterial,
  type DocumentScope,
} from './documents.js'
import type { McpToolResult } from './mcp.js'
import { MemoryToolTaskJournal, ToolTaskRunner } from './runner.js'

const scope: DocumentScope = { projectId: 'project-a', sessionId: 'session-a' }
const source: DocumentMaterial = {
  assetId: 'source-xlsx',
  name: 'scores.xlsx',
  mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  bytes: new TextEncoder().encode('original'),
}

class MemoryDocuments implements DocumentAssets {
  readonly committed: DocumentAssetDraft[] = []
  available = true
  private readonly byCommand = new Map<string, DocumentAsset>()

  async read(
    receivedScope: DocumentScope,
    assetId: string,
    signal: AbortSignal
  ): Promise<DocumentMaterial | null> {
    signal.throwIfAborted()
    assert.deepEqual(receivedScope, scope)
    return this.available && assetId === source.assetId
      ? { ...source, bytes: new Uint8Array(source.bytes) }
      : null
  }

  async commit(draft: DocumentAssetDraft, signal: AbortSignal): Promise<DocumentAsset> {
    signal.throwIfAborted()
    const existing = this.byCommand.get(draft.commandId)
    if (existing) {
      return existing
    }
    this.committed.push(draft)
    const asset = {
      assetId: `derived-${this.committed.length}`,
      name: draft.name,
      mimeType: draft.mimeType,
      sourceAssetId: draft.sourceAssetId,
    }
    this.byCommand.set(draft.commandId, asset)
    return asset
  }
}

const assets = new MemoryDocuments()
const calls: {
  name: string
  args: Record<string, unknown>
  key?: string
  responseLimit?: number
}[] = []
const client = {
  async callTool(
    name: string,
    args: Record<string, unknown>,
    options: { signal: AbortSignal; idempotencyKey?: string; maxResponseBytes?: number }
  ): Promise<McpToolResult> {
    options.signal.throwIfAborted()
    calls.push({
      name,
      args,
      key: options.idempotencyKey,
      responseLimit: options.maxResponseBytes,
    })
    const csv = args.targetFormat === 'csv'
    return {
      content: [
        {
          type: 'resource',
          resource: {
            uri: 'mcp://docs/result',
            mimeType: csv
              ? 'text/csv; charset=UTF-8'
              : name === 'document.convert'
                ? 'application/pdf'
                : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            blob: name === 'document.convert' ? 'cGRm' : 'ZWRpdGVk',
          },
        },
      ],
      structuredContent: {
        name: name === 'document.convert' ? `scores.${csv ? 'csv' : 'pdf'}` : 'scores-edited.xlsx',
      },
      isError: false,
    }
  },
}
const journal = new MemoryToolTaskJournal()
const editOperation = {
  commandId: 'document-cmd-1',
  kind: 'edit' as const,
  sourceAssetId: source.assetId,
  edits: [{ sheet: 'Results', cell: 'B2', value: 0.95 }],
}
const edited = await runDocumentOperation(
  { assets, client, runner: new ToolTaskRunner(journal), scope },
  editOperation,
  new AbortController().signal
)
assert.equal(edited.task.status, 'done')
assert.equal(edited.asset.assetId, 'derived-1')
assert.equal(assets.committed.length, 1)
assert.equal(assets.committed[0].sourceAssetId, source.assetId)
assert.equal(assets.committed[0].derivation, 'doc-edit')
assert.equal(new TextDecoder().decode(assets.committed[0].bytes), 'edited')
assert.equal(new TextDecoder().decode(source.bytes), 'original')
assert.equal(calls[0].name, 'document.edit')
assert.equal(calls[0].key, 'document-cmd-1:document')
assert.ok((calls[0].responseLimit ?? 0) > 8 * 1024 * 1024)
assert.deepEqual(calls[0].args.edits, editOperation.edits)

assets.available = false
const duplicate = await runDocumentOperation(
  { assets, client, runner: new ToolTaskRunner(journal), scope },
  editOperation,
  new AbortController().signal
)
assert.equal(duplicate.task.duplicate, true)
assert.equal(duplicate.asset.assetId, edited.asset.assetId)
assert.equal(calls.length, 1)
assert.equal(assets.committed.length, 1)
assets.available = true

const converted = await runDocumentOperation(
  { assets, client, runner: new ToolTaskRunner(journal), scope },
  {
    commandId: 'document-cmd-2',
    kind: 'convert',
    sourceAssetId: source.assetId,
    targetFormat: 'pdf',
  },
  new AbortController().signal
)
assert.equal(converted.asset.name, 'scores.pdf')
assert.equal(assets.committed[1].derivation, 'doc-convert')
assert.equal(assets.committed[1].targetFormat, 'pdf')

const csv = await runDocumentOperation(
  { assets, client, runner: new ToolTaskRunner(journal), scope },
  {
    commandId: 'document-cmd-3',
    kind: 'convert',
    sourceAssetId: source.assetId,
    targetFormat: 'csv',
  },
  new AbortController().signal
)
assert.equal(csv.asset.mimeType, 'text/csv')
assert.equal(assets.committed[2].name, 'scores.csv')
assert.equal(calls.length, 3)
