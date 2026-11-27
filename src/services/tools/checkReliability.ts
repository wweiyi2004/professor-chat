import assert from 'node:assert/strict'
import { readResponseBytes } from './http.js'
import { McpClient, type McpCallOptions, type McpRequest, type McpTransport } from './mcp.js'
import { MemoryToolTaskJournal, ToolStepError, ToolTaskRunner, type ToolStep } from './runner.js'

const failures: string[] = []
const check = async (name: string, run: () => Promise<void>): Promise<void> => {
  try {
    await run()
  } catch (error) {
    failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

await check('terminal failures stay terminal', async () => {
  const journal = new MemoryToolTaskJournal()
  let calls = 0
  const command = {
    commandId: 'permanent',
    steps: [
      {
        id: 'write',
        name: 'document.edit',
        async execute() {
          calls += 1
          throw new ToolStepError('invalid input', false)
        },
      },
    ],
  }
  const first = await new ToolTaskRunner(journal).run(command, new AbortController().signal)
  const second = await new ToolTaskRunner(journal).run(command, new AbortController().signal)
  assert.equal(first.status, 'error')
  assert.equal(second.status, 'error')
  assert.equal(second.duplicate, true)
  assert.equal(calls, 1)
})

await check('concurrent runners share one execution', async () => {
  const journal = new MemoryToolTaskJournal()
  let calls = 0
  const step: ToolStep = {
    id: 'write',
    name: 'document.edit',
    async execute() {
      calls += 1
      await new Promise((resolve) => setTimeout(resolve, 20))
      return { assetId: 'one' }
    },
  }
  const command = { commandId: 'concurrent', steps: [step] }
  const [first, second] = await Promise.all([
    new ToolTaskRunner(journal).run(command, new AbortController().signal),
    new ToolTaskRunner(journal).run(command, new AbortController().signal),
  ])
  assert.equal(first.status, 'done')
  assert.equal(second.status, 'done')
  assert.equal(calls, 1)
  assert.equal(first.duplicate || second.duplicate, true)
})

await check('temporary HTTP failures are retried', async () => {
  let calls = 0
  const result = await new ToolTaskRunner(new MemoryToolTaskJournal()).run(
    {
      commandId: 'http-retry',
      steps: [
        {
          id: 'request',
          name: 'document.edit',
          async execute({ signal }) {
            calls += 1
            if (calls === 1) {
              await readResponseBytes(new Response('busy', { status: 503 }), 1024, signal)
            }
            return 'ok'
          },
        },
      ],
    },
    new AbortController().signal
  )
  assert.equal(result.status, 'done')
  assert.equal(result.steps[0].attempts, 2)
  assert.equal(calls, 2)
})

await check('document calls can allow large Base64 responses', async () => {
  const binarySize = 7 * 1024 * 1024
  const encoded = 'A'.repeat(Math.ceil(binarySize / 3) * 4)
  const transport: McpTransport = {
    async request(message: McpRequest, signal) {
      signal.throwIfAborted()
      if (!('id' in message)) {
        return new Response(null, { status: 204 })
      }
      const result =
        message.method === 'initialize'
          ? {
              protocolVersion: '2025-03-26',
              capabilities: { tools: {} },
              serverInfo: { name: 'Docs', version: '1' },
            }
          : {
              content: [
                {
                  type: 'resource',
                  resource: { uri: 'mcp://docs/large', blob: encoded },
                },
              ],
            }
      return Response.json({ jsonrpc: '2.0', id: message.id, result })
    },
  }
  const client = await McpClient.connect(transport, new AbortController().signal)
  const options: McpCallOptions & { maxResponseBytes: number } = {
    signal: new AbortController().signal,
    maxResponseBytes: encoded.length + 1024 * 1024,
  }
  const result = await client.callTool('document.convert', {}, options)
  assert.equal(result.content[0].type, 'resource')
  if (result.content[0].type === 'resource') {
    assert.equal(result.content[0].resource.blob, encoded)
  }
})

assert.equal(failures.length, 0, failures.join('\n'))
