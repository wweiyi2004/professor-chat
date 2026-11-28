import assert from 'node:assert/strict'
import { projectImport, runBrowserFixture } from './browser_ui_fixture.mjs'

const source = `
import {createRoot} from 'react-dom/client'
import {DefaultModelSettings} from ${projectImport('components/settings/ModelSettings.tsx')}
import {ChatInput} from ${projectImport('components/chatInput/ChatInput.tsx')}
import {useSettings, resolveTurnOptions} from ${projectImport('services/settings.ts')}
import {useChatStore} from ${projectImport('services/chat/store.ts')}
import ${projectImport('app/theme.css')}
import ${projectImport('app/global.css')}
useSettings.setState({locale:'zh-CN',credentialReady:true})
useChatStore.setState({ready:true})
window.readDefault=()=>({thinking:useSettings.getState().thinking,effort:useSettings.getState().reasoningEffort})
window.pageInstance=Math.random()
createRoot(document.querySelector('#root')).render(<><DefaultModelSettings/><ChatInput sessionId={null}/></>)
`

await runBrowserFixture(source, async ({ evaluate, waitFor, send }) => {
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1100,
    height: 760,
    deviceScaleFactor: 1,
    mobile: false,
  })
  const picker = 'document.querySelector(\'button[aria-label="默认深度思考"]\')'
  const button = 'document.querySelector(\'footer button[aria-label="深度思考"]\')'
  const on = () => evaluate(button + '.getAttribute("aria-pressed")==="true"')
  const reloaded = async () => {
    const id = await evaluate('window.pageInstance')
    await send('Page.reload', {})
    await waitFor(() =>
      evaluate(
        'window.pageInstance && window.pageInstance !== ' +
          id +
          ' && !!' +
          picker +
          ' && !!' +
          button
      )
    )
  }
  const select = async (label) => {
    await evaluate(picker + '.click()')
    const row =
      'Array.from(document.querySelectorAll(\'[role="option"]\')).find(e=>e.innerText.trim()===' +
      JSON.stringify(label) +
      ')'
    await waitFor(() => evaluate('Boolean(' + row + ')'))
    await evaluate(row + '.click()')
  }
  await waitFor(() => evaluate('Boolean(' + picker + ') && Boolean(' + button + ')'))
  assert.equal(await on(), false)
  await select('高')
  await waitFor(on)
  assert.equal(await evaluate('readDefault().effort'), 'high')
  await reloaded()
  assert.equal(await on(), true)
  await select('关闭')
  await waitFor(async () => !(await on()))
  await reloaded()
  assert.equal(await on(), false)
  await evaluate(
    "localStorage.setItem('chat-demo:reasoning-effort','max');localStorage.removeItem('chat-demo:thinking')"
  )
  await reloaded()
  assert.equal(await on(), true)
  assert.equal(await evaluate('readDefault().effort'), 'max')
  console.log(
    'Settings high enables the composer, explicit off persists, and legacy effort-only configuration restores native thinking.'
  )
})
