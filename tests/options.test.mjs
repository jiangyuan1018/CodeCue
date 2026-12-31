import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,realpath,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setImmediate} from 'node:timers/promises'
import {codexModels} from '../engine/codex-options.mjs'
import {Desk} from '../engine/desk.mjs'
import {Accounts,claudeModels} from '../engine/accounts.mjs'
import {Board} from '../engine/board.mjs'
import {initialTeam} from '../engine/teams.mjs'
import {catalogFor,sessionOptions,setSessionOptions,verifySettings} from '../engine/session-options.mjs'
import {parseCommand} from '../engine/commands.mjs'
import {invoke} from '../engine/voice-tools.mjs'

function options(model='alpha',effort='low'){
  return [{id:'model',category:'model',currentValue:model,options:['alpha','beta'].map(value=>({value}))},
    {id:'thinking',category:'thought_level',currentValue:effort,options:(model==='beta'?['low','high']:['low','high','max']).map(value=>({value}))},
    {id:'mode',currentValue:'readOnly',options:[{value:'other'}]}]
}
const params=opts=>sessionOptions({details:{configOptions:opts}})
test('preserve dsh opaque option values and groups, ignore all permissions',()=>{
  const id='["vendor","flash"]'
  const o=params([{id:'model',currentValue:id,options:[{name:'API',options:[{value:id,name:'Flash'}]}]},
    {id:'mode',currentValue:'readonly',options:[{value:'write'}]}])
  assert.deepEqual(o.model.choices,[{id,name:'Flash',group:'API'}])
  assert.equal(o.effort,undefined)
  assert.equal(o.mode,undefined)
})
test('re-read the effort list after changing model, reject stale effort, bad echoes and missing acks',async()=>{
  let active=options(),writes=[]
  const runtime={async getStatus(){return {details:{configOptions:active}}},
    async setConfigOption({key,value}){writes.push([key,value]);active=options(value);return {configOptions:active}}}
  await assert.rejects(setSessionOptions(runtime,{}, {model:'beta',effort:'max'}),/没有提供/)
  assert.deepEqual(writes,[['model','beta']])
  runtime.setConfigOption=async()=>({configOptions:active})
  await assert.rejects(setSessionOptions(runtime,{}, {effort:'high'}),/确认/)
  runtime.setConfigOption=async()=>({})
  await assert.rejects(setSessionOptions(runtime,{}, {effort:'high'}),/回执/)
  runtime.setConfigOption=async()=>({configOptions:options('beta','high')})
  await assert.rejects(setSessionOptions(runtime,{}, {effort:'high'}),/确认/)
})

async function setup(t){
  const root=await realpath(await mkdtemp(join(tmpdir(),'cue-p0-')))
  const cwd=join(root,'project'),stateDir=join(root,'data')
  await mkdir(cwd)
  t.after(()=>rm(root,{recursive:true,force:true}))
  const paths={codex:'codex'},events=[],runs=[]
  const emit=e=>events.push(structuredClone(e))
  let authorized=true
  const backend={paths,async shutdown(){},async open({key,cwd}){
    let current=params(options())
    return {id:key,steer:true,async options(){return current},
      async configure(p){
        current=params(options(p.model||current.model.value,p.effort||current.effort.value))
        return current
      },
      run(text){
        const {promise,resolve}=Promise.withResolvers()
        const turn={key,cwd,text,settings:current,resolve}
        runs.push(turn)
        return {result:promise,steer:async input=>{turn.extra=input},cancel:async()=>resolve({status:'cancelled'})}
      }}
  }}
  function start(){
    const accounts=new Accounts(paths,emit,async()=>({state:authorized?'in':'out',rows:[{label:'7 天',remaining:36}],usageAt:Date.now(),checkedAt:Date.now()}))
    const desk=new Desk({backend,accounts,emit,stateDir})
    const board=new Board(desk,paths)
    desk.select(cwd,'codex')
    const r=desk.room(cwd,'codex','')
    const cmd=(op,more={})=>board.handle({cwd,group:desk.group,op,task:r.s.task,agent:'codex',...more})
    return {desk,board,cmd,r}
  }
  return {cwd,start,events,runs,block:()=>{authorized=false},...start()}
}
test('first run uses installed tools only and an empty installation has no phantom agent',async t=>{
  const {desk}=await setup(t)
  assert.equal(desk.agent,'codex')
  assert.deepEqual(desk.team.map(m=>m.id),['codex'])
  assert.deepEqual(initialTeam({}),[])
  assert.equal(initialTeam({dsh:'dsh'})[0].cli,'dsh')
})
test('preferences survive relaunch, apply on the first turn and only to their own workspace',async t=>{
  const {desk,cmd,r,start,runs}=await setup(t)
  await cmd('options')
  await cmd('options',{field:'model',value:'beta',version:r.s.verifiedAt})
  assert.equal(r.s.settings.model,'beta')
  await cmd('options',{field:'effort',value:'high',version:r.s.verifiedAt})
  const [second]=desk.updateTeam({action:'add',cli:'codex',name:'后端'})
  await desk.shutdown()
  const fresh=start()
  assert.equal(fresh.r.s.options,undefined)
  assert.deepEqual(fresh.r.s.settings,{model:'beta',effort:'high'})
  await fresh.cmd('start',{jobs:{codex:'第一项',[second.id]:'第二项'}})
  await setImmediate()
  assert.equal(runs.length,2)
  assert.notEqual(runs[0].key,runs[1].key)
  verifySettings(runs.find(r=>r.text==='第一项').settings,{model:'beta',effort:'high'})
  verifySettings(runs.find(r=>r.text==='第二项').settings,{model:'alpha',effort:'low'})
  runs.forEach(r=>r.resolve({status:'done'}));await setImmediate()
  await fresh.desk.shutdown()
})
test('new assignment opened from an old group updates the original member and leaves history alone',async t=>{
  const {desk,cmd,r,runs}=await setup(t)
  await cmd('start',{jobs:{codex:'旧任务'}})
  await setImmediate()
  const group=desk.group, historical=desk.room(desk.cwd,'codex',group)
  assert.ok(group)
  assert.equal(historical.s.options.model.value,'alpha')
  await cmd('options',{scope:'project'})
  await cmd('options',{scope:'project',field:'model',value:'beta',version:r.s.verifiedAt,key:r.s.key})
  assert.equal(r.s.settings.model,'beta')
  assert.equal(historical.s.options.model.value,'alpha')
  assert.equal(desk.group,group)
  runs[0].resolve({status:'done'});await setImmediate()
  await cmd('start',{jobs:{codex:'新任务'}})
  await setImmediate()
  assert.notEqual(desk.group,group)
  assert.equal(runs[1].settings.model.value,'beta')
  runs[1].resolve({status:'done'});await setImmediate()
  await desk.shutdown()
})
test('blocked accounts, stale selectors and forbidden config IDs cannot start or rewrite a task',async t=>{
  const {cmd,r,runs,block,desk}=await setup(t)
  await cmd('options')
  await assert.rejects(cmd('options',{field:'model',value:'beta',version:-1}),/变化/)
  await cmd('options',{field:'mode',value:'other',version:r.s.verifiedAt})
  assert.equal(r.s.settings,undefined)
  assert.match(r.s.configError,/没有提供/)
  block()
  await cmd('accounts',{cli:'codex',force:true})
  assert.throws(()=>cmd('message',{text:'测试'}),/未登录/)
  await assert.rejects(cmd('start',{jobs:{codex:'测试'}}),/未登录/)
  assert.equal(runs.length,0)
  assert.equal(r.s.task,'')
  assert.equal(desk.preparing,false)
})
test('spoken status queries tolerate pauses, preserve named recipients and keep actual coding requests',()=>{
  const team=[{id:'codex',cli:'codex',name:'前端'},{id:'agent-b',cli:'codex',name:'后端'}]
  for(const [text,agent,field] of [
    ['帮我查一下，前端，现在用的推理强度是哪一档？','codex','effort'],
    ['请问，前端，你用的模型是啥？','codex','model'],
    ['前端还有多少额度？','codex','quota'],
    ['把后端的推理强度改为最高','agent-b','settings'],
    ['谁在等我确认？','','pending'],['有哪些任务在跑？','','running'],['谁还没跑完？','','running']
  ])assert.deepEqual(parseCommand(text,team),{action:'inspect',agent,field},text)
  assert.equal(parseCommand('大家都停一下',team).action,'clarify')
  assert.equal(parseCommand('Codex 的账号还有多少额度',team).action,'clarify')
  assert.equal(parseCommand('给前端改登录状态组件',team).action,'send')
})
test('status questions stay local and opt-in cloud queries receive only a short summary',async t=>{
  const {desk,cmd,r,runs,cwd}=await setup(t)
  for(const text of ['Codex 还剩多少额度？','Codex 登录了吗','我登录了吗？','我还有多少额度','查下 Codex 的登录状态','你现在用的什么模型','当前是什么模型','Codex 的推理强度是多少','谁在等我确认？','目前所有任务的进度','哪些任务在跑','哪些任务卡住了','把 Codex 的推理强度改为最高']){
    assert.equal(parseCommand(text).action,'inspect',text)
    const result=await cmd('message',{action:'send',text})
    assert.equal(typeof result,'string')
  }
  for(const text of ['修复登录状态','让 Codex 查一下登录页面','查看进度条样式','给我加一个模型选择界面','调整模型选择组件的样式']){
    assert.equal(parseCommand(text).action,'send',text)
  }
  assert.equal(runs.length,0)
  assert.equal(r.s.task,'')
  const context=desk.snapshot()
  for(const call of [
    {name:'inspect',arguments:{field:'quota',agent:'Codex'}},
    {name:'codecue',arguments:{action:'inspect',field:'quota',agent:'Codex',text:''}},
    {name:'send',arguments:{text:'Codex 还有多少额度？',agent:''}}]){
    const receipt=await invoke(call,c=>desk.dispatch(c,context,true),context)
    assert.match(receipt,/36%/)
    assert.ok(!receipt.includes(cwd))
  }
  assert.equal(runs.length,0)
})
test('status while working never steers, only an explicit addendum gets an acknowledged receipt',async t=>{
  const {desk,r,cmd,runs}=await setup(t)
  cmd('message',{text:'查测试'})
  await setImmediate()
  const current=desk.snapshot()
  const status=await cmd('message',{action:'queue',text:'哪些任务在执行？'})
  assert.match(status,/Codex.*执行中/)
  for(const action of ['send','queue','redirect']){
    assert.match(await cmd('message',{action,text:'查一下进度？'}),/Codex.*执行中/)
    assert.match(await invoke({name:action,arguments:{agent:'Codex',text:'查一下进度？'}},c=>desk.dispatch(c,current,true),current),/Codex.*执行中/)
  }
  assert.deepEqual(r.s.queue,[])
  assert.equal(runs[0].extra,undefined)
  const receipt=await desk.dispatch({action:'send',text:'先不要修改',agent:'codex'},current,true)
  assert.match(receipt,/Codex.*已送入当前轮/)
  assert.equal(runs[0].extra,'先不要修改')
  runs[0].resolve({status:'done'});await setImmediate()
})

// The CLI supplies the catalog. These fixtures check option filtering, not
// provider availability. The opt-in real CLI probes exercise both stages.
test('catalog reads all Codex pages without opening a thread or exporting config',async()=>{
  const calls=[]
  const catalog=catalogFor('codex',await codexModels(async(method,params)=>{
    calls.push(method)
    if(method==='config/read'){
      assert.equal(params.cwd,'/project')
      return {config:{model:'alpha',model_reasoning_effort:'max',unrelated:'private-value'}}
    }
    if(params.cursor===null)return {data:[{model:'alpha',displayName:'A',supportedReasoningEfforts:[{reasoningEffort:'max'}]}],nextCursor:'two'}
    assert.equal(params.cursor,'two')
    return {data:[{model:'beta',displayName:'B',supportedReasoningEfforts:[{reasoningEffort:'low'}]},{model:'hidden',hidden:true}]}
  },'/project'))
  assert.deepEqual(calls,['config/read','model/list','model/list'])
  const o=catalog()
  assert.ok(o.catalog)
  assert.equal(o.model.value,'alpha')
  assert.equal(o.effort.value,'max')
  assert.deepEqual(o.model.choices.map(o=>o.id),['alpha','beta'])
  assert.ok(!JSON.stringify(o).includes('private-value'))
  assert.deepEqual(catalog({model:'beta'}).effort,{value:'',choices:[{id:'low',name:'low'}]})
  await assert.rejects(codexModels(async()=>({data:[],nextCursor:'same'}),'/x'),/重复/)
})
function localCatalog(){
  const items=['alpha','beta'].map(id=>({id,name:id,levels:params(options(id)).effort.choices.map(o=>o.id)}))
  return {supports:cli=>cli==='codex',get:async()=>({data:{items,configured:'alpha',level:'low'},at:Date.now()})}
}
test('preselecting verifies matching levels and only starts a session when requested',async t=>{
  const {desk,r,cmd,runs}=await setup(t)
  desk.backend.catalogs=localCatalog()
  await cmd('options')
  const change=(field,value)=>cmd('options',{field,value,version:r.s.verifiedAt})
  await change('effort','max')
  await change('model','beta')
  assert.match(r.s.configError,/不支持/)
  assert.equal(r.s.options.model.value,'alpha')
  assert.deepEqual(r.s.settings,{effort:'max'})
  await change('effort','high')
  await change('model','beta')
  assert.ok(r.s.options.catalog&&!r.session)
  assert.match(await desk.local('Codex 用的什么模型？'),/预选模型为 beta/)
  assert.equal(runs.length,0)
  await cmd('options',{connect:true})
  assert.ok(r.session&&!r.s.options.catalog)
  verifySettings(r.s.options,{model:'beta',effort:'high'})
  assert.equal(runs.length,0)
  await change('restore','')
  verifySettings(r.s.options,{model:'alpha',effort:'low'})
  await desk.shutdown()
})
test('catalog cannot stand in for confirmation at the first real prompt',async t=>{
  const {desk,r,cmd,runs}=await setup(t)
  desk.backend.catalogs=localCatalog()
  await cmd('options')
  await cmd('options',{field:'model',value:'beta',version:r.s.verifiedAt})
  const open=desk.backend.open
  desk.backend.open=async input=>({...await open(input),async configure(){return params(options('alpha'))}})
  await cmd('message',{action:'send',text:'只读检查入口文件'})
  await setImmediate()
  assert.equal(r.s.phase,'failed')
  assert.match(r.s.messages.at(-1).text,/未得到 CLI 确认/)
  assert.equal(runs.length,0)
  await desk.shutdown()
})
test('Claude preselection never treats an arbitrary row as the running model',()=>{
  const safe=claudeModels([{value:'user-choice',displayName:'Name',description:'private-value',supportedEffortLevels:['low','low','high']},
    {value:'name@example.com',displayName:'invalid'}])
  const from=catalogFor('claude',{items:safe})
  assert.equal(from().model.value,'')
  assert.deepEqual(from().effort.choices,[])
  assert.ok(!JSON.stringify(safe).includes('private-value'))
  assert.deepEqual(from({model:'user-choice'}).effort.choices.map(o=>o.id),['low','high'])
  assert.equal(from({model:'user-choice'}).effort.value,'')
  assert.equal(catalogFor('claude',{items:[...safe,{id:'default',name:'Default'}]})().model.value,'default')
})
test('a displayed model and effort can be changed while the quota request is still pending',async t=>{
  const {desk,r,cmd}=await setup(t)
  await cmd('options')
  const quota=Promise.withResolvers()
  const book=desk.accounts
  book.read=()=>quota.promise
  const pending=cmd('accounts',{cli:'codex',force:true})
  const change=cmd('options',{field:'effort',value:'high',version:r.s.verifiedAt})
  try{
    await setImmediate()
    assert.equal(r.s.options.effort.value,'high','model picker waited for a background quota request')
    assert.equal(r.s.configuring,false)
  }finally{
    quota.resolve({state:'in',rows:[],checkedAt:Date.now()})
    await Promise.all([pending,change])
    await desk.shutdown()
  }
})

test('a delayed catalog refresh cannot overwrite the options of a newly started task',async t=>{
  const dir=await realpath(await mkdtemp(join(tmpdir(),'cue-late-list-')))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  let load=Promise.withResolvers()
  const backend={paths:{codex:'codex'},shutdown:async()=>{},catalogs:{
    supports:()=>true,get:()=>load.promise
  }}
  const desk=new Desk({backend,stateDir:dir,emit:()=>{}})
  const board=new Board(desk,backend.paths)
  desk.select(dir,'codex')
  const r=desk.room(dir,'codex'),s=r.s
  const menu=extra=>board.handle({op:'options',cwd:dir,group:'',agent:'codex',task:s.task,key:s.key,version:s.verifiedAt,...extra})
  const loading=menu()
  await setImmediate()
  assert.ok(!r.configuring&&!s.configuring)
  assert.ok(s.loadingCatalog)
  assert.equal(s.options,undefined)
  desk.assertReady(r)
  const response={at:Date.now(),data:{items:[{id:'a',name:'Model A',levels:['low','high']}],configured:'a'}}
  load.resolve(response)
  await loading
  await menu({field:'effort',value:'high'})
  assert.equal(s.options.effort.value,'high')
  assert.equal(s.options.model.choices.length,1)
  assert.ok(!s.loadingCatalog)
  load=Promise.withResolvers()
  const refresh=menu({force:true})
  await menu({field:'model',value:'a'})
  assert.equal(s.settings.model,'a')
  s.task='new task'
  s.options=params(options())
  load.resolve(response)
  await refresh
  assert.equal(s.options.model.value,'alpha')
  assert.ok(!s.options.catalog&&!s.loadingCatalog)
  await desk.shutdown()
})
