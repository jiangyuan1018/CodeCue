// Opt-in only. node tests/p0.live.mjs [cli ...] reads real accounts and
// settings. --reopen verifies a fresh backend against saved choices.
// Adding --turns runs one small real prompt per selected CLI.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdir,mkdtemp,realpath,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {paths} from '../engine/paths.mjs'
import {Accounts} from '../engine/accounts.mjs'
import {Backend} from '../engine/backend.mjs'
import {Desk} from '../engine/desk.mjs'
import {Board} from '../engine/board.mjs'
import {verifySettings,effortLabel} from '../engine/session-options.mjs'
import {invoke} from '../engine/voice-tools.mjs'

process.env.ACPX_CLAUDE_INCLUDE_USER_SETTINGS ??='1'
const dir=await realpath(await mkdtemp(join(tmpdir(),'codecue-controls-')))
const argv=process.argv.slice(2),turns=argv.includes('--turns'),reopen=argv.includes('--reopen')
const wanted=argv.filter(c=>!c.startsWith('--'))
const cliList=wanted.length?wanted:['codex','claude','kimi','dsh'].filter(c=>paths[c])
const emit=()=>{}
const accounts=new Accounts(paths,emit)
const cwd=join(dir,'empty'), stateDir=join(dir,'state')
await mkdir(cwd)
const desk=new Desk({stateDir,emit,accounts,backend:new Backend({stateDir,paths})})
const board=new Board(desk,paths)
const saved=new Map()
let failures=0
try{
  desk.select(cwd,'')
  for(const cli of cliList)if(!desk.team.some(m=>m.cli===cli))desk.updateTeam({action:'add',cli})
  await Promise.all(cliList.map(async cli=>{
    const agent=desk.team.find(m=>m.cli===cli).id
    const r=desk.room(cwd,agent),s=r.s
    const send=(op,extra={})=>board.handle({op,cwd,group:'',agent,task:s.task,...extra})
    const change=(field,value)=>send('options',{field,value,version:s.verifiedAt,key:s.key})
    try{
      const a=await accounts.check(cli,{detail:true})
      console.log(cli,'auth',a.state,'usage windows',a.rows.length)
      if(a.state==='out'||a.state==='expired'){
        assert.throws(()=>send('message',{text:'verification'}),/登录/)
        assert.equal(s.task,'')
        return
      }
      await send('options')
      assert.ok(s.options?.model?.value,'no current model')
      const current=s.options.model.value
      // For a live prompt keep Claude and dsh on the user's current route.
      const another=({codex:/^gpt-[\d.]+-sol$/,kimi:/k3\.2-flash$/})[cli]
      const next=another&&s.options.model.choices.find(o=>o.id!==current&&another.test(o.id))?.id
      if(next)await change('model',next)
      assert.equal(s.configError,'')
      const effort=s.options.effort?.choices.find(o=>o.id==='low')?.id
      if(effort)await change('effort',effort)
      assert.equal(s.configError,'')
      const expected={model:next||current,effort}
      verifySettings(s.options,expected)
      assert.equal(s.task,'')
      if(['codex','claude'].includes(cli)){
        assert.equal(s.options.catalog,true)
        assert.ok(!r.session,'catalog opened a coding thread')
        await send('options',{connect:true,key:s.key})
        assert.equal(s.configError,'')
        assert.ok(r.session&&!s.options.catalog)
        verifySettings(await r.session.options(),expected)
        console.log(cli,'PASS model selection confirmed by session with no prompts')
      }
      if(reopen&&s.settings)saved.set(cli,{agent,settings:{...s.settings},key:s.key})
      const check=await send('message',{action:'send',text:'现在用的什么模型？'})
      assert.match(check,/模型/)
      assert.equal(s.task,'')
      console.log(cli,'option counts',s.options.model.choices.length,s.options.effort?.choices.length,'changed model',!!next,'effort',effort)
      if(!turns)return
      const marker='CUE-'+randomUUID().slice(0,6)
      send('message',{action:'send',text:'只原样回复 '+marker+' 。不要调用工具、读取文件或执行命令。'})
      const end=Date.now()+105000
      while((r.job||r.waiting)&&Date.now()<end){
        if(s.permission)desk.answer(r,s.permission.id,null)
        await sleep(70)
      }
      assert.equal(s.phase,'done')
      const reply=s.messages.filter(m=>m.role==='agent').map(m=>m.text).join('')
      assert.ok(reply.includes(marker),'random marker did not match')
      verifySettings(await r.session.options(),expected)
      console.log(cli,'PASS first turn, marker and readback',s.messages.filter(m=>m.role==='tool').length,'tools')
    }catch(error){
      failures++
      const message=s.configError||s.messages.findLast(m=>m.role==='error')?.text||error.message
      console.error(cli,'FAIL',String(message).replace(/[\w_.+-]+@[\w.-]+|https?:\/\/\S+|[\w-]{29,}|\S*\/Users\/\S*/ig,'[hidden]').slice(0,145))
    }
  }))
}finally{
  await desk.shutdown()
  try{
    if(saved.size){
      const restarted=new Desk({stateDir,emit,accounts:new Accounts(paths,emit),backend:new Backend({stateDir,paths})})
      const control=new Board(restarted,paths)
      try{
        restarted.select(cwd,'')
        await Promise.all([...saved].map(async([cli,{agent,settings,key}])=>{
          const s=restarted.room(cwd,agent).s
          assert.equal(s.options,undefined)
          assert.equal(s.key,key)
          assert.deepEqual(s.settings,settings)
          const task=s.task
          await control.handle({op:'options',cwd,agent,group:'',task,key})
          assert.ok(!s.configError,cli+' failed to restore settings')
          if(s.options?.catalog)await control.handle({op:'options',cwd,agent,group:'',task,key,connect:true})
          assert.ok(!s.configError&&restarted.room(cwd,agent).session,cli+' missing real session')
          assert.ok(s.verifiedAt)
          verifySettings(s.options,settings)
          assert.equal(s.task,task)
          console.log(cli,'PASS reopened, settings verified without a new prompt')
        }))
        const codex=saved.get('codex')
        if(codex?.settings.effort){
          restarted.updateTeam({action:'edit',agent:codex.agent,name:'前端'})
          const [other]=restarted.updateTeam({action:'add',cli:'codex',name:'后端'})
          const input='帮我查一下，前端，现在用的推理强度是哪一档？'
          const expected='前端，推理强度为 '+effortLabel(codex.settings.effort)+'。'
          const state=restarted.snapshot()
          assert.equal(state.agent,other.id)
          assert.equal(await restarted.local(input,state),expected)
          for(const call of [
            {name:'inspect',arguments:{field:'effort',agent:'前端'}},
            {name:'codecue',arguments:{action:'inspect',field:'effort',agent:'前端',text:''}}
          ])assert.equal(await invoke(call,c=>restarted.dispatch(c,state,true),state),expected)
          assert.deepEqual(restarted.snapshot(),state)
          console.log('codex PASS named effort lookup after transcription and both providers’ tool calls, no turn or focus change')
        }
      }finally{await restarted.shutdown()}
    }
  }finally{await rm(dir,{recursive:true,force:true})}
}
process.exitCode=failures?1:0
