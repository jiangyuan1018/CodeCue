import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,realpath,rm,writeFile,readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setImmediate} from 'node:timers/promises'
import {Desk} from '../engine/desk.mjs'
import {Board} from '../engine/board.mjs'
import {validMemberId} from '../engine/teams.mjs'

async function fixture(t){
  const path=await realpath(await mkdtemp(join(tmpdir(),'cue-teams-')))
  t.after(()=>rm(path,{recursive:true,force:true}))
  const cwd=join(path,'one'),other=join(path,'two'),stateDir=join(path,'state')
  for(const dir of [cwd,other,stateDir])await mkdir(dir)
  const events=[],runs=[]
  const backend={
    paths:{codex:'codex',claude:'claude',kimi:'kimi',dsh:'dsh'},
    async open({agent,cwd,key}){return {id:key,steer:true,run(text,listener){
      const {promise,resolve}=Promise.withResolvers()
      const job={agent,cwd,key,text,listener,extras:[],finish:()=>resolve({status:'done'})}
      runs.push(job)
      return {result:promise,steer:async msg=>job.extras.push(msg),cancel:async()=>resolve({status:'cancelled'})}
    }}}
  }
  const start=()=>{
    const desk=new Desk({stateDir,backend,emit:e=>events.push(structuredClone(e))})
    const board=new Board(desk,backend.paths)
    desk.select(cwd,'codex','')
    const cmd=(op,args)=>board.handle({op,cwd:desk.cwd,group:desk.group,...args})
    return {desk,cmd,team:(action,args)=>cmd('team',{action,...args})}
  }
  return {cwd,other,runs,events,stateDir,start,...start()}
}

test('rosters and archived original sessions survive reload and stay local to a project',async t=>{
  const {desk,team,cwd,other,start}=await fixture(t)
  const [m]=team('add',{cli:'codex',name:'小林',role:'只读审核'})
  assert.ok(validMemberId(m.id))
  const r=desk.room(cwd,m.id)
  desk.note(r,'agent','可恢复')
  team('edit',{agent:m.id,name:'审阅',role:'审核测试'})
  team('remove',{agent:m.id})
  assert.ok(!desk.team.some(a=>a.id===m.id))
  assert.throws(()=>desk.room(cwd,m.id))
  const reloaded=start()
  reloaded.team('restore',{agent:m.id})
  const restored=reloaded.desk.room(cwd,m.id).s
  assert.equal(restored.key,r.s.key)
  assert.equal(restored.messages[0].text,'可恢复')
  assert.equal(restored.name,'审阅')
  assert.equal(restored.role,'审核测试')
  reloaded.desk.select(other,m.id)
  assert.equal(reloaded.desk.team.length,3)
  assert.equal(reloaded.desk.agent,'codex')
  reloaded.desk.select(cwd,m.id)
  assert.equal(reloaded.desk.agent,m.id)
})

test('empty team is persistent and can be repopulated by a spoken creation command',async t=>{
  const {desk,team,start}=await fixture(t)
  for(const m of desk.team)team('remove',{agent:m.id})
  const {desk:d,cmd}=start()
  assert.equal(d.team.length,0)
  assert.equal(d.agent,'')
  assert.match(cmd('plan',{text:'创建一个叫小王的 Kimi'}),/已创建/)
  assert.equal(d.team[0].name,'小王')
  assert.equal(d.team[0].cli,'kimi')
})

test('reject duplicate voice targets, unsupported binaries and stale voice requests before mutation',async t=>{
  const {team,desk,runs}=await fixture(t)
  const snapshot=desk.snapshot()
  assert.throws(()=>team('add',{members:[{cli:'kimi',name:'C A'},{cli:'codex',name:'ca'}]}),/已有/)
  assert.throws(()=>team('add',{cli:'opencode',name:'新工具'}),/未找到/)
  assert.throws(()=>team('add',{cli:'../sh'}),/不支持/)
  assert.equal(desk.team.length,3)
  team('add',{cli:'codex'})
  assert.equal(desk.team.at(-1).name,'Codex 2')
  assert.match(desk.local('Codex 删除不用的文件'),/点名/)
  assert.match(desk.local('创建一个叫审查的 Kimi',snapshot),/变更/)
  assert.equal(desk.team.length,4)
  assert.equal(runs.length,0)
  for(const bad of ['../escape','agent-1','codex/../x','__proto__','constructor',null])assert.ok(!validMemberId(bad))
})

test('one named CLI can run two roles at once and only the correct workspace is changed',async t=>{
  const {desk,team,cmd,runs,events,cwd,start}=await fixture(t)
  await writeFile(join(cwd,'note.txt'),'base')
  const [a,b]=team('add',{members:[{cli:'codex',name:'前端',role:'检查页面'},{cli:'codex',name:'后端',role:'检查接口'}]})
  desk.local('前端检查样式，后端检查路由')
  const proposal=events.findLast(e=>e.type==='proposal').payload
  assert.deepEqual(Object.keys(proposal.jobs),[a.id,b.id])
  assert.equal(runs.length,0)
  await cmd('start',proposal)
  await setImmediate()
  const group=desk.group
  assert.equal(runs.length,2)
  assert.deepEqual(runs.map(r=>r.agent),['codex','codex'])
  assert.match(runs[0].text,/检查页面/)
  assert.match(runs[1].text,/检查接口/)
  assert.notEqual(runs[0].cwd,runs[1].cwd)
  assert.notEqual(runs[0].key,runs[1].key)
  assert.throws(()=>team('remove',{agent:a.id}),/执行/)
  desk.local('后端，再看看异常处理')
  await setImmediate()
  assert.deepEqual(runs.map(r=>r.extras),[[],['再看看异常处理']])
  for(const run of runs)run.finish()
  await setImmediate()
  await writeFile(join(runs[1].cwd,'note.txt'),'new')
  const sender={agent:b.id,task:desk.room(cwd,b.id).s.task}
  await cmd('inspect',sender)
  const reviewId=events.findLast(e=>e.payload?.kind==='changes').payload.reviewId
  await cmd('apply',{...sender,reviewId})
  assert.equal(await readFile(join(cwd,'note.txt'),'utf8'),'new')
  assert.equal(await readFile(join(runs[0].cwd,'note.txt'),'utf8'),'base')
  team('edit',{agent:b.id,name:'接口'})
  team('remove',{agent:a.id})
  cmd('plan',{text:'接口检查路由，Claude 负责审查'})
  assert.deepEqual(events.findLast(e=>e.type==='proposal').payload.jobs,{[b.id]:'检查路由',claude:'负责审查'})
  const again=start().desk
  again.select(cwd,b.id,group)
  assert.deepEqual(again.members().map(m=>m.name),['前端','后端'])
  assert.deepEqual(again.team.map(m=>m.name).slice(-1),['接口'])
})

test('a retired provider cannot be selected, restored or sent to voice after an upgrade',async t=>{
  const {stateDir,cwd,other,start}=await fixture(t)
  const old={id:'retired',cli:'retired',name:'Inactive Tool',role:''}
  const current={id:'codex',cli:'codex',name:'后端',role:'接口'}
  const task={...old,agent:old.id,cwd,group:'old-group',dir:cwd,phase:'done',messages:[{role:'agent',text:'local record'}]}
  await writeFile(join(stateDir,'teams.json'),JSON.stringify([
    [cwd,{team:[old,current],archived:[old]}],[other,{team:[old],archived:[]}]
  ]))
  await writeFile(join(stateDir,'tasks.json'),JSON.stringify([task]))
  const {desk,team}=start()
  assert.deepEqual(desk.team,[current])
  assert.deepEqual(desk.teams.forProject(cwd).archived,[])
  assert.throws(()=>team('restore',{agent:old.id}),/归档/)
  assert.throws(()=>desk.room(cwd,old.id),/团队成员/)
  assert.throws(()=>desk.select(cwd,old.id,task.group),/未找到/)
  assert.ok(!JSON.stringify(desk.snapshot()).includes(old.name))
  desk.select(other,old.id)
  assert.equal(desk.agent,'')
  assert.deepEqual(desk.team,[])
  desk.save()
  const saved=JSON.parse(await readFile(join(stateDir,'tasks.json'),'utf8'))
  assert.deepEqual(saved.find(s=>s.agent===old.id),task)
})
