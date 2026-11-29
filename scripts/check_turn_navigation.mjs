import assert from 'node:assert/strict'
import { projectImport, runBrowserFixture } from './browser_ui_fixture.mjs'

const source = `
import { createRoot } from 'react-dom/client'
import { App } from ${projectImport('app/App.tsx')}
import { setupTheme } from ${projectImport('app/theme.ts')}
import { selectSession, useChatStore } from ${projectImport('services/chat/store.ts')}
import { saveSession } from ${projectImport('services/chat/db.ts')}
import { getDraft } from ${projectImport('services/chat/drafts.ts')}
import { useSettings } from ${projectImport('services/settings.ts')}
import { requestScrollToMessage } from ${projectImport('components/modals/workspaceModalsState.ts')}
import ${projectImport('app/theme.css')}
import ${projectImport('app/global.css')}

const user = (id, content, parentId, selectedChildId) => ({
  id, role: 'user', content, files: [], createdAt: 1, parentId, selectedChildId,
})
const assistant = (id, body, parentId, selectedChildId) => ({
  id, role: 'assistant', blocks: [{type:'text',text:body}], createdAt: 1,
  status:'done', model:'deepseek-flash', parentId, selectedChildId,
})
const body = n => '## 概览 ' + n + '\\n\\n' +
  Array.from({length:20},(_,i)=>'段落 '+n+'-'+i+'。核对记录中登记的人数与到货数。').join('\\n\\n') +
  '\\n\\n' + String.fromCharCode(96).repeat(3) + 'text\\n## 代码里的标题\\n' + String.fromCharCode(96).repeat(3) +
  '\\n\\n小结 ' + n + '\\n----------\\n\\n小结内容。'
const messages = []
for(let i=1;i<=8;i++) {
  messages.push(user('q'+i,'提问 '+i,i===1?null:'a'+(i-1),'a'+i))
  messages.push(assistant('a'+i,body(i),'q'+i,i===8?undefined:'q'+(i+1)))
}
messages[4].content = ''
messages[4].files = [{id:'known-file',serverId:null,name:'订单.xlsx',size:20,isImage:false,mimeType:'application/octet-stream'}]
messages.push(user('oldQ','另一版提问','a2','oldA'),assistant('oldA','一般性回应。','oldQ','hiddenQ'),
  user('hiddenQ','unique-branch-search','oldA','hiddenA'),assistant('hiddenA','此处引用的是旧分支记录。','hiddenQ'))
messages[14].quote = {sessionId:'nav-main',messageId:'hiddenA',text:'旧分支记录',turn:4}
const main={id:'nav-main',rootMessageId:'q1',title:'导航回归会话',createdAt:1,updatedAt:1,messages}
const other={id:'nav-other',rootMessageId:'otherQ',title:'第二个会话',createdAt:2,updatedAt:2,messages:[
  user('otherQ','另一条对话',null,'otherA'),assistant('otherA','其他回答。','otherQ')]}
setupTheme()
useSettings.setState({locale:'zh-CN',credentialReady:true,credentialConfigured:true,apiProtocol:'chat-completions'})
window.navigationTest={
  switchSession: selectSession, jump:requestScrollToMessage, draft:()=>getDraft(main.id).quote,
  stream(on){useChatStore.setState({streaming:on?{[main.id]:new AbortController()}: {}})},
  append(text){
    useChatStore.setState(state=>{
      const old=state.sessionCache[main.id]
      return {sessionCache:{...state.sessionCache,[main.id]:{...old,
        messages:old.messages.map(m=>m.id==='a8'?{...m,blocks:[{type:'text',text:m.blocks[0].text+'\\n\\n'+text}]}:m)
      }}}
    })
  },
}
Promise.all([saveSession(main),saveSession(other)]).then(()=>{
  useChatStore.setState({ready:true,sessions:[main,other],sessionCache:{[main.id]:main,[other.id]:other},activeId:main.id})
  createRoot(document.querySelector('#root')).render(<App />)
})
`

await runBrowserFixture(source, async ({ evaluate, send, waitFor }) => {
  const scroller = 'document.querySelector("[data-message-id]").parentElement.parentElement'
  const geom = async () =>
    evaluate(
      `(()=>{const s=${scroller};return {top:s.scrollTop,max:s.scrollHeight-s.clientHeight}})()`
    )
  const close = (a, b) => Math.abs(a - b) < 2
  const exact = (text, scope = 'document') =>
    `[...${scope}.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(text)})`
  const click = async (selector) => {
    await waitFor(() => evaluate('Boolean(' + selector + ')'))
    await evaluate('(' + selector + ').click()')
  }
  const d = 'document.querySelector(\'[role="dialog"]\')'
  const sourceBox = (id) => `document.querySelector('[data-message-id="${id}"]')`
  const checkHeading = async (i) => {
    const delta = await evaluate(
      `document.querySelector('[data-message-id="a${i}"] h2:last-of-type').getBoundingClientRect().top-(${scroller}).getBoundingClientRect().top`
    )
    assert(delta >= 0 && delta < 75, 'Jump uses the rendered section heading: ' + delta)
  }
  await waitFor(() => evaluate('Boolean(' + sourceBox('a8') + ')'))
  for (const width of [1280, 900, 390, 320]) {
    await send('Emulation.setDeviceMetricsOverride', {
      width,
      height: 780,
      mobile: width < 600,
      deviceScaleFactor: 1,
    })
    if (width < 768) {
      await click('document.querySelector(\'header button[aria-label="对话大纲、导出与工具"]\')')
      await click('[...document.querySelectorAll(\'[role=menuitem]\')].find(item => item.textContent.trim() === "对话大纲")')
    } else {
      const headerFits = await evaluate(
        "(()=>{let a=document.querySelector('header button[aria-label^=对话大纲，第]').getBoundingClientRect(),b=document.querySelector('header button[aria-label=切换模型]').getBoundingClientRect();return a.right<=b.left+1})()"
      )
      assert(headerFits, 'Turn counter must not overlap the model selector at ' + width + 'px')
      await click('document.querySelector(\'header button[aria-label^="对话大纲，第"]\')')
    }
    await waitFor(() => evaluate('Boolean(' + d + ')'))
    const sec = d + '.querySelector(\'button[aria-label="第 3 轮回答章节"]\')'
    if (!(await evaluate('Boolean(' + exact('小结 3', d) + ')'))) {
      await click(sec)
    }
    const list = await evaluate(d + '.innerText')
    assert(list.includes('订单.xlsx') && list.includes('小结 3'))
    assert(!list.includes('代码里的标题'), 'Fenced code does not produce heading targets')
    await click(exact('小结 3', d))
    await waitFor(() => evaluate('!' + d))
    await checkHeading(3)
    const before = await geom()
    await evaluate('navigationTest.switchSession("nav-other")')
    await waitFor(() => evaluate('Boolean(' + sourceBox('otherA') + ')'))
    await evaluate('navigationTest.switchSession("nav-main")')
    await waitFor(() => evaluate('Boolean(' + sourceBox('a3') + ')'))
    assert(
      close(before.top, (await geom()).top),
      'Returning to a chat restores its message and paragraph'
    )
    await click(exact('↓ 回到最新'))
    const latest = await geom()
    assert(close(latest.top, latest.max))
    await click(exact('返回阅读位置'))
    assert(close(before.top, (await geom()).top), 'Round-trip to latest restores reading position')
    await click(exact('↓ 回到最新'))
    await evaluate('navigationTest.stream(true)')
    await click(exact('暂停跟随'))
    const paused = await geom()
    await evaluate(
      `navigationTest.append(${JSON.stringify(Array.from({ length: 18 }, (_, i) => '追加记录 ' + width + '-' + i).join('\n\n'))})`
    )
    await waitFor(() =>
      evaluate(
        `document.querySelector('[data-message-id="a8"]').textContent.includes('追加记录 ${width}-17')`
      )
    )
    const during = await geom()
    assert(
      close(paused.top, during.top) && during.max > paused.max + 100,
      'Explicit pause pins the reading position at the old bottom'
    )
    await evaluate('navigationTest.stream(false)')
    await click(exact('↓ 回到最新'))
  }
  await evaluate('navigationTest.jump("nav-main","a3",{headingIndex:0})')
  await click('document.querySelector(\'header button[aria-label="对话大纲、导出与工具"]\')')
  await click('[...document.querySelectorAll(\'[role=menuitem]\')].find(item => item.textContent.trim() === "对话大纲")')
  await waitFor(() => evaluate(d + '?.querySelector(\'[class*="cardActive"]\')?.textContent.includes("第 3 轮")'))
  await click(d + '.querySelector(\'button[aria-label="关闭"]\')')
  await evaluate(
    `(()=>{const p=${sourceBox('a3')}.querySelector('.ds-assistant-message-main-content p');const r=document.createRange();r.selectNodeContents(p);const s=getSelection();s.removeAllRanges();s.addRange(r)})()`
  )
  await click(exact('引用并追问'))
  const quote = await evaluate('navigationTest.draft()')
  assert.equal(quote.messageId, 'a3')
  assert.equal(quote.turn, 3)
  assert(quote.text.includes('段落 3-0'))
  await send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'k',
    code: 'KeyK',
    modifiers: 2,
    windowsVirtualKeyCode: 75,
  })
  await send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'k',
    code: 'KeyK',
    modifiers: 2,
    windowsVirtualKeyCode: 75,
  })
  await waitFor(() => evaluate('Boolean(' + d + '.querySelector("input[placeholder]"))'))
  await evaluate(d + '.querySelector("input[placeholder]").focus()')
  await send('Input.insertText', { text: 'unique-branch-search' })
  await waitFor(() => evaluate(d + '.innerText.includes("其他分支")'))
  await click(exact('打开消息', d))
  await waitFor(() => evaluate('Boolean(' + sourceBox('hiddenQ') + ')'))
  assert.equal(await evaluate('Boolean(' + sourceBox('q8') + ')'), false)
  await evaluate('navigationTest.jump("nav-main","q8")')
  await waitFor(() => evaluate('Boolean(' + sourceBox('q8') + ')'))
  const quoteSource =
    sourceBox('q8') +
    '.querySelector("button[data-quote-source], button[aria-label*=引文], button[title*=原文]")'
  // Historical quote pills are text buttons, independent of localized action tooltips.
  const sourceButton = (await evaluate('Boolean(' + quoteSource + ')'))
    ? quoteSource
    : `[...${sourceBox('q8')}.querySelectorAll('button')].find(b=>b.textContent.includes('旧分支记录') || b.textContent.includes('第 4 轮'))`
  await click(sourceButton)
  await waitFor(() => evaluate('Boolean(' + sourceBox('hiddenA') + ')'))

  const previousVersion = sourceBox('oldQ') + '.querySelector(\'button[aria-label="上一个版本"]\')'
  const oldPosition = await geom()
  await click(previousVersion)
  await waitFor(() => evaluate('Boolean(' + sourceBox('q3') + ')'))
  await click(sourceBox('q3') + '.querySelector(\'button[aria-label="下一个版本"]\')')
  await waitFor(() => evaluate('Boolean(' + sourceBox('hiddenA') + ')'))
  assert(
    close(oldPosition.top, (await geom()).top),
    'A previously visited branch restores its own reading anchor'
  )
  await evaluate('navigationTest.jump("nav-main","a3",{headingIndex:1})')
  await waitFor(() => evaluate('Boolean(' + sourceBox('a3') + ')'))
  await checkHeading(3)
  const beforeReload = await geom()
  await new Promise((resolve) => setTimeout(resolve, 280))
  await send('Page.reload', {})
  await waitFor(() => evaluate('Boolean(' + sourceBox('a8') + ')'))
  assert(
    close(beforeReload.top, (await geom()).top),
    'A WebView reload restores the same branch and paragraph'
  )
  console.log(
    '320/390/900/1280px navigation, section jumps, pause/return, session and branch bookmarks, WebView reload, search, selection quote and source replay passed.'
  )
})
