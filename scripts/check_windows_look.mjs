import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const [installerArg, outputArg, mode] = process.argv.slice(2)
assert.ok(installerArg && outputArg, 'Pass the candidate NSIS and report directory')
const installer = path.resolve(installerArg)
const output = path.resolve(outputArg)
fs.mkdirSync(output, { recursive: true })
const sandbox = fs.mkdtempSync(path.join(tmpdir(), 'professor-chat-look-'))
const data = path.join(sandbox, 'data')
const profile = path.join(sandbox, 'webview')
const payload = path.join(sandbox, 'payload')
for (const folder of [data, profile, payload]) fs.mkdirSync(folder)
fs.writeFileSync(path.join(data, '.professor-chat-qa'), 'professor-chat-qa-v1')
const executable = path.join(payload, 'professor-chat.exe')
const exec = (program, args) => execFileSync(program, args, { windowsHide: true, encoding: 'utf8', timeout: 30000 })
const digest = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const report = { installer: path.basename(installer), installerSha256: digest(installer), states: [] }
const reportFile = path.join(output, 'windows-look.json')
const prompt = '你好！'
const closePrompt = '请等一下。'
const partial = '你好！很高兴见到你。'
const end = '今天想聊些什么？'
const prefix = '/' + randomUUID()
let pendingStream
let fixturePrompt
let child
let socket
let credentialId
let invoke
const sse = (response, type, data) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
const fixture = createServer(async (request, response) => {
  if (request.method !== 'POST' || !request.url.startsWith(prefix + '/')) {
    response.writeHead(404).end()
    return
  }
  let input = ''
  for await (const chunk of request) input += chunk
  fixturePrompt = JSON.parse(input).messages.at(-1).content
  response.writeHead(200, { 'Content-Type': 'text/event-stream' })
  sse(response, 'message_start', { message: { id: 'msg_look', role: 'assistant', model: 'deepseek-chat', usage: { input_tokens: 12 } } })
  sse(response, 'content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
  sse(response, 'content_block_delta', { index: 0, delta: { type: 'text_delta', text: partial } })
  pendingStream = () => {
    sse(response, 'content_block_delta', { index: 0, delta: { type: 'text_delta', text: '\n\n' + end } })
    sse(response, 'content_block_stop', { index: 0 })
    sse(response, 'message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 41 } })
    sse(response, 'message_stop', {})
    response.end()
  }
})
const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))
const close = (server) => new Promise((resolve) => server.close(resolve))
async function waitFor(check, message) {
  const deadline = Date.now() + 25000
  while (Date.now() < deadline) {
    const result = await check()
    if (result) return result
    await delay(180)
  }
  throw Error(message)
}

try {
  const base = 'http://127.0.0.1:' + await listen(fixture) + prefix
  const portReservation = createServer()
  const debugPort = await listen(portReservation)
  await close(portReservation)
  exec('7z.exe', ['x', '-y', '-o' + payload, installer, 'professor-chat.exe'])
  report.payloadSha256 = digest(executable)
  child = spawn(executable, [], {
    windowsHide: true,
    env: {
      ...process.env,
      PROFESSOR_CHAT_QA_DATA_DIR: data,
      WEBVIEW2_USER_DATA_FOLDER: profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-address=127.0.0.1 --remote-debugging-port=${debugPort}`,
    },
    stdio: 'ignore',
  })
  await new Promise((resolve, reject) => {
    child.once('spawn', resolve)
    child.once('error', reject)
  })
  const target = await waitFor(async () => {
    const targets = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then((res) => res.json()).catch(() => [])
    return targets.find((entry) => entry.type === 'page' && /tauri\.localhost/.test(entry.url))
  }, 'WebView2 debugging target did not start')
  socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  let nextId = 1
  const inFlight = new Map()
  socket.addEventListener('message', ({ data }) => {
    const { id, error, result } = JSON.parse(data)
    const pending = inFlight.get(id)
    if (!pending) return
    inFlight.delete(id)
    clearTimeout(pending.timer)
    if (error) pending.reject(Error(error.message))
    else pending.resolve(result)
  })
  const cdp = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++
    const timer = setTimeout(() => {
      inFlight.delete(id)
      reject(Error(method + ' timed out'))
    }, 10000)
    inFlight.set(id, { resolve, reject, timer })
    socket.send(JSON.stringify({ id, method, params }))
  })
  const evaluate = async (expression) => {
    const result = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
    return result.result.value
  }
  invoke = (command, args) => evaluate(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)}, ${JSON.stringify(args)})`)
  const selector = 'textarea[aria-label]'
  const box = `document.querySelector(${JSON.stringify(selector)})`
  const labels = '.getAttribute("aria-label")'
  const stop = `[...document.querySelectorAll('button')].some(button => /^(Stop|停止)/i.test(button${labels} || ''))`
  const visibleText = (value) => evaluate(`document.body.innerText.includes(${JSON.stringify(value)})`)
  const geometry = () => evaluate(`(() => {
    const input = ${box};
    const rect = input.getBoundingClientRect();
    const prompt = [...document.querySelectorAll('main *')].find(element =>
      element.childElementCount === 0 && element.textContent.trim() === ${JSON.stringify(prompt)});
    return { focused: document.activeElement === input, viewport: { width: innerWidth, height: innerHeight },
      input: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }, stopVisible: ${stop},
      firstPromptY: prompt?.getBoundingClientRect().y ?? null,
      outlineStyle: getComputedStyle(input).outlineStyle, scale: devicePixelRatio,
      palette: document.documentElement.dataset.theme };
  })()`)
  const capture = async (name) => {
    const details = await geometry()
    const screenshot = name + '.png'
    const native = nativeWindow('-Image', path.join(output, screenshot))
    report.states.push({ name, screenshot, sha256: digest(path.join(output, screenshot)), native, ...details })
    fs.writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n')
  }
  const nativeScript = fileURLToPath(new URL('./capture_windows_look.ps1', import.meta.url))
  let hwnd
  const nativeWindow = (...args) => {
    const handleArgs = hwnd ? ['-WindowHandle', String(hwnd)] : []
    const result = JSON.parse(exec('pwsh.exe', ['-NoProfile', '-File', nativeScript,
      '-ProcessId', String(child.pid), ...handleArgs, ...args]))
    hwnd = result.hwnd
    return result
  }
  const clickCaption = (label) => evaluate(`(() => {
    const button = document.querySelector(${JSON.stringify(`button[aria-label="${label}"]`)});
    if (!button) throw Error('Missing caption button');
    button.click();
    return true;
  })()`)
  const pressEnter = async () => {
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  }
  await waitFor(() => evaluate(`Boolean(${box})`), 'The initial composer did not load')
  assert.ok(fs.existsSync(path.join(data, 'chat-workspace.sqlite3')), 'SQLite was initialized outside the QA data directory')
  assert.ok(fs.readdirSync(profile).length, 'WebView2 did not create its QA profile')
  const possibleCredential = 'chat-v1-' + createHash('sha256').update(base).digest('hex')
  assert.equal(await invoke('model_credential_status', { baseUrl: base }), false)
  credentialId = possibleCredential
  await invoke('windows_credential_set', { serviceId: credentialId, secret: 'fixture-only' })
  await evaluate(`localStorage.setItem('chat-demo:api-base-url', ${JSON.stringify(base)});
    localStorage.setItem('chat-demo:api-protocol', 'messages');
    localStorage.setItem('chat-demo:locale', 'zh-CN');
    localStorage.setItem('chat-demo:theme-preference', 'light');
    localStorage.setItem('professor-chat:appearance', JSON.stringify({ palette: 'paper' }));
    localStorage.setItem('chat-demo:thinking', 'false');
    localStorage.setItem('chat-demo:search', 'false'); true`)
  await cdp('Page.reload')
  await waitFor(() => evaluate(`Boolean(${box}) && document.documentElement.dataset.theme === 'paper'`).catch(() => false), 'The light paper theme did not load')
  await delay(700)
  await capture('01-welcome')
  const initial = await geometry()
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, x: initial.input.x + 20, y: initial.input.y + 12 })
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, x: initial.input.x + 20, y: initial.input.y + 12 })
  await cdp('Input.insertText', { text: prompt })
  assert.equal(await evaluate(`${box}.value`), prompt)
  assert.equal((await geometry()).focused, true)
  await capture('02-focused-before-send')
  await pressEnter()
  await waitFor(() => visibleText(partial), 'The first streamed text was not visible')
  assert.ok(JSON.stringify(fixturePrompt).includes(prompt), 'The local server did not receive the first message')
  assert.equal(await evaluate(stop), true)
  await capture('03-first-turn-streaming')
  assert.equal(typeof pendingStream, 'function')
  pendingStream()
  await waitFor(async () => await visibleText(end) && !await evaluate(stop), 'The first turn did not complete')
  await capture('04-first-turn-complete')
  const [, focused, streaming, complete] = report.states
  assert.ok(Math.abs(focused.input.y - streaming.input.y) <= 1, 'The composer shifted after the first submission')
  assert.ok(Math.abs(streaming.input.y - complete.input.y) <= 1, 'The composer shifted when streaming ended')
  if (mode !== '--baseline') {
    assert.equal(focused.outlineStyle, 'none', 'The focused text area still has a second outline')
    assert.ok(streaming.firstPromptY > 200, 'The first turn should begin at the reading height')
    assert.ok(Math.abs(streaming.firstPromptY - complete.firstPromptY) <= 1, 'The first turn shifted when streaming ended')

    report.caption = { before: nativeWindow(), decorated: await invoke('plugin:window|is_decorated', { label: 'main' }) }
    assert.equal(report.caption.decorated, false, 'The candidate still uses a system title bar')
    await clickCaption('最大化')
    await waitFor(() => evaluate('Boolean(document.querySelector(\'button[aria-label="还原窗口"]\'))'), 'The caption did not change to restore')
    assert.equal(nativeWindow().maximized, true)
    await clickCaption('还原窗口')
    await waitFor(() => evaluate('Boolean(document.querySelector(\'button[aria-label="最大化"]\'))'), 'The caption did not change back to maximize')
    assert.equal(nativeWindow().maximized, false)
    await clickCaption('最小化')
    report.caption.minimize = await waitFor(() => {
      const window = nativeWindow()
      return window.minimized && window
    }, 'Win32 did not report the fixed HWND as minimized')
    assert.equal(nativeWindow('-RestoreWithoutActivation').minimized, false)
    report.caption.buttons = { maximize: true, restore: true, minimize: true }

    const findBlankCaption = `() => {
      const header = document.querySelector('header[data-tauri-drag-region="deep"]');
      if (!header) throw Error('Missing title bar');
      const rect = header.getBoundingClientRect();
      const y = rect.top + rect.height / 2;
      for (let x = rect.right - rect.width / 2; x > rect.left + 8; x -= 8) {
        const target = document.elementFromPoint(x, y);
        if (header.contains(target) && !target.closest('button, a, h1, [role=button]') && (target === header || !target.textContent.trim()))
          return target;
      }
      throw Error('Missing blank draggable space');
    }`
    const mousedown = (detail) => evaluate(`(() => {
      const area = (${findBlankCaption})();
      return !area.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, composed: true, cancelable: true, button: 0, detail: ${detail} }));
    })()`)
    const interceptedDrag = await evaluate(`(() => {
      const area = (${findBlankCaption})();
      const originalFetch = window.fetch;
      let intercepted = false;
      window.fetch = function(url, ...args) {
        if (decodeURIComponent(String(url)).includes('plugin:window|start_dragging')) {
          intercepted = true;
          return Promise.resolve(new Response('null', { headers: { 'Tauri-Response': 'ok', 'content-type': 'application/json' } }));
        }
        return originalFetch.call(this, url, ...args);
      };
      try {
        area.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, composed: true, cancelable: true, button: 0, detail: 1 }));
        return intercepted;
      } finally {
        window.fetch = originalFetch;
      }
    })()`)
    assert.equal(interceptedDrag, true, 'Tauri did not issue start_dragging from the title subtree')
    assert.equal(await mousedown(2), true)
    await waitFor(() => evaluate('Boolean(document.querySelector(\'button[aria-label="还原窗口"]\'))'), 'Double-click did not maximize the window')
    assert.equal(nativeWindow().maximized, true, 'Double-click did not maximize the Win32 window')
    await clickCaption('还原窗口')
    await waitFor(() => evaluate('Boolean(document.querySelector(\'button[aria-label="最大化"]\'))'), 'The window did not restore after double-click')
    report.caption.dragRegion = { singleClickDispatched: interceptedDrag, doubleClickMaximized: true, physicalMouseMoved: false }
    report.caption.resized = [nativeWindow('-Width', '900', '-Height', '710'), nativeWindow('-Width', '1200', '-Height', '870')]
    assert.deepEqual(report.caption.resized.map(({ width, height }) => [width, height]), [[900, 710], [1200, 870]])

    await evaluate(`${box}.focus()`)
    await cdp('Input.insertText', { text: closePrompt })
    await pressEnter()
    await waitFor(async () => JSON.stringify(fixturePrompt).includes(closePrompt) &&
      await evaluate(`document.body.innerText.split(${JSON.stringify(partial)}).length > 2`),
    'The close test did not display its second stream')
    assert.equal(await invoke('windows_credential_delete', { serviceId: credentialId }), true)
    credentialId = undefined
    await clickCaption('关闭窗口').catch(() => {})
    await waitFor(() => child.exitCode !== null, 'Close did not exit the isolated process')
    assert.equal(child.exitCode, 0)
    const readSqlite = [
      'import json, sqlite3, sys',
      'db = sqlite3.connect(sys.argv[1])',
      'messages = [m for (r,) in db.execute("SELECT record FROM chat_sessions WHERE bucket = \'live\'") for m in json.loads(r)["messages"] if m["role"] == "assistant"]',
      'print(json.dumps([{"status": m["status"], "text": " ".join(b.get("text", "") for b in m["blocks"] if b.get("type") == "text")} for m in messages]))',
    ].join('\n')
    const persisted = JSON.parse(exec('python.exe', ['-c', readSqlite, path.join(data, 'chat-workspace.sqlite3')]))
    assert.ok(persisted.some(({ status, text }) => status === 'done' && text.includes(end)))
    assert.ok(persisted.some(({ status, text }) => status === 'stopped' && text.includes(partial)))
    report.caption.close = { exitCode: child.exitCode, persisted }
  }
  if (credentialId) {
    assert.equal(await invoke('windows_credential_delete', { serviceId: credentialId }), true)
    credentialId = undefined
  }
  if (mode === '--baseline') {
    exec('pwsh.exe', ['-NoProfile', '-File', nativeScript, '-ProcessId', String(child.pid), '-CloseWindow'])
    await waitFor(() => child.exitCode !== null, 'The old QA window did not close normally')
  }
  report.passed = true
  console.log(reportFile)
} catch (error) {
  report.passed = false
  report.error = error.stack
  console.error(error)
  process.exitCode = 1
} finally {
  if (credentialId && invoke) await invoke('windows_credential_delete', { serviceId: credentialId }).catch(console.error)
  socket?.close()
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    await new Promise((resolve) => {
      child.once('exit', resolve)
      child.kill()
    })
  }
  fixture.closeAllConnections()
  await close(fixture)
  try {
    assert.equal(path.dirname(sandbox), tmpdir())
    assert.match(path.basename(sandbox), /^professor-chat-look-[a-z0-9]+$/i)
    fs.rmSync(sandbox, { recursive: true, force: true, maxRetries: 6, retryDelay: 300 })
  } catch (error) {
    report.cleanup = { retainedTemporaryDirectory: sandbox, error: error.code ?? error.message }
  }
  fs.writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n')
}
