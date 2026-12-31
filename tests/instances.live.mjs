// Run explicitly with the locally signed-in Codex CLI. Only generated test data is used.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,mkdir,realpath,writeFile,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as sleep} from 'node:timers/promises'
import {Backend} from '../engine/backend.mjs'
import {paths} from '../engine/paths.mjs'
import {Desk} from '../engine/desk.mjs'
import {Board} from '../engine/board.mjs'
import {Accounts} from '../engine/accounts.mjs'
import {verifySettings} from '../engine/session-options.mjs'

const root=await realpath(await mkdtemp(join(tmpdir(),'cue-pair-')))
const cwd=join(root,'project'), stateDir=join(root,'state')
const markers=[randomUUID().slice(0,8),randomUUID().slice(0,8)]
const backend=new Backend({stateDir,paths})
const events=[]
const accounts=new Accounts(paths,()=>{})
const desk=new Desk({backend,stateDir,accounts,emit:e=>events.push(structuredClone(e))})
const board=new Board(desk,paths)
try {
  await mkdir(cwd)
  await Promise.all(['alpha','beta'].map((file,i)=>writeFile(join(cwd,file+'.txt'),markers[i]+'\n')))
  desk.select(cwd,'codex')
  desk.local('帮我开两个 Codex，一个叫前端负责读取 alpha.txt，一个叫后端负责读取 beta.txt。共同要求：各自仅用只读工具读取指定的一个文件，只回复文件内容和收到的补充短语。不要访问其他目录，不要修改，不要使用子代理。')
  const proposal=events.find(e=>e.type==='proposal')?.payload
  const agents=desk.team.filter(m=>['前端','后端'].includes(m.name))
  assert.equal(agents.length,2)
  assert.ok(agents.every(m=>m.cli==='codex'&&proposal.jobs[m.id]))
  assert.ok([...desk.rooms.values()].every(r=>!r.job&&!r.waiting))
  const preferences=[]
  if(process.argv.includes('--configured')){
    for(const [i,member] of agents.entries()){
      const s=desk.room(cwd,member.id,'').s
      const options=(field,value)=>board.handle({op:'options',agent:s.agent,task:s.task,cwd,group:'',field,value,version:s.verifiedAt,key:s.key})
      await options()
      assert.ok(s.options?.model?.choices.length>1)
      const model=s.options.model.choices.find(o=>o.id!==s.options.model.value&&o.id!==preferences[0]?.model&&(!i||/sol/.test(o.id)))
      if(model)await options('model',model.id)
      const effort=s.options.effort.choices.find(o=>o.id===(i?'medium':'low'))
      await options('effort',effort.id)
      assert.equal(s.configError,'')
      preferences.push({...s.settings})
    }
    assert.notEqual(preferences[0].model,preferences[1].model)
    assert.notEqual(preferences[0].effort,preferences[1].effort)
    console.log('已确认两位成员的不同配置')
  }
  await board.handle({...proposal,op:'start'})
  const states=agents.map(m=>desk.room(cwd,m.id).s)
  const started=Date.now()
  const marker='EXTRA-'+randomUUID().slice(0,7)
  let overlap=false, inserted=false, prior=''
  while(Date.now()-started < 100000) {
    const phases=states.map(s=>s.phase).join(' ')
    if(phases!==prior){console.log(Date.now()-started,phases);prior=phases}
    if(states.every(s=>s.phase==='running'))overlap=true
    for(const s of states){
      if(s.phase==='failed')throw Error(s.name+' '+s.messages.at(-1).text.slice(0,160))
      if(s.permission)desk.answer(desk.room(cwd,s.agent),s.permission.id,null)
    }
    if(overlap&&!inserted){
      assert.ok(states[0].steer)
      const receipt=desk.local('前端，补充短语为 '+marker+'，只回复文件中的内容和这段短语。')
      assert.match(receipt,/送入/)
      inserted=true
    }
    if(states.every(s=>s.phase==='done'))break
    await sleep(50)
  }
  assert.ok(overlap&&inserted)
  for(const key of ['agent','key','session','dir'])assert.ok(states[0][key]&&states[1][key]&&states[0][key]!==states[1][key],key)
  for(const [index,s] of states.entries()){
    const reply=s.messages.filter(m=>m.role==='agent').map(m=>m.text).join('\n')
    const tool=s.messages.some(m=>m.role==='tool')
    console.log(s.name,'工具',tool,'读取正确',reply.includes(markers[index]),'收到插话',reply.includes(marker))
    assert.equal(s.phase,'done')
    if(preferences.length){
      assert.deepEqual(s.settings,preferences[index])
      const current=await desk.room(cwd,s.agent).session.options()
      verifySettings(current,preferences[index])
      console.log('确认分工实际设置',s.name,current.model.value,current.effort.value)
    }
    assert.ok(tool&&reply.includes(markers[index])&&!reply.includes(markers[1-index]))
    assert.equal(reply.includes(marker),index===0)
    assert.equal(s.messages.some(m=>m.text.includes('已送入当前轮')),index===0)
  }
  console.log('PASS 两个 Codex 会话同时执行，已验证独立目录、不同响应与定向插话')
}finally{
  await desk.shutdown()
  await rm(root,{recursive:true,force:true})
}
