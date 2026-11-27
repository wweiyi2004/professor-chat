import assert from 'node:assert/strict'
import { MemoryToolTaskJournal, ToolStepError, ToolTaskRunner, type ToolStep } from './runner.js'

const journal = new MemoryToolTaskJournal()
const keys: string[] = []
let calls = 0
const edit: ToolStep = {
  id: 'edit',
  name: 'document.edit',
  input: { cell: 'B2', value: '0.95' },
  async execute({ idempotencyKey, attempt }) {
    calls += 1
    keys.push(idempotencyKey)
    if (attempt === 1) {
      throw new ToolStepError('temporary failure', true)
    }
    return { name: 'result.xlsx' }
  },
}
const command = { commandId: 'cmd-1', steps: [edit] }
const first = await new ToolTaskRunner(journal).run(command, new AbortController().signal)
assert.equal(first.status, 'done')
assert.equal(first.duplicate, false)
assert.equal(first.steps[0].attempts, 2)
assert.deepEqual(first.steps[0].output, { name: 'result.xlsx' })
assert.deepEqual(keys, ['cmd-1:edit', 'cmd-1:edit'])
assert.equal(calls, 2)

const restarted = await new ToolTaskRunner(journal).run(command, new AbortController().signal)
assert.equal(restarted.status, 'done')
assert.equal(restarted.duplicate, true)
assert.equal(calls, 2)

let rejectedCalls = 0
const rejected = await new ToolTaskRunner(new MemoryToolTaskJournal()).run(
  {
    commandId: 'cmd-no-retry',
    steps: [
      {
        id: 'write',
        name: 'document.edit',
        async execute() {
          rejectedCalls += 1
          throw new ToolStepError('invalid workbook', false)
        },
      },
    ],
  },
  new AbortController().signal
)
assert.equal(rejected.status, 'error')
assert.equal(rejectedCalls, 1)

await assert.rejects(
  new ToolTaskRunner(new MemoryToolTaskJournal()).run(
    {
      commandId: 'cmd-budget',
      maxSteps: 1,
      steps: [edit, { ...edit, id: 'convert', name: 'document.convert' }],
    },
    new AbortController().signal
  ),
  /step budget/
)
