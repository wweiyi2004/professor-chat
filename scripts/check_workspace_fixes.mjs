// Run against the output of tsc -p tsconfig.json --noEmit false --outDir <dir>.
import assert from 'node:assert/strict'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const compiled = pathToFileURL(path.resolve(process.argv[2], 'src/services') + path.sep)
const load = (name) => import(new URL(name + '.js', compiled))
const values = new Map()
const assets = new Map()
const writes = []
const requests = []
const commandRecords = new Map()
const sessionRecords = new Map()
const revisions = new Map()
let storedProject = null
let failRead = false
let failCommit = false
let reloads = 0
let recovery = null
let recoveredBytes = new Uint8Array()
const acknowledged = []
Object.assign(globalThis, {
  __API_ORIGIN__: 'https://example.invalid',
  isTauri: true,
  window: globalThis,
  document: { visibilityState: 'hidden' },
  cancelAnimationFrame() {},
  location: { reload() { reloads++ } },
  localStorage: {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  },
})
const frame = (data) => {
  const end = 4 + new DataView(data.buffer, data.byteOffset).getUint32(0, true)
  return [JSON.parse(new TextDecoder().decode(data.subarray(4, end))), data.slice(end)]
}
window.__TAURI_INTERNALS__ = { transformCallback: () => 1, invoke: async (command, args) => {
  if (command === 'chat_storage_put_asset') {
    const [head, bytes] = frame(args)
    assets.set(JSON.stringify([head.workspace, head.id]), bytes)
    return
  }
  if (command === 'chat_storage_read_asset') {
    const bytes = assets.get(JSON.stringify([args.workspace, args.id]))
    if (!bytes) {return new ArrayBuffer(0)}
    return Uint8Array.from([...bytes, 1]).buffer
  }
  if (command === 'model_http_open') {
    requests.push(JSON.parse(new TextDecoder().decode(frame(args)[1])))
    throw Error('Local request captured')
  }
  if (command === 'plugin:event|listen') {return 1}
  if (command === 'generation_replay_list') {return recovery ? [recovery] : []}
  if (command === 'generation_replay_attach') {
    assert.equal(args.taskId, recovery.taskId)
    return { head: { hasBody: true, status: 200, contentType: 'text/event-stream' }, operation: 'messages', baseBlocks: [] }
  }
  if (command === 'generation_replay_read') {
    return args.offset === 0 ? Uint8Array.of(1, ...recoveredBytes).buffer : Uint8Array.of(0).buffer
  }
  if (command === 'generation_replay_acknowledge') {
    assert.equal(sessionRecords.get(recovery.sessionId).messages.at(-1).status, 'done')
    acknowledged.push(args.taskId)
    return
  }
  if (command.startsWith('android_generation_')) {return}
  assert.equal(command, 'chat_storage_query')
  const { action, workspace } = args
  if (action.type === 'workspaceKvGet') {
    if (failRead) {throw Error('Temporary read error')}
    return storedProject
  }
  if (action.type === 'workspaceKvSet' && !workspace) {
    storedProject = JSON.parse(action.value)
  }
  if (action.type === 'needsMigration') {return false}
  if (action.type === 'summaries') {return Array.from(sessionRecords.values(), toSessionSummary)}
  if (action.type === 'lookupTurn') {return commandRecords.get(action.commandId) ?? null}
  if (action.type === 'sessionSnapshot') {
    return { session: sessionRecords.get(action.id) ?? null, revision: revisions.get(action.id) ?? 0 }
  }
  if (action.type === 'submitTurn' || action.type === 'save') {
    if (action.type === 'submitTurn' && commandRecords.has(action.commandId)) {
      return commandRecords.get(action.commandId)
    }
    const sessionId = action.session.id
    const revision = (revisions.get(sessionId) ?? 0) + 1
    revisions.set(sessionId, revision)
    sessionRecords.set(sessionId, structuredClone(action.session))
    if (action.type === 'submitTurn') {
      const result = { sessionId, replyId: action.replyId, revision, created: true }
      commandRecords.set(action.commandId, { ...result, created: false })
      return result
    }
  }
  if (action.type === 'detachProject') {
    for (const session of sessionRecords.values()) {
      if (session.projectId === action.projectId) {delete session.projectId}
    }
  }
  if (action.type === 'toolJournal' && action.op === 'list') {return []}
  if (action.type === 'commit' && failCommit) {throw Error('Copy commit failed')}
  writes.push(structuredClone(args))
} }

const project = await load('project/workspace')
const chat = await load('chat/store')
const drafts = await load('chat/drafts')
const backup = await load('chat/backup')
const archives = await load('backup/workspace')
const { readArchive, readEntry } = await load('chat/history/zipReader')
const { writeArchive } = await load('chat/history/zipWriter')
const catalog = await load('workspaceCopies')
const { appendBranch } = await load('chat/branches')
const { toSessionSummary } = await load('chat/types')
const idle = () => Object.keys(chat.useChatStore.getState().streaming).length === 0
const waitForReply = async () => {
  for (let i = 0; !idle() && i < 100; i++) {await new Promise((r) => setTimeout(r, 10))}
  assert.ok(idle())
}
const supply = (s) => chat.useChatStore.setState({
  ready: true, sessions: [toSessionSummary(s)], sessionCache: { [s.id]: s }, activeId: s.id,
})
const p = await project.createWorkspaceProject({ name: 'P' })
const add = (name) => project.importWorkspaceAsset({
  projectId: p.id, name: name + '.txt', mimeType: 'text/plain', bytes: new TextEncoder().encode(name),
})
const selected = await add('SELECTED')
await add('OTHER_MATERIAL')
await project.importWorkspaceAsset({
  projectId: p.id, name: 'empty.txt', mimeType: 'text/plain', bytes: new Uint8Array(),
})
chat.useChatStore.setState({ ready: true })
drafts.addDraftAssetReference(drafts.getDraftKey(null, p.id), selected.id, 'Summarize')
assert.ok(await chat.sendMessage(null, 'workspace-test-original'))
await waitForReply()
assert.match(requests.at(-1).system, /SELECTED/)
assert.doesNotMatch(requests.at(-1).system, /OTHER_MATERIAL/)
const current = chat.useChatStore.getState()
const session = current.sessionCache[current.activeId]
const question = session.messages[0]
const initialRequestCount = requests.length
assert.ok(await chat.sendMessage(null, 'workspace-test-original'))
assert.equal(requests.length, initialRequestCount, 'duplicate command does not start another model request')
assert.equal(commandRecords.size, 1)
chat.setSessionInstruction(session.id, 'new session instructions')
chat.regenerateReply(session.id, session.messages[1].id, 'deepseek-v4-pro')
await waitForReply()
assert.match(requests.at(-1).system, /\[P1\].*SELECTED/)
assert.doesNotMatch(requests.at(-1).system, /new session instructions/)
assert.equal(requests.at(-1).model, 'deepseek-v4-pro')
assert.ok(chat.editMessage(session.id, question.id, 'Change the question'))
await waitForReply()
assert.doesNotMatch(requests.at(-1).system, /OTHER_MATERIAL/)
const exported = (await backup.exportWorkspaceBackup()).blob
const preview = await backup.inspectWorkspaceBackup(exported)
assert.equal(preview.snapshot.sessions[0].messages.filter((m) => m.parentId === null).length, 2)
assert.notEqual(preview.snapshot.sessions[0].rootMessageId, question.id)
assert.equal(preview.snapshot.sessions[0].rootMessageId, preview.snapshot.extensions.fullData.fullSessions[0].rootMessageId)

const missing = structuredClone(preview.snapshot)
missing.extensions.binaries.pop()
await assert.rejects(archives.packWorkspace(missing), { code: 'missing-file' })
const archiveEntries = []
for await (const entry of readArchive(exported)) {
  const blob = await readEntry(entry)
  if (entry.path !== 'extensions.json') {archiveEntries.push({ name: entry.path, blob })}
}
const missingIndex = await writeArchive(archiveEntries)
await assert.rejects(backup.inspectWorkspaceBackup(missingIndex), { code: 'missing-file' })
const assetKey = JSON.stringify([null, selected.storageRelPath])
const originalBytes = assets.get(assetKey)
assets.delete(assetKey)
await assert.rejects(backup.exportWorkspaceBackup(), /Original file missing/)
assets.set(assetKey, originalBytes)

const restarted = await import(new URL('project/workspace.js?retry', compiled))
failRead = true
await assert.rejects(restarted.initProjectWorkspace(), /Temporary read error/)
restarted.setContextBudgetTokens(2048)
assert.equal(restarted.useProjectWorkspace.getState().ready, false)
assert.equal(storedProject.projects.length, 1)
failRead = false
await restarted.initProjectWorkspace()
assert.equal(restarted.projectCore.listProjects()[0].id, p.id)

await project.removeWorkspaceProject(p.id)
assert.equal(chat.useChatStore.getState().sessions[0].projectId, undefined)
assert.equal((await backup.inspectWorkspaceBackup((await backup.exportWorkspaceBackup()).blob)).snapshot.sessions[0].projectId, undefined)
project.setContextBudgetTokens(1024)
const longReply = { ...session.messages[1], status: 'done', blocks: [{ type: 'text', text: 'history '.repeat(5000) }] }
supply(appendBranch({ ...session, projectId: undefined, rootMessageId: null, messages: [] }, null, [question, longReply]))
drafts.setDraftText(session.id, 'continue')
assert.ok(await chat.sendMessage(session.id))
await waitForReply()
assert.match(requests.at(-1).system, /Temporary Context Summary/)
assert.ok(JSON.stringify(requests.at(-1)).length < 4096)

failCommit = true
await assert.rejects(backup.restoreWorkspaceFromPreview(preview), /Copy commit failed/)
assert.equal(catalog.workspaceCatalog().active, null)
failCommit = false
await backup.restoreWorkspaceFromPreview(preview)
const restored = catalog.workspaceCatalog().active
assert.match(restored, /^copy-/)
assert.equal(reloads, 1)
assert.ok(writes.some((w) => w.workspace === restored && w.action.type === 'commit'))
assert.ok(!writes.some((w) => !w.workspace && w.action.type === 'commit'))
assert.deepEqual(assets.get(JSON.stringify([restored, selected.storageRelPath])), originalBytes)
assert.equal(storedProject.projects.length, 0)
await backup.switchWorkspace(null)
assert.equal(catalog.workspaceCatalog().active, null)
assert.equal(catalog.workspaceCatalog().copies[0].id, restored)

Object.defineProperty(globalThis.navigator, 'userAgent', { value: 'Android Tauri' })
const recoveredSession = appendBranch({
  id: 'android-recovery',
  title: 'Existing conversation',
  createdAt: 1,
  updatedAt: 2,
  messages: [],
  rootMessageId: null,
}, null, [
  { id: 'android-question', role: 'user', content: 'Check replay', files: [], createdAt: 1 },
  {
    id: 'android-reply', role: 'assistant', model: null, prefix: false, status: 'error',
    error: { kind: 'interrupted', message: '' },
    blocks: [{ type: 'text', text: 'Before disconnect' }],
    createdAt: 2,
  },
])
sessionRecords.set(recoveredSession.id, recoveredSession)
revisions.set(recoveredSession.id, 1)
recovery = { taskId: 'recovered-generation', sessionId: recoveredSession.id, replyId: 'android-reply' }
recoveredBytes = new TextEncoder().encode([
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Before disconnect' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: ' and after' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_stop' },
].map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''))
const restartedChat = await import(new URL('chat/store.js?android-recovery', compiled))
const countBeforeRecovery = requests.length
await restartedChat.initChat()
for (let i = 0; !acknowledged.length && i < 100; i++) {await new Promise((r) => setTimeout(r, 10))}
const recoveredReply = sessionRecords.get(recoveredSession.id).messages.at(-1)
assert.equal(recoveredReply.status, 'done', JSON.stringify(recoveredReply.error))
assert.deepEqual(acknowledged, [recovery.taskId])
assert.equal(recoveredReply.blocks.filter((block) => block.type === 'text').map((block) => block.text).join(''), 'Before disconnect and after')
assert.equal(requests.length, countBeforeRecovery, 'replay must not send the remote request again')
console.log('Workspace, chat command, frozen context, and Android replay regression scenarios passed.')
