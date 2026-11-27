import assert from 'node:assert/strict'
import { writeArchive } from '../chat/history/zipWriter.js'
import {
  classifyArchive,
  openWorkspaceCopy,
  packWorkspace,
  readWorkspace,
  sampleWorkspace,
  WorkspaceError,
  type WorkspaceSnapshot,
} from './workspace.js'

const rejects = async (run: () => Promise<unknown>, code: WorkspaceError['code']) => {
  await assert.rejects(run, (error: unknown) => {
    assert.ok(error instanceof WorkspaceError)
    assert.equal(error.code, code)
    return true
  })
}

const run = async () => {
  const original = sampleWorkspace()
  const packed = await packWorkspace(original)
  assert.equal(await classifyArchive(packed), 'workspace')
  const restored = await readWorkspace(packed)
  assert.deepEqual(restored, original)
  const copy = openWorkspaceCopy(restored)
  copy.sessions[0]?.messages.splice(0, 1)
  assert.equal(restored.sessions[0]?.messages.length, 3)
  assert.equal(restored.sessions[0]?.messages[0]?.selectedChildId, 'msg-reply-b')
  assert.equal(
    restored.images.filter((image) => image.recipe.sourceAssetId === 'image-1').length,
    2
  )

  const current = { title: '当前工作区' }
  const bytes = new Uint8Array(await packed.arrayBuffer())
  assert.equal(await classifyArchive(new Blob([bytes.slice(0, 32)])), 'damaged')
  await rejects(() => readWorkspace(new Blob([bytes.slice(0, 32)])), 'damaged')
  assert.equal(current.title, '当前工作区')

  const missing: WorkspaceSnapshot = {
    ...original,
    files: original.files.filter((file) => file.assetId !== 'image-3'),
  }
  await rejects(() => packWorkspace(missing), 'missing-file')

  const unlinked: WorkspaceSnapshot = structuredClone(original)
  const edit = unlinked.images.find((image) => image.assetId === 'image-2')
  if (!edit) {
    throw new Error('missing edit')
  }
  edit.recipe.sourceAssetId = 'image-missing'
  await rejects(() => packWorkspace(unlinked), 'link')

  const leaked = structuredClone(original) as WorkspaceSnapshot & {
    projects: Array<(typeof original.projects)[number] & { apiKey?: string }>
  }
  const project = leaked.projects[0]
  if (!project) {
    throw new Error('missing project')
  }
  project.apiKey = 'sk-test'
  await rejects(() => packWorkspace(leaked), 'secret')

  const baseline = await writeArchive([
    {
      name: 'manifest.json',
      blob: new Blob([JSON.stringify({ export_format_version: 3 })]),
    },
  ])
  assert.equal(await classifyArchive(baseline), 'baseline')
  await rejects(() => readWorkspace(baseline), 'damaged')
}

await run()
