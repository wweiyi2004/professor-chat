import assert from 'node:assert/strict'
import { execFile as execFileCallback } from 'node:child_process'
import { once } from 'node:events'
import { access, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFile = promisify(execFileCallback)
const rootDir = fileURLToPath(new URL('../..', import.meta.url))
const outputDir = path.join(rootDir, 'output', 'host-android')

const hostConfigs = {
  Tauri: {
    pkg: 'app.professorchat.benchmark.tauri',
    apk: path.join(outputDir, 'professor-chat-benchmark-tauri-0.1.2-x86_64.apk'),
    originPattern: /^https?:\/\/tauri\.localhost\//,
  },
  MAUI: {
    pkg: 'app.professorchat.benchmark.maui',
    apk: path.join(outputDir, 'professor-chat-benchmark-maui-0.1.2-x86_64.apk'),
    originPattern: /^https:\/\/0\.0\.0\.1\//,
  },
}

const host = process.argv[2]
const coldCount = Number(process.argv[3] ?? 10)
const replayCount = Number(process.argv[4] ?? 5)
const serial = process.argv[5]
const config = hostConfigs[host]
assert.ok(config, 'Usage: node measure.mjs <Tauri|MAUI> [coldCount=10] [replayCount=5] [serial]')
assert.ok(
  coldCount >= 1 && replayCount >= 1 && Number.isInteger(coldCount) && Number.isInteger(replayCount)
)
await access(config.apk)

const sdkRoot = path.join(process.env.LOCALAPPDATA ?? '', 'Android', 'Sdk')
const adbBin = path.join(sdkRoot, 'platform-tools', 'adb.exe')
const adbArgs = serial ? ['-s', serial] : []
const runFile = path.join(outputDir, `${host}-measurements.json`)

async function adb(args, { allowFailure = false } = {}) {
  try {
    const { stdout, stderr } = await execFile(adbBin, [...adbArgs, ...args], {
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    })
    return { stdout: stdout.trim(), stderr: stderr.trim(), code: 0 }
  } catch (error) {
    if (allowFailure) {
      return {
        stdout: (error.stdout ?? '').trim(),
        stderr: (error.stderr ?? '').trim(),
        code: error.code ?? 1,
      }
    }
    throw error
  }
}

async function adbShell(cmdArgs, options) {
  return adb(['shell', ...cmdArgs], options)
}

async function waitFor(read, timeout = 20000, interval = 100) {
  const deadline = Date.now() + timeout
  do {
    const value = await read()
    if (value) {
      return value
    }
    await delay(interval)
  } while (Date.now() < deadline)
  throw new Error(`Timed out after ${timeout} ms`)
}

async function connectCdp(debuggerUrl) {
  const socket = new WebSocket(debuggerUrl)
  await once(socket, 'open')
  const pending = new Map()
  let nextId = 0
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
      const requestId = ++nextId
      const timer = setTimeout(() => {
        pending.delete(requestId)
        reject(new Error(`Timed out calling ${method}`))
      }, 15000)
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

async function collectDeviceInfo() {
  const props = [
    'ro.product.manufacturer',
    'ro.product.model',
    'ro.build.version.release',
    'ro.build.version.sdk',
    'ro.product.cpu.abilist',
    'ro.hardware',
    'ro.build.fingerprint',
  ]
  const propMap = {}
  for (const prop of props) {
    propMap[prop] = (await adbShell(['getprop', prop])).stdout
  }
  const [nproc, meminfo, wmSize, wmDensity, webviewDump, displayDump, batteryDump] =
    await Promise.all([
      adbShell(['nproc']),
      adbShell(['head', '-n', '3', '/proc/meminfo']),
      adbShell(['wm', 'size']),
      adbShell(['wm', 'density']),
      adbShell(['dumpsys', 'webviewupdate']),
      adbShell(['dumpsys', 'display']),
      adbShell(['dumpsys', 'battery']),
    ])
  const webviewMatch = webviewDump.stdout.match(/Current WebView package.*:\s*([^\r\n]+)/)
  const refreshMatch = displayDump.stdout.match(/refreshRate=([\d.]+)|fps=([\d.]+)/)
  return {
    ...propMap,
    cpuCores: Number(nproc.stdout),
    meminfo: meminfo.stdout,
    displaySize: wmSize.stdout,
    displayDensity: wmDensity.stdout,
    refreshRateHz: refreshMatch ? Number(refreshMatch[1] ?? refreshMatch[2]) : null,
    webviewPackage: webviewMatch ? webviewMatch[1] : webviewDump.stdout,
    batterySummary: batteryDump.stdout,
  }
}

function parsePssKb(dumpsysText) {
  const totalLine = dumpsysText.match(/TOTAL PSS:\s*(\d+)/)
  const totalLineAlt = dumpsysText.match(/TOTAL\s+(\d+)\s+(\d+)/)
  const rssMatch = dumpsysText.match(/TOTAL RSS:\s*(\d+)/)
  const swapMatch = dumpsysText.match(/TOTAL SWAP PSS:\s*(\d+)/)
  return {
    totalPssKb: totalLine ? Number(totalLine[1]) : totalLineAlt ? Number(totalLineAlt[1]) : null,
    totalRssKb: rssMatch ? Number(rssMatch[1]) : null,
    totalSwapPssKb: swapMatch ? Number(swapMatch[1]) : null,
  }
}

async function listWebViewPids() {
  const psOut = await adbShell(['ps', '-A', '-o', 'PID,NAME'])
  const pids = new Set()
  for (const line of psOut.stdout.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) {
      continue
    }
    const idx = trimmed.search(/\s/)
    if (idx === -1) {
      continue
    }
    const pid = Number(trimmed.slice(0, idx))
    const name = trimmed.slice(idx).trim()
    if (name.includes('sandboxed_process') || name.includes('webview')) {
      pids.add(pid)
    }
  }
  return pids
}

async function sampleProcessMemory(pkg, appPid, baselineWebViewPids) {
  const epochMs = Date.now()
  const [psOut, appMemOut] = await Promise.all([
    adbShell(['ps', '-A', '-o', 'PID,PPID,USER,NAME']),
    adbShell(['dumpsys', 'meminfo', String(appPid)]),
  ])
  const appStats = parsePssKb(appMemOut.stdout)
  const processes = [{ pid: Number(appPid), name: pkg, role: 'app', ...appStats }]

  const lines = psOut.stdout.split(/\r?\n/)
  const webviewRenderers = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) {
      continue
    }
    const parts = trimmed.split(/\s+/)
    if (parts.length < 4) {
      continue
    }
    const pid = Number(parts[0])
    const name = parts.slice(3).join(' ')
    if (pid === Number(appPid)) {
      continue
    }
    if (name.includes(pkg)) {
      webviewRenderers.push({ pid, name, role: 'app-child' })
    } else if (name.includes('sandboxed_process') && !baselineWebViewPids.has(pid)) {
      webviewRenderers.push({ pid, name, role: 'app-webview-renderer' })
    } else if (name.includes('webview_service')) {
      webviewRenderers.push({ pid, name, role: 'shared-webview-service' })
    }
  }
  for (const proc of webviewRenderers) {
    const memOut = await adbShell(['dumpsys', 'meminfo', String(proc.pid)], { allowFailure: true })
    if (memOut.code === 0) {
      const stats = parsePssKb(memOut.stdout)
      if (stats.totalPssKb !== null) {
        processes.push({ pid: proc.pid, name: proc.name, role: proc.role, ...stats })
      }
    }
  }
  const appAndRendererPssKb = processes
    .filter((p) => p.role !== 'shared-webview-service')
    .reduce((sum, p) => sum + (p.totalPssKb ?? 0), 0)
  const totalWithSharedServicePssKb = processes.reduce((sum, p) => sum + (p.totalPssKb ?? 0), 0)
  return { epochMs, totalPssKb: appAndRendererPssKb, totalWithSharedServicePssKb, processes }
}

await adb(['wait-for-device'])
await waitFor(
  async () => (await adbShell(['getprop', 'sys.boot_completed'])).stdout === '1',
  60000,
  500
)
await adb(['logcat', '-G', '4M'], { allowFailure: true })

const device = await collectDeviceInfo()
await adbShell(['am', 'force-stop', config.pkg], { allowFailure: true })
await adb(['uninstall', config.pkg], { allowFailure: true })
const installRes = await adb(['install', '-r', config.apk])
const resolvedActivity = (
  await adbShell(['cmd', 'package', 'resolve-activity', '--brief', config.pkg])
).stdout
  .split(/\r?\n/)
  .map((s) => s.trim())
  .filter(Boolean)
  .at(-1)
assert.ok(resolvedActivity?.includes('/'), `Could not resolve activity: ${resolvedActivity}`)

const pmPath = (await adbShell(['pm', 'path', config.pkg])).stdout.replace(/^package:/, '').trim()
const codeDir = path.posix.dirname(pmPath)
const [duOut, lsOut, lsLibOut, diskStatsOut] = await Promise.all([
  adbShell(['du', '-sk', codeDir], { allowFailure: true }),
  adbShell(['ls', '-la', codeDir], { allowFailure: true }),
  adbShell(['ls', '-la', `${codeDir}/lib/x86_64`], { allowFailure: true }),
  adbShell(['dumpsys', 'diskstats'], { allowFailure: true }),
])

function extractPackageDiskStats(text, pkg) {
  const namesMatch = text.match(/Package Names:\s*\[([^\]]+)\]/)
  const appSizesMatch = text.match(/App Sizes:\s*\[([^\]]+)\]/)
  const cacheSizesMatch = text.match(/Cache Sizes:\s*\[([^\]]+)\]/)
  const dataSizesMatch = text.match(/App Data Sizes:\s*\[([^\]]+)\]/)
  if (!namesMatch || !appSizesMatch) {
    return null
  }
  const names = namesMatch[1].split(',').map((s) => s.trim().replace(/^"|"$/g, ''))
  const idx = names.indexOf(pkg)
  if (idx === -1) {
    return null
  }
  const pick = (m) => (m ? Number(m[1].split(',')[idx]?.trim()) : null)
  return {
    appSizeBytes: pick(appSizesMatch),
    appDataSizeBytes: pick(dataSizesMatch),
    cacheSizeBytes: pick(cacheSizesMatch),
  }
}

const results = {
  host,
  packageName: config.pkg,
  activity: resolvedActivity,
  installCommand: `adb install -r ${path.basename(config.apk)}`,
  installOutput: installRes.stdout,
  installedCodeDir: codeDir,
  installedReadableDuKb: Number(duOut.stdout.split(/\s+/)[0]) || null,
  diskStatsAfterInstall: extractPackageDiskStats(diskStatsOut.stdout, config.pkg),
  installedFilesListing: [lsOut.stdout, lsLibOut.stdout].filter(Boolean).join('\n'),
  device,
  inputPollIntervalMs: 100,
  startup: [],
  coldStartNoDevtoolsCheck: [],
  replays: [],
}

for (let index = 0; index <= coldCount; index++) {
  await adbShell(['am', 'force-stop', config.pkg], { allowFailure: true })
  await waitFor(async () => !(await adbShell(['pidof', config.pkg], { allowFailure: true })).stdout)
  const baselineWebViewPids = await listWebViewPids()
  await adb(['logcat', '-c'])

  const amStartOut = await adbShell([
    'am',
    'start',
    '-W',
    '-n',
    resolvedActivity,
    '--ez',
    'benchmark_devtools',
    'true',
  ])
  const thisTimeMatch = amStartOut.stdout.match(/ThisTime:\s*(\d+)/)
  const totalTimeMatch = amStartOut.stdout.match(/TotalTime:\s*(\d+)/)
  const waitTimeMatch = amStartOut.stdout.match(/WaitTime:\s*(\d+)/)

  const pidStr = await waitFor(async () => {
    const out = (await adbShell(['pidof', config.pkg], { allowFailure: true })).stdout
    return out.split(/\s+/)[0] || null
  })
  const pid = Number(pidStr)
  const socketName = `webview_devtools_remote_${pid}`
  await waitFor(
    async () => {
      const unix = await adbShell(['cat', '/proc/net/unix'], { allowFailure: true })
      return unix.stdout.includes(socketName)
    },
    20000,
    50
  )

  const forwardRes = await adb(['forward', 'tcp:0', `localabstract:${socketName}`])
  const localPort = Number(forwardRes.stdout)
  let browser
  const memory = []
  try {
    const tab = await waitFor(
      async () => {
        try {
          const res = await fetch(`http://127.0.0.1:${localPort}/json/list`)
          const tabs = await res.json()
          return tabs.find((item) => item.type === 'page' && config.originPattern.test(item.url))
        } catch {
          return null
        }
      },
      15000,
      50
    )

    browser = await connectCdp(tab.webSocketDebuggerUrl)
    const { evaluate, send } = browser
    await waitFor(
      () => evaluate('!!window.professorChatBenchmark && !!document.querySelector("#input-probe")'),
      15000,
      50
    )

    const startup = await waitFor(
      async () => {
        await evaluate('document.querySelector("#input-probe").focus()')
        const probeVal = await evaluate('document.querySelector("#input-probe").value')
        if (!probeVal) {
          await send('Input.insertText', { text: 'x' })
        }
        const data = await evaluate(
          '({ navigationEpochMs: performance.timeOrigin, ...window.professorChatBenchmark.startup() })'
        )
        return data.firstContentfulPaintMs != null && data.firstInputMs != null ? data : null
      },
      20000,
      100
    )

    const logcatOut = await adb([
      'logcat',
      '-d',
      'ProfessorChatBench:I',
      'ActivityTaskManager:I',
      '*:S',
    ])
    const benchMatch = logcatOut.stdout.match(
      /procStartElapsedMs=(\d+)\s+createElapsedMs=(\d+)\s+procStartEpochMs=(\d+)/
    )
    const displayedMatch = logcatOut.stdout.match(/Displayed\s+\S+.*?:\s*\+(?:(\d+)s)?(\d+)ms/)
    const displayedMs = displayedMatch
      ? Number(displayedMatch[1] ?? 0) * 1000 + Number(displayedMatch[2])
      : null
    const procStartEpochMs = benchMatch ? Number(benchMatch[3]) : null
    const launchToNavigationMs =
      procStartEpochMs !== null ? startup.navigationEpochMs - procStartEpochMs : null
    const launchToPaintMs =
      launchToNavigationMs !== null ? launchToNavigationMs + startup.firstContentfulPaintMs : null
    const launchToInputMs =
      launchToNavigationMs !== null ? launchToNavigationMs + startup.firstInputMs : null

    const entry = {
      firstOnFreshInstall: index === 0,
      pid,
      amStartThisTimeMs: thisTimeMatch ? Number(thisTimeMatch[1]) : null,
      amStartTotalTimeMs: totalTimeMatch ? Number(totalTimeMatch[1]) : null,
      amStartWaitTimeMs: waitTimeMatch ? Number(waitTimeMatch[1]) : null,
      activityDisplayedMs: displayedMs,
      procStartElapsedMs: benchMatch ? Number(benchMatch[1]) : null,
      createElapsedMs: benchMatch ? Number(benchMatch[2]) : null,
      procStartEpochMs,
      launchToNavigationMs,
      launchToPaintMs,
      launchToInputMs,
      ...startup,
    }
    results.startup.push(entry)
    process.stdout.write(`${host} startup ${index}/${coldCount}: ${JSON.stringify(entry)}\n`)

    if (index === coldCount) {
      await waitFor(() => evaluate('!document.querySelector("#normal").disabled'), 15000, 50)
      for (let i = 0; i < 3; i++) {
        memory.push(await sampleProcessMemory(config.pkg, pid, baselineWebViewPids))
        await delay(300)
      }
      results.idleMemory = [...memory]

      for (const scenario of [...Array(replayCount).fill('normal'), 'failed', 'interrupted']) {
        await evaluate(`document.querySelector('#${scenario}').click()`)
        const report = await waitFor(
          async () => {
            const value = await evaluate('document.querySelector("#report").textContent')
            if (!value) {
              return null
            }
            const parsed = JSON.parse(value)
            return parsed.scenario === scenario ? parsed : null
          },
          25000,
          100
        )
        process.stdout.write(`${host} report (${scenario}): ${JSON.stringify(report)}\n`)
        assert.equal(report.benchmarkError, undefined)
        assert.equal(report.receivedFrames, scenario === 'normal' ? 77 : 4)
        assert.equal(report.terminal.type, scenario === 'normal' ? 'completed' : scenario)
        assert.equal(report.source.page, 6)
        assert.ok(report.bodyChars > 0)
        if (scenario === 'normal') {
          assert.ok(report.scrollFrameCount > 0, `scrollFrameCount=${report.scrollFrameCount}`)
          await waitFor(
            () => evaluate('document.querySelectorAll("#reply .katex").length === 18'),
            10000,
            100
          )
          assert.equal(await evaluate('document.querySelectorAll("#reply table").length'), 18)
          await evaluate('document.querySelector(".controls button:last-child").click()')
          await waitFor(
            () => evaluate('document.querySelectorAll(".viewport > p.user").length === 12'),
            5000,
            50
          )
          await evaluate('document.querySelector(".controls button:last-child").click()')
          await waitFor(
            () => evaluate('document.querySelectorAll(".viewport > p.user").length === 24'),
            5000,
            50
          )
        }
        const peakSample = await sampleProcessMemory(config.pkg, pid, baselineWebViewPids)
        memory.push(peakSample)
        results.replays.push({ ...report, memorySamples: [peakSample] })
        process.stdout.write(
          `${host} replay: ${scenario}, sqlite=${report.sqliteRoundTripMs.toFixed(1)} ms, firstText=${report.firstTextVisibleMs.toFixed(1)} ms, scrollMed=${report.scrollFrameMedianMs?.toFixed(1)} ms, pss=${peakSample.totalPssKb} KB\n`
        )
      }

      // Dedicated active-replay memory sampling run (500 ms interval during normal replay)
      const activeMemory = []
      const memStart = Date.now()
      await evaluate(`document.querySelector('#normal').click()`)
      let memDone = false
      const memTask = (async () => {
        while (!memDone) {
          activeMemory.push(await sampleProcessMemory(config.pkg, pid, baselineWebViewPids))
          await delay(500)
        }
      })()
      await waitFor(
        async () => {
          const value = await evaluate('document.querySelector("#report").textContent')
          return value && JSON.parse(value).scenario === 'normal'
        },
        25000,
        100
      )
      memDone = true
      await memTask
      results.activeReplayMemory = { startedAtEpochMs: memStart, samples: activeMemory }
    }
  } finally {
    browser?.close()
    await adb(['forward', '--remove', `tcp:${localPort}`], { allowFailure: true })
    await adbShell(['am', 'force-stop', config.pkg], { allowFailure: true })
    await writeFile(runFile, JSON.stringify(results, null, 2) + '\n')
  }
}

// Sanity check: 3 cold launches without devtools flag
for (let i = 0; i < 3; i++) {
  await adbShell(['am', 'force-stop', config.pkg], { allowFailure: true })
  await waitFor(async () => !(await adbShell(['pidof', config.pkg], { allowFailure: true })).stdout)
  await adb(['logcat', '-c'])
  const out = await adbShell(['am', 'start', '-W', '-n', resolvedActivity])
  await delay(1000)
  const log = await adb(['logcat', '-d', 'ActivityTaskManager:I', '*:S'])
  const displayedMatch = log.stdout.match(/Displayed\s+\S+.*?:\s*\+(?:(\d+)s)?(\d+)ms/)
  results.coldStartNoDevtoolsCheck.push({
    amStartTotalTimeMs: Number(out.stdout.match(/TotalTime:\s*(\d+)/)?.[1] ?? 0),
    activityDisplayedMs: displayedMatch
      ? Number(displayedMatch[1] ?? 0) * 1000 + Number(displayedMatch[2])
      : null,
  })
}
await adbShell(['am', 'force-stop', config.pkg], { allowFailure: true })
await writeFile(runFile, JSON.stringify(results, null, 2) + '\n')
process.stdout.write(`Saved ${runFile}\n`)
