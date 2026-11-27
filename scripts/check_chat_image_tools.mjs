import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
const load = (name) => import(pathToFileURL(resolve(process.argv[2], 'src/services/api', name + '.js')))
const { ImageToolCapture, imageToolPayload, imageToolPrompt } = await load('imageTool')
const { discoverModels } = await load('discoverProtocol')
const signal = new AbortController().signal
const baseUrl = 'https://test.invalid/v1'
for (const protocol of ['anthropic', 'chat-completions', 'gemini']) {
  const pageKey = { anthropic: 'after_id', 'chat-completions': 'after', gemini: 'pageToken' }[protocol]
  let requests = 0
  const models = await discoverModels(baseUrl, 'fixture', protocol, ({ url }) => {
    requests++
    const parsed = new URL(url)
    assert.equal(parsed.origin, 'https://test.invalid')
    if (requests === 1) {
      assert.equal(parsed.search, '')
      return Response.json(protocol === 'gemini'
        ? { models: [{ name: 'models/a' }], nextPageToken: 'a' }
        : { data: [{ id: 'a' }], has_more: true, last_id: 'a' })
    }
    assert.equal(parsed.searchParams.get(pageKey), 'a')
    return Response.json({ data: [{ id: 'a' }, { id: 'z' }], has_more: false })
  }, signal)
  assert.deepEqual(models, ['a', 'z'])
  assert.equal(requests, 2)
}

const args = '{"prompt":"Draw a field notebook"}'
const cases = [
  ['messages', [
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Consider the request.' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'opaque' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'call', name: 'generate_image', input: {} } },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: args.slice(0, 8) } },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: args.slice(8) } },
    { type: 'content_block_stop', index: 1 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
  ]],
  ['chat-completions', [
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call', function: { name: 'generate_image', arguments: args.slice(0, 8) } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(8) } }] } }] },
    { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
  ]],
  ['responses', [
    { type: 'response.output_item.done', output_index: 0, item: { type: 'reasoning', id: 'r', encrypted_content: 'opaque' } },
    { type: 'response.output_item.done', output_index: 1, item: { type: 'function_call', call_id: 'call', name: 'generate_image', arguments: args } },
    { type: 'response.completed', response: {} },
  ]],
  ['gemini', [
    { candidates: [{ content: { parts: [{ functionCall: { id: 'call', name: 'generate_image', args: JSON.parse(args) }, thoughtSignature: 'opaque' }] } }] },
    { candidates: [{ finishReason: 'STOP' }] },
  ]],
]
for (const [protocol, frames] of cases) {
  const capture = new ImageToolCapture(protocol)
  for (const frame of frames.slice(0, -1)) { capture.observe(frame) }
  assert.deepEqual(capture.calls(), [])
  capture.observe(frames.at(-1))
  const calls = capture.calls()
  assert.equal(calls.length, 1)
  assert.equal(imageToolPrompt(calls[0]), 'Draw a field notebook')
  const output = { ok: true, assetId: 'img-test' }
  const continuation = capture.continuation(new Map([['call', output]]))
  assert.match(JSON.stringify(continuation), /img-test/)
  assert.match(JSON.stringify(continuation), /call/)
  if (protocol !== 'chat-completions') { assert.match(JSON.stringify(continuation), /opaque/) }
  const first = imageToolPayload(protocol, {}, { observe: capture.observe })
  assert.match(JSON.stringify(first.tools), /generate_image/)
  const next = imageToolPayload(protocol, {}, { continuation })
  assert.match(JSON.stringify(next), /img-test/)
  assert.ok(next.tool_choice || next.toolConfig)
}
assert.equal(imageToolPrompt({ id: 'one', name: 'unregistered', arguments: { prompt: 'ignored' } }), undefined)
console.log('PASS: paginated Anthropic, OpenAI-compatible and Gemini catalogs, plus complete tool calls and native continuations.')

