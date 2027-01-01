import {randomUUID} from 'node:crypto'
import {existsSync, mkdirSync, readFileSync, writeFileSync, renameSync} from 'node:fs'
import {join} from 'node:path'
import {parseCommand,speakable,nextReference} from './commands.mjs'
import {Teams,memberFields,memberFromState} from './teams.mjs'
import {providers} from './providers.mjs'
import {verifySettings} from './session-options.mjs'
import {inspect} from './inspections.mjs'
import {connectRoom,summary} from './controls.mjs'
import {directory} from './paths.mjs'
import {parseAssignment,mentionsTeam,requestsReview} from './assignment.mjs'

const labelOf=s=>s.name.replace(/ CLI$/,'')
const busy = new Set(['opening','running','cancelling','permission','waiting'])
const readable = {opening:'正在连接',running:'执行中',done:'本轮结束',failed:'执行失败',cancelled:'已停止',idle:'等待任务',permission:'等待确认',waiting:'等待工作目录',cancelling:'正在停止',unknown:'上次结果待核实'}
const toolNames = {read:'读文件',edit:'编辑',execute:'运行命令',search:'搜索',fetch:'查询',delete:'删除',move:'移动'}
const toolStatus = {completed:'已完成',failed:'失败',pending:'等待',in_progress:'进行中',cancelled:'已取消'}
const errorText = e=>speakable(e?.message || e || '连接失败',500)
const newKey=()=> 'codecue-'+randomUUID()
const idOf=(cwd,agent,group='')=>JSON.stringify([cwd,group,agent])
const executionDir=r=>r.s.dir||r.s.cwd
const record=(role,text)=>({role,text,id:randomUUID(),at:Date.now()})

export class Desk {
  rooms=new Map()
  unavailableHistory=[]
  cwd=''
  group=''
  agent=''
  focusRevision=0
  pending=[]
  closing=false
  constructor({backend,stateDir,emit,accounts,notify=()=>false,onTeamChanged=()=>{}}){
    this.accounts=accounts
    this.teams=new Teams(stateDir,backend?.paths)
    this.agent=this.teams.starter[0]?.id||''
    this.onTeamChanged=onTeamChanged
    this.paths=backend?.paths
    this.notify=notify
    this.stateDir=stateDir
    this.backend=backend
    this.emit=emit
    if(stateDir) {
      mkdirSync(stateDir,{recursive:true,mode:0o700})
      this.file=join(stateDir,'tasks.json')
      if(existsSync(this.file)) {
        for(const s of JSON.parse(readFileSync(this.file,'utf8'))) {
          // Local history is user data. Skip unavailable providers without
          // dropping their records on the next save or exposing them to voice.
          if(!providers.some(p=>p.id===(s.cli||s.agent))){
            this.unavailableHistory.push(s)
            continue
          }
          if(busy.has(s.phase)) s.phase='unknown'
          Object.assign(s,memberFields(memberFromState(s)))
          s.group??=''
          this.rooms.set(idOf(s.cwd,s.agent,s.group),{s:{...s,queue:[],permission:null,activity:readable[s.phase],steer:false},prior:true})
        }
      }
    }
  }
  save(){
    if(!this.file) return
    const data=[...this.rooms.values()].map(({s})=>{
      const {agent,cwd,key,phase,session,task,group,dir,source,jobTitle,title,constraint,created,started,ended}=s
      // A crash can leave a queue behind. Save the text as history only,
      // never as instructions to run on the next launch.
      const history=s.messages.slice(-40)
      if(s.queue.length)history.push({...record('notice','上次退出前仍在排队，未自动重发\n'+s.queue.join('\n')),task})
      const messages=history.map(m=>({...m,text:m.text.slice(-12000)}))
      return {agent,...memberFields(s),settings:s.settings,choiceLabel:s.choiceLabel,initial:s.initial,lastUsed:s.lastUsed,unconfirmed:s.unconfirmed,order:s.order,cwd,key,phase,session,task,group,dir,source,jobTitle,title,constraint,created,started,ended,messages}
    })
    try{
      writeFileSync(this.file+'.tmp',JSON.stringify(data.concat(this.unavailableHistory)),{mode:0o600})
      renameSync(this.file+'.tmp',this.file)
    }catch(e){this.emit({type:'error',text:'保存任务记录失败 · '+errorText(e)})}
  }
  get team(){return this.teams.forProject(this.cwd).team}
  members(cwd=this.cwd,group=this.group){
    if(!group)return this.teams.forProject(cwd).team
    return [...this.rooms.values()].map(r=>r.s)
      .filter(s=>s.cwd===cwd&&s.group===group&&s.dir)
      .sort((a,b)=>(a.order??0)-(b.order??0)).map(memberFromState)
  }
  room(cwd,agent,group=cwd===this.cwd?this.group:''){
    if(!cwd)throw Error('请先选择项目文件夹')
    const id=idOf(cwd,agent,group)
    const member=this.teams.forProject(cwd).team.find(m=>m.id===agent)
    if(group&&this.rooms.has(id))return this.rooms.get(id)
    if(!member)throw Error('请先添加或选择团队成员。')
    if(!this.rooms.has(id))this.rooms.set(id,{s:{
      cwd,group,agent,...memberFields(member),key:newKey(),phase:'idle',activity:readable.idle,task:'',session:'',messages:[],queue:[],permission:null,steer:false
    }})
    const room=this.rooms.get(id)
    if(!group)Object.assign(room.s,memberFields(member))
    return room
  }
  owns(r){return this.rooms.get(idOf(r.s.cwd,r.s.agent,r.s.group))===r}
  updateTeam(cmd){
    if(this.preparing)throw Error('正在准备工作区，请稍后调整团队。')
    const {cwd}=this
    if(cmd.action==='remove'&&[...this.rooms.values()].some(r=>r.s.cwd===cwd&&r.s.agent===cmd.agent&&
      (r.job||r.waiting||r.applying||r.configuring)))throw Error('该成员仍在执行任务，请先停止或等待结束。')
    const changed=this.teams.update(cwd,cmd,this.paths)
    const added=cmd.action==='add'||cmd.action==='restore'
    const previousGroup=this.group
    const group=added?'':this.group
    const selected=added?changed[0].id:this.agent
    this.select(cwd,selected,group)
    this.save()
    this.emit({type:'panel',payload:{id:randomUUID(),kind:'teamSaved',cwd,group,action:cmd.action,agent:changed[0]?.id??cmd.agent}})
    if(!added||group===previousGroup)this.onTeamChanged()
    return changed
  }
  show(r){
    clearTimeout(r.timer);r.timer=null
    this.emit({type:'state',state:r.s})
  }
  touch(r){if(!r.timer)r.timer=setTimeout(()=>{r.timer=null;this.show(r)},65)}
  note(r,role,text){
    const entry={...record(role,text),task:r.s.task}
    r.s.messages.push(entry)
    if(r.s.messages.length>130)r.s.messages.shift()
    return entry
  }
  say(text,force=false){this.emit({type:'say',text:speakable(text),force})}
  announce(r,local){
    // Send only the task state and a fixed tool category to the current project's voice model.
    if(r.s.cwd!==this.cwd || r.s.group!==this.group || !this.notify(this.status(r,true)))this.say(local)
  }
  select(cwd,agent,group=cwd===this.cwd?this.group:''){
    const path=directory(cwd)
    const history=[...this.rooms.values()].map(r=>r.s)
      .filter(s=>s.cwd===path&&!s.group&&(s.messages.length||s.task||s.settings)).map(memberFromState)
    this.teams.remember(path,history)
    const members=this.members(path,group)
    if(group&&!members.length)throw Error('未找到这组任务。')
    const installed=m=>!this.paths||!!this.paths[m.cli]
    const selected=members.find(m=>m.id===agent)?.id??members.find(installed)?.id??members[0]?.id??''
    const switched=this.cwd!==path||this.group!==group
    this.cwd=path
    this.group=group
    this.agent=selected
    this.focusRevision++
    this.emit({type:'focus',cwd:path,agent:selected,group,...this.teams.forProject(path)})
    for(const {id} of members)this.show(this.room(path,id,group))
    if(group&&switched)for(const {id} of this.team){
      const source=this.rooms.get(idOf(path,id))
      if(source)this.show(source)
    }
    if(this.accounts)for(const cli of new Set(members.map(m=>m.cli))){
      const catalogs=this.backend.catalogs
      this.accounts.check(cli).then(account=>{
        if(this.closing||this.cwd!==path||this.group!==group||account.state!=='in'||!catalogs?.supports(cli))return
        const source=members.find(m=>m.cli===cli)
        const r=this.rooms.get(idOf(path,source.id,group))
        if(r&&!r.session&&!r.job)return catalogs.warm(r.s)
      }).catch(()=>{}) // Background failures are retried when the menu is opened.
    }
    if(switched)this.onTeamChanged()
  }
  snapshot(){
    const {cwd,agent,group}=this
    const team=this.members()
    const turns={},running={}
    for(const {id} of team){
      const r=this.rooms.get(idOf(cwd,id,group))
      turns[id]=r?.s.task||''
      running[id]=!!(r?.job||r?.waiting)
    }
    return {cwd,agent,group,revision:this.focusRevision,turns,running,team,providers:providers.filter(p=>!this.paths||this.paths[p.id])}
  }
  status(r,remote=false){
    const {s}=r
    const label=labelOf(s)+'，'+readable[s.phase]
    if(remote&&s.phase==='idle')return label+'。成员已找到，当前空闲，还没有收到任务。'
    const last=s.messages.findLast(m=>m.role==='agent' && m.task===s.task)
    if(!remote && s.phase==='done' && last) return label+'。'+speakable(last.text)
    const step=r.lastKind ? '。最近的操作是'+r.lastKind : ''
    return label+step+(s.queue.length?'。还有 '+s.queue.length+' 条排队':'')
  }
  currentTarget(target){
    return target.cwd===this.cwd&&target.group===this.group&&target.revision===this.focusRevision
  }
  propose(text,target=this.snapshot(),force=false,team=target.team,cmd=parseCommand(text,team,target.providers)){
    if(!target.cwd)throw Error('请先选择项目文件夹')
    if(!this.currentTarget(target))return '目标任务已经变更，请重新发出指令。'
    if(cmd.action==='chat')return '没有派发任务。'
    if(cmd.action==='silence')return force?'未派发任务。':null
    if(cmd.action==='inspect'||(force&&cmd.action==='progress'))return this.dispatch(cmd,target)
    if(cmd.action==='create'||cmd.action==='clarify')return this.dispatch(cmd,target,true)
    const plan=parseAssignment(text,team)
    const ambiguous=!plan&&(mentionsTeam(text,team)||(force&&!cmd.agent&&!team.some(m=>m.id===target.agent)))
    if(!plan&&!force&&!ambiguous&&!requestsReview(text))return null
    if(!this.team.length)throw Error('请先添加 Agent 或说「创建一个 Codex」。')
    const jobs=ambiguous?{}:{[cmd.agent||target.agent]:cmd.text||text}
    this.draft(plan||{source:text,jobs,constraint:'',ambiguous})
    if(ambiguous)return '这句话的分工不够明确，请在面板上填写任务，尚未执行。'
    return '已拆分到面板，请核对并确认分派，尚未执行。'
  }
  draft(plan){
    if(Object.keys(plan.jobs).some(id=>!this.team.some(m=>m.id===id)))
      throw Error('有成员不在当前团队，请先恢复该成员或重新选择。')
    this.emit({type:'proposal',payload:{id:randomUUID(),cwd:this.cwd,group:this.group,...plan}})
  }
  create(cmd){
    const jobs={...cmd.jobs}
    if(Object.keys(jobs).some(id=>!this.team.some(m=>m.id===id)))
      throw Error('分工中有未找到的成员，请重新指定。')
    if(!Array.isArray(cmd.members)||!cmd.members.length)throw Error('请明确要创建的成员和 CLI。')
    const created=this.updateTeam({action:'add',members:cmd.members})
    created.forEach(({id},i)=>{
      const prompt=String(cmd.members[i].text??'').trim()
      if(prompt)jobs[id]=prompt
    })
    const labels=created.map(m=>m.name).join('、')
    if(Object.keys(jobs).length){
      this.draft({source:cmd.text||'',jobs,constraint:cmd.constraint||''})
      return '已创建 '+labels+'，请在面板确认分派，任务尚未启动。'
    }
    return '已创建 '+labels+'，可以直接点名分配任务。'
  }
  local(text,target=this.snapshot(),dialogue=this){
    const ref=dialogue.reference?.revision===target.revision?dialogue.reference:null
    const cmd=parseCommand(text,target.team,target.providers,{subject:ref?.agent,field:ref?.field})
    const proposed=this.propose(text,target,false,target.team,cmd)
    if(proposed){
      if(cmd.action==='chat'&&this.currentTarget(target))
        this.emit({type:'panel',payload:{kind:'answer',id:randomUUID(),cwd:target.cwd,group:target.group,text:proposed}})
      if(this.currentTarget(target)&&cmd.action==='inspect')dialogue.reference=nextReference(cmd,target,this.focusRevision)
      if(cmd.action==='send'&&this.currentTarget(target))dialogue.reference=null
      if(typeof proposed==='string')this.say(proposed)
      return proposed
    }
    if(cmd.action==='silence'){this.emit({type:'silence'});return}
    const result=this.dispatch(cmd,target)
    dialogue.reference=nextReference(cmd,target,this.focusRevision)
    return result
  }
  dispatch(cmd,target=this.snapshot(),remote=false){
    let {action,agent,text=''}=cmd
    const cwd=target.cwd
    if(!this.currentTarget(target))return '目标任务已经变更，请重新指定。'
    if(action==='inspect')return inspect(this,cmd,target,remote)
    if(action==='clarify'){
      this.emit({type:'error',text})
      return text
    }
    if(action==='create'){
      if(JSON.stringify(target.team)!==JSON.stringify(this.members()))return '团队已变更，请重新说出创建要求。'
      try{return this.create(cmd)}catch(e){
        const reason=errorText(e)
        this.emit({type:'error',text:reason})
        return '未创建。'+reason
      }
    }
    if(action==='assign'||(['send','queue','redirect'].includes(action)&&requestsReview(text)))
      return this.propose(text,agent?{...target,agent}:target,true)
    agent=agent||target.agent
    if(!agent)throw Error('请先添加或选择团队成员。')
    if(!this.members().some(m=>m.id===agent))return '该成员未参与当前任务，请重新指定。'
    const r=this.room(cwd,agent),s=r.s
    if(r.configuring)throw Error('正在读取或保存会话设置，请稍后发送。')
    if(r.applying)throw Error('正在应用更改，请稍后重试。')
    text=text.trim()
    if(action==='progress'){
      const value=this.status(r,remote)
      if(!remote){
        this.emit({type:'panel',payload:{kind:'answer',id:randomUUID(),cwd,group:s.group,agent,text:value}})
        this.say(value,true)
      }
      return value
    }
    if(action==='switch'){
      this.select(cwd,agent)
      return '已切换到 '+s.name
    }
    if(target.turns[agent]!==s.task || target.cwd!==this.cwd) return this.notice(r,'目标任务已经变更，请重新指定。',remote)
    if(action==='cancel'){
      const waiting=!!r.waiting
      this.stop(r)
      if(waiting)return s.name+' 已移出队列，没有执行。'
      return r.job?'已请求停止，等待结果。':'没有正在执行的任务。'
    }
    if(!text || !['redirect','queue','send'].includes(action))throw Error('请说出具体任务')
    if(this.closing)throw Error('正在关闭工作台')
    if(action==='redirect' && r.waiting){
      r.waiting=text
      this.discardQueue(r)
      s.task=randomUUID()
      this.note(r,'notice','已替换排队中的任务 · '+text)
      this.show(r)
      this.save()
      this.receipt(r,'已替换排队中的任务')
      return s.name+' 已替换排队中的任务。'
    }
    if(action==='redirect' && r.job){
      const revised=r.job.stopping
      this.stop(r,text)
      const receipt=revised?'已更新要求，确认停止后按最新要求继续':'正在中断，确认停止后继续'
      this.receipt(r,receipt)
      return s.name+'，'+receipt+'。'
    }
    if(!r.job && !r.waiting){
      this.assertReady(r)
      if(target.running?.[agent])return this.notice(r,'上一轮已结束，请确认后重新发送。',remote)
      if(agent!==this.agent)this.select(cwd,agent)
      const receipt=this.schedule(r,text)
      if(remote&&r.job)return s.name+' 已受理，正在等 CLI 回复，尚未完成。'
      return receipt
    }
    if(r.job?.stopping) return this.notice(r,'还没确认停止，请稍候。',remote)
    if(action!=='queue' && r.job?.turn && s.steer && !s.permission){
      const ack=this.inject(r,text,remote)
      if(remote)return Promise.resolve(ack).then(message=>s.name+'，'+message)
      return s.name+' 正在尝试送入当前轮，等待回执。'
    }
    s.queue.push(text)
    this.show(r)
    this.save()
    this.receipt(r,'已排到本轮之后')
    if(!remote)this.say(labelOf(s)+'，已排到这轮之后。')
    return s.name+' 已排队，本轮结束后继续。'
  }
  receipt(r,message){
    const {cwd,group,agent,name}=r.s
    if(cwd===this.cwd&&group===this.group)this.emit({type:'panel',payload:{
      id:randomUUID(),kind:'receipt',cwd,group,agent,text:name+' · '+message
    }})
  }
  notice(r,text,remote=false){
    this.note(r,'notice',text)
    this.show(r)
    if(!remote)this.say(text)
    return text
  }
  assertReady(r){
    const {s}=r
    if(this.paths&&!this.paths[s.cli])throw Error('本机未找到 '+s.name+' 使用的 CLI，请先安装或选择其他成员。')
    if(r.configuring||s.unconfirmed)throw Error(s.name+' 的设置待确认，请先查看模型与推理强度。')
    const state=this.accounts?.values.get(s.cli)?.state
    if(['out','expired'].includes(state))throw Error(s.name+(state==='out'?' 未登录':' 登录已过期')+'，请在「账号与额度」中刷新登录状态。')
  }
  schedule(r,text){
    if(this.closing)return '工作台已关闭'
    if([...this.rooms.values()].some(other=>executionDir(other)===executionDir(r)&&other.job)){
      r.waiting=text
      r.s.task=randomUUID()
      r.lastKind=''
      r.s.phase='waiting'
      r.s.activity=readable.waiting
      this.pending.push(r)
      this.note(r,'notice','当前目录有其他任务，完成后发送 · '+text)
      this.show(r)
      this.save()
      this.receipt(r,'已排队，等待工作目录空闲')
      return r.s.name+' 已排队，等待工作目录空闲。'
    }
    this.execute(r,text)
    return '已受理，任务号 '+r.s.task.slice(0,8)
  }
  async execute(r,text,task=randomUUID()){
    const s=r.s
    const job=r.job={turn:null,stopping:false,inflight:new Set(),prompts:[]}
    s.task=task
    s.started=Date.now();s.ended=0
    s.phase=r.session?'running':'opening'
    s.activity=readable[s.phase]
    r.lastKind=''
    if(r.prior && s.messages.length) this.note(r,'notice','上次记录保存在本机，重连后请核对上下文。')
    r.prior=false
    this.note(r,'user',text)
    this.show(r)
    this.save()
    let output,terminal
    const callbacks={
      onText:delta=>{
        if(r.job!==job || !delta)return
        if(!output){output=this.note(r,'agent','');output.task=s.task}
        output.text=(output.text+delta).slice(-125000)
        this.touch(r)
      },
      onTool:tool=>{
        if(r.job!==job)return
        output=null
        const prev=s.messages.findLast(m=>m.toolId===tool.id && m.task===s.task)
        const m=prev||this.note(r,'tool','')
        m.task=s.task;m.toolId=tool.id
        m.name=tool.title?.replaceAll(executionDir(r)+'/','').slice(0,500)||m.name||toolNames[tool.kind]||'工具'
        m.status=toolStatus[tool.status]||m.status||'进行中'
        m.text=m.name+' · '+m.status
        if(toolNames[tool.kind]) r.lastKind=toolNames[tool.kind]+'，'+m.status
        if(!s.permission&&!job.stopping)s.activity=m.text
        this.touch(r)
      },
      onPermission:(req,signal)=>this.permission(r,job,req,signal)
    }
    try{
      if(this.accounts)await this.accounts.preflight(s)
      if(!job.stopping)await connectRoom(this,r)
      if(job.stopping)terminal={status:'cancelled'}
      else{
        s.lastUsed=summary(s.options)
        s.phase='running';s.activity='请求已提交，等待 CLI 回复'
        const prompt=s.role?'本会话职责：'+s.role+'\n本轮任务：'+text:text
        job.turn=r.session.run(prompt,callbacks)
        this.show(r)
        terminal=await job.turn.result
      }
    }catch(e){terminal={status:'failed',error:errorText(e)}}
    job.ending=true
    this.accounts?.observe(s.cli,terminal)
    if(terminal.status==='done'&&r.session?.options){
      try{
        const actual=await r.session.options()
        s.options=actual
        s.verifiedAt=Date.now()
        verifySettings(actual,s.settings)
      }catch{
        if(s.settings?.model||s.settings?.effort){
          job.uncertain=s.unconfirmed=true
          this.note(r,'notice','CLI 未能确认本轮结束时的设置。请先重新读取，再继续发送。')
        }
      }
    }
    await Promise.allSettled([...job.inflight])
    for(const p of job.prompts)p.resolve(null)
    s.permission=null
    s.phase=terminal.status
    s.ended=Date.now()
    s.activity=readable[s.phase]||'结果待核实'
    if(s.phase==='failed'){
      this.note(r,'error',errorText(terminal.error))
      r.session=null
      s.options=null;s.verifiedAt=0
    }
    if(s.phase==='cancelled')this.note(r,'notice','已停止本轮，已执行的操作会保留。')
    r.job=null
    const next=job.stopping ? (s.phase==='cancelled' && job.redirect) : (s.phase==='done' && !job.uncertain && s.queue.shift())
    if(!next && s.queue.length){
      this.note(r,'notice','本轮未正常完成，以下补充未发送\n'+s.queue.join('\n'))
      s.queue=[]
    }
    if(job.redirect && !next)this.note(r,'notice','未收到中断确认，新要求暂未执行 · '+job.redirect)
    this.show(r)
    this.save()
    if(this.closing)return
    if(next){
      if(job.redirect)this.receipt(r,'上一轮已停止，正在启动新一轮')
      this.schedule(r,next)
      return
    }
    if(job.redirect)this.receipt(r,'中断未确认，新要求未执行')
    this.announce(r,labelOf(s)+'，'+(s.phase==='done'?('本轮结束。'+(output?speakable(output.text,90):'')):s.activity))
    const i=this.pending.findIndex(other=>executionDir(other)===executionDir(r))
    if(i>=0){
      const [other]=this.pending.splice(i,1)
      const prompt=other.waiting
      other.waiting=null
      // Releasing the directory starts the same accepted request. A late
      // cancel must still address it, but not a replacement request.
      this.execute(other,prompt,other.s.task)
    }
  }
  inject(r,text,remote){
    const job=r.job
    if(job.ending||job.uncertain)return this.notice(r,'本轮状态正在核实，请稍后再发送。',remote)
    const entry=this.note(r,'notice','正在追加 · '+text)
    const request=Promise.resolve().then(()=>job.turn.steer(text)).then(()=>{
      entry.text='已送入当前轮 · '+text
    }).catch(e=>{
      job.uncertain=true
      entry.text='追加未确认，不会重发 · '+text+'\n'+errorText(e)
    }).finally(()=>{
      job.inflight.delete(request)
      this.show(r)
      this.save()
      this.receipt(r,entry.text.split(' · ')[0])
      if(!remote)this.say(labelOf(r.s)+'，'+entry.text.split(' · ')[0])
    })
    job.inflight.add(request)
    this.show(r)
    this.save()
    return request.then(()=>entry.text.split(' · ')[0])
  }
  discardQueue(r){
    if(!r.s.queue.length)return
    this.note(r,'notice','已撤回以下排队补充，未发送\n'+r.s.queue.join('\n'))
    r.s.queue=[]
  }
  stop(r,redirect){
    const job=r.job,s=r.s
    this.discardQueue(r)
    if(r.waiting){
      this.pending=this.pending.filter(v=>v!==r)
      r.waiting=null
      s.phase='cancelled';s.activity='已移出队列'
      this.note(r,'notice','已移出队列，没有执行。')
      this.receipt(r,'已移出队列')
      this.show(r);this.save()
    }
    if(!job)return
    // Only one cancel is in flight. Replace (or withdraw) its continuation
    // until the CLI acknowledges the stop. Never auto-retry an unknown result.
    if(redirect)this.note(r,'notice','确认停止后继续 · '+redirect)
    else if(job.redirect)this.note(r,'notice','已撤回中断后的新要求。')
    job.redirect=redirect
    if(job.stopping){this.show(r);this.save();return}
    job.stopping=true
    s.phase='cancelling'
    s.activity=readable.cancelling
    for(const p of job.prompts.splice(0))p.resolve(null)
    s.permission=null
    this.show(r)
    this.save()
    if(job.turn)job.turn.cancel().catch(e=>{
      if(job===r.job)this.notice(r,'中断尚未确认 · '+errorText(e))
    })
  }
  permission(r,job,req,signal){
    if(r.job!==job||job.stopping||signal?.aborted)return Promise.resolve(null)
    return new Promise(resolve=>{
      const id=randomUUID()
      job.prompts.push({req:{...req,id},resolve})
      signal?.addEventListener('abort',()=>this.answer(r,id,null),{once:true})
      this.showPrompt(r)
    })
  }
  answer(r,id,option){
    const prompts=r.job?.prompts
    const i=prompts?.findIndex(p=>p.req.id===id)??-1
    if(i<0)return
    const [p]=prompts.splice(i,1)
    const choice=p.req.options.find(o=>o.id===option)
    p.resolve(choice?.id??null)
    this.note(r,'notice',choice?'已回复 · '+choice.label:'已取消本次请求')
    this.showPrompt(r)
  }
  showPrompt(r){
    if(!r.job||r.job.stopping)return
    const req=r.job.prompts[0]?.req
    r.s.permission=req||null
    r.s.phase=req?'permission':'running'
    r.s.activity=readable[r.s.phase]
    this.show(r)
    if(req)this.announce(r,labelOf(r.s)+' 需要你确认。')
  }
  async reset(r){
    if(r.job || r.waiting || r.configuring)throw Error('请先结束当前任务')
    const old=r.session
    if(r.s.group)throw Error('并行任务保留原会话，请新建任务。')
    this.focusRevision++
    this.rooms.delete(idOf(r.s.cwd,r.s.agent,r.s.group))
    const fresh=this.room(r.s.cwd,r.s.agent)
    if(r.s.settings)fresh.s.settings={...r.s.settings}
    fresh.s.choiceLabel=r.s.choiceLabel
    if(r.s.initial)fresh.s.initial={...r.s.initial}
    this.show(fresh)
    this.save()
    await old?.close?.()
  }
  async shutdown(){
    this.closing=true
    for(const r of this.rooms.values())if(r.job||r.waiting)this.stop(r)
    this.save()
    await Promise.all([this.accounts?.close?.(),this.backend.shutdown()])
  }
}
