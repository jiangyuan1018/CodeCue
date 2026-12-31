import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {tmpdir} from 'node:os'

// Short-lived stdio queries only. Keep configuration, identity and raw error
// payloads in this process. Never start a thread, prompt or approval flow.
export async function appServerRead(path,query){
  const proc=spawn(path,['app-server','--listen','stdio://'],{cwd:tmpdir(),stdio:['pipe','pipe','ignore'],env:{...process.env,NO_COLOR:'1',CHECK_CLI_UPDATE:'false',NO_OPEN_BROWSER:'1'}})
  const pending=new Map()
  let id=0,closed=false,denied=false
  const close=()=>{
    closed=true
    for(const resolve of pending.values())resolve(null)
    pending.clear()
  }
  proc.once('error',close);proc.once('exit',close);proc.stdin.on('error',close)
  const reader=createInterface({input:proc.stdout})
  reader.on('line',line=>{
    let r
    try{r=JSON.parse(line)}catch{return}
    if(!r||r.method||!pending.has(r.id))return
    if(/(?:\b401\b|Unauthorized|invalid token|token has expired)/i.test(r.error?.message||''))denied=true
    pending.get(r.id)(r.result??null)
    pending.delete(r.id)
  })
  const send=msg=>proc.stdin.write(JSON.stringify(msg)+'\n')
  const rpc=(method,params={})=>closed?null:new Promise(resolve=>{
    pending.set(++id,resolve)
    send({id,method,params})
  })
  const timer=setTimeout(close,14000)
  try{
    if(!await rpc('initialize',{clientInfo:{name:'codecue',version:'0.7.3'}}))throw Error('无法连接本机 CLI，请稍后再试。')
    send({method:'initialized'})
    return await query(rpc,()=>denied)
  }finally{
    clearTimeout(timer);reader.close();proc.stdin.end()
    setTimeout(()=>{if(proc.exitCode==null&&!proc.killed)proc.kill()},800).unref()
  }
}
