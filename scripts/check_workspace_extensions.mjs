import assert from 'node:assert/strict'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { once } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'
import { createBroker } from '../integrations/workbuddy/server.mjs'
const dir=resolve(process.argv[2]||'output/m6-app/compiled','src/services')
const load=name=>import(pathToFileURL(join(dir,name+'.js')))
const stored=new Map()
Object.assign(globalThis,{window:globalThis,__API_ORIGIN__:'https://fixture.invalid',localStorage:{
  getItem:k=>stored.get(k)??null,setItem:(k,v)=>stored.set(k,v),removeItem:k=>stored.delete(k)}})
const {instructionFor,validateWorkbench,updateWorkbench,useWorkbench}=await load('workbench')
updateWorkbench({globalInstruction:'GLOBAL',skills:[{id:'a',name:'cite',keywords:'paper,论文',instructions:'PAGES'}]})
assert.equal(instructionFor('读论文','LOCAL'),'GLOBAL\n\nPAGES\n\nLOCAL')
updateWorkbench({autoSkills:false});assert.equal(instructionFor('general'),'GLOBAL')
assert.equal(instructionFor('/cite please'),'GLOBAL\n\nPAGES')
assert.deepEqual(validateWorkbench(JSON.parse(JSON.stringify(useWorkbench.getState().data))),useWorkbench.getState().data)
assert.throws(()=>validateWorkbench({...useWorkbench.getState().data,characters:[{name:4}]}))
const {catalogCapabilities}=await load('api/modelCapabilities')
assert.deepEqual(catalogCapabilities({architecture:{input_modalities:['text','image']},supported_parameters:['reasoning'],supported_tools:['web_search']}),{deepSeek:false,attachments:true,thinking:true,vision:true,search:true})
assert.equal(catalogCapabilities({id:'gemini-guess'}).vision,undefined)
assert.equal(catalogCapabilities({input_modalities:['text']}).vision,false)
const {embedFiles}=await load('chat/inlineAttachments')
const {toChatCompletionRequest,toResponsesRequest}=await load('api/protocolRequests')
const {toGeminiRequest}=await load('api/gemini')
const signal=new AbortController().signal
const files=[{id:'i',name:'source.png',isImage:true,mimeType:'image/png'},{id:'t',name:'notes.txt',isImage:false,mimeType:'text/plain'}]
const msg={role:'user',content:files.map(f=>({type:f.isImage?'image':'document',source:{type:'file',file_id:'local:'+f.id}}))}
const read=async id=>id==='i'?new Blob([Uint8Array.of(1,2,3)],{type:'image/png'}):new Blob(['paper text'],{type:'text/plain'})
await assert.rejects(embedFiles([structuredClone(msg)],files,read,false,signal),/source\.png.*image input/i)
const messages=[structuredClone(msg)]
await embedFiles(messages,files,read,true,signal)
const body={model:'fixture',system:'global',messages,tools:[],standardApi:true}
assert.equal(toGeminiRequest(body).contents[0].parts[0].inlineData.data,'AQID')
assert.match(toChatCompletionRequest(body,'low').messages[1].content[0].image_url.url,/AQID$/)
assert.match(toResponsesRequest(body,'low').input[0].content[0].image_url,/AQID$/)
assert.match(messages[0].content[1].text,/paper text/)
const {recordQuota,useQuotas,quotaSlot,quotaRows}=await load('api/quotas')
recordQuota('https://local','model-a',new Headers({'x-codex-primary-used-percent':'25','authorization':'DO-NOT-STORE'}))
assert.match(quotaRows(useQuotas.getState().samples[quotaSlot('https://local','model-a')].headers).join(' '),/75%/)
assert.ok(![...stored.values()].join('').includes('DO-NOT-STORE'))
const {measureCapabilities}=await load('api/discoverProtocol')
const fromChunks=arr=>new Response(arr.map(f=>'data: '+JSON.stringify(f)+'\n\n').join(''),{headers:{'Content-Type':'text/event-stream'}})
const cap=await measureCapabilities({baseUrl:'https://local/v1beta',protocol:'gemini'},'test','fake',catalogCapabilities(null),async p=>{
  const q=JSON.parse(p.body)
  const c=q.tools?{groundingMetadata:{groundingChunks:[{}]}}:q.generationConfig.thinkingConfig?{content:{parts:[{text:'thought',thought:true}]}}:{content:{parts:[{text:'red blue'}]}}
  return fromChunks([{candidates:[{...c,finishReason:'STOP'}]}])
},signal)
assert.ok(cap.vision&&cap.thinking&&cap.search)
const {deletePromptPreset,savePromptPreset,usePromptPresets}=await import(pathToFileURL(resolve(dir,'../components/chatInput/presetStorage.js')))
assert.equal(savePromptPreset(undefined,'test','my text'),true)
assert.ok(deletePromptPreset(usePromptPresets.getState().presets[0].id))
assert.equal(usePromptPresets.getState().presets.length,0)

const {runImage,rerunImage}=await load('image/workflow')
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAUElEQVR4nO3PsQkAAAzDsPz/dHpFliLwbFCaTBvvu94DAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPAAcuOzw4j9XSHcAAAAASUVORK5CYII=','base64')
const scope={projectId:'p',sessionId:'s'}, blob=new Blob([png],{type:'image/png'}), seen=[]
const materials={read:async (s,id)=>['mask','original'].includes(id)?{...s,assetId:id,name:id+'.png',blob}:null,
  commit:async(record)=>({...record,assetId:'edited-'+seen.length})}
const workflow={materials,inspect:async()=>({width:64,height:64}),transport:{request:async r=>{
  assert.equal(r.body.get('mask').type,'image/png');assert.equal(r.body.get('image[]').name,'original.png');seen.push(r)
  return Response.json({data:[{b64_json:png.toString('base64')}]})
}}}
const imgService={id:'fixture',model:'image-model',baseUrl:'https://fixture.invalid/v1',canEdit:true,canGenerate:true}
const edited=await runImage(workflow,scope,imgService,{operation:'edit',sourceAssetId:'original',prompt:'modify region',options:{maskAssetId:'mask'}},signal)
await rerunImage(workflow,scope,imgService,edited,signal)
assert.equal(seen.length,2);assert.equal(edited.recipe.options.maskAssetId,'mask')
await assert.rejects(runImage(workflow,scope,imgService,{operation:'edit',sourceAssetId:'original',prompt:'bad mask',options:{maskAssetId:'missing'}},signal),/mask unavailable/)
const vars={PUBLIC_ORIGIN:'https://broker.example',DATA_DIR:mkdtempSync(join(tmpdir(),'pc-broker-test-')),WORKBUDDY_CLIENT_ID:'fake-client',WORKBUDDY_CLIENT_SECRET:'fake-secret',VAULT_KEY:randomBytes(32).toString('base64'),ENROLLMENT_KEY:'only-test-enrollment-with-32-chars'}
let channel, taskCount=0, permissionDenied=false
const push=m=>channel.enqueue(new TextEncoder().encode('data: '+JSON.stringify(m)+'\r\n\r\n'))
const fake=async (u,o)=>{
  const url=new URL(u)
  if(url.pathname.endsWith('/token'))return Response.json({refresh_token:'rt',access_token:'at',expires_in:3600})
  if(url.pathname==='/openapi/v2/tasks'){taskCount++;return Response.json({task_id:'t1',link:'https://acp.workbuddy.cn/sessions/t1',token:'sandbox'})}
  assert.equal(url.hostname,'acp.workbuddy.cn')
  if(!o.method)return new Response(new ReadableStream({start:c=>{channel=c}}),{headers:{'Acp-Connection-Id':'conn'}})
  const m=JSON.parse(o.body)
  if(m.id===3){push({jsonrpc:'2.0',id:9,method:'session/request_permission',params:{}});push({method:'session/update',params:{update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'WB-OK'}}}});push({id:3,result:{stopReason:'end_turn'}})}
  else if(m.id===9){permissionDenied=m.result.outcome.outcome==='cancelled'}
  else push({id:m.id,result:{}})
  return new Response(null,{status:202})
}
const server=createBroker(vars,fake);server.listen(0,'127.0.0.1');await once(server,'listening')
const root='http://127.0.0.1:'+server.address().port
const post=(path,b,auth)=>fetch(root+path,{method:'POST',headers:{'Content-Type':'application/json',...(auth?{Authorization:'Bearer '+auth}:{})},body:JSON.stringify(b)})
try{
  assert.equal((await post('/devices',{})).status,403)
  const grant=await (await post('/devices',{},vars.ENROLLMENT_KEY)).json()
  const state=new URL(grant.verification_uri).searchParams.get('state')
  const auth=await fetch(root+'/authorize?state='+state,{redirect:'manual'})
  assert.equal(new URL(auth.headers.get('location')).origin,'https://www.workbuddy.cn')
  assert.equal((await fetch(root+'/callback?code=demo&state='+state)).status,403)
  const callback=await fetch(root+'/callback?code=demo&state='+state,{headers:{cookie:auth.headers.get('set-cookie').split(';')[0]}})
  assert.equal(callback.status,200)
  const {token}=await (await post('/devices/token',{device:grant.device})).json()
  assert.ok(token);assert.equal((await post('/devices/token',{device:grant.device})).status,404)
  const res=await post('/v1/chat/completions',{model:'workbuddy-cloud',messages:[{role:'user',content:'hello'}]},token)
  assert.match(await res.text(),/WB-OK/);assert.equal(taskCount,1);assert.ok(permissionDenied)
  assert.equal((await post('/devices/logout',{},token)).status,200)
  assert.equal((await post('/v1/chat/completions',{},token)).status,401)
}finally{server.close();await once(server,'close')}
console.log('PASS: instruction snapshots, preset deletion, capability recognition, multimodal formats, quota isolation, WorkBuddy OAuth pairing and cloud ACP stream with local fixtures.')

