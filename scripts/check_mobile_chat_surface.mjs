import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { projectImport, runBrowserFixture } from './browser_ui_fixture.mjs'

const output = new URL('../output/m16-mobile/', import.meta.url)
const source = `
import { createRoot } from 'react-dom/client'
import { App } from ${projectImport('app/App.tsx')}
import { setupTheme } from ${projectImport('app/theme.ts')}
import { useChatStore } from ${projectImport('services/chat/store.ts')}
import { getDraft, removeDraftAttachment, setDraftText } from ${projectImport('services/chat/drafts.ts')}
import { importWorkspaceAsset } from ${projectImport('services/project/workspace.ts')}
import { useSettings } from ${projectImport('services/settings.ts')}
import ${projectImport('app/theme.css')}
import ${projectImport('app/global.css')}

const answer = '沿湖散步时，可以选一处容易再次找到的位置，例如桥边的长椅。站定以后，先看看水面的颜色，再找一棵岸边的树，对照它在水里的倒影。\\n\\n等风吹过，留意哪一处倒影先散开。再听一会儿，把最先听见的声音和最远处的声音各记一句。\\n\\n回家以后，用两三句话记下时间、天气和最明显的变化。下次回到同一处，再翻出这条记录，就能把两次看到的细节放在一起比较。'
const reply = (id, text) => ({ id, role:'assistant', parentId:'question', createdAt:2,
  status:'done', model:'deepseek-flash', blocks:[{ type:'text', text }] })
const session = { id:'chat', title:'周末观察记录', createdAt:1, updatedAt:2, rootMessageId:'question', messages:[
  { id:'question', role:'user', content:'散步时可以观察些什么？', files:[], parentId:null, selectedChildId:'reply', createdAt:1 },
  reply('other', '另一次回答。'), reply('reply', answer),
] }
setupTheme()
useChatStore.setState({ ready:true, activeId:'chat', sessions:[session], sessionCache:{chat:session} })
useSettings.setState({ locale:'zh-CN', themePreference:'light', credentialReady:true, credentialConfigured:true,
  apiBaseUrl:'http://127.0.0.1:1', apiProtocol:'chat-completions' })
window.fixture = {
  draft: () => getDraft('chat').attachments.map(a => ({name:a.file.name, assetId:a.assetId, image:a.isImage})),
  text: () => setDraftText('chat', '把观察写成一段话。'),
  removeFiles: () => getDraft('chat').attachments.forEach(a => removeDraftAttachment('chat', a.id)),
  cancelRecording: () => useChatStore.setState({ importingHistory:true }),
  resetBusy: () => useChatStore.setState({ importingHistory:false }),
  truncated: () => useChatStore.setState({ sessionCache:{ chat:{ ...session, messages:session.messages.map(m =>
    m.id === 'reply' ? { ...m, prefix:true, stopReason:'max_tokens' } : m) } } }),
  addPhotos: async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 480; canvas.height = 320
    const ctx = canvas.getContext('2d'); ctx.fillStyle = '#a3cbbd'; ctx.fillRect(0,0,480,320)
    const blob = await new Promise(resolve => canvas.toBlob(resolve))
    const image = { projectId:null, name:'湖岸.png', mimeType:'image/png', bytes:new Uint8Array(await blob.arrayBuffer()) }
    ctx.fillStyle = '#223355'; ctx.fillRect(0,0,200,100)
    const other = await new Promise(resolve => canvas.toBlob(resolve))
    await importWorkspaceAsset({ ...image, name:'其他会话.png', sessionId:'private-chat',
      bytes:new Uint8Array(await other.arrayBuffer()) })
    return (await importWorkspaceAsset({ ...image, sessionId:'chat' })).id
  },
}
createRoot(document.querySelector('#root')).render(<App />)
`

await mkdir(output, { recursive: true })
await runBrowserFixture(source, async ({ send, evaluate, waitFor }) => {
  const visible = (area, label) => `[...document.querySelectorAll(${JSON.stringify(area + ' button')})].find(b =>
    b.getClientRects().length && (b.getAttribute('aria-label') === ${JSON.stringify(label)} || b.textContent.trim() === ${JSON.stringify(label)}))`
  const click = async (area, label) => {
    const expr = visible(area, label)
    try {
      await waitFor(() => evaluate(`Boolean(${expr} && !(${expr}).disabled)`))
    } catch (error) {
      throw Error(label + ': ' + await evaluate(`[...document.querySelectorAll(${JSON.stringify(area)})].map(el => el.innerText).join(' | ')`), { cause:error })
    }
    await evaluate(`(${expr}).click()`)
  }
  const screenshot = async name => {
    const shot = await send('Page.captureScreenshot', { format:'png', captureBeyondViewport:false })
    await writeFile(new URL(name, output), Buffer.from(shot.data, 'base64'))
  }
  const actions = '[data-message-id="reply"]'
  const dialog = '[role="dialog"]'
  for (const width of [320, 360, 390, 412, 1280]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height:760, deviceScaleFactor:1, mobile:width < 768 })
    await waitFor(() => evaluate(`innerWidth === ${width} && Boolean(${visible(actions, '回答操作')})`))
    const row = await evaluate(`[...document.querySelectorAll('${actions} [class*="bottom-"] button')].map(b => {
      const r = b.getBoundingClientRect(); return [r.left,r.right,r.top,r.height]
    })`)
    assert.equal(row.length, 5, 'copy, listen, actions and two branch arrows')
    for (const [i, [left, right, top, height]] of row.entries()) {
      assert.ok(left >= 0 && right <= width && (!i || left >= row[i-1][1]))
      assert.ok(Math.abs(top - row[0][2]) < 2)
      if (width < 768) { assert.ok(height >= 44) }
    }
    if (width < 768) {
      assert.equal(await evaluate(`[...document.querySelectorAll('header button')].filter(b => b.offsetWidth).length`), 3)
      assert.equal(await evaluate(`document.querySelector('footer').innerText.includes('本轮指令')`), false)
    }
    if (width === 390) { await screenshot('390-chat.png') }
  }
  await send('Emulation.setDeviceMetricsOverride', { width:360, height:720, deviceScaleFactor:1, mobile:true })
  await click(actions, '回答操作')
  for (const label of ['分享','用另一模型重答','为回答配图']) {
    assert.ok(await evaluate(`Boolean(${visible(dialog, label)})`))
  }
  await click(dialog, '用另一模型重答')
  await waitFor(() => evaluate(`document.querySelector('[role=dialog]').innerText.includes('用另一模型重答')`))
  await click(dialog, '关闭')
  await evaluate('fixture.truncated()')
  await click(actions, '回答操作')
  assert.ok(await evaluate(`Boolean(${visible(dialog, '继续生成')})`))
  await click(dialog, '关闭')
  await click('header', '对话大纲、导出与工具')
  assert.ok(await evaluate(`['对话大纲','导出当前分支','项目资料'].every(label =>
    [...document.querySelectorAll('[role=menuitem]')].some(item => item.textContent.trim() === label))`))
  await evaluate("document.body.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))")
  await click('footer', '对话工具')
  const filters = await evaluate(`[...document.querySelectorAll('[role=dialog] input[type=file]')].map(i => i.accept.split(','))`)
  assert.deepEqual(filters[0], ['image/*'])
  assert.ok(filters[1].includes('.pdf') && filters[1].includes('.txt') && !filters[1].includes('.png'))
  const imported = await send('Runtime.evaluate', { expression:'fixture.addPhotos()', awaitPromise:true, returnByValue:true })
  assert.ok(!imported.exceptionDetails, imported.exceptionDetails?.exception?.description)
  const assetId = imported.result.value
  await click(dialog, '图片')
  assert.equal(await evaluate(`Boolean(${visible(dialog, '其他会话.png')})`), false)
  await click(dialog, '湖岸.png')
  await waitFor(() => evaluate('fixture.draft().length === 1'))
  assert.deepEqual(await evaluate('fixture.draft()[0]'), {name:'湖岸.png',assetId,image:true})
  await waitFor(() => evaluate(`document.querySelector('footer img[alt="湖岸.png"]')?.offsetWidth === 76`))
  await click('footer', '对话工具')
  await evaluate(`(() => {
    const input = [...document.querySelectorAll('[role=dialog] input[type=file]')].find(i => i.accept.includes('.txt'))
    const data = new DataTransfer(); data.items.add(new File(['hello'], 'notes.txt', { type:'text/plain' }))
    input.files = data.files; input.dispatchEvent(new Event('change',{bubbles:true}))
  })()`)
  await waitFor(() => evaluate('fixture.draft().length === 2'))
  assert.equal(await evaluate('fixture.draft()[1].image'), false)
  await evaluate('fixture.text()')
  await click('footer', '语音输入')
  await waitFor(() => evaluate(`document.querySelector('footer [class*="spectrum-"] span')?.style.transform`))
  const meter = await evaluate(`(() => {
    const rect = el => el.getBoundingClientRect()
    const wave = rect(document.querySelector('footer [class*="spectrum-"]'))
    const bar = rect(document.querySelector('footer [class*="composerBar-"]'))
    const input = document.querySelector('footer textarea')
    return { inside: wave.left >= bar.left && wave.right <= bar.right && wave.top >= bar.top && wave.bottom <= bar.bottom,
      belowDraft: wave.top >= rect(input).bottom, text: input.value }
  })()`)
  assert.deepEqual(meter, {inside:true, belowDraft:true, text:'把观察写成一段话。'})
  await evaluate('fixture.removeFiles()')
  await waitFor(() => evaluate("!document.querySelector('footer img')"))
  await screenshot('360-recording.png')
  await evaluate('fixture.cancelRecording()')
  await waitFor(() => evaluate(`!document.querySelector('footer [class*="spectrum-"]')`))
  await evaluate('fixture.resetBusy()')
  console.log('Verified answer and branch rows at five widths, mobile header, scoped images, document selection and the recording meter.')
}, ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'])
