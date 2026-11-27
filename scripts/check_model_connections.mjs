import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const load = (mod) => import(pathToFileURL(resolve(process.argv[2], 'src/services/api', mod + '.js')))
const { candidateRoutes, discoverModels, discoverProtocol } = await load('discoverProtocol')
const { GeminiDecoder, toGeminiRequest } = await load('gemini')
const signal = new AbortController().signal
const base = 'https://example.invalid'
const definitions = [
  ['chat-completions', '/v1/chat/completions', 'any', { choices: [{ finish_reason: 'stop' }] }, 'Authorization'],
  ['responses', '/v1/responses', 'any', { type: 'response.completed' }, 'Authorization'],
  ['anthropic', '/v1/messages', 'claude', { type: 'message_stop' }, 'x-api-key'],
  ['gemini', '/v1beta/models/gemini-demo:streamGenerateContent?alt=sse', 'gemini-demo', { candidates: [{ finishReason: 'STOP' }] }, 'x-goog-api-key'],
]
for (const [protocol, path, model, event, header] of definitions) {
  const seen = []
  const send = async (probe) => {
    seen.push(probe.url)
    assert.equal(new URL(probe.url).origin, base)
    if (probe.url !== base + path) { return new Response('<html>SPA</html>', { headers: { 'Content-Type': 'text/html' } }) }
    assert.match(probe.headers[header], /test-key$/)
    assert.ok(JSON.parse(probe.body))
    return new Response('data: ' + JSON.stringify(event) + '\r\n\r\n', { headers: { 'Content-Type': 'text/event-stream' } })
  }
  const result = await discoverProtocol(base, model, 'test-key', 'auto', send, signal)
  assert.equal(result.protocol, protocol)
  assert.equal(result.baseUrl, base + (protocol === 'gemini' ? '/v1beta' : '/v1'))
  assert.equal(seen.filter((item) => item === base + path).length, 1)
  assert.deepEqual(candidateRoutes(base + path, model, 'auto'), [result])
}
for (const status of [401, 403, 429, 503]) {
  let count = 0
  await assert.rejects(discoverProtocol(base, 'any', 'test-key', 'auto', async () => {
    count++; return new Response('', { status })
  }, signal), new RegExp('HTTP ' + status))
  assert.equal(count, 1)
}
assert.equal(candidateRoutes(base + '/my/prefix/v1', 'x', 'responses')[0].baseUrl, base + '/my/prefix/v1')
assert.throws(() => candidateRoutes('https://secret@example.invalid', 'x', 'auto'))
assert.deepEqual(await discoverModels(base, 'key', 'auto', async (probe) => {
  assert.equal(probe.method, 'GET')
  return Response.json({ data: [{ id: 'first' }, { id: 'second' }] })
}, signal), ['first', 'second'])
const req = toGeminiRequest({ system: 'Cite page numbers.', messages: [
  { role: 'user', content: 'first' }, { role: 'assistant', content: [{ type: 'text', text: 'reply' }] },
  { role: 'user', content: 'second' },
] })
assert.deepEqual(req.systemInstruction.parts, [{ text: 'Cite page numbers.' }])
assert.deepEqual(req.contents.map((c) => c.role), ['user', 'model', 'user'])
const decoder = new GeminiDecoder()
const first = decoder.push({ candidates: [{ content: { parts: [{ text: 'think', thought: true }, { text: 'hello' }] } }] })
assert.deepEqual(first.filter((e) => e.type === 'content_block_delta').map((e) => e.delta.type), ['thinking_delta', 'text_delta'])
const end = decoder.push({ candidates: [{ finishReason: 'MAX_TOKENS' }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, cachedContentTokenCount: 2 } })
assert.equal(end.at(-1).type, 'message_stop')
assert.equal(end.find((e) => e.type === 'message_delta').delta.stop_reason, 'max_tokens')
assert.throws(() => new GeminiDecoder().push({ error: { message: 'quota' } }), /quota/)
console.log('PASS: four protocols, root and full endpoints, same origin, HTML fallbacks, auth/quota stops, catalog, Gemini history/instructions, thoughts and terminal events.')

