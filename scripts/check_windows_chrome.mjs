import assert from 'node:assert/strict'
import { projectImport, runBrowserFixture } from './browser_ui_fixture.mjs'

const source = `
import { createRoot } from 'react-dom/client'
import { TopBar } from ${projectImport('components/session/TopBar.tsx')}
import { useSettings } from ${projectImport('services/settings.ts')}
import ${projectImport('app/theme.css')}
import ${projectImport('app/global.css')}

const calls = window.captionCalls = []
const resizeListeners = new Map()
let maximized = false
window.hostResize = (nextMaximized) => {
  maximized = nextMaximized
  for (const listener of resizeListeners.values()) {
    listener({ payload: { width: 1160, height: 790 } })
  }
}
window.__TAURI_INTERNALS__ = {
  metadata: { currentWindow: { label: 'main' } },
  transformCallback: (callback) => callback,
  async invoke(command, args) {
    calls.push({ command, args: command === 'plugin:event|listen' ? { event: args.event } : args })
    if (command === 'plugin:event|listen') {
      resizeListeners.set(7, args.handler)
      return 7
    }
    if (command === 'plugin:window|is_maximized') return maximized
    if (command === 'plugin:window|toggle_maximize') window.hostResize(!maximized)
  },
}
window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
  unregisterListener: (_event, id) => resizeListeners.delete(id),
}
const root = createRoot(document.getElementById('root'))
window.setFixtureHost = (host, locale = 'en-US') => {
  window.isTauri = host !== 'browser'
  Object.defineProperty(navigator, 'userAgent', {
    configurable: true,
    value: host === 'android' ? 'Mozilla/5.0 (Linux; Android 16)' : 'Mozilla/5.0 (Windows NT 10.0)',
  })
  useSettings.setState({ locale })
  root.render(
    <main style={{ display: 'flex', flexDirection: 'column' }}>
      <div id="save-error">Save error</div>
      <TopBar key={host} />
    </main>
  )
}
window.setFixtureHost('windows')
`

await runBrowserFixture(source, async ({ evaluate, send, waitFor }) => {
  const dragRegion = '[data-tauri-drag-region="deep"]'
  const viewport = (width, deviceScaleFactor) =>
    send('Emulation.setDeviceMetricsOverride', {
      width,
      height: 700,
      deviceScaleFactor,
      mobile: false,
    })
  await viewport(1160, 1)
  await waitFor(() => evaluate(`document.querySelector('${dragRegion}') !== null`))
  assert.equal(await evaluate('document.querySelector("header").getBoundingClientRect().top'), 0)
  assert.equal(await evaluate('document.querySelectorAll("[role=group] > button").length'), 3)
  assert.equal(
    await evaluate('document.querySelector("[role=group]").getAttribute("aria-label")'),
    'Window controls'
  )

  await evaluate('document.querySelector("[aria-label=Minimize]").click()')
  await evaluate('document.querySelector("[aria-label=Maximize]").click()')
  await waitFor(() => evaluate('!!document.querySelector(\'[aria-label="Restore window"]\')'))
  await evaluate('window.hostResize(false)')
  await waitFor(() => evaluate('!!document.querySelector("[aria-label=Maximize]")'))
  await evaluate('document.querySelector(\'[aria-label="Close window"]\').click()')
  assert.deepEqual(
    await evaluate(`captionCalls
    .filter(({ command }) => /\\|(minimize|toggle_maximize|close)$/.test(command))
    .map(({ command, args }) => [command, args.label])
  `),
    [
      ['plugin:window|minimize', 'main'],
      ['plugin:window|toggle_maximize', 'main'],
      ['plugin:window|close', 'main'],
    ]
  )

  await evaluate('document.querySelector("[aria-label=Minimize]").focus()')
  await send('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Tab',
    code: 'Tab',
    windowsVirtualKeyCode: 9,
  })
  assert.equal(await evaluate('document.activeElement.getAttribute("aria-label")'), 'Maximize')
  assert.equal(await evaluate('getComputedStyle(document.activeElement).outlineStyle'), 'solid')

  for (const [width, dpi] of [
    [320, 1.5],
    [430, 1.25],
    [768, 2],
    [1160, 1],
  ]) {
    await viewport(width, dpi)
    await waitFor(() => evaluate(`window.innerWidth === ${width}`))
    for (const theme of ['celadon', 'slate']) {
      assert.equal(
        await evaluate(`(() => {
        document.documentElement.dataset.theme = '${theme}'
        const bar = document.querySelector('header')
        const canvas = document.createElement('div')
        canvas.style.background = 'var(--canvas)'
        bar.append(canvas)
        const matchesCanvas = getComputedStyle(bar).backgroundColor === getComputedStyle(canvas).backgroundColor
        canvas.remove()
        return matchesCanvas && [...bar.querySelectorAll('button')].every((button) => {
          const rect = button.getBoundingClientRect()
          return rect.width > 0 && rect.left >= 0 && rect.right <= innerWidth
        })
      })()`),
        true,
        `Caption fits at ${width}px and ${theme}`
      )
    }
  }

  await evaluate('window.setFixtureHost("windows", "zh-CN")')
  await waitFor(() => evaluate('!!document.querySelector(\'[aria-label="关闭窗口"]\')'))
  for (const host of ['android', 'browser']) {
    await evaluate(`window.setFixtureHost('${host}')`)
    await waitFor(() =>
      evaluate(`document.querySelector('header') &&
      !document.querySelector('${dragRegion}') && !document.querySelector('[role=group]')
    `)
    )
  }
})

console.log(
  'Windows caption IPC, resize state, keyboard focus, narrow layout and Android/browser isolation passed'
)
