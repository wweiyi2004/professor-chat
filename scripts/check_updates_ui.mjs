import assert from 'node:assert/strict'
import { projectImport, runBrowserFixture } from './browser_ui_fixture.mjs'

const imports = [
  ['UpdateSettings', 'components/settings/UpdateSettings.tsx'],
  [
    'useUpdates, checkUpdates, changeUiVersion, updateErrorMessage, bindUpdateMonitor',
    'services/updates.ts',
  ],
  ['useChatStore', 'services/chat/store.ts'],
  ['useProjectWorkspace', 'services/project/workspace.ts'],
]
const source =
  "import {createRoot} from 'react-dom/client'\n" +
  imports.map(([names, file]) => 'import {' + names + '} from ' + projectImport(file)).join('\n') +
  `
window.isTauri = true
window.scenario='current'
window.calls=[]
const info={nativeVersion:'0.1.13',uiVersion:'0.1.13',platform:'windows-x64',canRollback:true}
window.__TAURI_INTERNALS__ = {async invoke(name,args){
  window.calls.push([name,args])
  if(name==='update_status')return info
  if(name==='update_ready'||name==='chat_storage_query')return
  if(name==='update_check'){
    if(window.scenario==='error')throw Error('UPDATE_OFFLINE: unavailable')
    return {...info,kind:window.scenario,version:window.scenario==='current'?'0.1.13':'0.1.14',notes:'Test update',releaseUrl:'https://github.com/wweiyi2004/professor-chat/releases/tag/v0.1.14'}
  }
  if(name==='update_apply'||name==='update_rollback')throw Error('UPDATE_INVALID: invalid fixture')
  throw Error('Unexpected native command '+name)
}}
useChatStore.setState({ready:true})
useProjectWorkspace.setState({ready:true})
useUpdates.setState({automatic:false})
const meta=document.createElement('meta');meta.name='professor-chat-update-boot';meta.content='test-ticket';document.head.append(meta)
const boot=bindUpdateMonitor()
window.markBusy=()=>useChatStore.setState({streaming:{s:new AbortController()}})
window.markIdle=()=>useChatStore.setState({streaming:{}})
window.tryApply=()=>void changeUiVersion()
window.state=()=>useUpdates.getState()
createRoot(document.querySelector('#root')).render(<UpdateSettings zh={true}/>)
`
await runBrowserFixture(source, async ({ evaluate, waitFor, send }) => {
  const click = async (name) => {
    const expr =
      'Array.from(document.querySelectorAll("button")).find(b=>b.innerText.trim()===' +
      JSON.stringify(name) +
      ')'
    await waitFor(() => evaluate('Boolean(' + expr + ') && !(' + expr + ').disabled'))
    await evaluate('(' + expr + ').click()')
  }
  const has = (name) => evaluate('document.body.innerText.includes(' + JSON.stringify(name) + ')')
  await waitFor(() => has('0.1.13'))
  assert.equal(await evaluate('calls.find(c=>c[0]==="update_ready")[1].bootId'), 'test-ticket')
  await click('检查更新')
  await waitFor(() => has('已是最新可用版本'))
  await evaluate("window.scenario='hot'")
  await click('检查更新')
  await waitFor(() => has('应用界面更新'))
  await evaluate('markBusy()')
  assert.equal(
    await evaluate(
      "Array.from(document.querySelectorAll('button')).find(b=>b.innerText==='应用界面更新').disabled"
    ),
    true
  )
  await evaluate('tryApply()')
  await waitFor(() => has('请等待当前回复'))
  assert.equal(await evaluate("calls.filter(c=>c[0]==='update_apply').length"), 0)
  await evaluate('markIdle()')
  await click('应用界面更新')
  await waitFor(() => has('更新签名或文件校验失败'))
  assert.equal(await evaluate("calls.find(c=>c[0]==='update_apply')[1].expectedVersion"), '0.1.14')
  await evaluate("window.scenario='installer'")
  await click('检查更新')
  await waitFor(() => has('原生功能变化'))
  assert.equal(await has('应用界面更新'), false)
  await evaluate("window.scenario='error'")
  await click('检查更新')
  await waitFor(() => has('暂时无法连接'))
  await click('恢复上一个界面')
  await click('取消')
  assert.equal(await evaluate("calls.filter(c=>c[0]==='update_rollback').length"), 0)
  await click('恢复上一个界面')
  await click('确认恢复')
  await waitFor(() => evaluate("calls.filter(c=>c[0]==='update_rollback').length===1"))
  const attemptsBefore = await evaluate("calls.filter(c=>c[0]==='update_check').length")
  await evaluate(
    "window.scenario='current'; document.querySelector('input[type=checkbox]').click()"
  )
  await waitFor(() => evaluate("state().automatic && state().phase === 'idle'"))
  assert.equal(await evaluate("calls.filter(c=>c[0]==='update_check').length"), attemptsBefore + 1)
  await evaluate(
    "window.dispatchEvent(new Event('online')); document.dispatchEvent(new Event('visibilitychange'))"
  )
  assert.equal(await evaluate("calls.filter(c=>c[0]==='update_check').length"), attemptsBefore + 1)
  await evaluate(
    "localStorage.removeItem('professor-chat:update:last-checked');localStorage.removeItem('professor-chat:update:last-attempt');window.dispatchEvent(new Event('online'))"
  )
  await waitFor(() =>
    evaluate("calls.filter(c=>c[0]==='update_check').length === " + (attemptsBefore + 2))
  )
  await evaluate(
    "document.querySelector('input[type=checkbox]').click();localStorage.removeItem('professor-chat:update:last-checked');localStorage.removeItem('professor-chat:update:last-attempt');window.dispatchEvent(new Event('online'))"
  )
  assert.equal(await evaluate("calls.filter(c=>c[0]==='update_check').length"), attemptsBefore + 2)
  await send('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 760,
    deviceScaleFactor: 1,
    mobile: true,
  })
  assert.equal(await evaluate('document.documentElement.scrollWidth>innerWidth'), false)
  console.log(
    'Update status, signed-update UI paths, pending chat, install, offline, rollback, narrow layout and boot ticket passed.'
  )
})
