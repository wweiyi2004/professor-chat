import assert from 'node:assert/strict'
import { projectImport, runBrowserFixture } from './browser_ui_fixture.mjs'

// The production wizard and state stores run in Edge. Only native networking,
// credentials and the external OAuth callback are replaced by isolated fixtures.
const source = `
import {createRoot} from 'react-dom/client'
import { ModelConnections } from ${projectImport('components/settings/ModelConnections.tsx')}
import { ModelProfiles } from ${projectImport('components/settings/ModelSettings.tsx')}
import { useSettingsDialog, closeSettings, openSettings, openConnectionSetupIfNeeded } from ${projectImport('components/settings/settingsDialogState.ts')}
import { useSettings, useTurnChoices } from ${projectImport('services/settings.ts')}
import { WorkbenchModal } from ${projectImport('components/tools/Workbench.tsx')}
import ${projectImport('app/theme.css')}
import ${projectImport('app/global.css')}

window.isTauri = true
const keys = new Map()
const reqs = new Map()
const calls = []
const utf8 = new TextEncoder()
let rid = 0
let login
function respond(req) {
  calls.push(req)
  if (req.url.includes('manual.example') && req.method==='GET') return [404,'application/json','{}']
  const auth = Object.values(req.headers).includes('Bearer demo')
  if (!auth) return [401, 'application/json', '{}']
  if (req.url.includes('limit.example')) return [429, 'application/json', '{}']
  if (req.url.endsWith('/models')) {
    return [200,'application/json',JSON.stringify({data: [{id:'test-a'}, ...(req.url.includes('solo.example') ? [] : [{id:'test-b', input_modalities:['image']}])]})]
  }
  if (req.url.endsWith('/chat/completions')) return [200,'text/event-stream', 'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\\n\\ndata: [DONE]\\n\\n']
  return [404,'application/json','{}']
}
const slot=(args)=>JSON.stringify([args.baseUrl,args.serviceId || null])
const frame=(status,contentType,data)=>{
  const head=utf8.encode(JSON.stringify({status,contentType,statusText:''})), payload=utf8.encode(data)
  const bytes=new Uint8Array(4+head.length+payload.length)
  new DataView(bytes.buffer).setUint32(0,head.length,true);bytes.set(head,4);bytes.set(payload,4+head.length)
  return bytes.buffer
}
window.__TAURI_INTERNALS__ = {async invoke(name,args) {
  if (name==='tool_http_open') {
    const len=new DataView(args.buffer,args.byteOffset).getUint32(0,true)
    reqs.set(++rid,JSON.parse(new TextDecoder().decode(args.subarray(4,4+len))))
    return rid
  }
  if (name==='tool_http_run')return frame(...respond(reqs.get(args.rid)))
  if (name==='tool_http_close'){ reqs.delete(args.rid); return }
  if (name==='model_profile_store_key'){keys.set(slot(args),args.secret); return}
  if (name==='model_credential_status')return keys.has(slot(args))
  if (name==='model_profile_matching_ids')return args.candidates.filter(id=>keys.get(slot({...args,serviceId:id}))===args.secret)
  if (name==='model_profile_forget'){keys.delete(slot(args));return}
  if (name==='model_profile_probe') {
    const [status,contentType,body]=respond({...args,headers:{authorization:'Bearer '+keys.get(slot({...args,serviceId:args.profileId}))}})
    return {status,contentType,body}
  }
  if(name==='chatgpt_login')return new Promise((_, reject)=>{login={id:args.requestId,reject}})
  if(name==='chatgpt_cancel_login' && login?.id===args.requestId){login.reject(Error('ChatGPT sign-in cancelled'));login=null;return}
  if(name==='model_profile_identity')return []
  throw Error('Unexpected test IPC: '+name)
}}
useSettings.setState({locale:'zh-CN'})
function Settings() {
  const opened=useSettingsDialog(s=>s.open)
  return <><button onClick={()=>openSettings()}>settings</button>
    {opened && <section><ModelConnections/><ModelProfiles/></section>}
    <WorkbenchModal/></>
}
window.qa={startup:openConnectionSetupIfNeeded,open:openSettings,close:closeSettings,
  state:()=>({opened:useSettingsDialog.getState().open,profiles:useSettings.getState().modelServices,
    selected:useSettings.getState().defaultModelServiceId,turns:[...useTurnChoices.getState().choices.values()],keys:keys.size,calls:calls.length,oauth:!!login})}
createRoot(document.getElementById('root')).render(<Settings/>)
void openConnectionSetupIfNeeded()
`

await runBrowserFixture(source, async ({ evaluate, waitFor, send }) => {
  await send('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 780,
    deviceScaleFactor: 1,
    mobile: true,
  })
  const q = JSON.stringify
  const selectorFor = (value) =>
    `[...document.querySelectorAll('button')].find(x=>x.innerText.trim()===${q(value)} && x.offsetWidth)`
  const click = async (name) => {
    await waitFor(() => evaluate('Boolean(' + selectorFor(name) + ')'))
    await evaluate('(' + selectorFor(name) + ').click()')
  }
  const fill = async (css, value) => {
    await waitFor(() => evaluate('Boolean(document.querySelector(' + q(css) + '))'))
    await evaluate(`(()=>{const x=document.querySelector(${q(css)});const proto=x instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto,'value').set.call(x,${q(value)});
      x.dispatchEvent(new Event('input',{bubbles:true}));x.dispatchEvent(new Event('change',{bubbles:true}))})()`)
  }
  const val = (css) => evaluate(`document.querySelector(${q(css)})?.value`)
  const status = async (content) =>
    waitFor(() => evaluate(`document.body.innerText.includes(${q(content)})`))
  const address = 'input[placeholder="https://example.com"]',
    key = '#connection-key',
    model = '#connection-model'
  const provider = 'form select:first-of-type'
  await status('我有 API Key')
  await fill(address, 'https://multi.example')
  await fill(key, 'wrong')
  await click('使用订阅账号')
  await click('使用 ChatGPT 登录')
  await status('取消连接')
  await click('取消连接')
  await status('已取消本次连接')
  await click('我有 API Key')
  assert.equal(await val(address), 'https://multi.example')
  assert.equal(await val(key), 'wrong')
  await click('连接并设为默认')
  await status('服务拒绝了凭据')
  assert.equal(await val(key), 'wrong')
  await fill(key, 'demo')
  await click('连接并设为默认')
  await status('请选择要连接的模型')
  assert.equal((await evaluate('qa.state()')).profiles.length, 0)
  await fill(model, 'test-b')
  await click('连接并设为默认')
  await status('可发送图片')
  const first = await evaluate('qa.state()')
  assert.equal(first.profiles.length, 1)
  assert.equal(first.selected, first.profiles[0].id)
  await click('使用此模型聊天')
  assert.equal((await evaluate('qa.state()')).turns[0].modelServiceId, first.selected)
  await evaluate('void qa.startup().then(()=>window.checked=true)')
  await waitFor(() => evaluate('window.checked'))
  assert.equal((await evaluate('qa.state()')).opened, false)
  await click('settings')
  await click('编辑与凭据')
  await waitFor(() => evaluate(`document.querySelector(${q(key)})?.placeholder.includes('已保存')`))
  await click('读取模型列表')
  await status('可选模型')
  // Switching to a dedicated provider never receives another provider's saved key.
  await fill(provider, 'gemini')
  assert.equal(await val(key), '')
  await fill(provider, 'custom')
  assert.equal(await val(key), '')
  await fill(address, 'https://solo.example')
  await fill(key, 'demo')
  // Editing the current default begins opted in; opt out to preserve it when adding a different account.
  await evaluate(
    "(()=>{let e=[...document.querySelectorAll('form label')].find(l=>l.innerText.includes('设为新对话的默认模型')).querySelector('input');if(e.checked)e.click()})()"
  )
  await click('保存连接')
  await status('已保存连接')
  const second = await evaluate('qa.state()')
  assert.equal(second.selected, first.selected)
  assert.equal(second.profiles.length, 2)
  await evaluate('qa.close()')
  await click('settings')
  await fill(address, 'https://limit.example')
  await fill(key, 'demo')
  await click('保存连接')
  await status('请求受限')
  await fill(address, 'https://manual.example')
  await click('保存连接')
  await waitFor(() => evaluate(`document.querySelector(${q(model)})?.tagName==='INPUT'`))
  await fill(model, 'manual-entry')
  await click('保存连接')
  await status('已保存连接')
  assert.equal((await evaluate('qa.state()')).profiles.length, 3)
  await click('移除')
  await click('取消')
  assert.equal((await evaluate('qa.state()')).profiles.length, 3)
  await click('移除')
  await click('确认移除')
  await status('已移除模型连接')
  assert.equal((await evaluate('qa.state()')).profiles.length, 2)
  assert.equal((await evaluate('qa.state()')).keys, 2)
  await fill(provider, 'opencode')
  await click('打开 OpenCode Go 编程助手')
  await status('OpenCode Go Key')
  assert.equal(await evaluate("document.querySelectorAll('[role=dialog]').length"), 1)
  console.log(
    'PASS connection setup, provider drafts, OAuth cancellation, saved keys, single/multiple/manual discovery, errors, default model preservation, removal, and direct coding assistant.'
  )
})
