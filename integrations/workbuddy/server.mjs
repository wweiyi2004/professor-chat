// Node 24+, behind HTTPS at PUBLIC_ORIGIN. Use a persistent private database directory.
import http from 'node:http'
import { createHash, randomBytes, createCipheriv, createDecipheriv, timingSafeEqual } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { acpAnswer } from './workbuddy-acp.mjs'

const digest = (s) => createHash('sha256').update(s).digest('hex')
const token = () => randomBytes(32).toString('base64url')
const equals = (a,b) => !!a && !!b && timingSafeEqual(Buffer.from(digest(a)),Buffer.from(digest(b)))
const time = () => Math.floor(Date.now()/1000)
const upstream = 'https://www.workbuddy.cn/openapi/v2'
async function body(req) {
  let n=0;const chunks=[]
  for await (const c of req) {n+=c.length;if(n>512000)throw Error('Request too large');chunks.push(c)}
  return JSON.parse(Buffer.concat(chunks).toString()||'{}')
}
export function createBroker(env=process.env, fetcher=fetch) {
  const origin=new URL(env.PUBLIC_ORIGIN)
  if(origin.protocol!=='https:' || origin.origin!==env.PUBLIC_ORIGIN || !env.WORKBUDDY_CLIENT_ID ||
      !env.WORKBUDDY_CLIENT_SECRET || !env.ENROLLMENT_KEY || env.ENROLLMENT_KEY.length<24)throw Error('Invalid broker configuration')
  const key=Buffer.from(env.VAULT_KEY??'','base64')
  if(key.length!==32)throw Error('VAULT_KEY must contain 32 random bytes')
  const root=env.DATA_DIR || './private';mkdirSync(root,{recursive:true,mode:0o700})
  const db=new DatabaseSync(join(root,'accounts.sqlite3'))
  db.exec('PRAGMA journal_mode=WAL;CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY, record BLOB NOT NULL)')
  const pending=new Map(), locks=new Map()
  function seal(v){const nonce=randomBytes(12),c=createCipheriv('aes-256-gcm',key,nonce);return Buffer.concat([nonce,c.update(JSON.stringify(v)),c.final(),c.getAuthTag()])}
  function read(id){const row=db.prepare('SELECT record FROM accounts WHERE id=?').get(id);if(!row)return null
    const r=Buffer.from(row.record),d=createDecipheriv('aes-256-gcm',key,r.subarray(0,12));d.setAuthTag(r.subarray(-16))
    return JSON.parse(Buffer.concat([d.update(r.subarray(12,-16)),d.final()]).toString())}
  const save=(id,v)=>db.prepare('INSERT OR REPLACE INTO accounts VALUES(?,?)').run(id,seal(v))
  async function exchange(fields) {
    const res=await fetcher(upstream+'/token',{method:'POST',redirect:'error',signal:AbortSignal.timeout(20000),
      body:new URLSearchParams({...fields,client_id:env.WORKBUDDY_CLIENT_ID,client_secret:env.WORKBUDDY_CLIENT_SECRET})})
    if(!res.ok)throw Error('WorkBuddy token exchange failed: '+res.status)
    const t=await res.json()
    if(typeof t.access_token!=='string'||typeof t.refresh_token!=='string'||!Number.isFinite(Number(t.expires_in)))throw Error('Invalid WorkBuddy token response')
    return {access:t.access_token,refresh:t.refresh_token,expires:time()+Number(t.expires_in)}
  }
  async function access(id) {
    const rec=read(id);if(!rec)return null
    if(rec.expires>time()+60)return rec.access
    if(!locks.has(id))locks.set(id,exchange({grant_type:'refresh_token',refresh_token:rec.refresh}).then(v=>{
      const changed=db.prepare('UPDATE accounts SET record=? WHERE id=?').run(seal(v),id)
      if(!changed.changes)throw Error('Account disconnected')
      return v.access
    }).finally(()=>locks.delete(id)))
    return locks.get(id)
  }
  const server=http.createServer(async(req,res)=>{
    const send=(code,data)=>{res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(data))}
    try {
      for(const [id,r] of pending)if(r.expires<time())pending.delete(id)
      const url=new URL(req.url,origin);const p=url.pathname;const method=req.method
      if(method==='POST'&&p==='/devices') {
        if(!equals(req.headers.authorization,'Bearer '+env.ENROLLMENT_KEY))return send(403,{error:'Enrollment denied'})
        if(pending.size>=256)return send(429,{error:'Too many pending sign-ins'})
        const device=token(),state=token()
        pending.set(state,{device:digest(device),expires:time()+300})
        return send(200,{device,verification_uri:origin.origin+'/authorize?state='+state})
      }
      const state=url.searchParams.get('state'), grant=pending.get(state)
      if(method==='GET'&&p==='/authorize'&&grant&&!grant.browser) {
        grant.browser=token()
        const u=new URL(upstream+'/authorize');u.search=new URLSearchParams({client_id:env.WORKBUDDY_CLIENT_ID,redirect_uri:origin.origin+'/callback',state,response_type:'code',scope:'user.task.readable user.task.invokable'}).toString()
        res.writeHead(302,{Location:u.href,'Set-Cookie':'wb_state='+grant.browser+'; HttpOnly; Secure; SameSite=Lax; Path=/callback; Max-Age=300','Referrer-Policy':'no-referrer','Cache-Control':'no-store'});return res.end()
      }
      if(method==='GET'&&p==='/callback'&&grant&&!grant.used) {
        const cookie=(req.headers.cookie??'').split('; ').find(s=>s.startsWith('wb_state='))?.slice(9)
        if(!equals(cookie,grant.browser))return send(403,{error:'Invalid browser session'})
        grant.used=true
        const code=url.searchParams.get('code');if(!code){grant.error=true;return send(400,{error:'Authorization cancelled'})}
        try{grant.record=await exchange({grant_type:'authorization_code',code,redirect_uri:origin.origin+'/callback'})}catch(e){grant.error=true;throw e}
        res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer'});return res.end('已授权，请返回 Professor Chat。')
      }
      if(method==='POST'&&p==='/devices/token'){
        const raw=await body(req);const pair=[...pending].find(([,entry])=>equals(entry.device,digest(String(raw.device??''))))
        if(!pair)return send(404,{error:'Code expired'})
        const [state,r]=pair;if(r.error){pending.delete(state);return send(403,{error:'Authorization declined'})}
        if(!r.record)return send(202,{pending:true})
        const session=token();save(digest(session),r.record);pending.delete(state);return send(200,{token:session})
      }
      const auth=req.headers.authorization??'';if(!auth.startsWith('Bearer '))return send(401,{error:'Sign in to WorkBuddy'})
      const id=digest(auth.slice(7))
      if(p==='/devices/logout'&&method==='POST'){db.prepare('DELETE FROM accounts WHERE id=?').run(id);return send(200,{disconnected:true})}
      const bearer=await access(id);if(!bearer)return send(401,{error:'Reconnect WorkBuddy'})
      if(p==='/v1/models'&&method==='GET')return send(200,{data:[{id:'workbuddy-cloud'}]})
      if(p!=='/v1/chat/completions'||method!=='POST')return send(404,{error:'Unknown route'})
      const input=await body(req)
      if(input.model!=='workbuddy-cloud'||!Array.isArray(input.messages)||!input.messages.length)return send(400,{error:'Invalid conversation'})
      const text=input.messages.map(m=>String(m.role)+'\n'+(typeof m.content==='string'?m.content:(Array.isArray(m.content)?m.content.filter(c=>c.type==='text').map(c=>c.text).join('\n'):''))).join('\n\n')
      const cancel=new AbortController();res.once('close',()=>cancel.abort())
      const signal=AbortSignal.any([cancel.signal,AbortSignal.timeout(180000)])
      const task=await fetcher(upstream+'/tasks',{method:'POST',redirect:'error',signal,headers:{Authorization:'Bearer '+bearer,'Content-Type':'application/json'},body:JSON.stringify({prompt:text})})
      if(!task.ok)return send(task.status,{error:{message:'WorkBuddy task HTTP '+task.status}})
      const info=await task.json();res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'});res.flushHeaders()
      const frame=(data)=>res.write('data: '+JSON.stringify(data)+'\n\n')
      try{
        await acpAnswer(info,text,signal,delta=>frame({id:String(info.task_id),model:'workbuddy-cloud',choices:[{index:0,delta:{content:delta},finish_reason:null}]}),fetcher)
        frame({choices:[{index:0,delta:{},finish_reason:'stop'}]});res.end('data: [DONE]\n\n')
      }catch(e){if(!res.destroyed){frame({error:{message:String(e.message)}});res.end()}}
    }catch(e){if(!res.headersSent)send(400,{error:{message:e.message||'Request failed'}});else res.end()}
  })
  server.on('close',()=>db.close())
  return server
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)createBroker().listen(Number(process.env.PORT||8787),process.env.BIND_HOST||'127.0.0.1')

