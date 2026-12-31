// Never send raw status/usage output, account IDs, or credentials to the UI.
// These checks do not start an inference turn, change provider or log anyone in.
import {execFile} from 'node:child_process'
import {appServerRead} from './app-server.mjs'
import {promisify} from 'node:util'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,basename} from 'node:path'
import {readKimi} from './kimi-usage.mjs'
import {providers} from './providers.mjs'

const exec=promisify(execFile)
const commands={
  codex:['login','status'], claude:['auth','status'],
  doubao:['auth','status'],cursor:['status','--format','json'],trae:['login','status']
}
const loginCommands={codex:'codex login',claude:'claude auth login',
  kimi:'kimi login',doubao:'doubao login',cursor:'cursor-agent login',opencode:'opencode auth login'}
const env=()=>({...process.env,NO_COLOR:'1',CHECK_CLI_UPDATE:'false',DOUBAO_CLI_NO_UPDATE_CHECK:'1',NO_OPEN_BROWSER:'1'})
async function run(path,args){
  try{
    const {stdout,stderr}=await exec(path,args,{env:env(),cwd:tmpdir(),timeout:12000,maxBuffer:1024*1024})
    return {stdout,stderr,code:0}
  }catch(e){
    return {stdout:e.stdout||'',stderr:e.stderr||'',code:e.code,failed:!!e.signal||typeof e.code!=='number'}
  }
}
function json(text){try{return JSON.parse(text)}catch{return null}}
export function authState(cli,{stdout='',stderr='',code,failed}){
  const raw=(stdout+'\n'+stderr).replace(/\x1b\[[0-9;]*[A-Za-z]/g,'')
  const data=json(stdout)
  if(failed)return 'unknown'
  if(cli==='claude'||cli==='cursor'){
    const flag=cli==='claude'?data?.loggedIn:data?.isAuthenticated
    if(flag===true&&code===0)return 'in'
    if(flag===false||data?.status==='unauthenticated')return 'out'
    return 'unknown'
  }
  if(/(?:token|credentials?|login|session).*?expired|登录(?:状态)?已?过期|凭证(?:失效|已过期)/i.test(raw))return 'expired'
  if(/not\s+(?:logged\s*in|authenticated|signed\s*in)|unauthenticated|logged out|login required|未登录|尚未登陆|未进行登录/i.test(raw))return 'out'
  if(code===0&&/\b(?:logged\s+in|authenticated|signed\s+in)\b|已经?登录|登录成功/i.test(raw))return 'in'
  return 'unknown'
}
export function taskBlock(message){
  if(/(?:token|credentials?|login|session).*?(?:expired|cannot be refreshed)|登录已过期|凭证已过期/i.test(message))return 'expired'
  if(/authentication required|not logged in|please (?:run .?\/login|sign in)|需要登录|未登录|invalid api key|invalid authentication credentials/i.test(message))return 'out'
  if(/quota[_ ]exceeded|usage limit (?:reached|exceeded)|hit your usage limit|quota[_ ]exhausted|insufficient_quota|额度(?:不足|已用完)/i.test(message))return 'limit'
  return ''
}
const validPercent=v=>Number.isFinite(v)&&v>=0&&v<=100
const stamp=ms=>Number.isFinite(ms)&&ms>0&&ms<8.64e15?ms:null
const remaining=v=>Math.round((100-v)*100)/100
const period=mins=>!Number.isFinite(mins)||mins<1?'':mins%1440===0?mins/1440+' 天':mins%60===0?mins/60+' 小时':mins+' 分钟'
const safeLabel=v=>typeof v==='string'&&v.length<=80&&!/[\x00-\x1f@]|https?:\/\/|(?:^|\W)(?:sk-|bearer )/i.test(v)?v.trim():''
export function codexWindows(usage){
  const groups=usage?.rateLimitsByLimitId, rows=[]
  const entries=Object.entries(groups||{}).filter(([,v])=>v?.primary||v?.secondary)
  const primary=usage?.rateLimits
  if(primary&&(!entries.length||primary.limitId&&!entries.some(([id])=>id===primary.limitId)))
    entries.unshift([primary.limitId||'codex',primary])
  for(const [id,group] of entries){
    const name=id==='codex'?'':safeLabel(group.limitName)||safeLabel(id)
    for(const win of [group.primary,group.secondary]){
      if(!validPercent(win?.usedPercent))continue
      const label=[name,period(win.windowDurationMins)].filter(Boolean).join(' · ')||'Codex'
      rows.push({label,remaining:remaining(win.usedPercent),resetAt:stamp(win.resetsAt*1000)})
    }
  }
  return rows
}
export function traeWindows(response){
  const u=response?.usage
  if(!validPercent(u?.usage_percent))return []
  const ms=Number.isFinite(u.reset_time)?u.reset_time:null
  const resetAt=stamp(ms&&ms<1e12?ms*1000:ms)
  return [{label:'每周基础额度',remaining:remaining(u.usage_percent),resetAt}]
}
export function claudeWindows(data){
  if(data?.rate_limits_available!==true||!data.rate_limits)return []
  const rates=data.rate_limits, rows=[]
  function include(label,w){
    if(label&&validPercent(w?.utilization))rows.push({label,remaining:remaining(w.utilization),resetAt:stamp(Date.parse(w.resets_at))})
  }
  include('5 小时',rates.five_hour);include('7 天',rates.seven_day)
  include('应用 · 7 天',rates.seven_day_oauth_apps)
  if(Array.isArray(rates.model_scoped)&&rates.model_scoped.length){
    for(const row of rates.model_scoped)include(safeLabel(row?.display_name),row)
  }else{
    include('Opus · 7 天',rates.seven_day_opus);include('Sonnet · 7 天',rates.seven_day_sonnet)
  }
  return rows
}

// Both tools offer stdio app-server control requests with different usage
// methods. They never share a process, identity or quota.
async function appServerUsage(path,cli){
  return appServerRead(path,async(rpc,denied)=>{
    const a=await rpc('account/read',{refreshToken:false})
    const unauthorized=()=>({rows:[],usageRejected:true,reason:'本地已登录，但额度接口未通过身份验证。请重新登录后刷新。'})
    if(!a&&denied())return unauthorized()
    if(!a)throw Error()
    if(cli==='trae'){
      if(a.account?.type!=='trae')return {rows:[],reason:'当前账号没有返回 TRAE 周额度。'}
      const data=await rpc('model/internalUsage/read')
      if(!data&&denied())return unauthorized()
      if(!data)throw Error()
      return {rows:traeWindows(data),reason:'TRAE 没有返回每周基础额度。'}
    }
    if(a.account?.type!=='chatgpt')return !a.account&&a.requiresOpenaiAuth?
      {state:'out',rows:[],reason:'请先登录 Codex。'}:{rows:[],reason:'当前登录方式未提供 ChatGPT 用量窗口。'}
    const result=await rpc('account/rateLimits/read')
    if(!result&&denied())return unauthorized()
    if(!result)throw Error()
    return {rows:codexWindows(result),reason:'该账号没有返回用量窗口。'}
  })
}

export function claudeModels(models){
  if(!Array.isArray(models))return []
  return models.flatMap(m=>{
    const id=safeLabel(m?.value)
    if(!id)return []
    const levels=Array.isArray(m.supportedEffortLevels)?m.supportedEffortLevels.map(safeLabel).filter(Boolean):[]
    return [{id,name:safeLabel(m.displayName)||id,levels:[...new Set(levels)]}]
  })
}
async function claudeQuota(path,modelsOnly=false){
  const {query}=await import('@anthropic-ai/claude-agent-sdk')
  const cwd=await mkdtemp(join(tmpdir(),'codecue-usage-'))
  const abortController=new AbortController()
  const stop=setTimeout(()=>abortController.abort(),14000)
  // The SDK requires an open input stream for control requests. Never write a prompt.
  const prompt=(async function*(){
    if(!abortController.signal.aborted)await new Promise(resolve=>abortController.signal.addEventListener('abort',resolve,{once:true}))
  })()
  let client
  try{
    // --disable-slash-commands alone can still follow skill links into a
    // protected desktop. Keep auth and model selection, skip customizations
    // for these read-only SDK calls only. Never change the actual ACP launch.
    const statusEnv={...env(),CLAUDE_CODE_SAFE_MODE:'1'}
    client=query({prompt,options:{cwd,abortController,settingSources:['user'],env:statusEnv,persistSession:false,
      tools:[],strictMcpConfig:true,extraArgs:{'disable-slash-commands':null},permissionMode:'dontAsk',pathToClaudeCodeExecutable:path}})
    const modelCatalog=claudeModels(await client.supportedModels().catch(()=>[]))
    if(modelsOnly)return {modelCatalog}
    const data=await client.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({skipBehaviors:true}).catch(()=>null)
    return {modelCatalog,rows:claudeWindows(data),reason:data?.rate_limits_available===false?
      '当前 Claude 登录方式未提供订阅额度。可在 Claude Code 用 /usage 核对。':'Claude Code 未返回有效的额度窗口。'}
  }finally{
    clearTimeout(stop);abortController.abort();client?.close()
    await rm(cwd,{recursive:true,force:true})
  }
}
export async function readClaudeModels(path){
  return {items:(await claudeQuota(path,true)).modelCatalog}
}
const sources={trae:'TRAE · model/internalUsage/read',codex:'Codex · account/rateLimits/read',claude:'Claude Code · SDK /usage'}
const usageReaders={trae:appServerUsage,codex:appServerUsage,claude:path=>claudeQuota(path)}
const fallback={
  dsh:'当前 dsh 未提供账号查询。请在 DeepSeek Harness 中核对账户与余额。',
  gemini:'请在 Gemini CLI 中用 /stats 查看。',
  opencode:'不同模型可以使用不同服务商，请在对应服务商核对。'
}
export function authLabel(state){
  return ({in:'已登录',out:'未登录',expired:'登录已过期',missing:'未安装',unsupported:'未提供登录查询',manual:'点击查询',unknown:'登录状态未知'})[state]||'等待检查'
}
export async function readAccount(cli,path,detail=false,signal){
  if(!path)return {state:'missing',checkedAt:Date.now(),rows:[]}
  if(cli==='kimi'){
    if(!detail)return {state:'manual',checkedAt:Date.now(),rows:[],login:loginCommands.kimi}
    const result=await readKimi(path,env(),signal).catch(()=>({state:'unknown',reason:'Kimi 查询失败，请稍后重试。',rows:[]}))
    return {...result,source:'Kimi Code · 本机套餐接口',usageSource:'Kimi Code · /oauth/usage',
      login:loginCommands.kimi,checkedAt:Date.now(),usageAt:Date.now()}
  }
  const args=commands[cli]
  const binary=basename(path)
  const login=cli==='trae'&&/^(trae-cli|traecli|traex)$/.test(binary)?binary+' login':loginCommands[cli]
  const source=args?[binary,...args].join(' '):''
  const state=args?authState(cli,await run(path,args)):'unsupported'
  const base={state,source,login,checkedAt:Date.now(),rows:[]}
  if(!args||!usageReaders[cli])return {...base,reason:fallback[cli]||'当前 CLI 未提供可读取的额度。'}
  if(!detail||state!=='in')return base
  const usageSource=sources[cli]
  try{
    const usage=await usageReaders[cli](path,cli)
    return {...base,...usage,usageSource,usageAt:Date.now(),reason:usage.rows.length?'':usage.reason}
  }catch{
    return {...base,usageSource,usageAt:Date.now(),reason:'这次没有读到额度，请稍后刷新。'}
  }
}

export class Accounts{
  values=new Map()
  pending=new Map()
  stop=new AbortController()
  constructor(paths,emit,read=readAccount){this.paths=paths;this.emit=emit;this.read=read}
  publish(cli,fields){
    this.values.set(cli,fields)
    this.emit({type:'account',cli,account:fields})
    return fields
  }
  async close(){
    this.stop.abort()
    await Promise.allSettled([...this.pending.values()].map(p=>p.result))
  }
  async check(cli,{detail=false,force=false}={}){
    this.stop.signal.throwIfAborted()
    if(!providers.some(p=>p.id===cli))throw Error('未识别的 CLI。')
    const other=this.pending.get(cli)
    if(other){
      if(!detail||other.detail)return other.result
      await other.result
      return this.check(cli,{detail,force})
    }
    const last=this.values.get(cli)
    if(cli==='trae'&&last?.usageRejected)detail=true
    const now=Date.now()
    if(cli==='kimi'&&last&&!detail){
      if(!force)return last
      // A rejected Kimi login can only be verified by a fresh usage response.
      detail=true
    }
    if(!force&&last&&now-last.checkedAt<60000&&(!detail||now-last.usageAt<60000))return last
    this.publish(cli,{...last,checking:true})
    const result=this.read(cli,this.paths[cli],detail,this.stop.signal).catch(()=>({state:'unknown',checkedAt:Date.now(),rows:[]})).then(value=>{
      const recent=this.values.get(cli)
      const next={...value,checking:false,lastIssue:recent?.lastIssue,lastSuccess:recent?.lastSuccess}
      // A real rejection received during a slower check wins over that check.
      if(recent.lastIssue!==last?.lastIssue&&['expired','out'].includes(recent.lastIssue?.kind))next.state=recent.lastIssue.kind
      if(next.state!=='in')next.rows=[]
      else if(next.rows.length&&['expired','out'].includes(next.lastIssue?.kind))next.lastIssue=null
      return this.publish(cli,next)
    }).finally(()=>this.pending.delete(cli))
    this.pending.set(cli,{detail,result})
    return result
  }
  observe(cli,terminal){
    const last=this.values.get(cli)||{}
    if(terminal.status==='done')return this.publish(cli,{...last,lastIssue:null,lastSuccess:Date.now()})
    if(terminal.status!=='failed')return
    const kind=taskBlock(terminal.error)
    if(!kind)return
    const update=kind==='limit'?{}:{state:kind,rows:[],checkedAt:Date.now()}
    return this.publish(cli,{...last,...update,lastIssue:{kind,at:Date.now()}})
  }
  async preflight(m,{detail=false,force=false}={}){
    const prior=this.values.get(m.cli)
    const account=await this.check(m.cli,{detail,force:force||['expired','out'].includes(prior?.state)})
    if(['missing','out','expired'].includes(account.state))
      throw Error(m.name+' '+authLabel(account.state)+'，请在「账号与额度」中处理后重试。')
  }
}
