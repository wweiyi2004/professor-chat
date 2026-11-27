export async function acpAnswer(task,prompt,signal,emit,fetcher=fetch) {
  const link=new URL(task.link)
  if(link.protocol!=='https:' || link.hostname!=='acp.workbuddy.cn' || link.username||link.password || !task.token || !task.task_id)throw Error('Invalid WorkBuddy ACP connection')
  const headers={Authorization:'Bearer '+task.token}
  const res=await fetcher(link,{headers:{...headers,Accept:'text/event-stream'},signal,redirect:'error'})
  if(!res.ok||!res.body)throw Error('WorkBuddy ACP HTTP '+res.status)
  const connection=res.headers.get('Acp-Connection-Id')
  if(!connection){await res.body.cancel();throw Error('WorkBuddy ACP connection ID missing')}
  const post=async(msg)=>{
    const r=await fetcher(link,{method:'POST',signal,redirect:'error',headers:{...headers,'Acp-Connection-Id':connection,'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',...msg})})
    if(!r.ok)throw Error('WorkBuddy ACP send failed: '+r.status)
    await r.body?.cancel()
  }
  const sessionId=String(task.task_id),reader=res.body.getReader(),decoder=new TextDecoder()
  let buffer='',stage=1,sentText=false,finished=false
  try{
    await post({id:1,method:'initialize',params:{protocolVersion:1,clientCapabilities:{fs:{readTextFile:false,writeTextFile:false}}}})
    for(;;){
      const chunk=await reader.read(); if(chunk.done)throw Error('WorkBuddy connection interrupted')
      buffer+=decoder.decode(chunk.value,{stream:true})
      let boundary
      while((boundary=/\r?\n\r?\n/.exec(buffer))){
        const block=buffer.slice(0,boundary.index);buffer=buffer.slice(boundary.index+boundary[0].length)
        const payload=block.split(/\r?\n/).filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trimStart()).join('\n')
        if(!payload)continue
        const m=JSON.parse(payload)
        if(m.method && m.id!=null) {
          if(m.method==='session/request_permission')await post({id:m.id,result:{outcome:{outcome:'cancelled'}}})
          else await post({id:m.id,error:{code:-32601,message:'Unsupported interactive operation'}})
        }else if(m.method==='session/update'&&stage===3){
          const u=m.params?.update;if(u?.sessionUpdate==='agent_message_chunk'&&u.content?.type==='text'){emit(u.content.text);sentText=true}
        }else if(m.id===stage&&!m.method){
          if(m.error)throw Error(m.error.message??'WorkBuddy RPC failed')
          if(stage===1){stage=2;await post({id:2,method:'session/load',params:{sessionId,cwd:'/workspace',mcpServers:[]}})}
          else if(stage===2){stage=3;await post({id:3,method:'session/prompt',params:{sessionId,prompt:[{type:'text',text:prompt}]}})}
          else{finished=true;if(!sentText||m.result?.stopReason!=='end_turn')throw Error('WorkBuddy stopped: '+(m.result?.stopReason??'unknown'));return}
        }
      }
      if(buffer.length>2000000)throw Error('WorkBuddy frame too large')
    }
  }finally{
    if(stage===3&&!finished){
      await fetcher(link,{method:'POST',redirect:'error',signal:AbortSignal.timeout(3000),
        headers:{...headers,'Acp-Connection-Id':connection,'Content-Type':'application/json'},
        body:JSON.stringify({jsonrpc:'2.0',method:'session/cancel',params:{sessionId}})})
        .then(r=>r.body?.cancel()).catch(()=>{})
    }
    await reader.cancel().catch(()=>{})
  }
}

