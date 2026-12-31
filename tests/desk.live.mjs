// Opt-in integration test. A real Codex turn in an isolated scratch directory.
import {mkdtemp,writeFile,readFile,rm,mkdir,realpath} from 'node:fs/promises'
import {once} from 'node:events'
import {spawn} from 'node:child_process'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'

const root=await realpath(await mkdtemp(join(tmpdir(),'cue-run-')))
const cwd=join(root,'sample')
const file=join(cwd,'sample.txt')
const marker='CUE-'+randomUUID().slice(0,8)
await mkdir(cwd)
await writeFile(file,marker+'\n')
const child=spawn(process.execPath,['engine/main.mjs'],{env:{...process.env,CODECUE_HOME:join(root,'sessions')},stdio:['pipe','pipe','inherit']})
const send=(type,props={})=>child.stdin.write(JSON.stringify({type,...props})+'\n')
const timeout=setTimeout(()=>{console.error('超时');child.stdin.end()},120000)
const lines=createInterface({input:child.stdout})
let first,answered=false,queued=false,checked=false,progress=false
try{
  for await(const line of lines) {
    const p=JSON.parse(line)
    if(p.type==='ready'){
      send('select',{agent:'codex',cwd})
      send('speechStart')
      send('dictation',{text:'小Q，让 Codex 使用内置编辑工具将当前目录 sample.txt 的第一行末尾添加一个英文感叹号。先读文件，只修改这个文件，不使用命令行和子代理。完成后只回复修改后的内容。'})
    }
    if(p.type==='error')throw Error(p.text)
    if(p.type==='say' && p.force && p.text.includes('等待确认'))progress=true
    if(p.type!=='state'||p.state.agent!=='codex')continue
    const s=p.state
    console.log(s.phase,s.messages.at(-1)?.role,s.queue.length)
    if(s.phase==='failed')throw Error(s.messages.at(-1).text)
    if(s.permission&&!answered){
      const {detail,options,id}=s.permission
      assert.ok(detail.includes('sample.txt') && detail.includes(marker+'!') && !detail.includes('"command"'),detail.slice(0,450))
      assert.equal((await readFile(file,'utf8')).trim(),marker)
      const option=options.find(o=>o.id==='allow_once'||o.id==='accept')
      assert.ok(option)
      answered=true
      first=s.task
      send('command',{text:'查进度'})
      send('command',{text:'做完再不使用工具，直接重复上轮修改后的字符串。'})
      send('reply',{agent:'codex',cwd,id,option:option.id})
    }
    assert.ok(s.queue.length<=1, '进度查询不能成为排队任务')
    if(s.queue.length)queued=true
    if(s.phase==='done'){
      assert.ok(answered && queued && progress)
      assert.equal((await readFile(file,'utf8')).trim(),marker+'!')
      if(s.task===first)continue
      assert.ok(s.messages.findLast(m=>m.role==='agent').text.includes(marker+'!'))
      checked=true
      break
    }
  }
  assert.ok(checked)
  console.log('真实派发、审批前未写入、批准一次、排队续接、最终文件及会话输出校验通过')
}finally{
  clearTimeout(timeout)
  if(child.exitCode===null){send('quit');await once(child,'exit')}
  await rm(root,{recursive:true,force:true})
}
