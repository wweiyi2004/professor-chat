import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { unzipSync } from 'fflate'
import { startMockSuite } from './fixtures/mock_suite.mjs'

const [serial, apk, expected, reportFile] = process.argv.slice(2)
assert.match(serial ?? '', /^emulator-55\d{2}$/)
assert.match(expected ?? '', /^[0-9a-f]{64}$/)
assert.ok(apk && reportFile && !existsSync(reportFile))
const app = 'app.professorchat.client'
const sdk = process.env.ANDROID_HOME ?? path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk')
const adbExe = path.join(sdk, 'platform-tools', 'adb.exe')
const adb = (...args) => execFileSync(adbExe, ['-s', serial, ...args],
  { encoding: 'utf8', timeout: 30_000 }).trim()
const shell = (command) => adb('shell', command)
assert.equal(createHash('sha256').update(readFileSync(apk)).digest('hex'), expected)
const emulatorArgs = execFileSync('powershell.exe', ['-NoProfile', '-Command',
  `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match '(?:^|\\s)-port\\s+${serial.slice(9)}(?:\\s|$)' } | Select-Object -ExpandProperty CommandLine`,
], { encoding: 'utf8' })
assert.match(emulatorArgs, /(?:^|\s)-read-only(?:\s|$)/)
assert.match(emulatorArgs, /(?:^|\s)-no-snapshot-save(?:\s|$)/)
const installed = shell(`pm path ${app}`).split(/\r?\n/)[0].replace(/^package:/, '')
assert.match(installed, /^\/data\/app\//)
assert.equal(shell(`su 0 sha256sum ${installed}`).split(/\s+/)[0], expected)

const report = { candidate: path.basename(apk), sha256: expected, serial,
  method: 'CDP in the signed app’s actual Android WebView; native HTTP and SQLite', cases: {} }
const save = () => {
  mkdirSync(path.dirname(reportFile), { recursive: true })
  writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n')
}
const chosen = new Set((process.env.PC_AQA_CDP_CASES ?? '').split(',').filter(Boolean))
const want = (name) => !chosen.size || chosen.has(name)
const until = async (label, test, timeout = 20_000) => {
  for (const end = Date.now() + timeout; Date.now() < end; ) {
    try { const value = await test(); if (value) { return value } } catch (error) {
      if (!String(error).includes('Cannot find context')) { throw error }
    }
    await sleep(100)
  }
  throw Error(label)
}

class Cdp {
  constructor(socket) {
    this.socket = socket
    this.next = 0
    this.pending = new Map()
    socket.addEventListener('message', ({ data }) => {
      const incoming = JSON.parse(data)
      const request = this.pending.get(incoming.id)
      if (!request) { return }
      this.pending.delete(incoming.id)
      clearTimeout(request.timer)
      if (incoming.error) { request.reject(Error(incoming.error.message)) }
      else { request.resolve(incoming.result) }
    })
  }
  request(method, params) {
    const id = ++this.next
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(Error('CDP call timed out: ' + method))
      }, 20_000)
      this.pending.set(id, { resolve, reject, timer })
      this.socket.send(JSON.stringify({ id, method, params }))
    })
  }
  async evaluate(expression) {
    const response = await this.request('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (response.exceptionDetails) { throw Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text) }
    return response.result?.value
  }
}

const setupActions = `
window.aqa = {
  label(el) {
    return [el.textContent, el.getAttribute('aria-label'), el.getAttribute('title')].filter(Boolean).join(' ').trim()
  },
  visible(el) {
    return Boolean(el && !el.closest('[inert]') && el.getClientRects().length &&
      getComputedStyle(el).visibility !== 'hidden')
  },
  find(pattern, css = 'button, [role=menuitem]', parent = document) {
    const indexed = Array.from(parent.querySelectorAll(css))
    return indexed.find((el) => this.visible(el) && !el.disabled && new RegExp(pattern, 'i').test(this.label(el)))
  },
  click(pattern, css, parent) {
    const element = this.find(pattern, css, parent)
    if (!element) throw Error('Missing enabled control: ' + pattern)
    element.scrollIntoView({ block: 'nearest' })
    element.click()
  },
  value(el, value) {
    if (!el) throw Error('Missing field')
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype :
      el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  },
  field(pattern, type = 'input') {
    const label = [...document.querySelectorAll('[role=dialog] label')].find((el) =>
      this.visible(el) && new RegExp(pattern, 'i').test(el.textContent))
    return (label?.htmlFor ? document.getElementById(label.htmlFor) : label?.querySelector(type))
  },
  file(el, name, base64, mime) {
    if (!el) throw Error('Missing file input')
    const bytes = Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0))
    const files = new DataTransfer()
    files.items.add(new File([bytes], name, { type: mime }))
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'files').set.call(el, files.files)
    el.dispatchEvent(new Event('change', { bubbles: true }))
  },
  invoke(command, params) { return window.__TAURI_INTERNALS__.invoke(command, params) },
  workspace() { return JSON.parse(localStorage.getItem('professor-chat:workspaces') ?? 'null')?.active ?? null },
}
`

const mock = await startMockSuite()
const paperRequests = []
const page1 = 'AQA first page sentinel: 12 units'
const page2 = 'AQA page two evidence: 47 percent improvement'
const paper = createServer(async (req, res) => {
  if (req.url === '/models') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ data: [{ id: 'deepseek-flash' }] }))
    return
  }
  if (req.url !== '/anthropic/v1/messages') { res.writeHead(404); res.end(); return }
  const chunks = []
  for await (const chunk of req) { chunks.push(chunk) }
  const body = JSON.parse(Buffer.concat(chunks))
  const line = body.system.split('\n').find((line) => line.includes(page2))
  const marker = /\[P\d+\]/.exec(line ?? '')?.[0]
  paperRequests.push({ endpoint: req.url, body, marker })
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const emit = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
  emit('message_start', { message: { id: 'paper-fixture', model: body.model } })
  emit('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
  emit('content_block_delta', { index: 0, delta: {
    type: 'text_delta', text: marker ? `Paper evidence from page two: 47 percent ${marker}.` : 'No paper from the other project.',
  } })
  emit('content_block_stop', { index: 0 })
  emit('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { input_tokens: 11, output_tokens: 7 } })
  emit('message_stop', {})
  res.end()
})
await new Promise((resolve) => paper.listen(0, '127.0.0.1', resolve))
const paperPort = paper.address().port
const paperBase = `http://127.0.0.1:${paperPort}`
const q = JSON.stringify
const dialog = '[role=dialog]'
let cdp, port
const evaluate = (expr) => cdp.evaluate(expr)
const click = async (pattern, css) => {
  await until('Button not available: ' + pattern, () => evaluate(`!!aqa.find(${q(pattern)}, ${q(css)})`))
  await evaluate(`aqa.click(${q(pattern)}, ${q(css)})`)
}
const hasText = (text) => evaluate(`document.body.innerText.includes(${q(text)})`)
const waitText = (text) => until('Missing visible text ' + text, () => hasText(text))
const value = (css, next) => evaluate(`aqa.value(document.querySelector(${q(css)}),${q(next)})`)
const field = (label, next, type) => evaluate(`aqa.value(aqa.field(${q(label)},${q(type)}),${q(next)})`)
const closeDialog = async () => {
  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
  await sleep(120)
}
const dialogs = () => evaluate(`document.querySelectorAll('[role=dialog]').length`)
const closeAll = async () => {
  for (let attempt = 0; (await dialogs()) && attempt < 7; attempt++) { await closeDialog() }
}
const drawer = async () => {
  if (!await evaluate(`!!aqa.find('^New project|^新建项目', 'aside button')`)) {
    await click('Open sidebar|展开侧边栏', 'header button')
  }
}
const settings = async (tab) => {
  await closeAll()
  await drawer()
  await click('^(?:Settings\\s*)+$|^(?:设置\\s*)+$', 'aside button')
  await click(tab, '[role=tab]')
}
const freshChat = async () => {
  await drawer()
  await click('^(?:New chat\\s*)+$|^新建对话|^新对话', 'aside button')
}
const configureChat = async (endpoint) => {
  await settings('Models & API|模型与服务')
  await evaluate(`(() => {
    const field = document.querySelector('#api-base-url');
    field.scrollIntoView({ block: 'center' });
    field.focus();
    field.select();
  })()`)
  await cdp.request('Input.insertText', { text: endpoint })
  await until('Model address field did not receive input', () =>
    evaluate(`document.querySelector('#api-base-url').value === ${q(endpoint)}`))
  await evaluate(`document.querySelector('#api-base-url').blur()`)
  await until('Model endpoint was not committed', () =>
    evaluate(`localStorage.getItem('chat-demo:api-base-url') === ${q(endpoint)}`))
  const service = 'section[aria-label="Built-in DeepSeek service"], section[aria-label="内置 DeepSeek 服务"]'
  const keyField = service.split(', ').map((selector) => `${selector} input[type=password]`).join(', ')
  await until('Model key field unavailable', () => evaluate(`!!document.querySelector(${q(keyField)})`))
  await value(keyField, mock.state.expectedChatKey)
  await sleep(80)
  await evaluate(`(() => {
    const input = document.querySelector(${q(keyField)});
    input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))
  })()`)
  await until('Model credential was not saved in the native vault', () =>
    evaluate(`aqa.invoke('model_credential_status',{baseUrl:${q(endpoint)}})`).catch(() => false))
  if (await evaluate(`(localStorage.getItem('chat-demo:api-protocol') ?? 'messages') !== 'messages'`)) {
    await click('API protocol|接口协议', '[role=dialog] button[aria-haspopup=listbox]')
    await click('^DeepSeek Messages', '[role=option]')
  }
  await closeAll()
}
const textArea = 'footer textarea[aria-label]'
const send = async (prompt) => {
  await until('Composer unavailable', () => evaluate(`!!document.querySelector(${q(textArea)})`))
  await value(textArea, prompt)
  await click('^Send|^发送', 'footer button')
}
const native = (type, fields = {}) => evaluate(
  `aqa.invoke('chat_storage_query',{workspace:aqa.workspace(),action:${q({ type, ...fields })}})`
)
const sessionById = async (id) => {
  const snapshot = await native('sessionSnapshot', { id }).catch(() => null)
  return snapshot?.session ?? await native('load', { id })
}
const latest = async () => {
  const list = await native('summaries')
  if (!list.length) { return null }
  return sessionById(list.sort((a, b) => b.updatedAt - a.updatedAt)[0].id)
}
const lastDone = (model) => until('Missing completed SQLite message', async () => {
  const session = await latest()
  const answer = session?.messages.at(-1)
  return answer?.status === 'done' && (!model || model === answer.model) ? { session, answer } : false
})
const file = (css, name, bytes, mime) => evaluate(
  `aqa.file(document.querySelector(${q(css)}),${q(name)},${q(Buffer.from(bytes).toString('base64'))},${q(mime)})`
)
const sqliteSessions = async () => {
  const list = await native('summaries')
  return Promise.all(list.map(({ id }) => sessionById(id)))
}
const attachmentDigest = async (id) => {
  const bytes = await evaluate(`(async () => {
    const frame = await aqa.invoke('chat_storage_read_file',{id:${q(id)},workspace:aqa.workspace()});
    return Array.from(new Uint8Array(frame));
  })()`)
  const frame = Buffer.from(bytes)
  assert.ok(frame.length >= 4, 'Attachment original absent from SQLite')
  const mimeEnd = 4 + frame.readUInt32LE(0)
  assert.ok(mimeEnd < frame.length, 'Attachment original was empty')
  return {
    mime: frame.subarray(4, mimeEnd).toString(),
    sha256: createHash('sha256').update(frame.subarray(mimeEnd)).digest('hex'),
  }
}
const nativeXmlPath = `/data/local/tmp/pc-aqa-save-${randomUUID()}.xml`
const systemSaveLocation = async () => {
  await until('Android document creation picker unavailable', () =>
    shell('dumpsys window | grep mCurrentFocus').includes('documentsui'))
  return until('Native Save button unavailable', () => {
    let xml
    try { xml = shell(`uiautomator dump ${nativeXmlPath} >/dev/null && cat ${nativeXmlPath}`) }
    catch { return false }
    const item = [...xml.matchAll(/<node\s+([^>]+)>/g)].find(([, raw]) =>
      /(?:text|content-desc)="(?:save|保存)"/i.test(raw) && /package="[^"]*documentsui[^"]*"/.test(raw)
    )
    const coordinates = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(item?.[1] ?? '')?.slice(1).map(Number)
    if (!coordinates) { return false }
    return `input tap ${Math.round((coordinates[0]+coordinates[2])/2)} ${Math.round((coordinates[1]+coordinates[3])/2)}`
  }, 40_000)
}
const downloads = () => shell('ls -1 /sdcard/Download').split(/\r?\n/)
const reportCase = async (name, operation) => {
  if (!want(name)) { return }
  try {
    report.cases[name] = { pass: true, ...(await operation()) }
    console.log('PASS ' + name)
  } catch (error) {
    report.cases[name] = {
      pass: false,
      error: error.message,
      visibleTail: await evaluate('document.body.innerText.slice(-1400)').catch(() => ''),
      fixtureRoutes: [...new Set(mock.state.requests.map((r) => r.path))],
    }
    console.error('FAIL ' + name + ': ' + error.message)
    await closeAll().catch(() => {})
    process.exitCode = 1
  } finally {
    save()
  }
}

try {
  for (const forwarded of [mock.port, paperPort]) { adb('reverse', `tcp:${forwarded}`, `tcp:${forwarded}`) }
  shell(`am start -W -n ${app}/.MainActivity`)
  const pid = await until('App process unavailable', () => shell(`pidof ${app}`).split(/\s+/)[0])
  assert.match(pid, /^\d+$/)
  port = adb('forward', 'tcp:0', `localabstract:webview_devtools_remote_${pid}`)
  const target = await until('Signed app WebView target unavailable', async () => {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      return list.find((item) => item.type === 'page' && item.url === 'http://tauri.localhost/')
    } catch { return false }
  })
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  cdp = new Cdp(socket)
  await until('App shell unavailable', () => evaluate('!!document.querySelector("header")'))
  await evaluate(setupActions)
  report.webview = await evaluate('navigator.userAgent')

  if (chosen.has('legacySeedBranchAndAttachment')) {
    await reportCase('legacySeedBranchAndAttachment', async () => {
      // The older settings control varies by WebView. Set only the local fixture
      // configuration after the real native HTTPS/HTTP verification succeeds.
      const verified = await evaluate(`aqa.invoke('model_credential_verify',{
        baseUrl:${q(mock.baseUrl)},secret:${q(mock.state.expectedChatKey)}
      })`)
      assert.equal(verified, 200)
      await evaluate(`(() => {
        localStorage.setItem('chat-demo:api-base-url', ${q(mock.baseUrl)});
        localStorage.setItem('chat-demo:api-protocol', 'messages');
        location.reload();
      })()`).catch(() => {})
      await until('Legacy app did not reload with the fixture endpoint', async () => {
        try { return await evaluate('!window.aqa && !!document.querySelector("header")') }
        catch { return false }
      }, 35_000)
      await evaluate(setupActions)
      await closeAll()
      await freshChat()
      const name = 'android-legacy-upgrade-original.txt'
      const content = 'Original bytes created by the isolated Android 0.1.3 fixture.'
      await file('footer input[type=file]', name, content, 'text/plain')
      await waitText(name)
      await send('AQA legacy branch and attachment before upgrade')
      await waitText('Model=deepseek-flash answered cleanly.')
      const initial = await lastDone()
      const questionId = initial.answer.parentId
      await click('^Regenerate|^重新生成')
      const target = await until('The legacy app did not persist two reply versions', async () => {
        const session = await sessionById(initial.session.id)
        const branches = session?.messages.filter((m) => m.role === 'assistant' && m.parentId === questionId)
        return branches?.length === 2 && branches.every((m) => m.status === 'done') ? { session, branches } : false
      })
      await click('Previous version|上一版本')
      const selected = await until('The legacy app did not persist selected reply version', async () => {
        const session = await sessionById(target.session.id)
        const question = session?.messages.find((m) => m.id === questionId)
        return question?.selectedChildId === target.branches[0].id ? question : false
      })
      const attached = selected.files.find((item) => item.name === name)
      assert.ok(attached)
      const original = await attachmentDigest(attached.id)
      assert.equal(original.sha256, createHash('sha256').update(content).digest('hex'))
      assert.ok(mock.state.requests.some((r) => r.path === '/anthropic/v1/files'))
      return {
        sessionId: target.session.id, questionId, selectedChildId: selected.selectedChildId,
        replies: target.branches.map((m) => ({ id: m.id, blocks: m.blocks })),
        attachment: { id: attached.id, name, ...original }, actualLegacyDomWrite: true,
        credentialVerifiedNatively: true, fixtureEndpointConfiguredBeforeReload: true,
      }
    })
  }

  if (chosen.has('legacyPreservesBranchAndAttachment')) {
    await reportCase('legacyPreservesBranchAndAttachment', async () => {
      const old = JSON.parse(readFileSync(process.env.PC_AQA_LEGACY_REPORT, 'utf8'))
      const fixture = old.cases.legacySeedBranchAndAttachment
      assert.ok(fixture?.pass && old.sha256 !== expected && old.serial === serial)
      const restored = await sessionById(fixture.sessionId)
      assert.ok(restored)
      const question = restored.messages.find((m) => m.id === fixture.questionId)
      assert.equal(question.selectedChildId, fixture.selectedChildId)
      const replies = restored.messages.filter((m) => m.role === 'assistant' && m.parentId === question.id)
      assert.deepEqual(replies.map((m) => ({ id: m.id, blocks: m.blocks })), fixture.replies)
      const file = question.files.find((f) => f.id === fixture.attachment.id)
      assert.equal(file.name, fixture.attachment.name)
      const original = await attachmentDigest(file.id)
      assert.deepEqual(original, { mime: fixture.attachment.mime, sha256: fixture.attachment.sha256 })
      return {
        previousSha256: old.sha256, sessionId: restored.id, selectedChildId: question.selectedChildId,
        branchIds: replies.map((m) => m.id), attachmentId: file.id,
        attachmentName: file.name, originalSha256: original.sha256, originalAndBranchBodiesPreserved: true,
      }
    })
  }

  await reportCase('presetsAndCrossModelAttachment', async () => {
    await configureChat(mock.baseUrl)
    await freshChat()
    await file('footer input[type=file]', 'android-frozen-notes.txt', 'Frozen Android attachment source.', 'text/plain')
    await waitText('android-frozen-notes.txt')
    const prompt = 'AQA verified two-model question'
    await send(prompt)
    await waitText('Model=deepseek-flash answered cleanly.')
    await lastDone('deepseek-flash')
    await click('Rerun with another model|用另一模型重答')
    await click('deepseek-v4-pro', '[role=dialog] button')
    await waitText('Model=deepseek-v4-pro answered cleanly.')
    const { session, answer } = await lastDone('deepseek-v4-pro')
    const answers = session.messages.filter((m) => m.parentId === answer.parentId && m.role === 'assistant')
    assert.equal(answers.length, 2)
    assert.deepEqual(answers[0].turnContext, answers[1].turnContext)
    const original = session.messages.find((m) => m.id === answer.parentId)
    assert.equal(original.files[0].name, 'android-frozen-notes.txt')
    const requests = mock.state.requests.filter((r) => r.path === '/anthropic/v1/messages').slice(-2)
    assert.deepEqual(requests.map((r) => r.body.model), ['deepseek-flash', 'deepseek-v4-pro'])
    const questions = requests.map((r) => r.body.messages.findLast((m) => m.role === 'user').content)
    assert.deepEqual(questions[0], questions[1])
    report.rerun = { sessionId: session.id, attachmentId: original.files[0].id, models: answers.map((m) => m.model) }
    save()

    await click('Save as prompt|存为预设')
    await value('[role=dialog] input', 'Android QA Saved Prompt')
    await click('^Save|^保存', '[role=dialog] button')
    await until('Preset editor did not close', async () => (await dialogs()) === 0)
    await click('Quick prompts|快捷提问')
    const presetAction = (name, type) => evaluate(`(() => {
      const row = [...document.querySelectorAll('[role=dialog] li')].find((el) => el.querySelector('strong')?.textContent === ${q(name)})
      if (!row) throw Error('Preset row missing')
      aqa.click(${q(type)},'button',row)
    })()`)
    await presetAction('Android QA Saved Prompt', 'Duplicate|复制')
    await value('[role=dialog] input', 'Android QA Edited Copy')
    await value('[role=dialog] textarea', 'Android fixture edited prompt')
    await click('^Save|^保存', '[role=dialog] button')
    const before = mock.state.requests.length
    await presetAction('Android QA Edited Copy', 'Insert into draft|填入草稿')
    assert.equal(await evaluate(`document.querySelector(${q(textArea)}).value`), 'Android fixture edited prompt')
    assert.equal(mock.state.requests.length, before)
    return { ...report.rerun, presetSavedDuplicatedEdited: true, insertedWithoutSending: true }
  })

  await reportCase('imageGenerationAndEditing', async () => {
    await settings('Models & API|模型与服务')
    await field('Image service URL|图像服务地址', mock.baseUrl)
    await field('^Image model|图像模型', 'android-qa-image')
    await field('Image service API key|图像服务 API Key', mock.state.expectedImageKey)
    await evaluate(`(() => {
      for (const label of ['^Generate images|支持文生图','Edit reference images|支持参考图修改']) {
        const input = aqa.field(label, 'input[type=checkbox]');
        if (input && !input.checked) input.click();
      }
    })()`)
    await click('Save image service|保存图像服务', '[role=dialog] button')
    await until('Image configuration and key were not committed', async () => {
      const config = await evaluate(`JSON.parse(localStorage.getItem('professor-chat:image-service') ?? 'null')`)
      return config?.baseUrl === mock.baseUrl && config.canEdit && config.canGenerate &&
        await evaluate(`aqa.invoke('android_credential_has',{serviceId:${q(config.id)}})`)
    })
    await closeAll()
    await freshChat()
    await click('Outline, export & tools|对话大纲、导出与工具', 'header button')
    await click('Image Studio|图像工作室', '[role=menuitem]')
    await value('[aria-label="Image prompt preset"], [aria-label="图像提示词预设"]', 'concept')
    assert.match(await evaluate(`document.querySelector('[role=dialog] textarea').value`), /concept|概念/)
    await click('^Generate image|^生成图片','[role=dialog] button')
    await until('Native image generation POST missing', () => mock.state.imageGenCalls === 1)
    await until('Generated image did not render', () =>
      evaluate(`[...document.querySelectorAll('figure img')].some((image) => image.complete && image.naturalWidth === 2)`))
    await closeAll()
    await click('Edit this image|基于此图修改')
    assert.ok(await evaluate(`document.querySelector('[aria-label="Reference image"],[aria-label="参考图"]').value`))
    await value('[role=dialog] textarea', 'Make the reference diagram green')
    await click('Edit this image|基于此图修改','[role=dialog] button')
    await until('Native image edit POST missing', () => mock.state.imageEditCalls === 1)
    await until('Original and edited image did not both render', () =>
      evaluate(`[...document.querySelectorAll('figure img')].filter((image) => image.naturalWidth === 2).length >= 3`))
    await closeAll()
    const session = await latest()
    const ids = session.messages.filter((m) => m.generatedImageId).map((m) => m.generatedImageId)
    assert.equal(ids.length, 2)
    const persisted = await native('workspaceKvGet', { key: 'm2d-workspace' })
    const workspace = typeof persisted === 'string' ? JSON.parse(persisted) : persisted
    assert.equal(workspace.assets.find((a) => a.id === ids[1]).sourceAssetId, ids[0])
    const generated = mock.state.requests.find((r) => r.path === '/images/generations')
    const edited = mock.state.requests.find((r) => r.path === '/images/edits')
    assert.equal(generated.body.model, 'android-qa-image')
    assert.ok(edited.headers['content-type']?.startsWith('multipart/form-data'))
    return { sessionId: session.id, imageIds: ids, sourceAssetId: ids[0],
      routes: [generated.path, edited.path], renderedDimensions: [2, 2] }
  })

  const createProject = async (name) => {
    await drawer()
    if (await evaluate(`!!aqa.find(${q(name + ' settings')},'aside button')`)) {
      await click(name + ' settings', 'aside button')
      return
    }
    await click('^New project|^新建项目', 'aside button')
    await value('aside input', name)
    await sleep(90)
    await evaluate(`document.querySelector('aside input').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))`)
    await until('Project settings did not open', () => evaluate(`!!aqa.find('New project chat|新建项目对话','main button')`))
    await waitText(name)
  }
  const paperProject = 'Android QA Paper Project'
  await reportCase('projectExactPdfAndIsolation', async () => {
    await configureChat(paperBase)
    await createProject(paperProject)
    const pdf = [
      '%PDF-1.4', '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj',
      '2 0 obj\n<< /Type /Pages /Count 2 /Kids [3 0 R 5 0 R] >>\nendobj',
      '3 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>\nendobj',
      `4 0 obj\n<< >>\nstream\nBT /F1 12 Tf (${page1}) Tj ET\nendstream\nendobj`,
      '5 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 6 0 R >>\nendobj',
      `6 0 obj\n<< >>\nstream\nBT /F1 12 Tf (${page2}) Tj ET\nendstream\nendobj`,
      'trailer\n<< /Root 1 0 R /Size 7 >>\n%%EOF',
    ].join('\n')
    await file('main input[type=file]', 'android-paper.pdf', pdf, 'application/pdf')
    await waitText('android-paper.pdf')
    await file('main input[type=file]', 'android-cells.csv', 'col1,col2\nold,12\n', 'text/csv')
    await waitText('android-cells.csv')
    await click('New project chat|新建项目对话', 'main button')
    await evaluate(`document.querySelector('header button[title="Open project workspace"],header button[title="打开项目概览与设置"]').click()`)
    await click('android-paper\\.pdf', 'main button')
    await evaluate(`(() => {
      const select = [...document.querySelectorAll('aside select')].find((input) => input.options.length === 2)
      aqa.value(select, select.options[1].value)
    })()`)
    await waitText(page2)
    await click('Quote in draft|加入下轮提问')
    await click('Back to chat|返回当前对话','main button')
    await click('^Send|^发送','footer button')
    await waitText('Paper evidence from page two: 47 percent')
    const { answer, session } = await lastDone()
    assert.equal(answer.turnContext.sources.length, 1)
    const [{ locator, text, assetId }] = answer.turnContext.sources
    assert.equal(locator.page, 2)
    assert.match(text, /47 percent/)
    assert.doesNotMatch(paperRequests.at(-1).body.system, /first page sentinel/)
    await click('P1', '[role=link]')
    await click('Read page text|阅读该页文字')
    const currentPage = await until('Page two reader had no extracted text', () =>
      evaluate(`document.querySelector('[class*="excerptPaper"]')?.textContent.includes(${q(page2)}) &&
        document.querySelector('[class*="excerptPaper"]').textContent`))
    assert.doesNotMatch(currentPage, /first page sentinel/)
    report.paperPage = { page: 2, assetId, sessionId: session.id, excerpt: currentPage, citation: paperRequests.at(-1).marker }
    save()
    await evaluate(`window.__professorChatHandleAndroidBack()`)
    await createProject('Android QA Separate Project')
    await click('New project chat|新建项目对话', 'main button')
    await send('AQA scope isolation')
    await waitText('No paper from the other project.')
    assert.doesNotMatch(paperRequests.at(-1).body.system, /47 percent/)
    return { actualDomFileInput: true, page: 2, assetId, sessionId: session.id, projectIsolation: true,
      route: paperRequests[0].endpoint, citation: paperRequests[0].marker }
  })

  await reportCase('documentMcpEditRetryAndConvert', async () => {
    await settings('Web & Voice|联网与语音')
    await field('MCP server URL|MCP 服务 URL', mock.baseUrl + '/mcp')
    await value('input[type=password][placeholder*="MCP"]', mock.state.expectedMcpKey)
    await click('Save tool services|保存工具服务', '[role=dialog] button')
    await waitText('Tool service settings saved').catch(async () => {
      assert.match(await evaluate(`localStorage.getItem('professor-chat:tool-services')`), /\/mcp/)
    })
    await closeAll()
    await drawer()
    await click(paperProject + ' settings', 'aside button')
    await click('New project chat|新建项目对话', 'main button')
    await click('Outline, export & tools|对话大纲、导出与工具','header button')
    await click('Docs & MCP tools|文档与 MCP 工具','[role=menuitem]')
    await click('Connect MCP|连接 MCP','[role=dialog] button')
    await waitText('MockDocMCP')
    const choose = (name) => evaluate(`(() => {
      const select = document.querySelector('[role=dialog] select');
      aqa.value(select,[...select.options].find((x) => x.textContent.includes(${q(name)})).value)
    })()`)
    await choose('android-cells.csv')
    await value('[role=dialog] input[placeholder="Value"], [role=dialog] input[placeholder="新值"]','updated')
    await click('Edit spreadsheet|修改表格','[role=dialog] button')
    await waitText('android-cells-edited.csv')
    await waitText('attempts=2')
    await click('View result.*android-cells-edited.csv|查看产物.*android-cells-edited.csv','[role=dialog] button')
    await waitText('updated,42')
    await evaluate('window.__professorChatHandleAndroidBack()')
    await click('Outline, export & tools|对话大纲、导出与工具','header button')
    await click('Docs & MCP tools|文档与 MCP 工具','[role=menuitem]')
    await choose('android-paper.pdf')
    await evaluate(`aqa.value(document.querySelectorAll('[role=dialog] select')[1],'markdown')`)
    await click('Convert format|格式转换','[role=dialog] button')
    await waitText('android-paper.md')
    await click('View result.*android-paper.md|查看产物.*android-paper.md','[role=dialog] button')
    await waitText('Derived cleanly from source.')
    const { state } = mock
    assert.equal(state.mcpExecutedKeys.size, 2)
    assert.ok([...state.mcpExecutedKeys.values()].every((count) => count === 1))
    assert.ok([...state.mcpCallAttempts.values()].includes(2))
    const records = await native('workspaceKvGet', { key: 'm2d-workspace' })
    const workspace = typeof records === 'string' ? JSON.parse(records) : records
    const derived = workspace.assets.filter((asset) => asset.name === 'android-paper.md' || asset.name === 'android-cells-edited.csv')
    assert.equal(derived.length, 2)
    assert.ok(derived.every((asset) => asset.sourceAssetId))
    return { route: '/mcp', attempts: [...state.mcpCallAttempts.values()],
      assets: derived.map(({ name, sourceAssetId }) => ({ name, sourceAssetId })) }
  })

  await reportCase('safWorkspaceRoundTrip', async () => {
    const startingScope = await evaluate('aqa.workspace()')
    const beforeFiles = new Set(downloads())
    await settings('Storage & Backup|存储与备份')
    await click('^Backup v2|^备份工作区', '[role=dialog] button')
    await systemSaveLocation()
    shell('input keyevent BACK')
    await until('Cancel did not return to the app', () =>
      shell('dumpsys window | grep mCurrentFocus').includes(app))
    assert.deepEqual(new Set(downloads()), beforeFiles)
    await click('^Backup v2|^备份工作区', '[role=dialog] button')
    shell(await systemSaveLocation())
    await until('The WebView did not confirm the completed native write', async () =>
      await hasText('Exported professor_chat_workspace') || await hasText('已生成 professor_chat_workspace'), 40_000)
    const filename = downloads().find((name) => !beforeFiles.has(name) && /^professor_chat_workspace-.*\.zip$/.test(name))
    assert.ok(filename, 'No actual workspace archive in Downloads')
    const archive = execFileSync(adbExe, ['-s', serial, 'exec-out', `cat '/sdcard/Download/${filename}'`],
      { timeout: 30_000, maxBuffer: 64 * 1024 * 1024 })
    const zip = unzipSync(archive)
    assert.ok(zip['workspace.json'] && zip['extensions.json'])
    const full = JSON.parse(Buffer.from(zip['extensions.json']).toString()).fullData
    assert.ok(full.fullSessions.length >= 3)
    assert.ok(full.assets.some((asset) => asset.name === 'android-paper.pdf'))
    assert.ok(full.assets.some((asset) => asset.derivation?.kind === 'edited-image'))
    const textEntries = Object.entries(zip).filter(([name]) => name.endsWith('.json'))
    assert.ok(textEntries.every(([, bytes]) => [mock.state.expectedChatKey, mock.state.expectedImageKey, mock.state.expectedMcpKey]
      .every((secret) => !Buffer.from(bytes).includes(secret))))
    const evidencePath = path.join(path.dirname(reportFile), 'android-0.1.4-release-workspace-fixture.zip')
    if (!existsSync(evidencePath)) { writeFileSync(evidencePath, archive) }
    report.savedWorkspace = { bytes: archive.length, filename, sha256: createHash('sha256').update(archive).digest('hex'),
      originalAssetCount: full.assets.length, sessionCount: full.fullSessions.length, cancelClean: true }
    save()
    await file('[role=dialog] input[type=file]', filename, archive, 'application/zip')
    await waitText('Preview & Restore Workspace Backup')
    await click('Restore New Workspace Copy|打开为新工作区副本','[role=dialog] button')
    const copiedScope = await until('New workspace copy not opened', async () => {
      try {
        return await evaluate(`(() => {
          const scope = JSON.parse(localStorage.getItem('professor-chat:workspaces') ?? 'null')?.active;
          return scope && scope !== ${q(startingScope)} && document.querySelector('header') ? scope : null;
        })()`)
      } catch { return false }
    }, 55_000)
    await evaluate(setupActions)
    const restored = await until('SQLite restored sessions unavailable', async () => {
      try {
        const list = await sqliteSessions()
        return list.length === full.fullSessions.length ? list : false
      } catch { return false }
    }, 30_000)
    const byId = (a, b) => a.id.localeCompare(b.id)
    assert.deepEqual(restored.sort(byId), full.fullSessions.sort(byId))
    await settings('Storage & Backup|存储与备份')
    assert.ok(await evaluate(`[...document.querySelectorAll('[role=dialog] select option')].some((item) => /Original workspace|原工作区/.test(item.textContent))`))
    await closeAll()
    return { ...report.savedWorkspace, copiedScope, nativePicker: true, realDomReimport: true,
      matchingSqliteSessions: restored.length, originalWorkspaceStillSelectable: true }
  })
} finally {
  save()
  cdp?.socket.close()
  if (port) { adb('forward', '--remove', `tcp:${port}`) }
  for (const forwarded of [mock.port, paperPort]) { adb('reverse', '--remove', `tcp:${forwarded}`) }
  try { shell(`rm -f ${nativeXmlPath}`) } catch {}
  paper.close()
  await mock.close()
}
