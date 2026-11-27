import assert from 'node:assert/strict'
import { projectImport, runBrowserFixture } from './browser_ui_fixture.mjs'

const source = `
import { createRoot } from 'react-dom/client'
import { App } from ${projectImport('app/App.tsx')}
import { setupTheme } from ${projectImport('app/theme.ts')}
import { useChatStore } from ${projectImport('services/chat/store.ts')}
import { useSettings } from ${projectImport('services/settings.ts')}
import ${projectImport('app/theme.css')}
import ${projectImport('app/global.css')}

setupTheme()
useChatStore.setState({ ready: true })
useSettings.setState({ locale: 'en-US', credentialReady: true, credentialConfigured: true })
createRoot(document.querySelector('#root')).render(<App />)
`

await runBrowserFixture(source, async ({ evaluate, waitFor, send }) => {
  const modal = 'document.querySelector(\'[role="dialog"]\')'
  const library = 'document.querySelector(\'h1\')?.textContent === "Library"'
  const marker = 'history.state?.professorChatBackLayer === true'
  const click = async (expression) => {
    await waitFor(() => evaluate(`Boolean(${expression})`))
    await evaluate(`(${expression}).click()`)
  }
  const named = (role, name) =>
    `[...document.querySelectorAll(${JSON.stringify(role)})].find((node) => node.textContent.trim() === ${JSON.stringify(name)})`
  const libraryButton = 'document.querySelector(\'[aria-label="Project assets"]\')'
  const modelButton = 'document.querySelector(\'[aria-label="Switch model"]\')'
  await waitFor(() => evaluate(`Boolean(${libraryButton}) && innerWidth < 768`))
  await click(libraryButton)
  await waitFor(() => evaluate(`${library} && ${marker}`))
  await click(named('button', 'Image Studio'))
  await waitFor(() => evaluate(`${modal}?.textContent.includes("Image Studio")`))
  await evaluate('history.back()')
  await waitFor(() => evaluate(`!${modal} && ${library} && ${marker}`))
  await evaluate('history.back()')
  await waitFor(() => evaluate(`!(${library}) && !(${marker})`))
  assert.equal(await evaluate('Boolean(document.querySelector("[aria-label=\\"Message input\\"]"))'), true)

  await click(libraryButton)
  await waitFor(() => evaluate(`${library} && ${marker}`))
  await evaluate(`${modelButton}.focus()`)
  await click(modelButton)
  await click(named('[role="menuitem"]', 'Model settings…'))
  await waitFor(() => evaluate(`${modal}?.textContent.includes("Models & Services")`))
  assert.equal(await evaluate('document.querySelector("#root").inert'), true)
  const inside = `${modal}.contains(document.activeElement)`
  for (const shift of [false, true]) {
    for (let step = 0; step < 30; step++) {
      const key = { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: shift ? 8 : 0 }
      await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key })
      await send('Input.dispatchKeyEvent', { type: 'keyUp', ...key })
      assert.equal(await evaluate(inside), true, 'Tab focus escaped Settings')
    }
  }
  await evaluate('history.back()')
  await waitFor(() => evaluate(`!${modal} && ${library} && ${marker}`))
  assert.equal(await evaluate('document.querySelector("#root").inert'), false)
  assert.equal(await evaluate(`document.activeElement === ${modelButton}`), true)
  await evaluate('history.back()')
  await waitFor(() => evaluate(`!(${library}) && !(${marker})`))
}, ['--window-size=500,850'])

console.log('Narrow-window Library → Image Studio/Settings back, Tab, and focus restoration passed.')

const nativeHookSource = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useBackLayers } from ${projectImport('app/useBackLayers.ts')}

function Fixture() {
  const [layers, setLayers] = useState(2)
  useBackLayers('android', layers > 0, () => setLayers(layers - 1))
  return <output data-layers={layers}>{layers}</output>
}
createRoot(document.querySelector('#root')).render(<Fixture />)
`

await runBrowserFixture(nativeHookSource, async ({ evaluate, waitFor }) => {
  const bridge = 'window.__professorChatHandleAndroidBack'
  await waitFor(() => evaluate(`typeof ${bridge} === 'function'`))
  const before = await evaluate('history.length')
  for (const remaining of [1, 0]) {
    assert.equal(await evaluate(`${bridge}()`), true)
    assert.equal(await evaluate('document.querySelector("output").textContent'), String(remaining))
  }
  assert.equal(await evaluate(`${bridge}()`), false)
  assert.equal(await evaluate('history.length'), before)
})
console.log('Android App bridge consumes each layer and leaves root Back to the host.')
