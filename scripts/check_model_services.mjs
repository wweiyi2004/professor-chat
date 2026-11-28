// Run against an isolated tsc --noEmit false --outDir <directory> build.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const load = (path) => import(pathToFileURL(resolve(process.argv[2], 'src/services', path + '.js')))
const responses = new Map()
const submitted = new Map()
const sessions = new Map()
const preferences = new Map()
const requests = []
const credentialChecks = []
let persistedProjects
let requestId = 0
const baseUrl = 'https://deepseek.fixture.invalid'
const encoder = new TextEncoder()
const decoder = new TextDecoder()
Object.assign(globalThis, {
  __API_ORIGIN__: baseUrl,
  isTauri: true,
  window: globalThis,
  document: { visibilityState: 'hidden' },
  cancelAnimationFrame() {},
  localStorage: {
    getItem: (key) => preferences.get(key) ?? null,
    setItem: (key, value) => preferences.set(key, value),
    removeItem: (key) => preferences.delete(key),
  },
})
window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
  if (command === 'chat_storage_query') {
    const { action } = args
    switch (action.type) {
      case 'needsMigration': return false
      case 'lookupTurn': return submitted.get(action.commandId) ?? null
      case 'workspaceKvGet': return persistedProjects ?? null
      case 'workspaceKvSet': persistedProjects = JSON.parse(action.value); return
      case 'sessionSnapshot': return sessions.get(action.id) ?? { revision: 0, session: null }
      case 'save':
      case 'submitTurn': {
        const session = structuredClone(action.session)
        const revision = (sessions.get(session.id)?.revision ?? 0) + 1
        sessions.set(session.id, { session, revision })
        if (action.type === 'submitTurn') {
          const entry = { sessionId: session.id, replyId: action.replyId, revision, created: true }
          submitted.set(action.commandId, { ...entry, created: false })
          return entry
        }
        return
      }
      default: throw Error(`Unexpected storage action ${action.type}`)
    }
  }
  if (command === 'model_credential_status') {
    credentialChecks.push(args)
    return true
  }
  if (command === 'model_http_open') {
    const end = 4 + new DataView(args.buffer, args.byteOffset).getUint32(0, true)
    const header = JSON.parse(decoder.decode(args.subarray(4, end)))
    const body = JSON.parse(decoder.decode(args.subarray(end)))
    assert.notEqual(header.operation, 'uploadFile')
    requests.push({ header, body })
    responses.set(++requestId, true)
    return requestId
  }
  if (command === 'model_http_send') {
    return { status: 400, statusText: 'fixture', contentType: 'application/json', hasBody: true }
  }
  if (command === 'model_http_read') {
    if (!responses.get(args.rid)) { return Uint8Array.of(0).buffer }
    responses.set(args.rid, false)
    return Uint8Array.of(1, ...encoder.encode('{"error":{"message":"captured test request"}}')).buffer
  }
  if (command === 'model_http_close') { responses.delete(args.rid); return }
  throw Error(`Unexpected IPC command ${command}`)
} }

const config = await load('settings')
const { builtinServiceId } = await load('modelServices')
const workspace = await load('project/workspace')
const chat = await load('chat/store')
const drafts = await load('chat/drafts')
const standardChat = config.saveModelService({
  id: 'model-custom-chat',
  label: 'Text Research',
  model: 'research/chat-pro',
  baseUrl: 'https://chat.fixture.invalid/v1/',
  protocol: 'chat-completions',
  capabilities: { thinking: false, search: true, attachments: true, deepSeek: false },
})
const responseProfile = config.saveModelService({
  id: 'model-custom-response',
  label: 'Reasoning Research',
  model: 'research/response-pro',
  baseUrl: 'https://response.fixture.invalid/v1',
  protocol: 'responses',
  capabilities: { thinking: true, search: true, attachments: false, deepSeek: false },
})
assert.equal(standardChat.capabilities.search, true)
assert.equal(standardChat.capabilities.attachments, true)
config.setThinking(true)
config.setSearch(true)
config.setReasoningEffort('high')
config.rememberVerifiedKey(baseUrl, 'fixture-key-do-not-export')
const exported = JSON.stringify(config.exportModelServiceSettings())
assert.doesNotMatch(exported, /fixture-key|account-epoch|credential/i)
const imported = JSON.parse(exported)
assert.throws(() => config.importModelServiceSettings({ ...imported, apiKey: 'must reject' }))
assert.throws(() => config.importModelServiceSettings({
  ...imported, profiles: imported.profiles.map((profile) => ({ ...profile, key: 'must reject' })),
}))
assert.throws(() => config.importModelServiceSettings({ ...imported, baseUrl: 'https://user:key@fixture.invalid' }))
config.selectDefaultModelService(responseProfile.id)
assert.equal(config.resolveModelService().id, responseProfile.id)
config.importModelServiceSettings(JSON.parse(exported))
assert.equal(config.resolveModelService().id, builtinServiceId('deepseek-flash'))
assert.equal(config.resolveModelService(standardChat.id).baseUrl, 'https://chat.fixture.invalid/v1')

const projectA = await workspace.createWorkspaceProject({ name: 'A', defaultInstruction: 'Project A instructions' })
const projectB = await workspace.createWorkspaceProject({ name: 'B' })
await workspace.updateWorkspaceProjectPreferences(projectA.id, {
  modelServiceId: standardChat.id, reasoningEffort: 'low', search: false,
})
await workspace.updateWorkspaceProjectPreferences(projectB.id, {
  modelServiceId: builtinServiceId('deepseek-v4-pro'), reasoningEffort: 'max', search: true,
})
chat.useChatStore.setState({ ready: true })

const waitForIdle = async () => {
  for (let attempt = 0; attempt < 250; attempt++) {
    if (!Object.keys(chat.useChatStore.getState().streaming).length) { return }
    await new Promise((resolve) => setTimeout(resolve, 12))
  }
  throw Error('Generation did not settle')
}
const startChat = (projectId) => {
  workspace.selectActiveProject(projectId)
  chat.newChat()
}
const send = async (text, sessionId = null) => {
  const projectId = workspace.useProjectWorkspace.getState().activeProjectId
  drafts.setDraftText(drafts.getDraftKey(sessionId, projectId), text)
  assert.ok(await chat.sendMessage(sessionId))
  await waitForIdle()
  return chat.useChatStore.getState().activeId
}

startChat(projectA.id)
const existingA = await send('New project A');
assert.equal(requests.at(-1).header.operation, 'chat')
assert.equal(requests.at(-1).header.baseUrl, standardChat.baseUrl)
assert.equal(requests.at(-1).body.model, standardChat.model)
assert.match(requests.at(-1).body.messages[0].content, /Project A instructions/)
for (const field of ['thinking', 'reasoning_effort', 'tools', 'safety_check', 'title']) {
  assert.equal(Object.hasOwn(requests.at(-1).body, field), false, field)
}
const originalA = sessions.get(existingA).session
assert.equal(originalA.messages[1].model, standardChat.model)
assert.equal(originalA.messages[1].serviceId, standardChat.id)

startChat(projectB.id)
await send('New project B')
assert.equal(requests.at(-1).header.operation, 'messages')
assert.equal(requests.at(-1).body.model, 'deepseek-v4-pro')
assert.equal(requests.at(-1).body.output_config.effort, 'max')
assert.ok(requests.at(-1).body.tools.some((tool) => tool.type === 'deepseek_web_search'))
assert.doesNotMatch(requests.at(-1).body.system, /Project A instructions/)

await workspace.updateWorkspaceProjectPreferences(projectA.id, {
  modelServiceId: responseProfile.id, search: false,
})
workspace.selectActiveProject(projectA.id)
chat.selectSession(existingA)
assert.equal(chat.getComposerOptions(existingA).service.id, standardChat.id)
const inheritedScope = config.turnChoiceScope(existingA, projectA.id)
config.setTurnChoice(inheritedScope, { modelServiceId: responseProfile.id, search: true, reasoningEffort: 'low' })
await send('Use another model for one turn', existingA)
assert.equal(requests.at(-1).header.operation, 'responses')
assert.equal(requests.at(-1).body.model, responseProfile.model)
assert.deepEqual(requests.at(-1).body.reasoning, { effort: 'low' })
assert.deepEqual(requests.at(-1).body.tools, [{ type: 'web_search' }])
assert.equal(chat.getComposerOptions(existingA).service.id, standardChat.id)
assert.equal(sessions.get(existingA).session.messages[1].serviceId, standardChat.id)

const prior = requests.length
// The Responses profile explicitly disables files; its per-turn gate still applies.
config.setTurnChoice(inheritedScope, {modelServiceId: responseProfile.id})
assert.equal(drafts.addDraftFiles(existingA, [new File(['fixture'], 'research.txt')], null), null)
assert.equal(await chat.sendMessage(existingA), false)
assert.equal(requests.length, prior)
drafts.clearDraft(existingA)

startChat(projectA.id)
await send('New defaults are inherited')
assert.equal(requests.at(-1).header.operation, 'responses')
assert.equal(requests.at(-1).body.tools, undefined)
startChat(null)
await send('Standalone uses the app model')
assert.equal(requests.at(-1).body.model, 'deepseek-flash')
assert.equal(requests.at(-1).body.output_config.effort, 'high')
assert.doesNotMatch(requests.at(-1).body.system, /Project A instructions/)
assert.ok(persistedProjects.projects.some((project) =>
  project.id === projectA.id && project.defaultTurnPreferences.modelServiceId === responseProfile.id))

const { updateWorkbench } = await load('workbench')
const { ensureTurnCredentials } = await import(pathToFileURL(resolve(
  process.argv[2], 'src/components/settings/settingsDialogState.js'
)))
startChat(projectA.id)
updateWorkbench({ globalInstruction: 'Original global instruction', skills: [
  { id: 'citation', name: 'Cite', keywords: 'paper', instructions: 'Original citation skill' },
] })
const auditId = await send('Summarize the paper')
const original = sessions.get(auditId).session
const [question, answer] = original.messages
const auditScope = config.turnChoiceScope(auditId, projectA.id)
assert.match(requests.at(-1).body.instructions, /Original global instruction\n\nOriginal citation skill\n\nProject A instructions/)
config.useSettings.setState({ credentialReady: true, credentialConfigured: false })
assert.ok(chat.setSessionInstruction(auditId, 'New session instruction'))
updateWorkbench({ globalInstruction: 'New global instruction', skills: [] })
config.setTurnChoice(auditScope, { modelServiceId: standardChat.id })
const editOptions = chat.getComposerOptions(auditId)
assert.equal(await ensureTurnCredentials(editOptions), true)
assert.equal(credentialChecks.at(-1).baseUrl, standardChat.baseUrl)
assert.equal(credentialChecks.at(-1).serviceId, standardChat.id)
assert.ok(chat.editMessage(auditId, question.id, 'Edited question', editOptions))
await waitForIdle()
assert.equal(requests.at(-1).body.model, standardChat.model)
assert.match(requests.at(-1).body.messages[0].content, /New global instruction\n\nNew session instruction/)

chat.selectMessageVersion(auditId, question.id)
chat.regenerateReply(auditId, answer.id, undefined, standardChat.id)
await waitForIdle()
assert.match(requests.at(-1).body.messages[0].content, /Original global instruction\n\nOriginal citation skill\n\nProject A instructions/)
assert.equal(sessions.get(auditId).session.messages.at(-1).parentId, question.id)

const attachedQuestion = { ...question, files: [
  { id: 'paper-file', name: 'paper.txt', size: 12, isImage: false, mimeType: 'text/plain' },
] }
const attachedSession = { ...original, messages: [attachedQuestion, answer] }
chat.useChatStore.setState((state) => ({ sessionCache: { ...state.sessionCache, [auditId]: attachedSession } }))
const beforeBlockedRerun = requests.length
chat.regenerateReply(auditId, answer.id, undefined, responseProfile.id)
assert.equal(chat.editMessage(auditId, question.id, 'Edited question', chat.getRerunOptions(auditId, responseProfile.id)), false)
await waitForIdle()
assert.equal(requests.length, beforeBlockedRerun)
assert.deepEqual(chat.useChatStore.getState().sessionCache[auditId].messages, attachedSession.messages)
assert.equal(chat.getRerunOptions(auditId, 'missing-profile'), undefined)

config.setTurnChoice(auditScope, { modelServiceId: responseProfile.id, thinking: true, search: true, imageGeneration: true })
const unsupported = config.saveModelService({
  ...standardChat, id: 'model-no-native-options', capabilities: { ...standardChat.capabilities, thinking: false, search: false },
})
config.setTurnChoice(auditScope, { modelServiceId: unsupported.id })
const switched = chat.getComposerOptions(auditId)
assert.equal(switched.auxiliaryThinking, false)
assert.equal(switched.auxiliarySearch, false)
assert.equal(switched.imageGeneration, true)
await send('Use the selected text model', auditId)
assert.equal(requests.length, beforeBlockedRerun + 1)
assert.equal(requests.at(-1).header.serviceId, unsupported.id)
config.setTurnChoice(auditScope, { modelServiceId: unsupported.id, thinking: true, search: true })
assert.equal(chat.getComposerOptions(auditId).auxiliaryThinking, true)
assert.equal(chat.getComposerOptions(auditId).auxiliarySearch, true)
startChat(null)
config.selectDefaultModelService(standardChat.id)
updateWorkbench({ globalInstruction: 'GLOBAL-12', skills: [] })
drafts.setDraftText(null, 'Do not send while an attachment is still opening')
let releaseInspection
const inspection = drafts.queueDraftFiles(null, () => new Promise(resolve => { releaseInspection = resolve }))
await Promise.resolve()
assert.equal(await chat.sendMessage(null), false)
assert.equal(drafts.getDraft(null).text, 'Do not send while an attachment is still opening')
releaseInspection()
await inspection
drafts.setDraftInstruction(null, 'FIRST-SESSION-12', true)
const firstTurnSession = await send('Skip user rules once')
assert.doesNotMatch(requests.at(-1).body.messages[0].content, /GLOBAL-12|FIRST-SESSION-12/)
assert.equal(sessions.get(firstTurnSession).session.systemInstruction, 'FIRST-SESSION-12')
assert.equal(drafts.getDraft(null).omitInstructions, undefined)
await send('Restore instructions automatically', firstTurnSession)
assert.match(requests.at(-1).body.messages[0].content, /GLOBAL-12\n\nFIRST-SESSION-12/)
startChat(null)
config.selectDefaultModelService('builtin:deepseek-flash')
config.setApiProtocol('messages')
config.setDefaultReasoning('high')
assert.equal(chat.getComposerOptions(null).thinking, true)
const reasoningChat = await send('Use my default thinking effort')
assert.equal(requests.at(-1).body.thinking.type, 'enabled')
assert.equal(requests.at(-1).body.output_config.effort, 'high')
config.setTurnChoice(config.turnChoiceScope(reasoningChat, null), { thinking: false })
await send('Skip this turn only', reasoningChat)
assert.equal(requests.at(-1).body.thinking.type, 'disabled')
await send('Use the saved default again', reasoningChat)
assert.equal(requests.at(-1).body.output_config.effort, 'high')
config.setDefaultReasoning('off')
assert.equal(chat.getComposerOptions(reasoningChat).thinking, false)
const legacyProject = config.resolveTurnOptions(config.useSettings.getState(), {reasoningEffort:'max'})
assert.equal(legacyProject.thinking, true)
assert.equal(legacyProject.reasoningEffort, 'max')
assert.equal(config.resolveTurnOptions(config.useSettings.getState(), {reasoningEffort:'high', thinking:false}).thinking,false)
config.setDefaultReasoning('high')
const noNative = config.resolveTurnOptions(config.useSettings.getState(), { modelServiceId: standardChat.id })
assert.equal(noNative.thinking, false)
assert.equal(noNative.auxiliaryThinking, false)
console.log('Model migration, protocol requests, project defaults, first-turn rules, native thinking inheritance, single-turn override and prompt snapshots passed.')
