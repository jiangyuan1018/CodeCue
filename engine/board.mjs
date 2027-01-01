import {randomUUID} from 'node:crypto'
import {execFile} from 'node:child_process'
import {controls} from './controls.mjs'
import {initialTeam} from './teams.mjs'
import {parseCommand} from './commands.mjs'
import {mentionsTeam} from './assignment.mjs'
import {prepareSpaces,inspectSpace,applySpace} from './workspaces.mjs'

const allowed = (team,id) => team.some(m=>m.id===id)

// GUI commands carry the visible project and group. Permissions also carry a
// unique request ID. No path to a workspace is ever accepted from a voice tool.
export class Board {
  constructor(desk,paths) {
    this.desk=desk
    this.paths=paths
    if(!desk.paths)desk.teams.starter=initialTeam(paths)
    desk.paths=paths
  }
  panel(kind,data={}) {
    this.desk.emit({type:'panel',payload:{kind,id:randomUUID(),...data}})
  }
  branch() {
    const {cwd}=this.desk
    if(!cwd)return
    execFile('git',['-C',cwd,'branch','--show-current'],{timeout:5000},(err,out)=>{
      if(cwd===this.desk.cwd)this.desk.emit({type:'branch',cwd,text:err?'':out.trim()})
    })
  }
  check(m) {
    if(!this.desk.cwd)throw Error('请先选择项目文件夹')
    if(this.desk.cwd!==m.cwd||this.desk.group!==m.group)throw Error('当前任务已改变，请重新选择。')
  }
  async start(m) {
    this.check(m)
    if(this.desk.preparing)throw Error('上一个任务还在准备工作区。')
    const {desk}=this
    const team=desk.team
    if(Object.keys(m.jobs??{}).some(id=>!allowed(team,id)))throw Error('团队已改变，请重新确认分工。')
    const jobs=Object.fromEntries(team.map(a=>a.id).filter(a=>typeof m.jobs?.[a]==='string'&&m.jobs[a].trim()).map(a=>[a,m.jobs[a].trim()]))
    const agents=Object.keys(jobs)
    if(!agents.length)throw Error('至少给一个助手分配任务。')
    for(const member of team)if(jobs[member.id]&&!this.paths[member.cli])
      throw Error('本机未找到 '+member.name+' 使用的 '+member.cli+'，请在设置中核对。')
    const cwd=m.cwd, id=randomUUID(), constraint=String(m.constraint||'').trim()
    const source=String(m.source||'').trim()||agents.map(a=>team.find(m=>m.id===a).name+' '+jobs[a]).join('，')
    desk.preparing=true
    desk.emit({type:'preparing',active:true})
    try{
      const sourceRooms=new Map(agents.map(id=>[id,desk.room(cwd,id,'')]))
      for(const r of sourceRooms.values()){
        if(r.configuring||r.s.unconfirmed)throw Error(r.s.name+' 的设置待确认，请先完成设置。')
      }
      if(desk.accounts)await Promise.all([...sourceRooms.values()].map(r=>desk.accounts.preflight(r.s)))
      this.check(m)
      if(desk.closing)return
      const spaces=await prepareSpaces({cwd,stateDir:desk.stateDir,id,agents})
      if(desk.closing)return
      this.check(m)
      const created=Date.now()
      const title=String(m.title||'').trim().slice(0,120)||jobs[agents[0]].split(/[。；\n]/)[0].slice(0,36)
      const lanes=agents.map((agent,order)=>{
        if(!spaces[agent]||spaces[agent]===cwd)throw Error('未创建独立工作区，已取消分派。')
        const r=desk.room(cwd,agent,id)
        const origin=sourceRooms.get(agent).s
        if(origin.settings)r.s.settings={...origin.settings}
        r.s.choiceLabel=origin.choiceLabel
        if(origin.initial)r.s.initial={...origin.initial}
        Object.assign(r.s,{order,dir:spaces[agent],jobTitle:jobs[agent],title,source,constraint,created})
        return r
      })
      desk.select(cwd,agents[0],id)
      for(const r of lanes){
        const prompt=r.s.jobTitle+(constraint?'\n共同要求：'+constraint:'')
        desk.schedule(r,prompt)
      }
      this.panel('started',{group:id,cwd})
    }finally{
      desk.preparing=false
      desk.emit({type:'preparing',active:false})
    }
  }
  async changes(r,apply,reviewId) {
    const {s}=r
    if(!s.group||!s.dir)throw Error('当前是原项目会话。')
    if(r.job||r.waiting||r.applying)throw Error('请等待当前操作结束。')
    const opts={id:s.group,cwd:s.cwd,stateDir:this.desk.stateDir,agent:s.agent}
    const who={cwd:s.cwd,group:s.group,agent:s.agent,task:s.task}
    r.applying=true
    try{
      if(apply){
        if(!r.review||r.review.id!==reviewId||r.review.task!==s.task)
          throw Error('工作区内容已变化，请重新查看差异。')
        const expected=r.review
        r.review=null
        const applied=await applySpace({...opts,expected})
        this.desk.notice(r,'已应用到原项目 · '+applied.files.join('、'),true)
        this.desk.save()
        this.panel('applied',who)
      }else{
        const info=await inspectSpace(opts)
        const token=randomUUID()
        r.review={id:token,task:s.task,diff:info.diff,files:info.files}
        this.panel('changes',{...who,files:info.files,diff:info.diff,reviewId:token})
      }
    }finally{r.applying=false}
  }
  handle(m){
    const d=this.desk
    if(m.op==='accounts'){
      if(!d.accounts)throw Error('未连接本机 CLI。')
      const list=m.cli?[m.cli]:Object.keys(this.paths).filter(cli=>this.paths[cli])
      return Promise.all(list.map(cli=>d.accounts.check(cli,{detail:!!m.cli,force:m.force===true})))
    }
    this.check(m)
    if(m.op==='team')return d.updateTeam(m)
    if(m.op==='start')return this.start(m)
    // New Task always lists the project roster, even while viewing an older group.
    if(m.op==='plan')return d.propose(String(m.text||''),d.snapshot(),true,d.team)
    if(m.op==='switchGroup'){
      d.select(m.cwd,m.agent,m.nextGroup)
      return
    }
    if(m.op==='cancelAll'){
      for(const r of d.rooms.values()){
        if(r.s.cwd===m.cwd&&r.s.group===m.group&&r.s.task===m.turns?.[r.s.agent]) d.stop(r)
      }
      return
    }
    // A fresh assignment always uses the project roster, even if an older
    // parallel group is on screen. Its sessions remain untouched.
    const base=m.op==='options'&&m.scope==='project'
    if(!allowed(base?d.team:d.members(),m.agent))throw Error(m.group?'当前任务未分派给这个助手。':'请重新选择成员。')
    if(m.op==='focus')return d.select(m.cwd,m.agent,m.group)
    const r=d.room(m.cwd,m.agent,base?'':m.group)
    if(!base&&m.group&&!r.s.dir)throw Error('当前任务未分派给这个助手。')
    if(m.task!==r.s.task)throw Error('当前轮次已改变，请核对后再操作。')
    if(m.key&&m.key!==r.s.key)throw Error('会话已经切换，请重新选择。')
    if(m.op==='options'){
      return controls(d,r,m).catch(()=>{ // provider details appear inline in the correct member's sheet
        if(!r.s.configError)throw Error('会话已变化或忙碌，请稍后刷新。')
      })
    }
    if(m.op==='inspect'||m.op==='apply')return this.changes(r,m.op==='apply',m.reviewId)
    if(m.op==='reply')return d.answer(r,m.id,m.option)
    if(m.op==='unqueue'){
      if(r.s.queue.length){r.s.queue.shift();d.save()}
      d.show(r);return
    }
    if(m.op==='message'){
      const text=m.text?.trim()
      if(!text)return
      // A named sentence can select one agent or propose several. Explicit
      // inline actions never use the active tab as a fallback for their target.
      const target=d.snapshot()
      target.agent=m.agent
      if(!m.action&&!m.direct)return d.local(text,target)
      const local=parseCommand(text,target.team,target.providers)
      if(local.action==='clarify'&&m.action)throw Error(local.text)
      if(local.action==='chat'||local.action==='silence')return d.local(text,target)
      if(m.action&&mentionsTeam(text,target.team))throw Error('这句话涉及多位成员，请切回自动分派核对分工。')
      if(m.action&&local.agent&&local.agent!==m.agent)throw Error('点名对象与选中的成员不同，内容已保留。请确认发给谁。')
      if(['inspect','progress'].includes(local.action)){
        return d.dispatch({...local,agent:local.agent||m.agent},target)
      }
      if(!m.action){
        if(m.direct&&local.agent&&local.agent!==m.agent)return d.propose(text,target,true)
        return d.local(text,target)
      }
      if(!['send','queue','redirect'].includes(m.action))throw Error('未知插话方式。')
      if(m.whileBusy&&!r.job&&!r.waiting)throw Error('上一轮已经结束，补充未发送。请核对后再发送。')
      if(local.action==='cancel')return d.dispatch({action:'cancel',agent:m.agent},target)
      if(r.job?.stopping&&m.action!=='redirect')throw Error('正在等待停止，补充未发送。可以选择「中断后补充」更新要求。')
      return d.dispatch({action:m.action,text,agent:m.agent},target)
    }
    if(m.op==='cancel'||m.op==='progress')return d.dispatch({action:m.op,agent:m.agent})
    if(m.op==='reset')return d.reset(r)
    throw Error('未识别的操作。')
  }
}
