import test from 'node:test'
import assert from 'node:assert/strict'
import {parseCommand} from '../engine/commands.mjs'
import {Desk} from '../engine/desk.mjs'

test('Chinese voice directions select an installed tool and preserve the task',()=>{
  assert.deepEqual(parseCommand('小Q，让 Kimi 查一下登录超时，先别改文件。'),{action:'send',agent:'kimi',text:'查一下登录超时，先别改文件'})
  assert.deepEqual(parseCommand('让 Code X 看一下测试。'),{action:'send',agent:'codex',text:'看一下测试'})
  assert.deepEqual(parseCommand('切到克劳德'),{action:'switch',agent:'claude'})
  assert.deepEqual(parseCommand('等这轮结束后，补测试。'),{action:'queue',agent:'',text:'补测试'})
})

test('a short progress utterance never enters the task queue',()=>{
  for(const text of ['查进度','查一下进度。','问一下 Claude 的进度','做到哪儿了？','Kimi 查到哪了','任务完成了吗']){
    assert.equal(parseCommand(text).action,'progress',text)
  }
  assert.equal(parseCommand('查一下进度条的渲染代码').action,'send')
})

test('stop playback, cancel and redirect are separate actions',()=>{
  for(const text of ['别说了','停一下','停止播报'])assert.equal(parseCommand(text).action,'silence')
  for(const text of ['取消任务','先别写代码','先别改了','取消 Codex 当前任务'])assert.equal(parseCommand(text).action,'cancel',text)
  assert.equal(parseCommand('先别改了，只分析原因').action,'redirect')
  assert.equal(parseCommand('先别改了，只分析原因').text,'先别改了，只分析原因')
})

test('querying another tool does not switch focus or expose local messages to the voice model',()=>{
  const desk=new Desk({emit:()=>{}})
  desk.select(process.cwd(),'kimi')
  const r=desk.room(desk.cwd,'claude')
  r.s.phase='done'
  desk.note(r,'agent','confidential').task=r.s.task
  assert.ok(desk.local('问一下 Claude 的进度').includes('confidential'))
  const cloud=desk.dispatch({action:'progress',agent:'claude'},desk.snapshot(),true)
  assert.ok(!cloud.includes('confidential'))
  assert.equal(desk.agent,'kimi')
})

test('a late voice command cannot affect a replacement turn',()=>{
  const desk=new Desk({emit:()=>{}})
  desk.select(process.cwd(),'codex')
  const target=desk.snapshot()
  const r=desk.room(desk.cwd,'codex')
  r.s.task='later'
  r.s.queue.push('untouched')
  assert.match(desk.local('取消任务',target),/变更/)
  assert.deepEqual(r.s.queue,['untouched'])
})

test('approval IDs are bound to one pending request',async()=>{
  const desk=new Desk({emit:()=>{}})
  desk.select(process.cwd(),'kimi')
  const r=desk.room(desk.cwd,'kimi')
  r.job={prompts:[]}
  const result=desk.permission(r,r.job,{title:'选择方案',detail:'',options:[{id:'0:0',label:'甲'},{id:'0:1',label:'乙'}]})
  desk.answer(r,'expired','0:0')
  assert.equal(r.s.phase,'permission')
  desk.answer(r,r.s.permission.id,'0:1')
  assert.equal(await result,'0:1')
  assert.equal(r.s.permission,null)
})

const team=[
  {id:'codex',name:'Codex CLI',cli:'codex'},
  {id:'agent-front',name:'前端',cli:'codex'},
  {id:'agent-api',name:'后端',cli:'codex'},
  {id:'agent-qa',name:'Codex 4',cli:'codex'},
  {id:'agent-review',name:'审查员',cli:'claude'}
]

test('voice creation supports multiple names, tasks, constraints and an existing reviewer',()=>{
  const source='帮我开两个 Codex，一个叫小王负责首页，一个叫小李负责接口，再叫 Claude 负责审核，共同要求：不要提交'
  assert.deepEqual(parseCommand(source,team),{
    action:'create',text:source,members:[
      {name:'小王',cli:'codex',role:'',text:'负责首页'},
      {name:'小李',cli:'codex',role:'',text:'负责接口'}
    ],jobs:{'agent-review':'负责审核'},constraint:'不要提交'
  })
  const short=parseCommand('开两个Codex一个做前端一个做后端再叫Claude负责审核',team)
  assert.deepEqual(short.members.map(m=>m.text),['做前端','做后端'])
  assert.deepEqual(short.jobs,{'agent-review':'负责审核'})
  assert.deepEqual(parseCommand('新建两个 Codex，分别叫小甲和小乙').members.map(m=>m.name),['小甲','小乙'])
  assert.deepEqual(parseCommand('给我开两个 Codex 分别叫小龙和小花，让小龙写页面，小花写接口，再叫 Claude 审核，先不要提交').members.map(m=>m.text),['写页面','写接口'])
  assert.deepEqual(parseCommand('创建一个叫小王的 Kimi，职责是代码评审').members,[{name:'小王',cli:'kimi',role:'代码评审'}])
  assert.deepEqual(parseCommand('添加一个豆包 CLI，再开一个叫小白的深度求索').members.map(m=>m.cli),['doubao','dsh'])
  for(const input of ['打开浏览器','给报表加一个字段','请你分析一下，不要创建 Agent'])
    assert.equal(parseCommand(input).action,'send',input)
})

test('instance names override provider aliases, ambiguity never targets a default',()=>{
  for(const input of ['Codex 查进度','取消科德克斯任务','让 Codex 9 写代码','@不存在 删文件','移除后端','让小白改代码'])
    assert.equal(parseCommand(input,team).action,'clarify',input)
  assert.deepEqual(parseCommand('取消 Codex CLI 当前任务',team),{action:'cancel',agent:'codex'})
  assert.deepEqual(parseCommand('请让 Codex 四号读取测试入口',team),{action:'send',agent:'agent-qa',text:'读取测试入口'})
  assert.deepEqual(parseCommand('只让前端插话，再查一下超时',team),{action:'send',agent:'agent-front',text:'再查一下超时'})
  assert.deepEqual(parseCommand('后端，做完后再写测试',team),{action:'queue',agent:'agent-api',text:'再写测试'})
  assert.deepEqual(parseCommand('后端改为先别改代码',team),{action:'redirect',agent:'agent-api',text:'改为先别改代码'})
  assert.deepEqual(parseCommand('切到 Claude',team),{action:'switch',agent:'agent-review'})
  assert.deepEqual(parseCommand('问一下后端的进度',team),{action:'progress',agent:'agent-api'})
})

test('creation checks available providers and will not map Kimi Work to Kimi Code',()=>{
  for(const input of ['创建一个 KimiWork','创建一个豆包工作','开两个 Doubao Work'])
    assert.equal(parseCommand(input,team).action,'clarify',input)
  assert.equal(parseCommand('帮我开两个扣得克斯',team).members.length,2)
  for(const input of ['开一个 Kimi Work','创建一个 DSH','添加一个豆包 CLI'])
    assert.equal(parseCommand(input,team,[{id:'kimi',name:'Kimi Code'}]).action,'clarify',input)
})
