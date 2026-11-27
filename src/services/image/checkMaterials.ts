import assert from 'node:assert/strict'
import { MemoryBinaryStorage, ProjectWorkspaceStore } from '../project/store.js'
import { readImageComparison, rerunImage, type ImageWorkflow } from './workflow.js'
import { createProjectImageMaterials, readProjectImageRecord } from './projectMaterials.js'
import type { CompletedImage, ImageScope } from './records.js'

const ids = ['project-paper', 'image-1', 'image-2', 'image-3', 'image-private', 'image-rerun', 'project-other']
let index = 0
const store = new ProjectWorkspaceStore(new MemoryBinaryStorage(), () => {
  const id = ids[index]
  index += 1
  if (!id) {
    throw new Error('sample id source exhausted')
  }
  return id
})

const completed = (
  scope: ImageScope,
  recipe: CompletedImage['recipe'],
  bytes: Uint8Array,
  createdAt: number
): CompletedImage => ({
  ...scope,
  recipe,
  details: {
    mimeType: 'image/png',
    sizeBytes: bytes.byteLength,
    width: 1,
    height: 1,
  },
  createdAt,
})

const run = async () => {
  const project = store.createProject({ name: '论文讨论', now: 1_700_000_000_000 })
  const scope: ImageScope = { projectId: project.id, sessionId: 'session-a' }
  const materials = createProjectImageMaterials(store)
  const signal = new AbortController().signal
  const originalBytes = Uint8Array.of(1, 2, 3)
  const original = await materials.commit(
    completed(
      scope,
      {
        operation: 'generate',
        serviceId: 'image-service',
        model: 'image-v1',
        prompt: 'Original concept',
        options: { size: '1024x1024' },
      },
      originalBytes,
      1_700_000_000_000
    ),
    new Blob([originalBytes], { type: 'image/png' }),
    signal
  )
  const first = await materials.commit(
    completed(
      scope,
      {
        operation: 'edit',
        sourceAssetId: original.assetId,
        serviceId: 'image-service',
        model: 'image-v1',
        prompt: 'First change',
        options: { quality: 'high' },
      },
      Uint8Array.of(4, 5),
      1_700_000_000_100
    ),
    new Blob([Uint8Array.of(4, 5)], { type: 'image/png' }),
    signal
  )
  const second = await materials.commit(
    completed(
      { projectId: project.id, sessionId: 'session-b' },
      {
        operation: 'edit',
        sourceAssetId: original.assetId,
        serviceId: 'image-service',
        model: 'image-v1',
        prompt: 'Second change',
        options: { quality: 'high' },
      },
      Uint8Array.of(6),
      1_700_000_000_200
    ),
    new Blob([Uint8Array.of(6)], { type: 'image/png' }),
    signal
  )
  assert.deepEqual(
    [original.assetId, first.assetId, second.assetId],
    ['image-1', 'image-2', 'image-3']
  )
  assert.equal(first.recipe.operation === 'edit' && first.recipe.sourceAssetId, 'image-1')
  assert.equal(second.recipe.operation === 'edit' && second.recipe.sourceAssetId, 'image-1')
  assert.deepEqual(await store.readAssetBytes('image-1', project.id), originalBytes)

  const record = readProjectImageRecord(store, scope, 'image-2')
  assert.ok(record)
  const comparison = await readImageComparison(materials, scope, record, signal)
  assert.equal(comparison.result?.assetId, 'image-2')
  assert.equal(await comparison.result?.blob.text(), '\u0004\u0005')
  assert.equal(comparison.reference?.assetId, 'image-1')

  const shared = await materials.read(
    { projectId: project.id, sessionId: 'session-b' },
    'image-1',
    signal
  )
  assert.equal(shared?.assetId, 'image-1')
  const sharedRecord = readProjectImageRecord(
    store,
    { projectId: project.id, sessionId: 'session-b' },
    'image-1'
  )
  assert.equal(sharedRecord?.sessionId, 'session-a', 'cross-conversation reads preserve the origin')

  const standalone = { projectId: null, sessionId: 'private-original' }
  const privateImage = await materials.commit(
    completed(standalone, original.recipe, originalBytes, 1_700_000_000_300),
    new Blob([originalBytes], { type: 'image/png' }),
    signal
  )
  const unrelatedConversation = { ...standalone, sessionId: 'private-other' }
  assert.equal(readProjectImageRecord(store, unrelatedConversation, privateImage.assetId), null)
  assert.equal(await materials.read(unrelatedConversation, privateImage.assetId, signal), null)

  const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)
  const workflow: ImageWorkflow = {
    materials,
    inspect: async () => ({ width: 1, height: 1 }),
    transport: {
      request: async ({ body, url }) => {
        assert.ok(body instanceof FormData)
        assert.equal(new URL(url).pathname, '/v1/images/edits')
        assert.equal(body.get('model'), 'image-v1')
        assert.equal(body.get('quality'), 'high')
        assert.equal(body.get('prompt'), 'First change')
        assert.equal(await (body.get('image[]') as Blob).text(), '\u0001\u0002\u0003')
        return Response.json({ data: [{ b64_json: Buffer.from(png).toString('base64') }] })
      },
      download: async () => {throw new Error('The test service returns an inline image')},
    },
  }
  const rerun = await rerunImage(workflow, { projectId: project.id, sessionId: 'session-b' }, {
    id: 'image-service',
    baseUrl: 'https://example.invalid/v1',
    model: 'new-service-default',
    canGenerate: true,
    canEdit: true,
  }, first, signal)
  assert.equal(rerun.assetId, 'image-rerun')
  assert.equal(rerun.sessionId, 'session-b')
  assert.deepEqual(rerun.recipe, first.recipe)
  assert.equal((await readImageComparison(materials, scope, rerun, signal)).reference?.assetId, original.assetId)

  const other = store.createProject({ name: '其他项目' })
  await assert.rejects(
    () => materials.read({ projectId: other.id, sessionId: 'session-a' }, 'image-1', signal),
    (error: unknown) => {
      assert.equal(error instanceof Error ? error.name : '', 'ProjectAccessError')
      return true
    }
  )
}

await run()
