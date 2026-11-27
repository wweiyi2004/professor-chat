import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { makeSolidPng, startMockSuite } from '../output/final/mock_suite.mjs'

const [serial, apk, reportPath, oldApk] = process.argv.slice(2)
const notificationProbe = process.env.PC_QA_NOTIFICATION_PROBE
const probePackage = 'app.professorchat.qa.notification'
const probeListener = `${probePackage}/.ProbeListener`
const setupOnly = process.env.PC_QA_SETUP_ONLY === '1'
const selectedCases = new Set((process.env.PC_QA_CASES ?? '').split(',').filter(Boolean))
const selected = (name) => !setupOnly && (!selectedCases.size || selectedCases.has(name))
const upgradeOnly = !setupOnly && selectedCases.size === 1 && selectedCases.has('upgrade')
assert.match(serial ?? '', /^emulator-55[0-9]{2}$/, 'Pass the isolated read-only emulator serial')
assert.ok(apk && reportPath, 'Usage: check_native_lifecycle.mjs <serial> <apk> <report> [old-apk]')
if (upgradeOnly)
  assert.ok(oldApk && existsSync(oldApk), 'A signed old APK is required for the upgrade check')
const app = 'app.professorchat.client'
const activity = `${app}/.MainActivity`
const sdk = process.env.ANDROID_HOME || path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk')
const adbExe = path.join(sdk, 'platform-tools', 'adb.exe')
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
const result = { candidate: { file: path.basename(apk), sha256: sha256(apk) }, serial, cases: {} }
const adb = (...args) =>
  execFileSync(adbExe, ['-s', serial, ...args], {
    encoding: 'utf8',
    timeout: 30_000,
    maxBuffer: 8 * 1024 * 1024,
  }).trim()
const shell = (command) => adb('shell', command)
const tryShell = (command) => {
  try {
    return shell(command)
  } catch {
    return ''
  }
}

// Require a dedicated read-only emulator process before resetting any app data.
const consoles = execFileSync(
  'powershell.exe',
  [
    '-NoProfile',
    '-Command',
    `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match '(?:^|\\s)-port\\s+${serial.slice(9)}(?:\\s|$)' } | Select-Object -ExpandProperty CommandLine`,
  ],
  { encoding: 'utf8' }
)
assert.match(consoles, /(?:^|\s)-read-only(?:\s|$)/)
assert.match(consoles, /(?:^|\s)-no-snapshot-save(?:\s|$)/)

const matchUntil = async (description, read, timeout = 22_000) => {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const value = read()
    if (value) return value
    await sleep(200)
  }
  throw new Error(`Timed out checking ${description}`)
}

const decode = (text) =>
  text
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&gt;', '>')
    .replaceAll('&lt;', '<')
    .replaceAll('&amp;', '&')
const xmlPath = `/data/local/tmp/pc-qa-${randomUUID()}.xml`
const ui = () => {
  tryShell(`rm -f ${xmlPath}; uiautomator dump ${xmlPath}`)
  const xml = tryShell(`cat ${xmlPath}`)
  return Array.from(xml.matchAll(/<node\s+([^>]+)>/g), ([, raw]) => {
    const attributes = Object.fromEntries(
      Array.from(raw.matchAll(/([\w-]+)="([^"]*)"/g), ([, k, v]) => [k, decode(v)])
    )
    const bounds = /\[(\d+),(\d+)\]\[(\d+),(\d+)\]/.exec(attributes.bounds ?? '')
    const coords = bounds?.slice(1).map(Number)
    return {
      ...attributes,
      label: `${attributes.text ?? ''}\n${attributes['content-desc'] ?? ''}`,
      x: coords ? Math.round((coords[0] + coords[2]) / 2) : 0,
      y: coords ? Math.round((coords[1] + coords[3]) / 2) : 0,
    }
  }).filter(({ x, y }) => x > 0 && y > 0)
}
const byLabel = (label, widget) => (node) =>
  label.test(node.label) && (!widget || node.class?.endsWith(widget))
const waitNode = (description, predicate, timeout) =>
  matchUntil(description, () => ui().find(predicate), timeout)
const tap = ({ x, y }) => shell(`input tap ${x} ${y}`)
const openNotifications = () => shell('cmd statusbar expand-notifications')
const closeNotifications = () => tryShell('cmd statusbar collapse')
const input = (value) =>
  shell(`input text '${value.replaceAll("'", "'\\''").replaceAll(' ', '%s')}'`)
const hideKeyboard = () => {
  if (tryShell('dumpsys input_method').includes('mInputShown=true')) shell('input keyevent BACK')
}
const enter = async (node, value, clear = false) => {
  tap(node)
  await sleep(clear ? 950 : 450)
  if (clear) {
    shell('input keycombination 113 29')
    shell('input keyevent DEL')
  }
  input(value)
  await sleep(350)
}

const editor = (node) => node.class?.endsWith('EditText')
const composer = () => waitNode('chat composer', editor, 35_000)
const launch = () => shell(`am start -W -n ${activity}`)
const enableScreen = () => {
  tryShell('input keyevent WAKEUP')
  tryShell('wm dismiss-keyguard')
}
const openSidebar = async () => {
  tap(
    await waitNode('sidebar drawer button', byLabel(/Open sidebar|展开侧边栏|打开边栏/, 'Button'))
  )
  await waitNode(
    'sidebar drawer is open',
    byLabel(/Collapse sidebar|收起侧边栏|折叠侧边栏|关闭侧边栏/, 'Button')
  )
}
const pid = () => tryShell(`pidof ${app}`)
const activeService = () => /isForeground=true/.test(tryShell(`dumpsys activity services ${app}`))
const activityCallbackCount = (event) =>
  tryShell(`logcat -b events -v brief -d -s ${event}`)
    .split(/\r?\n/)
    .filter((line) => line.includes(`${app}.MainActivity`)).length
const installedPackageHash = () => {
  const installedPath = shell(`pm path ${app}`).match(
    /^package:(\/data\/app\/[^\s]+\/base\.apk)$/m
  )?.[1]
  assert.ok(installedPath, 'Located installed APK')
  return shell(`su 0 sha256sum '${installedPath}'`).split(/\s+/)[0]
}
const invokePublishedNotification = async (action) => {
  const sends = () =>
    tryShell('logcat -d -s PC_NotificationProbe')
      .split(/\r?\n/)
      .filter((line) =>
        line.includes(`Sent actual Professor Chat notification PendingIntent ${action}`)
      ).length
  const before = sends()
  shell(`am start -W -n ${probePackage}/.ProbeActivity --es qa_action ${action}`)
  await matchUntil('test listener sent the app-published PendingIntent', () => sends() > before)
}

const openSettingsDialog = async () => {
  if (!ui().some(byLabel(/^(?:Settings|设置)\s*$/m, 'Dialog'))) {
    const openSettings = ui().find(byLabel(/^(?:Settings|设置)\s*$/m, 'Button'))
    if (!openSettings) {
      tap(await waitNode('sidebar menu', byLabel(/展开侧边栏|打开边栏|Open sidebar/)))
    }
    tap(await waitNode('settings', byLabel(/^(?:Settings|设置)\s*$/m, 'Button')))
  }
}
const closeSettings = () => {
  const loaded = ui()
  const close = loaded.find(byLabel(/关闭设置|Close settings|^Close\s*$|^关闭\s*$/m, 'Button'))
  if (close) tap(close)
  else if (loaded.some(byLabel(/^(?:Settings|设置)\s*$/m, 'Dialog'))) shell('input keyevent BACK')
}
const findWithScroll = (
  predicate,
  swipe,
  timeout = 22_000,
  description = 'visible settings field'
) =>
  matchUntil(
    description,
    () => {
      const found = ui().find((node) => node.y > 330 && node.y < 1400 && predicate(node))
      if (!found) shell(swipe)
      return found
    },
    timeout
  )

const configureService = async (mock) => {
  const observed = mock.state.requests.length
  await openSettingsDialog()
  tap(await waitNode('model service settings', byLabel(/模型与服务|Models & API/)))
  const url = await findWithScroll(
    (node) => editor(node) && /https?:\/\//.test(node.label),
    'input swipe 350 1180 350 760 300'
  )
  await enter(url, mock.baseUrl, true)
  shell('input keyevent ENTER')
  await sleep(400)
  await findWithScroll(
    (node) => editor(node) && node.label.includes(mock.baseUrl),
    'input swipe 350 1180 350 760 300'
  )
  const title = ui().find(byLabel(/^(?:Settings|设置)\s*$/m, 'TextView'))
  if (title) tap(title)
  const password = await findWithScroll(
    (node) => editor(node) && (node.password === 'true' || /API Key/i.test(node.label)),
    'input swipe 350 710 350 1200 300'
  )
  assert.ok(password, 'Credential entry field is available')
  await enter(password, mock.state.expectedChatKey)
  shell('input keyevent ENTER')
  await sleep(400)
  const confirm = ui().find(byLabel(/^(?:确定|Confirm|Save API key|保存密钥)\s*$/m, 'Button'))
  if (
    confirm &&
    !mock.state.requests.slice(observed).some(({ path: endpoint }) => endpoint === '/models')
  )
    tap(confirm)
  await matchUntil('host credential validation', () =>
    mock.state.requests
      .slice(observed)
      .some(
        ({ path: endpoint, headers }) =>
          endpoint === '/models' && headers.authorization?.includes(mock.state.expectedChatKey)
      )
  )
  closeSettings()
  await matchUntil(
    'settings closed',
    () => !ui().some(byLabel(/^(?:Settings|设置)\s*$/m, 'Dialog'))
  )
  await composer()
}

const send = async (prompt, mock) => {
  const start = mock.state.requests.length
  await enter(await composer(), prompt, true)
  await waitNode('full prompt delivered to the chat editor', (node) =>
    editor(node) && node.label.includes(prompt)
  )
  const sendButton = await waitNode(
    'Send button',
    byLabel(/^(发送|Send|Send message)\s*$/m, 'Button')
  )
  tap(sendButton)
  await matchUntil('native host model request', () =>
    mock.state.requests.slice(start).some(({ path: endpoint }) => endpoint.endsWith('/messages'))
  )
  return mock.state.requests.length
}

const caseCheck = async (name, action, fatal = false) => {
  try {
    result.cases[name] = { pass: true, ...(await action()) }
  } catch (error) {
    result.cases[name] = { pass: false, error: error.message }
    // Keep activity and notification state available in the report for a targeted retry.
    result.cases[name].activity = tryShell('dumpsys activity activities')
      .split(/\r?\n/)
      .filter((line) => line.includes(app))
      .slice(-16)
    if (fatal) throw error
    console.error(`${name}: ${error.message}`)
    closeNotifications()
    tryShell('settings put global always_finish_activities 0')
    enableScreen()
    tryShell(`am force-stop ${app}`)
    launch()
    process.exitCode = 1
  } finally {
    writeFileSync(reportPath, JSON.stringify(result, null, 2))
  }
}

const journalFiles = () =>
  tryShell(`su 0 find /data/user/0/${app}/generation-streams -type f 2>/dev/null`)
const readChatDatabase = () => {
  const files = mkdtempSync(path.join(os.tmpdir(), 'pc-qa-db-'))
  const dbName = 'chat-workspace.sqlite3'
  try {
    for (const suffix of ['', '-wal']) {
      const name = dbName + suffix
      if (tryShell(`su 0 test -f /data/user/0/${app}/${name} && echo yes`) !== 'yes') continue
      const data = execFileSync(
        adbExe,
        ['-s', serial, 'exec-out', 'su', '0', 'cat', `/data/user/0/${app}/${name}`],
        {
          timeout: 15_000,
          maxBuffer: 64 * 1024 * 1024,
        }
      )
      writeFileSync(path.join(files, name), data)
    }
    const python = `
import json, sqlite3, sys
try:
    with sqlite3.connect(sys.argv[1]) as db:
        records = [json.loads(row[0]) for row in db.execute("select record from chat_sessions where bucket='live'")]
except sqlite3.OperationalError:
    records = []
print(json.dumps(records, ensure_ascii=True))
`
    return JSON.parse(
      execFileSync('python', ['-c', python, path.join(files, dbName)], { encoding: 'utf8' })
    )
  } finally {
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      rmSync(path.join(files, dbName + suffix), { force: true })
    }
    rmdirSync(files)
  }
}
const replyFor = (sessions, prompt) => {
  for (const session of sessions) {
    const question = session.messages.find(
      (message) => message.role === 'user' && message.content === prompt
    )
    const reply = session.messages.find(
      (message) => message.role === 'assistant' && message.parentId === question?.id
    )
    if (question && reply) return reply
  }
  return null
}
const textOf = (reply) =>
  (reply?.blocks ?? [])
    .filter(({ type }) => type === 'text')
    .map(({ text }) => text)
    .join('')

const mock = await startMockSuite()
try {
  await matchUntil(
    'isolated emulator boot',
    () => tryShell('getprop sys.boot_completed') === '1',
    180_000
  )
  assert.match(shell('su 0 id'), /uid=0\(root\)/, 'Read-only emulator must allow QA database reads')
  shell('settings put global always_finish_activities 0')
  shell('settings put global hide_error_dialogs 1')
  shell('settings put secure show_ime_with_hard_keyboard 1')
  tryShell('am force-stop com.google.android.apps.messaging')
  shell('wm size 720x1560')
  shell('wm density 320')
  enableScreen()
  adb('reverse', `tcp:${mock.port}`, `tcp:${mock.port}`)
  if (notificationProbe) {
    adb('install', '-r', notificationProbe)
    shell(`cmd notification allow_listener ${probeListener} 0`)
    await matchUntil('test notification listener authorized', () =>
      shell('settings get secure enabled_notification_listeners').includes(probePackage)
    )
    result.notificationMethod = 'Android test listener sent the app-published PendingIntent'
  }
  result.device = {
    api: shell('getprop ro.build.version.sdk'),
    abi: shell('getprop ro.product.cpu.abi'),
    android: shell('getprop ro.build.version.release'),
    webview: tryShell('dumpsys webviewupdate')
      .split(/\r?\n/)
      .find((line) => line.includes('Current WebView package')),
  }
  if (!upgradeOnly) {
    try {
      adb('uninstall', app)
    } catch {}
    await caseCheck(
      'cleanInstall',
      async () => {
        shell('cmd connectivity airplane-mode enable')
        shell('svc wifi disable')
        try {
          adb('install', '-g', apk)
          tryShell(`pm grant ${app} android.permission.POST_NOTIFICATIONS`)
          const start = Date.now()
          const timing = launch()
          await composer()
          const version = tryShell(`dumpsys package ${app} | grep versionName`).match(
            /versionName=(\S+)/
          )?.[1]
          assert.ok(
            version && path.basename(apk).includes(version),
            'Installed version matches candidate file'
          )
          const inputReadyMs = Date.now() - start
          const installedHash = installedPackageHash()
          assert.equal(
            installedHash,
            result.candidate.sha256,
            'Installed APK matches tested candidate'
          )
          return { inputReadyMs, timing, version, installedHash, offline: true }
        } finally {
          tryShell('cmd connectivity airplane-mode disable')
          tryShell('svc wifi enable')
        }
      },
      true
    )
    await caseCheck(
      'credentialValidation',
      async () => {
        await configureService(mock)
      },
      true
    )
  }

  if (selected('webViewRecreated'))
    await caseCheck('webViewRecreated', async () => {
      const prompt = '[CASE:VERY_SLOW_STREAM] QA-recreated'
      const sentBefore = mock.state.requests.filter(({ path: endpoint }) =>
        endpoint.endsWith('/messages')
      ).length
      await send(prompt, mock)
      const originalPid = pid()
      assert.ok(originalPid)
      await matchUntil('active dataSync foreground service', activeService)
      const destroyedBefore = activityCallbackCount('wm_on_destroy_called')
      const createdBefore = activityCallbackCount('wm_on_create_called')
      const originalScale = shell('settings get system font_scale')
      assert.match(originalScale, /^\d+(?:\.\d+)?$/)
      try {
        await matchUntil('durable native SSE bytes', () => journalFiles().includes('/stream'))
        const initial = await matchUntil('pending reply committed before recreation', () =>
          replyFor(readChatDatabase(), prompt)
        )
        // Font scale is an Android configuration change this Activity does not
        // consume. The framework destroys and creates the window without killing its process.
        shell(`settings put system font_scale ${Number(originalScale) === 1.1 ? '1.0' : '1.1'}`)
        await matchUntil(
          'activity destruction and creation with same process',
          () =>
            pid() === originalPid &&
            activityCallbackCount('wm_on_destroy_called') > destroyedBefore &&
            activityCallbackCount('wm_on_create_called') > createdBefore
        )
        const recovered = await matchUntil(
          'last replayed fragment in SQLite',
          () => {
            const reply = replyFor(readChatDatabase(), prompt)
            return reply?.status === 'done' && textOf(reply).includes('Chunk-20') && reply
          },
          35_000
        )
        assert.equal(pid(), originalPid, 'WebView recreation must retain the application process')
        assert.equal(recovered.id, initial.id)
        const storedSession = readChatDatabase().find(({ messages }) =>
          messages.some(({ id }) => id === initial.id)
        )
        const answers = storedSession?.messages.filter(
          (message) => message.role === 'assistant' && message.parentId === initial.parentId
        ).length
        assert.equal(answers, 1, 'Reattaching must retain one reply node')
        const modelRequests =
          mock.state.requests.filter(({ path: endpoint }) => endpoint.endsWith('/messages'))
            .length - sentBefore
        assert.equal(modelRequests, 1, 'Reattaching must not send the model request twice')
        const fragments = textOf(recovered).match(/Chunk-\d+/g) ?? []
        assert.deepEqual(
          fragments,
          Array.from({ length: 20 }, (_, index) => `Chunk-${index + 1}`)
        )
        return {
          pid: originalPid,
          replyId: recovered.id,
          answers,
          fragments: fragments.length,
          frameworkCallbacks: true,
          modelRequests,
        }
      } finally {
        tryShell(`settings put system font_scale ${originalScale}`)
      }
    })

  if (selected('processKilled'))
    await caseCheck('processKilled', async () => {
      const prompt = '[CASE:VERY_SLOW_STREAM] QA-cold'
      await send(prompt, mock)
      const originalPid = pid()
      await matchUntil('checkpoint or journal bytes', () => journalFiles().includes('/stream'))
      await sleep(1200)
      shell(`am force-stop ${app}`)
      assert.equal(pid(), '')
      launch()
      await composer()
      const restored = await matchUntil(
        'persisted interrupted partial reply',
        () => {
          const reply = replyFor(readChatDatabase(), prompt)
          return reply?.error?.kind === 'interrupted' && textOf(reply).includes('Chunk-1') && reply
        },
        30_000
      )
      assert.notEqual(pid(), originalPid)
      return {
        oldPid: originalPid,
        newPid: pid(),
        recoveredText: textOf(restored),
        error: restored.error.kind,
      }
    })

  if (selected('sidebarKeyboardBack'))
    await caseCheck('sidebarKeyboardBack', async () => {
      tap(
        await waitNode(
          'sidebar drawer button',
          byLabel(/Open sidebar|展开侧边栏|打开边栏/, 'Button')
        )
      )
      await waitNode('sidebar content', byLabel(/^(?:Settings|设置)\s*$/m, 'Button'))
      shell('input keyevent BACK')
      await waitNode(
        'sidebar closed by platform back',
        byLabel(/Open sidebar|展开侧边栏|打开边栏/, 'Button')
      )
      const processBefore = pid()
      tap(await composer())
      await matchUntil('soft keyboard shown', () =>
        tryShell('dumpsys input_method').includes('mInputShown=true')
      )
      const sendButton = await waitNode(
        'send visible above soft keyboard',
        byLabel(/^(?:Send|发送)\s*$/m, 'Button')
      )
      const keyboard = tryShell('dumpsys window windows')
      const imeTop = /Window\{[^\n]*InputMethod[\s\S]{0,800}?mFrame=\[\d+,(\d+)\]/.exec(
        keyboard
      )?.[1]
      assert.ok(!imeTop || sendButton.y < Number(imeTop), 'Send remains above soft keyboard')
      hideKeyboard()
      assert.equal(pid(), processBefore)
      return { sendY: sendButton.y, imeTop: imeTop ? Number(imeTop) : null, process: processBefore }
    })
  if (selected('lockscreenNotification'))
    await caseCheck('lockscreenNotification', async () => {
      await openSidebar()
      tap(
        await waitNode(
          'new session command',
          byLabel(/^(?:New chat|新建对话|新建聊天)\s*$/m, 'Button')
        )
      )
      const prompt = '[CASE:SLOW_STREAM] QA-lock'
      mock.state.slowChunkDelayMs = 3500
      await send(prompt, mock)
      await matchUntil('active dataSync foreground service', activeService)
      await openSidebar()
      tap(
        await waitNode(
          'open a different session',
          byLabel(/^(?:New chat|新建对话|新建聊天)\s*$/m, 'Button')
        )
      )
      const otherPrompt = 'QA-other-conversation'
      await send(otherPrompt, mock)
      await matchUntil(
        'saved second conversation',
        () => replyFor(readChatDatabase(), otherPrompt)?.status === 'done'
      )
      await waitNode('other conversation visible before locking', byLabel(/QA-other-conversation/))
      const sessions = readChatDatabase()
      const original = sessions.find(({ messages }) =>
        messages.some(({ content }) => content === prompt)
      )
      const alternate = sessions.find(({ messages }) =>
        messages.some(({ content }) => content === otherPrompt)
      )
      assert.ok(original && alternate && original.id !== alternate.id)
      assert.ok(activeService(), 'Original generation stays active after switching conversations')
      shell('input keyevent SLEEP')
      await matchUntil('device display asleep', () =>
        /mWakefulness=(?:Asleep|Dozing)/.test(tryShell('dumpsys power'))
      )
      const foregroundWhileLocked = activeService()
      assert.ok(foregroundWhileLocked, 'Native foreground service continues after screen lock')
      result.notificationStages = {
        originalSession: original.id,
        otherSession: alternate.id,
        foregroundWhileLocked,
      }
      await matchUntil(
        'completion notification while locked',
        () => {
          const dump = tryShell('dumpsys notification')
          return dump
            .split(/\r?\n/)
            .some(
              (line) =>
                line.includes('NotificationRecord(') &&
                line.includes(app) &&
                line.includes('professor_chat_generation_complete')
            )
        },
        65_000
      )
      result.notificationStages.completionWhileLocked = true
      enableScreen()
      await sleep(500)
      const deliveries = () =>
        tryShell('logcat -d -s ActivityTaskManager')
          .split(/\r?\n/)
          .filter((line) => line.includes('START u0 {act=app.professorchat.client.action.OPEN_SESSION'))
      const beforeTap = deliveries().length
      if (notificationProbe) {
        await invokePublishedNotification('complete')
      } else {
        openNotifications()
        const notification = await waitNode(
          'Professor Chat notification content',
          (node) => node.package === 'com.android.systemui' && /Chunk-\d+/.test(node.label),
          20_000
        )
        tap(notification)
      }
      await matchUntil(
        'operating system delivers OPEN_SESSION from notification',
        () => deliveries().length > beforeTap
      )
      result.notificationStages.launchIntentDelivered = deliveries().at(-1)
      await waitNode('original conversation reached from notification', byLabel(/QA-lock/), 22_000)
      await waitNode('final reply reached from notification', byLabel(/Chunk-16/), 22_000)
      return {
        foregroundWhileLocked,
        originalSession: original.id,
        otherSession: alternate.id,
        switchedAwayBeforeLock: true,
        routedToFinalReply: true,
      }
    })
  mock.state.slowChunkDelayMs = 350

  if (selected('notificationStop'))
    await caseCheck('notificationStop', async () => {
      const prompt = '[CASE:SLOW_STREAM] QA-stop'
      mock.state.slowChunkDelayMs = 3200
      closeNotifications()
      await send(prompt, mock)
      await matchUntil('active service with stop notification', activeService)
      if (notificationProbe) {
        await matchUntil('first fragment is persisted before Stop', () =>
          textOf(replyFor(readChatDatabase(), prompt)).includes('Chunk-1')
        )
        await invokePublishedNotification('stop')
      } else {
        openNotifications()
        const notificationUi = ui()
        const stopLabel = byLabel(/^(?:Stop|停止(?:生成)?)\s*$/im)
        let stop = notificationUi.find(stopLabel)
        if (!stop) {
          const titleIndex = notificationUi.findIndex(
            (node) =>
              node.package === 'com.android.systemui' && /Professor Chat|Chunk-\d+/.test(node.label)
          )
          const expand = notificationUi
            .map((node, index) => ({ node, distance: Math.abs(titleIndex - index) }))
            .filter(
              ({ node }) =>
                node.package === 'com.android.systemui' &&
                (node['resource-id']?.endsWith(':id/expand_button') ||
                  /^(?:Expand notification|展开通知)\s*$/m.test(node.label))
            )
            .sort((a, b) => a.distance - b.distance)[0]?.node
          if (expand) tap(expand)
          else {
            const notification = await waitNode(
              'foreground generation notification',
              byLabel(/Professor Chat|Chunk-\d+/)
            )
            shell(
              `input swipe ${notification.x} ${notification.y} ${notification.x} ${notification.y + 290} 350`
            )
          }
          stop = await waitNode('notification stop action', stopLabel, 8_000)
        }
        tap(stop)
        closeNotifications()
      }
      const reply = await matchUntil(
        'stopped, partially retained SQLite reply',
        () => {
          const response = replyFor(readChatDatabase(), prompt)
          return response?.status === 'stopped' && textOf(response).includes('Chunk-1') && response
        },
        15_000
      )
      assert.doesNotMatch(textOf(reply), /Chunk-16/)
      await matchUntil(
        'foreground service and native request closed after Stop',
        () => !activeService() && !journalFiles().includes('/stream'),
        8_000
      )
      return {
        persistedStatus: reply.status,
        receivedFragments: textOf(reply).match(/Chunk-\d+/g)?.length,
        serviceAndNativeRequestClosed: true,
      }
    })
  mock.state.slowChunkDelayMs = 350

  if (selected('shareTextAndLinkDrafts'))
    await caseCheck('shareTextAndLinkDrafts', async () => {
      const requestCount = mock.state.requests.length
      const message = 'isolated-draft-test'
      shell(
        `am start -n ${activity} -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT ${message}`
      )
      await waitNode(
        'external text appended to editable draft',
        (node) => editor(node) && node.label.includes(message)
      )
      const link = 'https://example.org/paper-draft'
      shell(
        `am start -n ${activity} -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT ${link}`
      )
      await waitNode(
        'external URL appended to editable draft',
        (node) => editor(node) && node.label.includes(link)
      )
      assert.equal(mock.state.requests.length, requestCount, 'Sharing does not submit a request')
      return { text: true, link: true }
    })

  if (selected('shareMediaDraft'))
    await caseCheck('shareMediaDraft', async () => {
      const requestCount = mock.state.requests.length
      const name = `pc-share-${randomUUID()}.png`
      const inserted = shell(
        `content insert --uri content://media/external/images/media --bind _display_name:s:${name} --bind mime_type:s:image/png`
      )
      let sourceUri = inserted.match(/content:\/\/media\/external\/images\/media\/\d+/)?.[0]
      if (!sourceUri) {
        const queried = shell(
          `content query --uri content://media/external/images/media --projection _id:_display_name --where "_display_name='${name}'"`
        )
        const id = queried.match(/_id=(\d+)/)?.[1]
        if (id) sourceUri = `content://media/external/images/media/${id}`
      }
      assert.ok(sourceUri, 'MediaStore test image URI created')
      const local = path.join(os.tmpdir(), name)
      const remote = `/data/local/tmp/${name}`
      try {
        const image = makeSolidPng(0, 80, 35)
        writeFileSync(local, image)
        adb('push', local, remote)
        shell(`content write --uri ${sourceUri} < ${remote}`)
        const media = execFileSync(
          adbExe,
          ['-s', serial, 'exec-out', 'content', 'read', '--uri', sourceUri],
          { timeout: 15_000 }
        )
        assert.deepEqual(media, image)
        shell(
          `am start -n ${activity} -a android.intent.action.SEND -t image/png -d ${sourceUri} --eu android.intent.extra.STREAM ${sourceUri} --grant-read-uri-permission`
        )
        await waitNode(
          'external image attachment in editable draft',
          byLabel(new RegExp(name.slice(0, 16)))
        )
      } finally {
        tryShell(`content delete --uri ${sourceUri}`)
        tryShell(`rm -f ${remote}`)
        rmSync(local, { force: true })
      }
      assert.equal(mock.state.requests.length, requestCount, 'Sharing does not submit a request')
      return { contentUri: true }
    })

  if (selected('onlineFont'))
    await caseCheck('onlineFont', async () => {
      const digest = '78aa7a328fd974df2d688c8a9fd74a33d8334dfa84ab24d9d11efb2ffc464117'
      const fontFiles = `/data/user/0/${app}/files/fonts`
      const openAppearance = async () => {
        await openSettingsDialog()
        tap(await waitNode('Appearance settings', byLabel(/Appearance|外观/)))
      }
      const installLabel = byLabel(/Download font pack|下载离线字体包/, 'Button')
      const removeLabel = byLabel(/Remove font pack|移除字体包/, 'Button')
      const scroll = 'input swipe 350 1180 350 740 310'
      const backScroll = 'input swipe 350 710 350 1190 310'
      await openAppearance()
      tap(await findWithScroll(installLabel, scroll, 30_000, 'font download action'))
      await waitNode('font pack downloaded and validated', removeLabel, 110_000)
      const fonts = tryShell(`su 0 find ${fontFiles} -type f`).split(/\r?\n/)
      const verified = fonts
        .map((file) => tryShell(`su 0 sha256sum ${file}`))
        .find((line) => line.startsWith(digest))
      assert.ok(verified, 'Downloaded font hash matches catalog')
      const openReadingFont = async () => {
        const readingFont = await findWithScroll(
          (node) => node.class?.endsWith('Button') && /Reading font|正文字体/.test(node.label),
          backScroll,
          30_000,
          'reading font control'
        )
        tap(readingFont)
        await waitNode('reading font picker', byLabel(/Reading font|正文字体/, 'ListView'))
      }
      const sourceHanOption = (node) =>
        node.class === 'android.view.View' && /Source Han Serif|思源宋体/.test(node.label)
      await openReadingFont()
      tap(await waitNode('Source Han Serif reading font option', sourceHanOption))
      closeSettings()
      shell('cmd connectivity airplane-mode enable')
      shell('svc wifi disable')
      try {
        shell(`am force-stop ${app}`)
        launch()
        await composer()
        await openAppearance()
        await findWithScroll(
          removeLabel,
          scroll,
          30_000,
          'cached font remove action after offline restart'
        )
        const offlineFiles = tryShell(`su 0 find ${fontFiles} -type f`)
        assert.ok(offlineFiles.includes(verified.slice(digest.length).trim()))
        await openReadingFont()
        tap(
          await waitNode(
            'installed reading font remains selected after offline restart',
            (node) => node.selected === 'true' && sourceHanOption(node)
          )
        )
        const remove = await findWithScroll(
          removeLabel,
          scroll,
          30_000,
          'installed font removal action'
        )
        tap(remove)
        await waitNode('font removed and install action restored', installLabel)
        const removed = !tryShell(`su 0 find ${fontFiles} -type f`).includes(
          verified.slice(digest.length).trim()
        )
        assert.ok(removed, 'Removed font cache is no longer present')
        await openReadingFont()
        tap(
          await waitNode(
            'reading font falls back to system',
            (node) =>
              node.selected === 'true' &&
              node.class === 'android.view.View' &&
              /System default|跟随系统/.test(node.label)
          )
        )
        closeSettings()
        return { sha256: digest, offlineRestart: true, removed, fallback: 'system' }
      } finally {
        tryShell('cmd connectivity airplane-mode disable')
        tryShell('svc wifi enable')
      }
    })

  if (selected('upgrade') && oldApk && existsSync(oldApk)) {
    await caseCheck('upgrade', async () => {
      adb('uninstall', app)
      adb('install', '-g', oldApk)
      const oldSha256 = installedPackageHash()
      assert.equal(oldSha256, sha256(oldApk))
      launch()
      await composer()
      await configureService(mock)
      const prompt = '[CASE:VERY_SLOW_STREAM] QA-upgrade'
      await send(prompt, mock)
      await matchUntil(
        'old version persisted a streaming checkpoint',
        () => {
          const reply = replyFor(readChatDatabase(), prompt)
          return reply?.status === 'streaming' && textOf(reply).includes('Chunk-1')
        },
        22_000
      )
      shell(`am force-stop ${app}`)
      const before = replyFor(readChatDatabase(), prompt)
      assert.equal(before?.status, 'streaming')
      adb('install', '-r', apk)
      assert.equal(installedPackageHash(), result.candidate.sha256)
      launch()
      await composer()
      const reply = await matchUntil('updated app marks old checkpoint interrupted', () => {
        const current = replyFor(readChatDatabase(), prompt)
        return current?.error?.kind === 'interrupted' && current
      })
      assert.equal(reply.id, before.id)
      assert.equal(textOf(reply), textOf(before))
      return {
        oldSha256,
        version: tryShell(`dumpsys package ${app} | grep versionName`),
        preservedReplyId: reply.id,
        preservedSource: textOf(reply),
      }
    })
  }
} finally {
  if (notificationProbe) {
    tryShell(`cmd notification disallow_listener ${probeListener} 0`)
    try {
      adb('uninstall', probePackage)
    } catch {}
  }
  tryShell(`rm -f ${xmlPath}`)
  tryShell('settings put global always_finish_activities 0')
  try {
    adb('reverse', '--remove', `tcp:${mock.port}`)
  } catch {}
  await mock.close()
  writeFileSync(reportPath, JSON.stringify(result, null, 2))
}
