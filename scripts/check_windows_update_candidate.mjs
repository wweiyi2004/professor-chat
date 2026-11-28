import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'

const [installerArg, fixturesArg, outputArg] = process.argv.slice(2)
assert.ok(installerArg && fixturesArg && outputArg,
  'Usage: node check-windows-update.mjs NSIS FIXTURES_DIRECTORY|--smoke RESULT.json')
const installer = path.resolve(installerArg)
const smokeOnly = fixturesArg === '--smoke'
const output = path.resolve(outputArg)
const manifestName = 'professor-chat-update.json'
const archiveName = 'professor-chat-ui.zip'
const repoPath = '/wweiyi2004/professor-chat/releases'
const composer = 'textarea[aria-label="Message input"],textarea[aria-label="输入消息"]'
const updatesPanel = '[role=tabpanel][aria-labelledby$="-updates"]'
const fixtureMarker = 'meta[name="professor-chat-qa-fixture"]'
const bootMarker = 'meta[name="professor-chat-update-boot"]'
const fixture = Object.fromEntries((smokeOnly ? [] : ['healthy', 'unhealthy']).map(kind => [kind, {
  manifest: fs.readFileSync(path.resolve(fixturesArg, kind, manifestName)),
  zip: fs.readFileSync(path.resolve(fixturesArg, kind, archiveName)),
}]))
const version = kind => JSON.parse(Buffer.from(JSON.parse(fixture[kind].manifest).signed, 'base64')).version
const hotVersion = smokeOnly ? null : version('healthy')
const nativeVersion = path.basename(installer).match(/_(\d+\.\d+\.\d+)_/)?.[1]
assert.ok(nativeVersion && (smokeOnly || (hotVersion !== nativeVersion && hotVersion === version('unhealthy'))))

const digest = data => createHash('sha256').update(data).digest('hex')
const report = {
  installer: path.basename(installer),
  installerSha256: digest(fs.readFileSync(installer)),
  nativeVersion,
  hotVersion,
  fixtures: Object.fromEntries(Object.entries(fixture).map(([kind, { manifest, zip }]) => [kind, {
    manifestSha256: digest(manifest),
    zipSha256: digest(zip),
  }])),
  evidence: {},
}
const root = fs.mkdtempSync(path.join(tmpdir(), 'professor-chat-update-wqa-'))
const exe = path.join(root, 'professor-chat.exe')
const q = JSON.stringify
const note = (step, details) => {
  report.evidence[step] = details
  fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n')
  console.log(step, JSON.stringify(details))
}

// Use the app's existing isolated release-candidate mechanism and local QA channel.
const requests = []
let feedMode = 'healthy'
const server = createServer((req, res) => {
  const url = req.url
  const request = { mode: feedMode, url, status: 404 }
  requests.push(request)
  const selected = feedMode === 'unhealthy' ? fixture.unhealthy : fixture.healthy
  if (feedMode !== 'offline' && url === `${repoPath}/latest/download/${manifestName}`) {
    request.status = 302
    res.writeHead(302, { Location: `${repoPath}/download/v${hotVersion}/${manifestName}` }).end()
  } else if (feedMode !== 'offline' && url === `${repoPath}/download/v${hotVersion}/${manifestName}`) {
    const envelope = JSON.parse(selected.manifest)
    if (feedMode === 'tamperedManifest') {
      envelope.signature = (envelope.signature[0] === 'A' ? 'B' : 'A') + envelope.signature.slice(1)
    }
    const body = feedMode === 'tamperedManifest' ? Buffer.from(q(envelope)) : selected.manifest
    request.status = 200
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': body.length }).end(body)
  } else if (feedMode !== 'offline' && url === `${repoPath}/download/v${hotVersion}/${archiveName}`) {
    const body = Buffer.from(selected.zip)
    if (feedMode === 'tamperedArchive') {body[128] ^= 1}
    request.status = 200
    res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': body.length }).end(body)
  } else {
    if (feedMode === 'offline') {request.status = 503}
    res.writeHead(request.status).end()
  }
})

async function listen(instance) {
  await new Promise((resolve, reject) => {
    instance.once('error', reject)
    instance.listen(0, '127.0.0.1', resolve)
  })
  return instance.address().port
}

async function until(check, label, timeout = 16000) {
  const end = performance.now() + timeout
  let lastError
  do {
    try {
      const result = await check()
      if (result) {return result}
    } catch (error) {
      lastError = error
    }
    await delay(180)
  } while (performance.now() < end)
  throw new Error(`${label}${lastError ? `. Last error: ${lastError.message}` : ''}`)
}

async function cdpAt(port) {
  const page = await until(async () => {
    const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
    return targets.find(item => item.type === 'page' && item.url.includes('tauri'))
  }, 'WebView2 target missing')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', reject, { once: true })
  })
  let nextId = 1
  const pending = new Map()
  ws.addEventListener('message', event => {
    const response = JSON.parse(String(event.data))
    pending.get(response.id)?.(response)
  })
  const send = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++
    const timeout = setTimeout(() => {
      pending.delete(id)
      reject(new Error(`CDP timeout for ${method}`))
    }, 5000)
    pending.set(id, response => {
      clearTimeout(timeout)
      pending.delete(id)
      if (response.error) {reject(new Error(response.error.message))}
      else {resolve(response.result)}
    })
    ws.send(q({ id, method, params }))
  })
  return {
    close: () => ws.close(),
    send,
    eval: async expression => {
      const response = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      if (response.exceptionDetails) {
        throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text)
      }
      return response.result.value
    },
  }
}

const active = new Set()
let feedPort
function profiles(name) {
  const data = path.join(root, name, 'data')
  const web = path.join(root, name, 'web')
  fs.mkdirSync(data, { recursive: true })
  fs.mkdirSync(web, { recursive: true })
  fs.writeFileSync(path.join(data, '.professor-chat-qa'), 'professor-chat-qa-v1')
  return { data, web }
}
async function launch(target) {
  const probe = createServer()
  const port = await listen(probe)
  await new Promise(resolve => probe.close(resolve))
  const child = spawn(exe, [], {
    env: {
      ...process.env,
      NO_PROXY: [process.env.NO_PROXY, '127.0.0.1', 'localhost'].filter(Boolean).join(','),
      PROFESSOR_CHAT_QA_DATA_DIR: target.data,
      PROFESSOR_CHAT_QA_UPDATE_ORIGIN: `http://127.0.0.1:${feedPort}`,
      WEBVIEW2_USER_DATA_FOLDER: target.web,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-address=127.0.0.1 --remote-debugging-port=${port}`,
    },
    stdio: 'ignore',
    windowsHide: true,
  })
  const app = { child }
  active.add(app)
  app.cdp = await cdpAt(port)
  return app
}
async function stop(app) {
  app.cdp?.close()
  const running = () => app.child.exitCode === null && app.child.signalCode === null
  if (app.child.pid && running()) {
    const exited = new Promise(resolve => app.child.once('exit', resolve))
    try {
      execFileSync('taskkill.exe', ['/PID', String(app.child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    } catch (error) {
      if (running()) {throw error}
    }
    await Promise.race([exited, delay(4000, undefined, { ref: false }).then(() => assert.equal(running(), false))])
  }
  active.delete(app)
}
const invoke = (app, command, args = {}) => app.cdp.eval(`window.__TAURI_INTERNALS__.invoke(${q(command)}, ${q(args)})`)
async function expectVersion(app, uiVersion) {
  const value = await invoke(app, 'update_status')
  assert.deepEqual(value, { nativeVersion, uiVersion, platform: 'windows-x64', canRollback: uiVersion !== nativeVersion })
  return value
}
const marker = (app, selector) => app.cdp.eval(`document.querySelector(${q(selector)})?.content ?? null`)
const draftText = app => app.cdp.eval(`document.querySelector(${q(composer)})?.value ?? null`)
const origin = app => app.cdp.eval('location.origin')
function activation(target) {
  const db = new DatabaseSync(path.join(target.data, 'ui-updates', 'state.sqlite3'), { readOnly: true })
  try {
    const row = db.prepare('SELECT active, previous, highest, pending FROM activation WHERE id=1').get()
    const bundles = db.prepare('SELECT version FROM bundles ORDER BY version').all().map(row => row.version)
    return { ...row, bundles }
  } finally {
    db.close()
  }
}
async function expectActivation(target, activeVersion, pending, highest = hotVersion) {
  return until(() => {
    const state = activation(target)
    assert.deepEqual(state, {
      active: activeVersion, previous: null, highest, pending, bundles: activeVersion ? [activeVersion] : [],
    })
    return state
  }, 'SQLite activation did not reach the expected state')
}
async function click(app, labels, selector = 'button') {
  await until(() => app.cdp.eval(`(() => {
    const labels = ${q(labels.split('|'))}
    const item = [...document.querySelectorAll(${q(selector)})].find(element =>
      !element.disabled && [element.getAttribute('aria-label'), element.textContent.trim()].some(label => labels.includes(label)))
    if (!item) return false
    item.click()
    return true
  })()`), `Could not click ${labels}`)
}
const waitSelector = (app, selector) => until(() => app.cdp.eval(`!!document.querySelector(${q(selector)})`), `Missing ${selector}`)
const appReady = app => waitSelector(app, composer)
async function settings(app) {
  if (!(await app.cdp.eval('!!document.querySelector("[role=tablist]")'))) {
    await click(app, 'Settings|设置')
  }
  const tab = '[role=tab][id$="-updates"]'
  await waitSelector(app, tab)
  await app.cdp.eval(`document.querySelector(${q(tab)}).click()`)
  await waitSelector(app, updatesPanel)
}
const check = app => click(app, 'Check for updates|检查更新', `${updatesPanel} button`)
const apply = app => click(app, 'Apply interface update|应用界面更新', `${updatesPanel} button`)
const closeSettings = async app => {
  if (await app.cdp.eval('!!document.querySelector("[role=tablist]")')) {
    await app.cdp.eval('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))')
    await until(() => app.cdp.eval('!document.querySelector("[role=tablist]")'), 'Settings dialog remained open')
  }
}
const waitText = (app, selector, text) => until(() => app.cdp.eval(`(${q(text)}).some(text => [...document.querySelectorAll(${q(selector)})].some(node => node.innerText.includes(text)))`),
  `Missing text ${text.join(' / ')}`)
const alertVerification = app => waitText(app, `${updatesPanel} [role=alert]`, ['Update verification failed', '更新签名或文件校验失败'])
const prompted = caseName => `Unsent message for Windows update QA ${caseName}`
const kvKey = 'm13-qa-workspace'
const sessionId = 'm13-qa-history'
const storage = (app, action) => invoke(app, 'chat_storage_query', { workspace: null, action })
async function seed(app, target, caseName) {
  await appReady(app)
  await closeSettings(app)
  const payload = { text: 'Isolated SQLite workspace row', caseName }
  await storage(app, { type: 'workspaceKvSet', key: kvKey, value: q(payload) })
  const now = Date.now()
  const session = {
    id: sessionId,
    title: 'Windows update QA history',
    createdAt: now,
    updatedAt: now,
    messages: [{ id: 'fixture-user', role: 'user', createdAt: now, content: `Retain history for ${caseName}`, files: [] }],
  }
  await storage(app, { type: 'save', session })
  assert.ok(fs.existsSync(path.join(target.data, 'chat-workspace.sqlite3')), 'QA workspace DB is not isolated')
  await app.cdp.eval(`(() => {
    const input = document.querySelector(${q(composer)})
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${q(prompted(caseName))})
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  assert.equal(await draftText(app), prompted(caseName))
  return { payload, session }
}
async function verifyData(app, { payload, session }) {
  await appReady(app)
  await until(async () => (await draftText(app)) === prompted(payload.caseName), 'Draft was not restored')
  const stored = await storage(app, { type: 'workspaceKvGet', key: kvKey })
  assert.deepEqual(typeof stored === 'string' ? JSON.parse(stored) : stored, payload)
  const snapshot = await storage(app, { type: 'sessionSnapshot', id: sessionId })
  assert.deepEqual(snapshot.session, session)
  return { draft: true, sqliteWorkspaceRow: true, sqliteSession: true }
}
const screenshot = async (app, name) => {
  const result = await app.cdp.send('Page.captureScreenshot', { format: 'png' })
  fs.writeFileSync(path.join(path.dirname(output), name + '.png'), Buffer.from(result.data, 'base64'))
}
async function verifySameOriginAssets(app) {
  const headers = await app.cdp.eval(`(async () => {
    const source = [...document.scripts].find(script => script.src)?.src
    const html = await fetch(location.href)
    const js = await fetch(source)
    return { sameOrigin: new URL(source).origin === location.origin,
      htmlCache: html.headers.get('cache-control'), scriptCache: js.headers.get('cache-control') }
  })()`)
  assert.deepEqual(headers, { sameOrigin: true, htmlCache: 'no-store', scriptCache: 'no-store' })
  return headers
}
async function smoke() {
  const target = profiles('smoke')
  feedMode = 'offline'
  const app = await launch(target)
  const data = await seed(app, target, 'smoke')
  const current = await expectVersion(app, nativeVersion)
  assert.equal(await marker(app, bootMarker), null)
  await settings(app)
  await check(app)
  await waitText(app, `${updatesPanel} [role=alert]`, ['GitHub is unreachable', '暂时无法连接 GitHub'])
  note('baseline', {
    status: current, state: await expectActivation(target, null, 0, null),
    origin: await origin(app), headers: await verifySameOriginAssets(app), data: await verifyData(app, data),
  })
  await stop(app)
}

async function healthy() {
  const target = profiles('healthy')
  feedMode = 'tamperedManifest'
  let app = await launch(target)
  const payload = await seed(app, target, 'healthy')
  const originalOrigin = await origin(app)
  await expectVersion(app, nativeVersion)
  await settings(app)
  await check(app)
  await alertVerification(app)
  note('tamperedManifestRejected', await expectActivation(target, null, 0, null))

  feedMode = 'tamperedArchive'
  await check(app)
  await apply(app)
  await alertVerification(app)
  await expectVersion(app, nativeVersion)
  note('tamperedArchiveRejected', await expectActivation(target, null, 0, null))

  feedMode = 'healthy'
  await check(app)
  await waitText(app, `${updatesPanel} [role=status]`, [`Update available: ${hotVersion}`, `发现更新 ${hotVersion}`])
  await screenshot(app, '01-offer')
  await apply(app)
  await until(async () => (await marker(app, fixtureMarker)) === 'healthy', 'Signed healthy UI did not load')
  await waitSelector(app, updatesPanel)
  const firstTicket = await marker(app, bootMarker)
  assert.ok(firstTicket)
  assert.equal(await origin(app), originalOrigin)
  const headers = await verifySameOriginAssets(app)
  note('healthyApply', {
    status: await expectVersion(app, hotVersion), state: await expectActivation(target, hotVersion, 0), origin: originalOrigin, headers,
    workspacePreserved: await verifyData(app, payload), settingsRestored: true,
  })
  await screenshot(app, '02-hot-applied')

  await stop(app)
  feedMode = 'offline'
  const countBeforeCold = requests.length
  app = await launch(target)
  const coldData = await verifyData(app, payload)
  assert.equal(await marker(app, fixtureMarker), 'healthy')
  assert.notEqual(await marker(app, bootMarker), firstTicket)
  assert.equal(await origin(app), originalOrigin)
  assert.equal(requests.length, countBeforeCold, 'Offline startup contacted the release service')
  note('offlineColdBoot', { status: await expectVersion(app, hotVersion), state: await expectActivation(target, hotVersion, 0), unchangedOrigin: true, freshBootTicket: true, workspacePreserved: coldData })

  await settings(app)
  await click(app, 'Restore previous interface|恢复上一个界面', `${updatesPanel} button`)
  await click(app, 'Confirm restore|确认恢复', `${updatesPanel} button`)
  await until(async () => !(await marker(app, fixtureMarker)), 'Rollback left the signed HTML loaded')
  await waitSelector(app, updatesPanel)
  assert.equal(await marker(app, bootMarker), null)
  note('manualRollback', { status: await expectVersion(app, nativeVersion), state: await expectActivation(target, null, 0), workspacePreserved: await verifyData(app, payload) })
  await screenshot(app, '03-manual-rollback')

  feedMode = 'healthy'
  await check(app)
  await waitText(app, `${updatesPanel} [role=status]`, ['You have the latest available version.', '已是最新可用版本。'])
  assert.equal(await app.cdp.eval(`document.querySelector(${q(updatesPanel)}).innerText.includes('Apply interface update') || document.querySelector(${q(updatesPanel)}).innerText.includes('应用界面更新')`), false)
  note('sameVersionNotReoffered', await expectActivation(target, null, 0))
  await stop(app)
}

async function unhealthy(crash) {
  const name = crash ? 'unhealthy-crash' : 'unhealthy-timeout'
  const target = profiles(name)
  feedMode = 'unhealthy'
  let app = await launch(target)
  const payload = await seed(app, target, name)
  await settings(app)
  await check(app)
  const then = performance.now()
  await apply(app)
  await until(async () => (await marker(app, fixtureMarker)) === 'unhealthy', 'Expected the signed bad UI to start')
  await invoke(app, 'update_ready', { bootId: 'unrelated-test-ticket' })
  const pending = await expectActivation(target, hotVersion, 1)
  assert.ok(await marker(app, bootMarker))
  await expectVersion(app, hotVersion)
  assert.equal(await draftText(app), null)
  if (!crash) {await screenshot(app, '04-unhealthy-loaded')}
  feedMode = 'offline'
  const beforeRecovery = requests.length
  if (crash) {
    await stop(app)
    app = await launch(target)
  }
  await until(async () => !(await marker(app, fixtureMarker)) && (await draftText(app)) !== null, 'Unhealthy UI did not recover', 57000)
  const elapsedMs = Math.round(performance.now() - then)
  if (!crash) {assert.ok(elapsedMs >= 45000, `Recovery ran before the 45-second watchdog (${elapsedMs} ms)`)}
  assert.equal(requests.length, beforeRecovery, 'Unhealthy UI did not recover locally')
  note(name, { elapsedMs, pending, final: await expectActivation(target, null, 0), status: await expectVersion(app, nativeVersion), workspacePreserved: await verifyData(app, payload) })
  if (!crash) {await screenshot(app, '05-unhealthy-recovered')}
  await stop(app)
}

try {
  fs.mkdirSync(path.dirname(output), { recursive: true })
  execFileSync('7z.exe', ['x', '-y', '-o' + root, installer, 'professor-chat.exe'], { windowsHide: true, stdio: 'ignore' })
  const executable = fs.readFileSync(exe)
  report.payloadSha256 = digest(executable)
  assert.ok(executable.includes('PROFESSOR_CHAT_QA_DATA_DIR') && executable.includes('PROFESSOR_CHAT_QA_UPDATE_ORIGIN'),
    'The exact candidate must support the isolated data directory and update origin')
  feedPort = await listen(server)
  if (smokeOnly) {
    await smoke()
  } else {
    await healthy()
    await unhealthy(true)
    await unhealthy(false)
    assert.equal(requests.filter(item => item.url === `${repoPath}/download/v${hotVersion}/${archiveName}` && item.status === 200).length, 4)
  }
  report.passed = true
} catch (error) {
  report.passed = false
  report.error = error.stack
  throw error
} finally {
  report.requests = requests
  fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n')
  for (const app of active) {await stop(app).catch(error => console.error(error.message))}
  server.close()
  const temp = fs.realpathSync(tmpdir())
  const resolved = fs.realpathSync(root)
  if (path.dirname(resolved) === temp && path.basename(resolved).startsWith('professor-chat-update-wqa-')) {
    fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}
