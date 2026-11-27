import http from 'node:http'
import zlib from 'node:zlib'

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i]
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
    }
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const tag = Buffer.from(type, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0)
  return Buffer.concat([len, tag, data, crc])
}

export function makeSolidPng(r, g, b) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(2, 0)
  ihdr.writeUInt32BE(2, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const rows = Buffer.from([0, r, g, b, r, g, b, 0, r, g, b, r, g, b])
  const idat = zlib.deflateSync(rows)
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))])
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

export async function startMockSuite() {
  const state = {
    requests: [],
    mcpCallAttempts: new Map(),
    mcpExecutedKeys: new Map(),
    imageGenCalls: 0,
    imageEditCalls: 0,
    failMcpFirstAttempt: true,
    slowChunkDelayMs: 350,
    expectedChatKey: 'sk-valid-key-2026',
    expectedImageKey: 'img-secret-123',
    expectedMcpKey: 'mcp-secret-999',
  }

  const sseEvent = (res, event, data) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const rawBody = await readBody(req)
    const bodyText = rawBody.toString('utf8')
    let jsonBody = null
    try {
      jsonBody = bodyText ? JSON.parse(bodyText) : null
    } catch {
      jsonBody = null
    }
    state.requests.push({
      method: req.method,
      path: url.pathname,
      headers: req.headers,
      body: jsonBody || bodyText.slice(0, 600),
    })

    if (url.pathname === '/models') {
      const auth = req.headers.authorization || ''
      if (!auth.includes(state.expectedChatKey)) {
        res.writeHead(401, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'Invalid API key' } }))
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: 'deepseek-flash' }, { id: 'deepseek-v4-pro' }] }))
      return
    }

    if (url.pathname === '/user/balance') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          is_available: true,
          balance_infos: [{ currency: 'CNY', total_balance: '42.50' }],
        })
      )
      return
    }

    if (url.pathname === '/anthropic/v1/files' && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ id: `file_mock_${Date.now()}` }))
      return
    }

    const extractPromptText = () => {
      if (!jsonBody) {
        return ''
      }
      if (Array.isArray(jsonBody.messages)) {
        const last = [...jsonBody.messages].reverse().find((m) => m.role === 'user')
        if (!last) {
          return ''
        }
        if (typeof last.content === 'string') {
          return last.content
        }
        if (Array.isArray(last.content)) {
          return last.content.map((c) => c.text || '').join(' ')
        }
      }
      if (Array.isArray(jsonBody.input)) {
        return JSON.stringify(jsonBody.input)
      }
      return bodyText
    }

    const promptText = extractPromptText()

    if (
      url.pathname === '/anthropic/v1/messages' ||
      url.pathname === '/chat/completions' ||
      url.pathname === '/beta/chat/completions' ||
      url.pathname === '/responses'
    ) {
      if (promptText.includes('[CASE:AUTH_FAIL]')) {
        res.writeHead(401, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'Unauthorized key rejected' } }))
        return
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
      })

      if (url.pathname === '/chat/completions' || url.pathname === '/beta/chat/completions') {
        const chunk = (delta, finish = null, usage = null) => {
          res.write(
            `data: ${JSON.stringify({
              id: 'chatcmpl_1',
              model: jsonBody?.model || 'deepseek-flash',
              choices: [{ index: 0, delta, finish_reason: finish }],
              ...(usage ? { usage } : {}),
            })}\n\n`
          )
        }
        chunk({ reasoning_content: 'ChatCompletions reasoning step.' })
        chunk({ content: 'ChatCompletions reply: $x^2 + y^2 = z^2$' })
        chunk({}, 'stop', { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 })
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }

      if (url.pathname === '/responses') {
        sseEvent(res, 'response.created', {
          type: 'response.created',
          response: { id: 'resp_1', model: jsonBody?.model || 'deepseek-flash', status: 'in_progress' },
        })
        sseEvent(res, 'response.output_item.added', {
          type: 'response.output_item.added',
          output_index: 0,
          item: { type: 'reasoning', id: 'rs_1', summary: [] },
        })
        sseEvent(res, 'response.reasoning_summary_text.delta', {
          type: 'response.reasoning_summary_text.delta',
          item_id: 'rs_1',
          output_index: 0,
          summary_index: 0,
          delta: 'Responses reasoning trace.',
        })
        sseEvent(res, 'response.output_item.done', {
          type: 'response.output_item.done',
          output_index: 0,
          item: { type: 'reasoning', id: 'rs_1' },
        })
        sseEvent(res, 'response.output_item.added', {
          type: 'response.output_item.added',
          output_index: 1,
          item: { type: 'message', id: 'msg_1', role: 'assistant', content: [] },
        })
        sseEvent(res, 'response.output_text.delta', {
          type: 'response.output_text.delta',
          item_id: 'msg_1',
          output_index: 1,
          content_index: 0,
          delta: 'Responses output verified.',
        })
        sseEvent(res, 'response.output_item.done', {
          type: 'response.output_item.done',
          output_index: 1,
          item: { type: 'message', id: 'msg_1' },
        })
        sseEvent(res, 'response.completed', {
          type: 'response.completed',
          response: {
            id: 'resp_1',
            status: 'completed',
            usage: { input_tokens: 14, output_tokens: 9 },
          },
        })
        res.end()
        return
      }

      // Anthropic / Messages API
      const msgId = `msg_${Date.now()}`
      sseEvent(res, 'message_start', {
        type: 'message_start',
        message: {
          id: msgId,
          role: 'assistant',
          model: jsonBody?.model || 'deepseek-flash',
          usage: { input_tokens: 10 },
        },
      })

      if (promptText.includes('[CASE:SLOW_STREAM]') || promptText.includes('[CASE:VERY_SLOW_STREAM]')) {
        const verySlow = promptText.includes('[CASE:VERY_SLOW_STREAM]')
        const total = verySlow ? 20 : 16
        const delayMs = verySlow ? 700 : state.slowChunkDelayMs
        sseEvent(res, 'content_block_start', {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: '' },
        })
        for (let i = 1; i <= total; i += 1) {
          if (res.destroyed || res.writableEnded) {
            return
          }
          sseEvent(res, 'content_block_delta', {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'text_delta', text: `Chunk-${i} ` },
          })
          await new Promise((r) => setTimeout(r, delayMs))
        }
        sseEvent(res, 'content_block_stop', { type: 'content_block_stop', index: 0 })
        sseEvent(res, 'message_delta', {
          type: 'message_delta',
          delta: { stop_reason: 'end_turn' },
          usage: { output_tokens: total },
        })
        sseEvent(res, 'message_stop', { type: 'message_stop' })
        res.end()
        return
      }

      if (promptText.includes('[CASE:TRUNCATED]')) {
        sseEvent(res, 'content_block_start', {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: '' },
        })
        sseEvent(res, 'content_block_delta', {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'Truncated partial body ' },
        })
        await new Promise((r) => setTimeout(r, 250))
        req.socket.destroy()
        return
      }

      if (promptText.includes('[CASE:STREAM_ERROR]')) {
        sseEvent(res, 'content_block_start', {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: '' },
        })
        sseEvent(res, 'content_block_delta', {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'Before stream error ' },
        })
        sseEvent(res, 'error', {
          type: 'error',
          error: { type: 'api_error', message: 'Simulated mid-stream failure' },
        })
        res.end()
        return
      }

      if (promptText.includes('[CASE:REFUSAL]')) {
        sseEvent(res, 'content_block_start', {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: '' },
        })
        sseEvent(res, 'content_block_delta', {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'Should be discarded on refusal' },
        })
        sseEvent(res, 'content_block_stop', { type: 'content_block_stop', index: 0 })
        sseEvent(res, 'message_delta', {
          type: 'message_delta',
          delta: { stop_reason: 'refusal' },
        })
        sseEvent(res, 'message_stop', { type: 'message_stop' })
        res.end()
        return
      }

      if (
        promptText.includes('[CASE:MAX_TOKENS]') &&
        !(
          Array.isArray(jsonBody?.messages) &&
          jsonBody.messages.length > 0 &&
          jsonBody.messages[jsonBody.messages.length - 1].role === 'assistant'
        )
      ) {
        sseEvent(res, 'content_block_start', {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: '' },
        })
        sseEvent(res, 'content_block_delta', {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'First half before output cap ' },
        })
        sseEvent(res, 'content_block_stop', { type: 'content_block_stop', index: 0 })
        sseEvent(res, 'message_delta', {
          type: 'message_delta',
          delta: { stop_reason: 'max_tokens' },
          usage: { output_tokens: 4096 },
        })
        sseEvent(res, 'message_stop', { type: 'message_stop' })
        res.end()
        return
      }

      const addr = server.address()
      const base = `http://127.0.0.1:${addr.port}`
      sseEvent(res, 'content_block_start', {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'thinking', thinking: '' },
      })
      sseEvent(res, 'content_block_delta', {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'thinking_delta', thinking: 'Checking paper page & citations.' },
      })
      sseEvent(res, 'content_block_stop', { type: 'content_block_stop', index: 0 })

      sseEvent(res, 'content_block_start', {
        type: 'content_block_start',
        index: 1,
        content_block: {
          type: 'server_tool_use',
          id: 'srv_1',
          name: 'deepseek_web_search',
          input: { action: 'search', queries: ['transformer survey'] },
          caller: { type: 'direct' },
          kind: 'search',
        },
      })
      sseEvent(res, 'content_block_stop', { type: 'content_block_stop', index: 1 })
      sseEvent(res, 'content_block_start', {
        type: 'content_block_start',
        index: 2,
        content_block: {
          type: 'web_search_tool_result',
          tool_use_id: 'srv_1',
          kind: 'search',
          content: [
            {
              type: 'web_search_result',
              url: `${base}/source/paper1`,
              title: 'Transformer Survey Source',
              snippet: 'Mocked web source snippet for citation.',
              site_name: 'mock.papers',
              encrypted_content: '',
            },
          ],
        },
      })
      sseEvent(res, 'content_block_stop', { type: 'content_block_stop', index: 2 })

      sseEvent(res, 'content_block_start', {
        type: 'content_block_start',
        index: 3,
        content_block: { type: 'text', text: '' },
      })
      sseEvent(res, 'content_block_delta', {
        type: 'content_block_delta',
        index: 3,
        delta: {
          type: 'text_delta',
          text:
            `Model=${jsonBody?.model || 'unknown'} answered cleanly. ` +
            '公式：$a^2+b^2=c^2$\n\n```ts\nconst ok = true\n```\n\n中文与English混合123。',
        },
      })
      sseEvent(res, 'content_block_delta', {
        type: 'content_block_delta',
        index: 3,
        delta: {
          type: 'citations_delta',
          citation: {
            type: 'web_search_result_location',
            url: `${base}/source/paper1`,
            title: 'Transformer Survey Source',
            cited_text: 'Mocked web source snippet for citation.',
          },
        },
      })
      sseEvent(res, 'content_block_stop', { type: 'content_block_stop', index: 3 })
      sseEvent(res, 'message_delta', {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn', title: 'Verified Paper Session' },
        usage: { input_tokens: 21, output_tokens: 34 },
      })
      sseEvent(res, 'message_stop', { type: 'message_stop' })
      res.end()
      return
    }

    if (url.pathname === '/images/generations' || url.pathname === '/images/edits') {
      const auth = req.headers.authorization || ''
      if (!auth.includes(state.expectedImageKey)) {
        res.writeHead(401, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'Missing or invalid image credential' } }))
        return
      }
      const isEdit = url.pathname.endsWith('/edits')
      if (isEdit) {
        state.imageEditCalls += 1
      } else {
        state.imageGenCalls += 1
      }
      const png = isEdit ? makeSolidPng(20, 180, 90) : makeSolidPng(30, 110, 240)
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          data: [
            {
              b64_json: png.toString('base64'),
              revised_prompt: isEdit ? 'Edited green figure' : 'Generated blue figure',
            },
          ],
        })
      )
      return
    }

    if (url.pathname === '/search') {
      const addr = server.address()
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          results: [
            {
              url: `http://127.0.0.1:${addr.port}/source/paper1`,
              title: 'External Search Paper Result',
              snippet: 'Verified search endpoint snippet.',
              site_name: 'search.local',
              published_at: '2026-01-15',
            },
          ],
        })
      )
      return
    }

    if (url.pathname === '/source/paper1') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(
        '<!doctype html><html><head><title>Transformer Survey Source</title></head>' +
          '<body><main><h1>Attention Paper Section</h1><p>Full source article content loaded inline in Professor Chat.</p></main></body></html>'
      )
      return
    }

    if (url.pathname === '/mcp') {
      const rpc = jsonBody || {}
      if (rpc.method === 'notifications/initialized') {
        res.writeHead(204)
        res.end()
        return
      }
      if (rpc.method === 'initialize') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              protocolVersion: '2025-03-26',
              serverInfo: { name: 'MockDocMCP', version: '1.0.0' },
              capabilities: { tools: {} },
            },
          })
        )
        return
      }
      if (rpc.method === 'tools/list') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              tools: [
                {
                  name: 'document.edit',
                  description: 'Edit spreadsheet cells cleanly',
                  inputSchema: { type: 'object' },
                },
                {
                  name: 'document.convert',
                  description: 'Convert documents between formats',
                  inputSchema: { type: 'object' },
                },
              ],
            },
          })
        )
        return
      }
      if (rpc.method === 'tools/call') {
        const key = rpc.params?._meta?.['idempotency-key'] || `${rpc.params?.name}-${rpc.id}`
        const attempts = (state.mcpCallAttempts.get(key) || 0) + 1
        state.mcpCallAttempts.set(key, attempts)
        if (state.failMcpFirstAttempt && rpc.params?.name === 'document.edit' && attempts === 1) {
          res.writeHead(503, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: { message: 'Transient 503 for retry test' } }))
          return
        }
        const execCount = (state.mcpExecutedKeys.get(key) || 0) + 1
        state.mcpExecutedKeys.set(key, execCount)
        const name = rpc.params?.name
        const srcName = rpc.params?.arguments?.source?.name || 'document.csv'
        const baseName = srcName.includes('.') ? srcName.slice(0, srcName.lastIndexOf('.')) : srcName
        if (name === 'document.edit') {
          const outText = 'col1,col2\nupdated,42\n'
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: rpc.id,
              result: {
                isError: false,
                content: [
                  {
                    type: 'resource',
                    resource: {
                      uri: `memory://${baseName}-edited.csv`,
                      mimeType: 'text/csv',
                      blob: Buffer.from(outText, 'utf8').toString('base64'),
                    },
                  },
                ],
                structuredContent: {
                  name: `${baseName}-edited.csv`,
                  execCount,
                },
              },
            })
          )
          return
        }
        if (name === 'document.convert') {
          const target = rpc.params?.arguments?.targetFormat || 'markdown'
          const converted = `# Converted Paper (${target})\n\nDerived cleanly from source.`
          const mime = target === 'txt' ? 'text/plain' : 'text/markdown'
          const ext = target === 'markdown' ? 'md' : target
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: rpc.id,
              result: {
                isError: false,
                content: [
                  {
                    type: 'resource',
                    resource: {
                      uri: `memory://${baseName}.${ext}`,
                      mimeType: mime,
                      blob: Buffer.from(converted, 'utf8').toString('base64'),
                    },
                  },
                ],
                structuredContent: {
                  name: `${baseName}.${ext}`,
                },
              },
            })
          )
          return
        }
      }
    }

    res.writeHead(404)
    res.end('Not Found')
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  return {
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    state,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}
