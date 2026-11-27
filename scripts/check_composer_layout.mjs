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

const encoder = new TextEncoder()
const data = (value) => [...encoder.encode('data: ' + value + '\\n\\n'), 0]
const packet = (message, finish_reason) =>
  data(JSON.stringify({ choices: [{ delta: { content: message }, finish_reason }] }))
let chunks
let readChunk
function queueChunk(chunk) {
  if (readChunk) {
    readChunk(chunk)
    readChunk = undefined
  } else {
    chunks.push(chunk)
  }
}

// Emulate only the HTTP plug-in's byte stream. App, IndexedDB and sendMessage remain real.
window.__TAURI_INTERNALS__ = { async invoke(command) {
  switch (command) {
    case 'plugin:http|fetch':
      chunks = []
      readChunk = undefined
      return 1
    case 'plugin:http|fetch_send': return {
      status: 200, statusText: 'OK', headers: [['Content-Type', 'text/event-stream']],
      rid: 1, url: 'https://example.test/chat/completions',
    }
    case 'plugin:http|fetch_read_body': return chunks.shift() ?? new Promise((resolve) => { readChunk = resolve })
    case 'plugin:http|fetch_cancel_body':
    case 'plugin:http|fetch_cancel': return
    default: throw Error('Unexpected IPC: ' + command)
  }
} }

setupTheme()
useChatStore.setState({ ready: true })
useSettings.setState({ credentialReady: true, credentialConfigured: true, apiProtocol: 'chat-completions' })
window.layoutFixture = {
  reset(locale) {
    chunks = []
    readChunk = undefined
    useSettings.setState({ locale })
    useChatStore.setState({ activeId: null })
  },
  write(answer) { queueChunk(packet(answer, null)) },
  finish() {
    queueChunk(packet('', 'stop'))
    queueChunk(data('[DONE]'))
    queueChunk([1])
  },
  status() {
    const { activeId, sessionCache, streaming } = useChatStore.getState()
    const session = sessionCache[activeId]
    return { reply: session?.messages.at(-1)?.status, streaming: Object.hasOwn(streaming, activeId) }
  },
}
createRoot(document.querySelector('#root')).render(<App />)
`

const textarea = 'document.querySelector("footer textarea")'
const settle = () => new Promise((resolve) => setTimeout(resolve, 190))
const measure = `(() => {
  const input = ${textarea}
  const card = input.parentElement
  const question = document.querySelector('[data-message-id]')
  const scroller = question?.parentElement.parentElement
  const top = (element) => element?.getBoundingClientRect().top
  const style = getComputedStyle(card)
  return {
    cardTop: top(card), cardBottom: card.getBoundingClientRect().bottom,
    inputTop: top(input), inputOutline: getComputedStyle(input).outlineStyle,
    inputActive: input === document.activeElement, draft: input.value,
    cardBorder: style.borderTopColor, cardOutline: style.outlineStyle,
    cardOutlineWidth: style.outlineWidth, radius: parseFloat(style.borderTopLeftRadius),
    questionTop: top(question), welcomeTop: top(document.querySelector('[class*="emptyStudio"] h1')),
    viewportTop: top(scroller), columnHeight: question?.parentElement.getBoundingClientRect().height,
    scrollTop: scroller?.scrollTop,
    maxScroll: scroller && scroller.scrollHeight - scroller.clientHeight,
  }
})()`

await runBrowserFixture(source, async ({ evaluate, send, waitFor }) => {
  await waitFor(() => evaluate('Boolean(window.layoutFixture)'))
  const keypress = async (key, code, windowsVirtualKeyCode) => {
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode })
  }
  const read = async () => {
    await settle()
    return evaluate(measure)
  }
  const near = (a, b, description) => assert.ok(Math.abs(a - b) <= 1, `${description}: ${a} vs ${b}`)
  const waitStatus = (reply) =>
    waitFor(() => evaluate(`layoutFixture.status().reply === ${JSON.stringify(reply)}`))

  for (const { width, height, locale } of [
    { width: 1280, height: 800, locale: 'en-US' },
    { width: 900, height: 620, locale: 'zh-CN' },
    { width: 390, height: 780, locale: 'zh-CN' },
    { width: 320, height: 490, locale: 'en-US' },
  ]) {
    const zh = locale === 'zh-CN'
    const mobile = width < 768
    const question = zh ? '你好，教授。' : 'Hello, Professor.'
    const answer = zh ? '你好，有什么可以帮你？' : 'Hello, how can I help?'
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile })
    await evaluate(`layoutFixture.reset(${JSON.stringify(locale)})`)
    await waitFor(() => evaluate(`Boolean(document.querySelector('[class*="emptyStudio"] h1')) && innerWidth === ${width}`))
    const welcome = await read()

    // Tab from the last welcome shortcut to the composer.
    await evaluate('Array.from(document.querySelectorAll(\'[class*="emptyStudio"] button\')).at(-1).focus()')
    for (let tab = 0; tab < 4 && !await evaluate(`${textarea} === document.activeElement`); tab++) {
      await keypress('Tab', 'Tab', 9)
    }
    await send('Input.insertText', { text: question })
    const focused = await read()
    assert.equal(focused.inputActive, true, await evaluate('document.activeElement.outerHTML.slice(0, 200)'))
    assert.equal(focused.draft, question)
    assert.equal(focused.inputOutline, 'none')
    assert.notEqual(focused.cardBorder, welcome.cardBorder)
    assert.ok(focused.radius >= 18)

    if (mobile) {
      const shorterViewport = { width, height: height - 180, deviceScaleFactor: 1, mobile }
      await send('Emulation.setDeviceMetricsOverride', shorterViewport)
      const resized = await read()
      assert.equal(resized.inputActive, true)
      assert.equal(resized.draft, question)
      near(resized.cardBottom, focused.cardBottom - 180, 'Composer follows reduced viewport')
      await send('Emulation.setDeviceMetricsOverride', { ...shorterViewport, height })
      near((await read()).cardBottom, focused.cardBottom, 'Composer returns with viewport')
    }

    await send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] })
    const contrast = await read()
    assert.equal(contrast.inputOutline, 'none')
    assert.equal(contrast.cardOutline, 'solid')
    assert.equal(contrast.cardOutlineWidth, '2px')
    await send('Emulation.setEmulatedMedia', { features: [] })

    // An Enter used to commit Chinese composition must never submit a turn.
    assert.equal(await evaluate(`${textarea}.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter', bubbles: true, cancelable: true, isComposing: true,
    }))`), true)
    assert.equal(await evaluate('layoutFixture.status().reply'), undefined)
    const sendButton = JSON.stringify(`button[aria-label="${zh ? '发送' : 'Send'}"]`)
    if (mobile) {
      await evaluate(`document.querySelector(${sendButton}).click()`)
    } else {
      await keypress('Enter', 'Enter', 13)
    }
    await waitFor(() => evaluate('layoutFixture.status().streaming'))
    const initial = await read()
    await evaluate(`layoutFixture.write(${JSON.stringify(answer)})`)
    await waitFor(() => evaluate(`document.querySelector('.ds-assistant-message-main-content')?.textContent.includes(${JSON.stringify(answer)})`))
    const partial = await read()
    await evaluate('layoutFixture.finish()')
    await waitStatus('done')
    const done = await read()
    for (const phase of [focused, initial, partial, done]) {
      near(phase.cardBottom, welcome.cardBottom, 'Composer bottom')
      near(phase.cardTop, welcome.cardTop, 'Composer top')
      near(phase.inputTop, welcome.inputTop, 'Textarea top')
    }
    near(initial.questionTop, partial.questionTop, 'First question during streaming')
    near(initial.questionTop, done.questionTop, 'First question after finishing')
    assert.ok(Math.abs(initial.questionTop - welcome.welcomeTop) <= (height < 500 ? 110 : 80),
      'First question should appear within the welcome reading area')
    assert.ok(done.questionTop >= done.viewportTop, 'Beginning of first question should remain visible')

    await evaluate(`${textarea}.focus()`)
    await send('Input.insertText', { text: zh ? '请详细说明。' : 'Please explain.' })
    await waitFor(() => evaluate(`document.querySelector(${sendButton})?.disabled === false`))
    await evaluate(`document.querySelector(${sendButton}).click()`)
    await waitFor(() => evaluate('layoutFixture.status().streaming'))
    const second = await read()
    assert.ok(done.questionTop - second.questionTop <= second.columnHeight - done.columnHeight + 1,
      'Leading space should shrink only by the height of added content')
    await evaluate(`layoutFixture.write(${JSON.stringify(answer)})`)
    await waitFor(() => evaluate('document.querySelectorAll(".ds-assistant-message-main-content").length === 2'))
    const secondShort = await read()
    assert.ok(done.questionTop - secondShort.questionTop <= secondShort.columnHeight - done.columnHeight + 1)
    const paragraphs = Array.from({ length: 50 }, (_, i) => `Paragraph ${i + 1}`).join('\n\n')
    await evaluate(`layoutFixture.write(${JSON.stringify('\n\n' + paragraphs)})`)
    await waitFor(() => evaluate('document.querySelectorAll(".ds-assistant-message-main-content")[1].textContent.includes("Paragraph 50")'))
    const long = await read()
    assert.ok(long.maxScroll > 1000)
    near(long.scrollTop, long.maxScroll, 'Long new answer follows to bottom')
    near(long.cardBottom, welcome.cardBottom, 'Composer while following')

    await evaluate('document.querySelector("[data-message-id]").parentElement.parentElement.scrollTop = 120')
    await waitFor(() => evaluate('document.querySelector("[data-message-id]").parentElement.parentElement.scrollTop === 120'))
    await settle()
    await evaluate(`layoutFixture.write(${JSON.stringify('\n\nParagraph 51')})`)
    await waitFor(() => evaluate('document.querySelectorAll(".ds-assistant-message-main-content")[1].textContent.includes("Paragraph 51")'))
    near((await read()).scrollTop, 120, 'Reading older content during stream growth')
    await evaluate('layoutFixture.finish()')
    await waitStatus('done')
    near((await read()).scrollTop, 120, 'Reading older content at completion')
    await evaluate('document.querySelector("[data-message-id]").parentElement.parentElement.scrollTop = 0')
    const history = await read()
    assert.ok(history.questionTop - history.viewportTop <= 22, 'Later history should have normal leading spacing')
    console.log(`${width}×${height} ${locale}: composer bottom ${done.cardBottom.toFixed(2)}, first question ${initial.questionTop.toFixed(2)} → ${done.questionTop.toFixed(2)}, second starts at ${second.questionTop.toFixed(2)}, history scroll ${long.maxScroll}px`)
  }
})
