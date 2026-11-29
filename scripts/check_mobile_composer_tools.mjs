import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { projectImport, runBrowserFixture } from './browser_ui_fixture.mjs'

const output = new URL('../output/m16-mobile/', import.meta.url)
const source = `
import { createRoot } from 'react-dom/client'
import { App } from ${projectImport('app/App.tsx')}
import { setupTheme } from ${projectImport('app/theme.ts')}
import { useChatStore } from ${projectImport('services/chat/store.ts')}
import { useImageService } from ${projectImport('services/image/config.ts')}
import { clearTurnChoices, resolveTurnOptions, turnChoiceScope, useSettings, useTurnChoices } from ${projectImport('services/settings.ts')}
import ${projectImport('app/theme.css')}
import ${projectImport('app/global.css')}

setupTheme()
useSettings.setState({ credentialReady: true, credentialConfigured: true })
useChatStore.setState({ ready: true })
window.composerFixture = {
  reset(locale, themePreference, image) {
    clearTurnChoices()
    useSettings.setState({ locale, themePreference,
      thinking: false, reasoningEffort: 'high', search: false })
    useImageService.setState({ config: image ? {
      id: 'composer-image', baseUrl: 'https://example.test', model: 'illustration', canGenerate: true, canEdit: false,
    } : null })
  },
  options() {
    return resolveTurnOptions(useSettings.getState(), undefined, useTurnChoices.getState().choices.get(turnChoiceScope(null)))
  },
  findButton(text, dialog = false) {
    const area = dialog ? [...document.querySelectorAll('[role=dialog]')].at(-1) : document.querySelector('footer')
    return [...(area?.querySelectorAll('button') ?? [])].find(button =>
      button.getClientRects().length && (button.getAttribute('aria-label') === text || button.textContent.trim() === text))
  },
  layout() {
    const input = document.querySelector('footer textarea')
    const composer = input.parentElement.getBoundingClientRect()
    const buttons = [...document.querySelectorAll('footer button')].filter(button =>
      button.getClientRects().length && button.parentElement.closest('[class*="composerBar-"]')).map(button => {
        const { left, right, top, bottom, width, height } = button.getBoundingClientRect()
        return { label: button.getAttribute('aria-label'), text: button.textContent.trim(), left, right, top, bottom, width, height }
      })
    return { buttons, cardLeft: composer.left, cardRight: composer.right, cardHeight: composer.height,
      cardBottom: composer.bottom, viewport: visualViewport.height, focused: document.activeElement === input,
      pageOverflow: document.documentElement.scrollWidth > innerWidth }
  },
}
createRoot(document.querySelector('#root')).render(<App />)
`

await mkdir(output, { recursive: true })
const report = []
await runBrowserFixture(source, async ({ evaluate, send, waitFor }) => {
  await waitFor(() => evaluate('Boolean(window.composerFixture && document.querySelector("footer textarea"))'))

  const find = (label, dialog = false) => `composerFixture.findButton(${JSON.stringify(label)}, ${dialog})`
  const click = async (label, dialog = false) => assert.ok(await evaluate(`(() => {
    const button = ${find(label, dialog)}
    if (!button || button.disabled) return false
    button.click()
    return true
  })()`), `Button unavailable: ${label}`)
  const shown = (label, dialog = false) => evaluate(`Boolean(${find(label, dialog)})`)
  const metrics = (width, height, mobile = true) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile })
  const layout = () => evaluate('composerFixture.layout()')
  const expectOption = (key, value) => waitFor(() => evaluate(`composerFixture.options().${key} === ${JSON.stringify(value)}`))
  const capture = async (filename) => {
    await evaluate('document.fonts.ready.then(() => true)')
    await new Promise((resolve) => setTimeout(resolve, 80))
    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
    await writeFile(new URL(filename, output), Buffer.from(shot.data, 'base64'))
  }
  const verifyRow = (state, labels, tag) => {
    assert.equal(state.pageOverflow, false, tag)
    assert.equal(state.buttons.length, labels.length, tag)
    for (const button of state.buttons) {
      assert.ok(labels.includes(button.label), `${tag}: ${button.label}`)
      assert.ok(button.width >= 44 && button.height >= 44, `${tag}: touch area ${JSON.stringify(button)}`)
      assert.ok(button.left >= state.cardLeft && button.right <= state.cardRight, `${tag}: button leaves composer`)
      assert.ok(button.bottom <= state.viewport, `${tag}: button below visible viewport`)
      assert.ok(Math.abs(button.top - state.buttons[0].top) < 1, `${tag}: wrapped row`)
    }
  }
  const closeDialog = async () => {
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await waitFor(() => evaluate('!document.querySelector("[role=dialog]")'))
  }

  for (const width of [320, 360, 390, 412]) {
    for (const [locale, theme, image] of [
      ['zh-CN', 'light', false], ['zh-CN', 'dark', true],
      ['en-US', 'light', true], ['en-US', 'dark', false],
    ]) {
      const zh = locale === 'zh-CN'
      const labels = {
        prompt: zh ? '快捷提问' : 'Quick prompts',
        search: zh ? '智能搜索' : 'Search',
        image: zh ? '模型生图' : 'Image tool',
        tools: zh ? '对话工具' : 'Chat tools',
        voice: zh ? '语音输入' : 'Voice input',
        send: zh ? '发送' : 'Send',
        thinking: zh ? '深度思考' : 'DeepThink',
        off: zh ? '关闭' : 'Off',
        high: zh ? '高' : 'High',
        max: zh ? '最大' : 'Max',
      }
      const tag = `${width}/${locale}/${theme}/image:${image}`
      const thread = (level) => `${labels.thinking} · ${level}`
      const expected = (level) => [labels.tools, thread(level), labels.voice, labels.send]

      await metrics(width, 760)
      await evaluate(`composerFixture.reset(${JSON.stringify(locale)}, ${JSON.stringify(theme)}, ${image})`)
      await waitFor(() => evaluate(`document.body.classList.contains('${theme}') && innerWidth === ${width} && Boolean(${find(thread(labels.off))})`))
      const resting = await layout()
      verifyRow(resting, expected(labels.off), tag)
      const mic = resting.buttons.find(button => button.label === labels.voice)
      const sendButton = resting.buttons.find(button => button.label === labels.send)
      assert.ok(sendButton.left - mic.right >= 24, tag + ': voice and send separation')

      await click(thread(labels.off))
      await waitFor(() => shown(labels.high, true))
      assert.ok(await evaluate(`${find(labels.high, true)}.getBoundingClientRect().height >= 44`))
      await click(labels.high, true)
      await expectOption('thinking', true)
      await expectOption('reasoningEffort', 'high')
      verifyRow(await layout(), expected(labels.high), `${tag}/high`)

      await click(thread(labels.high))
      await waitFor(() => shown(labels.max, true))
      if (width === 360 && zh && theme === 'dark') { await capture('360-zh-dark-thinking.png') }
      await click(labels.max, true)
      await expectOption('reasoningEffort', 'max')
      const maximum = await layout()
      verifyRow(maximum, expected(labels.max), `${tag}/max`)
      assert.equal(maximum.cardHeight, resting.cardHeight, `${tag}: stronger thinking must not grow the composer`)

      await waitFor(() => evaluate('!document.querySelector("[role=dialog]")'))
      await evaluate('document.querySelector("footer textarea").focus()')
      await metrics(width, 470)
      await waitFor(() => evaluate('Math.abs(visualViewport.height - 470) < 1'))
      await waitFor(() => evaluate(`Math.abs(composerFixture.layout().cardBottom - ${maximum.cardBottom - 290}) <= 1`))
      const withKeyboard = await layout()
      assert.equal(withKeyboard.focused, true, `${tag}: Composer focus after keyboard resize`)
      verifyRow(withKeyboard, expected(labels.max), `${tag}/short viewport`)
      assert.ok(Math.abs(withKeyboard.cardBottom - (maximum.cardBottom - 290)) <= 1, tag)
      if (width === 320 && zh && theme === 'light') { await capture('320-zh-light-max-short-viewport.png') }
      await evaluate('document.querySelector("footer textarea").blur()')
      await metrics(width, 760)
      await waitFor(() => evaluate('Math.abs(visualViewport.height - 760) < 1'))

      await click(labels.tools)
      const searchOff = labels.search + labels.off
      await waitFor(() => shown(searchOff, true))
      assert.ok(await shown(zh ? '图片' : 'Photos', true))
      assert.ok(await shown(zh ? '文件' : 'Files', true))
      assert.ok(await shown(zh ? '本轮指令' : 'Turn instructions', true))
      if (width === 390 && zh && theme === 'dark') { await capture('390-zh-dark-tools.png') }
      await click(searchOff, true)
      await expectOption('search', true)

      if (image) {
        await click(labels.tools)
        await waitFor(() => shown(labels.image + labels.off, true))
        await click(labels.image + labels.off, true)
        await expectOption('imageGeneration', true)
        verifyRow(await layout(), expected(labels.max), `${tag}/image on`)
        if (width === 412 && !zh && theme === 'light') { await capture('412-en-light-image-max.png') }
        await click(labels.tools)
        await waitFor(() => shown(labels.image + (zh ? '开启' : 'On'), true))
        await click(labels.image + (zh ? '开启' : 'On'), true)
        await expectOption('imageGeneration', false)
      }

      if (width === 320 && zh && theme === 'light' || width === 390 && !zh && theme === 'dark') {
        await click(labels.tools)
        await click(labels.prompt, true)
        await waitFor(() => evaluate(`Boolean(document.querySelector('[role=dialog]')?.textContent.includes(${JSON.stringify(labels.prompt)}))`))
        await evaluate('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))')
        await waitFor(() => shown(labels.prompt, true))
        await closeDialog()
      }

      await click(thread(labels.max))
      const turnOff = zh ? '关闭思考' : 'Turn off reasoning'
      await waitFor(() => shown(turnOff, true))
      await click(turnOff, true)
      await expectOption('thinking', false)
      assert.ok(await shown(thread(labels.off)), tag)
      report.push({ width, locale, theme, image, micSendGap: sendButton.left - mic.right, minTouch: Math.min(...maximum.buttons.map(b => b.width)),
        composerHeight: maximum.cardHeight, shortViewportHeight: withKeyboard.viewport })
    }
  }

  await metrics(1280, 760, false)
  await evaluate(`composerFixture.reset('zh-CN', 'light', true)`)
  await waitFor(() => shown('深度思考'))
  assert.ok(await shown('允许模型生图'))
  assert.equal(await shown('对话工具'), false)
})

await writeFile(new URL('regression.json', output), JSON.stringify(report, null, 2) + '\n')
console.log(`Mobile composer ${report.length}/16 scenarios passed. Report and screenshots in ${fileURLToPath(output)}`)
