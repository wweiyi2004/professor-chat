import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { rspack } from '@rspack/core'
import { createConfig } from '../rspack.config.ts'
import { makeSolidPng } from './fixtures/mock_suite.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const sandbox = await mkdtemp(join(tmpdir(), 'professor-chat-image-chart-'))
const dist = join(sandbox, 'dist')
const entry = join(sandbox, 'entry.tsx')
const projectImport = (path) => JSON.stringify(join(root, 'src', path).replaceAll('\\', '/'))
const program = String.raw`
import { createRoot } from 'react-dom/client'
import PROJECT_IMPORT('app/theme.css')
import { App } from PROJECT_IMPORT('app/App.tsx')
import { initChat, selectSession, useChatStore } from PROJECT_IMPORT('services/chat/store.ts')
import { exportWorkspaceBackup, inspectWorkspaceBackup, restoreWorkspaceFromPreview } from PROJECT_IMPORT('services/chat/backup.ts')
import { useImageService, saveImageService } from PROJECT_IMPORT('services/image/config.ts')
import { useSettings } from PROJECT_IMPORT('services/settings.ts')
import { createWorkspaceProject, importWorkspaceAsset, useProjectWorkspace } from PROJECT_IMPORT('services/project/workspace.ts')
import { usePromptPresets } from PROJECT_IMPORT('components/chatInput/presetStorage.ts')
import { openLibraryPage } from PROJECT_IMPORT('components/modals/workspaceModalsState.ts')

const assert = (ok, message) => { if (!ok) throw Error(message) }
const wait = (ms = 25) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(probe, label) {
  for (let attempts = 0; attempts < 100; attempts++) {
    const result = probe()
    if (result) return result
    await wait()
  }
  throw Error(label + '\n' + document.body.innerText)
}
const exactButton = (label, within = document) => [...within.querySelectorAll('button')].find(
  (button) => button.textContent.trim() === label || button.getAttribute('aria-label') === label
)
const click = async (label, within = document) => {
  const button = await until(() => exactButton(label, within), 'Missing button ' + label)
  assert(!button.disabled, 'Unexpected disabled button ' + label)
  button.click()
  await wait(60)
}
const value = (element, content) => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value').set.call(element, content)
  element.dispatchEvent(new Event(element.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
}
const current = () => {
  const state = useChatStore.getState()
  return state.activeId ? state.sessionCache[state.activeId] : null
}
const figures = () => Array.from(document.querySelectorAll('figure img')).filter((img) => img.complete && img.naturalWidth)
const currentDialog = () => document.querySelector('[role=dialog]')
const close = async () => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await until(() => !currentDialog(), 'Dialog did not close')
}
const chartAsset = () => useProjectWorkspace.getState().assets.find(asset => asset.derivation?.kind === 'data-chart')

async function check() {
  localStorage.setItem('chat-demo:api-key', 'test-credential')
  useSettings.setState({
    locale: 'en-US', credentialConfigured: true, credentialReady: true,
    apiBaseUrl: location.origin, apiProtocol: 'messages',
  })
  if (!useImageService.getState().config) {
    saveImageService({ baseUrl: location.origin, model: 'fixture-illustration', canGenerate: true, canEdit: true })
  }
  createRoot(document.querySelector('#root')).render(<App />)
  await initChat()
  useSettings.setState({ credentialConfigured: true, credentialReady: true })
  const stage = sessionStorage.getItem('image-check-stage')
  if (stage) {
    selectSession(sessionStorage.getItem('image-check-session'))
    await until(() => figures().length >= 3, 'Pictures did not survive restart or archive restoration')
    assert(current().messages.filter((message) => message.generatedImageId).length === 2, 'Generated links missing')
    assert(current().messages.filter((message) => message.role === 'assistant' && message.model).length === 2, 'Chat branches missing')
    assert(usePromptPresets.getState().presets.some((preset) => preset.name === 'Research custom'), 'Custom preset missing')
    assert(chartAsset()?.sourceAssetId, 'Restored chart provenance missing')
    if (stage === 'reload') {
      const archive = await exportWorkspaceBackup()
      const preview = await inspectWorkspaceBackup(archive.blob)
      assert(preview.snapshot.images.length === 2, 'Backup lost image recipes')
      const edited = preview.snapshot.images.find((image) => image.recipe.operation === 'edit')
      assert(edited?.recipe.sourceAssetId && edited.recipe.model === 'fixture-illustration', 'Backup lost original link or model')
      sessionStorage.setItem('image-check-stage', 'restored')
      await restoreWorkspaceFromPreview(preview)
      return
    }
    openLibraryPage()
    await click('View chart')
    await until(() => currentDialog().querySelector('img')?.naturalWidth === 960, 'Restored plot PNG unreadable')
    assert(exactButton('Source data · readings.csv', currentDialog()), 'Chart cannot retrieve original')
    await close()
    await click('Back to chat')
    await click('Edit this image')
    const restoredStudio = await until(currentDialog, 'Restored image could not be edited')
    assert(restoredStudio.querySelector('[aria-label="Reference image"]').value, 'Restored source was not preselected')
    const restoredTemplates = restoredStudio.querySelector('[aria-label="Image prompt preset"]')
    value(restoredTemplates, Array.from(restoredTemplates.options).find((option) => option.textContent === 'Research custom').value)
    await wait(60)
    assert(restoredStudio.querySelector('textarea').value.includes('paper concept illustration'), 'Custom preset did not load after restore')
    value(restoredStudio.querySelector('textarea'), 'Edit the restored original.')
    await wait(60)
    await click('Edit this image', restoredStudio)
    await until(() => current()?.messages.filter((message) => message.generatedImageId).length === 3,
      'Restored original could not serve as an edit reference')
    document.body.dataset.check = 'passed'
    return
  }

  await click('Settings')
  await click('Appearance')
  await click('Code font')
  await until(() => [...document.querySelectorAll('[role=option]')].find((option) => option.textContent.trim() === 'IBM Plex Mono'),
    'The bundled code font is unavailable in Appearance').then((option) => option.click())
  const fonts = await document.fonts.load('400 14px "IBM Plex Mono Latin"', 'const fixture = 1;')
  assert(fonts.length === 1 && fonts[0].status === 'loaded', 'Bundled IBM Plex Mono face did not load')
  assert(getComputedStyle(document.documentElement).getPropertyValue('--font-mono').includes('IBM Plex Mono Latin'),
    'Selecting IBM Plex Mono did not apply it to code')
  const plexResource = performance.getEntriesByType('resource').find((entry) => /IBMPlexMono-Regular-Latin1.*\.woff2/.test(entry.name))
  assert(plexResource && (await (await fetch(plexResource.name)).arrayBuffer()).byteLength === 17544,
    'Bundled font resource is missing or changed')
  await close()

  const project = await createWorkspaceProject({ name: 'Chart and image fixtures', defaultInstruction: 'Frozen fixture instruction' })
  await importWorkspaceAsset({
    projectId: project.id, name: 'readings.csv', mimeType: 'text/csv',
    bytes: new TextEncoder().encode('Time (s),Voltage (mV)\n0,12\n2.5,15\n5,18\n'),
  })
  openLibraryPage()
  await click('Plot these data')
  await until(() => currentDialog().querySelector('canvas')?.width === 960, 'Plot preview did not render')
  assert(currentDialog().querySelector('table').textContent.includes('2.5'), 'Data rows not verifiable')
  await click('Save to project library', currentDialog())
  await until(chartAsset, 'Chart did not save')
  await close()
  await click('Back to chat')

  // Only the configuration and the fixture are installed programmatically. Interactions use product controls.
  await click('Outline, export & tools')
  const imageStudio = await until(() => [...document.querySelectorAll('[role=menuitem]')]
    .find((item) => item.textContent.trim() === 'Image Studio'), 'Image Studio menu item missing')
  imageStudio.click()
  await until(currentDialog, 'Image Studio did not open')
  let dialog = currentDialog()
  value(dialog.querySelector('textarea'), 'Simulate a failed first generation')
  await wait(60)
  await click('Generate image', dialog)
  await until(() => dialog.querySelector('[role=alert]')?.textContent.includes('HTTP 500'),
    'Failed first generation did not show its error')
  assert(!current() && useChatStore.getState().sessions.length === 0, 'Failed first generation left an empty conversation')
  const preset = [...dialog.querySelectorAll('select')].find((item) => item.getAttribute('aria-label') === 'Image prompt preset')
  value(preset, 'concept')
  await wait(60)
  assert(dialog.querySelector('textarea').value.includes('paper concept illustration'), 'Built-in image preset did not fill prompt')
  value(dialog.querySelector('input[aria-label="New preset name"]'), 'Research custom')
  await wait(60)
  await click('Save as preset', dialog)
  await click('Generate image', dialog)
  await until(() => current()?.messages.some((message) => message.generatedImageId) && figures().length, 'Image did not become a chat turn')
  await close()
  await click('Edit this image')
  dialog = await until(currentDialog, 'The edit dialog did not open')
  assert(dialog.querySelector('[aria-label="Reference image"]').value, 'Contextual edit did not preselect the original')
  value(dialog.querySelector('textarea'), 'Make this figure green.')
  await wait(60)
  await click('Edit this image', dialog)
  await until(() => current()?.messages.filter((message) => message.generatedImageId).length === 2, 'Edited image did not appear in chat')
  await close()
  await until(() => figures().length === 3, 'Original/edited figures missing from chat')
  useImageService.setState({ config: { ...useImageService.getState().config, canEdit: false } })
  await wait(100)
  assert(!exactButton('Edit this image'), 'Generate-only service still shows an edit entry')
  useImageService.setState({ config: { ...useImageService.getState().config, canEdit: true } })
  const input = document.querySelector('textarea[aria-label="Message input"]')
  value(input, 'Discuss the chart and image')
  await wait(60)
  await click('Send')
  await until(() => current()?.messages.some((m) => m.blocks?.some((b) => b.text === 'Model A fixture')), 'Model A chat did not arrive')
  const lastReply = [...document.querySelectorAll('[data-message-id]')].at(-1)
  await click('Answer actions', lastReply)
  await click('Rerun with another model', currentDialog())
  await click(location.hostname + ' · deepseek-v4-pro · API', currentDialog())
  await until(() => current()?.messages.some((m) => m.blocks?.some((b) => b.text === 'Model B fixture')), 'Model B rerun did not arrive')
  const replies = current().messages.filter((message) => message.model)
  assert(replies.length === 2 && replies[0].parentId === replies[1].parentId, 'Rerun did not preserve sibling branches')
  assert(replies[1].systemInstruction === 'Frozen fixture instruction', 'Rerun lost the original instruction')
  await until(() => current()?.messages.filter((message) => message.model).every((reply) =>
    reply.usage?.input_tokens === 7 && reply.usage?.cache_read_input_tokens === 2 && reply.usage?.output_tokens === 9
  ), 'Partial Messages counters were not merged in the real conversation')
  await click('Previous version')
  await until(() => document.body.innerText.includes('Model A fixture') && !document.body.innerText.includes('Model B fixture'),
    'Switching to the prior branch did not show model A')
  await click('Next version')
  await until(() => document.body.innerText.includes('Model B fixture') && !document.body.innerText.includes('Model A fixture'),
    'Switching to the new branch did not show model B')
  sessionStorage.setItem('image-check-session', current().id)
  sessionStorage.setItem('image-check-stage', 'reload')
  location.reload()
}

check().catch((error) => {
  document.body.dataset.check = 'failed'
  document.body.append(document.createTextNode(error.stack ?? String(error)))
})
`
await writeFile(entry, program.replaceAll(/PROJECT_IMPORT\('([^']+)'\)/g, (_, name) => projectImport(name)))
const fetchShim = join(sandbox, 'preview-fetch.js')
await writeFile(fetchShim, 'export const fetch = (...args) => globalThis.fetch(...args)')
const imageCalls = []
let imageFailures = 0
const chatCalls = []
const mockReply = (model) => [
  { type: 'message_start', message: { id: 'edge-fixture', model, usage: { input_tokens: 7, cache_read_input_tokens: 2 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: model === 'deepseek-v4-pro' ? 'Model B fixture' : 'Model A fixture' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 9 } },
  { type: 'message_stop' },
].map((event) => 'data: ' + JSON.stringify(event) + '\n\n').join('')
const base = createConfig()
const compiler = rspack({
  ...base,
  context: root,
  entry,
  output: { ...base.output, path: dist, clean: false },
  resolve: {
    ...base.resolve,
    alias: { '@tauri-apps/plugin-http': fetchShim },
    modules: [join(root, 'node_modules'), 'node_modules'],
  },
})
let server
let child
let socket
try {
  await new Promise((resolve, reject) => {
    compiler.run((error, stats) => {
      if (error || stats?.hasErrors()) {
        reject(error ?? Error(stats.toString({ all: false, errors: true })))
      } else {
        resolve()
      }
    })
  })
  server = createServer(async (request, response) => {
    const name = new URL(request.url, 'http://127.0.0.1').pathname
    if (request.method === 'POST') {
      const parts = []
      for await (const chunk of request) {parts.push(chunk)}
      const body = Buffer.concat(parts)
      if (name === '/images/generations' || name === '/images/edits') {
        const edit = name === '/images/edits'
        const recipe = edit ? body.toString('latin1') : JSON.parse(body.toString())
        if (!edit && recipe.prompt === 'Simulate a failed first generation') {
          imageFailures += 1
          response.writeHead(500, { 'Content-Type': 'application/json' }).end('{}')
          return
        }
        imageCalls.push({ edit, body: recipe })
        const png = edit ? makeSolidPng(20, 180, 90) : makeSolidPng(30, 110, 240)
        response.writeHead(200, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }))
        return
      }
      if (name === '/anthropic/v1/messages' || name === '/v1/messages') {
        const parsed = JSON.parse(body.toString())
        chatCalls.push(parsed)
        response.writeHead(200, { 'Content-Type': 'text/event-stream' })
        response.end(mockReply(parsed.model))
        return
      }
    }
    const testFile = join(dist, name === '/' ? 'index.html' : name)
    try {
      response.setHeader('Content-Type', name.endsWith('.js') ? 'text/javascript' :
        name.endsWith('.css') ? 'text/css' : name.endsWith('.woff2') ? 'font/woff2' : 'text/html')
      response.end(await readFile(testFile))
    } catch {
      response.writeHead(404).end()
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const browser = process.env.IMAGE_QA_BROWSER ?? process.env.REFERENCE_BROWSER ??
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
  const profile = join(sandbox, 'profile')
  const testUrl = `http://127.0.0.1:${server.address().port}/`
  child = spawn(browser, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0',
    '--window-size=1280,960',
    `--user-data-dir=${profile}`, testUrl,
  ], { windowsHide: true, stdio: 'ignore' })
  const waitFor = async (probe) => {
    for (let attempt = 0; attempt < 150; attempt++) {
      const result = await probe()
      if (result) {return result}
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    throw Error('Browser did not finish the image/chart test within 15 seconds')
  }
  const target = await waitFor(async () => {
    try {
      const [debugPort] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')
      const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json()
      return targets.find((target) => target.url === testUrl)
    } catch {
      return undefined
    }
  })
  socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  let id = 0
  let scriptError
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data)
    if (message.method === 'Runtime.exceptionThrown') {
      scriptError = message.params.exceptionDetails.exception?.description
    }
  })
  socket.send(JSON.stringify({ id: ++id, method: 'Runtime.enable' }))
  const evaluate = (expression) => new Promise((resolve) => {
    const queryId = ++id
    const handle = (event) => {
      const message = JSON.parse(event.data)
      if (message.id === queryId) {
        socket.removeEventListener('message', handle)
        resolve(message.result?.result?.value)
      }
    }
    socket.addEventListener('message', handle)
    socket.send(JSON.stringify({ id: queryId, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }))
  })
  const result = await waitFor(async () => {
    if (scriptError) {throw Error(scriptError)}
    return await evaluate('document.body.dataset.check')
  })
  assert.equal(result, 'passed', await evaluate('document.body.innerText'))
  assert.deepEqual(imageCalls.map(({ edit }) => edit), [false, true, true])
  assert.equal(imageFailures, 1)
  assert.equal(imageCalls[0].body.model, 'fixture-illustration')
  assert.match(imageCalls[1].body, /Make this figure green/)
  assert.match(imageCalls[2].body, /Edit the restored original/)
  assert.deepEqual(chatCalls.map(({ model }) => model), ['deepseek-flash', 'deepseek-v4-pro'])
  assert.ok(chatCalls.every(({ system }) => system.includes('Frozen fixture instruction')))
  const evidence = join(root, 'output/coverage/windows/browser-evidence.json')
  await mkdir(dirname(evidence), { recursive: true })
  await writeFile(evidence, JSON.stringify({
    browser: await evaluate('navigator.userAgent'),
    transport: 'Same-origin local HTTP fixture substituted for the browser preview transport only',
    figures: { generated: 1, edited: 2, secondEditUsedRestoredSource: true },
    failedGenerationLeftNoEmptySession: true,
    branchModels: chatCalls.map(({ model }) => model),
    mergedMessagesCounters: true,
    bundledIbmPlexMonoBytes: 17544,
    builtInAndCustomPresetAfterRestore: true,
    plotWithSourceAfterRestore: true,
    storage: 'Isolated browser IndexedDB and v2 workspace file',
  }, null, 2) + '\n')
  console.log('Edge browser fixture passed. Image preset, generation, edit, project plot, offline reload, archive restoration and cross-model branches.')
} finally {
  socket?.close()
  if (child?.pid) {
    await new Promise((resolve) => {
      child.once('close', resolve)
      child.kill()
    })
  }
  server?.close()
  await new Promise((resolve) => compiler.close(resolve))
  const isolated = await realpath(sandbox)
  assert.equal(dirname(isolated), await realpath(tmpdir()))
  await rm(isolated, { recursive: true, force: true, maxRetries: 10 })
}
