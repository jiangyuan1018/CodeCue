import {spawn} from 'node:child_process'
import {get} from 'node:http'
import {createInterface} from 'node:readline'
import {tmpdir} from 'node:os'
import {mkdtemp,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {once} from 'node:events'

const labels={limit5h:'5 小时',limit7d:'7 天',monthTotal:'月度总额度',monthCode:'月度编程额度'}
export function kimiUsage(reply){
  const data=reply?.data
  const unknown={state:'unknown',rows:[],reason:'未能读取 Kimi Code 套餐，可在 Kimi 中用 /usage 核对。'}
  if(data?.kind==='error'&&data.status===401)return {...unknown,state:'expired'}
  if(data?.kind!=='ok'||!data.quota?.usages)return unknown
  const rows=[]
  for(const [key,label] of Object.entries(labels)){
    const win=data.quota.usages[key]
    if(!Number.isFinite(win?.usedRatio)||win.usedRatio<0||win.usedRatio>1)continue
    const resetAt=Date.parse(win.resetAt)
    rows.push({label,remaining:Math.round((1-win.usedRatio)*10000)/100,resetAt:Number.isFinite(resetAt)?resetAt:null})
  }
  return {state:'in',rows,reason:rows.length?'':'账号已响应，但没有返回套餐窗口。'}
}

// Only use the private startup pipe of this child. No config, token file,
// existing user server, browser, proxy, redirects or user-controlled endpoints.
function readOnce(port,token,signal){
  return new Promise((resolve,reject)=>{
    const req=get({host:'127.0.0.1',port,path:'/api/v1/oauth/usage?provider=kimi-code',
      agent:false,headers:{Authorization:'Bearer '+token},signal},res=>{
      let body=''
      res.setEncoding('utf8')
      res.on('error',reject)
      res.on('data',part=>{
        body+=part
        if(body.length>256*1024)res.destroy(Error('额度响应过大。'))
      })
      res.on('end',()=>{
        try{resolve(kimiUsage(res.statusCode===200?JSON.parse(body):null))}
        catch{resolve(kimiUsage(null))}
      })
    })
    req.on('error',reject)
  })
}

export async function readKimi(path,env,signal){
  signal?.throwIfAborted()
  const cwd=await mkdtemp(join(tmpdir(),'cue-kimi-'))
  const child=spawn(path,['web','--no-open','--port','0','--host','127.0.0.1'],
    {env,cwd,stdio:['ignore','pipe','ignore']})
  const closed=once(child,'close').catch(()=>{})
  const reader=createInterface({input:child.stdout})
  const abort=new AbortController()
  const cancel=()=>{abort.abort();reader.close();if(child.exitCode===null)child.kill('SIGTERM')}
  const stop=setTimeout(cancel,14000)
  signal?.addEventListener('abort',cancel,{once:true})
  try{
    signal?.throwIfAborted()
    for await(const line of reader){
      const link=line.match(/http:\/\/127\.0\.0\.1:\d+[^\s\x1b]*/)?.[0]
      if(!link)continue
      const url=new URL(link)
      const secret=new URLSearchParams(url.hash.slice(1)).get('token')
      if(!url.port||!secret||child.exitCode!==null)break
      return await readOnce(+url.port,secret,abort.signal)
    }
    return kimiUsage(null)
  }finally{
    clearTimeout(stop)
    signal?.removeEventListener('abort',cancel)
    reader.close()
    if(child.exitCode===null)child.kill('SIGTERM')
    const bound=setTimeout(()=>{if(child.exitCode===null)child.kill('SIGKILL')},1750)
    await closed
    clearTimeout(bound)
    await rm(cwd,{recursive:true,force:true})
  }
}
