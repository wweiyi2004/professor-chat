import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join, basename } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const [serial, apkPath, output, pdfDir, officeDir] = process.argv.slice(2)
assert.ok(
  serial && apkPath && output && pdfDir && officeDir,
  'Pass isolated emulator serial, APK, new result directory, PDF audit directory, and Office audit directory'
)
assert.match(serial, /^emulator-\d{4}$/)
const app = 'app.professorchat.client'
const adb = (...args) =>
  execFileSync('adb', ['-s', serial, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 45_000,
  }).trim()
const shell = (...args) => adb('shell', ...args)
const q = JSON.stringify
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const apkHash = hash(await readFile(apkPath))
const report = { apk: basename(apkPath), apkSha256: apkHash, serial, cases: {} }
await mkdir(output, { recursive: true })
const saveReport = () =>
  writeFile(join(output, 'checks.json'), JSON.stringify(report, null, 2) + '\n')
const localKey = 'pc-m12-qa-key'
const catalog = [{ id: 'm12-file-model', input_modalities: ['text', 'image'] }]
const officeFiles = [
  ['旧版订单.xls', 'application/vnd.ms-excel'],
  ['Windows记录.txt', 'text/plain'],
  ['带截图的说明.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['对账明细.csv', 'text/csv'],
]
async function fileFrom(dir, name, mime) {
  return { name, mime, base64: (await readFile(join(dir, name))).toString('base64') }
}
const pdfs = await Promise.all([
  fileFrom(pdfDir, 'chinese.pdf', 'application/pdf'),
  fileFrom(pdfDir, 'reordered.pdf', 'application/pdf'),
])
const originals = [
  ...pdfs,
  ...(await Promise.all(officeFiles.map(([name, mime]) => fileFrom(officeDir, name, mime)))),
]
const accountRequests = []
const turns = new Map()
function turnGate(name) {
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const entry = { gate, release, hits: [] }
  turns.set(name, entry)
  return entry
}
const first = turnGate('FILE_REVIEW_M12')
const second = turnGate('BACKGROUND_M12')
const locked = turnGate('LOCKED_M12')
const killed = turnGate('KILLED_M12')
const disconnected = turnGate('DISCONNECT_M12')
function bodyOfUser(body) {
  const msg = body.messages?.filter((m) => m.role === 'user').at(-1)
  return typeof msg?.content === 'string'
    ? msg.content
    : (msg?.content
        ?.filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('\n') ?? '')
}
const server = createServer(async (req, res) => {
  const chunks = []
  for await (const b of req) {
    chunks.push(b)
  }
  const path = new URL(req.url, 'http://localhost').pathname
  const valid = req.headers.authorization === 'Bearer ' + localKey
  function json(status, obj) {
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(obj))
  }
  if (!valid) {
    json(401, { error: { message: 'Invalid API key' } })
    accountRequests.push([path, 401])
    return
  }
  if (path === '/v1/models') {
    json(200, { data: catalog })
    accountRequests.push([path, 200])
    return
  }
  if (path !== '/v1/chat/completions') {
    json(404, { error: { message: 'Route not found' } })
    return
  }
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  const user = bodyOfUser(body)
  const match = [...turns].find(([marker]) => user.includes(marker))
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
  const emit = (delta, reason = null) =>
    res.write(
      'data: ' +
        JSON.stringify({
          id: 'm12',
          model: body.model,
          choices: [{ index: 0, delta, finish_reason: reason }],
        }) +
        '\n\n'
    )
  if (match) {
    const [marker, state] = match
    state.hits.push(body)
    emit({
      content:
        marker +
        '_FIRST\n\n' +
        Array.from({ length: 18 }, (_, i) => '第一部分第 ' + (i + 1) + ' 段。').join('\n\n') +
        '\n\n',
    })
    await state.gate
    if (marker === 'DISCONNECT_M12') {
      res.end()
      return
    }
    emit({
      content:
        Array.from({ length: 20 }, (_, i) => '补充第 ' + (i + 1) + ' 段。').join('\n\n') +
        '\n\n' +
        marker +
        '_END',
    })
  } else {
    accountRequests.push([path, 200])
    emit({ content: 'OK' })
  }
  emit({}, 'stop')
  res.end('data: [DONE]\n\n')
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
const endpoint = 'http://127.0.0.1:' + port
const wait = async (test, label, timeout = 65_000) => {
  const until = Date.now() + timeout
  let last
  while (Date.now() < until) {
    try {
      const result = await test()
      if (result) {
        return result
      }
    } catch (e) {
      last = e.message
    }
    await delay(160)
  }
  throw Error(label + ' timed out' + (last ? ' · ' + last : ''))
}
let socket
let debPort
let callId = 0
const pending = new Map()
function cdp(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++callId
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(Error(method + ' timed out'))
    }, 35_000)
    pending.set(id, { resolve, reject, timer })
    socket.send(JSON.stringify({ id, method, params }))
  })
}
async function js(expression) {
  const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (r.exceptionDetails) {
    throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
  }
  return r.result?.value
}
const attach = async () => {
  socket?.close()
  if (debPort) {
    try {
      adb('forward', '--remove', 'tcp:' + debPort)
    } catch {}
  }
  const pid = await wait(() => shell('pidof', app), 'application PID')
  debPort = adb('forward', 'tcp:0', 'localabstract:webview_devtools_remote_' + pid.split(/\s+/)[0])
  await wait(async () => {
    const targets = await (await fetch('http://127.0.0.1:' + debPort + '/json')).json()
    for (const t of targets) {
      if (!t.webSocketDebuggerUrl || !t.url.includes('tauri')) {
        continue
      }
      const view = JSON.parse(t.description || '{}')
      if (view.never_attached || view.empty) {
        continue
      }
      socket = new WebSocket(t.webSocketDebuggerUrl)
      await new Promise((yes, no) => {
        socket.addEventListener('open', yes, { once: true })
        socket.addEventListener('error', no, { once: true })
      })
      socket.addEventListener('message', (e) => {
        const reply = JSON.parse(e.data)
        const item = pending.get(reply.id)
        if (!item) {
          return
        }
        pending.delete(reply.id)
        clearTimeout(item.timer)
        if (reply.error) {
          item.reject(Error(reply.error.message))
        } else {
          item.resolve(reply.result)
        }
      })
      if (await js("document.visibilityState==='visible' && !!document.querySelector('header')")) {
        return true
      }
      socket.close()
    }
    return false
  }, 'visible WebView')
}
const screenshot = async (name) => {
  const data = execFileSync('adb', ['-s', serial, 'exec-out', 'screencap', '-p'], {
    windowsHide: true,
    timeout: 20_000,
    maxBuffer: 12 * 1024 * 1024,
  })
  await writeFile(join(output, name + '.png'), data)
}
const buttonExpr = (labels, selector = 'button') =>
  'Array.from(document.querySelectorAll(' +
  q(selector) +
  ')).find(e=>e.getBoundingClientRect().width>0&&!e.disabled&&' +
  q(labels) +
  '.some(s=>e.innerText.trim()===s||e.getAttribute("aria-label")===s))'
const click = async (labels, selector) => {
  const el = buttonExpr(labels, selector)
  await wait(() => js('Boolean(' + el + ')'), labels.join(' / '))
  return js('(' + el + ').click()')
}
async function set(css, value) {
  await wait(() => js('!!document.querySelector(' + q(css) + ')'), css)
  await js(
    '(()=>{const x=document.querySelector(' +
      q(css) +
      ');const t=x.tagName==="TEXTAREA"?HTMLTextAreaElement.prototype:x.tagName==="SELECT"?HTMLSelectElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(t,"value").set.call(x,' +
      q(value) +
      ');x.dispatchEvent(new Event("input",{bubbles:true}));x.dispatchEvent(new Event("change",{bubbles:true}))})()'
  )
}
async function files(css, input) {
  await wait(() => js('!!document.querySelector(' + q(css) + ')'), css)
  await js(
    '(()=>{const x=document.querySelector(' +
      q(css) +
      ');const d=new DataTransfer();for(const v of ' +
      q(input) +
      '){d.items.add(new File([Uint8Array.from(atob(v.base64),c=>c.charCodeAt(0))],v.name,{type:v.mime}))}x.files=d.files;x.dispatchEvent(new Event("change",{bubbles:true}))})()'
  )
}
const text = () => js('document.body.innerText')
async function cold() {
  socket?.close()
  shell('am', 'force-stop', app)
  shell('am', 'start', '-n', app + '/.MainActivity')
  await attach()
}
async function caseOf(name, fn) {
  try {
    report.cases[name] = { pass: true, ...(await fn()) }
    await saveReport()
    console.log('PASS', name)
  } catch (e) {
    report.cases[name] = { pass: false, error: e.message }
    try {
      report.cases[name].screenText = (await text()).slice(-1600)
      await screenshot(name + '-failed')
    } catch {
      /* A failed startup or dead WebView can also prevent diagnostic capture. */
    }
    await saveReport()
    console.log('FAIL', name, e.message)
    throw e
  }
}
function persistedReply(marker) {
  const sql = "SELECT record FROM chat_sessions WHERE bucket='live'"
  const raw = shell(
    'su 0 sqlite3 -readonly /data/user/0/' + app + '/chat-workspace.sqlite3 "' + sql + '"'
  )
  const sessions = raw
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line))
  for (const session of sessions) {
    const question = session.messages.find((m) => m.role === 'user' && m.content?.includes(marker))
    if (!question) {
      continue
    }
    const answers = session.messages.filter(
      (m) => m.role === 'assistant' && m.parentId === question.id
    )
    return {
      count: answers.length,
      status: answers[0]?.status,
      error: answers[0]?.error?.kind,
      body: answers[0]?.blocks
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join(''),
    }
  }
  return undefined
}

function notices() {
  const dump = shell('dumpsys', 'notification')
  return new Set(
    dump
      .split(/\r?\n/)
      .filter(
        (l) =>
          l.includes('NotificationRecord(') &&
          l.includes(app) &&
          l.includes('professor_chat_generation_complete')
      )
      .map((l) => l.match(/\bid=(-?\d+)/)?.[1])
      .filter(Boolean)
  )
}
const scroll = () =>
  js(
    "(()=>{const x=document.querySelector('[data-message-id]').parentElement;let p=x;while(p&&(!['auto','scroll'].includes(getComputedStyle(p).overflowY)||p.scrollHeight<=p.clientHeight)){p=p.parentElement}return p?{top:p.scrollTop,max:p.scrollHeight-p.clientHeight}:null})()"
  )
try {
  const running = execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      "Get-CimInstance Win32_Process | Where-Object { $_.Name -like '*emulator*' -or $_.Name -like '*qemu*' } | Select-Object -ExpandProperty CommandLine",
    ],
    { encoding: 'utf8', windowsHide: true }
  )
  assert(
    running
      .split(/\r?\n/)
      .some(
        (line) =>
          line.includes('-read-only') &&
          line.includes('-no-snapshot-save') &&
          line.includes('-port ' + serial.slice(9))
      ),
    'Use an isolated read-only emulator'
  )
  await wait(() => shell('getprop', 'sys.boot_completed') === '1', 'Android startup', 240000)
  adb('install', '-r', '-t', apkPath)
  shell('pm', 'clear', app)
  shell('pm', 'grant', app, 'android.permission.POST_NOTIFICATIONS')
  adb('reverse', 'tcp:' + port, 'tcp:' + port)
  shell('input', 'keyevent', 'KEYCODE_WAKEUP')
  shell('wm', 'dismiss-keyguard')
  shell('am', 'start', '-n', app + '/.MainActivity')
  const deviceFile = shell('pm', 'path', app).replace(/^package:/, '')
  assert.equal(shell('sha256sum', deviceFile).split(/\s/)[0], apkHash)
  report.os = shell('getprop', 'ro.build.version.release')
  report.abi = shell('getprop', 'ro.product.cpu.abi')
  await attach()
  await caseOf('connectModel', async () => {
    await click(['Use an API key', '我有 API Key'])
    await set('input[placeholder="https://example.com"]', endpoint)
    await set('#connection-key', 'incorrect')
    await click(['Connect and select', '连接并设为默认', 'Save connection', '保存连接'])
    await wait(
      () => js("!!document.querySelector('form [role=alert]')"),
      'actionable invalid credential'
    )
    const error = await js("document.querySelector('form [role=alert]').textContent")
    assert.match(error, /key|密钥/i)
    await set('#connection-key', localKey)
    await click(['Connect and select', '连接并设为默认', 'Save connection', '保存连接'])
    await click(['Chat with this model', '使用此模型聊天', 'Start chatting', '开始聊天'])
    assert((await text()).includes(catalog[0].id))
    return {
      invalidKeyMessage: error,
      model: catalog[0].id,
      automaticCatalog: accountRequests.some(([p, s]) => p.endsWith('/models') && s === 200),
    }
  })
  await caseOf('firstTurnFilesAndDraft', async () => {
    await click(['Turn instructions', '本轮指令'])
    await set('[role=dialog] textarea', 'FIRST_RULE_附件按截止日核查')
    await click(['Save', '保存'], '[role=dialog] button')
    await set('footer textarea', 'FILE_REVIEW_M12 请核对所有原件和末行余额。')
    await js(`(() => {
      const footer = document.querySelector('footer');
      window.m12ReadState = { busySeen: false, disabledWhileBusy: false };
      window.m12ReadObserver = new MutationObserver(() => {
        if (/Reading attachments|正在读取附件/.test(footer.innerText)) {
          window.m12ReadState.busySeen = true;
          const send = footer.querySelector('button[aria-label="Send"], button[aria-label="发送"]');
          if (send?.disabled) window.m12ReadState.disabledWhileBusy = true;
        }
      });
      window.m12ReadObserver.observe(footer, {childList:true, subtree:true, attributes:true, characterData:true});
    })()`)
    const beforeCold =
      process.env.PC_QA_STAGE_ONE_PDF === '1'
        ? originals.filter((f) => f.name !== 'reordered.pdf')
        : originals
    await files('footer input[type=file]', [
      ...beforeCold,
      { name: 'unsupported.zip', mime: 'application/zip', base64: 'eA==' },
    ])
    await wait(
      () => js("document.querySelector('footer').innerText.includes('对账明细.csv')"),
      'last accepted attachment'
    )
    assert(!(await js("document.querySelector('footer').innerText")).includes('unsupported.zip'))
    const staged = await js('window.m12ReadObserver.disconnect(); window.m12ReadState')
    if (process.env.PC_QA_REQUIRE_FILE_GATE === '1') {
      assert(
        staged.busySeen && staged.disabledWhileBusy,
        'Send remained available while the attachments were being read'
      )
    }
    await delay(700)
    await cold()
    await wait(
      () => js("document.querySelector('footer textarea')?.value.includes('FILE_REVIEW_M12')"),
      'cold draft text'
    )
    assert.equal(await js("document.querySelectorAll('[role=dialog]').length"), 0)
    const restored = await js("document.querySelector('footer').innerText")
    for (const original of beforeCold) {
      assert(restored.includes(original.name), 'draft original absent ' + original.name)
    }
    if (beforeCold.length !== originals.length) {
      await wait(
        () =>
          js(
            "document.querySelector('footer').innerText.includes('14 characters') || document.querySelector('footer').innerText.includes('14 字符')"
          ),
        'first PDF parsed'
      )
      await files('footer input[type=file]', [pdfs[1]])
      await wait(
        () => js("document.querySelector('footer').innerText.includes('reordered.pdf')"),
        'other PDF staged'
      )
    }
    if (process.env.PC_QA_REQUIRE_FILE_GATE === '1') {
      const summary = await wait(async () => {
        const s = await js("document.querySelector('footer').innerText")
        return /(?:2 pages|2 页)/.test(s) && !/Checking file|正在检查文件/.test(s) && s
      }, 'both recovered PDFs have complete reading summaries')
      assert(!/Invalid page request|Could not read|文件解析失败/.test(summary))
    }
    await screenshot('restored-draft')
    await click(['Send', '发送'], 'footer button')
    await wait(() => first.hits.length === 1, 'authorized chat transport request')
    const b = first.hits[0]
    const sys = b.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n')
    assert(sys.includes('FIRST_RULE_附件按截止日核查'))
    const user = bodyOfUser(b)
    for (const marker of [
      '实验组准确率提高百分之四十七',
      'LEGACY_XLS_MARK',
      '值班负责人为周明',
      '审批附件',
      'TAIL_MARKER',
    ]) {
      assert(user.includes(marker), 'missing ' + marker)
    }
    const ss = user.slice(user.indexOf('reordered.pdf'))
    assert(ss.indexOf('47 percent') < ss.indexOf('12 units'))
    assert.equal(
      b.messages
        .filter((m) => m.role === 'user')
        .flatMap((m) => m.content)
        .filter((x) => x.type === 'image_url').length,
      1
    )
    return {
      filesRestored: beforeCold.length,
      fileReadGate: staged,
      ruleInSystem: true,
      wordImages: 1,
      fullCsvTail: true,
      unicodeText: true,
      modelRequests: first.hits.length,
    }
  })
  await caseOf('pauseAndResume', async () => {
    await wait(
      () => js("document.body.innerText.includes('第一部分第 18 段')"),
      'visible partial answer'
    )
    await click(['Pause scrolling', '暂停跟随'])
    const before = await wait(scroll, 'long scroller')
    first.release()
    await wait(() => js("document.body.innerText.includes('FILE_REVIEW_M12_END')"), 'tail rendered')
    await delay(400)
    const after = await scroll()
    assert(after.max > before.max)
    assert(
      Math.abs(after.top - before.top) < 24,
      'paused viewport moved ' + JSON.stringify({ before, after })
    )
    const jump =
      'Array.from(document.querySelectorAll("button")).find(e=>/Jump to latest|回到最新/.test(e.textContent))'
    assert(await js('Boolean(' + jump + ')'))
    await js('(' + jump + ').click()')
    await wait(async () => {
      const m = await scroll()
      return Math.abs(m.max - m.top) < 3
    }, 'return to the latest message')
    return { before, after, returnedToBottom: true }
  })
  await caseOf('backgroundStream', async () => {
    await set('footer textarea', 'BACKGROUND_M12 收取后续内容。')
    await click(['Send', '发送'], 'footer button')
    await wait(
      () => js("document.body.innerText.includes('BACKGROUND_M12_FIRST')"),
      'first segment'
    )
    const before = notices()
    shell('input', 'keyevent', 'KEYCODE_HOME')
    await wait(
      () =>
        !shell('dumpsys', 'activity', 'activities')
          .split(/\r?\n/)
          .find((l) => l.includes('topResumedActivity'))
          ?.includes(app),
      'launcher on top'
    )
    assert(shell('dumpsys', 'activity', 'services', app).includes('GenerationForegroundService'))
    second.release()
    await wait(
      () => [...notices()].some((id) => !before.has(id)),
      'completion notification while app paused'
    )
    shell('am', 'start', '-n', app + '/.MainActivity')
    await wait(
      () => js("document.body.innerText.includes('BACKGROUND_M12_END')"),
      'final segment after coming back'
    )
    assert.equal(second.hits.length, 1)
    const checkpoint = await wait(() => {
      const reply = persistedReply('BACKGROUND_M12')
      return reply?.status === 'done' && reply.body.includes('BACKGROUND_M12_END') ? reply : null
    }, 'completed Android SQLite reply')
    assert.equal(checkpoint.count, 1)
    return {
      completionBeforeReturn: true,
      completeReply: true,
      requests: second.hits.length,
      savedReplies: checkpoint.count,
    }
  })
  const startControlled = async (marker) => {
    await wait(
      () =>
        js("document.visibilityState === 'visible' && !!document.querySelector('footer textarea')"),
      'foreground composer'
    )
    await set('footer textarea', marker + ' 检查受控生成。')
    await click(['Send', '发送'], 'footer button')
    await wait(
      () => js('document.body.innerText.includes(' + q(marker + '_FIRST') + ')'),
      'initial streamed content: ' + marker
    )
  }
  const readTerminal = async (marker, status) =>
    wait(
      () => {
        const reply = persistedReply(marker)
        return reply?.status === status ? reply : null
      },
      'terminal SQLite state ' + status + ' for ' + marker,
      95000
    )
  await caseOf('screenOffStream', async () => {
    await startControlled('LOCKED_M12')
    const before = notices()
    shell('input', 'keyevent', 'KEYCODE_SLEEP')
    const asleep = () => /mWakefulness=(Asleep|Dozing)/.test(shell('dumpsys', 'power'))
    await wait(asleep, 'Android display off')
    const service = shell('dumpsys', 'activity', 'services', app)
    assert(
      service.includes('GenerationForegroundService') &&
        /isForeground=true|foregroundId=/.test(service)
    )
    locked.release()
    await wait(() => [...notices()].some((id) => !before.has(id)), 'completion while locked')
    assert(asleep())
    shell('input', 'keyevent', 'KEYCODE_WAKEUP')
    shell('wm', 'dismiss-keyguard')
    shell('am', 'start', '-n', app + '/.MainActivity')
    await wait(
      () => js("document.body.innerText.includes('LOCKED_M12_END')"),
      'visible reply after wake'
    )
    const saved = await readTerminal('LOCKED_M12', 'done')
    assert.equal(saved.count, 1)
    assert(saved.body.includes('LOCKED_M12_END'))
    assert.equal(locked.hits.length, 1)
    return {
      foregroundServiceWhileLocked: true,
      completionBeforeWake: true,
      tailRetained: true,
      savedReplies: saved.count,
      requests: locked.hits.length,
    }
  })
  await caseOf('truncatedResponse', async () => {
    await startControlled('DISCONNECT_M12')
    shell('input', 'keyevent', 'KEYCODE_HOME')
    disconnected.release()
    shell('am', 'start', '-n', app + '/.MainActivity')
    const saved = await readTerminal('DISCONNECT_M12', 'error')
    assert.equal(saved.error, 'interrupted')
    assert(saved.body.includes('DISCONNECT_M12_FIRST'))
    assert.equal(saved.count, 1)
    return {
      status: saved.status,
      error: saved.error,
      partialPreserved: true,
      savedReplies: saved.count,
      requests: disconnected.hits.length,
    }
  })
  await caseOf('forceStopRecovery', async () => {
    await startControlled('KILLED_M12')
    await wait(
      () => persistedReply('KILLED_M12')?.body.includes('KILLED_M12_FIRST'),
      'saved prefix before force-stop'
    )
    shell('input', 'keyevent', 'KEYCODE_HOME')
    shell('am', 'force-stop', app)
    killed.release()
    socket?.close()
    shell('am', 'start', '-n', app + '/.MainActivity')
    await attach()
    const saved = await readTerminal('KILLED_M12', 'error')
    assert.equal(saved.error, 'interrupted')
    assert(saved.body.includes('KILLED_M12_FIRST'))
    assert(!saved.body.includes('KILLED_M12_END'))
    assert.equal(saved.count, 1)
    assert.equal(killed.hits.length, 1)
    return {
      status: saved.status,
      error: saved.error,
      partialPreserved: true,
      savedReplies: saved.count,
      requests: killed.hits.length,
    }
  })
  await caseOf('projectPageOrder', async () => {
    await click(['Project assets', '项目资料'], 'header button')
    await wait(
      () =>
        js(
          "!!document.querySelector('main input[type=file]') || !!document.querySelector('input[type=file]')"
        ),
      'library file selector'
    )
    await files('input[type=file]', pdfs)
    const previewButton = (name) =>
      'Array.from(document.querySelectorAll("button")).find(e=>e.textContent.includes(' +
      q(name) +
      ') && e.getBoundingClientRect().width>0)'
    await wait(() => js('Boolean(' + previewButton('reordered.pdf') + ')'), 'library paper')
    await js('(' + previewButton('reordered.pdf') + ').click()')
    await wait(
      () => js("!!document.querySelector('aside[aria-label*=excerpt i], aside[aria-label*=来源]')"),
      'preview bottom sheet'
    )
    const panel = await js(
      "document.querySelector('aside[aria-label*=excerpt i], aside[aria-label*=来源]').innerText"
    )
    assert(panel.includes('p.1, ORIGINAL SECOND: improved result 47 percent'))
    assert(panel.includes('p.2, ORIGINAL FIRST: baseline group 12 units'))
    await screenshot('pdf-page-order')
    return { firstPage: '47 percent', secondPage: '12 units', correct: true }
  })
  await caseOf('oldPdfIndexMigration', async () => {
    const query = `window.__TAURI_INTERNALS__.invoke('chat_storage_query', {workspace:null,action:{type:'workspaceKvGet',key:'m2d-workspace'}})`
    const oldIds = await js(`(async()=>{
      const state=await ${query}; const ids={};
      for(const name of ['chinese.pdf','reordered.pdf']){
        const file=state.assets.find(a=>a.name===name);
        if(!file)throw Error('Missing stored project original: '+name);
        delete file.parserVersion; ids[name]=file.chunks[0].id;
        file.chunks[0].text=name==='chinese.pdf'?'GU$':'ORIGINAL FIRST: baseline group 12 units';
        file.chunks[0].locator.section=file.chunks[0].text;
      }
      await window.__TAURI_INTERNALS__.invoke('chat_storage_query',{workspace:null,action:{type:'workspaceKvSet',key:'m2d-workspace',value:JSON.stringify(state)}});
      return ids;
    })()`)
    await cold()
    const restored = await wait(async () => {
      const state = await js(query)
      return state?.assets?.find((a) => a.name === 'chinese.pdf')?.parserVersion >= 2
        ? state.assets
        : null
    }, 'correcting sources from the old on-disk index')
    const chinese = restored.find((a) => a.name === 'chinese.pdf')
    const reordered = restored.find((a) => a.name === 'reordered.pdf')
    assert.equal(chinese.chunks[0].text, '实验组准确率提高百分之四十七')
    assert.match(reordered.chunks[0].text, /47 percent/)
    assert.notEqual(chinese.chunks[0].id, oldIds['chinese.pdf'])
    assert.notEqual(reordered.chunks[0].id, oldIds['reordered.pdf'])
    return {
      preservedOriginals: 2,
      correctedUnicode: true,
      correctedPageIndex: true,
      staleIdsInvalidated: true,
    }
  })
} finally {
  for (const turn of turns.values()) {
    turn.release()
  }
  try {
    shell('input', 'keyevent', 'KEYCODE_WAKEUP')
  } catch {}
  socket?.close()
  if (debPort) {
    try {
      adb('forward', '--remove', 'tcp:' + debPort)
    } catch {}
  }
  try {
    adb('reverse', '--remove', 'tcp:' + port)
  } catch {}
  server.closeAllConnections()
  server.close()
  await saveReport()
}
