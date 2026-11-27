import assert from 'node:assert/strict'
import { McpClient, type McpRequest, type McpTransport } from './mcp.js'

const requests: McpRequest[] = []
const connectController = new AbortController()
const transport: McpTransport = {
  async request(message, signal) {
    signal.throwIfAborted()
    if (requests.length < 2) {
      assert.equal(signal, connectController.signal)
    }
    requests.push(message)
    if (!('id' in message)) {
      return new Response(null, { status: 204 })
    }
    const result =
      message.method === 'initialize'
        ? {
            protocolVersion: '2025-03-26',
            capabilities: { tools: {} },
            serverInfo: { name: 'Docs', version: '1.0' },
          }
        : message.method === 'tools/list'
          ? {
              tools: [
                {
                  name: 'document.edit',
                  description: 'Edit a workbook',
                  inputSchema: { type: 'object' },
                },
              ],
            }
          : {
              content: [
                { type: 'text', text: 'Workbook updated' },
                {
                  type: 'resource',
                  resource: {
                    uri: 'mcp://docs/result.xlsx',
                    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                    blob: 'eGxzeA==',
                  },
                },
              ],
              structuredContent: { name: 'result.xlsx' },
              isError: false,
            }
    return Response.json({ jsonrpc: '2.0', id: message.id, result })
  },
}

const client = await McpClient.connect(transport, connectController.signal)
assert.equal(client.serverInfo.name, 'Docs')
assert.deepEqual(await client.listTools(new AbortController().signal), [
  {
    name: 'document.edit',
    description: 'Edit a workbook',
    inputSchema: { type: 'object' },
  },
])
const result = await client.callTool(
  'document.edit',
  { cell: 'B2', value: '0.95' },
  { signal: new AbortController().signal, idempotencyKey: 'cmd-1:edit' }
)
assert.equal(result.content[0].type, 'text')
assert.equal(result.structuredContent?.name, 'result.xlsx')
const call = requests.find((request) => request.method === 'tools/call')
assert.ok(call && 'id' in call)
assert.deepEqual(call.params, {
  name: 'document.edit',
  arguments: { cell: 'B2', value: '0.95' },
  _meta: { 'idempotency-key': 'cmd-1:edit' },
})
assert.equal(requests[1].method, 'notifications/initialized')
