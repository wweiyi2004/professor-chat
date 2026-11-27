import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const edgePath = process.argv[2] ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const page = new URL('../../output/host-benchmark/ui/index.html', import.meta.url).href
const profile = await mkdtemp(path.join(tmpdir(), 'pc-m0-edge-'))
const edge = spawn(
  edgePath,
  [
    '--headless=new',
    '--remote-debugging-port=0',
    '--no-first-run',
    `--user-data-dir=${profile}`,
    page,
  ],
  { stdio: 'ignore', windowsHide: true }
)
const edgeError = new Promise((_, reject) => edge.once('error', reject))

async function until(read, timeout = 12000) {
  const deadline = Date.now() + timeout
  do {
    const value = await read()
    if (value) {
      return value
    }
    await delay(100)
  } while (Date.now() < deadline)
  throw new Error('Timed out waiting for the benchmark')
}

let socket
let send
try {
  const port = await Promise.race([
    edgeError,
    until(async () => {
      const raw = await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '')
      return raw.split('\n')[0]
    }),
  ])
  const tab = await until(async () => {
    const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    return tabs.find((item) => item.type === 'page' && item.url === page)
  })
  socket = new WebSocket(tab.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  const pending = new Map()
  let id = 0
  socket.addEventListener('message', ({ data }) => {
    const result = JSON.parse(data)
    const command = pending.get(result.id)
    if (!command) {
      return
    }
    pending.delete(result.id)
    if (result.error) {
      command.reject(new Error(JSON.stringify(result.error)))
    } else {
      command.resolve(result.result)
    }
  })
  send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      pending.set(++id, { resolve, reject })
      socket.send(JSON.stringify({ id, method, params }))
    })
  const evaluate = async (expression) => {
    const response = await send('Runtime.evaluate', { expression, returnByValue: true })
    assert.equal(response.exceptionDetails, undefined, JSON.stringify(response.exceptionDetails))
    return response.result.value
  }

  await until(() => evaluate('!!window.professorChatBenchmark'))
  await evaluate(`window.professorChatBenchmark.attach({
    seedAndRead: async ({rows}) => structuredClone(rows),
    startReplay: async ({runId, intervalMs, frames}) => {
      frames.forEach((wire, index) => setTimeout(() =>
        window.professorChatBenchmark.emit(runId, index, wire), (index + 1) * intervalMs));
    }
  })`)
  await until(() => evaluate('!document.querySelector("#normal").disabled'))
  await evaluate('document.querySelector("#input-probe").focus()')
  await send('Input.insertText', { text: 'x' })
  const input = await until(() => evaluate('window.professorChatBenchmark.startup().firstInputMs'))
  assert.ok(input > 0)
  await until(() => evaluate('window.professorChatBenchmark.startup().firstContentfulPaintMs'))
  process.stdout.write(
    JSON.stringify(await evaluate('window.professorChatBenchmark.startup()')) + '\n'
  )

  for (const [button, kind, count] of [
    ['normal', 'completed', 77],
    ['failed', 'failed', 4],
    ['interrupted', 'interrupted', 4],
  ]) {
    await evaluate(`document.querySelector('#${button}').click()`)
    const report = await until(() => evaluate('document.querySelector("#report").textContent'))
    const data = JSON.parse(report)
    assert.equal(data.benchmarkError, undefined)
    assert.equal(data.scenario, button)
    assert.equal(data.receivedFrames, count)
    assert.equal(data.terminal.type, kind)
    assert.equal(data.source.page, 6)
    assert.ok(data.bodyChars > 0 && data.firstTextVisibleMs > 0)
    if (button === 'normal') {
      assert.ok(data.scrollFrameCount > 10)
      await until(() => evaluate('document.querySelectorAll("#reply .katex").length === 18'))
      assert.equal(await evaluate('document.querySelectorAll("#reply table").length'), 18)
      assert.equal(await evaluate('document.querySelectorAll(".viewport > p.user").length'), 24)
      await evaluate('document.querySelector(".controls button:last-child").click()')
      await until(() => evaluate('document.querySelectorAll(".viewport > p.user").length === 12'))
    }
    process.stdout.write(JSON.stringify(data) + '\n')
  }
} finally {
  if (send) {
    await Promise.race([send('Browser.close').catch(() => {}), delay(400)])
  }
  socket?.close()
  edge.kill()
}
