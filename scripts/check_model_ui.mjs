import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
const load = (name) => import(pathToFileURL(resolve(process.argv[2], 'src/services', name + '.js')))
globalThis.__API_ORIGIN__ = 'https://api.deepseek.com'
const { modelChoices } = await load('modelChoices')
const fictional = {
  baseUrl: 'https://amr-link.open-design.ai/v1', label: 'OpenDesign · test-model', model: 'test-model',
  protocol: 'anthropic', capabilities: { thinking: false, search: false, attachments: false, deepSeek: false },
}
const old = { ...fictional, id: 'model-old' }
const copy = { ...fictional, id: 'model-copy' }
const api = { ...fictional, id: 'model-api' }
const another = { ...fictional, id: 'model-another' }
const choices = modelChoices([old, copy, api, another], [
  { id: old.id, account: old.id, subscription: true },
  { id: copy.id, account: old.id, subscription: true },
  { id: api.id, account: api.id, subscription: false },
  { id: another.id, account: another.id, subscription: false },
], copy.id, true)
assert.deepEqual(choices.map(({id,label}) => [id,label]), [
  [copy.id, 'OpenDesign · test-model · 订阅'],
  [api.id, 'OpenDesign · test-model · API · 配置 1'],
  [another.id, 'OpenDesign · test-model · API · 配置 2'],
])
assert.equal(modelChoices([old, copy], [], copy.id, false).length, 2, 'unknown credentials must retain separate profiles')
const responses = { ...copy, protocol: 'responses' }
const sameAccount = [old, responses].map(({ id }) => ({ id, account: old.id, subscription: true }))
assert.deepEqual(modelChoices([old, responses], sameAccount, null, false).map(({ id, label }) => [id, label]), [
  [old.id, 'OpenDesign · test-model · Subscription · anthropic'],
  [responses.id, 'OpenDesign · test-model · Subscription · responses'],
])
const { normalizeModelService, supportedReasoningEfforts } = await load('modelServices')
assert.equal(normalizeModelService({ ...old, authorization: 'subscription' }).authorization, 'subscription')
assert.equal(normalizeModelService(old).authorization, undefined)
assert.deepEqual(supportedReasoningEfforts({ ...old, capabilities: { ...old.capabilities, thinking: true } }), ['low','high'])
assert.deepEqual(supportedReasoningEfforts(old), ['low','high','max'])
const { requestDeepSeekNotes, safeDeepSeekUrl } = await load('api/deepSeekAssist')
const signal = new AbortController().signal
let count = 0
const notes = await requestDeepSeekNotes({ prompt: 'Find the origin of this method', thinking: true, search: true, effort: 'max' }, signal,
  async function* (config, body, requestSignal) {
    count++
    assert.equal(config.baseUrl, 'https://api.deepseek.com')
    assert.equal(config.protocol, 'messages')
    assert.equal(config.reasoningEffort, 'max')
    assert.equal(config.serviceId, undefined)
    assert.deepEqual(body.thinking, {type:'enabled'})
    assert.deepEqual(body.tools, [{type:'deepseek_web_search',name:'deepseek_web_search'}])
    assert.deepEqual(body.messages, [{role:'user',content:'Find the origin of this method'}])
    assert.equal(requestSignal, signal)
    yield {type:'content_block_delta', index:0, delta:{type:'thinking_delta', thinking:'private reasoning'}}
    yield {type:'content_block_delta', index:1, delta:{type:'text_delta', text:'Evidence was found.'}}
    yield {type:'content_block_delta', index:1, delta:{type:'citations_delta', citation:{url:'https://test.invalid/paper',title:'Paper',cited_text:'An excerpt'}}}
    yield {type:'content_block_delta', index:1, delta:{type:'citations_delta', citation:{url:'javascript:alert(1)',title:'Ignore'}}}
    yield {type:'message_stop'}
  }
)
assert.equal(count, 1)
assert.deepEqual(notes, {text:'Evidence was found.',sources:[{url:'https://test.invalid/paper',title:'Paper',snippet:'An excerpt'}]})
assert.equal(safeDeepSeekUrl('https://user:secret@test.invalid'), undefined)
const { catalogCapabilities } = await load('api/modelCapabilities')
assert.equal(catalogCapabilities({supported_parameters:['reasoning_effort','web_search_options']}).thinking,true)
assert.equal(catalogCapabilities({supported_parameters:['reasoning_effort','web_search_options']}).search,true)
console.log('PASS: duplicate models bind to the same credential only, source labels distinguish subscriptions, and explicit DeepSeek help uses the official API and returns safe notes.')

