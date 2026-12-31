import {randomUUID} from 'node:crypto'
import {authLabel} from './accounts.mjs'
import {controls} from './controls.mjs'
import {optionName,effortLabel} from './session-options.mjs'
import {speakable,topics} from './commands.mjs'

const projectQueries={
  pending:['待确认',['permission']],
  running:['运行中',['opening','running','cancelling']],
  blocked:['需要处理',['permission','waiting','failed','unknown']],
  overview:['任务概况',['permission','waiting','failed','unknown','opening','running','cancelling','done','cancelled']]
}
function projectStatus(desk,field){
  const [title,phases]=projectQueries[field]
  const rooms=[...desk.rooms.values()].filter(r=>r.s.cwd===desk.cwd&&phases.includes(r.s.phase)&&
    (r.s.group||desk.team.some(m=>m.id===r.s.agent)))
    .sort((a,b)=>phases.indexOf(a.s.phase)-phases.indexOf(b.s.phase)||(b.s.started||0)-(a.s.started||0))
  if(!rooms.length)return field==='overview'?'当前项目还没有任务。':'当前项目没有'+title+'的任务。'
  const info=rooms.slice(0,6).map(r=>desk.status(r,true))
  if(rooms.length>6)info.push('另外还有 '+(rooms.length-6)+' 项，在工作台查看')
  return title+'共 '+rooms.length+' 项。'+info.join('。')+'。'
}

function when(ms){
  return new Date(ms).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})
}
function quotaSummary(a){
  const rows=a.rows||[]
  if(a.state!=='in')return authLabel(a.state)+'。'+(a.reason||'暂时无法查看额度。')
  if(!rows.length)return a.reason||'当前登录方式未返回额度。'
  return rows.slice(0,3).map(w=>w.label+'剩余 '+w.remaining+'%'+
    (w.resetAt?'，'+when(w.resetAt)+'重置':'')).join('。')+(rows.length>3?'。更多窗口见账号与额度。':'。')
}

export async function inspect(desk,cmd,target,remote){
  const {cwd,group}=target
  const agent=cmd.agent||target.agent, field=cmd.field
  if(!topics.includes(field))return '未识别的查询。'
  const panel=(kind,text)=>desk.emit({type:'panel',payload:{id:randomUUID(),kind,cwd,group,agent,field,text}})
  const reply=(text,kind='answer')=>{
    if(cwd!==desk.cwd||group!==desk.group)return '已切换项目，查询已结束。'
    const safe=speakable(text,320)
    if(!remote||kind==='settings')panel(kind,safe)
    if(!remote)desk.say(safe)
    return safe
  }
  if(Object.hasOwn(projectQueries,field))return reply(projectStatus(desk,field))
  if(!desk.members().some(m=>m.id===agent))return reply('请明确要查看的成员。')
  const r=desk.room(cwd,agent,group),s=r.s
  const result=text=>reply(s.name+'，'+text)
  if(field==='settings')return reply('已打开 '+s.name+' 的设置，请在屏幕上选择。尚未更改。','settings')
  if(field==='quota'||field==='login'){
    if(!desk.accounts)return result('当前未连接本机状态服务。')
    const a=await desk.accounts.check(s.cli,{detail:field==='quota'||['kimi','trae'].includes(s.cli),force:true})
    if(field==='login'&&a.usageRejected)return result(a.reason)
    if(field==='login')return result(authLabel(a.state)+(a.lastIssue?.kind==='expired'?'。最近一次执行提示登录过期，请核对。':'。'))
    return result(quotaSummary(a))
  }
  if(!s.options&&!r.configuring&&!r.job&&!r.waiting){
    try{await controls(desk,r)}catch{return result('无法确认当前会话设置，请在成员设置中查看。')}
  }
  const current=s.options?.[field]
  if(!current?.value)return result((r.configuring?'正在读取，稍后再查。':
    field==='model'?'CLI 尚未返回当前模型。':'当前会话未返回推理强度。'))
  if(s.unconfirmed)return result('设置待核实，请在屏幕上重新读取。')
  if(s.options?.catalog){
    const source=s.settings?.[field]?'预选':'CLI 默认'
    if(field==='model'&&current.value==='default')return result('模型跟随 CLI 默认设置。')
    return result(source+(field==='model'?'模型为 '+optionName(current):'推理强度为 '+effortLabel(current.value))+'。')
  }
  return result(field==='model'?'当前模型为 '+optionName(current)+'。':
    '推理强度为 '+effortLabel(current.value)+'。')
}
