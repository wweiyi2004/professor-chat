// Run against an isolated tsc --noEmit false --outDir <directory> build.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const load = (path) => import(pathToFileURL(resolve(process.argv[2], 'src/services', path + '.js')))
const serviceA = 'https://service-a.invalid'
const serviceB = 'https://service-b.invalid'
const contents = ['Original paper alpha', 'Original paper beta']
const accounts = new Map([[serviceA, 'old'], [serviceB, 'other']])
const accountKey = (baseUrl, serviceId) => serviceId ? JSON.stringify([baseUrl, serviceId]) : baseUrl
const storage = new Map()
const originals = new Map()
const sessions = new Map()
const submissions = new Map()
const responses = new Map()
const uploads = []
const turns = []
const encoder = new TextEncoder()
const decoder = new TextDecoder()
let nextRequest = 0
let rejectedId
let holdUpload

Object.assign(globalThis, {
  __API_ORIGIN__: serviceA,
  isTauri: true,
  window: globalThis,
  document: { visibilityState: 'hidden' },
  cancelAnimationFrame() {},
  localStorage: {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key),
  },
})

const unpack = (data) => {
  const end = 4 + new DataView(data.buffer, data.byteOffset).getUint32(0, true)
  return { header: JSON.parse(decoder.decode(data.subarray(4, end))), body: data.subarray(end) }
}

const fileFrame = (mime, bytes) => {
  const label = encoder.encode(mime)
  const frame = new Uint8Array(4 + label.length + bytes.length)
  new DataView(frame.buffer).setUint32(0, label.length, true)
  frame.set(label, 4)
  frame.set(bytes, 4 + label.length)
  return frame.buffer
}

const setResponse = (response, status, contentType, payload) => Object.assign(response, {
  status, contentType, body: encoder.encode(payload), sent: false,
})

window.__TAURI_INTERNALS__ = {
  invoke: async (command, args) => {
    if (command === 'chat_storage_write_file') {
      const { header, body } = unpack(args)
      originals.set(header.id, fileFrame(header.mime, body))
      return
    }
    if (command === 'chat_storage_read_file') {
      return originals.get(args.id) ?? new ArrayBuffer(0)
    }
    if (command === 'chat_storage_query') {
      const { action } = args
      switch (action.type) {
        case 'needsMigration': return false
        case 'lookupTurn': return submissions.get(action.commandId) ?? null
        case 'sessionSnapshot': return sessions.get(action.id) ?? { revision: 0, session: null }
        case 'save':
        case 'submitTurn': {
          const session = structuredClone(action.session)
          const revision = (sessions.get(session.id)?.revision ?? 0) + 1
          sessions.set(session.id, { session, revision })
          if (action.type === 'submitTurn') {
            const result = { sessionId: session.id, replyId: action.replyId, revision, created: true }
            submissions.set(action.commandId, { ...result, created: false })
            return result
          }
          return
        }
        default: throw Error(`Unexpected storage action ${action.type}`)
      }
    }
    if (command === 'model_credential_status') {
      return accounts.has(accountKey(args.baseUrl, args.serviceId))
    }
    if (command === 'model_credential_verify') {
      assert.ok(args.secret.startsWith('fixture-token-'))
      accounts.set(accountKey(args.baseUrl, args.serviceId), args.secret.slice('fixture-token-'.length))
      return 200
    }
    if (command === 'model_credential_copy_legacy') {
      const target = accountKey(args.baseUrl, args.serviceId)
      const source = accounts.get(args.baseUrl)
      if (accounts.has(target) || !source) {return false}
      accounts.set(target, source)
      return true
    }
    if (command === 'model_http_open') {
      const { header, body } = unpack(args)
      responses.set(++nextRequest, { ...header, request: decoder.decode(body) })
      return nextRequest
    }
    if (command === 'model_http_send') {
      const response = responses.get(args.rid)
      const account = accounts.get(accountKey(response.baseUrl, response.serviceId))
      if (!account) {
        setResponse(response, 401, 'application/json', '{"error":{"message":"missing credential"}}')
      } else if (response.operation === 'balance') {
        setResponse(response, 200, 'application/json', JSON.stringify({ balance_infos: [{ currency: account }] }))
      } else if (response.operation === 'uploadFile') {
        await holdUpload
        const bytes = contents.find((text) => response.request.includes(text))
        assert.ok(bytes, 'Upload did not contain original file data')
        const id = `file-api-${account}-${uploads.length + 1}`
        uploads.push({ baseUrl: response.baseUrl, account, bytes, id })
        setResponse(response, 200, 'application/json', JSON.stringify({ id }))
      } else {
        assert.equal(response.operation, 'messages')
        const request = JSON.parse(response.request)
        const fileIds = request.messages.flatMap((message) =>
          typeof message.content === 'string'
            ? []
            : message.content.flatMap((block) => block.source?.file_id ? [block.source.file_id] : [])
        )
        assert.ok(fileIds.every((id) => id.startsWith(`file-api-${account}-`)), 'Foreign file ID reached model API')
        turns.push({ baseUrl: response.baseUrl, account, fileIds })
        if (rejectedId && fileIds.includes(rejectedId)) {
          const invalid = rejectedId
          rejectedId = undefined
          setResponse(response, 400, 'application/json', JSON.stringify({
            error: { message: `file data not found for file_id ${invalid}` },
          }))
        } else {
          setResponse(response, 200, 'text/event-stream', 'event: message_stop\ndata: {"type":"message_stop"}\n\n')
        }
      }
      return { status: response.status, statusText: '', contentType: response.contentType, hasBody: true }
    }
    if (command === 'model_http_read') {
      const response = responses.get(args.rid)
      if (response.sent) {return Uint8Array.of(0).buffer}
      response.sent = true
      const frame = new Uint8Array(response.body.length + 1)
      frame[0] = 1
      frame.set(response.body, 1)
      return frame.buffer
    }
    if (command === 'model_http_close') {
      responses.delete(args.rid)
      return
    }
    throw Error(`Unexpected IPC command ${command}`)
  },
}

const settings = await load('settings')
const chat = await load('chat/store')
const drafts = await load('chat/drafts')
const attachment = await load('attachments')
const bindings = await load('chat/fileBindings')
const waitFor = async (condition) => {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (condition()) {return}
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
  throw Error('File binding test timed out')
}
const waitForIdle = () => waitFor(() => !Object.keys(chat.useChatStore.getState().streaming).length)

settings.setApiBaseUrl(serviceA)
const firstScope = settings.getFileBindingScope(serviceA)
chat.useChatStore.setState({ ready: true })
drafts.setDraftText(null, 'Read both attached papers')
assert.equal(drafts.addDraftFiles(null, contents.map((text, index) =>
  new File([text], `paper-${index}.txt`, { type: 'text/plain' }))), null)
await waitFor(() => drafts.getDraft(null).attachments.every(({ id }) =>
  attachment.useUploads.getState().tasks[id]?.status === 'done'
))
const draftBindings = drafts.prepareDraftMessage(drafts.getDraft(null), attachment.useUploads.getState().tasks)
assert.equal(draftBindings.files.length, 2)
const firstIds = draftBindings.files.map((file) => file.remoteIds[firstScope])
assert.ok(firstIds.every(Boolean))

// Draft A had already finished uploading. Normal send to B must retain A's binding and use fresh B ids.
settings.setApiBaseUrl(serviceB)
const scopeB = settings.getFileBindingScope(serviceB)
assert.ok(await chat.sendMessage(null, 'fixture-first-turn'))
await waitForIdle()
const sessionId = chat.useChatStore.getState().activeId
const currentFiles = () => chat.useChatStore.getState().sessionCache[sessionId].messages[0].files
const idsAt = (scope) => currentFiles().map((file) => bindings.getScopedFileId(file, scope))
assert.deepEqual(idsAt(firstScope), firstIds)
const idsB = idsAt(scopeB)
assert.equal(uploads.length, 4)
assert.deepEqual(turns.at(-1), { baseUrl: serviceB, account: 'other', fileIds: idsB })

settings.setApiBaseUrl(serviceA)
chat.regenerateReply(sessionId)
await waitForIdle()
assert.equal(uploads.length, 4)
assert.deepEqual(turns.at(-1), { baseUrl: serviceA, account: 'old', fileIds: firstIds })

await settings.withCredentialUpdate(serviceA, async () => {
  accounts.set(serviceA, 'new')
  settings.rememberVerifiedKey(serviceA, 'fixture-secret-not-persisted')
})
const newScope = settings.getFileBindingScope(serviceA)
assert.notEqual(newScope, firstScope)
assert.equal(settings.getFileBindingScope(serviceB), scopeB)
chat.regenerateReply(sessionId)
await waitForIdle()
const newIds = idsAt(newScope)
assert.equal(uploads.length, 6)
assert.deepEqual(turns.at(-1), { baseUrl: serviceA, account: 'new', fileIds: newIds })

rejectedId = newIds[0]
chat.regenerateReply(sessionId)
await waitForIdle()
assert.equal(uploads.length, 7)
assert.notEqual(idsAt(newScope)[0], newIds[0])
assert.equal(idsAt(newScope)[1], newIds[1])
assert.deepEqual(idsAt(firstScope), firstIds)
assert.deepEqual(idsAt(scopeB), idsB)
assert.deepEqual(turns.at(-1).fileIds, idsAt(newScope))

const legacy = { ...currentFiles()[0], remoteIds: undefined }
assert.equal(await bindings.resolveRequestFile(legacy, serviceA, newScope, async () => undefined), null)
const archiveOnly = { ...currentFiles()[0], remoteIds: { importedDevice: 'file-api-foreign' } }
assert.equal(await bindings.resolveRequestFile(archiveOnly, serviceA, newScope, async () => undefined), null)

// Same original uploaded concurrently to distinct services must not share pending work.
const original = new File([contents[0]], 'paper.txt', { type: 'text/plain' })
let releaseUpload
holdUpload = new Promise((resolve) => { releaseUpload = resolve })
const left = attachment.uploadScopedFile('concurrent', original, original.name, false, serviceA, newScope)
const duplicate = attachment.uploadScopedFile('concurrent', original, original.name, false, serviceA, newScope)
const right = attachment.uploadScopedFile('concurrent', original, original.name, false, serviceB, scopeB)
assert.equal(left, duplicate)
assert.notEqual(left, right)
await waitFor(() => [...responses.values()].filter((response) => response.operation === 'uploadFile').length === 2)
let changed = false
const rotate = settings.withCredentialUpdate(serviceA, async () => {
  changed = true
  accounts.set(serviceA, 'next')
  settings.rememberVerifiedKey(serviceA, 'fixture-next-secret-not-persisted')
})
assert.equal(changed, false)
assert.throws(() => settings.getFileBindingScope(serviceA))
assert.equal(settings.getFileBindingScope(serviceB), scopeB)
releaseUpload()
const [leftId, rightId] = await Promise.all([left, right])
await rotate
assert.match(leftId, /^file-api-new-/)
assert.match(rightId, /^file-api-other-/)
assert.notEqual(settings.getFileBindingScope(serviceA), newScope)
assert.equal(uploads.length, 9)
assert.equal([...storage.values()].some((value) => value.includes('fixture-secret')), false)
console.log('Send, regenerate, account changes, exact invalidation, and concurrent upload binding passed.')

const api = await load('api/client')
const profile = (id, baseUrl = serviceA) => ({
  id,
  label: id,
  model: 'deepseek-flash',
  baseUrl,
  protocol: 'messages',
  capabilities: { thinking: true, search: true, attachments: true, deepSeek: true },
})
const profileA = settings.saveModelService(profile('model-profile-a'))
const profileB = settings.saveModelService(profile('model-profile-b'))
assert.equal(await settings.isModelCredentialConfigured(serviceA, profileA.id), false)
assert.equal(await settings.isModelCredentialConfigured(serviceA, profileB.id), false)

const verify = (service, account) => settings.withCredentialUpdate(service.baseUrl, async () => {
  const fixtureSecret = `fixture-token-${account}`
  await api.verifyApiKey(fixtureSecret, service.baseUrl, service.id)
  settings.rememberVerifiedKey(service.baseUrl, fixtureSecret, service.id)
}, service.id)
await verify(profileA, 'profile-a')
await verify(profileB, 'profile-b')
assert.ok(await settings.isModelCredentialConfigured(serviceA, profileA.id))
assert.ok(await settings.isModelCredentialConfigured(serviceA, profileB.id))
const info = async (service) => (await api.getBalance(service.baseUrl, undefined, service.id))[0].currency
assert.equal(await info(profileA), 'profile-a')
assert.equal(await info(profileB), 'profile-b')
assert.equal(await settings.migrateLegacyModelCredential(serviceA, profileA.id), false)
assert.equal(await info(profileA), 'profile-a')
const migrated = settings.saveModelService(profile('model-legacy-migrate'))
assert.equal(await settings.migrateLegacyModelCredential(serviceA, migrated.id), true)
assert.equal(await info(migrated), 'next')

const scopeProfileA = settings.getFileBindingScope(serviceA, profileA.id)
const scopeProfileB = settings.getFileBindingScope(serviceA, profileB.id)
assert.notEqual(scopeProfileA, scopeProfileB)
settings.selectDefaultModelService(profileA.id)
chat.newChat()
drafts.setDraftText(null, 'Read my attached paper')
assert.equal(drafts.addDraftFiles(null, [original], serviceA, [], profileA.id), null)
await waitFor(() => drafts.getDraft(null).attachments.every(({ id }) =>
  attachment.useUploads.getState().tasks[id]?.status === 'done'
))
assert.ok(await chat.sendMessage(null))
await waitForIdle()
const profileSession = chat.useChatStore.getState().activeId
const profileFile = () => chat.useChatStore.getState().sessionCache[profileSession].messages[0].files[0]
const uploadedA = bindings.getScopedFileId(profileFile(), scopeProfileA)
assert.ok(uploadedA)
assert.deepEqual(turns.at(-1), { baseUrl: serviceA, account: 'profile-a', fileIds: [uploadedA] })
chat.regenerateReply(profileSession, undefined, undefined, profileB.id)
await waitForIdle()
const uploadedB = bindings.getScopedFileId(profileFile(), scopeProfileB)
assert.ok(uploadedB)
assert.deepEqual(turns.at(-1), { baseUrl: serviceA, account: 'profile-b', fileIds: [uploadedB] })
chat.regenerateReply(profileSession, undefined, undefined, profileA.id)
await waitForIdle()
assert.deepEqual(turns.at(-1), { baseUrl: serviceA, account: 'profile-a', fileIds: [uploadedA] })
assert.equal(bindings.getScopedFileId(profileFile(), scopeProfileB), uploadedB)

const changedEndpoint = settings.saveModelService(profile(profileA.id, 'https://new-origin.invalid'))
assert.equal(await settings.isModelCredentialConfigured(changedEndpoint.baseUrl, changedEndpoint.id), false)
await assert.rejects(() => info(changedEndpoint), { status: 401 })
const differentEndpointScope = settings.getFileBindingScope(changedEndpoint.baseUrl, profileA.id)
assert.notEqual(differentEndpointScope, scopeProfileA)
assert.equal(bindings.getScopedFileId(profileFile(), differentEndpointScope), null)
assert.ok(await settings.isModelCredentialConfigured(serviceA, profileA.id))
assert.equal(await info(profileB), 'profile-b')
assert.doesNotMatch(JSON.stringify(settings.exportModelServiceSettings()), /fixture-token-/)
console.log('Same-URL profiles keep separate credentials, balances, uploads, and stored bindings; endpoint edits preserve origin isolation.')
