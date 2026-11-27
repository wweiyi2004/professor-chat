import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { unzipSync } from 'fflate'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { makeSolidPng, startMockSuite } from '../output/final/mock_suite.mjs'

const [serial, apk, expectedSha, reportPath] = process.argv.slice(2)
const probeExportOnly = process.env.PC_AQA_PROBE_EXPORT_ONLY === '1'
const confirmPreviewOnly = process.env.PC_AQA_CONFIRM_PREVIEW_ONLY === '1'
const verifyCopyOnly = process.env.PC_AQA_VERIFY_COPY_ONLY === '1'
const backProbeOnly = process.env.PC_AQA_BACK_PROBE_ONLY === '1'
const reuseInstallation = process.env.PC_AQA_REUSE_INSTALL === '1'
const useDirectFixture = process.env.PC_AQA_DIRECT_MOCK === '1'
const reuseFixturePort = Number(process.env.PC_AQA_REUSE_FIXTURE_PORT ?? 0)
const useConfiguredImage = process.env.PC_AQA_USE_CONFIGURED_IMAGE === '1'
const projectFixtureTsc = process.env.PC_AQA_PROJECT_FIXTURE_TSC
assert.ok(Number.isInteger(reuseFixturePort) && reuseFixturePort >= 0 && reuseFixturePort <= 65535)
const selectedCases = new Set((process.env.PC_AQA_CASES ?? '').split(',').filter(Boolean))
const roundTrip = process.env.PC_AQA_ROUND_TRIP === '1'
const expectSaf = process.env.PC_AQA_EXPECT_SAF === '1' ||
  (!probeExportOnly && process.env.PC_AQA_EXPECT_SAF !== '0')
assert.match(serial ?? '', /^emulator-55\d{2}$/)
assert.match(expectedSha ?? '', /^[a-f0-9]{64}$/i)
assert.ok(apk && reportPath && !existsSync(reportPath),
  'Usage: check_android_business.mjs <read-only emulator> <APK> <SHA256> <new report>')
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
assert.equal(sha256(readFileSync(apk)), expectedSha.toLowerCase(), 'Candidate SHA256 mismatch')
const app = 'app.professorchat.client'
const sdk = process.env.ANDROID_HOME || path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk')
const adbExe = path.join(sdk, 'platform-tools', 'adb.exe')
const adb = (...args) => execFileSync(adbExe, ['-s', serial, ...args], { encoding: 'utf8', timeout: 30_000 }).trim()
const shell = (command) => adb('shell', command)
const tryShell = (command) => {
  try { return shell(command) } catch { return '' }
}
const consoles = execFileSync('powershell.exe', [
  '-NoProfile', '-Command',
  `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match '(?:^|\\s)-port\\s+${serial.slice(9)}(?:\\s|$)' } | Select-Object -ExpandProperty CommandLine`,
], { encoding: 'utf8' })
assert.match(consoles, /(?:^|\s)-read-only(?:\s|$)/)
assert.match(consoles, /(?:^|\s)-no-snapshot-save(?:\s|$)/)
assert.match(shell('su 0 id'), /uid=0\(root\)/)
const report = { file: path.basename(apk), sha256: expectedSha, serial, cases: {} }
const temporary = mkdtempSync(path.join(os.tmpdir(), 'professor-chat-android-business-'))
const codec = new TextDecoder()
const pdfName = 'ProfessorChat-AQA-two-pages.pdf'
const pdfFixture = path.join(temporary, pdfName)
const csvName = 'ProfessorChat-AQA-cells.csv'
const csvFixture = path.join(temporary, csvName)
writeFileSync(csvFixture, 'col1,col2\nold,12\n')
const pageOne = 'AQA FIRST PAGE control group used 12 units'
const pageTwo = 'AQA SECOND PAGE energy improved by 47 percent'
const pageStream = (text) => {
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`
  return `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`
}
const pdfObjects = [
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Count 2 /Kids [3 0 R 5 0 R] /MediaBox [0 0 595 842] /Resources << /Font << /F1 7 0 R >> >> >>',
  '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>',
  pageStream(pageOne),
  '<< /Type /Page /Parent 2 0 R /Contents 6 0 R >>',
  pageStream(pageTwo),
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
]
let pdf = '%PDF-1.4\n'
const offsets = pdfObjects.map((object, index) => {
  const offset = pdf.length
  pdf += `${index + 1} 0 obj\n${object}\nendobj\n`
  return offset
})
const xref = pdf.length
pdf += `xref\n0 ${pdfObjects.length + 1}\n0000000000 65535 f \n`
pdf += offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')
pdf += `trailer\n<< /Root 1 0 R /Size ${pdfObjects.length + 1} >>\nstartxref\n${xref}\n%%EOF\n`
writeFileSync(pdfFixture, pdf)

const projectFixtureName = 'ProfessorChat-AQA-project-workspace.zip'
const createProjectArchive = async () => {
  const services = (file) => import(pathToFileURL(path.resolve(projectFixtureTsc, 'src/services', file + '.js')))
  const { MemoryBinaryStorage, ProjectWorkspaceStore } = await services('project/store')
  const { packWorkspace } = await services('backup/workspace')
  const store = new ProjectWorkspaceStore(new MemoryBinaryStorage(), randomUUID)
  const project = store.createProject({ name: 'AQA Paper Project' })
  for (const [name, mimeType, filename] of [
    [pdfName, 'application/pdf', pdfFixture], [csvName, 'text/csv', csvFixture],
  ]) {
    await store.importAsset({ projectId: project.id, name, mimeType, bytes: readFileSync(filename) })
  }
  const state = store.exportSnapshot()
  assert.equal(state.assets.find((asset) => asset.name === pdfName).chunks[1].locator.page, 2)
  const binaries = await Promise.all(state.assets.map(async (asset) => ({
    kind: 'asset', id: asset.storageRelPath, mimeType: asset.mimeType, bytes: await store.readAssetBytes(asset.id),
  })))
  const zip = await packWorkspace({
    sessions: [], projects: [{ id: project.id, name: project.name }], presets: [], images: [], files: [],
    extensions: {
      fullData: {
        fullSessions: [], projectRecords: state.projects, assets: state.assets,
        memories: [], sessionMeta: [], toolTasks: [], activeProjectId: project.id,
      },
      binaries,
    },
  })
  const target = path.join(temporary, projectFixtureName)
  writeFileSync(target, Buffer.from(await zip.arrayBuffer()))
  return target
}

const waitFor = async (name, read, timeout = 24_000) => {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const value = read()
    if (value) { return value }
    await sleep(200)
  }
  throw Error(`Timed out: ${name}`)
}
const decode = (value) => value.replaceAll('&quot;', '"').replaceAll('&apos;', "'")
  .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
const xmlPath = `/data/local/tmp/pc-business-${randomUUID()}.xml`
const ui = () => {
  tryShell(`rm -f ${xmlPath}; uiautomator dump ${xmlPath}`)
  const xml = tryShell(`cat ${xmlPath}`)
  return Array.from(xml.matchAll(/<node\s+([^>]+)>/g), ([, raw]) => {
    const attrs = Object.fromEntries(Array.from(raw.matchAll(/([\w-]+)="([^"]*)"/g), ([, k, v]) => [k, decode(v)]))
    const bounds = /\[(\d+),(\d+)\]\[(\d+),(\d+)\]/.exec(attrs.bounds ?? '')?.slice(1).map(Number)
    return {
      ...attrs,
      bounds,
      label: `${attrs.text ?? ''}\n${attrs['content-desc'] ?? ''}`,
      x: bounds ? Math.round((bounds[0] + bounds[2]) / 2) : 0,
      y: bounds ? Math.round((bounds[1] + bounds[3]) / 2) : 0,
    }
  }).filter(({ x, y }) => x > 0 && y > 0)
}
const byLabel = (regex, widget) => (node) => regex.test(node.label) && (!widget || node.class?.endsWith(widget))
const editor = (node) => node.class?.endsWith('EditText')
const tap = ({ x, y }) => shell(`input tap ${x} ${y}`)
const dismissImmersiveTip = (nodes) => {
  if (!nodes.some(byLabel(/Viewing full screen|全屏显示/))) { return false }
  const dismiss = nodes.find(byLabel(/^(?:Got it|知道了|明白了)\s*$/im, 'Button'))
  if (!dismiss) { return false }
  tap(dismiss)
  return true
}
const waitNode = (name, predicate, timeout) => waitFor(name, () => ui().find(predicate), timeout)
const tapLabel = async (regex, widget) => tap(await waitNode(regex.source, byLabel(regex, widget)))
const scroll = (down = true) => {
  const region = ui().filter((node) => node.package === app && node.scrollable === 'true' && node.bounds)
    .sort((a, b) => (b.bounds[3] - b.bounds[1]) - (a.bounds[3] - a.bounds[1]))[0]
  if (!region) {
    return shell(down ? 'input swipe 350 1075 350 575 320' : 'input swipe 350 575 350 1075 320')
  }
  const [left, top, right, bottom] = region.bounds
  const x = Math.round((left + right) / 2)
  const upper = Math.round(top + (bottom - top) * 0.23)
  const lower = Math.round(top + (bottom - top) * 0.82)
  return shell(`input swipe ${x} ${down ? lower : upper} ${x} ${down ? upper : lower} 330`)
}
const scrollFind = async (name, predicate, down = true, limit = 9) => {
  for (let step = 0; step < limit; step++) {
    const found = ui().find((node) => node.y > 155 && node.y < 1450 && predicate(node))
    if (found) { return found }
    scroll(down)
    await sleep(200)
  }
  throw Error(`Cannot find visible ${name}`)
}
const uiEditor = async (regex, down = true) => {
  const find = () => {
    const nodes = ui()
    const direct = nodes.find((node) => editor(node) && regex.test(node.label))
    if (direct) { return direct }
    const labelAt = nodes.findIndex(byLabel(regex))
    return labelAt >= 0 ? nodes.slice(labelAt + 1, labelAt + 4).find(editor) : undefined
  }
  for (let step = 0; step < 9; step++) {
    const hit = find()
    if (hit && hit.y < 1400) { return hit }
    scroll(down)
    await sleep(200)
  }
  throw Error(`Cannot find editor for ${regex.source}`)
}
const hideKeyboard = () => {
  if (tryShell('dumpsys input_method').includes('mInputShown=true')) { shell('input keyevent BACK') }
}
const enter = async (node, value, clear = true) => {
  tap(node)
  await sleep(500)
  if (clear) {
    shell('input keycombination 113 29')
    shell('input keyevent DEL')
  }
  shell(`input text '${value.replaceAll("'", "'\\''").replaceAll(' ', '%s')}'`)
  await sleep(300)
}
const quoteShell = (value) => `'${value.replaceAll("'", "'\\''")}'`
const launch = () => shell(`am start -W -n ${app}/.MainActivity`)
const openDrawer = async () => {
  if (!ui().some(byLabel(/^(?:New project|新建项目)\s*$/m, 'Button'))) {
    await tapLabel(/展开侧边栏|打开边栏|Open sidebar/)
  }
}
const settingsOpened = (nodes) => nodes.some(byLabel(/^(?:Settings|设置)\s*$/m, 'Dialog')) ||
  (nodes.some(byLabel(/^(?:Settings|设置)\s*$/m)) &&
    nodes.some(byLabel(/Models & API|模型与服务|Appearance|外观与字体|Storage & Backup|存储与备份/)))
const openSettings = async () => {
  const first = await waitFor('Settings or sidebar after launch', () => {
    const nodes = ui()
    if (settingsOpened(nodes)) { return true }
    const direct = nodes.find(byLabel(/^(?:Settings|设置)\s*$/m, 'Button'))
    if (direct) { return { direct } }
    const drawer = nodes.find(byLabel(/展开侧边栏|打开边栏|Open sidebar/))
    return drawer && { drawer }
  })
  if (first === true) { return }
  if (first.direct) { tap(first.direct); return }
  tap(first.drawer)
  const opener = await waitFor('open Settings from sidebar', () => {
    const nodes = ui()
    return settingsOpened(nodes) ? true : nodes.find(byLabel(/^(?:Settings|设置)\s*$/m, 'Button'))
  })
  if (opener !== true) { tap(opener) }
}
const openSettingsTab = async (pattern) => {
  for (let step = 0; step < 5; step++) {
    const nodes = ui()
    const match = nodes.find(byLabel(pattern))
    if (match) { tap(match); return }
    const anyTab = nodes.find(byLabel(/Models & API|模型与服务|Appearance|外观与字体|Web & Voice|联网与语音|Memory|上下文与记忆|Storage & Backup|存储与备份/))
    const y = anyTab?.y ?? 325
    const towardStart = Boolean(nodes.some(byLabel(/Storage & Backup|存储与备份/)))
    shell(towardStart ? `input swipe 125 ${y} 645 ${y} 300` : `input swipe 645 ${y} 125 ${y} 300`)
    await sleep(250)
  }
  throw Error(`Settings tab unavailable: ${pattern.source}`)
}
const closeModal = async () => {
  const snapshot = ui()
  const close = snapshot.find(byLabel(/关闭设置|Close settings|^(?:Close|关闭)\s*$/m, 'Button'))
  if (close) {
    tap(close)
  } else if (settingsOpened(snapshot) || snapshot.some((node) => node.class?.endsWith('Dialog')) ||
      snapshot.some(byLabel(/Source Excerpt|Web Source|来源原文|网页来源/))) {
    shell('input keyevent BACK')
  }
  await sleep(250)
}
const modalEditors = () => ui().filter(editor)
const openTools = async (pattern) => {
  await tapLabel(/Outline, export & tools|对话大纲、导出与工具/)
  await tapLabel(pattern)
}
const composer = () => waitFor('chat composer', () => {
  const nodes = ui()
  if (settingsOpened(nodes)) { return false }
  const editors = nodes.filter(editor)
  return editors.find((node) => /Message input|输入消息|Ask a follow-up|继续追问/.test(node.label)) ??
    editors.at(-1)
})
const sendDraft = async () => tapLabel(/^(Send|发送|Send message)\s*$/m, 'Button')
const leafText = (value) => waitNode(value.source, byLabel(value))
const imagePrompt = () => waitFor('image prompt editor in the studio', () => {
  const nodes = ui()
  return nodes.some(byLabel(/Image Studio|图像工作室/, 'Dialog')) && nodes.filter(editor).at(-1)
})
const newChat = async () => {
  await openDrawer()
  await tapLabel(/^(?:New chat|新建对话|开启新对话|新对话)\s*$/m, 'Button')
  await composer()
}
const createProject = async (name) => {
  await openDrawer()
  const settingsButton = byLabel(new RegExp(`^${name} (?:settings|项目设置)\\s*$`, 'm'), 'Button')
  const existing = ui().find(settingsButton)
  if (existing) {
    tap(existing)
    await leafText(/New project chat|新建项目对话/)
    return
  }
  await tapLabel(/^(?:New project|新建项目)\s*$/m, 'Button')
  const projectName = await waitNode('project name', (node) => editor(node) &&
    (/Project name|项目名称/.test(node.label) || node.focused === 'true' || node.y < 640))
  report.projectNameEditors ??= []
  report.projectNameEditors.push({ label: projectName.label.trim(), focused: projectName.focused === 'true' })
  persistReport()
  await enter(projectName, name)
  const add = ui().find(byLabel(/^(?:Add|创建)\s*$/m, 'Button'))
  if (add) { tap(add) } else { shell('input keyevent ENTER') }
  await leafText(/New project chat|新建项目对话/)
}
const pickDownload = async (name) => {
  await waitFor('system document picker is active', () => {
    const nodes = ui()
    if (dismissImmersiveTip(nodes)) { return false }
    if (nodes.some((node) => node.package?.includes('documentsui'))) { return true }
    const chooser = nodes.find((node) => node.package === 'android' &&
      byLabel(/^(?:Files|Documents|文件|文档)\s*$/im)(node))
    if (chooser) { tap(chooser); return false }
    const once = nodes.find((node) => node.package === 'android' &&
      byLabel(/^(?:Just once|仅此一次)\s*$/im, 'Button')(node))
    if (once) { tap(once) }
    return false
  }, 30_000)
  const before = tryShell('dumpsys window | grep mCurrentFocus')
  const exists = ui().find(byLabel(new RegExp(name.replaceAll('.', '\\.'))))
  if (exists) {
    tap(exists)
  } else {
    const drawer = ui().find(byLabel(/Show roots|Open navigation drawer|显示根目录|打开导航抽屉/))
    if (drawer) { tap(drawer); await sleep(250) }
    const downloads = ui().find(byLabel(/^(?:Downloads|下载)\s*$/m))
    if (downloads) { tap(downloads); await sleep(250) }
    await tapLabel(new RegExp(name.replaceAll('.', '\\.')))
  }
  await waitFor('file picker returns app focus', () => {
    const nodes = ui()
    if (dismissImmersiveTip(nodes)) { return false }
    const open = nodes.find((node) => node.package?.includes('documentsui') &&
      byLabel(/^(?:Open|打开)\s*$/im, 'Button')(node))
    if (open) { tap(open); return false }
    return tryShell('dumpsys window | grep mCurrentFocus').includes(app)
  }, 60_000)
  report.filePickerSelections ??= []
  report.filePickerSelections.push({
    name,
    selectedFrom: before,
    returnedTo: tryShell('dumpsys window | grep mCurrentFocus'),
  })
  persistReport()
}
const persistReport = () => {
  mkdirSync(path.dirname(reportPath), { recursive: true })
  writeFileSync(reportPath, JSON.stringify(report, null, 2))
}
const beginCase = async (name, action, fatal = false) => {
  if (!probeExportOnly && name !== 'localCredentialSetup' && selectedCases.size && !selectedCases.has(name)) {
    return
  }
  try {
    report.cases[name] = { pass: true, ...(await action()) }
    console.log(`${name}: pass`)
  } catch (error) {
    const labels = ui().filter((node) => node.password !== 'true' && !editor(node))
      .map((node) => node.label.trim()).filter(Boolean).slice(-25)
    report.cases[name] = { pass: false, error: error.message, visibleLabels: labels }
    report.fixtureRequests = Object.fromEntries(
      [...new Set(mock.state.requests.map((request) => request.path))]
        .map((endpoint) => [endpoint, mock.state.requests.filter((request) => request.path === endpoint).length])
    )
    console.error(`${name}: ${error.message}`)
    process.exitCode = 1
    if (fatal) { throw error }
    hideKeyboard()
    const foreground = ui()
    if (!foreground.some((node) => node.package === app)) {
      launch()
    } else if (settingsOpened(foreground) || foreground.some((node) => node.class?.endsWith('Dialog'))) {
      await closeModal()
    }
  } finally {
    persistReport()
  }
}

const mock = await startMockSuite()
const pdfRequests = []
const server = createServer(async (incoming, response) => {
  const chunks = []
  for await (const chunk of incoming) { chunks.push(chunk) }
  const bytes = Buffer.concat(chunks)
  if (incoming.url === '/anthropic/v1/messages' && bytes.includes('AQA cite my second page')) {
    const body = JSON.parse(codec.decode(bytes))
    const hit = body.system?.split('\n').find((line) => line.includes(pageTwo))
    const label = /\[P\d+\]/.exec(hit ?? '')?.[0]
    if (label) {
      pdfRequests.push({ model: body.model, system: body.system, label })
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const event = (type, data) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
      event('message_start', { message: { id: 'fixture-pdf-2', model: body.model } })
      event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
      event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: `Measured improvement: 47 percent ${label}.` } })
      event('content_block_stop', { index: 0 })
      event('message_delta', { delta: { stop_reason: 'end_turn', title: 'AQA page two' } })
      event('message_stop', {})
      response.end()
      return
    }
  }
  const proxy = request({ hostname: '127.0.0.1', port: mock.port,
    path: incoming.url, method: incoming.method, agent: false,
    headers: { ...incoming.headers, connection: 'close' } }, (upstream) => {
    response.writeHead(upstream.statusCode, upstream.headers)
    upstream.pipe(response)
  })
  proxy.on('error', (error) => {
    report.fixtureProxyErrors ??= []
    report.fixtureProxyErrors.push({ endpoint: incoming.url, code: error.code ?? 'unknown' })
    if (!response.headersSent) { response.writeHead(502) }
    response.end()
  })
  proxy.end(bytes)
})
await new Promise((resolve, reject) => {
  server.once('error', reject)
  server.listen(reuseFixturePort, '127.0.0.1', resolve)
})
const port = useDirectFixture ? mock.port : server.address().port
const baseUrl = `http://127.0.0.1:${port}`
const arrangeCredential = async () => {
  await openSettings()
  await openSettingsTab(/模型与服务|Models & API/)
  const url = await scrollFind('API base URL', (node) => editor(node) && /https?:\/\//.test(node.label))
  await enter(url, baseUrl)
  shell('input keyevent ENTER')
  hideKeyboard()
  await scrollFind('committed API base URL', (node) => editor(node) && node.label.includes(baseUrl))
  const title = ui().find(byLabel(/^(?:Settings|设置)\s*$/m, 'TextView'))
  if (title) { tap(title) }
  const password = await scrollFind('API key', (node) => editor(node) &&
    (node.password === 'true' || /API key/i.test(node.label)), false)
  await enter(password, mock.state.expectedChatKey, false)
  shell('input keyevent ENTER')
  hideKeyboard()
  const confirm = ui().find(byLabel(/^(?:Confirm|确定)\s*$/m, 'Button'))
  if (confirm && !mock.state.requests.some(({ path: endpoint }) => endpoint === '/models')) { tap(confirm) }
  await waitFor('real credential verification request', () => mock.state.requests.some(
    ({ path: endpoint, headers }) => endpoint === '/models' && headers.authorization?.includes(mock.state.expectedChatKey)
  ))
  report.credentialVerifiedByMock = true
  await closeModal()
  await composer()
}
let selectedProtocol = 'Messages'
const selectProtocol = async (label) => {
  if (label === selectedProtocol) { return }
  await openSettings()
  await openSettingsTab(/模型与服务|Models & API/)
  await tapLabel(new RegExp(`^${label}\\b`, 'm'))
  selectedProtocol = label
  await closeModal()
}
const chatPrompt = async (prompt) => {
  await enter(await composer(), prompt)
  await sendDraft()
}

const downloads = () => new Set(tryShell('ls -1 /sdcard/Download').split(/\r?\n/))
const readDownload = (filename) =>
  execFileSync(adbExe, ['-s', serial, 'exec-out', `cat ${quoteShell(`/sdcard/Download/${filename}`)}`],
    { timeout: 30_000, maxBuffer: 64 * 1024 * 1024 })
const pickerConfirmation = (nodes) => nodes.find((node) => node.package !== app &&
  byLabel(/^Save\s*$|^保存\s*$/im, 'Button')(node))
const saveDownload = async (extension, expected, trigger) => {
  const before = downloads()
  await trigger()
  tap(await waitFor('Android SAF Save button', () => pickerConfirmation(ui())))
  return waitFor(`complete ${extension} in Downloads`, () => {
    const filename = [...downloads()].find((item) => !before.has(item) && item.endsWith(extension))
    if (!filename) { return false }
    const content = readDownload(filename)
    return content.length === expected.length && content.equals(expected) ? content : false
  })
}

const exportWorkspace = async () => {
  await openSettings()
  await openSettingsTab(/Storage & Backup|存储与备份/)
  const before = downloads()
  const backupButton = () => scrollFind('v2 workspace backup', byLabel(/^Backup v2\s*$|^备份工作区\s*$/m, 'Button'))
  report.exportProbe = { tappedBackup: false, observedPicker: false, observedUiExportNotice: false }
  if (expectSaf) {
    tap(await backupButton())
    report.exportProbe.tappedBackup = true
    await waitFor('Android SAF Save button before cancel', () => pickerConfirmation(ui()))
    report.exportProbe.observedPicker = true
    shell('input keyevent BACK')
    await backupButton()
    assert.deepEqual(downloads(), before, 'Cancellation wrote a document')
    report.exportProbe.cancelledCleanly = true
  }
  tap(await backupButton())
  report.exportProbe.tappedBackup = true
  const filename = await waitFor('local exported workspace ZIP', () => {
    const nodes = ui()
    const save = pickerConfirmation(nodes)
    if (save) {
      report.exportProbe.observedPicker = true
      tap(save)
    }
    if (nodes.some(byLabel(/Exported .*\.zip|已生成 .*\.zip/))) {
      report.exportProbe.observedUiExportNotice = true
    }
    return (report.exportProbe.observedUiExportNotice || !expectSaf) &&
      [...downloads()].find((item) => item.endsWith('.zip') && !before.has(item))
  }, 15_000)
  const bytes = readDownload(filename)
  assert.equal(bytes.subarray(0, 2).toString(), 'PK')
  const files = unzipSync(bytes)
  for (const [name, bytes] of Object.entries(files)) {
    if (name.endsWith('.json')) {
      const content = codec.decode(bytes)
      for (const fixtureSecret of [mock.state.expectedChatKey, mock.state.expectedImageKey, mock.state.expectedMcpKey]) {
        assert.ok(!content.includes(fixtureSecret), 'A fixture credential was included in exported archive metadata')
      }
    }
  }
  return { filename, bytes }
}

const confirmWorkspacePreview = async (expectedSessions = undefined) => {
  await waitNode('workspace restore preview', byLabel(/Preview & Restore Workspace Backup|预览并恢复工作区备份/), 80_000)
  const restoreButton = byLabel(/Restore New Workspace Copy|打开为新工作区副本/, 'Button')
  tap(await waitNode('restore copy button', restoreButton))
  await sleep(800)
  for (let step = 0; step < 4; step++) {
    const confirm = ui().find(restoreButton)
    if (!confirm) { break }
    shell(confirm.focused === 'true' ? 'input keyevent ENTER' : 'input keyevent TAB')
    await sleep(200)
  }
  await waitFor('restore picker dismissed', () => !ui().some(restoreButton), 45_000)
  await waitNode('restored app content', byLabel(/New chat|新对话|AQA Paper Project/), 80_000)
  if (expectedSessions !== false) { return verifyRestoredWorkspace(expectedSessions) }
  return null
}

const archiveSessions = (bytes) => {
  const extensions = unzipSync(bytes)['extensions.json']
  return extensions ? JSON.parse(codec.decode(extensions)).fullData?.fullSessions : undefined
}

const restoreWorkspace = async (filename) => {
  tap(await scrollFind('import workspace', byLabel(/^(?:Upload|上传)\s*$|Import archive|导入备份/m, 'Button')))
  await pickDownload(filename)
  return confirmWorkspacePreview(archiveSessions(readDownload(filename)))
}

const verifyRestoredWorkspace = async (expectedSessions) => {
  const dataRoot = `/data/user/0/${app}`
  const copiedDb = tryShell(`su 0 sh -c 'ls -t ${dataRoot}/copy-*.sqlite3'`)
    .split(/\r?\n/).find((item) => /^\/data\/user\/0\/app\.professorchat\.client\/copy-[\da-f-]+\.sqlite3$/.test(item))
  assert.ok(copiedDb, 'The restored workspace database does not exist')
  const readSessions = (databasePath) => {
    const basename = path.basename(databasePath)
    for (const suffix of ['', '-wal']) {
      if (!tryShell(`su 0 test -f ${databasePath}${suffix} && echo yes`)) { continue }
      const bytes = execFileSync(adbExe, ['-s', serial, 'exec-out', 'su', '0', 'cat', `${databasePath}${suffix}`],
        { timeout: 30_000, maxBuffer: 64 * 1024 * 1024 })
      writeFileSync(path.join(temporary, basename + suffix), bytes)
    }
    const python = 'import json,sqlite3,sys; db=sqlite3.connect(sys.argv[1]); print(json.dumps([json.loads(r[0]) for r in db.execute("SELECT record FROM chat_sessions WHERE bucket=\'live\'")]))'
    const records = JSON.parse(execFileSync('python', ['-c', python, path.join(temporary, basename)], { encoding: 'utf8' }))
    return records.sort((a, b) => a.id.localeCompare(b.id))
  }
  const original = readSessions(`${dataRoot}/chat-workspace.sqlite3`)
  const restored = readSessions(copiedDb)
  const expected = expectedSessions ? [...expectedSessions].sort((a, b) => a.id.localeCompare(b.id)) : original
  assert.deepEqual(restored, expected, 'Restoring the archive altered the stored sessions')
  await openSettings()
  await openSettingsTab(/Storage & Backup|存储与备份/)
  const label = byLabel(/^(?:Current workspace|当前工作区)\s*$/m)
  const selector = (node) => node.clickable === 'true' && label(node)
  const control = ui().find(selector) ?? await scrollFind('workspace selector', selector, false)
  tap(control)
  await leafText(/Original workspace|原工作区/)
  const selected = await leafText(/Restored copy|恢复副本/)
  assert.ok(selected.checked === 'true' || selected.selected === 'true',
    'The restored workspace was listed but not selected')
  shell('input keyevent BACK')
  return { workspaceCopy: path.basename(copiedDb), restoredSessions: restored.length, originalWorkspaceSelectable: true }
}

const verifyInstalledCandidate = () => {
  const installedPath = shell(`pm path ${app}`).split(/\r?\n/)[0]?.replace(/^package:/, '')
  assert.match(installedPath ?? '', /^\/data\/app\//)
  assert.equal(shell(`su 0 sha256sum ${installedPath}`).split(/\s+/)[0], expectedSha.toLowerCase())
}

const physicalBackProbe = async () => {
  if (settingsOpened(ui()) || ui().some((node) => node.class?.endsWith('Dialog'))) {
    await closeModal()
  }
  await newChat()
  const reportStep = (step) => {
    const snapshot = ui()
    const state = {
      step,
      imeShown: tryShell('dumpsys input_method').includes('mInputShown=true'),
      focus: tryShell('dumpsys window | grep mCurrentFocus'),
      library: snapshot.some(byLabel(/^(?:Library|素材库)\s*$/m)),
      imageDialog: snapshot.some(byLabel(/Image Studio|图像工作室/, 'Dialog')),
      settingsDialog: settingsOpened(snapshot),
      chatEditor: snapshot.some((node) => node.package === app && editor(node)),
    }
    report.backTrace ??= []
    report.backTrace.push(state)
    persistReport()
    return state
  }
  await tapLabel(/^(?:Project assets|项目资料)\s*$/m)
  await leafText(/^(?:Library|素材库)\s*$/m)
  await tapLabel(/^(?:Image Studio|图像生成)\s*$/m, 'Button')
  await waitNode('image dialog header', byLabel(/Image Studio|图像工作室/, 'Dialog'))
  const before = reportStep('before-first-Back')
  assert.ok(before.imageDialog && !before.imeShown)
  shell('input keyevent BACK')
  await sleep(700)
  const immediate = reportStep('immediately-after-first-Back')
  assert.match(immediate.focus, /app\.professorchat\.client/, 'The first Back should close Image Studio inside the app')
  await waitFor('image closed and library remains', () => {
    const snapshot = ui()
    return snapshot.some(byLabel(/^(?:Library|素材库)\s*$/m)) &&
      !snapshot.some(byLabel(/Image Studio|图像工作室/, 'Dialog'))
  }, 12_000)
  const first = reportStep('after-first-Back')
  assert.match(first.focus, /app\.professorchat\.client/)
  assert.ok(first.library && !first.imeShown)
  shell('input keyevent BACK')
  await sleep(1100)
  const second = reportStep('after-second-Back')
  assert.match(second.focus, /app\.professorchat\.client/, 'The second physical Back left the app')
  assert.ok(second.chatEditor && !second.library && !second.imageDialog)

  await tapLabel(/^(?:Project assets|项目资料)\s*$/m)
  await leafText(/^(?:Library|素材库)\s*$/m)
  await tapLabel(/Switch model|切换模型/)
  await tapLabel(/Model settings…|模型与服务设置…/)
  await waitFor('settings modal visible', () => settingsOpened(ui()))
  const beforeSettings = reportStep('before-settings-Back')
  assert.ok(beforeSettings.settingsDialog && !beforeSettings.imeShown)
  shell('input keyevent BACK')
  await waitFor('settings closed and library remains', () => {
    const snapshot = ui()
    return snapshot.some(byLabel(/^(?:Library|素材库)\s*$/m)) && !settingsOpened(snapshot)
  }, 12_000)
  const settingsBack = reportStep('after-settings-Back')
  assert.match(settingsBack.focus, /app\.professorchat\.client/)
  assert.ok(settingsBack.library && !settingsBack.settingsDialog && !settingsBack.imeShown)
  shell('input keyevent BACK')
  await composer()
  const backToChat = reportStep('after-library-Back')
  assert.match(backToChat.focus, /app\.professorchat\.client/)
  assert.ok(backToChat.chatEditor && !backToChat.library && !backToChat.imeShown)

  shell('input keyevent BACK')
  await waitFor('system takes root Back', () =>
    !tryShell('dumpsys window | grep mCurrentFocus').includes(app))
  const third = reportStep('after-root-Back')
  assert.doesNotMatch(third.focus, /app\.professorchat\.client/, 'Root Back was swallowed')
  return { physicalBackSteps: report.backTrace.length }
}

try {
  if (probeExportOnly) {
    verifyInstalledCandidate()
    launch()
    if (backProbeOnly) {
      await beginCase('verifiedPhysicalAndroidBack', physicalBackProbe, true)
    } else if (verifyCopyOnly || confirmPreviewOnly) {
      await beginCase('confirmExistingRestorePreview', async () => {
        const filename = [...downloads()].find((item) => /^professor_chat_workspace-.*\.zip$/.test(item))
        assert.ok(filename, 'Expected workspace ZIP in Downloads')
        const bytes = readDownload(filename)
        const expectedSessions = archiveSessions(bytes)
        const copied = verifyCopyOnly
          ? await verifyRestoredWorkspace(expectedSessions) : await confirmWorkspacePreview(expectedSessions)
        return { bytes: bytes.length, exportedSha256: sha256(bytes), restoredInApp: true, ...copied }
      }, true)
    } else {
    await beginCase('existingWebViewExport', async () => {
      const { filename, bytes } = await exportWorkspace()
      const restored = roundTrip ? await restoreWorkspace(filename) : null
      return { bytes: bytes.length, exportedSha256: sha256(bytes), restoredInApp: roundTrip, ...restored }
    }, true)
    }
  } else {
  shell('wm size 720x1560')
  shell('wm density 320')
  tryShell('input keyevent WAKEUP')
  tryShell('wm dismiss-keyguard')
  shell('settings put global always_finish_activities 0')
  shell('settings put secure show_ime_with_hard_keyboard 1')
  adb('reverse', `tcp:${port}`, `tcp:${port}`)
  if (reuseInstallation) {
    verifyInstalledCandidate()
  } else {
    adb('install', '-r', '-g', apk)
    shell(`pm clear ${app}`)
    verifyInstalledCandidate()
  }
  tryShell(`pm grant ${app} android.permission.POST_NOTIFICATIONS`)
  adb('push', pdfFixture, `/sdcard/Download/${pdfName}`)
  adb('push', csvFixture, `/sdcard/Download/${csvName}`)
  tryShell(`am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file:///sdcard/Download/${pdfName}`)
  tryShell(`am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file:///sdcard/Download/${csvName}`)
  launch()
  dismissImmersiveTip(ui())
  report.device = {
    android: shell('getprop ro.build.version.release'),
    abi: shell('getprop ro.product.cpu.abi'),
    packageVersion: tryShell(`dumpsys package ${app} | grep versionName`).trim(),
    webview: tryShell('dumpsys webviewupdate').split(/\r?\n/).find((line) => line.includes('Current WebView package')),
  }
  await beginCase('localCredentialSetup', async () => {
    const imageOrToolOnly = selectedCases.size && [...selectedCases].every(
      (name) => name === 'imageGenerationAndEditing' || name === 'documentMcpAndRetrievedFile'
    )
    if (imageOrToolOnly) {
      if (settingsOpened(ui())) { await closeModal() }
      await composer()
      return { reusedChatState: true, chatServiceUnused: true }
    }
    if (reuseFixturePort && !useDirectFixture) {
      await composer()
      return { reusedPreviouslyVerifiedLoopback: true }
    }
    return arrangeCredential()
  }, true)

  await beginCase('chatAndThreeProtocols', async () => {
    const checks = [
      ['Messages', '/anthropic/v1/messages', /Model=deepseek-flash answered cleanly/],
      ['Chat Completions', '/chat/completions', /ChatCompletions reply/],
      ['Responses', '/responses', /Responses output verified/],
    ]
    for (const [protocol, endpoint, output] of checks) {
      if (protocol !== 'Messages') { await selectProtocol(protocol) }
      await chatPrompt(`AQA ${protocol} fixture`)
      await waitFor(endpoint, () => mock.state.requests.find((item) => item.path === endpoint))
      await leafText(output)
      report.protocols ??= {}
      report.protocols[protocol] = { endpoint, displayedReply: true }
      persistReport()
    }
    await selectProtocol('Messages')
    return { protocols: checks.map(([name]) => name) }
  })

  await beginCase('presetsAndCrossModelRerun', async () => {
    await selectProtocol('Messages')
    await newChat()
    const before = mock.state.requests.length
    await tapLabel(/Quick prompts|快捷提问/)
    await tapLabel(/Insert into draft|填入草稿/, 'Button')
    const draft = await composer()
    assert.match(draft.label, /research|论文|研究|对比|审稿|润色/i)
    assert.equal(mock.state.requests.length, before, 'Selecting a preset sent a request')
    report.promptPresetInsertedWithoutSending = true
    persistReport()
    await sendDraft()
    await leafText(/Model=deepseek-flash answered cleanly/)
    const rerun = await scrollFind('cross-model rerun', byLabel(/Rerun with another model|用另一模型重答/, 'Button'))
    tap(rerun)
    await tapLabel(/^deepseek-v4-pro\s*$/m, 'Button')
    await leafText(/Model=deepseek-v4-pro answered cleanly/)
    const turns = mock.state.requests.filter((entry) => entry.path === '/anthropic/v1/messages').slice(-2)
    assert.equal(turns[0].body.model, 'deepseek-flash')
    assert.equal(turns[1].body.model, 'deepseek-v4-pro')
    const questions = turns.map(({ body }) => body.messages.findLast(({ role }) => role === 'user').content)
    assert.deepEqual(questions[0], questions[1])
    const models = turns.map(({ body }) => body.model)
    report.crossModelReplies = { models, reusedQuestion: true }
    persistReport()

    tap(await scrollFind('save sent question as prompt', byLabel(/Save as prompt|存为预设/, 'Button'), false))
    await waitNode('new prompt dialog', byLabel(/New prompt|新建预设/, 'Dialog'))
    await enter(await waitFor('prompt name editor', () => modalEditors()[0]), 'AQA Saved Prompt')
    await tapLabel(/^(?:Save|保存)\s*$/m, 'Button')

    const promptRowAction = async (promptName, action) => {
      for (let step = 0; step < 7; step++) {
        const nodes = ui()
        const row = nodes.findIndex(byLabel(new RegExp(`^${promptName}\\s*$`, 'm')))
        const button = row >= 0 ? nodes.slice(row + 1, row + 8).find(byLabel(action, 'Button')) : null
        if (button) { tap(button); return }
        scroll()
      }
      throw Error(`Prompt row action unavailable: ${promptName}`)
    }

    await tapLabel(/Quick prompts|快捷提问/)
    await promptRowAction('AQA Saved Prompt', /Duplicate|复制/)
    await waitNode('duplicate prompt editor', byLabel(/New prompt|新建预设/, 'Dialog'))
    await enter(await waitFor('duplicate name editor', () => modalEditors()[0]), 'AQA Edited Copy')
    await enter(await waitFor('duplicate content editor', () => modalEditors()[1]), 'Fixture edited prompt text')
    await tapLabel(/^(?:Save|保存)\s*$/m, 'Button')
    const beforeInsert = mock.state.requests.length
    await promptRowAction('AQA Edited Copy', /Insert into draft|填入草稿/)
    assert.match((await composer()).label, /Fixture edited prompt text/)
    assert.equal(mock.state.requests.length, beforeInsert)
    return { models, reusedQuestion: true, copiedAndEditedPresetInsertedWithoutSending: true }
  })

  await beginCase('hardwareBackNestedLayers', async () => {
    hideKeyboard()
    const library = /^(?:Library|素材库)\s*$/m
    const openLibrary = () => tapLabel(/^(?:Project assets|项目资料)\s*$/m)
    await openLibrary()
    await leafText(library)
    await tapLabel(/^(?:Image Studio|图像生成)\s*$/m, 'Button')
    await leafText(/Image Studio|图像工作室/)
    shell('input keyevent BACK')
    await leafText(library)
    assert.ok(!ui().some((node) => node.class?.endsWith('Dialog')))
    shell('input keyevent BACK')
    await composer()

    await openLibrary()
    await leafText(library)
    await tapLabel(/Switch model|切换模型/)
    await tapLabel(/Model settings…|模型与服务设置…/)
    await waitFor('settings modal visible', () => settingsOpened(ui()))
    shell('input keyevent BACK')
    await leafText(library)
    assert.ok(!settingsOpened(ui()))
    shell('input keyevent BACK')
    await composer()
    assert.match(tryShell('dumpsys window | grep mCurrentFocus'), /app\.professorchat\.client/)
    return { roundTrips: ['library-image', 'library-settings'] }
  })

  await beginCase('projectAndPdfPageTwo', async () => {
    await selectProtocol('Messages')
    if (projectFixtureTsc) {
      adb('push', await createProjectArchive(), `/sdcard/Download/${projectFixtureName}`)
      tryShell(`am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file:///sdcard/Download/${projectFixtureName}`)
      await openSettings()
      await openSettingsTab(/Storage & Backup|存储与备份/)
      tap(await scrollFind('import prepared project fixture', byLabel(/^(?:Upload|上传)\s*$/m, 'Button')))
      await pickDownload(projectFixtureName)
      await confirmWorkspacePreview(false)
      await waitNode('imported paper project after reload', byLabel(/AQA Paper Project/), 80_000)
      report.projectSource = 'workspace-fixture-import'
    }
    await createProject('AQA Paper Project')
    if (!projectFixtureTsc) {
      const importBtn = await scrollFind('project import', byLabel(/Import files|导入本地论文/, 'Button'), false)
      tap(importBtn)
      await pickDownload(pdfName)
      report.projectSource = 'native-project-file-picker'
    }
    const asset = await scrollFind(pdfName, byLabel(/ProfessorChat-AQA-two-pages\.pdf/))
    tap(asset)
    await leafText(/AQA FIRST PAGE/)
    await closeModal()
    if (!projectFixtureTsc) {
      tap(await scrollFind('project CSV import', byLabel(/Import files|导入本地论文/, 'Button'), false))
      await pickDownload(csvName)
      await scrollFind(csvName, byLabel(/ProfessorChat-AQA-cells\.csv/))
    }
    tap(await scrollFind('project new chat', byLabel(/New project chat|新建项目对话/, 'Button'), false))
    await chatPrompt('AQA cite my second page')
    await leafText(/Measured improvement: 47 percent/)
    const cited = pdfRequests.at(-1)
    assert.ok(cited?.label)
    const citation = await waitNode('page two citation link', byLabel(/P\d+.*p\.2|^P\d+\s*$/m))
    tap(citation)
    await leafText(/AQA SECOND PAGE energy improved by 47 percent/)
    const pageReader = await scrollFind('read page text', byLabel(/Read page text|阅读该页文字/, 'Button'))
    tap(pageReader)
    await leafText(/AQA SECOND PAGE energy improved by 47 percent/)
    assert.ok(!ui().some(byLabel(/AQA FIRST PAGE control group/)))
    if (expectSaf) {
      const original = await saveDownload('.pdf', Buffer.from(pdf), () =>
        tapLabel(/Export original|导出原件/, 'Button'))
      assert.equal(sha256(original), sha256(Buffer.from(pdf)), 'Saved original PDF bytes changed')
    }
    await closeModal()
    await createProject('AQA Separate Project')
    tap(await scrollFind('second project new chat', byLabel(/New project chat|新建项目对话/, 'Button'), false))
    await chatPrompt('AQA other project isolation')
    const other = await waitFor('separate project model request', () => mock.state.requests.findLast(
      ({ path: endpoint, body }) => endpoint === '/anthropic/v1/messages' && JSON.stringify(body).includes('AQA other project isolation')
    ))
    assert.doesNotMatch(other.body.system, /AQA (FIRST|SECOND) PAGE/)
    return { page: 2, label: cited.label, originalSha256: sha256(Buffer.from(pdf)), projectIsolation: true }
  })

  await beginCase('imageGenerationAndEditing', async () => {
    if (!useConfiguredImage) {
      await openSettings()
      await openSettingsTab(/模型与服务|Models & API/)
      await enter(await uiEditor(/Image service URL|图像服务地址/), baseUrl)
      hideKeyboard()
      await enter(await uiEditor(/^Image model|图像模型/), 'img-pro-1')
      hideKeyboard()
      await enter(await uiEditor(/Image service API key|图像服务 API Key/i), mock.state.expectedImageKey, false)
      hideKeyboard()
      const edit = await scrollFind('edit capability', byLabel(/Edit reference images|支持参考图修改/, 'CheckBox'), false)
      if (edit.checked !== 'true') { tap(edit) }
      tap(await scrollFind('save image config', byLabel(/Save image service|保存图像服务/, 'Button')))
      await leafText(/Image service configuration saved|图像服务配置已保存/)
      await closeModal()
    }
    await newChat()
    await openTools(/^(?:Image Studio|图像工作室)\s*$/m)
    const prompt = await imagePrompt()
    report.imagePromptDiscovered = { accessibleLabel: prompt.label.trim(), modalEditor: true }
    persistReport()
    await enter(prompt, 'AQA image original')
    hideKeyboard()
    await tapLabel(/^(?:Generate image|生成图片)\s*$/m, 'Button')
    const request = await waitFor('mock received image generation request', () =>
      mock.state.requests.find(({ path: endpoint }) => endpoint === '/images/generations'), 60_000)
    report.imageTransport = {
      generationArrived: true,
      generationFixtureCredentialMatched: Boolean(request.headers.authorization?.includes(mock.state.expectedImageKey)),
    }
    persistReport()
    assert.ok(request.headers.authorization?.includes(mock.state.expectedImageKey), 'Image credential does not match the current fixture')
    await waitFor('mock received authorized image generation', () => mock.state.imageGenCalls > 0)
    await leafText(/Generated image|生成结果/)
    await closeModal()
    await leafText(/Generated image|生成结果/)
    tap(await scrollFind('edit original', byLabel(/Edit this image|基于此图修改/, 'Button')))
    await enter(await imagePrompt(), 'AQA make it green')
    hideKeyboard()
    await tapLabel(/^(?:Edit this image|基于此图修改)\s*$/m, 'Button')
    const editRequest = await waitFor('mock received image edit request', () =>
      mock.state.requests.find(({ path: endpoint }) => endpoint === '/images/edits'), 60_000)
    report.imageTransport.editArrived = true
    report.imageTransport.editFixtureCredentialMatched =
      Boolean(editRequest.headers.authorization?.includes(mock.state.expectedImageKey))
    persistReport()
    assert.ok(report.imageTransport.editFixtureCredentialMatched, 'Image edit credential does not match the fixture')
    await waitFor('mock received authorized image edit', () => mock.state.imageEditCalls > 0)
    await leafText(/Original reference|参考原图/)
    await closeModal()
    await leafText(/Original reference|参考原图/)
    if (expectSaf) {
      const originalPng = makeSolidPng(20, 180, 90)
      const png = await saveDownload('.png', originalPng, async () => {
        const action = await waitFor('save image result', () =>
          ui().filter(byLabel(/Save to device|保存到本机/, 'Button')).at(-1))
        tap(action)
      })
      assert.equal(sha256(png), sha256(originalPng), 'Saved edited PNG bytes changed')
    }
    return { generation: mock.state.imageGenCalls, edit: mock.state.imageEditCalls }
  })

  await beginCase('documentMcpAndRetrievedFile', async () => {
    await openSettings()
    await openSettingsTab(/联网与语音|Web & Voice/)
    await enter(await uiEditor(/MCP server URL|MCP 服务 URL/), `${baseUrl}/mcp`)
    hideKeyboard()
    await enter(await uiEditor(/MCP service API key|MCP 服务密钥/i), mock.state.expectedMcpKey, false)
    hideKeyboard()
    tap(await scrollFind('save tool config', byLabel(/Save tool services|保存工具服务/, 'Button')))
    await closeModal()
    await openDrawer()
    await tapLabel(/^AQA Paper Project (?:settings|项目设置)\s*$/m, 'Button')
    tap(await scrollFind('paper project chat', byLabel(/New project chat|新建项目对话/, 'Button'), false))
    await openTools(/Docs & MCP tools|文档与 MCP 工具/)
    await tapLabel(/Connect MCP|连接 MCP/)
    await leafText(/MockDocMCP/)
    await tapLabel(/Select project \/ session asset|选择项目\/会话原件/)
    await tapLabel(/ProfessorChat-AQA-cells\.csv/)
    await enter(await uiEditor(/^(?:Value|New value|新值)\s*$/m), '42')
    hideKeyboard()
    tap(await scrollFind('spreadsheet edit', byLabel(/Edit spreadsheet|修改表格/, 'Button')))
    await waitFor('MCP document edit retry', () =>
      mock.state.requests.filter(({ body }) => body?.method === 'tools/call' && body.params?.name === 'document.edit').length >= 2
    )
    tap(await scrollFind('view edited sheet', byLabel(/View result.*edited\.csv|查看产物.*edited\.csv/)))
    await leafText(/updated,42/)
    await closeModal()
    await openTools(/Docs & MCP tools|文档与 MCP 工具/)
    await tapLabel(/Select project \/ session asset|选择项目\/会话原件/)
    await tapLabel(/ProfessorChat-AQA-two-pages\.pdf/)
    await tapLabel(/Target format|目标格式/)
    await tapLabel(/^markdown\s*$/im)
    tap(await scrollFind('document conversion', byLabel(/Convert format|格式转换/, 'Button')))
    await waitFor('MCP format conversion', () => mock.state.requests.find(
      ({ body }) => body?.method === 'tools/call' && body.params?.name === 'document.convert'
    ))
    tap(await scrollFind('view converted document', byLabel(/View result.*two-pages\.md|查看产物.*two-pages\.md/)))
    await leafText(/Derived cleanly from source/)
    const retries = [...mock.state.mcpCallAttempts.values()]
    assert.ok(retries.includes(2), 'The first edit failure did not retry under the journal idempotency key')
    assert.ok([...mock.state.mcpExecutedKeys.values()].every((count) => count === 1))
    await closeModal()
    return { completedCalls: [...mock.state.mcpExecutedKeys.values()].reduce((sum, count) => sum + count, 0) }
  })

  await beginCase('workspaceBackupRestore', async () => {
    const { filename, bytes } = await exportWorkspace()
    const restored = await restoreWorkspace(filename)
    return { exportedSha256: sha256(bytes), bytes: bytes.length, ...restored }
  })
  }
} finally {
  persistReport()
  if (!probeExportOnly) {
    try { adb('reverse', '--remove', `tcp:${port}`) } catch {}
  }
  tryShell(`rm -f ${xmlPath}`)
  server.close()
  await mock.close()
  if (path.dirname(path.resolve(temporary)) === path.resolve(os.tmpdir()) &&
      path.basename(temporary).startsWith('professor-chat-android-business-')) {
    rmSync(temporary, { recursive: true, force: true })
  }
}
