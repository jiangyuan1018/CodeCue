import {catalogFor,checkedValue,effortLabel,optionName,verifySettings} from './session-options.mjs'

const savedValues=options=>Object.fromEntries(['model','effort'].flatMap(k=>options[k]?.value?[[k,options[k].value]]:[]))
const wantSettings=prefs=>!!(prefs?.model||prefs?.effort)
const sessionInput=s=>({agent:s.cli,cwd:s.dir||s.cwd,key:s.key,settings:s.settings})
const attach=(r,session)=>{
  r.session=session
  r.catalog=null
  r.s.configError=''
  r.s.session=session.id||''
  r.s.steer=!!session.steer
}
export function summary(options){
  if(!options)return ''
  const model=optionName(options.model)
  const effort=effortLabel(options.effort?.value)
  return [model==='Default (recommended)'?'CLI 默认':model,effort].filter(Boolean).join(' · ')
}

// All entries, including a workspace created by a group assignment, pass this
// gate before the first user prompt. Never quietly fall back to a different model.
export async function connectRoom(desk,r){
  const {s}=r
  if(!r.session){
    const wasCatalog=s.options?.catalog
    const slow=setTimeout(()=>{
      if(!r.job?.stopping){
        if(r.job)s.activity='仍在连接，请查看 macOS 文件夹授权提示'
        else s.slowSetup=true
        desk.show(r)
      }
    },8000)
    let session
    try{session=await desk.backend.open(sessionInput(s))}
    finally{clearTimeout(slow);s.slowSetup=false}
    attach(r,session)
    if(wasCatalog)s.options=null
  }
  if(!r.session.options){
    if(wantSettings(s.settings))throw Error('CLI 未提供设置回读，任务未发送。')
    return
  }
  let actual=await r.session.options()
  if(!s.task&&s.cli==='claude'&&s.initial&&!s.initial.effort)s.initial=savedValues(actual)
  if(wantSettings(s.settings))actual=await r.session.configure(s.settings)
  s.options=verifySettings(actual,s.settings)
  s.verifiedAt=Math.max(Date.now(),(s.verifiedAt||0)+1)
}

function selectCatalog(r,settings){
  const options=r.catalog(settings)
  for(const field of ['model','effort']){
    if(settings?.[field])checkedValue(options,field,settings[field])
  }
  return options
}
function prepareCatalog(r,{data,at,cached}){
  const {s}=r
  const select=catalogFor(s.cli,data)
  r.catalog=prefs=>({...select(prefs),cached:!!cached})
  s.verifiedAt=Math.max(Date.now(),(s.verifiedAt||0)+1)
  s.catalogAt=at
  try{s.options=selectCatalog(r,s.settings)}
  catch{
    s.options=r.catalog()
    s.unconfirmed=true
    throw Error('之前的选择已不在 CLI 列表里。请重新选择，或还原初始设置。')
  }
}

function failed(desk,s,e){
  desk.accounts?.observe(s.cli,{status:'failed',error:e.message})
  s.configError=String(e.message||'读取会话失败').replace(/https?:\/\/\S+|(?:bearer\s+|sk-)\S+/ig,'[已隐藏]').slice(0,240)
}
function requireAvailable(desk,s){
  const state=desk.accounts?.values.get(s.cli)?.state
  if(['out','expired','missing'].includes(state))throw Error('请先检查本机 CLI 的安装和登录状态。')
}

// Ignore late catalog responses after the user changes sessions or starts a task.
async function readCatalog(desk,r,force){
  const {s}=r,{key,task}=s,lists=desk.backend.catalogs
  const current=()=>desk.owns(r)&&s.key===key&&s.task===task&&!r.session&&!r.configuring&&!r.job&&!desk.closing
  const loading=force||!s.options&&!lists.peek?.(s)
  if(loading){
    s.loadingCatalog=true
    s.configError=''
    desk.show(r)
  }
  try{
    requireAvailable(desk,s)
    const result=await lists.get(s,{force})
    if(!current())return
    requireAvailable(desk,s)
    if(!s.configError&&!s.unconfirmed&&s.options?.catalog&&s.catalogAt===result.at&&s.options.cached===!!result.cached)return s.options
    prepareCatalog(r,result)
    s.configError=''
    if(s.unconfirmed){s.unconfirmed=false;desk.save()}
    return s.options
  }catch(e){
    if(!current())return
    failed(desk,s,e)
    throw e
  }finally{
    s.loadingCatalog=false
    if(!desk.closing&&desk.owns(r))desk.show(r)
  }
}

async function change(r,field,value){
  const {s}=r
  const initial=s.initial||savedValues(s.options)
  const before=s.settings||{}
  const restoring=field==='restore'
  const settings=restoring?{}:{...before,[field]:checkedValue(s.options,field,value)}
  if(s.options?.catalog){
    if(!restoring&&field==='model'&&settings.effort&&
        !r.catalog(settings).effort.choices.some(o=>o.id===settings.effort))
      throw Error('该模型不支持已选的推理强度。请先更换档位，或还原初始设置。')
    s.options=selectCatalog(r,settings)
  }else{
    const desired=restoring?initial:settings
    const previous=savedValues(s.options)
    try{
      s.options=verifySettings(await r.session.configure(desired),desired)
    }catch(e){
      // A provider can accept a model and reject its effort. Restore the last
      // confirmed pair if possible, and never label a partial change as saved.
      try{s.options=await r.session.configure(previous)}
      catch{
        s.options=null
        s.unconfirmed=true
        throw Error('没能还原上次设置，任务已暂停。请重新读取设置。')
      }
      throw e
    }
  }
  s.settings=settings
  s.choiceLabel=restoring?'':summary({model:settings.model&&s.options.model,effort:settings.effort&&s.options.effort})
  s.initial=restoring?null:initial
  s.verifiedAt=Math.max(Date.now(),(s.verifiedAt||0)+1)
}

export async function controls(desk,r,cmd={}){
  const {s}=r
  if(r.job||r.waiting||r.applying||desk.preparing||desk.closing)throw Error('请在任务空闲时调整设置。')
  if(r.configuring)throw Error('正在读取或保存设置，请稍候。')
  if(cmd.field&&(!s.options||cmd.version!==s.verifiedAt))throw Error('设置已变化，请刷新后重试。')
  if(!cmd.field&&!cmd.connect&&!r.session&&desk.backend.catalogs?.supports(s.cli)){
    if(!r.reading)r.reading=readCatalog(desk,r,cmd.force===true).finally(()=>{r.reading=null})
    return r.reading
  }
  r.configuring=s.configuring=true
  s.configError=''
  if(!cmd.field)desk.show(r)
  const slow=cmd.field&&setTimeout(()=>desk.show(r),120)
  try{
    if(cmd.field){
      requireAvailable(desk,s)
      await change(r,cmd.field,cmd.value)
    }else{
      await desk.accounts?.preflight(s,{force:cmd.force===true})
      try{await connectRoom(desk,r)}
      catch(error){
        // A previously pinned option may have disappeared. Allow inspecting and
        // replacing it without letting a task run under unconfirmed settings.
        if(wantSettings(s.settings)&&!s.options?.catalog)s.unconfirmed=true
        if(!r.session?.options)throw error
        s.options=await r.session.options()
        s.verifiedAt=Date.now()
        s.unconfirmed=true
        throw error
      }
    }
    const recovered=s.unconfirmed
    s.unconfirmed=false
    if(cmd.field||recovered)desk.save()
    return s.options
  }catch(e){
    failed(desk,s,e)
    throw e
  }finally{
    clearTimeout(slow)
    if(cmd.field&&cmd.choiceId)s.choiceAck=cmd.choiceId
    r.configuring=s.configuring=false
    desk.show(r)
  }
}
