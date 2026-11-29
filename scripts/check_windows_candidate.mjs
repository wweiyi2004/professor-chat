import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { createServer, request } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkWindowsConnectionCandidate } from './check_windows_connection_candidate.mjs'
import { startMockSuite } from './fixtures/mock_suite.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const connectionOnly = process.argv[4] === '--connections'
const installer = process.argv[2] ? path.resolve(process.argv[2]) : null
if (!installer || !fs.statSync(installer).isFile()) {
  throw Error('Pass the exact candidate NSIS file as the first argument')
}
const candidateVersion = path.basename(installer).match(/_(\d+\.\d+\.\d+)_/)?.[1]
assert.ok(candidateVersion, 'Expected a versioned NSIS candidate filename')
const output = process.argv[3] ? path.resolve(process.argv[3]) : path.join(root, 'output/coverage/windows/candidate-result.json')
const sandbox = fs.mkdtempSync(path.join(tmpdir(), 'professor-chat-wqa-'))
const dataDir = path.join(sandbox, 'app-data')
const profile = path.join(sandbox, 'webview')
const payload = path.join(sandbox, 'payload')
for (const folder of [dataDir, profile, payload]) {fs.mkdirSync(folder)}
fs.writeFileSync(path.join(dataDir, '.professor-chat-qa'), 'professor-chat-qa-v1')
const sqlitePath = path.join(dataDir, 'chat-workspace.sqlite3')
const exec = (cmd, args) => execFileSync(cmd, args, { windowsHide: true, encoding: 'utf8' }).trim()
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const report = {
  candidate: path.basename(installer),
  candidateSha256: hash(installer),
  windows: exec('powershell.exe', ['-NoProfile', '-Command', '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-CimInstance Win32_OperatingSystem | ForEach-Object { "$($_.Caption) $($_.Version) $($_.BuildNumber) $($_.OSArchitecture)" }']),
  cases: {},
  unavailable: [
    'The current Windows account is shared with the installed app. NSIS payload was extracted. Installer UI and per-user registration are reserved for a separate account or VM.',
    'No real model or search credentials were used. Network protocol checks use local fixtures.',
  ],
}

const writeReport = () => {
  fs.mkdirSync(path.dirname(output), { recursive: true })
  fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n')
}
class CdpClient {
  constructor(ws) {
    this.ws = ws
    this.nextId = 1
    this.pending = new Map()
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data))
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject, timer } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        clearTimeout(timer)
        if (msg.error) {
          reject(new Error(msg.error.message || JSON.stringify(msg.error)))
        } else {
          resolve(msg.result)
        }
      }
    })
    ws.addEventListener('close', () => {
      for (const { reject, timer } of this.pending.values()) {
        clearTimeout(timer)
        reject(Error('WebView debug connection closed'))
      }
      this.pending.clear()
    })
  }
  send(method, params = {}) {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(Error('Timed out waiting for WebView ' + method))
      }, 16000)
      this.pending.set(id, { resolve, reject, timer })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  async eval(expression, awaitPromise = true) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue: true,
    })
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description ||
          res.exceptionDetails.text ||
          'CDP evaluation error'
      )
    }
    return res.result?.value
  }
  close() {
    this.ws.close()
  }
}

async function connectWebView(port) {
  for (let i = 0; i < 60; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
      const page = list.find(
        (item) =>
          item.webSocketDebuggerUrl &&
          item.type === 'page' &&
          item.url &&
          !item.url.startsWith('about:') &&
          item.url.includes('tauri')
      )
      if (page) {
        const ws = new WebSocket(page.webSocketDebuggerUrl)
        await new Promise((resolve, reject) => {
          ws.addEventListener('open', resolve, { once: true })
          ws.addEventListener('error', reject, { once: true })
        })
        const cdp = new CdpClient(ws)
        await cdp.send('Runtime.enable')
        return cdp
      }
    } catch {
      // Wait for WebView2 target
    }
    await sleep(300)
  }
  throw new Error('Timed out waiting for Windows WebView2 CDP')
}

function killApp(child) {
  try {
    execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  } catch {
    // Already exited
  }
}

function wmClosePid(pid) {
  const ps = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class WinCtrl {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  public static IntPtr FindMainWindow(uint targetPid) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((hWnd, lParam) => {
      if (!IsWindowVisible(hWnd)) return true;
      uint pid = 0;
      GetWindowThreadProcessId(hWnd, out pid);
      if (pid != targetPid) return true;
      var sb = new StringBuilder(128);
      GetWindowText(hWnd, sb, sb.Capacity);
      if (sb.ToString().Contains("Professor Chat")) {
        found = hWnd;
        return false;
      }
      if (found == IntPtr.Zero) found = hWnd;
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
"@
$hwnd = [WinCtrl]::FindMainWindow([uint32]${pid})
if ($hwnd -eq [IntPtr]::Zero) { throw "Main window HWND not found for pid ${pid}" }
[WinCtrl]::PostMessage($hwnd, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null
`
  execFileSync('powershell', ['-NoProfile', '-Command', ps])
}

function windowMinimizeAndResize(pid) {
  const ps = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class WinCtrl2 {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  public static IntPtr FindMainWindow(uint targetPid) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((hWnd, lParam) => {
      if (!IsWindowVisible(hWnd)) return true;
      uint pid = 0;
      GetWindowThreadProcessId(hWnd, out pid);
      if (pid != targetPid) return true;
      var sb = new StringBuilder(128);
      GetWindowText(hWnd, sb, sb.Capacity);
      if (sb.ToString().Contains("Professor Chat")) {
        found = hWnd;
        return false;
      }
      if (found == IntPtr.Zero) found = hWnd;
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
"@
$hwnd = [WinCtrl2]::FindMainWindow([uint32]${pid})
if ($hwnd -eq [IntPtr]::Zero) { throw 'Could not locate the isolated window' }
[WinCtrl2]::SetWindowPos($hwnd, [IntPtr]::Zero, 40, 40, 960, 720, 0x0004) | Out-Null
Start-Sleep -Milliseconds 120
[WinCtrl2]::ShowWindow($hwnd, 6) | Out-Null
Start-Sleep -Milliseconds 100
if (-not [WinCtrl2]::IsIconic($hwnd)) { throw 'The isolated window did not minimize' }
`
  execFileSync('powershell', ['-NoProfile', '-Command', ps])
}

function spawnSaveAsDriver(pid, targetPath) {
  const dir = path.dirname(targetPath)
  fs.mkdirSync(dir, { recursive: true })
  if (fs.existsSync(targetPath)) {
    fs.unlinkSync(targetPath)
  }
  const ps = `
Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public class WinSaveAs {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr hWndParent, EnumProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern int GetDlgCtrlID(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetParent(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr hWnd, uint Msg, IntPtr wParam, string lParam);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

  public static IntPtr FindSaveDialog(uint targetPid) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((hWnd, lParam) => {
      if (!IsWindowVisible(hWnd)) return true;
      uint pid = 0;
      GetWindowThreadProcessId(hWnd, out pid);
      if (pid != targetPid) return true;
      var sb = new StringBuilder(64);
      GetClassName(hWnd, sb, sb.Capacity);
      if (sb.ToString() == "#32770") {
        found = hWnd;
        return false;
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }

  public static string DriveDialog(IntPtr dlgHwnd, string outPath) {
    IntPtr fileEdit = IntPtr.Zero;
    IntPtr saveBtn = IntPtr.Zero;
    var diag = new StringBuilder();
    EnumChildWindows(dlgHwnd, (ch, lParam) => {
      var cls = new StringBuilder(64);
      GetClassName(ch, cls, cls.Capacity);
      int cid = GetDlgCtrlID(ch);
      string c = cls.ToString();
      if (c == "Edit" && IsWindowVisible(ch) && (cid == 1001 || cid == 1152)) {
        fileEdit = ch;
        diag.AppendFormat("TargetEdit(id={0}); ", cid);
      } else if (c == "Button" && cid == 1) {
        saveBtn = ch;
        diag.Append("SaveBtn(id=1); ");
      }
      return true;
    }, IntPtr.Zero);
    if (fileEdit == IntPtr.Zero) return "NO_EDIT " + diag.ToString();
    SendMessage(fileEdit, 0x000C, IntPtr.Zero, outPath); // WM_SETTEXT
    System.Threading.Thread.Sleep(150);
    if (saveBtn != IntPtr.Zero) {
      PostMessage(saveBtn, 0x00F5, IntPtr.Zero, IntPtr.Zero); // BM_CLICK (activate default btn)
      System.Threading.Thread.Sleep(60);
      PostMessage(dlgHwnd, 0x0111, (IntPtr)1, saveBtn); // WM_COMMAND IDOK
    } else {
      PostMessage(dlgHwnd, 0x0111, (IntPtr)1, IntPtr.Zero);
    }
    return "OK " + diag.ToString();
  }
}
"@
$targetPid = [uint32]${pid}
$outPath = '${targetPath.replace(/'/g, "''")}'
$deadline = (Get-Date).AddSeconds(18)
$done = $false
$info = ""
while ((Get-Date) -lt $deadline -and -not $done) {
  $hwnd = [WinSaveAs]::FindSaveDialog($targetPid)
  if ($hwnd -ne [IntPtr]::Zero) {
    Start-Sleep -Milliseconds 350
    $info = [WinSaveAs]::DriveDialog($hwnd, $outPath)
    if ($info.StartsWith("OK ")) {
      for ($k = 0; $k -lt 25; $k++) {
        if (Test-Path $outPath) { $done = $true; break }
        Start-Sleep -Milliseconds 150
      }
      if (-not $done) {
        # Fallback: trigger WM_COMMAND IDOK directly on dialog HWND
        [WinSaveAs]::PostMessage($hwnd, 0x0111, [IntPtr]1, [IntPtr]::Zero) | Out-Null
        Start-Sleep -Milliseconds 500
        if (Test-Path $outPath) { $done = $true }
      }
      break
    }
  }
  Start-Sleep -Milliseconds 200
}
if (-not $done) { Write-Error "Info=$info"; exit 2 }
`
  const proc = spawn('powershell', ['-NoProfile', '-STA', '-Command', ps], { stdio: 'pipe' })
  return new Promise((resolve, reject) => {
    let stderr = ''
    proc.stderr?.on('data', (d) => {
      stderr += d.toString()
    })
    proc.on('exit', (code) => {
      if (code === 0 && fs.existsSync(targetPath)) {
        resolve(targetPath)
      } else {
        reject(new Error(`SaveAs dialog automation failed (code=${code}, exists=${fs.existsSync(targetPath)}): ${stderr}`))
      }
    })
  })
}

const until = async (check, description, waitMs = 6500) => {
  const deadline = Date.now() + waitMs
  while (Date.now() < deadline) {
    const result = await check()
    if (result) {return result}
    await sleep(100)
  }
  throw Error(description)
}

const makePrivateMock = async () => {
  const fixture = await startMockSuite()
  const prefix = '/wqa-' + randomUUID()
  const proxy = createServer((incoming, outgoing) => {
    if (!incoming.url.startsWith(prefix + '/')) {
      outgoing.writeHead(404).end()
      return
    }
    const target = new URL(incoming.url.slice(prefix.length), fixture.baseUrl)
    const headers = { ...incoming.headers, host: target.host }
    const remote = request(target, { method: incoming.method, headers }, (response) => {
      outgoing.writeHead(response.statusCode, response.headers)
      response.on('aborted', () => outgoing.destroy())
      response.on('error', () => outgoing.destroy())
      response.pipe(outgoing)
    })
    incoming.pipe(remote)
    remote.on('error', () => outgoing.destroy())
    outgoing.on('close', () => remote.destroy())
  })
  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve))
  return {
    fixture, proxy, baseUrl: 'http://127.0.0.1:' + proxy.address().port + prefix,
  }
}

const appActions = String.raw`
  window.qa = {
    find(labels, selector = 'button, [role=menuitem], [role=tab]', within = document) {
      const alternatives = labels.split('|');
      return [...within.querySelectorAll(selector)].find((element) =>
        alternatives.includes(element.getAttribute('aria-label')) ||
        alternatives.includes(element.textContent.trim()));
    },
    click(labels, selector, within) {
      const element = this.find(labels, selector, within);
      if (!element || element.disabled) throw Error('Cannot click ' + labels);
      element.click();
      return true;
    },
    value(element, text) {
      if (!element) throw Error('Missing field');
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value').set.call(element, text);
      element.dispatchEvent(new Event(element.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    },
    file(element, name, bytes, type) {
      if (!element) throw Error('Missing file input');
      const drop = new DataTransfer();
      drop.items.add(new File([new Uint8Array(bytes)], name, { type }));
      element.files = drop.files;
      element.dispatchEvent(new Event('change', { bubbles: true }));
    },
    async send(text, newline) {
      const input = document.querySelector('textarea[aria-label="Message input"],textarea[aria-label="输入消息"]');
      this.value(input, text);
      await new Promise(resolve => setTimeout(resolve, 60));
      if (newline === 'keyboard') {
        input.focus();
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      } else {this.click('Send|发送')}
    },
    body() {return document.body.innerText},
    close() {document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))},
    invoke: window.__TAURI_INTERNALS__.invoke,
  };
  true
`

let active
let mock
let ownsChatCredential = false
let imageCredential = null
let ownsMcpCredential = false
let testRunAttempted = false
const q = (value) => JSON.stringify(value)
const evalUi = (code) => active.cdp.eval(code)
const rawInvoke = (command, args) => evalUi(`qa.invoke(${q(command)}, ${q(args)})`)
const bodyHas = (text) => evalUi(`qa.body().includes(${q(text)})`)
const waitText = (text, timeout) => until(() => bodyHas(text), 'Missing result: ' + text, timeout)
const click = async (text, selector) => {
  await until(() => evalUi(`(() => {
    const element = qa.find(${q(text)}, ${q(selector)});
    return Boolean(element && !element.disabled);
  })()`), 'No enabled control for ' + text)
  return evalUi(`qa.click(${q(text)}, ${q(selector)})`)
}
const send = (text, mode = 'keyboard') => evalUi(`qa.send(${q(text)}, ${q(mode)})`)
const dialogs = () => evalUi('document.querySelectorAll("[role=dialog]").length')
const closeDialog = async () => {
  await evalUi('qa.close()')
  await until(async () => (await dialogs()) === 0, 'Dialog did not close')
}
const snapshot = (id, workspace = null) =>
  rawInvoke('chat_storage_query', { workspace, action: { type: 'sessionSnapshot', id } })
const summaries = (workspace = null) => rawInvoke('chat_storage_query', { workspace, action: { type: 'summaries' } })
const diagnostics = (workspace = null) => rawInvoke('chat_storage_query', { workspace, action: { type: 'diagnostics' } })
const capture = async (filename) => {
  const { data } = await active.cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
  const section = path.dirname(output)
  fs.mkdirSync(section, { recursive: true })
  fs.writeFileSync(path.join(section, filename), Buffer.from(data, 'base64'))
}

const caseOf = async (name, run) => {
  try {
    report.cases[name] = { status: 'passed', data: (await run()) ?? null }
    console.log('PASS ' + name)
  } catch (error) {
    report.cases[name] = { status: 'failed', error: error?.message ?? String(error) }
    console.log('FAIL ' + name + ': ' + report.cases[name].error)
    if (active) {
      await active.cdp.eval(
        'document.dispatchEvent(new KeyboardEvent("keydown", {key: "Escape", bubbles: true}))'
      ).catch(() => {})
    }
  }
  writeReport()
}

const useFreePort = async () => {
  const probe = createServer()
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const port = probe.address().port
  await new Promise((resolve) => probe.close(resolve))
  return port
}

const exe = path.join(payload, 'professor-chat.exe')
const launch = async ({ offline = false } = {}) => {
  if (active) {throw Error('Close the previous isolated app first')}
  const cdpPort = await useFreePort()
  const then = performance.now()
  const child = spawn(exe, [], {
    windowsHide: true,
    env: {
      ...process.env,
      PROFESSOR_CHAT_QA_DATA_DIR: dataDir,
      WEBVIEW2_USER_DATA_FOLDER: profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-address=127.0.0.1 --remote-debugging-port=' + cdpPort +
        (offline ? ' --host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE localhost"' : ''),
    },
    stdio: 'ignore',
  })
  await new Promise((resolve, reject) => {
    child.once('spawn', resolve)
    child.once('error', reject)
  })
  try {
    const cdp = await connectWebView(cdpPort)
    active = { child, cdp }
    await until(() => cdp.eval('!!document.querySelector("textarea[aria-label]")').catch(() => false), 'Input did not become available')
    await cdp.eval(appActions, false)
    const elapsedMs = Math.round(performance.now() - then)
    assert.ok(fs.existsSync(sqlitePath), 'The candidate must write the isolated SQLite path before QA actions')
    const profileChildren = fs.readdirSync(profile)
    assert.ok(profileChildren.length, 'The candidate must create its isolated WebView2 profile before QA actions')
    const fonts = await cdp.eval(`Promise.all(performance.getEntriesByType('resource')
      .filter(entry => /\\.woff2?(?:$|\\?)/.test(entry.name))
      .map(async entry => ({
        name: new URL(entry.name).pathname.split('/').at(-1),
        bytes: await fetch(entry.name).then(response => response.arrayBuffer()).then(buffer => buffer.byteLength).catch(() => null),
      })))`)
    return { elapsedMs, webView: await cdp.eval('navigator.userAgent'), fonts }
  } catch (error) {
    active?.cdp.close()
    active = undefined
    killApp(child)
    throw error
  }
}

const exitApp = async (crash = false) => {
  if (!active) {return}
  const { child, cdp } = active
  active = undefined
  cdp.close()
  if (crash) {
    killApp(child)
  } else {
    wmClosePid(child.pid)
  }
  try {
    await until(() => child.exitCode !== null || child.signalCode !== null, 'Isolated app did not terminate', 10000)
    if (!crash) {assert.equal(child.exitCode, 0, 'Graceful Windows exit failed')}
  } finally {
    if (child.exitCode === null && child.signalCode === null) {killApp(child)}
  }
  await sleep(700)
}

const setProtocol = async (protocol) => {
  await evalUi(`localStorage.setItem('chat-demo:api-protocol', ${q(protocol)})`)
  await exitApp()
  await launch()
}

const freshChat = async () => {
  await click('New chat|新建对话|新对话', 'aside button')
  await sleep(150)
}

const recentAssistant = async (title) => {
  const summary = (await summaries()).find((session) => session.title === title)
  if (!summary) {return null}
  const { session } = await snapshot(summary.id)
  return session?.messages.filter((message) => message.role === 'assistant').at(-1)
}

const latestSession = async () => {
  const list = (await summaries()).sort((a, b) => b.updatedAt - a.updatedAt)
  assert.ok(list[0], 'No session persisted')
  return snapshot(list[0].id)
}

const terminalReply = (question) => until(async () => {
  const latest = await latestSession()
  const reply = latest.session?.messages.at(-1)
  return latest.session?.messages.at(-2)?.content === question &&
    reply && !['pending', 'streaming'].includes(reply.status) ? { ...latest, reply } : null
}, 'No persisted terminal reply for ' + question)

const openSettings = async (label) => {
  await click('Settings|设置')
  await until(dialogs, 'Settings did not open')
  if (label) {await click(label, '[role=tab]')}
  await sleep(120)
}

const exportUsingDialog = async (button, filename) => {
  const target = path.join(sandbox, 'exports', filename)
  const promise = spawnSaveAsDriver(active.child.pid, target)
  // Dialog watcher runs concurrently. Its failure is handled after the click.
  void promise.catch(() => {})
  await click(button)
  await promise
  return target
}

const attachArchive = async (bytes, filename) => {
  await evalUi(`qa.file(document.querySelector('[role=dialog] input[type=file]'), ${q(filename)}, ${q(Array.from(bytes))}, 'application/zip')`)
}

const reportDiagnostics = (data) => ({
  platform: data.platform, arch: data.arch, appVersion: data.appVersion,
  storageEngine: data.storageEngine, counts: data.counts, migratedFromIndexedDb: data.migratedFromIndexedDb,
})

const cleanupCredentials = async () => {
  if (!active && (connectionOnly || ownsChatCredential || imageCredential || ownsMcpCredential)) {await launch()}
  if (connectionOnly && active) {
    const entries = await evalUi("JSON.parse(localStorage.getItem('chat-demo:model-services-v1') || '[]')")
    for (const profile of entries) {
      if (!profile.id.startsWith('model-') || ![mock.baseUrl, mock.baseUrl + '/v1'].includes(profile.baseUrl)) { continue }
      const slot = 'chat-profile-v1-' + createHash('sha256').update(profile.baseUrl).update(Buffer.from([0])).update(profile.id).digest('hex')
      await rawInvoke('windows_credential_delete', { serviceId: slot })
      assert.equal(await rawInvoke('model_credential_status', { baseUrl:profile.baseUrl, serviceId:profile.id }), false)
    }
  }
  if (imageCredential) {
    await rawInvoke('windows_credential_delete', { serviceId: imageCredential })
  }
  if (ownsChatCredential) {
    const serviceId = 'chat-v1-' + createHash('sha256').update(mock.baseUrl).digest('hex')
    await rawInvoke('windows_credential_delete', { serviceId })
    assert.equal(await rawInvoke('model_credential_status', { baseUrl: mock.baseUrl }), false)
  }
  if (ownsMcpCredential) {
    await rawInvoke('windows_credential_delete', { serviceId: 'tool-mcp-v1' })
  }
  report.isolatedCredentialCleanup = true
}
const seedLegacySchema = async () => {
  assert.equal(await rawInvoke('model_credential_status', { baseUrl: mock.baseUrl }), false)
  ownsChatCredential = true
  await evalUi(`(async () => {
    localStorage.setItem('chat-demo:locale', 'en-US');
    localStorage.setItem('chat-demo:api-base-url', ${q(mock.baseUrl)});
    localStorage.setItem('chat-demo:api-protocol', 'messages');
    localStorage.setItem('chat-demo:api-key', ${q(mock.fixture.state.expectedChatKey)});
    const req = indexedDB.open('chat-demo');
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const table of ['sessions', 'files', 'sessionsStaging', 'filesStaging']) {
        if (!db.objectStoreNames.contains(table)) db.createObjectStore(table, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('sessionSummaries')) {
        const s = db.createObjectStore('sessionSummaries', { keyPath: 'id' });
        s.createIndex('fileIds', 'fileIds', { multiEntry: true });
      }
    };
    const db = await new Promise((res, rej) => {
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
    const id = 'qa-legacy-1';
    const file = { id: 'qa-legacy-notes', serverId: null, name: 'legacy-notes.txt', size: 21, isImage: false, mimeType: 'text/plain' };
    const fileBlob = new Blob(['Historical QA notes.'], { type: file.mimeType });
    const messages = [
      { id: 'qa-root', parentId: null, selectedChildId: 'qa-branch-2', role: 'user', content: 'Original question', files: [file], createdAt: 1700000000100 },
      { id: 'qa-branch-1', parentId: 'qa-root', role: 'assistant', createdAt: 1700000000200, model: 'deepseek-flash', prefix: true, status: 'done', blocks: [{ type: 'text', text: 'Branch 1 Answer' }] },
      { id: 'qa-branch-2', parentId: 'qa-root', role: 'assistant', createdAt: 1700000000300, model: 'deepseek-v4-pro', prefix: true, status: 'done', blocks: [{ type: 'text', text: 'Branch 2 Answer' }] },
    ];
    const summary = { id, title: 'Legacy 0.1.2 Branched Chat', createdAt: 1700000000000, updatedAt: 1700000001000 };
    const tx = db.transaction(['sessions', 'sessionSummaries', 'files'], 'readwrite');
    tx.objectStore('files').put({ id: file.id, blob: fileBlob });
    tx.objectStore('sessions').put({ ...summary, rootMessageId: 'qa-root', messages });
    tx.objectStore('sessionSummaries').put({ ...summary, fileIds: [file.id] });
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = reject; });
    db.close();
  })()`)
  await sleep(1500)
  await exitApp()
  // Only the newly created fixture directory is reset. Never use a normal app profile.
  assert.ok(fs.realpathSync(dataDir).startsWith(fs.realpathSync(sandbox) + path.sep))
  for (const suffix of ['', '-wal', '-shm']) {
    fs.rmSync(sqlitePath + suffix, { force: true })
  }
  const reopened = await launch()
  await until(() => rawInvoke('model_credential_status', { baseUrl: mock.baseUrl }), 'Migrated fixture credential unavailable')
  await until(() => bodyHas('Legacy 0.1.2 Branched Chat'), 'Legacy history was not migrated')
  const metadata = await diagnostics()
  assert.equal(metadata.appVersion, candidateVersion)
  assert.equal(metadata.migratedFromIndexedDb, true)
  assert.equal(await evalUi("localStorage.getItem('chat-demo:api-key')"), null)
  await click('Legacy 0.1.2 Branched Chat', 'aside button')
  await waitText('Branch 2 Answer')
  assert.ok(await bodyHas('legacy-notes.txt'))
  assert.deepEqual((await snapshot('qa-legacy-1')).session.messages.filter((m) => m.role === 'assistant').map((m) => m.id),
    ['qa-branch-1', 'qa-branch-2'])
  return { installMode: 'fixture 0.1.2 IndexedDB schema in isolated WebView2 profile', reopened, metadata: reportDiagnostics(metadata) }
}

const checkProtocol = async (protocol, marker) => {
  await setProtocol(protocol)
  await freshChat()
  const question = 'Windows native ' + protocol + ' verification'
  await send(question)
  await waitText(marker)
  const { reply, revision } = await terminalReply(question)
  assert.equal(reply.protocol, protocol)
  assert.equal(reply.status, 'done')
  assert.ok(reply.blocks.some((block) => block.type === 'thinking'))
  assert.ok(reply.usage?.output_tokens > 0 || reply.usage?.outputTokens > 0)
  return { revision, status: reply.status, stopReason: reply.stopReason, usage: reply.usage, blocks: reply.blocks.map((block) => block.type) }
}

const checkModelBalance = async () => {
  const status = await rawInvoke('model_credential_verify', {
    baseUrl: mock.baseUrl,
    secret: mock.fixture.state.expectedChatKey,
    serviceId: null,
  })
  assert.equal(status, 200)
  await openSettings()
  await click('Check|查询', '[role=dialog] button')
  await waitText('42.50')
  await closeDialog()
  return { verifiedStatus: status, mockBalance: '42.50' }
}

const checkWebSource = async () => {
  await evalUi(`[...document.querySelectorAll('span')].find(span =>
    /1 web page|1 个网页/.test(span.textContent)).click()`)
  await click('Read source|阅读原文', 'aside button')
  await waitText('Full source article content loaded inline')
  await evalUi(`document.querySelector('aside[aria-label*="source"] button[aria-label*="Close"],aside[aria-label*="来源"] button[aria-label*="关闭"]')?.click()`)
  return { originalReadInline: true }
}

const checkPromptPresets = async () => {
  const conversationRequestCount = mock.fixture.state.requests.length
  await click('Save as prompt|存为预设')
  await until(dialogs, 'Save prompt dialog did not open')
  await evalUi(`qa.value(document.querySelector('[role=dialog] input'), 'Windows QA Prompt')`)
  await sleep(100)
  await click('Save|保存', '[role=dialog] button')
  await until(async () => (await dialogs()) === 0, 'Prompt editor did not close')
  await click('Quick prompts|快捷提问')
  const rowAction = (title, label) => evalUi(`(() => {
    const row = [...document.querySelectorAll('[role=dialog] li')].find(element => element.querySelector('strong')?.textContent === ${q(title)});
    return qa.click(${q(label)}, 'button', row);
  })()`)
  await rowAction('Windows QA Prompt', 'Duplicate|复制')
  await evalUi(`qa.value(document.querySelector('[role=dialog] input'), 'Windows QA Prompt Copy')`)
  await evalUi(`qa.value(document.querySelector('[role=dialog] textarea'), 'Windows edited preset fixture')`)
  await sleep(100)
  await click('Save|保存', '[role=dialog] button')
  await rowAction('Windows QA Prompt Copy', 'Insert into draft|填入草稿')
  await until(async () => (await dialogs()) === 0, 'Prompt picker did not close')
  assert.equal(mock.fixture.state.requests.length, conversationRequestCount, 'Preset insertion sent a request')
  const input = 'document.querySelector(\'textarea[aria-label="Message input"], textarea[aria-label="输入消息"]\')'
  assert.equal(await evalUi(input + '.value'), 'Windows edited preset fixture')
  await evalUi(`(() => { const box = ${input}; box.focus(); box.setSelectionRange(box.value.length, box.value.length) })()`)
  await active.cdp.send('Input.dispatchKeyEvent', {
    type: 'keyDown', key: 'Enter', code: 'Enter', text: '\r', windowsVirtualKeyCode: 13, modifiers: 8,
  })
  await active.cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 8,
  })
  assert.match(await evalUi(input + '.value'), /\n$/)
  assert.equal(mock.fixture.state.requests.length, conversationRequestCount, 'Shift+Enter sent a request')
  await active.cdp.send('Input.dispatchKeyEvent', {
    type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13,
  })
  await active.cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13,
  })
  await until(() => mock.fixture.state.requests.length === conversationRequestCount + 1, 'Keyboard Enter did not submit')
  return { createdFromMessage: true, duplicatedAndEdited: true, shiftEnterInsertedNewline: true, sentByEnter: true }
}

const checkEndStatus = async (specialCase, expected, expectedStop) => {
  await freshChat()
  const question = '[CASE:' + specialCase + '] isolated Windows fixture'
  await send(question)
  const { reply: result } = await terminalReply(question)
  assert.equal(result.status, expected)
  if (expectedStop) {assert.equal(result.stopReason ?? result.error?.kind, expectedStop)}
  if (specialCase === 'TRUNCATED') {
    assert.ok(result.blocks.some((block) => block.type === 'text' && block.text.includes('Truncated partial body')))
  }
  return { status: result.status, stopReason: result.stopReason, error: result.error?.kind }
}

const checkManualStop = async () => {
  await freshChat()
  await send('[CASE:VERY_SLOW_STREAM] Windows manual stop')
  await waitText('Chunk-1')
  await click('Stop|停止生成')
  const reply = await until(async () => {
    const { session } = await latestSession()
    const latest = session?.messages.at(-1)
    return latest?.status === 'stopped' ? latest : null
  }, 'Manual stop did not persist the stopped status')
  assert.ok(reply.blocks.some((block) => block.type === 'text' && block.text.includes('Chunk-1')))
  return { status: reply.status, retainedPartial: true }
}

const checkSidebar = async () => {
  await click('Collapse sidebar|收起侧边栏')
  await click('Open sidebar|展开侧边栏', 'header button')
  await until(() => evalUi(`Boolean(qa.find('Collapse sidebar|收起侧边栏', 'aside button'))`),
    'The sidebar could not be expanded again')
  assert.ok(await evalUi('Boolean(document.querySelector("textarea[aria-label]"))'))
  return { collapsedAndReopened: true }
}

const checkCrossModel = async () => {
  await setProtocol('messages')
  await freshChat()
  await evalUi(`qa.file(document.querySelector('footer input[type=file]:not([accept="image/*"])'), 'qa-frozen-notes.txt',
    ${q(Array.from(Buffer.from('Frozen attachment bytes.')))}, 'text/plain')`)
  await until(() => evalUi(`(() => {
    const button = qa.find('Send|发送');
    const draft = document.querySelector('textarea[aria-label="Message input"]');
    return Boolean(button && !button.disabled && draft && qa.body().includes('qa-frozen-notes.txt'));
  })()`), 'The native draft did not upload its frozen attachment')
  const prompt = 'Windows phrase for frozen two-model rerun'
  await send(prompt)
  await waitText('Model=deepseek-flash answered cleanly.')
  await terminalReply(prompt)
  if (await evalUi(`Boolean(qa.find('Answer actions|回答操作'))`)) {
    await click('Answer actions|回答操作')
  }
  await until(() => evalUi(`Boolean(qa.find('Rerun with another model|用另一模型重答') && !qa.find('Rerun with another model|用另一模型重答').disabled)`),
    'Model A reply did not expose rerun controls')
  await click('Rerun with another model|用另一模型重答')
  const proOption = await evalUi(`Array.from(document.querySelectorAll('[role=dialog] button')).find(button => button.textContent.includes('deepseek-v4-pro · API'))?.textContent.trim()`)
  assert.ok(proOption, 'Model picker did not include the DeepSeek Pro API source')
  await click(proOption, '[role=dialog] button')
  await waitText('Model=deepseek-v4-pro answered cleanly.')
  const { session, revision } = await until(async () => {
    const item = await latestSession()
    const reply = item.session?.messages.at(-1)
    return reply?.model === 'deepseek-v4-pro' && reply.status === 'done' ? item : null
  }, 'Model B branch never reached a persisted done state')
  const replies = session.messages.filter((message) => message.role === 'assistant')
  assert.deepEqual(replies.map((reply) => reply.model), ['deepseek-flash', 'deepseek-v4-pro'])
  assert.ok(replies[0].turnContext && replies[1].turnContext)
  assert.equal(replies[0].parentId, replies[1].parentId)
  assert.deepEqual(replies[0].turnContext, replies[1].turnContext)
  const question = session.messages.find((message) => message.id === replies[0].parentId)
  assert.deepEqual(question.files.map((file) => file.name), ['qa-frozen-notes.txt'])
  const fileId = question.files[0].id
  assert.ok(Object.keys(question.files[0].remoteIds).length > 0)
  await click('Previous version|上一版本')
  await waitText('Model=deepseek-flash answered cleanly.')
  await exitApp()
  await launch()
  const restored = (await snapshot(session.id)).session
  assert.equal(restored.messages.find((message) => message.id === replies[0].parentId).selectedChildId, replies[0].id)
  return { sessionId: session.id, revision, models: replies.map((reply) => reply.model), sharedOriginalId: fileId }
}

const checkImages = async () => {
  const isolatedId = 'wqa-image-' + randomUUID()
  assert.equal(await rawInvoke('windows_credential_has', { serviceId: isolatedId }), false)
  imageCredential = isolatedId
  await rawInvoke('windows_credential_set', { serviceId: imageCredential, secret: mock.fixture.state.expectedImageKey })
  const config = { id: imageCredential, baseUrl: mock.baseUrl, model: 'qa-image-model', canGenerate: true, canEdit: true }
  await evalUi(`localStorage.setItem('professor-chat:image-service', ${q(JSON.stringify(config))})`)
  await exitApp()
  await launch()
  await freshChat()
  await click('Outline, export & tools|对话大纲、导出与工具')
  await click('Image Studio|图像工作室', '[role=menuitem]')
  await until(dialogs, 'Image Studio did not open')
  await evalUi(`qa.value(document.querySelector('[aria-label="Image prompt preset"]'), 'concept')`)
  await sleep(100)
  await click('Generate image|生成图片', '[role=dialog] button')
  await until(() => evalUi('Array.from(document.querySelectorAll("figure img")).some(img => img.complete && img.naturalWidth === 2)'), 'Generated image did not render')
  await closeDialog()
  await click('Edit this image|基于此图修改')
  await until(dialogs, 'Contextual image edit did not open')
  assert.ok(await evalUi('document.querySelector("[aria-label=\\\"Reference image\\\"]")?.value'))
  await evalUi(`qa.value(document.querySelector('[role=dialog] textarea'), 'Make the diagram green')`)
  await sleep(100)
  await click('Edit this image|基于此图修改', '[role=dialog] button')
  await until(() => evalUi('Array.from(document.querySelectorAll("figure img")).filter(img => img.naturalWidth === 2).length >= 3'), 'Reference and result did not render')
  await closeDialog()
  await capture('image-comparison.png')
  const { session } = await latestSession()
  const imageIds = session.messages.filter((message) => message.generatedImageId).map((message) => message.generatedImageId)
  assert.equal(imageIds.length, 2)
  assert.deepEqual([mock.fixture.state.imageGenCalls, mock.fixture.state.imageEditCalls], [1, 1])
  return { imageIds, dimensions: [2, 2], model: config.model }
}

const checkProjectSourceAndChart = async () => {
  // Valid cross-reference table with page 2 stored before page 1. Readers must follow /Kids.
  let pdf = '%PDF-1.4\n'
  const offsets = [0]
  const obj = (id, content) => {
    offsets[id] = Buffer.byteLength(pdf)
    pdf += id + ' 0 obj\n' + content + '\nendobj\n'
  }
  const stream = (text) => {
    const commands = 'BT /F1 12 Tf 72 720 Td (' + text + ') Tj ET\n'
    return '<< /Length ' + Buffer.byteLength(commands) + ' >>\nstream\n' + commands + 'endstream'
  }
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>')
  obj(2, '<< /Type /Pages /Count 2 /Kids [5 0 R 3 0 R] /Resources << /Font << /F1 7 0 R >> >> /MediaBox [0 0 612 792] >>')
  obj(3, '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>')
  obj(4, stream('Page two evidence WQA 47 percent'))
  obj(5, '<< /Type /Page /Parent 2 0 R /Contents 6 0 R >>')
  obj(6, stream('First page sentinel WQA'))
  obj(7, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  const xref = Buffer.byteLength(pdf)
  pdf += 'xref\n0 8\n0000000000 65535 f \n'
  for (const offset of offsets.slice(1)) { pdf += String(offset).padStart(10, '0') + ' 00000 n \n' }
  pdf += 'trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n'
  await click('New project|新建项目')
  await evalUi(`(() => {
    const input = document.querySelector('aside input');
    qa.value(input, 'Windows QA Source Project');
    return true;
  })()`)
  await sleep(150)
  await evalUi(`document.querySelector('aside input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`)
  await waitText('Windows QA Source Project')
  await click('New chat in Windows QA Source Project')
  await evalUi(`document.querySelector('button[title="Open project workspace"]').click()`)
  await click('Add memory|新增项目记忆')
  await evalUi(`qa.value(document.querySelector('input[placeholder="Memory title…"]'), 'Windows measurement fixture')`)
  await evalUi(`qa.value(document.querySelector('textarea[placeholder="Markdown content…"]'), 'Use the confirmed voltage units in mV.')`)
  await click('Save|写入记忆', 'main button')
  await waitText('Memory saved')
  await until(() => evalUi('Boolean(document.querySelector("main input[type=file]"))'), 'Project import control missing')
  await evalUi(`qa.file(document.querySelector('main input[type=file]'), 'windows-paper.pdf', ${q(Array.from(Buffer.from(pdf)))}, 'application/pdf')`)
  await waitText('windows-paper.pdf')
  await evalUi(`qa.file(document.querySelector('main input[type=file]'), 'windows-readings.csv',
    ${q(Array.from(Buffer.from('Time (s),Voltage (mV)\n0,12\n2.5,15\n5,18\n')))}, 'text/csv')`)
  await waitText('windows-readings.csv')
  await click('Plot these data|从此数据绘图')
  await until(() => evalUi('document.querySelector("[role=dialog] canvas")?.width === 960'), 'Project plot did not render')
  await click('Save to project library|保存到项目素材库')
  await waitText('View chart')
  await capture('csv-derived-plot.png')
  await closeDialog()
  const plotModel = await evalUi(`qa.invoke('chat_storage_query', { workspace: null, action: { type: 'workspaceKvGet', key: 'm2d-workspace' } })`)
  const material = (typeof plotModel === 'string' ? JSON.parse(plotModel) : plotModel)?.assets
  const workspaceModel = typeof plotModel === 'string' ? JSON.parse(plotModel) : plotModel
  const memory = workspaceModel?.memories.find((entry) => entry.title === 'Windows measurement fixture')
  assert.ok(memory?.status === 'confirmed')
  const originalPath = path.join(dataDir, 'workspace-originals', 'live', memory.relPath)
  assert.match(fs.readFileSync(originalPath, 'utf8'), /confirmed voltage units in mV/)
  const chart = material?.find((asset) => asset.derivation?.kind === 'data-chart')
  assert.ok(chart?.sourceAssetId && chart.derivation.params?.rowCount === 3)
  assert.equal(material.find((asset) => asset.id === chart.sourceAssetId)?.name, 'windows-readings.csv')
  await evalUi(`[...document.querySelectorAll('main button')].find(button =>
    [...button.querySelectorAll('span')].some(span => span.textContent === 'windows-paper.pdf')).click()`)
  await click('Read page text|阅读该页文字')
  await evalUi(`(() => {
    const select = [...document.querySelectorAll('aside select')].find(item => item.options.length === 2);
    qa.value(select, select.options[1].value);
    return true;
  })()`)
  await waitText('Page two evidence WQA 47 percent')
  await click('Quote in draft|加入下轮提问')
  await click('Back to chat|返回当前对话')
  await until(() => evalUi('Boolean(document.querySelector("textarea[aria-label=\\"Message input\\"]"))'), 'Quote did not return to the composer')
  await click('Send|发送')
  await waitText('answered cleanly.')
  const { session } = await latestSession()
  const source = session.messages.at(-1).turnContext.sources[0]
  assert.equal(source.locator.page, 2)
  assert.match(source.text, /Page two evidence WQA/)
  const outbound = mock.fixture.state.requests.filter(({ path }) => path === '/anthropic/v1/messages').at(-1)?.body
  assert.match(outbound.system, /\[P1\].*windows-paper\.pdf/)
  assert.doesNotMatch(outbound.system, /First page sentinel WQA/)
  return { selectedPage: source.locator.page, chartSource: chart.sourceAssetId, chartRows: chart.derivation.params.rowCount,
    confirmedMarkdownOriginal: true }
}

const checkMcpTools = async () => {
  assert.equal(await rawInvoke('windows_credential_has', { serviceId: 'tool-mcp-v1' }), false,
    'Credential scope must be empty in the isolated QA namespace')
  ownsMcpCredential = true
  await rawInvoke('windows_credential_set', { serviceId: 'tool-mcp-v1', secret: mock.fixture.state.expectedMcpKey })
  const settings = { mcpEndpoint: mock.baseUrl + '/mcp', searchEndpoint: '', maxSteps: 8, maxAttempts: 3 }
  await evalUi(`localStorage.setItem('professor-chat:tool-services', ${q(JSON.stringify(settings))})`)
  await exitApp()
  await launch()
  await evalUi(`document.querySelector('button[aria-label*="tools"],button[aria-label*="工具"]').click()`)
  await click('Docs & MCP tools|文档与 MCP 工具', '[role=menuitem]')
  await click('Connect MCP & Discover Tools|连接 MCP 并发现工具')
  await waitText('MockDocMCP')
  const choose = (name) => evalUi(`(() => {
    const source = document.querySelector('[role=dialog] select');
    qa.value(source, Array.from(source.options).find(option => option.textContent.includes(${q(name)})).value);
    return true;
  })()`)
  await choose('windows-readings.csv')
  await evalUi(`qa.value(document.querySelector('[role=dialog] input[placeholder="Value"]'), 'updated')`)
  await sleep(100)
  await click('Edit spreadsheet|修改表格')
  await waitText('windows-readings-edited.csv')
  await waitText('attempts=2')
  await choose('windows-paper.pdf')
  await evalUi(`qa.value(document.querySelectorAll('[role=dialog] select')[1], 'markdown')`)
  await sleep(80)
  await click('Convert format|格式转换')
  await waitText('windows-paper.md')
  await closeDialog()
  const executions = mock.fixture.state.mcpExecutedKeys.size
  assert.equal(executions, 2)
  await exitApp()
  await launch()
  await sleep(600)
  assert.equal(mock.fixture.state.mcpExecutedKeys.size, executions, 'Completed MCP writes replayed after restart')
  return { executedWrites: executions, retryAttempts: [...mock.fixture.state.mcpCallAttempts.values()] }
}

const checkForegroundRecovery = async (crash) => {
  await setProtocol('messages')
  await freshChat()
  const question = '[CASE:VERY_SLOW_STREAM] ' + (crash ? 'Windows isolated crash' : 'Windows isolated minimize and close')
  await send(question)
  const current = await until(async () => {
    const { session } = await latestSession()
    const reply = session?.messages.at(-1)
    return session?.messages.at(-2)?.content === question &&
      reply?.blocks.some((block) => block.type === 'text' && block.text.includes('Chunk-1')) ? session : null
  }, 'No checkpointed stream data')
  if (!crash) {
    windowMinimizeAndResize(active.child.pid)
    await until(async () => {
      const { session } = await snapshot(current.id)
      return session?.messages.at(-1).blocks.some((block) => block.type === 'text' && block.text.includes('Chunk-2'))
    }, 'No subsequent stream segment was saved while minimized')
  }
  if (crash) {await exitApp(true)}
  else {await exitApp()}
  await launch()
  const { session } = await snapshot(current.id)
  const reply = session?.messages.at(-1)
  assert.ok(reply.blocks.some((block) => block.type === 'text' && block.text.includes('Chunk-1')))
  if (!crash) {
    assert.ok(reply.blocks.some((block) => block.type === 'text' && block.text.includes('Chunk-2')))
  }
  assert.equal(reply.status, crash ? 'error' : 'stopped')
  if (crash) {assert.equal(reply.error?.kind, 'interrupted')}
  return { status: reply.status, error: reply.error?.kind ?? null, retainedWhileMinimized: !crash }
}
const checkFont = async () => {
  await openSettings('Appearance|外观')
  await click('Download font pack|下载字体包')
  const fonts = await until(async () => {
    const result = await rawInvoke('windows_font_list')
    return result.find((font) => font.fontId === 'source-han-serif-sc')
  }, 'The packaged font download did not complete within 55 seconds', 55000)
  await click('Reading font|正文字体')
  await click('Source Han Serif|思源宋体', '[role=option]')
  await until(() => evalUi("[...document.fonts].some(font => font.family.includes('Source Han Serif') && font.status === 'loaded')"),
    'Installed font was not activated')
  await closeDialog()
  await exitApp()
  const offline = await launch({ offline: true })
  await until(() => evalUi("[...document.fonts].some(font => font.family.includes('Source Han Serif') && font.status === 'loaded')"),
    'Cached font was not available on offline WebView startup')
  await openSettings('Appearance|外观')
  await click('Remove font pack|移除字体包')
  await until(async () => !(await rawInvoke('windows_font_list')).some((font) => font.fontId === 'source-han-serif-sc'),
    'Font original was not removed')
  await until(() => evalUi(`document.querySelector('button[aria-label="Reading font"]')?.innerText.includes('System default')`),
    'Removing active font did not restore the system font')
  await closeDialog()
  return { downloadedBytes: fonts.sizeBytes, sha256: fonts.sha256, offline }
}

const checkBundledPlex = async () => {
  await openSettings('Appearance|外观')
  await click('Code font|代码字体')
  await click('IBM Plex Mono', '[role=option]')
  const result = await evalUi(`(async () => {
    const faces = await document.fonts.load('400 14px "IBM Plex Mono Latin"', 'const fixture = 1;');
    const entry = performance.getEntriesByType('resource').find((resource) => /IBMPlexMono-Regular-Latin1.*\\.woff2/.test(resource.name));
    const bytes = entry ? (await (await fetch(entry.name)).arrayBuffer()).byteLength : 0;
    return {
      loaded: faces.some((face) => face.family.includes('IBM Plex Mono Latin') && face.status === 'loaded'),
      resource: entry ? new URL(entry.name).pathname.split('/').at(-1) : null,
      bytes,
      activated: getComputedStyle(document.documentElement).getPropertyValue('--font-mono').includes('IBM Plex Mono Latin'),
    };
  })()`)
  assert.ok(result.loaded && result.activated)
  assert.equal(result.bytes, 17544)
  await closeDialog()
  return result
}

const checkBackup = async () => {
  await openSettings('Storage & Backup|存储与备份')
  const workspaceZip = await exportUsingDialog('Backup v2|备份工作区', 'fixture-workspace.zip')
  const baselineZip = await exportUsingDialog('Download|下载', 'fixture-baseline.zip')
  const fixtureKey = mock.fixture.state.expectedChatKey
  const files = exec('7z.exe', ['l', '-slt', workspaceZip])
  assert.ok(files.includes('extensions.json'), 'The backup does not contain a workspace index')
  const strings = execFileSync('7z.exe', ['x', '-so', workspaceZip, '*.json', '-r'], { windowsHide: true })
  assert.equal(strings.includes(fixtureKey), false, 'Fixture chat credential was written to workspace backup')
  assert.equal(strings.includes(mock.fixture.state.expectedImageKey), false, 'Fixture image credential was written to workspace backup')
  const before = await summaries()
  await attachArchive(Buffer.from('not a ZIP'), 'corrupted.zip')
  await until(() => evalUi("/corrupt|unreadable|damaged|import failed|could not|invalid|损坏|无法解析/i.test(qa.body())"),
    'No readable error for damaged archive')
  assert.deepEqual(await summaries(), before, 'Damaged archive changed the workspace')
  await attachArchive(fs.readFileSync(baselineZip), 'fixture-baseline.zip')
  await click('Import|确认导入')
  await until(() => evalUi("/Imported [0-9]+ chat|已导入/.test(qa.body())"), 'Baseline ZIP did not import')
  await attachArchive(fs.readFileSync(workspaceZip), 'fixture-workspace.zip')
  await waitText('SHA-256')
  const entry = new Promise((resolve) => {
    const watcher = (event) => {
      if (JSON.parse(event.data).method === 'Runtime.executionContextsCleared') {
        active.cdp.ws.removeEventListener('message', watcher)
        resolve()
      }
    }
    active.cdp.ws.addEventListener('message', watcher)
  })
  await click('Restore New Workspace Copy|打开为新工作区副本').catch(() => {})
  await Promise.race([entry, sleep(2500)])
  await until(() => active.cdp.eval('Boolean(document.querySelector("textarea[aria-label]"))').catch(() => false),
    'Application did not reopen the restored copy')
  await evalUi(appActions)
  assert.ok(await bodyHas('Legacy 0.1.2 Branched Chat'), 'Restored copy does not show migrated sessions')
  assert.equal(await rawInvoke('model_credential_status', { baseUrl: mock.baseUrl }), true)
  const originals = path.join(dataDir, 'workspace-originals')
  const restored = fs.readdirSync(originals).find((entry) => entry.startsWith('copy-'))
  assert.ok(restored, 'No independent workspace memory directory was created')
  const restoredDirectory = path.join(originals, restored)
  const restoredMarkdown = fs.readdirSync(restoredDirectory, { recursive: true })
    .filter((file) => file.endsWith('.md'))
  assert.ok(restoredMarkdown.some((file) =>
    /confirmed voltage units in mV/.test(fs.readFileSync(path.join(restoredDirectory, file), 'utf8'))))
  const imageMetadata = exec('7z.exe', ['x', '-so', workspaceZip, 'images.json'])
  assert.ok(imageMetadata.includes('qa-image-model') && imageMetadata.includes('sourceAssetId'))
  await openSettings('Storage & Backup|存储与备份')
  const diagnosticFile = await exportUsingDialog('Diagnostics|导出诊断', 'fixture-diagnostics.json')
  const diagnostic = JSON.parse(fs.readFileSync(diagnosticFile, 'utf8'))
  assert.ok(diagnostic.host || diagnostic.platform)
  await closeDialog()
  return { v2: fs.statSync(workspaceZip).size, baseline: fs.statSync(baselineZip).size, recovered: true,
    damagedArchivePreservedOriginal: true, credentialsOutsideArchive: true, independentMemoryOriginalRecovered: true,
    diagnosticsBytes: fs.statSync(diagnosticFile).size }
}

try {
  exec('7z.exe', ['x', '-y', '-o' + payload, installer, 'professor-chat.exe'])
  assert.ok(fs.existsSync(exe), 'Exact candidate does not contain a root professor-chat.exe')
  assert.ok(fs.readFileSync(exe).includes('PROFESSOR_CHAT_QA_DATA_DIR'), 'Candidate lacks the Windows QA data isolation capability')
  report.payloadSha256 = hash(exe)
  const manifestPath = path.join(path.dirname(installer), 'manifest.json')
  if (fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, ''))
    if (manifest.sourceWorkspace) {
      const stagedUi = path.join(manifest.sourceWorkspace, 'dist')
      if (fs.existsSync(stagedUi)) {
        const fontFiles = fs.readdirSync(stagedUi, { recursive: true }).filter((file) => /\.woff2?$/i.test(file))
        report.bundledFonts = fontFiles.map((file) => ({ name: path.basename(file), bytes: fs.statSync(path.join(stagedUi, file)).size }))
      }
    }
  }
  mock = await makePrivateMock()
  await caseOf('cleanOfflineBoot', async () => {
    const metrics = await launch({ offline: true })
    const metadata = await diagnostics()
    assert.equal(metadata.appVersion, candidateVersion)
    assert.equal(metadata.counts.sessions, 0)
    return { ...metrics, metadata: reportDiagnostics(metadata) }
  })
  if (active && connectionOnly) {
    testRunAttempted = true
    await caseOf('apiSetupNativeColdRestartAndScopedRemoval', () => checkWindowsConnectionCandidate({
      mock, evalUi, click, until, waitText, dialogs, closeDialog, rawInvoke, exitApp, launch, freshChat, send,
      terminalReply, sleep, openSettings, capture,
    }))
  } else if (active) {
    testRunAttempted = true
    await caseOf('legacySchemaMigrationAndWindowsCredential', seedLegacySchema)
    await caseOf('nativeModelVerificationAndMockBalance', checkModelBalance)
    await caseOf('messages', () => checkProtocol('messages', 'Model=deepseek-flash answered cleanly.'))
    await caseOf('webCitationReadsOriginal', checkWebSource)
    await caseOf('promptPresetsAndWebViewKeyboardEvents', checkPromptPresets)
    await caseOf('chatCompletions', () => checkProtocol('chat-completions', 'ChatCompletions reply'))
    await caseOf('responses', () => checkProtocol('responses', 'Responses output verified.'))
    await caseOf('crossModelBranch', checkCrossModel)
    for (const [name, status, reason] of [
      ['MAX_TOKENS', 'done', 'max_tokens'],
      ['REFUSAL', 'done', 'refusal'],
      ['AUTH_FAIL', 'error'],
      ['STREAM_ERROR', 'error'],
      ['TRUNCATED', 'error'],
    ]) {
      await caseOf('messages-' + name.toLowerCase(), () => checkEndStatus(name, status, reason))
    }
    await caseOf('messages-manualStop', checkManualStop)
    await caseOf('windowsSidebarCollapseAndRestore', checkSidebar)
    await caseOf('imageGenerationAndEdit', checkImages)
    await caseOf('projectExactPdfPageAndDataChart', checkProjectSourceAndChart)
    await caseOf('mcpEditRetryConvertAndRestart', checkMcpTools)
    await caseOf('minimizeAndGracefulClose', () => checkForegroundRecovery(false))
    await caseOf('abruptTermination', () => checkForegroundRecovery(true))
    await caseOf('backupRestoreCorruptionAndDiagnostics', checkBackup)
    await caseOf('fontDownloadOfflineRestoreAndRemove', checkFont)
    await caseOf('bundledIbmPlexMonoResource', checkBundledPlex)
  }
} catch (error) {
  report.startupError = error.message
} finally {
  if (testRunAttempted) {await caseOf('deleteOnlyTestCredentialSlots', cleanupCredentials)}
  await exitApp().catch((error) => {report.exitError = error.message})
  mock?.proxy.closeAllConnections()
  mock?.proxy.close()
  await mock?.fixture.close()
  writeReport()
  console.log(output)
  if (report.startupError || report.exitError || Object.values(report.cases).some((item) => item.status === 'failed')) {
    process.exitCode = 1
  } else {
    const parent = fs.realpathSync(tmpdir())
    const isolated = fs.realpathSync(sandbox)
    assert.ok(path.dirname(isolated) === parent && path.basename(isolated).startsWith('professor-chat-wqa-'))
    fs.rmSync(isolated, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 })
  }
}
