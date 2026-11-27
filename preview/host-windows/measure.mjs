import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { access, mkdtemp, readFile, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const output = fileURLToPath(new URL('../../output/host-windows/', import.meta.url))
const memoryScript = fileURLToPath(new URL('./memory.ps1', import.meta.url))
const hosts = {
  Tauri: 'professor-chat-benchmark-tauri.exe',
  MAUI: 'ProfessorChatBenchmarkMaui.exe',
}
const host = process.argv[2]
const coldCount = Number(process.argv[3] ?? 10)
const replayCount = Number(process.argv[4] ?? 5)
assert.ok(hosts[host], 'Choose Tauri or MAUI')
assert.ok(
  coldCount >= 1 && replayCount >= 1 && Number.isInteger(coldCount) && Number.isInteger(replayCount)
)
const executable = path.resolve(process.argv[5] ?? path.join(output, `${host}-installed`, hosts[host]))
await access(executable)
const profile = await mkdtemp(path.join(output, `${host}-webview-`))
const portFiles = [
  path.join(profile, 'DevToolsActivePort'),
  path.join(profile, 'EBWebView', 'DevToolsActivePort'),
]
const runFile = path.join(output, `${host}-measurements.json`)
const stopProcess = promisify(execFile)

async function waitFor(read, timeout = 12000, interval = 100) {
  const deadline = Date.now() + timeout
  do {
    const value = await read()
    if (value) {
      return value
    }
    await delay(interval)
  } while (Date.now() < deadline)
  throw new Error('Timed out waiting for the installed benchmark')
}

async function connect(debuggerUrl) {
  const socket = new WebSocket(debuggerUrl)
  await once(socket, 'open')
  const pending = new Map()
  let id = 0
  socket.addEventListener('message', ({ data }) => {
    const response = JSON.parse(data)
    const request = pending.get(response.id)
    if (!request) {
      return
    }
    pending.delete(response.id)
    clearTimeout(request.timer)
    if (response.error) {
      request.reject(new Error(response.error.message))
    } else {
      request.resolve(response.result)
    }
  })
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const requestId = ++id
      const timer = setTimeout(() => {
        pending.delete(requestId)
        reject(new Error(`Timed out calling ${method}`))
      }, 3000)
      pending.set(requestId, { resolve, reject, timer })
      socket.send(JSON.stringify({ id: requestId, method, params }))
    })
  const evaluate = async (expression) => {
    const response = await send('Runtime.evaluate', { expression, returnByValue: true })
    assert.equal(response.exceptionDetails, undefined, JSON.stringify(response.exceptionDetails))
    return response.result.value
  }
  return { send, evaluate, close: () => socket.close() }
}

const results = {
  host,
  profile: path.basename(profile),
  inputPollIntervalMs: 100,
  startup: [],
  replays: [],
}
for (let index = 0; index <= coldCount; index++) {
  for (const portFile of portFiles) {
    await unlink(portFile).catch((error) => {
      if (error.code !== 'ENOENT') {
        throw error
      }
    })
  }
  const launchEpochMs = Date.now()
  const app = spawn(executable, [], {
    cwd: path.dirname(executable),
    stdio: 'ignore',
    env: {
      ...process.env,
      WEBVIEW2_USER_DATA_FOLDER: profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=0',
    },
  })
  let browser
  let sampler
  try {
    const port = await Promise.race([
      once(app, 'error').then(([error]) => {
        throw error
      }),
      waitFor(async () => {
        for (const portFile of portFiles) {
          const port = (await readFile(portFile, 'utf8').catch(() => '')).split('\n')[0]
          if (port) {
            return port
          }
        }
        return null
      }),
    ])
    const tab = await waitFor(async () => {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`)
      const tabs = await response.json()
      return tabs.find(
        (item) => item.type === 'page' && /^https?:\/\/(tauri.localhost|0.0.0.1)\//.test(item.url)
      )
    })
    browser = await connect(tab.webSocketDebuggerUrl)
    const { evaluate, send } = browser
    await waitFor(() =>
      evaluate('!!window.professorChatBenchmark && !!document.querySelector("#input-probe")')
    )
    await evaluate('document.querySelector("#input-probe").focus()')
    await send('Input.insertText', { text: 'x' })
    const startup = await waitFor(async () => {
      const data = await evaluate(
        '({ navigationEpochMs: performance.timeOrigin, ...window.professorChatBenchmark.startup() })'
      )
      return data.firstContentfulPaintMs && data.firstInputMs && data
    })
    results.startup.push({
      firstOnFreshWebViewProfile: index === 0,
      launchToNavigationMs: startup.navigationEpochMs - launchEpochMs,
      launchToPaintMs: startup.navigationEpochMs - launchEpochMs + startup.firstContentfulPaintMs,
      launchToInputMs: startup.navigationEpochMs - launchEpochMs + startup.firstInputMs,
      ...startup,
    })
    process.stdout.write(
      `${host} startup ${index}/${coldCount}: ${JSON.stringify(results.startup.at(-1))}\n`
    )

    if (index === coldCount) {
      const memory = []
      sampler = spawn(
        'powershell.exe',
        ['-NoProfile', '-File', memoryScript, '-AppProcessId', String(app.pid)],
        {
          stdio: ['ignore', 'pipe', 'inherit'],
          windowsHide: true,
        }
      )
      createInterface({ input: sampler.stdout }).on('line', (line) => memory.push(JSON.parse(line)))
      await waitFor(() => evaluate('!document.querySelector("#normal").disabled'))
      await waitFor(() => memory.length >= 3)
      results.idleMemory = [...memory]
      for (const scenario of [...Array(replayCount).fill('normal'), 'failed', 'interrupted']) {
        const start = Date.now()
        await evaluate(`document.querySelector('#${scenario}').click()`)
        const report = await waitFor(async () => {
          const value = await evaluate('document.querySelector("#report").textContent')
          return value && JSON.parse(value).scenario === scenario && JSON.parse(value)
        })
        assert.equal(report.benchmarkError, undefined)
        assert.equal(report.receivedFrames, scenario === 'normal' ? 77 : 4)
        assert.equal(report.terminal.type, scenario === 'normal' ? 'completed' : scenario)
        assert.equal(report.source.page, 6)
        assert.ok(report.bodyChars > 0)
        const memorySamples = memory.filter((sample) => sample.epochMs >= start)
        if (scenario === 'normal') {
          assert.ok(report.scrollFrameCount > 10 && memorySamples.length > 0)
          await waitFor(() => evaluate('document.querySelectorAll("#reply .katex").length === 18'))
          assert.equal(await evaluate('document.querySelectorAll("#reply table").length'), 18)
          await evaluate('document.querySelector(".controls button:last-child").click()')
          await waitFor(() =>
            evaluate('document.querySelectorAll(".viewport > p.user").length === 12')
          )
          await evaluate('document.querySelector(".controls button:last-child").click()')
          await waitFor(() =>
            evaluate('document.querySelectorAll(".viewport > p.user").length === 24')
          )
        }
        results.replays.push({ ...report, memorySamples })
        process.stdout.write(
          `${host} replay: ${scenario}, first text ${report.firstTextVisibleMs.toFixed(1)} ms\n`
        )
      }
    }
  } finally {
    sampler?.kill()
    browser?.close()
    if (app.pid && app.exitCode === null) {
      await stopProcess('taskkill.exe', ['/PID', String(app.pid), '/T', '/F'], {
        windowsHide: true,
      })
    }
    await writeFile(runFile, JSON.stringify(results, null, 2) + '\n')
    await delay(500)
  }
}
