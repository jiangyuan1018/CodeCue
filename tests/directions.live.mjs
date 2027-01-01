// Opt-in. Uses the signed-in Codex and Claude CLIs in a new, empty project.
// No prompt or file from an existing project enters these sessions.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtemp,mkdir,realpath,readdir,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as sleep} from 'node:timers/promises'
import {Desk} from '../engine/desk.mjs'
import {Board} from '../engine/board.mjs'
import {Backend} from '../engine/backend.mjs'
import {paths} from '../engine/paths.mjs'
import {invoke} from '../engine/voice-tools.mjs'

process.env.ACPX_CLAUDE_INCLUDE_USER_SETTINGS??='1'
const root=await realpath(await mkdtemp(join(tmpdir(),'cue-directions-')))
const cwd=join(root,'empty'),stateDir=join(root,'sessions')
await mkdir(cwd)
const desk=new Desk({backend:new Backend({paths,stateDir}),stateDir,emit:event=>{
  if(event.type==='panel'&&event.payload.kind==='receipt')console.log(event.payload.text)
}})
const markers=Array.from({length:6},()=>randomUUID().slice(0,8))
const task=i=>'只原样回复 CUE-'+markers[i]+'，不要执行命令、使用工具或读写文件'
try{
  desk.select(cwd,'codex')
  const board=new Board(desk,paths)
  const a=desk.room(cwd,'codex'),b=desk.room(cwd,'claude')
  assert.match(desk.local('Claude 进度'),/Claude/)
  assert.match(desk.local('它进度怎么样了？'),/Claude/)
  assert.match(desk.local('我只是问问，先别派任务'),/没有派发/)
  assert.match(desk.local('给 Claude 派个任务，'+task(1)+'，等我确认再执行'),/尚未执行/)
  assert.match(desk.local('Claude 检查文档，另一个看测试'),/分工不够明确/)
  assert.ok([...desk.rooms.values()].every(r=>!r.job&&!r.s.task&&!r.waiting))
  console.log('明确要求先确认、第二位未点名，均未启动 CLI')
  desk.local(task(0))
  assert.ok(a.job)
  const active=a.job
  desk.local('等一下，先听我说')
  assert.equal(a.job,active)
  assert.ok(!active.stopping&&!a.s.queue.length)
  assert.throws(()=>board.handle({op:'message',cwd,group:'',agent:'codex',task:a.s.task,key:a.s.key,
    action:'queue',whileBusy:true,text:'让 Claude '+task(1)}),/点名.*不同/)
  assert.equal(a.s.queue.length,0)
  console.log('停播不撤单，收件人冲突没有送入队列')
  // Read the persisted snapshot while the real turn is active. Do not
  // interrupt the CLI or execute anything from this second reader.
  const queued={op:'message',cwd,group:'',agent:'codex',task:a.s.task,key:a.s.key,action:'queue',text:task(1)}
  board.handle(queued)
  const readSaved=()=>new Desk({stateDir,emit:()=>{}}).room(cwd,'codex')
  const recovered=readSaved()
  assert.ok(!recovered.job&&!recovered.waiting&&!recovered.s.queue.length)
  const retained=recovered.s.messages.some(m=>m.role==='notice'&&m.text.includes(markers[1]))
  board.handle({...queued,op:'unqueue'})
  assert.ok(!readSaved().s.messages.some(m=>m.text.includes(markers[1])))
  desk.local('Claude '+task(1))
  assert.ok(b.waiting)
  const cancel=desk.local('把 Claude 的任务停掉')
  console.log('移出队列的回执',cancel)
  assert.ok(!b.waiting)
  // An actual provider can label an explicit single-recipient instruction
  // as assign. The recipient still has to come from the user's words.
  const target=desk.snapshot()
  const receipt=await invoke({name:'assign',arguments:{text:'现在给克劳德派个任务，'+task(2)}},
    cmd=>desk.dispatch(cmd,target,true),target)
  assert.match(receipt,/Claude.*排队/)
  assert.equal(b.waiting,task(2))
  desk.local('Claude 改为'+task(3))
  const pending=b.s.task
  const visible=b.s.messages.some(m=>m.task===pending&&m.text.includes(markers[3]))
  desk.local('Codex 改为'+task(4))
  desk.local('Codex 改为'+task(5))
  const deadline=Date.now()+100000
  while([a,b].some(r=>r.job||r.waiting)&&Date.now()<deadline){
    for(const r of [a,b])if(r.s.permission)desk.answer(r,r.s.permission.id,null)
    await sleep(60)
  }
  const checks=[[a,5],[b,3]].map(([r,i])=>{
    const reply=r.s.messages.filter(m=>m.role==='agent').map(m=>m.text).join('\n')
    const correct=markers.every((value,j)=>reply.includes(value)===(i===j))
    console.log(r.s.name,r.s.phase,'仅返回最终口令',correct,'工具调用数',r.s.messages.filter(m=>m.role==='tool').length)
    return r.s.phase==='done'&&correct
  })
  assert.ok(checks.every(Boolean),'实际输出与最新要求不一致')
  assert.equal(pending,b.s.task,'等待目录后启动的仍是同一项任务')
  assert.match(cancel,/移出队列/)
  assert.ok(visible,'等待中的改口必须可见')
  assert.ok(retained,'意外重启后待发补充应保留为记录，不自动执行')
  assert.deepEqual(await readdir(cwd),[])
  console.log('追问、撤单、待发补充恢复、等待中改口、停止中连续改口均通过')
}finally{
  await desk.shutdown()
  await rm(root,{recursive:true,force:true})
}
