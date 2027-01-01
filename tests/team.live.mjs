// Opt-in live check. Uses the three installed CLIs and their logged-in model quotas.
// Only fixture data is sent. Pass a temporary directory to keep state for a GUI check.
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,realpath,writeFile,rm,readFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
const root=await realpath(await mkdtemp(join(process.argv[2]||tmpdir(),'CodeCue-')))
const cwd=join(root,'sample'), state=join(root,'sessions')
await mkdir(cwd)
const agents=['kimi','codex','claude']
const markers=agents.map(()=>randomUUID().slice(0,8)), updates=agents.map(()=>randomUUID().slice(0,8))
for (const [i,f] of ['alpha','beta','gamma'].entries())await writeFile(join(cwd,f+'.txt'),markers[i]+'\n')
const child=spawn(process.execPath,['engine/main.mjs'],{stdio:['pipe','pipe','inherit'],env:{...process.env,CODECUE_HOME:state}})
const send=m=>child.stdin.write(JSON.stringify(m)+'\n')
const timeout=setTimeout(()=>child.stdin.end(),175000)
const states={},steered={},actions=new Set(),tools=new Set(),start=Date.now()
const phase=()=>agents.map(a=>states[a]?.phase||'-').join(' ')
let overlap=false,group,proposed=false,previous=''
const prompt='让 Kimi 读取 alpha.txt，Codex 读取 beta.txt，Claude 读取 gamma.txt。共同要求：只使用内置的只读文件工具读取指定的本地文件，将内容原样回复，若收到补充短语则同时原样回复短语。不要修改文件，不联网，不用子代理。'
try{
 for await (const raw of createInterface({input:child.stdout})){
  const p=JSON.parse(raw)
  if(p.type==='ready'){
   send({type:'select',cwd,agent:'kimi'})
   send({type:'speechStart'});send({type:'dictation',text:prompt})
  }else if(p.type==='error')throw Error(p.text)
  else if(p.type==='proposal'){
   assert.deepEqual(Object.keys(p.payload.jobs),agents)
   proposed=true
   send({...p.payload,type:'board',op:'start'})
  }else if(p.type==='focus'&&p.group)group=p.group
  else if(p.type==='state'&&p.state.group){
   const s=p.state,a=s.agent,i=agents.indexOf(a)
   states[a]=s
   if(phase()!==previous){previous=phase();console.log(Date.now()-start,previous)}
   if(agents.every(k=>['opening','running','permission'].includes(states[k]?.phase)))overlap=true
   if(s.permission){
    console.log('拒绝非预期的额外权限',a)
    send({type:'board',op:'reply',cwd,group,agent:a,id:s.permission.id,task:s.task,option:null})
   }
   if(s.messages.some(m=>m.role==='tool'))tools.add(a)
   if(s.phase==='running'&&!actions.has(a)){
    actions.add(a)
    steered[a]=s.steer
    send({type:'board',op:'message',action:'send',text:'补充短语为 '+updates[i]+'，请在回复中同时写出文件中的原始字符串和这段短语。',cwd,group,key:s.key,task:s.task,whileBusy:true,agent:a})
   }
   if(s.phase==='failed')throw Error(a+' '+s.messages.at(-1).text)
   if(agents.every(k=>states[k]?.phase==='done'&&states[k].messages.some(m=>m.role==='agent'&&m.text.includes(updates[agents.indexOf(k)]))))break
  }
 }
 assert.ok(proposed&&overlap&&group,'三路未并发')
 assert.equal(new Set(Object.values(states).map(s=>s.dir)).size,3)
 for(const [i,a] of agents.entries()){
  const output=states[a].messages.filter(m=>m.role==='agent').map(m=>m.text).join('\n')
  console.log(a,states[a].phase,'同轮支持',steered[a],'工具',tools.has(a),'原标记',output.includes(markers[i]),'独立插话',output.includes(updates[i]))
  assert.equal(states[a].phase,'done')
  assert.ok(tools.has(a)&&output.includes(markers[i])&&output.includes(updates[i]),a+' 缺少工具、原标记或插话结果')
  assert.ok(updates.every((v,j)=>i===j||(!output.includes(v)&&!output.includes(markers[j]))),'串线')
 }
 for(const dir of [cwd,...agents.map(a=>states[a].dir)]){
  for(const [i,f] of ['alpha','beta','gamma'].entries())assert.equal(await readFile(join(dir,f+'.txt'),'utf8'),markers[i]+'\n')
 }
 console.log('真实三路分派、工具事件与定向追加均通过')
}finally{
 clearTimeout(timeout)
 if(child.exitCode===null){if(!child.stdin.writableEnded)send({type:'quit'});await once(child,'exit')}
 if(process.argv[2])console.log('保留本轮真实会话',root)
 else await rm(root,{recursive:true,force:true})
}
