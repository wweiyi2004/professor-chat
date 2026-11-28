import { normalizeApiBaseUrl } from './config.js'

export type WireProtocol = 'responses' | 'chat-completions' | 'anthropic' | 'gemini'
export type ProtocolChoice = WireProtocol | 'auto'
type Route = { baseUrl: string; protocol: WireProtocol }
type Probe = { url: string; method: 'POST' | 'GET'; headers: Record<string, string>; body?: string; signal: AbortSignal; maxResponseBytes: number }
const suffixes: Record<WireProtocol, string> = {
  responses: '/responses', 'chat-completions': '/chat/completions', anthropic: '/messages', gemini: '/models',
}
const geminiEndpoint = /\/models\/([^/]+):(?:streamGenerateContent|generateContent)$/

export function candidateRoutes(address: string, model: string, choice: ProtocolChoice): Route[] {
  const text = address.trim()
  const input = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : 'https://' + text)
  if (geminiEndpoint.test(input.pathname) && input.search === '?alt=sse') { input.search = '' }
  let base = normalizeApiBaseUrl(input.href)
  const fullGemini = base.match(geminiEndpoint)
  const named = (Object.keys(suffixes) as WireProtocol[]).find((p) => p !== 'gemini' && base.endsWith(suffixes[p]))
  const explicit = fullGemini ? 'gemini' : named
  if (explicit) {
    base = base.slice(0, -(fullGemini?.[0].length ?? suffixes[explicit].length))
    if (choice !== 'auto' && choice !== explicit) { throw new Error('所选协议与完整接口地址不一致 / Endpoint and protocol differ') }
    return [{ protocol: explicit, baseUrl: base }]
  }
  const order: WireProtocol[] = /gemini/i.test(model) ? ['gemini', 'chat-completions', 'responses', 'anthropic'] :
    /claude/i.test(model) ? ['anthropic', 'chat-completions', 'responses', 'gemini'] :
      ['chat-completions', 'responses', 'anthropic', 'gemini']
  const versioned = /\/v\d+(?:beta\d*|alpha\d*)?$/.test(base)
  const routes: Route[] = []
  for (const protocol of choice === 'auto' ? order : [choice]) {
    const version = protocol === 'gemini' ? 'v1beta' : 'v1'
    const roots = versioned ? [base] : [base + '/' + version, ...(protocol === 'gemini' ? [base + '/v1'] : []), base]
    if (protocol === 'anthropic' && !versioned) { roots.push(base + '/anthropic/v1') }
    for (const baseUrl of roots) { routes.push({ protocol, baseUrl }) }
  }
  return routes
}

export async function discoverModels(address: string, key: string, choice: ProtocolChoice,
  send: (probe: Probe) => Promise<Response>, signal: AbortSignal, onModel?: (id: string, record: unknown) => void): Promise<string[]> {
  // Gateways may return their homepage with HTTP 200 on unknown routes.
  const seen = new Set<string>()
  let authError: number | undefined
  for (const route of candidateRoutes(address, /googleapis|v1beta/i.test(address) ? 'gemini' : '', choice)) {
    const url = route.baseUrl + '/models'
    const kind = route.protocol === 'gemini' ? 'gemini' : route.protocol === 'anthropic' ? 'anthropic' : 'bearer'
    if (seen.has(kind + url)) { continue }
    seen.add(kind + url)
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (kind === 'gemini') { headers['x-goog-api-key'] = key }
    else if (kind === 'anthropic') { headers['x-api-key'] = key; headers['anthropic-version'] = '2023-06-01' }
    else { headers.Authorization = 'Bearer ' + key }
    const records = new Map<string, unknown>()
    let page = new URL(url)
    const pages = new Set<string>()
    for (;;) {
      if (pages.has(page.href) || pages.size >= 100) {
        throw new Error('模型目录分页异常 / Invalid model catalog pagination')
      }
      pages.add(page.href)
      const response = await send({ method: 'GET', url: page.href, headers, signal, maxResponseBytes: 2 * 1024 * 1024 })
      if (response.status === 429) { throw new Error('HTTP 429') }
      if (!response.ok) {
        if (pages.size > 1) { throw new Error('模型目录分页读取失败 · HTTP ' + response.status) }
        if (response.status === 401 || response.status === 403) {
          if (choice !== 'auto') { throw new Error('HTTP ' + response.status) }
          authError ??= response.status
        }
        break
      }
      const data = await response.json().catch(() => null)
      const items = Array.isArray(data?.data) ? data.data : data?.models
      if (!Array.isArray(items)) {
        if (pages.size > 1) { throw new Error('Invalid model catalog page') }
        break
      }
      for (const item of items) {
        const id = item?.id ?? (typeof item?.name === 'string' ? item.name.replace(/^models\//, '') : item?.slug)
        if (typeof id !== 'string' || !id || (Array.isArray(item?.supportedGenerationMethods) &&
            !item.supportedGenerationMethods.includes('generateContent'))) { continue }
        if (!records.has(id)) { records.set(id, item) }
      }
      const token = data.nextPageToken ?? data.next_page_token
      const lastId = data.last_id ?? items.at(-1)?.id
      if (typeof token === 'string' && token) {
        page.searchParams.set('pageToken', token)
      } else if (data.has_more === true && typeof lastId === 'string' && lastId) {
        page.searchParams.set(kind === 'anthropic' ? 'after_id' : 'after', lastId)
      } else {
        if (data.has_more === true) { throw new Error('Model catalog is missing a cursor') }
        break
      }
    }
    if (records.size) {
      for (const [id, item] of records) { onModel?.(id, item) }
      return [...records.keys()]
    }
  }
  if (authError) { throw new Error('HTTP ' + authError) }
  throw new Error('未找到模型目录，可直接填写模型名。 / Enter the model name manually.')
}

function probeFor(route: Route, model: string, key: string, signal: AbortSignal): Probe {
  const prompt = 'Reply OK.'
  const { protocol, baseUrl } = route
  let url = baseUrl + suffixes[protocol]
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'text/event-stream' }
  let payload: object
  if (protocol === 'gemini') {
    headers['x-goog-api-key'] = key
    url += '/' + encodeURIComponent(model.replace(/^models\//, '')) + ':streamGenerateContent?alt=sse'
    payload = { contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { maxOutputTokens: 16 } }
  } else if (protocol === 'anthropic') {
    headers['x-api-key'] = key
    headers['anthropic-version'] = '2023-06-01'
    payload = { model, messages: [{ role: 'user', content: prompt }], max_tokens: 16, stream: true }
  } else {
    headers.Authorization = 'Bearer ' + key
    payload = protocol === 'responses' ? { model, input: prompt, store: false, stream: true } :
      { model, messages: [{ role: 'user', content: prompt }], stream: true }
  }
  return { url, method: 'POST', headers, body: JSON.stringify(payload), signal, maxResponseBytes: 256 * 1024 }
}

function matchesStream(protocol: WireProtocol, text: string) {
  let complete = false
  for (const line of text.split(/\r\n|\n|\r/)) {
    if (!line.startsWith('data:')) { continue }
    const data = line.slice(5).trim()
    if (!data || data === '[DONE]') { continue }
    let frame
    try { frame = JSON.parse(data) } catch { continue }
    if (!frame || typeof frame !== 'object') { continue }
    if (frame.error || frame.type === 'response.failed') {
      throw new Error(frame.error?.message ?? frame.response?.error?.message ?? 'Model stream failed')
    }
    if (protocol === 'responses' && frame.type === 'response.completed' ||
        protocol === 'chat-completions' && frame.choices?.some?.((item: { finish_reason?: string }) => item.finish_reason) ||
        protocol === 'anthropic' && frame.type === 'message_stop' ||
        protocol === 'gemini' && frame.candidates?.some?.((item: { finishReason?: string }) => item.finishReason)) {
      complete = true
    }
  }
  return complete
}

const testImage='iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAUElEQVR4nO3PsQkAAAzDsPz/dHpFliLwbFCaTBvvu94DAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPAAcuOzw4j9XSHcAAAAASUVORK5CYII='
export async function measureCapabilities(route: Route, model: string, key: string, caps: import('../modelServices.js').ModelCapabilities,
  send:(p:Probe)=>Promise<Response>,signal:AbortSignal) {
  const measured={...caps}
  for(const feature of ['vision','thinking','search'] as const) {
    if(measured[feature]){continue}
    const test=probeFor(route,model,key,signal)
    const prompt=feature==='vision'?'Identify the two solid colors from left to right. Reply with two English color names only.':
      feature==='search'?'Use web search to find the official RFC Editor page of RFC 9110.':'Think through 27 times 39. Then provide just the product.'
    const chat=route.protocol==='chat-completions', gem=route.protocol==='gemini', anthropic=route.protocol==='anthropic'
    let payload
    if(gem){payload={contents:[{role:'user',parts:[{text:prompt},...(feature==='vision'?[{inlineData:{mimeType:'image/png',data:testImage}}]:[])]}],
      generationConfig:{maxOutputTokens:512,...(feature==='thinking'?{thinkingConfig:{includeThoughts:true}}:{})},...(feature==='search'?{tools:[{googleSearch:{}}]}:{})}}
    else if(anthropic){payload={model,stream:true,max_tokens:512,messages:[{role:'user',content:[{type:'text',text:prompt},...(feature==='vision'?[{type:'image',source:{type:'base64',media_type:'image/png',data:testImage}}]:[])]}],
      ...(feature==='thinking'?{thinking:{type:'adaptive'}}:{}),...(feature==='search'?{tools:[{type:'web_search_20250305',name:'web_search',max_uses:1}]}:{})}}
    else if(chat){payload={model,stream:true,messages:[{role:'user',content:[{type:'text',text:prompt},...(feature==='vision'?[{type:'image_url',image_url:{url:'data:image/png;base64,'+testImage}}]:[])]}],
      ...(feature==='thinking'?{reasoning_effort:'low'}:{}),...(feature==='search'?{web_search_options:{}}:{})}}
    else {payload={model,stream:true,store:false,input:[{role:'user',content:[{type:'input_text',text:prompt},...(feature==='vision'?[{type:'input_image',image_url:'data:image/png;base64,'+testImage}]:[])]}],
      ...(feature==='thinking'?{reasoning:{effort:'low',summary:'auto'}}:{}),...(feature==='search'?{tools:[{type:'web_search'}]}:{})}}
    const res=await send({...test,body:JSON.stringify(payload)})
    if([401,403,429].includes(res.status)){break}
    if(!res.ok){continue}
    const raw=await res.text(); if(!matchesStream(route.protocol,raw)){continue}
    const frames=raw.split(/\r?\n/).filter(l=>l.startsWith('data:')).flatMap(l=>{try{return [JSON.parse(l.slice(5))]}catch{return []}})
    if(feature==='vision'){
      const answer=frames.flatMap(f=>[f.choices?.[0]?.delta?.content,f.delta?.text,typeof f.delta==='string'?f.delta:'',...(f.candidates?.[0]?.content?.parts??[]).filter((p:{thought?:boolean})=>!p.thought).map((p:{text?:string})=>p.text)]).filter(Boolean).join('')
      measured.vision=/^\W*red\W+(?:and\s+)?blue\W*$/i.test(answer.trim())
    }else if(feature==='thinking'){measured.thinking=frames.some(f=>f.choices?.[0]?.delta?.reasoning_content || f.delta?.type==='thinking_delta' || f.type?.includes('reasoning_summary_text.delta') || f.candidates?.[0]?.content?.parts?.some((p:{thought?:boolean})=>p.thought))}
    else {measured.search=frames.some(f=>f.item?.type==='web_search_call' || f.content_block?.name==='web_search' || f.candidates?.[0]?.groundingMetadata?.groundingChunks?.length || f.choices?.[0]?.delta?.annotations?.length)}
  }
  return measured
}

export async function discoverProtocol(address: string, model: string, key: string, choice: ProtocolChoice,
  send: (probe: Probe) => Promise<Response>, signal: AbortSignal): Promise<Route> {
  if (!model.trim()) { throw new Error('需要模型名 / Model name required') }
  let last = ''
  for (const route of candidateRoutes(address, model, choice)) {
    signal.throwIfAborted()
    const response = await send(probeFor(route, model, key, signal))
    const text = await response.text()
    if (response.ok) {
      if (response.headers.get('content-type')?.toLowerCase().includes('text/event-stream') &&
          matchesStream(route.protocol, text)) { return route }
      continue
    }
    let detail = ''
    try { detail = String(JSON.parse(text)?.error?.message ?? '').slice(0, 240) } catch { /* Non-JSON gateway */ }
    if ([400, 404, 405, 415, 422, 501].includes(response.status)) {
      if (detail) { last = detail }
      continue
    }
    throw new Error('HTTP ' + response.status + (detail ? ' · ' + detail : ''))
  }
  throw new Error('未找到可用协议，请核对模型名或填写完整接口地址。 / Check the model or enter the full endpoint.' + (last ? ' ' + last : ''))
}

